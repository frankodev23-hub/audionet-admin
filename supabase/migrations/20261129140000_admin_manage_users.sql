BEGIN;

CREATE OR REPLACE FUNCTION public.an_admin_users(p_search text, p_offset integer, p_target uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(row_data)), '[]') FROM (
    SELECT u.id, u.email::text AS email, p.full_name, u.created_at, u.last_sign_in_at,
      coalesce(s.plan, 'basic') AS plan, coalesce(s.unlimited,false) AS unlimited,
      coalesce(s.blocked,false) OR coalesce(u.banned_until > now(),false) AS blocked,
      coalesce(s.blocked,false) AS panel_blocked,
      s.stripe_customer_id, staff.role,
      coalesce(l.balance_seconds,0) AS live_seconds,
      coalesce(t.balance_seconds,0) AS test_seconds,
      CASE WHEN p_target IS NOT NULL THEN profile.avatar END AS avatar
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    LEFT JOIN public.audionet_customer_settings s ON s.user_id = u.id
    LEFT JOIN public.audionet_staff staff ON staff.user_id = u.id
    LEFT JOIN public.credit_accounts l ON l.user_id = u.id AND l.wallet = 'live'
    LEFT JOIN public.credit_accounts t ON t.user_id = u.id AND t.wallet = 'test'
    LEFT JOIN public.audionet_user_profiles profile ON p_target IS NOT NULL AND profile.user_id = u.id
    WHERE u.deleted_at IS NULL
      AND (p_target IS NULL OR u.id = p_target)
      AND (p_search = '' OR strpos(lower(coalesce(u.email,'')),lower(p_search)) > 0
        OR strpos(lower(coalesce(p.full_name,'')),lower(p_search)) > 0 OR u.id::text = p_search)
    ORDER BY u.created_at DESC, u.id
    LIMIT 26 OFFSET greatest(p_offset,0)
  ) row_data;
$$;

CREATE OR REPLACE FUNCTION public.an_admin_sensitive_user_action(
  p_actor uuid, p_target uuid, p_action text, p_avatar text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor_role text;
  target_role text;
  target_name text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(275728401);
  SELECT staff.role INTO actor_role
  FROM public.audionet_staff staff
  JOIN auth.users account ON account.id = staff.user_id
  LEFT JOIN public.audionet_customer_settings settings ON settings.user_id = staff.user_id
  WHERE staff.user_id = p_actor AND account.deleted_at IS NULL
    AND NOT coalesce(settings.blocked, false) AND NOT coalesce(account.banned_until > now(), false);
  IF actor_role IS NULL THEN RAISE insufficient_privilege; END IF;

  SELECT staff.role, coalesce(nullif(profile.full_name, ''), nullif(base.full_name, ''),
    nullif(account.raw_user_meta_data->>'full_name', ''), account.email, 'Usuario')
  INTO target_role, target_name
  FROM auth.users account
  LEFT JOIN public.audionet_staff staff ON staff.user_id = account.id
  LEFT JOIN public.profiles base ON base.id = account.id
  LEFT JOIN public.audionet_user_profiles profile ON profile.user_id = account.id
  WHERE account.id = p_target AND account.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE no_data_found; END IF;

  IF p_action = 'avatar' THEN
    IF actor_role NOT IN ('owner','admin') OR target_role = 'owner' OR (target_role IS NOT NULL AND actor_role <> 'owner') THEN
      RAISE insufficient_privilege;
    END IF;
    IF p_avatar IS NULL OR length(p_avatar) > 174787
      OR (p_avatar <> '' AND left(p_avatar, length('data:image/jpeg;base64,')) <> 'data:image/jpeg;base64,') THEN
      RAISE invalid_parameter_value;
    END IF;
    INSERT INTO public.audionet_user_profiles(user_id, full_name, avatar)
      VALUES (p_target, left(target_name, 100), p_avatar)
      ON CONFLICT (user_id) DO UPDATE SET avatar = excluded.avatar;
  ELSIF p_action IN ('password_reset_requested', 'user_delete_requested') THEN
    IF actor_role <> 'owner' OR target_role = 'owner' OR p_actor = p_target THEN
      RAISE insufficient_privilege;
    END IF;
  ELSE
    RAISE invalid_parameter_value;
  END IF;
  INSERT INTO public.audionet_admin_audit(actor, target, action) VALUES (p_actor, p_target, p_action);
END;
$$;

REVOKE ALL ON FUNCTION public.an_admin_sensitive_user_action(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.an_admin_sensitive_user_action(uuid,uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.an_block_deleted_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.audionet_staff WHERE user_id = NEW.id AND role = 'owner') THEN
    RAISE insufficient_privilege;
  END IF;
  DELETE FROM public.audionet_staff WHERE user_id = NEW.id;
  INSERT INTO public.audionet_customer_settings(user_id, blocked) VALUES (NEW.id, true)
    ON CONFLICT (user_id) DO UPDATE SET blocked = true;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.an_block_deleted_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS an_block_deleted_user ON auth.users;
CREATE TRIGGER an_block_deleted_user AFTER UPDATE OF deleted_at ON auth.users
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION public.an_block_deleted_user();

COMMIT;
