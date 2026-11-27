BEGIN;

-- Requires the AudioNet phase 3 and separate-wallet migrations.
DO $$
BEGIN
  IF to_regprocedure('public.reserve_transcription_credit(uuid,text,text,integer,text)') IS NULL THEN
    RAISE EXCEPTION 'Apply the AudioNet separate-wallet migration before installing Admin';
  END IF;
END
$$;

CREATE TABLE public.audionet_staff (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','support','viewer'))
);

CREATE TABLE public.audionet_customer_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'basic' CHECK (plan IN ('basic','premium')),
  unlimited boolean NOT NULL DEFAULT false,
  blocked boolean NOT NULL DEFAULT false,
  stripe_customer_id text UNIQUE CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$')
);

CREATE TABLE public.audionet_admin_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor uuid NOT NULL,
  target uuid NOT NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.audionet_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audionet_customer_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audionet_admin_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audionet_staff, public.audionet_customer_settings, public.audionet_admin_audit
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.audionet_staff, public.audionet_customer_settings, public.audionet_admin_audit TO service_role;

CREATE FUNCTION public.an_admin_users(p_search text, p_offset integer, p_target uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(row_data)), '[]') FROM (
    SELECT u.id, u.email::text AS email, p.full_name, u.created_at, u.last_sign_in_at,
      coalesce(s.plan, 'basic') AS plan, coalesce(s.unlimited,false) AS unlimited,
      coalesce(s.blocked,false) OR coalesce(u.banned_until > now(),false) AS blocked,
      coalesce(s.blocked,false) AS panel_blocked,
      s.stripe_customer_id, staff.role,
      coalesce(l.balance_seconds,0) AS live_seconds,
      coalesce(t.balance_seconds,0) AS test_seconds
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    LEFT JOIN public.audionet_customer_settings s ON s.user_id = u.id
    LEFT JOIN public.audionet_staff staff ON staff.user_id = u.id
    LEFT JOIN public.credit_accounts l ON l.user_id = u.id AND l.wallet = 'live'
    LEFT JOIN public.credit_accounts t ON t.user_id = u.id AND t.wallet = 'test'
    WHERE (p_target IS NULL OR u.id = p_target)
      AND (p_search = '' OR strpos(lower(coalesce(u.email,'')),lower(p_search)) > 0
        OR strpos(lower(coalesce(p.full_name,'')),lower(p_search)) > 0 OR u.id::text = p_search)
    ORDER BY u.created_at DESC, u.id
    LIMIT 26 OFFSET greatest(p_offset,0)
  ) row_data;
$$;

CREATE FUNCTION public.an_admin_report() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'users', (SELECT count(*) FROM auth.users),
    'new_users', (SELECT count(*) FROM auth.users WHERE created_at >= now()-interval '30 days'),
    'premium', (SELECT count(*) FROM public.audionet_customer_settings WHERE plan = 'premium'),
    'blocked', (SELECT count(*) FROM auth.users u LEFT JOIN public.audionet_customer_settings s ON s.user_id=u.id
      WHERE s.blocked OR u.banned_until > now()),
    'payments', (SELECT count(*) FROM public.credit_movements WHERE kind='stripe_live' AND wallet='live' AND created_at >= now()-interval '30 days'),
    'gross_cents', (SELECT coalesce(sum(amount_cents),0) FROM public.credit_movements WHERE kind='stripe_live' AND wallet='live' AND created_at >= now()-interval '30 days'),
    'audio_seconds', (SELECT coalesce(sum(duration_seconds),0) FROM public.usage_records WHERE created_at >= now()-interval '30 days')
  );
$$;

CREATE FUNCTION public.an_admin_change(p_actor uuid, p_target uuid, p_action text, p_details jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor_role text;
  target_role text;
  new_role text;
  previous jsonb;
BEGIN
  -- Serialize staff and customer changes, including role changes to the actor.
  PERFORM pg_catalog.pg_advisory_xact_lock(275728401);
  SELECT role INTO actor_role FROM public.audionet_staff WHERE user_id=p_actor;
  SELECT role INTO target_role FROM public.audionet_staff WHERE user_id=p_target;
  IF actor_role IS NULL OR actor_role = 'viewer' OR NOT EXISTS (
    SELECT 1 FROM auth.users u LEFT JOIN public.audionet_customer_settings s ON s.user_id=u.id
    WHERE u.id=p_actor AND NOT coalesce(s.blocked,false) AND NOT coalesce(u.banned_until > now(),false)
  ) THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM auth.users WHERE id=p_target FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;

  IF p_action = 'role' THEN
    new_role := p_details->>'role';
    IF actor_role <> 'owner' OR target_role = 'owner' OR p_actor=p_target
      OR (new_role IS NOT NULL AND new_role NOT IN ('admin','support','viewer')) THEN
      RAISE insufficient_privilege;
    END IF;
    IF new_role IS NULL THEN
      DELETE FROM public.audionet_staff WHERE user_id=p_target;
    ELSE
      IF EXISTS (SELECT 1 FROM public.audionet_customer_settings WHERE user_id=p_target AND blocked) THEN
        RAISE EXCEPTION 'Blocked account';
      END IF;
      INSERT INTO public.audionet_staff VALUES (p_target,new_role)
        ON CONFLICT (user_id) DO UPDATE SET role=excluded.role;
    END IF;
    previous := jsonb_build_object('role',target_role);
  ELSE
    IF target_role IS NOT NULL AND (actor_role <> 'owner' OR target_role='owner') THEN
      RAISE insufficient_privilege;
    END IF;
    IF p_action = 'name' THEN
      SELECT jsonb_build_object('full_name',full_name) INTO previous FROM public.profiles WHERE id=p_target;
      INSERT INTO public.profiles(id,full_name) VALUES (p_target,p_details->>'full_name')
        ON CONFLICT (id) DO UPDATE SET full_name=excluded.full_name;
    ELSIF p_action = 'settings' AND actor_role IN ('owner','admin') AND target_role IS NULL THEN
      INSERT INTO public.audionet_customer_settings(user_id) VALUES (p_target) ON CONFLICT DO NOTHING;
      SELECT to_jsonb(s)-'user_id' INTO previous FROM public.audionet_customer_settings s WHERE user_id=p_target;
      UPDATE public.audionet_customer_settings SET
        plan=coalesce(p_details->>'plan',plan),
        unlimited=coalesce((p_details->>'unlimited')::boolean,unlimited),
        blocked=coalesce((p_details->>'blocked')::boolean,blocked),
        stripe_customer_id=CASE WHEN p_details ? 'stripe_customer_id'
          THEN p_details->>'stripe_customer_id' ELSE stripe_customer_id END
      WHERE user_id=p_target;
    ELSIF p_action IN ('recovery_requested','recovery_sent') THEN
      IF p_action='recovery_requested' AND EXISTS (
        SELECT 1 FROM public.audionet_admin_audit WHERE target=p_target AND action=p_action
          AND created_at > now()-interval '1 minute'
      ) THEN RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='Recovery cooldown'; END IF;
    ELSE
      RAISE insufficient_privilege;
    END IF;
  END IF;
  INSERT INTO public.audionet_admin_audit(actor,target,action,details)
    VALUES (p_actor,p_target,p_action,jsonb_build_object('before',previous,'change',p_details));
END;
$$;

CREATE FUNCTION public.an_customer_blocked(p_target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT blocked FROM public.audionet_customer_settings WHERE user_id=p_target),false);
$$;

ALTER TABLE public.credit_reservations DROP CONSTRAINT credit_reservations_seconds_check;
ALTER TABLE public.credit_reservations ADD CONSTRAINT credit_reservations_seconds_check CHECK (seconds >= 0);

CREATE OR REPLACE FUNCTION public.consume_reserved_credit() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  reserved_wallet text;
  reserved_seconds integer;
BEGIN
  SELECT wallet INTO reserved_wallet FROM public.credit_reservations
    WHERE transcription_id=NEW.transcription_id AND user_id=NEW.user_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  PERFORM 1 FROM public.credit_accounts WHERE user_id=NEW.user_id AND wallet=reserved_wallet FOR UPDATE;
  DELETE FROM public.credit_reservations
    WHERE transcription_id=NEW.transcription_id AND user_id=NEW.user_id AND wallet=reserved_wallet
    RETURNING seconds INTO reserved_seconds;
  IF NOT FOUND OR reserved_seconds=0 THEN RETURN NEW; END IF;
  UPDATE public.credit_accounts SET balance_seconds=balance_seconds-reserved_seconds
    WHERE user_id=NEW.user_id AND wallet=reserved_wallet;
  INSERT INTO public.credit_movements(user_id,wallet,kind,reference,seconds,label)
    SELECT NEW.user_id,reserved_wallet,'transcription',NEW.transcription_id::text,-reserved_seconds,filename
    FROM public.transcriptions WHERE id=NEW.transcription_id;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.reserve_transcription_credit(uuid,text,text,integer,text)
  RENAME TO an_reserve_metered_credit;
REVOKE ALL ON FUNCTION public.an_reserve_metered_credit(uuid,text,text,integer,text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.reserve_transcription_credit(
  p_user_id uuid, p_filename text, p_language text, p_seconds integer, p_wallet text DEFAULT 'test'
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  unlimited_access boolean;
  is_blocked boolean;
  transcription uuid;
BEGIN
  IF p_seconds IS NULL OR p_seconds <= 0 OR p_wallet IS NULL OR p_wallet NOT IN ('live','test') THEN
    RAISE invalid_parameter_value;
  END IF;
  SELECT coalesce(s.blocked,false) OR coalesce(u.banned_until > now(),false), coalesce(s.unlimited,false)
    INTO is_blocked, unlimited_access
    FROM auth.users u LEFT JOIN public.audionet_customer_settings s ON s.user_id=u.id
    WHERE u.id=p_user_id FOR SHARE OF u;
  IF NOT FOUND OR is_blocked THEN RETURN NULL; END IF;
  IF NOT unlimited_access THEN
    RETURN public.an_reserve_metered_credit(p_user_id,p_filename,p_language,p_seconds,p_wallet);
  END IF;
  INSERT INTO public.transcriptions(user_id,filename,language,status)
    VALUES (p_user_id,p_filename,p_language,'processing') RETURNING id INTO transcription;
  INSERT INTO public.credit_accounts(user_id,wallet) VALUES (p_user_id,p_wallet)
    ON CONFLICT DO NOTHING;
  INSERT INTO public.credit_reservations(transcription_id,user_id,wallet,seconds)
    VALUES (transcription,p_user_id,p_wallet,0);
  RETURN transcription;
END;
$$;

-- Reject new customer transcription rows even when metering is paused.
CREATE FUNCTION public.an_guard_transcription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM auth.users WHERE id=NEW.user_id FOR SHARE;
  IF public.an_customer_blocked(NEW.user_id) THEN RAISE insufficient_privilege; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER an_guard_transcription BEFORE INSERT ON public.transcriptions
  FOR EACH ROW EXECUTE FUNCTION public.an_guard_transcription();

REVOKE ALL ON FUNCTION public.an_admin_users(text,integer,uuid), public.an_admin_report(),
  public.an_admin_change(uuid,uuid,text,jsonb), public.an_customer_blocked(uuid),
  public.reserve_transcription_credit(uuid,text,text,integer,text), public.an_guard_transcription()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.an_admin_users(text,integer,uuid), public.an_admin_report(),
  public.an_admin_change(uuid,uuid,text,jsonb), public.an_customer_blocked(uuid),
  public.reserve_transcription_credit(uuid,text,text,integer,text) TO service_role;

CREATE INDEX an_admin_payment_idx ON public.credit_movements(id DESC)
  WHERE kind IN ('stripe_live','stripe_test');
CREATE INDEX an_admin_recovery_idx ON public.audionet_admin_audit(target,created_at DESC)
  WHERE action='recovery_requested';

NOTIFY pgrst, 'reload schema';
COMMIT;
