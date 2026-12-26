import type {
  GeoPoint,
  ParsedTimeline,
  PrivacyZone,
  TimelineTrip,
  TravelMode,
} from '../types';
import {
  buildCumulativeDistances,
  computeBounds,
  densifyArcIfSparse,
  formatDateShort,
  haversineKm,
  modeLabel,
  simplifyPath,
  TRIP_PALETTE,
} from './geo';
import { buildRouteTitle, resolveOfflinePlaceName } from './geocoder';

/**
 * Parses Google Maps coordinate string formats:
 *  - "12.9716°, 77.5946°"  (Android/iOS on-device Timeline.json)
 *  - "geo:12.9716,77.5946"  (Alternate on-device export)
 *  - "12.9716, 77.5946"     (Plain comma pair)
 */
export function parseLatLngString(raw: unknown): GeoPoint | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^geo:/i, '').replace(/°/g, '');
  const parts = cleaned.split(',');
  if (parts.length < 2) return null;
  const lat = Number.parseFloat(parts[0].trim());
  const lng = Number.parseFloat(parts[1].trim());
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

function normalizeMode(raw: unknown): TravelMode {
  if (typeof raw !== 'string') return 'UNKNOWN';
  const t = raw.toUpperCase();
  if (t.includes('FLY')) return 'FLYING';
  if (t.includes('HIGH_SPEED_TRAIN') || t.includes('COMMUTER_TRAIN') || t.includes('RAIL') || t.includes('TRAIN'))
    return 'IN_TRAIN';
  if (t.includes('SUBWAY')) return 'IN_SUBWAY';
  if (t.includes('TRAM')) return 'IN_TRAM';
  if (t.includes('BUS')) return 'IN_BUS';
  if (t.includes('MOTORCYCL')) return 'MOTORCYCLING';
  if (t.includes('CYCL') || t.includes('BIKE')) return 'CYCLING';
  if (t.includes('WALK')) return 'WALKING';
  if (t.includes('RUN')) return 'RUNNING';
  if (t.includes('FERRY') || t.includes('BOAT')) return 'IN_FERRY';
  if (t.includes('VEHICLE') || t.includes('CAR') || t.includes('DRIV') || t.includes('TAXI') || t.includes('ROAD'))
    return 'IN_PASSENGER_VEHICLE';
  return 'UNKNOWN';
}

function isNearAny(p: GeoPoint, list: PrivacyZone[], radiusKm: number): boolean {
  for (const z of list) {
    if (haversineKm(p, { lat: z.lat, lng: z.lng }) <= radiusKm) return true;
  }
  return false;
}

function addPrivacyZone(
  zones: PrivacyZone[],
  lat: number,
  lng: number,
  kind: PrivacyZone['kind']
) {
  // Merge zones within 300m of each other
  const existing = zones.find((z) => haversineKm({ lat, lng }, { lat: z.lat, lng: z.lng }) < 0.3);
  if (existing) {
    if (kind === 'HOME' || (kind === 'WORK' && existing.kind === 'FREQUENT')) {
      existing.kind = kind;
    }
    return;
  }
  zones.push({ id: `pz-${zones.length}`, kind, lat, lng });
}

interface TimedPoint extends GeoPoint {
  time: number;
}

/** Binary search first index with points[idx].time >= targetTime. */
function lowerBoundTime(points: TimedPoint[], targetTime: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].time < targetTime) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildTripObject(
  index: number,
  mode: TravelMode,
  startTime: number,
  endTime: number,
  rawDistanceKm: number | null,
  rawPoints: GeoPoint[],
  privacyZones: PrivacyZone[] = []
): TimelineTrip | null {
  if (rawPoints.length < 2) return null;

  // Deduplicate adjacent identical coordinates
  const deduped: GeoPoint[] = [rawPoints[0]];
  for (let i = 1; i < rawPoints.length; i++) {
    const prev = deduped[deduped.length - 1];
    const curr = rawPoints[i];
    if (Math.abs(curr.lat - prev.lat) > 1e-6 || Math.abs(curr.lng - prev.lng) > 1e-6) {
      deduped.push(curr);
    }
  }
  if (deduped.length < 2) return null;

  const curved = densifyArcIfSparse(deduped, mode === 'FLYING');
  const points = simplifyPath(curved, 180);
  const cumDist = buildCumulativeDistances(points);
  const pathDistKm = cumDist[cumDist.length - 1] || 0;
  // Prefer Google's authoritative activity distance when available so GPS spikes never inflate the odometer
  const distanceKm = rawDistanceKm && rawDistanceKm > 0 ? rawDistanceKm : pathDistKm;
  if (distanceKm < 0.05) return null;

  const bounds = computeBounds(points);
  const year = new Date(startTime).getFullYear();

  const startName = resolveOfflinePlaceName(points[0], privacyZones, true, 1.0);
  const endName = resolveOfflinePlaceName(points[points.length - 1], privacyZones, true, 1.0);
  const fallbackLabel = `${modeLabel(mode)} · ${formatDateShort(startTime)}`;

  return {
    id: `trip-${index}-${startTime}`,
    label: buildRouteTitle(startName, endName, fallbackLabel),
    startName,
    endName,
    mode,
    startTime,
    endTime,
    year,
    distanceKm,
    points,
    color: TRIP_PALETTE[index % TRIP_PALETTE.length],
    enabled: true,
    cumDist,
    bounds,
  };
}

/** Parses on-device Google Maps Timeline.json export (`semanticSegments`, `rawSignals`, `userLocationProfile`). */
function parseOnDeviceFormat(data: Record<string, unknown>, fileName: string): ParsedTimeline {
  const segments = Array.isArray(data.semanticSegments) ? data.semanticSegments : [];
  const rawSignals = Array.isArray(data.rawSignals) ? data.rawSignals : [];
  const profile = (data.userLocationProfile && typeof data.userLocationProfile === 'object'
    ? data.userLocationProfile
    : {}) as Record<string, unknown>;

  const privacyZones: PrivacyZone[] = [];

  // 1) Frequent places (HOME / WORK)
  if (Array.isArray(profile.frequentPlaces)) {
    for (const fp of profile.frequentPlaces) {
      if (!fp || typeof fp !== 'object') continue;
      const obj = fp as Record<string, unknown>;
      const lbl = typeof obj.label === 'string' ? obj.label.toUpperCase() : '';
      const pt = parseLatLngString(obj.placeLocation);
      if (!pt) continue;
      if (lbl.includes('HOME')) addPrivacyZone(privacyZones, pt.lat, pt.lng, 'HOME');
      else if (lbl.includes('WORK')) addPrivacyZone(privacyZones, pt.lat, pt.lng, 'WORK');
    }
  }

  // 2) Collect all timelinePath points sorted by time, and inferred home/work visits
  const pathPoints: TimedPoint[] = [];
  let rawVisitCount = 0;
  let rawActivityCount = 0;

  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const s = seg as Record<string, unknown>;

    if (s.visit && typeof s.visit === 'object') {
      rawVisitCount++;
      const visit = s.visit as Record<string, unknown>;
      const top = (visit.topCandidate && typeof visit.topCandidate === 'object'
        ? visit.topCandidate
        : null) as Record<string, unknown> | null;
      const semType = typeof top?.semanticType === 'string' ? top.semanticType.toUpperCase() : '';
      if (semType.includes('HOME') || semType.includes('WORK')) {
        const pl = top?.placeLocation as Record<string, unknown> | undefined;
        const pt = parseLatLngString(pl?.latLng);
        if (pt) {
          addPrivacyZone(privacyZones, pt.lat, pt.lng, semType.includes('HOME') ? 'HOME' : 'WORK');
        }
      }
    }

    if (Array.isArray(s.timelinePath)) {
      for (const item of s.timelinePath) {
        if (!item || typeof item !== 'object') continue;
        const p = item as Record<string, unknown>;
        const pt = parseLatLngString(p.point);
        const t = typeof p.time === 'string' ? Date.parse(p.time) : NaN;
        if (pt && Number.isFinite(t)) {
          pathPoints.push({ lat: pt.lat, lng: pt.lng, time: t });
        }
      }
    }
  }

  // 3) Collect supplemental rawSignals position points (skip wifi/activity records for speed)
  const rawPosPoints: TimedPoint[] = [];
  for (const rs of rawSignals) {
    if (!rs || typeof rs !== 'object') continue;
    const pos = (rs as Record<string, unknown>).position as Record<string, unknown> | undefined;
    if (!pos) continue;
    const acc = typeof pos.accuracyMeters === 'number' ? pos.accuracyMeters : 999;
    if (acc > 250) continue; // ignore super noisy cell towers
    const pt = parseLatLngString(pos.LatLng ?? pos.latLng);
    const t = typeof pos.timestamp === 'string' ? Date.parse(pos.timestamp) : NaN;
    if (pt && Number.isFinite(t)) {
      rawPosPoints.push({ lat: pt.lat, lng: pt.lng, time: t });
    }
  }

  pathPoints.sort((a, b) => a.time - b.time);
  rawPosPoints.sort((a, b) => a.time - b.time);

  // 4) Build trips from activity segments using timelinePath points inside their time window
  const trips: TimelineTrip[] = [];
  const rawActivities: Array<Record<string, unknown>> = [];
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const s = seg as Record<string, unknown>;
    if (s.activity && typeof s.activity === 'object') {
      rawActivityCount++;
      rawActivities.push(s);
    }
  }

  rawActivities.sort((a, b) => {
    const ta = typeof a.startTime === 'string' ? Date.parse(a.startTime) : 0;
    const tb = typeof b.startTime === 'string' ? Date.parse(b.startTime) : 0;
    return ta - tb;
  });

  for (const seg of rawActivities) {
    const act = seg.activity as Record<string, unknown>;
    const startTime = typeof seg.startTime === 'string' ? Date.parse(seg.startTime) : NaN;
    const endTime = typeof seg.endTime === 'string' ? Date.parse(seg.endTime) : NaN;
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) continue;

    const top = act.topCandidate as Record<string, unknown> | undefined;
    const mode = normalizeMode(top?.type);
    const distMeters = typeof act.distanceMeters === 'number' ? act.distanceMeters : 0;
    const startPt = parseLatLngString((act.start as Record<string, unknown> | undefined)?.latLng);
    const endPt = parseLatLngString((act.end as Record<string, unknown> | undefined)?.latLng);

    // Gather timelinePath points in [startTime - 60s, endTime + 60s]
    const padMs = 60_000;
    const i0 = lowerBoundTime(pathPoints, startTime - padMs);
    const i1 = lowerBoundTime(pathPoints, endTime + padMs);
    const combined: TimedPoint[] = [];

    for (let i = i0; i < i1; i++) {
      combined.push(pathPoints[i]);
    }

    // Supplement with rawPosPoints if timelinePath is sparse (e.g. recent days)
    if (combined.length < 4 && rawPosPoints.length > 0) {
      const r0 = lowerBoundTime(rawPosPoints, startTime);
      const r1 = lowerBoundTime(rawPosPoints, endTime);
      for (let i = r0; i < r1; i++) {
        combined.push(rawPosPoints[i]);
      }
      combined.sort((a, b) => a.time - b.time);
    }

    // Anchor with explicit start/end points from activity, dropping impossible cell-tower spikes
    const pts: GeoPoint[] = [];
    if (startPt) pts.push({ lat: startPt.lat, lng: startPt.lng, time: startTime });
    const distKm = distMeters / 1000;
    const directKm = startPt && endPt ? haversineKm(startPt, endPt) : distKm;
    const maxEllipseKm = Math.max(directKm * 2.5, distKm * 1.45, 18);

    for (const p of combined) {
      if (startPt && endPt && distMeters > 0) {
        const detour = haversineKm(startPt, p) + haversineKm(p, endPt);
        if (detour > maxEllipseKm) continue;
      } else if (startPt && distMeters > 0) {
        if (haversineKm(startPt, p) > Math.max(distKm * 2.0, 15)) continue;
      }
      // Drop sudden impossible back-and-forth jumps inside the path
      if (pts.length > 0 && distMeters > 0) {
        const stepKm = haversineKm(pts[pts.length - 1], p);
        if (stepKm > Math.max(distKm * 0.65, 35) && combined.length > 6) continue;
      }
      pts.push({ lat: p.lat, lng: p.lng, time: p.time });
    }
    if (endPt) pts.push({ lat: endPt.lat, lng: endPt.lng, time: endTime });

    const trip = buildTripObject(
      trips.length,
      mode,
      startTime,
      endTime,
      distMeters > 0 ? distMeters / 1000 : null,
      pts,
      privacyZones
    );
    if (trip) trips.push(trip);
  }

  // Fallback: if no activity segments existed at all, cluster pathPoints by time gap (>20 min)
  if (trips.length === 0 && pathPoints.length >= 2) {
    let chunk: TimedPoint[] = [pathPoints[0]];
    const flush = () => {
      if (chunk.length >= 2) {
        const t = buildTripObject(
          trips.length,
          'UNKNOWN',
          chunk[0].time,
          chunk[chunk.length - 1].time,
          null,
          chunk
        );
        if (t) trips.push(t);
      }
      chunk = [];
    };
    for (let i = 1; i < pathPoints.length; i++) {
      if (pathPoints[i].time - pathPoints[i - 1].time > 25 * 60_000) {
        flush();
      }
      chunk.push(pathPoints[i]);
    }
    flush();
  }

  const years = Array.from(new Set(trips.map((t) => t.year))).sort((a, b) => b - a);
  const dateRange =
    trips.length > 0
      ? { start: trips[0].startTime, end: trips[trips.length - 1].endTime }
      : null;

  return {
    sourceFormat: 'on-device',
    fileName,
    years,
    trips,
    privacyZones,
    rawVisitCount,
    rawActivityCount,
    rawPathPointCount: pathPoints.length + rawPosPoints.length,
    dateRange,
  };
}

/** Parses legacy Google Takeout Semantic Location History (`timelineObjects`). */
function parseSemanticTakeout(data: Record<string, unknown>, fileName: string): ParsedTimeline {
  const objects = Array.isArray(data.timelineObjects) ? data.timelineObjects : [];
  const privacyZones: PrivacyZone[] = [];
  const trips: TimelineTrip[] = [];
  let rawVisitCount = 0;
  let rawActivityCount = 0;
  let rawPathPointCount = 0;

  const parseE7 = (obj: Record<string, unknown> | undefined): GeoPoint | null => {
    if (!obj) return null;
    const latE7 = obj.latitudeE7 ?? obj.latE7;
    const lngE7 = obj.longitudeE7 ?? obj.lngE7;
    if (typeof latE7 !== 'number' || typeof lngE7 !== 'number') return null;
    return { lat: latE7 / 1e7, lng: lngE7 / 1e7 };
  };

  for (const item of objects) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;

    if (rec.placeVisit && typeof rec.placeVisit === 'object') {
      rawVisitCount++;
      const pv = rec.placeVisit as Record<string, unknown>;
      const loc = pv.location as Record<string, unknown> | undefined;
      const sem = typeof loc?.semanticType === 'string' ? loc.semanticType.toUpperCase() : '';
      if (sem.includes('HOME') || sem.includes('WORK')) {
        const pt = parseE7(loc);
        if (pt) addPrivacyZone(privacyZones, pt.lat, pt.lng, sem.includes('HOME') ? 'HOME' : 'WORK');
      }
    }

    if (rec.activitySegment && typeof rec.activitySegment === 'object') {
      rawActivityCount++;
      const seg = rec.activitySegment as Record<string, unknown>;
      const dur = seg.duration as Record<string, unknown> | undefined;
      const startTime = typeof dur?.startTimestamp === 'string' ? Date.parse(dur.startTimestamp) : Number(dur?.startTimestampMs);
      const endTime = typeof dur?.endTimestamp === 'string' ? Date.parse(dur.endTimestamp) : Number(dur?.endTimestampMs);
      if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) continue;

      const mode = normalizeMode(seg.activityType);
      const distMeters = typeof seg.distance === 'number' ? seg.distance : 0;

      const pts: GeoPoint[] = [];
      const startPt = parseE7(seg.startLocation as Record<string, unknown> | undefined);
      const endPt = parseE7(seg.endLocation as Record<string, unknown> | undefined);
      if (startPt) pts.push({ ...startPt, time: startTime });

      const wp = seg.waypointPath as Record<string, unknown> | undefined;
      if (Array.isArray(wp?.waypoints)) {
        for (const w of wp.waypoints) {
          const p = parseE7(w as Record<string, unknown>);
          if (p) {
            pts.push(p);
            rawPathPointCount++;
          }
        }
      } else {
        const srp = seg.simplifiedRawPath as Record<string, unknown> | undefined;
        if (Array.isArray(srp?.points)) {
          for (const w of srp.points) {
            const p = parseE7(w as Record<string, unknown>);
            if (p) {
              pts.push(p);
              rawPathPointCount++;
            }
          }
        }
      }
      if (endPt) pts.push({ ...endPt, time: endTime });

      const trip = buildTripObject(
        trips.length,
        mode,
        startTime,
        endTime,
        distMeters > 0 ? distMeters / 1000 : null,
        pts,
        privacyZones
      );
      if (trip) trips.push(trip);
    }
  }

  trips.sort((a, b) => a.startTime - b.startTime);
  const years = Array.from(new Set(trips.map((t) => t.year))).sort((a, b) => b - a);
  return {
    sourceFormat: 'semantic-takeout',
    fileName,
    years,
    trips,
    privacyZones,
    rawVisitCount,
    rawActivityCount,
    rawPathPointCount,
    dateRange: trips.length ? { start: trips[0].startTime, end: trips[trips.length - 1].endTime } : null,
  };
}

/** Parses legacy Takeout Records.json (`locations` array with E7 ints). */
function parseRecordsTakeout(data: Record<string, unknown>, fileName: string): ParsedTimeline {
  const locs = Array.isArray(data.locations) ? data.locations : [];
  const points: TimedPoint[] = [];
  for (const l of locs) {
    if (!l || typeof l !== 'object') continue;
    const rec = l as Record<string, unknown>;
    if (typeof rec.latitudeE7 !== 'number' || typeof rec.longitudeE7 !== 'number') continue;
    const acc = typeof rec.accuracy === 'number' ? rec.accuracy : 100;
    if (acc > 250) continue;
    const t = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : Number(rec.timestampMs);
    if (!Number.isFinite(t)) continue;
    points.push({ lat: rec.latitudeE7 / 1e7, lng: rec.longitudeE7 / 1e7, time: t });
  }
  points.sort((a, b) => a.time - b.time);

  const trips: TimelineTrip[] = [];
  let chunk: TimedPoint[] = [];
  const flush = () => {
    if (chunk.length >= 2) {
      const trip = buildTripObject(
        trips.length,
        'UNKNOWN',
        chunk[0].time,
        chunk[chunk.length - 1].time,
        null,
        chunk
      );
      if (trip) trips.push(trip);
    }
    chunk = [];
  };

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (chunk.length > 0) {
      const prev = chunk[chunk.length - 1];
      const dtMin = (p.time - prev.time) / 60_000;
      const distKm = haversineKm(prev, p);
      if (dtMin > 40 || (dtMin > 10 && distKm < 0.05)) {
        flush();
      }
    }
    chunk.push(p);
  }
  flush();

  const years = Array.from(new Set(trips.map((t) => t.year))).sort((a, b) => b - a);
  return {
    sourceFormat: 'records-takeout',
    fileName,
    years,
    trips,
    privacyZones: [],
    rawVisitCount: 0,
    rawActivityCount: trips.length,
    rawPathPointCount: points.length,
    dateRange: trips.length ? { start: trips[0].startTime, end: trips[trips.length - 1].endTime } : null,
  };
}

/** Auto-detects format and parses Timeline JSON entirely in memory (zero network calls). */
export function parseTimelineJson(rawText: string, fileName: string): ParsedTimeline {
  const parsed = JSON.parse(rawText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('This file does not appear to be a valid Google Maps Timeline JSON.');
  }
  const obj = parsed as Record<string, unknown>;

  if (Array.isArray(obj.semanticSegments)) {
    return parseOnDeviceFormat(obj, fileName);
  }
  if (Array.isArray(obj.timelineObjects)) {
    return parseSemanticTakeout(obj, fileName);
  }
  if (Array.isArray(obj.locations)) {
    return parseRecordsTakeout(obj, fileName);
  }

  throw new Error(
    'Unrecognized JSON format. Please upload your exported Google Maps Timeline.json (with semanticSegments, timelineObjects, or locations).'
  );
}

/**
 * Trims start and end points of a trip that fall inside the user's Home/Work privacy zones.
 * Prevents viewers from ever seeing the exact home/office street when shared on social media.
 */
export function applyPrivacyTrim(
  points: GeoPoint[],
  privacyZones: PrivacyZone[],
  enabled: boolean,
  radiusKm: number
): GeoPoint[] {
  if (!enabled || privacyZones.length === 0 || points.length < 3 || radiusKm <= 0) {
    return points;
  }

  let startIdx = 0;
  while (startIdx < points.length - 2 && isNearAny(points[startIdx], privacyZones, radiusKm)) {
    startIdx++;
  }

  let endIdx = points.length - 1;
  while (endIdx > startIdx + 1 && isNearAny(points[endIdx], privacyZones, radiusKm)) {
    endIdx--;
  }

  // If the entire trip stays strictly inside the privacy zone, return empty to hide it safely
  if (
    startIdx >= endIdx ||
    (isNearAny(points[startIdx], privacyZones, radiusKm) &&
      isNearAny(points[endIdx], privacyZones, radiusKm))
  ) {
    return [];
  }

  return points.slice(startIdx, endIdx + 1);
}
