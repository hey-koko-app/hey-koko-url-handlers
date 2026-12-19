// The Keyword — Google's official blog (blog.google). NOT WordPress: it runs Google's
// in-house "Uniblog" CMS (Wagtail-flavoured, images on storage.googleapis.com/gweb-uniblog-*).
// Verified 2026-07-08:
//   • Feed: https://blog.google/rss/ — the homepage has no <link rel="alternate"> (so
//     og-style auto-discovery finds nothing), but discoverFeedUrl's /rss fallback resolves it,
//     and siteUrl below prefills the /rss/ URL in the 📰 panel's ✅-sites picker. 20 items,
//     RFC-822 pubDate WITH time, per-item <category> + a custom
//     <author xmlns:author><name> — but parseFeed reads NEITHER author nor category, and there
//     is NO <content:encoded>: the RSS carries only a hero <img> + one-line excerpt. So the
//     body MUST come from the fetched page (ctx.contentHtml is always empty here).
//   • Honest bot UA gets 200 on both /rss/ and article pages → no browserUA.
//   • Two page templates, both cleanly sliceable → the LAYOUT-PRESERVING built-in keeps images
//     in position, NO trafilatura needed (needsTrafilatura:false):
//       – full article: <div … data-component="uni-article-body"> wrapping <div class="module--text">
//         paragraph modules + inline <img>, preceded by an audio-player-tts "listen to article"
//         block and followed by a newsletter signup + "POSTED IN" tag list (all chrome we cut);
//       – short post:  <div class="short-post-page__post"> wrapping a single
//         <div slot='uni-short-post-description-slot'><div class="rich-text">.
//   • Meta comes off the page, not the RSS: og:title (clean article title), og:image (hero),
//     <meta name="article-author"> (+ JSON-LD author fallback), JSON-LD datePublished (full ISO —
//     better than the date-only article:published_time), and the <… uni-blog-article-tags__tags-list>
//     anchors ("Photos", "Google Research") for categories.

module.exports = (sdk) => {
  // Balanced <div> span starting at the tag `open` matched — returns [start,end) into `h`.
  function divSpan(h, open) {
    const start = open.index;
    const rx = /<div\b|<\/div/gi;
    rx.lastIndex = open.index + open[0].length;
    let depth = 1, m;
    while ((m = rx.exec(h))) { depth += m[0].charAt(1) === "/" ? -1 : 1; if (!depth) return [start, m.index]; }
    return [start, h.length];
  }

  // Slice the readable article body out of a Uniblog page: find the body wrapper (full-article
  // then short-post), snap the start to the enclosing <div> of the first real content module
  // (skips the leading audio-player), cut the tail at the first chrome marker, drop <audio>/scripts.
  const START = [/<div[^>]*class="[^"]*\bmodule--text\b[^"]*"/i, /<div[^>]*uni-short-post-description-slot/i, /<div[^>]*class="rich-text"/i];
  const END = ["audio-player-tts", "newsletter", "POSTED IN", "uni-blog-article-tags", "uni-post-tags", "uni-article-recirculation"];
  function bodyFragment(html) {
    const h = String(html || "");
    let wrap = "";
    for (const rx of [/<div[^>]*data-component="uni-article-body"[^>]*>/i, /<div[^>]*class="[^"]*\bshort-post-page__post\b[^"]*"[^>]*>/i]) {
      const m = rx.exec(h);
      if (m) { const [s, e] = divSpan(h, m); wrap = h.slice(s, e); break; }
    }
    if (!wrap) return "";
    let cs = wrap.length;
    for (const rx of START) { const m = rx.exec(wrap); if (m && m.index < cs) cs = m.index; }
    let f = wrap.slice(cs === wrap.length ? 0 : cs);
    let ce = f.length;
    for (const mk of END) { const i = f.indexOf(mk); if (i > 0 && i < ce) ce = i; }
    f = f.slice(0, ce)
      .replace(/<audio[\s\S]*?<\/audio>/gi, " ")
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      // Uniblog serves body images at their DISPLAY size — quote cards/maps arrive as
      // `…EW4A_inline.width-100.format-webp.webp` (a 1.5 KB thumbnail); the same URL at a bigger
      // width is the full-res rendition (verified: width-1000 → 67 KB). Bump every rendition so
      // that IF a body image imports it isn't a postage stamp. NOTE: today body images do NOT
      // import — GCS serves these .webp renditions with Content-Type application/octet-stream,
      // and hey-koko's downloader keeps only `image/*` responses, so body figures degrade to
      // ［图片］ placeholders. The HERO (og:image, a .png served as image/png) imports fine and is
      // the image that matters. This bump is future-proofing for if the downloader ever sniffs
      // magic bytes / trusts the extension for octet-stream.
      .replace(/\.width-\d+\.format-/gi, ".width-1000.format-");
    // FLATTEN the module nesting: a roundup ("…AI news in June") is many sibling <div
    // class="module--text"> blocks, and extractArticleWithImages' single-densest-block picker
    // keeps only ONE of them (dropping the rest). Stripping the wrapper <div>s collapses the
    // whole body into one flat run of <p>/<img>/<figure>/<h2> (the caller wraps it in one
    // <article> so there is nothing to discard). Prose/link/image tags are untouched.
    return f.replace(/<\/?div[^>]*>/gi, " ");
  }

  // "POSTED IN" tag list → category names. Anchor on the real <ul …tags-list> ELEMENT, not the
  // `.uni-blog-article-tags__tags-list>li{…}` CSS rule that also carries the class name.
  function categories(html) {
    const m = /<ul[^>]*\buni-blog-article-tags__tags-list\b[^>]*>([\s\S]*?)<\/ul>/i.exec(String(html || ""));
    const region = m ? m[1] : "";
    const cats = [...region.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((a) => sdk.decodeEntities(a[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
      .filter(Boolean);
    return [...new Set(cats)].slice(0, 8);
  }

  function authorOf(html) {
    const a = sdk.metaContent(html, "article-author");
    if (a) return a;
    const j = /"author"\s*:[\s\S]{0,80}?"name"\s*:\s*"([^"]+)"/i.exec(String(html || ""));
    return j ? sdk.decodeEntities(j[1]).trim() : "";
  }

  function publishedOf(html) {
    const j = /"datePublished"\s*:\s*"([^"]+)"/i.exec(String(html || ""));
    return sdk.toDateTime((j && j[1]) || sdk.metaContent(html, "article:published_time") || "");
  }

  return {
    "blog.google": {
      name: "google",
      title: "google-blog",
      siteUrl: "https://blog.google/rss/",

      async extractPage(html, url, ctx) {
        html = html || "";
        if (!html) return null; // no content:encoded to fall back on — let the upstream page path try
        const cap = ctx && ctx.images === false ? 0 : sdk.NEWS_IMAGE_CAP;

        const frag = bodyFragment(html);
        if (!frag || frag.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length < 80) return null;

        // og:image hero as image_1, deduped against the first in-body image (both are gweb-uniblog
        // renditions of the same file — imgFileKey strips the query/size suffix so they collapse).
        const hero = sdk.metaContent(html, "og:image");
        const firstBody = (frag.match(/<img[^>]+src="([^"]+)"/i) || [])[1] || "";
        const heroDup = hero && firstBody && sdk.imgFileKey(hero) === sdk.imgFileKey(firstBody);
        const heroHtml = /^https?:\/\//i.test(hero) && !heroDup ? `<figure><img src="${hero.replace(/"/g, "%22")}"/></figure>` : "";

        // hero + body go inside ONE <article> so extractMainContentHtml keeps both (a bare leading
        // <figure> sibling would be discarded as the flat body block wins the density contest).
        const r = await sdk.extractArticleWithImages(`<article>${heroHtml}${frag}</article>`, url, cap, ctx && ctx.signal);
        if (!r.text || !r.text.trim()) return null;

        const dek = (sdk.metaContent(html, "og:description") || "").replace(/\s+/g, " ").trim();
        const body = r.text.trim();
        const text = (dek && !body.replace(/^!\[[^\]]*\]\([^)]*\)\s*/, "").trimStart().startsWith(dek.slice(0, 40)) ? `*${dek}*\n\n` : "") + body;
        const dt = publishedOf(html);
        return {
          text,
          images: r.images,
          meta: { author: authorOf(html), tags: [], categories: categories(html) },
          title: sdk.metaContent(html, "og:title"),
          publishedAt: dt.date, publishedTime: dt.time,
        };
      },
    },
  };
};
