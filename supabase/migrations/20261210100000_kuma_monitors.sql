-- Uptime Kuma (status.cenas-support.com), leído cada 5 min por la función sync-kuma desde las páginas de estado
-- públicas (las mismas que ve el cliente, sin clave). Un monitor por fila con su estado actual; las caídas y las
-- vueltas se guardan en uptime_events. El servicio se asocia por el número de monitor de services.uptime_badge_url.
CREATE TABLE IF NOT EXISTS kuma_monitors (
  monitor_id     integer PRIMARY KEY,
  slug           text NOT NULL,                       -- página de estado donde aparece
  name           text,
  type           text,                                -- port, http, ping…
  service_id     uuid REFERENCES services(id) ON DELETE SET NULL,
  status         smallint,                            -- 0 caído · 1 arriba · 2 pendiente · 3 mantenimiento
  status_since   timestamptz,                         -- desde cuándo está en ese estado
  last_heartbeat timestamptz,
  last_msg       text,
  uptime_24      numeric,                             -- 0..1, según Kuma
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kuma_monitors_service ON kuma_monitors(service_id);
ALTER TABLE kuma_monitors ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS kuma_monitors_owner_read ON kuma_monitors;
CREATE POLICY kuma_monitors_owner_read ON kuma_monitors FOR SELECT TO authenticated
  USING (service_id IS NULL OR EXISTS (SELECT 1 FROM services s WHERE s.id = service_id AND s.user_id = auth.uid()));

-- ¿Está vivo cada servicio? Cruza Kuma (responde desde afuera) con el último system-health (el script del equipo):
--   caido          → Kuma lo ve caído
--   tarea_detenida → Kuma lo ve arriba pero system-health no reporta hace más de 3 h (la tarea programada se cortó)
--   sin_reporte    → ninguno de los dos sabe nada reciente
--   ok
CREATE OR REPLACE VIEW service_liveness WITH (security_invoker = true) AS
SELECT s.id AS service_id, s.client_id, s.name,
       k.monitor_id, k.name AS monitor_name, k.status AS kuma_status, k.status_since AS kuma_since, k.uptime_24,
       h.last_health,
       CASE
         WHEN k.status = 0 THEN 'caido'
         WHEN k.status = 1 AND h.last_health IS NOT NULL AND h.last_health < now() - interval '3 hours' THEN 'tarea_detenida'
         WHEN k.status IS NULL AND h.last_health IS NOT NULL AND h.last_health < now() - interval '3 hours' THEN 'sin_reporte'
         ELSE 'ok'
       END AS verdict
FROM services s
LEFT JOIN kuma_monitors k ON k.service_id = s.id
LEFT JOIN LATERAL (
  SELECT max(received_at) AS last_health FROM service_heartbeats hb
  WHERE hb.service_id = s.id AND hb.source = 'system-health' AND hb.received_at > now() - interval '30 days'
) h ON true
WHERE k.monitor_id IS NOT NULL OR h.last_health IS NOT NULL;
