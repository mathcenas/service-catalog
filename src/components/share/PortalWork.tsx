import { dateText, latestNote, monthKey, when } from '../../lib/shareSummary';
import type { ShareRoadmapItem, ShareRoadmapItemUpdate, ShareServiceIncident } from '../../lib/shareColumns';
import { Dot, Empty, Fold, MUTED, ROWS, Section } from './ui';

const STATUS: Record<string, string> = { Planned: 'Planificado', 'In Progress': 'En curso', 'Next Release': 'Por cerrar', Released: 'Terminado' };

/** Trabajos en renglones: título y última novedad. Al abrir, la descripción y cada aviso. */
export function WorkList({ items, updates }: { items: ShareRoadmapItem[]; updates: ShareRoadmapItemUpdate[] }) {
  const today = `${monthKey()}-${new Date().toLocaleDateString('es-UY', { timeZone: 'America/Montevideo', day: '2-digit' })}`;
  return (
    <div className={ROWS}>
      {items.map(item => {
        const mine = updates.filter(u => u.roadmap_item_id === item.id).sort((a, b) => b.created_at.localeCompare(a.created_at));
        const note = latestNote(item, updates);
        const done = item.status === 'Released';
        // La fecha de un trabajo abierto solo dice algo si todavía no pasó
        const date = done ? (mine[0] ? when(mine[0].created_at) : item.scheduled_date ? dateText(item.scheduled_date) : '')
          : item.scheduled_date && item.scheduled_date.slice(0, 10) >= today ? `Previsto: ${dateText(item.scheduled_date)}` : STATUS[item.status] ?? '';
        return (
          <Fold key={item.id} id={`trabajo-${item.id}`} summary={
            <div className="flex items-start gap-3 text-sm">
              <Dot tone={done ? 'ok' : item.status === 'Planned' ? 'off' : 'warn'} className="mt-1.5" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <p className="font-medium text-slate-900 dark:text-white">{item.title}</p>
                  <p className={`text-xs ${MUTED}`}>{date}</p>
                </div>
                {!done && note.text && <p className={`mt-0.5 line-clamp-3 ${MUTED}`}>{note.text}</p>}
              </div>
            </div>
          }>
            <div className="space-y-4 px-4 py-4 pl-9 text-sm sm:px-5 sm:pl-10">
              {mine.length > 0 && (
                <ul className="space-y-2.5">
                  {mine.map(u => (
                    <li key={u.id}>
                      <p className={`text-xs ${MUTED}`}>{when(u.created_at)}{u.status && STATUS[u.status] ? ` · ${STATUS[u.status]}` : ''}</p>
                      {u.note && <p className="whitespace-pre-line text-slate-700 dark:text-slate-200">{u.note}</p>}
                    </li>
                  ))}
                </ul>
              )}
              {item.description && <p className="whitespace-pre-line leading-relaxed text-slate-700 dark:text-slate-200">{item.description.trim()}</p>}
              <p className={`text-xs ${MUTED}`}>Abierto el {dateText(new Date(item.created_at).toLocaleDateString('en-CA', { timeZone: 'America/Montevideo' }), true)}</p>
            </div>
          </Fold>
        );
      })}
    </div>
  );
}

export function PortalWork({ items, updates, incidents }: { items: ShareRoadmapItem[]; updates: ShareRoadmapItemUpdate[]; incidents: ShareServiceIncident[] }) {
  const open = items.filter(i => i.status !== 'Released'), done = items.filter(i => i.status === 'Released');
  const solved = incidents.filter(i => i.status === 'resolved');
  if (!items.length && !solved.length) return <Empty>Todavía no hay trabajos para mostrar.</Empty>;
  return (
    <div className="space-y-8">
      {open.length > 0 && <Section title={`En curso (${open.length})`}><WorkList items={open} updates={updates} /></Section>}
      {done.length > 0 && <Section title={`Terminados (${done.length})`}><WorkList items={done} updates={updates} /></Section>}
      {solved.length > 0 && (
        <Section title="Incidentes resueltos en los últimos 90 días">
          <ul className={ROWS}>
            {solved.map(i => (
              <li key={i.id} className="flex items-start gap-3 px-4 py-3 text-sm sm:px-5">
                <Dot tone="ok" className="mt-1.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-slate-900 dark:text-white">{i.title}</p>
                  {i.notes?.length > 0 && <p className={MUTED}>{i.notes[i.notes.length - 1].note}</p>}
                </div>
                <span className={`shrink-0 text-xs ${MUTED}`}>{when(i.started_at)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
