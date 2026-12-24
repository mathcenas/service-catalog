-- Qué publica cada servidor hacia afuera (dominios de Nginx Proxy Manager, Tailscale Serve/Funnel, túneles de
-- Cloudflare). La escribe el service role (ingest-published). Solo portal interno: dice qué hay detrás de cada
-- dominio, así que el portal del cliente (anon) no la puede leer.
create table if not exists public.published_services (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  service_id uuid not null references public.services(id) on delete cascade,   -- servidor que lo publica
  source text not null check (source in ('npm','tailscale-serve','tailscale-funnel','cloudflared')),
  address text not null,
  scheme text,
  target text,
  is_public boolean not null default true,
  restricted boolean not null default false,          -- pide usuario y clave o filtra por IP en el proxy
  client_id uuid references public.clients(id) on delete set null,   -- de quién es, si no es del dueño del servidor (a mano)
  note text,                                                          -- a mano
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  unique (service_id, source, address)
);
create index if not exists published_services_user_idx on public.published_services (user_id);
alter table public.published_services enable row level security;
revoke all on public.published_services from anon, authenticated;
grant select, delete on public.published_services to authenticated;
grant update (client_id, note) on public.published_services to authenticated;
create policy published_owner_read   on public.published_services for select to authenticated using (user_id = auth.uid());
create policy published_owner_delete on public.published_services for delete to authenticated using (user_id = auth.uid());
create policy published_owner_update on public.published_services for update to authenticated using (user_id = auth.uid())
  with check (user_id = auth.uid() and (client_id is null or exists (select 1 from public.clients c where c.id = client_id and c.user_id = auth.uid())));
