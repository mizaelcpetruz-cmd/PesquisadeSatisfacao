-- Migration: Comprehensive Security Hardening & Isolation
-- Addresses findings and requirements:
-- 4 & 14. Restrict RLS on surveys (revoke direct INSERT/UPDATE/DELETE from authenticated)
-- 5 & 13. Restrict profiles and surveys read access (approved staff only, users can only read own profile)
-- 9 & 15. Protect sensitive columns in profiles with safe service_role / admin recognition
-- 10 & 11. Remove first-user auto-promotion; new users default to 'operador' and 'pending'
-- 18. Persistent webhook event deduplication table
-- 19. Prevent arbitrary insert into system_logs

-- 1. Persistent Webhook Deduplication (Item 18)
CREATE TABLE IF NOT EXISTS public.webhook_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS webhook_events_created_at_idx ON public.webhook_events (created_at);
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.webhook_events TO service_role;
REVOKE ALL ON public.webhook_events FROM anon, authenticated;

-- 2. Approval Helper & Strict Role Verification (Requires status = 'approved')
-- Fix profiles.status CHECK constraint to support 'disabled' in addition to 'pending', 'approved', 'rejected'
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_status_check;
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'profiles'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'disabled'));

CREATE OR REPLACE FUNCTION public.is_approved_user(_user_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = _user_id AND p.status = 'approved'
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_user(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_approved_user(UUID) TO authenticated, service_role;

-- 3. Restrict has_role Enumeration & Enforce Approval State (Finding 18 + RLS Pending Bypass Fix)
CREATE OR REPLACE FUNCTION public.has_role(_user_id UUID, _role public.app_role)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE 
    WHEN (
      auth.uid() = _user_id
      OR (
        public.is_approved_user(auth.uid())
        AND EXISTS (
          SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
        )
      )
    ) THEN
      public.is_approved_user(_user_id)
      AND EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
    ELSE FALSE
  END;
$$;

REVOKE ALL ON FUNCTION public.has_role(UUID, public.app_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(UUID, public.app_role) TO authenticated, service_role;

-- 4. Restrict surveys RLS (Items 4, 13, 14)
REVOKE INSERT, UPDATE, DELETE ON public.surveys FROM anon, authenticated;
DROP POLICY IF EXISTS "surveys insert auth" ON public.surveys;
DROP POLICY IF EXISTS "surveys update auth" ON public.surveys;
DROP POLICY IF EXISTS "surveys delete admin" ON public.surveys;
DROP POLICY IF EXISTS "surveys read auth" ON public.surveys;
DROP POLICY IF EXISTS "surveys read approved staff" ON public.surveys;

-- Only approved staff (admin or operador) can view surveys
CREATE POLICY "surveys read approved staff" ON public.surveys
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  );

-- Approved admins can delete if necessary
CREATE POLICY "surveys delete admin" ON public.surveys
  FOR DELETE TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND public.has_role(auth.uid(), 'admin')
  );

-- 5. Restrict message_templates, schedules, survey_responses, app_settings, and user_roles RLS
-- 5a. message_templates: Only approved admin or operador can read or manage
DROP POLICY IF EXISTS "templates read auth" ON public.message_templates;
DROP POLICY IF EXISTS "templates admin manage" ON public.message_templates;
DROP POLICY IF EXISTS "templates read approved staff" ON public.message_templates;
DROP POLICY IF EXISTS "templates manage approved staff" ON public.message_templates;

CREATE POLICY "templates read approved staff" ON public.message_templates
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  );

CREATE POLICY "templates manage approved staff" ON public.message_templates
  FOR ALL TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  )
  WITH CHECK (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  );

-- 5b. schedules: Only approved admin or operador can read or manage
DROP POLICY IF EXISTS "schedules read auth" ON public.schedules;
DROP POLICY IF EXISTS "schedules admin manage" ON public.schedules;
DROP POLICY IF EXISTS "schedules read approved staff" ON public.schedules;
DROP POLICY IF EXISTS "schedules manage approved staff" ON public.schedules;

CREATE POLICY "schedules read approved staff" ON public.schedules
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  );

CREATE POLICY "schedules manage approved staff" ON public.schedules
  FOR ALL TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  )
  WITH CHECK (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  );

-- 5c. survey_responses: Revoke direct writes, restrict SELECT to approved staff only
REVOKE INSERT, UPDATE, DELETE ON public.survey_responses FROM anon, authenticated;
DROP POLICY IF EXISTS "responses read auth" ON public.survey_responses;
DROP POLICY IF EXISTS "responses read approved staff" ON public.survey_responses;

CREATE POLICY "responses read approved staff" ON public.survey_responses
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND (
      public.has_role(auth.uid(), 'admin') OR 
      public.has_role(auth.uid(), 'operador')
    )
  );

-- 5d. app_settings: Only approved admins can read or write
DROP POLICY IF EXISTS "app_settings admin read" ON public.app_settings;
DROP POLICY IF EXISTS "app_settings admin write" ON public.app_settings;

CREATE POLICY "app_settings admin read" ON public.app_settings
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND public.has_role(auth.uid(), 'admin')
  );

CREATE POLICY "app_settings admin write" ON public.app_settings
  FOR ALL TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND public.has_role(auth.uid(), 'admin')
  )
  WITH CHECK (
    public.is_approved_user(auth.uid())
    AND public.has_role(auth.uid(), 'admin')
  );

-- 5e. user_roles: Only approved users can read their own role; only approved admins can manage roles
REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM anon, authenticated;
DROP POLICY IF EXISTS "roles read all authenticated" ON public.user_roles;
DROP POLICY IF EXISTS "user_roles self read" ON public.user_roles;
DROP POLICY IF EXISTS "user_roles admin manage" ON public.user_roles;

CREATE POLICY "user_roles self read" ON public.user_roles
  FOR SELECT TO authenticated
  USING (
    (user_id = auth.uid() AND public.is_approved_user(auth.uid()))
    OR (public.is_approved_user(auth.uid()) AND public.has_role(auth.uid(), 'admin'))
  );

CREATE POLICY "user_roles admin manage" ON public.user_roles
  FOR ALL TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND public.has_role(auth.uid(), 'admin')
  )
  WITH CHECK (
    public.is_approved_user(auth.uid())
    AND public.has_role(auth.uid(), 'admin')
  );

-- 6. Profiles RLS & Column Permissions (Items 5, 9, 15)
DROP POLICY IF EXISTS "profiles read all authenticated" ON public.profiles;
DROP POLICY IF EXISTS "profiles read own or admin" ON public.profiles;
DROP POLICY IF EXISTS "profiles update own" ON public.profiles;
DROP POLICY IF EXISTS "profiles admin update" ON public.profiles;

CREATE POLICY "profiles read own or admin" ON public.profiles
  FOR SELECT TO authenticated
  USING (
    auth.uid() = id OR 
    (public.is_approved_user(auth.uid()) AND public.has_role(auth.uid(), 'admin'))
  );

CREATE POLICY "profiles update own" ON public.profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = id AND public.is_approved_user(auth.uid()))
  WITH CHECK (auth.uid() = id AND public.is_approved_user(auth.uid()));

CREATE POLICY "profiles admin update" ON public.profiles
  FOR UPDATE TO authenticated
  USING (public.is_approved_user(auth.uid()) AND public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.is_approved_user(auth.uid()) AND public.has_role(auth.uid(), 'admin'));

-- Restrict direct column updates for authenticated users (defense in depth)
REVOKE INSERT, DELETE ON public.profiles FROM anon, authenticated;
REVOKE UPDATE ON public.profiles FROM authenticated;
GRANT UPDATE (full_name, phone) ON public.profiles TO authenticated;

-- Protect sensitive columns against tampering while safely supporting service_role (Item 9)
CREATE OR REPLACE FUNCTION public.check_profile_updates()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_jwt_role TEXT;
  v_db_role TEXT;
BEGIN
  -- Safe service_role detection
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_db_role := coalesce(current_setting('role', true), session_user);

  -- Allow backend operations via service_role, postgres, or supabase_admin
  IF v_jwt_role = 'service_role' OR v_db_role IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Allow if caller has authenticated & approved admin role
  IF auth.uid() IS NOT NULL AND public.is_approved_user(auth.uid()) AND public.has_role(auth.uid(), 'admin') THEN
    RETURN NEW;
  END IF;

  -- Block non-admin authenticated users from modifying sensitive columns
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Apenas administradores podem alterar o status do usuário.';
  END IF;

  IF NEW.require_password_change IS DISTINCT FROM OLD.require_password_change THEN
    RAISE EXCEPTION 'Apenas o sistema ou administradores podem alterar require_password_change.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_profile_updates ON public.profiles;
CREATE TRIGGER trg_check_profile_updates
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.check_profile_updates();

-- 7. User Registration Trigger without Auto-Promotion (Items 10, 11)
-- Removes auto-promotion of the first user to admin. All new signups become 'pending' and 'operador'.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, status)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email),
    'pending'
  );
  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'operador'::public.app_role);
  RETURN NEW;
END; $$;

-- 8. Restrict system_logs (Finding 19)
DROP POLICY IF EXISTS "Authenticated users can insert system_logs" ON public.system_logs;
DROP POLICY IF EXISTS "Admins can read/manage system_logs" ON public.system_logs;
DROP POLICY IF EXISTS "Admins can do everything on system_logs" ON public.system_logs;
REVOKE INSERT, UPDATE, DELETE ON public.system_logs FROM anon, authenticated;

CREATE POLICY "Admins can read/manage system_logs" ON public.system_logs
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user(auth.uid())
    AND public.has_role(auth.uid(), 'admin')
  );

-- 7. Persistent Idempotency / Uniqueness for Surveys per Invoice & Environment
-- Consolidate any historical active duplicate rows before creating the unique index
WITH ranked_surveys AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY sap_doc_entry, environment
           ORDER BY
             CASE status
               WHEN 'answered' THEN 1
               WHEN 'sent' THEN 2
               WHEN 'sent_email' THEN 3
               WHEN 'pending' THEN 4
               ELSE 5
             END,
             created_at DESC
         ) AS rn
  FROM public.surveys
  WHERE status IN ('pending', 'sent', 'sent_email', 'answered')
)
UPDATE public.surveys
SET status = 'failed',
    error_message = COALESCE(error_message, 'Duplicata histórica consolidada automaticamente.')
WHERE id IN (SELECT id FROM ranked_surveys WHERE rn > 1);

CREATE UNIQUE INDEX IF NOT EXISTS surveys_active_doc_entry_env_uidx
  ON public.surveys (sap_doc_entry, environment)
  WHERE status IN ('pending', 'sent', 'sent_email', 'answered');

-- 8. Transactional Role Replacement RPC (service_role only)
CREATE OR REPLACE FUNCTION public.set_user_role(_user_id UUID, _new_role public.app_role)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin')
     AND NOT (auth.uid() IS NOT NULL AND public.has_role(auth.uid(), 'admin')) THEN
    RAISE EXCEPTION 'Apenas administradores ou service_role podem alterar papéis.';
  END IF;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_user_id, _new_role)
  ON CONFLICT (user_id, role) DO NOTHING;

  DELETE FROM public.user_roles
  WHERE user_id = _user_id
    AND role <> _new_role;
END;
$$;

REVOKE ALL ON FUNCTION public.set_user_role(UUID, public.app_role) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_user_role(UUID, public.app_role) TO service_role;

-- 9. Shared Distributed Rate Limiting Storage & Atomic RPC (service_role only)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  key TEXT PRIMARY KEY,
  count INT NOT NULL DEFAULT 1,
  reset_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limit_buckets_reset_at_idx ON public.rate_limit_buckets (reset_at);
ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limit_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rate_limit_buckets TO service_role;

CREATE OR REPLACE FUNCTION public.check_rate_limit(
  _key TEXT,
  _max_requests INT,
  _window_seconds INT
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _now TIMESTAMPTZ := NOW();
  _new_count INT;
BEGIN
  INSERT INTO public.rate_limit_buckets (key, count, reset_at)
  VALUES (_key, 1, _now + (_window_seconds || ' seconds')::INTERVAL)
  ON CONFLICT (key) DO UPDATE
    SET count = CASE
                  WHEN public.rate_limit_buckets.reset_at <= _now THEN 1
                  ELSE public.rate_limit_buckets.count + 1
                END,
        reset_at = CASE
                     WHEN public.rate_limit_buckets.reset_at <= _now THEN _now + (_window_seconds || ' seconds')::INTERVAL
                     ELSE public.rate_limit_buckets.reset_at
                   END
  RETURNING count INTO _new_count;

  RETURN _new_count <= _max_requests;
END;
$$;

REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INT, INT) TO service_role;

-- Notify PostgREST to reload schema
NOTIFY pgrst, 'reload schema';
