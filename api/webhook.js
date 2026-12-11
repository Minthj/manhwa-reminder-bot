import { createClient } from "@supabase/supabase-js";
import { extractChapters, fetchDirect } from "../lib/parser.js";
import { sendMessage, tgApi } from "../lib/telegram.js";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_REPO = process.env.GITHUB_REPO;
const GITHUB_WORKFLOW_FILE = process.env.GITHUB_WORKFLOW_FILE || "check-manhwa.yml";

const PAGE_SIZE = 15;

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Group ထဲမှာ Admin ဟုတ်/မဟုတ် စစ်ပေးမယ် (Channel ဆိုရင် Admin ပဲ post တင်လို့ရလို့ auto pass)
async function isAuthorized(msg, isChannelPost) {
  if (isChannelPost) return true;
  const chatType = msg.chat?.type;
  if (chatType === "private") return true;

  if (msg.sender_chat && msg.sender_chat.id === msg.chat.id) return true;
  if (!msg.from?.id) return false;

  const member = await tgApi(BOT_TOKEN, "getChatMember", {
    chat_id: msg.chat.id,
    user_id: msg.from.id,
  });

  const status = member?.result?.status;
  return status === "creator" || status === "administrator";
}

function isValidHttpUrl(str) {
  try {
    const parsed = new URL(str);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function triggerGitHubWorkflow(inputs = {}) {
  if (!GITHUB_TOKEN || !GITHUB_REPO) {
    return { ok: false, reason: "GITHUB_TOKEN သို့မဟုတ် GITHUB_REPO မထည့်ရသေးပါ။" };
  }

  const url = `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${GITHUB_WORKFLOW_FILE}/dispatches`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "manhwa-reminder-bot",
      },
      body: JSON.stringify({
        ref: "main",
        inputs: {
          mode: String(inputs.mode || "manual"),
          chat_id: String(inputs.chat_id || ""),
          target_id: String(inputs.target_id || ""),
        },
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (res.status === 204) {
      return { ok: true };
    }

    const errText = await res.text();
    console.error("GitHub dispatch error:", res.status, errText);
    return { ok: false, reason: `GitHub API HTTP ${res.status}` };
  } catch (err) {
    console.error("GitHub dispatch exception:", err);
    return { ok: false, reason: err.message };
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("Manhwa Reminder Bot v2 Webhook is running.");
  }

  if (WEBHOOK_SECRET) {
    const headerSecret = req.headers["x-telegram-bot-api-secret-token"];
    if (headerSecret !== WEBHOOK_SECRET) {
      return res.status(401).json({ error: "Unauthorized" });
    }
  }

  try {
    const update = req.body;
    const isChannelPost = Boolean(update?.channel_post);
    const msg = update?.message || update?.channel_post;
    const text = msg?.text?.trim();

    if (!msg || !text || !text.startsWith("/")) {
      return res.status(200).json({ ok: true });
    }

    const chatId = String(msg.chat.id);
    const [rawCmd, ...restParts] = text.split(/\s+/);
    const command = rawCmd.split("@")[0].toLowerCase();
    const args = restParts.join(" ").trim();

    // 1. /start or /help
    if (command === "/start" || command === "/help") {
      await sendMessage(
        BOT_TOKEN,
        chatId,
        [
          "📚 Manhwa Chapter Reminder Bot (v2)",
          "",
          "အသုံးပြုနည်း:",
          "• /track <url> — Manhwa အသစ်ထည့်ရန် (Auto Name + Latest Chapter)",
          "• /track <url> | <နာမည်> — ကိုယ်တိုင်နာမည်သတ်မှတ်ပြီး ထည့်ရန်",
          "• /list [page] — Track ထားတဲ့ စာရင်းကြည့်ရန် (ဥပမာ /list 2)",
          "• /check — ဒီ chat ထဲက Manhwa အားလုံးကို အခုချက်ချင်းစစ်ရန်",
          "• /check <ID> — ID တစ်ခုတည်းကို အမြန်စစ်ရန် (ဥပမာ /check 5)",
          "• /rename <ID> <နာမည်အသစ်> — Manhwa နာမည်ပြောင်းရန်",
          "• /setchapter <ID> <နံပါတ်> — လက်ရှိ Chapter နံပါတ် ပြင်ရန်",
          "• /untrack <ID သို့မဟုတ် URL> — စာရင်းမှ ဖျက်ရန်",
        ].join("\n")
      );
      return res.status(200).json({ ok: true });
    }

    // Admin permission check
    const allowed = await isAuthorized(msg, isChannelPost);
    if (!allowed) {
      await sendMessage(BOT_TOKEN, chatId, "⛔ ဒီ command ကို Admin တွေပဲ သုံးခွင့်ရှိပါတယ်။");
      return res.status(200).json({ ok: true });
    }

    // 2. /track <url> [| Custom Title] — Hybrid Instant Check + FlareSolverr Fallback
    if (command === "/track") {
      if (!args) {
        await sendMessage(
          BOT_TOKEN,
          chatId,
          "⚠️ Link ထည့်ပေးပါ။\nဥပမာ: /track https://vortexscans.org/series/player-s7gyl3nz"
        );
        return res.status(200).json({ ok: true });
      }

      const [rawUrl, rawTitle] = args.split("|").map((s) => s.trim());
      if (!isValidHttpUrl(rawUrl)) {
        await sendMessage(
          BOT_TOKEN,
          chatId,
          "❌ URL ပုံစံ မမှန်ပါဘူး။ https:// နဲ့ စတဲ့ link အပြည့်အစုံ ထည့်ပေးပါ။"
        );
        return res.status(200).json({ ok: true });
      }

      const cleanUrl = rawUrl.replace(/\/+$/, "");
      const customTitle = rawTitle || null;

      // Fast direct fetch attempt (4.5s timeout to stay well inside Vercel 10s limit)
      let detectedTitle = customTitle;
      let detectedChapter = null;
      let skippedLocked = 0;

      const direct = await fetchDirect(cleanUrl, 4500);
      if (direct.ok) {
        const parsed = extractChapters(direct.html, cleanUrl);
        if (!detectedTitle && parsed.title) {
          detectedTitle = parsed.title;
        }
        if (parsed.latest) {
          detectedChapter = parsed.latest.chapter;
          skippedLocked = parsed.skippedLocked;
        }
      }

      const record = {
        chat_id: chatId,
        url: cleanUrl,
        title: detectedTitle,
        ...(detectedChapter !== null
          ? {
              last_chapter: detectedChapter,
              last_checked_at: new Date().toISOString(),
            }
          : {}),
      };

      const { data: savedRow, error } = await supabase
        .from("tracked_manhwas")
        .upsert(record, { onConflict: "chat_id,url" })
        .select("id, title, last_chapter")
        .single();

      if (error) {
        console.error("Supabase upsert error:", error);
        await sendMessage(BOT_TOKEN, chatId, "❌ Database ထဲ သိမ်းရာမှာ Error တက်သွားပါတယ်။");
        return res.status(200).json({ ok: true });
      }

      // Case A: Direct fetch succeeded -> instant reply with Name & Latest Chapter
      if (detectedChapter !== null) {
        const lockNote =
          skippedLocked > 0 ? `\n🔒 Locked/Coin chapter ${skippedLocked} ခုကို ဖယ်ထားပါတယ်။` : "";
        await sendMessage(
          BOT_TOKEN,
          chatId,
          [
            `✅ Tracking စတင်လိုက်ပါပြီ! (ID: ${savedRow.id})`,
            `📌 Title: ${savedRow.title || cleanUrl}`,
            `📖 Latest Free Chapter: Ch. ${detectedChapter}${lockNote}`,
            `🔗 ${cleanUrl}`,
          ].join("\n")
        );
        return res.status(200).json({ ok: true });
      }

      // Case B: Cloudflare / JS site -> trigger GitHub Actions FlareSolverr immediately
      const dispatch = await triggerGitHubWorkflow({
        mode: "init",
        chat_id: chatId,
        target_id: savedRow.id,
      });

      if (dispatch.ok) {
        await sendMessage(
          BOT_TOKEN,
          chatId,
          [
            `⏳ Tracking သိမ်းလိုက်ပါပြီ (ID: ${savedRow.id})`,
            `🛡️ Cloudflare/JS site ဖြစ်လို့ FlareSolverr နဲ့ နာမည်နဲ့ Latest Chapter ကို စစ်နေပါတယ် (~30-45 စက္ကန့်အတွင်း ပြန်ပို့ပေးပါမယ်)။`,
            `🔗 ${cleanUrl}`,
          ].join("\n")
        );
      } else {
        await sendMessage(
          BOT_TOKEN,
          chatId,
          [
            `✅ Tracking သိမ်းလိုက်ပါပြီ (ID: ${savedRow.id})`,
            `🔗 ${cleanUrl}`,
            `⚠️ Auto-trigger မရသေးပါ (${dispatch.reason}) — နောက်တစ်ကြိမ် auto-check မှာ Latest Chapter ကို မှတ်သားပေးပါမယ်။`,
          ].join("\n")
        );
      }

      return res.status(200).json({ ok: true });
    }

    // 3. /list [page] — Paginated for 100+ manhwas
    if (command === "/list") {
      const pageArg = parseInt(args, 10);
      const page = Number.isNaN(pageArg) || pageArg < 1 ? 1 : pageArg;
      const from = (page - 1) * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;

      const { data, count, error } = await supabase
        .from("tracked_manhwas")
        .select("id, title, url, last_chapter", { count: "exact" })
        .eq("chat_id", chatId)
        .order("id", { ascending: true })
        .range(from, to);

      if (error) {
        console.error("Supabase list error:", error);
        await sendMessage(BOT_TOKEN, chatId, "❌ စာရင်းဆွဲထုတ်ရာမှာ Error တက်သွားပါတယ်။");
        return res.status(200).json({ ok: true });
      }

      const total = count || 0;
      if (total === 0) {
        await sendMessage(BOT_TOKEN, chatId, "📭 ဒီ chat မှာ track ထားတဲ့ Manhwa မရှိသေးပါဘူး။");
        return res.status(200).json({ ok: true });
      }

      const totalPages = Math.ceil(total / PAGE_SIZE);
      if (page > totalPages) {
        await sendMessage(
          BOT_TOKEN,
          chatId,
          `⚠️ စာမျက်နှာ ${totalPages} အထိပဲ ရှိပါတယ်။ (/list 1 မှ /list ${totalPages} အတွင်း ရိုက်ပါ)`
        );
        return res.status(200).json({ ok: true });
      }

      const lines = data.map((item) => {
        const name = item.title || item.url;
        const ch = item.last_chapter !== null ? `Ch. ${item.last_chapter}` : "Pending";
        return `${item.id}. ${name} (${ch})`;
      });

      const footer =
        totalPages > 1
          ? `\n\n📄 Page ${page}/${totalPages} — နောက်စာမျက်နှာကြည့်ရန်: /list ${
              page < totalPages ? page + 1 : 1
            }`
          : "";

      await sendMessage(
        BOT_TOKEN,
        chatId,
        `📋 Tracked Manhwas (${total} ခု):\n\n${lines.join("\n")}${footer}`
      );
      return res.status(200).json({ ok: true });
    }

    // 4. /check [ID] — Manual on-demand update check via GitHub Actions
    if (command === "/check") {
      let targetId = "";
      if (args) {
        if (!/^\d+$/.test(args)) {
          await sendMessage(
            BOT_TOKEN,
            chatId,
            "⚠️ ဖော်မတ်မှားနေပါတယ်။\n• အကုန်စစ်ရန်: /check\n• တစ်ခုတည်းစစ်ရန်: /check 5"
          );
          return res.status(200).json({ ok: true });
        }

        const { data: exists } = await supabase
          .from("tracked_manhwas")
          .select("id, title")
          .eq("chat_id", chatId)
          .eq("id", Number(args))
          .maybeSingle();

        if (!exists) {
          await sendMessage(BOT_TOKEN, chatId, `⚠️ ID ${args} ကို ဒီ chat ရဲ့ list ထဲမှာ မတွေ့ပါဘူး။`);
          return res.status(200).json({ ok: true });
        }
        targetId = String(exists.id);
      }

      const dispatch = await triggerGitHubWorkflow({
        mode: "manual",
        chat_id: chatId,
        target_id: targetId,
      });

      if (dispatch.ok) {
        const scopeText = targetId
          ? `ID ${targetId} ကို စစ်ဆေးနေပါတယ် (~30-45 စက္ကန့် စောင့်ပေးပါ)...`
          : "ဒီ chat ထဲက Manhwa အားလုံးကို စစ်ဆေးနေပါတယ် (အရေအတွက်ပေါ်မူတည်ပြီး စက္ကန့် 30 မှ မိနစ်အနည်းငယ် ကြာနိုင်ပါတယ်)...";
        await sendMessage(BOT_TOKEN, chatId, `🔍 ${scopeText}`);
      } else {
        await sendMessage(
          BOT_TOKEN,
          chatId,
          `❌ Manual check ခေါ်မရပါ: ${dispatch.reason}\n(Vercel Environment Variables မှာ GITHUB_TOKEN နဲ့ GITHUB_REPO မှန်/မမှန် စစ်ပါ)`
        );
      }
      return res.status(200).json({ ok: true });
    }

    // 5. /rename <ID> <New Title>
    if (command === "/rename") {
      const match = args.match(/^(\d+)\s+(.+)$/);
      if (!match) {
        await sendMessage(BOT_TOKEN, chatId, "⚠️ ဥပမာ: /rename 1 Player");
        return res.status(200).json({ ok: true });
      }

      const [, idStr, newTitle] = match;
      const { data, error } = await supabase
        .from("tracked_manhwas")
        .update({ title: newTitle.trim() })
        .eq("chat_id", chatId)
        .eq("id", Number(idStr))
        .select("id, title");

      if (error) {
        await sendMessage(BOT_TOKEN, chatId, "❌ နာမည်ပြောင်းရာမှာ Error တက်သွားပါတယ်။");
      } else if (!data || data.length === 0) {
        await sendMessage(BOT_TOKEN, chatId, `⚠️ ID ${idStr} ကို မတွေ့ပါဘူး။`);
      } else {
        await sendMessage(BOT_TOKEN, chatId, `✏️ ID ${idStr} နာမည်ကို "${data[0].title}" လို့ ပြောင်းလိုက်ပါပြီ။`);
      }
      return res.status(200).json({ ok: true });
    }

    // 6. /setchapter <ID> <Number>
    if (command === "/setchapter") {
      const match = args.match(/^(\d+)\s+(\d+(?:\.\d+)?)$/);
      if (!match) {
        await sendMessage(BOT_TOKEN, chatId, "⚠️ ဥပမာ: /setchapter 1 265");
        return res.status(200).json({ ok: true });
      }

      const [, idStr, chStr] = match;
      const chNum = parseFloat(chStr);
      const { data, error } = await supabase
        .from("tracked_manhwas")
        .update({ last_chapter: chNum })
        .eq("chat_id", chatId)
        .eq("id", Number(idStr))
        .select("id, title, last_chapter");

      if (error) {
        await sendMessage(BOT_TOKEN, chatId, "❌ Chapter ပြင်ရာမှာ Error တက်သွားပါတယ်။");
      } else if (!data || data.length === 0) {
        await sendMessage(BOT_TOKEN, chatId, `⚠️ ID ${idStr} ကို မတွေ့ပါဘူး။`);
      } else {
        await sendMessage(
          BOT_TOKEN,
          chatId,
          `🔧 ${data[0].title || `ID ${idStr}`} ရဲ့ last_chapter ကို Ch. ${data[0].last_chapter} ပြောင်းလိုက်ပါပြီ။`
        );
      }
      return res.status(200).json({ ok: true });
    }

    // 7. /untrack <ID or URL>
    if (command === "/untrack") {
      if (!args) {
        await sendMessage(BOT_TOKEN, chatId, "⚠️ ဖျက်ချင်တဲ့ ID (သို့) URL ထည့်ပေးပါ။\nဥပမာ: /untrack 3");
        return res.status(200).json({ ok: true });
      }

      const isNumericId = /^\d+$/.test(args);
      let query = supabase.from("tracked_manhwas").delete().eq("chat_id", chatId);

      if (isNumericId) {
        query = query.eq("id", Number(args));
      } else {
        query = query.eq("url", args.replace(/\/+$/, ""));
      }

      const { data, error } = await query.select("id, title, url");

      if (error) {
        await sendMessage(BOT_TOKEN, chatId, "❌ ဖျက်ရာမှာ Error တက်သွားပါတယ်။");
      } else if (!data || data.length === 0) {
        await sendMessage(BOT_TOKEN, chatId, "⚠️ အဲ့ဒီ ID/URL ကို ဒီ chat ရဲ့ tracking list ထဲမှာ မတွေ့ပါဘူး။");
      } else {
        const removed = data[0];
        await sendMessage(BOT_TOKEN, chatId, `🗑️ Tracking ဖျက်လိုက်ပါပြီ: ${removed.title || removed.url}`);
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook unhandled error:", err);
    return res.status(200).json({ ok: true });
  }
}
