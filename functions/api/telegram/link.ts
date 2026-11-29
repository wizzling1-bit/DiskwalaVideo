import {
  getAuthenticatedUserId,
  getSupabaseConfig,
  jsonResponse,
  serviceRequest,
  sha256Hex,
  type TelegramEnv
} from './shared';

interface RequestContext {
  request: Request;
  env: TelegramEnv;
}

function createLinkToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  try {
    const userId = await getAuthenticatedUserId(context.request, context.env);
    if (!userId) {
      return jsonResponse({ success: false, error: 'Please sign in before linking Telegram.' }, 401);
    }

    const username = context.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '').trim();
    if (!username || !/^[A-Za-z0-9_]{5,32}$/.test(username)) {
      return jsonResponse({ success: false, error: 'Telegram bot username is not configured.' }, 503);
    }

    getSupabaseConfig(context.env);
    const token = createLinkToken();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const cleanupResponse = await serviceRequest(
      context.env,
      `/rest/v1/telegram_link_tokens?user_id=eq.${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    );
    if (!cleanupResponse.ok) {
      console.error('Could not replace the previous Telegram link token:', cleanupResponse.status);
      return jsonResponse({ success: false, error: 'Could not start Telegram linking. Please try again.' }, 502);
    }

    const response = await serviceRequest(context.env, '/rest/v1/telegram_link_tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        token_hash: await sha256Hex(token),
        user_id: userId,
        expires_at: expiresAt
      })
    });

    if (!response.ok) {
      console.error('Could not create Telegram account-link token:', response.status);
      return jsonResponse({ success: false, error: 'Could not start Telegram linking. Please try again.' }, 502);
    }

    return jsonResponse({
      success: true,
      botDeepLink: `https://t.me/${username}?start=link_${token}`,
      expiresAt
    });
  } catch (error) {
    console.error('Telegram link start failed:', error);
    return jsonResponse({ success: false, error: 'Telegram linking is temporarily unavailable.' }, 500);
  }
}

export async function onRequestGet(context: RequestContext): Promise<Response> {
  try {
    const userId = await getAuthenticatedUserId(context.request, context.env);
    if (!userId) {
      return jsonResponse({ success: false, error: 'Please sign in to check Telegram linking.' }, 401);
    }

    const response = await serviceRequest(
      context.env,
      `/rest/v1/telegram_accounts?select=user_id&user_id=eq.${encodeURIComponent(userId)}&limit=1`
    );

    if (!response.ok) {
      console.error('Could not check Telegram account link:', response.status);
      return jsonResponse({ success: false, error: 'Could not check Telegram linking status.' }, 502);
    }

    const rows = await response.json() as Array<{ user_id: string }>;
    return jsonResponse({ success: true, linked: rows.length > 0 });
  } catch (error) {
    console.error('Telegram link status check failed:', error);
    return jsonResponse({ success: false, error: 'Telegram linking is temporarily unavailable.' }, 500);
  }
}
