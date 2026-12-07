-- Inventario de software: los CSV importados (ManageEngine, Entra ID, device-report) se guardaban solo en el
-- navegador (localStorage) de quien los subió. Ahora quedan en la base, por cliente, para verlos desde cualquier
-- equipo y para que la página del cliente (/filtros/<token>) pueda mostrar sus equipos.
CREATE TABLE IF NOT EXISTS inventory_imports (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id   uuid        NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  type        text        NOT NULL CHECK (type IN ('managengine', 'entra', 'device_report')),
  filename    text        NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  data        jsonb       NOT NULL DEFAULT '{}'::jsonb   -- { rows | entraDevices | deviceReportRows }
);
CREATE INDEX IF NOT EXISTS idx_inventory_imports_client ON inventory_imports (client_id, imported_at DESC);
ALTER TABLE inventory_imports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "owner_all" ON inventory_imports;
CREATE POLICY "owner_all" ON inventory_imports
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Link del portal compartido a la página de equipos y filtros del mismo cliente (/filtros/<token>).
-- Solo devuelve el token si el link del portal es válido y el cliente tiene uno activo.
CREATE OR REPLACE FUNCTION public.client_page_token_for_share(p_token text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.token
  FROM client_share_tokens s
  JOIN browsing_report_tokens b ON b.client_id = s.client_id AND NOT b.revoked
  WHERE s.token = p_token
    AND (s.expires_at IS NULL OR s.expires_at > now())
  ORDER BY b.created_at DESC NULLS LAST
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.client_page_token_for_share(text) FROM public;
GRANT EXECUTE ON FUNCTION public.client_page_token_for_share(text) TO anon, authenticated;
