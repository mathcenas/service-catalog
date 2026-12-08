-- client_devices: Entra puede venir de varios tenants del mismo cliente (Cristar: cristar y chapalia).
-- Antes leía solo la última importación de Entra (una pisaba a la otra); ahora la última de cada tenant
-- (data->>'tenant'), y descarta los dispositivos que Entra marca inactivos hace un año o más.
do $$
declare def text;
begin
  def := pg_get_functiondef('public.client_devices(uuid)'::regprocedure);
  def := replace(def,
$old$    FROM (SELECT data FROM inventory_imports WHERE client_id = p_client AND type = 'entra' ORDER BY imported_at DESC LIMIT 1) i,
      jsonb_array_elements(coalesce(i.data->'entraDevices', '[]'::jsonb)) e
    WHERE host_key(e->>'deviceName') IS NOT NULL$old$,
$new$    FROM (SELECT DISTINCT ON (coalesce(data->>'tenant', '')) data FROM inventory_imports
          WHERE client_id = p_client AND type = 'entra' ORDER BY coalesce(data->>'tenant', ''), imported_at DESC) i,
      jsonb_array_elements(coalesce(i.data->'entraDevices', '[]'::jsonb)) e
    WHERE host_key(e->>'deviceName') IS NOT NULL AND coalesce(e->>'status', '') !~* 'inactivo.*año'$new$);
  if def !~ 'DISTINCT ON \(coalesce\(data->>''tenant''' then
    raise exception 'client_devices: no se encontró el bloque de Entra a reemplazar';
  end if;
  execute def;
end $$;
