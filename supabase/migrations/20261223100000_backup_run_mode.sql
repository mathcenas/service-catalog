-- Cómo se corrió el script que reportó la copia: 'manual' (una persona) o 'scheduled' (tarea, cron, reintento).
-- null = script anterior a esta versión. sync-alert-tickets solo carga la hora de un ticket si fue a mano.
alter table public.service_backups add column if not exists run_mode text
  check (run_mode in ('manual', 'scheduled'));
-- Corrida a mano por la que se cargó la hora: evita cargar otra por el mismo arreglo (varios tickets de una falla)
alter table public.alert_tickets add column if not exists worked_at timestamptz;
