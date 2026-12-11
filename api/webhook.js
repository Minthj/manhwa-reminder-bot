import { createClient } from "@supabase/supabase-js";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

async function tgApi(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

async function sendMessage(chatId, text) {
  return tgApi("sendMessage", {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  });
}

// Group ထဲမှာ Admin ဟုတ်/မဟုတ် စစ်ပေးမယ် (Channel ဆိုရင် Admin ပဲ post တင်လို့ရလို့ auto pass)
async function isAuthorized(msg, isChannelPost) {
  if (isChannelPost) return true;
  const chatType = msg.chat?.type;
  if (chatType === "private") return true;

  // Anonymous Group Admin ဖြစ်နေရင်
  if (msg.sender_chat && msg.sender_chat.id === msg.chat.id) return true;
  if (!msg.from?.id) return false;

  const member = await tgApi("getChatMember", {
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

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("Manhwa Reminder Bot Webhook is running.");
  }

  // Webhook Secret စစ်ခြင်း (Fake request တွေ ကာကွယ်ဖို့)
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
    // Group မှာ /track@BotName လို ပို့လာရင် @BotName ကို ဖြုတ်ပေးမယ်
    const [rawCmd, ...restParts] = text.split(/\s+/);
    const command = rawCmd.split("@")[0].toLowerCase();
    const args = restParts.join(" ").trim();

    // 1. /start or /help
    if (command === "/start" || command === "/help") {
      await sendMessage(
        chatId,
        [
          "📚 Manhwa Chapter Reminder Bot",
          "",
          "အသုံးပြုနည်း:",
          "• /track <url> — Manhwa အသစ်ထည့်ရန်",
          "• /track <url> | <နာမည်> — ကိုယ်တိုင်နာမည်သတ်မှတ်ပြီး ထည့်ရန်",
          "• /list — လက်ရှိ track ထားတဲ့ စာရင်းကြည့်ရန်",
          "• /untrack <ID သို့မဟုတ် URL> — စာရင်းမှ ဖျက်ရန်",
        ].join("\n")
      );
      return res.status(200).json({ ok: true });
    }

    // Admin permission check
    const allowed = await isAuthorized(msg, isChannelPost);
    if (!allowed) {
      await sendMessage(chatId, "⛔ ဒီ command ကို Admin တွေပဲ သုံးခွင့်ရှိပါတယ်။");
      return res.status(200).json({ ok: true });
    }

    // 2. /track <url> [| Custom Title]
    if (command === "/track") {
      if (!args) {
        await sendMessage(
          chatId,
          "⚠️ Link ထည့်ပေးပါ။\nဥပမာ: /track https://example.com/series/nano-machine | Nano Machine"
        );
        return res.status(200).json({ ok: true });
      }

      const [rawUrl, rawTitle] = args.split("|").map((s) => s.trim());
      if (!isValidHttpUrl(rawUrl)) {
        await sendMessage(chatId, "❌ URL ပုံစံ မမှန်ပါဘူး။ https:// နဲ့ စတဲ့ link အပြည့်အစုံ ထည့်ပေးပါ။");
        return res.status(200).json({ ok: true });
      }

      // Trailing slash ညှိမယ် (Duplicate မဖြစ်အောင်)
      const cleanUrl = rawUrl.replace(/\/+$/, "");
      const customTitle = rawTitle || null;

      const { error } = await supabase.from("tracked_manhwas").upsert(
        {
          chat_id: chatId,
          url: cleanUrl,
          title: customTitle,
        },
        { onConflict: "chat_id,url" }
      );

      if (error) {
        console.error("Supabase upsert error:", error);
        await sendMessage(chatId, "❌ Database ထဲ သိမ်းရာမှာ Error တက်သွားပါတယ်။");
      } else {
        await sendMessage(
          chatId,
          `✅ Tracking စတင်လိုက်ပါပြီ!\n${customTitle ? `📌 Title: ${customTitle}\n` : ""}🔗 ${cleanUrl}\n\nနောက်တစ်ကြိမ် auto-check မှာ လက်ရှိ chapter ကို မှတ်သားပြီး အသစ်ထွက်တာနဲ့ remind လုပ်ပေးပါမယ်။`
        );
      }
      return res.status(200).json({ ok: true });
    }

    // 3. /list
    if (command === "/list") {
      const { data, error } = await supabase
        .from("tracked_manhwas")
        .select("id, title, url, last_chapter")
        .eq("chat_id", chatId)
        .order("id", { ascending: true });

      if (error) {
        await sendMessage(chatId, "❌ စာရင်းဆွဲထုတ်ရာမှာ Error တက်သွားပါတယ်။");
        return res.status(200).json({ ok: true });
      }

      if (!data || data.length === 0) {
        await sendMessage(chatId, "📭 ဒီ chat မှာ track ထားတဲ့ Manhwa မရှိသေးပါဘူး။");
        return res.status(200).json({ ok: true });
      }

      const lines = data.map((item) => {
        const name = item.title || item.url;
        const ch = item.last_chapter !== null ? `Ch. ${item.last_chapter}` : "Pending first check";
        return `${item.id}. ${name} (${ch})\n   ${item.url}`;
      });

      await sendMessage(chatId, `📋 Tracked Manhwas (${data.length}):\n\n${lines.join("\n\n")}`);
      return res.status(200).json({ ok: true });
    }

    // 4. /untrack <id or url>
    if (command === "/untrack") {
      if (!args) {
        await sendMessage(chatId, "⚠️ ဖျက်ချင်တဲ့ ID (သို့) URL ထည့်ပေးပါ။\nဥပမာ: /untrack 3");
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
        await sendMessage(chatId, "❌ ဖျက်ရာမှာ Error တက်သွားပါတယ်။");
      } else if (!data || data.length === 0) {
        await sendMessage(chatId, "⚠️ အဲ့ဒီ ID/URL ကို ဒီ chat ရဲ့ tracking list ထဲမှာ မတွေ့ပါဘူး။");
      } else {
        const removed = data[0];
        await sendMessage(chatId, `🗑️ Tracking ဖျက်လိုက်ပါပြီ: ${removed.title || removed.url}`);
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook unhandled error:", err);
    // Telegram က retry အထပ်ထပ် မပို့အောင် 200 ပဲ အမြဲပြန်ပေးရတယ်
    return res.status(200).json({ ok: true });
  }
}
