import * as cheerio from "cheerio";

export const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

// Word-boundary regex so "block" or "clock" won't falsely trigger "lock"
const LOCK_ATTR_REGEX =
  /(?:^|[-_\s/])(locked?|coins?|premium|vip|paid|paywall|early[-_]?access|restricted|unlock|price|purchase)(?:$|[-_\s/])/i;

const LOCK_URL_REGEX =
  /(?:^javascript:|^#|\/(?:login|signin|sign-in|register|coins?|shop|store|premium|vip|subscribe|pricing|membership|unlock)(?:\/|$|\?))/i;

const LOCK_TEXT_REGEX =
  /(?:🔒|🔐|🪙|💰|\blocked\b|\bcoins?\b|\bearly\s*access\b|\bpremium\b|\bvip\s*only\b|\bunlock\b|\bfree\s*in\b|\bavailable\s*in\b|\bpublic\s*in\b)/i;

const COUNTDOWN_TEXT_REGEX =
  /\b(?:free|unlocks?|opens?|public)?\s*in\s+\d+\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?)\b/i;

export function isCloudflareBlocked(status, html = "") {
  if ([403, 429, 503].includes(status)) return true;
  const lower = html.toLowerCase();
  return (
    lower.includes("<title>just a moment...</title>") ||
    lower.includes("cf-browser-verification") ||
    lower.includes("attention required! | cloudflare") ||
    lower.includes("challenge-platform")
  );
}

export async function fetchDirect(url, timeoutMs = 12000) {
  try {
    const res = await fetch(url, {
      headers: BROWSER_HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const html = await res.text();
    if (isCloudflareBlocked(res.status, html)) {
      return { ok: false, blocked: true, reason: `Blocked (${res.status})` };
    }
    if (!res.ok) {
      return { ok: false, blocked: false, reason: `HTTP ${res.status}` };
    }
    return { ok: true, html };
  } catch (err) {
    return { ok: false, blocked: false, reason: err.message };
  }
}

// Child tag တွေ (ဥပမာ <span>Chapter 245</span><span>10</span>) ကပ်မသွားအောင် space ခြားပြီး စာသားယူမယ်
export function getSpacedText($, el) {
  const parts = [];
  $(el)
    .contents()
    .each((_, node) => {
      if (node.type === "text") {
        const t = $(node).text().trim();
        if (t) parts.push(t);
      } else if (node.type === "tag") {
        const tag = (node.name || "").toLowerCase();
        if (tag === "script" || tag === "style" || tag === "noscript") return;
        const t = getSpacedText($, node);
        if (t) parts.push(t);
      }
    });
  return parts.join(" ");
}

export function extractTitle($, fallbackUrl) {
  const candidates = [
    $("h1").first().text().replace(/\s+/g, " ").trim(),
    $('meta[property="og:title"]').attr("content")?.trim(),
    $('meta[name="twitter:title"]').attr("content")?.trim(),
    $("title").text().replace(/\s+/g, " ").trim(),
  ].filter(Boolean);

  if (candidates.length === 0) return fallbackUrl;

  // Site နာမည် suffix တွေ ရှင်းမယ် (ဥပမာ "Nano Machine - Asura Scans", "Player | Vortex Scans")
  let cleaned = candidates[0]
    .replace(
      /\s*[-|–—:]\s*(?:asura|vortex|flame|hive|reaper|luminous|demonic|rolia|void|rizz|scans?|comics?|manga|manhwa|webtoon|read\s+online).*$/i,
      ""
    )
    .replace(/^read\s+/i, "")
    .replace(/\s+(?:manhwa|manga|webtoon|comic)\s*(?:online)?$/i, "")
    .trim();

  return cleaned || candidates[0];
}

export function getSeriesSlug(pageUrl) {
  try {
    const parts = new URL(pageUrl).pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] || "";
    // Asura / Vortex လို နောက်ဆုံးမှာ random hash ပါတတ်တဲ့ slug (e.g. player-s7gyl3nz) ကို အဓိက စာသားယူမယ်
    return last.replace(/-[a-z0-9]{6,}$/i, "").toLowerCase();
  } catch {
    return "";
  }
}

function hasLockSignalInElement($, $node) {
  if (!$node || !$node.length) return false;

  const attrs = [
    $node.attr("class"),
    $node.attr("id"),
    $node.attr("aria-label"),
    $node.attr("title"),
    $node.attr("data-status"),
    $node.attr("data-locked"),
    $node.attr("data-premium"),
    $node.attr("data-coin"),
    $node.attr("data-price"),
  ]
    .filter(Boolean)
    .join(" ");

  if ($node.attr("data-locked") === "true" || $node.attr("data-premium") === "true") {
    return true;
  }

  const dataPrice = Number($node.attr("data-price") || $node.attr("data-coin") || 0);
  if (!Number.isNaN(dataPrice) && dataPrice > 0) {
    return true;
  }

  if (attrs && LOCK_ATTR_REGEX.test(attrs)) {
    return true;
  }

  // Check icons/images/badges inside this element
  let iconLocked = false;
  $node.find("svg, i, img, span, div").each((_, child) => {
    const $c = $(child);
    const cAttrs = [
      $c.attr("class"),
      $c.attr("aria-label"),
      $c.attr("title"),
      $c.attr("alt"),
      $c.attr("src"),
      $c.attr("data-icon"),
    ]
      .filter(Boolean)
      .join(" ");

    if (cAttrs && LOCK_ATTR_REGEX.test(cAttrs)) {
      iconLocked = true;
      return false;
    }

    // Check inline SVG <title> tags (e.g. <svg><title>Locked</title></svg>)
    if ((child.name || "").toLowerCase() === "svg") {
      const svgTitle = $c.find("title").text().trim();
      if (svgTitle && LOCK_ATTR_REGEX.test(svgTitle)) {
        iconLocked = true;
        return false;
      }
    }
  });

  return iconLocked;
}

// Locked / Coin / Premium / Early-Access chapter ဟုတ်/မဟုတ် စစ်ခြင်း
export function isLockedChapter($, el, href, text) {
  if (!href || LOCK_URL_REGEX.test(href.trim())) return true;
  if (LOCK_TEXT_REGEX.test(text) || COUNTDOWN_TEXT_REGEX.test(text)) return true;

  const $el = $(el);
  if (hasLockSignalInElement($, $el)) return true;

  // Immediate row wrapper (e.g. <li> or single-chapter <div>) ကိုပဲ စစ်မယ်
  // Chapter အများကြီး စုထားတဲ့ container ကြီးကို မစစ်မိအောင် <a> အရေအတွက် <= 2 ဖြစ်မှ စစ်မယ်
  const $parent = $el.parent();
  if ($parent.length && $parent.find("a[href]").length <= 2) {
    const parentText = getSpacedText($, $parent);
    if (LOCK_TEXT_REGEX.test(parentText) || COUNTDOWN_TEXT_REGEX.test(parentText)) {
      return true;
    }
    if (hasLockSignalInElement($, $parent)) {
      return true;
    }
  }

  return false;
}

export function parseChapterNumber(text, href, pageUrl) {
  // 1. URL (href) ကို အရင်ဦးစားပေးဖတ်မယ် (UI ဂဏန်း/date တွေနဲ့ မရောအောင်)
  try {
    const pathname = new URL(href, pageUrl).pathname;
    const hrefMatches = [
      ...pathname.matchAll(
        /(?:^|[\/_-])(?:chapter|ch|ep|episode)[-_\/](?:0*)(\d+(?:\.\d+)?)(?=$|[\/_-])/gi
      ),
    ];
    if (hrefMatches.length > 0) {
      return parseFloat(hrefMatches[hrefMatches.length - 1][1]);
    }
  } catch {
    // ignore URL parse error and fall back to text
  }

  // 2. URL မှာ chapter နံပါတ်မပါတဲ့ site တွေအတွက် space ခြားထားတဲ့ text ကနေ ဖတ်မယ်
  const textMatch = text.match(/(?:chapter|ch\.?|ep\.?|episode)\s*#?\s*(\d+(?:\.\d+)?)(?!\d)/i);
  if (textMatch) return parseFloat(textMatch[1]);

  return null;
}

export function extractChapters(html, pageUrl) {
  const $ = cheerio.load(html);
  const title = extractTitle($, pageUrl);
  const slug = getSeriesSlug(pageUrl);

  const collectCandidates = (root, requireSlugMatch) => {
    const byChapter = new Map();
    let skippedLocked = 0;

    root.find("a[href]").each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      if (!href) return;

      const text = getSpacedText($, el);
      const lowerHref = href.toLowerCase();

      if (requireSlugMatch && slug && !lowerHref.includes(slug)) {
        return;
      }

      const chapterNum = parseChapterNumber(text, href, pageUrl);
      if (chapterNum === null || Number.isNaN(chapterNum)) return;

      // Absurdly large parsed numbers (e.g. timestamp/ID misparse) guard
      if (chapterNum > 10000) return;

      if (isLockedChapter($, el, href, text)) {
        skippedLocked++;
        return;
      }

      let absUrl = pageUrl;
      try {
        absUrl = new URL(href, pageUrl).href;
      } catch {
        // keep pageUrl fallback
      }

      if (!byChapter.has(chapterNum)) {
        byChapter.set(chapterNum, { chapter: chapterNum, chapterUrl: absUrl });
      }
    });

    const chapters = Array.from(byChapter.values()).sort((a, b) => a.chapter - b.chapter);
    return { chapters, skippedLocked };
  };

  // Pass 1: Series slug ပါတဲ့ link တွေကို အရင်ရှာမယ် (Sidebar တခြား Manhwa တွေနဲ့ မမှားအောင်)
  let result = collectCandidates($.root(), true);

  // Pass 2: Chapter URL မှာ slug မပါတဲ့ site တွေအတွက် sidebar/nav ဖယ်ပြီး ပြန်ရှာမယ်
  if (result.chapters.length === 0) {
    $("aside, nav, footer, header, .sidebar, .popular, .related, .trending, #sidebar").remove();
    result = collectCandidates($.root(), false);
  }

  const latest = result.chapters.length > 0 ? result.chapters[result.chapters.length - 1] : null;
  return {
    title,
    chapters: result.chapters,
    latest,
    skippedLocked: result.skippedLocked,
  };
}
