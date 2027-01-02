-- Avisos del linter de Supabase (2/1/2027).

-- La vista corría con los permisos de quien la creó y anon la podía leer: mostraba los links cortos
-- de todos, con su destino. Ahora respeta las políticas de short_links y link_clicks.
ALTER VIEW public.short_link_stats SET (security_invoker = true);
REVOKE ALL ON public.short_link_stats FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.short_link_stats FROM authenticated;

-- Solo las usa el panel interno, con sesión iniciada.
ALTER FUNCTION public.get_my_notification_locks() SET search_path = public;
ALTER FUNCTION public.delete_my_notification_lock(uuid) SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.get_my_notification_locks() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.delete_my_notification_lock(uuid) FROM PUBLIC, anon;

-- Solo la usan las funciones de Supabase (service_role).
ALTER FUNCTION public.try_acquire_notification_lock(uuid, text, integer) SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.try_acquire_notification_lock(uuid, text, integer) FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.host_key(text) SET search_path = public;
