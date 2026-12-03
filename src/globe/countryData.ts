import { geoArea, geoBounds, geoCentroid, geoContains, geoDistance } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Feature, Geometry, MultiPolygon, Polygon, Position } from 'geojson';
import type { Topology, GeometryCollection } from 'topojson-specification';
import countriesTopology from 'world-atlas/countries-50m.json';
import type { GlobeCoordinates } from './types';

interface LonLatBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  crossesAntimeridian: boolean;
}

export interface CountryRecord {
  /** 1-based shader attribute index (0 is reserved for ocean / no country) */
  index: number;
  /** Unique identifier (ISO 3166-1 numeric code when available, else name) */
  id: string;
  /** ISO 3166-1 numeric code (3-digit string) if present in Natural Earth */
  isoNumeric: string | null;
  /** Country display name from Natural Earth */
  name: string;
  /** Full GeoJSON feature (used for point-in-polygon detection across all territories) */
  feature: Feature<Polygon | MultiPolygon>;
  /** Largest polygon by spherical area (used for centroid & zoom framing) */
  largestPolygon: Feature<Polygon>;
  /** Centroid of the largest polygon */
  centroid: GlobeCoordinates;
  /** Spherical angular radius (radians) from centroid to largest polygon perimeter */
  angularRadiusRad: number;
  /** Bounding box of full country feature for O(1) point-in-polygon pre-filtering */
  bbox: LonLatBox;
  /** Per-polygon bounding boxes for MultiPolygons */
  polygonBoxes: LonLatBox[];
}

function normalizeLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function computeBox(f: Feature<Geometry>): LonLatBox {
  const [[minLon, minLat], [maxLon, maxLat]] = geoBounds(f);
  return {
    minLon,
    minLat,
    maxLon,
    maxLat,
    crossesAntimeridian: minLon > maxLon,
  };
}

function boxContains(box: LonLatBox, lon: number, lat: number): boolean {
  // Small 0.25° pad guards floating-point boundary edge cases
  if (lat < box.minLat - 0.25 || lat > box.maxLat + 0.25) return false;
  if (box.crossesAntimeridian) {
    return lon >= box.minLon - 0.25 || lon <= box.maxLon + 0.25;
  }
  return lon >= box.minLon - 0.25 && lon <= box.maxLon + 0.25;
}

function pickLargestPolygon(geom: Polygon | MultiPolygon): Feature<Polygon> {
  if (geom.type === 'Polygon') {
    return { type: 'Feature', properties: {}, geometry: geom };
  }

  let bestPoly: Position[][] = geom.coordinates[0];
  let bestArea = -1;

  for (const polyCoords of geom.coordinates) {
    const candidate: Feature<Polygon> = {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Polygon', coordinates: polyCoords },
    };
    const area = geoArea(candidate);
    if (Number.isFinite(area) && area > bestArea) {
      bestArea = area;
      bestPoly = polyCoords;
    }
  }

  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: bestPoly },
  };
}

function computeAngularRadius(largestPoly: Feature<Polygon>, centroid: GlobeCoordinates): number {
  const centerPt: [number, number] = [centroid.lon, centroid.lat];
  const outerRing = largestPoly.geometry.coordinates[0] ?? [];
  let maxDist = 0;

  for (let i = 0; i < outerRing.length; i++) {
    const [lon, lat] = outerRing[i];
    const d = geoDistance(centerPt, [lon, lat]);
    if (Number.isFinite(d) && d > maxDist) {
      maxDist = d;
    }
  }

  // Fallback derived from spherical area if ring was degenerate
  if (maxDist <= 0) {
    const area = Math.max(1e-7, geoArea(largestPoly));
    maxDist = Math.sqrt(area / Math.PI);
  }

  return Math.min(Math.PI * 0.45, Math.max(0.003, maxDist));
}

let cachedCountries: CountryRecord[] | null = null;

/**
 * Loads and precomputes all country polygons, bounding boxes, largest-polygon
 * centroids, and angular sizes once at startup for 60fps hover and click detection.
 */
export function getCountries(): CountryRecord[] {
  if (cachedCountries) return cachedCountries;

  const topology = countriesTopology as unknown as Topology<{
    countries: GeometryCollection<{ name?: string }>;
  }>;
  const geo = feature(topology, topology.objects.countries);
  const features = geo.type === 'FeatureCollection' ? geo.features : [geo];

  const records: CountryRecord[] = [];
  let shaderIndex = 1;

  for (const feat of features) {
    if (!('geometry' in feat) || !feat.geometry) continue;
    if (feat.geometry.type !== 'Polygon' && feat.geometry.type !== 'MultiPolygon') continue;

    const typedFeat = feat as Feature<Polygon | MultiPolygon, { name?: string }>;
    const rawName = typedFeat.properties?.name?.trim();
    if (!rawName) continue;

    const rawId = typedFeat.id !== undefined && typedFeat.id !== null ? String(typedFeat.id).trim() : '';
    const isoNumeric = /^\d+$/.test(rawId) ? rawId.padStart(3, '0') : null;
    const id = isoNumeric ?? rawName;

    const largestPolygon = pickLargestPolygon(typedFeat.geometry);
    const [rawLon, rawLat] = geoCentroid(largestPolygon);
    const centroid: GlobeCoordinates = {
      lon: Number.isFinite(rawLon) ? normalizeLon(rawLon) : 0,
      lat: Number.isFinite(rawLat) ? Math.max(-85, Math.min(85, rawLat)) : 0,
    };

    const angularRadiusRad = computeAngularRadius(largestPolygon, centroid);
    const bbox = computeBox(typedFeat);

    const polygonBoxes: LonLatBox[] =
      typedFeat.geometry.type === 'Polygon'
        ? [bbox]
        : typedFeat.geometry.coordinates.map((polyCoords) =>
            computeBox({
              type: 'Feature',
              properties: {},
              geometry: { type: 'Polygon', coordinates: polyCoords },
            })
          );

    records.push({
      index: shaderIndex++,
      id,
      isoNumeric,
      name: rawName,
      feature: typedFeat,
      largestPolygon,
      centroid,
      angularRadiusRad,
      bbox,
      polygonBoxes,
    });
  }

  // Sort smallest-area countries earlier when checking overlaps (e.g. Vatican/San Marino inside Italy, Lesotho inside South Africa)
  records.sort((a, b) => a.angularRadiusRad - b.angularRadiusRad);

  cachedCountries = records;
  return cachedCountries;
}

/**
 * Finds the country containing the given geographic coordinates using
 * precomputed bounding-box rejection followed by exact spherical `geoContains`.
 */
export function findCountryAt(latDeg: number, lonDeg: number): CountryRecord | null {
  const countries = getCountries();
  const lon = normalizeLon(lonDeg);
  const lat = Math.max(-90, Math.min(90, latDeg));
  const pt: [number, number] = [lon, lat];

  for (let i = 0; i < countries.length; i++) {
    const country = countries[i];
    if (!boxContains(country.bbox, lon, lat)) continue;

    // Fast polygon-level box check before exact spherical geoContains
    let anyPolyBox = false;
    for (let p = 0; p < country.polygonBoxes.length; p++) {
      if (boxContains(country.polygonBoxes[p], lon, lat)) {
        anyPolyBox = true;
        break;
      }
    }
    if (!anyPolyBox) continue;

    if (geoContains(country.feature, pt)) {
      return country;
    }
  }

  return null;
}
