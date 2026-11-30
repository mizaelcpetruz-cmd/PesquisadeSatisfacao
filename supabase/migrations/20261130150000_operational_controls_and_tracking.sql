-- Additive and re-executable operational controls, concurrency locks,
-- execution summaries, retry windows, and campaign click event tracking.

-- 1. Ensure surveys_dispatch_category_check exists idempotently (Item 12)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'surveys_dispatch_category_check'
      AND conrelid = 'public.surveys'::regclass
  ) THEN
    ALTER TABLE public.surveys
      ADD CONSTRAINT surveys_dispatch_category_check
      CHECK (dispatch_category IN ('nps', 'winback', 'birthday', 'campaigns'));
  END IF;
END $$;

-- 2. Operational controls, connection health state, retry locks, and retry windows in app_settings
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS last_sap_ok BOOLEAN DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS last_zenvia_ok BOOLEAN DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS last_smtp_ok BOOLEAN DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS last_connection_state JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS retry_locked_until TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS retry_locked_by TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS retry_window_birthday_same_day BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS retry_window_winback_hours INTEGER NOT NULL DEFAULT 48,
  ADD COLUMN IF NOT EXISTS retry_window_campaigns_hours INTEGER NOT NULL DEFAULT 48,
  ADD COLUMN IF NOT EXISTS auto_dispatch_paused BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS max_dispatches_per_run INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS pending_stale_minutes INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS winback_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS inactivity_days_threshold INTEGER NOT NULL DEFAULT 120,
  ADD COLUMN IF NOT EXISTS winback_cooldown_days INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS winback_min_historical_orders INTEGER NOT NULL DEFAULT 1;

-- 3. Schedule concurrency locks, per-schedule dispatch cap, and last execution summary
ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS locked_by TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS max_dispatches_per_run INTEGER DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS last_execution_summary JSONB DEFAULT NULL;

-- 4. Index for quickly locating stale pending surveys (Item 10)
CREATE INDEX IF NOT EXISTS surveys_pending_updated_at_idx
  ON public.surveys (environment, updated_at ASC)
  WHERE status = 'pending';

-- 5. Dedicated table for campaign/birthday link click events (Item 11)
CREATE TABLE IF NOT EXISTS public.campaign_click_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id UUID NOT NULL REFERENCES public.surveys(id) ON DELETE CASCADE,
  clicked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_automated_preview BOOLEAN NOT NULL DEFAULT FALSE,
  user_agent TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS campaign_click_events_survey_id_clicked_at_idx
  ON public.campaign_click_events (survey_id, clicked_at DESC);

CREATE INDEX IF NOT EXISTS campaign_click_events_valid_clicks_idx
  ON public.campaign_click_events (survey_id, clicked_at DESC)
  WHERE is_automated_preview = FALSE;

ALTER TABLE public.campaign_click_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'campaign_click_events'
      AND policyname = 'Approved users can view campaign click events'
  ) THEN
    CREATE POLICY "Approved users can view campaign click events"
      ON public.campaign_click_events
      FOR SELECT
      TO authenticated
      USING (true);
  END IF;
END $$;
