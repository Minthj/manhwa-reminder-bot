import * as cheerio from "cheerio";
import { createClient } from "@supabase/supabase-js";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const FLARESOLVERR_URL = process.env.FLARESOLVERR_URL || "http://localhost:8191/v1";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isCloudflareBlocked(status, html = "") {
  if ([403, 429, 503].includes(status)) return true;
  const lower = html.toLowerCase();
  return (
    lower.includes("<title>just a moment...</title>") ||
    lower.includes("cf-browser-verification") ||
    lower.includes("attention required! | cloudflare") ||
    lower.includes("challenge-platform")
  );
}

async function fetchDirect(url) {
  try {
    const res = await fetch(url, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(15000),
    });
    const html = await res.text();
    if (isCloudflareBlocked(res.status, html)) {
      return { ok: false, reason: `Blocked (${res.status})` };
    }
    if (!res.ok) {
      return { ok: false, reason: `HTTP ${res.status}` };
    }
    return { ok: true, html };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

async function fetchViaFlareSolverr(url) {
  const res = await fetch(FLARESOLVERR_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      cmd: "request.get",
      url,
      maxTimeout: 60000,
    }),
    signal: AbortSignal.timeout(70000),
  });

  if (!res.ok) {
    throw new Error(`FlareSolverr HTTP ${res.status}`);
  }

  const data = await res.json();
  if (data.status !== "ok" || !data.solution?.response) {
    throw new Error(`FlareSolverr failed: ${data.message || "Unknown error"}`);
  }

  return data.solution.response;
}

function extractTitle($, fallbackUrl) {
  const candidates = [
    $("h1").first().text().trim(),
    $('meta[property="og:title"]').attr("content")?.trim(),
    $("title").text().trim(),
  ].filter(Boolean);

  if (candidates.length === 0) return fallbackUrl;

  // Site နာမည် suffix တွေ ရှင်းမယ် (ဥပမာ "Nano Machine - Asura Scans")
  return candidates[0].replace(/\s*[-|–—]\s*(asura|scans|comic|manga|manhwa|read).*$/i, "").trim();
}

function getSeriesSlug(pageUrl) {
  try {
    const parts = new URL(pageUrl).pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] || "";
    // Asura လို နောက်ဆုံးမှာ random hash ပါတတ်တဲ့ slug (e.g. nano-machine-a1b2c3d4) ကို အဓိက စာသားယူမယ်
    return last.replace(/-[a-f0-9]{6,}$/i, "").toLowerCase();
  } catch {
    return "";
  }
}

function parseChapterNumber(text, href) {
  const textMatch = text.match(/(?:chapter|ch\.?|ep\.?)\s*(\d+(?:\.\d+)?)/i);
  if (textMatch) return parseFloat(textMatch[1]);

  const hrefMatch = href.match(/(?:chapter|ch|ep)[-_\/](\d+(?:\.\d+)?)/i);
  if (hrefMatch) return parseFloat(hrefMatch[1]);

  return null;
}

function extractLatestChapter(html, pageUrl) {
  const $ = cheerio.load(html);
  const title = extractTitle($, pageUrl);
  const slug = getSeriesSlug(pageUrl);

  const collectCandidates = (root, requireSlugMatch) => {
    const found = [];
    root.find("a[href]").each((_, el) => {
      const href = $(el).attr("href") || "";
      const text = $(el).text().replace(/\s+/g, " ").trim();
      const lowerHref = href.toLowerCase();

      if (requireSlugMatch && slug && !lowerHref.includes(slug)) {
        return;
      }

      const chapterNum = parseChapterNumber(text, href);
      if (chapterNum !== null && !Number.isNaN(chapterNum)) {
        let absUrl = pageUrl;
        try {
          absUrl = new URL(href, pageUrl).href;
        } catch {
          // ignore invalid relative url
        }
        found.push({ chapter: chapterNum, chapterUrl: absUrl });
      }
    });
    return found;
  };

  // Pass 1: Series slug ပါတဲ့ link တွေကို အရင်ရှာမယ် (Sidebar တခြား Manhwa တွေနဲ့ မမှားအောင်)
  let candidates = collectCandidates($.root(), true);

  // Pass 2: တချို့ site တွေက chapter URL မှာ slug မပါဘဲ ID ပဲပါတတ်လို့ sidebar/nav ဖယ်ပြီး ပြန်ရှာမယ်
  if (candidates.length === 0) {
    $("aside, nav, footer, header, .sidebar, .popular, .related, #sidebar").remove();
    candidates = collectCandidates($.root(), false);
  }

  if (candidates.length === 0) {
    return { title, latest: null };
  }

  // Chapter နံပါတ် အကြီးဆုံးကို ယူမယ်
  candidates.sort((a, b) => b.chapter - a.chapter);
  return { title, latest: candidates[0] };
}

async function scrapeManhwa(url) {
  // Tier 1: Fast direct fetch
  const direct = await fetchDirect(url);
  if (direct.ok) {
    const parsed = extractLatestChapter(direct.html, url);
    if (parsed.latest) {
      console.log(`  [Direct OK] Latest Ch: ${parsed.latest.chapter}`);
      return parsed;
    }
    console.log("  [Direct 200 but no chapters found -> Fallback to FlareSolverr]");
  } else {
    console.log(`  [Direct failed: ${direct.reason} -> Fallback to FlareSolverr]`);
  }

  // Tier 2: FlareSolverr (Cloudflare bypass + JS rendering)
  const fsHtml = await fetchViaFlareSolverr(url);
  const parsed = extractLatestChapter(fsHtml, url);
  if (parsed.latest) {
    console.log(`  [FlareSolverr OK] Latest Ch: ${parsed.latest.chapter}`);
  } else {
    console.log("  [FlareSolverr OK but chapter selector matched nothing]");
  }
  return parsed;
}

async function sendTelegramReminder(chatId, title, chapter, link) {
  const message = `${title} Chapter ${chapter} အသစ်ထွက်ပါပြီ မင်မင်တို့\n\n🔗 ${link}`;

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: message,
    }),
  });

  const data = await res.json();
  if (!data.ok) {
    console.error(`  Telegram error for chat ${chatId}:`, data.description);
  }
  return data.ok;
}

async function main() {
  const { data: rows, error } = await supabase
    .from("tracked_manhwas")
    .select("*")
    .order("id", { ascending: true });

  if (error) {
    console.error("Failed to fetch tracked_manhwas:", error);
    process.exit(1);
  }

  if (!rows || rows.length === 0) {
    console.log("No tracked manhwas found.");
    return;
  }

  // URL တူတဲ့ row တွေကို စုပြီး ၁ ခါပဲ scrape လုပ်မယ်
  const groupedByUrl = new Map();
  for (const row of rows) {
    if (!groupedByUrl.has(row.url)) groupedByUrl.set(row.url, []);
    groupedByUrl.get(row.url).push(row);
  }

  console.log(`Checking ${groupedByUrl.size} unique manhwa URL(s)...`);

  for (const [url, subscribers] of groupedByUrl.entries()) {
    console.log(`\nChecking: ${url}`);
    try {
      const { title: scrapedTitle, latest } = await scrapeManhwa(url);

      if (!latest) {
        console.warn(`  ⚠️ Could not extract chapter from ${url}`);
        continue;
      }

      for (const sub of subscribers) {
        const displayTitle = sub.title || scrapedTitle || url;
        const now = new Date().toISOString();

        // First-time baseline check (အဟောင်းတွေကို spam မပို့ဘဲ လက်ရှိ chapter ကို မှတ်ထားမယ်)
        if (sub.last_chapter === null) {
          await supabase
            .from("tracked_manhwas")
            .update({
              title: displayTitle,
              last_chapter: latest.chapter,
              last_checked_at: now,
            })
            .eq("id", sub.id);
          console.log(`  📌 Baseline set for chat ${sub.chat_id}: ${displayTitle} Ch. ${latest.chapter}`);
          continue;
        }

        // Chapter အသစ်ထွက်လာရင် Remind ပို့မယ်
        if (latest.chapter > sub.last_chapter) {
          console.log(`  🚀 NEW CHAPTER! ${displayTitle}: ${sub.last_chapter} -> ${latest.chapter}`);
          const sent = await sendTelegramReminder(
            sub.chat_id,
            displayTitle,
            latest.chapter,
            latest.chapterUrl || url
          );

          if (sent) {
            await supabase
              .from("tracked_manhwas")
              .update({
                title: displayTitle,
                last_chapter: latest.chapter,
                last_checked_at: now,
              })
              .eq("id", sub.id);
          }
        } else {
          await supabase
            .from("tracked_manhwas")
            .update({ last_checked_at: now })
            .eq("id", sub.id);
        }
      }
    } catch (err) {
      console.error(`  ❌ Error checking ${url}:`, err.message);
    }

    // Target site တွေ rate-limit မထိအောင် ခဏနားမယ်
    await sleep(1500);
  }

  console.log("\nDone checking all manhwas.");
}

main();
