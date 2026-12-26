import type {
  AnimationConfig,
  AnimationSchedule,
  CameraState,
  GeoPoint,
  ParsedTimeline,
  TripScheduleItem,
} from '../types';
import {
  easeInOutCubic,
  easeOutCubic,
  easeOutQuart,
  formatDateShort,
  formatKm,
  latLngToWorld,
  lerp,
  MODE_COLORS,
  modeLabel,
  samplePathAtProgress,
  worldToScreen,
} from './geo';
import { TILE_STYLES, type TileCache } from './tiles';

const INK = '#171614';
const PAPER = '#FAF8F4';
const STONE = '#5F5B53';
const RULE = '#DDD7CB';

function resolveTripColor(item: TripScheduleItem, config: AnimationConfig): string {
  if (config.colorMode === 'per-mode') {
    return MODE_COLORS[item.trip.mode] ?? item.trip.color;
  }
  return item.trip.color;
}

function interpolateCameraCinematic(from: CameraState, to: CameraState, t: number): CameraState {
  const e = easeInOutCubic(t);
  const dx = to.centerX - from.centerX;
  const dy = to.centerY - from.centerY;
  const dist = Math.hypot(dx, dy);
  const avgZoom = (from.zoom + to.zoom) * 0.5;
  const worldPxSpan = dist * 256 * Math.pow(2, avgZoom);
  const arcPullback = Math.min(2.0, Math.max(0, (worldPxSpan - 420) / 700));
  const zoomDip = Math.sin(Math.PI * e) * arcPullback;
  return {
    centerX: lerp(from.centerX, to.centerX, e),
    centerY: lerp(from.centerY, to.centerY, e),
    zoom: Math.max(2.1, lerp(from.zoom, to.zoom, e) - zoomDip),
  };
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawPolyline(
  ctx: CanvasRenderingContext2D,
  points: GeoPoint[],
  lastIndex: number,
  headPoint: GeoPoint | null,
  cam: CameraState,
  width: number,
  height: number
) {
  if (points.length === 0) return;
  ctx.beginPath();
  const w0 = latLngToWorld(points[0].lat, points[0].lng);
  const s0 = worldToScreen(w0.x, w0.y, cam.centerX, cam.centerY, cam.zoom, width, height);
  ctx.moveTo(s0.x, s0.y);

  const end = Math.min(points.length - 1, lastIndex);
  for (let i = 1; i <= end; i++) {
    const wi = latLngToWorld(points[i].lat, points[i].lng);
    const si = worldToScreen(wi.x, wi.y, cam.centerX, cam.centerY, cam.zoom, width, height);
    ctx.lineTo(si.x, si.y);
  }

  if (headPoint) {
    const wh = latLngToWorld(headPoint.lat, headPoint.lng);
    const sh = worldToScreen(wh.x, wh.y, cam.centerX, cam.centerY, cam.zoom, width, height);
    ctx.lineTo(sh.x, sh.y);
  }
}

interface PlacedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsOverlap(a: PlacedRect, b: PlacedRect, pad = 6): boolean {
  return (
    a.x - pad < b.x + b.w &&
    a.x + a.w + pad > b.x &&
    a.y - pad < b.y + b.h &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Draws an editorial cartographic callout tag anchored to a map coordinate.
 * Returns the placed bounding box so sibling labels can avoid colliding.
 */
function drawStopCallout(
  ctx: CanvasRenderingContext2D,
  text: string,
  screenX: number,
  screenY: number,
  accentColor: string,
  scaleFactor: number,
  canvasW: number,
  canvasH: number,
  role: 'start' | 'end' | 'hub',
  preferBelow: boolean,
  placed: PlacedRect[]
): PlacedRect | null {
  if (!text) return null;
  const cleanText = text.length > 22 ? text.slice(0, 21).trimEnd() + '…' : text;
  const fontSize = (role === 'hub' ? 20 : 23) * scaleFactor;
  ctx.save();
  ctx.font = `600 ${Math.round(fontSize)}px "Inter", system-ui, sans-serif`;
  const dotR = role === 'hub' ? 4 * scaleFactor : 5 * scaleFactor;
  const padX = 14 * scaleFactor;
  const tagH = (role === 'hub' ? 36 : 42) * scaleFactor;
  const textW = ctx.measureText(cleanText).width;
  const tagW = textW + padX * 2 + dotR * 2 + 8 * scaleFactor;

  const marginX = 36 * scaleFactor;
  const safeTop = 210 * scaleFactor;
  const safeBottom = canvasH - 270 * scaleFactor;

  const candidates: Array<{ x: number; y: number }> = preferBelow
    ? [
        { x: screenX - tagW * 0.5, y: screenY + 18 * scaleFactor },
        { x: screenX - tagW * 0.5, y: screenY - tagH - 18 * scaleFactor },
        { x: screenX + 18 * scaleFactor, y: screenY - tagH * 0.5 },
        { x: screenX - tagW - 18 * scaleFactor, y: screenY - tagH * 0.5 },
      ]
    : [
        { x: screenX - tagW * 0.5, y: screenY - tagH - 18 * scaleFactor },
        { x: screenX - tagW * 0.5, y: screenY + 18 * scaleFactor },
        { x: screenX + 18 * scaleFactor, y: screenY - tagH * 0.5 },
        { x: screenX - tagW - 18 * scaleFactor, y: screenY - tagH * 0.5 },
      ];

  let chosen: PlacedRect | null = null;
  for (const c of candidates) {
    const rx = Math.max(marginX, Math.min(canvasW - marginX - tagW, c.x));
    const ry = Math.max(safeTop, Math.min(safeBottom - tagH, c.y));
    const rect = { x: rx, y: ry, w: tagW, h: tagH };
    if (!placed.some((p) => rectsOverlap(rect, p, 8 * scaleFactor))) {
      chosen = rect;
      break;
    }
  }

  if (!chosen) {
    if (role === 'hub') {
      ctx.restore();
      return null;
    }
    const rx = Math.max(marginX, Math.min(canvasW - marginX - tagW, screenX - tagW * 0.5));
    const ry = Math.max(
      safeTop,
      Math.min(safeBottom - tagH, screenY + (preferBelow ? 22 : -tagH - 22) * scaleFactor)
    );
    chosen = { x: rx, y: ry, w: tagW, h: tagH };
  }

  // Hairline leader line if shifted away from pin
  const cx = chosen.x + chosen.w * 0.5;
  const cy = chosen.y + chosen.h * 0.5;
  if (Math.hypot(cx - screenX, cy - screenY) > 14 * scaleFactor) {
    ctx.beginPath();
    ctx.moveTo(screenX, screenY);
    ctx.lineTo(Math.max(chosen.x, Math.min(chosen.x + chosen.w, screenX)), cy);
    ctx.strokeStyle = 'rgba(23, 22, 20, 0.32)';
    ctx.lineWidth = 1.6 * scaleFactor;
    ctx.stroke();
  }

  // Crisp editorial paper label tag
  ctx.shadowColor = 'rgba(23, 22, 20, 0.14)';
  ctx.shadowBlur = 12 * scaleFactor;
  ctx.shadowOffsetY = 3 * scaleFactor;
  roundedRect(ctx, chosen.x, chosen.y, chosen.w, chosen.h, 8 * scaleFactor);
  ctx.fillStyle = role === 'end' ? INK : 'rgba(252, 250, 246, 0.96)';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 1.4 * scaleFactor;
  ctx.strokeStyle = role === 'end' ? INK : RULE;
  ctx.stroke();

  // Status dot inside label
  const dx = chosen.x + padX + dotR;
  const dy = chosen.y + chosen.h * 0.5;
  ctx.beginPath();
  ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
  ctx.fillStyle = role === 'start' ? INK : accentColor;
  ctx.fill();

  // Location name text
  ctx.fillStyle = role === 'end' ? PAPER : INK;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(cleanText, dx + dotR + 8 * scaleFactor, dy + 0.5 * scaleFactor);

  ctx.restore();
  placed.push(chosen);
  return chosen;
}

export interface RenderOptions {
  isExport?: boolean;
}

export function computeCameraAtTime(
  schedule: AnimationSchedule,
  timeSec: number,
  config: AnimationConfig
): CameraState {
  if (schedule.items.length === 0 || config.cameraStyle === 'overview') {
    return schedule.overviewCamera;
  }

  if (timeSec < schedule.introEndSec) {
    const p = timeSec / Math.max(0.01, schedule.introEndSec);
    return {
      centerX: schedule.overviewCamera.centerX,
      centerY: schedule.overviewCamera.centerY,
      zoom: lerp(schedule.overviewCamera.zoom - 0.8, schedule.overviewCamera.zoom, easeOutCubic(p)),
    };
  }

  if (timeSec >= schedule.finaleStartSec) {
    const last = schedule.items[schedule.items.length - 1];
    const transDur = Math.min(1.4, (schedule.totalDurationSec - schedule.finaleStartSec) * 0.5);
    const p = Math.min(1, (timeSec - schedule.finaleStartSec) / Math.max(0.2, transDur));
    return interpolateCameraCinematic(last.camera, schedule.overviewCamera, p);
  }

  for (let i = 0; i < schedule.items.length; i++) {
    const item = schedule.items[i];
    if (timeSec >= item.startSec && timeSec < item.endSec) {
      const prevCam = i === 0 ? schedule.overviewCamera : schedule.items[i - 1].camera;
      const moveDur = Math.max(0.18, Math.min(0.75, (item.endSec - item.startSec) * 0.42));
      const p = Math.min(1, (timeSec - item.startSec) / moveDur);
      return interpolateCameraCinematic(prevCam, item.camera, p);
    }
  }

  return schedule.overviewCamera;
}

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number,
  timeline: ParsedTimeline,
  schedule: AnimationSchedule,
  config: AnimationConfig,
  tileCache: TileCache,
  options: RenderOptions = {}
) {
  const t = Math.max(0, Math.min(schedule.totalDurationSec, timeSec));
  const styleDef = TILE_STYLES[config.tileStyle];
  const cam = computeCameraAtTime(schedule, t, config);
  const scaleFactor = Math.min(width, height) / 1080;

  ctx.save();
  ctx.filter = 'none';

  // 1) Base OpenStreetMap tiles (drawn via isolated tile buffer so filters never leak)
  tileCache.drawTiles(ctx, config.tileStyle, cam.centerX, cam.centerY, cam.zoom, width, height);

  // Subtle soft archival wash so colored routes & typography pop effortlessly
  ctx.fillStyle = 'rgba(250, 248, 244, 0.14)';
  ctx.fillRect(0, 0, width, height);

  // 2) Preview-only privacy zone rings (never drawn in exported video!)
  if (
    !options.isExport &&
    config.hidePrivacyZones &&
    config.showPrivacyRingPreview &&
    timeline.privacyZones.length > 0
  ) {
    for (const pz of timeline.privacyZones) {
      const w = latLngToWorld(pz.lat, pz.lng);
      const s = worldToScreen(w.x, w.y, cam.centerX, cam.centerY, cam.zoom, width, height);
      const latRad = (pz.lat * Math.PI) / 180;
      const metersPerPx = (156543.03392 * Math.cos(latRad)) / Math.pow(2, cam.zoom);
      const rPx = (config.privacyRadiusKm * 1000) / Math.max(0.1, metersPerPx);
      ctx.save();
      ctx.beginPath();
      ctx.arc(s.x, s.y, Math.max(12, rPx), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(200, 75, 49, 0.13)';
      ctx.fill();
      ctx.setLineDash([7 * scaleFactor, 6 * scaleFactor]);
      ctx.strokeStyle = 'rgba(200, 75, 49, 0.8)';
      ctx.lineWidth = 2.2 * scaleFactor;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3) Determine active trip & animated odometer
  let activeItem: TripScheduleItem | null = null;
  let activeDrawProgress = 0;
  let currentKm = 0;
  const isIntro = t < schedule.introEndSec;
  const isFinale = t >= schedule.finaleStartSec;

  if (isIntro) {
    currentKm = 0;
  } else if (isFinale) {
    currentKm = schedule.totalDistanceKm;
  } else {
    for (const item of schedule.items) {
      if (t >= item.startSec && t < item.endSec) {
        activeItem = item;
        const rawP = (t - item.drawStartSec) / Math.max(0.05, item.drawEndSec - item.drawStartSec);
        activeDrawProgress = easeOutCubic(Math.max(0, Math.min(1, rawP)));
        currentKm = lerp(item.startKmCumulative, item.endKmCumulative, activeDrawProgress);
        break;
      }
      if (t >= item.endSec) {
        currentKm = item.endKmCumulative;
      }
    }
  }

  // 4) Completed trips — crisp white-cased cartographic lines
  const baseLineW = config.lineWidth * scaleFactor;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const item of schedule.items) {
    const completed = isFinale || t >= item.endSec;
    if (!completed) continue;
    const color = resolveTripColor(item, config);
    const alpha = isFinale ? 0.94 : config.trailPersistence;
    if (alpha <= 0.01) continue;

    ctx.save();
    ctx.globalAlpha = alpha;
    // White casing makes lines read crisply over dense street networks
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.lineWidth = baseLineW * (isFinale ? 1.55 : 1.25);
    drawPolyline(ctx, item.displayPoints, item.displayPoints.length - 1, null, cam, width, height);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = baseLineW * (isFinale ? 0.95 : 0.72);
    if (item.trip.mode === 'FLYING') {
      ctx.setLineDash([12 * scaleFactor, 9 * scaleFactor]);
    }
    drawPolyline(ctx, item.displayPoints, item.displayPoints.length - 1, null, cam, width, height);
    ctx.stroke();
    ctx.setLineDash([]);

    if (isFinale) {
      const endPt = item.displayPoints[item.displayPoints.length - 1];
      const wEnd = latLngToWorld(endPt.lat, endPt.lng);
      const sEnd = worldToScreen(wEnd.x, wEnd.y, cam.centerX, cam.centerY, cam.zoom, width, height);
      ctx.beginPath();
      ctx.arc(sEnd.x, sEnd.y, 6 * scaleFactor, 0, Math.PI * 2);
      ctx.fillStyle = PAPER;
      ctx.fill();
      ctx.lineWidth = 2.5 * scaleFactor;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5) Active trip route + start/stop pins (callouts drawn after paper vignette so text stays 100% sharp)
  let activeCalloutInfo: {
    startName: string;
    endName: string;
    ss: { x: number; y: number };
    se: { x: number; y: number };
    color: string;
  } | null = null;
  if (activeItem) {
    const color = resolveTripColor(activeItem, config);
    const startPt = activeItem.displayPoints[0];
    const endPt = activeItem.displayPoints[activeItem.displayPoints.length - 1];
    const ws = latLngToWorld(startPt.lat, startPt.lng);
    const ss = worldToScreen(ws.x, ws.y, cam.centerX, cam.centerY, cam.zoom, width, height);
    const we = latLngToWorld(endPt.lat, endPt.lng);
    const se = worldToScreen(we.x, we.y, cam.centerX, cam.centerY, cam.zoom, width, height);
    activeCalloutInfo = {
      startName: activeItem.trip.startName,
      endName: activeItem.trip.endName,
      ss,
      se,
      color,
    };

    const sample = samplePathAtProgress(activeItem.displayPoints, activeItem.cumDist, activeDrawProgress);
    const wh = latLngToWorld(sample.point.lat, sample.point.lng);
    const headScreen = worldToScreen(wh.x, wh.y, cam.centerX, cam.centerY, cam.zoom, width, height);

    // Subtle dotted preview line of the full route ahead
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = baseLineW * 0.6;
    ctx.setLineDash([6 * scaleFactor, 8 * scaleFactor]);
    drawPolyline(ctx, activeItem.displayPoints, activeItem.displayPoints.length - 1, null, cam, width, height);
    ctx.stroke();
    ctx.restore();

    // Drawn active route with crisp paper casing + subtle contact shadow
    if (activeDrawProgress > 0.002) {
      ctx.save();
      ctx.shadowColor = 'rgba(23, 22, 20, 0.22)';
      ctx.shadowBlur = 10 * scaleFactor;
      ctx.shadowOffsetY = 3 * scaleFactor;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = baseLineW * 2.05;
      drawPolyline(ctx, activeItem.displayPoints, sample.lastIndex, sample.point, cam, width, height);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = baseLineW * 1.15;
      if (activeItem.trip.mode === 'FLYING') {
        ctx.setLineDash([14 * scaleFactor, 9 * scaleFactor]);
      }
      drawPolyline(ctx, activeItem.displayPoints, sample.lastIndex, sample.point, cam, width, height);
      ctx.stroke();
      ctx.restore();
    }

    // Start pin (deep ink)
    ctx.save();
    ctx.beginPath();
    ctx.arc(ss.x, ss.y, 11 * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 3 * scaleFactor;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ss.x, ss.y, 4.5 * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.restore();

    // Destination ghost pin (fills as traveler arrives)
    ctx.save();
    ctx.beginPath();
    ctx.arc(se.x, se.y, 9.5 * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = activeDrawProgress > 0.96 ? color : 'rgba(255,255,255,0.92)';
    ctx.fill();
    ctx.lineWidth = 2.6 * scaleFactor;
    ctx.strokeStyle = activeDrawProgress > 0.96 ? '#FFFFFF' : color;
    ctx.stroke();
    ctx.restore();

    // Moving traveler beacon with subtle crisp ring
    const pulse = (Math.sin(t * 9) + 1) * 0.5;
    ctx.save();
    ctx.beginPath();
    ctx.arc(headScreen.x, headScreen.y, (18 + pulse * 8) * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = color + '28';
    ctx.fill();

    ctx.shadowColor = 'rgba(23, 22, 20, 0.25)';
    ctx.shadowBlur = 8 * scaleFactor;
    ctx.beginPath();
    ctx.arc(headScreen.x, headScreen.y, 11.5 * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 4.5 * scaleFactor;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();
  }

  // 6) Soft archival paper edge gradients for clean editorial legibility
  if (config.showVignette) {
    const topGrad = ctx.createLinearGradient(0, 0, 0, height * 0.27);
    topGrad.addColorStop(0, 'rgba(246, 243, 236, 0.94)');
    topGrad.addColorStop(0.55, 'rgba(246, 243, 236, 0.65)');
    topGrad.addColorStop(1, 'rgba(246, 243, 236, 0)');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, width, height * 0.27);

    const botGrad = ctx.createLinearGradient(0, height * 0.72, 0, height);
    botGrad.addColorStop(0, 'rgba(246, 243, 236, 0)');
    botGrad.addColorStop(0.45, 'rgba(246, 243, 236, 0.72)');
    botGrad.addColorStop(1, 'rgba(246, 243, 236, 0.96)');
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, height * 0.72, width, height * 0.28);
  }

  // 6b) Start & stop location callout labels rendered ABOVE paper fades for 100% crispness
  const placedLabels: PlacedRect[] = [];
  if (activeCalloutInfo && config.showStopLabels) {
    const { startName, endName, ss, se, color } = activeCalloutInfo;
    const startBelow = ss.y >= se.y;
    drawStopCallout(
      ctx,
      startName,
      ss.x,
      ss.y,
      color,
      scaleFactor,
      width,
      height,
      'start',
      startBelow,
      placedLabels
    );
    if (endName && endName !== startName) {
      drawStopCallout(
        ctx,
        endName,
        se.x,
        se.y,
        color,
        scaleFactor,
        width,
        height,
        'end',
        !startBelow,
        placedLabels
      );
    }
  }

  // On finale: draw deduplicated key hub labels across the full overview map
  if (isFinale && config.showStopLabels) {
    const hubCounts = new Map<string, { name: string; pt: GeoPoint; count: number; color: string }>();
    for (const item of schedule.items) {
      const c = resolveTripColor(item, config);
      const s = item.displayPoints[0];
      const e = item.displayPoints[item.displayPoints.length - 1];
      for (const [name, pt] of [
        [item.trip.startName, s],
        [item.trip.endName, e],
      ] as Array<[string, GeoPoint]>) {
        if (!name) continue;
        const prev = hubCounts.get(name);
        if (prev) prev.count++;
        else hubCounts.set(name, { name, pt, count: 1, color: c });
      }
    }
    const hubs = Array.from(hubCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    for (const hub of hubs) {
      const w = latLngToWorld(hub.pt.lat, hub.pt.lng);
      const s = worldToScreen(w.x, w.y, cam.centerX, cam.centerY, cam.zoom, width, height);
      drawStopCallout(
        ctx,
        hub.name,
        s.x,
        s.y,
        hub.color,
        scaleFactor,
        width,
        height,
        'hub',
        false,
        placedLabels
      );
    }
  }

  // 7) Editorial HUD: Serif title + Monospace KM odometer
  const safePadX = 64 * scaleFactor;
  const topY = config.aspectRatio === '9:16' ? 108 * scaleFactor : 54 * scaleFactor;

  if (config.title || config.subtitle) {
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    if (config.subtitle) {
      ctx.fillStyle = STONE;
      ctx.font = `600 ${Math.round(20 * scaleFactor)}px "Inter", system-ui, sans-serif`;
      ctx.fillText(config.subtitle.toUpperCase(), safePadX, topY);
    }
    if (config.title) {
      ctx.fillStyle = INK;
      ctx.font = `400 ${Math.round(88 * scaleFactor)}px "Instrument Serif", Georgia, serif`;
      ctx.fillText(config.title, safePadX, topY + (config.subtitle ? 24 * scaleFactor : 0));
    }
    ctx.restore();
  }

  if (config.showKmCounter) {
    ctx.save();
    const kmValueStr = formatKm(currentKm);
    const accentColor = activeItem ? resolveTripColor(activeItem, config) : '#C84B31';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    const kmX = width - safePadX;
    const kmY = topY + 2 * scaleFactor;

    ctx.fillStyle = STONE;
    ctx.font = `600 ${Math.round(19 * scaleFactor)}px "Inter", system-ui, sans-serif`;
    ctx.fillText('DISTANCE (KM)', kmX, kmY);

    ctx.fillStyle = INK;
    ctx.font = `600 ${Math.round(62 * scaleFactor)}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.fillText(kmValueStr, kmX, kmY + 28 * scaleFactor);

    const measuredW = Math.min(260 * scaleFactor, ctx.measureText(kmValueStr).width);
    ctx.fillStyle = accentColor;
    ctx.fillRect(kmX - measuredW, kmY + 102 * scaleFactor, measuredW, 4 * scaleFactor);
    ctx.restore();
  }

  // 8) Intro hero editorial title card
  if (isIntro) {
    const p = t / Math.max(0.01, schedule.introEndSec);
    const fadeIn = easeOutCubic(Math.min(1, p * 2.4));
    const fadeOut = p > 0.66 ? 1 - easeInOutCubic((p - 0.66) / 0.34) : 1;
    const alpha = fadeIn * fadeOut;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(246, 243, 236, 0.84)';
    ctx.fillRect(0, 0, width, height);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const scalePop = lerp(0.95, 1.0, easeOutQuart(Math.min(1, p * 2)));
    ctx.translate(width * 0.5, height * 0.48);
    ctx.scale(scalePop, scalePop);

    ctx.fillStyle = STONE;
    ctx.font = `600 ${Math.round(23 * scaleFactor)}px "Inter", system-ui, sans-serif`;
    ctx.fillText(config.subtitle ? config.subtitle.toUpperCase() : 'TRAVEL ATLAS', 0, -90 * scaleFactor);

    ctx.fillStyle = INK;
    ctx.font = `400 ${Math.round(160 * scaleFactor)}px "Instrument Serif", Georgia, serif`;
    ctx.fillText(config.title || '2026', 0, 8 * scaleFactor);

    // Delicate terracotta rule
    ctx.fillStyle = '#C84B31';
    ctx.fillRect(-52 * scaleFactor, 86 * scaleFactor, 104 * scaleFactor, 3 * scaleFactor);

    ctx.fillStyle = INK;
    ctx.font = `500 ${Math.round(25 * scaleFactor)}px "IBM Plex Mono", monospace`;
    ctx.fillText(
      `${schedule.items.length} TRIPS  ·  ${formatKm(schedule.totalDistanceKm)} KM`,
      0,
      128 * scaleFactor
    );
    ctx.restore();
  }

  // 9) Active trip editorial caption card at bottom
  if (activeItem && (config.showTripLabels || config.showDateBadge)) {
    const color = resolveTripColor(activeItem, config);
    const localT = t - activeItem.startSec;
    const enter = easeOutCubic(Math.min(1, localT / 0.24));
    const exit = activeItem.endSec - t < 0.14 ? Math.max(0, (activeItem.endSec - t) / 0.14) : 1;
    const alpha = Math.min(enter, exit);
    const slideY = (1 - enter) * 16 * scaleFactor;

    const cardH = 112 * scaleFactor;
    const cardY = height - (config.aspectRatio === '9:16' ? 214 : 150) * scaleFactor + slideY;
    const maxCardW = width - safePadX * 2;
    const cardX = safePadX;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowColor = 'rgba(23, 22, 20, 0.12)';
    ctx.shadowBlur = 22 * scaleFactor;
    ctx.shadowOffsetY = 6 * scaleFactor;
    roundedRect(ctx, cardX, cardY, maxCardW, cardH, 16 * scaleFactor);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.5 * scaleFactor;
    ctx.strokeStyle = RULE;
    ctx.stroke();

    // Accent strip along left inner edge
    roundedRect(ctx, cardX + 20 * scaleFactor, cardY + 24 * scaleFactor, 6 * scaleFactor, cardH - 48 * scaleFactor, 3 * scaleFactor);
    ctx.fillStyle = color;
    ctx.fill();

    const textX = cardX + 44 * scaleFactor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = INK;
    ctx.font = `600 ${Math.round(31 * scaleFactor)}px "Inter", system-ui, sans-serif`;
    const mainText = config.showTripLabels
      ? `${activeItem.trip.startName}  →  ${activeItem.trip.endName}`
      : modeLabel(activeItem.trip.mode);
    ctx.fillText(mainText, textX, cardY + 41 * scaleFactor, maxCardW - 230 * scaleFactor);

    if (config.showDateBadge) {
      const idx = schedule.items.indexOf(activeItem) + 1;
      ctx.fillStyle = STONE;
      ctx.font = `500 ${Math.round(21 * scaleFactor)}px "Inter", system-ui, sans-serif`;
      ctx.fillText(
        `${formatDateShort(activeItem.trip.startTime)}  ·  ${modeLabel(activeItem.trip.mode)}  ·  ${idx} / ${schedule.items.length}`,
        textX,
        cardY + 76 * scaleFactor
      );
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = color;
    ctx.font = `600 ${Math.round(32 * scaleFactor)}px "IBM Plex Mono", monospace`;
    ctx.fillText(
      `+${formatKm(activeItem.displayDistanceKm * activeDrawProgress)} km`,
      cardX + maxCardW - 28 * scaleFactor,
      cardY + cardH * 0.5
    );
    ctx.restore();
  }

  // 10) Grand Finale editorial stats strip
  if (isFinale && config.showFinaleStats) {
    const localT = t - schedule.finaleStartSec;
    const p = easeOutCubic(Math.min(1, localT / 0.6));
    const cardW = width - safePadX * 2;
    const cardH = (config.aspectRatio === '9:16' ? 210 : 158) * scaleFactor;
    const cardX = safePadX;
    const cardY = height - cardH - (config.aspectRatio === '9:16' ? 120 : 72) * scaleFactor + (1 - p) * 20 * scaleFactor;

    ctx.save();
    ctx.globalAlpha = p;
    ctx.shadowColor = 'rgba(23, 22, 20, 0.12)';
    ctx.shadowBlur = 24 * scaleFactor;
    ctx.shadowOffsetY = 6 * scaleFactor;
    roundedRect(ctx, cardX, cardY, cardW, cardH, 16 * scaleFactor);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.5 * scaleFactor;
    ctx.strokeStyle = RULE;
    ctx.stroke();

    const cols = [
      { label: 'TOTAL DISTANCE', value: `${formatKm(schedule.totalDistanceKm)} km` },
      { label: 'TRIPS', value: `${schedule.items.length}` },
      { label: 'ACTIVE DAYS', value: `${schedule.activeDays}` },
      { label: 'TOP MODE', value: modeLabel(schedule.topMode) },
    ];

    if (config.aspectRatio === '9:16') {
      const colW = cardW / 2;
      const rowH = cardH / 2;
      // Clean hairline cross divider
      ctx.strokeStyle = '#ECE7DD';
      ctx.lineWidth = 1.5 * scaleFactor;
      ctx.beginPath();
      ctx.moveTo(cardX + colW, cardY + 24 * scaleFactor);
      ctx.lineTo(cardX + colW, cardY + cardH - 24 * scaleFactor);
      ctx.moveTo(cardX + 28 * scaleFactor, cardY + rowH);
      ctx.lineTo(cardX + cardW - 28 * scaleFactor, cardY + rowH);
      ctx.stroke();

      cols.forEach((c, idx) => {
        const cx = cardX + (idx % 2) * colW + 34 * scaleFactor;
        const cy = cardY + Math.floor(idx / 2) * rowH + rowH * 0.5;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = STONE;
        ctx.font = `600 ${Math.round(17 * scaleFactor)}px "Inter", system-ui, sans-serif`;
        ctx.fillText(c.label, cx, cy - 18 * scaleFactor);
        ctx.fillStyle = idx === 0 ? '#C84B31' : INK;
        ctx.font = `600 ${Math.round(33 * scaleFactor)}px "IBM Plex Mono", "Inter", sans-serif`;
        ctx.fillText(c.value, cx, cy + 19 * scaleFactor);
      });
    } else {
      const colW = cardW / cols.length;
      cols.forEach((c, idx) => {
        if (idx > 0) {
          ctx.strokeStyle = '#ECE7DD';
          ctx.lineWidth = 1.5 * scaleFactor;
          ctx.beginPath();
          ctx.moveTo(cardX + idx * colW, cardY + 28 * scaleFactor);
          ctx.lineTo(cardX + idx * colW, cardY + cardH - 28 * scaleFactor);
          ctx.stroke();
        }
        const cx = cardX + idx * colW + colW * 0.5;
        const cy = cardY + cardH * 0.5;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = STONE;
        ctx.font = `600 ${Math.round(17 * scaleFactor)}px "Inter", system-ui, sans-serif`;
        ctx.fillText(c.label, cx, cy - 19 * scaleFactor);
        ctx.fillStyle = idx === 0 ? '#C84B31' : INK;
        ctx.font = `600 ${Math.round(31 * scaleFactor)}px "IBM Plex Mono", "Inter", sans-serif`;
        ctx.fillText(c.value, cx, cy + 19 * scaleFactor);
      });
    }
    ctx.restore();
  }

  // 11) Minimal editorial progress hairline
  if (config.showProgressBar) {
    const barH = 5 * scaleFactor;
    const barY = height - (config.aspectRatio === '9:16' ? 76 : 38) * scaleFactor;
    const barW = width - safePadX * 2;
    const progress = t / Math.max(0.01, schedule.totalDurationSec);

    ctx.save();
    roundedRect(ctx, safePadX, barY, barW, barH, barH * 0.5);
    ctx.fillStyle = 'rgba(23, 22, 20, 0.14)';
    ctx.fill();

    for (const item of schedule.items) {
      const x0 = safePadX + (item.startSec / schedule.totalDurationSec) * barW;
      const x1 = safePadX + (Math.min(item.endSec, t) / schedule.totalDurationSec) * barW;
      if (x1 <= x0) continue;
      ctx.fillStyle = resolveTripColor(item, config);
      roundedRect(ctx, x0, barY, Math.max(2, x1 - x0), barH, barH * 0.5);
      ctx.fill();
    }

    const px = safePadX + progress * barW;
    ctx.beginPath();
    ctx.arc(px, barY + barH * 0.5, 7 * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.restore();
  }

  // 12) Discreet privacy mark & mandatory OSM attribution
  ctx.save();
  const attrY = height - (config.aspectRatio === '9:16' ? 34 : 18) * scaleFactor;
  ctx.font = `500 ${Math.round(17 * scaleFactor)}px "Inter", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';

  ctx.textAlign = 'right';
  ctx.fillStyle = STONE;
  ctx.fillText(styleDef.attribution, width - safePadX, attrY);

  if (config.hidePrivacyZones && timeline.privacyZones.length > 0) {
    ctx.textAlign = 'left';
    ctx.fillStyle = STONE;
    ctx.fillText('Home & Work masked', safePadX, attrY);
  }
  ctx.restore();

  ctx.restore();
}
