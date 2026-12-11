# Manhwa Chapter Reminder Bot (v2)

Vercel (Webhook) + Supabase (PostgreSQL) + GitHub Actions (Direct Parallel Fetch + FlareSolverr Session Reuse) သုံးထားတဲ့ Version 2 Bot ဖြစ်ပါတယ်။

## v2 New Features
- **Auto Title + Instant Chapter Detection on `/track`** (Direct fetch ရတဲ့ site ဆို 2-3s အတွင်း ပြန်ဖြေမယ်၊ Cloudflare site ဆို GitHub Actions FlareSolverr ကို auto လှမ်းနှိုးပြီး ~30-45s အတွင်း ပြန်ပို့ပေးမယ်)
- **Mass Release Support**: တစ်ပြိုင်တည်း အပိုင်းများစွာ ထွက်ရင် Chapter list အစုံ (links အပါအဝင်) တစ်စောင်တည်း ပို့ပေးမယ်
- **Locked / Coin Chapter Filter**: Coin, VIP, Premium, Locked, Early Access countdown ပါတဲ့ chapter တွေကို ဖယ်ထုတ်ပေးမယ်
- **Fixed Chapter Parsing**: `href` URL ကို ဦးစားပေးဖတ်ပြီး HTML tag တွေကြား space ခြားဖတ်တာမို့ `24510` လို ဂဏန်းကပ်မှားတဲ့ bug မဖြစ်တော့ပါ
- **100+ Manhwa Ready**: `/list` Pagination (15 items/page), Direct concurrency (5), FlareSolverr session reuse, Telegram 429 rate-limit auto-retry
- **Scheduled 4x/day + On-Demand `/check`**: မြန်မာစံတော်ချိန် 9:30 AM, 2:30 PM, 7:30 PM, 11:30 PM Auto run + ကိုယ်စစ်ချင်ချိန် `/check` သို့မဟုတ် `/check <ID>`

## v2 Upgrade Checklist
1. GitHub မှာ Fine-grained Personal Access Token (PAT) ထုတ်ပါ (`manhwa-reminder-bot` repo တစ်ခုတည်းအတွက် **Actions: Read and write** permission ပေးပါ)။
2. Vercel Environment Variables မှာ အသစ် ၂ ခု ထပ်ထည့်ပါ:
   - `GITHUB_TOKEN` = အပေါ်က Fine-grained PAT
   - `GITHUB_REPO` = `Minthj/manhwa-reminder-bot`
3. Local folder ထဲမှာ v2 ဖိုင်တွေ အစားထိုးပြီး `npm install` run ကာ GitHub ပေါ် push တင်ပါ။
4. Telegram မှာ `/setchapter 1 265` (သို့) `/check` နဲ့ စမ်းသပ်ပါ။

## Bot Commands
- `/track <url>` — Manhwa အသစ်ထည့်ရန် (Auto Name + Latest Chapter)
- `/track <url> | <Title>` — ကိုယ်တိုင်နာမည်သတ်မှတ်ပြီး ထည့်ရန်
- `/list [page]` — စာရင်းကြည့်ရန် (ဥပမာ `/list 2`)
- `/check` — လက်ရှိ chat ထဲက Manhwa အားလုံး အခုချက်ချင်းစစ်ရန်
- `/check <ID>` — ID တစ်ခုတည်းကို အမြန်စစ်ရန်
- `/rename <ID> <New Title>` — နာမည်ပြောင်းရန်
- `/setchapter <ID> <Number>` — `last_chapter` ပြင်ရန်
- `/untrack <ID or URL>` — စာရင်းမှ ဖျက်ရန်
