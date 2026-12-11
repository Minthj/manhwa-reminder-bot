const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function tgApi(botToken, method, payload, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));

    if (data.ok) return data;

    // Telegram Rate Limit (429 Too Many Requests) auto-retry
    if (data.error_code === 429 && attempt < retries) {
      const waitSec = Number(data.parameters?.retry_after || 5);
      console.warn(`Telegram 429 rate limit hit; waiting ${waitSec}s before retry...`);
      await sleep((waitSec + 1) * 1000);
      continue;
    }

    return data;
  }

  return { ok: false, description: "Max retries exceeded" };
}

export async function sendMessage(botToken, chatId, text, options = {}) {
  return tgApi(botToken, "sendMessage", {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...options,
  });
}

export function formatReminderMessage(title, newChapters, seriesUrl) {
  if (newChapters.length === 1) {
    const ch = newChapters[0];
    return `${title} Chapter ${ch.chapter} အသစ်ထွက်ပါပြီ မင်မင်တို့\n\n🔗 ${ch.chapterUrl || seriesUrl}`;
  }

  const first = newChapters[0].chapter;
  const last = newChapters[newChapters.length - 1].chapter;
  const maxLines = 15;
  const shown = newChapters.slice(0, maxLines);
  const remaining = newChapters.length - shown.length;

  const lines = [
    `${title} Chapter ${first} - ${last} (${newChapters.length} ပိုင်း) အသစ်ထွက်ပါပြီ မင်မင်တို့`,
    "",
    ...shown.map((ch) => `• Chapter ${ch.chapter}: ${ch.chapterUrl || seriesUrl}`),
  ];

  if (remaining > 0) {
    lines.push(`... နှင့် တခြား ${remaining} ပိုင်း ထပ်ရှိပါသေးတယ်`);
    lines.push(`📚 Series Link: ${seriesUrl}`);
  }

  return lines.join("\n");
}
