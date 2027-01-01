import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { agoEs, type AttentionItem, type BackupDay } from '../../lib/telemetryRows';

const SHOWN = 5;

export function AttentionPanel({ items, clientName, onPick, outdated = 0, outdatedDelta = null, onOutdated }: {
  items: AttentionItem[]; clientName: (id: string | null) => string; onPick: (i: AttentionItem) => void;
  outdated?: number; outdatedDelta?: number | null; onOutdated?: () => void;
}) {
  const [all, setAll] = useState(false);
  const visible = all ? items : items.slice(0, SHOWN);
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <h2 className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5 text-base font-semibold text-slate-900">
        Para atender
        {items.length > 0 && <span className="rounded-md bg-red-50 px-2 text-[13px] font-medium text-red-700">{items.length}</span>}
      </h2>
      {items.length === 0 && (
        <p className="flex items-center gap-2 px-5 py-4 text-sm text-slate-600"><CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" /> Nada pendiente.</p>
      )}
      <ul className="divide-y divide-slate-100">
        {visible.map(i => (
          <li key={i.id}>
            <button type="button" onClick={() => onPick(i)} className="block w-full px-5 py-3 text-left hover:bg-slate-50">
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-semibold text-slate-900">{i.title}</span>
                <span className="shrink-0 text-[13px] text-slate-500">{agoEs(i.since)}</span>
              </span>
              <span className="block truncate text-[13px] text-slate-700">{[clientName(i.clientId), i.about].filter(Boolean).join(' · ')}</span>
              {i.detail && <span className="mt-0.5 line-clamp-2 text-[13px] text-slate-500">{i.detail}</span>}
            </button>
          </li>
        ))}
      </ul>
      {items.length > SHOWN && (
        <button type="button" onClick={() => setAll(v => !v)} className="w-full border-t border-slate-100 px-5 py-2.5 text-left text-[13px] font-semibold text-cyan-700 hover:bg-slate-50">
          {all ? 'Ver menos' : `Ver los ${items.length}`}
        </button>
      )}
      {outdated > 0 && (
        <button type="button" onClick={onOutdated} className="w-full border-t border-slate-100 px-5 py-2.5 text-left text-[13px] text-slate-600 hover:bg-slate-50">
          {outdated} {outdated === 1 ? 'script viejo' : 'scripts viejos'}
          {outdatedDelta ? `, ${Math.abs(outdatedDelta)} ${outdatedDelta > 0 ? 'menos' : 'más'} que ayer` : ''}. <span className="font-semibold text-cyan-700">Ver cuáles</span>
        </button>
      )}
    </section>
  );
}

export function BackupWeekPanel({ days, onOpen }: { days: BackupDay[]; onOpen: () => void }) {
  const max = Math.max(1, ...days.map(d => d.ok + d.warning + d.failed));
  const failed = days.reduce((n, d) => n + d.failed, 0);
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <h2 className="flex items-baseline gap-2 border-b border-slate-100 px-5 py-3.5 text-base font-semibold text-slate-900">
        Respaldos <span className="text-sm font-normal text-slate-500">últimos 7 días</span>
      </h2>
      <div className="flex gap-3 px-5 pt-4">
        {days.map(d => {
          const total = d.ok + d.warning + d.failed;
          const text = `${new Date(`${d.day}T12:00:00`).toLocaleDateString('es-UY', { weekday: 'long', day: 'numeric', month: 'numeric' })}: ${d.ok} bien, ${d.warning} con advertencia, ${d.failed} con falla${d.failedJobs.length ? `\n${d.failedJobs.join('\n')}` : ''}`;
          // Una falla sola tiene que verse aunque sea 1 de 90
          const h = (n: number) => (n ? { height: `${Math.max((n / max) * 100, 5)}%` } : undefined);
          return (
            <div key={d.day} className="min-w-0 flex-1 text-center" title={text}>
              <div className="flex h-24 flex-col justify-end gap-0.5">
                {d.failed > 0 && <span className="block shrink-0 rounded bg-red-600" style={h(d.failed)} />}
                {d.warning > 0 && <span className="block shrink-0 rounded bg-amber-500" style={h(d.warning)} />}
                {d.ok > 0 && <span className="block rounded bg-cyan-500/35" style={h(d.ok)} />}
                {total === 0 && <span className="block h-0.5 rounded bg-slate-200" />}
              </div>
              <span className="mt-1.5 block text-[13px] text-slate-500">{new Date(`${d.day}T12:00:00`).toLocaleDateString('es-UY', { weekday: 'short' }).replace('.', '')}</span>
              <span className="sr-only">{text}</span>
            </div>
          );
        })}
      </div>
      <button type="button" onClick={onOpen} className="mt-2 w-full border-t border-slate-100 px-5 py-2.5 text-left text-[13px] text-slate-600 hover:bg-slate-50">
        {failed === 0 ? 'Sin fallas en la semana. ' : `${failed} ${failed === 1 ? 'falla' : 'fallas'} en la semana. `}<span className="font-semibold text-cyan-700">Ver respaldos</span>
      </button>
    </section>
  );
}
