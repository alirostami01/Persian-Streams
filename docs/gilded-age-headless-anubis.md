# دسترسی به لینک‌های دانلود The Gilded Age — Headless در برابر روش درست

> بررسی روی صفحه‌ی `https://www.f2my.top/series/the-gilded-age/` (شناسه‌ی IMDb در منبع: `tt4406178`)
> تاریخ بررسی: ۲۰۲۶-۱۲-۲۱

## نتیجه‌ی کوتاه

| روش | نتیجه |
|---|---|
| fetch ساده (axios/Cheerio) مستقیم از `f2my.top` | ❌ فقط صفحه‌ی چالش Anubis برمی‌گردد؛ هیچ لینکی در HTML نیست |
| مرورگر Headless روی لوکال/VPS (Playwright/Puppeteer) | ✅ ممکن است — چالش Proof-of-Work خودکار رد می‌شود و لینک‌ها در DOM حاضرند |
| مرورگر Headless داخل Cloudflare Worker (مسیر تولید افزونه) | ❌ ممکن نیست — Worker مرورگر ندارد و نباید هم داشته باشد |
| روش درست برای این پروژه | ✅ صفحه از یک fetcher عبوردهنده‌ی Anubis (پروکسی `film2med-proxy.vercel.app` که در `BASE_URL` تنظیم شده) گرفته می‌شود و افزونه با Cheerio آن را parse می‌کند؛ استخراج سریال حالا علاوه بر selectorهای قدیمی، بر اساس نام فایل (`SxxEyy`) هم کار می‌کند |

## شواهد

### ۱. صفحات HTML پشت Anubis هستند، API جست‌وجو نه

- درخواست غیرمرورگری به صفحه‌ی سریال (با سرویس واسط allOrigins) فقط پوسته‌ی چالش
  Techaro Anubis v1.28.2 را برمی‌گرداند: «در حال بررسی مرورگر شما / Checking your
  browser»، نیازمند JavaScript + کوکی + Web Worker و محاسبه‌ی Proof-of-Work
  (`/.within.website/x/cmd/anubis/...`). در این پاسخ **هیچ** لینک دانلودی وجود ندارد.
- در مقابل، `GET /quick-search?q=tt4406178` بدون مرورگر هم `200` و JSON واقعی
  برمی‌گرداند و نتیجه‌ی اول آن همین سریال است:
  `{"imdb_id":"tt4406178","title":"The Gilded Age","type":"series","url":"/series/the-gilded-age/"}`.
  پس مرحله‌ی «پیدا کردن صفحه» با HTTP ساده کار می‌کند؛ فقط واکشی خود صفحه مشکل دارد.
- `fetchPage` در `addon.js` حالا این چالش را با `isAnubisChallengePage()` تشخیص
  می‌دهد، آن را parse/کش نمی‌کند و در لاگ علت را چاپ می‌کند (قبلاً صفحه‌ی چالش
  کش می‌شد و نتیجه‌ی خالی برمی‌گشت).

### ۲. با مرورگر واقعی، صفحه کامل و لینک‌ها plain anchor هستند

دو خوانشگر مرورگری مستقل (Arena reader و Jina Reader) صفحه را کامل گرفته‌اند:

- `f2my.top` به دامنه‌ی نهایی `www.myf2ms.top` ریدایرکت می‌شود.
- باکس دانلود server-rendered است: برای هر فصل («فصل اول به اتمام رسیده»، …) چند
  گروه کیفیت («کیفیت :WEB-DL 1080p»، «انکودر : Film2Media/PSA»، …) و برای هر قسمت
  یک لینک مستقیم:
  `قسمت 01 → https://…abrtech.top/…/S01/The.Gilded.Age.S01E01.1080p.WEB-DL…mkv?v=<عدد تصادفی>`
- کلیک، لاگین یا اجرای JS اختصاصی برای ساخته‌شدن لینک‌ها لازم نیست؛ فقط باید از
  چالش Anubis رد شد. لینک‌های «پخش آنلاین» (`?playit=…&season=0&episode=0`) هم در
  صفحه هستند و نباید به‌عنوان استریم انتخاب شوند.
- پارامتر `?v=` در هر بارگذاری عوض می‌شود؛ برای dedup باید pathname ملاک باشد
  (در `worker.js` همین کار انجام می‌شود).

### ۳. چرا Headless داخل Worker نه؟

- Cloudflare Workers باینری مرورگر، Playwright یا Puppeteer ندارد؛ محدودیت CPU/حافظه
  و زمان پاسخ Stremio هم با launch مرورگر + حل PoW سازگار نیست.
  (Cloudflare Browser Rendering محصول جداگانه و پولی است و برای مسیر داغ افزونه
  توجیه ندارد.)
- Headless جای درستش **لایه‌ی fetcher** است: یک سرویس جدا (مثل همان پروکسی Vercel
  که `BASE_URL` به آن اشاره می‌کند) چالش را یک‌بار رد می‌کند، HTML را کش می‌کند و
  افزونه فقط HTTP ساده می‌زند. کوکی Anubis به IP/User-Agent همان context
  گره خورده و منقضی می‌شود؛ پس fetcher باید context مرورگر را زنده نگه دارد.

## استخراج درست لینک‌ها در افزونه

`extractSeriesStreams()` تا امروز فقط با کلاس‌های تم قدیمی کار می‌کرد
(`.download-season` ← `button[data-bs-toggle]` ← `.series-downloaditems .d-flex` ←
`a.btn-block.btn-default`). مسیر جدید، وابسته به کلاس نیست:

1. همه‌ی `<a href>`/`<a onclick="handleDownloadClick('…')">` اسکن می‌شوند.
2. فقط لینک‌هایی که پسوند رسانه‌ای (`.mkv` و…) دارند قبول‌اند — لینک‌های `?playit=`
   خودکار حذف می‌شوند.
3. نام فایل باید با فصل/قسمت درخواستی match شود (`S01E01` و … با
   `extractEpisodeMatchFromFilename`).
4. کیفیت/انکودر از نزدیک‌ترین باکس برچسب‌دار والد خوانده می‌شود و در نبود آن از
   خود نام فایل (`1080p.WEB-DL…`).

این مسیر (`extractSeriesStreamsByFilename`) فقط وقتی اجرا می‌شود که selector اصلی
نتیجه‌ای نداده باشد و قبل از fallback دایرکتوری فصل (`/S02/`) قرار دارد؛ رفتار
قبلی برای صفحات قدیمی دست‌نخورده می‌ماند. تست‌ها:
`tests/addon.test.js` ← بخش «Series Extraction From Rendered Page (The Gilded Age)».

## پیاده‌سازی انجام‌شده: `fetcher.js`

کد کامل در فایل [`../fetcher.js`](../fetcher.js) ریشه‌ی ریپو پیاده‌سازی شده است
(`npm run fetcher`): fetch ساده → تشخیص پوسته‌ی Anubis → fallback به یک
Chromium هدلسِ Playwright با context ماندگار (کوکی Anubis در همان context
می‌ماند)، صبر برای حذف UI چالش، بازگشت HTML رندرشده و کش درون‌حافظه‌ای
(پیش‌فرض ۱۵ دقیقه). به‌عنوان پروکسی سازگار با `BASE_URL` افزونه عمل می‌کند
(`/quick-search` ساده و کوتاه‌مدت کش می‌شود، صفحات HTML از مسیر مرورگر) و
حالت خط فرمان هم دارد:

```bash
npm i playwright && npx playwright install chromium   # یک بار روی هاست fetcher
node fetcher.js --url https://www.f2my.top/series/the-gilded-age/ --season 1 --episode 1
```

منطق fallback و کش و حفاظت با توکن (`FETCHER_TOKEN`) در `tests/fetcher.test.js`
تست شده است. هسته‌ی مرورگر آن همان نمونه‌ی زیر است:

## نمونه‌ی fetcher هدلس مستقل (لوکال/VPS — نه داخل Worker)

```js
// fetcher.mjs — اجرا با: node fetcher.mjs   (نیازمند: npm i playwright)
import { chromium } from 'playwright';

const url = 'https://www.f2my.top/series/the-gilded-age/';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  // storageState: 'anubis-state.json', // در صورت نگهداری کوکی بین اجراها
});
const page = await context.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

// Anubis: صبر تا چالش PoW رد شود و باکس دانلود وارد DOM شود (کلیک لازم نیست)
await page.waitForSelector('#downloads a[href*=".mkv"]', { timeout: 60_000 });

const links = await page.$$eval('#downloads a[href*=".mkv"]', (els) =>
  els.map((a) => ({ text: a.textContent.trim(), href: a.href })),
);
console.log(links.length, links[0]);
// await context.storageState({ path: 'anubis-state.json' });
await browser.close();
```

## در عمل چه چیزی را باید چک کنید

1. اگر `BASE_URL` مستقیماً `https://www.f2my.top` است، انتظار «صفحه‌ی خالی» داشته
   باشید: یا fetcher/پروکسی عبوردهنده‌ی Anubis را به‌عنوان `BASE_URL` بگذارید، یا
   نتیجه خالی است. لاگ جدید `anubis challenge detected` همین را می‌گوید.
2. اگر پروکسی `403` می‌دهد (مثلاً از بعضی شبکه‌ها/دیتاسنترها)، مشکل از parser
   نیست؛ fetcher باید روی شبکه‌ی مجاز اجرا شود.
3. روی ماشین خودتان (خارج از محیط‌های محدودشده‌ی CI) تست کنید:
   `curl -s https://www.f2my.top/series/the-gilded-age/ | grep -i anubis`
   باید پوسته‌ی چالش را نشان دهد، در حالی که اسکریپت بالا لینک‌های `.mkv` را چاپ
   می‌کند.

> نکته: سایت عمداً ضدبات است (Anubis). دور زدن چالش با حل دستی Proof-of-Work
> داخل افزونه شکننده و وابسته به نسخه‌ی Anubis/IP است؛ به همین دلیل راه‌حل این
> پروژه واگذاری واکشی به fetcher است، نه جاسازی مرورگر یا PoW-solver در افزونه.
