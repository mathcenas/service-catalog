-- Estado por trabajo de backup (sync-alert-tickets): último resultado, frecuencia declarada por la
-- herramienta (expected_interval_hours, ej. la política de Kopia) o la habitual entre corridas, y en
-- cuántos días distintos corrió. Un servicio puede tener cientos de registros por mes (la API corta en
-- 1000 filas), por eso el resumen se arma en la base.
create or replace function public.backup_job_status(p_days int default 35)
returns table (
  service_id uuid, job_name text, last_at timestamptz, last_status text,
  expected_h numeric, run_days int, median_gap_h numeric, last_failed_at timestamptz
)
language sql stable
set search_path = public
as $$
  with b as (
    select sb.service_id, sb.job_name, sb.status, sb.backed_up_at, sb.expected_interval_hours,
           sb.backed_up_at - lag(sb.backed_up_at) over (partition by sb.service_id, sb.job_name order by sb.backed_up_at) as gap
    from service_backups sb
    where sb.backed_up_at > now() - make_interval(days => p_days) and sb.job_name is not null
  )
  select b.service_id, b.job_name,
    max(b.backed_up_at),
    (array_agg(b.status order by b.backed_up_at desc))[1],
    ((array_agg(b.expected_interval_hours order by b.backed_up_at desc) filter (where b.expected_interval_hours is not null))[1])::numeric,
    count(distinct (b.backed_up_at at time zone 'America/Montevideo')::date)::int,
    (extract(epoch from percentile_cont(0.5) within group (order by b.gap) filter (where b.gap > interval '30 minutes')) / 3600)::numeric,
    max(b.backed_up_at) filter (where b.status in ('failed', 'error'))
  from b group by b.service_id, b.job_name
$$;

revoke all on function public.backup_job_status(int) from public, anon, authenticated;
grant execute on function public.backup_job_status(int) to service_role;
