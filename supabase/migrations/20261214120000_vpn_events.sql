-- Eventos de VPN de usuarios (sesiones activas + fallos de login) de los MikroTik.
-- SENSIBLE (usuario + IP de origen de personas): solo portal interno. Sin acceso anon/share:
-- el token del cliente NO puede leer esta tabla. La escribe el service role (ingest-vpn).
create table if not exists public.vpn_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  client_id uuid,
  service_id uuid not null references public.services(id) on delete cascade,
  kind text not null check (kind in ('active','fail')),
  username text,
  vpn_service text,
  src_ip text,
  vpn_ip text,
  uptime_s int,
  reason text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists vpn_events_service_idx on public.vpn_events (service_id, occurred_at desc);
create index if not exists vpn_events_kind_idx on public.vpn_events (service_id, kind, occurred_at desc);
alter table public.vpn_events enable row level security;
create policy vpn_events_owner_read on public.vpn_events for select to authenticated using (user_id = auth.uid());
