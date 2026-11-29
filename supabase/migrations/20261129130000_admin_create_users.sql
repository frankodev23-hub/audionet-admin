BEGIN;

DO $$
BEGIN
  IF to_regclass('public.audionet_user_profiles') IS NULL THEN
    RAISE EXCEPTION 'Apply AudioNet migration 20261129120000_user_profiles.sql first';
  END IF;
END;
$$;

-- Runs only for accounts created by the server with a provisioning payload
-- in app_metadata. Public registration writes user_metadata instead.
CREATE OR REPLACE FUNCTION public.an_admin_provision_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  provisioning jsonb := NEW.raw_app_meta_data->'audionet_admin_provisioning';
  operator_id uuid := (provisioning->>'actor')::uuid;
  operator_role text;
  staff_role text := provisioning->>'role';
  customer_plan text := provisioning->>'plan';
  unlimited_credits boolean := (provisioning->>'unlimited')::boolean;
  blocked_account boolean := (provisioning->>'blocked')::boolean;
  stripe_customer text := provisioning->>'stripe_customer_id';
  display_name text := provisioning->>'full_name';
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(275728401);
  SELECT staff.role INTO operator_role
  FROM public.audionet_staff staff
  JOIN auth.users account ON account.id = staff.user_id
  LEFT JOIN public.audionet_customer_settings settings ON settings.user_id = staff.user_id
  WHERE staff.user_id = operator_id
    AND NOT coalesce(settings.blocked, false)
    AND NOT coalesce(account.banned_until > now(), false);

  IF operator_role IS NULL OR operator_role NOT IN ('owner', 'admin')
    OR customer_plan IS NULL OR customer_plan NOT IN ('basic', 'premium')
    OR unlimited_credits IS NULL OR blocked_account IS NULL
    OR (staff_role IS NOT NULL AND (
      operator_role <> 'owner' OR staff_role NOT IN ('admin', 'support', 'viewer')
      OR blocked_account OR unlimited_credits OR customer_plan <> 'basic' OR stripe_customer IS NOT NULL
    )) THEN
    RAISE insufficient_privilege;
  END IF;

  INSERT INTO public.profiles(id, full_name) VALUES (NEW.id, display_name)
    ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  INSERT INTO public.audionet_user_profiles(user_id, full_name, phone, address)
    VALUES (NEW.id, display_name, coalesce(provisioning->>'phone', ''), coalesce(provisioning->>'address', ''))
    ON CONFLICT (user_id) DO UPDATE SET
      full_name = excluded.full_name, phone = excluded.phone, address = excluded.address;

  IF staff_role IS NOT NULL THEN
    INSERT INTO public.audionet_staff(user_id, role) VALUES (NEW.id, staff_role);
  ELSE
    INSERT INTO public.audionet_customer_settings(user_id, plan, unlimited, blocked, stripe_customer_id)
      VALUES (NEW.id, customer_plan, unlimited_credits, blocked_account, stripe_customer)
      ON CONFLICT (user_id) DO UPDATE SET plan = excluded.plan, unlimited = excluded.unlimited,
        blocked = excluded.blocked, stripe_customer_id = excluded.stripe_customer_id;
  END IF;

  INSERT INTO public.audionet_admin_audit(actor, target, action, details)
    VALUES (operator_id, NEW.id, 'user_created',
      jsonb_build_object('change', jsonb_build_object(
        'role', staff_role, 'plan', customer_plan, 'unlimited', unlimited_credits, 'blocked', blocked_account
      )));

  UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data - 'audionet_admin_provisioning' WHERE id = NEW.id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.an_admin_provision_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS an_admin_provision_user ON auth.users;
CREATE CONSTRAINT TRIGGER an_admin_provision_user
  AFTER INSERT ON auth.users DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.raw_app_meta_data ? 'audionet_admin_provisioning')
  EXECUTE FUNCTION public.an_admin_provision_user();

CREATE OR REPLACE FUNCTION public.an_admin_user_creation_ready()
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT to_regclass('public.audionet_user_profiles') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = 'auth.users'::regclass AND tgname = 'an_admin_provision_user'
        AND tgenabled IN ('O', 'A')
    );
$$;
REVOKE ALL ON FUNCTION public.an_admin_user_creation_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.an_admin_user_creation_ready() TO service_role;

COMMIT;
