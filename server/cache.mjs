/**
 * In-memory Stale-While-Revalidate (SWR) cache with in-flight request deduplication.
 */
export class SwrCache {
  constructor() {
    this.store = new Map();
    this.inFlight = new Map();
  }

  /**
   * Resolves a cache key using SWR semantics:
   * - Fresh (< ttlMs): returns cached data immediately.
   * - Stale (>= ttlMs && < ttlMs + staleGraceMs): returns stale data immediately and refreshes in background.
   * - Expired/Miss: awaits fetcher (deduplicated across concurrent callers).
   */
  async getOrFetch(key, ttlMs, staleGraceMs, fetcher) {
    const now = Date.now();
    const entry = this.store.get(key);

    if (entry) {
      const age = now - entry.fetchedAt;
      if (age < ttlMs) {
        return {
          data: entry.data,
          fetchedAt: entry.fetchedAt,
          cacheState: 'HIT',
        };
      }

      if (age < ttlMs + staleGraceMs) {
        // Trigger background refresh without blocking response
        this.revalidate(key, fetcher).catch(() => {});
        return {
          data: entry.data,
          fetchedAt: entry.fetchedAt,
          cacheState: 'STALE',
        };
      }
    }

    try {
      const data = await this.revalidate(key, fetcher);
      return {
        data,
        fetchedAt: Date.now(),
        cacheState: 'MISS',
      };
    } catch (err) {
      // If upstream failed or rate-limited and we still have any older cached copy, serve it gracefully
      if (entry) {
        return {
          data: entry.data,
          fetchedAt: entry.fetchedAt,
          cacheState: 'STALE_FALLBACK',
        };
      }
      throw err;
    }
  }

  async revalidate(key, fetcher) {
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const data = await fetcher();
        this.store.set(key, {
          data,
          fetchedAt: Date.now(),
        });
        return data;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    return promise;
  }
}
