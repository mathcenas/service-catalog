-- Tickets automáticos: 'pending' = problema de equipo visto en un solo reporte (todavía no abre tarea;
-- si aparece en el siguiente se abre, si no se borra). Evita una tarea por cada pico de CPU.
ALTER TABLE public.alert_tickets DROP CONSTRAINT IF EXISTS alert_tickets_status_check;
ALTER TABLE public.alert_tickets ADD CONSTRAINT alert_tickets_status_check
  CHECK (status = ANY (ARRAY['pending', 'open', 'resolved']));
-- Unificación: el ticket en el que se juntó este (misma alerta abierta y cerrada varias veces)
ALTER TABLE public.alert_tickets ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES public.alert_tickets(id) ON DELETE SET NULL;
