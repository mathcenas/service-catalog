-- device-report 2.1.7: todas las cuentas con sesión en Office de cada PC
--   [{ email, tenant_id, kind: 'empresa' | 'personal' }]
-- Para ver cuentas personales en PCs de la empresa, cuentas de otro tenant, y en cuántos equipos usa cada
-- cuenta su licencia de M365 (hasta 5 por usuario).
ALTER TABLE device_reports ADD COLUMN IF NOT EXISTS office_accounts jsonb;
