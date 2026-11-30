-- Guardar los equipos de la LAN que reporta el router (tabla ARP de mk-network-report) en
-- net_devices. Opcional por sitio: por defecto no se guardan (el mapa usa el último reporte).
ALTER TABLE sites ADD COLUMN IF NOT EXISTS keep_lan_hosts boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN sites.keep_lan_hosts IS 'Si es true, ingest-heartbeat guarda en net_devices cada equipo de la LAN que ve el router (IP, MAC, puerto, última vez visto).';
