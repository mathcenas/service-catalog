-- Backup de configuración de los MikroTik (scripts/mikrotik/mk-config-backup.rsc → función ingest-mk-config).
-- El router manda su /export (RouterOS 7 oculta las contraseñas por defecto) en partes; cuando llegan todas se
-- arma el texto y se guarda una versión nueva SOLO si cambió respecto de la anterior, con un resumen de qué cambió.
-- El estado del backup en la nube de MikroTik va como heartbeat "mk-backup" del servicio.
CREATE TABLE IF NOT EXISTS router_configs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  service_id  uuid NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  captured_at timestamptz NOT NULL DEFAULT now(),
  content     text NOT NULL,
  size        integer NOT NULL,
  routeros_version text,
  added       integer,              -- líneas nuevas respecto de la versión anterior (null en la primera)
  removed     integer,
  sections    text[],               -- secciones que cambiaron ("/ip firewall filter", "/interface wireguard"…)
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS router_configs_service ON router_configs(service_id, captured_at DESC);
ALTER TABLE router_configs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS router_configs_owner_read ON router_configs;
CREATE POLICY router_configs_owner_read ON router_configs FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS router_configs_owner_delete ON router_configs;
CREATE POLICY router_configs_owner_delete ON router_configs FOR DELETE TO authenticated USING (user_id = auth.uid());

-- Partes del export mientras llegan (solo la función, con service role; se borran al armar la versión)
CREATE TABLE IF NOT EXISTS router_config_parts (
  service_id  uuid NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  run         text NOT NULL,
  part        integer NOT NULL,
  parts       integer NOT NULL,
  data        text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service_id, run, part)
);
ALTER TABLE router_config_parts ENABLE ROW LEVEL SECURITY;
