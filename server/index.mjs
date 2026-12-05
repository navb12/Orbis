import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import { SwrCache } from './cache.mjs';
import { createChatServer } from './chat.mjs';
import {
  fetchCapitalWeather,
  fetchCountryBasics,
  fetchCountryNews,
  fetchCountryStats,
  fetchCountrySummary,
} from './providers.mjs';

dotenv.config();

const PORT = Number(process.env.PORT || 3001);
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*';

const TTL = {
  BASICS: 24 * 60 * 60 * 1000, // 24h
  SUMMARY: 24 * 60 * 60 * 1000, // 24h
  STATS: 24 * 60 * 60 * 1000, // 24h
  WEATHER: 10 * 60 * 1000, // 10m
  NEWS: 5 * 60 * 1000, // 5m
};

const STALE_GRACE = {
  STATIC: 7 * 24 * 60 * 60 * 1000, // 7d
  DYNAMIC: 2 * 60 * 60 * 1000, // 2h
};

const app = express();
const cache = new SwrCache();

app.use(
  cors({
    origin: CLIENT_ORIGIN === '*' ? true : CLIENT_ORIGIN.split(',').map((s) => s.trim()),
  })
);
app.use(express.json());

function sendCached(res, result) {
  res.setHeader('X-Cache', result.cacheState);
  res.json({
    data: result.data,
    fetchedAt: result.fetchedAt,
    cacheState: result.cacheState,
  });
}

function handleApiError(res, err, fallbackMessage) {
  const status = typeof err?.status === 'number' && err.status >= 400 ? err.status : 502;
  res.status(status).json({
    error: err?.message || fallbackMessage,
  });
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

app.get('/api/country/basics', async (req, res) => {
  const code = String(req.query.code || '').trim();
  const name = String(req.query.name || '').trim();
  if (!code && !name) {
    res.status(400).json({ error: 'Missing required query param: code or name' });
    return;
  }

  const key = `basics:${code || name.toLowerCase()}`;
  try {
    const result = await cache.getOrFetch(key, TTL.BASICS, STALE_GRACE.STATIC, () =>
      fetchCountryBasics({ code, name })
    );
    sendCached(res, result);
  } catch (err) {
    handleApiError(res, err, 'Failed to fetch country basics');
  }
});

app.get('/api/country/summary', async (req, res) => {
  const name = String(req.query.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Missing required query param: name' });
    return;
  }

  const key = `summary:${name.toLowerCase()}`;
  try {
    const result = await cache.getOrFetch(key, TTL.SUMMARY, STALE_GRACE.STATIC, () =>
      fetchCountrySummary({ name })
    );
    sendCached(res, result);
  } catch (err) {
    handleApiError(res, err, 'Failed to fetch Wikipedia summary');
  }
});

app.get('/api/country/weather', async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const capital = String(req.query.capital || '').trim();

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    res.status(400).json({ error: 'Missing or invalid numeric lat/lon query params' });
    return;
  }

  const key = `weather:${lat.toFixed(2)},${lon.toFixed(2)}`;
  try {
    const result = await cache.getOrFetch(key, TTL.WEATHER, STALE_GRACE.DYNAMIC, () =>
      fetchCapitalWeather({ lat, lon, capital })
    );
    sendCached(res, result);
  } catch (err) {
    handleApiError(res, err, 'Failed to fetch weather');
  }
});

app.get('/api/country/news', async (req, res) => {
  const name = String(req.query.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Missing required query param: name' });
    return;
  }

  const key = `news:${name.toLowerCase()}`;
  try {
    const result = await cache.getOrFetch(key, TTL.NEWS, STALE_GRACE.DYNAMIC, () =>
      fetchCountryNews({ name })
    );
    sendCached(res, result);
  } catch (err) {
    handleApiError(res, err, 'Failed to fetch latest news');
  }
});

app.get('/api/country/stats', async (req, res) => {
  const cca3 = String(req.query.cca3 || '').trim().toUpperCase();
  if (!cca3) {
    res.status(400).json({ error: 'Missing required query param: cca3' });
    return;
  }

  const key = `stats:${cca3}`;
  try {
    const result = await cache.getOrFetch(key, TTL.STATS, STALE_GRACE.STATIC, () =>
      fetchCountryStats({ cca3 })
    );
    sendCached(res, result);
  } catch (err) {
    handleApiError(res, err, 'Failed to fetch World Bank statistics');
  }
});

// Serve built SPA in production if dist/ exists
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const httpServer = http.createServer(app);
createChatServer({
  httpServer,
  corsOrigin: CLIENT_ORIGIN,
});

httpServer.listen(PORT, () => {
  console.log(`Orbis API & WebSocket chat server listening on http://localhost:${PORT}`);
});
