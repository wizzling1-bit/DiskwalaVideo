import { handleVideoResolution } from '../resolve';
import { isEqualSecret, jsonResponse, type TelegramEnv } from './shared';

interface RequestContext {
  request: Request;
  env: TelegramEnv;
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  const expectedSecret = context.env.TELEGRAM_RESOLVER_SECRET || '';
  const suppliedSecret = context.request.headers.get('x-telegram-resolver-secret') || '';
  if (expectedSecret.length < 32 || !isEqualSecret(expectedSecret, suppliedSecret)) {
    return jsonResponse({
      status: 'error',
      error: 'Unauthorized',
      details: 'This resolver endpoint is reserved for configured Telegram downloader bots.'
    }, 403);
  }

  return handleVideoResolution(context);
}
