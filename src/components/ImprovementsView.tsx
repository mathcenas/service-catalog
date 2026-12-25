import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { groupByHost } from '../lib/hosts';
import { improvementsFor, type EquipmentStats, type Improvement } from '../lib/improvements';

// Roadmap → Mejoras posibles: qué convendría cambiar en cada equipo según sus reportes de los últimos 14 días.
// Es interno. "Pasar al roadmap" crea el ítem sin publicar: el cliente lo ve recién cuando se marca como público.

type Svc = { id: string; name: string; business_name: string | null; client_id: string; infrastructure_type: string | null; specifications: Record<string, unknown> | null; service_types: { name: string } | null };
type Row = { svc: Svc; ids: string[]; items: Improvement[] };
const KINDS: Record<Improvement['kind'], string> = { ram: 'Memoria', cpu: 'Procesador', disk: 'Espacio en disco', disk_health: 'Disco con problemas', disk_age: 'Disco viejo', mirror: 'Sin espejo', os: 'Sistema sin soporte', patches: 'Parches' };
const svcName = (s: Svc) => s.business_name || s.name;
const titleFor = (s: Svc, i: Improvement) => `${i.title} — ${svcName(s)}`;

export function ImprovementsView() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [clients, setClients] = useState<Record<string, string>>({});
  const [planned, setPlanned] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [clientId, setClientId] = useState('');
  const [kind, setKind] = useState('');
  const [showDismissed, setShowDismissed] = useState(false);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadState = useCallback(async () => {
    const [{ data: items }, { data: dis }] = await Promise.all([
      supabase.from('roadmap_items').select('service_id, title').neq('status', 'Released').not('service_id', 'is', null),
      supabase.from('improvement_dismissals').select('service_id, kind'),
    ]);
    setPlanned(new Set(((items ?? []) as { service_id: string; title: string }[]).map(i => `${i.service_id}|${i.title}`)));
    setDismissed(new Set(((dis ?? []) as { service_id: string; kind: string }[]).map(d => `${d.service_id}|${d.kind}`)));
  }, []);

  useEffect(() => {
    (async () => {
      const [{ data: svcs }, { data: cls }, { data: stats, error: err }] = await Promise.all([
        supabase.from('services').select('id, name, business_name, client_id, infrastructure_type, specifications, service_types(name)').eq('status', 'Active'),
        supabase.from('clients').select('id, company_name'),
        supabase.rpc('equipment_stats', { p_days: 14 }),
        loadState(),
      ]);
      if (err) setError(err.message);
      const list = (svcs ?? []) as unknown as Svc[];
      const byId = new Map(list.map(s => [s.id, s]));
      const hostIds = new Set(list.map(s => String(s.specifications?.vm_host_id ?? '')).filter(Boolean));
      const hosts = groupByHost(((stats ?? []) as EquipmentStats[]).flatMap(st => {
        const svc = byId.get(st.service_id);
        return svc ? [{ svc, publicIp: st.payload.public_ip, localIp: st.payload.local_ip, report: st }] : [];
      }));
      setRows(hosts.map(h => ({
        svc: h.svc, ids: h.ids,
        items: improvementsFor(h.report, {
          isVirtual: !!h.svc.specifications?.vm_host_id || h.svc.infrastructure_type === 'Cloud' || /qemu|virtual/i.test(h.report.payload.cpu ?? ''),
          hostsVms: h.ids.some(id => hostIds.has(id)) || (h.report.payload.vms ?? []).some(v => v.running),
        }),
      })).filter(r => r.items.length));
      setClients(Object.fromEntries(((cls ?? []) as { id: string; company_name: string }[]).map(c => [c.id, c.company_name])));
      setLoading(false);
    })();
  }, [loadState]);

  const isDismissed = useCallback((r: Row, i: Improvement) => r.ids.some(id => dismissed.has(`${id}|${i.kind}`)), [dismissed]);
  const shown = useMemo(() => rows
    .filter(r => !clientId || r.svc.client_id === clientId)
    .map(r => ({ ...r, items: r.items.filter(i => (!kind || i.kind === kind) && isDismissed(r, i) === showDismissed) }))
    .filter(r => r.items.length)
    .sort((a, b) => b.items.filter(i => i.level === 'alta').length - a.items.filter(i => i.level === 'alta').length || svcName(a.svc).localeCompare(svcName(b.svc))), [rows, clientId, kind, showDismissed, isDismissed]);
  const nDismissed = rows.reduce((n, r) => n + r.items.filter(i => isDismissed(r, i)).length, 0);

  const run = async (key: string, action: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(key); setError('');
    const { error: err } = await action();
    if (err) setError(err.message); else await loadState();
    setBusy('');
  };
  const plan = (r: Row, i: Improvement) => run(`${r.svc.id}|${i.kind}`, () => supabase.from('roadmap_items').insert({
    user_id: user!.id, client_id: r.svc.client_id, service_id: r.svc.id, title: titleFor(r.svc, i), description: `${i.why}\n${i.what}`,
    category: 'idea', status: 'Planned', is_public: false, publish_to_changelog: false,
  }));
  const dismiss = (r: Row, i: Improvement) => run(`${r.svc.id}|${i.kind}`, () => supabase.from('improvement_dismissals').insert({ service_id: r.svc.id, kind: i.kind }));
  const restore = (r: Row, i: Improvement) => run(`${r.svc.id}|${i.kind}`, () => supabase.from('improvement_dismissals').delete().in('service_id', r.ids).eq('kind', i.kind));

  if (loading) return <div className="text-center py-12 text-gray-400 text-sm">Cargando…</div>;
  const select = 'bg-white border border-slate-200 text-slate-700 text-xs rounded-lg px-3 py-1.5 max-w-full';
  const total = shown.reduce((n, r) => n + r.items.length, 0), high = shown.reduce((n, r) => n + r.items.filter(i => i.level === 'alta').length, 0);

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Sugerencias según los reportes de los últimos 14 días. El cliente no las ve.</p>
      <div className="flex flex-wrap items-center gap-3">
        <select value={clientId} onChange={e => setClientId(e.target.value)} aria-label="Cliente" className={select}>
          <option value="">Todos los clientes</option>
          {[...new Set(rows.map(r => r.svc.client_id))].map(id => <option key={id} value={id}>{clients[id] ?? '—'}</option>)}
        </select>
        <select value={kind} onChange={e => setKind(e.target.value)} aria-label="Tipo de mejora" className={select}>
          <option value="">Todo tipo</option>
          {Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <span className="text-xs text-slate-500">{total} en {shown.length} equipos{high ? ` · ${high} de prioridad alta` : ''}</span>
        {(nDismissed > 0 || showDismissed) && <button onClick={() => setShowDismissed(v => !v)} className="text-xs text-blue-600 hover:text-blue-700 font-medium">{showDismissed ? 'Volver a las pendientes' : `Ver descartadas (${nDismissed})`}</button>}
      </div>
      {error && <p className="text-sm text-red-600">No se pudo completar: {error}</p>}
      {!error && !shown.length && <p className="text-center py-12 text-gray-400 text-sm">{showDismissed ? 'No hay mejoras descartadas.' : 'No hay mejoras para sugerir con estos filtros.'}</p>}
      <div className="space-y-3">
        {shown.map(r => (
          <section key={r.svc.id} className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-100">
              <h3 className="text-sm font-semibold text-gray-900">{svcName(r.svc)}</h3>
              <p className="text-xs text-gray-500">{clients[r.svc.client_id] ?? '—'}{r.svc.business_name && r.svc.business_name !== r.svc.name ? ` · ${r.svc.name}` : ''}</p>
            </div>
            <ul className="divide-y divide-gray-100">
              {r.items.map(i => {
                const inRoadmap = r.ids.some(id => planned.has(`${id}|${titleFor(r.svc, i)}`)), working = busy === `${r.svc.id}|${i.kind}`;
                return (
                  <li key={i.kind} className="px-4 py-3 flex flex-col sm:flex-row sm:items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-gray-900">{i.title}{i.level === 'alta' && <span className="ml-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-full px-2 py-0.5">Prioridad alta</span>}</p>
                      <p className="text-sm text-gray-700 mt-0.5 break-words">{i.why}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{i.what}</p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 text-xs">
                      {inRoadmap ? <span className="inline-flex items-center gap-1 text-emerald-700"><Check className="w-3.5 h-3.5" /> En el roadmap</span>
                        : showDismissed ? <button disabled={working} onClick={() => restore(r, i)} className="text-blue-600 hover:text-blue-700 font-medium disabled:opacity-50">Volver a sugerir</button>
                        : <>
                          <button disabled={working} onClick={() => plan(r, i)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"><Plus className="w-3.5 h-3.5" /> Pasar al roadmap</button>
                          <button disabled={working} onClick={() => dismiss(r, i)} className="inline-flex items-center gap-1 text-gray-500 hover:text-gray-800 disabled:opacity-50"><X className="w-3.5 h-3.5" /> Descartar</button>
                        </>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
