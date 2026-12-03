import { useEffect, useMemo, useState } from 'react';
import { Activity, ChevronDown } from 'lucide-react';
import { supabase, Client } from '../lib/supabase';

// "Lo que detectó el monitoreo" en el mes (uso interno): los tickets automáticos (alert_tickets)
// ya unificados. Arriba todos los clientes ordenados por incidentes; abajo el detalle del elegido.

type Ticket = {
  id: string; client_id: string | null; kind: 'backup' | 'health' | 'signal' | 'ops' | 'power'; title: string;
  status: 'open' | 'resolved'; opened_at: string; resolved_at: string | null;
};

const KIND: Record<Ticket['kind'], string> = { backup: 'Backups', health: 'Equipos', signal: 'Dejó de reportar', ops: 'Servicio caído', power: 'Corte de energía' };
const hoursOf = (t: Ticket, until: number) => Math.max(0, ((t.resolved_at ? new Date(t.resolved_at).getTime() : until) - new Date(t.opened_at).getTime()) / 3_600_000);
const fmtDur = (h: number) => h < 1 ? '< 1 h' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} días`;
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit' });
// "Problema en el equipo — Server Prod Farai" → "Server Prod Farai"
const device = (title: string) => title.split(' — ').slice(1).join(' — ') || title;

export function MonitoringMonthPanel({ clients, clientId, year, month }: { clients: Client[]; clientId: string; year: number; month: number }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);

  const from = new Date(year, month - 1, 1);
  const to = new Date(year, month, 1);
  const until = Math.min(Date.now(), to.getTime());

  useEffect(() => {
    let alive = true;
    setLoading(true);
    // Los que estuvieron abiertos en algún momento del mes (incluye los que vienen de antes o siguen abiertos)
    supabase.from('alert_tickets')
      .select('id, client_id, kind, title, status, opened_at, resolved_at')
      .in('status', ['open', 'resolved']).is('merged_into', null)
      .lt('opened_at', to.toISOString())
      .or(`resolved_at.gte.${from.toISOString()},status.eq.open`)
      .order('opened_at')
      .then(({ data }) => { if (alive) { setTickets((data ?? []) as Ticket[]); setLoading(false); } });
    return () => { alive = false; };
  }, [year, month]);

  const byClient = useMemo(() => {
    const m = new Map<string, Ticket[]>();
    for (const t of tickets) { const k = t.client_id ?? ''; m.set(k, [...(m.get(k) ?? []), t]); }
    return [...m.entries()].map(([cid, list]) => {
      const hrs = list.map(t => hoursOf(t, until));
      const resolved = list.filter(t => t.resolved_at);
      return {
        cid, name: clients.find(c => c.id === cid)?.company_name ?? '—', count: list.length,
        totalH: hrs.reduce((a, b) => a + b, 0), maxH: Math.max(0, ...hrs),
        avgResolveH: resolved.length ? resolved.reduce((a, t) => a + hoursOf(t, until), 0) / resolved.length : null,
        openAtEnd: list.filter(t => !t.resolved_at || new Date(t.resolved_at).getTime() > until).length,
      };
    }).sort((a, b) => b.count - a.count || b.totalH - a.totalH);
  }, [tickets, clients, until]);

  const mine = tickets.filter(t => t.client_id === clientId);
  const mineHrs = mine.map(t => hoursOf(t, until));
  const resolvedMine = mine.filter(t => t.resolved_at);
  const kinds = (Object.keys(KIND) as Ticket['kind'][]).map(k => ({ k, n: mine.filter(t => t.kind === k).length })).filter(x => x.n);
  // Equipos que más se repitieron (ya unificados: un ticket por racha)
  const devices = [...mine.reduce((m, t) => m.set(device(t.title), (m.get(device(t.title)) ?? 0) + 1), new Map<string, number>())]
    .filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  const longest = mine.length ? mine[mineHrs.indexOf(Math.max(...mineHrs))] : null;

  if (loading) return <div className="text-sm text-gray-400 text-center py-6">Cargando monitoreo…</div>;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Activity className="w-4 h-4 text-gray-400" />
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Lo que detectó el monitoreo</p>
        <span className="text-xs text-gray-400">· tickets automáticos del mes, ya unificados (solo interno)</span>
      </div>

      {/* Detalle del cliente elegido */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 space-y-3">
        {mine.length === 0 ? (
          <p className="text-sm text-emerald-700">Sin incidentes detectados este mes.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <Metric label="Incidentes" value={String(mine.length)} sub={kinds.map(x => `${x.n} ${KIND[x.k].toLowerCase()}`).join(' · ')} />
              <Metric label="Tiempo con problemas" value={fmtDur(mineHrs.reduce((a, b) => a + b, 0))} sub="sumando todos" />
              <Metric label="Resolución promedio" value={resolvedMine.length ? fmtDur(resolvedMine.reduce((a, t) => a + hoursOf(t, until), 0) / resolvedMine.length) : '—'} sub={`${resolvedMine.length} resueltos`} />
              <Metric label="Abiertos al cierre" value={String(mine.filter(t => !t.resolved_at || new Date(t.resolved_at).getTime() > until).length)} sub={until < Date.now() ? 'a fin de mes' : 'hoy'} />
            </div>
            {longest && (
              <p className="text-xs text-gray-600">
                <span className="font-medium text-gray-900">Más largo:</span> {longest.title} — {fmtDur(hoursOf(longest, until))}
                {!longest.resolved_at && ' (sigue abierto)'}
              </p>
            )}
            {devices.length > 0 && (
              <p className="text-xs text-gray-600">
                <span className="font-medium text-gray-900">Se repitieron:</span> {devices.map(([d, n]) => `${d} (${n} veces)`).join(' · ')}
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-gray-500 border-b border-gray-100">
                    <th className="py-1.5 pr-3 font-semibold">Incidente</th>
                    <th className="py-1.5 pr-3 font-semibold">Tipo</th>
                    <th className="py-1.5 pr-3 font-semibold">Abierto</th>
                    <th className="py-1.5 pr-3 font-semibold">Cerrado</th>
                    <th className="py-1.5 font-semibold text-right">Duración</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {mine.map(t => (
                    <tr key={t.id}>
                      <td className="py-1.5 pr-3 text-gray-900">{t.title}</td>
                      <td className="py-1.5 pr-3 text-gray-500 whitespace-nowrap">{KIND[t.kind]}</td>
                      <td className="py-1.5 pr-3 text-gray-500 tabular-nums">{fmtDate(t.opened_at)}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{t.resolved_at ? <span className="text-gray-500">{fmtDate(t.resolved_at)}</span> : <span className="text-red-600">abierto</span>}</td>
                      <td className="py-1.5 text-right text-gray-700 tabular-nums">{fmtDur(hoursOf(t, until))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Todos los clientes: dónde está el trabajo */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
        <button onClick={() => setShowAll(v => !v)} className="w-full flex items-center justify-between px-4 py-3 text-left">
          <span className="text-sm font-medium text-gray-900">Todos los clientes <span className="text-gray-400 font-normal">· {tickets.length} incidentes en {byClient.length} clientes</span></span>
          <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${showAll ? 'rotate-180' : ''}`} />
        </button>
        {showAll && (
          <div className="overflow-x-auto px-4 pb-4">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-gray-500 border-b border-gray-100">
                  <th className="py-1.5 pr-3 font-semibold">Cliente</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">Incidentes</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">Con problemas</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">Más largo</th>
                  <th className="py-1.5 pr-3 font-semibold text-right">Resolución prom.</th>
                  <th className="py-1.5 font-semibold text-right">Abiertos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {byClient.map(r => (
                  <tr key={r.cid} className={r.cid === clientId ? 'bg-blue-50/50' : ''}>
                    <td className="py-1.5 pr-3 text-gray-900">{r.name}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{r.count}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-gray-600">{fmtDur(r.totalH)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-gray-600">{fmtDur(r.maxH)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-gray-600">{r.avgResolveH == null ? '—' : fmtDur(r.avgResolveH)}</td>
                    <td className={`py-1.5 text-right tabular-nums ${r.openAtEnd ? 'text-red-600' : 'text-gray-400'}`}>{r.openAtEnd}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-lg font-bold text-gray-900 leading-tight">{value}</p>
      <p className="text-[11px] text-gray-400 truncate" title={sub}>{sub}</p>
    </div>
  );
}
