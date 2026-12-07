-- client_devices(cliente): una fila por equipo del cliente, juntando todas las fuentes. Es la ficha única que
-- leen Red → Equipos, la página "Tus equipos" (/filtros) y, más adelante, el link de ACL/software.
--
-- Cómo se decide que dos registros son el mismo equipo (en este orden):
--   1. MAC: el agente (device-report 2.1.6, hardware.nics) contra lo que ve el router (net_devices) y el Wi-Fi.
--   2. Nombre del equipo (cortado a 15 caracteres, como NetBIOS): agente, DHCP del router, ManageEngine, Entra
--      y el nombre de máquina con que se conecta al NAS.
--   3. IP, solo si no hay nada mejor: el router contra un agente sin MACs (scripts < 2.1.6) y las conexiones al NAS
--      sin nombre de máquina. La IP puede quedar vieja cuando el DHCP la reasigna.
-- SECURITY INVOKER: respeta RLS (el portal ve lo suyo; las funciones con service_role ven todo).

CREATE OR REPLACE FUNCTION public.host_key(h text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(left(upper(split_part(trim(coalesce(h, '')), '.', 1)), 15), '')
$$;

CREATE OR REPLACE FUNCTION public.client_devices(p_client uuid)
RETURNS TABLE(
  device_key text,       -- 'pc:<NOMBRE>' (equipo con nombre) | 'mac:<MAC>' (solo visto por el router) | 'ip:<IP>' (solo en el NAS)
  name text, name_from text,
  hostname text,         -- nombre según el agente (si tiene)
  macs text[], ips text[],
  sources text[],        -- agente, router, wifi, manageengine, entra, nas
  win_user text, m365_user text, nas_saved text, nas_users text[],
  device_type text, port text, service_id uuid,
  last_seen timestamptz, in_network boolean,
  managengine boolean, entra boolean
)
LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  WITH
  agent AS (
    SELECT d.hostname, host_key(d.hostname) hk, d.ip, d.local_user, d.m365_user, d.nas_user, d.reported_at,
      coalesce((SELECT array_agg(DISTINCT upper(n->>'mac')) FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(d.hardware->'nics') = 'array' THEN d.hardware->'nics' ELSE '[]'::jsonb END) n
        WHERE coalesce(n->>'mac', '') <> ''), '{}') macs,
      coalesce((SELECT array_agg(DISTINCT x) FROM unnest(array[d.ip] || coalesce((SELECT array_agg(n->>'ip') FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(d.hardware->'nics') = 'array' THEN d.hardware->'nics' ELSE '[]'::jsonb END) n), '{}')) x
        WHERE coalesce(x, '') <> ''), '{}') ips
    FROM device_reports d
    WHERE d.client_id = p_client AND d.reported_at > now() - interval '90 days'
  ),
  wifi AS (
    SELECT upper(w.mac) mac, w.label, w.hostname, w.ip, w.last_seen FROM wifi_clients w WHERE w.client_id = p_client
  ),
  router AS (
    SELECT upper(n.mac_address) mac, n.ip_address ip, n.name, n.device_type, n.last_seen, n.service_id,
      n.raw_data->>'dhcp_host' dhcp_host, n.raw_data->>'dhcp_comment' dhcp_comment, n.raw_data->>'lan_port' port
    FROM net_devices n JOIN sites s ON s.id = n.site_id
    WHERE s.client_id = p_client AND coalesce(n.mac_address, '') <> '' AND n.mac_address !~ '^(00[:-]?){5}00$'
  ),
  me_imp AS (SELECT imported_at, data FROM inventory_imports WHERE client_id = p_client AND type = 'managengine'),
  me AS (
    SELECT host_key(r->>'computer') hk, max(r->>'loggedOnUser') usr
    FROM me_imp i, jsonb_array_elements(coalesce(i.data->'rows', '[]'::jsonb)) r
    WHERE i.imported_at >= (SELECT max(imported_at) FROM me_imp) - interval '30 days' AND host_key(r->>'computer') IS NOT NULL
    GROUP BY 1
  ),
  entra AS (
    SELECT DISTINCT host_key(e->>'deviceName') hk
    FROM (SELECT data FROM inventory_imports WHERE client_id = p_client AND type = 'entra' ORDER BY imported_at DESC LIMIT 1) i,
      jsonb_array_elements(coalesce(i.data->'entraDevices', '[]'::jsonb)) e
    WHERE host_key(e->>'deviceName') IS NOT NULL
  ),
  -- Conexiones al NAS: el reporte de OMV más nuevo que trae historial
  acl AS (
    SELECT snapshot FROM service_acl_snapshots
    WHERE service_id IN (SELECT id FROM services WHERE client_id = p_client)
      AND jsonb_typeof(snapshot->'users') = 'array' AND snapshot::text LIKE '%login_history%'
    ORDER BY generated_at DESC LIMIT 1
  ),
  -- recent: conexión de los últimos 7 días (o sesión abierta). Solo entonces la IP del NAS se toma como actual:
  -- el historial guarda IPs que el DHCP ya le dio a otro equipo.
  nas0 AS (
    SELECT u->>'name' usr, h->>'ip' ip, nullif(lower(h->>'machine'), h->>'ip') machine,
      CASE WHEN h->>'timestamp' ~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}' THEN (h->>'timestamp')::timestamp END ts
    FROM acl, jsonb_array_elements(acl.snapshot->'users') u, jsonb_array_elements(coalesce(u->'login_history', '[]'::jsonb)) h
    UNION
    SELECT u->>'name', a->>'ip', nullif(lower(a->>'machine'), a->>'ip'), now()::timestamp
    FROM acl, jsonb_array_elements(acl.snapshot->'users') u, jsonb_array_elements(coalesce(u->'active_sessions', '[]'::jsonb)) a
  ),
  -- Sesión abierta sin nombre de máquina: el nombre de la última conexión desde esa IP
  nas AS (
    SELECT n.usr, n.ip, coalesce(n.machine, (SELECT m.machine FROM nas0 m WHERE m.ip = n.ip AND m.machine IS NOT NULL ORDER BY m.ts DESC NULLS LAST LIMIT 1)) machine,
      n.ts, coalesce(n.ts > now()::timestamp - interval '7 days', false) recent
    FROM nas0 n
  ),
  -- Router → equipo: por MAC del agente; si no, por nombre DHCP; si no, por IP de un agente que no informa MACs
  router_k AS (
    SELECT r.*, coalesce(
      (SELECT 'pc:' || a.hk FROM agent a WHERE r.mac = ANY(a.macs) LIMIT 1),
      (SELECT 'pc:' || a.hk FROM agent a WHERE a.hk = host_key(r.dhcp_host) LIMIT 1),
      (SELECT 'pc:' || a.hk FROM agent a WHERE cardinality(a.macs) = 0 AND r.ip = ANY(a.ips) ORDER BY a.reported_at DESC LIMIT 1),
      CASE WHEN host_key(r.dhcp_host) IN (SELECT hk FROM me UNION SELECT hk FROM entra) THEN 'pc:' || host_key(r.dhcp_host) END,
      -- Conexión reciente al NAS desde esa IP con nombre de máquina (si ese equipo no tiene MACs propias)
      (SELECT 'pc:' || host_key(n.machine) FROM nas n
        WHERE n.ip = r.ip AND n.recent AND host_key(n.machine) IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM agent a WHERE a.hk = host_key(n.machine) AND cardinality(a.macs) > 0)
        ORDER BY n.ts DESC LIMIT 1),
      'mac:' || r.mac) k
    FROM router r
  ),
  -- Nombre → clave: lo que ya tiene nombre (agente, o un equipo del router con ese nombre DHCP)
  name_k AS (
    SELECT hk, 'pc:' || hk k FROM agent
    UNION
    SELECT host_key(dhcp_host), k FROM router_k WHERE host_key(dhcp_host) IS NOT NULL
    UNION
    SELECT hk, 'pc:' || hk FROM me WHERE hk NOT IN (SELECT hk FROM agent)
    UNION
    SELECT hk, 'pc:' || hk FROM entra WHERE hk NOT IN (SELECT hk FROM agent)
  ),
  nas_k AS (
    SELECT n.*, coalesce(
      (SELECT k FROM name_k WHERE name_k.hk = host_key(n.machine) LIMIT 1),
      (SELECT k FROM router_k WHERE router_k.ip = n.ip AND (n.recent OR n.machine IS NULL) ORDER BY last_seen DESC NULLS LAST LIMIT 1),
      'pc:' || host_key(n.machine),
      'ip:' || n.ip) k
    FROM nas n WHERE coalesce(n.ip, '') <> '' OR n.machine IS NOT NULL
  ),
  host_only AS (
    SELECT hk, 'manageengine' src, usr FROM me
    UNION ALL SELECT hk, 'entra', null FROM entra
  ),
  host_k AS (
    SELECT h.*, coalesce((SELECT k FROM name_k WHERE name_k.hk = h.hk LIMIT 1), 'pc:' || h.hk) k FROM host_only h
  ),
  -- Todos los registros con su clave; name_rank: de dónde sale el nombre que se muestra (menor = mejor)
  recs AS (
    SELECT 'pc:' || a.hk k, 'agente' src, a.hostname, a.hostname nm, 1 rnk, 'agente' nfrom,
      a.macs, a.ips, a.local_user wu, a.m365_user mu, a.nas_user ns, null::text nu,
      null::text dtype, null::text port, null::uuid sid, a.reported_at seen
    FROM agent a
    UNION ALL
    SELECT r.k, 'router', null, coalesce(w.label, nullif(r.dhcp_comment, ''), nullif(r.dhcp_host, ''),
        CASE WHEN r.name IS DISTINCT FROM r.ip AND upper(r.name) IS DISTINCT FROM r.mac THEN r.name END),
      CASE WHEN w.label IS NOT NULL THEN 2 WHEN nullif(r.dhcp_comment, '') IS NOT NULL THEN 3 WHEN nullif(r.dhcp_host, '') IS NOT NULL THEN 4 ELSE 6 END,
      CASE WHEN w.label IS NOT NULL THEN 'etiqueta (Wi-Fi)' WHEN nullif(r.dhcp_comment, '') IS NOT NULL THEN 'comentario del DHCP'
           WHEN nullif(r.dhcp_host, '') IS NOT NULL THEN 'DHCP' ELSE 'router' END,
      array[r.mac], CASE WHEN r.ip IS NOT NULL THEN array[r.ip] ELSE '{}' END, null, null, null, null,
      r.device_type, r.port, r.service_id, r.last_seen
    FROM router_k r LEFT JOIN wifi w ON w.mac = r.mac
    UNION ALL
    -- Wi-Fi que el router no tiene en la tabla de equipos (APs aparte)
    SELECT coalesce((SELECT 'pc:' || a.hk FROM agent a WHERE w.mac = ANY(a.macs) LIMIT 1), 'mac:' || w.mac), 'wifi', null,
      coalesce(w.label, w.hostname), CASE WHEN w.label IS NOT NULL THEN 2 ELSE 5 END,
      CASE WHEN w.label IS NOT NULL THEN 'etiqueta (Wi-Fi)' ELSE 'Wi-Fi' END,
      array[w.mac], CASE WHEN w.ip IS NOT NULL THEN array[w.ip] ELSE '{}' END, null, null, null, null, null, null, null, w.last_seen
    FROM wifi w WHERE NOT EXISTS (SELECT 1 FROM router r WHERE r.mac = w.mac)
    UNION ALL
    SELECT h.k, h.src, null, h.hk, 7, CASE h.src WHEN 'manageengine' THEN 'ManageEngine' ELSE 'Entra ID' END,
      '{}', '{}', h.usr, null, null, null, null, null, null, null
    FROM host_k h
    UNION ALL
    SELECT n.k, 'nas', null, upper(n.machine), 8, 'NAS', '{}', CASE WHEN n.ip IS NOT NULL AND (n.recent OR n.k LIKE 'ip:%') THEN array[n.ip] ELSE '{}' END,
      null, null, null, n.usr, null, null, null, null
    FROM nas_k n
  ),
  macs_k AS (SELECT k, array_agg(DISTINCT m ORDER BY m) v FROM recs, unnest(macs) m WHERE m IS NOT NULL GROUP BY k),
  ips_k AS (SELECT k, array_agg(DISTINCT i ORDER BY i) v FROM recs, unnest(ips) i WHERE coalesce(i, '') <> '' GROUP BY k)
  SELECT r.k,
    (array_agg(r.nm ORDER BY r.rnk) FILTER (WHERE r.nm IS NOT NULL))[1],
    (array_agg(r.nfrom ORDER BY r.rnk) FILTER (WHERE r.nm IS NOT NULL))[1],
    max(r.hostname),
    coalesce(mk.v, '{}'), coalesce(ik.v, '{}'),
    array_agg(DISTINCT r.src),
    (array_agg(r.wu ORDER BY r.rnk) FILTER (WHERE r.wu IS NOT NULL))[1],
    max(r.mu), max(r.ns),
    coalesce(array_agg(DISTINCT r.nu) FILTER (WHERE r.nu IS NOT NULL), '{}'),
    max(r.dtype), max(r.port), (array_agg(r.sid) FILTER (WHERE r.sid IS NOT NULL))[1],
    max(r.seen),
    bool_or(r.src IN ('router', 'wifi') AND r.seen > now() - interval '2 days'),
    -- El device-report se instala con ManageEngine: tener agente cuenta como tener ME
    bool_or(r.src IN ('agente', 'manageengine')),
    bool_or(r.src = 'entra')
  FROM recs r LEFT JOIN macs_k mk ON mk.k = r.k LEFT JOIN ips_k ik ON ik.k = r.k
  GROUP BY r.k, mk.v, ik.v;
$function$;

REVOKE ALL ON FUNCTION public.client_devices(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_devices(uuid) TO authenticated, service_role;
