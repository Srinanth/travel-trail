import type { AnimationConfig, AnimationSchedule, ParsedTimeline } from '../types';
import { computeCameraAtTime, renderFrame } from './renderer';
import { getOutputDimensions } from './schedule';
import type { TileCache } from './tiles';

export interface ExportProgress {
  phase: 'preloading' | 'recording' | 'finalizing';
  progress: number; // 0..1
  label: string;
}

export interface ExportResult {
  blob: Blob;
  mimeType: string;
  extension: string;
  url: string;
}

function pickSupportedMime(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4' },
    { mimeType: 'video/mp4', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: 'video/webm', extension: 'webm' };
}

/**
 * Exports the animation directly in the browser using `<canvas>.captureStream()`
 * and `MediaRecorder`. Zero server uploads — every pixel stays on the user's device.
 */
export async function exportAnimationVideo(
  timeline: ParsedTimeline,
  schedule: AnimationSchedule,
  config: AnimationConfig,
  tileCache: TileCache,
  onProgress: (info: ExportProgress) => void,
  signal: AbortSignal
): Promise<ExportResult> {
  const { width, height } = getOutputDimensions(config.aspectRatio);

  // Create a dedicated offscreen canvas at full export resolution (e.g. 1080×1920)
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for video export.');
  }

  // 1) Preload OSM tiles at key camera stops so frames are sharp from frame 1
  onProgress({ phase: 'preloading', progress: 0, label: 'Pre-loading map tiles...' });
  const sampleCameras = [schedule.overviewCamera];
  const step = Math.max(1, Math.floor(schedule.items.length / 18));
  for (let i = 0; i < schedule.items.length; i += step) {
    sampleCameras.push(schedule.items[i].camera);
  }
  if (schedule.items.length > 0) {
    sampleCameras.push(schedule.items[schedule.items.length - 1].camera);
  }
  // Also include a couple mid-transition stops
  for (let s = 0; s < 6; s++) {
    const t = (s / 5) * schedule.totalDurationSec;
    sampleCameras.push(computeCameraAtTime(schedule, t, config));
  }

  await tileCache.preloadCameras(
    config.tileStyle,
    sampleCameras,
    width,
    height,
    (p) => {
      onProgress({
        phase: 'preloading',
        progress: p,
        label: `Pre-loading map tiles (${Math.round(p * 100)}%)...`,
      });
    },
    signal
  );

  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');

  // 2) Record real-time canvas stream at chosen FPS
  const { mimeType, extension } = pickSupportedMime();
  const fps = config.fps;
  const stream = canvas.captureStream(fps);
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 6_500_000, // crisp 1080p social reel quality
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stoppedPromise = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error('MediaRecorder encountered an error while encoding.'));
  });

  // Render first frame before starting recorder so frame 0 is crisp
  renderFrame(ctx, width, height, 0, timeline, schedule, config, tileCache, { isExport: true });
  recorder.start(200);

  const durationMs = schedule.totalDurationSec * 1000;
  const startWall = performance.now();

  await new Promise<void>((resolve, reject) => {
    let rafId = 0;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      if (recorder.state !== 'inactive') recorder.stop();
      reject(new DOMException('Export cancelled', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort);

    const tick = () => {
      if (signal.aborted) return;
      const elapsedMs = performance.now() - startWall;
      const elapsedSec = Math.min(schedule.totalDurationSec, elapsedMs / 1000);
      renderFrame(ctx, width, height, elapsedSec, timeline, schedule, config, tileCache, {
        isExport: true,
      });

      const pct = Math.min(1, elapsedMs / durationMs);
      onProgress({
        phase: 'recording',
        progress: pct,
        label: `Recording reel (${elapsedSec.toFixed(1)}s / ${schedule.totalDurationSec}s)...`,
      });

      if (elapsedMs < durationMs) {
        rafId = requestAnimationFrame(tick);
      } else {
        cleanup();
        // Hold final frame briefly so recorder captures cleanly
        window.setTimeout(() => resolve(), 180);
      }
    };

    rafId = requestAnimationFrame(tick);
  });

  onProgress({ phase: 'finalizing', progress: 0.98, label: 'Finalizing video file...' });
  if (recorder.state !== 'inactive') {
    recorder.stop();
  }
  await stoppedPromise;

  stream.getTracks().forEach((tr) => tr.stop());
  const blob = new Blob(chunks, { type: mimeType });
  const url = URL.createObjectURL(blob);

  onProgress({ phase: 'finalizing', progress: 1, label: 'Ready to download!' });
  return { blob, mimeType, extension, url };
}
