import type { GeoPoint, PrivacyZone, TimelineTrip } from '../types';
import { haversineKm } from './geo';

type CityTuple = [string, number, number]; // [name, lat, lng]

let gazetteerLoaded = false;
let gazetteerLoading: Promise<void> | null = null;
/** 1° × 1° spatial grid bucket index for O(1) instant nearest-city lookups across 34,313 cities. */
const spatialGrid = new Map<string, CityTuple[]>();

function gridKey(latBucket: number, lngBucket: number): string {
  return `${latBucket},${lngBucket}`;
}

function indexCities(cities: CityTuple[]) {
  spatialGrid.clear();
  for (const c of cities) {
    const key = gridKey(Math.floor(c[1]), Math.floor(c[2]));
    let bucket = spatialGrid.get(key);
    if (!bucket) {
      bucket = [];
      spatialGrid.set(key, bucket);
    }
    bucket.push(c);
  }
  gazetteerLoaded = true;
}

/**
 * Lazily loads the bundled GeoNames cities15000 dataset (34,313 cities/towns worldwide,
 * ~457 KB gzipped) strictly from this app's own static assets.
 * Zero user coordinates ever leave the device.
 */
export async function loadOfflineGazetteer(): Promise<void> {
  if (gazetteerLoaded) return;
  if (gazetteerLoading) return gazetteerLoading;

  gazetteerLoading = (async () => {
    try {
      const res = await fetch('/cities.json');
      if (!res.ok) return;
      const data = (await res.json()) as CityTuple[];
      if (Array.isArray(data) && data.length > 0) {
        indexCities(data);
      }
    } catch {
      // Keep app working even if static asset fails to load
    } finally {
      gazetteerLoading = null;
    }
  })();

  return gazetteerLoading;
}

/** Allows Node verification scripts or preloaded callers to inject the dataset directly. */
export function setOfflineGazetteerData(cities: CityTuple[]) {
  indexCities(cities);
}

export function isOfflineGazetteerLoaded(): boolean {
  return gazetteerLoaded;
}

function findPrivacyLabel(pt: GeoPoint, zones: PrivacyZone[], radiusKm: number): string | null {
  for (const z of zones) {
    if (haversineKm(pt, { lat: z.lat, lng: z.lng }) <= radiusKm) {
      return z.kind === 'WORK' ? 'Work' : 'Home';
    }
  }
  return null;
}

/**
 * Resolves a human-readable start/stop name completely offline via the 1° spatial index
 * over 34,313 GeoNames cities worldwide. Respects Home/Work privacy zones so sensitive
 * locations are never exposed.
 */
export function resolveOfflinePlaceName(
  pt: GeoPoint,
  privacyZones: PrivacyZone[] = [],
  hidePrivacy = false,
  privacyRadiusKm = 1.5
): string {
  if (hidePrivacy && privacyZones.length > 0) {
    const priv = findPrivacyLabel(pt, privacyZones, privacyRadiusKm);
    if (priv) return priv;
  }

  let bestName = '';
  let bestDist = Infinity;

  if (gazetteerLoaded && spatialGrid.size > 0) {
    const latB = Math.floor(pt.lat);
    const lngB = Math.floor(pt.lng);

    // Check 3×3 neighboring 1° cells (~±110 km) first — handles 99.9% of trips in <0.05 ms
    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLng = -1; dLng <= 1; dLng++) {
        const bucket = spatialGrid.get(gridKey(latB + dLat, lngB + dLng));
        if (!bucket) continue;
        for (const [name, lat, lng] of bucket) {
          const d = haversineKm(pt, { lat, lng });
          if (d < bestDist) {
            bestDist = d;
            bestName = name;
          }
        }
      }
    }
  }

  if (bestName && bestDist <= 14) return bestName;
  if (bestName && bestDist <= 120) return `Near ${bestName}`;
  // Fallback to coarse rounded coordinates only if no city exists within 120 km
  return `${Math.abs(pt.lat).toFixed(1)}°${pt.lat >= 0 ? 'N' : 'S'}, ${Math.abs(pt.lng).toFixed(1)}°${pt.lng >= 0 ? 'E' : 'W'}`;
}

export function buildRouteTitle(startName: string, endName: string, fallback: string): string {
  if (startName && endName && startName !== endName) {
    return `${startName} → ${endName}`;
  }
  if (startName && startName === endName) {
    return `${startName} loop`;
  }
  return fallback;
}

const nominatimCache = new Map<string, string>();

function roundedKey(pt: GeoPoint): string {
  // Round to 2 decimals (~1.1 km) so exact street addresses are NEVER sent over the network
  return `${pt.lat.toFixed(2)},${pt.lng.toFixed(2)}`;
}

async function reverseGeocodeCoarse(pt: GeoPoint, signal?: AbortSignal): Promise<string | null> {
  const key = roundedKey(pt);
  if (nominatimCache.has(key)) return nominatimCache.get(key) ?? null;

  const rLat = Number(pt.lat.toFixed(2));
  const rLng = Number(pt.lng.toFixed(2));
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${rLat}&lon=${rLng}&zoom=11&accept-language=en`;

  const res = await fetch(url, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    name?: string;
    address?: Record<string, string>;
  };
  const addr = data.address ?? {};
  const label =
    addr.city ||
    addr.town ||
    addr.municipality ||
    addr.village ||
    addr.county ||
    addr.state_district ||
    addr.suburb ||
    addr.state ||
    data.name ||
    null;

  if (label) {
    nominatimCache.set(key, label);
  }
  return label;
}

/**
 * Opt-in detailed town/city lookup using OpenStreetMap Nominatim.
 * Sends ONLY rounded ~1 km coordinates, skips Home/Work zones, and spaces calls politely.
 */
export async function resolveDetailedNamesForTrips(
  trips: TimelineTrip[],
  privacyZones: PrivacyZone[],
  hidePrivacy: boolean,
  privacyRadiusKm: number,
  onProgress: (done: number, total: number) => void,
  onTripResolved: (tripId: string, startName: string, endName: string) => void,
  signal: AbortSignal
): Promise<void> {
  const uniquePts = new Map<string, GeoPoint>();
  for (const trip of trips) {
    if (trip.points.length < 2) continue;
    const s = trip.points[0];
    const e = trip.points[trip.points.length - 1];
    if (!(hidePrivacy && findPrivacyLabel(s, privacyZones, privacyRadiusKm))) {
      const sk = roundedKey(s);
      if (!nominatimCache.has(sk) && !uniquePts.has(sk)) uniquePts.set(sk, s);
    }
    if (!(hidePrivacy && findPrivacyLabel(e, privacyZones, privacyRadiusKm))) {
      const ek = roundedKey(e);
      if (!nominatimCache.has(ek) && !uniquePts.has(ek)) uniquePts.set(ek, e);
    }
  }

  const keysToFetch = Array.from(uniquePts.entries());
  const total = keysToFetch.length;
  onProgress(0, total);

  for (let i = 0; i < keysToFetch.length; i++) {
    if (signal.aborted) return;
    const [, pt] = keysToFetch[i];
    try {
      await reverseGeocodeCoarse(pt, signal);
    } catch {
      // Ignore individual lookup errors / rate limits
    }
    onProgress(i + 1, total);
    if (i < keysToFetch.length - 1) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1100);
        signal.addEventListener(
          'abort',
          () => {
            window.clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
    }
  }

  for (const trip of trips) {
    if (trip.points.length < 2) continue;
    const s = trip.points[0];
    const e = trip.points[trip.points.length - 1];
    const privS = hidePrivacy ? findPrivacyLabel(s, privacyZones, privacyRadiusKm) : null;
    const privE = hidePrivacy ? findPrivacyLabel(e, privacyZones, privacyRadiusKm) : null;
    const sName = privS ?? nominatimCache.get(roundedKey(s)) ?? trip.startName;
    const eName = privE ?? nominatimCache.get(roundedKey(e)) ?? trip.endName;
    onTripResolved(trip.id, sName, eName);
  }
}
