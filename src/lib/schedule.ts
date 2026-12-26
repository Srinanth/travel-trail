import type {
  AnimationConfig,
  AnimationSchedule,
  AspectRatioId,
  GeoBounds,
  ParsedTimeline,
  TravelMode,
  TripScheduleItem,
} from '../types';
import {
  buildCumulativeDistances,
  computeBounds,
  fitBoundsCamera,
  mergeBounds,
  MODE_COLORS,
} from './geo';
import { applyPrivacyTrim } from './parser';

export function getOutputDimensions(aspect: AspectRatioId): { width: number; height: number } {
  switch (aspect) {
    case '9:16':
      return { width: 1080, height: 1920 };
    case '1:1':
      return { width: 1080, height: 1080 };
    case '16:9':
      return { width: 1920, height: 1080 };
  }
}

export function buildAnimationSchedule(
  timeline: ParsedTimeline,
  selectedYear: number | 'all',
  minDistanceKm: number,
  enabledModes: Set<TravelMode>,
  config: AnimationConfig
): AnimationSchedule {
  const { width, height } = getOutputDimensions(config.aspectRatio);
  const padTop = config.aspectRatio === '9:16' ? 320 : config.aspectRatio === '1:1' ? 200 : 150;
  const padBottom = config.aspectRatio === '9:16' ? 360 : config.aspectRatio === '1:1' ? 200 : 150;
  const padSide = config.aspectRatio === '9:16' ? 96 : 110;

  const filtered = timeline.trips.filter((t) => {
    if (!t.enabled) return false;
    if (selectedYear !== 'all' && t.year !== selectedYear) return false;
    if (t.distanceKm < minDistanceKm) return false;
    if (!enabledModes.has(t.mode)) return false;
    return true;
  });

  // Apply privacy trimming to each trip
  const prepared: Array<{
    trip: (typeof filtered)[number];
    displayPoints: (typeof filtered)[number]['points'];
    cumDist: number[];
    displayDistanceKm: number;
    bounds: GeoBounds;
  }> = [];

  for (const trip of filtered) {
    const displayPoints = applyPrivacyTrim(
      trip.points,
      timeline.privacyZones,
      config.hidePrivacyZones,
      config.privacyRadiusKm
    );
    if (displayPoints.length < 2) continue;
    const cumDist = buildCumulativeDistances(displayPoints);
    const trimmedKm = cumDist[cumDist.length - 1] || 0;
    // Use the authentic Google distance when untrimmed, or proportional distance when privacy-trimmed
    const fullPathKm = trip.cumDist[trip.cumDist.length - 1] || trimmedKm || 1;
    const ratio = config.hidePrivacyZones ? Math.min(1, trimmedKm / fullPathKm) : 1;
    const displayDistanceKm = trip.distanceKm * ratio;
    prepared.push({
      trip,
      displayPoints,
      cumDist,
      displayDistanceKm,
      bounds: computeBounds(displayPoints),
    });
  }

  const totalDuration = Math.max(10, config.durationSec);
  const introEndSec = Math.min(1.6, totalDuration * 0.08);
  const finaleDurSec = config.showFinaleStats ? Math.min(3.8, totalDuration * 0.16) : Math.min(1.8, totalDuration * 0.08);
  const finaleStartSec = Math.max(introEndSec + 1, totalDuration - finaleDurSec);
  const activeSpanSec = Math.max(1, finaleStartSec - introEndSec);

  const overviewBounds =
    prepared.length > 0
      ? mergeBounds(prepared.map((p) => p.bounds))
      : { minLat: 20, maxLat: 55, minLng: -10, maxLng: 30 };
  const overviewCamera = fitBoundsCamera(
    overviewBounds,
    width,
    height,
    padTop,
    padBottom,
    padSide,
    2.2,
    13.2
  );

  // Weight each trip's screen time gently by distance (log scale so short & long trips both feel great)
  const weights = prepared.map((p) => Math.max(0.75, Math.log10(p.displayDistanceKm + 3)));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;

  let cursorSec = introEndSec;
  let runningKm = 0;

  const items: TripScheduleItem[] = prepared.map((p, idx) => {
    const sliceDur = (weights[idx] / totalWeight) * activeSpanSec;
    const startSec = cursorSec;
    const endSec = cursorSec + sliceDur;
    // Camera glide takes first 30% of the slot (capped so snappy on long slots)
    const camLead = Math.min(sliceDur * 0.3, 0.55);
    const drawStartSec = startSec + (config.cameraStyle === 'cinematic' ? camLead * 0.35 : 0);
    const drawEndSec = Math.max(drawStartSec + 0.05, endSec - sliceDur * 0.08);

    const camera =
      config.cameraStyle === 'overview'
        ? overviewCamera
        : fitBoundsCamera(
            p.bounds,
            width,
            height,
            padTop,
            padBottom,
            padSide,
            3.2,
            13.6
          );

    const startKmCumulative = runningKm;
    runningKm += p.displayDistanceKm;
    const endKmCumulative = runningKm;
    cursorSec = endSec;

    return {
      trip: p.trip,
      displayPoints: p.displayPoints,
      cumDist: p.cumDist,
      displayDistanceKm: p.displayDistanceKm,
      bounds: p.bounds,
      startSec,
      endSec,
      drawStartSec,
      drawEndSec,
      camera,
      startKmCumulative,
      endKmCumulative,
    };
  });

  // Stats summary
  const daySet = new Set<string>();
  const modeTotals = new Map<TravelMode, { km: number; count: number }>();
  for (const item of items) {
    const d = new Date(item.trip.startTime);
    daySet.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
    const cur = modeTotals.get(item.trip.mode) ?? { km: 0, count: 0 };
    cur.km += item.displayDistanceKm;
    cur.count += 1;
    modeTotals.set(item.trip.mode, cur);
  }

  const modeBreakdown = Array.from(modeTotals.entries())
    .map(([mode, stats]) => ({
      mode,
      km: stats.km,
      count: stats.count,
      color: MODE_COLORS[mode] ?? '#94A3B8',
    }))
    .sort((a, b) => b.km - a.km);

  return {
    totalDurationSec: totalDuration,
    introEndSec,
    finaleStartSec,
    items,
    overviewCamera,
    totalDistanceKm: runningKm,
    activeDays: daySet.size,
    topMode: modeBreakdown[0]?.mode ?? 'UNKNOWN',
    modeBreakdown,
  };
}
