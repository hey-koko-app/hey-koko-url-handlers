# hey-koko-url-handlers

Per-site article-extraction adapters for [hey-koko](https://github.com/zhengxwen/hey-koko)'s
news-feeds feature. One `*.js` file per site, all under **`handlers/`** (repo root keeps only
docs); the hey-koko server loads every `*.js` in `~/.hey-koko/url-handlers/` at startup, so
symlink that path to this repo's `handlers/` directory:

```bash
git clone https://github.com/zhengxwen/hey-koko-url-handlers ~/Documents/Codes/Repository/hey-koko-url-handlers
ln -s ~/Documents/Codes/Repository/hey-koko-url-handlers/handlers ~/.hey-koko/url-handlers
```

Restart the hey-koko server to (re)load handlers. The startup log confirms what got loaded:

```
[feeds] loaded 2 external site handler(s) from /Users/you/.hey-koko/url-handlers
```

A broken file is warned and skipped — it never crashes the server. A handler here **wins over
a built-in** for the same host (logged loudly), so you can hot-fix a built-in without touching
the main repo.

## File contract

Each `*.js` file exports a **factory** receiving the SDK (recommended), or a plain object if it
needs no SDK. One file may define multiple hosts. `www.` is stripped from host keys; a bare
registrable domain (`example.com`) also matches its subdomains as a fallback.

```js
// handlers/blog.example.com.js
module.exports = (sdk) => ({
  "blog.example.com": {
    name: "example",          // optional — defaults to this file's basename; shown in the ✅ tooltip
    browserUA: true,          // optional — use a real Chrome UA for EVERY fetch to this host
    needsTrafilatura: false,  // optional — true = block this feed when the trafilatura sidecar is missing

    // Provide ONE of these (or both):

    // wp-json sites — receives the raw wp-json post object (with _embedded etc).
    async extractPost(post, url, ctx) { /* ... */ },

    // full-HTML sites — receives the fetched page HTML (may be null if the fetch failed)
    // plus ctx.contentHtml = the RSS <content:encoded> body when the feed carried one.
    async extractPage(html, url, ctx) { /* ... */ },

    // OPTIONAL archive enumerator — declare when the site's generic backfill channels
    // are absent or truncated (no wp-json, no sitemap, RSS clamped to N items).
    // See "Deep backfill" below.
    async listPage(page, ctx) { /* ... */ },
  },
});
```

`ctx`: `{ signal, images, contentHtml?, apiBase? }` — pass `ctx.signal` through to sdk calls so
user-cancelled jobs abort promptly.

**Return value** (both handler kinds), or `null` to let hey-koko fall back to its generic
wp-json/trafilatura paths:

```js
{
  text,           // markdown body; image refs as ![](image_N.ext)
  images,         // [{ name: "image_1.jpg", base64, mime }]
  meta: { author, tags, categories },   // strings / string arrays
  title,
  publishedAt,    // "YYYY-MM-DD"
  publishedTime,  // "HH-MM-SS" or "" when the source had no clock component
}
```

## Deep backfill: `listPage`

Backfill normally rides one of hey-koko's generic channels (wp-json → paged feed → sitemap).
When a site offers none of them — e.g. Cision MediaRoom newsrooms, whose RSS is clamped to 10
items and ignores paging params — a handler can walk the archive itself:

```js
// 1-based page index. Return items:[] once past the end.
async listPage(page, ctx) {
  const r = await sdk.politeFetch(`https://news.example.com/archive?offset=${(page - 1) * 100}`,
    { timeoutMs: 25000, signal: ctx && ctx.signal });
  if (!r.ok) return { items: [] };
  // parse the listing …
  return {
    items,           // [{ url, title?, publishedAt?, publishedTime?, excerpt?, contentHtml? }]
    total,           // optional, approximate is fine — sizes the progress bar / confirm dialog (约 N)
    hasMore,         // optional — false ends the walk without fetching the trailing empty page
  };
}
```

Declaring `listPage` makes the feed's backfill channel `handler`; each yielded item then goes
through the exact same extraction path as an RSS item (your `extractPage`/`extractPost` does the
work). The engine handles resume (page cursor persists across interrupts), the seen-set (already
imported URLs are skipped, so re-runs are cheap), and a repeat-page clamp guard (a site that
ignores the offset past its end terminates cleanly). A handler installed **after** a feed was
already subscribed upgrades that feed's stored channel automatically on its next backfill.
Polling is unaffected — new articles still come from the RSS feed; `listPage` is backfill-only.
A `listPage`-only entry (no extract hook) is allowed; its items extract via trafilatura.

See `handlers/news.abbvie.com.js` for a complete real example (2300+ article archive, 100 per page,
date parsed from the URL slug, total derived from the pagination's largest offset).

## SDK

The only stable contract surface. Adding fields is free; signature changes get coordinated with
this repo.

| member | what it is |
| --- | --- |
| `extractArticleWithImages(html, url, cap, signal)` | Layout-preserving converter for **clean body fragments** (WP `content.rendered` / RSS `content:encoded`): keeps images in position with captions, rewrites YouTube iframes to 📺 links. Returns `{ text, images }`. |
| `extractArticle(html, url, cap, signal, heroUrl?, extraImageUrls?)` | trafilatura **full-page** extraction (favor_recall). Returns `{ text, images, meta }`. Throws `TrafilaturaUnavailable` when the Python sidecar is missing. |
| `politeFetch(url, opts)` | Rate-limited fetch: per-host serialization + 429/503/403 backoff + per-host UA. **Use this for anything bulk/backfill.** `opts`: `{ timeoutMs, retries, signal, minGapMs }`. |
| `fetchPageHtml(url, signal)` | Plain single-page fetch (poll one-offs). Returns HTML or `null`. |
| `metaContent(html, prop)` | One `<meta property|name=… content=…>` value, both attribute orders, entity-decoded. |
| `decodeEntities(s)` / `stripCdata(s)` | HTML entity decode / `<![CDATA[…]]>` unwrap. |
| `toDateTime(s)` | Any date string → `{ date: "YYYY-MM-DD", time: "HH-MM-SS" | "" }` (UTC; time only when the source carried a clock). |
| `imgFileKey(u)` | Image-URL → normalized filename key (strips query, CDN proxy paths, WP `-WxH` thumb suffixes). Use to dedupe a hero against body images served through a resize proxy. |
| `NEWS_IMAGE_CAP` | Per-article image download cap (8). |
| `BROWSER_UA` | The Chrome UA string served when `browserUA: true`. |

## Patterns that work (learned on the built-ins)

- **WordPress with open wp-json** → you probably don't need a handler at all; hey-koko's generic
  WordPress path already handles it. Pin one only for provenance (✅ badge) or overrides.
- **WordPress with locked REST** (401 `rest_forbidden`) → `extractPage` + `browserUA: true`;
  take the **body from `ctx.contentHtml`** (RSS `content:encoded`) via `extractArticleWithImages`
  — full-page trafilatura silently drops wp-caption/lazy body images. Hero from `og:image`,
  dek from `og:description`, date from `article:published_time`. See the `microsoft` built-in.
- **Bulk fetching** → always `politeFetch` with a `minGapMs` (1500+ for bot-walled hosts), never
  raw fetch loops — a 2000-article backfill will trip Akamai/Cloudflare otherwise.
- Return `null` (not a half-empty object) when the body is genuinely missing, so hey-koko's
  fallback chain can try the full page.
