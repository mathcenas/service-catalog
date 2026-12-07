-- license_usage, ajustes:
--  * antivirus sin usage_match ya no cuenta Windows Defender (viene con Windows, no es una licencia contratada)
--  * M365 de empresa: si el equipo no informó el TenantId (o eligió otra licencia como principal y la de empresa
--    quedó en "others"), se deduce el tenant por la cuenta: la misma cuenta en otro equipo que sí lo informó.
-- Además: la licencia "Antivirus" de Cristar es Malwarebytes.
CREATE OR REPLACE FUNCTION public.license_usage(p_client uuid)
 RETURNS TABLE(license_id uuid, in_use integer, used_by text[], devices integer, hosts text[])
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH dr0 AS (
    SELECT d.hostname, d.m365_user, d.office_license ol, d.hardware hw,
      lower(coalesce(d.office_license->>'account', d.m365_user)) acct
    FROM device_reports d
    WHERE d.client_id = p_client AND d.reported_at > now() - interval '60 days'
  ),
  acct_tenant AS (
    SELECT acct, min(ol->>'tenant_id') tenant_id FROM dr0
    WHERE acct IS NOT NULL AND ol->>'tenant_id' IS NOT NULL GROUP BY acct
  ),
  dr AS (
    SELECT dr0.*, coalesce(dr0.ol->>'tenant_id', at.tenant_id) tenant_id,
      (dr0.ol->>'kind' = 'empresa' AND lower(coalesce(dr0.ol->>'state', '')) LIKE '%licensed%')
        OR coalesce(dr0.ol->>'others', '') ~* '\(empresa, licensed\)' AS empresa_ok
    FROM dr0 LEFT JOIN acct_tenant at ON at.acct = dr0.acct
  ),
  hits AS (
    SELECT l.id license_id, l.usage_kind,
      -- M365 de empresa se licencia por usuario (cada uno hasta 5 equipos): se cuentan cuentas;
      -- un equipo sin cuenta identificada suma como equipo, no como usuario
      CASE WHEN l.usage_kind = 'm365' THEN dr.acct ELSE dr.hostname END AS who,
      dr.hostname
    FROM client_licenses l
    JOIN dr ON
      CASE l.usage_kind
        WHEN 'm365' THEN dr.empresa_ok
          AND (coalesce(l.usage_match, '') = ''
               OR dr.tenant_id = l.usage_match
               OR coalesce(dr.acct, '') LIKE '%@' || lower(l.usage_match))
        WHEN 'm365_personal' THEN dr.ol->>'kind' = 'personal' OR coalesce(dr.ol->>'product_id', '') ILIKE 'o365homeprem%'
          OR coalesce(dr.ol->>'others', '') ~* '(familia|personal)'
        WHEN 'antivirus' THEN CASE WHEN coalesce(l.usage_match, '') = ''
            THEN regexp_replace(coalesce(dr.hw->>'antivirus', ''), '(,\s*)?Windows Defender', '', 'gi') ~ '\w'
            ELSE dr.hw->>'antivirus' ILIKE '%' || l.usage_match || '%' END
        ELSE false END
    WHERE l.client_id = p_client AND l.usage_kind IS NOT NULL
  )
  SELECT l.id,
    count(DISTINCT h.who)::int,
    coalesce(array_agg(DISTINCT h.who) FILTER (WHERE h.who IS NOT NULL), '{}'),
    count(DISTINCT h.hostname)::int,
    coalesce(array_agg(DISTINCT h.hostname) FILTER (WHERE h.hostname IS NOT NULL), '{}')
  FROM client_licenses l LEFT JOIN hits h ON h.license_id = l.id
  WHERE l.client_id = p_client AND l.usage_kind IS NOT NULL
  GROUP BY l.id;
$function$;

UPDATE client_licenses SET usage_match = 'Malwarebytes'
WHERE id = '0d78fdc9-8c3e-4ab5-ba08-69002395cd66' AND usage_kind = 'antivirus' AND coalesce(usage_match, '') = '';
