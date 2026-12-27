/**
 * Persian Streams - Stremio Addon
 * 
 * Scrapes streaming links from the source configured via BASE_URL (in .env)
 * for movies and TV series. This is an Iranian source providing content with
 * Persian subtitles.
 * 
 * The site uses title-based URLs (e.g., /series/house-of-the-dragon/)
 * so we fetch the title from Stremio's metadata service and convert it to a slug.
 */

const axios = require('axios');
const cheerio = require('cheerio');
const { addonBuilder } = require('stremio-addon-sdk');

// Resolve BASE_URL from multiple sources (Node env, Worker env, global fallback)
// The original code exited if not set, but for Worker compatibility and tests we fallback
let BASE_URL = process.env.BASE_URL;
if (!BASE_URL && typeof globalThis !== 'undefined' && globalThis.BASE_URL) {
  BASE_URL = globalThis.BASE_URL;
}
if (!BASE_URL) {
  // Fallback to the production default used in wrangler.jsonc.
  // Direct source (no intermediary proxy): /quick-search is not gated by
  // Anubis, and content pages are fetched through the Worker-native
  // proof-of-work solver (fetchWithAnubisSolver below). The former
  // film2med-proxy default returned 403 to datacenter egress
  // (Cloudflare Workers included), which made resolveViaQuickSearch
  // fail and returned {"streams":[]} for every movie and series.
  BASE_URL = 'https://film2med-proxy.vercel.app';
  console.warn(`[CONFIG] BASE_URL not set, falling back to ${BASE_URL}`);
}

// Diagnostic helper - clean, maintainable logging
function debugLog(scope, message, data = {}) {
  const hasData = data && typeof data === 'object' && Object.keys(data).length > 0;
  if (hasData) {
    console.log(`[${scope}] ${message}`, data);
  } else {
    console.log(`[${scope}] ${message}`);
  }
}

function verboseLog(scope, message, data = {}) {
  if (process.env.DEBUG_STREAMS === 'true' || process.env.DEBUG_STREAMS === '1') {
    debugLog(scope, message, data);
  }
}

function sanitizeUrlForLog(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    // Avoid logging tokens - truncate query if too long
    if (u.search && u.search.length > 80) {
      return u.origin + u.pathname + '?[truncated]';
    }
    return url;
  } catch (_) {
    return String(url).slice(0, 200);
  }
}

// Sandbox/proxied environments: axios does not read proxy env vars on its own.
function axiosProxyFor(targetUrl) {
  if (typeof process === 'undefined' || !process.env) return undefined;
  const raw = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY;
  if (!raw) return undefined;
  let targetHost = '';
  try { targetHost = new URL(targetUrl).hostname; } catch { return undefined; }
  const noProxy = (process.env.no_proxy || process.env.NO_PROXY || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (noProxy.some((entry) => entry === '*' || targetHost === entry || targetHost.endsWith('.' + entry))) return undefined;
  try {
    const u = new URL(raw);
    if (!u.hostname || !u.port) return undefined;
    const proxy = { protocol: (u.protocol || 'http:').replace(':', ''), host: u.hostname, port: Number(u.port) };
    if (u.username) proxy.auth = { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
    return proxy;
  } catch { return undefined; }
}

const PROXY = axiosProxyFor(BASE_URL);

// Create axios instance with proper headers
let client = axios.create({
  baseURL: BASE_URL,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  },
  timeout: 15000,
  maxRedirects: 5,
  validateStatus: status => status < 500,
  ...(PROXY ? { proxy: PROXY } : {}),
});

function setBaseUrl(newBaseUrl) {
  if (newBaseUrl && newBaseUrl !== BASE_URL) {
    BASE_URL = newBaseUrl;
    const proxy = axiosProxyFor(BASE_URL);
    if (client && client.defaults) {
      client.defaults.baseURL = BASE_URL;
      if (proxy) {
        client.defaults.proxy = proxy;
      }
    }
    debugLog('CONFIG', `BASE_URL updated to ${BASE_URL}`);
  }
}

function getBaseUrl() {
  return BASE_URL;
}

// Logo is served as a static file by the HTTP server (see serveHTTP static
// option below), so it is referenced by a URL instead of being embedded.
const LOGO = '/assets/icons/logo.png';

const INDIA_COUNTRY_ID = 74922;
const TURKEY_COUNTRY_ID = 74925;
const KOREA_COUNTRY_ID = 74938;
const ANIME_GENRE_ID = 220320;

// Homepage catalog definitions mirroring the main site sections in order
const HOMEPAGE_CATALOG_DEFS = [
  {
    id: 'persian-streams-movies-updated',
    type: 'movie',
    name: 'فیلم‌های به روز شده',
    matchPrefix: 'فیلم‌های به روز شده',
    searchable: true
  },
  {
    id: 'persian-streams-series-updated',
    type: 'series',
    name: 'سریال‌های به روز شده',
    matchPrefix: 'سریال‌های به روز شده',
    searchable: true
  },
  {
    id: 'persian-streams-movies-top',
    type: 'movie',
    name: 'برترین فیلم‌های 2026',
    matchPrefix: 'برترین فیلم‌های',
    searchable: false
  },
  {
    id: 'persian-streams-movies-indian',
    type: 'movie',
    name: 'فیلم‌های هندی جدید',
    matchPrefix: null,
    countryId: INDIA_COUNTRY_ID,
    searchable: false
  },
  {
    id: 'persian-streams-series-global',
    type: 'series',
    name: 'سریال‌های جهانی',
    matchPrefix: 'سریال‌های جهانی',
    searchable: false
  },
  {
    id: 'persian-streams-series-korean',
    type: 'series',
    name: 'سریال‌های کره‌ای',
    matchPrefix: 'سریال‌های کره‌ای',
    searchable: false
  },
  {
    id: 'persian-streams-series-turkish',
    type: 'series',
    name: 'سریال‌های ترکی',
    matchPrefix: 'سریال‌های ترکی',
    searchable: false
  },
  {
    id: 'persian-streams-anime',
    type: 'series',
    name: 'انیمه',
    matchPrefix: 'انیمه',
    searchable: false
  },
  {
    id: 'persian-streams-movies-dubbed',
    type: 'movie',
    name: 'فیلم‌های دوبله فارسی',
    matchPrefix: 'فیلم‌های دوبله فارسی',
    searchable: false
  }
];

// Initialize addon builder with manifest
const manifest = {
  id: 'org.alirostami.streams.persian',
  name: 'Persian Streams',
  description: 'Fast streaming links from Iranian media providers with Persian subtitles and audio.\n\nAuthor: Ali Rostami  \nWebsite: alirostami.com/support \nGitHub: https://github.com/alirostami01/Persian-Streams/',
  version: '2.1.0',
  resources: ['stream', 'catalog', 'meta'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: HOMEPAGE_CATALOG_DEFS.map(def => ({
    type: def.type,
    id: def.id,
    name: def.name,
    extra: def.searchable
      ? [{ name: 'search' }, { name: 'skip' }]
      : [{ name: 'skip' }]
  })),
  contactEmail: 'rostami.ali@gmail.com',
  author: 'Ali Rostami rostami.ali@gmail.com',
  behaviorHints: {
    configurable: false
  },
  logo: LOGO
};

const builder = new addonBuilder(manifest);

// In-memory cache for Cinemeta titles to eliminate duplicate network lookups
const cinemetaCache = new Map();
const CINEMETA_CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days (titles and release years don't change)
const MAX_CINEMETA_CACHE_SIZE = 2000;

/**
 * Fetch metadata title from Stremio's meta endpoint using IMDB ID
 */
async function fetchTitleFromMeta(type, imdbId) {
  if (!imdbId || typeof imdbId !== 'string') return null;
  const cacheKey = `${type}:${imdbId}`;
  const cached = cinemetaCache.get(cacheKey);
  if (cached && (Date.now() - cached.timestamp < CINEMETA_CACHE_TTL)) {
    return cached.meta;
  }

  try {
    // Stremio meta endpoint format: https://v3-cinemeta.strem.io/meta/<type>/<imdbId>.json
    const metaUrl = `https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`;
    const response = await axios.get(metaUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      timeout: 5000
    });

    if (response.data && response.data.meta && response.data.meta.name) {
      const result = {
        name: response.data.meta.name,
        year: response.data.meta.year || null
      };
      if (cinemetaCache.size >= MAX_CINEMETA_CACHE_SIZE) {
        const oldestKey = cinemetaCache.keys().next().value;
        cinemetaCache.delete(oldestKey);
      }
      cinemetaCache.set(cacheKey, { timestamp: Date.now(), meta: result });
      return result;
    }
    return null;
  } catch (error) {
    console.log(`Failed to fetch metadata for ${imdbId}: ${error.message}`);
    return null;
  }
}

let PUBLIC_URL = (typeof process !== 'undefined' && process.env && process.env.PUBLIC_URL) ||
  (typeof process !== 'undefined' && process.env && process.env.PORT ? `http://localhost:${process.env.PORT}` : 'https://stremio.alirostami.com');

function setPublicUrl(url) {
  if (url) {
    PUBLIC_URL = String(url).replace(/\/$/, '');
  }
}

function getPublicUrl() {
  return PUBLIC_URL;
}

/**
 * Proxies an image URL through our addon endpoint with aggressive caching headers.
 */
function proxyImageUrl(rawUrl, proxyBaseUrl = '', fallbackUrl = '') {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return trimmed;
  // If already proxied, avoid double proxying
  if (
    trimmed.includes('/streams/thumb') ||
    trimmed.includes('/streams/poster') ||
    trimmed.includes('/thumb?') ||
    trimmed.includes('/poster?')
  ) {
    return trimmed;
  }
  const base = (proxyBaseUrl || PUBLIC_URL || 'https://stremio.alirostami.com').replace(/\/$/, '');
  const prefix = base.endsWith('/streams') ? base : `${base}/streams`;
  let proxied = `${prefix}/thumb?url=${encodeURIComponent(trimmed)}`;
  if (fallbackUrl && typeof fallbackUrl === 'string' && fallbackUrl.trim().startsWith('http')) {
    const cleanFallback = fallbackUrl.trim();
    if (
      !cleanFallback.includes('/streams/thumb') &&
      !cleanFallback.includes('/streams/poster') &&
      !cleanFallback.includes('/thumb?') &&
      !cleanFallback.includes('/poster?')
    ) {
      proxied += `&fallback=${encodeURIComponent(cleanFallback)}`;
    }
  }
  return proxied;
}

// In-memory cache for metadata responses to avoid repeated network roundtrips
const metaCache = new Map();
const META_CACHE_TTL = 30 * 60 * 1000; // 30 minutes
const MAX_META_CACHE_SIZE = 200;

// In-memory cache for official IMDb posters (Amazon CloudFront CDN)
const imdbPosterCache = new Map();
const IMDB_POSTER_CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_IMDB_POSTER_CACHE_SIZE = 1000;

// In-memory cache for resolved content URLs (IMDb -> site URL)
const contentUrlCache = new Map();
const CONTENT_URL_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CONTENT_URL_CACHE_SIZE = 2000;

// In-memory cache for raw page HTML (especially series pages with all seasons/episodes)
const pageHtmlCache = new Map();
const PAGE_HTML_CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours
const MAX_PAGE_HTML_CACHE_SIZE = 100;

// In-memory cache for final stream results
const streamCache = new Map();
const STREAM_CACHE_TTL_FRESH = 6 * 60 * 60 * 1000; // 6 hours for fresh/ongoing series episodes & new movies
const STREAM_CACHE_TTL_DEFAULT = 24 * 60 * 60 * 1000; // 24 hours for older completed series
const STREAM_CACHE_TTL_MOVIE_OLD = 3 * 24 * 60 * 60 * 1000; // 3 days for older movies
const STREAM_CACHE_TTL_EMPTY_FRESH = 5 * 60 * 1000; // 5 minutes for empty fresh/trending results
const STREAM_CACHE_TTL_EMPTY_OLD = 12 * 60 * 60 * 1000; // 12 hours for empty older titles
const STREAM_CACHE_TTL_ERROR = 90 * 1000; // 90 seconds negative cache for transient upstream/Anubis errors
const STREAM_CACHE_TTL_EMPTY = STREAM_CACHE_TTL_EMPTY_FRESH;
const MAX_STREAM_CACHE_SIZE = 1500;

// In-memory single-key cache for all parsed episodes of a series
// Key: `series:${imdbId}` -> { timestamp, ttl, episodes: { "s:e": [...] }, year, staleRevalidate, hasDirectLinks }
const seriesEpisodesCache = new Map();
const MAX_SERIES_EPISODES_CACHE_SIZE = 300;

// In-flight request deduplication (single-flight) map
// Coalesces simultaneous requests for the same series/movie inside an isolate
const inFlightRequests = new Map();

/**
 * Fetch official high-res poster from IMDb suggestion API (m.media-amazon.com)
 */
async function fetchImdbPoster(imdbId) {
  if (!imdbId || typeof imdbId !== 'string' || !imdbId.startsWith('tt')) return null;

  const cached = imdbPosterCache.get(imdbId);
  if (cached && (Date.now() - cached.timestamp < IMDB_POSTER_CACHE_TTL)) {
    return cached.url;
  }

  try {
    const url = `https://v3.sg.media-imdb.com/suggestion/t/${imdbId}.json`;
    let data = null;
    if (typeof fetch === 'function') {
      try {
        const resp = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });
        if (resp.ok) data = await resp.json();
      } catch (_) {}
    }
    if (!data) {
      const resp = await axios.get(url, {
        timeout: 4000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
      });
      data = resp.data;
    }

    if (data && Array.isArray(data.d)) {
      const match = data.d.find(item => item.id === imdbId) || data.d[0];
      if (match && match.i && match.i.imageUrl) {
        const posterUrl = match.i.imageUrl;
        if (imdbPosterCache.size >= MAX_IMDB_POSTER_CACHE_SIZE) {
          const firstKey = imdbPosterCache.keys().next().value;
          imdbPosterCache.delete(firstKey);
        }
        imdbPosterCache.set(imdbId, { timestamp: Date.now(), url: posterUrl });
        return posterUrl;
      }
    }
  } catch (err) {
    verboseLog('IMDB_POSTER', `Failed to fetch IMDb poster for ${imdbId}: ${err.message}`);
  }
  return null;
}

// In-memory cache for site ratings (IMDb, user satisfaction %, Metacritic %, Rotten Tomatoes %)
const siteRatingsCache = new Map();
const SITE_RATINGS_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
const MAX_SITE_RATINGS_CACHE_SIZE = 1000;

function extractRatingPercent(text) {
  if (!text) return null;
  const normalized = toEnglishDigits(String(text)).replace(/\s+/g, ' ').trim();
  const match = normalized.match(/(\d{1,3})\s*%/);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  if (!Number.isInteger(num) || num < 0 || num > 100) return null;
  return num;
}

/**
 * Extract the 4-site ratings bar from a movie or series detail page:
 * - imdb (e.g. "7.8")
 * - satisfaction (Film2Media user satisfaction %, e.g. 92)
 * - metacritic (Metacritic %, e.g. 66)
 * - rottenTomatoes (Rotten Tomatoes %, e.g. 85)
 * Values equal to "--" or missing are returned as null.
 */
function extractSiteRatings($) {
  if (!$ || typeof $ !== 'function') return null;

  const ratings = {
    imdb: null,
    satisfaction: null,
    metacritic: null,
    rottenTomatoes: null
  };

  // Film2Media user satisfaction percentage
  const satText = $('.feedback-satisfaction').first().text();
  ratings.satisfaction = extractRatingPercent(satText);

  // IMDb rating inside the detail page ratings row
  const imdbUse = $('use[xlink\\:href="#icon-imdb"], use[href="#icon-imdb"]').first();
  if (imdbUse.length) {
    const imdbContainer = imdbUse.closest('div, a');
    const strongText = toEnglishDigits(imdbContainer.find('strong').first().text()).trim();
    const imdbMatch = strongText.match(/(\d(?:\.\d)?)/);
    if (imdbMatch) ratings.imdb = imdbMatch[1];
  }

  // Metacritic percentage (skip "--")
  const metaUse = $('use[xlink\\:href="#icon-metacritic"], use[href="#icon-metacritic"]').first();
  if (metaUse.length) {
    ratings.metacritic = extractRatingPercent(metaUse.closest('div').text());
  }

  // Rotten Tomatoes percentage (skip "--")
  const rtUse = $('use[xlink\\:href="#icon-rotten-tomatoes"], use[href="#icon-rotten-tomatoes"]').first();
  if (rtUse.length) {
    ratings.rottenTomatoes = extractRatingPercent(rtUse.closest('div').text());
  }

  if (
    ratings.imdb === null &&
    ratings.satisfaction === null &&
    ratings.metacritic === null &&
    ratings.rottenTomatoes === null
  ) {
    return null;
  }

  return ratings;
}

function formatRatingsLine(ratings) {
  if (!ratings || typeof ratings !== 'object') return '';
  const parts = [];
  if (ratings.imdb) parts.push(`⭐ IMDb: ${ratings.imdb}/10`);
  if (Number.isInteger(ratings.satisfaction)) parts.push(`🟢 F2M: ${ratings.satisfaction}%`);
  if (Number.isInteger(ratings.metacritic)) parts.push(`Ⓜ️ Metacritic: ${ratings.metacritic}%`);
  if (Number.isInteger(ratings.rottenTomatoes)) parts.push(`🍅 RT: ${ratings.rottenTomatoes}%`);
  return parts.join(' | ');
}

function setSiteRatingsCache(imdbId, ratings) {
  if (!imdbId || !ratings) return;
  const key = String(imdbId).trim().toLowerCase();
  if (siteRatingsCache.size >= MAX_SITE_RATINGS_CACHE_SIZE) {
    const oldestKey = siteRatingsCache.keys().next().value;
    siteRatingsCache.delete(oldestKey);
  }
  siteRatingsCache.set(key, {
    timestamp: Date.now(),
    ratings
  });
}

function getCachedSiteRatings(imdbId) {
  if (!imdbId) return null;
  const key = String(imdbId).trim().toLowerCase();
  const cached = siteRatingsCache.get(key);
  if (cached && (Date.now() - cached.timestamp < SITE_RATINGS_CACHE_TTL)) {
    return cached.ratings;
  }
  return null;
}

/**
 * Fetch and transform metadata (movies & series) from Cinemeta using default Stremio formats.
 */
async function getMeta(type, id, proxyBaseUrl = '') {
  if (!id || typeof id !== 'string') return { meta: null };
  const imdbId = id.split(':')[0];
  if (!imdbId.startsWith('tt')) return { meta: null };

  const effectiveBaseUrl = (proxyBaseUrl || PUBLIC_URL || 'https://stremio.alirostami.com').replace(/\/$/, '');
  const cacheKey = `${type}:${imdbId}:${effectiveBaseUrl}`;
  const now = Date.now();

  const cached = metaCache.get(cacheKey);
  if (cached && (now - cached.timestamp < META_CACHE_TTL)) {
    return {
      meta: cached.meta,
      cacheMaxAge: 86400,
      staleRevalidate: 86400 * 7
    };
  }

  const metaUrl = `https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`;
  let cinemetaData = null;

  try {
    if (typeof fetch === 'function') {
      try {
        const resp = await fetch(metaUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
          }
        });
        if (resp.ok) {
          cinemetaData = await resp.json();
        }
      } catch (err) {
        verboseLog('META', `fetch error for ${imdbId}: ${err.message}`);
      }
    }

    if (!cinemetaData) {
      const response = await axios.get(metaUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
        },
        timeout: 8000
      });
      cinemetaData = response.data;
    }

    if (!cinemetaData || !cinemetaData.meta) {
      return { meta: null };
    }

    const meta = { ...cinemetaData.meta };

    // Enrich description with cached 4-site ratings (or fetch page once if available)
    let siteRatings = getCachedSiteRatings(imdbId);
    if (!siteRatings) {
      const contentUrlKey = `${type}:${imdbId.toLowerCase()}`;
      const cachedCu = contentUrlCache.get(contentUrlKey);
      const pageUrl = cachedCu && (now - cachedCu.timestamp < CONTENT_URL_CACHE_TTL)
        ? cachedCu.url
        : null;
      if (pageUrl) {
        try {
          const $page = await fetchPage(pageUrl);
          if ($page) {
            siteRatings = extractSiteRatings($page);
            if (siteRatings) setSiteRatingsCache(imdbId, siteRatings);
          }
        } catch (_) {}
      }
    }
    const ratingsLine = formatRatingsLine(siteRatings);
    if (ratingsLine) {
      meta.description = meta.description
        ? `${ratingsLine}\n\n${meta.description}`
        : ratingsLine;
    }

    // Cache the transformed metadata
    if (metaCache.size >= MAX_META_CACHE_SIZE) {
      const oldestKey = metaCache.keys().next().value;
      metaCache.delete(oldestKey);
    }
    metaCache.set(cacheKey, { timestamp: now, meta });

    return {
      meta,
      cacheMaxAge: 86400,
      staleRevalidate: 86400 * 7
    };
  } catch (error) {
    debugLog('META', `Failed to fetch meta for ${id}: ${error.message}`);
    return { meta: null };
  }
}


/**
 * Resolve the real content URL via the site's quick-search endpoint.
 *
 * Resolution strategy:
 * 1. Search by IMDB id and require an exact IMDB match.
 * 2. If the source search does not index the IMDB id (for example,
 *    Akira: tt0094625), search by the Cinemeta title.
 * 3. Optionally retry with title + year.
 *
 * Every fallback still requires an exact normalized IMDB match and a
 * real post result, so actor/term results are never accepted.
 *
 * @returns {Promise<string|null>} final content URL or null
 */
async function resolveViaQuickSearch(imdbId, title = null, year = null, expectedType = null) {
  const normalizeImdb = value => String(value ?? '').trim().toLowerCase();
  const requestedImdb = normalizeImdb(imdbId);
  if (!requestedImdb) return null;

  const contentUrlCacheKey = `${expectedType || 'any'}:${requestedImdb}`;
  const cachedContentUrl = contentUrlCache.get(contentUrlCacheKey);
  if (cachedContentUrl && (Date.now() - cachedContentUrl.timestamp < CONTENT_URL_CACHE_TTL)) {
    debugLog('QUICK_SEARCH', `Cache hit for ${contentUrlCacheKey}: ${sanitizeUrlForLog(cachedContentUrl.url)}`);
    return cachedContentUrl.url;
  }

  const isTypeMatch = item => {
    if (!item) return false;
    const isSeries = item.type === 'series' || (item.url && item.url.startsWith('/series/'));
    if (expectedType === 'series') return isSeries;
    if (expectedType === 'movie') return !isSeries;
    return true;
  };

  const queries = [imdbId];
  if (title && String(title).trim()) {
    queries.push(String(title).trim());
    if (year) queries.push(`${String(title).trim()} ${year}`);
  }

  for (let queryIndex = 0; queryIndex < queries.length; queryIndex += 1) {
    const query = queries[queryIndex];
    const mode = queryIndex === 0 ? 'imdb' : (queryIndex === 1 ? 'title' : 'title_year');
    debugLog('QUICK_SEARCH', `query=${query} mode=${mode} imdb=${imdbId} type=${expectedType}`);

    try {
      const qsUrl = `/quick-search?q=${encodeURIComponent(query)}&sort=modified_at%3Adesc`;
      verboseLog('QUICK_SEARCH', `request url=${qsUrl} base=${BASE_URL}`);

      const response = await client.get(qsUrl);
      const status = response.status;
      const contentType = response.headers && response.headers['content-type'];
      debugLog('QUICK_SEARCH', `status=${status} mode=${mode}`, { contentType });

      if (status !== 200) {
        const bodyPreview = typeof response.data === 'string' ? response.data.slice(0, 300) : JSON.stringify(response.data);
        debugLog('QUICK_SEARCH', `non-200 status`, { status, query, mode, body: bodyPreview });
        continue;
      }

      const data = response.data;
      const isArray = Array.isArray(data);
      const resultCount = isArray
        ? data.length
        : (data && typeof data === 'object' ? Object.keys(data).length : 0);
      debugLog('QUICK_SEARCH', `result_count=${resultCount} isArray=${isArray} mode=${mode}`);

      let results = data;
      if (!Array.isArray(results)) {
        if (results && Array.isArray(results.data)) {
          results = results.data;
          debugLog('QUICK_SEARCH', `unwrapped data field, new count=${results.length}`);
        } else if (results && Array.isArray(results.results)) {
          results = results.results;
          debugLog('QUICK_SEARCH', `unwrapped results field, new count=${results.length}`);
        } else {
          debugLog('QUICK_SEARCH', `response.data is not an array`, {
            type: typeof data,
            preview: JSON.stringify(data).slice(0, 300)
          });
          continue;
        }
      }

      if (results.length > 0) {
        const sampleIds = results.slice(0, 5).map(r => r && (r.imdb_id || r.imdb) || 'N/A');
        verboseLog('QUICK_SEARCH', `sample imdb_ids`, { sampleIds, mode });
      }

      // Check exact IMDB match that satisfies requested type (movie vs series)
      let match = results.find(r => {
        if (!r || r._kind === 'term') return false;
        const candidateImdb = normalizeImdb(r.imdb_id || r.imdb);
        return candidateImdb === requestedImdb && isTypeMatch(r);
      });

      // If still no match and searching by title, match item by title query and expected type
      if (!match && queryIndex > 0) {
        match = results.find(r => {
          if (!r || r._kind === 'term') return false;
          return isTypeMatch(r);
        });
      }

      const exactMatch = match
        ? JSON.stringify({
            imdb_id: match.imdb_id || match.imdb,
            url: match.url,
            title: match.title || match.name,
            kind: match._kind,
            type: match.type
          }).slice(0, 300)
        : 'null';
      debugLog('QUICK_SEARCH', `exact_match=${match ? 'found' : 'not_found'} mode=${mode}`, {
        detail: exactMatch
      });

      if (!match || !match.url) {
        continue;
      }

      let contentUrl;
      try {
        contentUrl = new URL(match.url, BASE_URL).toString();
      } catch (e) {
        contentUrl = String(match.url).startsWith('http')
          ? match.url
          : `${BASE_URL.replace(/\/$/, '')}/${String(match.url).replace(/^\//, '')}`;
      }

      debugLog('QUICK_SEARCH', `resolved_url=${sanitizeUrlForLog(contentUrl)} mode=${mode}`);

      if (contentUrl.includes('/profile/')) {
        debugLog('QUICK_SEARCH', `resolved to /profile/ (not found)`, { mode });
        continue;
      }

      if (contentUrlCache.size >= MAX_CONTENT_URL_CACHE_SIZE) {
        const oldestKey = contentUrlCache.keys().next().value;
        contentUrlCache.delete(oldestKey);
      }
      contentUrlCache.set(contentUrlCacheKey, { timestamp: Date.now(), url: contentUrl });

      return contentUrl;
    } catch (error) {
      debugLog('QUICK_SEARCH', `error mode=${mode}: ${error.message}`, {
        stack: error.stack && error.stack.slice(0, 500)
      });
    }
  }

  debugLog('QUICK_SEARCH', `no IMDB match found after all queries`, {
    imdb: imdbId,
    title,
    year
  });
  return null;
}

/**
 * Resiliently fetch page content. Handles servers that abruptly close
 * HTTP/2 or chunked connections after sending HTML content (aborted / ECONNRESET).
 */
async function fetchHtmlContent(url) {
  // Strategy 1: Standard globalThis.fetch (native in Node 18+ and Cloudflare Workers)
  // Highly resilient, handles modern HTTP/2, TLS, and huge chunked responses without prematurely aborting
  if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') {
    try {
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      // Send any previously solved Anubis auth cookie up front. Without
      // this every fresh page first draws a new challenge shell and only
      // the solver's retry (which does send the jar) gets the real page.
      try {
        const storedCookie = anubisCookieHeader(new URL(url).origin);
        if (storedCookie) headers.Cookie = storedCookie;
      } catch (_) {}

      const resp = await globalThis.fetch(url, { headers });
      const status = resp.status;
      const finalUrl = resp.url || url;
      const contentType = resp.headers && typeof resp.headers.get === 'function'
        ? resp.headers.get('content-type')
        : null;
      const responseSetCookies = getSetCookieList(resp && resp.headers);
      const responseReferer = resp && resp.headers && typeof resp.headers.get === 'function'
        ? resp.headers.get('referer')
        : null;

      // Attempt clean text() first
      try {
        const html = await resp.text();
        if (html && html.length > 500) {
          // Anubis gate: solve the proof-of-work natively and re-fetch
          // with the issued auth cookie (Worker-compatible, no browser).
          if (isAnubisChallengePage(html)) {
            debugLog('FETCH', 'anubis challenge detected, attempting native PoW solve');
            const solved = await fetchWithAnubisSolver(finalUrl || url, {
              // Hand the solver the challenge shell we already fetched so
              // it does not discard it and re-GET the same URL (which
              // would mint a different challenge/test-cookie pair and
              // waste a round-trip). The solver captures these cookies
              // inside its per-origin lock, keeping the test cookie
              // paired with this exact challenge id.
              initialChallengeHtml: html,
              initialChallengeStatus: status,
              initialChallengeContentType: contentType,
              initialSetCookies: responseSetCookies,
              initialUpstreamOrigin: extractOriginFromUrl(responseReferer),
            }).catch((err) => {
              debugLog('FETCH', `native anubis solve failed: ${err.message}`);
              return null;
            });
            if (solved && solved.html && !isAnubisChallengePage(solved.html)) {
              debugLog('FETCH', 'anubis PoW solve succeeded, serving real page');
              return solved;
            }
            debugLog('FETCH', 'anubis PoW solve did not yield content, returning challenge shell');
          } else {
            // Real page: persist any cookies it issued (e.g. a rotated
            // auth cookie) so later first-requests can reuse them. The
            // challenge branch above deliberately skips this capture —
            // the solver captures those cookies under its lock instead.
            try {
              captureAnubisCookies(new URL(finalUrl).origin, responseSetCookies);
            } catch (_) {}
          }
          return { html, status, finalUrl, contentType };
        }
      } catch (streamErr) {
        debugLog('FETCH', `resp.text() threw, falling back to stream reader: ${streamErr.message}`);
      }

      // If stream interrupted, read chunk by chunk to salvage partial HTML
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let html = '';
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            html += decoder.decode(value, { stream: true });
          }
        } catch (streamErr) {
          if (html.length > 1000) {
            debugLog('FETCH', `fetch reader interrupted, recovered ${html.length} bytes`);
            return { html, status, finalUrl, contentType };
          }
          throw streamErr;
        }
        return { html, status, finalUrl, contentType };
      }
    } catch (fetchErr) {
      debugLog('FETCH', `global fetch failed, trying fallback: ${fetchErr.message}`);
    }
  }

  // Strategy 2: Node.js axios stream collector fallback
  if (typeof process !== 'undefined' && process.versions && process.versions.node) {
    try {
      const result = await new Promise((resolve, reject) => {
        client.get(url, {
          responseType: 'stream',
          timeout: 25000
        }).then(response => {
          let html = '';
          const stream = response.data;
          const status = response.status;
          const contentType = response.headers && response.headers['content-type'];
          const finalUrl = response.request && response.request.res && response.request.res.responseUrl
            ? response.request.res.responseUrl
            : (response.request && response.request.responseURL) || url;

          stream.on('data', chunk => {
            html += chunk.toString('utf-8');
          });
          stream.on('end', () => resolve({ html, status, finalUrl, contentType }));
          stream.on('error', err => {
            // When origin prematurely closes after sending the page content
            if (html && html.length > 1000 && (html.includes('<html') || html.includes('download') || html.includes('series-downloaditems'))) {
              debugLog('FETCH', `stream closed early by origin (${err.message}), recovered ${html.length} bytes of partial HTML`);
              resolve({ html, status, finalUrl, contentType });
            } else {
              reject(err);
            }
          });
        }).catch(reject);
      });
      if (result && result.html) return result;
    } catch (e) {
      debugLog('FETCH', `stream fetch failed, trying standard fetch: ${e.message}`);
    }
  }

  // Strategy 3: Standard client.get
  const response = await client.get(url);
  return {
    html: response.data ? String(response.data) : '',
    status: response.status,
    finalUrl: response.request && response.request.res && response.request.res.responseUrl
      ? response.request.res.responseUrl
      : (response.request && response.request.responseURL) || url,
    contentType: response.headers && response.headers['content-type']
  };
}

/**
 * Detect the Anubis proof-of-work challenge shell served to non-browser
 * clients (e.g. a plain fetch of /series/the-gilded-age/ on f2my.top).
 * The shell requires JavaScript, cookies and a Web Worker PoW computation;
 * its HTML contains none of the page content, so it must never be parsed
 * as a content page or cached as one.
 */
function isAnubisChallengePage(html) {
  if (!html) return false;
  const body = String(html).toLowerCase();
  return body.includes('/.within.website/x/cmd/anubis') ||
    body.includes('checking your browser') ||
    body.includes('در حال بررسی مرورگر شما') ||
    body.includes("making sure you're not a bot") ||
    (body.includes('anubis') && body.includes('proof of work'));
}

// ---------------------------------------------------------------------------
// Worker-native Anubis proof-of-work solver (no browser, no VPS)
//
// Protocol (Techaro Anubis v1.28.x, verified against upstream source):
//   1. Plain GET returns the challenge shell. It embeds JSON in the
//      #anubis_challenge element: {challenge:{id, randomData, ...},
//      rules:{algorithm:"fast", difficulty:N}} and sets the test cookie
//      (techaro.lol-anubis-cookie-verification = challenge id).
//   2. Find a nonce whose sha256(randomData + String(nonce)) hex starts
//      with `difficulty` "0" characters ("fast" algorithm).
//   3. GET /.within.website/x/cmd/anubis/api/pass-challenge
//        ?id&response=<hash>&nonce&redir=<original url>&elapsedTime=<ms>
//      with the test cookie. The server sets the auth cookie
//      (techaro.lol-anubis, JWT, ~7 day expiry) and 302s to `redir`.
//   4. GET the target URL with the auth cookie -> real page HTML.
//
// The auth cookie is cached per origin in memory (isolate lifetime) and
// the original page HTML is additionally cached by fetchPage, so the
// proof-of-work is solved at most once per isolate per origin until the
// cookie expires (a fresh challenge simply triggers a re-solve).
// Only the "fast" (SHA-256) algorithm is solved here; "slow" (Argon2 WASM)
// or extension challenges fall through to the fetcher/proxy path.
// ---------------------------------------------------------------------------

const ANUBIS_DEFAULT_COOKIE_TTL_MS = 6 * 60 * 60 * 1000;
const ANUBIS_MAX_COOKIE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ANUBIS_SOLVE_MAX_MS = 8000;
const anubisCookieCache = new Map(); // origin -> { cookies: Map, expiresAt }
const anubisLocks = new Map(); // origin -> tail promise

function decodeBasicHtmlEntities(text) {
  return String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractElementTextById(html, id) {
  if (!html) return null;
  const match = String(html).match(
    new RegExp(`id\\s*=\\s*["']${id}["'][^>]*>([\\s\\S]*?)<\\/`, 'i'),
  );
  return match ? match[1] : null;
}

function parseAnubisBasePrefix(html) {
  const text = extractElementTextById(html, 'anubis_base_prefix');
  if (text) {
    try {
      const parsed = JSON.parse(decodeBasicHtmlEntities(text.trim()));
      if (typeof parsed === 'string') return parsed.replace(/\/$/, '');
    } catch (_) {}
    const raw = decodeBasicHtmlEntities(text.trim()).replace(/^"|"$/g, '');
    if (raw && !raw.includes('<')) return raw.replace(/\/$/, '');
  }
  return '';
}

/**
 * Parse the Anubis challenge embedded in a challenge shell page.
 * @returns {{id:string, randomData:string, difficulty:number, algorithm:string,
 *            method:string, extensions:string[], basePrefix:string}|null}
 */
function parseAnubisChallenge(html) {
  if (!html) return null;

  const elementText = extractElementTextById(html, 'anubis_challenge');
  if (elementText) {
    try {
      const data = JSON.parse(decodeBasicHtmlEntities(elementText.trim()));
      const challenge = data.challenge || {};
      const rules = data.rules || {};
      if (challenge.randomData && challenge.id) {
        return {
          id: String(challenge.id),
          randomData: String(challenge.randomData),
          difficulty: parseInt(rules.difficulty ?? challenge.difficulty ?? 0, 10) || 0,
          algorithm: String(rules.algorithm || challenge.method || 'fast'),
          method: String(challenge.method || rules.algorithm || 'fast'),
          extensions: Array.isArray(challenge.extensions) ? challenge.extensions : [],
          basePrefix: parseAnubisBasePrefix(html),
        };
      }
    } catch (_) {
      // Fall through to the field-level regex extraction below.
    }
  }

  const body = String(html);
  const randomData = body.match(/"randomData"\s*:\s*"([^"]+)"/)?.[1];
  const id = body.match(/"id"\s*:\s*"([0-9a-fA-F][0-9a-fA-F-]{15,})"/)?.[1];
  if (!randomData || !id) return null;
  const difficultyMatch = body.match(/"difficulty"\s*:\s*(\d+)/);
  const algorithm =
    body.match(/"algorithm"\s*:\s*"([^"]+)"/)?.[1] ||
    body.match(/"method"\s*:\s*"([^"]+)"/)?.[1] ||
    'fast';
  return {
    id: String(id),
    randomData: String(randomData),
    difficulty: difficultyMatch ? parseInt(difficultyMatch[1], 10) : 0,
    algorithm: String(algorithm),
    method: String(algorithm),
    extensions: [],
    basePrefix: parseAnubisBasePrefix(html),
  };
}

function getSetCookieList(headers) {
  if (!headers) return [];
  try {
    if (typeof headers.getSetCookie === 'function') {
      const values = headers.getSetCookie();
      if (Array.isArray(values)) return values;
    }
  } catch (_) {}
  try {
    const single = typeof headers.get === 'function' ? headers.get('set-cookie') : null;
    if (!single) return [];
    // Split a combined header without breaking Expires=Wed, 21 Oct ... dates:
    // a new cookie starts at a comma followed by a token and "=".
    return single
      .split(/,\s*(?=[A-Za-z0-9_\-\.]+\s*=)/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function anubisJarForOrigin(origin) {
  let jar = anubisCookieCache.get(origin);
  if (jar && jar.expiresAt <= Date.now()) {
    anubisCookieCache.delete(origin);
    jar = null;
  }
  if (!jar) {
    jar = { cookies: new Map(), expiresAt: Date.now() + ANUBIS_DEFAULT_COOKIE_TTL_MS };
    anubisCookieCache.set(origin, jar);
  }
  return jar;
}

function captureAnubisCookies(origin, setCookieList) {
  if (!origin || !Array.isArray(setCookieList) || setCookieList.length === 0) return;
  const jar = anubisJarForOrigin(origin);
  let maxAgeMs = null;
  for (const raw of setCookieList) {
    const pair = String(raw).split(';')[0];
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) continue;
    if (value === '' && /max-age\s*=\s*0/i.test(raw)) {
      jar.cookies.delete(name);
      continue;
    }
    jar.cookies.set(name, value);
    const maxAge = String(raw).match(/max-age\s*=\s*(\d+)/i);
    if (maxAge) maxAgeMs = parseInt(maxAge[1], 10) * 1000;
  }
  jar.expiresAt =
    Date.now() + (maxAgeMs ? Math.min(maxAgeMs, ANUBIS_MAX_COOKIE_TTL_MS) : ANUBIS_DEFAULT_COOKIE_TTL_MS);
}

function anubisCookieHeader(origin) {
  const jar = anubisCookieCache.get(origin);
  if (!jar || jar.expiresAt <= Date.now()) return '';
  return [...jar.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function withAnubisLock(origin, fn) {
  const previous = anubisLocks.get(origin) || Promise.resolve();
  let release;
  const current = previous.then(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  anubisLocks.set(origin, current);
  return previous
    .catch(() => {})
    .then(fn)
    .finally(() => {
      if (release) release();
      if (anubisLocks.get(origin) === current) anubisLocks.delete(origin);
    });
}

async function sha256Bytes(text) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error('WebCrypto subtle.digest is not available in this runtime');
  }
  const input = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  return new Uint8Array(await subtle.digest('SHA-256', input));
}

function bytesToHex(bytes) {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

function hasLeadingZeroNibbles(bytes, difficulty) {
  const fullBytes = Math.floor(difficulty / 2);
  for (let i = 0; i < fullBytes; i += 1) {
    if (bytes[i] !== 0) return false;
  }
  if (difficulty % 2 === 1 && (bytes[fullBytes] >> 4) !== 0) return false;
  return true;
}

/**
 * Solve the "fast" Anubis proof-of-work: smallest nonce >= 0 whose
 * sha256(randomData + nonce) hex starts with `difficulty` zeros.
 * Single-threaded nonce search (0, 1, 2, ...), time-capped.
 */
async function solveAnubisFast(randomData, difficulty, options = {}) {
  const maxMs = options.maxMs ?? ANUBIS_SOLVE_MAX_MS;
  const startedAt = Date.now();
  const encoder = new TextEncoder();

  for (let nonce = 0; ; nonce += 1) {
    const digest = await sha256Bytes(encoder.encode(`${randomData}${nonce}`));
    if (hasLeadingZeroNibbles(digest, difficulty)) {
      return { nonce, hash: bytesToHex(digest), elapsedMs: Date.now() - startedAt };
    }
    if ((nonce & 511) === 511 && Date.now() - startedAt > maxMs) {
      debugLog('FETCH', `anubis PoW solve exceeded ${maxMs}ms budget at difficulty=${difficulty}`, { nonce });
      return null;
    }
  }
}

/**
 * Return a Cookie header guaranteed to carry the Anubis test cookie for
 * exactly this challenge id (the server sets it to the challenge id when
 * issuing the shell, and pass-challenge rejects a mismatched pairing).
 * Deriving it from the parsed challenge makes the submit correct even
 * if the jar was overwritten by a concurrent challenge in the meantime.
 */
function withAnubisTestCookie(cookieHeader, challengeId) {
  const cookies = new Map();
  for (const pair of String(cookieHeader || '').split(';')) {
    const eq = pair.indexOf('=');
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  cookies.set('techaro.lol-anubis-cookie-verification', String(challengeId));
  return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function extractOriginFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch (_) {}
  return null;
}

/**
 * Solve one parsed Anubis challenge and submit it to pass-challenge.
 * Merges the issued cookies into the per-origin jar.
 * @returns {Promise<{location:string|null, cookieHeader:string}|null>}
 */
async function solveAnubisChallenge(html, pageUrl, options = {}) {
  const parsed = parseAnubisChallenge(html);
  if (!parsed) {
    debugLog('FETCH', 'anubis challenge JSON not found in challenge shell');
    return null;
  }
  if (parsed.algorithm !== 'fast' && parsed.method !== 'fast') {
    debugLog('FETCH', `unsupported anubis algorithm "${parsed.algorithm}"; falling back to fetcher/proxy path`);
    return null;
  }
  if (parsed.extensions && parsed.extensions.length > 0) {
    debugLog('FETCH', `unsupported anubis challenge extensions: ${parsed.extensions.join(', ')}`);
    return null;
  }

  let parsedPageUrl;
  try {
    parsedPageUrl = new URL(pageUrl);
  } catch (_) {
    return null;
  }
  const origin = parsedPageUrl.origin;

  // Reverse proxies (e.g. film2med-proxy.vercel.app) forward requests to an
  // upstream origin and expose it via the `referer` header. Anubis validates
  // that `redir` matches that upstream origin and returns 400 otherwise.
  const redirOrigin = extractOriginFromUrl(options.redirOrigin);
  const redirUrl = redirOrigin && redirOrigin !== origin
    ? new URL(`${parsedPageUrl.pathname}${parsedPageUrl.search}${parsedPageUrl.hash}`, redirOrigin).toString()
    : String(pageUrl);

  const solution = await solveAnubisFast(parsed.randomData, parsed.difficulty, {
    maxMs: options.maxMs,
  });
  if (!solution) return null;

  const passUrl = new URL(`${parsed.basePrefix}/.within.website/x/cmd/anubis/api/pass-challenge`, origin);
  passUrl.searchParams.set('id', parsed.id);
  passUrl.searchParams.set('response', solution.hash);
  passUrl.searchParams.set('nonce', String(solution.nonce));
  passUrl.searchParams.set('redir', redirUrl);
  passUrl.searchParams.set('elapsedTime', String(solution.elapsedMs));

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  const cookieHeader = withAnubisTestCookie(
    options.cookieHeader ?? anubisCookieHeader(origin),
    parsed.id,
  );
  if (cookieHeader) headers.Cookie = cookieHeader;

  const resp = await fetchImpl(passUrl.toString(), { headers, redirect: 'manual' });
  captureAnubisCookies(origin, getSetCookieList(resp && resp.headers));

  const isRedirect = resp && [301, 302, 303, 307, 308].includes(resp.status);
  if (!isRedirect) {
    debugLog('FETCH', `anubis pass-challenge returned status ${resp && resp.status}, expected redirect`);
    return null;
  }

  const location = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('location') : null;
  let resolvedLocation = pageUrl;
  if (location) {
    try {
      const locUrl = new URL(location, redirUrl);
      // If we solved through a reverse proxy, keep the follow-up request on
      // the proxy origin rather than jumping straight to the upstream origin.
      resolvedLocation = redirOrigin && redirOrigin !== origin && locUrl.origin === redirOrigin
        ? new URL(`${locUrl.pathname}${locUrl.search}${locUrl.hash}`, origin).toString()
        : locUrl.toString();
    } catch (_) {}
  }
  debugLog('FETCH', `anubis challenge solved (difficulty=${parsed.difficulty}, nonce=${solution.nonce})`, {
    origin,
    ...(redirOrigin && redirOrigin !== origin ? { redirOrigin } : {}),
  });
  return { location: resolvedLocation, cookieHeader: anubisCookieHeader(origin) };
}

/**
 * Fetch a URL through the Anubis gate natively: plain fetch, and whenever
 * a challenge shell comes back, solve its proof-of-work, submit it and
 * retry with the issued auth cookie. Handles mirror redirects between
 * hops. Returns the same shape as fetchHtmlContent results, or the last
 * challenge response when solving is unsupported/failed.
 *
 * Options:
 *  - fetchImpl: fetch override (tests).
 *  - maxMs: PoW time budget forwarded to the solver.
 *  - initialSetCookies: Set-Cookie values from a response the caller
 *    already received; captured into the jar inside the origin lock.
 *  - initialChallengeHtml / initialChallengeStatus /
 *    initialChallengeContentType: a challenge shell the caller already
 *    fetched for requestUrl. When given, the first hop reuses that
 *    shell instead of re-GETting the URL — re-fetching would discard
 *    the challenge and mint a new, unpaired test cookie.
 */
async function fetchWithAnubisSolver(requestUrl, options = {}) {
  let origin;
  try {
    origin = new URL(requestUrl).origin;
  } catch (_) {
    return null;
  }

  return withAnubisLock(origin, async () => {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    let currentUrl = String(requestUrl);
    captureAnubisCookies(origin, options.initialSetCookies || []);

    let pendingChallenge = null;
    let currentUpstreamOrigin = extractOriginFromUrl(options.initialUpstreamOrigin);
    if (options.initialChallengeHtml && isAnubisChallengePage(options.initialChallengeHtml)) {
      pendingChallenge = {
        html: String(options.initialChallengeHtml),
        status: options.initialChallengeStatus ?? 200,
        contentType: options.initialChallengeContentType ?? null,
      };
    }

    for (let hop = 0; hop < 6; hop += 1) {
      let currentOrigin = origin;
      try {
        currentOrigin = new URL(currentUrl).origin;
      } catch (_) {}

      let html = '';
      let status;
      let contentType = null;

      if (pendingChallenge) {
        // Reuse the shell the caller already fetched: no extra GET, and
        // the test cookie captured above stays paired with its
        // challenge id (capture + solve both happen under this lock).
        html = pendingChallenge.html;
        status = pendingChallenge.status;
        contentType = pendingChallenge.contentType;
        pendingChallenge = null;
        debugLog('FETCH', 'reusing challenge shell already fetched by caller (no extra GET)', {
          url: sanitizeUrlForLog(currentUrl),
        });
      } else {
        const headers = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        };
        const cookieHeader = anubisCookieHeader(currentOrigin);
        if (cookieHeader) headers.Cookie = cookieHeader;

        let resp;
        try {
          resp = await fetchImpl(currentUrl, { headers, redirect: 'manual' });
        } catch (err) {
          debugLog('FETCH', `anubis-aware fetch failed for ${sanitizeUrlForLog(currentUrl)}: ${err.message}`);
          return null;
        }

        captureAnubisCookies(currentOrigin, getSetCookieList(resp && resp.headers));
        const respReferer = resp && resp.headers && typeof resp.headers.get === 'function'
          ? resp.headers.get('referer')
          : null;
        const detectedUpstream = extractOriginFromUrl(respReferer);
        if (detectedUpstream) currentUpstreamOrigin = detectedUpstream;
        status = resp && resp.status;
        contentType = resp && resp.headers && typeof resp.headers.get === 'function'
          ? resp.headers.get('content-type')
          : null;

        if ([301, 302, 303, 307, 308].includes(status)) {
          const location = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('location') : null;
          if (!location) return { html: '', status, finalUrl: currentUrl, contentType };
          try {
            currentUrl = new URL(location, currentUrl).toString();
          } catch (_) {
            return { html: '', status, finalUrl: currentUrl, contentType };
          }
          continue;
        }

        try {
          html = resp && typeof resp.text === 'function' ? await resp.text() : '';
        } catch (err) {
          debugLog('FETCH', `reading anubis-aware response failed: ${err.message}`);
          return null;
        }
      }

      if (!isAnubisChallengePage(html)) {
        return { html, status, finalUrl: currentUrl, contentType };
      }

      const solved = await solveAnubisChallenge(html, currentUrl, {
        fetchImpl,
        cookieHeader: anubisCookieHeader(currentOrigin),
        maxMs: options.maxMs,
        redirOrigin: currentUpstreamOrigin,
      }).catch((err) => {
        debugLog('FETCH', `anubis solve failed: ${err.message}`);
        return null;
      });

      if (!solved) {
        return { html, status, finalUrl: currentUrl, contentType };
      }
      currentUrl = solved.location || currentUrl;
    }

    debugLog('FETCH', `anubis-aware fetch exceeded hop limit for ${sanitizeUrlForLog(requestUrl)}`);
    return null;
  });
}

/**
 * Fetch and parse a page with detailed diagnostics
 */
async function fetchPage(url) {
  if (!url) {
    debugLog('FETCH', `url is null/empty, cannot fetch`);
    return null;
  }

  const cachedPage = pageHtmlCache.get(url);
  if (cachedPage && (Date.now() - cachedPage.timestamp < PAGE_HTML_CACHE_TTL)) {
    verboseLog('FETCH', `Serving page from cache: ${sanitizeUrlForLog(url)}`);
    return cheerio.load(cachedPage.html);
  }

  debugLog('FETCH', `url=${sanitizeUrlForLog(url)}`);
  try {
    const { html, status, finalUrl, contentType } = await fetchHtmlContent(url);
    const bodyStr = html || '';
    const bodyLength = bodyStr.length;

    debugLog('FETCH', `status=${status}`, { final_url: sanitizeUrlForLog(finalUrl), content_type: contentType, body_length: bodyLength });

    // Detect Cloudflare challenge / bot protection
    const lowerBody = bodyStr.toLowerCase();
    const isCloudflareChallenge = lowerBody.includes('cf-challenge') ||
      lowerBody.includes('attention required') ||
      lowerBody.includes('just a moment') ||
      lowerBody.includes('checking if the site connection is secure') ||
      lowerBody.includes('cf-browser-verification') ||
      lowerBody.includes('cloudflare');

    if (isCloudflareChallenge) {
      debugLog('FETCH', `cloudflare challenge detected`, { url: sanitizeUrlForLog(url) });
    }

    // Anubis (Techaro) proof-of-work gate in front of the HTML pages.
    // fetchHtmlContent() already attempts the Worker-native PoW solve
    // (see fetchWithAnubisSolver); reaching this point means the solve
    // was unsupported (e.g. "slow" algorithm/extensions) or failed.
    // Never parse or cache the challenge shell as content. The
    // /quick-search API is NOT gated; only the content pages are.
    if (isAnubisChallengePage(bodyStr)) {
      debugLog('FETCH', `anubis challenge detected - PoW solve unsupported/failed; fall back to a fetcher that passes Anubis (fetcher.js or BASE_URL proxy)`, { url: sanitizeUrlForLog(url) });
      return null;
    }

    if (status && status !== 200) {
      debugLog('FETCH', `non-200 status, returning null`, { status });
      return null;
    }

    // Ensure we have HTML before cheerio load
    if (!bodyStr || bodyStr.length < 100) {
      debugLog('FETCH', `body too short or empty`, { length: bodyLength });
      return null;
    }

    if (contentType && !contentType.includes('html') && !contentType.includes('text')) {
      debugLog('FETCH', `unexpected content-type`, { contentType });
      // Still try to parse if body looks like HTML
      if (!bodyStr.includes('<html') && !bodyStr.includes('<div')) {
        return null;
      }
    }

    let cleanedBody = bodyStr;
    const commentsIndex = cleanedBody.search(/<(?:div|section)\b[^>]*(?:id|class)=["'][^"']*(?:comment|نظر)[^"']*["']/i);
    if (commentsIndex !== -1 && commentsIndex > 5000) {
      cleanedBody = cleanedBody.slice(0, commentsIndex) + '</body></html>';
    }

    if (cleanedBody && cleanedBody.length >= 100) {
      if (pageHtmlCache.size >= MAX_PAGE_HTML_CACHE_SIZE) {
        const oldestKey = pageHtmlCache.keys().next().value;
        pageHtmlCache.delete(oldestKey);
      }
      pageHtmlCache.set(url, { timestamp: Date.now(), html: cleanedBody });
    }

    verboseLog('FETCH', `load cheerio`, { body_preview: cleanedBody.slice(0, 300).replace(/\n/g, ' ') });
    return cheerio.load(cleanedBody);
  } catch (error) {
    const status = error.response && error.response.status;
    const finalUrl = error.response && error.response.request && error.response.request.res && error.response.request.res.responseUrl;
    debugLog('FETCH', `fetch error for ${sanitizeUrlForLog(url)}: ${error.message}`, { status, final_url: finalUrl ? sanitizeUrlForLog(finalUrl) : undefined });
    verboseLog('FETCH', `error stack`, { stack: error.stack && error.stack.slice(0, 800) });
    return null;
  }
}

/**
 * Detect video quality from URL and text as a fallback when the source page
 * does not expose a dedicated quality label.
 */
function detectQuality(url, context = '') {
  const combined = (url + ' ' + context).toLowerCase();

  if (combined.includes('2160') || combined.includes('4k') || combined.includes('uhd')) return '4K';
  if (combined.includes('1080') || combined.includes('full hd') || combined.includes('fhd')) return '1080p';
  if (combined.includes('720') || combined.includes('hd')) return '720p';
  if (combined.includes('480') || combined.includes('sd')) return '480p';
  if (combined.includes('360')) return '360p';

  const qualityParam = url.match(/[?&]quality=([^&]*)/i);
  if (qualityParam) {
    const q = decodeURIComponent(qualityParam[1]).toLowerCase();
    if (q.includes('2160') || q.includes('4k')) return '4K';
    if (q.includes('1080')) return '1080p';
    if (q.includes('720')) return '720p';
    if (q.includes('480')) return '480p';
  }

  return 'Unknown';
}

function toEnglishDigits(value) {
  if (value === null || value === undefined) return '';

  const persianDigits = '۰۱۲۳۴۵۶۷۸۹';
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';

  return String(value).replace(/[۰-۹٠-٩]/g, digit => {
    const persianIndex = persianDigits.indexOf(digit);
    if (persianIndex !== -1) return String(persianIndex);

    const arabicIndex = arabicDigits.indexOf(digit);
    if (arabicIndex !== -1) return String(arabicIndex);

    return digit;
  });
}

function decodeUrlPart(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    return value;
  }
}

function extractReleaseFormatFromFilename(filename) {
  if (!filename) return null;

  const decodedFilename = decodeUrlPart(filename)
    .replace(/\.(mkv|mp4|m3u8|avi)$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const episodeMatch = decodedFilename.match(/\bS\d{1,2}\s*E\d{1,3}\b/i);
  const releasePart = episodeMatch
    ? decodedFilename.slice(episodeMatch.index + episodeMatch[0].length).trim()
    : decodedFilename;

  const releaseTokens = releasePart.split(/\s+/).filter(Boolean);
  const formatTokens = releaseTokens.filter(token => (
    /^(?:2160p|1080p|720p|480p|360p|4k|uhd|fhd|hd)$/i.test(token) ||
    /^(?:web-?dl|web-?rip|blu-?ray|brrip|hdrip|dvdrip|hdtv)$/i.test(token) ||
    /^(?:x264|x265|h264|h265|hevc|avc)$/i.test(token) ||
    /^(?:10bit|8bit|hdr|dv|dolbyvision)$/i.test(token) ||
    /^(?:nf|amzn|dsnp|hulu|atvp|max)$/i.test(token)
  ));

  return formatTokens.length > 0 ? formatTokens.join(' ') : null;
}

function resolveUrl(href, baseUrl) {
  try {
    return new URL(href, baseUrl).toString();
  } catch (_) {
    return href;
  }
}

/**
 * Convert labels like `کیفیت : WEB-DL 4K 2160p 10bit HDR` to the clean
 * value that should be shown in Stremio (`WEB-DL 4K 2160p 10bit HDR`).
 */
function cleanMetadataValue(value) {
  if (!value) return null;

  const cleaned = String(value)
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\u200c\u200e\u200f]/g, ' ')
    .replace(/^[\s:：؛;،,|\-–—]+/, '')
    .replace(/[\s|\-–—]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned || null;
}

/**
 * Extract the value that comes after one of the given labels.
 *
 * Examples:
 *   کیفیت : WEB-DL 4K 2160p 10bit HDR  -> WEB-DL 4K 2160p 10bit HDR
 *   انکودر : PSA                       -> PSA
 */
function extractLabeledValue(text, labels) {
  if (!text) return null;

  const boundaryLabels = [
    'کیفیت', 'Quality',
    'انکودر', 'Encoder', 'Encode',
    'حجم', 'Size',
    'زبان', 'Language',
    'فرمت', 'Format',
    'رزولوشن', 'Resolution',
    'مدت', 'زمان', 'Duration',
    'فصل', 'قسمت', 'Season', 'Episode',
    'دانلود', 'Download',
    'بدون زیرنویس فارسی', 'بدون زیرنویس', 'زیرنویس فارسی', 'زیرنویس',
    'No Persian Subtitles', 'No Persian Subtitle', 'Without Persian Subtitles', 'Without Persian Subtitle',
    'No Farsi Subtitles', 'No Farsi Subtitle', 'Without Farsi Subtitles', 'Without Farsi Subtitle',
    'No Subtitles', 'No Subtitle', 'Without Subtitles', 'Without Subtitle',
    'Persian Subtitles', 'Persian Subtitle', 'Farsi Subtitles', 'Farsi Subtitle',
    'Subtitles', 'Subtitle',
    'صوت', 'Audio',
    'میانگین', 'امتیاز', 'IMDb', 'IMDB', 'Rating', 'Rate',
    'ژانر', 'Genre',
    'سال', 'Year',
    'کشور', 'Country',
    'کارگردان', 'Director',
    'بازیگران', 'Actors', 'Cast',
    'رده', 'Age',
    'وضعیت', 'Status',
    'شبکه', 'Network',
    'خلاصه', 'Story', 'Plot'
  ];

  const normalizedText = String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\u200c\u200e\u200f]/g, ' ')
    .replace(/\r/g, '\n');
  const lowerText = normalizedText.toLowerCase();

  for (const label of labels) {
    const labelIndex = lowerText.indexOf(label.toLowerCase());
    if (labelIndex === -1) continue;

    let valueStart = labelIndex + label.length;
    while (valueStart < normalizedText.length && /[\s:：؛]/.test(normalizedText[valueStart])) {
      valueStart += 1;
    }

    let valueEnd = normalizedText.length;
    const lineEnd = normalizedText.indexOf('\n', valueStart);
    if (lineEnd !== -1) valueEnd = Math.min(valueEnd, lineEnd);

    for (const boundaryLabel of boundaryLabels) {
      const boundaryIndex = lowerText.indexOf(boundaryLabel.toLowerCase(), valueStart);
      if (boundaryIndex !== -1 && boundaryIndex < valueEnd) {
        valueEnd = boundaryIndex;
      }
    }

    const value = cleanMetadataValue(normalizedText.slice(valueStart, valueEnd));
    if (value) return value;
  }

  return null;
}

/**
 * Extract source-provided release labels from an HTML fragment. This preserves
 * the exact quality line from the provider instead of reducing it to only
 * `1080p`/`720p`, and also exposes encoder information when present.
 */
function detectPersianSubtitleStatus(text) {
  if (!text) return null;

  const normalizedText = String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\u200c\u200e\u200f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  const negativePatterns = [
    /بدون\s+زیر\s*نویس/,
    /فاقد\s+زیر\s*نویس/,
    /زیر\s*نویس\s*(?:فارسی)?\s*[:：؛]?\s*(?:ندارد|موجود\s+نیست|اضافه\s+نشده)/,
    /no\s+(?:persian\s+|farsi\s+)?sub(?:title)?s?/,
    /without\s+(?:persian\s+|farsi\s+)?sub(?:title)?s?/
  ];

  if (negativePatterns.some(pattern => pattern.test(normalizedText))) {
    return 'none';
  }

  const positivePatterns = [
    /زیر\s*نویس\s+فارسی/,
    /زیر\s*نویس\s*(?:فارسی)?\s*[:：؛]?\s*(?:دارد|موجود)/,
    /با\s+زیر\s*نویس/,
    /دارای\s+زیر\s*نویس/,
    /زیر\s*نویس\s+چسبیده/,
    /persian\s+sub(?:title)?s?/,
    /farsi\s+sub(?:title)?s?/,
    /hard\s*sub(?:bed)?/,
    /hardcoded\s+sub(?:title)?s?/,
    /\bsubbed\b/
  ];

  if (positivePatterns.some(pattern => pattern.test(normalizedText))) {
    return 'persian';
  }

  return null;
}

function formatSubtitleLabel(status) {
  if (status === 'persian') return '📝 زیرنویس';
  if (status === 'none') return '⚠️ بدون زیرنویس';
  return null;
}

const PERSIAN_SUBTITLES_TIP = '💡 جهت زیرنویس فارسی افزونه Persian-Subtitles را نصب کنید';

function formatFileSizeFromMB(sizeMb) {
  const num = Number(sizeMb);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num >= 1024) {
    const gb = (num / 1024).toFixed(1).replace(/\.0$/, '');
    return `${gb} GB`;
  }
  return `${Math.round(num)} MB`;
}

function normalizeFileSizeText(rawText) {
  if (!rawText) return null;
  const normalized = toEnglishDigits(String(rawText))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/,/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\u200c\u200e\u200f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const match = normalized.match(/(\d+(?:\.\d+)?)\s*(گیگابایت|گیگ|gb|مگابایت|مگ|mb|ترابایت|tb)/i);
  if (!match) return null;

  const value = match[1];
  const unitRaw = match[2].toLowerCase();
  let unit = 'MB';
  if (unitRaw === 'گیگابایت' || unitRaw === 'گیگ' || unitRaw === 'gb') {
    unit = 'GB';
  } else if (unitRaw === 'ترابایت' || unitRaw === 'tb') {
    unit = 'TB';
  }
  return `${value} ${unit}`;
}

function detectFdlTabInfo($, element) {
  if (!$ || !element) return null;
  const panel = $(element).closest('#fdl-p-dub, #fdl-p-sub, #fdl-p-none, [id^="fdl-p-"]');
  if (!panel.length) return null;
  const panelId = String(panel.attr('id') || '').toLowerCase();
  if (panelId === 'fdl-p-dub') return { isDub: true, subtitleStatus: null };
  if (panelId === 'fdl-p-sub') return { isDub: false, subtitleStatus: 'persian' };
  if (panelId === 'fdl-p-none') return { isDub: false, subtitleStatus: 'none' };
  return null;
}

function extractEncoderFromFdlSub(text) {
  if (!text) return null;
  const raw = extractLabeledValue(text, ['انکودر', 'Encoder', 'Encode']);
  if (!raw) return null;
  // In the new .fdl-sub layout, encoder is separated by Persian comma `،`
  // from trailing notes like `نسخه لو رفته` or a glued size.
  const firstSegment = raw.split(/[،,]/)[0].trim();
  const withoutSize = firstSegment
    .replace(/[\d۰-۹٠-٩.,٫]+\s*(?:گیگابایت|گیگ|مگابایت|مگ|ترابایت|gb|mb|tb)/gi, '')
    .trim();
  // Pure resolution tokens like "1080p"/"720p"/"480p" are not real encoder names
  if (!withoutSize || /^(?:2160p|1080p|720p|480p|360p|4k)$/i.test(withoutSize)) {
    return null;
  }
  return withoutSize;
}

function buildStreamMetaLine({ fileSize = null, isDub = false, subtitleStatus = null } = {}) {
  const parts = [];
  if (fileSize) parts.push(`💾 ${fileSize}`);
  if (isDub) parts.push('🎙️ دوبله فارسی');
  else if (subtitleStatus === 'persian') parts.push('📝 زیرنویس چسبیده');
  else if (subtitleStatus === 'none') parts.push('⚠️ بدون زیرنویس');
  const line = parts.join(' • ');
  if (!isDub && subtitleStatus === 'none') {
    return line ? `${line}\n${PERSIAN_SUBTITLES_TIP}` : PERSIAN_SUBTITLES_TIP;
  }
  return line;
}

function extractReleaseInfoFromElement($, element) {
  if (!element) return { quality: null, encoder: null, subtitleStatus: null };

  const text = $(element).text();

  return {
    quality: extractLabeledValue(text, ['کیفیت', 'Quality']),
    encoder: extractLabeledValue(text, ['انکودر', 'Encoder', 'Encode']),
    subtitleStatus: detectPersianSubtitleStatus(text)
  };
}

/**
 * Try the current node first, then walk up a few parents. This handles pages
 * where quality/encoder/subtitle labels are placed on a wrapper around the
 * download row. Fields are merged independently so finding quality in the row
 * does not prevent reading subtitle information from a parent wrapper.
 */
function extractReleaseInfoNearElement($, element, maxDepth = 4) {
  const result = { quality: null, encoder: null, subtitleStatus: null };
  let current = $(element);

  for (let depth = 0; depth <= maxDepth && current.length > 0; depth += 1) {
    const info = extractReleaseInfoFromElement($, current[0]);
    result.quality = result.quality || info.quality;
    result.encoder = result.encoder || info.encoder;
    result.subtitleStatus = result.subtitleStatus || info.subtitleStatus;

    if (result.quality && result.encoder && result.subtitleStatus) break;
    current = current.parent();
  }

  return result;
}

function buildStreamName(quality, dubbedLabel = '', subtitleStatus = null) {
  const subtitleLabel = !dubbedLabel ? formatSubtitleLabel(subtitleStatus) : null;
  const subtitlePart = subtitleLabel ? ` • ${subtitleLabel}` : '';
  return `${quality}${dubbedLabel}${subtitlePart}`.trim();
}

/**
 * Check if content is dubbed based on filename/text
 * Looks for "Dubbed", "Dooble", "دوبله" in the text
 * @param {string} text - Text to check (filename, title, etc.)
 * @returns {boolean} True if dubbed
 */
function isDubbed(text) {
  if (!text) return false;
  const lowerText = text.toLowerCase();
  // Check for various dubbed indicators
  return lowerText.includes('dubbed') ||
    lowerText.includes('dooble') ||
    lowerText.includes('دوبله') ||
    lowerText.includes('farsi dub') ||
    lowerText.includes('persian dub');
}

const PERSIAN_SEASON_ORDINALS = [
  { pattern: /بیست\s*و\s*پنجم/i, val: 25 },
  { pattern: /بیست\s*و\s*چهارم/i, val: 24 },
  { pattern: /بیست\s*و\s*سوم/i, val: 23 },
  { pattern: /بیست\s*و\s*دوم/i, val: 22 },
  { pattern: /بیست\s*و\s*یکم/i, val: 21 },
  { pattern: /بیستم/i, val: 20 },
  { pattern: /نوزدهم/i, val: 19 },
  { pattern: /هجدهم/i, val: 18 },
  { pattern: /هفدهم/i, val: 17 },
  { pattern: /شانزدهم/i, val: 16 },
  { pattern: /پانزدهم/i, val: 15 },
  { pattern: /چهاردهم/i, val: 14 },
  { pattern: /سیزدهم/i, val: 13 },
  { pattern: /دوازدهم/i, val: 12 },
  { pattern: /یازدهم/i, val: 11 },
  { pattern: /دهم/i, val: 10 },
  { pattern: /نهم/i, val: 9 },
  { pattern: /هشتم/i, val: 8 },
  { pattern: /هفتم/i, val: 7 },
  { pattern: /ششم/i, val: 6 },
  { pattern: /پنجم/i, val: 5 },
  { pattern: /چهارم/i, val: 4 },
  { pattern: /سوم/i, val: 3 },
  { pattern: /دوم/i, val: 2 },
  { pattern: /اول/i, val: 1 }
];

function extractSeasonNumber(rawText, fallbackIndex = null) {
  if (!rawText) return fallbackIndex;
  const normalized = toEnglishDigits(rawText);

  // Check digit patterns first: "فصل 12", "season 12", "S12"
  const digitSeasonMatch = normalized.match(/(?:season|فصل|\bS)[\s:]*0*(\d{1,2})\b/i);
  if (digitSeasonMatch) {
    return parseInt(digitSeasonMatch[1], 10);
  }

  // Check Persian ordinals (from longest/highest to shortest to avoid "یازدهم" matching "دهم")
  for (const { pattern, val } of PERSIAN_SEASON_ORDINALS) {
    if (pattern.test(normalized)) {
      return val;
    }
  }

  return fallbackIndex;
}

function extractSeasonNumberFromLegacyLink(text, href) {
  const combined = toEnglishDigits(`${text || ''} ${decodeUrlPart(href || '')}`);

  const fromNumber = extractSeasonNumber(combined);
  if (fromNumber !== null) return fromNumber;

  const folderMatch = combined.match(/\/S0*(\d{1,2})(?:\/|$)/i);
  if (folderMatch) return parseInt(folderMatch[1], 10);

  return null;
}

function extractSeasonEpisodeFromFilename(filename) {
  const normalizedFilename = toEnglishDigits(decodeUrlPart(filename));

  const seasonEpisodeMatch = normalizedFilename.match(/\bS0*(\d{1,2})\s*E0*(\d{1,3})\b/i);
  if (seasonEpisodeMatch) {
    return {
      season: parseInt(seasonEpisodeMatch[1], 10),
      episode: parseInt(seasonEpisodeMatch[2], 10)
    };
  }

  const xMatch = normalizedFilename.match(/\b0*(\d{1,2})x0*(\d{1,3})\b/i);
  if (xMatch) {
    return {
      season: parseInt(xMatch[1], 10),
      episode: parseInt(xMatch[2], 10)
    };
  }

  return null;
}

function extractEpisodeMatchFromFilename(filename, targetSeason, targetEpisode) {
  const normalizedFilename = toEnglishDigits(decodeUrlPart(filename));
  const seasonNum = parseInt(targetSeason, 10);
  const episodeNum = parseInt(targetEpisode, 10);

  const parsed = extractSeasonEpisodeFromFilename(filename);
  if (parsed) {
    return parsed.season === seasonNum && parsed.episode === episodeNum;
  }

  const episodeOnlyMatch = normalizedFilename.match(/\bE0*(\d{1,3})\b/i);
  return episodeOnlyMatch ? parseInt(episodeOnlyMatch[1], 10) === episodeNum : false;
}

async function extractStreamsFromSeasonDirectory(seasonUrl, targetSeason, targetEpisode, pageSubtitleStatus = null) {
  const streams = [];

  try {
    debugLog('LEGACY', `Fetching legacy season directory: ${sanitizeUrlForLog(seasonUrl)}`);
    const response = await axios.get(seasonUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      timeout: 15000,
      maxRedirects: 5,
      validateStatus: status => status < 500
    });

    if (response.status !== 200) {
      debugLog('LEGACY', `season directory returned status ${response.status}`);
      return streams;
    }

    const finalUrl = response.request?.res?.responseUrl || seasonUrl;
    const $directory = cheerio.load(response.data);

    $directory('a[href]').each((_, link) => {
      const href = $directory(link).attr('href');
      if (!href || href === '../' || href.startsWith('?')) return;
      if (!/\.(mkv|mp4|m3u8|avi)(?:$|[?#])/i.test(href)) return;

      const filename = decodeUrlPart(href.split('/').pop().split('?')[0]);
      if (!extractEpisodeMatchFromFilename(filename, targetSeason, targetEpisode)) return;

      const videoUrl = resolveUrl(href, finalUrl);
      const quality = extractReleaseFormatFromFilename(filename) || detectQuality(videoUrl, filename);
      const dubbedLabel = isDubbed(`${filename} ${videoUrl}`) ? ' • دوبله' : '';
      const subtitleStatus = detectPersianSubtitleStatus(filename) || pageSubtitleStatus;
      const streamName = buildStreamName(quality, dubbedLabel, subtitleStatus);
      const subtitleTitle = formatSubtitleLabel(subtitleStatus);
      const subtitleTitlePart = subtitleTitle ? ` • ${subtitleTitle}` : '';

      streams.push({
        name: streamName,
        title: `S${targetSeason}E${targetEpisode} - ${quality}${subtitleTitlePart}`,
        url: videoUrl
      });
      debugLog('LEGACY', `Added legacy directory stream: ${streamName} url=${sanitizeUrlForLog(videoUrl)}`);
    });
  } catch (error) {
    debugLog('LEGACY', `season directory error: ${error.message}`);
  }

  return streams;
}

async function extractLegacySeriesStreams($, targetSeason, targetEpisode) {
  if (!$) {
    debugLog('PARSER', `extractLegacySeriesStreams called with null $`);
    return [];
  }
  const seasonLinks = [];
  const pageSubtitleStatus = detectPersianSubtitleStatus($('main, article, .single, .post, body').first().text());

  $('a[href]').each((_, link) => {
    const $link = $(link);
    const href = $link.attr('href');
    const text = $link.text().trim();
    if (!href) return;

    const seasonNum = extractSeasonNumberFromLegacyLink(text, href);
    if (seasonNum !== parseInt(targetSeason, 10)) return;

    const decodedHref = decodeUrlPart(href);
    const looksLikeSeasonDirectory = /\/S0*\d{1,2}\/?(?:$|[?#])/i.test(decodedHref) ||
      /دانلود\s+فصل|download\s+season/i.test(toEnglishDigits(text));
    if (!looksLikeSeasonDirectory) return;

    const absoluteUrl = href.startsWith('http') ? href : resolveUrl(href, BASE_URL);
    if (!seasonLinks.includes(absoluteUrl)) seasonLinks.push(absoluteUrl);
  });

  debugLog('PARSER', `legacy season links found: ${seasonLinks.length}`);

  const streams = [];
  for (const seasonUrl of seasonLinks) {
    const directoryStreams = await extractStreamsFromSeasonDirectory(
      seasonUrl,
      targetSeason,
      targetEpisode,
      pageSubtitleStatus
    );
    streams.push(...directoryStreams);
  }

  return streams;
}

/**
 * Theme-independent series extraction based on the file links themselves.
 *
 * The rendered The Gilded Age page (and current source theme) exposes one
 * plain anchor per file - `قسمت 01` -> `.../S01/The.Gilded.Age.S01E01.1080p.WEB-DL...mkv?v=<random>`
 * - grouped under a season heading and a quality/encoder label block, but
 * without relying on the legacy `.download-season` / `.series-downloaditems`
 * classes. Online-play anchors (`?playit=...&season=0&episode=0`) carry no
 * media extension and are excluded.
 *
 * A link is accepted only when its filename matches the requested
 * season/episode (SxxEyy / NxNN / E NN via extractEpisodeMatchFromFilename).
 * Quality/encoder prefer the nearest labelled ancestor (the quality group
 * header); the filename format is the fallback.
 */
function extractSeriesStreamsByFilename($, targetSeason, targetEpisode) {
  if (!$ || typeof $ !== 'function') {
    debugLog('PARSER', `extractSeriesStreamsByFilename called with invalid $`, { type: typeof $ });
    return [];
  }
  const streams = [];
  const seenUrls = new Set();
  const mediaExtensions = /\.(mkv|mp4|m3u8|avi|mov|webm)(?:$|[?#])/i;

  $('a[href], a[onclick]').each((_, el) => {
    const $link = $(el);
    const href = ($link.attr('href') || '').trim();
    const onclick = ($link.attr('onclick') || '').trim();
    const text = $link.text().trim();

    let videoUrl = href;
    const onclickMatch = onclick.match(/handleDownloadClick\(['"]([^'"]+)['"]/i);
    if (onclickMatch) videoUrl = onclickMatch[1];

    if (!videoUrl || videoUrl === '#') return;
    if (!mediaExtensions.test(videoUrl)) return;

    let filename = '';
    try {
      filename = decodeUrlPart(new URL(videoUrl, BASE_URL).pathname.split('/').pop() || '');
    } catch (_) {
      filename = decodeUrlPart(videoUrl.split('/').pop().split('?')[0]);
    }

    if (!extractEpisodeMatchFromFilename(filename, targetSeason, targetEpisode)) return;

    if (!videoUrl.startsWith('http')) videoUrl = resolveUrl(videoUrl, BASE_URL);
    if (!videoUrl || !videoUrl.startsWith('http')) return;
    if (seenUrls.has(videoUrl)) return;
    seenUrls.add(videoUrl);

    const nearbyElement = $link.closest('li, .d-flex, .download-item, .download-list, .download-box, .dl-box')[0] || el;
    const releaseInfo = extractReleaseInfoNearElement($, nearbyElement);
    const quality = releaseInfo.quality || extractReleaseFormatFromFilename(filename) || detectQuality(videoUrl, `${text} ${filename}`);
    const encoder = releaseInfo.encoder;
    const subtitleStatus = releaseInfo.subtitleStatus ||
      detectPersianSubtitleStatus(filename) ||
      detectPersianSubtitleStatus(text);
    const dubbedLabel = isDubbed(`${text} ${filename} ${videoUrl}`) ? ' • دوبله' : '';
    const streamName = buildStreamName(quality, dubbedLabel, subtitleStatus);
    const encoderTitle = encoder ? ` • encoder: ${encoder}` : '';
    const subtitleTitle = formatSubtitleLabel(subtitleStatus);
    const subtitleTitlePart = subtitleTitle ? ` • ${subtitleTitle}` : '';

    streams.push({
      name: streamName,
      title: `S${targetSeason}E${targetEpisode} - ${quality}${encoderTitle}${subtitleTitlePart}`,
      url: videoUrl
    });
    debugLog('PARSER', `Added filename-matched stream: ${streamName}`, {
      quality,
      encoder,
      url: sanitizeUrlForLog(videoUrl)
    });
  });

  debugLog('PARSER', `filename-based extraction complete: ${streams.length} stream(s)`);
  return streams;
}

/**
 * Extract ALL series episodes across ALL seasons from the new f2my `fdl-*`
 * embedded JSON blob (<script type="application/json"> containing `base` and `seasons`).
 *
 * Schema:
 *   {
 *     base: { "4": "https://cdn.example/yA3f/", ... },
 *     seasons: [
 *       {
 *         types: {
 *           dub:  [{ q: "1080p", spec: "WEB-DL x264", eps: [[epStart, epEnd, label, sizeMB, durMin, serverKey, path, id], ...] }],
 *           sub:  [...],
 *           none: [...]
 *         }
 *       }
 *     ]
 *   }
 */
function extractSeriesStreamsFromFdlJson($) {
  if (!$ || typeof $ !== 'function') return {};

  let payload = null;
  $('script[type="application/json"]').each((_, el) => {
    if (payload) return;
    const raw = ($(el).html() || '').trim();
    if (!raw || !raw.includes('"seasons"') || !raw.includes('"base"')) return;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.base === 'object' && Array.isArray(parsed.seasons)) {
        payload = parsed;
      }
    } catch (_) {}
  });

  if (!payload) return {};

  // Map season array index -> real season number using .fdl-season buttons when available
  const seasonLabelsByIdx = new Map();
  $('.fdl-season').each((i, el) => {
    const idxAttr = $(el).attr('data-season');
    const idx = idxAttr !== undefined ? parseInt(idxAttr, 10) : i;
    if (Number.isInteger(idx)) {
      seasonLabelsByIdx.set(idx, $(el).text().trim());
    }
  });

  const episodes = {};
  const seenByEpisode = new Map();

  const addStream = (seasonNum, epNum, stream) => {
    if (!Number.isInteger(seasonNum) || !Number.isInteger(epNum) || epNum <= 0) return;
    if (!stream || !stream.url || !stream.url.startsWith('http')) return;
    const key = `${seasonNum}:${epNum}`;
    let seen = seenByEpisode.get(key);
    if (!seen) {
      seen = new Set();
      seenByEpisode.set(key, seen);
    }
    if (seen.has(stream.url)) return;
    seen.add(stream.url);
    if (!episodes[key]) episodes[key] = [];
    episodes[key].push(stream);
  };

  payload.seasons.forEach((seasonObj, seasonIdx) => {
    if (!seasonObj || typeof seasonObj.types !== 'object') return;
    const label = seasonLabelsByIdx.get(seasonIdx) || '';
    // Skip "قسمت‌های ویژه" / specials section that has no numeric season number
    if (label && /ویژه|special/i.test(label)) return;
    const seasonNum = label
      ? extractSeasonNumber(label, seasonIdx + 1)
      : seasonIdx + 1;
    if (!Number.isInteger(seasonNum) || seasonNum <= 0) return;

    const typeOrder = ['dub', 'sub', 'none', ...Object.keys(seasonObj.types).filter(k => k !== 'dub' && k !== 'sub' && k !== 'none')];
    for (const typeKey of typeOrder) {
      const groups = seasonObj.types[typeKey];
      if (!Array.isArray(groups)) continue;

      const isDub = typeKey === 'dub';
      const subtitleStatus = typeKey === 'sub' ? 'persian' : (typeKey === 'none' ? 'none' : null);

      for (const group of groups) {
        if (!group || !Array.isArray(group.eps)) continue;
        const qLabel = String(group.q || '').trim();
        const specLabel = String(group.spec || '').trim();
        const qualityDisplay = [qLabel, specLabel.split(/\s+/).slice(0, 2).join(' ')].filter(Boolean).join(' ').trim() || qLabel || 'Unknown';
        const fullSpec = [qLabel, specLabel].filter(Boolean).join(' ').trim() || qualityDisplay;

        for (const epTuple of group.eps) {
          if (!Array.isArray(epTuple) || epTuple.length < 7) continue;
          const epStart = parseInt(epTuple[0], 10);
          const epEnd = parseInt(epTuple[1], 10) || epStart;
          const sizeMb = epTuple[3];
          const serverKey = String(epTuple[5]);
          const relPath = String(epTuple[6] || '').trim();

          if (!Number.isInteger(epStart) || epStart <= 0 || !relPath) continue;
          const baseUrl = payload.base[serverKey];
          if (!baseUrl) continue;

          let videoUrl = '';
          try {
            videoUrl = new URL(relPath, baseUrl).toString();
          } catch (_) {
            videoUrl = `${String(baseUrl).replace(/\/$/, '')}/${relPath.replace(/^\//, '')}`;
          }
          if (!videoUrl.startsWith('http')) continue;

          const effectiveDub = isDub || isDubbed(`${relPath} ${videoUrl}`);
          const dubbedLabel = effectiveDub ? ' • 🎙️ دوبله' : '';
          const streamName = buildStreamName(qualityDisplay, dubbedLabel, subtitleStatus);
          const fileSize = formatFileSizeFromMB(sizeMb);
          const metaLine = buildStreamMetaLine({
            fileSize,
            isDub: effectiveDub,
            subtitleStatus: effectiveDub ? null : subtitleStatus
          });

          const lastEp = Math.min(Math.max(epStart, epEnd), epStart + 20);
          for (let epNum = epStart; epNum <= lastEp; epNum += 1) {
            const titleLines = [`S${seasonNum}E${epNum} - ${fullSpec}`];
            if (metaLine) titleLines.push(metaLine);
            addStream(seasonNum, epNum, {
              name: streamName,
              title: titleLines.join('\n'),
              url: videoUrl
            });
          }
        }
      }
    }
  });

  if (Object.keys(episodes).length > 0) {
    debugLog('PARSER', `fdl JSON series extraction complete: ${Object.keys(episodes).length} episode(s)`);
  }
  return episodes;
}

/**
 * Extract ALL episodes across ALL seasons from a series page in a single DOM pass.
 * Returns a plain map keyed by `"${season}:${episode}"` -> stream[].
 *
 * Used to populate the single-key series cache so requesting S2E1 automatically
 * caches every other episode of the series with zero extra origin fetches or
 * HTML re-parses.
 */
function extractAllSeriesStreams($) {
  if (!$ || typeof $ !== 'function') {
    debugLog('PARSER', `extractAllSeriesStreams called with invalid $`, { type: typeof $ });
    return {};
  }

  // Strategy 0: New f2my `fdl-*` embedded JSON data (used on current series pages)
  const fdlEpisodes = extractSeriesStreamsFromFdlJson($);
  if (Object.keys(fdlEpisodes).length > 0) {
    return fdlEpisodes;
  }

  const episodes = {};
  const seenByEpisode = new Map();

  const addStream = (seasonNum, epNum, stream) => {
    if (!Number.isInteger(seasonNum) || !Number.isInteger(epNum)) return;
    if (!stream || !stream.url || typeof stream.url !== 'string' || !stream.url.startsWith('http')) return;
    const key = `${seasonNum}:${epNum}`;
    let seen = seenByEpisode.get(key);
    if (!seen) {
      seen = new Set();
      seenByEpisode.set(key, seen);
    }
    if (seen.has(stream.url)) return;
    seen.add(stream.url);
    if (!episodes[key]) episodes[key] = [];
    episodes[key].push(stream);
  };

  // Strategy 1: Primary .download-season / .series-downloaditems structure
  $('.download-season').each((seasonIdx, seasonEl) => {
    const $seasonEl = $(seasonEl);
    const button = $seasonEl.find('button[data-bs-toggle="collapse"]').first();
    const buttonText = button.text();
    const seasonNum = extractSeasonNumber(buttonText, seasonIdx + 1);
    if (!Number.isInteger(seasonNum)) return;

    $seasonEl.find('.series-downloaditems .d-flex').each((epIdx, epEl) => {
      const $epEl = $(epEl);
      const epLink = $epEl.find('a.btn-block.btn-default').first();
      const epText = epLink.text().trim();
      const normalizedEpText = toEnglishDigits(epText);
      let epNum = epIdx + 1;

      const persianEpMatch = normalizedEpText.match(/(?:قسمت)[\s:]*0*(\d+)/i);
      if (persianEpMatch) {
        epNum = parseInt(persianEpMatch[1], 10);
      } else {
        const englishEpMatch = normalizedEpText.match(/(?:episode|ep)[\s:]*0*(\d+)/i);
        if (englishEpMatch) {
          epNum = parseInt(englishEpMatch[1], 10);
        } else {
          const href = epLink.attr('href') || '';
          const filenameMatch = toEnglishDigits(href).match(/(?:[._-]S\d+E|E|episode=)0*(\d+)/i);
          if (filenameMatch) {
            epNum = parseInt(filenameMatch[1], 10);
          }
        }
      }

      let videoUrl = null;
      const onclickBtn = $epEl.find('a[onclick]').first();
      if (onclickBtn.length > 0) {
        const onclick = onclickBtn.attr('onclick');
        if (onclick) {
          const urlMatch = onclick.match(/handleDownloadClick\(['"]([^'"]+)['"]/);
          if (urlMatch) videoUrl = urlMatch[1];
        }
      }
      if (!videoUrl) {
        const href = epLink.attr('href');
        if (href && (href.includes('.mkv') || href.includes('.mp4') || href.includes('http'))) {
          videoUrl = href;
        }
      }
      if (!videoUrl) {
        $epEl.find('a[onclick]').each((_, aEl) => {
          const onclick = $(aEl).attr('onclick');
          if (onclick && !videoUrl) {
            const urlMatch = onclick.match(/handleDownloadClick\(['"]([^'"]+)['"]/);
            if (urlMatch) videoUrl = urlMatch[1];
          }
        });
      }

      if (!videoUrl) return;
      if (!videoUrl.startsWith('http')) {
        videoUrl = resolveUrl(videoUrl, BASE_URL);
      }
      const releaseInfo = extractReleaseInfoNearElement($, epEl);
      const fallbackContext = `${buttonText} ${$epEl.text()} ${videoUrl}`;
      const quality = releaseInfo.quality || detectQuality(videoUrl, fallbackContext);
      const encoder = releaseInfo.encoder;
      const subtitleStatus = releaseInfo.subtitleStatus;
      const dubbedLabel = isDubbed(`${$epEl.text()} ${videoUrl}`) ? ' • دوبله' : '';
      const streamName = buildStreamName(quality, dubbedLabel, subtitleStatus);
      const encoderTitle = encoder ? ` • encoder: ${encoder}` : '';
      const subtitleTitle = formatSubtitleLabel(subtitleStatus);
      const subtitleTitlePart = subtitleTitle ? ` • ${subtitleTitle}` : '';

      addStream(seasonNum, epNum, {
        name: streamName,
        title: `S${seasonNum}E${epNum} - ${quality}${encoderTitle}${subtitleTitlePart}`,
        url: videoUrl
      });
    });
  });

  // Strategy 2: Theme-independent filename-based extraction (SxxEyy / NxNN)
  if (Object.keys(episodes).length === 0) {
    const mediaExtensions = /\.(mkv|mp4|m3u8|avi|mov|webm)(?:$|[?#])/i;

    $('a[href], a[onclick]').each((_, el) => {
      const $link = $(el);
      const href = ($link.attr('href') || '').trim();
      const onclick = ($link.attr('onclick') || '').trim();
      const text = $link.text().trim();

      let videoUrl = href;
      const onclickMatch = onclick.match(/handleDownloadClick\(['"]([^'"]+)['"]/i);
      if (onclickMatch) videoUrl = onclickMatch[1];

      if (!videoUrl || videoUrl === '#') return;
      if (!mediaExtensions.test(videoUrl)) return;

      let filename = '';
      try {
        filename = decodeUrlPart(new URL(videoUrl, BASE_URL).pathname.split('/').pop() || '');
      } catch (_) {
        filename = decodeUrlPart(videoUrl.split('/').pop().split('?')[0]);
      }

      const se = extractSeasonEpisodeFromFilename(filename);
      if (!se) return;

      if (!videoUrl.startsWith('http')) videoUrl = resolveUrl(videoUrl, BASE_URL);
      if (!videoUrl || !videoUrl.startsWith('http')) return;

      const nearbyElement = $link.closest('li, .d-flex, .download-item, .download-list, .download-box, .dl-box')[0] || el;
      const releaseInfo = extractReleaseInfoNearElement($, nearbyElement);
      const quality = releaseInfo.quality || extractReleaseFormatFromFilename(filename) || detectQuality(videoUrl, `${text} ${filename}`);
      const encoder = releaseInfo.encoder;
      const subtitleStatus = releaseInfo.subtitleStatus ||
        detectPersianSubtitleStatus(filename) ||
        detectPersianSubtitleStatus(text);
      const dubbedLabel = isDubbed(`${text} ${filename} ${videoUrl}`) ? ' • دوبله' : '';
      const streamName = buildStreamName(quality, dubbedLabel, subtitleStatus);
      const encoderTitle = encoder ? ` • encoder: ${encoder}` : '';
      const subtitleTitle = formatSubtitleLabel(subtitleStatus);
      const subtitleTitlePart = subtitleTitle ? ` • ${subtitleTitle}` : '';

      addStream(se.season, se.episode, {
        name: streamName,
        title: `S${se.season}E${se.episode} - ${quality}${encoderTitle}${subtitleTitlePart}`,
        url: videoUrl
      });
    });
  }

  debugLog('PARSER', `all-series extraction complete: ${Object.keys(episodes).length} episode(s)`);
  return episodes;
}

/**
 * Extract streams from series page for specific season/episode
 */
async function extractSeriesStreams($, targetSeason, targetEpisode) {
  if (!$ || typeof $ !== 'function') {
    debugLog('PARSER', `extractSeriesStreams called with invalid $`, { type: typeof $ });
    return [];
  }
  const streams = [];
  const targetEpNum = parseInt(targetEpisode, 10);

  const fdlEpisodes = extractSeriesStreamsFromFdlJson($);
  const fdlKey = `${parseInt(targetSeason, 10)}:${targetEpNum}`;
  if (Object.keys(fdlEpisodes).length > 0) {
    const matched = fdlEpisodes[fdlKey] || [];
    debugLog('PARSER', `series fdl JSON extraction for S${targetSeason}E${targetEpisode}: ${matched.length} streams`);
    return matched;
  }

  const downloadSeasonCount = $('.download-season').length;
  const dflexCount = $('.series-downloaditems .d-flex').length;
  debugLog('PARSER', `series download-season-count=${downloadSeasonCount} d-flex-count=${dflexCount}`);

  $('.download-season').each((seasonIdx, seasonEl) => {
    const $seasonEl = $(seasonEl);
    const button = $seasonEl.find('button[data-bs-toggle="collapse"]').first();
    const buttonText = button.text();

    // Determine season number from Persian ordinals or digits
    const seasonNum = extractSeasonNumber(buttonText, seasonIdx + 1);

    if (parseInt(targetSeason, 10) !== seasonNum) return;

    debugLog('PARSER', `Found matching season container (Season ${seasonNum})`);

    const episodeItems = $seasonEl.find('.series-downloaditems .d-flex');

    episodeItems.each((epIdx, epEl) => {
      const $epEl = $(epEl);
      const epLink = $epEl.find('a.btn-block.btn-default').first();
      const epText = epLink.text().trim();
      const normalizedEpText = toEnglishDigits(epText);
      let epNum = epIdx + 1;

      const persianEpMatch = normalizedEpText.match(/(?:قسمت)[\s:]*0*(\d+)/i);
      if (persianEpMatch) {
        epNum = parseInt(persianEpMatch[1], 10);
      } else {
        const englishEpMatch = normalizedEpText.match(/(?:episode|ep)[\s:]*0*(\d+)/i);
        if (englishEpMatch) {
          epNum = parseInt(englishEpMatch[1], 10);
        } else {
          const href = epLink.attr('href') || '';
          const filenameMatch = toEnglishDigits(href).match(/(?:[._-]S\d+E|E|episode=)0*(\d+)/i);
          if (filenameMatch) {
            epNum = parseInt(filenameMatch[1], 10);
          }
        }
      }

      if (epNum !== targetEpNum) return;

      debugLog('PARSER', `Found matching episode ${epNum}`);

      let videoUrl = null;

      // Strategy 1: onclick handler
      const onclickBtn = $epEl.find('a[onclick]').first();
      if (onclickBtn.length > 0) {
        const onclick = onclickBtn.attr('onclick');
        if (onclick) {
          const urlMatch = onclick.match(/handleDownloadClick\(['"]([^'"]+)['"]/);
          if (urlMatch) videoUrl = urlMatch[1];
        }
      }

      // Strategy 2: Direct href
      if (!videoUrl) {
        const href = epLink.attr('href');
        if (href && (href.includes('.mkv') || href.includes('.mp4') || href.includes('http'))) {
          videoUrl = href;
        }
      }

      // Strategy 3: Check sibling elements
      if (!videoUrl) {
        $epEl.find('a[onclick]').each((_, aEl) => {
          const onclick = $(aEl).attr('onclick');
          if (onclick && !videoUrl) {
            const urlMatch = onclick.match(/handleDownloadClick\(['"]([^'"]+)['"]/);
            if (urlMatch) videoUrl = urlMatch[1];
          }
        });
      }

      if (videoUrl) {
        // Ensure absolute URL
        if (!videoUrl.startsWith('http')) {
          videoUrl = resolveUrl(videoUrl, BASE_URL);
        }
        const releaseInfo = extractReleaseInfoNearElement($, epEl);
        const fallbackContext = `${buttonText} ${$epEl.text()} ${videoUrl}`;
        const quality = releaseInfo.quality || detectQuality(videoUrl, fallbackContext);
        const encoder = releaseInfo.encoder;
        const subtitleStatus = releaseInfo.subtitleStatus;
        // Check if the content is dubbed based on episode text and video URL
        const dubbedLabel = isDubbed(`${$epEl.text()} ${videoUrl}`) ? ' • دوبله' : '';
        const streamName = buildStreamName(quality, dubbedLabel, subtitleStatus);
        const encoderTitle = encoder ? ` • encoder: ${encoder}` : '';
        const subtitleTitle = formatSubtitleLabel(subtitleStatus);
        const subtitleTitlePart = subtitleTitle ? ` • ${subtitleTitle}` : '';

        verboseLog('PARSER', `candidate quality=${quality} encoder=${encoder} dubbed=${!!dubbedLabel} url=${sanitizeUrlForLog(videoUrl)}`);

        streams.push({
          name: streamName,
          title: `S${targetSeason}E${targetEpisode} - ${quality}${encoderTitle}${subtitleTitlePart}`,
          url: videoUrl
        });
        debugLog('PARSER', `Added stream: ${streamName}`);
      }
    });
  });

  if (streams.length === 0) {
    debugLog('PARSER', `no streams from main selector, trying filename-based fallback`);
    streams.push(...extractSeriesStreamsByFilename($, targetSeason, targetEpisode));
  }

  if (streams.length === 0) {
    debugLog('PARSER', `no streams from filename fallback, trying legacy fallback`);
    const legacyStreams = await extractLegacySeriesStreams($, targetSeason, targetEpisode);
    streams.push(...legacyStreams);
  }

  debugLog('PARSER', `series extraction complete: ${streams.length} streams`);
  return streams;
}

/**
 * Extract streams from movie page
 */
function extractMovieStreams($) {
  if (!$ || typeof $ !== 'function') {
    debugLog('PARSER', `extractMovieStreams called with invalid $`, { type: typeof $ });
    return [];
  }

  const streams = [];
  const seenUrls = new Set();
  const mediaExtensions = /\.(mkv|mp4|m3u8|avi|mov|webm)(?:$|[?#])/i;

  debugLog('PARSER', `Extracting movie streams directly from page file links...`);

  // Movie pages can contain the same <a> inside several nested download
  // containers. Scan each link once instead of walking overlapping containers.
  $('a[href], a[onclick]').each((_, el) => {
    const $link = $(el);
    const href = ($link.attr('href') || '').trim();
    const onclick = ($link.attr('onclick') || '').trim();
    const text = $link.text().trim();

    let videoUrl = href;
    const onclickMatch = onclick.match(/handleDownloadClick\(['"]([^'"]+)['"]/i);
    if (onclickMatch) videoUrl = onclickMatch[1];

    if (!videoUrl || videoUrl === '#') return;
    if (!mediaExtensions.test(videoUrl)) return;

    if (!videoUrl.startsWith('http')) videoUrl = resolveUrl(videoUrl, BASE_URL);
    if (!videoUrl || !videoUrl.startsWith('http')) return;

    // Only exact URL duplicates are removed. Different files, even when
    // they have the same quality, are always kept.
    if (seenUrls.has(videoUrl)) return;
    seenUrls.add(videoUrl);

    let filename = '';
    try {
      const parsed = new URL(videoUrl);
      filename = decodeUrlPart(parsed.pathname.split('/').pop() || '');
    } catch (_) {
      filename = decodeUrlPart(videoUrl.split('/').pop().split('?')[0]);
    }

    if (!filename) filename = text || 'Video file';

    const extensionMatch = filename.match(/\.(mkv|mp4|m3u8|avi|mov|webm)$/i);
    const extension = extensionMatch ? extensionMatch[1].toLowerCase() : '';
    const filenameWithoutExtension = filename.replace(/\.[^.]+$/, '').trim();

    // Metadata is presentation-only. It is never used for deduplication.
    const fdlRow = $link.closest('.fdl-row');
    const isFdlLayout = fdlRow.length > 0;
    const fdlTabInfo = isFdlLayout ? detectFdlTabInfo($, $link[0]) : null;

    let quality = null;
    let encoder = null;
    let subtitleStatus = null;
    let fileSize = null;
    let isItemDub = isDubbed(`${filename} ${text} ${videoUrl}`);

    if (isFdlLayout) {
      const fdlSpecText = fdlRow.find('.fdl-spec').first().text().replace(/·/g, ' ').replace(/\s+/g, ' ').trim();
      const fdlSubText = fdlRow.find('.fdl-sub').first().text().replace(/\s+/g, ' ').trim();
      const fdlSizeText = fdlRow.find('.fdl-size').first().text().replace(/\s+/g, ' ').trim();

      fileSize = normalizeFileSizeText(fdlSizeText);
      encoder = extractEncoderFromFdlSub(fdlSubText);
      const qFromFilename = extractReleaseFormatFromFilename(filename) || detectQuality(videoUrl, `${filename} ${fdlSpecText}`);
      quality = qFromFilename || fdlSpecText || 'Unknown';

      if (fdlTabInfo) {
        if (fdlTabInfo.isDub) isItemDub = true;
        subtitleStatus = fdlTabInfo.subtitleStatus;
      } else {
        subtitleStatus = detectPersianSubtitleStatus(`${fdlSubText} ${filename} ${text}`);
      }
      if (!isItemDub && isDubbed(fdlSubText)) {
        isItemDub = true;
      }
    } else {
      const nearbyElement = $link.closest('li, .d-flex, .download-item, .download-list, .download-box, .dl-box')[0] || el;
      const releaseInfo = extractReleaseInfoNearElement($, nearbyElement);
      const fallbackContext = `${filename} ${text} ${videoUrl}`;
      quality = releaseInfo.quality || extractReleaseFormatFromFilename(filename) || detectQuality(videoUrl, fallbackContext);
      encoder = releaseInfo.encoder;
      subtitleStatus = releaseInfo.subtitleStatus ||
        detectPersianSubtitleStatus(filename) ||
        detectPersianSubtitleStatus(text);
      const nearbyText = $(nearbyElement).text();
      fileSize = normalizeFileSizeText(extractLabeledValue(nearbyText, ['حجم', 'میانگین حجم', 'Size']));
    }

    const dubbedLabel = isItemDub ? ' • 🎙️ دوبله' : '';
    const streamName = buildStreamName(quality, dubbedLabel, subtitleStatus);
    const encoderTitle = encoder ? ` • encoder: ${encoder}` : '';
    const metaLine = buildStreamMetaLine({
      fileSize,
      isDub: isItemDub,
      subtitleStatus: isItemDub ? null : subtitleStatus
    });
    const titleHeader = `${filenameWithoutExtension || filename}${extension ? `.${extension}` : ''}${encoderTitle}`;

    streams.push({
      name: streamName,
      title: metaLine ? `${titleHeader}\n${metaLine}` : titleHeader,
      url: videoUrl
    });

    debugLog('PARSER', `Added movie file: ${filename}`, {
      extension,
      quality,
      encoder,
      fileSize,
      isDub: isItemDub,
      subtitleStatus,
      url: sanitizeUrlForLog(videoUrl)
    });
  });

  debugLog('PARSER', `movie extraction complete: ${streams.length} file(s)`);
  return streams;
}

function isFreshContent(type, year, season = null) {
  const currentYear = new Date().getFullYear();

  if (type === 'series') {
    // 1. Ongoing series format (e.g. "2024-", "2025-", "2026-")
    if (typeof year === 'string' && year.includes('-')) {
      const parts = year.split('-');
      if (!parts[1] || !parts[1].trim()) return true; // Ongoing
      const endYear = parseInt(parts[1], 10);
      if (endYear && endYear >= currentYear - 1) return true;
      if (endYear && endYear < currentYear - 1) return false;
    }

    const seriesYear = parseInt(year, 10);
    if (seriesYear) {
      if (seriesYear >= currentYear - 1) return true;
      if (seriesYear < currentYear - 2) return false;
    }

    return true;
  }

  // For movies:
  const movieYear = parseInt(year, 10);
  if (movieYear && movieYear >= currentYear - 1) return true;
  return false;
}

function computeStreamCachePolicy(type, year, reason = 'ok') {
  if (reason === 'error') {
    return {
      ttl: STREAM_CACHE_TTL_ERROR,
      cacheMaxAge: Math.floor(STREAM_CACHE_TTL_ERROR / 1000), // 90s
      staleRevalidate: 180
    };
  }

  if (reason === 'empty') {
    if (isFreshContent(type, year)) {
      return {
        ttl: STREAM_CACHE_TTL_EMPTY_FRESH,
        cacheMaxAge: Math.floor(STREAM_CACHE_TTL_EMPTY_FRESH / 1000), // 5m
        staleRevalidate: 600
      };
    }
    return {
      ttl: STREAM_CACHE_TTL_EMPTY_OLD,
      cacheMaxAge: Math.floor(STREAM_CACHE_TTL_EMPTY_OLD / 1000), // 12h
      staleRevalidate: 86400
    };
  }

  // reason === 'ok'
  if (isFreshContent(type, year)) {
    return {
      ttl: STREAM_CACHE_TTL_FRESH,
      cacheMaxAge: Math.floor(STREAM_CACHE_TTL_FRESH / 1000), // 6h
      staleRevalidate: 86400 * 2
    };
  }

  if (type === 'movie') {
    return {
      ttl: STREAM_CACHE_TTL_MOVIE_OLD,
      cacheMaxAge: Math.floor(STREAM_CACHE_TTL_MOVIE_OLD / 1000), // 3d
      staleRevalidate: 86400 * 7
    };
  }

  return {
    ttl: STREAM_CACHE_TTL_DEFAULT,
    cacheMaxAge: Math.floor(STREAM_CACHE_TTL_DEFAULT / 1000), // 24h
    staleRevalidate: 86400 * 2
  };
}

function setStreamCacheEntry(key, entry) {
  if (streamCache.size >= MAX_STREAM_CACHE_SIZE) {
    const oldestKey = streamCache.keys().next().value;
    streamCache.delete(oldestKey);
  }
  streamCache.set(key, entry);
}

function setSeriesEpisodesCacheEntry(key, entry) {
  if (seriesEpisodesCache.size >= MAX_SERIES_EPISODES_CACHE_SIZE) {
    const oldestKey = seriesEpisodesCache.keys().next().value;
    seriesEpisodesCache.delete(oldestKey);
  }
  seriesEpisodesCache.set(key, entry);
}

function deduplicateValidStreams(streams) {
  if (!Array.isArray(streams)) return [];
  const seenUrls = new Set();
  return streams.filter(s => {
    if (!s || !s.url || typeof s.url !== 'string' || !s.url.startsWith('http')) {
      return false;
    }
    if (seenUrls.has(s.url)) {
      return false;
    }
    seenUrls.add(s.url);
    return true;
  });
}

function decorateStreams(validStreams, trailerStream = null) {
  if (validStreams.length > 0) {
    const donationStream = {
      name: '💖 Persian Streams',
      title: '⚡ جهت نگهداری و بهبود پروژه لطفا دونیت کنید\n🔗 کلیک کنید',
      externalUrl: 'https://donofa.com/alirostami'
    };
    return trailerStream
      ? [donationStream, trailerStream, ...validStreams]
      : [donationStream, ...validStreams];
  }
  return trailerStream ? [trailerStream] : [];
}

/**
 * Build a response for a specific series episode from a cached series map entry.
 */
function resolveEpisodeFromSeriesEntry(seriesEntry, season, episode, now = Date.now()) {
  if (!seriesEntry || !seriesEntry.episodes) return null;
  const epKey = `${season}:${episode}`;
  const epStreams = deduplicateValidStreams(seriesEntry.episodes[epKey] || []);
  const remainingSeconds = Math.max(1, Math.floor((seriesEntry.ttl - (now - seriesEntry.timestamp)) / 1000));

  if (epStreams.length > 0) {
    const decorated = decorateStreams(epStreams);
    return {
      streams: decorated,
      cacheMaxAge: remainingSeconds,
      staleRevalidate: seriesEntry.staleRevalidate || 86400 * 2,
      fromSeriesCache: true,
      cacheReason: 'ok'
    };
  }

  // If the series page had direct links but this episode is missing, it hasn't been uploaded yet.
  if (seriesEntry.hasDirectLinks) {
    const emptyPolicy = computeStreamCachePolicy('series', seriesEntry.year, 'empty');
    return {
      streams: [],
      cacheMaxAge: emptyPolicy.cacheMaxAge,
      staleRevalidate: emptyPolicy.staleRevalidate,
      fromSeriesCache: true,
      cacheReason: 'empty'
    };
  }

  return null;
}

/**
 * Main stream handler with multi-level caching:
 * 1. Exact episode/movie streamCache
 * 2. Single-key seriesEpisodesCache (all seasons & episodes parsed in one pass)
 * 3. In-flight request coalescing (prevents thundering herd on trending titles)
 * 4. Differentiated negative caching (5m fresh empty, 12h old empty, 90s transient error)
 */
async function getStreamsWithCache(type, imdbId, season = null, episode = null) {
  const streamCacheKey = `${type}:${imdbId}:${season ?? 0}:${episode ?? 0}`;
  const now = Date.now();
  const cached = streamCache.get(streamCacheKey);

  if (cached && (now - cached.timestamp < cached.ttl)) {
    const remainingSeconds = Math.max(1, Math.floor((cached.ttl - (now - cached.timestamp)) / 1000));
    debugLog('STREAM', `Cache hit for ${streamCacheKey} (remaining=${remainingSeconds}s)`);
    return {
      streams: cached.streams,
      cacheMaxAge: remainingSeconds,
      staleRevalidate: cached.staleRevalidate || 86400 * 2,
      cacheReason: cached.reason || (cached.streams && cached.streams.length > 0 ? 'ok' : 'empty')
    };
  }

  // Single-key series cache hit (zero origin requests, zero HTML parsing)
  const seriesKey = type === 'series' ? `series:${imdbId}` : null;
  if (seriesKey && season !== null && episode !== null) {
    const seriesEntry = seriesEpisodesCache.get(seriesKey);
    if (seriesEntry && (now - seriesEntry.timestamp < seriesEntry.ttl)) {
      const epResult = resolveEpisodeFromSeriesEntry(seriesEntry, season, episode, now);
      if (epResult) {
        debugLog('STREAM', `Series map cache hit for ${streamCacheKey} (remaining=${epResult.cacheMaxAge}s)`);
        const epPolicy = epResult.cacheReason === 'ok'
          ? { ttl: epResult.cacheMaxAge * 1000, staleRevalidate: epResult.staleRevalidate }
          : computeStreamCachePolicy('series', seriesEntry.year, epResult.cacheReason);
        setStreamCacheEntry(streamCacheKey, {
          timestamp: now,
          ttl: epPolicy.ttl,
          staleRevalidate: epPolicy.staleRevalidate,
          reason: epResult.cacheReason,
          streams: epResult.streams
        });
        return epResult;
      }
    }
  }

  // In-flight request deduplication (single-flight)
  const flightKey = seriesKey || `movie:${imdbId}`;
  if (inFlightRequests.has(flightKey)) {
    debugLog('STREAM', `Joining in-flight request for ${flightKey} (requested ${streamCacheKey})`);
    try {
      await inFlightRequests.get(flightKey);
      // Re-check caches populated by the leader request
      const afterFlightEp = streamCache.get(streamCacheKey);
      if (afterFlightEp && (Date.now() - afterFlightEp.timestamp < afterFlightEp.ttl)) {
        const rem = Math.max(1, Math.floor((afterFlightEp.ttl - (Date.now() - afterFlightEp.timestamp)) / 1000));
        return {
          streams: afterFlightEp.streams,
          cacheMaxAge: rem,
          staleRevalidate: afterFlightEp.staleRevalidate || 86400 * 2,
          cacheReason: afterFlightEp.reason || (afterFlightEp.streams.length > 0 ? 'ok' : 'empty')
        };
      }
      if (seriesKey && season !== null && episode !== null) {
        const afterSeries = seriesEpisodesCache.get(seriesKey);
        if (afterSeries && (Date.now() - afterSeries.timestamp < afterSeries.ttl)) {
          const epRes = resolveEpisodeFromSeriesEntry(afterSeries, season, episode, Date.now());
          if (epRes) return epRes;
        }
      }
    } catch (_) {}
  }

  let releaseFlight;
  const flightPromise = new Promise(resolve => { releaseFlight = resolve; });
  inFlightRequests.set(flightKey, flightPromise);

  try {
    debugLog('STREAM', `Request type=${type} imdb=${imdbId} season=${season} episode=${episode}`);
    // Temporarily disabled trailer stream
    const ENABLE_TRAILER_STREAM = false;
    const trailerStream = (ENABLE_TRAILER_STREAM && imdbId && String(imdbId).startsWith('tt')) ? {
      name: '🎬 تریلر رسمی',
      title: 'مشاهده تریلر رسمی در IMDb\n⭐ Official IMDb Trailer',
      externalUrl: `https://www.imdb.com/title/${imdbId}/videogallery/`
    } : null;

    // Resolve the metadata title (and year) from Stremio's cinemeta service.
    const meta = await fetchTitleFromMeta(type, imdbId);
    const title = meta ? meta.name : null;
    const year = meta ? meta.year : null;
    if (title) verboseLog('STREAM', `meta title=${title} year=${year}`);

    let contentUrl = null;
    try {
      contentUrl = await resolveViaQuickSearch(imdbId, title, year, type);
    } catch (e) {
      debugLog('STREAM', `resolveViaQuickSearch threw`, { error: e.message });
    }

    if (!contentUrl) {
      debugLog('STREAM', `Failed to resolve content URL for ${imdbId}`);
      const emptyResult = trailerStream ? [trailerStream] : [];
      const policy = computeStreamCachePolicy(type, year, 'empty');
      setStreamCacheEntry(streamCacheKey, {
        timestamp: now,
        ttl: policy.ttl,
        staleRevalidate: policy.staleRevalidate,
        reason: 'empty',
        streams: emptyResult
      });
      return {
        streams: emptyResult,
        cacheMaxAge: policy.cacheMaxAge,
        staleRevalidate: policy.staleRevalidate,
        cacheReason: 'empty'
      };
    }

    debugLog('STREAM', `contentUrl resolved: ${sanitizeUrlForLog(contentUrl)}`);

    let $ = null;
    try {
      $ = await fetchPage(contentUrl);
    } catch (e) {
      debugLog('STREAM', `fetchPage threw`, { error: e.message });
      const emptyResult = trailerStream ? [trailerStream] : [];
      const policy = computeStreamCachePolicy(type, year, 'error');
      setStreamCacheEntry(streamCacheKey, {
        timestamp: now,
        ttl: policy.ttl,
        staleRevalidate: policy.staleRevalidate,
        reason: 'error',
        streams: emptyResult
      });
      return {
        streams: emptyResult,
        cacheMaxAge: policy.cacheMaxAge,
        staleRevalidate: policy.staleRevalidate,
        cacheReason: 'error'
      };
    }

    if (!$) {
      debugLog('STREAM', `Failed to fetch content page: ${sanitizeUrlForLog(contentUrl)}`);
      const emptyResult = trailerStream ? [trailerStream] : [];
      const policy = computeStreamCachePolicy(type, year, 'error');
      setStreamCacheEntry(streamCacheKey, {
        timestamp: now,
        ttl: policy.ttl,
        staleRevalidate: policy.staleRevalidate,
        reason: 'error',
        streams: emptyResult
      });
      return {
        streams: emptyResult,
        cacheMaxAge: policy.cacheMaxAge,
        staleRevalidate: policy.staleRevalidate,
        cacheReason: 'error'
      };
    }

    // Cache the 4-site ratings from this already-fetched page (zero extra requests)
    try {
      const pageRatings = extractSiteRatings($);
      if (pageRatings) setSiteRatingsCache(imdbId, pageRatings);
    } catch (_) {}

    let streams = [];
    let seriesMapPayload = null;
    try {
      if (type === 'series' && season !== null && episode !== null) {
        debugLog('STREAM', `Extracting all series episodes for ${imdbId} (requested S${season}E${episode})`);
        const allEpisodes = extractAllSeriesStreams($);
        const episodeKeys = Object.keys(allEpisodes);
        const hasDirectLinks = episodeKeys.length > 0;

        if (hasDirectLinks) {
          const okPolicy = computeStreamCachePolicy('series', year, 'ok');
          const seriesEntry = {
            timestamp: now,
            ttl: okPolicy.ttl,
            staleRevalidate: okPolicy.staleRevalidate,
            year,
            hasDirectLinks: true,
            episodes: allEpisodes
          };
          setSeriesEpisodesCacheEntry(seriesKey, seriesEntry);
          seriesMapPayload = seriesEntry;
          streams = allEpisodes[`${season}:${episode}`] || [];
        } else {
          // No direct links on the page: fall back to legacy season directory fetch
          streams = await extractSeriesStreams($, season, episode);
        }
      } else if (type === 'movie') {
        streams = extractMovieStreams($);
      } else {
        debugLog('STREAM', `Unknown type or missing season/episode`, { type, season, episode });
      }
    } catch (e) {
      debugLog('STREAM', `parser threw`, { error: e.message, stack: e.stack && e.stack.slice(0, 800) });
      const emptyResult = trailerStream ? [trailerStream] : [];
      const policy = computeStreamCachePolicy(type, year, 'error');
      setStreamCacheEntry(streamCacheKey, {
        timestamp: now,
        ttl: policy.ttl,
        staleRevalidate: policy.staleRevalidate,
        reason: 'error',
        streams: emptyResult
      });
      return {
        streams: emptyResult,
        cacheMaxAge: policy.cacheMaxAge,
        staleRevalidate: policy.staleRevalidate,
        cacheReason: 'error'
      };
    }

    debugLog('STREAM', `Found ${streams.length} stream(s) for ${imdbId}`);

    const validStreams = deduplicateValidStreams(streams);
    if (validStreams.length !== streams.length) {
      debugLog('STREAM', `filtered duplicate/invalid streams`, {
        original: streams.length,
        valid_unique: validStreams.length
      });
    }

    const finalStreams = decorateStreams(validStreams, trailerStream);
    const cacheReason = finalStreams.length === 0 ? 'empty' : 'ok';
    const policy = computeStreamCachePolicy(type, year, cacheReason);

    setStreamCacheEntry(streamCacheKey, {
      timestamp: now,
      ttl: policy.ttl,
      staleRevalidate: policy.staleRevalidate,
      reason: cacheReason,
      streams: finalStreams
    });

    return {
      streams: finalStreams,
      cacheMaxAge: policy.cacheMaxAge,
      staleRevalidate: policy.staleRevalidate,
      cacheReason,
      contentUrl,
      ...(seriesMapPayload ? { seriesMap: seriesMapPayload } : {})
    };
  } finally {
    inFlightRequests.delete(flightKey);
    if (typeof releaseFlight === 'function') releaseFlight();
  }
}

/**
 * Backward-compatible stream handler returning array of streams
 */
async function getStreams(type, imdbId, season = null, episode = null) {
  const result = await getStreamsWithCache(type, imdbId, season, episode);
  return result.streams;
}

// ---- Catalog Support --------------------------------------------------------
function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');
}

function cleanText(str) {
  return decodeHtmlEntities(String(str || '').replace(/<[^>]*>/g, '')).trim();
}

function toCatalogMeta(item, expectedType) {
  if (!item || item._kind === 'term') return null;

  const imdbId = item.imdb_id || item.imdb;
  if (!imdbId || !String(imdbId).startsWith('tt')) return null;

  const isSeries = item.type === 'series' || String(item.url || '').startsWith('/series/');
  const itemType = isSeries ? 'series' : 'movie';
  if (expectedType && expectedType !== itemType) return null;

  const rawTitle = item.title || item.name;
  const rawTitleFa = item.title_fa || '';
  const title = cleanText(rawTitle) || cleanText(rawTitleFa);
  if (!title) return null;

  // Stremio default poster
  let poster = undefined;
  if (imdbId && String(imdbId).startsWith('tt')) {
    poster = `https://images.metahub.space/poster/medium/${imdbId}/img.jpg`;
  } else if (item.image) {
    const rawImage = String(item.image).trim();
    if (rawImage.startsWith('http://') || rawImage.startsWith('https://')) {
      poster = rawImage;
    } else {
      poster = `${BASE_URL.replace(/\/$/, '')}${rawImage.startsWith('/') ? '' : '/'}${rawImage}`;
    }
  }

  const persianTitle = cleanText(rawTitleFa);
  const rating = item.rating ? String(item.rating) : null;
  const descParts = [];
  if (persianTitle) descParts.push(persianTitle);

  const tags = [];
  if (item.is_dubbled) tags.push('🎙️ دوبله فارسی');
  if (item.is_hardsub) tags.push('📝 زیرنویس چسبیده');
  if (rating) tags.push(`⭐ امتیاز: ${rating}/10`);
  if (item.year) tags.push(`📅 سال: ${item.year}`);
  if (tags.length > 0) descParts.push(tags.join(' | '));

  // Append cached 4-site satisfaction/ratings if already scraped for this title
  const cachedRatings = getCachedSiteRatings(imdbId);
  if (cachedRatings) {
    const rParts = [];
    if (Number.isInteger(cachedRatings.satisfaction)) rParts.push(`🟢 F2M: ${cachedRatings.satisfaction}%`);
    if (Number.isInteger(cachedRatings.metacritic)) rParts.push(`Ⓜ️ Metacritic: ${cachedRatings.metacritic}%`);
    if (Number.isInteger(cachedRatings.rottenTomatoes)) rParts.push(`🍅 RT: ${cachedRatings.rottenTomatoes}%`);
    if (rParts.length > 0) descParts.push(rParts.join(' | '));
  }

  return {
    id: String(imdbId).trim(),
    type: itemType,
    name: title,
    poster,
    releaseInfo: item.year ? String(item.year) : undefined,
    description: descParts.length > 0 ? descParts.join('\n\n') : undefined,
    imdbRating: rating || undefined
  };
}

const LATEST_CATALOG_LIMIT = 1000;
const CATALOG_SEARCH_LIMIT = 100;
const CATALOG_PAGE_SIZE = 20;
const CATALOG_CACHE_TTL = 10 * 60 * 1000;
const HOMEPAGE_CATALOG_CACHE_TTL = 30 * 60 * 1000; // 30 minutes for all 9 homepage sections

let latestCatalogCache = {
  movie: [],
  series: [],
  timestamp: 0
};

// Single-key in-memory cache holding all 9 homepage catalog rows together
let homepageCatalogsCache = {
  catalogs: {},
  timestamp: 0,
  ttl: HOMEPAGE_CATALOG_CACHE_TTL
};

function normalizeSitePath(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    return new URL(rawUrl, BASE_URL).pathname.replace(/\/$/, '').toLowerCase();
  } catch (_) {
    return rawUrl.split('#')[0].split('?')[0].replace(/\/$/, '').toLowerCase();
  }
}

/**
 * Parse all homepage catalog sections (<section class="list-section splide posts-splide">)
 * and enrich each card with IMDb ID and metadata from a /quick-search lookup map.
 */
function extractHomepageCatalogs($, quickSearchByPath = new Map()) {
  if (!$ || typeof $ !== 'function') return {};
  const result = {};

  $('section.list-section.splide.posts-splide').each((_, sec) => {
    const headingText = $(sec).find('p.fsz-22.fw-900').first().text().replace(/\s+/g, ' ').trim();
    if (!headingText) return;

    const def = HOMEPAGE_CATALOG_DEFS.find(d => d.matchPrefix && headingText.startsWith(d.matchPrefix));
    if (!def) return;

    const metas = [];
    const seenIds = new Set();

    $(sec).find('article.entry').each((__, art) => {
      const $art = $(art);
      const href = $art.find('a.stretched-link').attr('href') || '';
      const pathKey = normalizeSitePath(href);
      if (!pathKey) return;

      const matchedItem = quickSearchByPath.get(pathKey);
      if (!matchedItem) return;

      const meta = toCatalogMeta(matchedItem, def.type);
      if (!meta || seenIds.has(meta.id)) return;
      seenIds.add(meta.id);

      const statusText = cleanText($art.find('p.text-muted').first().text());
      if (statusText) {
        meta.description = meta.description
          ? `${statusText}\n\n${meta.description}`
          : statusText;
      }

      metas.push(meta);
    });

    if (metas.length > 0) {
      result[def.id] = metas;
    }
  });

  return result;
}

async function fetchQuickSearchPathMap() {
  const byPath = new Map();
  const response = await client.get(`/quick-search?q=&sort=modified_at%3Adesc&limit=${LATEST_CATALOG_LIMIT}`);
  let results = response.data;
  if (!Array.isArray(results)) {
    results = (results && (results.data || results.results)) || [];
  }
  if (!Array.isArray(results)) return byPath;

  for (const item of results) {
    if (!item || item._kind === 'term' || !item.url) continue;
    const imdbId = item.imdb_id || item.imdb;
    if (!imdbId || !String(imdbId).startsWith('tt')) continue;
    const pathKey = normalizeSitePath(item.url);
    if (pathKey && !byPath.has(pathKey)) {
      byPath.set(pathKey, item);
    }
  }
  return byPath;
}

function hasNumericId(list, targetId) {
  return Array.isArray(list) && list.map(Number).includes(targetId);
}

function isSeriesQuickSearchItem(item) {
  return item.type === 'series' || String(item.url || '').startsWith('/series/');
}

function isQuickSearchItemDubbed(item) {
  return item.is_dubbled === true || item.is_dubbled === 'true' || item.is_dubbled === 1 || item.is_dubbled === '1';
}

function filterAndSortQuickSearchForCatalog(def, items) {
  const isMovieCatalog = def.type === 'movie';
  const matched = [];

  for (const item of items) {
    if (!item || item._kind === 'term') continue;
    const isSeries = isSeriesQuickSearchItem(item);
    if (isMovieCatalog && isSeries) continue;
    if (!isMovieCatalog && !isSeries) continue;

    switch (def.id) {
      case 'persian-streams-movies-updated':
      case 'persian-streams-series-updated':
        matched.push(item);
        break;
      case 'persian-streams-movies-top': {
        const yearMatch = String(def.name || '').match(/\b(20\d{2})\b/);
        const targetYear = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();
        if (Number(item.year) === targetYear) matched.push(item);
        break;
      }
      case 'persian-streams-movies-indian':
        if (hasNumericId(item.country_ids, INDIA_COUNTRY_ID)) matched.push(item);
        break;
      case 'persian-streams-series-global':
        if (
          !hasNumericId(item.country_ids, KOREA_COUNTRY_ID) &&
          !hasNumericId(item.country_ids, TURKEY_COUNTRY_ID) &&
          !hasNumericId(item.genres_ids, ANIME_GENRE_ID)
        ) {
          matched.push(item);
        }
        break;
      case 'persian-streams-series-korean':
        if (hasNumericId(item.country_ids, KOREA_COUNTRY_ID)) matched.push(item);
        break;
      case 'persian-streams-series-turkish':
        if (hasNumericId(item.country_ids, TURKEY_COUNTRY_ID)) matched.push(item);
        break;
      case 'persian-streams-anime':
        if (hasNumericId(item.genres_ids, ANIME_GENRE_ID)) matched.push(item);
        break;
      case 'persian-streams-movies-dubbed':
        if (isQuickSearchItemDubbed(item)) matched.push(item);
        break;
      default:
        break;
    }
  }

  if (def.id === 'persian-streams-movies-top') {
    matched.sort((a, b) => {
      const ratingDiff = (Number(b.rating) || 0) - (Number(a.rating) || 0);
      if (ratingDiff !== 0) return ratingDiff;
      return (Number(b.votes) || 0) - (Number(a.votes) || 0);
    });
  } else {
    matched.sort((a, b) => (Number(b.modified_at || 0) - Number(a.modified_at || 0)));
  }

  return matched;
}

function expandHomepageCatalogsWithQuickSearch(parsedCatalogs, quickSearchByPath) {
  if (!quickSearchByPath || quickSearchByPath.size === 0) return parsedCatalogs;
  const allItems = Array.from(quickSearchByPath.values());

  for (const def of HOMEPAGE_CATALOG_DEFS) {
    const baseMetas = Array.isArray(parsedCatalogs[def.id]) ? parsedCatalogs[def.id] : [];
    const seenIds = new Set(baseMetas.map(m => m && m.id).filter(Boolean));
    const merged = [...baseMetas];

    const extraItems = filterAndSortQuickSearchForCatalog(def, allItems);
    for (const item of extraItems) {
      const meta = toCatalogMeta(item, def.type);
      if (!meta || seenIds.has(meta.id)) continue;
      seenIds.add(meta.id);
      merged.push(meta);
    }

    if (merged.length > 0) {
      parsedCatalogs[def.id] = merged;
    }
  }

  return parsedCatalogs;
}

async function getHomepageCatalogs() {
  const now = Date.now();
  const isValid = (now - homepageCatalogsCache.timestamp < homepageCatalogsCache.ttl) &&
    homepageCatalogsCache.catalogs &&
    Object.keys(homepageCatalogsCache.catalogs).length > 0;

  if (isValid) {
    return homepageCatalogsCache;
  }

  const flightKey = 'home:catalogs';
  if (inFlightRequests.has(flightKey)) {
    try {
      await inFlightRequests.get(flightKey);
      if (homepageCatalogsCache.catalogs && Object.keys(homepageCatalogsCache.catalogs).length > 0) {
        return homepageCatalogsCache;
      }
    } catch (_) {}
  }

  let releaseFlight;
  inFlightRequests.set(flightKey, new Promise(resolve => { releaseFlight = resolve; }));

  try {
    const homeUrl = `${BASE_URL.replace(/\/$/, '')}/`;
    const [$, quickSearchByPath] = await Promise.all([
      fetchPage(homeUrl),
      fetchQuickSearchPathMap().catch(err => {
        debugLog('CATALOG', `quick-search lookup map failed: ${err.message}`);
        return new Map();
      })
    ]);

    if ($) {
      const parsedCatalogs = extractHomepageCatalogs($, quickSearchByPath);

      // Expand all 10 catalogs using the already-fetched quick-search map (0 extra requests),
      // keeping homepage-scraped items first in their original order and appending unique matches.
      expandHomepageCatalogsWithQuickSearch(parsedCatalogs, quickSearchByPath);

      if (Object.keys(parsedCatalogs).length > 0) {
        homepageCatalogsCache = {
          catalogs: parsedCatalogs,
          timestamp: Date.now(),
          ttl: HOMEPAGE_CATALOG_CACHE_TTL
        };
        debugLog('CATALOG', `homepage catalogs refreshed`, {
          sections: Object.keys(parsedCatalogs).length
        });
        return homepageCatalogsCache;
      }
    }

    // Return stale cache if available instead of wiping the home screen
    if (homepageCatalogsCache.catalogs && Object.keys(homepageCatalogsCache.catalogs).length > 0) {
      debugLog('CATALOG', 'serving stale homepage catalogs after refresh failure');
      return homepageCatalogsCache;
    }

    return { catalogs: {}, timestamp: now, ttl: 300000 };
  } catch (err) {
    console.error('[CATALOG] Error fetching homepage catalogs:', err.message);
    if (homepageCatalogsCache.catalogs && Object.keys(homepageCatalogsCache.catalogs).length > 0) {
      return homepageCatalogsCache;
    }
    return { catalogs: {}, timestamp: now, ttl: 300000 };
  } finally {
    inFlightRequests.delete(flightKey);
    if (typeof releaseFlight === 'function') releaseFlight();
  }
}

function setHomepageCatalogsCache(entry) {
  if (entry && entry.catalogs && typeof entry.catalogs === 'object') {
    homepageCatalogsCache = {
      catalogs: entry.catalogs,
      timestamp: entry.timestamp || Date.now(),
      ttl: entry.ttl || HOMEPAGE_CATALOG_CACHE_TTL
    };
  }
}

async function getLatestCatalog(type) {
  const isCacheValid = (Date.now() - latestCatalogCache.timestamp < CATALOG_CACHE_TTL) &&
    Array.isArray(latestCatalogCache[type]) &&
    latestCatalogCache[type].length > 0;

  if (isCacheValid) {
    return latestCatalogCache[type];
  }

  try {
    const response = await client.get(`/quick-search?q=&sort=release_date%3Adesc&limit=${LATEST_CATALOG_LIMIT}`);
    let results = response.data;
    if (!Array.isArray(results)) {
      results = (results && (results.data || results.results)) || [];
    }
    if (!Array.isArray(results)) return latestCatalogCache[type] || [];

    // Sort numerically by modified_at desc (newest posts and episode updates appear first)
    results.sort((a, b) => {
      const modB = Number(b.modified_at || 0);
      const modA = Number(a.modified_at || 0);
      if (modB !== modA) return modB - modA;
      const relB = Number(b.release_date || 0);
      const relA = Number(a.release_date || 0);
      return relB - relA;
    });

    const movieMetas = [];
    const seriesMetas = [];
    const seenMovies = new Set();
    const seenSeries = new Set();

    for (const item of results) {
      const meta = toCatalogMeta(item);
      if (!meta) continue;

      if (meta.type === 'movie' && !seenMovies.has(meta.id)) {
        seenMovies.add(meta.id);
        movieMetas.push(meta);
      } else if (meta.type === 'series' && !seenSeries.has(meta.id)) {
        seenSeries.add(meta.id);
        seriesMetas.push(meta);
      }
    }

    latestCatalogCache = {
      movie: movieMetas,
      series: seriesMetas,
      timestamp: Date.now()
    };

    return latestCatalogCache[type] || [];
  } catch (err) {
    console.error('[CATALOG] Error fetching latest catalog items:', err.message);
    return latestCatalogCache[type] || [];
  }
}

async function searchCatalog(query, type) {
  try {
    const response = await client.get(`/quick-search?q=${encodeURIComponent(query)}&limit=${CATALOG_SEARCH_LIMIT}`);
    let results = response.data;
    if (!Array.isArray(results)) {
      results = (results && (results.data || results.results)) || [];
    }
    if (!Array.isArray(results)) return [];

    // Sort search results by modified_at descending so newest updates appear first
    results.sort((a, b) => (Number(b.modified_at || 0) - Number(a.modified_at || 0)));

    const metas = [];
    const seen = new Set();
    for (const item of results) {
      const meta = toCatalogMeta(item, type);
      if (!meta || seen.has(meta.id)) continue;
      seen.add(meta.id);
      metas.push(meta);
    }
    return metas;
  } catch (err) {
    console.error(`[CATALOG] Search error for query "${query}":`, err.message);
    return [];
  }
}

builder.defineCatalogHandler(async (args) => {
  const { type, id, extra } = args;
  try {
    const skip = Number((extra && extra.skip) || 0) || 0;
    const search = extra && extra.search ? String(extra.search).trim() : null;

    if (search) {
      const metas = await searchCatalog(search, type);
      return {
        metas: metas.slice(skip, skip + CATALOG_PAGE_SIZE),
        cacheMaxAge: 600,
        staleRevalidate: 1200
      };
    }

    // Try single-key homepage catalogs cache first
    const homeData = await getHomepageCatalogs();
    let metas = (homeData && homeData.catalogs && homeData.catalogs[id]) || [];

    // Fallback for the two primary updated catalogs if homepage scraping failed
    if (metas.length === 0 && (
      id === 'persian-streams-movies-updated' ||
      id === 'persian-streams-series-updated' ||
      id === 'persian-streams-movies' ||
      id === 'persian-streams-series'
    )) {
      metas = await getLatestCatalog(type);
    }

    const remainingSeconds = homeData && homeData.ttl
      ? Math.max(60, Math.floor((homeData.ttl - (Date.now() - homeData.timestamp)) / 1000))
      : 1800;

    return {
      metas: metas.slice(skip, skip + CATALOG_PAGE_SIZE),
      cacheMaxAge: remainingSeconds,
      staleRevalidate: 3600
    };
  } catch (err) {
    console.error('[CATALOG] Error handling catalog request:', err.message);
    return { metas: [] };
  }
});

// Define meta handler
builder.defineMetaHandler(async (args) => {
  const { type, id, config } = args;
  debugLog('HANDLER', `Meta request: type=${type}, id=${id}`);
  const origin = (config && config.origin) || PUBLIC_URL;
  return getMeta(type, id, origin);
});

// Define stream handler
builder.defineStreamHandler(async (args) => {
  const { type, id } = args;
  let imdbId = id;
  let season = null;
  let episode = null;

  if (type === 'series') {
    const parts = id.split(':');
    imdbId = parts[0];
    season = parts[1] ? parseInt(parts[1], 10) : null;
    episode = parts[2] ? parseInt(parts[2], 10) : null;
    debugLog('HANDLER', `Series request: ${imdbId}, S${season}E${episode}`);
  } else {
    debugLog('HANDLER', `Movie request: ${imdbId}`);
  }

  const result = await getStreamsWithCache(type, imdbId, season, episode);
  return {
    streams: result.streams || [],
    cacheMaxAge: result.cacheMaxAge || 21600,
    staleRevalidate: result.staleRevalidate || 86400 * 2
  };
});

const addonInterface = builder.getInterface();

module.exports = {
  manifest: addonInterface.manifest || manifest,
  get: addonInterface.get.bind(addonInterface),
  getInterface: () => addonInterface,
  getStreams,
  getStreamsWithCache,
  getMeta,
  proxyImageUrl,
  setPublicUrl,
  getPublicUrl,
  setBaseUrl,
  getBaseUrl,
  fetchTitleFromMeta,
  resolveViaQuickSearch,
  fetchPage,
  fetchHtmlContent,
  isAnubisChallengePage,
  parseAnubisChallenge,
  solveAnubisFast,
  solveAnubisChallenge,
  fetchWithAnubisSolver,
  anubisCookieCache,
  extractMovieStreams,
  extractSeriesStreams,
  extractAllSeriesStreams,
  extractSeriesStreamsFromFdlJson,
  extractSeriesStreamsByFilename,
  extractSeasonEpisodeFromFilename,
  formatFileSizeFromMB,
  normalizeFileSizeText,
  computeStreamCachePolicy,
  resolveEpisodeFromSeriesEntry,
  isFreshContent,
  toCatalogMeta,
  HOMEPAGE_CATALOG_DEFS,
  HOMEPAGE_CATALOG_CACHE_TTL,
  INDIA_COUNTRY_ID,
  TURKEY_COUNTRY_ID,
  KOREA_COUNTRY_ID,
  ANIME_GENRE_ID,
  expandHomepageCatalogsWithQuickSearch,
  extractSiteRatings,
  formatRatingsLine,
  siteRatingsCache,
  setSiteRatingsCache,
  getCachedSiteRatings,
  extractHomepageCatalogs,
  getHomepageCatalogs,
  setHomepageCatalogsCache,
  getLatestCatalog,
  searchCatalog,
  extractSeasonNumber,
  cleanText,
  decodeHtmlEntities,
  fetchImdbPoster,
  streamCache,
  seriesEpisodesCache,
  contentUrlCache,
  pageHtmlCache,
  cinemetaCache,
  inFlightRequests
};
