-- Shared dispatch ledger for all Petruz Conecta WhatsApp use cases.
-- NPS rows continue to be unique by SAP invoice; relationship messages are
-- unique by schedule, customer, dispatch day and environment.

ALTER TABLE public.surveys
  ALTER COLUMN sap_doc_entry DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS dispatch_category TEXT NOT NULL DEFAULT 'nps',
  ADD COLUMN IF NOT EXISTS schedule_id UUID REFERENCES public.schedules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS dispatch_date DATE;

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

DROP INDEX IF EXISTS public.surveys_active_doc_entry_env_uidx;
CREATE UNIQUE INDEX surveys_active_doc_entry_env_uidx
  ON public.surveys (sap_doc_entry, environment)
  WHERE sap_doc_entry IS NOT NULL
    AND status IN ('pending', 'sent', 'sent_email', 'answered');

CREATE UNIQUE INDEX IF NOT EXISTS surveys_relationship_dispatch_uidx
  ON public.surveys (schedule_id, card_code, dispatch_date, environment)
  WHERE schedule_id IS NOT NULL
    AND dispatch_date IS NOT NULL
    AND dispatch_category <> 'nps';

CREATE INDEX IF NOT EXISTS surveys_dispatch_category_env_sent_idx
  ON public.surveys (dispatch_category, environment, sent_at DESC);

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS audience_card_codes TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS company_anniversary_field TEXT NOT NULL DEFAULT '';
