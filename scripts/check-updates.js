import { createClient } from "@supabase/supabase-js";
import { extractChapters, fetchDirect } from "../lib/parser.js";
import { formatReminderMessage, sendMessage } from "../lib/telegram.js";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const FLARESOLVERR_URL = process.env.FLARESOLVERR_URL || "http://localhost:8191/v1";

// Workflow dispatch inputs (empty on scheduled cron runs)
const RUN_MODE = (process.env.RUN_MODE || "cron").trim(); // cron | manual | init
const FILTER_CHAT_ID = (process.env.TARGET_CHAT_ID || "").trim();
const FILTER_TARGET_ID = (process.env.TARGET_ID || "").trim();

const DIRECT_CONCURRENCY = 5;
const TELEGRAM_PACING_MS = 1200;

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// FlareSolverr session helpers (reusing 1 browser session is 2-3x faster for 100+ URLs)
async function createFlareSession() {
  try {
    const res = await fetch(FLARESOLVERR_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmd: "sessions.create" }),
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();
    if (data.status === "ok" && data.session) {
      console.log(`FlareSolverr session created: ${data.session}`);
      return data.session;
    }
  } catch (err) {
    console.warn("Could not create FlareSolverr session (will use stateless requests):", err.message);
  }
  return null;
}

async function destroyFlareSession(sessionId) {
  if (!sessionId) return;
  try {
    await fetch(FLARESOLVERR_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmd: "sessions.destroy", session: sessionId }),
      signal: AbortSignal.timeout(15000),
    });
    console.log(`FlareSolverr session destroyed: ${sessionId}`);
  } catch {
    // ignore cleanup errors
  }
}

async function fetchViaFlareSolverr(url, sessionId) {
  const payload = {
    cmd: "request.get",
    url,
    maxTimeout: 60000,
    ...(sessionId ? { session: sessionId } : {}),
  };

  const res = await fetch(FLARESOLVERR_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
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

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function runner() {
    while (nextIdx < items.length) {
      const current = nextIdx++;
      results[current] = await worker(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

async function processScrapedResult(url, subscribers, parsed, stats) {
  const now = new Date().toISOString();

  if (!parsed || !parsed.latest) {
    console.warn(`  ⚠️ Could not extract free chapter from ${url}`);
    stats.failedUrls.push(url);
    return;
  }

  const { title: scrapedTitle, chapters, latest, skippedLocked } = parsed;

  for (const sub of subscribers) {
    const displayTitle = sub.title || scrapedTitle || url;

    // 1. First-time baseline setup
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

      // /track Cloudflare fallback (mode=init) ဆိုရင် Telegram ဆီ တန်းအကြောင်းပြန်ပေးမယ်
      if (RUN_MODE === "init") {
        const lockNote =
          skippedLocked > 0 ? `\n🔒 Locked/Coin chapter ${skippedLocked} ခုကို ဖယ်ထားပါတယ်။` : "";
        await sendMessage(
          BOT_TOKEN,
          sub.chat_id,
          [
            `✅ ချိတ်ဆက်ပြီးပါပြီ! (ID: ${sub.id})`,
            `📌 Title: ${displayTitle}`,
            `📖 Latest Free Chapter: Ch. ${latest.chapter}${lockNote}`,
            `🔗 ${url}`,
          ].join("\n")
        );
        await sleep(TELEGRAM_PACING_MS);
      }
      continue;
    }

    // 2. Find all new free chapters strictly greater than last_chapter (Mass Release support)
    const newChapters = chapters.filter((ch) => ch.chapter > sub.last_chapter);

    if (newChapters.length > 0) {
      const newest = newChapters[newChapters.length - 1];
      console.log(
        `  🚀 NEW CHAPTERS for ${displayTitle}: ${sub.last_chapter} -> ${newest.chapter} (${newChapters.length} ch)`
      );

      const text = formatReminderMessage(displayTitle, newChapters, url);
      const sent = await sendMessage(BOT_TOKEN, sub.chat_id, text);

      if (sent.ok) {
        stats.notifiedCount++;
        await supabase
          .from("tracked_manhwas")
          .update({
            title: displayTitle,
            last_chapter: newest.chapter,
            last_checked_at: now,
          })
          .eq("id", sub.id);
      } else {
        console.error(`  ❌ Telegram send failed for chat ${sub.chat_id}:`, sent.description);
      }

      await sleep(TELEGRAM_PACING_MS);
    } else {
      await supabase
        .from("tracked_manhwas")
        .update({
          ...(sub.title ? {} : { title: displayTitle }),
          last_checked_at: now,
        })
        .eq("id", sub.id);
    }
  }
}

async function main() {
  console.log(
    `Starting check | mode=${RUN_MODE} | chat=${FILTER_CHAT_ID || "ALL"} | target_id=${
      FILTER_TARGET_ID || "ALL"
    }`
  );

  let query = supabase.from("tracked_manhwas").select("*").order("id", { ascending: true });
  if (FILTER_CHAT_ID) query = query.eq("chat_id", FILTER_CHAT_ID);
  if (FILTER_TARGET_ID && /^\d+$/.test(FILTER_TARGET_ID)) {
    query = query.eq("id", Number(FILTER_TARGET_ID));
  }

  const { data: rows, error } = await query;
  if (error) {
    console.error("Failed to fetch tracked_manhwas:", error);
    process.exit(1);
  }

  if (!rows || rows.length === 0) {
    console.log("No tracked manhwas matched query.");
    if (RUN_MODE === "manual" && FILTER_CHAT_ID) {
      await sendMessage(BOT_TOKEN, FILTER_CHAT_ID, "📭 စစ်ဆေးစရာ Manhwa မရှိသေးပါဘူး။");
    }
    return;
  }

  // Deduplicate URLs across chats so each unique URL is scraped only once
  const groupedByUrl = new Map();
  for (const row of rows) {
    if (!groupedByUrl.has(row.url)) groupedByUrl.set(row.url, []);
    groupedByUrl.get(row.url).push(row);
  }

  const uniqueUrls = Array.from(groupedByUrl.keys());
  console.log(`Checking ${uniqueUrls.length} unique URL(s) (${rows.length} subscription(s))...`);

  const stats = {
    checkedCount: uniqueUrls.length,
    notifiedCount: 0,
    failedUrls: [],
  };

  // Phase 1: Fast parallel direct fetch (concurrency = 5)
  const flareQueue = [];
  await runWithConcurrency(uniqueUrls, DIRECT_CONCURRENCY, async (url) => {
    const direct = await fetchDirect(url, 12000);
    if (direct.ok) {
      const parsed = extractChapters(direct.html, url);
      if (parsed.latest) {
        console.log(
          `[Direct OK] ${url} -> Ch. ${parsed.latest.chapter} (skipped locked: ${parsed.skippedLocked})`
        );
        await processScrapedResult(url, groupedByUrl.get(url), parsed, stats);
        return;
      }
      console.log(`[Direct 200 -> FlareSolverr queue] No free chapters parsed: ${url}`);
    } else {
      console.log(`[Direct failed: ${direct.reason} -> FlareSolverr queue] ${url}`);
    }
    flareQueue.push(url);
  });

  // Phase 2: FlareSolverr with shared browser session for Cloudflare/JS sites
  if (flareQueue.length > 0) {
    console.log(`\nProcessing ${flareQueue.length} URL(s) via FlareSolverr...`);
    const sessionId = await createFlareSession();
    try {
      for (const url of flareQueue) {
        console.log(`\n[FlareSolverr] Checking: ${url}`);
        try {
          const html = await fetchViaFlareSolverr(url, sessionId);
          const parsed = extractChapters(html, url);
          if (parsed.latest) {
            console.log(
              `  [FlareSolverr OK] Ch. ${parsed.latest.chapter} (skipped locked: ${parsed.skippedLocked})`
            );
          }
          await processScrapedResult(url, groupedByUrl.get(url), parsed, stats);
        } catch (err) {
          console.error(`  ❌ FlareSolverr error for ${url}:`, err.message);
          stats.failedUrls.push(url);
        }
        await sleep(1000);
      }
    } finally {
      await destroyFlareSession(sessionId);
    }
  }

  // Send feedback for manual /check or failed /track init
  if (RUN_MODE === "init" && FILTER_CHAT_ID && stats.failedUrls.length > 0) {
    await sendMessage(
      BOT_TOKEN,
      FILTER_CHAT_ID,
      [
        "⚠️ FlareSolverr နဲ့ စစ်ပေမယ့် Chapter နံပါတ် ဖတ်မရသေးပါ။",
        `🔗 ${stats.failedUrls[0]}`,
        "Site က Cloudflare CAPTCHA အပြင်းစားခံထားတာ သို့မဟုတ် custom HTML structure ဖြစ်နိုင်ပါတယ်။",
      ].join("\n")
    );
  }

  if (RUN_MODE === "manual" && FILTER_CHAT_ID) {
    if (stats.notifiedCount === 0) {
      const failNote =
        stats.failedUrls.length > 0
          ? `\n⚠️ ဖတ်မရတဲ့ link ${stats.failedUrls.length} ခု ရှိပါတယ်။`
          : "";
      await sendMessage(
        BOT_TOKEN,
        FILTER_CHAT_ID,
        `✅ Manhwa ${stats.checkedCount} ခု စစ်ပြီးပါပြီ — Chapter အသစ် မထွက်သေးပါ။${failNote}`
      );
    } else {
      await sendMessage(
        BOT_TOKEN,
        FILTER_CHAT_ID,
        `✅ Manhwa ${stats.checkedCount} ခု စစ်ပြီးပါပြီ — Update အသစ် ${stats.notifiedCount} ခု ပို့ပေးလိုက်ပါပြီ။`
      );
    }
  }

  console.log(
    `\nFinished | checked=${stats.checkedCount} | notified=${stats.notifiedCount} | failed=${stats.failedUrls.length}`
  );
}

main();
