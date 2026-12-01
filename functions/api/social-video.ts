interface Env {
  XAPIVERSE_API_KEY?: string;
}

interface RequestContext {
  request: Request;
  env: Env;
}

type SocialPlatform = 'facebook' | 'instagram';

const responseHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json'
};

const ipRateLimits = new Map<string, { count: number; resetAt: number }>();
const IP_RATE_LIMIT = 3;
const RATE_WINDOW_MS = 60_000;

const platformHosts: Record<SocialPlatform, Set<string>> = {
  facebook: new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.watch']),
  instagram: new Set(['instagram.com', 'www.instagram.com', 'instagr.am'])
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

function getClientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip')?.trim() || 'unknown';
}

function checkRateLimit(ip: string, now: number): number | null {
  const current = ipRateLimits.get(ip);
  if (current && now < current.resetAt && current.count >= IP_RATE_LIMIT) {
    return Math.max(1, Math.ceil((current.resetAt - now) / 1000));
  }

  if (!current || now >= current.resetAt) {
    ipRateLimits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
  } else {
    current.count += 1;
  }

  if (ipRateLimits.size > 10000) {
    for (const [key, limit] of ipRateLimits) {
      if (now >= limit.resetAt) ipRateLimits.delete(key);
    }
  }

  return null;
}

function validVideoUrl(value: unknown, platform: SocialPlatform): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      platformHosts[platform].has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export async function onRequestOptions(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      ...responseHeaders,
      'Access-Control-Max-Age': '86400'
    }
  });
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const apiKey = context.env.XAPIVERSE_API_KEY;

  if (!apiKey) {
    return jsonResponse({
      success: false,
      error: 'Social video service is not configured. Contact the site administrator.'
    }, 503);
  }

  const body = await context.request.json().catch(() => null) as {
    platform?: unknown;
    url?: unknown;
  } | null;
  const platform = body?.platform;

  if (platform !== 'facebook' && platform !== 'instagram') {
    return jsonResponse({ success: false, error: 'Choose Facebook or Instagram.' }, 400);
  }
  if (!validVideoUrl(body?.url, platform)) {
    return jsonResponse({
      success: false,
      error: `Enter a valid HTTPS ${platform === 'facebook' ? 'Facebook' : 'Instagram'} video, reel, or post URL.`
    }, 400);
  }

  const now = Date.now();
  const retryAfter = checkRateLimit(getClientIp(context.request), now);
  if (retryAfter !== null) {
    return new Response(JSON.stringify({
      success: false,
      error: `Too many requests. Try again in ${retryAfter} seconds.`
    }), {
      status: 429,
      headers: { ...responseHeaders, 'Retry-After': String(retryAfter) }
    });
  }

  try {
    const upstream = await fetch(`https://xapiverse.com/api/${platform}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xAPIverse-Key': apiKey
      },
      body: JSON.stringify({ url: body.url }),
      signal: AbortSignal.timeout(20000)
    });

    const result = await upstream.json().catch(() => null) as Record<string, unknown> | null;
    if (!result) {
      return jsonResponse({ success: false, error: 'The social video provider returned an unreadable response.' }, 502);
    }
    if (!upstream.ok || result.status === 'error') {
      const message = typeof result.message === 'string'
        ? result.message
        : typeof result.error === 'string'
          ? result.error
          : 'Unable to retrieve this video. Check the link and try again.';
      return jsonResponse({ success: false, error: message }, upstream.ok ? 502 : upstream.status);
    }

    return jsonResponse({ success: true, result }, 200);
  } catch (error) {
    console.error('Social video provider request failed:', error);
    return jsonResponse({ success: false, error: 'The social video provider could not be reached. Try again shortly.' }, 502);
  }
}
