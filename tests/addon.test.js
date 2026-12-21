const { test, describe } = require('node:test');
const assert = require('node:assert');
const addon = require('../addon.js');

describe('Addon Manifest', () => {
  test('manifest includes catalog, stream, and meta resources', () => {
    assert.ok(addon.manifest.resources.includes('stream'));
    assert.ok(addon.manifest.resources.includes('catalog'));
    assert.ok(addon.manifest.resources.includes('meta'));
  });

  test('manifest defines movie and series catalogs with specified names', () => {
    assert.strictEqual(addon.manifest.catalogs.length, 2);

    const movieCatalog = addon.manifest.catalogs.find(c => c.type === 'movie');
    assert.ok(movieCatalog);
    assert.strictEqual(movieCatalog.id, 'persian-streams-movies');
    assert.strictEqual(movieCatalog.name, 'Persian Streams');

    const seriesCatalog = addon.manifest.catalogs.find(c => c.type === 'series');
    assert.ok(seriesCatalog);
    assert.strictEqual(seriesCatalog.id, 'persian-streams-series');
    assert.strictEqual(seriesCatalog.name, 'Persian Streams');
  });

  test('catalogs have search and skip extra options', () => {
    for (const catalog of addon.manifest.catalogs) {
      const extraNames = catalog.extra.map(e => e.name);
      assert.ok(extraNames.includes('search'));
      assert.ok(extraNames.includes('skip'));
    }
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
    const resp = await addon.get('catalog', 'movie', 'persian-streams-movies', { skip: 0 });
    assert.ok(resp);
    assert.ok(Array.isArray(resp.metas));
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
