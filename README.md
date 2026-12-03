# Orbis — Interactive 3D Dot-Matrix Earth & Country Explorer

An interactive 3D dot-matrix globe built with React, Three.js (`@react-three/fiber`), `world-atlas`, and `d3-geo`, backed by a lightweight Express API proxy with stale-while-revalidate caching.

## Architecture

### Frontend (`src/`)
- **Globe Core (`src/globe/`)**
  - `earthMask.ts` & `earthGeometry.ts`: Rasterizes Natural Earth 50m land boundaries onto an equirectangular mask and builds a spherical latitude-row LED dot-matrix `BufferGeometry` (`aCountryIndex` attribute per land dot for zero-rerender hover/selection highlighting).
  - `dotMatrixShader.ts`: Custom GLSL shaders for the LED dot matrix, subtle scanline/telemetry shimmer, BackSide Fresnel blue atmospheric glow, and orbital telemetry arcs.
  - `countryData.ts`: Precomputes Natural Earth 50m country GeoJSON polygons, bounding boxes, largest-polygon centroids (avoiding overseas territories/Alaska skew), and spherical angular sizes for fast point-in-polygon lookups (`d3-geo`).
  - `cameraController.ts`: Spherical interpolation (`slerp`) along the globe surface over ~1.2s ease-in-out and bounding-size camera distance calculation.
  - `PinManager.tsx`: 3D glowing marker with pulsing ring, stem drop-in animation, far-side fade, and projected DOM label.
  - `DotMatrixEarth.tsx` & `EarthCanvas.tsx`: R3F scene, pointer-capture dragging with inertia, arrow-key navigation, analytical sphere raycast hover/click detection, and `Esc` / back-to-globe handling.
- **API Client & UI (`src/api/`, `src/hooks/`, `src/components/`)**
  - `countryApi.ts`: Typed API client with an in-memory `Map` cache and `AbortSignal` support.
  - `useCountryData.ts`: Parallel section fetching, request cancellation via `AbortController` on country switch, per-section retries, and live refresh intervals (news every 5 min, weather every 10 min).
  - `CountryPanel.tsx`: Responsive right-hand glass panel on desktop and bottom sheet on mobile with skeleton loaders, error/retry states, and live timestamps.

### Backend Proxy (`server/`)
- `server/index.mjs`: Express proxy serving `/api/country/basics`, `/api/country/summary`, `/api/country/weather`, `/api/country/news`, and `/api/country/stats`.
- `server/cache.mjs`: In-memory Stale-While-Revalidate (SWR) cache with in-flight deduplication (`24h` TTL for basics/summary/stats, `10m` for weather, `5m` for news).
- `server/providers.mjs`: Upstream adapters for REST Countries, Wikipedia REST API, Open-Meteo, GDELT DOC API (with Google News RSS fallback), and World Bank API.

## Setup & Running

1. Copy `.env.example` to `.env` if you want to customize the port or timeouts (no paid API keys are required):
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run both the Vite client and Express API proxy in development:
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - Backend API proxy: `http://localhost:3001` (proxied automatically under `/api` by Vite)

4. Production build and serve:
   ```bash
   npm run build
   npm start
   ```
