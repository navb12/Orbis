export interface CountryBasics {
  name: string;
  officialName: string;
  cca2: string | null;
  cca3: string | null;
  ccn3: string | null;
  capital: string | null;
  capitalCoords: { lat: number; lon: number } | null;
  population: number | null;
  area: number | null;
  languages: string[];
  currencies: { code: string; name: string; symbol: string }[];
  region: string | null;
  subregion: string | null;
  flagUrl: string | null;
  flagAlt: string;
  timezones: string[];
}

export interface CountrySummary {
  title: string;
  description: string | null;
  extract: string;
  thumbnailUrl: string | null;
  pageUrl: string;
}

export interface CapitalWeather {
  locationName: string;
  temperatureC: number | null;
  apparentTempC: number | null;
  humidityPercent: number | null;
  windSpeedKmh: number | null;
  weatherCode: number | null;
  condition: string;
  isDay: boolean;
  timezoneAbbreviation: string | null;
  observedAt: string | null;
}

export interface NewsArticle {
  title: string;
  source: string;
  url: string;
  publishedAt: string | null;
}

export interface CountryNews {
  articles: NewsArticle[];
}

export interface CountryStats {
  gdpUsd: number | null;
  gdpYear: string | null;
  lifeExpectancy: number | null;
  lifeExpectancyYear: string | null;
}

export interface ApiResponsePayload<T> {
  data: T;
  fetchedAt: number;
  cacheState?: string;
}

const CLIENT_TTL = {
  basics: 24 * 60 * 60 * 1000,
  summary: 24 * 60 * 60 * 1000,
  stats: 24 * 60 * 60 * 1000,
  weather: 10 * 60 * 1000,
  news: 5 * 60 * 1000,
};

interface ClientCacheEntry {
  data: unknown;
  fetchedAt: number;
  storedAt: number;
}

const clientCache = new Map<string, ClientCacheEntry>();

async function requestWithCache<T>(
  cacheKey: string,
  ttlMs: number,
  url: string,
  signal?: AbortSignal,
  forceRefresh = false
): Promise<ApiResponsePayload<T>> {
  if (!forceRefresh) {
    const cached = clientCache.get(cacheKey);
    if (cached && Date.now() - cached.storedAt < ttlMs) {
      return {
        data: cached.data as T,
        fetchedAt: cached.fetchedAt,
        cacheState: 'CLIENT_HIT',
      };
    }
  }

  const res = await fetch(url, { signal });
  const body = (await res.json().catch(() => ({}))) as Partial<ApiResponsePayload<T>> & {
    error?: string;
  };

  if (!res.ok) {
    throw new Error(body.error || `Request failed (${res.status})`);
  }

  const fetchedAt = typeof body.fetchedAt === 'number' ? body.fetchedAt : Date.now();
  clientCache.set(cacheKey, {
    data: body.data,
    fetchedAt,
    storedAt: Date.now(),
  });

  return {
    data: body.data as T,
    fetchedAt,
    cacheState: body.cacheState,
  };
}

export function getCachedBasics(key: string): ApiResponsePayload<CountryBasics> | null {
  const entry = clientCache.get(`basics:${key}`);
  if (!entry || Date.now() - entry.storedAt >= CLIENT_TTL.basics) return null;
  return { data: entry.data as CountryBasics, fetchedAt: entry.fetchedAt, cacheState: 'CLIENT_HIT' };
}

export function fetchBasics(
  countryKey: string,
  isoNumeric: string | null,
  name: string,
  signal?: AbortSignal,
  forceRefresh = false
): Promise<ApiResponsePayload<CountryBasics>> {
  const params = new URLSearchParams();
  if (isoNumeric) params.set('code', isoNumeric);
  params.set('name', name);
  return requestWithCache<CountryBasics>(
    `basics:${countryKey}`,
    CLIENT_TTL.basics,
    `/api/country/basics?${params.toString()}`,
    signal,
    forceRefresh
  );
}

export function fetchSummary(
  countryKey: string,
  name: string,
  signal?: AbortSignal,
  forceRefresh = false
): Promise<ApiResponsePayload<CountrySummary>> {
  const params = new URLSearchParams({ name });
  return requestWithCache<CountrySummary>(
    `summary:${countryKey}`,
    CLIENT_TTL.summary,
    `/api/country/summary?${params.toString()}`,
    signal,
    forceRefresh
  );
}

export function fetchWeather(
  countryKey: string,
  lat: number,
  lon: number,
  capital: string,
  signal?: AbortSignal,
  forceRefresh = false
): Promise<ApiResponsePayload<CapitalWeather>> {
  const params = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
    capital,
  });
  return requestWithCache<CapitalWeather>(
    `weather:${countryKey}:${lat.toFixed(2)},${lon.toFixed(2)}`,
    CLIENT_TTL.weather,
    `/api/country/weather?${params.toString()}`,
    signal,
    forceRefresh
  );
}

export function fetchNews(
  countryKey: string,
  name: string,
  signal?: AbortSignal,
  forceRefresh = false
): Promise<ApiResponsePayload<CountryNews>> {
  const params = new URLSearchParams({ name });
  return requestWithCache<CountryNews>(
    `news:${countryKey}`,
    CLIENT_TTL.news,
    `/api/country/news?${params.toString()}`,
    signal,
    forceRefresh
  );
}

export function fetchStats(
  countryKey: string,
  cca3: string,
  signal?: AbortSignal,
  forceRefresh = false
): Promise<ApiResponsePayload<CountryStats>> {
  const params = new URLSearchParams({ cca3 });
  return requestWithCache<CountryStats>(
    `stats:${countryKey}:${cca3}`,
    CLIENT_TTL.stats,
    `/api/country/stats?${params.toString()}`,
    signal,
    forceRefresh
  );
}
