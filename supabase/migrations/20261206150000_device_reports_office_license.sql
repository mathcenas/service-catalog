-- device-report.ps1 2.1: licencia de Office/M365 que usa cada equipo (producto, estado, cuenta),
-- leída en la propia PC con vnextdiag (M365) o SoftwareLicensingProduct (Office perpetuo/volumen).
-- El inventario de Endpoint Central no la trae.
ALTER TABLE device_reports ADD COLUMN IF NOT EXISTS office_license jsonb;
