// AbbVie News Center (news.abbvie.com) — Cision MediaRoom platform (NOT WordPress).
// Verified 2026-07-08:
//   • RSS: /index.php?s=2429&pagetemplate=rss — 10 items, description only, NO content:encoded,
//     and it ignores paged/l/o params — useless for history. Deep backfill instead walks the HTML
//     ARCHIVE listing via listPage: /index.php?s=2429&l=100&o=<offset> pages the
//     full 2300+ release archive, exactly 100 <li class="wd_item"> per page (wd_date + wd_title>a).
//     The homepage DOES have <link rel="alternate" type="application/rss+xml"> → feed auto-discovery works.
//   • Article body: <div class="wd_body wd_news_body fr-view"> — clean PR Newswire HTML fragment
//     (nested divs/tables inside → needs balanced-div extraction, a lazy regex truncates it).
//     Fragment goes through the layout-preserving built-in → NO trafilatura needed.
//   • Cloudflare-fronted but the honest bot UA gets 200 (RSS + article pages) → no browserUA.
//   • og:image absent; og:description mirrors the RSS excerpt and is TRUNCATED ("…in...") — the body
//     already opens with the release's own bullet summary, so no dek prepend.
//   • Date: <div class="wd_date">July 06, 2026</div> (date only, no time — RSS pubDate has the time
//     and wins for feed-driven imports; this is the bare-URL fallback).
//   • Categories: <a class="wd_category_link">Product News</a> etc. — usually one.

// The wd_news_body div contains nested <div>s (PRNewswire tables/footnotes), so find its END by
// counting <div>/</div> from the opening tag. Unbalanced HTML → take the rest of the page (the
// extractor tolerates trailing junk far better than a truncated body).
function wdBody(html) {
  const m = String(html).match(/<div[^>]+class="[^"]*\bwd_news_body\b[^"]*"[^>]*>/i);
  if (!m) return "";
  const start = m.index + m[0].length;
  const rx = /<div\b|<\/div/gi;
  rx.lastIndex = start;
  let depth = 1, mm;
  while ((mm = rx.exec(html))) {
    depth += mm[0].charAt(1) === "/" ? -1 : 1;
    if (!depth) return html.slice(start, mm.index);
  }
  return html.slice(start);
}

module.exports = (sdk) => {
  const catNames = (html) =>
    [...new Set([...String(html).matchAll(/class="[^"]*\bwd_category_link\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => sdk.decodeEntities(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
      .filter(Boolean))].slice(0, 12);

  return {
    "news.abbvie.com": {
      name: "abbvie-news",
      title: "AbbVie News",
      siteUrl: "https://news.abbvie.com/",

      // Archive enumerator ("handler" backfill channel). One fetch per 100-item listing page;
      // date parsed from the URL slug (/YYYY-MM-DD-Title — present on every release, immune to
      // the listing's display-date format), title from the wd_title anchor. total ≈ the largest
      // pagination offset + one page (upper bound — the confirm dialog shows it as 约 N).
      async listPage(page, ctx) {
        const l = 100, o = (Math.max(1, page) - 1) * l;
        const r = await sdk.politeFetch(`https://news.abbvie.com/index.php?s=2429&l=${l}&o=${o}`,
          { timeoutMs: 25000, signal: ctx && ctx.signal });
        if (!r.ok) return { items: [] };
        const html = await r.text();
        const items = [];
        for (const m of html.matchAll(/<li[^>]+class="[^"]*\bwd_item\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)) {
          const a = m[1].match(/class="[^"]*\bwd_title\b[^"]*"[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
          if (!a) continue;
          let url; try { url = new URL(sdk.decodeEntities(a[1]), "https://news.abbvie.com/").href; } catch { continue; }
          const slugDate = (url.match(/news\.abbvie\.com\/(\d{4}-\d{2}-\d{2})-/) || [])[1] || "";
          items.push({
            url,
            title: sdk.decodeEntities(a[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(),
            publishedAt: slugDate, publishedTime: "",
          });
        }
        const maxO = Math.max(0, ...[...html.matchAll(/s=2429[^"']*?[&;]o=(\d+)/gi)].map((m) => Number(m[1]) || 0));
        return { items, total: maxO ? maxO + l : 0, hasMore: items.length === l };
      },

      async extractPage(html, url, ctx) {
        html = html || "";
        // No content:encoded in this RSS — the fetched page is the only body source. A failed page
        // fetch → null → the generic trafilatura fallback upstream gets its chance.
        if (!html) return null;
        const cap = ctx && ctx.images === false ? 0 : sdk.NEWS_IMAGE_CAP;
        let frag = wdBody(html);
        if (!frag || frag.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length < 100) return null;
        // PRNewswire boilerplate: many releases end with the corporate logo as an embedded asset
        // (alt/title "AbbVie logo", file AbbVie_logo.jpg) — content-free and identical across
        // thousands of articles, so drop it BEFORE extraction (those releases then import truly
        // image-free, which matches how they read). Real photos ride the SAME
        // PRN_ImbeddedAssetReference container (verified: BOTOX campaign photo), so match the
        // logo signature, not the container. Word-ish boundaries so e.g. "biologics" in a real
        // photo's filename can't false-positive. Anchor-wrapped logos drop the whole link so no
        // empty [](…) survives into the markdown.
        const isLogo = (tag) => /(^|[\s_\-\/"'])logo([\s_\-."'?]|$)/i.test(tag);
        frag = frag
          .replace(/<a\b[^>]*>\s*(<img\b[^>]*>)\s*<\/a>/gi, (m, img) => isLogo(img) ? "" : m)
          .replace(/<img\b[^>]*>/gi, (tag) => isLogo(tag) ? "" : tag);
        const r = await sdk.extractArticleWithImages(frag, url, cap, ctx && ctx.signal);
        if (!r.text || !r.text.trim()) return null;
        const dateStr = (String(html).match(/class="[^"]*\bwd_date\b[^"]*"[^>]*>\s*([^<]+)/i) || [])[1] || "";
        const dt = sdk.toDateTime(dateStr.trim());
        return {
          text: r.text.trim(),
          images: r.images,
          meta: { author: "", tags: [], categories: catNames(html) },
          title: sdk.metaContent(html, "og:title"),
          publishedAt: dt.date, publishedTime: dt.time,
        };
      },
    },
  };
};
