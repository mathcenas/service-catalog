-- Recursos compartidos que desaparecieron: estaban en algún snapshot de permisos de los últimos 7 días
-- y no están en el último. Lo usa sync-alert-tickets (alerta interna "share:<service>").
create or replace function public.acl_missing_shares()
returns table (service_id uuid, missing text[], last_seen timestamptz, latest_at timestamptz)
language sql stable security definer set search_path = public as $$
  with recent as (
    select a.service_id, a.generated_at, a.snapshot
    from service_acl_snapshots a
    where a.generated_at > now() - interval '7 days'
  ), latest as (
    select distinct on (r.service_id) r.service_id, r.generated_at,
           coalesce((select array_agg(x->>'smb_name') from jsonb_array_elements(r.snapshot->'shares') x), '{}') as names
    from recent r order by r.service_id, r.generated_at desc
  ), seen as (
    select r.service_id, x->>'smb_name' as name, max(r.generated_at) as last_seen
    from recent r, jsonb_array_elements(r.snapshot->'shares') x
    group by 1, 2
  )
  select l.service_id, array_agg(s.name order by s.name), max(s.last_seen), l.generated_at
  from latest l join seen s on s.service_id = l.service_id
  where s.name is not null and not (s.name = any(l.names))
    and jsonb_array_length(coalesce((select snapshot->'shares' from recent r2 where r2.service_id = l.service_id and r2.generated_at = l.generated_at limit 1), '[]')) > 0
  group by l.service_id, l.generated_at
$$;
revoke all on function public.acl_missing_shares() from public, anon, authenticated;
