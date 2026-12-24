-- Los equipos que un servidor ve por Tailscale pueden ser de otros clientes, y el portal del cliente
-- lee service_heartbeats.payload. La lista se guarda aparte (solo la última, sin acceso para anon) y
-- se saca del reporte al guardarlo. payload.tailscale.self y .backend quedan: son del propio equipo.
create table if not exists public.tailscale_peers (
  service_id uuid primary key references public.services(id) on delete cascade,
  user_id uuid not null,
  peers jsonb not null default '[]'::jsonb,
  seen_at timestamptz not null default now()
);
create index if not exists tailscale_peers_user_idx on public.tailscale_peers (user_id);
alter table public.tailscale_peers enable row level security;
revoke all on public.tailscale_peers from anon, authenticated;
grant select on public.tailscale_peers to authenticated;
create policy tailscale_peers_owner_read on public.tailscale_peers for select to authenticated using (user_id = auth.uid());

create or replace function public.split_tailscale_peers() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    insert into public.tailscale_peers (service_id, user_id, peers, seen_at)
    values (new.service_id, new.user_id, new.payload->'tailscale'->'peers', coalesce(new.received_at, now()))
    on conflict (service_id) do update
      set peers = excluded.peers, seen_at = excluded.seen_at, user_id = excluded.user_id
      where excluded.seen_at >= public.tailscale_peers.seen_at;
  exception when others then
    raise warning 'tailscale_peers: %', sqlerrm;  -- el reporte se guarda igual
  end;
  new.payload := new.payload #- '{tailscale,peers}';
  return new;
end $$;
revoke all on function public.split_tailscale_peers() from public, anon, authenticated;

drop trigger if exists split_tailscale_peers on public.service_heartbeats;
create trigger split_tailscale_peers before insert on public.service_heartbeats
  for each row when (jsonb_typeof(new.payload->'tailscale'->'peers') is not null)
  execute function public.split_tailscale_peers();

-- Lo ya guardado: pasar la última lista de cada equipo y sacarla de los reportes viejos
insert into public.tailscale_peers (service_id, user_id, peers, seen_at)
select distinct on (service_id) service_id, user_id, payload->'tailscale'->'peers', received_at
from public.service_heartbeats
where jsonb_typeof(payload->'tailscale'->'peers') = 'array'
order by service_id, received_at desc
on conflict (service_id) do nothing;

update public.service_heartbeats set payload = payload #- '{tailscale,peers}'
where jsonb_typeof(payload->'tailscale'->'peers') is not null;
