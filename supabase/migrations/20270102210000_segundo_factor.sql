-- Segundo factor (TOTP) también en la base: si el usuario lo tiene activado, una sesión abierta solo
-- con la contraseña (aal1) no lee ni escribe nada. Sin segundo factor activado no cambia nada.
-- No afecta a anon (portal del cliente) ni a service_role (funciones).
CREATE OR REPLACE FUNCTION public.mfa_ok()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      OR NOT EXISTS (
        SELECT 1 FROM auth.mfa_factors f
        WHERE f.user_id = auth.uid() AND f.status = 'verified'
      );
$$;
REVOKE EXECUTE ON FUNCTION public.mfa_ok() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mfa_ok() TO authenticated;

-- Una política restrictiva por tabla: se suma a las que ya hay. Toda tabla nueva la necesita.
DO $$
DECLARE t record;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  FOR t IN
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "segundo factor" ON public.%I', t.relname);
    EXECUTE format('CREATE POLICY "segundo factor" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.mfa_ok())) WITH CHECK ((SELECT public.mfa_ok()))', t.relname);
  END LOOP;
END $$;
