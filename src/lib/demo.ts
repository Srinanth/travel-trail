import type { GeoPoint, ParsedTimeline, TimelineTrip, TravelMode } from '../types';
import {
  buildCumulativeDistances,
  computeBounds,
  densifyArcIfSparse,
  TRIP_PALETTE,
} from './geo';

function makeDemoTrip(
  idx: number,
  startName: string,
  endName: string,
  mode: TravelMode,
  startIso: string,
  endIso: string,
  waypoints: Array<[number, number]>
): TimelineTrip {
  const basePts: GeoPoint[] = waypoints.map(([lat, lng]) => ({ lat, lng }));
  const points = basePts.length === 2 ? densifyArcIfSparse(basePts, mode === 'FLYING') : basePts;
  const cumDist = buildCumulativeDistances(points);
  const distanceKm = cumDist[cumDist.length - 1] || 0;
  const startTime = Date.parse(startIso);
  const endTime = Date.parse(endIso);

  return {
    id: `demo-${idx}`,
    label: `${startName} → ${endName}`,
    startName,
    endName,
    mode,
    startTime,
    endTime,
    year: 2026,
    distanceKm,
    points,
    color: TRIP_PALETTE[idx % TRIP_PALETTE.length],
    enabled: true,
    cumDist,
    bounds: computeBounds(points),
  };
}

/**
 * Completely fictional demo itinerary (European cities) so visitors can
 * preview the animation studio before uploading their own Timeline.json.
 */
export function createDemoTimeline(): ParsedTimeline {
  const trips: TimelineTrip[] = [
    makeDemoTrip(0, 'London', 'Paris', 'IN_TRAIN', '2026-02-14T08:30:00Z', '2026-02-14T11:45:00Z', [
      [51.5319, -0.1263],
      [51.34, 0.35],
      [51.09, 1.15],
      [50.93, 1.85],
      [50.28, 2.38],
      [49.55, 2.42],
      [48.8809, 2.3553],
    ]),
    makeDemoTrip(1, 'Paris', 'Lyon', 'IN_TRAIN', '2026-03-08T09:15:00Z', '2026-03-08T11:30:00Z', [
      [48.8443, 2.3744],
      [48.12, 3.15],
      [47.32, 4.18],
      [46.55, 4.65],
      [45.7604, 4.8594],
    ]),
    makeDemoTrip(2, 'Lyon', 'Nice', 'IN_PASSENGER_VEHICLE', '2026-04-19T10:00:00Z', '2026-04-19T15:00:00Z', [
      [45.7604, 4.8594],
      [44.93, 4.89],
      [44.12, 4.85],
      [43.62, 5.28],
      [43.48, 6.18],
      [43.7102, 7.262],
    ]),
    makeDemoTrip(3, 'Nice', 'Rome', 'FLYING', '2026-05-22T14:20:00Z', '2026-05-22T15:40:00Z', [
      [43.6584, 7.2159],
      [41.8003, 12.2389],
    ]),
    makeDemoTrip(4, 'Rome', 'Florence', 'IN_TRAIN', '2026-06-11T08:40:00Z', '2026-06-11T10:15:00Z', [
      [41.9009, 12.502],
      [42.45, 12.18],
      [43.05, 11.95],
      [43.46, 11.68],
      [43.7764, 11.2479],
    ]),
    makeDemoTrip(5, 'Florence', 'Venice', 'IN_TRAIN', '2026-07-04T11:00:00Z', '2026-07-04T13:15:00Z', [
      [43.7764, 11.2479],
      [44.4949, 11.3426],
      [44.84, 11.62],
      [45.4064, 11.8768],
      [45.4411, 12.321],
    ]),
    makeDemoTrip(6, 'Venice', 'Munich', 'IN_BUS', '2026-08-15T07:30:00Z', '2026-08-15T14:15:00Z', [
      [45.4411, 12.321],
      [45.88, 11.88],
      [46.4983, 11.3548],
      [47.2692, 11.4041],
      [47.72, 11.48],
      [48.1351, 11.582],
    ]),
    makeDemoTrip(7, 'Munich', 'Prague', 'IN_TRAIN', '2026-09-20T09:00:00Z', '2026-09-20T14:40:00Z', [
      [48.1351, 11.582],
      [48.95, 12.12],
      [49.42, 12.95],
      [49.7384, 13.3736],
      [50.0755, 14.4378],
    ]),
    makeDemoTrip(8, 'Prague', 'Berlin', 'IN_TRAIN', '2026-10-12T10:25:00Z', '2026-10-12T14:50:00Z', [
      [50.0755, 14.4378],
      [50.66, 14.04],
      [51.0504, 13.7373],
      [51.85, 13.52],
      [52.52, 13.405],
    ]),
    makeDemoTrip(9, 'Berlin', 'Amsterdam', 'IN_TRAIN', '2026-11-05T08:10:00Z', '2026-11-05T14:25:00Z', [
      [52.52, 13.405],
      [52.3759, 9.732],
      [52.2799, 8.0472],
      [52.22, 6.89],
      [52.0907, 5.1214],
      [52.3791, 4.9003],
    ]),
    makeDemoTrip(10, 'Amsterdam', 'London', 'FLYING', '2026-12-01T17:15:00Z', '2026-12-01T18:30:00Z', [
      [52.3105, 4.7683],
      [51.47, -0.4543],
    ]),
  ];

  return {
    sourceFormat: 'demo',
    fileName: 'Demo — European Rail & Air Tour 2026',
    years: [2026],
    trips,
    privacyZones: [],
    rawVisitCount: 11,
    rawActivityCount: 11,
    rawPathPointCount: trips.reduce((acc, t) => acc + t.points.length, 0),
    dateRange: {
      start: trips[0].startTime,
      end: trips[trips.length - 1].endTime,
    },
  };
}
