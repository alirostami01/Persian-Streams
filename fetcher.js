/**
 * Persian Streams - Anubis-passing upstream fetcher
 *
 * FALLBACK path: addon.js now also solves the "fast" (SHA-256) Anubis
 * proof-of-work natively inside the Worker/Node runtime (see
 * fetchWithAnubisSolver in addon.js), so this fetcher is only needed
 * when the site switches to an unsupported challenge (e.g. "slow").
 *
 * Runs on a local machine / VPS (Node.js), NOT in the Cloudflare Worker.
 * It sits between addon.js and the source site:
 *
 *   Stremio -> addon (Worker/Node, BASE_URL) -> this fetcher -> f2my.top
 *
 * Why this exists: the source HTML pages are gated by the Techaro Anubis
 * proof-of-work challenge. A plain HTTP fetch returns only the challenge
 * shell ("Checking your browser" / JS + cookies + Web Worker), which
 * contains no download links. The /quick-search API is not gated.
 *
 * Strategy in fetchUpstreamHtml():
 *   1. Plain fetch with a browser User-Agent.
 *   2. If the response is the Anubis shell (or a non-200), fall back to a
 *      persistent headless Chromium page (Playwright). The real browser
 *      executes Anubis' own JavaScript challenge, receives the auth
 *      cookie in the same browser context and is redirected to the real
 *      page. We wait until the challenge is gone, then return the
 *      rendered HTML. No click or login is needed - the download links
 *      are server-rendered anchors in the resulting DOM.
 *   3. Rendered HTML is cached in memory, so the proof-of-work is not
 *      paid on every addon request.
 *
 * Usage:
 *   npm i playwright && npx playwright install chromium   (once, on this host)
 *   node fetcher.js                                        # server mode
 *   node fetcher.js --url https://www.f2my.top/series/the-gilded-age/ --season 1 --episode 1
 *
 * Server mode is then used as the addon upstream, e.g.:
 *   BASE_URL=http://localhost:8111 npm start               (Node addon)
 *   wrangler vars BASE_URL=https://<public-fetcher-url>    (Worker addon)
 *
 * Environment:
 *   PORT                 listen port (default 8111)
 *   UPSTREAM_BASE_URL    source origin (default https://www.f2my.top)
 *   FETCHER_TOKEN        if set, requests need header `x-fetcher-token: <token>`
 *   HTML_CACHE_TTL_MS    rendered-page cache TTL (default 900000 = 15m)
 *   API_CACHE_TTL_MS     /quick-search cache TTL (default 60000 = 1m)
 *   HEADLESS             set to "false" to watch the browser run
 */

const http = require('node:http');
const cheerio = require('cheerio');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_UPSTREAM = 'https://www.f2my.top';
const MEDIA_EXTENSIONS = /\.(mkv|mp4|m3u8|avi|mov|webm)(?:$|[?#])/i;

function log(scope, message, data) {
  if (data !== undefined) console.log(`[FETCHER:${scope}] ${message}`, data);
  else console.log(`[FETCHER:${scope}] ${message}`);
}

/**
 * Same markers as addon.js isAnubisChallengePage(). Kept local so the
 * fetcher stays usable without importing the whole addon (Worker) module.
 */
function isAnubisChallengeHtml(html) {
  if (!html) return false;
  const body = String(html).toLowerCase();
  return (
    body.includes('/.within.website/x/cmd/anubis') ||
    body.includes('checking your browser') ||
    body.includes('در حال بررسی مرورگر شما') ||
    body.includes("making sure you're not a bot") ||
    (body.includes('anubis') && body.includes('proof of work'))
  );
}

async function defaultPlainFetch(url) {
  const resp = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    redirect: 'follow',
  });
  const html = await resp.text();
  return {
    status: resp.status,
    html,
    contentType: resp.headers.get('content-type') || 'text/html; charset=utf-8',
    finalUrl: resp.url || url,
  };
}

/** Run tasks one at a time on the single shared browser page. */
class BrowserSession {
  constructor() {
    this.browser = null;
    this.context = null;
    this.page = null;
    this._queue = Promise.resolve();
  }

  _enqueue(task) {
    const run = () => task();
    const result = this._queue.then(run, run);
    this._queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async _ensurePage() {
    if (this.page) return this.page;

    let playwright;
    try {
      playwright = await import('playwright');
    } catch (err) {
      throw new Error(
        'Playwright is not installed on this host. Run: npm i playwright && npx playwright install chromium',
        { cause: err },
      );
    }

    const args = [];
    // Chromium refuses to start sandboxed as root (typical in containers).
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      args.push('--no-sandbox', '--disable-dev-shm-usage');
    }

    this.browser = await playwright.chromium.launch({
      headless: process.env.HEADLESS !== 'false',
      args,
    });
    // One context = one cookie jar. Anubis binds its auth cookie to this
    // context (IP + User-Agent), so the page/context must be reused.
    this.context = await this.browser.newContext({ userAgent: USER_AGENT });
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(60_000);
    log('BROWSER', 'headless Chromium started (persistent context)');
    return this.page;
  }

  async fetchHtml(url) {
    return this._enqueue(async () => {
      const page = await this._ensurePage();
      log('BROWSER', `navigating ${url}`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

      // Anubis runs its JS proof-of-work, sets the cookie and reloads to
      // the real page by itself. Just wait until the challenge UI is gone.
      await page
        .waitForFunction(
          () => {
            const text = (document.body && document.body.innerText) || '';
            return (
              !document.getElementById('anubis-main') &&
              !text.includes('Checking your browser') &&
              !text.includes('در حال بررسی مرورگر شما')
            );
          },
          null,
          { timeout: 60_000, polling: 250 },
        )
        .catch(() => {
          log('BROWSER', 'challenge-clear wait timed out, checking content anyway');
        });

      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});

      const html = await page.content();
      if (isAnubisChallengeHtml(html)) {
        throw new Error(
          `Anubis challenge was not cleared for ${url} within 60s (IP/UA may be flagged, try again or from another egress)`,
        );
      }
      log('BROWSER', `rendered ${html.length} bytes after challenge`);
      return html;
    });
  }

  async close() {
    if (this.browser) await this.browser.close().catch(() => {});
    this.browser = null;
    this.context = null;
    this.page = null;
  }
}

const defaultSession = new BrowserSession();

/**
 * Fetch a page plainly first; if Anubis (or a non-200) blocks it, fetch it
 * through the real headless browser instead.
 *
 * deps are injectable for tests: { plainFetch, browserFetchHtml }
 */
async function fetchUpstreamHtml(url, deps = {}) {
  const plainFetch = deps.plainFetch || defaultPlainFetch;
  const browserFetchHtml =
    deps.browserFetchHtml || ((target) => defaultSession.fetchHtml(target));

  const first = await plainFetch(url).catch((err) => {
    log('PLAIN', `fetch failed (${err.message}), trying browser`);
    return null;
  });

  if (first && first.status === 200 && !isAnubisChallengeHtml(first.html)) {
    return { ...first, via: 'plain' };
  }

  if (first) {
    log(
      'PLAIN',
      first.status !== 200
        ? `upstream returned ${first.status}, trying browser`
        : 'anubis challenge detected, trying browser',
      { url },
    );
  }

  const html = await browserFetchHtml((first && first.finalUrl) || url);
  return {
    status: 200,
    html,
    contentType: 'text/html; charset=utf-8',
    finalUrl: url,
    via: 'browser',
  };
}

/**
 * Extract direct media links ({ text, href, filename, season, episode })
 * from rendered HTML. Online-play anchors (?playit=...) have no media
 * extension and are excluded.
 */
function extractMediaLinks(html, baseUrl = DEFAULT_UPSTREAM) {
  const $ = cheerio.load(html || '');
  const seen = new Set();
  const links = [];

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href || !MEDIA_EXTENSIONS.test(href)) return;

    let parsed;
    try {
      parsed = new URL(href, baseUrl);
    } catch (_) {
      return;
    }
    const absolute = parsed.toString();
    if (seen.has(absolute)) return;
    seen.add(absolute);

    let filename = parsed.pathname.split('/').pop() || '';
    try {
      filename = decodeURIComponent(filename);
    } catch (_) {}
    const match = filename.match(/\bS0*(\d{1,2})\s*E0*(\d{1,3})\b/i);

    links.push({
      text: $(el).text().trim(),
      href: absolute,
      filename,
      season: match ? parseInt(match[1], 10) : null,
      episode: match ? parseInt(match[2], 10) : null,
    });
  });

  return links;
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[(i += 1)] : true;
    args[key] = value;
  }
  if (args.season !== undefined) args.season = parseInt(args.season, 10);
  if (args.episode !== undefined) args.episode = parseInt(args.episode, 10);
  return args;
}

/**
 * HTTP proxy compatible with addon.js BASE_URL expectations:
 *   GET /quick-search?...   -> upstream JSON (plain, not gated, short cache)
 *   GET /series/... etc.    -> rendered HTML (plain or browser, cached)
 * deps for tests: { upstreamBaseUrl, plainFetch, browserFetchHtml, token,
 *                   htmlCacheTtlMs, apiCacheTtlMs }
 */
function createFetcherServer(deps = {}) {
  const upstreamBaseUrl = String(deps.upstreamBaseUrl || process.env.UPSTREAM_BASE_URL || DEFAULT_UPSTREAM).replace(/\/$/, '');
  const token = deps.token || process.env.FETCHER_TOKEN || '';
  const htmlCacheTtlMs = deps.htmlCacheTtlMs ?? Number(process.env.HTML_CACHE_TTL_MS || 15 * 60 * 1000);
  const apiCacheTtlMs = deps.apiCacheTtlMs ?? Number(process.env.API_CACHE_TTL_MS || 60 * 1000);
  const cache = new Map(); // upstreamUrl -> { html, contentType, expiresAt }

  const server = http.createServer(async (req, res) => {
    const sendJson = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    };

    try {
      const url = new URL(req.url || '/', 'http://fetcher.local');

      if (url.pathname === '/health') {
        return sendJson(200, { ok: true, upstreamBaseUrl, cached: cache.size, browserStarted: Boolean(defaultSession.page) });
      }
      if (url.pathname === '/') {
        return sendJson(200, { name: 'persian-streams anubis fetcher', upstreamBaseUrl, usage: 'point addon BASE_URL here' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(405, { error: 'method not allowed' });
      }
      if (token && req.headers['x-fetcher-token'] !== token) {
        return sendJson(401, { error: 'missing or invalid x-fetcher-token' });
      }
      if (url.pathname.split('/').includes('..')) {
        return sendJson(400, { error: 'bad path' });
      }

      const upstreamUrl = `${upstreamBaseUrl}${url.pathname}${url.search}`;
      const isApi = url.pathname.startsWith('/quick-search');
      const ttl = isApi ? apiCacheTtlMs : htmlCacheTtlMs;

      const hit = cache.get(upstreamUrl);
      if (hit && hit.expiresAt > Date.now()) {
        res.writeHead(200, { 'content-type': hit.contentType, 'x-fetcher-cache': 'hit', 'x-fetcher-via': hit.via });
        return res.end(req.method === 'HEAD' ? undefined : hit.html);
      }

      const result = await fetchUpstreamHtml(upstreamUrl, {
        plainFetch: deps.plainFetch,
        browserFetchHtml: deps.browserFetchHtml,
      });

      cache.set(upstreamUrl, {
        html: result.html,
        contentType: result.contentType,
        via: result.via,
        expiresAt: Date.now() + ttl,
      });
      log('PROXY', `${url.pathname} via=${result.via} bytes=${result.html.length}`);
      res.writeHead(200, { 'content-type': result.contentType, 'x-fetcher-cache': 'miss', 'x-fetcher-via': result.via });
      return res.end(req.method === 'HEAD' ? undefined : result.html);
    } catch (err) {
      log('ERROR', err.message);
      return sendJson(502, { error: err.message });
    }
  });

  return server;
}

/** CLI: reach the page (bypassing Anubis in a real browser when needed) and print its links. */
async function runCli(args) {
  const targetUrl = String(args.url || `${DEFAULT_UPSTREAM}/series/the-gilded-age/`);
  const { html, via } = await fetchUpstreamHtml(targetUrl);
  console.error(`[FETCHER:CLI] via=${via} bytes=${html.length} url=${targetUrl}`);

  if (Number.isInteger(args.season) && Number.isInteger(args.episode)) {
    // Reuse the addon's own series parser so the CLI output is exactly
    // what Stremio would receive for that episode.
    const addon = require('./addon.js');
    const $ = cheerio.load(html);
    const streams = await addon.extractSeriesStreams($, args.season, args.episode);
    console.log(JSON.stringify({ url: targetUrl, via, season: args.season, episode: args.episode, streams }, null, 2));
  } else {
    console.log(JSON.stringify({ url: targetUrl, via, links: extractMediaLinks(html, targetUrl) }, null, 2));
  }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.url) {
    try {
      await runCli(args);
    } finally {
      await defaultSession.close();
    }
    return;
  }

  const port = Number(process.env.PORT || 8111);
  const server = createFetcherServer();
  server.listen(port, '0.0.0.0', () => {
    log('SERVER', `listening on http://0.0.0.0:${port}`);
    log('SERVER', `upstream=${process.env.UPSTREAM_BASE_URL || DEFAULT_UPSTREAM}`);
    log('SERVER', 'point the addon BASE_URL to this server');
  });

  const shutdown = async () => {
    log('SERVER', 'shutting down');
    server.close();
    await defaultSession.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[FETCHER:ERROR]', err.message);
    process.exit(1);
  });
}

module.exports = {
  createFetcherServer,
  fetchUpstreamHtml,
  isAnubisChallengeHtml,
  extractMediaLinks,
  parseCliArgs,
  BrowserSession,
  defaultPlainFetch,
};
