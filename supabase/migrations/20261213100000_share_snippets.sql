-- Comandos para copiar desde el portal del cliente (/share/<token>): el técnico los carga desde acá y los
-- copia con un botón en un equipo del cliente (sandbox sin portapapeles compartido). Vencen solos.
create table if not exists public.share_snippets (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  title text not null,
  body text not null,
  lang text not null default 'powershell',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '3 days'
);
create index if not exists share_snippets_client_idx on public.share_snippets (client_id, created_at desc);
alter table public.share_snippets enable row level security;
-- Sin políticas: solo service role escribe/lee directo; el portal lee por la función de abajo.

create or replace function public.snippets_for_share(p_token text)
returns table (id uuid, title text, body text, lang text, created_at timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select n.id, n.title, n.body, n.lang, n.created_at, n.expires_at
  from client_share_tokens s
  join share_snippets n on n.client_id = s.client_id
  where s.token = p_token
    and (s.expires_at is null or s.expires_at > now())
    and n.expires_at > now()
  order by n.created_at asc   -- en el orden en que se cargan (pasos 1, 2, 3…)
$$;
revoke all on function public.snippets_for_share(text) from public;
grant execute on function public.snippets_for_share(text) to anon, authenticated;
