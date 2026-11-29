-- Referral commissions and manually processed payouts.
-- Apply after the existing profiles, payments, and is_admin schema are installed.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS referral_code text,
  ADD COLUMN IF NOT EXISTS referral_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sales_agent boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_referral_code_unique
  ON public.profiles (upper(referral_code))
  WHERE referral_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ensure_admin_referral_access()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text;
BEGIN
  IF NEW.role = 'admin' OR COALESCE(NEW.referral_enabled, false) THEN
    IF NEW.referral_code IS NULL OR btrim(NEW.referral_code) = '' THEN
      LOOP
        v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM public.profiles WHERE upper(referral_code) = v_code
        );
      END LOOP;
      NEW.referral_code := v_code;
    END IF;
    NEW.referral_enabled := true;
    NEW.sales_agent := true;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ensure_admin_referral_access ON public.profiles;
CREATE TRIGGER trg_ensure_admin_referral_access
  BEFORE INSERT OR UPDATE OF role ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.ensure_admin_referral_access();

-- Enable sales access and assign codes to existing administrators and referrers.
UPDATE public.profiles
SET role = role
WHERE (role = 'admin'
       AND (NOT referral_enabled OR referral_code IS NULL OR btrim(referral_code) = '' OR NOT sales_agent))
   OR (referral_enabled AND NOT sales_agent);

CREATE TABLE IF NOT EXISTS public.referral_plan_commissions (
  plan_id text PRIMARY KEY,
  commission_percent numeric(5, 2) NOT NULL DEFAULT 0
    CHECK (commission_percent >= 0 AND commission_percent <= 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.referral_plan_commissions (plan_id, commission_percent)
VALUES
  ('plan_3day', 0),
  ('plan_7day', 0),
  ('plan_15day', 0),
  ('plan_30day', 0)
ON CONFLICT (plan_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.referral_attributions (
  referred_user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  referrer_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  referral_code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT referral_attributions_not_self CHECK (referred_user_id <> referrer_user_id)
);

CREATE INDEX IF NOT EXISTS referral_attributions_referrer_idx
  ON public.referral_attributions (referrer_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.referral_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  referred_user_id uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_user_id bigint CHECK (telegram_user_id > 0),
  plan_id text NOT NULL,
  razorpay_payment_id text NOT NULL UNIQUE,
  payment_amount numeric(12, 2) NOT NULL CHECK (payment_amount >= 0),
  commission_percent numeric(5, 2) NOT NULL CHECK (commission_percent >= 0 AND commission_percent <= 100),
  commission_amount numeric(12, 2) NOT NULL CHECK (commission_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT referral_commissions_referral_source_check
    CHECK (referred_user_id IS NOT NULL OR telegram_user_id IS NOT NULL)
);

ALTER TABLE public.referral_commissions
  ALTER COLUMN referred_user_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS telegram_user_id bigint;

ALTER TABLE public.referral_commissions
  DROP CONSTRAINT IF EXISTS referral_commissions_referral_source_check;
ALTER TABLE public.referral_commissions
  ADD CONSTRAINT referral_commissions_referral_source_check
  CHECK (referred_user_id IS NOT NULL OR telegram_user_id IS NOT NULL);

CREATE INDEX IF NOT EXISTS referral_commissions_referrer_idx
  ON public.referral_commissions (referrer_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.telegram_referral_attributions (
  telegram_user_id bigint PRIMARY KEY CHECK (telegram_user_id > 0),
  referrer_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  referral_code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS telegram_referral_attributions_referrer_idx
  ON public.telegram_referral_attributions (referrer_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.referral_payout_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  payout_upi_id text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'rejected')),
  transaction_reference text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  paid_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);

ALTER TABLE public.referral_payout_requests
  ADD COLUMN IF NOT EXISTS payout_upi_id text;

CREATE INDEX IF NOT EXISTS referral_payout_requests_referrer_idx
  ON public.referral_payout_requests (referrer_user_id, requested_at DESC);

ALTER TABLE public.referral_attributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_payout_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_plan_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_referral_attributions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own referral attribution" ON public.referral_attributions;
CREATE POLICY "Users read own referral attribution" ON public.referral_attributions
  FOR SELECT TO authenticated
  USING (auth.uid() = referrer_user_id OR auth.uid() = referred_user_id OR public.is_admin(auth.uid()));

DROP POLICY IF EXISTS "Referrers read own commissions" ON public.referral_commissions;
CREATE POLICY "Referrers read own commissions" ON public.referral_commissions
  FOR SELECT TO authenticated
  USING (auth.uid() = referrer_user_id OR public.is_admin(auth.uid()));

DROP POLICY IF EXISTS "Users read own payout requests" ON public.referral_payout_requests;
CREATE POLICY "Users read own payout requests" ON public.referral_payout_requests
  FOR SELECT TO authenticated
  USING (auth.uid() = referrer_user_id OR public.is_admin(auth.uid()));

DROP POLICY IF EXISTS "Admins read referral plan commissions" ON public.referral_plan_commissions;
CREATE POLICY "Admins read referral plan commissions" ON public.referral_plan_commissions
  FOR SELECT TO authenticated
  USING (public.is_admin(auth.uid()));

REVOKE ALL ON public.referral_attributions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.referral_commissions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.referral_payout_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.referral_plan_commissions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.referral_attributions, public.referral_commissions,
  public.referral_payout_requests, public.referral_plan_commissions TO authenticated;
REVOKE ALL ON public.telegram_referral_attributions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.telegram_referral_attributions TO service_role;

CREATE OR REPLACE FUNCTION public.protect_referral_profile_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (OLD.referral_code IS DISTINCT FROM NEW.referral_code
      OR OLD.referral_enabled IS DISTINCT FROM NEW.referral_enabled
      OR OLD.sales_agent IS DISTINCT FROM NEW.sales_agent)
     AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only administrators can change sales access.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_referral_profile_fields ON public.profiles;
CREATE TRIGGER trg_protect_referral_profile_fields
  BEFORE UPDATE OF referral_code, referral_enabled, sales_agent ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_referral_profile_fields();

CREATE OR REPLACE FUNCTION public.capture_signup_referral()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_code text;
BEGIN
  SELECT upper(trim(u.raw_user_meta_data ->> 'referral_code'))
    INTO v_code
  FROM auth.users AS u
  WHERE u.id = NEW.id;

  IF v_code IS NOT NULL AND v_code <> '' THEN
    INSERT INTO public.referral_attributions (referred_user_id, referrer_user_id, referral_code)
    SELECT NEW.id, p.id, p.referral_code
    FROM public.profiles AS p
    WHERE upper(p.referral_code) = v_code
      AND p.referral_enabled
      AND p.id <> NEW.id
    ON CONFLICT (referred_user_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_capture_signup_referral ON public.profiles;
CREATE TRIGGER trg_capture_signup_referral
  AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.capture_signup_referral();

CREATE OR REPLACE FUNCTION public.admin_set_referrer(p_user_id uuid, p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text;
  v_role text;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Administrator access required.';
  END IF;
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'Referral access setting is required.';
  END IF;

  SELECT role, referral_code INTO v_role, v_code
  FROM public.profiles
  WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found.';
  END IF;

  IF v_role = 'admin' AND NOT p_enabled THEN
    RAISE EXCEPTION 'Referral access is always enabled for administrator accounts.';
  END IF;

  IF p_enabled THEN
    IF v_code IS NULL THEN
      LOOP
        v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM public.profiles WHERE upper(referral_code) = v_code
        );
      END LOOP;
    END IF;

    UPDATE public.profiles
    SET referral_code = v_code, referral_enabled = true, sales_agent = true, updated_at = now()
    WHERE id = p_user_id;
  ELSE
    UPDATE public.profiles
    SET referral_enabled = false, sales_agent = false, updated_at = now()
    WHERE id = p_user_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'enabled', p_enabled, 'referral_code', v_code);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_enable_sales_partner_email(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_result jsonb;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Administrator access required.';
  END IF;
  IF p_email IS NULL OR length(trim(p_email)) < 3 THEN
    RAISE EXCEPTION 'Enter the partner account email address.';
  END IF;

  SELECT id INTO v_user_id
  FROM public.profiles
  WHERE lower(email) = lower(trim(p_email))
  LIMIT 1;
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No account found for that email address.';
  END IF;

  v_result := public.admin_set_referrer(v_user_id, true);
  RETURN v_result || jsonb_build_object('user_id', v_user_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_telegram_referral(
  p_telegram_user_id bigint,
  p_referral_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_referrer_id uuid;
  v_existing_referrer uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied.';
  END IF;
  IF p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
     OR p_referral_code IS NULL
     OR p_referral_code !~ '^[A-Za-z0-9_-]{1,64}$' THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  SELECT id INTO v_referrer_id
  FROM public.profiles
  WHERE upper(referral_code) = upper(p_referral_code)
    AND referral_enabled
    AND (sales_agent OR role = 'admin')
  LIMIT 1;
  IF v_referrer_id IS NULL THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.telegram_accounts
    WHERE telegram_user_id = p_telegram_user_id AND user_id = v_referrer_id
  ) THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  INSERT INTO public.telegram_referral_attributions (
    telegram_user_id, referrer_user_id, referral_code
  ) VALUES (p_telegram_user_id, v_referrer_id, upper(p_referral_code))
  ON CONFLICT (telegram_user_id) DO NOTHING;

  SELECT referrer_user_id INTO v_existing_referrer
  FROM public.telegram_referral_attributions
  WHERE telegram_user_id = p_telegram_user_id;

  RETURN jsonb_build_object(
    'success', true,
    'attributed', v_existing_referrer = v_referrer_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_plan_commission(p_plan_id text, p_percentage numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Administrator access required.';
  END IF;
  IF p_percentage IS NULL OR p_percentage < 0 OR p_percentage > 100 THEN
    RAISE EXCEPTION 'Commission percentage must be between 0 and 100.';
  END IF;

  UPDATE public.referral_plan_commissions
  SET commission_percent = p_percentage, updated_at = now()
  WHERE plan_id = p_plan_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown paid plan.';
  END IF;

  RETURN jsonb_build_object('success', true, 'plan_id', p_plan_id, 'commission_percent', p_percentage);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_referral_dashboard()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT jsonb_build_object(
    'enabled', COALESCE(p.referral_enabled, false),
    'admin_referrer', p.role = 'admin',
    'sales_agent', COALESCE(p.sales_agent, false) OR p.role = 'admin',
    'referral_code', p.referral_code,
    'signups',
      (SELECT count(*) FROM public.referral_attributions a WHERE a.referrer_user_id = v_user_id)
      + (SELECT count(*) FROM public.telegram_referral_attributions a WHERE a.referrer_user_id = v_user_id),
    'purchases', (SELECT count(*) FROM public.referral_commissions c WHERE c.referrer_user_id = v_user_id),
    'earnings', COALESCE((SELECT sum(c.commission_amount) FROM public.referral_commissions c WHERE c.referrer_user_id = v_user_id), 0),
    'available', GREATEST(
      COALESCE((SELECT sum(c.commission_amount) FROM public.referral_commissions c WHERE c.referrer_user_id = v_user_id), 0)
      - COALESCE((SELECT sum(r.amount) FROM public.referral_payout_requests r
        WHERE r.referrer_user_id = v_user_id AND r.status IN ('pending', 'paid')), 0),
      0
    ),
    'commission_history', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id,
        'subscriber_email', COALESCE(
          subscriber.email,
          payment.user_email,
          CASE WHEN c.telegram_user_id IS NOT NULL
            THEN 'Telegram user ' || c.telegram_user_id::text
            ELSE 'Premium subscriber'
          END
        ),
        'plan_id', c.plan_id,
        'plan_name', COALESCE(payment.plan_name, CASE c.plan_id
          WHEN 'plan_3day' THEN '3-Day Premium'
          WHEN 'plan_7day' THEN '7-Day Premium'
          WHEN 'plan_15day' THEN '15-Day Premium'
          WHEN 'plan_30day' THEN '30-Day Premium'
          ELSE c.plan_id
        END),
        'commission_source', CASE WHEN c.telegram_user_id IS NOT NULL THEN 'Telegram bot' ELSE 'Website' END,
        'payment_amount', c.payment_amount,
        'commission_percent', c.commission_percent,
        'commission_amount', c.commission_amount,
        'created_at', c.created_at
      ) ORDER BY c.created_at DESC)
      FROM (
        SELECT *
        FROM public.referral_commissions
        WHERE referrer_user_id = v_user_id
        ORDER BY created_at DESC
        LIMIT 100
      ) c
      LEFT JOIN public.profiles subscriber ON subscriber.id = c.referred_user_id
      LEFT JOIN public.payments payment ON payment.razorpay_payment_id = c.razorpay_payment_id
    ), '[]'::jsonb),
    'payouts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.id, 'amount', r.amount, 'status', r.status,
        'payout_upi_id', r.payout_upi_id,
        'transaction_reference', r.transaction_reference,
        'requested_at', r.requested_at, 'paid_at', r.paid_at
      ) ORDER BY r.requested_at DESC)
      FROM public.referral_payout_requests r
      WHERE r.referrer_user_id = v_user_id
    ), '[]'::jsonb)
  )
  INTO v_result
  FROM public.profiles p
  WHERE p.id = v_user_id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'User profile not found.';
  END IF;
  RETURN v_result;
END;
$$;

DROP FUNCTION IF EXISTS public.request_referral_payout(numeric);

CREATE OR REPLACE FUNCTION public.request_referral_payout(p_amount numeric, p_upi_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_earned numeric(12, 2);
  v_reserved numeric(12, 2);
  v_payout_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Enter a positive payout amount with up to two decimal places.';
  END IF;
  IF p_upi_id IS NULL OR trim(p_upi_id) !~* '^[a-z0-9._-]{2,100}@[a-z0-9.-]{2,64}$' THEN
    RAISE EXCEPTION 'Enter a valid UPI ID for your withdrawal.';
  END IF;

  PERFORM 1 FROM public.profiles
  WHERE id = v_user_id AND referral_enabled
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referral access is not enabled for this account.';
  END IF;

  SELECT COALESCE(sum(commission_amount), 0) INTO v_earned
  FROM public.referral_commissions WHERE referrer_user_id = v_user_id;
  SELECT COALESCE(sum(amount), 0) INTO v_reserved
  FROM public.referral_payout_requests
  WHERE referrer_user_id = v_user_id AND status IN ('pending', 'paid');

  IF p_amount > GREATEST(v_earned - v_reserved, 0) THEN
    RAISE EXCEPTION 'Requested payout exceeds your available referral balance.';
  END IF;

  INSERT INTO public.referral_payout_requests (referrer_user_id, amount, payout_upi_id)
  VALUES (v_user_id, p_amount, trim(p_upi_id))
  RETURNING id INTO v_payout_id;

  RETURN jsonb_build_object('success', true, 'payout_request_id', v_payout_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_referral_overview()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Administrator access required.';
  END IF;

  RETURN jsonb_build_object(
    'plans', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'plan_id', r.plan_id, 'commission_percent', r.commission_percent
      ) ORDER BY r.plan_id)
      FROM public.referral_plan_commissions r
    ), '[]'::jsonb),
    'payouts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.id, 'referrer_user_id', r.referrer_user_id,
        'email', p.email, 'full_name', p.full_name,
        'amount', r.amount, 'status', r.status,
        'payout_upi_id', r.payout_upi_id,
        'transaction_reference', r.transaction_reference,
        'requested_at', r.requested_at
      ) ORDER BY r.requested_at DESC)
      FROM (
        SELECT * FROM public.referral_payout_requests
        ORDER BY requested_at DESC LIMIT 100
      ) r
      JOIN public.profiles p ON p.id = r.referrer_user_id
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_mark_referral_payout_paid(p_payout_id uuid, p_transaction_reference text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Administrator access required.';
  END IF;
  IF p_transaction_reference IS NULL
     OR length(trim(p_transaction_reference)) < 1
     OR length(trim(p_transaction_reference)) > 120 THEN
    RAISE EXCEPTION 'Enter a transaction reference between 1 and 120 characters.';
  END IF;

  UPDATE public.referral_payout_requests
  SET status = 'paid',
      transaction_reference = trim(p_transaction_reference),
      paid_at = now(),
      paid_by = auth.uid()
  WHERE id = p_payout_id AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending payout request not found.';
  END IF;

  RETURN jsonb_build_object('success', true, 'payout_request_id', p_payout_id);
END;
$$;

-- Website subscriptions remain unchanged but do not earn sales-partner commissions;
-- commissions are recorded only by activate_telegram_subscription for bot payments.
CREATE OR REPLACE FUNCTION public.activate_subscription(
  p_user_id uuid,
  p_plan_id text,
  p_plan_name text,
  p_amount numeric,
  p_razorpay_order_id text,
  p_razorpay_payment_id text,
  p_razorpay_signature text,
  p_days integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_end timestamptz;
  v_user_email text;
  v_expected_amount numeric;
  v_expected_days integer;
  v_plan_name text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access Denied: subscription activation is server-only.';
  END IF;

  CASE p_plan_id
    WHEN 'plan_3day' THEN
      v_expected_amount := 29;
      v_expected_days := 3;
      v_plan_name := '3-Day Premium';
    WHEN 'plan_7day' THEN
      v_expected_amount := 49;
      v_expected_days := 7;
      v_plan_name := '7-Day Premium';
    WHEN 'plan_15day' THEN
      v_expected_amount := 79;
      v_expected_days := 15;
      v_plan_name := '15-Day Premium';
    WHEN 'plan_30day' THEN
      v_expected_amount := 149;
      v_expected_days := 30;
      v_plan_name := '30-Day Premium';
    ELSE
      RAISE EXCEPTION 'Invalid subscription plan.';
  END CASE;

  IF p_user_id IS NULL
     OR p_razorpay_payment_id IS NULL
     OR length(trim(p_razorpay_payment_id)) < 4
     OR p_amount IS DISTINCT FROM v_expected_amount
     OR p_days IS DISTINCT FROM v_expected_days THEN
    RAISE EXCEPTION 'Invalid verified payment data.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_razorpay_payment_id));
  IF EXISTS (
    SELECT 1 FROM public.payments WHERE razorpay_payment_id = p_razorpay_payment_id
  ) THEN
    SELECT valid_until INTO v_end
    FROM public.payments
    WHERE razorpay_payment_id = p_razorpay_payment_id
    LIMIT 1;
    RETURN jsonb_build_object(
      'success', true, 'subscription_tier', 'premium',
      'valid_until', v_end, 'already_activated', true
    );
  END IF;

  SELECT GREATEST(COALESCE(subscription_end, now()), now())
         + (v_expected_days || ' days')::interval
  INTO v_end
  FROM public.profiles
  WHERE id = p_user_id;
  IF v_end IS NULL THEN
    RAISE EXCEPTION 'Subscription profile was not found.';
  END IF;

  SELECT email INTO v_user_email FROM public.profiles WHERE id = p_user_id;
  IF v_user_email IS NULL THEN
    v_user_email := 'user@terawala.com';
  END IF;

  PERFORM set_config('terawala.trusted_context', 'true', true);

  INSERT INTO public.payments (
    user_id, user_email, plan_id, plan_name, amount, currency, status,
    razorpay_order_id, razorpay_payment_id, valid_until, created_at
  ) VALUES (
    p_user_id, v_user_email, p_plan_id, v_plan_name, v_expected_amount,
    'INR', 'success', p_razorpay_order_id, p_razorpay_payment_id, v_end, now()
  );

  UPDATE public.profiles
  SET subscription_tier = 'premium',
      subscription_status = 'active',
      subscription_end = v_end,
      subscription_plan_name = v_plan_name,
      subscription_plan_id = p_plan_id,
      daily_limit = 99999,
      updated_at = now()
  WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'success', true, 'subscription_tier', 'premium', 'valid_until', v_end
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.admin_set_referrer(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.admin_enable_sales_partner_email(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.record_telegram_referral(bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.admin_set_plan_commission(text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_referral_dashboard() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.request_referral_payout(numeric, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.admin_get_referral_overview() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.admin_mark_referral_payout_paid(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.activate_subscription(uuid, text, text, numeric, text, text, text, integer)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_set_referrer(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_enable_sales_partner_email(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_telegram_referral(bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_plan_commission(text, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_referral_dashboard() TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_referral_payout(numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_referral_overview() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_mark_referral_payout_paid(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.activate_subscription(uuid, text, text, numeric, text, text, text, integer)
  TO service_role;
