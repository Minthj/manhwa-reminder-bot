# Manhwa Chapter Reminder Bot

Vercel (Webhook) + Supabase (PostgreSQL) + GitHub Actions (Smart Direct Fetch + FlareSolverr) သုံးထားတဲ့ Manhwa Update Reminder Telegram Bot ဖြစ်ပါတယ်။

## Setup Steps

1. **Supabase**: `supabase.sql` ကို Supabase SQL Editor မှာ run ပါ။
2. **Install Lockfile**: Local folder ထဲမှာ `npm install` run ပြီး `package-lock.json` ထွက်လာအောင်လုပ်ပါ။
3. **GitHub Secrets**: Repo `Settings -> Secrets and variables -> Actions` မှာ ထည့်ပါ:
   - `TELEGRAM_BOT_TOKEN`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. **Vercel Deploy**: Repo ကို import လုပ်ပြီး Environment Variables ထည့်ပါ:
   - `TELEGRAM_BOT_TOKEN`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `TELEGRAM_WEBHOOK_SECRET`
5. **Set Telegram Webhook**:
   ```bash
   curl -X POST "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url":"https://<YOUR_VERCEL_DOMAIN>/api/webhook","secret_token":"<YOUR_WEBHOOK_SECRET>","allowed_updates":["message","channel_post"]}'
   ```

## Bot Commands
- `/track <url>` — Manhwa အသစ်ထည့်ရန်
- `/track <url> | <Title>` — ကိုယ်တိုင်နာမည်သတ်မှတ်ပြီး ထည့်ရန်
- `/list` — Track ထားတဲ့ စာရင်းကြည့်ရန်
- `/untrack <ID or URL>` — စာရင်းမှ ဖျက်ရန်
