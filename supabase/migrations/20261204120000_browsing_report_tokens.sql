-- Link propio para que un cliente vea los filtros de navegación de su red (/filtros/<token>), aparte del
-- portal compartido (que ven varias personas). Lo lee solo la función browsing-report con service role:
-- RLS activado y sin políticas, así anon y authenticated no ven la tabla.
create table if not exists public.browsing_report_tokens (
  token      text primary key,
  client_id  uuid not null references public.clients(id) on delete cascade,
  label      text,
  revoked    boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.browsing_report_tokens enable row level security;
revoke all on public.browsing_report_tokens from anon, authenticated;
