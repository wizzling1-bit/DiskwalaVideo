import { handleVideoResolution } from '../resolve';
import {
  getSupabaseConfig,
  isEqualSecret,
  jsonResponse,
  serviceRequest,
  sha256Hex,
  type TelegramEnv
} from './shared';

interface TelegramMessage {
  message_id: number;
  text?: string;
  chat: { id: number; type: string };
  from?: { id: number; is_bot?: boolean };
}

interface TelegramUpdate {
  message?: TelegramMessage;
}

interface TelegramFile {
  name?: string;
  filename?: string;
  size?: number | string;
  downloadUrl?: string;
  normal_dlink?: string;
  streamUrl?: string;
  stream_url?: string;
  type?: string;
}

interface TelegramContext {
  request: Request;
  env: TelegramEnv;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const FREE_DAILY_LIMIT = 5;
const TELEGRAM_URL_UPLOAD_LIMIT = 20 * 1024 * 1024;
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const MAIN_MENU = {
  keyboard: [
    [{ text: '🚀 Plan' }, { text: '📋 My Queue' }],
    [{ text: '🛟 Support' }, { text: '💎 Premium' }]
  ],
  resize_keyboard: true,
  is_persistent: true
};
const WELCOME_MENU = {
  inline_keyboard: [[
    { text: '❓ Kaise use karte hain?', callback_data: 'help' },
    { text: '🛟 Support', callback_data: 'support' }
  ]]
};

// Premium plans for Telegram bot
const TELEGRAM_PLANS: Record<string, { name: string; price: number; days: number }> = {
  plan_3day: { name: '3-Day Premium', price: 29, days: 3 },
  plan_7day: { name: '7-Day Premium', price: 49, days: 7 },
  plan_15day: { name: '15-Day Premium', price: 79, days: 15 },
  plan_30day: { name: '30-Day Premium', price: 149, days: 30 },
};

function getDashboardUrl(env: TelegramEnv): string {
  const baseUrl = env.TELEGRAM_DASHBOARD_URL || env.PUBLIC_SITE_URL || 'https://terawala.in';
  return `${baseUrl.replace(/\/+$/, '')}/dashboard/`;
}

interface CallbackQuery {
  id: string;
  from: { id: number };
  message?: { chat: { id: number }; message_id: number };
  data?: string;
}

interface TelegramUpdateWithCallback {
  message?: TelegramMessage;
  callback_query?: CallbackQuery;
}

interface RazorpayQrCode {
  id?: string;
  image_url?: string;
  type?: string;
  usage?: string;
  status?: string;
  payment_amount?: number;
  payments_amount_received?: number;
  payments_count_received?: number;
  close_reason?: string | null;
  notes?: Record<string, string>;
}

async function telegramApi(env: TelegramEnv, method: string, body: unknown): Promise<any> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('Telegram bot token is not configured.');

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body)
    });
  } catch {
    throw new Error(`Telegram network request failed (${method}).`);
  }
  const result = await response.json() as { ok?: boolean; description?: string; result?: unknown };
  if (!response.ok || !result.ok) {
    throw new Error(`Telegram ${method} failed: ${result.description || response.status}.`);
  }
  return result.result;
}

async function sendMessage(
  env: TelegramEnv,
  chatId: number,
  text: string,
  options: Record<string, unknown> = {}
): Promise<void> {
  await telegramApi(env, 'sendMessage', {
    chat_id: chatId,
    text,
    reply_markup: MAIN_MENU,
    ...options
  });
}

async function showWelcome(env: TelegramEnv, chatId: number): Promise<void> {
  const siteUrl = (env.PUBLIC_SITE_URL || 'https://terawala.in').replace(/\/+$/, '');
  const welcomeImage = env.TELEGRAM_WELCOME_IMAGE_URL || `${siteUrl}/telegram-welcome.png`;
  await telegramApi(env, 'sendPhoto', {
    chat_id: chatId,
    photo: welcomeImage,
    caption: '👋 Welcome to TeraWala Premium! Download links ko unke Diskwala, Flezen, ya TeraBox bot mein bhejein. Premium plans yahin se khareedein.',
    reply_markup: WELCOME_MENU
  });
  await sendMessage(env, chatId, '👇 Quick Menu');
}

async function showHelp(env: TelegramEnv, chatId: number): Promise<void> {
  const siteUrl = (env.PUBLIC_SITE_URL || 'https://terawala.in').replace(/\/+$/, '');
  const helpImage = env.TELEGRAM_HELP_IMAGE_URL || `${siteUrl}/telegram-help.png`;
  await telegramApi(env, 'sendPhoto', {
    chat_id: chatId,
    photo: helpImage,
    caption: 'Diskwala, Flezen, ya TeraBox link bhejein—main sahi downloader bot bataunga. Premium plans aur payment isi Telegram bot mein available hain; website login ki zaroorat nahi.',
    reply_markup: MAIN_MENU
  });
}

async function completeTelegramLink(
  env: TelegramEnv,
  token: string,
  telegramUserId: number
): Promise<boolean> {
  const response = await serviceRequest(env, '/rest/v1/rpc/complete_telegram_link', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      p_token_hash: await sha256Hex(token),
      p_telegram_user_id: telegramUserId
    })
  });

  if (!response.ok) {
    console.error('Telegram account-link completion failed:', response.status);
    throw new Error('Could not complete Telegram account linking.');
  }

  const result = await response.json() as { success?: boolean };
  return result.success === true;
}

async function getAccount(env: TelegramEnv, telegramUserId: number): Promise<{ userId: string; profile: {
  role?: string;
  subscription_tier?: string;
  subscription_status?: string;
  subscription_end?: string | null;
} } | null> {
  const accountResponse = await serviceRequest(
    env,
    `/rest/v1/telegram_accounts?select=user_id&telegram_user_id=eq.${telegramUserId}&limit=1`
  );
  if (!accountResponse.ok) throw new Error('Could not check Telegram account link.');

  const accounts = await accountResponse.json() as Array<{ user_id: string }>;
  const userId = accounts[0]?.user_id;
  if (!userId) return null;

  const profileResponse = await serviceRequest(
    env,
    `/rest/v1/profiles?select=role,subscription_tier,subscription_status,subscription_end&id=eq.${encodeURIComponent(userId)}&limit=1`
  );
  if (!profileResponse.ok) throw new Error('Could not check premium status.');

  const profiles = await profileResponse.json() as Array<{
    role?: string;
    subscription_tier?: string;
    subscription_status?: string;
    subscription_end?: string | null;
  }>;
  return profiles[0] ? { userId, profile: profiles[0] } : null;
}

async function getTelegramSubscription(
  env: TelegramEnv,
  telegramUserId: number
): Promise<{ plan_id?: string; subscription_end?: string } | null> {
  const query = new URLSearchParams({
    select: 'plan_id,subscription_end',
    telegram_user_id: `eq.${telegramUserId}`,
    subscription_status: 'eq.active',
    subscription_end: `gt.${new Date().toISOString()}`,
    limit: '1'
  });
  const response = await serviceRequest(env, `/rest/v1/telegram_subscriptions?${query}`);
  if (!response.ok) throw new Error('Could not check Telegram Premium status.');
  const subscriptions = await response.json() as Array<{ plan_id?: string; subscription_end?: string }>;
  return subscriptions[0] || null;
}

async function captureTelegramReferral(
  env: TelegramEnv,
  telegramUserId: number,
  payload: string
): Promise<void> {
  const match = payload.match(/^ref_([A-Za-z0-9_-]{1,60})$/i);
  if (!match) return;

  const response = await serviceRequest(env, '/rest/v1/rpc/record_telegram_referral', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_telegram_user_id: telegramUserId,
      p_referral_code: match[1]
    })
  });
  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Could not record Telegram referral (${response.status}): ${details}`);
  }
}

async function showPremiumPlans(env: TelegramEnv, chatId: number, telegramUserId: number): Promise<void> {
  const subscription = await getTelegramSubscription(env, telegramUserId);
  const currentStatus = subscription
    ? `CURRENT STATUS: PREMIUM (active until ${new Date(subscription.subscription_end || '').toLocaleDateString('en-IN')})`
    : 'CURRENT STATUS: FREE';
  const keyboard = Object.entries(TELEGRAM_PLANS).map(([planId, plan]) => ([
    { text: `${plan.name} — ₹${plan.price}`, callback_data: `buy_${planId}` }
  ]));

  await telegramApi(env, 'sendMessage', {
    chat_id: chatId,
    text: `Diskwala Bot Premium\n\n₹29 mein 3 din try karein. Premium teeno downloader bots par activate hoga.\n\n` +
      `Premium benefits:\n` +
      `• Daily limit nahi\n` +
      `• 20 links ek saath queue support\n` +
      `• Direct download aur fast link delivery\n` +
      `• Bade files ke liye download link\n\n` +
      `${currentStatus}\n\n` +
      `Paytm, GPay ya PhonePe se Razorpay par pay karein. Payment ke baad Premium automatically activate hoga.\n\n` +
      `Plan choose karein:`,
    reply_markup: { inline_keyboard: keyboard }
  });
}

async function consumeFreeQuota(env: TelegramEnv, userId: string): Promise<boolean> {
  const response = await serviceRequest(env, '/rest/v1/rpc/consume_telegram_daily_quota', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ p_user_id: userId, p_daily_limit: FREE_DAILY_LIMIT })
  });
  if (!response.ok) throw new Error('Could not check the daily free limit.');
  const result = await response.json() as { allowed?: boolean };
  return result.allowed === true;
}

function isPremium(profile: NonNullable<Awaited<ReturnType<typeof getAccount>>>['profile']): boolean {
  if (profile.role === 'admin') return true;
  const hasPremiumTier = profile.subscription_tier === 'premium' || profile.subscription_tier === 'vip';
  return hasPremiumTier &&
    profile.subscription_status === 'active' &&
    !!profile.subscription_end &&
    Date.parse(profile.subscription_end) > Date.now();
}

async function showQueue(
  env: TelegramEnv,
  chatId: number,
  telegramUserId: number
): Promise<void> {
  void telegramUserId;
  const routes = getDownloaderRoutes(env);
  await sendMessage(env, chatId, 'Queue status apne video ke provider wale downloader bot mein check karein.', {
    reply_markup: {
      inline_keyboard: routes
        .filter((route) => route.username)
        .map((route) => [{
          text: `${route.label} Bot`,
          url: `https://t.me/${route.username}`
        }])
    }
  });
}

function extractLink(text: string): string | null {
  const match = text.match(/(?:https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s<>"']*)?/i);
  return match?.[0].replace(/[),.!?]+$/, '') || null;
}

function validateSourceLink(link: string): string | null {
  try {
    const formatted = /^https?:\/\//i.test(link) ? link : `https://${link}`;
    const url = new URL(formatted);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;

    if (!providerForUrl(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function resolveLink(env: TelegramEnv, link: string): Promise<TelegramFile | null> {
  const { PUBLIC_SITE_URL } = env;
  const request = new Request(`${(PUBLIC_SITE_URL || 'https://terawala.in').replace(/\/+$/, '')}/api/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: link })
  });
  const response = await handleVideoResolution({ request, env });
  const result = await response.json() as {
    success?: boolean;
    video?: TelegramFile;
    list?: TelegramFile[];
    details?: string;
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(result.details || result.error || 'This link could not be resolved.');
  }

  return result.list?.[0] || result.video || null;
}

function providerForUrl(hostname: string): 'diskwala' | 'flezen' | 'terabox' | null {
  const host = hostname.toLowerCase();
  if (host === 'diskwala.com' || host.endsWith('.diskwala.com')) return 'diskwala';
  if (host === 'flezen.com' || host.endsWith('.flezen.com')) return 'flezen';
  const teraboxDomains = [
    'terabox.com', 'teraboxapp.com', 'terabox.app', 'teraboxlink.com',
    '1024tera.com', '1024terabox.com', 'terasharelink.com', 'freeterabox.com',
    'mirrobox.com', 'nephobox.com', '4funbox.com', 'terabox.link',
    'teraboxshare.com', 'tibabox.com', 'dubox.com', 'momerybox.com',
    'terafileshare.com'
  ];
  return teraboxDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))
    ? 'terabox'
    : null;
}

function getDownloaderRoutes(env: TelegramEnv): Array<{
  role: 'diskwala' | 'flezen' | 'terabox';
  label: string;
  username?: string;
}> {
  return [
    { role: 'diskwala', label: 'Diskwala', username: env.DISKWALA_BOT_USERNAME },
    { role: 'flezen', label: 'Flezen', username: env.FLEZEN_BOT_USERNAME },
    { role: 'terabox', label: 'TeraBox', username: env.TERABOX_BOT_USERNAME }
  ];
}

async function routeProviderLink(
  env: TelegramEnv,
  chatId: number,
  role: 'diskwala' | 'flezen' | 'terabox'
): Promise<void> {
  const route = getDownloaderRoutes(env).find((candidate) => candidate.role === role);
  if (!route?.username) {
    await sendMessage(env, chatId, `${route?.label || role} link detected, but that downloader bot is not configured yet.`);
    return;
  }
  await sendMessage(env, chatId, `${route.label} link detected! Is link ke liye @${route.username} downloader bot use karein.`, {
    reply_markup: {
      inline_keyboard: [[{ text: `Open ${route.label} Bot`, url: `https://t.me/${route.username}` }]]
    }
  });
}

async function razorpayQrRequest(
  env: TelegramEnv,
  path: string,
  method: 'GET' | 'POST',
  payload?: Record<string, unknown>
): Promise<RazorpayQrCode> {
  const keyId = env.RAZORPAY_KEY_ID || env.PUBLIC_RAZORPAY_KEY_ID;
  const keySecret = env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new Error('Razorpay credentials are not configured.');
  }

  const response = await fetch(`https://api.razorpay.com/v1/payments/qr_codes${path}`, {
    method,
    headers: {
      'Authorization': `Basic ${btoa(`${keyId}:${keySecret}`)}`,
      'Content-Type': 'application/json'
    },
    ...(payload ? { body: JSON.stringify(payload) } : {})
  });
  const data = await response.json().catch(() => null) as RazorpayQrCode | null;
  if (!response.ok || !data) {
    if (response.status === 401) {
      console.error('Razorpay rejected the API credentials for Telegram QR creation (401). Verify the Key ID and Secret are a matching pair from the same Razorpay mode.');
    } else if (response.status === 403) {
      console.error('Razorpay denied Telegram QR creation (403). Verify QR Codes API access is enabled for this account and mode.');
    } else {
      console.error('Razorpay QR request failed:', response.status);
    }
    throw new Error('Razorpay QR request failed.');
  }
  return data;
}

async function createRazorpayQrForTelegram(
  env: TelegramEnv,
  planId: string,
  telegramUserId: number,
  chatId: number
): Promise<{ qrCodeId: string; imageUrl: string } | null> {
  const plan = TELEGRAM_PLANS[planId];
  if (!plan) return null;

  try {
    const qrCode = await razorpayQrRequest(env, '', 'POST', {
      type: 'upi_qr',
      name: 'TeraWala Premium',
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: plan.price * 100,
      description: `${plan.name} - TeraWala Premium`,
      close_by: Math.floor(Date.now() / 1000) + 20 * 60,
      notes: {
        plan_id: planId,
        telegram_user_id: String(telegramUserId),
        telegram_chat_id: String(chatId),
        source: 'telegram_bot'
      }
    });
    if (
      qrCode.type !== 'upi_qr' ||
      qrCode.usage !== 'single_use' ||
      typeof qrCode.id !== 'string' ||
      !/^qr_[A-Za-z0-9]+$/.test(qrCode.id) ||
      typeof qrCode.image_url !== 'string' ||
      !qrCode.image_url.startsWith('https://')
    ) {
      console.error('Razorpay returned an invalid Telegram payment QR code.');
      return null;
    }

    return { qrCodeId: qrCode.id, imageUrl: qrCode.image_url };
  } catch (error) {
    console.error('Error creating Razorpay QR code for Telegram:', error);
    return null;
  }
}

async function getOwnedTelegramQr(
  env: TelegramEnv,
  qrCodeId: string,
  telegramUserId: number
): Promise<RazorpayQrCode | null> {
  const qrCode = await razorpayQrRequest(env, `/${encodeURIComponent(qrCodeId)}`, 'GET');
  if (
    qrCode.id !== qrCodeId ||
    qrCode.type !== 'upi_qr' ||
    qrCode.usage !== 'single_use' ||
    qrCode.notes?.source !== 'telegram_bot' ||
    qrCode.notes.telegram_user_id !== String(telegramUserId) ||
    !TELEGRAM_PLANS[qrCode.notes.plan_id]
  ) {
    return null;
  }
  return qrCode;
}

async function answerCallbackQuery(env: TelegramEnv, callbackQueryId: string, text: string): Promise<void> {
  await telegramApi(env, 'answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text,
    show_alert: false,
  });
}

async function deliverFile(env: TelegramEnv, chatId: number, file: TelegramFile): Promise<void> {
  const downloadUrl = file.downloadUrl || file.normal_dlink || file.streamUrl || file.stream_url;
  if (!downloadUrl) {
    await sendMessage(env, chatId, 'I could not find a downloadable video for that link.');
    return;
  }

  let url: URL;
  try {
    url = new URL(downloadUrl);
  } catch {
    throw new Error('The provider returned an invalid download link.');
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    throw new Error('The provider returned an unsupported download link.');
  }

  const size = Number(file.size);
  const title = (file.filename || file.name || 'Video file').replace(/[\r\n]/g, ' ').slice(0, 180);
  if (Number.isFinite(size) && size > TELEGRAM_URL_UPLOAD_LIMIT) {
    await sendMessage(env, chatId, `This file is too large to send directly in Telegram. Download it here:\n${url.toString()}`);
    return;
  }

  try {
    const method = /\.(mp4|m4v|mov|webm)(?:$|[?#])/i.test(url.pathname + url.search) ? 'sendVideo' : 'sendDocument';
    const field = method === 'sendVideo' ? 'video' : 'document';
    await telegramApi(env, method, {
      chat_id: chatId,
      [field]: url.toString(),
      caption: title
    });
  } catch (error) {
    console.warn('Telegram could not fetch the resolved file; sending a fallback link.');
    await sendMessage(env, chatId, `${title}\n${url.toString()}`);
  }
}

async function handleCallbackQuery(env: TelegramEnv, callbackQuery: CallbackQuery): Promise<void> {
  if (!callbackQuery.from || !callbackQuery.data) return;

  const telegramUserId = callbackQuery.from.id;
  const chatId = callbackQuery.message?.chat?.id;

  if (!chatId) return;

  // Answer the callback query to remove loading state
  await answerCallbackQuery(env, callbackQuery.id, 'Processing...');

  if (callbackQuery.data === 'help') {
    await showHelp(env, chatId);
    return;
  }
  if (callbackQuery.data === 'support') {
    const siteUrl = (env.PUBLIC_SITE_URL || 'https://terawala.in').replace(/\/+$/, '');
    await sendMessage(env, chatId, `🛟 Support: ${siteUrl}/contact-us/`);
    return;
  }
  if (callbackQuery.data === 'show_plans') {
    await showPremiumPlans(env, chatId, telegramUserId);
    return;
  }

  const qrAction = callbackQuery.data.match(/^(checkqr|cancelqr)_(qr_[A-Za-z0-9]+)$/);
  if (qrAction) {
    if (env.TELEGRAM_PAYMENTS_ENABLED !== 'true') {
      await sendMessage(env, chatId, 'Telegram payments are temporarily unavailable. Please try again later.');
      return;
    }

    try {
      const qrCode = await getOwnedTelegramQr(env, qrAction[2], telegramUserId);
      if (!qrCode) {
        await sendMessage(env, chatId, 'This payment QR does not belong to your Telegram account.');
        return;
      }

      const plan = TELEGRAM_PLANS[qrCode.notes?.plan_id || ''];
      if (!plan) {
        await sendMessage(env, chatId, 'The plan for this payment QR could not be verified.');
        return;
      }

      if (qrAction[1] === 'checkqr') {
        if (
          qrCode.payments_count_received &&
          qrCode.payments_count_received > 0 &&
          qrCode.payments_amount_received === plan.price * 100
        ) {
          await sendMessage(env, chatId, '✅ Payment received. Premium activation is being confirmed automatically.');
        } else if (qrCode.status === 'closed') {
          await sendMessage(env, chatId, 'This payment QR has expired or been closed without a confirmed payment. Choose a plan to create a new one.');
        } else {
          await sendMessage(env, chatId, '⏳ Payment is not confirmed yet. Complete the UPI payment, then check again.');
        }
        return;
      }

      if (
        qrCode.payments_count_received &&
        qrCode.payments_count_received > 0 &&
        qrCode.payments_amount_received === plan.price * 100
      ) {
        await sendMessage(env, chatId, '✅ Payment has already been received. Premium activation will be confirmed automatically.');
      } else if (qrCode.status === 'closed') {
        await sendMessage(env, chatId, 'This payment QR is already closed.');
      } else {
        const closedQr = await razorpayQrRequest(
          env,
          `/${encodeURIComponent(qrAction[2])}/close`,
          'POST'
        );
        if (closedQr.status !== 'closed') {
          throw new Error('Razorpay did not confirm that the payment QR was closed.');
        }
        await sendMessage(env, chatId, 'Payment QR cancelled. You can return to the plans to create another one.', {
          reply_markup: { inline_keyboard: [[{ text: '⬅️ Back to Plans', callback_data: 'show_plans' }]] }
        });
      }
    } catch (error) {
      console.error('Telegram QR payment action failed:', error);
      await sendMessage(env, chatId, 'Could not check or cancel this QR right now. Please try again shortly.');
    }
    return;
  }

  const match = callbackQuery.data.match(/^buy_(.+)$/);
  if (!match) {
    await sendMessage(env, chatId, 'Invalid plan selection.');
    return;
  }

  if (env.TELEGRAM_PAYMENTS_ENABLED !== 'true') {
    await sendMessage(env, chatId, 'Telegram payments are temporarily unavailable. Please try again later.');
    return;
  }

  const planId = match[1];
  const plan = TELEGRAM_PLANS[planId];
  if (!plan) {
    await sendMessage(env, chatId, 'Plan not found.');
    return;
  }

  const qrCode = await createRazorpayQrForTelegram(
    env,
    planId,
    telegramUserId,
    chatId
  );
  if (!qrCode) {
    await sendMessage(env, chatId, 'Payment QR is temporarily unavailable. Please contact support before trying again; do not pay using an old or forwarded QR code.');
    return;
  }

  await telegramApi(env, 'sendPhoto', {
    chat_id: chatId,
    photo: qrCode.imageUrl,
    caption: `🎉 Payment: ${plan.name} — ₹${plan.price}.00\n🔑 Payment ID: ${qrCode.qrCodeId}\n\n⌛ Pay within 20 minutes.\n🔍 Payment will be detected automatically.`,
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ I Have Paid (Check Status)', callback_data: `checkqr_${qrCode.qrCodeId}` }],
        [
          { text: '❌ Cancel', callback_data: `cancelqr_${qrCode.qrCodeId}` },
          { text: '⬅️ Back to Plans', callback_data: 'show_plans' }
        ]
      ]
    }
  });
}

async function processMessage(env: TelegramEnv, message: TelegramMessage): Promise<void> {
  if (message.chat.type !== 'private') {
    await sendMessage(env, message.chat.id, 'Please message me in a private chat to use the bot.');
    return;
  }

  if (!message.text || message.from?.is_bot) return;
  const commandMatch = message.text.match(/^\/([a-z]+)(?:@\w+)?(?:\s+(\S+))?/i);
  const command = commandMatch?.[1]?.toLowerCase()
    || (message.text === '🚀 Plan' || message.text === '💎 Premium' ? 'premium' : undefined);

  if (message.text === '🛟 Support') {
    const siteUrl = (env.PUBLIC_SITE_URL || 'https://terawala.in').replace(/\/+$/, '');
    await sendMessage(env, message.chat.id, `🛟 Support: ${siteUrl}/contact-us/`);
    return;
  }

  if (message.text === '📋 My Queue' || command === 'queue') {
    if (!message.from) {
      await sendMessage(env, message.chat.id, 'I could not identify your Telegram account. Please try again.');
      return;
    }
    await showQueue(env, message.chat.id, message.from.id);
    return;
  }

  if (command === 'start') {
    const payload = commandMatch?.[2] || '';
    if (message.from) await captureTelegramReferral(env, message.from.id, payload);
    if (payload === 'plans' && message.from) {
      await showPremiumPlans(env, message.chat.id, message.from.id);
      return;
    }

    await showWelcome(env, message.chat.id);
    return;
  }

  if (command === 'help') {
    await showHelp(env, message.chat.id);
    return;
  }

  if (command === 'premium') {
    if (!message.from) return;
    if (env.TELEGRAM_PAYMENTS_ENABLED !== 'true') {
      await sendMessage(env, message.chat.id, 'Payment options are temporarily unavailable. Please try again later.');
      return;
    }
    await showPremiumPlans(env, message.chat.id, message.from.id);
    return;
  }

  const rawLink = extractLink(message.text);
  if (!rawLink) {
    await sendMessage(env, message.chat.id, 'Send a Diskwala, Flezen, or TeraBox link to find its downloader bot. Use /help for instructions.');
    return;
  }
  const link = validateSourceLink(rawLink);
  if (!link) {
    await sendMessage(env, message.chat.id, 'Only supported Diskwala, Flezen, or TeraBox share links can be processed.');
    return;
  }
  const provider = providerForUrl(new URL(link).hostname);
  if (!provider) {
    await sendMessage(env, message.chat.id, 'Only supported Diskwala, Flezen, or TeraBox share links can be processed.');
    return;
  }
  await routeProviderLink(env, message.chat.id, provider);
}

export async function onRequestPost(context: TelegramContext): Promise<Response> {
  const webhookSecret = context.env.TELEGRAM_WEBHOOK_SECRET;
  const providedSecret = context.request.headers.get('x-telegram-bot-api-secret-token') || '';
  if (!webhookSecret || !providedSecret || !isEqualSecret(webhookSecret, providedSecret)) {
    return jsonResponse({ error: 'Forbidden' }, 403);
  }

  if (!context.env.TELEGRAM_BOT_TOKEN) {
    return jsonResponse({ error: 'Telegram bot is not configured.' }, 503);
  }

  try {
    getSupabaseConfig(context.env);
    const contentLength = Number(context.request.headers.get('content-length') || 0);
    if (contentLength > 1024 * 1024) return jsonResponse({ error: 'Payload too large.' }, 413);

    const update = await context.request.json() as TelegramUpdateWithCallback;

    if (update.callback_query) {
      const task = handleCallbackQuery(context.env, update.callback_query).catch(async (error) => {
        console.error('Telegram callback query processing failed:', error);
        if (update.callback_query?.message?.chat?.id) {
          await sendMessage(context.env, update.callback_query.message.chat.id, 'Sorry, I could not process that request right now. Please try again.');
        }
      });
      if (context.waitUntil) {
        context.waitUntil(task);
        return jsonResponse({ ok: true });
      }
      await task;
      return jsonResponse({ ok: true });
    }

    if (!update.message) return jsonResponse({ ok: true });

    const task = processMessage(context.env, update.message).catch(async (error) => {
      console.error('Telegram update processing failed:', error);
      if (update.message?.chat?.id) {
        await sendMessage(context.env, update.message.chat.id, 'Sorry, I could not process that message right now. Please try again.');
      }
    });

    if (context.waitUntil) {
      context.waitUntil(task);
      return jsonResponse({ ok: true });
    }

    await task;
    return jsonResponse({ ok: true });
  } catch (error) {
    console.error('Telegram webhook failed:', error);
    return jsonResponse({ error: 'Unable to process Telegram update.' }, 500);
  }
}
