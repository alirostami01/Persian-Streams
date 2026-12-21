const { test, describe } = require('node:test');
const assert = require('node:assert');
const fetcher = require('../fetcher.js');

const ANUBIS_HTML = `<html><head><title>Film2Media</title></head><body>
  <h1>در حال بررسی مرورگر شما</h1>
  <p>Checking your browser... Proof of Work.</p>
  <script id="anubis-main" src="/.within.website/x/cmd/anubis/main.mjs"></script>
  </body></html>`;

const REAL_HTML = `<html><body><div id="downloads">
  <h3>فصل اول به اتمام رسیده</h3>
  <a href="https://www.f2my.top/series/the-gilded-age/?playit=abc&season=0&episode=0">پخش آنلاین</a>
  <a href="https://cdn.example.top/yA3f/Series/The.Gilded.Age/S01/The.Gilded.Age.S01E01.1080p.WEB-DL.Film2Media.mkv?v=111">قسمت 01</a>
  <a href="https://cdn.example.top/yA3f/Series/The.Gilded.Age/S02/The.Gilded.Age.S02E03.720p.WEB-DL.Film2Media.mkv?v=222">قسمت 03</a>
</div></body></html>`;

const QUICK_SEARCH_JSON = JSON.stringify([
  { imdb_id: 'tt4406178', title: 'The Gilded Age', type: 'series', url: '/series/the-gilded-age/' },
]);

describe('Anubis Challenge Detection (fetcher)', () => {
  test('detects the PoW challenge shell', () => {
    assert.strictEqual(fetcher.isAnubisChallengeHtml(ANUBIS_HTML), true);
  });

  test('does not flag the real rendered page', () => {
    assert.strictEqual(fetcher.isAnubisChallengeHtml(REAL_HTML), false);
    assert.strictEqual(fetcher.isAnubisChallengeHtml(''), false);
    assert.strictEqual(fetcher.isAnubisChallengeHtml(null), false);
  });
});

describe('fetchUpstreamHtml fallback logic', () => {
  test('plain fetch is used when the page is served directly', async () => {
    let browserCalls = 0;
    const result = await fetcher.fetchUpstreamHtml('https://www.f2my.top/quick-search?q=tt4406178', {
      plainFetch: async () => ({ status: 200, html: QUICK_SEARCH_JSON, contentType: 'application/json', finalUrl: 'https://www.f2my.top/quick-search?q=tt4406178' }),
      browserFetchHtml: async () => {
        browserCalls += 1;
        return REAL_HTML;
      },
    });
    assert.strictEqual(result.via, 'plain');
    assert.strictEqual(result.html, QUICK_SEARCH_JSON);
    assert.strictEqual(browserCalls, 0);
  });

  test('browser fallback is used when plain fetch hits the Anubis shell', async () => {
    let browserTarget = null;
    const result = await fetcher.fetchUpstreamHtml('https://www.f2my.top/series/the-gilded-age/', {
      plainFetch: async () => ({ status: 200, html: ANUBIS_HTML, contentType: 'text/html; charset=utf-8', finalUrl: 'https://www.f2my.top/series/the-gilded-age/' }),
      browserFetchHtml: async (target) => {
        browserTarget = target;
        return REAL_HTML;
      },
    });
    assert.strictEqual(result.via, 'browser');
    assert.strictEqual(result.html, REAL_HTML);
    assert.strictEqual(browserTarget, 'https://www.f2my.top/series/the-gilded-age/');
  });

  test('browser fallback is also used on non-200 plain responses', async () => {
    const result = await fetcher.fetchUpstreamHtml('https://www.f2my.top/series/the-gilded-age/', {
      plainFetch: async () => ({ status: 403, html: 'Forbidden', contentType: 'text/html', finalUrl: 'https://www.f2my.top/series/the-gilded-age/' }),
      browserFetchHtml: async () => REAL_HTML,
    });
    assert.strictEqual(result.via, 'browser');
  });
});

describe('extractMediaLinks', () => {
  test('returns direct media links with parsed season/episode and skips playit links', () => {
    const links = fetcher.extractMediaLinks(REAL_HTML);
    assert.strictEqual(links.length, 2);
    assert.ok(links.every((l) => l.href.includes('.mkv')));
    assert.ok(links.every((l) => !l.href.includes('playit')));
    assert.deepStrictEqual(
      links.map((l) => [l.season, l.episode]),
      [
        [1, 1],
        [2, 3],
      ],
    );
  });
});

describe('Fetcher HTTP server (BASE_URL proxy behaviour)', () => {
  async function withServer(deps, fn) {
    const server = fetcher.createFetcherServer(deps);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      return await fn(base);
    } finally {
      server.close();
    }
  }

  test('series page goes through the browser fallback once, then is cached; quick-search stays plain', async () => {
    let browserCalls = 0;
    let plainCalls = 0;
    const deps = {
      upstreamBaseUrl: 'https://www.f2my.top',
      plainFetch: async (url) => {
        plainCalls += 1;
        if (url.includes('/quick-search')) {
          return { status: 200, html: QUICK_SEARCH_JSON, contentType: 'application/json; charset=utf-8', finalUrl: url };
        }
        return { status: 200, html: ANUBIS_HTML, contentType: 'text/html; charset=utf-8', finalUrl: url };
      },
      browserFetchHtml: async () => {
        browserCalls += 1;
        return REAL_HTML;
      },
    };

    await withServer(deps, async (base) => {
      const first = await fetch(`${base}/series/the-gilded-age/`);
      assert.strictEqual(first.status, 200);
      assert.strictEqual(first.headers.get('x-fetcher-via'), 'browser');
      assert.strictEqual(await first.text(), REAL_HTML);
      assert.strictEqual(browserCalls, 1);

      const second = await fetch(`${base}/series/the-gilded-age/`);
      assert.strictEqual(second.headers.get('x-fetcher-cache'), 'hit');
      assert.strictEqual(browserCalls, 1, 'second request must come from cache, no new PoW');

      const api = await fetch(`${base}/quick-search?q=tt4406178`);
      assert.strictEqual(api.headers.get('x-fetcher-via'), 'plain');
      const data = await api.json();
      assert.strictEqual(data[0].imdb_id, 'tt4406178');
      assert.strictEqual(browserCalls, 1, 'quick-search must never need the browser');
      assert.ok(plainCalls >= 2);
    });
  });

  test('FETCHER_TOKEN protects proxied paths but not /health', async () => {
    const deps = {
      upstreamBaseUrl: 'https://www.f2my.top',
      token: 's3cret',
      plainFetch: async (url) => ({ status: 200, html: REAL_HTML, contentType: 'text/html; charset=utf-8', finalUrl: url }),
      browserFetchHtml: async () => REAL_HTML,
    };

    await withServer(deps, async (base) => {
      const health = await fetch(`${base}/health`);
      assert.strictEqual(health.status, 200);

      const denied = await fetch(`${base}/series/the-gilded-age/`);
      assert.strictEqual(denied.status, 401);

      const allowed = await fetch(`${base}/series/the-gilded-age/`, {
        headers: { 'x-fetcher-token': 's3cret' },
      });
      assert.strictEqual(allowed.status, 200);
      assert.strictEqual(await allowed.text(), REAL_HTML);
    });
  });
});

describe('parseCliArgs', () => {
  test('parses --url/--season/--episode', () => {
    const args = fetcher.parseCliArgs([
      '--url',
      'https://www.f2my.top/series/the-gilded-age/',
      '--season',
      '2',
      '--episode',
      '5',
    ]);
    assert.strictEqual(args.url, 'https://www.f2my.top/series/the-gilded-age/');
    assert.strictEqual(args.season, 2);
    assert.strictEqual(args.episode, 5);
  });
});
