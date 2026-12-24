-- Solo lectura. Una fila por cosa para mirar; los que están bien solo aparecen contados al final.
with estado as materialized (select * from backup_job_status(35)),
svc as (
  select s.id, s.client_id, c.company_name cliente, coalesce(s.business_name, s.name) || ' [' || s.name || ']' servicio,
         s.backup_max_age_hours, s.last_backup_at
  from services s join clients c on c.id = s.client_id
  where coalesce(s.status, '') not in ('Cancelled', 'Inactive')
), j as (
  select v.cliente, v.servicio, v.client_id, r.*,
         extract(epoch from now() - r.last_at) / 3600 as edad_h,
         coalesce(r.expected_h, case when r.run_days >= 3 then r.median_gap_h end) as cada_h,
         row_number() over (partition by v.client_id, r.job_name order by r.last_at desc, r.service_id) as orden
  from estado r join svc v on v.id = r.service_id
  where r.job_name !~* '^veeam\s*-\s*resumen diario|^copia física' and v.backup_max_age_hours is distinct from 0
    -- ya se informa con más detalle en el nombre ("X → destino", "X · carpeta") y esa copia más nueva está bien
    and not exists (select 1 from estado o where o.service_id = r.service_id and o.last_at > r.last_at
      and o.last_status = 'success' and (starts_with(o.job_name, r.job_name || ' → ') or starts_with(o.job_name, r.job_name || ' · ')))
), ult as (  -- última corrida de cada trabajo
  select distinct on (b.service_id, b.job_name) b.*
  from service_backups b where b.backed_up_at > now() - interval '35 days'
  order by b.service_id, b.job_name, b.backed_up_at desc
), med as (
  select service_id, job_name, percentile_cont(0.5) within group (order by size_bytes) tam, count(*) n
  from service_backups where backed_up_at > now() - interval '35 days' and size_bytes > 0 and status <> 'failed'
  group by 1, 2
), dest as (  -- resúmenes con varios destinos: cuántas veces falló cada uno
  select b.service_id, x->>'job' destino, count(*) n, count(*) filter (where x->>'status' = 'failed') fallas
  from service_backups b
  cross join lateral jsonb_array_elements(case when b.details like '[{%' then b.details::jsonb else '[]'::jsonb end) x
  where b.backed_up_at > now() - interval '14 days' and b.job_name !~* '^veeam\s*-\s*resumen diario'
  group by 1, 2
), p as (
  select 1 orden, 'ticket abierto' tipo, c.company_name cliente, t.title que,
         'desde ' || to_char(t.opened_at at time zone 'America/Montevideo', 'DD/MM HH24:MI') || ' · ' || left(t.detail, 200) detalle
  from alert_tickets t left join clients c on c.id = t.client_id
  where t.status = 'open' and t.kind = 'backup'
  union all
  select 2, 'última corrida ' || j.last_status, j.cliente, j.servicio || ' · ' || j.job_name,
         to_char(j.last_at at time zone 'America/Montevideo', 'DD/MM HH24:MI') || ' · ' || left(coalesce(u.details, ''), 250)
  from j join ult u on u.service_id = j.service_id and u.job_name = j.job_name
  where j.last_status <> 'success' and j.edad_h < 14 * 24 and (j.orden = 1 or j.job_name ~* '^resumen diario')
  union all
  select 3, 'atrasado', j.cliente, j.servicio || ' · ' || j.job_name,
         'hace ' || round(j.edad_h) || ' h, corre cada ' || round(j.cada_h) || ' h'
  from j where j.cada_h > 0 and j.edad_h > greatest(j.cada_h * 2, j.cada_h + 24) and j.edad_h < 14 * 24 and j.orden = 1
  union all
  select 4, 'servicio sin copia', v.cliente, v.servicio,
         'última ' || to_char(v.last_backup_at at time zone 'America/Montevideo', 'DD/MM HH24:MI')
  from svc v where v.backup_max_age_hours is distinct from 0 and v.last_backup_at < now() - make_interval(hours => coalesce(v.backup_max_age_hours, 48))
  union all
  select 5, 'destino que falla', v.cliente, v.servicio || ' · ' || d.destino, d.fallas || ' de ' || d.n || ' en 14 días'
  from dest d join svc v on v.id = d.service_id where d.fallas >= 2
  union all
  select 6, 'tamaño raro', j.cliente, j.servicio || ' · ' || j.job_name,
         'última ' || round(coalesce(u.size_bytes, 0) / 1073741824.0, 2) || ' GB, lo normal ' || round((m.tam / 1073741824.0)::numeric, 2) || ' GB'
  from j join ult u on u.service_id = j.service_id and u.job_name = j.job_name
  join med m on m.service_id = j.service_id and m.job_name = j.job_name
  where m.n >= 5 and j.last_status <> 'failed' and coalesce(u.size_bytes, 0) < m.tam * 0.5 and j.edad_h < 14 * 24
  union all
  select 7, 'mismo trabajo en dos servicios', j.cliente, j.job_name, string_agg(j.servicio || ' (' || to_char(j.last_at at time zone 'America/Montevideo', 'DD/MM HH24:MI') || ')', ' y ' order by j.last_at desc)
  from j where j.edad_h < 72 and j.job_name !~* '^resumen diario' group by j.client_id, j.cliente, j.job_name having count(*) > 1
  union all
  select 9, 'bien', j.cliente, count(*) || ' trabajos', null
  from j where j.last_status = 'success' and j.orden = 1 and j.edad_h <= greatest(coalesce(j.cada_h, 24) * 2, coalesce(j.cada_h, 24) + 24) group by j.client_id, j.cliente
)
select tipo, cliente, que, detalle, to_char(now() at time zone 'America/Montevideo', 'DD/MM HH24:MI') ahora
from p order by orden, cliente, que;
