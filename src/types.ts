export interface GeoPoint {
  lat: number;
  lng: number;
  time?: number; // epoch ms
}

export type TravelMode =
  | 'IN_TRAIN'
  | 'FLYING'
  | 'IN_BUS'
  | 'IN_PASSENGER_VEHICLE'
  | 'MOTORCYCLING'
  | 'CYCLING'
  | 'WALKING'
  | 'RUNNING'
  | 'IN_SUBWAY'
  | 'IN_TRAM'
  | 'IN_FERRY'
  | 'UNKNOWN';

export interface TimelineTrip {
  id: string;
  label: string;
  startName: string;
  endName: string;
  mode: TravelMode;
  startTime: number; // epoch ms
  endTime: number; // epoch ms
  year: number;
  distanceKm: number;
  points: GeoPoint[];
  color: string;
  enabled: boolean;
  /** Cumulative distance (km) at each point in `points` */
  cumDist: number[];
  /** Bounding box of the full trip */
  bounds: GeoBounds;
}

export interface GeoBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface PrivacyZone {
  id: string;
  kind: 'HOME' | 'WORK' | 'FREQUENT';
  lat: number;
  lng: number;
}

export interface ParsedTimeline {
  sourceFormat: 'on-device' | 'semantic-takeout' | 'records-takeout' | 'demo';
  fileName: string;
  years: number[];
  trips: TimelineTrip[];
  privacyZones: PrivacyZone[];
  rawVisitCount: number;
  rawActivityCount: number;
  rawPathPointCount: number;
  dateRange: { start: number; end: number } | null;
}

export type TileStyleId =
  | 'warm-atlas'
  | 'osm-standard'
  | 'minimal-light'
  | 'satellite'
  | 'borders';

export type AspectRatioId = '9:16' | '1:1' | '16:9';

export interface AnimationConfig {
  tileStyle: TileStyleId;
  aspectRatio: AspectRatioId;
  durationSec: number;
  fps: 30 | 60;
  title: string;
  subtitle: string;
  lineWidth: number;
  showStopLabels: boolean;
  showTripLabels: boolean;
  showModeIcon: boolean;
  showKmCounter: boolean;
  showProgressBar: boolean;
  showFinaleStats: boolean;
  showVignette: boolean;
  /** 0.0 to 1.0 opacity of completed trips left on the map */
  trailPersistence: number;
  /** Hide start/end segments inside home & work privacy zones */
  hidePrivacyZones: boolean;
  privacyRadiusKm: number;
  /** Visual helper in preview only (never rendered during export) */
  showPrivacyRingPreview: boolean;
  /** Smooth curved camera transitions vs fixed overview */
  cameraStyle: 'cinematic' | 'overview';
  showDateBadge: boolean;
  colorMode: 'per-trip' | 'per-mode';
}

export interface CameraState {
  centerX: number; // normalized world [0..1]
  centerY: number; // normalized world [0..1]
  zoom: number; // continuous zoom level
}

export interface TripScheduleItem {
  trip: TimelineTrip;
  /** Prepared display points (after optional privacy trimming) */
  displayPoints: GeoPoint[];
  cumDist: number[];
  displayDistanceKm: number;
  bounds: GeoBounds;
  startSec: number;
  endSec: number;
  drawStartSec: number;
  drawEndSec: number;
  camera: CameraState;
  startKmCumulative: number;
  endKmCumulative: number;
}

export interface AnimationSchedule {
  totalDurationSec: number;
  introEndSec: number;
  finaleStartSec: number;
  items: TripScheduleItem[];
  overviewCamera: CameraState;
  totalDistanceKm: number;
  activeDays: number;
  topMode: TravelMode;
  modeBreakdown: Array<{ mode: TravelMode; km: number; count: number; color: string }>;
}
