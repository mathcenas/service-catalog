-- Por dónde llega cada dominio según el DNS: proxy de Cloudflare (nube naranja), directo al servidor, a otro servidor
-- o sin DNS. Lo calcula ingest-published una vez por día. Solo portal interno, igual que el resto de la tabla.
alter table public.published_services add column if not exists via text check (via in ('cloudflare','directo','otro','sin_dns'));
alter table public.published_services add column if not exists via_checked_at timestamptz;
