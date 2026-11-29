export interface TelegramEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_RESOLVER_SECRET?: string;
  TELEGRAM_WELCOME_IMAGE_URL?: string;
  TELEGRAM_HELP_IMAGE_URL?: string;
  DISKWALA_BOT_USERNAME?: string;
  FLEZEN_BOT_USERNAME?: string;
  TERABOX_BOT_USERNAME?: string;
  TELEGRAM_PAYMENTS_ENABLED?: string;
  TELEGRAM_DASHBOARD_URL?: string;
  PUBLIC_SITE_URL?: string;
  PUBLIC_SUPABASE_URL?: string;
  PUBLIC_SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TERABOXDL_API_KEY?: string;
  TERABOXDL_API_SECRET?: string;
  DISKWALA_API_KEY?: string;
  DISKWALA_API_SECRET?: string;
  TERABOXDL_API_URL?: string;
  TURNSTILE_SECRET_KEY?: string;
  RAZORPAY_KEY_ID?: string;
  PUBLIC_RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
}

export function getSupabaseConfig(env: TelegramEnv) {
  const url = env.PUBLIC_SUPABASE_URL || '';
  const anonKey = env.PUBLIC_SUPABASE_ANON_KEY || '';
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!url || !anonKey || !serviceRoleKey) {
    throw new Error('Telegram integration requires Supabase URL, anon key, and service role key configuration.');
  }

  return { url: url.replace(/\/+$/, ''), anonKey, serviceRoleKey };
}

export async function getAuthenticatedUserId(request: Request, env: TelegramEnv): Promise<string | null> {
  const { url, anonKey } = getSupabaseConfig(env);
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return null;

  const accessToken = authorization.slice(7).trim();
  if (!accessToken) return null;

  const response = await fetch(`${url}/auth/v1/user`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      apikey: anonKey
    }
  });

  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`Supabase authentication lookup failed (${response.status}).`);

  const user = await response.json() as { id?: string };
  return typeof user.id === 'string' ? user.id : null;
}

export async function serviceRequest(
  env: TelegramEnv,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const { url, serviceRoleKey } = getSupabaseConfig(env);
  const headers = new Headers(init.headers);
  headers.set('apikey', serviceRoleKey);
  headers.set('Authorization', `Bearer ${serviceRoleKey}`);
  return fetch(`${url}${path}`, { ...init, headers });
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

export function isEqualSecret(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.length !== right.length) return false;

  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left[i] ^ right[i];
  return mismatch === 0;
}
