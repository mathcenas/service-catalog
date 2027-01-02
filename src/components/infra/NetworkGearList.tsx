import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Eye } from 'lucide-react';
import { supabase, type Client, type Service } from '../../lib/supabase';
import { agoEs } from '../../lib/telemetryRows';
import { buildGear, KIND, pingScript, type Gear, type GearKind, type GearState, type NetDevice, type Netwatch, type WatchReport } from '../../lib/networkGear';
import { copyText, matches, sortNotes, type Note } from '../../lib/infra';
import { useCollapsed } from '../../lib/useCollapsed';
import { CollapseAll, CopyValue, Empty, GroupTitle, LoadError, Panel } from './parts';
import { NotesBlock } from './NotesBlock';

// Infraestructura → Red y críticos: routers, switches, access points, teléfonos y lo que el router vigila.
// Ante un incidente: qué no responde, desde cuándo, y un ping agrupado listo para pegar.

type Kuma = { id: number; name: string; status: number | null; since: string | null; uptime: number | null; clientId: string | null };
type Data = { reports: WatchReport[]; devices: NetDevice[]; kuma: Kuma[] };

const STATE: Record<GearState, { label: string; dot: string; cls: string }> = {
  down:    { label: 'No responde',   dot: 'bg-red-600',     cls: 'bg-red-50 text-red-700' },
  up:      { label: 'Responde',      dot: 'bg-emerald-500', cls: 'bg-emerald-50 text-emerald-700' },
  seen:    { label: 'En la red',     dot: 'bg-slate-400',   cls: 'bg-slate-100 text-slate-600' },
  lost:    { label: 'Ya no se ve',   dot: 'bg-slate-300',   cls: 'bg-slate-100 text-slate-600' },
  unknown: { label: 'Sin dato nuevo', dot: 'bg-amber-500',  cls: 'bg-amber-50 text-amber-700' },
};
const KINDS = Object.keys(KIND).filter(k => k !== 'net') as GearKind[];
const COLS = 'lg:grid lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_9rem_4rem] lg:items-center lg:gap-x-5 lg:gap-y-0.5';

export function NetworkGearList({ services, clients, clientId, query, notes, onNotesChanged }: {
  services: Service[]; clients: Client[]; clientId: string; query: string; notes: Map<string, Note[]>; onNotesChanged: () => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState<GearKind | 'all'>('all');
  const [onlyWatched, setOnlyWatched] = useState(false);
  const [notesOpen, setNotesOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const collapsed = useCollapsed('infra-red-plegados');

  const load = useCallback(async () => {
    const [hb, nd, km, sv] = await Promise.all([
      supabase.from('service_heartbeats').select('service_id, received_at, netwatch:payload->security->netwatch').eq('source', 'mk-network')
        .gte('received_at', new Date(Date.now() - 3 * 86_400_000).toISOString()).order('received_at', { ascending: false }).limit(1000),
      supabase.from('net_devices').select('id, name, device_type, ip_address, mac_address, model, last_seen, service_id, sites!inner(name, client_id)').neq('device_type', 'endpoint').limit(1000),
      supabase.from('kuma_monitors').select('monitor_id, name, status, status_since, uptime_24, service_id').neq('type', 'group'),
      supabase.from('services').select('id, client_id'),
    ]);
    if (hb.error || nd.error || km.error || sv.error) { setFailed(true); return; }
    const owner = new Map((sv.data ?? []).map(s => [s.id as string, s.client_id as string]));
    setFailed(false);
    setData({
      reports: ((hb.data ?? []) as unknown as { service_id: string; received_at: string; netwatch: Netwatch[] | null }[])
        .filter(h => owner.has(h.service_id)).map(h => ({ serviceId: h.service_id, clientId: owner.get(h.service_id)!, at: h.received_at, netwatch: h.netwatch ?? [] })),
      devices: ((nd.data ?? []) as unknown as { id: string; name: string | null; device_type: string; ip_address: string | null; mac_address: string | null; model: string | null; last_seen: string | null; service_id: string | null; sites: { name: string; client_id: string } }[])
        .map(d => ({ id: d.id, clientId: d.sites.client_id, site: d.sites.name, name: d.name ?? '', type: d.device_type, ip: d.ip_address, mac: d.mac_address, model: d.model, lastSeen: d.last_seen, serviceId: d.service_id })),
      kuma: ((km.data ?? []) as { monitor_id: number; name: string | null; status: number | null; status_since: string | null; uptime_24: number | string | null; service_id: string | null }[])
        .map(m => ({ id: m.monitor_id, name: m.name?.trim() || `Monitor ${m.monitor_id}`, status: m.status, since: m.status_since, uptime: m.uptime_24 == null ? null : Number(m.uptime_24), clientId: m.service_id ? owner.get(m.service_id) ?? null : null })),
    });
  }, []);
  // services se renueva cada 5 minutos en el Dashboard, y con eso se vuelve a cargar esto
  useEffect(() => { load(); }, [load, services]);

  const clientName = useMemo(() => new Map(clients.map(c => [c.id, c.company_name])), [clients]);
  const gear = useMemo(() => {
    if (!data) return [];
    const names = new Map(services.map(s => [s.id, s.business_name?.trim() || s.name]));
    return buildGear(data.reports, data.devices, id => names.get(id)).filter(g => clientName.has(g.clientId) && (clientId === 'all' || g.clientId === clientId));
  }, [data, services, clientName, clientId]);

  if (!data) return failed ? <LoadError onRetry={load} /> : <p className="py-16 text-center text-sm text-slate-500">Cargando…</p>;

  const shown = gear.filter(g => (kind === 'all' || g.kind === kind) && (!onlyWatched || g.watched) && matches(query, g.name, g.detail, g.ip, g.mac, KIND[g.kind].label, clientName.get(g.clientId)));
  const groups = [...new Set(shown.map(g => g.clientId))].map(id => ({ id, name: clientName.get(id)!, list: shown.filter(g => g.clientId === id), all: gear.filter(g => g.clientId === id) }))
    .sort((a, b) => Number(b.list.some(g => g.state === 'down')) - Number(a.list.some(g => g.state === 'down')) || a.name.localeCompare(b.name, 'es'));
  const down = gear.filter(g => g.state === 'down');
  const watched = gear.filter(g => g.watched);
  const stale = watched.filter(g => g.state === 'unknown').length;
  // Clientes con router que solo mira la salida a Internet: ahí no nos enteramos si se cae un switch
  const reporting = new Set(data.reports.map(r => r.clientId));
  const withoutWatch = [...reporting].filter(id => clientName.has(id) && (clientId === 'all' || id === clientId) && !watched.some(g => g.clientId === id)).map(id => clientName.get(id)!);

  // Filtrando o con un cliente elegido se ve todo: lo plegado no puede esconder un resultado
  const foldable = clientId === 'all' && !query.trim() && kind === 'all' && !onlyWatched;

  const copyPing = (id: string, name: string, list: Gear[]) => { copyText(pingScript(name, list)); setCopied(id); setTimeout(() => setCopied(null), 1800); };

  return (
    <div className="space-y-5">
      {failed && <p role="alert" className="text-sm text-red-700">No se pudo actualizar: esto es lo último que se cargó.</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm text-slate-700">
          {down.length > 0 ? <span className="font-semibold text-red-700">{down.length} {down.length === 1 ? 'equipo crítico no responde' : 'equipos críticos no responden'}</span>
            : stale > 0 ? <span className="text-amber-700">{stale} {stale === 1 ? 'equipo crítico' : 'equipos críticos'} sin dato nuevo: el router dejó de informar</span>
            : watched.length > 0 ? <><CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" /> {watched.length === 1 ? 'El equipo crítico responde' : `Los ${watched.length} equipos críticos responden`}</>
            : 'Sin equipos críticos vigilados'}
        </p>
        <div className="flex flex-wrap items-center gap-4">
          {foldable && groups.length > 1 && <CollapseAll ids={groups.map(g => g.id)} state={collapsed} />}
          <label className="inline-flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={onlyWatched} onChange={e => setOnlyWatched(e.target.checked)} className="rounded border-slate-300 text-cyan-700" /> Solo críticos</label>
          <select value={kind} onChange={e => setKind(e.target.value as GearKind | 'all')} aria-label="Tipo de equipo" className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900">
            <option value="all">Todos los tipos</option>
            {KINDS.filter(k => k === kind || gear.some(g => g.kind === k)).map(k => <option key={k} value={k}>{KIND[k].label} ({gear.filter(g => g.kind === k).length})</option>)}
          </select>
        </div>
      </div>

      <Panel>
        {groups.length === 0 && <Empty>{gear.length ? 'Nada coincide con los filtros.' : 'Ningún router de este cliente informa equipos de red.'}</Empty>}
        {groups.length > 0 && <div className={`hidden px-5 py-2 text-[13px] text-slate-500 ${COLS}`} aria-hidden="true"><span>Equipo</span><span>Tipo</span><span>IP</span><span>Estado</span><span className="text-right">Dato</span></div>}
        {groups.map(g => {
          const own = sortNotes(services.filter(s => s.client_id === g.id).flatMap(s => notes.get(s.id) ?? []));
          const open = !foldable || !collapsed.has(g.id);
          const downHere = g.all.filter(x => x.state === 'down').length;
          const router = data.reports.find(r => r.clientId === g.id)?.serviceId ?? null;
          return (
            <div key={g.id}>
              <GroupTitle name={g.name} open={open} onToggle={foldable ? () => collapsed.toggle(g.id) : undefined} right={<>
                {!open && <span className={downHere ? 'font-semibold text-red-700' : ''}>{downHere ? `${downHere} sin responder` : `${g.list.length} ${g.list.length === 1 ? 'equipo' : 'equipos'}`}</span>}
                <button type="button" onClick={() => copyPing(g.id, g.name, g.all)} title="Copia un bloque de PowerShell que prueba todos los equipos de este cliente" className="font-semibold text-cyan-700 hover:text-cyan-900">{copied === g.id ? 'Copiado' : 'Copiar ping'}</button>
                <button type="button" onClick={() => setNotesOpen(o => (o === g.id ? null : g.id))} aria-expanded={notesOpen === g.id} className="font-semibold text-cyan-700 hover:text-cyan-900">Notas{own.length ? ` (${own.length})` : ''}</button>
              </>} />
              {notesOpen === g.id && <div className="border-b border-slate-100 bg-slate-50/60 px-5 py-4"><NotesBlock serviceId={router} notes={own} onChanged={onNotesChanged} /></div>}
              {open && <ul className="divide-y divide-slate-100">
                {g.list.map(x => {
                  const st = STATE[x.state];
                  return (
                    <li key={x.key} className={`px-5 py-2.5 ${COLS}`}>
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} />
                        <div className="min-w-0 flex-1">
                          <p className="flex items-center gap-1.5 text-sm font-medium text-slate-900">
                            <span className="truncate">{x.name}</span>
                            {x.watched && <span title="Crítico: el router lo vigila"><Eye className="h-3.5 w-3.5 shrink-0 text-cyan-700" aria-label="Crítico: el router lo vigila" /></span>}
                          </p>
                          {x.detail && <p className="truncate text-[13px] text-slate-500">{x.detail}</p>}
                        </div>
                        <span className={`shrink-0 rounded-md px-2 py-0.5 text-[13px] lg:hidden ${st.cls}`}>{st.label}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-4 pl-[18px] lg:mt-0 lg:contents">
                        <span className="text-[13px] text-slate-600">{KIND[x.kind].label}</span>
                        <span className="min-w-0">{x.ip ? <CopyValue value={x.ip} /> : <span className="text-slate-300">—</span>}</span>
                      </div>
                      <div className="hidden lg:block">
                        <span className={`inline-block rounded-md px-2 py-0.5 text-[13px] ${st.cls}`}>{st.label}</span>
                      </div>
                      <span className="hidden whitespace-nowrap text-right text-[13px] text-slate-500 lg:block" title={x.seenAt ? new Date(x.seenAt).toLocaleString('es-UY', { timeZone: 'America/Montevideo' }) : undefined}>{x.seenAt ? agoEs(x.seenAt) : '—'}</span>
                      {x.state === 'down' && x.since && <p className="mt-1 pl-[18px] text-[13px] text-red-700 lg:col-span-5 lg:mt-0">Sin responder desde {x.since} (hora del router)</p>}
                    </li>
                  );
                })}
              </ul>}
            </div>
          );
        })}
      </Panel>

      {withoutWatch.length > 0 && (
        <p className="text-[13px] text-slate-600">
          Sin equipos críticos vigilados: {withoutWatch.join(', ')}. Se agregan en el MikroTik con <code className="font-mono">/tool netwatch</code>, poniendo el tipo en el comentario: [sw], [ap], [tel], [nvr], [nas].
        </p>
      )}
      <KumaPanel monitors={data.kuma.filter(m => clientId === 'all' || m.clientId === clientId)} clientName={clientName} />
    </div>
  );
}

/** Lo publicado, mirado desde afuera por Uptime Kuma: se ve lo que falla; el resto, al abrir. */
function KumaPanel({ monitors, clientName }: { monitors: Kuma[]; clientName: Map<string, string> }) {
  const [all, setAll] = useState(false);
  if (!monitors.length) return null;
  const low = (m: Kuma) => m.status === 1 && m.uptime != null && m.uptime < 0.98;
  const rank = (m: Kuma) => (m.status === 0 ? 0 : m.status === 2 ? 1 : low(m) ? 2 : m.status === 1 ? 4 : 3);
  const sorted = [...monitors].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'es'));
  const attention = sorted.filter(m => rank(m) <= 2);
  const ok = monitors.filter(m => m.status === 1).length;
  return (
    <Panel>
      <h3 className="flex flex-wrap items-baseline gap-x-2 border-b border-slate-100 px-5 py-3.5 text-base font-semibold text-slate-900">Visto desde Internet <span className="text-sm font-normal text-slate-500">Uptime Kuma: {ok} de {monitors.length} responden</span></h3>
      <ul className="divide-y divide-slate-100">
        {(all ? sorted : attention).map(m => (
          <li key={m.id} className="flex items-center gap-2.5 px-5 py-2.5 text-sm">
            <span className={`h-2 w-2 shrink-0 rounded-full ${m.status === 0 ? 'bg-red-600' : m.status === 2 || low(m) ? 'bg-amber-500' : m.status === 1 ? 'bg-emerald-500' : 'bg-slate-300'}`} />
            <span className="min-w-0 flex-1 truncate text-slate-900">{m.name}{m.clientId && <span className="text-slate-500"> · {clientName.get(m.clientId)}</span>}</span>
            <span className={`shrink-0 text-[13px] ${m.status === 0 ? 'text-red-700' : 'text-slate-500'}`}>
              {m.status === 0 ? `Caído${m.since ? ` hace ${agoEs(m.since)}` : ''}` : m.status === 2 ? 'Reintentando' : m.status === 1 ? (m.uptime == null ? 'Responde' : `${(m.uptime * 100).toFixed(m.uptime < 0.9995 ? 1 : 0).replace('.', ',')} % en 24 h`) : 'En pausa'}
            </span>
          </li>
        ))}
      </ul>
      {(all || attention.length < sorted.length) && <button type="button" onClick={() => setAll(v => !v)} className="w-full border-t border-slate-100 px-5 py-2.5 text-left text-[13px] font-semibold text-cyan-700 hover:bg-slate-50">{all ? 'Ver solo lo que falla' : `Ver los ${sorted.length}`}</button>}
    </Panel>
  );
}
