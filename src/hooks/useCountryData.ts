import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchBasics,
  fetchNews,
  fetchStats,
  fetchSummary,
  fetchWeather,
  type CapitalWeather,
  type CountryBasics,
  type CountryNews,
  type CountryStats,
  type CountrySummary,
} from '../api/countryApi';
import type { CountryRecord } from '../globe';

export interface SectionState<T> {
  status: 'idle' | 'loading' | 'success' | 'error';
  data: T | null;
  fetchedAt: number | null;
  error: string | null;
}

export interface UseCountryDataResult {
  basics: SectionState<CountryBasics>;
  summary: SectionState<CountrySummary>;
  weather: SectionState<CapitalWeather>;
  news: SectionState<CountryNews>;
  stats: SectionState<CountryStats>;
  retryBasics: () => void;
  retrySummary: () => void;
  retryWeather: () => void;
  retryNews: () => void;
  retryStats: () => void;
}

const WEATHER_REFRESH_MS = 10 * 60 * 1000;
const NEWS_REFRESH_MS = 5 * 60 * 1000;

function idleSection<T>(): SectionState<T> {
  return { status: 'idle', data: null, fetchedAt: null, error: null };
}

function loadingSection<T>(prevData: T | null = null, prevFetchedAt: number | null = null): SectionState<T> {
  return { status: 'loading', data: prevData, fetchedAt: prevFetchedAt, error: null };
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Coordinates parallel fetching, client caching, AbortController cancellation
 * on country switch, per-section retry, and automatic weather/news refresh intervals.
 */
export function useCountryData(country: CountryRecord | null): UseCountryDataResult {
  const [basics, setBasics] = useState<SectionState<CountryBasics>>(idleSection);
  const [summary, setSummary] = useState<SectionState<CountrySummary>>(idleSection);
  const [weather, setWeather] = useState<SectionState<CapitalWeather>>(idleSection);
  const [news, setNews] = useState<SectionState<CountryNews>>(idleSection);
  const [stats, setStats] = useState<SectionState<CountryStats>>(idleSection);

  const activeCountryIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const resolvedCoordsRef = useRef<{ lat: number; lon: number; capital: string } | null>(null);
  const resolvedCca3Ref = useRef<string | null>(null);

  const loadSummary = useCallback(
    async (c: CountryRecord, signal: AbortSignal, forceRefresh = false) => {
      setSummary((prev) => loadingSection(prev.data, prev.fetchedAt));
      try {
        const res = await fetchSummary(c.id, c.name, signal, forceRefresh);
        if (signal.aborted || activeCountryIdRef.current !== c.id) return;
        setSummary({ status: 'success', data: res.data, fetchedAt: res.fetchedAt, error: null });
      } catch (err) {
        if (isAbortError(err) || activeCountryIdRef.current !== c.id) return;
        setSummary((prev) => ({
          status: prev.data ? 'success' : 'error',
          data: prev.data,
          fetchedAt: prev.fetchedAt,
          error: err instanceof Error ? err.message : 'Unable to load summary',
        }));
      }
    },
    []
  );

  const loadNews = useCallback(
    async (c: CountryRecord, signal: AbortSignal, forceRefresh = false) => {
      setNews((prev) => (prev.data ? prev : loadingSection()));
      try {
        const res = await fetchNews(c.id, c.name, signal, forceRefresh);
        if (signal.aborted || activeCountryIdRef.current !== c.id) return;
        setNews({ status: 'success', data: res.data, fetchedAt: res.fetchedAt, error: null });
      } catch (err) {
        if (isAbortError(err) || activeCountryIdRef.current !== c.id) return;
        setNews((prev) => ({
          status: prev.data ? 'success' : 'error',
          data: prev.data,
          fetchedAt: prev.fetchedAt,
          error: err instanceof Error ? err.message : 'Unable to load latest news',
        }));
      }
    },
    []
  );

  const loadWeather = useCallback(
    async (
      c: CountryRecord,
      lat: number,
      lon: number,
      capital: string,
      signal: AbortSignal,
      forceRefresh = false
    ) => {
      setWeather((prev) => (prev.data ? prev : loadingSection()));
      try {
        const res = await fetchWeather(c.id, lat, lon, capital, signal, forceRefresh);
        if (signal.aborted || activeCountryIdRef.current !== c.id) return;
        setWeather({ status: 'success', data: res.data, fetchedAt: res.fetchedAt, error: null });
      } catch (err) {
        if (isAbortError(err) || activeCountryIdRef.current !== c.id) return;
        setWeather((prev) => ({
          status: prev.data ? 'success' : 'error',
          data: prev.data,
          fetchedAt: prev.fetchedAt,
          error: err instanceof Error ? err.message : 'Unable to load weather',
        }));
      }
    },
    []
  );

  const loadStats = useCallback(
    async (c: CountryRecord, cca3: string, signal: AbortSignal, forceRefresh = false) => {
      setStats((prev) => loadingSection(prev.data, prev.fetchedAt));
      try {
        const res = await fetchStats(c.id, cca3, signal, forceRefresh);
        if (signal.aborted || activeCountryIdRef.current !== c.id) return;
        setStats({ status: 'success', data: res.data, fetchedAt: res.fetchedAt, error: null });
      } catch (err) {
        if (isAbortError(err) || activeCountryIdRef.current !== c.id) return;
        setStats((prev) => ({
          status: prev.data ? 'success' : 'error',
          data: prev.data,
          fetchedAt: prev.fetchedAt,
          error: err instanceof Error ? err.message : 'Unable to load World Bank stats',
        }));
      }
    },
    []
  );

  const loadBasicsAndDependents = useCallback(
    async (c: CountryRecord, signal: AbortSignal, forceRefresh = false) => {
      setBasics((prev) => loadingSection(prev.data, prev.fetchedAt));
      setWeather((prev) => (prev.data ? prev : loadingSection()));
      setStats((prev) => (prev.data ? prev : loadingSection()));

      try {
        const res = await fetchBasics(c.id, c.isoNumeric, c.name, signal, forceRefresh);
        if (signal.aborted || activeCountryIdRef.current !== c.id) return;

        setBasics({ status: 'success', data: res.data, fetchedAt: res.fetchedAt, error: null });

        const targetLat = res.data.capitalCoords?.lat ?? c.centroid.lat;
        const targetLon = res.data.capitalCoords?.lon ?? c.centroid.lon;
        const targetCap = res.data.capital ?? c.name;
        resolvedCoordsRef.current = { lat: targetLat, lon: targetLon, capital: targetCap };

        const cca3 = res.data.cca3;
        resolvedCca3Ref.current = cca3;

        // Fire capital weather + World Bank stats in parallel once basics resolves
        void loadWeather(c, targetLat, targetLon, targetCap, signal, forceRefresh);
        if (cca3) {
          void loadStats(c, cca3, signal, forceRefresh);
        } else {
          setStats({ status: 'error', data: null, fetchedAt: null, error: 'ISO code unavailable' });
        }

        // If REST Countries returned a cleaner canonical name, also keep summary/news aligned
      } catch (err) {
        if (isAbortError(err) || activeCountryIdRef.current !== c.id) return;
        setBasics({
          status: 'error',
          data: null,
          fetchedAt: null,
          error: err instanceof Error ? err.message : 'Unable to load country details',
        });

        // Fall back to polygon centroid for weather so basics failure doesn't break weather
        resolvedCoordsRef.current = {
          lat: c.centroid.lat,
          lon: c.centroid.lon,
          capital: c.name,
        };
        void loadWeather(c, c.centroid.lat, c.centroid.lon, c.name, signal, forceRefresh);
        setStats({ status: 'error', data: null, fetchedAt: null, error: 'Requires country code' });
      }
    },
    [loadStats, loadWeather]
  );

  useEffect(() => {
    abortRef.current?.abort();
    resolvedCoordsRef.current = null;
    resolvedCca3Ref.current = null;

    if (!country) {
      activeCountryIdRef.current = null;
      abortRef.current = null;
      setBasics(idleSection());
      setSummary(idleSection());
      setWeather(idleSection());
      setNews(idleSection());
      setStats(idleSection());
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    activeCountryIdRef.current = country.id;

    setBasics(loadingSection());
    setSummary(loadingSection());
    setWeather(loadingSection());
    setNews(loadingSection());
    setStats(loadingSection());

    // Fetch independent sections in parallel
    void loadBasicsAndDependents(country, controller.signal);
    void loadSummary(country, controller.signal);
    void loadNews(country, controller.signal);

    // Auto-refresh intervals while panel stays open
    const newsTimer = window.setInterval(() => {
      if (!controller.signal.aborted && activeCountryIdRef.current === country.id) {
        void loadNews(country, controller.signal, true);
      }
    }, NEWS_REFRESH_MS);

    const weatherTimer = window.setInterval(() => {
      const coords = resolvedCoordsRef.current;
      if (coords && !controller.signal.aborted && activeCountryIdRef.current === country.id) {
        void loadWeather(country, coords.lat, coords.lon, coords.capital, controller.signal, true);
      }
    }, WEATHER_REFRESH_MS);

    return () => {
      window.clearInterval(newsTimer);
      window.clearInterval(weatherTimer);
      controller.abort();
    };
  }, [country, loadBasicsAndDependents, loadNews, loadSummary, loadWeather]);

  const retryBasics = useCallback(() => {
    if (!country || !abortRef.current) return;
    void loadBasicsAndDependents(country, abortRef.current.signal, true);
  }, [country, loadBasicsAndDependents]);

  const retrySummary = useCallback(() => {
    if (!country || !abortRef.current) return;
    void loadSummary(country, abortRef.current.signal, true);
  }, [country, loadSummary]);

  const retryWeather = useCallback(() => {
    if (!country || !abortRef.current) return;
    const coords = resolvedCoordsRef.current ?? {
      lat: country.centroid.lat,
      lon: country.centroid.lon,
      capital: country.name,
    };
    void loadWeather(country, coords.lat, coords.lon, coords.capital, abortRef.current.signal, true);
  }, [country, loadWeather]);

  const retryNews = useCallback(() => {
    if (!country || !abortRef.current) return;
    void loadNews(country, abortRef.current.signal, true);
  }, [country, loadNews]);

  const retryStats = useCallback(() => {
    if (!country || !abortRef.current) return;
    if (resolvedCca3Ref.current) {
      void loadStats(country, resolvedCca3Ref.current, abortRef.current.signal, true);
    } else {
      void loadBasicsAndDependents(country, abortRef.current.signal, true);
    }
  }, [country, loadBasicsAndDependents, loadStats]);

  return {
    basics,
    summary,
    weather,
    news,
    stats,
    retryBasics,
    retrySummary,
    retryWeather,
    retryNews,
    retryStats,
  };
}
