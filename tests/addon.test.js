const { test, describe } = require('node:test');
const assert = require('node:assert');
const addon = require('../addon.js');

describe('Addon Manifest', () => {
  test('manifest includes catalog, stream, and meta resources', () => {
    assert.ok(addon.manifest.resources.includes('stream'));
    assert.ok(addon.manifest.resources.includes('catalog'));
    assert.ok(addon.manifest.resources.includes('meta'));
  });

  test('manifest defines all 9 homepage catalogs matching the main site sections', () => {
    assert.strictEqual(addon.manifest.catalogs.length, 9);

    const expected = [
      { id: 'persian-streams-movies-updated', type: 'movie', name: 'فیلم‌های به روز شده' },
      { id: 'persian-streams-series-updated', type: 'series', name: 'سریال‌های به روز شده' },
      { id: 'persian-streams-movies-top', type: 'movie', name: 'برترین فیلم‌های 2026' },
      { id: 'persian-streams-movies-indian', type: 'movie', name: 'فیلم‌های هندی جدید' },
      { id: 'persian-streams-series-global', type: 'series', name: 'سریال‌های جهانی' },
      { id: 'persian-streams-series-korean', type: 'series', name: 'سریال‌های کره‌ای' },
      { id: 'persian-streams-series-turkish', type: 'series', name: 'سریال‌های ترکی' },
      { id: 'persian-streams-anime', type: 'series', name: 'انیمه' },
      { id: 'persian-streams-movies-dubbed', type: 'movie', name: 'فیلم‌های دوبله فارسی' },
    ];

    for (const exp of expected) {
      const found = addon.manifest.catalogs.find(c => c.id === exp.id);
      assert.ok(found, `Missing catalog ${exp.id}`);
      assert.strictEqual(found.type, exp.type);
      assert.strictEqual(found.name, exp.name);
    }
  });

  test('catalogs have skip option and primary updated catalogs have search', () => {
    for (const catalog of addon.manifest.catalogs) {
      const extraNames = catalog.extra.map(e => e.name);
      assert.ok(extraNames.includes('skip'));
    }
    const moviesUpdated = addon.manifest.catalogs.find(c => c.id === 'persian-streams-movies-updated');
    const seriesUpdated = addon.manifest.catalogs.find(c => c.id === 'persian-streams-series-updated');
    assert.ok(moviesUpdated.extra.some(e => e.name === 'search'));
    assert.ok(seriesUpdated.extra.some(e => e.name === 'search'));
  });
});

describe('Text & HTML Cleaning', () => {
  test('decodeHtmlEntities decodes numeric and named HTML entities', () => {
    const raw = 'Now You See Me: Now You Don&#8217;t &#8211; Part &amp; &quot;2&quot;';
    const decoded = addon.decodeHtmlEntities(raw);
    assert.strictEqual(decoded, "Now You See Me: Now You Don't – Part & \"2\"");
  });

  test('cleanText removes HTML tags and decodes entities', () => {
    const raw = '<em>Akhanda 2</em> &#8211; Thaandavam';
    const cleaned = addon.cleanText(raw);
    assert.strictEqual(cleaned, 'Akhanda 2 – Thaandavam');
  });
});

describe('Catalog Meta Transformer', () => {
  test('toCatalogMeta transforms movie item properly', () => {
    const rawItem = {
      _kind: 'post',
      imdb_id: 'tt1234567',
      title: 'Sample Movie &#8211; 2024',
      title_fa: 'فیلم نمونه',
      type: 'post',
      url: '/123/download-film-sample-2024/',
      image: '/wp-content/uploads/2024/01/sample.jpg',
      year: 2024,
      rating: 8.5,
      is_dubbled: true,
      is_hardsub: false
    };

    const meta = addon.toCatalogMeta(rawItem, 'movie');
    assert.ok(meta);
    assert.strictEqual(meta.id, 'tt1234567');
    assert.strictEqual(
      meta.poster,
      'https://images.metahub.space/poster/medium/tt1234567/img.jpg'
    );
    assert.ok(meta.description.includes('🎙️ دوبله فارسی'));
    assert.ok(meta.description.includes('⭐ امتیاز: 8.5/10'));
  });

  test('toCatalogMeta filters out non-matching types', () => {
    const seriesItem = {
      _kind: 'post',
      imdb_id: 'tt9999999',
      title: 'Sample Series',
      url: '/series/sample-series/',
      type: 'series'
    };

    assert.strictEqual(addon.toCatalogMeta(seriesItem, 'movie'), null);
    const seriesMeta = addon.toCatalogMeta(seriesItem, 'series');
    assert.ok(seriesMeta);
    assert.strictEqual(seriesMeta.type, 'series');
  });

  test('toCatalogMeta filters out items without IMDb ID', () => {
    const itemWithoutImdb = {
      _kind: 'post',
      title: 'No IMDb Item',
      url: '/123/movie/'
    };
    assert.strictEqual(addon.toCatalogMeta(itemWithoutImdb), null);
  });
});

describe('Addon Interface & Router', () => {
  test('addon exports get and manifest functions/objects', () => {
    assert.strictEqual(typeof addon.get, 'function');
    assert.strictEqual(typeof addon.manifest, 'object');
  });

  test('catalog request returns metas array with pagination structure', async () => {
    const resp = await addon.get('catalog', 'movie', 'persian-streams-movies-updated', { skip: 0 });
    assert.ok(resp);
    assert.ok(Array.isArray(resp.metas));
  });

  test('extractHomepageCatalogs parses sections and enriches items with IMDb IDs and status text', () => {
    const cheerio = require('cheerio');
    const html = `<html><body>
      <section class="list-section splide posts-splide">
        <div class="row mb-4"><div class="col"><p class="fsz-22 fw-900">فیلم‌های به روز شده</p></div></div>
        <article class="entry">
          <a href="https://www.f2my.top/92065/as-good-as-dead-2-2026/" class="stretched-link"><h2 class="entry-title">As Good As Dead 2 2026</h2></a>
          <p class="text-muted">زیرنویس فارسی اضافه شد</p>
        </article>
      </section>
      <section class="list-section splide posts-splide">
        <div class="row mb-4"><div class="col"><p class="fsz-22 fw-900">سریال‌های کره‌ای</p></div></div>
        <article class="entry">
          <a href="https://www.f2my.top/series/nine-to-six/" class="stretched-link"><h2 class="entry-title">Nine to Six</h2></a>
          <p class="text-muted">قسمت 10 فصل 1</p>
        </article>
      </section>
    </body></html>`;

    const quickSearchByPath = new Map([
      ['/92065/as-good-as-dead-2-2026', {
        _kind: 'post', imdb_id: 'tt40699703', title: 'As Good As Dead 2 2026', type: 'post',
        url: '/92065/as-good-as-dead-2-2026/', year: 2026, rating: 5.5, is_dubbled: true, is_hardsub: true
      }],
      ['/series/nine-to-six', {
        _kind: 'post', imdb_id: 'tt9999001', title: 'Nine to Six', type: 'series',
        url: '/series/nine-to-six/', year: 2026, rating: 7.3, is_dubbled: false, is_hardsub: true
      }]
    ]);

    const parsed = addon.extractHomepageCatalogs(cheerio.load(html), quickSearchByPath);
    assert.strictEqual(parsed['persian-streams-movies-updated'].length, 1);
    assert.strictEqual(parsed['persian-streams-movies-updated'][0].id, 'tt40699703');
    assert.ok(parsed['persian-streams-movies-updated'][0].description.includes('زیرنویس فارسی اضافه شد'));
    assert.strictEqual(parsed['persian-streams-series-korean'].length, 1);
    assert.strictEqual(parsed['persian-streams-series-korean'][0].id, 'tt9999001');
    assert.ok(parsed['persian-streams-series-korean'][0].description.includes('قسمت 10 فصل 1'));
  });

  test('proxyImageUrl rewrites external URLs with URL encoding and prevents double proxying', () => {
    const raw = 'https://episodes.images.metahub.space/tt1355644/1/1/w500.jpg';
    const proxied = addon.proxyImageUrl(raw, 'https://stremio.alirostami.com');
    assert.strictEqual(
      proxied,
      'https://stremio.alirostami.com/streams/thumb?url=https%3A%2F%2Fepisodes.images.metahub.space%2Ftt1355644%2F1%2F1%2Fw500.jpg'
    );

    // Double proxy prevention
    const doubleProxied = addon.proxyImageUrl(proxied, 'https://stremio.alirostami.com');
    assert.strictEqual(doubleProxied, proxied);

    // Fallback URL parameter support
    const withFallback = addon.proxyImageUrl(
      'https://episodes.metahub.space/tt1355644/1/1/w780.jpg',
      'https://stremio.alirostami.com',
      'https://images.metahub.space/background/medium/tt1355644/img.jpg'
    );
    assert.strictEqual(
      withFallback,
      'https://stremio.alirostami.com/streams/thumb?url=https%3A%2F%2Fepisodes.metahub.space%2Ftt1355644%2F1%2F1%2Fw780.jpg&fallback=https%3A%2F%2Fimages.metahub.space%2Fbackground%2Fmedium%2Ftt1355644%2Fimg.jpg'
    );

    // Non-URL pass-through
    assert.strictEqual(addon.proxyImageUrl(''), '');
    assert.strictEqual(addon.proxyImageUrl(null), null);
  });

  test('getMeta handles invalid or non-tt IDs gracefully', async () => {
    const resp1 = await addon.getMeta('series', '');
    assert.deepStrictEqual(resp1, { meta: null });

    const resp2 = await addon.getMeta('series', 'invalid123');
    assert.deepStrictEqual(resp2, { meta: null });
  });
});

describe('Season Number Detection', () => {
  test('extractSeasonNumber parses all Persian ordinal numbers correctly', () => {
    assert.strictEqual(addon.extractSeasonNumber('فصل اولبه اتمام رسیده'), 1);
    assert.strictEqual(addon.extractSeasonNumber('فصل دومبه اتمام رسیده'), 2);
    assert.strictEqual(addon.extractSeasonNumber('فصل دهمبه اتمام رسیده'), 10);
    assert.strictEqual(addon.extractSeasonNumber('فصل یازدهمبه اتمام رسیده'), 11);
    assert.strictEqual(addon.extractSeasonNumber('فصل دوازدهمبه اتمام رسیده'), 12);
    assert.strictEqual(addon.extractSeasonNumber('فصل سیزدهمبه اتمام رسیده'), 13);
    assert.strictEqual(addon.extractSeasonNumber('فصل بیستم'), 20);
  });

  test('extractSeasonNumber parses Persian and English digits correctly', () => {
    assert.strictEqual(addon.extractSeasonNumber('فصل ۱۲'), 12);
    assert.strictEqual(addon.extractSeasonNumber('فصل 11'), 11);
    assert.strictEqual(addon.extractSeasonNumber('Season 03'), 3);
    assert.strictEqual(addon.extractSeasonNumber('S02'), 2);
  });
});

describe('IMDb Features', () => {
  test('fetchImdbPoster handles invalid or non-tt IDs gracefully', async () => {
    assert.strictEqual(await addon.fetchImdbPoster(null), null);
    assert.strictEqual(await addon.fetchImdbPoster(''), null);
    assert.strictEqual(await addon.fetchImdbPoster('12345'), null);
  });

  test.skip('getStreams provides IMDb trailer stream with videogallery URL (temporarily disabled)', async () => {
    // When no streams are resolved from quick search, it should still return the trailer stream
    const streams = await addon.getStreams('movie', 'tt0111161');
    assert.ok(Array.isArray(streams));
    const trailer = streams.find(s => s.name && s.name.includes('تریلر رسمی'));
    assert.ok(trailer, 'Trailer stream should be present');
    assert.strictEqual(trailer.externalUrl, 'https://www.imdb.com/title/tt0111161/videogallery/');
  });

  test('trailer stream is disabled', async () => {
    const streams = await addon.getStreams('movie', 'tt0111161');
    assert.ok(Array.isArray(streams));
    const trailer = streams.find(s => s.name && s.name.includes('تریلر رسمی'));
    assert.strictEqual(trailer, undefined, 'Trailer stream should not be present');
  });
});

describe('Multi-Level Caching System', () => {
  test('streamCache stores and retrieves streams with appropriate TTL', async () => {
    const testKey = 'series:tt_test_123:1:1';
    const sampleStreams = [
      { name: '1080p', title: 'Episode 1', url: 'https://cdn.example.com/s01e01.mkv' }
    ];

    addon.streamCache.set(testKey, {
      timestamp: Date.now(),
      ttl: 6 * 60 * 60 * 1000,
      streams: sampleStreams
    });

    const res = await addon.getStreamsWithCache('series', 'tt_test_123', 1, 1);
    assert.ok(res);
    assert.deepStrictEqual(res.streams, sampleStreams);
    assert.ok(res.cacheMaxAge > 0 && res.cacheMaxAge <= 21600);
    assert.strictEqual(res.staleRevalidate, 86400 * 2);

    addon.streamCache.delete(testKey);
  });

  test('cinemetaCache stores and returns cached titles without network lookup', async () => {
    const testKey = 'series:tt_cinemeta_test';
    addon.cinemetaCache.set(testKey, {
      timestamp: Date.now(),
      meta: { name: 'Test Series Cached', year: '2024-' }
    });

    const meta = await addon.fetchTitleFromMeta('series', 'tt_cinemeta_test');
    assert.ok(meta);
    assert.strictEqual(meta.name, 'Test Series Cached');
    assert.strictEqual(meta.year, '2024-');

    addon.cinemetaCache.delete(testKey);
  });

  test('contentUrlCache stores and retrieves content page URLs', async () => {
    const testKey = 'series:tt_content_test';
    addon.contentUrlCache.set(testKey, {
      timestamp: Date.now(),
      url: 'https://film2media.example/series/test-show/'
    });

    const resolved = await addon.resolveViaQuickSearch('tt_content_test', 'Test Show', 2024, 'series');
    assert.strictEqual(resolved, 'https://film2media.example/series/test-show/');

    addon.contentUrlCache.delete(testKey);
  });

  test('pageHtmlCache returns cached cheerio instance without re-fetching', async () => {
    const testUrl = 'https://film2media.example/series/test-show/';
    const testHtml = '<html><body><div class="download-season"><button data-bs-toggle="collapse">فصل اول</button></div></body></html>';

    addon.pageHtmlCache.set(testUrl, {
      timestamp: Date.now(),
      html: testHtml
    });

    const $ = await addon.fetchPage(testUrl);
    assert.ok($);
    assert.strictEqual($('button').text(), 'فصل اول');

    addon.pageHtmlCache.delete(testUrl);
  });

  test('addon router handler returns cacheMaxAge and staleRevalidate headers', async () => {
    const testKey = 'series:tt_handler_test:1:1';
    addon.streamCache.set(testKey, {
      timestamp: Date.now(),
      ttl: 6 * 60 * 60 * 1000,
      streams: [{ name: 'Test', title: 'Test', url: 'https://test.com/v.mp4' }]
    });

    const res = await addon.get('stream', 'series', 'tt_handler_test:1:1');
    assert.ok(res);
    assert.ok(Array.isArray(res.streams));
    assert.strictEqual(res.streams.length, 1);
    assert.ok(res.cacheMaxAge > 0 && res.cacheMaxAge <= 21600);
    assert.ok(res.staleRevalidate >= 86400);

    addon.streamCache.delete(testKey);
  });
});


describe('Series Extraction From Rendered Page (The Gilded Age)', () => {
  const cheerio = require('cheerio');

  // Structure observed on the rendered /series/the-gilded-age/ page:
  // season heading, quality/encoder label block, then one plain anchor per
  // file ("قسمت NN" -> ".../S01/The.Gilded.Age.S01E01...mkv?v=<random>"),
  // plus ?playit= online-play anchors that must never become streams.
  // Deliberately uses NO legacy .download-season/.series-downloaditems classes.
  const gildedAgeHtml = `
    <html><body>
    <div id="downloads">
      <h3>فصل اول به اتمام رسیده</h3>
      <div class="quality-group">
        <div>تعداد قسمت‌ها : 9 کیفیت :WEB-DL 1080p انکودر : Film2Media میانگین حجم : — مشاهده لینک ها</div>
        <ul>
          <li><a href="https://www.f2my.top/series/the-gilded-age/?playit=abc123&type=series&id=15190&season=0&episode=0">پخش آنلاین</a>
              <a href="https://cdn.example.top/yA3f/Series/The.Gilded.Age/S01/The.Gilded.Age.S01E01.1080p.WEB-DL.6CH.Farsi.Sub.Film2Media.mkv?v=229878565777">قسمت 01</a></li>
          <li><a href="https://www.f2my.top/series/the-gilded-age/?playit=def456&type=series&id=15190&season=0&episode=1">پخش آنلاین</a>
              <a href="https://cdn.example.top/yA3f/Series/The.Gilded.Age/S01/The.Gilded.Age.S01E02.1080p.WEB-DL.6CH.Farsi.Sub.Film2Media.mkv?v=666668560472">قسمت 02</a></li>
        </ul>
      </div>
      <div class="quality-group">
        <div>تعداد قسمت‌ها : 9 کیفیت :WEB-DL 480p انکودر : Film2Media میانگین حجم : — مشاهده لینک ها</div>
        <ul>
          <li><a href="https://cdn.example.top/yA3f/Series/The.Gilded.Age/S01/The.Gilded.Age.S01E01.480p.WEB-DL.Farsi.Sub.Film2Media.mkv?v=782355820185">قسمت 01</a></li>
        </ul>
      </div>
      <h3>فصل دوم به اتمام رسیده</h3>
      <div class="quality-group">
        <div>تعداد قسمت‌ها : 8 کیفیت :WEB-DL 1080p x265 انکودر : PSA میانگین حجم : — مشاهده لینک ها</div>
        <ul>
          <li><a href="https://cdn2.example.top/rD7g/Series/The.Gilded.Age/S02/The.Gilded.Age.S02E01.10bit.x265.1080p.WEBRip.6CH.PSA.Farsi.Sub.Film2Media.mkv?v=254255339674">قسمت 01</a></li>
        </ul>
      </div>
    </div>
    </body></html>`;

  test('extractSeriesStreamsByFilename matches SxxEyy in filename and ignores playit links', () => {
    const $ = cheerio.load(gildedAgeHtml);
    const streams = addon.extractSeriesStreamsByFilename($, 1, 1);

    assert.strictEqual(streams.length, 2);
    assert.ok(streams.every(s => s.url.includes('.mkv')));
    assert.ok(streams.every(s => !s.url.includes('playit')));
    assert.ok(streams.some(s => s.url.includes('S01E01.1080p')));
    assert.ok(streams.some(s => s.url.includes('S01E01.480p')));
    assert.ok(streams.some(s => s.name.includes('WEB-DL 1080p') && s.title.includes('encoder: Film2Media')));
    assert.ok(streams.some(s => s.name.includes('WEB-DL 480p')));
  });

  test('filename fallback returns no streams for other seasons/episodes', () => {
    const $ = cheerio.load(gildedAgeHtml);
    assert.strictEqual(addon.extractSeriesStreamsByFilename($, 1, 9).length, 0);
    const s2e1 = addon.extractSeriesStreamsByFilename($, 2, 1);
    assert.strictEqual(s2e1.length, 1);
    assert.ok(s2e1[0].url.includes('S02E01'));
    assert.ok(s2e1[0].name.includes('WEB-DL 1080p x265'));
    assert.ok(s2e1[0].title.includes('encoder: PSA'));
  });

  test('extractSeriesStreams falls back to filename matching when legacy classes are absent', async () => {
    const $ = cheerio.load(gildedAgeHtml);
    const streams = await addon.extractSeriesStreams($, 1, 2);
    assert.strictEqual(streams.length, 1);
    assert.ok(streams[0].url.includes('S01E02.1080p'));
  });

  test('legacy download-season markup still works through the primary selector', async () => {
    const legacyHtml = `
      <html><body>
      <div class="download-season">
        <button data-bs-toggle="collapse">فصل اول</button>
        <div class="series-downloaditems">
          <div class="d-flex"><a class="btn-block btn-default" href="https://cdn.example.top/Series/Show/S01/Show.S01E01.720p.WEB-DL.mkv">قسمت 01</a></div>
          <div class="d-flex"><a class="btn-block btn-default" href="https://cdn.example.top/Series/Show/S01/Show.S01E02.720p.WEB-DL.mkv">قسمت 02</a></div>
        </div>
      </div>
      </body></html>`;
    const $ = cheerio.load(legacyHtml);
    const streams = await addon.extractSeriesStreams($, 1, 2);
    assert.strictEqual(streams.length, 1);
    assert.ok(streams[0].url.includes('S01E02'));
  });

  test('isAnubisChallengePage detects the PoW challenge shell and rejects real pages', () => {
    const challengeHtml = `<html><head><title>Film2Media</title></head><body>
      <h1>در حال بررسی مرورگر شما</h1>
      <p>Checking your browser. This is a measure against bots... Proof of Work.</p>
      <a href="/.within.website/x/cmd/anubis/api/honeypot/x/init">Don't click me</a>
      </body></html>`;
    assert.strictEqual(addon.isAnubisChallengePage(challengeHtml), true);
    assert.strictEqual(addon.isAnubisChallengePage(gildedAgeHtml), false);
    assert.strictEqual(addon.isAnubisChallengePage(''), false);
    assert.strictEqual(addon.isAnubisChallengePage(null), false);
  });
});

describe('Worker-Native Anubis PoW Solver', () => {
  const crypto = require('node:crypto');

  const CHALLENGE_ID = '01a29a5b-4e13-791f-8249-1379466ac169';
  const RANDOM_DATA = 'deadbeefcafe1234randomdata';
  const PAGE_URL = 'https://www.f2my.top/series/the-gilded-age/';

  const challengeJson = {
    rules: { algorithm: 'fast', difficulty: 2 },
    challenge: {
      issuedAt: '2026-12-22T00:16:44+03:30',
      metadata: { Referer: '', 'User-Agent': 'test-agent' },
      id: CHALLENGE_ID,
      method: 'fast',
      randomData: RANDOM_DATA,
      difficulty: 2,
      spent: false,
      extensions: null,
    },
  };

  const challengeHtml = `<html><body>
    <h1>در حال بررسی مرورگر شما</h1>
    <script id="anubis_version" type="application/json">"v1.28.2"</script>
    <script id="anubis_base_prefix" type="application/json">""</script>
    <script id="anubis_challenge" type="application/json">${JSON.stringify(challengeJson)}</script>
    <script id="anubis-main" defer type="module" src="/.within.website/x/cmd/anubis/static/js/main.mjs?cacheBuster=v1.28.2"></script>
    </body></html>`;

  const realHtml = '<html><body><div id="downloads"><a href="https://cdn.example.top/S01/The.Gilded.Age.S01E01.1080p.WEB-DL.mkv?v=1">قسمت 01</a></div></body></html>';
  // fetchHtmlContent only inspects bodies longer than 500 chars.
  const longRealHtml = realHtml.replace('</body>', `${'x'.repeat(600)}</body>`);

  function sha256Hex(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
  }

  function fakeResponse(status, body, headersMap = {}) {
    const lower = {};
    for (const [k, v] of Object.entries(headersMap)) lower[k.toLowerCase()] = v;
    return {
      status,
      headers: {
        get: (name) => lower[String(name).toLowerCase()] ?? null,
        getSetCookie: () => lower['set-cookie'] || [],
      },
      text: async () => body,
    };
  }

  test('parseAnubisChallenge reads the embedded challenge element', () => {
    const parsed = addon.parseAnubisChallenge(challengeHtml);
    assert.ok(parsed);
    assert.strictEqual(parsed.id, CHALLENGE_ID);
    assert.strictEqual(parsed.randomData, RANDOM_DATA);
    assert.strictEqual(parsed.difficulty, 2);
    assert.strictEqual(parsed.algorithm, 'fast');
    assert.strictEqual(parsed.basePrefix, '');
    assert.deepStrictEqual(parsed.extensions, []);
  });

  test('parseAnubisChallenge falls back to field extraction without the element', () => {
    const bare = `<html><body><script>${JSON.stringify(challengeJson)}</script></body></html>`;
    const parsed = addon.parseAnubisChallenge(bare);
    assert.ok(parsed);
    assert.strictEqual(parsed.id, CHALLENGE_ID);
    assert.strictEqual(parsed.randomData, RANDOM_DATA);
    assert.strictEqual(parsed.difficulty, 2);
  });

  test('solveAnubisFast finds the smallest nonce with the required leading zeros', async () => {
    const solution = await addon.solveAnubisFast(RANDOM_DATA, 2);
    assert.ok(solution);
    assert.ok(solution.hash.startsWith('00'));
    assert.strictEqual(solution.hash, sha256Hex(`${RANDOM_DATA}${solution.nonce}`));
    for (let n = 0; n < solution.nonce; n += 1) {
      assert.ok(!sha256Hex(`${RANDOM_DATA}${n}`).startsWith('00'), `nonce ${n} must not already satisfy difficulty`);
    }
  });

  test('solveAnubisChallenge submits a valid pass-challenge request', async () => {
    addon.anubisCookieCache.clear();
    let passUrl = null;
    const fetchImpl = async (url) => {
      passUrl = new URL(url);
      return fakeResponse(302, '', {
        location: PAGE_URL,
        'set-cookie': ['techaro.lol-anubis=AUTH_JWT_VALUE; Path=/; HttpOnly; Max-Age=604800'],
      });
    };

    const solved = await addon.solveAnubisChallenge(challengeHtml, PAGE_URL, {
      fetchImpl,
      cookieHeader: `techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}`,
    });

    assert.ok(solved);
    assert.strictEqual(solved.location, PAGE_URL);
    assert.ok(solved.cookieHeader.includes('techaro.lol-anubis=AUTH_JWT_VALUE'));
    assert.strictEqual(passUrl.pathname, '/.within.website/x/cmd/anubis/api/pass-challenge');
    assert.strictEqual(passUrl.searchParams.get('id'), CHALLENGE_ID);
    assert.strictEqual(passUrl.searchParams.get('redir'), PAGE_URL);
    assert.ok(/^\d+$/.test(passUrl.searchParams.get('elapsedTime')));
    const nonce = passUrl.searchParams.get('nonce');
    const response = passUrl.searchParams.get('response');
    assert.strictEqual(response, sha256Hex(`${RANDOM_DATA}${nonce}`));
    assert.ok(response.startsWith('00'));
  });

  test('fetchWithAnubisSolver goes challenge -> pass -> real page, then reuses the auth cookie', async () => {
    addon.anubisCookieCache.clear();
    let passCalls = 0;
    const pageCallsWithAuth = [];
    const fetchImpl = async (url, options = {}) => {
      const target = String(url);
      const cookie = (options.headers && options.headers.Cookie) || '';
      if (target.includes('/api/pass-challenge')) {
        passCalls += 1;
        assert.ok(cookie.includes(`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}`), 'pass-challenge must echo the test cookie');
        return fakeResponse(302, '', {
          location: PAGE_URL,
          'set-cookie': ['techaro.lol-anubis=AUTH_JWT_VALUE; Path=/; HttpOnly; Max-Age=604800'],
        });
      }
      if (cookie.includes('techaro.lol-anubis=AUTH_JWT_VALUE')) {
        pageCallsWithAuth.push(target);
        return fakeResponse(200, realHtml, { 'content-type': 'text/html; charset=utf-8' });
      }
      return fakeResponse(200, challengeHtml, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': [`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}; Path=/; HttpOnly`],
      });
    };

    const first = await addon.fetchWithAnubisSolver(PAGE_URL, { fetchImpl });
    assert.ok(first);
    assert.strictEqual(first.html, realHtml);
    assert.strictEqual(first.status, 200);
    assert.strictEqual(passCalls, 1);

    // Second fetch: cached auth cookie, no new challenge/pass round-trip.
    const second = await addon.fetchWithAnubisSolver(PAGE_URL, { fetchImpl });
    assert.strictEqual(second.html, realHtml);
    assert.strictEqual(passCalls, 1);
    assert.ok(pageCallsWithAuth.length >= 2);
  });

  test('fetchWithAnubisSolver solves initialChallengeHtml without re-fetching challenge', async () => {
    addon.anubisCookieCache.clear();
    let pageCalls = 0;
    let passCalls = 0;
    const fetchImpl = async (url, options = {}) => {
      const target = String(url);
      const cookie = (options.headers && options.headers.Cookie) || '';
      if (target.includes('/api/pass-challenge')) {
        passCalls += 1;
        assert.ok(cookie.includes(`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}`));
        return fakeResponse(302, '', {
          location: PAGE_URL,
          'set-cookie': ['techaro.lol-anubis=AUTH_JWT_VALUE; Path=/; HttpOnly; Max-Age=604800'],
        });
      }
      pageCalls += 1;
      assert.ok(cookie.includes('techaro.lol-anubis=AUTH_JWT_VALUE'), 'must only fetch the page once after solving');
      return fakeResponse(200, realHtml, { 'content-type': 'text/html; charset=utf-8' });
    };

    const result = await addon.fetchWithAnubisSolver(PAGE_URL, {
      fetchImpl,
      initialSetCookies: [`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}; Path=/; HttpOnly`],
      initialChallengeHtml: challengeHtml,
    });
    assert.ok(result);
    assert.strictEqual(result.html, realHtml);
    assert.strictEqual(passCalls, 1);
    assert.strictEqual(pageCalls, 1);
  });

  test('unsupported (slow) algorithm is refused without calling pass-challenge', async () => {
    addon.anubisCookieCache.clear();
    let fetchCalls = 0;
    const slowHtml = challengeHtml.replace('"algorithm":"fast"', '"algorithm":"slow"').replace('"method":"fast"', '"method":"slow"');
    const solved = await addon.solveAnubisChallenge(slowHtml, PAGE_URL, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return fakeResponse(302, '', { location: PAGE_URL });
      },
    });
    assert.strictEqual(solved, null);
    assert.strictEqual(fetchCalls, 0);
  });

  test('fetchWithAnubisSolver reuses an already-fetched challenge shell (no extra GET)', async () => {
    addon.anubisCookieCache.clear();
    let passCalls = 0;
    let passCookie = '';
    let unauthenticatedPageGets = 0;
    let pageGetsWithAuth = 0;
    const fetchImpl = async (url, options = {}) => {
      const target = String(url);
      const cookie = (options.headers && options.headers.Cookie) || '';
      if (target.includes('/api/pass-challenge')) {
        passCalls += 1;
        passCookie = cookie;
        return fakeResponse(302, '', {
          location: PAGE_URL,
          'set-cookie': ['techaro.lol-anubis=AUTH_JWT_VALUE; Path=/; HttpOnly; Max-Age=604800'],
        });
      }
      if (cookie.includes('techaro.lol-anubis=AUTH_JWT_VALUE')) {
        pageGetsWithAuth += 1;
        return fakeResponse(200, realHtml, { 'content-type': 'text/html; charset=utf-8' });
      }
      unauthenticatedPageGets += 1;
      return fakeResponse(200, challengeHtml, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': [`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}; Path=/; HttpOnly`],
      });
    };

    const result = await addon.fetchWithAnubisSolver(PAGE_URL, {
      fetchImpl,
      initialChallengeHtml: challengeHtml,
      initialChallengeStatus: 200,
      initialChallengeContentType: 'text/html; charset=utf-8',
      initialSetCookies: [`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}; Path=/; HttpOnly`],
    });

    assert.ok(result);
    assert.strictEqual(result.html, realHtml);
    // The supplied shell is solved as-is: no page GET before
    // pass-challenge (the old flow re-fetched and discarded it), and
    // exactly one post-solve GET carrying the fresh auth cookie.
    assert.strictEqual(unauthenticatedPageGets, 0);
    assert.strictEqual(passCalls, 1);
    assert.strictEqual(pageGetsWithAuth, 1);
    assert.ok(passCookie.includes(`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}`));
  });

  test('fetchHtmlContent sends the stored auth cookie on the first request', async () => {
    addon.anubisCookieCache.clear();
    addon.anubisCookieCache.set(new URL(PAGE_URL).origin, {
      cookies: new Map([['techaro.lol-anubis', 'AUTH_JWT_VALUE']]),
      expiresAt: Date.now() + 60 * 60 * 1000,
    });

    const originalFetch = globalThis.fetch;
    const seenCookies = [];
    globalThis.fetch = async (url, options = {}) => {
      seenCookies.push((options.headers && options.headers.Cookie) || '');
      return fakeResponse(200, longRealHtml, { 'content-type': 'text/html; charset=utf-8' });
    };
    try {
      const result = await addon.fetchHtmlContent(PAGE_URL);
      assert.strictEqual(result.html, longRealHtml);
      assert.strictEqual(seenCookies.length, 1);
      assert.ok(seenCookies[0].includes('techaro.lol-anubis=AUTH_JWT_VALUE'));
    } finally {
      globalThis.fetch = originalFetch;
      addon.anubisCookieCache.clear();
    }
  });

  test('fetchHtmlContent solves a cold challenge without re-GETting the page', async () => {
    addon.anubisCookieCache.clear();
    const originalFetch = globalThis.fetch;
    let passCalls = 0;
    let passCookie = '';
    let unauthenticatedPageGets = 0;
    globalThis.fetch = async (url, options = {}) => {
      const target = String(url);
      const cookie = (options.headers && options.headers.Cookie) || '';
      if (target.includes('/api/pass-challenge')) {
        passCalls += 1;
        passCookie = cookie;
        return fakeResponse(302, '', {
          location: PAGE_URL,
          'set-cookie': ['techaro.lol-anubis=AUTH_JWT_VALUE; Path=/; HttpOnly; Max-Age=604800'],
        });
      }
      if (cookie.includes('techaro.lol-anubis=AUTH_JWT_VALUE')) {
        return fakeResponse(200, longRealHtml, { 'content-type': 'text/html; charset=utf-8' });
      }
      unauthenticatedPageGets += 1;
      return fakeResponse(200, challengeHtml, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': [`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}; Path=/; HttpOnly`],
      });
    };
    try {
      const result = await addon.fetchHtmlContent(PAGE_URL);
      assert.strictEqual(result.html, longRealHtml);
      // Old flow: initial GET + solver re-GET = 2 unauthenticated GETs.
      assert.strictEqual(unauthenticatedPageGets, 1);
      assert.strictEqual(passCalls, 1);
      assert.ok(passCookie.includes(`techaro.lol-anubis-cookie-verification=${CHALLENGE_ID}`));
    } finally {
      globalThis.fetch = originalFetch;
      addon.anubisCookieCache.clear();
    }
  });

  test('fetchHtmlContent uses upstream referer origin for Anubis redir and stays on proxy', async () => {
    addon.anubisCookieCache.clear();
    const proxyUrl = 'https://film2med-proxy.vercel.app/series/the-gilded-age/';
    const upstreamOrigin = 'https://www.film2med.top';
    const upstreamUrl = `${upstreamOrigin}/series/the-gilded-age/`;
    const originalFetch = globalThis.fetch;
    let passRedir = null;
    const requestedUrls = [];

    globalThis.fetch = async (url, options = {}) => {
      const target = String(url);
      requestedUrls.push(target);
      const cookie = (options.headers && options.headers.Cookie) || '';
      if (target.includes('/api/pass-challenge')) {
        passRedir = new URL(target).searchParams.get('redir');
        return fakeResponse(302, '', {
          location: upstreamUrl,
          'set-cookie': ['f2m-anubis-auth=AUTH_JWT; Path=/; HttpOnly; Max-Age=7200'],
        });
      }
      if (cookie.includes('f2m-anubis-auth=AUTH_JWT')) {
        return fakeResponse(200, longRealHtml, { 'content-type': 'text/html; charset=utf-8' });
      }
      return fakeResponse(403, challengeHtml, {
        'content-type': 'text/html; charset=utf-8',
        referer: upstreamOrigin,
        'set-cookie': [`f2m-anubis-cookie-verification=${CHALLENGE_ID}; Path=/; HttpOnly`],
      });
    };

    try {
      const result = await addon.fetchHtmlContent(proxyUrl);
      assert.strictEqual(result.html, longRealHtml);
      assert.strictEqual(result.finalUrl, proxyUrl);
      assert.strictEqual(passRedir, upstreamUrl);
      assert.ok(requestedUrls.every(u => u.startsWith('https://film2med-proxy.vercel.app/')));
    } finally {
      globalThis.fetch = originalFetch;
      addon.anubisCookieCache.clear();
    }
  });
});

describe('Series-Wide Cache, Smart TTLs & Negative Caching', () => {
  const cheerio = require('cheerio');

  const multiSeasonHtml = `
    <html><body>
    <div id="downloads">
      <h3>فصل اول به اتمام رسیده</h3>
      <div class="quality-group">
        <div>کیفیت :WEB-DL 1080p انکودر : Film2Media</div>
        <ul>
          <li><a href="https://cdn.example.top/Series/TestShow/S01/TestShow.S01E01.1080p.WEB-DL.mkv">قسمت 01</a></li>
          <li><a href="https://cdn.example.top/Series/TestShow/S01/TestShow.S01E02.1080p.WEB-DL.mkv">قسمت 02</a></li>
        </ul>
      </div>
      <h3>فصل دوم</h3>
      <div class="quality-group">
        <div>کیفیت :WEB-DL 720p انکودر : PSA</div>
        <ul>
          <li><a href="https://cdn.example.top/Series/TestShow/S02/TestShow.S02E01.720p.WEB-DL.mkv">قسمت 01</a></li>
          <li><a href="https://cdn.example.top/Series/TestShow/S02/TestShow.S02E02.720p.WEB-DL.mkv">قسمت 02</a></li>
        </ul>
      </div>
    </div>
    </body></html>`;

  test('extractAllSeriesStreams extracts all seasons and episodes in one pass', () => {
    const $ = cheerio.load(multiSeasonHtml);
    const episodes = addon.extractAllSeriesStreams($);

    assert.deepStrictEqual(Object.keys(episodes).sort(), ['1:1', '1:2', '2:1', '2:2']);
    assert.strictEqual(episodes['1:1'].length, 1);
    assert.ok(episodes['1:1'][0].url.includes('S01E01'));
    assert.strictEqual(episodes['2:1'].length, 1);
    assert.ok(episodes['2:1'][0].url.includes('S02E01'));
    assert.strictEqual(episodes['2:2'].length, 1);
    assert.ok(episodes['2:2'][0].url.includes('S02E02'));
  });

  test('computeStreamCachePolicy returns differentiated TTLs for movies, series, empty, and errors', () => {
    const currentYear = new Date().getFullYear();

    // Fresh/ongoing series or new movie: 6h
    const freshSeries = addon.computeStreamCachePolicy('series', `${currentYear}-`, 'ok');
    assert.strictEqual(freshSeries.cacheMaxAge, 21600);

    const newMovie = addon.computeStreamCachePolicy('movie', String(currentYear), 'ok');
    assert.strictEqual(newMovie.cacheMaxAge, 21600);

    // Older movie: 3 days
    const oldMovie = addon.computeStreamCachePolicy('movie', '2010', 'ok');
    assert.strictEqual(oldMovie.cacheMaxAge, 259200);

    // Completed older series: 24h
    const oldSeries = addon.computeStreamCachePolicy('series', '2010-2015', 'ok');
    assert.strictEqual(oldSeries.cacheMaxAge, 86400);

    // Empty fresh/trending: 5m
    const emptyFresh = addon.computeStreamCachePolicy('movie', String(currentYear), 'empty');
    assert.strictEqual(emptyFresh.cacheMaxAge, 300);

    // Empty old title: 12h
    const emptyOld = addon.computeStreamCachePolicy('movie', '2010', 'empty');
    assert.strictEqual(emptyOld.cacheMaxAge, 43200);

    // Transient upstream/Anubis error: 90s
    const errPolicy = addon.computeStreamCachePolicy('series', `${currentYear}-`, 'error');
    assert.strictEqual(errPolicy.cacheMaxAge, 90);
  });

  test('requesting S2E1 populates seriesEpisodesCache and serves S2E2 without re-fetching', async () => {
    const imdbId = 'tt_series_map_test';
    const testUrl = 'https://film2media.example/series/test-map-show/';

    addon.cinemetaCache.set(`series:${imdbId}`, {
      timestamp: Date.now(),
      meta: { name: 'Test Map Show', year: '2025-' },
    });
    addon.contentUrlCache.set(`series:${imdbId}`, {
      timestamp: Date.now(),
      url: testUrl,
    });
    addon.pageHtmlCache.set(testUrl, {
      timestamp: Date.now(),
      html: multiSeasonHtml,
    });

    try {
      const s2e1 = await addon.getStreamsWithCache('series', imdbId, 2, 1);
      assert.ok(s2e1.streams.some(s => s.url && s.url.includes('S02E01')));
      assert.ok(s2e1.seriesMap && s2e1.seriesMap.episodes['2:2']);

      // Remove pageHtmlCache so S2E2 can ONLY succeed if served from seriesEpisodesCache
      addon.pageHtmlCache.delete(testUrl);

      const s2e2 = await addon.getStreamsWithCache('series', imdbId, 2, 2);
      assert.strictEqual(s2e2.fromSeriesCache, true);
      assert.ok(s2e2.streams.some(s => s.url && s.url.includes('S02E02')));

      // Missing episode returns empty with fresh 5m TTL because series is ongoing (2025-)
      const s2e9 = await addon.getStreamsWithCache('series', imdbId, 2, 9);
      assert.strictEqual(s2e9.streams.length, 0);
      assert.strictEqual(s2e9.cacheMaxAge, 300);
      assert.strictEqual(s2e9.cacheReason, 'empty');
    } finally {
      addon.cinemetaCache.delete(`series:${imdbId}`);
      addon.contentUrlCache.delete(`series:${imdbId}`);
      addon.pageHtmlCache.delete(testUrl);
      addon.seriesEpisodesCache.delete(`series:${imdbId}`);
      addon.streamCache.delete(`series:${imdbId}:2:1`);
      addon.streamCache.delete(`series:${imdbId}:2:2`);
      addon.streamCache.delete(`series:${imdbId}:2:9`);
    }
  });
});

describe('New f2my fdl-* Layout (Series JSON + Movie Rows + Tags & Size)', () => {
  const cheerio = require('cheerio');

  test('formatFileSizeFromMB and normalizeFileSizeText handle GB/MB and omit missing sizes', () => {
    assert.strictEqual(addon.formatFileSizeFromMB(985), '985 MB');
    assert.strictEqual(addon.formatFileSizeFromMB(3131), '3.1 GB');
    assert.strictEqual(addon.formatFileSizeFromMB(2048), '2 GB');
    assert.strictEqual(addon.formatFileSizeFromMB(0), null);
    assert.strictEqual(addon.formatFileSizeFromMB(null), null);

    assert.strictEqual(addon.normalizeFileSizeText('۲٫۳ گیگابایت'), '2.3 GB');
    assert.strictEqual(addon.normalizeFileSizeText('۶۸۶ مگابایت'), '686 MB');
    assert.strictEqual(addon.normalizeFileSizeText('۳ گیگابایت'), '3 GB');
    assert.strictEqual(addon.normalizeFileSizeText(''), null);
  });

  test('extractSeriesStreamsFromFdlJson parses dub/sub/none tags, file sizes, and skips specials', () => {
    const fdlSeriesData = {
      base: {
        '4': 'https://cdn.example.top/yA3f/',
      },
      seasons: [
        {
          types: {
            dub: [
              { q: '1080p', spec: 'WEB-DL x264', eps: [[1, 1, 0, 1167, 50, 4, 'Series/Show/S01/Show.S01E01.1080p.Farsi.Dubbed.mkv', 1]] },
            ],
            sub: [
              { q: '720p', spec: 'WEB-DL x264', eps: [[1, 1, 0, 0, 50, 4, 'Series/Show/S01/Show.S01E01.720p.Farsi.Sub.mkv', 2]] },
            ],
            none: [
              { q: '720p', spec: 'BluRay x265 10bit', eps: [[1, 1, 0, 253, 45, 4, 'Series/Show/S01/Show.S01E01.720p.BluRay.mkv', 3]] },
            ],
          },
        },
        {
          types: {
            none: [
              { q: '360p', spec: 'x264', eps: [[0, 0, 'پشت صحنه', 4, 1, 4, 'Series/Show/Trailer.mp4', 4]] },
            ],
          },
        },
      ],
    };

    const html = `<html><body>
      <button class="fdl-season" data-season="0">فصل ۱</button>
      <button class="fdl-season" data-season="1">قسمت‌های ویژه</button>
      <script type="application/json">${JSON.stringify(fdlSeriesData)}</script>
    </body></html>`;

    const $ = cheerio.load(html);
    const episodes = addon.extractAllSeriesStreams($);
    assert.deepStrictEqual(Object.keys(episodes), ['1:1']);
    assert.strictEqual(episodes['1:1'].length, 3);

    const dub = episodes['1:1'][0];
    assert.ok(dub.name.includes('🎙️ دوبله'));
    assert.ok(dub.title.includes('💾 1.1 GB'));

    const sub = episodes['1:1'][1];
    assert.ok(sub.name.includes('📝 زیرنویس'));
    assert.ok(!sub.title.includes('💾'), 'size should be omitted when 0/missing');

    const none = episodes['1:1'][2];
    assert.ok(none.name.includes('⚠️ بدون زیرنویس'));
    assert.ok(none.title.includes('💾 253 MB'));
    assert.ok(none.title.includes('Persian-Subtitles'));
  });

  test('extractMovieStreams parses new fdl-row tabs, clean encoders, and file sizes', () => {
    const html = `<html><body>
      <div id="fdl-p-dub" class="fdl-list">
        <div class="fdl-row">
          <div><div class="fdl-spec">HDTS · x264</div><div class="fdl-sub">صدا: دوبله، انکودر 1080p</div></div>
          <div class="fdl-size">۲٫۳ گیگابایت</div>
          <div class="fdl-acts"><a class="fdl-btn fdl-main" href="https://cdn.example.top/Movie.2026.1080p.Farsi.Dubbed.mkv">دانلود</a></div>
        </div>
      </div>
      <div id="fdl-p-sub" class="fdl-list">
        <div class="fdl-row">
          <div><div class="fdl-spec">WEB-DL · x265</div><div class="fdl-sub">صدا: انگلیسی 5.1، انکودر PSA، نسخه لو رفته</div></div>
          <div class="fdl-size">۱٫۴ گیگابایت</div>
          <div class="fdl-acts"><a class="fdl-btn fdl-main" href="https://cdn.example.top/Movie.2026.1080p.WEB-DL.x265.PSA.Farsi.Sub.mkv">دانلود</a></div>
        </div>
      </div>
      <div id="fdl-p-none" class="fdl-list">
        <div class="fdl-row">
          <div><div class="fdl-spec">x264</div><div class="fdl-sub">صدا: انگلیسی 5.1، انکودر PAHE</div></div>
          <div class="fdl-size">۶۵۰ مگابایت</div>
          <div class="fdl-acts"><a class="fdl-btn fdl-main" href="https://cdn.example.top/Movie.2019.480p.PAHE.mkv">دانلود</a></div>
        </div>
      </div>
    </body></html>`;

    const $ = cheerio.load(html);
    const streams = addon.extractMovieStreams($);
    assert.strictEqual(streams.length, 3);

    assert.ok(streams[0].name.includes('🎙️ دوبله'));
    assert.ok(streams[0].title.includes('💾 2.3 GB'));
    assert.ok(!streams[0].title.includes('encoder: 1080p'));

    assert.ok(streams[1].name.includes('📝 زیرنویس'));
    assert.ok(streams[1].title.includes('encoder: PSA'));
    assert.ok(streams[1].title.includes('💾 1.4 GB'));
    assert.ok(!streams[1].title.includes('لو رفته'));

    assert.ok(streams[2].name.includes('⚠️ بدون زیرنویس'));
    assert.ok(streams[2].title.includes('encoder: PAHE'));
    assert.ok(streams[2].title.includes('💾 650 MB'));
    assert.ok(streams[2].title.includes('Persian-Subtitles'));
  });

  test('extractSiteRatings and formatRatingsLine parse IMDb, satisfaction, Metacritic, and RT percentages', () => {
    const html = `<html><body>
      <div class="row">
        <div><a href="https://www.imdb.com/title/tt1234567"><svg><use xlink:href="#icon-imdb"></use></svg><strong>7.8</strong>/10</a></div>
        <div><span class="feedback-satisfaction">92%</span></div>
        <div><svg><use xlink:href="#icon-metacritic"></use></svg> : 66%</div>
        <div><svg><use xlink:href="#icon-rotten-tomatoes"></use></svg> : --</div>
      </div>
    </body></html>`;

    const ratings = addon.extractSiteRatings(cheerio.load(html));
    assert.deepStrictEqual(ratings, {
      imdb: '7.8',
      satisfaction: 92,
      metacritic: 66,
      rottenTomatoes: null,
    });

    const line = addon.formatRatingsLine(ratings);
    assert.ok(line.includes('IMDb: 7.8/10'));
    assert.ok(line.includes('🟢 F2M: 92%'));
    assert.ok(line.includes('Metacritic: 66%'));
    assert.ok(!line.includes('RT:'));

    // toCatalogMeta appends cached satisfaction/Metacritic/RT ratings
    addon.setSiteRatingsCache('tt7777777', {
      imdb: '8.1',
      satisfaction: 95,
      metacritic: 74,
      rottenTomatoes: 88,
    });
    try {
      const meta = addon.toCatalogMeta({
        _kind: 'post',
        imdb_id: 'tt7777777',
        title: 'Rated Indian Movie',
        type: 'post',
        url: '/1/rated-indian-movie/',
        year: 2026,
        rating: 8.1,
      }, 'movie');
      assert.ok(meta.description.includes('🟢 F2M: 95%'));
      assert.ok(meta.description.includes('Metacritic: 74%'));
      assert.ok(meta.description.includes('RT: 88%'));
    } finally {
      addon.siteRatingsCache.delete('tt7777777');
    }
  });
});

describe('Quick-Search Catalog Expansion', () => {
  test('expands all 9 catalogs while preserving homepage order and deduplicating', () => {
    const parsedCatalogs = {
      'persian-streams-movies-updated': [
        { id: 'tt0000001', type: 'movie', name: 'Homepage Movie' },
      ],
    };

    const quickSearchByPath = new Map([
      ['/1/homepage-movie/', { _kind: 'post', imdb_id: 'tt0000001', title: 'Homepage Movie', type: 'post', url: '/1/homepage-movie/', year: 2026, rating: 6.5, votes: 100, modified_at: 500, is_dubbled: true, country_ids: [74922], genres_ids: [] }],
      ['/2/top-2026-high/', { _kind: 'post', imdb_id: 'tt0000002', title: 'Top 2026 High', type: 'post', url: '/2/top-2026-high/', year: 2026, rating: 8.9, votes: 5000, modified_at: 300, is_dubbled: false, country_ids: [74924], genres_ids: [] }],
      ['/3/top-2026-mid/', { _kind: 'post', imdb_id: 'tt0000003', title: 'Top 2026 Mid', type: 'post', url: '/3/top-2026-mid/', year: 2026, rating: 7.4, votes: 1000, modified_at: 400, is_dubbled: true, country_ids: [], genres_ids: [] }],
      ['/4/old-dubbed/', { _kind: 'post', imdb_id: 'tt0000004', title: 'Old Dubbed', type: 'post', url: '/4/old-dubbed/', year: 2022, rating: 8.2, votes: 2000, modified_at: 600, is_dubbled: true, country_ids: [], genres_ids: [] }],
      ['/series/global-show/', { _kind: 'post', imdb_id: 'tt1000001', title: 'Global Show', type: 'series', url: '/series/global-show/', year: 2026, modified_at: 700, country_ids: [74924], genres_ids: [49160] }],
      ['/series/korean-show/', { _kind: 'post', imdb_id: 'tt1000002', title: 'Korean Show', type: 'series', url: '/series/korean-show/', year: 2026, modified_at: 650, country_ids: [addon.KOREA_COUNTRY_ID], genres_ids: [49160] }],
      ['/series/turkish-show/', { _kind: 'post', imdb_id: 'tt1000003', title: 'Turkish Show', type: 'series', url: '/series/turkish-show/', year: 2026, modified_at: 620, country_ids: [addon.TURKEY_COUNTRY_ID], genres_ids: [49160] }],
      ['/series/anime-show/', { _kind: 'post', imdb_id: 'tt1000004', title: 'Anime Show', type: 'series', url: '/series/anime-show/', year: 2026, modified_at: 610, country_ids: [74928], genres_ids: [49173, addon.ANIME_GENRE_ID] }],
      ['/series/western-cartoon/', { _kind: 'post', imdb_id: 'tt1000006', title: 'Western Cartoon', type: 'series', url: '/series/western-cartoon/', year: 2026, modified_at: 600, country_ids: [74924], genres_ids: [49173] }],
    ]);

    const result = addon.expandHomepageCatalogsWithQuickSearch(parsedCatalogs, quickSearchByPath);

    assert.deepStrictEqual(
      result['persian-streams-movies-updated'].map(m => m.id),
      ['tt0000001', 'tt0000004', 'tt0000003', 'tt0000002']
    );
    assert.deepStrictEqual(
      result['persian-streams-movies-top'].map(m => m.id),
      ['tt0000002', 'tt0000003', 'tt0000001']
    );
    assert.deepStrictEqual(
      result['persian-streams-movies-indian'].map(m => m.id),
      ['tt0000001']
    );
    assert.deepStrictEqual(
      result['persian-streams-movies-dubbed'].map(m => m.id),
      ['tt0000004', 'tt0000001', 'tt0000003']
    );
    assert.deepStrictEqual(
      result['persian-streams-series-updated'].map(m => m.id),
      ['tt1000001', 'tt1000002', 'tt1000003', 'tt1000004', 'tt1000006']
    );
    assert.deepStrictEqual(
      result['persian-streams-series-global'].map(m => m.id),
      ['tt1000001', 'tt1000006']
    );
    assert.deepStrictEqual(
      result['persian-streams-series-korean'].map(m => m.id),
      ['tt1000002']
    );
    assert.deepStrictEqual(
      result['persian-streams-series-turkish'].map(m => m.id),
      ['tt1000003']
    );
    assert.deepStrictEqual(
      result['persian-streams-anime'].map(m => m.id),
      ['tt1000004']
    );
  });
});
