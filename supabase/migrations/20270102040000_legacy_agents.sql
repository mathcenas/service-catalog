-- Restos del agente de monitoreo viejo (monitor-agent) que system-health encuentra en cada equipo.
-- Lo escribe el service role (ingest-published). Solo interno: el portal del cliente (anon) no la lee.
-- found vacío = se revisó y no hay nada.
create table if not exists public.legacy_agents (
  service_id uuid primary key references public.services(id) on delete cascade,
  user_id uuid not null,
  found jsonb not null default '[]'::jsonb,
  seen_at timestamptz not null default now()
);
alter table public.legacy_agents enable row level security;
revoke all on public.legacy_agents from anon, authenticated;
grant select on public.legacy_agents to authenticated;
create policy legacy_agents_owner_read on public.legacy_agents for select to authenticated using (user_id = (select auth.uid()));
