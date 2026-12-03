const DEFAULT_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 12000);
const USER_AGENT = 'OrbisCountryExplorer/1.0 (https://github.com/orbis-globe)';

const NAME_ALIASES = new Map([
  ['united states of america', 'United States'],
  ['dem. rep. congo', 'DR Congo'],
  ['central african rep.', 'Central African Republic'],
  ['dominican rep.', 'Dominican Republic'],
  ['bosnia and herz.', 'Bosnia and Herzegovina'],
  ['eq. guinea', 'Equatorial Guinea'],
  ['s. sudan', 'South Sudan'],
  ['solomon is.', 'Solomon Islands'],
  ['w. sahara', 'Western Sahara'],
  ['falkland is.', 'Falkland Islands'],
  ['eswatini', 'Eswatini'],
  ['macedonia', 'North Macedonia'],
  ['czechia', 'Czechia'],
  ['ivory coast', "Côte d'Ivoire"],
  ["côte d'ivoire", "Côte d'Ivoire"],
  ['timor-leste', 'Timor-Leste'],
  ['turkey', 'Turkey'],
  ['türkiye', 'Turkey'],
  ['antarctica', 'Antarctica'],
]);

function canonicalCountryName(rawName) {
  const trimmed = String(rawName || '').trim();
  const alias = NAME_ALIASES.get(trimmed.toLowerCase());
  return alias ?? trimmed;
}

async function fetchJson(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 429) {
    const err = new Error('Upstream rate limit reached (HTTP 429)');
    err.status = 429;
    throw err;
  }

  if (!res.ok) {
    const err = new Error(`Upstream request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }

  return res.json();
}

async function fetchText(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'User-Agent': USER_AGENT,
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 429) {
    const err = new Error('Upstream rate limit reached (HTTP 429)');
    err.status = 429;
    throw err;
  }

  if (!res.ok) {
    const err = new Error(`Upstream request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }

  return res.text();
}

// Cached world-countries dataset in server memory (refreshed every 24h)
let worldCountriesIndex = null;
let worldCountriesFetchedAt = 0;

async function getWorldCountriesIndex() {
  const ONE_DAY = 24 * 60 * 60 * 1000;
  if (worldCountriesIndex && Date.now() - worldCountriesFetchedAt < ONE_DAY) {
    return worldCountriesIndex;
  }

  const list = await fetchJson('https://cdn.jsdelivr.net/npm/world-countries@latest/countries.json');
  const byCcn3 = new Map();
  const byName = new Map();

  for (const item of Array.isArray(list) ? list : []) {
    if (item.ccn3) byCcn3.set(String(item.ccn3).padStart(3, '0'), item);
    if (item.name?.common) byName.set(item.name.common.toLowerCase(), item);
    if (item.name?.official) byName.set(item.name.official.toLowerCase(), item);
    for (const alt of item.altSpellings || []) {
      byName.set(String(alt).toLowerCase(), item);
    }
  }

  worldCountriesIndex = { list, byCcn3, byName };
  worldCountriesFetchedAt = Date.now();
  return worldCountriesIndex;
}

async function fetchRestCountriesV5({ code, name, apiKey }) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  let payload = null;

  if (code && /^\d{1,3}$/.test(code)) {
    const padded = code.padStart(3, '0');
    try {
      payload = await fetchJson(
        `https://api.restcountries.com/countries/v5/codes.numeric/${encodeURIComponent(padded)}`,
        { headers }
      );
    } catch {
      // Fallback to name lookup below
    }
  }

  if (!payload && name) {
    const queryName = canonicalCountryName(name);
    payload = await fetchJson(
      `https://api.restcountries.com/countries/v5/name/${encodeURIComponent(queryName)}`,
      { headers }
    );
  }

  const raw = payload?.data;
  const item = Array.isArray(raw) ? raw[0] : raw;
  if (!item || payload?.success === false) return null;

  const languages = Array.isArray(item.languages)
    ? item.languages.map((l) => l?.name || l).filter(Boolean)
    : item.languages
      ? Object.values(item.languages)
      : [];

  const currencies = Array.isArray(item.currencies)
    ? item.currencies.map((c) => ({
        code: c?.code || '',
        name: c?.name || c?.code || '',
        symbol: c?.symbol || '',
      }))
    : item.currencies
      ? Object.entries(item.currencies).map(([currCode, info]) => ({
          code: currCode,
          name: info?.name || currCode,
          symbol: info?.symbol || '',
        }))
      : [];

  const capital = Array.isArray(item.capital) ? item.capital[0] : item.capital || null;
  const capLatLng = item.capital_info?.latlng || item.capitalInfo?.latlng || item.latlng;
  const cca2 = item.codes?.alpha_2 || item.cca2 || null;

  return {
    name: item.name?.common || canonicalCountryName(name),
    officialName: item.name?.official || item.name?.common || canonicalCountryName(name),
    cca2,
    cca3: item.codes?.alpha_3 || item.cca3 || null,
    ccn3: item.codes?.numeric || item.ccn3 || null,
    capital,
    capitalCoords:
      Array.isArray(capLatLng) && capLatLng.length === 2
        ? { lat: Number(capLatLng[0]), lon: Number(capLatLng[1]) }
        : null,
    population: typeof item.population === 'number' ? item.population : null,
    area: typeof item.area === 'number' ? item.area : null,
    languages,
    currencies,
    region: item.region || null,
    subregion: item.subregion || null,
    flagUrl: item.flags?.svg || item.flags?.png || (cca2 ? `https://flagcdn.com/${cca2.toLowerCase()}.svg` : null),
    flagAlt: item.flags?.alt || `${item.name?.common || name} flag`,
    timezones: Array.isArray(item.timezones) ? item.timezones : [],
  };
}

async function resolveCapitalGeo(capital, cca2) {
  if (!capital) return null;
  try {
    const geo = await fetchJson(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
        capital
      )}&count=5&language=en&format=json`,
      {},
      5000
    );
    const results = Array.isArray(geo?.results) ? geo.results : [];
    const match =
      (cca2 && results.find((r) => String(r.country_code || '').toUpperCase() === cca2.toUpperCase())) ||
      results[0];
    if (!match) return null;
    return {
      lat: Number(match.latitude),
      lon: Number(match.longitude),
      timezone: match.timezone || null,
    };
  } catch {
    return null;
  }
}

async function fetchWorldBankPopulation(cca3) {
  if (!cca3) return null;
  try {
    const payload = await fetchJson(
      `https://api.worldbank.org/v2/country/${encodeURIComponent(cca3)}/indicator/SP.POP.TOTL?format=json&mrv=5`,
      {},
      7000
    );
    const series = Array.isArray(payload) && Array.isArray(payload[1]) ? payload[1] : [];
    const valid = series.find((row) => typeof row?.value === 'number' && Number.isFinite(row.value));
    return valid ? valid.value : null;
  } catch {
    return null;
  }
}

export async function fetchCountryBasics({ code, name }) {
  // Use REST Countries v5 when API key is configured in env
  const restCountriesKey = process.env.RESTCOUNTRIES_API_KEY?.trim();
  if (restCountriesKey) {
    try {
      const v5Result = await fetchRestCountriesV5({ code, name, apiKey: restCountriesKey });
      if (v5Result) return v5Result;
    } catch {
      // Fall back seamlessly to open world-countries + World Bank sources
    }
  }

  // Zero-key open-data path: world-countries dataset + live World Bank population + Open-Meteo capital geocoding
  const index = await getWorldCountriesIndex();
  const padded = code && /^\d{1,3}$/.test(code) ? code.padStart(3, '0') : null;
  const queryName = canonicalCountryName(name);

  let item = (padded && index.byCcn3.get(padded)) || index.byName.get(queryName.toLowerCase()) || null;
  if (!item && queryName) {
    const lower = queryName.toLowerCase();
    item =
      index.list.find(
        (c) =>
          c.name?.common?.toLowerCase().includes(lower) ||
          c.name?.official?.toLowerCase().includes(lower)
      ) || null;
  }

  if (!item) {
    const err = new Error('Country metadata not found');
    err.status = 404;
    throw err;
  }

  const cca2 = item.cca2 || null;
  const cca3 = item.cca3 || null;
  const capital = Array.isArray(item.capital) && item.capital.length > 0 ? item.capital[0] : null;

  const [population, capGeo] = await Promise.all([
    fetchWorldBankPopulation(cca3),
    resolveCapitalGeo(capital, cca2),
  ]);

  const fallbackCoords =
    Array.isArray(item.latlng) && item.latlng.length === 2
      ? { lat: Number(item.latlng[0]), lon: Number(item.latlng[1]) }
      : null;

  const languages = item.languages ? Object.values(item.languages) : [];
  const currencies = item.currencies
    ? Object.entries(item.currencies).map(([currCode, info]) => ({
        code: currCode,
        name: info?.name || currCode,
        symbol: info?.symbol || '',
      }))
    : [];

  return {
    name: item.name?.common || queryName,
    officialName: item.name?.official || item.name?.common || queryName,
    cca2,
    cca3,
    ccn3: item.ccn3 || padded,
    capital,
    capitalCoords: capGeo ? { lat: capGeo.lat, lon: capGeo.lon } : fallbackCoords,
    population,
    area: typeof item.area === 'number' && item.area >= 0 ? item.area : null,
    languages,
    currencies,
    region: item.region || null,
    subregion: item.subregion || null,
    flagUrl: cca2 ? `https://flagcdn.com/${cca2.toLowerCase()}.svg` : null,
    flagAlt: `${item.name?.common || queryName} flag`,
    timezones: capGeo?.timezone ? [capGeo.timezone] : [],
  };
}

export async function fetchCountrySummary({ name }) {
  const candidates = [];
  const canonical = canonicalCountryName(name);
  if (canonical === 'Georgia') {
    candidates.push('Georgia (country)');
  }
  candidates.push(canonical);
  if (name && canonical !== name) {
    candidates.push(name);
  }

  for (const title of candidates) {
    try {
      const slug = encodeURIComponent(title.replace(/\s+/g, '_'));
      const data = await fetchJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`);

      if (data.type === 'disambiguation' && title !== `${title} (country)`) {
        continue;
      }

      return {
        title: data.title || title,
        description: data.description || null,
        extract: data.extract || '',
        thumbnailUrl: data.thumbnail?.source || null,
        pageUrl: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${slug}`,
      };
    } catch {
      // Try next candidate
    }
  }

  const err = new Error('Wikipedia summary unavailable');
  err.status = 404;
  throw err;
}

const WMO_WEATHER_LABELS = new Map([
  [0, 'Clear sky'],
  [1, 'Mainly clear'],
  [2, 'Partly cloudy'],
  [3, 'Overcast'],
  [45, 'Fog'],
  [48, 'Depositing rime fog'],
  [51, 'Light drizzle'],
  [53, 'Moderate drizzle'],
  [55, 'Dense drizzle'],
  [56, 'Freezing drizzle'],
  [57, 'Dense freezing drizzle'],
  [61, 'Light rain'],
  [63, 'Moderate rain'],
  [65, 'Heavy rain'],
  [66, 'Freezing rain'],
  [67, 'Heavy freezing rain'],
  [71, 'Light snow'],
  [73, 'Moderate snow'],
  [75, 'Heavy snow'],
  [77, 'Snow grains'],
  [80, 'Rain showers'],
  [81, 'Moderate showers'],
  [82, 'Violent showers'],
  [85, 'Snow showers'],
  [86, 'Heavy snow showers'],
  [95, 'Thunderstorm'],
  [96, 'Thunderstorm with hail'],
  [99, 'Severe thunderstorm'],
]);

export async function fetchCapitalWeather({ lat, lon, capital }) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
    lat
  )}&longitude=${encodeURIComponent(
    lon
  )}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day&timezone=auto`;

  const data = await fetchJson(url);
  const current = data.current;
  if (!current) {
    throw new Error('Weather data unavailable');
  }

  const code = Number(current.weather_code);
  return {
    locationName: capital || 'Capital',
    temperatureC: typeof current.temperature_2m === 'number' ? current.temperature_2m : null,
    apparentTempC: typeof current.apparent_temperature === 'number' ? current.apparent_temperature : null,
    humidityPercent: typeof current.relative_humidity_2m === 'number' ? current.relative_humidity_2m : null,
    windSpeedKmh: typeof current.wind_speed_10m === 'number' ? current.wind_speed_10m : null,
    weatherCode: Number.isFinite(code) ? code : null,
    condition: WMO_WEATHER_LABELS.get(code) || 'Conditions unavailable',
    isDay: current.is_day === 1,
    timezoneAbbreviation: data.timezone_abbreviation || null,
    observedAt: current.time || null,
  };
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function parseGoogleNewsRss(xmlText, limit = 8) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xmlText)) !== null && items.length < limit) {
    const block = match[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
    const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '';
    const pubDateRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '';
    const sourceRaw = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '';

    let title = decodeXmlEntities(titleRaw);
    const source = decodeXmlEntities(sourceRaw) || 'Google News';
    const url = decodeXmlEntities(linkRaw);

    if (source && title.endsWith(` - ${source}`)) {
      title = title.slice(0, -(` - ${source}`.length)).trim();
    }

    if (!title || !url) continue;

    const parsedDate = pubDateRaw ? new Date(pubDateRaw) : null;
    items.push({
      title,
      source,
      url,
      publishedAt: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null,
    });
  }
  return items;
}

function parseGdeltDate(seendate) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(seendate || ''));
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function fetchCountryNews({ name }) {
  const queryName = canonicalCountryName(name);
  const gdeltQuery = `"${queryName}" sourcelang:english`;
  const gdeltUrl = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(
    gdeltQuery
  )}&mode=ArtList&maxrecords=12&format=json&sort=DateDesc`;

  const articles = [];
  const seenTitles = new Set();

  // Primary: GDELT DOC 2.0 API
  try {
    const gdeltData = await fetchJson(gdeltUrl, {}, 6000);
    const rawArticles = Array.isArray(gdeltData?.articles) ? gdeltData.articles : [];
    for (const art of rawArticles) {
      const title = String(art?.title || '').trim();
      const url = String(art?.url || '').trim();
      if (!title || !url) continue;
      const key = title.toLowerCase();
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);

      articles.push({
        title,
        source: String(art?.domain || art?.sourcecountry || 'GDELT').trim(),
        url,
        publishedAt: parseGdeltDate(art?.seendate),
      });
      if (articles.length >= 8) break;
    }
  } catch {
    // Fall back to Google News RSS below if GDELT times out or rate-limits
  }

  // Fallback: Google News RSS
  if (articles.length < 3) {
    try {
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
        queryName
      )}&hl=en-US&gl=US&ceid=US:en`;
      const xml = await fetchText(rssUrl, {}, 7000);
      const rssItems = parseGoogleNewsRss(xml, 10);
      for (const item of rssItems) {
        const key = item.title.toLowerCase();
        if (seenTitles.has(key)) continue;
        seenTitles.add(key);
        articles.push(item);
        if (articles.length >= 8) break;
      }
    } catch (rssErr) {
      if (articles.length === 0) throw rssErr;
    }
  }

  return { articles };
}

export async function fetchCountryStats({ cca3 }) {
  if (!cca3) {
    return {
      gdpUsd: null,
      gdpYear: null,
      lifeExpectancy: null,
      lifeExpectancyYear: null,
    };
  }

  const url = `https://api.worldbank.org/v2/country/${encodeURIComponent(
    cca3
  )}/indicator/NY.GDP.MKTP.CD;SP.DYN.LE00.IN?source=2&format=json&mrv=6`;

  const payload = await fetchJson(url, {}, 14000);
  const series = Array.isArray(payload) && Array.isArray(payload[1]) ? payload[1] : [];

  const gdpRow = series.find(
    (row) => row?.indicator?.id === 'NY.GDP.MKTP.CD' && typeof row?.value === 'number'
  );
  const lifeRow = series.find(
    (row) => row?.indicator?.id === 'SP.DYN.LE00.IN' && typeof row?.value === 'number'
  );

  return {
    gdpUsd: gdpRow?.value ?? null,
    gdpYear: gdpRow?.date ? String(gdpRow.date) : null,
    lifeExpectancy: lifeRow?.value ?? null,
    lifeExpectancyYear: lifeRow?.date ? String(lifeRow.date) : null,
  };
}
