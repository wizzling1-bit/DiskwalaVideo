import { FEATURE_FLAGS } from '../../../src/utils/feature-flags';

export const PAYMENTS_ENABLED: boolean = FEATURE_FLAGS.payments;

export function paymentUnavailableResponse(): Response {
  return new Response(JSON.stringify({
    success: false,
    error: 'Payments are temporarily unavailable.'
  }), {
    status: 503,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': 'application/json',
      'Retry-After': '3600'
    }
  });
}
