-- Las funciones que mandan mails (client-weekly-digest, backup-alert-digest) aceptaban cualquier llamada con la
-- anon key: con un client_id devolvían el informe del cliente (con los mails de sus contactos) o se lo enviaban.
-- Ahora solo aceptan:
--   - una sesión del portal (JWT de usuario), limitada a los clientes de ese usuario, o
--   - el cron, que manda X-Cron-Secret: un valor aleatorio guardado en Vault que nunca sale de la base
--     (la función lo valida con check_cron_secret usando su service role).

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'cron_secret') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'cron_secret',
      'Secreto que el cron manda en X-Cron-Secret a las funciones (ver check_cron_secret)');
  end if;
end $$;

create or replace function public.check_cron_secret(s text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(s, '') <> '' and s = (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret');
$$;
revoke all on function public.check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

create or replace function public.cron_call_function(fn text)
returns bigint
language sql
security definer
set search_path = ''
as $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/' || fn,
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_anon_key'),
      'X-Cron-Secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body    := '{}'::jsonb
  );
$$;
revoke all on function public.cron_call_function(text) from public, anon, authenticated;
