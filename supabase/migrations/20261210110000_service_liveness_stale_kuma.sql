-- Un monitor de Kuma sin latidos en más de 26 h está pausado o abandonado: su último estado no vale (algunos
-- monitores chequean una vez por día, por eso 26 h y no menos). kuma_stale lo marca.
CREATE OR REPLACE VIEW service_liveness WITH (security_invoker = true) AS
SELECT s.id AS service_id, s.client_id, s.name,
       k.monitor_id, k.name AS monitor_name, k.status AS kuma_status, k.status_since AS kuma_since, k.uptime_24,
       h.last_health,
       CASE
         WHEN k.status = 0 AND NOT ks.stale THEN 'caido'
         WHEN k.status = 1 AND NOT ks.stale AND h.last_health IS NOT NULL AND h.last_health < now() - interval '3 hours' THEN 'tarea_detenida'
         WHEN (k.status IS NULL OR ks.stale) AND h.last_health IS NOT NULL AND h.last_health < now() - interval '3 hours' THEN 'sin_reporte'
         ELSE 'ok'
       END AS verdict,
       ks.stale AS kuma_stale, k.last_heartbeat AS kuma_last_heartbeat
FROM services s
LEFT JOIN kuma_monitors k ON k.service_id = s.id
LEFT JOIN LATERAL (SELECT k.monitor_id IS NOT NULL AND (k.last_heartbeat IS NULL OR k.last_heartbeat < now() - interval '26 hours') AS stale) ks ON true
LEFT JOIN LATERAL (
  SELECT max(received_at) AS last_health FROM service_heartbeats hb
  WHERE hb.service_id = s.id AND hb.source = 'system-health' AND hb.received_at > now() - interval '30 days'
) h ON true
WHERE k.monitor_id IS NOT NULL OR h.last_health IS NOT NULL;
