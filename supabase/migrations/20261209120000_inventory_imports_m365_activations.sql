-- Informe de activaciones de Microsoft 365 (Office365ActivationsUserDetail) guardado como importación:
-- cuántas instalaciones de Office tiene activadas cada usuario según Microsoft (límite 5 por plataforma).
ALTER TABLE inventory_imports DROP CONSTRAINT IF EXISTS inventory_imports_type_check;
ALTER TABLE inventory_imports ADD CONSTRAINT inventory_imports_type_check
  CHECK (type = ANY (ARRAY['managengine', 'entra', 'device_report', 'm365_activations']));
