interface Env {
  RAZORPAY_WEBHOOK_SECRET?: string;
  PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
}

interface RequestContext {
  request: Request;
  env: Env;
}

const SERVER_PLANS: Record<string, { name: string; amount: number; days: number }> = {
  plan_3day: { name: '3-Day Premium', amount: 2900, days: 3 },
  plan_7day: { name: '7-Day Premium', amount: 4900, days: 7 },
  plan_15day: { name: '15-Day Premium', amount: 7900, days: 15 },
  plan_30day: { name: '30-Day Premium', amount: 14900, days: 30 }
};

async function generateHmacSha256(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function secureTimingCompare(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  try {
    const webhookSecret = context.env.RAZORPAY_WEBHOOK_SECRET;
    const serviceRoleKey = context.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = context.env.PUBLIC_SUPABASE_URL?.replace(/\/+$/, '');
    if (!webhookSecret || !serviceRoleKey || !supabaseUrl) {
      return new Response(JSON.stringify({ error: 'Payment webhook is not configured.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const rzpSignature = context.request.headers.get('x-razorpay-signature');
    if (!rzpSignature) {
      return new Response(JSON.stringify({ error: 'Missing webhook signature header' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const rawBody = await context.request.text();
    const expectedSignature = await generateHmacSha256(webhookSecret, rawBody);
    if (!secureTimingCompare(expectedSignature, rzpSignature)) {
      console.warn('Razorpay webhook signature verification failed.');
      return new Response(JSON.stringify({ error: 'Invalid webhook signature' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    let event: any;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON payload' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const isPaymentLinkPaid = event?.event === 'payment_link.paid';
    const isQrCodeCredited = event?.event === 'qr_code.credited';
    if (isPaymentLinkPaid || isQrCodeCredited || event?.event === 'payment.captured') {
      const payment = event?.payload?.payment?.entity;
      const paymentLink = event?.payload?.payment_link?.entity;
      const qrCode = event?.payload?.qr_code?.entity;
      const order = event?.payload?.order?.entity;
      const notes = isPaymentLinkPaid
        ? paymentLink?.notes
        : isQrCodeCredited
          ? qrCode?.notes
          : payment?.notes;
      const userId = notes?.user_id;
      const telegramUserId = Number(notes?.telegram_user_id);
      const isTelegramUser = Number.isSafeInteger(telegramUserId) && telegramUserId > 0;
      const planId = notes?.plan_id;
      const telegramChatId = notes?.telegram_chat_id;
      const plan = SERVER_PLANS[planId];

      const validCapturedPayment = !!(
        plan &&
        payment?.id &&
        payment.status === 'captured' &&
        payment.captured === true &&
        payment.amount === plan.amount &&
        payment.currency === 'INR' &&
        (payment.order_id || (isQrCodeCredited && qrCode?.id))
      );
      const validPaidPaymentLink = !!(
        isPaymentLinkPaid &&
        notes?.source === 'telegram_bot' &&
        paymentLink?.status === 'paid' &&
        paymentLink.amount === plan?.amount &&
        paymentLink.amount_paid === plan?.amount &&
        paymentLink.currency === 'INR' &&
        paymentLink.order_id === payment?.order_id &&
        order?.status === 'paid' &&
        order.amount_paid === plan?.amount &&
        order.currency === 'INR' &&
        (!!userId || isTelegramUser)
      );
      const validCreditedQrCode = !!(
        isQrCodeCredited &&
        !userId &&
        isTelegramUser &&
        notes?.source === 'telegram_bot' &&
        qrCode?.id &&
        qrCode.type === 'upi_qr' &&
        qrCode.usage === 'single_use' &&
        qrCode.fixed_amount === true &&
        qrCode.payment_amount === plan?.amount &&
        qrCode.payments_amount_received === plan?.amount &&
        qrCode.payments_count_received > 0 &&
        (!payment?.qr_code_id || payment.qr_code_id === qrCode.id)
      );

      const validTelegramPayment = !userId && isTelegramUser && validPaidPaymentLink;
      const activation = validCapturedPayment &&
        (!isPaymentLinkPaid || validPaidPaymentLink) &&
        (!isQrCodeCredited || validCreditedQrCode) &&
        (userId || validTelegramPayment || validCreditedQrCode);
      if (activation) {
        const rpc = userId ? 'activate_subscription' : 'activate_telegram_subscription';
        const razorpayOrderId = payment.order_id || qrCode?.id;
        const activationBody = userId
          ? {
              p_user_id: userId,
              p_plan_id: planId,
              p_plan_name: plan.name,
              p_amount: plan.amount / 100,
              p_razorpay_order_id: razorpayOrderId,
              p_razorpay_payment_id: payment.id,
              p_razorpay_signature: rzpSignature,
              p_days: plan.days
            }
          : {
              p_telegram_user_id: telegramUserId,
              p_plan_id: planId,
              p_amount: plan.amount,
              p_razorpay_order_id: razorpayOrderId,
              p_razorpay_payment_id: payment.id,
              p_days: plan.days
            };
        const activationResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/${rpc}`, {
          method: 'POST',
          headers: {
            'apikey': serviceRoleKey,
            'Authorization': `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(activationBody)
        });

        if (!activationResponse.ok) {
          console.error('Subscription activation from Razorpay webhook failed:', activationResponse.status);
          return new Response(JSON.stringify({ error: 'Subscription activation failed.' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        const activationResult = await activationResponse.json() as {
          success?: boolean;
          already_activated?: boolean;
        };
        if (!activationResult.success) {
          console.error('Subscription activation RPC returned an unsuccessful result.');
          return new Response(JSON.stringify({ error: 'Subscription activation failed.' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        if (!activationResult.already_activated && context.env.TELEGRAM_BOT_TOKEN && telegramChatId) {
          await fetch(`https://api.telegram.org/bot${context.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: telegramChatId,
              text: `Payment successful. ${plan.name} has been activated for ${plan.days} days.`
            })
          }).catch((error) => {
            console.error('Telegram payment confirmation failed:', error);
          });
        }
      } else {
        console.error('Captured Razorpay payment did not match a valid subscription plan or paid payment link.');
      }
    }

    return new Response(JSON.stringify({ status: 'ok', received: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Webhook processing failed:', error);
    return new Response(JSON.stringify({ error: 'Webhook processing failure' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
