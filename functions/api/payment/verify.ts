interface Env {
  RAZORPAY_KEY_ID?: string;
  PUBLIC_RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  PUBLIC_SUPABASE_URL?: string;
  PUBLIC_SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

interface RequestContext {
  request: Request;
  env: Env;
}

interface ServerPlan {
  id: string;
  name: string;
  price: number;
  days: number;
}

const SERVER_PLANS: Record<string, ServerPlan> = {
  plan_3day: { id: 'plan_3day', name: '3-Day Premium', price: 29, days: 3 },
  plan_7day: { id: 'plan_7day', name: '7-Day Premium', price: 49, days: 7 },
  plan_15day: { id: 'plan_15day', name: '15-Day Premium', price: 79, days: 15 },
  plan_30day: { id: 'plan_30day', name: '30-Day Premium', price: 149, days: 30 }
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json'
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

async function getSupabaseUser(authHeader: string | null, supabaseUrl: string, anonKey: string): Promise<{ id: string; email?: string } | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  try {
    const res = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/user`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'apikey': anonKey
      }
    });
    if (!res.ok) return null;
    const userData = await res.json() as { id: string; email?: string };
    if (userData && userData.id) return { id: userData.id, email: userData.email };
    return null;
  } catch {
    return null;
  }
}

export async function onRequestOptions(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400'
    }
  });
}

export async function onRequestGet(context: RequestContext): Promise<Response> {
  const url = new URL(context.request.url);
  const orderId = url.searchParams.get('razorpay_payment_link_reference_id')
    || url.searchParams.get('razorpay_order_id');
  url.pathname = '/dashboard/';
  url.search = '';
  url.searchParams.set('payment', 'processing');
  if (orderId) url.searchParams.set('order_id', orderId);

  return Response.redirect(url.toString(), 302);
}

export async function onRequestPost(context: RequestContext): Promise<Response> {
  try {
    const supabaseUrl = (context.env?.PUBLIC_SUPABASE_URL || 'https://fyjeyhrkuuuxxwhjnhov.supabase.co').replace(/\/+$/, '');
    const anonKey = context.env?.PUBLIC_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ5amV5aHJrdXV1eHh3aGpuaG92Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIyMTcxNTAsImV4cCI6MjEwNzc5MzE1MH0.eZIc7JQ9X3niGjNTjGmiztedCqwKpeEWrDFgE9c2VOw';
    const keyId = context.env?.RAZORPAY_KEY_ID || context.env?.PUBLIC_RAZORPAY_KEY_ID;
    const keySecret = context.env?.RAZORPAY_KEY_SECRET;
    const serviceRoleKey = context.env?.SUPABASE_SERVICE_ROLE_KEY;
    if (!keyId || !keySecret || !serviceRoleKey) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Payment Not Configured',
        details: 'Razorpay and Supabase server credentials must be configured.'
      }), { status: 503, headers: corsHeaders });
    }

    // 1. Authenticate user
    const authHeader = context.request.headers.get('Authorization');
    const user = await getSupabaseUser(authHeader, supabaseUrl, anonKey);
    if (!user) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Unauthorized',
        details: 'You must be signed in to verify payment.'
      }), { status: 401, headers: corsHeaders });
    }
    // 2. Parse and validate verification payload
    const body = await context.request.json().catch(() => null) as {
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
      plan_id?: string;
    } | null;

    const orderId = (body?.razorpay_order_id || '').trim();
    const paymentId = (body?.razorpay_payment_id || '').trim();
    const signature = (body?.razorpay_signature || '').trim();
    const planId = (body?.plan_id || '').trim();

    if (!orderId || !paymentId || !signature || !planId) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Bad Request',
        details: 'Missing order_id, payment_id, signature, or plan_id in verification payload.'
      }), { status: 400, headers: corsHeaders });
    }

    const plan = SERVER_PLANS[planId];
    if (!plan) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Invalid Plan',
        details: 'Specified plan is unknown or not supported.'
      }), { status: 400, headers: corsHeaders });
    }

    // 3. Cryptographic Signature Verification: HMAC-SHA256(order_id + "|" + payment_id, secret)
    const expectedSignature = await generateHmacSha256(keySecret, `${orderId}|${paymentId}`);
    if (!secureTimingCompare(expectedSignature, signature)) {
      console.warn(`Payment signature mismatch for user ${user.id}, order ${orderId}, payment ${paymentId}`);
      return new Response(JSON.stringify({
        success: false,
        error: 'Signature Mismatch',
        details: 'Cryptographic signature verification failed. Payment cannot be authenticated.'
      }), { status: 400, headers: corsHeaders });
    }

    // 4. Double-check directly with Razorpay REST API
    const basicAuth = btoa(`${keyId}:${keySecret}`);
    const rzpPayRes = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
      headers: {
        'Authorization': `Basic ${basicAuth}`
      }
    });

    if (!rzpPayRes.ok) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Gateway Verification Failed',
        details: 'Could not fetch payment record from Razorpay servers.'
      }), { status: 502, headers: corsHeaders });
    }

    const rzpPayment = await rzpPayRes.json() as any;

    // Verify the payment is attached to the exact order created for this user and plan.
    if (rzpPayment.order_id !== orderId) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Order Mismatch',
        details: 'Payment does not correspond to the specified order.'
      }), { status: 400, headers: corsHeaders });
    }

    // Verify amount match
    const expectedAmountPaise = plan.price * 100;
    const orderResponse = await fetch(`https://api.razorpay.com/v1/orders/${orderId}`, {
      headers: { 'Authorization': `Basic ${basicAuth}` }
    });
    if (!orderResponse.ok) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Order Verification Failed',
        details: 'Could not verify the Razorpay order.'
      }), { status: 502, headers: corsHeaders });
    }
    const rzpOrder = await orderResponse.json() as any;
    if (
      rzpPayment.amount !== expectedAmountPaise ||
      rzpPayment.currency !== 'INR' ||
      rzpOrder.id !== orderId ||
      rzpOrder.amount !== expectedAmountPaise ||
      rzpOrder.currency !== 'INR'
    ) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Amount Mismatch',
        details: `Payment amount ₹${rzpPayment.amount / 100} does not match expected plan price ₹${plan.price}.`
      }), { status: 400, headers: corsHeaders });
    }

    // Verify user ID note (prevent cross-user payment theft)
    if (rzpOrder.notes?.user_id !== user.id || rzpOrder.notes?.plan_id !== plan.id) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Ownership Mismatch',
        details: 'This payment order does not belong to this account and plan.'
      }), { status: 403, headers: corsHeaders });
    }

    // Auto-capture if authorized
    if (rzpPayment.status === 'authorized') {
      const captureResponse = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/capture`, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${basicAuth}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ amount: expectedAmountPaise, currency: 'INR' })
      });
      if (!captureResponse.ok) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Payment Capture Failed',
          details: 'Razorpay did not confirm the payment capture. Please contact support if your account was charged.'
        }), { status: 502, headers: corsHeaders });
      }

      const capturedPaymentResponse = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
        headers: { 'Authorization': `Basic ${basicAuth}` }
      });
      if (!capturedPaymentResponse.ok) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Capture Verification Failed',
          details: 'Could not confirm the captured payment with Razorpay.'
        }), { status: 502, headers: corsHeaders });
      }
      Object.assign(rzpPayment, await capturedPaymentResponse.json());
    }

    if (
      rzpPayment.status !== 'captured' ||
      rzpPayment.order_id !== orderId ||
      rzpPayment.amount !== expectedAmountPaise ||
      rzpPayment.currency !== 'INR'
    ) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Payment Not Captured',
        details: 'Razorpay did not confirm a captured payment matching this order and plan.'
      }), { status: 400, headers: corsHeaders });
    }

    // 5. Activate VIP subscription in Supabase via RPC
    const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/activate_subscription`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${serviceRoleKey}`,
        'apikey': serviceRoleKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_user_id: user.id,
        p_plan_id: plan.id,
        p_plan_name: plan.name,
        p_amount: plan.price,
        p_razorpay_order_id: orderId,
        p_razorpay_payment_id: paymentId,
        p_razorpay_signature: signature,
        p_days: plan.days
      })
    });

    const rpcData = await rpcRes.json().catch(() => null) as any;
    if (!rpcRes.ok) {
      console.error('Supabase activate_subscription failed:', rpcData);
      return new Response(JSON.stringify({
        success: false,
        error: 'Activation Error',
        details: 'Payment was verified, but database subscription activation failed. Please contact support.'
      }), { status: 500, headers: corsHeaders });
    }

    return new Response(JSON.stringify({
      success: true,
      status: 'success',
      message: 'Payment verified and VIP subscription activated successfully.',
      payment_id: paymentId,
      order_id: orderId,
      plan_name: plan.name,
      valid_until: rpcData?.valid_until || null
    }), { status: 200, headers: corsHeaders });

  } catch (err: any) {
    return new Response(JSON.stringify({
      success: false,
      error: 'Internal Error',
      details: err?.message || 'Unexpected server error while verifying payment.'
    }), { status: 500, headers: corsHeaders });
  }
}
