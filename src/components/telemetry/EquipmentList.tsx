import { useState, type ReactNode } from 'react';
import { agoEs, groupByClient, isQuiet, type EquipmentRow, type RowStatus } from '../../lib/telemetryRows';

const STATUS: Record<RowStatus, { label: string; dot: string; pill: string }> = {
  ok:        { label: 'Bien',          dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700' },
  warning:   { label: 'Advertencia',   dot: 'bg-amber-500',   pill: 'bg-amber-50 text-amber-700' },
  error:     { label: 'Error',         dot: 'bg-red-600',     pill: 'bg-red-50 text-red-700' },
  silent:    { label: 'Sin señal',     dot: 'bg-slate-500',   pill: 'bg-slate-200 text-slate-700' },
  'no-data': { label: 'Nunca informó', dot: 'bg-slate-300',   pill: 'bg-slate-100 text-slate-600' },
};

function Meter({ label, value, warn, bad, old }: { label: string; value: number | null; warn: number; bad: number; old: boolean }) {
  if (value == null) return <div className="hidden text-sm text-slate-400 lg:block">—</div>;
  const color = old ? 'bg-slate-300' : value >= bad ? 'bg-red-500' : value >= warn ? 'bg-amber-500' : 'bg-cyan-500/70';
  return (
    <div className="min-w-0">
      <span className="text-xs text-slate-500 lg:sr-only">{label}</span>
      <div className="flex items-center gap-2">
        <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100">
          <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(value, 100)}%` }} />
        </div>
        <span className={`w-9 text-right text-[13px] tabular-nums ${old ? 'text-slate-400' : value >= warn ? 'font-semibold text-slate-900' : 'text-slate-600'}`}>{value}%</span>
      </div>
    </div>
  );
}

const COLS = 'lg:grid lg:grid-cols-[minmax(0,2.2fr)_repeat(3,minmax(0,1fr))_8rem_4rem] lg:items-center lg:gap-5';

type Props = { rows: EquipmentRow[]; openId: string | null; onOpen: (id: string | null) => void; renderDetail: (row: EquipmentRow) => ReactNode };

export function EquipmentList({ rows, openId, onOpen, renderDetail }: Props) {
  const [now] = useState(() => Date.now());
  // Los que dejaron de informar van juntos al final: no tapan al resto, pero no se pierden de vista
  const quiet = rows.filter(isQuiet);
  const groups = groupByClient(rows.filter(r => !isQuiet(r)));
  if (quiet.length) groups.push({ id: 'quiet', name: 'No están informando', rows: quiet });
  return (
    <div>
      <div className={`hidden px-5 py-2 text-[13px] text-slate-500 ${COLS}`} aria-hidden="true">
        <span>Equipo</span><span>CPU</span><span>Memoria</span><span>Disco</span><span>Estado</span><span className="text-right">Señal</span>
      </div>
      {groups.map(g => (
        <section key={g.id || 'sin-cliente'}>
          <h3 className="flex justify-between border-y border-slate-100 bg-slate-50/70 px-5 py-1.5 text-[13px] font-semibold text-slate-900">
            {g.name}<span className="font-normal text-slate-500">{g.rows.length} {g.rows.length === 1 ? 'equipo' : 'equipos'}</span>
          </h3>
          {g.rows.map(r => {
            const st = STATUS[r.status];
            const open = openId === r.serviceId;
            const old = r.status === 'silent';
            return (
              <div key={r.serviceId} className="border-b border-slate-100 last:border-b-0">
                <button type="button" onClick={() => onOpen(open ? null : r.serviceId)} aria-expanded={open}
                  className={`block w-full px-5 py-2.5 text-left hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-600 ${open ? 'bg-slate-50' : ''} ${COLS}`}>
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-slate-900">{r.name}</div>
                      {(isQuiet(r) || r.kind) && <div className="truncate text-[13px] text-slate-500">{isQuiet(r) ? r.client?.company_name ?? 'Sin cliente' : r.kind}</div>}
                    </div>
                    <span className="shrink-0 text-[13px] text-slate-500 lg:hidden">{r.lastSeen ? agoEs(r.lastSeen, now) : ''}</span>
                    <span className={`shrink-0 rounded-md px-2 py-0.5 text-[13px] lg:hidden ${st.pill}`}>{st.label}</span>
                  </div>
                  <div className={`mt-2 grid grid-cols-3 gap-4 pl-[18px] lg:mt-0 lg:contents ${r.cpu == null && r.ram == null && r.disk == null ? 'hidden' : ''}`}>
                    <Meter label="CPU" value={r.cpu} warn={80} bad={95} old={old} />
                    <Meter label="Memoria" value={r.ram} warn={80} bad={92} old={old} />
                    <Meter label="Disco" value={r.disk} warn={75} bad={90} old={old} />
                  </div>
                  <span className={`hidden justify-self-start rounded-md px-2 py-0.5 text-[13px] lg:inline-block ${st.pill}`}>{st.label}</span>
                  <span className="hidden whitespace-nowrap text-right text-[13px] text-slate-500 lg:block">{r.lastSeen ? agoEs(r.lastSeen, now) : '—'}</span>
                </button>
                {open && <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-4">{renderDetail(r)}</div>}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
