import type { TileStyleId } from '../types';

export interface TileStyleDefinition {
  id: TileStyleId;
  name: string;
  description: string;
  bgColor: string;
  attribution: string;
  maxZoom: number;
  /** Optional CSS canvas filter applied strictly inside an isolated offscreen tile buffer */
  canvasFilter: string;
  /** Shared cache bucket so switching styles reuses already-fetched tiles instantly */
  cacheGroup: string;
  urlTemplate: (z: number, x: number, y: number) => string;
  /** Optional transparent reference overlay (e.g. boundaries/labels over satellite) */
  overlayUrlTemplate?: (z: number, x: number, y: number) => string;
  overlayCacheGroup?: string;
}

const osmUrl = (z: number, x: number, y: number) =>
  `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

// Esri ArcGIS public tiles use {z}/{y}/{x} order (keyless, CORS enabled)
const esriImageryUrl = (z: number, x: number, y: number) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

const esriBoundariesOverlayUrl = (z: number, x: number, y: number) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`;

const esriBordersTopoUrl = (z: number, x: number, y: number) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`;

/**
 * Free, keyless map tiles with `Access-Control-Allow-Origin: *` (zero API keys required,
 * taint-free canvas MP4 export). Visual themes are graded inside an isolated offscreen tile
 * canvas so CSS filters never bleed onto route geometry, callout labels, or HUD typography.
 */
export const TILE_STYLES: Record<TileStyleId, TileStyleDefinition> = {
  'warm-atlas': {
    id: 'warm-atlas',
    name: 'Warm Atlas',
    description: 'Archival parchment tint',
    bgColor: '#efe9dd',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 18,
    canvasFilter: 'sepia(0.28) saturate(0.76) brightness(0.99) contrast(1.03)',
    cacheGroup: 'osm',
    urlTemplate: osmUrl,
  },
  'osm-standard': {
    id: 'osm-standard',
    name: 'OpenStreetMap',
    description: 'Classic OSM cartography',
    bgColor: '#e8e5dc',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 18,
    canvasFilter: 'none',
    cacheGroup: 'osm',
    urlTemplate: osmUrl,
  },
  'minimal-light': {
    id: 'minimal-light',
    name: 'Minimal Light',
    description: 'Muted editorial paper',
    bgColor: '#f1f0ec',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 18,
    canvasFilter: 'grayscale(0.84) brightness(1.05) contrast(0.90)',
    cacheGroup: 'osm',
    urlTemplate: osmUrl,
  },
  satellite: {
    id: 'satellite',
    name: 'Satellite',
    description: 'Aerial imagery with labels',
    bgColor: '#1f3644',
    attribution: 'Tiles © Esri, Maxar, Earthstar Geographics',
    maxZoom: 18,
    canvasFilter: 'none',
    cacheGroup: 'esri-sat',
    urlTemplate: esriImageryUrl,
    overlayUrlTemplate: esriBoundariesOverlayUrl,
    overlayCacheGroup: 'esri-ref',
  },
  borders: {
    id: 'borders',
    name: 'Borders',
    description: 'Country & state boundaries',
    bgColor: '#e8eef2',
    attribution: 'Tiles © Esri, OpenStreetMap',
    maxZoom: 18,
    canvasFilter: 'none',
    cacheGroup: 'esri-topo',
    urlTemplate: esriBordersTopoUrl,
  },
};

interface CachedTile {
  img: HTMLImageElement;
  loaded: boolean;
  failed: boolean;
  lastUsed: number;
}

export class TileCache {
  private cache = new Map<string, CachedTile>();
  private maxEntries = 520;
  private onTileLoad?: () => void;
  private pendingCount = 0;
  private rawBuffer: HTMLCanvasElement | null = null;
  private filteredBuffer: HTMLCanvasElement | null = null;

  constructor(onTileLoad?: () => void) {
    this.onTileLoad = onTileLoad;
  }

  public setOnTileLoad(cb?: () => void) {
    this.onTileLoad = cb;
  }

  private keyForGroup(group: string, z: number, x: number, y: number): string {
    return `${group}/${z}/${x}/${y}`;
  }

  private key(style: TileStyleId, z: number, x: number, y: number): string {
    return this.keyForGroup(TILE_STYLES[style].cacheGroup, z, x, y);
  }

  private requestByUrl(
    group: string,
    url: string,
    z: number,
    x: number,
    y: number
  ): HTMLImageElement | null {
    const maxTile = Math.pow(2, z);
    if (y < 0 || y >= maxTile) return null;
    const wrappedX = ((x % maxTile) + maxTile) % maxTile;
    const k = this.keyForGroup(group, z, wrappedX, y);
    const existing = this.cache.get(k);
    if (existing) {
      existing.lastUsed = performance.now();
      return existing.loaded ? existing.img : null;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const entry: CachedTile = { img, loaded: false, failed: false, lastUsed: performance.now() };
    this.cache.set(k, entry);
    this.pendingCount++;

    img.onload = () => {
      entry.loaded = true;
      this.pendingCount = Math.max(0, this.pendingCount - 1);
      this.evictIfNeeded();
      this.onTileLoad?.();
    };
    img.onerror = () => {
      entry.failed = true;
      this.pendingCount = Math.max(0, this.pendingCount - 1);
    };

    img.src = url;
    return null;
  }

  private evictIfNeeded() {
    if (this.cache.size <= this.maxEntries) return;
    const entries = Array.from(this.cache.entries()).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    const removeCount = this.cache.size - this.maxEntries;
    for (let i = 0; i < removeCount; i++) {
      this.cache.delete(entries[i][0]);
    }
  }

  public getOrRequest(
    style: TileStyleId,
    z: number,
    x: number,
    y: number
  ): HTMLImageElement | null {
    const def = TILE_STYLES[style];
    const maxTile = Math.pow(2, z);
    if (y < 0 || y >= maxTile) return null;
    const wrappedX = ((x % maxTile) + maxTile) % maxTile;
    const k = this.key(style, z, wrappedX, y);
    const existing = this.cache.get(k);
    if (existing) {
      existing.lastUsed = performance.now();
      return existing.loaded ? existing.img : null;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const entry: CachedTile = { img, loaded: false, failed: false, lastUsed: performance.now() };
    this.cache.set(k, entry);
    this.pendingCount++;

    img.onload = () => {
      entry.loaded = true;
      this.pendingCount = Math.max(0, this.pendingCount - 1);
      this.evictIfNeeded();
      this.onTileLoad?.();
    };
    img.onerror = () => {
      entry.failed = true;
      this.pendingCount = Math.max(0, this.pendingCount - 1);
    };

    img.src = def.urlTemplate(z, wrappedX, y);
    return null;
  }

  /**
   * Draws all tiles visible for the given camera/viewport via an isolated offscreen
   * buffer so CSS color grading never leaks onto routes, pins, or HUD text.
   */
  public drawTiles(
    ctx: CanvasRenderingContext2D,
    style: TileStyleId,
    cameraX: number,
    cameraY: number,
    zoom: number,
    width: number,
    height: number
  ) {
    const def = TILE_STYLES[style];
    const tileZoom = Math.max(1, Math.min(def.maxZoom, Math.round(zoom)));
    const tileCount = Math.pow(2, tileZoom);
    const worldScale = 256 * Math.pow(2, zoom);
    const tileScreenSize = worldScale / tileCount;

    const halfWWorld = width / (2 * worldScale);
    const halfHWorld = height / (2 * worldScale);

    const minTX = Math.floor((cameraX - halfWWorld) * tileCount);
    const maxTX = Math.floor((cameraX + halfWWorld) * tileCount);
    const minTY = Math.max(0, Math.floor((cameraY - halfHWorld) * tileCount));
    const maxTY = Math.min(tileCount - 1, Math.floor((cameraY + halfHWorld) * tileCount));

    if (!this.rawBuffer) this.rawBuffer = document.createElement('canvas');
    if (this.rawBuffer.width !== width || this.rawBuffer.height !== height) {
      this.rawBuffer.width = width;
      this.rawBuffer.height = height;
    }
    const rCtx = this.rawBuffer.getContext('2d');
    const targetCtx = rCtx ?? ctx;

    targetCtx.fillStyle = def.bgColor;
    targetCtx.fillRect(0, 0, width, height);

    const fallbackLevels = [tileZoom - 1, tileZoom - 2, tileZoom - 3].filter((z) => z >= 1);
    for (let tx = minTX; tx <= maxTX; tx++) {
      for (let ty = minTY; ty <= maxTY; ty++) {
        const directImg = this.getOrRequest(style, tileZoom, tx, ty);
        const destX = (tx / tileCount - cameraX) * worldScale + width * 0.5;
        const destY = (ty / tileCount - cameraY) * worldScale + height * 0.5;

        if (directImg) {
          targetCtx.drawImage(directImg, destX, destY, tileScreenSize + 0.6, tileScreenSize + 0.6);
          continue;
        }

        let drewFallback = false;
        for (const pz of fallbackLevels) {
          const shift = tileZoom - pz;
          const ptx = Math.floor(tx / Math.pow(2, shift));
          const pty = Math.floor(ty / Math.pow(2, shift));
          const pMax = Math.pow(2, pz);
          const wrappedPTX = ((ptx % pMax) + pMax) % pMax;
          const cached = this.cache.get(this.key(style, pz, wrappedPTX, pty));
          if (cached?.loaded) {
            const subScale = Math.pow(2, shift);
            const srcX = ((tx % subScale) + subScale) % subScale;
            const srcY = ty % subScale;
            const srcSize = cached.img.naturalWidth / subScale;
            targetCtx.drawImage(
              cached.img,
              srcX * srcSize,
              srcY * srcSize,
              srcSize,
              srcSize,
              destX,
              destY,
              tileScreenSize + 0.6,
              tileScreenSize + 0.6
            );
            drewFallback = true;
            break;
          }
        }
        if (!drewFallback) {
          targetCtx.fillStyle = def.bgColor;
          targetCtx.fillRect(destX, destY, tileScreenSize + 1, tileScreenSize + 1);
        }
      }
    }

    // Optional transparent reference overlay (e.g. country/state borders & labels on Satellite)
    if (def.overlayUrlTemplate && def.overlayCacheGroup) {
      for (let tx = minTX; tx <= maxTX; tx++) {
        for (let ty = minTY; ty <= maxTY; ty++) {
          const maxTile = Math.pow(2, tileZoom);
          const wrappedX = ((tx % maxTile) + maxTile) % maxTile;
          const overlayImg = this.requestByUrl(
            def.overlayCacheGroup,
            def.overlayUrlTemplate(tileZoom, wrappedX, ty),
            tileZoom,
            wrappedX,
            ty
          );
          if (overlayImg) {
            const destX = (tx / tileCount - cameraX) * worldScale + width * 0.5;
            const destY = (ty / tileCount - cameraY) * worldScale + height * 0.5;
            targetCtx.drawImage(overlayImg, destX, destY, tileScreenSize + 0.6, tileScreenSize + 0.6);
          }
        }
      }
    }

    if (!rCtx) return;

    if (def.canvasFilter && def.canvasFilter !== 'none') {
      if (!this.filteredBuffer) this.filteredBuffer = document.createElement('canvas');
      if (this.filteredBuffer.width !== width || this.filteredBuffer.height !== height) {
        this.filteredBuffer.width = width;
        this.filteredBuffer.height = height;
      }
      const fCtx = this.filteredBuffer.getContext('2d');
      if (fCtx) {
        fCtx.clearRect(0, 0, width, height);
        fCtx.filter = def.canvasFilter;
        fCtx.drawImage(this.rawBuffer, 0, 0);
        fCtx.filter = 'none';
        ctx.drawImage(this.filteredBuffer, 0, 0);
        return;
      }
    }

    ctx.drawImage(this.rawBuffer, 0, 0);
  }

  public async preloadCameras(
    style: TileStyleId,
    cameras: Array<{ centerX: number; centerY: number; zoom: number }>,
    width: number,
    height: number,
    onProgress?: (pct: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const def = TILE_STYLES[style];
    const requestedKeys = new Set<string>();
    const coords: Array<{ z: number; x: number; y: number; key: string; url: string }> = [];

    for (const cam of cameras) {
      const tileZoom = Math.max(1, Math.min(def.maxZoom, Math.round(cam.zoom)));
      const tileCount = Math.pow(2, tileZoom);
      const worldScale = 256 * Math.pow(2, cam.zoom);
      const halfWWorld = width / (2 * worldScale);
      const halfHWorld = height / (2 * worldScale);

      const minTX = Math.floor((cam.centerX - halfWWorld) * tileCount);
      const maxTX = Math.floor((cam.centerX + halfWWorld) * tileCount);
      const minTY = Math.max(0, Math.floor((cam.centerY - halfHWorld) * tileCount));
      const maxTY = Math.min(tileCount - 1, Math.floor((cam.centerY + halfHWorld) * tileCount));

      for (let tx = minTX; tx <= maxTX; tx++) {
        for (let ty = minTY; ty <= maxTY; ty++) {
          const wrappedX = ((tx % tileCount) + tileCount) % tileCount;
          const k = this.key(style, tileZoom, wrappedX, ty);
          if (!requestedKeys.has(k)) {
            requestedKeys.add(k);
            coords.push({
              z: tileZoom,
              x: wrappedX,
              y: ty,
              key: k,
              url: def.urlTemplate(tileZoom, wrappedX, ty),
            });
          }
          if (def.overlayUrlTemplate && def.overlayCacheGroup) {
            const ok = this.keyForGroup(def.overlayCacheGroup, tileZoom, wrappedX, ty);
            if (!requestedKeys.has(ok)) {
              requestedKeys.add(ok);
              coords.push({
                z: tileZoom,
                x: wrappedX,
                y: ty,
                key: ok,
                url: def.overlayUrlTemplate(tileZoom, wrappedX, ty),
              });
            }
          }
        }
      }
    }

    const capped = coords.slice(0, def.overlayUrlTemplate ? 260 : 180);
    if (capped.length === 0) {
      onProgress?.(1);
      return;
    }

    let completed = 0;
    const concurrency = 6;
    let cursor = 0;

    const loadOne = (c: { z: number; x: number; y: number; key: string; url: string }) =>
      new Promise<void>((resolve) => {
        const existing = this.cache.get(c.key);
        if (existing && (existing.loaded || existing.failed)) {
          completed++;
          onProgress?.(completed / capped.length);
          resolve();
          return;
        }
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.decoding = 'async';
        const entry: CachedTile = { img, loaded: false, failed: false, lastUsed: performance.now() };
        this.cache.set(c.key, entry);

        const done = () => {
          completed++;
          onProgress?.(completed / capped.length);
          resolve();
        };

        const timer = window.setTimeout(() => {
          entry.failed = true;
          done();
        }, 7000);

        img.onload = () => {
          window.clearTimeout(timer);
          entry.loaded = true;
          done();
        };
        img.onerror = () => {
          window.clearTimeout(timer);
          entry.failed = true;
          done();
        };
        img.src = c.url;
      });

    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < capped.length) {
        if (signal?.aborted) return;
        const idx = cursor++;
        await loadOne(capped[idx]);
      }
    });

    await Promise.all(workers);
    this.evictIfNeeded();
  }

  public get isBusy(): boolean {
    return this.pendingCount > 0;
  }

  public clear() {
    this.cache.clear();
  }
}
