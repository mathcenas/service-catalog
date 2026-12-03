-- Corte de energía por sitio (sync-alert-tickets): varios equipos del mismo sitio que arrancan juntos.
ALTER TABLE alert_tickets DROP CONSTRAINT IF EXISTS alert_tickets_kind_check;
ALTER TABLE alert_tickets ADD CONSTRAINT alert_tickets_kind_check
  CHECK (kind = ANY (ARRAY['backup','signal','ops','health','power']));

-- Servicio crítico: "Dejó de reportar" avisa a la hora en vez de a las 6 h.
ALTER TABLE services ADD COLUMN IF NOT EXISTS critical boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN services.critical IS 'Crítico para el cliente (facturación, dominio, base de datos): las alertas de "dejó de reportar" saltan a la hora.';
