-- Licencias ↔ inventario: cuántas de las contratadas están en uso, según lo que reportan las PCs (device-report).
--   usage_kind:  'm365'          suscripción de empresa de M365 (por usuario: cuentas distintas con licencia activa)
--                'm365_personal' M365 Familia/Personal compartida (equipos que la usan)
--                'antivirus'     equipos con ese antivirus (hardware.antivirus)
--                null            no se calcula
--   usage_match: a qué tenant/dominio/producto corresponde. M365: el TenantId o el dominio de las cuentas
--                (ej. cristar.onmicrosoft.com); antivirus: parte del nombre (ej. "ESET"). Vacío = cualquiera.
ALTER TABLE client_licenses ADD COLUMN IF NOT EXISTS usage_kind text CHECK (usage_kind IN ('m365', 'm365_personal', 'antivirus'));
ALTER TABLE client_licenses ADD COLUMN IF NOT EXISTS usage_match text;

-- Uso de cada licencia de un cliente, con quiénes la usan (para la vista interna). SECURITY INVOKER: respeta RLS.
CREATE OR REPLACE FUNCTION public.license_usage(p_client uuid)
RETURNS TABLE (license_id uuid, in_use int, used_by text[])
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$
  WITH dr AS (
    SELECT d.hostname, d.local_user, d.m365_user, d.office_license ol, d.hardware hw
    FROM device_reports d
    WHERE d.client_id = p_client AND d.reported_at > now() - interval '60 days'
  ),
  hits AS (
    SELECT l.id license_id,
      CASE l.usage_kind
        WHEN 'm365' THEN lower(coalesce(dr.ol->>'account', dr.m365_user, dr.hostname))
        ELSE dr.hostname END AS who
    FROM client_licenses l
    JOIN dr ON
      CASE l.usage_kind
        WHEN 'm365' THEN dr.ol->>'kind' = 'empresa'
          AND lower(coalesce(dr.ol->>'state', '')) LIKE '%licensed%'
          AND (coalesce(l.usage_match, '') = ''
               OR dr.ol->>'tenant_id' = l.usage_match
               OR lower(coalesce(dr.ol->>'account', dr.m365_user, '')) LIKE '%@' || lower(l.usage_match))
        WHEN 'm365_personal' THEN dr.ol->>'kind' = 'personal' OR coalesce(dr.ol->>'product_id', '') ILIKE 'o365homeprem%'
          OR coalesce(dr.ol->>'others', '') ~* '(familia|personal)'
        WHEN 'antivirus' THEN coalesce(dr.hw->>'antivirus', '') <> ''
          AND (coalesce(l.usage_match, '') = '' OR dr.hw->>'antivirus' ILIKE '%' || l.usage_match || '%')
        ELSE false END
    WHERE l.client_id = p_client AND l.usage_kind IS NOT NULL
  )
  SELECT l.id, count(DISTINCT h.who)::int, coalesce(array_agg(DISTINCT h.who) FILTER (WHERE h.who IS NOT NULL), '{}')
  FROM client_licenses l LEFT JOIN hits h ON h.license_id = l.id
  WHERE l.client_id = p_client AND l.usage_kind IS NOT NULL
  GROUP BY l.id;
$$;

-- Para el portal compartido: solo cuántas en uso, sin nombres. Valida el link del portal.
CREATE OR REPLACE FUNCTION public.license_usage_for_share(p_token text)
RETURNS TABLE (license_id uuid, in_use int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_client uuid;
BEGIN
  SELECT s.client_id INTO v_client FROM client_share_tokens s
  WHERE s.token = p_token AND (s.expires_at IS NULL OR s.expires_at > now());
  IF v_client IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT u.license_id, u.in_use FROM public.license_usage(v_client) u;
END;
$$;
REVOKE ALL ON FUNCTION public.license_usage_for_share(text) FROM public;
GRANT EXECUTE ON FUNCTION public.license_usage_for_share(text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.license_usage(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.license_usage(uuid) TO authenticated, service_role;

-- /filtros/<token>: equipos que no se muestran (servidores, equipos de prueba)
ALTER TABLE browsing_report_tokens ADD COLUMN IF NOT EXISTS hidden_devices text[] NOT NULL DEFAULT '{}';

-- license_usage devuelve también los equipos (M365 de empresa: por usuario, hasta 5 equipos cada uno).
-- Ver la versión aplicada en la migración license_usage_devices (DROP + CREATE con devices y hosts).
