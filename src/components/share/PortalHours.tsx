import { useMemo, useState } from 'react';
import { dateText, hoursText, monthKey, nameOf } from '../../lib/shareSummary';
import type { ShareRoadmapItem, ShareService, ShareSupportHour } from '../../lib/shareColumns';
import { CARD, Empty, MUTED, ROWS, TITLE } from './ui';

type Entry = { id: string; date: string; hours: number; text: string; service?: string | null; project?: string | null };

export function PortalHours({ hours, roadmap, services }: { hours: ShareSupportHour[]; roadmap: ShareRoadmapItem[]; services: ShareService[] }) {
  const entries = useMemo((): Entry[] => {
    const logged = hours.map(h => ({ id: h.id, date: h.work_date, hours: Number(h.hours), text: h.description || h.title || '', service: h.service_id, project: h.project_name }));
    // Con las horas de TaskTracker, los trabajos ya están ahí como tareas: no se suman dos veces
    const extra = hours.some(h => h.source === 'task-tracker') ? [] : roadmap
      .filter(r => r.amount_type === 'hours' && r.amount && r.amount > 0 && (r.scheduled_date || r.eta))
      .map(r => ({ id: `rm-${r.id}`, date: (r.scheduled_date || r.eta)!, hours: r.amount!, text: r.title, service: r.service_id }));
    return [...logged, ...extra].sort((a, b) => b.date.localeCompare(a.date));
  }, [hours, roadmap]);

  const now = monthKey();
  const months = [...new Set([now, ...entries.map(e => e.date.slice(0, 7))])].sort().reverse();
  // Si este mes todavía no tiene horas, abre en el último que sí
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? (entries.some(e => e.date.startsWith(now)) ? now : entries[0]?.date.slice(0, 7) ?? now);
  const shown = entries.filter(e => e.date.startsWith(month));
  const total = shown.reduce((n, e) => n + e.hours, 0);
  const included = services.filter(s => s.status === 'Active').reduce((n, s) => n + (s.confirmed_hours_monthly || 0), 0);
  const label = (m: string) => { const t = new Date(`${m}-15T12:00:00`).toLocaleDateString('es-UY', { month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1); };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className={TITLE}>Horas de soporte</h2>
        <select value={month} onChange={e => setPicked(e.target.value)} aria-label="Mes"
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-cyan-600 dark:border-slate-700 dark:bg-slate-900 dark:text-white">
          {months.map(m => <option key={m} value={m}>{label(m)}</option>)}
        </select>
      </div>
      <div className={`${CARD} px-5 py-4`}>
        <p className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
          {hoursText(total)}{included > 0 && <span className={`text-sm font-normal ${MUTED}`}> de {hoursText(included)} por mes</span>}
        </p>
        {included > 0 && (
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div className={`h-full rounded-full ${total > included ? 'bg-amber-500' : 'bg-cyan-600'}`} style={{ width: `${Math.min(total / included * 100, 100)}%` }} />
          </div>
        )}
      </div>
      {shown.length === 0 ? <Empty>No hay horas cargadas en este mes.</Empty> : (
        <ul className={ROWS}>
          {shown.map(e => {
            const svc = e.service ? services.find(s => s.id === e.service) : undefined;
            return (
              <li key={e.id} className="flex items-start justify-between gap-4 px-4 py-3 text-sm sm:px-5">
                <div className="min-w-0">
                  {e.text && <p className="break-words text-slate-900 dark:text-white">{e.text}</p>}
                  <p className={`mt-0.5 text-xs ${MUTED}`}>{[dateText(e.date), svc && nameOf(svc), e.project].filter(Boolean).join(' · ')}</p>
                </div>
                <span className="shrink-0 font-medium tabular-nums text-slate-900 dark:text-white">{hoursText(e.hours)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
