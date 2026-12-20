# SG Food Deals Bot

Automated daily Singapore food promo digest sent straight to Telegram via **free GitHub Actions** (pure Python, no API keys needed except Telegram).

## Quick Setup (5 minutes)

### 1. Create a Telegram Bot
1. Open Telegram, search for **`@BotFather`**, and send `/newbot`.
2. Copy your **Bot Token**.
3. Open your new bot and click **Start** (send `hi`).
4. Open `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` in your browser and copy the `"id"` inside `"chat"`.

### 2. Put it on GitHub (Free)
1. Create a free repo at [github.com](https://github.com) (e.g., `deals_bot`, Private or Public).
2. Either upload the files in this folder OR give your repo URL to Antigravity to push it for you.
3. In your repo: **Settings → Secrets and variables → Actions → New repository secret**:
   - `TELEGRAM_BOT_TOKEN` → your bot token
   - `TELEGRAM_CHAT_ID` → your chat ID

### 3. Test it!
Go to the **Actions** tab → **Daily SG Food Deals** → **Run workflow**.
After that, it runs automatically every day at **9:00 AM SGT** (edit the cron line in `.github/workflows/daily_deals.yml` to change the time).

## Sources & Optional Add-Ons
- **`sources.json`**: Auto-scrapes `telegram_channels` and `rss_feeds`. Keeps `instagram_watchlist` and `facebook_watchlist` as manual reference lists.
- **`config.json`** (all extra add-ons are optional toggles):
  - `min_price` / `max_price` / `include_unpriced`: custom price range
  - `group_sizes`: `["single", "double", "family"]`
  - `time_slots`: `["breakfast", "lunch", "tea", "dinner", "supper", "all-day"]`
  - `date_filter`: `"all"`, `"today"`, `"tomorrow"`, or `"YYYY-MM-DD"`
  - `dedupe_across_channels`: `true` (merges duplicate promos across sources)
  - `round_robin_sources`: `true` (balances deals evenly across sources)
  - `mrt_locations`: `[]` (leave empty for all, or add e.g. `["Bugis", "Orchard"]`)
  - `bank_cards`: `[]` (leave empty for all, or add e.g. `["DBS", "UOB"]`)

## Local Preview
```powershell
python fetch_deals.py --dry-run
python fetch_deals.py --dry-run --date today
python fetch_deals.py --dry-run --date tmr
python fetch_deals.py --dry-run --date 2026-12-25
```
