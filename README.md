# Trailback — Private Google Maps Timeline Atlas

Turn your exported Google Maps `Timeline.json` into a smooth **9:16 vertical travel animation** on free OpenStreetMap imagery — with a live km odometer, unique colors per trip, and automatic Home & Work hiding.

## 100% On-Device Privacy

- **Zero backend, zero uploads, zero tracking.** Your `Timeline.json` is parsed strictly inside your browser memory using the `File` API.
- Only public map tiles (OpenStreetMap) are fetched to draw the background map. Three themes (**Warm Atlas**, **OpenStreetMap**, **Minimal Light**) are styled locally via an isolated Canvas 2D buffer with zero API keys.
- Start & stop location names are resolved **offline** using a lazily loaded global **GeoNames `cities15000`** gazetteer (34,313 cities/towns worldwide, ~457 KB gzipped, CC BY 4.0) with a `1° × 1°` spatial index — zero user coordinates ever leave the device. An optional opt-in button fetches smaller villages/suburbs via OpenStreetMap Nominatim using rounded ~1 km coordinates (Home & Work zones are always skipped).
- Home & Work locations (detected from `userLocationProfile.frequentPlaces` and inferred visits) are automatically trimmed from trip start/end points before rendering and video export.
- `Timeline.json` is explicitly listed in `.gitignore` so personal location history is never committed.

## Supported Formats

- **On-device Android / iOS export** (`Timeline.json` with `semanticSegments`, `rawSignals`, `userLocationProfile`)
- **Legacy Google Takeout Semantic Location History** (`timelineObjects`)
- **Legacy Google Takeout `Records.json`** (`locations`)

## How to Export Your Timeline Data

- **Android:** Settings → Location → Location services → Timeline → **Export Timeline data**
- **iPhone:** Google Maps → Profile photo → Settings → Personal content (or Location & privacy) → **Export Timeline data**

## Run Locally

```bash
npm install
npm run dev
```

Open the local URL printed by Vite, drop in your `Timeline.json` (or click **Try Demo Trips**), customize the style/trips/privacy settings, and click **Export Video** to download your 9:16 reel (`.mp4` or `.webm` directly from your browser).

## Build & Deploy

```bash
npm run build
```

Deploy the static `dist/` folder anywhere (Vercel, Netlify, Cloudflare Pages, GitHub Pages) — no server required.
