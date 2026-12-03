import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import worldLandTopology from 'world-atlas/land-50m.json';

export interface EarthMaskSampler {
  width: number;
  height: number;
  /** Sample land coverage [0..1] and coastal proximity [0..1] at (latDeg, lonDeg) */
  sample: (latDeg: number, lonDeg: number) => {
    isLand: boolean;
    landStrength: number;
    coastalFactor: number;
  };
}

/**
 * Deterministic 2D hash & smooth value noise for natural continent biome mottling
 * and ocean current modulation without runtime randomness flicker.
 */
function hash2D(ix: number, iy: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export function smoothNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2D(ix, iy);
  const b = hash2D(ix + 1, iy);
  const c = hash2D(ix, iy + 1);
  const d = hash2D(ix + 1, iy + 1);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export function fbm2D(x: number, y: number, octaves = 3): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * smoothNoise2D(x * freq, y * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return value / norm;
}

function lonToX(lon: number, width: number): number {
  return ((lon + 180) / 360) * width;
}

function latToY(lat: number, height: number): number {
  return ((90 - lat) / 180) * height;
}

function drawPolygonRings(
  ctx: CanvasRenderingContext2D,
  rings: number[][][],
  width: number,
  height: number
): void {
  // Check whether any ring wraps fully around 360 degrees (e.g. Antarctica).
  const unwrappedRings: { pts: [number, number][]; wraps360: boolean; minLon: number; maxLon: number }[] = [];

  for (const ring of rings) {
    if (ring.length < 3) continue;
    const pts: [number, number][] = [];
    let prevLon = ring[0][0];
    let minLon = prevLon;
    let maxLon = prevLon;
    pts.push([prevLon, ring[0][1]]);

    for (let i = 1; i < ring.length; i++) {
      let lon = ring[i][0];
      const lat = ring[i][1];
      while (lon - prevLon > 180) lon -= 360;
      while (lon - prevLon < -180) lon += 360;
      prevLon = lon;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      pts.push([lon, lat]);
    }

    const netSpan = Math.abs(pts[pts.length - 1][0] - pts[0][0]);
    const wraps360 = netSpan > 180;
    unwrappedRings.push({ pts, wraps360, minLon, maxLon });
  }

  // Handle Antarctica or polar rings that span 360 deg around the South Pole.
  if (unwrappedRings.some((r) => r.wraps360)) {
    const outer = unwrappedRings[0];
    if (!outer) return;
    // Trace the coastline and route any +/-180 seam jump down along the bottom edge (South Pole).
    const basePts = rings[0];
    ctx.beginPath();
    for (let i = 0; i < basePts.length; i++) {
      const [lon, lat] = basePts[i];
      if (i > 0 && Math.abs(lon - basePts[i - 1][0]) > 180) {
        const prevLon = basePts[i - 1][0];
        const prevLat = basePts[i - 1][1];
        const edgeX1 = prevLon > 0 ? width : 0;
        const edgeX2 = lon > 0 ? width : 0;
        ctx.lineTo(edgeX1, latToY(prevLat, height));
        ctx.lineTo(edgeX1, height);
        ctx.lineTo(edgeX2, height);
        ctx.lineTo(edgeX2, latToY(lat, height));
        ctx.lineTo(lonToX(lon, width), latToY(lat, height));
        continue;
      }
      const x = lonToX(lon, width);
      const y = latToY(lat, height);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill('nonzero');
    return;
  }

  // Normal polygon (possibly crossing +/-180 antimeridian): draw with shifts if needed
  const shifts = [0];
  let globalMinLon = Infinity;
  let globalMaxLon = -Infinity;
  for (const r of unwrappedRings) {
    if (r.minLon < globalMinLon) globalMinLon = r.minLon;
    if (r.maxLon > globalMaxLon) globalMaxLon = r.maxLon;
  }
  if (globalMinLon < -180) shifts.push(360);
  if (globalMaxLon > 180) shifts.push(-360);

  for (const shift of shifts) {
    ctx.beginPath();
    for (const r of unwrappedRings) {
      for (let i = 0; i < r.pts.length; i++) {
        const x = lonToX(r.pts[i][0] + shift, width);
        const y = latToY(r.pts[i][1], height);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
}

let cachedSampler: EarthMaskSampler | null = null;

/**
 * Builds and caches an equirectangular geographic land/ocean & coastal mask
 * rasterized directly from Natural Earth 50m TopoJSON data (`world-atlas`).
 */
export function getEarthMaskSampler(width = 2048, height = 1024): EarthMaskSampler {
  if (cachedSampler && cachedSampler.width === width && cachedSampler.height === height) {
    return cachedSampler;
  }

  const landCanvas = document.createElement('canvas');
  landCanvas.width = width;
  landCanvas.height = height;
  const ctx = landCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not initialize 2D context for Earth mask');
  }

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';

  const topology = worldLandTopology as unknown as Topology<{
    land: GeometryCollection;
  }>;
  const geo = feature(topology, topology.objects.land);

  const features = geo.type === 'FeatureCollection' ? geo.features : [geo];
  for (const feat of features) {
    if (!('geometry' in feat) || !feat.geometry) continue;
    const geom = feat.geometry;
    if (geom.type === 'Polygon') {
      drawPolygonRings(ctx, geom.coordinates, width, height);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        drawPolygonRings(ctx, poly, width, height);
      }
    }
  }

  const landData = ctx.getImageData(0, 0, width, height).data;

  // Create a lower-res blurred mask to evaluate coastal proximity smoothly
  const blurW = 512;
  const blurH = 256;
  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = blurW;
  blurCanvas.height = blurH;
  const blurCtx = blurCanvas.getContext('2d', { willReadFrequently: true });
  if (!blurCtx) {
    throw new Error('Could not initialize 2D context for coastal blur mask');
  }
  blurCtx.filter = 'blur(3.5px)';
  blurCtx.drawImage(landCanvas, 0, 0, blurW, blurH);
  const blurData = blurCtx.getImageData(0, 0, blurW, blurH).data;

  const sample = (latDeg: number, lonDeg: number) => {
    const normLon = ((((lonDeg + 180) % 360) + 360) % 360) / 360;
    const normLat = Math.min(0.9999, Math.max(0, (90 - latDeg) / 180));

    const px = Math.min(width - 1, Math.floor(normLon * width));
    const py = Math.min(height - 1, Math.floor(normLat * height));
    const idx = (py * width + px) * 4;
    const landVal = landData[idx] / 255;

    const bx = Math.min(blurW - 1, Math.floor(normLon * blurW));
    const by = Math.min(blurH - 1, Math.floor(normLat * blurH));
    const bIdx = (by * blurW + bx) * 4;
    const blurVal = blurData[bIdx] / 255;

    // Peaks near coastlines (where blurred value is ~0.5)
    const coastalFactor = Math.max(0, 1 - Math.abs(blurVal - 0.5) * 2.5);

    return {
      isLand: landVal >= 0.45,
      landStrength: landVal,
      coastalFactor,
    };
  };

  cachedSampler = { width, height, sample };
  return cachedSampler;
}
