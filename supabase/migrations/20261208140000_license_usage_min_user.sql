-- license_usage: si una licencia se usa en equipos pero ninguno identifica la cuenta (la cuenta guardada era
-- personal y se descarta al ingresar), cuenta al menos 1 usuario en vez de 0.
-- Más: la licencia Familia de Cristar está casi seguro a nombre de la cuenta Microsoft personal creada con el mail
-- de Google Workspace (laboratorio@cristarzerbi.com.uy; ese dominio no está en ningún tenant de M365).
do $$
declare def text;
begin
  def := pg_get_functiondef('public.license_usage(uuid)'::regprocedure);
  def := replace(def, 'count(DISTINCT h.who)::int,', 'greatest(count(DISTINCT h.who), (count(DISTINCT h.hostname) > 0)::int)::int,');
  if def !~ 'greatest\(count\(DISTINCT h\.who\)' then
    raise exception 'license_usage: no se encontró el conteo a reemplazar';
  end if;
  execute def;
end $$;

update client_licenses
set notes = coalesce(notes, '') || E'\nProbable titular: la cuenta Microsoft personal laboratorio@cristarzerbi.com.uy (creada con el mail de Google Workspace; cristarzerbi.com.uy no es dominio de ningún tenant de M365).'
where client_id = (select id from clients where company_name ilike '%cristar%' limit 1)
  and usage_kind = 'm365_personal' and coalesce(notes, '') not ilike '%laboratorio@cristarzerbi%';
