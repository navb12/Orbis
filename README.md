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
- **API Client, Chat & UI (`src/api/`, `src/chat/`, `src/layout/`, `src/hooks/`, `src/components/`)**
  - `countryApi.ts`: Typed API client with an in-memory `Map` cache and `AbortSignal` support.
  - `useCountryData.ts`: Parallel section fetching, request cancellation via `AbortController` on country switch, per-section retries, and live refresh intervals (news every 5 min, weather every 10 min).
  - `layoutManager.ts`: Responsive layout metrics (`--orbis-chat-width: 340px`, `--orbis-info-width: 380px`, `900–1200px` auto-collapse, `<900px` mobile bottom sheet) and `PerspectiveCamera.setViewOffset` calculations so the focused country stays centered in the unobstructed area.
  - `chatService.ts`: Transport-agnostic `ChatService` interface backed by `socket.io-client` with auto-reconnect and incremental missed-message catch-up.
  - `chatStore.ts`: External store (`useSyncExternalStore` + direct DOM presence subscription for the 3D pin label) keeping chat state out of the 60fps Three.js render loop.
  - `ChatPanel.tsx`, `CountryPanel.tsx`, `MobileCountrySheet.tsx`, & `CountryWorkspace.tsx`: Symmetrical left/right glass panels on desktop and a dual-tab (`Info` / `Chat`) draggable bottom sheet on mobile.

### Backend Proxy & Chat (`server/`)
- `server/index.mjs`: Express + Node `http.Server` serving `/api/country/*` endpoints and attaching Socket.IO WebSockets.
- `server/chat.mjs`: Country-level rooms (`ISO_<code_or_slug>`), HMAC-signed anonymous session tokens, SQLite persistence (`node:sqlite` with 7-day retention pruning), 50-message per-room in-memory cache, 1 update/sec throttled presence, profanity masking, duplicate-spam blocking, per-user rate limiting (5 msgs / 10s), per-IP connection limits, and message reporting.
- `server/cache.mjs`: In-memory Stale-While-Revalidate (SWR) cache with in-flight deduplication (`24h` TTL for basics/summary/stats, `10m` for weather, `5m` for news).
- `server/providers.mjs`: Upstream adapters for REST Countries, Wikipedia REST API, Open-Meteo, GDELT DOC API (with Google News RSS fallback), and World Bank API.

## Setup & Running

1. Copy `.env.example` to `.env` if you want to customize ports, secrets, or chat limits (no paid API keys are required):
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run both the Vite client and Express + Socket.IO server in development (requires Node.js 22.5+ / 24+ for built-in `node:sqlite`):
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - Backend API & WebSocket server: `http://localhost:3001` (Vite proxies `/api` and `/socket.io` automatically)

4. Production build and serve:
   ```bash
   npm run build
   npm start
   ```

## Hosting Notes (WebSockets)
Because live chat uses persistent **Socket.IO WebSocket connections**, **serverless platforms like Vercel Functions or Netlify Functions cannot host the backend chat server**.
- Host `server/index.mjs` on a stateful Node host with WebSocket and persistent disk support (for SQLite `server/data/orbis-chat.db`), such as **Render**, **Railway**, or **Fly.io**.
- If you host the static `dist/` frontend separately (e.g. on Vercel/Cloudflare Pages), set `VITE_CHAT_SERVER_URL` to your backend WebSocket URL and include your frontend origin in `CLIENT_ORIGIN` on the backend.
