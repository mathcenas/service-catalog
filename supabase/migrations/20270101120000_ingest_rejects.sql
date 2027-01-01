-- Envíos de los equipos que el portal no guardó: rechazados (secreto de otro servicio, ID mal copiado…) o
-- repetidos. Lo que entra bien ya queda en service_heartbeats / service_backups.
-- La escribe el service role desde las funciones ingest-*, agrupado por día con un contador. Nunca guarda el
-- secreto que mandó el equipo. Solo portal interno: el portal del cliente (anon) no la puede leer.
create table if not exists public.ingest_rejects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  service_id uuid references public.services(id) on delete cascade,          -- null: el ID que mandó no existe
  match_service_id uuid references public.services(id) on delete set null,   -- el secreto que mandó es de este servicio
  function text not null,
  source text not null default '',       -- qué mandaba: system-health, nombre del trabajo de respaldo…
  reason text not null check (reason in ('no_secret','bad_secret','unknown_service','bad_json','bad_data','db_error','duplicate')),
  detail text not null default '',
  ip text not null default '',
  day date not null default ((now() at time zone 'America/Montevideo')::date),
  count int not null default 1,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
create unique index if not exists ingest_rejects_group_idx on public.ingest_rejects
  (day, function, coalesce(service_id, '00000000-0000-0000-0000-000000000000'::uuid), source, reason, detail, ip);
create index if not exists ingest_rejects_user_idx on public.ingest_rejects (user_id, last_seen desc);

alter table public.ingest_rejects enable row level security;
revoke all on public.ingest_rejects from anon, authenticated;
grant select, delete on public.ingest_rejects to authenticated;
grant all on public.ingest_rejects to service_role;
create policy ingest_rejects_owner_read   on public.ingest_rejects for select to authenticated using (user_id = (select auth.uid()));
create policy ingest_rejects_owner_delete on public.ingest_rejects for delete to authenticated using (user_id = (select auth.uid()));

-- p_secret se usa solo para encontrar de qué servicio es (secreto cruzado); no se guarda.
create or replace function public.log_ingest_reject(
  p_service uuid, p_function text, p_source text, p_reason text, p_detail text, p_ip text, p_secret text default null
) returns void language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_service uuid; v_match uuid; v_today date := (now() at time zone 'America/Montevideo')::date;
begin
  select id, user_id into v_service, v_user from services where id = p_service;
  if p_reason in ('bad_secret','unknown_service','bad_json','bad_data') and coalesce(p_secret,'') <> '' then
    select id, coalesce(v_user, user_id) into v_match, v_user from services
      where ingest_secret = p_secret and id is distinct from v_service and (v_user is null or user_id = v_user) limit 1;
    if v_user is null then select user_id into v_user from services where id = v_service; end if;
  end if;
  -- Sin servicio ni secreto conocidos no se sabe de quién es: va al dueño de la instalación, con tope por día
  -- para que alguien de afuera no pueda llenar la tabla.
  if v_user is null then
    if (select count(*) from ingest_rejects where day = v_today and service_id is null) >= 100 then return; end if;
    select user_id into v_user from services group by user_id order by count(*) desc limit 1;
    if v_user is null then return; end if;
  end if;
  insert into ingest_rejects (user_id, service_id, match_service_id, function, source, reason, detail, ip, day)
  values (v_user, v_service, v_match, left(p_function,60), left(coalesce(p_source,''),120), p_reason,
          left(coalesce(p_detail,''),200), left(coalesce(p_ip,''),60), v_today)
  on conflict (day, function, coalesce(service_id, '00000000-0000-0000-0000-000000000000'::uuid), source, reason, detail, ip)
  do update set count = ingest_rejects.count + 1, last_seen = now(),
                match_service_id = coalesce(excluded.match_service_id, ingest_rejects.match_service_id);
  delete from ingest_rejects where day < v_today - 30;
end $$;
revoke all on function public.log_ingest_reject(uuid,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.log_ingest_reject(uuid,text,text,text,text,text,text) to service_role;
