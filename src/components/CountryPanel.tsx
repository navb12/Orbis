import { useEffect, useState } from 'react';
import type { CountryRecord } from '../globe';
import { useCountryData, type UseCountryDataResult } from '../hooks/useCountryData';

interface CountryPanelProps {
  country: CountryRecord | null;
  onClose: () => void;
  /** Optional shared data hook result to avoid duplicate fetching across mobile tabs */
  countryData?: UseCountryDataResult;
  /** When true, renders only the scrollable info sections (used inside mobile bottom sheet) */
  embedded?: boolean;
}

function formatNumberCompact(num: number | null): string {
  if (num === null || !Number.isFinite(num)) return '—';
  return new Intl.NumberFormat('en-US', {
    notation: num >= 1_000_000 ? 'compact' : 'standard',
    maximumFractionDigits: num >= 1_000_000 ? 2 : 0,
  }).format(num);
}

function formatUsdCompact(num: number | null): string {
  if (num === null || !Number.isFinite(num)) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 2,
  }).format(num);
}

function formatUpdatedAgo(fetchedAt: number | null, nowMs: number): string {
  if (!fetchedAt) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - fetchedAt) / 1000));
  if (diffSec < 45) return 'Updated just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `Updated ${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  return `Updated ${hrs}h ago`;
}

function formatTimeAgo(isoDate: string | null, nowMs: number): string {
  if (!isoDate) return '';
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function SectionSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="orbis-skeleton-stack" aria-busy="true">
      {Array.from({ length: lines }).map((_, idx) => (
        <div
          key={idx}
          className="orbis-skeleton-line"
          style={{ width: idx === lines - 1 ? '68%' : idx === 0 ? '92%' : '100%' }}
        />
      ))}
    </div>
  );
}

function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="orbis-section-error">
      <span>{message}</span>
      <button type="button" className="orbis-retry-btn" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export function CountryPanel({ country, onClose, countryData, embedded = false }: CountryPanelProps) {
  const internalData = useCountryData(countryData ? null : country);
  const {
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
  } = countryData ?? internalData;

  const [nowMs, setNowMs] = useState(() => Date.now());

  // Keep relative timestamps ("Updated 2 min ago") live while panel is open
  useEffect(() => {
    if (!country) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [country]);

  const isOpen = country !== null;
  const basicsData = basics.data;

  const sectionsContent = country ? (
    <div className="orbis-panel-scroll">
            {/* 1. Basics */}
            <section className="orbis-section">
              <div className="orbis-section-head">
                <h3>Overview</h3>
              </div>

              {basics.status === 'loading' && !basicsData && <SectionSkeleton lines={4} />}
              {basics.status === 'error' && !basicsData && (
                <SectionError
                  message={basics.error || 'Could not load country facts.'}
                  onRetry={retryBasics}
                />
              )}
              {basicsData && (
                <dl className="orbis-facts-grid">
                  <div>
                    <dt>Capital</dt>
                    <dd>{basicsData.capital ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>Population</dt>
                    <dd>{formatNumberCompact(basicsData.population)}</dd>
                  </div>
                  <div>
                    <dt>Area</dt>
                    <dd>
                      {basicsData.area !== null
                        ? `${formatNumberCompact(basicsData.area)} km²`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>Region</dt>
                    <dd>{basicsData.subregion || basicsData.region || '—'}</dd>
                  </div>
                  <div>
                    <dt>Languages</dt>
                    <dd>
                      {basicsData.languages.length > 0
                        ? basicsData.languages.slice(0, 3).join(', ')
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>Currencies</dt>
                    <dd>
                      {basicsData.currencies.length > 0
                        ? basicsData.currencies
                            .slice(0, 2)
                            .map((c) => (c.symbol ? `${c.code} (${c.symbol})` : c.code))
                            .join(', ')
                        : '—'}
                    </dd>
                  </div>
                  <div className="orbis-fact-wide">
                    <dt>Timezones</dt>
                    <dd>
                      {basicsData.timezones.length > 0
                        ? basicsData.timezones.slice(0, 3).join(', ') +
                          (basicsData.timezones.length > 3
                            ? ` +${basicsData.timezones.length - 3} more`
                            : '')
                        : '—'}
                    </dd>
                  </div>
                </dl>
              )}
            </section>

            {/* 2. Capital Weather */}
            <section className="orbis-section">
              <div className="orbis-section-head">
                <h3>Capital Weather</h3>
                {weather.fetchedAt && (
                  <span className="orbis-updated-badge">
                    {formatUpdatedAgo(weather.fetchedAt, nowMs)}
                  </span>
                )}
              </div>

              {weather.status === 'loading' && !weather.data && <SectionSkeleton lines={2} />}
              {weather.status === 'error' && !weather.data && (
                <SectionError
                  message={weather.error || 'Could not load weather.'}
                  onRetry={retryWeather}
                />
              )}
              {weather.data && (
                <div className="orbis-weather-card">
                  <div className="orbis-weather-main">
                    <span className="orbis-weather-temp">
                      {weather.data.temperatureC !== null
                        ? `${Math.round(weather.data.temperatureC)}°C`
                        : '—'}
                    </span>
                    <div>
                      <div className="orbis-weather-cond">{weather.data.condition}</div>
                      <div className="orbis-weather-loc">{weather.data.locationName}</div>
                    </div>
                  </div>
                  <div className="orbis-weather-meta">
                    <span>
                      Feels{' '}
                      {weather.data.apparentTempC !== null
                        ? `${Math.round(weather.data.apparentTempC)}°C`
                        : '—'}
                    </span>
                    <span>
                      Humidity{' '}
                      {weather.data.humidityPercent !== null
                        ? `${weather.data.humidityPercent}%`
                        : '—'}
                    </span>
                    <span>
                      Wind{' '}
                      {weather.data.windSpeedKmh !== null
                        ? `${Math.round(weather.data.windSpeedKmh)} km/h`
                        : '—'}
                    </span>
                  </div>
                </div>
              )}
            </section>

            {/* 3. Wikipedia Summary */}
            <section className="orbis-section">
              <div className="orbis-section-head">
                <h3>Summary</h3>
              </div>

              {summary.status === 'loading' && !summary.data && <SectionSkeleton lines={4} />}
              {summary.status === 'error' && !summary.data && (
                <SectionError
                  message={summary.error || 'Could not load Wikipedia summary.'}
                  onRetry={retrySummary}
                />
              )}
              {summary.data && (
                <div className="orbis-summary-body">
                  <p className="orbis-summary-text">{summary.data.extract}</p>
                  <a
                    href={summary.data.pageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="orbis-ext-link"
                  >
                    Read on Wikipedia ↗
                  </a>
                </div>
              )}
            </section>

            {/* 4. Key Stats (World Bank) */}
            <section className="orbis-section">
              <div className="orbis-section-head">
                <h3>Key Indicators</h3>
              </div>

              {stats.status === 'loading' && !stats.data && <SectionSkeleton lines={2} />}
              {stats.status === 'error' && !stats.data && (
                <SectionError
                  message={stats.error || 'Could not load World Bank indicators.'}
                  onRetry={retryStats}
                />
              )}
              {stats.data && (
                <div className="orbis-stats-row">
                  <div className="orbis-stat-box">
                    <span className="orbis-stat-label">
                      GDP {stats.data.gdpYear ? `(${stats.data.gdpYear})` : ''}
                    </span>
                    <span className="orbis-stat-val">{formatUsdCompact(stats.data.gdpUsd)}</span>
                  </div>
                  <div className="orbis-stat-box">
                    <span className="orbis-stat-label">
                      Life Expectancy{' '}
                      {stats.data.lifeExpectancyYear ? `(${stats.data.lifeExpectancyYear})` : ''}
                    </span>
                    <span className="orbis-stat-val">
                      {stats.data.lifeExpectancy !== null
                        ? `${stats.data.lifeExpectancy.toFixed(1)} yrs`
                        : '—'}
                    </span>
                  </div>
                </div>
              )}
            </section>

            {/* 5. Latest News */}
            <section className="orbis-section">
              <div className="orbis-section-head">
                <h3>Latest News</h3>
                {news.fetchedAt && (
                  <span className="orbis-updated-badge">
                    {formatUpdatedAgo(news.fetchedAt, nowMs)}
                  </span>
                )}
              </div>

              {news.status === 'loading' && !news.data && <SectionSkeleton lines={4} />}
              {news.status === 'error' && !news.data && (
                <SectionError
                  message={news.error || 'Could not load latest headlines.'}
                  onRetry={retryNews}
                />
              )}
              {news.data && news.data.articles.length === 0 && (
                <p className="orbis-muted-note">No recent headlines found for this country.</p>
              )}
              {news.data && news.data.articles.length > 0 && (
                <ul className="orbis-news-list">
                  {news.data.articles.map((article, idx) => (
                    <li key={`${article.url}-${idx}`} className="orbis-news-item">
                      <a
                        href={article.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="orbis-news-link"
                      >
                        <span className="orbis-news-title">{article.title}</span>
                        <span className="orbis-news-meta">
                          <span>{article.source}</span>
                          {article.publishedAt && (
                            <span>· {formatTimeAgo(article.publishedAt, nowMs)}</span>
                          )}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
  ) : null;

  if (embedded) {
    return sectionsContent;
  }

  return (
    <aside
      className={`orbis-panel ${isOpen ? 'orbis-panel--open' : ''}`}
      aria-hidden={!isOpen}
      aria-label={country ? `${country.name} information panel` : 'Country information panel'}
    >
      {country && (
        <div className="orbis-panel-inner">
          <header className="orbis-panel-header">
            <div className="orbis-panel-title-group">
              {basicsData?.flagUrl ? (
                <img
                  src={basicsData.flagUrl}
                  alt={basicsData.flagAlt}
                  className="orbis-flag-img"
                />
              ) : (
                <div className="orbis-flag-placeholder" aria-hidden="true" />
              )}
              <div>
                <h2 className="orbis-country-title">{basicsData?.name ?? country.name}</h2>
                <p className="orbis-country-subtitle">
                  {basicsData
                    ? [basicsData.subregion || basicsData.region, basicsData.officialName]
                        .filter(Boolean)
                        .join(' · ')
                    : `${country.centroid.lat.toFixed(1)}°, ${country.centroid.lon.toFixed(1)}°`}
                </p>
              </div>
            </div>

            <button
              type="button"
              className="orbis-back-btn"
              onClick={onClose}
              title="Back to globe (Esc)"
            >
              Back to globe
            </button>
          </header>

          {sectionsContent}
        </div>
      )}
    </aside>
  );
}
