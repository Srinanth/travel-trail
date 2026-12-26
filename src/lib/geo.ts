import type { GeoBounds, GeoPoint } from '../types';

const EARTH_RADIUS_KM = 6371.0088;
const DEG2RAD = Math.PI / 180;
const MAX_LAT = 85.0511287798;

export function clampLat(lat: number): number {
  return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

/** Projects lat/lng to normalized Web Mercator world coordinates in [0, 1]. */
export function latLngToWorld(lat: number, lng: number): { x: number; y: number } {
  const clamped = clampLat(lat);
  const sinLat = Math.sin(clamped * DEG2RAD);
  const x = (lng + 180) / 360;
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return { x, y };
}

export function worldToLatLng(x: number, y: number): { lat: number; lng: number } {
  const lng = x * 360 - 180;
  const n = Math.PI - 2 * Math.PI * y;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lng };
}

/** Projects a world coordinate to canvas pixel coordinates given camera & viewport. */
export function worldToScreen(
  wx: number,
  wy: number,
  cameraX: number,
  cameraY: number,
  zoom: number,
  width: number,
  height: number
): { x: number; y: number } {
  const scale = 256 * Math.pow(2, zoom);
  return {
    x: (wx - cameraX) * scale + width * 0.5,
    y: (wy - cameraY) * scale + height * 0.5,
  };
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = (b.lat - a.lat) * DEG2RAD;
  const dLng = (b.lng - a.lng) * DEG2RAD;
  const lat1 = a.lat * DEG2RAD;
  const lat2 = b.lat * DEG2RAD;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function buildCumulativeDistances(points: GeoPoint[]): number[] {
  const cum: number[] = new Array(points.length);
  if (points.length === 0) return cum;
  cum[0] = 0;
  for (let i = 1; i < points.length; i++) {
    cum[i] = cum[i - 1] + haversineKm(points[i - 1], points[i]);
  }
  return cum;
}

export function computeBounds(points: GeoPoint[]): GeoBounds {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  if (!isFinite(minLat)) {
    return { minLat: 0, maxLat: 0, minLng: 0, maxLng: 0 };
  }
  return { minLat, maxLat, minLng, maxLng };
}

export function mergeBounds(list: GeoBounds[]): GeoBounds {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const b of list) {
    if (b.minLat < minLat) minLat = b.minLat;
    if (b.maxLat > maxLat) maxLat = b.maxLat;
    if (b.minLng < minLng) minLng = b.minLng;
    if (b.maxLng > maxLng) maxLng = b.maxLng;
  }
  if (!isFinite(minLat)) {
    return { minLat: 0, maxLat: 0, minLng: 0, maxLng: 0 };
  }
  return { minLat, maxLat, minLng, maxLng };
}

export function fitBoundsCamera(
  bounds: GeoBounds,
  width: number,
  height: number,
  paddingTop = 220,
  paddingBottom = 260,
  paddingSide = 90,
  minZoom = 2.5,
  maxZoom = 14.5
): { centerX: number; centerY: number; zoom: number } {
  const nw = latLngToWorld(bounds.maxLat, bounds.minLng);
  const se = latLngToWorld(bounds.minLat, bounds.maxLng);

  const spanX = Math.max(se.x - nw.x, 1e-5);
  const spanY = Math.max(se.y - nw.y, 1e-5);

  const availW = Math.max(width - paddingSide * 2, 120);
  const availH = Math.max(height - paddingTop - paddingBottom, 120);

  const zoomX = Math.log2(availW / (256 * spanX));
  const zoomY = Math.log2(availH / (256 * spanY));
  const zoom = Math.max(minZoom, Math.min(maxZoom, Math.min(zoomX, zoomY)));

  const midX = (nw.x + se.x) * 0.5;
  const midY = (nw.y + se.y) * 0.5;

  // Offset center slightly so the route sits centered inside the padded safe box
  const scale = 256 * Math.pow(2, zoom);
  const offsetPxY = (paddingTop - paddingBottom) * 0.5;
  const centerY = midY - offsetPxY / scale;

  return { centerX: midX, centerY, zoom };
}

/** Simple perpendicular distance in world units for Douglas-Peucker simplification. */
function perpDistSq(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (dx === 0 && dy === 0) {
    dx = p.x - a.x;
    dy = p.y - a.y;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return (p.x - px) * (p.x - px) + (p.y - py) * (p.y - py);
}

/** Simplifies dense GPS tracks without losing curves. */
export function simplifyPath(points: GeoPoint[], maxPoints = 180): GeoPoint[] {
  if (points.length <= maxPoints) return points;
  const projected = points.map((p) => latLngToWorld(p.lat, p.lng));
  const totalDist =
    points.length > 1
      ? Math.max(
          Math.abs(projected[points.length - 1].x - projected[0].x),
          Math.abs(projected[points.length - 1].y - projected[0].y),
          1e-4
        )
      : 1e-4;
  let tol = totalDist / 350;

  const dp = (tolerance: number): GeoPoint[] => {
    const tolSq = tolerance * tolerance;
    const keep = new Uint8Array(points.length);
    keep[0] = 1;
    keep[points.length - 1] = 1;
    const stack: Array<[number, number]> = [[0, points.length - 1]];
    while (stack.length > 0) {
      const [start, end] = stack.pop()!;
      let maxD = 0;
      let idx = -1;
      for (let i = start + 1; i < end; i++) {
        const d = perpDistSq(projected[i], projected[start], projected[end]);
        if (d > maxD) {
          maxD = d;
          idx = i;
        }
      }
      if (maxD > tolSq && idx !== -1) {
        keep[idx] = 1;
        stack.push([start, idx], [idx, end]);
      }
    }
    const out: GeoPoint[] = [];
    for (let i = 0; i < points.length; i++) {
      if (keep[i]) out.push(points[i]);
    }
    return out;
  };

  let result = dp(tol);
  let guard = 0;
  while (result.length > maxPoints && guard < 8) {
    tol *= 1.65;
    result = dp(tol);
    guard++;
  }
  return result;
}

/** Generates a gentle great-circle arc when a flight/long trip has only 2 endpoints. */
export function densifyArcIfSparse(points: GeoPoint[], isFlight: boolean): GeoPoint[] {
  if (points.length !== 2) return points;
  const dist = haversineKm(points[0], points[1]);
  if (dist < 25 && !isFlight) return points;
  const steps = Math.min(48, Math.max(12, Math.round(dist / 25)));
  const a = points[0];
  const b = points[1];
  const out: GeoPoint[] = [];
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const arcLift = isFlight ? Math.min(0.18, 0.08 + dist / 40000) : 0.03;
  // Normal perpendicular vector for subtle visual arc on long flights
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const bump = Math.sin(Math.PI * t) * len * arcLift;
    out.push({
      lat: a.lat + dy * t + ny * bump,
      lng: a.lng + dx * t + nx * bump,
    });
  }
  return out;
}

/**
 * Returns the interpolated point along a path at normalized progress [0..1]
 * weighted by actual distance so dot speed stays visually steady.
 */
export function samplePathAtProgress(
  points: GeoPoint[],
  cumDist: number[],
  progress: number
): { point: GeoPoint; lastIndex: number; distanceSoFar: number; headingRad: number } {
  const n = points.length;
  if (n === 0) {
    return { point: { lat: 0, lng: 0 }, lastIndex: 0, distanceSoFar: 0, headingRad: 0 };
  }
  if (n === 1) {
    return { point: points[0], lastIndex: 0, distanceSoFar: 0, headingRad: 0 };
  }
  const total = cumDist[n - 1] || 0;
  const clamped = Math.max(0, Math.min(1, progress));
  const target = total * clamped;

  if (total === 0) {
    const fIdx = clamped * (n - 1);
    const i = Math.min(n - 2, Math.floor(fIdx));
    const localT = fIdx - i;
    const p0 = points[i];
    const p1 = points[i + 1];
    const w0 = latLngToWorld(p0.lat, p0.lng);
    const w1 = latLngToWorld(p1.lat, p1.lng);
    return {
      point: { lat: p0.lat + (p1.lat - p0.lat) * localT, lng: p0.lng + (p1.lng - p0.lng) * localT },
      lastIndex: i,
      distanceSoFar: 0,
      headingRad: Math.atan2(w1.y - w0.y, w1.x - w0.x),
    };
  }

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumDist[mid] <= target) lo = mid;
    else hi = mid;
  }

  const segStart = cumDist[lo];
  const segLen = Math.max(cumDist[lo + 1] - segStart, 1e-9);
  const localT = Math.max(0, Math.min(1, (target - segStart) / segLen));
  const p0 = points[lo];
  const p1 = points[lo + 1];
  const w0 = latLngToWorld(p0.lat, p0.lng);
  const w1 = latLngToWorld(p1.lat, p1.lng);

  return {
    point: {
      lat: p0.lat + (p1.lat - p0.lat) * localT,
      lng: p0.lng + (p1.lng - p0.lng) * localT,
    },
    lastIndex: lo,
    distanceSoFar: target,
    headingRad: Math.atan2(w1.y - w0.y, w1.x - w0.x),
  };
}

export function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - x, 3);
}

export function easeOutQuart(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - x, 4);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function formatKm(km: number): string {
  if (km >= 1000) {
    return Math.round(km).toLocaleString('en-US');
  }
  if (km >= 100) {
    return Math.round(km).toString();
  }
  return km.toFixed(1);
}

export function formatDateShort(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatMonthYear(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function modeLabel(mode: string): string {
  switch (mode) {
    case 'IN_TRAIN':
      return 'Train';
    case 'FLYING':
      return 'Flight';
    case 'IN_BUS':
      return 'Bus';
    case 'IN_PASSENGER_VEHICLE':
      return 'Drive';
    case 'MOTORCYCLING':
      return 'Motorcycle';
    case 'CYCLING':
      return 'Cycling';
    case 'WALKING':
      return 'Walk';
    case 'RUNNING':
      return 'Run';
    case 'IN_SUBWAY':
      return 'Metro';
    case 'IN_TRAM':
      return 'Tram';
    case 'IN_FERRY':
      return 'Ferry';
    default:
      return 'Trip';
  }
}

export function modeGlyph(mode: string): string {
  switch (mode) {
    case 'IN_TRAIN':
      return '🚆';
    case 'FLYING':
      return '✈️';
    case 'IN_BUS':
      return '🚌';
    case 'IN_PASSENGER_VEHICLE':
      return '🚗';
    case 'MOTORCYCLING':
      return '🏍️';
    case 'CYCLING':
      return '🚴';
    case 'WALKING':
      return '🚶';
    case 'RUNNING':
      return '🏃';
    case 'IN_SUBWAY':
      return '🚇';
    case 'IN_TRAM':
      return '🚊';
    case 'IN_FERRY':
      return '⛴️';
    default:
      return '📍';
  }
}

/** Refined print-atlas cartographic route palette — high contrast on light OSM maps. */
export const TRIP_PALETTE = [
  '#C84B31', // Terracotta
  '#235789', // Atlas Cobalt
  '#2E7D5B', // Forest Sage
  '#B87314', // Warm Ochre
  '#7B3F61', // Mulberry Plum
  '#1F7A8C', // Sea Teal
  '#9E2A2B', // Brick Crimson
  '#4A5899', // Slate Indigo
  '#5D732E', // Olive Moss
  '#A65336', // Burnt Sienna
  '#2F4858', // Deep Fjord
  '#8C4A7E', // Dusty Fig
];

export const MODE_COLORS: Record<string, string> = {
  FLYING: '#235789',
  IN_TRAIN: '#C84B31',
  IN_BUS: '#B87314',
  IN_PASSENGER_VEHICLE: '#2E7D5B',
  MOTORCYCLING: '#A65336',
  CYCLING: '#5D732E',
  WALKING: '#7B3F61',
  RUNNING: '#9E2A2B',
  IN_SUBWAY: '#1F7A8C',
  IN_TRAM: '#4A5899',
  IN_FERRY: '#2F4858',
  UNKNOWN: '#5C5953',
};
