create table public.relationship_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  campaign_type text not null check (
    campaign_type in ('winback', 'customer_birthday', 'company_anniversary', 'one_off')
  ),
  channel text not null default 'whatsapp' check (channel in ('whatsapp', 'email')),
  inactivity_days integer check (inactivity_days is null or inactivity_days between 30 and 730),
  message_body text not null,
  status text not null default 'draft' check (status in ('draft', 'paused')),
  environment text not null default 'test' check (environment in ('test', 'production')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint relationship_campaigns_winback_days check (
    campaign_type <> 'winback' or inactivity_days is not null
  )
);

create index relationship_campaigns_status_idx on public.relationship_campaigns (status, created_at desc);
alter table public.relationship_campaigns enable row level security;
grant select, insert, update, delete on public.relationship_campaigns to authenticated;
grant all on public.relationship_campaigns to service_role;

create policy "relationship campaigns read auth"
  on public.relationship_campaigns for select to authenticated
  using (
    public.is_approved_user(auth.uid())
    and (public.has_role(auth.uid(), 'admin') or public.has_role(auth.uid(), 'operador'))
  );
create policy "relationship campaigns create operators"
  on public.relationship_campaigns for insert to authenticated
  with check (
    public.is_approved_user(auth.uid())
    and (public.has_role(auth.uid(), 'admin') or public.has_role(auth.uid(), 'operador'))
  );
create policy "relationship campaigns update operators"
  on public.relationship_campaigns for update to authenticated
  using (
    public.is_approved_user(auth.uid())
    and (public.has_role(auth.uid(), 'admin') or public.has_role(auth.uid(), 'operador'))
  )
  with check (
    public.is_approved_user(auth.uid())
    and (public.has_role(auth.uid(), 'admin') or public.has_role(auth.uid(), 'operador'))
  );
create policy "relationship campaigns delete admins"
  on public.relationship_campaigns for delete to authenticated
  using (
    public.is_approved_user(auth.uid())
    and public.has_role(auth.uid(), 'admin')
  );
create trigger trg_relationship_campaigns_updated
  before update on public.relationship_campaigns
  for each row execute function public.update_updated_at_column();

-- Add Configurable Customer Winback (Reativação de Clientes Inativos) settings to app_settings
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS winback_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS inactivity_days_threshold INTEGER NOT NULL DEFAULT 120,
  ADD COLUMN IF NOT EXISTS winback_cooldown_days INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS winback_min_historical_orders INTEGER NOT NULL DEFAULT 1;

-- can be stored centrally in public.schedules
ALTER TABLE public.schedules DROP CONSTRAINT IF EXISTS schedules_period_check;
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
      AND rel.relname = 'schedules'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%period%'
  LOOP
    EXECUTE format('ALTER TABLE public.schedules DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

