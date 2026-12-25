import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { supabase, type ClientApp } from '../lib/supabase';
import { appKind, appKey, detectApps, type Detected, type DetectedRoles } from '../lib/appKinds';
import type { Container } from '../lib/serviceMap';
import { DetectedPicker } from './DetectedPicker';

// Red → Qué corre: qué hay en cada equipo de todos los clientes. Se llena solo con el último system-health
// (contenedores, roles, carpetas e impresoras). El cliente ve en su portal únicamente lo agregado a client_apps.

type Svc = { id: string; name: string; business_name: string | null; client_id: string; service_types: { name: string } | null };
type Hb = { service_id: string; received_at: string; public_ip: string | null; local_ip: string | null; roles: DetectedRoles | null; docker: Container[] | null };
type Host = { svc: Svc; ids: string[]; at: string; detected: Detected[] };

const svcName = (s: Svc) => s.business_name || s.name;
const isHost = (s: Svc) => /vps|server|servidor/i.test(s.service_types?.name ?? '');
const fmt = (iso: string) => new Date(iso).toLocaleString('es-UY', { timeZone: 'America/Montevideo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const HOURS = 26, STALE_MS = 3 * 3_600_000;

export function RunningView() {
  const [hosts, setHosts] = useState<Host[]>([]);
  const [clients, setClients] = useState<Record<string, string>>({});
  const [apps, setApps] = useState<ClientApp[]>([]);
  const [clientId, setClientId] = useState('');
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadApps = useCallback(async () => {
    const { data } = await supabase.from('client_apps').select('*').order('sort_order');
    setApps((data ?? []) as ClientApp[]);
  }, []);

  useEffect(() => {
    (async () => {
      const [{ data: svcs }, { data: cls }, { data: hbs, error: err }] = await Promise.all([
        supabase.from('services').select('id, name, business_name, client_id, service_types(name)').eq('status', 'Active'),
        supabase.from('clients').select('id, company_name'),
        supabase.from('service_heartbeats')
          .select('service_id, received_at, public_ip:payload->>public_ip, local_ip:payload->>local_ip, roles:payload->server_roles, docker:payload->docker_containers')
          .eq('source', 'system-health').gte('received_at', new Date(Date.now() - HOURS * 3_600_000).toISOString())
          .order('received_at', { ascending: false }).limit(1000),
        loadApps(),
      ]);
      if (err) setError(err.message);
      const byId = new Map(((svcs ?? []) as unknown as Svc[]).map(s => [s.id, s]));
      const latest = new Map<string, Hb>();
      for (const h of (hbs ?? []) as unknown as Hb[]) if (!latest.has(h.service_id)) latest.set(h.service_id, h);
      // Varios servicios pueden informar el mismo equipo (un VPS y sus apps): un solo bloque, a nombre del servidor
      const byHost = new Map<string, Host>();
      for (const h of latest.values()) {
        const svc = byId.get(h.service_id);
        if (!svc) continue;
        const key = h.public_ip || h.local_ip ? `${svc.client_id}|${h.public_ip ?? ''}|${h.local_ip ?? ''}` : svc.id;
        const prev = byHost.get(key);
        if (!prev) { byHost.set(key, { svc, ids: [svc.id], at: h.received_at, detected: detectApps(h.roles, h.docker) }); continue; }
        prev.ids.push(svc.id);
        if (!isHost(prev.svc) && isHost(svc)) prev.svc = svc;
      }
      setHosts([...byHost.values()].filter(h => h.detected.length));
      setClients(Object.fromEntries(((cls ?? []) as { id: string; company_name: string }[]).map(c => [c.id, c.company_name])));
      setLoading(false);
    })();
  }, [loadApps]);

  const q = text.trim().toLowerCase();
  const shown = useMemo(() => hosts
    .filter(h => !clientId || h.svc.client_id === clientId)
    .map(h => {
      const visible = apps.filter(a => a.service_id && h.ids.includes(a.service_id));
      const have = new Set(visible.map(appKey));
      const hostHit = !q || `${svcName(h.svc)} ${h.svc.name} ${clients[h.svc.client_id] ?? ''}`.toLowerCase().includes(q);
      const hit = (name: string) => hostHit || name.toLowerCase().includes(q);
      return { ...h, sortFrom: visible.length, visible: visible.filter(a => hit(a.name)), rest: h.detected.filter(d => !have.has(appKey(d)) && hit(d.name)) };
    })
    .filter(h => h.visible.length || h.rest.length)
    .sort((a, b) => (clients[a.svc.client_id] ?? '').localeCompare(clients[b.svc.client_id] ?? '') || svcName(a.svc).localeCompare(svcName(b.svc))), [hosts, apps, clientId, clients, q]);

  if (loading) return <div className="text-center py-12 text-gray-400 text-sm">Cargando…</div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select value={clientId} onChange={e => setClientId(e.target.value)} aria-label="Cliente" className="bg-white border border-slate-200 text-slate-700 text-xs rounded-lg px-3 py-1.5 max-w-full">
          <option value="">Todos los clientes</option>
          {[...new Set(hosts.map(h => h.svc.client_id))].map(id => <option key={id} value={id}>{clients[id] ?? '—'}</option>)}
        </select>
        <label className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input value={text} onChange={e => setText(e.target.value)} placeholder="SQL Server, npm, nextcloud…" aria-label="Buscar" className="bg-white border border-slate-200 text-slate-700 text-xs rounded-lg pl-8 pr-3 py-1.5 w-60 max-w-full" />
        </label>
        <span className="text-xs text-slate-500">{shown.length} equipos · {shown.reduce((n, h) => n + h.visible.length + h.rest.length, 0)} cosas corriendo</span>
      </div>
      {error && <p className="text-sm text-red-600">No se pudieron leer los reportes: {error}</p>}
      {!error && !shown.length && <p className="text-center py-12 text-gray-400 text-sm">{q || clientId ? 'Nada coincide con la búsqueda.' : `Ningún equipo reportó en las últimas ${HOURS} horas.`}</p>}
      <div className="grid gap-4 lg:grid-cols-2 items-start">
        {shown.map(h => (
          <section key={h.svc.id} className="bg-white rounded-xl border border-gray-200 p-4 space-y-3 min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-gray-900 truncate">{svcName(h.svc)}</h3>
                <p className="text-xs text-gray-500 truncate">{clients[h.svc.client_id] ?? '—'}{h.svc.business_name && h.svc.business_name !== h.svc.name ? ` · ${h.svc.name}` : ''}</p>
              </div>
              <span className={`text-xs shrink-0 ${Date.now() - new Date(h.at).getTime() > STALE_MS ? 'text-amber-700' : 'text-gray-400'}`}>{fmt(h.at)}</span>
            </div>
            {h.visible.length > 0 && (
              <div>
                <p className="text-xs font-medium text-gray-600 mb-1">Lo ve el cliente</p>
                <div className="flex flex-wrap gap-1.5">
                  {h.visible.map(a => <span key={a.id} className="inline-flex items-center gap-1 text-xs rounded-full px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200"><span aria-hidden="true">{appKind(a.kind).icon}</span> {a.name}</span>)}
                </div>
              </div>
            )}
            <DetectedPicker detected={h.rest} serviceId={h.svc.id} clientId={h.svc.client_id} sortFrom={h.sortFrom} onAdded={loadApps} />
          </section>
        ))}
      </div>
    </div>
  );
}
