import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Download,
  FileJson,
  Loader2,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Trash2,
} from 'lucide-react';
import { formatDateShort, formatKm, modeLabel, TRIP_PALETTE } from '../lib/geo';
import { buildRouteTitle, resolveDetailedNamesForTrips } from '../lib/geocoder';
import {
  exportAnimationVideo,
  type ExportProgress,
  type ExportResult,
} from '../lib/recorder';
import { renderFrame } from '../lib/renderer';
import { buildAnimationSchedule, getOutputDimensions } from '../lib/schedule';
import { TILE_STYLES, TileCache } from '../lib/tiles';
import type {
  AnimationConfig,
  AspectRatioId,
  ParsedTimeline,
  TileStyleId,
  TravelMode,
} from '../types';
import { ExportModal } from './ExportModal';

interface StudioViewProps {
  timeline: ParsedTimeline;
  onUpdateTrip: (
    tripId: string,
    patch: {
      label?: string;
      startName?: string;
      endName?: string;
      color?: string;
      enabled?: boolean;
    }
  ) => void;
  onBulkEnable: (ids: string[], enabled: boolean) => void;
  onClearData: () => void;
}

type SideTab = 'map' | 'trips' | 'privacy';

export function StudioView({
  timeline,
  onUpdateTrip,
  onBulkEnable,
  onClearData,
}: StudioViewProps) {
  const defaultYear: number | 'all' = timeline.years[0] ?? 'all';
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(defaultYear);

  // Pick a sensible initial distance filter so the 28s reel breathes nicely
  const initialMinKm = useMemo(() => {
    const overFifteen = timeline.trips.filter((t) => t.distanceKm >= 15).length;
    if (overFifteen >= 12) return 15;
    const overFive = timeline.trips.filter((t) => t.distanceKm >= 5).length;
    if (overFive >= 8) return 5;
    const overOne = timeline.trips.filter((t) => t.distanceKm >= 1).length;
    return overOne >= 4 ? 1 : 0;
  }, [timeline]);
  const [minDistanceKm, setMinDistanceKm] = useState<number>(initialMinKm);

  const availableModes = useMemo(() => {
    const set = new Set<TravelMode>();
    for (const t of timeline.trips) set.add(t.mode);
    return Array.from(set);
  }, [timeline]);

  const [enabledModes, setEnabledModes] = useState<Set<TravelMode>>(
    () => new Set(availableModes)
  );
  const [tripQuery, setTripQuery] = useState('');
  const [sideTab, setSideTab] = useState<SideTab>('map');

  const [config, setConfig] = useState<AnimationConfig>({
    tileStyle: 'warm-atlas',
    aspectRatio: '9:16',
    durationSec: 28,
    fps: 30,
    title: selectedYear === 'all' ? 'My Trips' : String(selectedYear),
    subtitle: 'Travel History',
    lineWidth: 5,
    showStopLabels: true,
    showTripLabels: true,
    showModeIcon: false,
    showKmCounter: true,
    showProgressBar: true,
    showFinaleStats: true,
    showVignette: true,
    trailPersistence: 0.45,
    hidePrivacyZones: true,
    privacyRadiusKm: 1.5,
    showPrivacyRingPreview: false,
    cameraStyle: 'cinematic',
    showDateBadge: true,
    colorMode: 'per-trip',
  });

  // Playback state
  const [playing, setPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tileCacheRef = useRef<TileCache | null>(null);
  const drawTickRef = useRef(0);
  const [renderNonce, setRenderNonce] = useState(0);

  // Opt-in reverse geocoding state
  const [geocoding, setGeocoding] = useState(false);
  const [geoProgress, setGeoProgress] = useState<{ done: number; total: number } | null>(null);
  const geoAbortRef = useRef<AbortController | null>(null);

  // Export modal state
  const [exportOpen, setExportOpen] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  if (!tileCacheRef.current) {
    tileCacheRef.current = new TileCache(() => {
      const now = performance.now();
      if (now - drawTickRef.current > 60) {
        drawTickRef.current = now;
        setRenderNonce((n) => n + 1);
      }
    });
  }

  useEffect(() => {
    return () => {
      if (exportResult?.url) URL.revokeObjectURL(exportResult.url);
    };
  }, [exportResult]);

  useEffect(() => {
    const hasYears = timeline.years.length > 0;
    const newYear: number | 'all' = hasYears ? timeline.years[0] : 'all';
    setSelectedYear(newYear);
    setEnabledModes(new Set(timeline.trips.map((t) => t.mode)));
    setConfig((prev) => ({
      ...prev,
      title: hasYears ? String(timeline.years[0]) : 'My Travels',
    }));
    setCurrentTime(0);
    setPlaying(true);
  }, [timeline.fileName]);

  const schedule = useMemo(
    () => buildAnimationSchedule(timeline, selectedYear, minDistanceKm, enabledModes, config),
    [timeline, selectedYear, minDistanceKm, enabledModes, config]
  );

  const dims = getOutputDimensions(config.aspectRatio);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !tileCacheRef.current) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderFrame(
      ctx,
      dims.width,
      dims.height,
      currentTime,
      timeline,
      schedule,
      config,
      tileCacheRef.current,
      { isExport: false }
    );
  }, [currentTime, timeline, schedule, config, dims.width, dims.height, renderNonce]);

  useEffect(() => {
    if (!playing || exportOpen || schedule.items.length === 0) return;
    let rafId = 0;
    let lastWall = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastWall) / 1000);
      lastWall = now;
      setCurrentTime((prev) => {
        const next = prev + dt;
        return next >= schedule.totalDurationSec ? 0 : next;
      });
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [playing, exportOpen, schedule.totalDurationSec, schedule.items.length]);

  const updateConfig = <K extends keyof AnimationConfig>(key: K, value: AnimationConfig[K]) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  const toggleMode = (mode: TravelMode) => {
    setEnabledModes((prev) => {
      const next = new Set(prev);
      if (next.has(mode)) next.delete(mode);
      else next.add(mode);
      return next;
    });
  };

  const handleScrubAtClientX = (el: HTMLDivElement, clientX: number) => {
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    setCurrentTime(frac * schedule.totalDurationSec);
  };

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    handleScrubAtClientX(e.currentTarget, e.clientX);
  };

  const handleScrubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    handleScrubAtClientX(e.currentTarget, e.clientX);
  };

  const handleScrubPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const jumpTrip = (delta: -1 | 1) => {
    if (schedule.items.length === 0) return;
    const idx = schedule.items.findIndex(
      (it) => currentTime >= it.startSec && currentTime < it.endSec
    );
    const nextIdx =
      idx === -1
        ? delta > 0
          ? 0
          : schedule.items.length - 1
        : Math.max(0, Math.min(schedule.items.length - 1, idx + delta));
    setCurrentTime(schedule.items[nextIdx].startSec + 0.1);
  };

  const filteredTripsForList = useMemo(() => {
    const q = tripQuery.trim().toLowerCase();
    return timeline.trips.filter((t) => {
      if (selectedYear !== 'all' && t.year !== selectedYear) return false;
      if (t.distanceKm < minDistanceKm) return false;
      if (!enabledModes.has(t.mode)) return false;
      if (
        q &&
        !t.startName.toLowerCase().includes(q) &&
        !t.endName.toLowerCase().includes(q) &&
        !t.label.toLowerCase().includes(q) &&
        !modeLabel(t.mode).toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [timeline.trips, selectedYear, minDistanceKm, enabledModes, tripQuery]);

  const handleResolveNames = async () => {
    if (geocoding) {
      geoAbortRef.current?.abort();
      setGeocoding(false);
      return;
    }
    const ctrl = new AbortController();
    geoAbortRef.current = ctrl;
    setGeocoding(true);
    setGeoProgress({ done: 0, total: 0 });
    try {
      await resolveDetailedNamesForTrips(
        filteredTripsForList.filter((t) => t.enabled),
        timeline.privacyZones,
        config.hidePrivacyZones,
        config.privacyRadiusKm,
        (done, total) => setGeoProgress({ done, total }),
        (tripId, startName, endName) => {
          onUpdateTrip(tripId, {
            startName,
            endName,
            label: buildRouteTitle(startName, endName, `${startName} → ${endName}`),
          });
        },
        ctrl.signal
      );
    } finally {
      setGeocoding(false);
      setGeoProgress(null);
      geoAbortRef.current = null;
    }
  };

  const startExport = async () => {
    if (!tileCacheRef.current || schedule.items.length === 0) return;
    setPlaying(false);
    setExportError(null);
    if (exportResult?.url) URL.revokeObjectURL(exportResult.url);
    setExportResult(null);
    setExportProgress({ phase: 'preloading', progress: 0, label: 'Preparing export…' });
    setExportOpen(true);

    const controller = new AbortController();
    exportAbortRef.current = controller;

    try {
      const res = await exportAnimationVideo(
        timeline,
        schedule,
        config,
        tileCacheRef.current,
        (info) => setExportProgress(info),
        controller.signal
      );
      setExportResult(res);
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setExportOpen(false);
      } else {
        setExportError(err instanceof Error ? err.message : 'Failed to export video.');
      }
    } finally {
      exportAbortRef.current = null;
    }
  };

  const randomizeColors = () => {
    filteredTripsForList.forEach((t, i) => {
      onUpdateTrip(t.id, {
        color: TRIP_PALETTE[(i * 3 + Math.floor(Math.random() * 5)) % TRIP_PALETTE.length],
      });
    });
  };

  const previewAspect =
    config.aspectRatio === '9:16'
      ? '9 / 16'
      : config.aspectRatio === '1:1'
      ? '1 / 1'
      : '16 / 9';

  const formatTime = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const rem = (sec % 60).toFixed(1).padStart(4, '0');
    return `${String(mins).padStart(2, '0')}:${rem}`;
  };

  return (
    <div className="studio-shell">
      {/* TOP BAR */}
      <header className="topbar">
        <div className="brand">
          <img className="brand-icon" src="/icon.svg" alt="Trailback" />
          <span className="brand-name">Trailback</span>
        </div>

        <div className="topbar-right">
          <div className="file-meta" title={timeline.fileName}>
            <FileJson size={14} />
            <span>{timeline.fileName}</span>
          </div>
          <span className="privacy-badge" title="Stays on your device">
            <ShieldCheck size={14} />
            <span className="privacy-text">Local</span>
          </span>
          <button className="btn btn-outline btn-sm" onClick={onClearData}>
            Change file
          </button>
          <button
            className="btn btn-primary btn-sm"
            disabled={schedule.items.length === 0}
            onClick={startExport}
          >
            <Download size={14} />
            <span>Export</span>
          </button>
        </div>
      </header>

      {/* WORKSPACE */}
      <div className="studio-body">
        {/* DRAFTING-TABLE PREVIEW STAGE */}
        <section className="stage-col">
          <div className="canvas-wrap">
            <div className="preview-frame" style={{ aspectRatio: previewAspect, height: '100%' }}>
              <canvas
                ref={canvasRef}
                width={dims.width}
                height={dims.height}
                onClick={() => setPlaying((p) => !p)}
                style={{ cursor: 'pointer' }}
              />
              {schedule.items.length === 0 && (
                <div className="stage-empty-overlay">
                  <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.6rem', fontWeight: 400 }}>
                    No matching trips
                  </h3>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', maxWidth: 260 }}>
                    Lower the distance filter or turn on more modes.
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="transport-bar">
            <div
              className="scrubber-track"
              onPointerDown={handleScrubPointerDown}
              onPointerMove={handleScrubPointerMove}
              onPointerUp={handleScrubPointerUp}
              onPointerCancel={handleScrubPointerUp}
            >
              <div className="scrubber-bg">
                {schedule.items.map((it) => (
                  <div
                    key={it.trip.id}
                    className="scrubber-seg"
                    style={{
                      left: `${(it.startSec / schedule.totalDurationSec) * 100}%`,
                      width: `${((it.endSec - it.startSec) / schedule.totalDurationSec) * 100}%`,
                      background: it.trip.color,
                    }}
                  />
                ))}
                <div
                  className="scrubber-fill"
                  style={{ width: `${(currentTime / schedule.totalDurationSec) * 100}%` }}
                />
              </div>
              <div
                className="scrubber-thumb"
                style={{ left: `${(currentTime / schedule.totalDurationSec) * 100}%` }}
              />
            </div>

            <div className="transport-controls">
              <div className="transport-group">
                <button
                  className="icon-btn"
                  onClick={() => {
                    setCurrentTime(0);
                    setPlaying(true);
                  }}
                  title="Restart"
                >
                  <RotateCcw size={14} />
                </button>
                <button className="icon-btn" onClick={() => jumpTrip(-1)} title="Previous trip">
                  <SkipBack size={14} />
                </button>
                <button
                  className="play-btn"
                  onClick={() => setPlaying((p) => !p)}
                  title={playing ? 'Pause' : 'Play'}
                >
                  {playing ? <Pause size={15} /> : <Play size={15} style={{ marginLeft: 1.5 }} />}
                </button>
                <button className="icon-btn" onClick={() => jumpTrip(1)} title="Next trip">
                  <SkipForward size={14} />
                </button>
                <span className="time-readout">
                  {formatTime(currentTime)} / {formatTime(schedule.totalDurationSec)}
                </span>
              </div>

              <div className="stats-inline">
                <span>
                  Trips <strong>{schedule.items.length}</strong>
                </span>
                <span>
                  Distance <strong>{formatKm(schedule.totalDistanceKm)} km</strong>
                </span>
                <span>
                  Frame <strong>{config.aspectRatio}</strong>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* INSPECTOR PANEL */}
        <aside className="side-panel">
          <div className="panel-tabs">
            <button
              className={`panel-tab ${sideTab === 'map' ? 'active' : ''}`}
              onClick={() => setSideTab('map')}
            >
              Map
            </button>
            <button
              className={`panel-tab ${sideTab === 'trips' ? 'active' : ''}`}
              onClick={() => setSideTab('trips')}
            >
              Trips ({schedule.items.length})
            </button>
            <button
              className={`panel-tab ${sideTab === 'privacy' ? 'active' : ''}`}
              onClick={() => setSideTab('privacy')}
            >
              Privacy
            </button>
          </div>

          <div className="panel-scroll">
            {/* ========== MAP TAB ========== */}
            {sideTab === 'map' && (
              <>
                <div className="inspector-section">
                  <div className="section-label">Basemap</div>
                  <div className="map-style-grid">
                    {(Object.keys(TILE_STYLES) as TileStyleId[]).map((id) => {
                      const def = TILE_STYLES[id];
                      const swClass =
                        id === 'warm-atlas' ? 'warm' : id === 'osm-standard' ? 'osm' : 'minimal';
                      return (
                        <button
                          key={id}
                          className={`map-option ${config.tileStyle === id ? 'active' : ''}`}
                          onClick={() => updateConfig('tileStyle', id)}
                        >
                          <span className={`map-swatch ${swClass}`} />
                          <strong>{def.name === 'OpenStreetMap' ? 'OSM Classic' : def.name}</strong>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="section-label">Format &amp; Length</div>
                  <div className="seg-control">
                    {(['9:16', '1:1', '16:9'] as AspectRatioId[]).map((ar) => (
                      <button
                        key={ar}
                        className={`seg-btn ${config.aspectRatio === ar ? 'active' : ''}`}
                        onClick={() => updateConfig('aspectRatio', ar)}
                      >
                        {ar === '9:16' ? '9:16 Reel' : ar === '1:1' ? '1:1 Square' : '16:9 Wide'}
                      </button>
                    ))}
                  </div>
                  <div className="seg-control">
                    {[15, 28, 45, 60].map((sec) => (
                      <button
                        key={sec}
                        className={`seg-btn ${config.durationSec === sec ? 'active' : ''}`}
                        onClick={() => {
                          updateConfig('durationSec', sec);
                          setCurrentTime(0);
                        }}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="section-label">Title</div>
                  <div className="field-row">
                    <label className="field-label">
                      Heading
                      <input
                        className="text-input"
                        value={config.title}
                        onChange={(e) => updateConfig('title', e.target.value)}
                        placeholder="2026"
                      />
                    </label>
                    <label className="field-label">
                      Subtitle
                      <input
                        className="text-input"
                        value={config.subtitle}
                        onChange={(e) => updateConfig('subtitle', e.target.value)}
                        placeholder="Travel History"
                      />
                    </label>
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="section-label">Camera &amp; Styling</div>
                  <div className="seg-control">
                    <button
                      className={`seg-btn ${config.cameraStyle === 'cinematic' ? 'active' : ''}`}
                      onClick={() => updateConfig('cameraStyle', 'cinematic')}
                    >
                      Follow trips
                    </button>
                    <button
                      className={`seg-btn ${config.cameraStyle === 'overview' ? 'active' : ''}`}
                      onClick={() => updateConfig('cameraStyle', 'overview')}
                    >
                      Fixed map
                    </button>
                  </div>
                  <div className="seg-control">
                    <button
                      className={`seg-btn ${config.colorMode === 'per-trip' ? 'active' : ''}`}
                      onClick={() => updateConfig('colorMode', 'per-trip')}
                    >
                      Color per trip
                    </button>
                    <button
                      className={`seg-btn ${config.colorMode === 'per-mode' ? 'active' : ''}`}
                      onClick={() => updateConfig('colorMode', 'per-mode')}
                    >
                      Color per mode
                    </button>
                  </div>

                  <div className="slider-row">
                    <div className="slider-head">
                      <span>Line width</span>
                      <strong>{config.lineWidth}px</strong>
                    </div>
                    <input
                      type="range"
                      min={3}
                      max={12}
                      step={1}
                      value={config.lineWidth}
                      onChange={(e) => updateConfig('lineWidth', Number(e.target.value))}
                    />
                  </div>
                  <div className="slider-row">
                    <div className="slider-head">
                      <span>Past routes opacity</span>
                      <strong>{Math.round(config.trailPersistence * 100)}%</strong>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={config.trailPersistence}
                      onChange={(e) => updateConfig('trailPersistence', Number(e.target.value))}
                    />
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="section-label">Overlays</div>
                  <div className="toggle-list">
                    {(
                      [
                        ['showStopLabels', 'Start & stop labels'],
                        ['showKmCounter', 'Distance counter'],
                        ['showTripLabels', 'Trip card'],
                        ['showDateBadge', 'Date & trip number'],
                        ['showFinaleStats', 'End summary'],
                        ['showProgressBar', 'Progress bar'],
                        ['showVignette', 'Edge fade'],
                      ] as Array<[keyof AnimationConfig, string]>
                    ).map(([key, label]) => (
                      <div
                        key={key}
                        className="toggle-row"
                        onClick={() => updateConfig(key, !config[key] as never)}
                        role="switch"
                        aria-checked={Boolean(config[key])}
                      >
                        <span>{label}</span>
                        <span className={`switch ${config[key] ? 'on' : ''}`} />
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* ========== TRIPS TAB ========== */}
            {sideTab === 'trips' && (
              <>
                <div className="inspector-section">
                  <div className="field-row">
                    <label className="field-label">
                      Year
                      <select
                        className="select-input"
                        value={selectedYear}
                        onChange={(e) => {
                          const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                          setSelectedYear(val);
                          updateConfig('title', val === 'all' ? 'My Travels' : String(val));
                        }}
                      >
                        <option value="all">All years</option>
                        {timeline.years.map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field-label">
                      Search
                      <input
                        className="text-input"
                        placeholder="City or mode…"
                        value={tripQuery}
                        onChange={(e) => setTripQuery(e.target.value)}
                      />
                    </label>
                  </div>

                  <div className="slider-row">
                    <div className="slider-head">
                      <span>Minimum distance</span>
                      <strong>{minDistanceKm === 0 ? 'All trips' : `${minDistanceKm} km+`}</strong>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={50}
                      step={0.5}
                      value={minDistanceKm}
                      onChange={(e) => setMinDistanceKm(Number(e.target.value))}
                    />
                    <div className="seg-control">
                      {[0, 1, 5, 15, 30].map((km) => (
                        <button
                          key={km}
                          className={`seg-btn ${minDistanceKm === km ? 'active' : ''}`}
                          onClick={() => setMinDistanceKm(km)}
                        >
                          {km === 0 ? 'All' : `${km}+`}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {timeline.sourceFormat !== 'demo' && (
                  <div className="inspector-section">
                    <div className="section-label">Location names</div>
                    <div className="geocode-card">
                      <p>
                        City names load offline. For smaller towns, fetch them from OpenStreetMap
                        (uses rounded ~1 km points and skips Home &amp; Work).
                      </p>
                      <button
                        className="btn btn-outline btn-sm"
                        onClick={handleResolveNames}
                        disabled={filteredTripsForList.length === 0}
                      >
                        {geocoding ? (
                          <>
                            <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} />
                            {geoProgress
                              ? `Stop ${geoProgress.done}/${geoProgress.total} — Cancel`
                              : 'Looking up…'}
                          </>
                        ) : (
                          <>
                            <MapPin size={13} />
                            Fetch town names (OSM)
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                <div className="inspector-section">
                  <div className="section-label">Travel modes</div>
                  <div className="chip-wrap">
                    {availableModes.map((m) => (
                      <button
                        key={m}
                        className={`mode-chip ${enabledModes.has(m) ? 'active' : ''}`}
                        onClick={() => toggleMode(m)}
                      >
                        {modeLabel(m)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="section-label">
                    <span>Stops ({filteredTripsForList.length})</span>
                    <span style={{ display: 'flex', gap: 10 }}>
                      <button
                        style={{ color: 'var(--accent)', fontSize: '0.7rem', fontWeight: 600 }}
                        onClick={randomizeColors}
                      >
                        Shuffle
                      </button>
                      <button
                        style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}
                        onClick={() =>
                          onBulkEnable(
                            filteredTripsForList.map((t) => t.id),
                            true
                          )
                        }
                      >
                        All
                      </button>
                      <button
                        style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}
                        onClick={() =>
                          onBulkEnable(
                            filteredTripsForList.map((t) => t.id),
                            false
                          )
                        }
                      >
                        None
                      </button>
                    </span>
                  </div>

                  <div className="trip-list">
                    {filteredTripsForList.map((trip) => (
                      <div key={trip.id} className={`trip-item ${trip.enabled ? '' : 'disabled'}`}>
                        <input
                          type="checkbox"
                          checked={trip.enabled}
                          onChange={(e) => onUpdateTrip(trip.id, { enabled: e.target.checked })}
                          style={{ accentColor: '#171614', cursor: 'pointer', marginTop: 4 }}
                        />
                        <input
                          type="color"
                          className="color-swatch"
                          value={trip.color}
                          onChange={(e) => onUpdateTrip(trip.id, { color: e.target.value })}
                          title="Change route color"
                        />
                        <div className="trip-main">
                          <div className="trip-endpoints">
                            <input
                              className="trip-city-input"
                              value={trip.startName}
                              onChange={(e) =>
                                onUpdateTrip(trip.id, {
                                  startName: e.target.value,
                                  label: buildRouteTitle(
                                    e.target.value,
                                    trip.endName,
                                    trip.label
                                  ),
                                })
                              }
                              title="Edit start location name"
                            />
                            <ArrowRight size={11} color="#847f75" style={{ flexShrink: 0 }} />
                            <input
                              className="trip-city-input"
                              value={trip.endName}
                              onChange={(e) =>
                                onUpdateTrip(trip.id, {
                                  endName: e.target.value,
                                  label: buildRouteTitle(
                                    trip.startName,
                                    e.target.value,
                                    trip.label
                                  ),
                                })
                              }
                              title="Edit stop location name"
                            />
                          </div>
                          <div className="trip-meta">
                            <span>{modeLabel(trip.mode)}</span>
                            <span>·</span>
                            <span>{formatDateShort(trip.startTime)}</span>
                            <span>·</span>
                            <button
                              className="trip-jump"
                              onClick={() => {
                                const target = schedule.items.find((it) => it.trip.id === trip.id);
                                if (target) {
                                  setCurrentTime(target.startSec + 0.12);
                                  setPlaying(false);
                                }
                              }}
                            >
                              Jump
                            </button>
                          </div>
                        </div>
                        <span className="trip-dist">{formatKm(trip.distanceKm)} km</span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* ========== PRIVACY TAB ========== */}
            {sideTab === 'privacy' && (
              <>
                <div className="inspector-section">
                  <div className="privacy-box">
                    <strong>
                      <ShieldCheck size={15} />
                      Stays on your device
                    </strong>
                    <p>
                      Your <code>Timeline.json</code> is read in this browser tab only. Nothing is
                      uploaded or stored.
                    </p>
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="section-label">Hide your addresses</div>
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    {timeline.privacyZones.length > 0 ? (
                      <>
                        Found{' '}
                        <strong style={{ color: 'var(--text-ink)' }}>
                          {timeline.privacyZones.length}
                        </strong>{' '}
                        Home/Work area{timeline.privacyZones.length === 1 ? '' : 's'}. Trips inside
                        this radius are cut short so your exact street won&apos;t appear in the
                        video.
                      </>
                    ) : (
                      'No Home or Work areas found in this file.'
                    )}
                  </p>

                  <div className="toggle-list">
                    <div
                      className="toggle-row"
                      onClick={() => updateConfig('hidePrivacyZones', !config.hidePrivacyZones)}
                    >
                      <span>Hide Home &amp; Work streets</span>
                      <span className={`switch ${config.hidePrivacyZones ? 'on' : ''}`} />
                    </div>
                    <div
                      className="toggle-row"
                      onClick={() =>
                        updateConfig('showPrivacyRingPreview', !config.showPrivacyRingPreview)
                      }
                    >
                      <span>Show hidden area circle (preview only)</span>
                      <span className={`switch ${config.showPrivacyRingPreview ? 'on' : ''}`} />
                    </div>
                  </div>

                  <div className="slider-row">
                    <div className="slider-head">
                      <span>Hidden area size</span>
                      <strong>{config.privacyRadiusKm.toFixed(1)} km</strong>
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={5}
                      step={0.5}
                      value={config.privacyRadiusKm}
                      onChange={(e) => updateConfig('privacyRadiusKm', Number(e.target.value))}
                    />
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="section-label">File summary</div>
                  <div className="kv-list">
                    <div className="kv-row">
                      <span>Format</span>
                      <strong>{timeline.sourceFormat}</strong>
                    </div>
                    <div className="kv-row">
                      <span>Activities</span>
                      <strong>{timeline.rawActivityCount}</strong>
                    </div>
                    <div className="kv-row">
                      <span>Visits</span>
                      <strong>{timeline.rawVisitCount}</strong>
                    </div>
                    <div className="kv-row">
                      <span>Track points</span>
                      <strong>{timeline.rawPathPointCount.toLocaleString()}</strong>
                    </div>
                  </div>
                </div>

                <div className="inspector-section">
                  <button className="btn btn-danger" onClick={onClearData}>
                    <Trash2 size={14} />
                    Clear data
                  </button>
                </div>
              </>
            )}
          </div>
        </aside>
      </div>

      <ExportModal
        open={exportOpen}
        progress={exportProgress}
        result={exportResult}
        error={exportError}
        fileName={`trailback-${selectedYear}`}
        onCancel={() => exportAbortRef.current?.abort()}
        onClose={() => setExportOpen(false)}
      />
      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
