-- Roadmap → Mejoras: cómo viene cada equipo (mediana de RAM y CPU, disco) con su último system-health.
-- Se calcula en la base porque son miles de reportes. security invoker: cada usuario ve solo lo suyo.
create or replace function public.equipment_stats(p_days integer default 14)
returns table (service_id uuid, last_at timestamptz, reports integer, ram_p50 numeric, cpu_p50 numeric, cpu_p95 numeric,
               disk_free_then numeric, payload jsonb)
language sql stable security invoker set search_path = public as $$
  with h as (
    -- jsonb_to_record abre el payload una sola vez; un reporte cada 2 h alcanza para la mediana (de 6 s a 0,5 s)
    select h.service_id, h.received_at, x.ram_pct ram, x.cpu_pct cpu, x.disk_free_gb disk
    from service_heartbeats h
    cross join lateral jsonb_to_record(h.payload) as x(ram_pct numeric, cpu_pct numeric, disk_free_gb numeric)
    where h.source = 'system-health' and h.received_at > now() - make_interval(days => least(greatest(p_days, 1), 31))
      and h.user_id = auth.uid() and extract(hour from h.received_at)::int % 2 = 0
  ), g as (
    select h.service_id, count(*)::int n,
      round((percentile_cont(0.5) within group (order by h.ram))::numeric, 1) r50,
      round((percentile_cont(0.5) within group (order by h.cpu))::numeric, 1) c50,
      round((percentile_cont(0.95) within group (order by h.cpu))::numeric, 1) c95,
      (array_agg(h.disk order by h.received_at) filter (where h.disk is not null))[1] d0
    from h group by h.service_id
  )
  select g.service_id, l.received_at, g.n, g.r50, g.c50, g.c95, g.d0,
    jsonb_build_object('os', coalesce(l.payload->>'os_caption', l.payload->>'os_name'), 'cpu', coalesce(l.payload->>'cpu_name', l.payload->>'cpu_model'),
      'ram_total_gb', l.payload->'ram_total_gb', 'disk_pct', l.payload->'disk_pct', 'disk_free_gb', l.payload->'disk_free_gb',
      'disk_smart', l.payload->'disk_smart', 'disk_raid', l.payload->'disk_raid', 'vms', l.payload->'vms', 'os_updates', l.payload->'os_updates',
      'hardware', l.payload->'hardware', 'public_ip', l.payload->'public_ip', 'local_ip', l.payload->'local_ip')
  from g cross join lateral (
    select b.received_at, b.payload from service_heartbeats b
    where b.service_id = g.service_id and b.source = 'system-health' order by b.received_at desc limit 1) l
$$;
revoke all on function public.equipment_stats(integer) from public, anon;
grant execute on function public.equipment_stats(integer) to authenticated;

-- Mejoras que se decidió no hacer: no se vuelven a sugerir
create table if not exists public.improvement_dismissals (
  service_id uuid not null references public.services(id) on delete cascade,
  kind text not null,
  user_id uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (service_id, kind)
);
alter table public.improvement_dismissals enable row level security;
revoke all on public.improvement_dismissals from anon, authenticated;
grant select, insert, delete on public.improvement_dismissals to authenticated;
create policy improvement_dismissals_owner on public.improvement_dismissals for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and exists (select 1 from public.services s where s.id = service_id and s.user_id = auth.uid()));
