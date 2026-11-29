const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const siteUrl = (process.env.PUBLIC_SITE_URL || '').replace(/\/+$/, '');

if (!token || !secret || !siteUrl) {
  console.error('Set TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, and PUBLIC_SITE_URL before registering the webhook.');
  process.exit(1);
}

if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
  console.error('TELEGRAM_WEBHOOK_SECRET must be 32-256 letters, numbers, underscores, or hyphens.');
  process.exit(1);
}

const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    url: `${siteUrl}/api/telegram/webhook`,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query']
  })
});

const result = await response.json();
if (!response.ok || !result.ok) {
  console.error(`Telegram webhook registration failed: ${result.description || response.status}`);
  process.exit(1);
}

console.log(`Telegram webhook registered for ${siteUrl}/api/telegram/webhook.`);
