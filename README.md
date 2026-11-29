# TeraWala 🚀

High-performance, modern web application and landing page to check, stream, and download TeraBox & Diskwala video links online. Built with **Astro 5**, **TypeScript**, and modern CSS.

- **Production Domain:** [terawala.in](https://terawala.in/)
- **Brand:** TeraWala

---

## ✨ Features

- ⚡ **Instant Link Validation:** Validates TeraBox (teraboxapp, 1024tera, etc.), Diskwala & Flezen share URLs in real time.
- 🎬 **In-Browser Video Preview:** Built-in interactive HTML5 video player with full playback controls and zero third-party ads.
- 🤖 **Telegram Bot Integration:** Direct handoff to official high-speed Telegram bot for uncapped MP4 downloads.
- 📱 **Mobile-First Responsive Design:** Tuned for all viewports (mobile, tablet, desktop) with dark emerald cyber aesthetics.
- 🛡️ **Edge-Ready Security:** Pre-configured security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Permissions-Policy`).
- 🔍 **Complete SEO Suite:** OpenGraph tags, Twitter cards, XML sitemaps, robots.txt, and Schema.org JSON-LD structured data (WebSite, WebApplication, BreadcrumbList, HowTo, FAQPage, Organization).
- 🤖 **AI-SEO / LLM Optimization:** Dedicated `llms.txt` and `llms-full.txt` knowledge files for Perplexity, ChatGPT, Claude, and Gemini citation.

---

## 🛠️ Tech Stack

- **Framework:** [Astro 5](https://astro.build/) (Static Output)
- **Language:** TypeScript
- **Styling:** Vanilla CSS with Design System Tokens
- **Hosting:** [Cloudflare Pages](https://pages.cloudflare.com/)

---

## 🚀 Getting Started Locally

```bash
# Install dependencies
npm install

# Start local development server
npm run dev

# Type check
npm run typecheck

# Build for production
npm run build
```

## 🤖 Telegram Downloader and Premium Bots

The Telegram setup has three provider-specific downloader bots (`Diskwala_tera_bot`, `Terabox_tera_bot`, and `Flezenterabot`) plus the Premium/payment bot (`Terawala_premium_bot`). Downloader bots detect supported Diskwala, Flezen, and TeraBox links and route a link to the matching bot when it was sent to the wrong one. Downloads and Premium access are keyed by Telegram user ID; website login/account linking is not required for Telegram Premium. Free users can submit 2 links daily and queue up to 2 active links; Premium subscriptions bought through Razorpay apply across all three downloader bots and allow a 20-link queue. Plans are ₹29/3 days, ₹49/7 days, ₹79/15 days, and ₹149/30 days.

On `/start`, each downloader bot sends the welcome banner and a persistent Quick Menu with Plan, My Queue, Support, and Premium actions. `/help` sends the help image and provider-specific instructions. The Premium bot displays the current Telegram subscription and sends a single-use, fixed-amount Razorpay UPI QR for the selected plan. Users can check payment status or cancel the QR in Telegram; the signed Razorpay `qr_code.credited` webhook activates the subscription automatically. Razorpay QR Codes are an account-level feature and may need to be enabled by Razorpay Support. Until `TELEGRAM_SUPPORT_GROUP_URL` is configured, Support Group opens the contact page. The `assets/telegram-welcome.png` image is sent directly by the local bot.

The VPS deployment uses the official Telegram Bot API server in local mode. This is required for Telegram uploads up to 2 GB. Downloaded temporary files are removed from the VPS after sending, and the bot schedules the Telegram message for deletion after one hour. Folder links are traversed using the provider's page and directory metadata, up to each user's queue/file limit; validate this with a real provider folder link before relying on it.

### Run on your PC first (no Docker or VPS)

The local Python process uses Telegram's hosted Bot API. It supports the queue and regular downloads; files over 20 MB are returned as download links. The 2-GB upload feature is for a later VPS setup.

1. Make sure Python 3 is installed. In PowerShell, from the repository folder, set the non-secret settings for one downloader bot:

   ```powershell
   $env:BOT_ROLE = "flezen"
   $env:TELEGRAM_BOT_USERNAME = "Flezenterabot"
   $env:FLEZEN_BOT_USERNAME = "Flezenterabot"
   $env:DISKWALA_BOT_USERNAME = "Diskwala_tera_bot"
   $env:TERABOX_BOT_USERNAME = "Terabox_tera_bot"
   $env:PREMIUM_BOT_USERNAME = "Terawala_premium_bot"
   $env:PUBLIC_SUPABASE_URL = "https://fyjeyhrkuuuxxwhjnhov.supabase.co"
   $env:PUBLIC_SITE_URL = "https://terawala.in"
   python telegram_bot.py
   ```

   To run another downloader bot, use a separate terminal and set `BOT_ROLE` and `TELEGRAM_BOT_USERNAME` to `diskwala`/`Diskwala_tera_bot` or `terabox`/`Terabox_tera_bot`, then run the script there. The Premium bot is hosted by the Cloudflare Worker and must not be polled locally.
2. The script prompts for the selected bot token and Supabase service-role key with hidden input. Enter them only in your local terminal. Keep each terminal open while testing; stopping a process stops that bot's replies.
3. The queue and Telegram-only subscriptions use Supabase. Run the updated `supabase_telegram_bot.sql` in your Supabase SQL editor before testing the downloader bots and Premium activation.
4. If Telegram reports a webhook conflict, stop any old poller first, then run `python telegram_bot.py --delete-webhook` once and start `python telegram_bot.py` again. Do not run a webhook and polling process for the same bot token. Do not run `--logout-from-cloud` for this PC test.
5. To test folder pagination, configure the same random `TELEGRAM_RESOLVER_SECRET` in the Cloudflare Worker and your local PowerShell session. Without it, single-file links work, but additional folder pages are rejected.

### Prepare a VPS later (optional)

1. Use an always-on Ubuntu VPS. A 2-vCPU, 4-GB-RAM, 80-GB-SSD plan is a reasonable starting point; allow for temporary disk space when multiple bots download large files.
2. Install Docker Engine and the Docker Compose plugin on the VPS.
3. Copy this repository to the VPS and create a private `.env` from `.env.example`. The template contains placeholders only. Set:
   - `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from your own `my.telegram.org` account.
   - The Diskwala, TeraBox, and Flezen bot tokens/usernames and the Premium bot token from BotFather.
   - A newly rotated `SUPABASE_SERVICE_ROLE_KEY`. Never paste secrets into chat or commit `.env`.
   - A random `TELEGRAM_RESOLVER_SECRET` of at least 32 characters. Set the same value as a Cloudflare Worker secret and in the VPS `.env`; it protects folder pagination from public resolver calls. Generate locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
4. In the Supabase SQL editor, run `supabase_security_hardening.sql`, then `supabase_referrals.sql`, and then `supabase_telegram_bot.sql`. Re-run both referral and Telegram SQL files when their sales-attribution migration changes. Sales partners share their dashboard's Telegram deep link; a buyer must start the bot from that link, and verified Telegram-bot Premium payments earn the referring partner 30%. Partners use `/sales-dashboard/`; Super Admins use `/admin/` for full platform management, including partner access and withdrawal requests. Apply the SQL before deploying the Worker changes.
5. In Razorpay, request UPI QR Codes API access if it is not already enabled. Configure the signed `qr_code.credited` webhook event to `https://<worker-host>/api/payment/webhook`. Keep the Razorpay Test/Live API ID and Secret paired. Apply the Supabase SQL migration and deploy the Worker code before testing direct Telegram payments.
6. Before moving each bot from Telegram's hosted Bot API, stop its webhook/poller and run these once from a trusted terminal with that bot's token set locally:

   ```powershell
   python telegram_bot.py --delete-webhook
   python telegram_bot.py --logout-from-cloud
   ```

   Do not set `TELEGRAM_API_BASE_URL` for those two one-time commands; they must reach Telegram's hosted API. Do not run a Cloudflare webhook and a polling process for the same token.
7. Start only the roles whose BotFather accounts are configured:

   ```sh
   docker compose --profile flezen up -d --build
   docker compose --profile terabox up -d
   docker compose --profile diskwala up -d
   ```

   The first command builds the local Telegram Bot API server. It can take several minutes. Only the API server is exposed to the private Docker network; do not publish port 8081 publicly.
8. The Premium bot uses the Cloudflare Worker webhook; do not start a polling process for that same token. Keep the Worker `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` configured and set the matching `TELEGRAM_BOT_USERNAME`. Configure all three downloader usernames as Worker variables and in the VPS `.env`.

Use the corresponding `docker compose --profile <role> logs -f bot-<role>` command to inspect logs. Do not run multiple pollers for the same bot token. The website and its Cloudflare Worker remain separate; configure the provider resolver credentials there, not in the bot containers.

The Cloudflare Worker hosts the Premium/payment bot; the three downloader bots run as separate Python polling services on the VPS. Do not configure webhook and polling for the same Telegram bot token. For small local tests without the local Bot API server, the Python downloader can return temporary resolver links instead of uploading large files.

### Paid Render deployment for all downloader bots

The root `render.yaml` Blueprint runs the Local Telegram Bot API server and the Diskwala, TeraBox, and Flezen pollers in one paid Docker background worker. They share `/data`, so do not split them into separate Render services or expose port 8081. The Blueprint attaches a 20 GB persistent disk and uses the `1c-2g` plan; Render compute and disk are billed separately from the workspace subscription.

Create a Render Blueprint from the repository root and provide the prompted Telegram API ID/hash, all three downloader bot tokens, Supabase service-role key, and `TELEGRAM_RESOLVER_SECRET` as Render environment secrets. Keep `START_BOTS=false` for the first deployment; this starts the Local Bot API server but leaves pollers stopped. Stop the corresponding local pollers before moving their tokens. For bots still on Telegram's hosted Bot API, remove any webhook and call `--logout-from-cloud` immediately before enabling the Render pollers; do not repeat that operation for a bot already migrated to local mode. Then set `START_BOTS=true` in Render and redeploy. Never run the same bot token from both environments.

The Render stack calls the secret-protected `/api/telegram/resolve` endpoint. Deploy the matching Cloudflare Worker code and configure the same `TELEGRAM_RESOLVER_SECRET` there first. In Cloudflare, skip only Browser Integrity Check for `POST /api/telegram/resolve`; the endpoint validates the resolver secret, and the normal application rate limit remains enabled. Do not skip other security products or share the secret.

## ☁️ Deploy to Cloudflare Pages

### Option 1: Git Integration (Recommended)
1. In Cloudflare Dashboard, navigate to **Workers & Pages** > **Create application** > **Pages** > **Connect to Git**.
2. Select repository: `wizzling1-bit/DiskwalaVideo`.
3. Set build configuration:
   - **Framework preset:** `Astro`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Environment Variable:** `NODE_VERSION: 20` (or `22`)
4. Set custom domain: `terawala.in`.
5. Click **Save and Deploy**.

### Option 2: Wrangler CLI
```bash
npm run deploy
```
