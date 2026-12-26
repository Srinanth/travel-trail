import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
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

async function pickSupportedAvcConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  const codecs = [
    'avc1.640028', // H.264 High Profile Level 4.0 (best compatibility for 1080x1920)
    'avc1.4D0028', // H.264 Main Profile Level 4.0
    'avc1.420028', // H.264 Baseline Profile Level 4.0
    'avc1.42E01F', // H.264 Baseline Profile Level 3.1
  ];
  const accelerations: HardwareAcceleration[] = ['prefer-hardware', 'prefer-software'];

  for (const hardwareAcceleration of accelerations) {
    for (const codec of codecs) {
      const candidate: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration,
        avc: { format: 'avc' },
      };
      try {
        const res = await VideoEncoder.isConfigSupported(candidate);
        if (res.supported) return res.config ?? candidate;
      } catch {
        // Try next codec/acceleration
      }
    }
  }
  return null;
}

/**
 * Deterministic frame-by-frame MP4 encoder using WebCodecs + mp4-muxer.
 * Guarantees exact full video duration (e.g. 28.00s = 840 exact frames @ 30fps)
 * with zero dropped frames, zero early cutoffs, and instant playback across players.
 */
async function exportWithWebCodecsMp4(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeline: ParsedTimeline,
  schedule: AnimationSchedule,
  config: AnimationConfig,
  tileCache: TileCache,
  encoderConfig: VideoEncoderConfig,
  onProgress: (info: ExportProgress) => void,
  signal: AbortSignal
): Promise<ExportResult> {
  const fps = config.fps;
  const totalFrames = Math.max(1, Math.round(schedule.totalDurationSec * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);
  const keyFrameInterval = fps * 2; // keyframe every 2 seconds for instant scrubbing

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  encoder.configure(encoderConfig);

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
      if (encodeError) throw encodeError;

      // Exact deterministic timestamp for this frame (never drifts or truncates)
      const timeSec = Math.min(schedule.totalDurationSec, i / fps);
      renderFrame(ctx, width, height, timeSec, timeline, schedule, config, tileCache, {
        isExport: true,
      });

      const timestampUs = Math.round((i * 1_000_000) / fps);
      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });

      const isKeyFrame = i === 0 || i % keyFrameInterval === 0;
      encoder.encode(frame, { keyFrame: isKeyFrame });
      frame.close();

      // Backpressure so the encoder queue never overflows on slower laptops
      while (encoder.encodeQueueSize > 8) {
        if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
        if (encodeError) throw encodeError;
        await new Promise<void>((r) => window.setTimeout(r, 12));
      }

      // Yield every 2 frames so the progress bar animates and Cancel stays instant
      if (i % 2 === 0 || i === totalFrames - 1) {
        const pct = (i + 1) / totalFrames;
        onProgress({
          phase: 'recording',
          progress: pct,
          label: `Rendering frame ${i + 1} / ${totalFrames} (${timeSec.toFixed(1)}s / ${schedule.totalDurationSec}s)…`,
        });
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }
    }

    onProgress({ phase: 'finalizing', progress: 0.99, label: 'Finalizing MP4 file…' });
    await encoder.flush();
    if (encodeError) throw encodeError;
    muxer.finalize();
  } finally {
    if (encoder.state !== 'closed') {
      encoder.close();
    }
  }

  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  const url = URL.createObjectURL(blob);
  onProgress({ phase: 'finalizing', progress: 1, label: 'Ready to download!' });
  return { blob, mimeType: 'video/mp4', extension: 'mp4', url };
}

function pickFallbackMime(): { mimeType: string; extension: string } {
  // Prefer WebM for MediaRecorder fallback (Chrome's MP4 MediaRecorder drops/truncates frames on offscreen canvas)
  const candidates = [
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
    { mimeType: 'video/mp4', extension: 'mp4' },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: 'video/webm', extension: 'webm' };
}

/**
 * Fallback MediaRecorder path for older browsers without WebCodecs VideoEncoder.
 * Mounts canvas temporarily in the DOM, captures manually with `requestFrame()`,
 * and omits `timeslice` to avoid chunk-boundary truncation bugs.
 */
async function exportWithMediaRecorderFallback(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeline: ParsedTimeline,
  schedule: AnimationSchedule,
  config: AnimationConfig,
  tileCache: TileCache,
  onProgress: (info: ExportProgress) => void,
  signal: AbortSignal
): Promise<ExportResult> {
  const { mimeType, extension } = pickFallbackMime();
  const fps = config.fps;
  const totalFrames = Math.max(1, Math.round(schedule.totalDurationSec * fps));
  const frameIntervalMs = 1000 / fps;

  // Keep canvas attached offscreen so Chromium never throttles captureStream pushes
  canvas.style.position = 'fixed';
  canvas.style.left = '-99999px';
  canvas.style.top = '0';
  canvas.style.pointerEvents = 'none';
  document.body.appendChild(canvas);

  const stream = canvas.captureStream(0);
  const videoTrack = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 6_500_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stoppedPromise = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error('MediaRecorder encountered an error while encoding.'));
  });

  try {
    renderFrame(ctx, width, height, 0, timeline, schedule, config, tileCache, { isExport: true });
    // Start WITHOUT timeslice so container timestamps remain unbroken
    recorder.start();
    videoTrack?.requestFrame();

    const startWall = performance.now();
    for (let i = 1; i < totalFrames; i++) {
      if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
      const timeSec = Math.min(schedule.totalDurationSec, i / fps);
      renderFrame(ctx, width, height, timeSec, timeline, schedule, config, tileCache, {
        isExport: true,
      });
      videoTrack?.requestFrame();

      const targetWall = startWall + i * frameIntervalMs;
      const waitMs = targetWall - performance.now();
      if (waitMs > 1) {
        await new Promise<void>((r) => window.setTimeout(r, waitMs));
      } else {
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }

      if (i % 3 === 0 || i === totalFrames - 1) {
        onProgress({
          phase: 'recording',
          progress: (i + 1) / totalFrames,
          label: `Recording (${timeSec.toFixed(1)}s / ${schedule.totalDurationSec}s)…`,
        });
      }
    }

    onProgress({ phase: 'finalizing', progress: 0.99, label: 'Finalizing video file…' });
    await new Promise<void>((r) => window.setTimeout(r, 250));
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    await stoppedPromise;
  } finally {
    stream.getTracks().forEach((tr) => tr.stop());
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  const blob = new Blob(chunks, { type: mimeType });
  const url = URL.createObjectURL(blob);
  onProgress({ phase: 'finalizing', progress: 1, label: 'Ready to download!' });
  return { blob, mimeType, extension, url };
}

/**
 * Exports the animation completely locally inside the user's browser.
 * Uses deterministic frame-by-frame WebCodecs H.264 MP4 encoding when available,
 * with a hardened MediaRecorder WebM fallback for older browsers.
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

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for video export.');
  }

  // 1) Preload OSM tiles at key camera stops so every frame is razor sharp
  onProgress({ phase: 'preloading', progress: 0, label: 'Pre-loading map tiles…' });
  const sampleCameras = [schedule.overviewCamera];
  const step = Math.max(1, Math.floor(schedule.items.length / 18));
  for (let i = 0; i < schedule.items.length; i += step) {
    sampleCameras.push(schedule.items[i].camera);
  }
  if (schedule.items.length > 0) {
    sampleCameras.push(schedule.items[schedule.items.length - 1].camera);
  }
  for (let s = 0; s < 8; s++) {
    const t = (s / 7) * schedule.totalDurationSec;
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
        label: `Pre-loading map tiles (${Math.round(p * 100)}%)…`,
      });
    },
    signal
  );

  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');

  // 2) Prefer frame-exact WebCodecs H.264 MP4 encoder
  const avcConfig = await pickSupportedAvcConfig(width, height, config.fps, 6_500_000);
  if (avcConfig) {
    return exportWithWebCodecsMp4(
      canvas,
      ctx,
      width,
      height,
      timeline,
      schedule,
      config,
      tileCache,
      avcConfig,
      onProgress,
      signal
    );
  }

  // 3) Fallback for older browsers without WebCodecs
  return exportWithMediaRecorderFallback(
    canvas,
    ctx,
    width,
    height,
    timeline,
    schedule,
    config,
    tileCache,
    onProgress,
    signal
  );
}
