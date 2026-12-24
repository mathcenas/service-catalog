import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Check, ExternalLink, Lock, Search, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { AnyDeskButton } from './AnyDeskButton';

// Red → Publicado: todo lo que se publica hacia afuera, de quién es, en qué servidor está y cómo se entra.
// Sale de published_services (lo informa system-health: Nginx Proxy Manager, Tailscale, Cloudflare) más los
// dominios cargados a mano en la ficha de cada servicio que ningún servidor informó.

type Svc = {
  id: string; name: string; business_name: string | null; client_id: string; provider: string | null;
  reverse_proxy_domain: string | null; dns_record: string | null; ip_public: string | null; ip_internal: string | null;
  specifications: Record<string, unknown> | null;
};
type Source = 'npm' | 'tailscale-serve' | 'tailscale-funnel' | 'cloudflared' | 'manual';
type Pub = {
  id: string; service_id: string; source: Source; address: string; scheme: string | null; target: string | null;
  is_public: boolean; restricted: boolean; client_id: string | null; note: string | null; last_seen: string | null;
};
type Row = Pub & { host: Svc; ownerId: string; inCatalog: boolean; stale: boolean };

const SOURCE: Record<Source, { label: string; color: string }> = {
  npm: { label: 'Nginx Proxy Manager', color: '#0284c7' },
  'tailscale-serve': { label: 'Tailscale (solo la red)', color: '#475569' },
  'tailscale-funnel': { label: 'Tailscale Funnel', color: '#7c3aed' },
  cloudflared: { label: 'Túnel de Cloudflare', color: '#ea580c' },
  manual: { label: 'Cargado a mano', color: '#94a3b8' },
};
const STALE_MS = 26 * 3_600_000;
const COLS = 'id, service_id, source, address, scheme, target, is_public, restricted, client_id, note, last_seen';

const hostOf = (v: string | null) => (v ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '');
const isLocal = (h: string) => !h.includes('.') || /\.(local|lan|home)$/.test(h) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
const svcName = (s: Svc) => s.business_name || s.name;
const urlOf = (r: Pub) => (r.scheme === 'tcp' || r.address.includes(' ') ? null : `${r.scheme ?? 'https'}://${r.address}`);
const access = (r: Row) => [
  r.is_public ? 'Desde cualquier lado' : r.source === 'manual' ? 'Red local' : 'Solo con Tailscale',
  r.restricted ? 'con restricción en el proxy' : '',
].filter(Boolean).join(', ');

export function PublishedView() {
  const [clients, setClients] = useState<{ id: string; company_name: string }[]>([]);
  const [svcs, setSvcs] = useState<Svc[]>([]);
  const [pubs, setPubs] = useState<Pub[]>([]);
  const [view, setView] = useState<'mapa' | 'lista'>('mapa');
  const [clientId, setClientId] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);   // c:<cliente> | r:<dirección> | s:<servidor>
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const [cl, sv, pb] = await Promise.all([
      supabase.from('clients').select('id, company_name').order('company_name'),
      supabase.from('services').select('id, name, business_name, client_id, provider, reverse_proxy_domain, dns_record, ip_public, ip_internal, specifications').eq('status', 'Active'),
      supabase.from('published_services').select(COLS).order('address').limit(1000),
    ]);
    const failed = cl.error || sv.error || pb.error;
    setError(failed ? `No se pudo cargar: ${failed.message}` : '');
    setClients(cl.data ?? []); setSvcs((sv.data ?? []) as Svc[]); setPubs((pb.data ?? []) as Pub[]);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo<Row[]>(() => {
    const byId = new Map(svcs.map(s => [s.id, s]));
    const catalog = new Map<string, Svc>();
    for (const s of svcs) for (const d of [s.dns_record, s.reverse_proxy_domain]) if (hostOf(d)) catalog.set(hostOf(d), s);
    const out: Row[] = [];
    const seen = new Set<string>();
    for (const p of pubs) {
      const host = byId.get(p.service_id);
      if (!host) continue;
      const cat = catalog.get(hostOf(p.address));
      seen.add(hostOf(p.address));
      out.push({ ...p, host, ownerId: p.client_id ?? cat?.client_id ?? host.client_id, inCatalog: !!cat, stale: !p.last_seen || Date.now() - new Date(p.last_seen).getTime() > STALE_MS });
    }
    for (const [h, s] of catalog) {
      if (seen.has(h)) continue;
      out.push({ id: `manual:${h}`, service_id: s.id, source: 'manual', address: h, scheme: 'https', target: null, is_public: !isLocal(h), restricted: false,
        client_id: null, note: null, last_seen: null, host: s, ownerId: s.client_id, inCatalog: true, stale: false });
    }
    return out;
  }, [pubs, svcs]);

  const clientName = useMemo(() => new Map(clients.map(c => [c.id, c.company_name])), [clients]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter(r => !clientId || r.ownerId === clientId || r.host.client_id === clientId)
      .filter(r => !q || [r.address, r.target, r.note, svcName(r.host), r.host.name, r.host.provider, clientName.get(r.ownerId), SOURCE[r.source].label]
        .some(v => (v ?? '').toLowerCase().includes(q)))
      .sort((a, b) => (clientName.get(a.ownerId) ?? '').localeCompare(clientName.get(b.ownerId) ?? '') || svcName(a.host).localeCompare(svcName(b.host)) || a.address.localeCompare(b.address));
  }, [rows, clientId, search, clientName]);

  async function save(r: Row, patch: { client_id?: string | null; note?: string | null }) {
    const { error: e } = await supabase.from('published_services').update(patch).eq('id', r.id);
    if (e) { setError(`No se pudo guardar: ${e.message}`); return; }
    setPubs(ps => ps.map(p => (p.id === r.id ? { ...p, ...patch } : p)));
  }
  async function remove(r: Row) {
    const { error: e } = await supabase.from('published_services').delete().eq('id', r.id);
    if (e) { setError(`No se pudo quitar: ${e.message}`); return; }
    setPubs(ps => ps.filter(p => p.id !== r.id)); setSelected(null);
  }
  function copy(text: string) {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(text); setTimeout(() => setCopied(''), 1500);
  }

  // Mapa: cliente → dirección → servidor. La fila la marca la dirección; cliente y servidor van a la altura media de las suyas.
  const map = useMemo(() => {
    const ROW = 34, TOP = 28;
    const y = new Map<string, number>();
    shown.forEach((r, i) => y.set(`r:${r.id}`, TOP + i * ROW));
    const place = (key: (r: Row) => string) => {
      const groups = new Map<string, number[]>();
      for (const r of shown) groups.set(key(r), [...(groups.get(key(r)) ?? []), y.get(`r:${r.id}`)!]);
      let floor = TOP;
      for (const [k, ys] of [...groups].sort((a, b) => avg(a[1]) - avg(b[1]))) { const v = Math.max(floor, avg(ys)); y.set(k, v); floor = v + ROW + 12; }
      return { groups, end: floor };
    };
    const c = place(r => `c:${r.ownerId}`), s = place(r => `s:${r.service_id}`);
    return { y, clients: c.groups, servers: s.groups, height: Math.max(TOP + shown.length * ROW, c.end, s.end) + 16 };
  }, [shown]);

  const touches = (r: Row) => !selected || selected === `r:${r.id}` || selected === `c:${r.ownerId}` || selected === `s:${r.service_id}`;
  const selRows = selected ? shown.filter(touches) : [];
  const selServer = selected?.startsWith('s:') ? svcs.find(s => `s:${s.id}` === selected) ?? null : selRows.length === 1 ? selRows[0].host : null;
  const missing = rows.filter(r => !r.inCatalog && r.is_public && !r.stale).length;
  const pill = (on: boolean) => `px-3 py-1.5 rounded-lg text-xs font-semibold ${on ? 'bg-slate-800 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'}`;

  if (loading) return <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-sky-600" /></div>;

  const Address = ({ r }: { r: Row }) => {
    const url = urlOf(r);
    return (
      <span className="inline-flex items-center gap-1.5 min-w-0">
        {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="font-mono text-xs text-sky-700 hover:underline break-all">{r.address}<ExternalLink className="inline w-3 h-3 ml-1" /></a>
          : <span className="font-mono text-xs text-slate-700 break-all">{r.address}</span>}
        <button onClick={() => copy(url ?? r.address)} title="Copiar" className="text-slate-300 hover:text-slate-600 shrink-0">
          {copied === (url ?? r.address) ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </span>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className={pill(view === 'mapa')} onClick={() => setView('mapa')}>Mapa</button>
        <button className={pill(view === 'lista')} onClick={() => setView('lista')}>Lista</button>
        <select value={clientId} onChange={e => { setClientId(e.target.value); setSelected(null); }} aria-label="Cliente" className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white">
          <option value="">Todos los clientes</option>
          {clients.filter(c => rows.some(r => r.ownerId === c.id || r.host.client_id === c.id)).map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
        </select>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input value={search} onChange={e => { setSearch(e.target.value); setSelected(null); }} placeholder="Dominio, servidor, cliente…" aria-label="Buscar"
            className="pl-8 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg bg-white w-60" />
        </div>
        <span className="text-xs text-slate-500">
          {shown.length} {shown.length === 1 ? 'dirección' : 'direcciones'} en {map.servers.size} {map.servers.size === 1 ? 'servidor' : 'servidores'}{missing > 0 && ` · ${missing} sin cargar en el catálogo`}
        </span>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {shown.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
          {rows.length ? 'Nada coincide con la búsqueda.' : 'Todavía ningún servidor informó qué publica. Llega solo cuando actualizan system-health.'}
        </div>
      ) : view === 'mapa' ? (
        <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
          <div className="bg-white border border-slate-200 rounded-xl overflow-auto max-h-[75vh]">
            <svg width={860} height={map.height} className="block" onClick={() => setSelected(null)}>
              {[['CLIENTE', 12], ['CÓMO SE ENTRA', 260], ['DÓNDE ESTÁ', 640]].map(([t, x]) => <text key={t} x={x} y={16} fontSize={10} fontWeight={600} fill="#94a3b8">{t}</text>)}
              {shown.map(r => {
                const ry = map.y.get(`r:${r.id}`)! + 13, cy = map.y.get(`c:${r.ownerId}`)! + 15, sy = map.y.get(`s:${r.service_id}`)! + 15;
                const on = touches(r), col = r.stale ? '#cbd5e1' : SOURCE[r.source].color;
                return (
                  <g key={r.id} opacity={on ? (selected ? 1 : 0.55) : 0.1} fill="none" stroke={col} strokeWidth={selected && on ? 2 : 1.3} strokeDasharray={r.is_public ? undefined : '5 4'}>
                    <path d={`M202,${cy} C231,${cy} 231,${ry} 260,${ry}`} /><path d={`M580,${ry} C610,${ry} 610,${sy} 640,${sy}`} />
                  </g>
                );
              })}
              {[...map.clients].map(([k, ys]) => <Box key={k} x={12} y={map.y.get(k)!} w={190} title={clientName.get(k.slice(2)) ?? 'Sin cliente'} sub={ys.length} on={selected === k} dim={!!selected && !selRows.some(r => `c:${r.ownerId}` === k)} onClick={() => setSelected(selected === k ? null : k)} />)}
              {shown.map(r => {
                const k = `r:${r.id}`, on = selected === k;
                return (
                  <g key={k} transform={`translate(260,${map.y.get(k)})`} opacity={touches(r) ? 1 : 0.25} style={{ cursor: 'pointer' }} role="button" aria-label={r.address}
                    onClick={ev => { ev.stopPropagation(); setSelected(on ? null : k); }}>
                    <title>{`${r.address} · ${SOURCE[r.source].label}${r.stale ? ' · ya no se ve' : ''}`}</title>
                    <rect width={320} height={26} rx={6} fill={on ? '#0f172a' : '#fff'} stroke={r.stale ? '#cbd5e1' : SOURCE[r.source].color} strokeDasharray={r.stale ? '3 3' : undefined} />
                    <circle cx={12} cy={13} r={4} fill={r.stale ? '#cbd5e1' : SOURCE[r.source].color} />
                    <text x={24} y={17} fontSize={11.5} fill={on ? '#fff' : r.stale ? '#94a3b8' : '#0f172a'}>{cut(r.address, 44)}</text>
                    {r.restricted && <Lock x={300} y={7} width={12} height={12} stroke={on ? '#fff' : '#64748b'} />}
                  </g>
                );
              })}
              {[...map.servers].map(([k, ys]) => {
                const s = svcs.find(x => `s:${x.id}` === k)!;
                return <Box key={k} x={640} y={map.y.get(k)!} w={205} title={svcName(s)} sub={ys.length} on={selected === k} dim={!!selected && !selRows.some(r => `s:${r.service_id}` === k)} onClick={() => setSelected(selected === k ? null : k)} />;
              })}
            </svg>
          </div>

          <aside className="bg-white border border-slate-200 rounded-xl p-4 text-sm space-y-3 h-fit">
            {!selected ? (
              <>
                <p className="font-semibold text-slate-800">Tocá un cliente, una dirección o un servidor</p>
                <ul className="text-xs text-slate-600 space-y-1.5">
                  {(Object.keys(SOURCE) as Source[]).filter(k => rows.some(r => r.source === k)).map(k => (
                    <li key={k} className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full" style={{ background: SOURCE[k].color }} />{SOURCE[k].label}</li>
                  ))}
                  <li>Línea punteada: no se llega desde Internet.</li>
                  <li>Borde gris punteado: el servidor dejó de informarla hace más de un día.</li>
                </ul>
              </>
            ) : (
              <>
                {selServer && (
                  <div className="space-y-1 pb-3 border-b border-slate-100">
                    <p className="text-xs text-slate-500">Servidor · {clientName.get(selServer.client_id)}</p>
                    <p className="font-semibold text-slate-900">{svcName(selServer)}</p>
                    <ServerAccess s={selServer} copy={copy} copied={copied} />
                  </div>
                )}
                <ul className="space-y-3 max-h-[55vh] overflow-auto">
                  {selRows.map(r => (
                    <li key={r.id} className="space-y-1">
                      <Address r={r} />
                      <p className="text-xs text-slate-500">{SOURCE[r.source].label} · {access(r)}</p>
                      {r.target && <p className="text-xs text-slate-500 break-all">Va a <span className="font-mono">{r.target}</span></p>}
                      {!selServer && <p className="text-xs text-slate-500">En {svcName(r.host)}</p>}
                      {r.note && <p className="text-xs text-slate-700">{r.note}</p>}
                      {!r.inCatalog && r.is_public && <p className="text-xs text-amber-700">Sin cargar en el catálogo</p>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </aside>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-sm min-w-[980px]">
            <thead><tr className="border-b border-slate-100 bg-slate-50 text-left text-xs text-slate-500">
              {['De quién es', 'Dirección', 'Cómo se entra', 'Dónde está', 'Va a', 'Nota', ''].map((h, i) => <th key={i} className="px-3 py-2 font-semibold">{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map(r => (
                <tr key={r.id} className={`align-top ${r.stale ? 'opacity-60' : ''}`}>
                  <td className="px-3 py-2">
                    {r.source === 'manual' ? clientName.get(r.ownerId) : (
                      <select value={r.client_id ?? ''} aria-label={`Dueño de ${r.address}`} onChange={e => save(r, { client_id: e.target.value || null })} className="border border-transparent hover:border-slate-200 rounded px-1 py-0.5 text-sm bg-transparent max-w-[170px]">
                        <option value="">{clientName.get(r.client_id ? r.host.client_id : r.ownerId) ?? '—'} · auto</option>
                        {clients.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
                      </select>
                    )}
                  </td>
                  <td className="px-3 py-2"><Address r={r} />{!r.inCatalog && r.is_public && <p className="text-xs text-amber-700">Sin cargar en el catálogo</p>}</td>
                  <td className="px-3 py-2 text-xs text-slate-600"><span style={{ color: SOURCE[r.source].color }}>{SOURCE[r.source].label}</span><br />{access(r)}</td>
                  <td className="px-3 py-2 text-slate-700">{svcName(r.host)}</td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-500 break-all">{r.target ?? '—'}</td>
                  <td className="px-3 py-2">
                    {r.source !== 'manual' && <input defaultValue={r.note ?? ''} placeholder="Agregar nota" aria-label={`Nota de ${r.address}`}
                      onBlur={e => { const v = e.target.value.trim() || null; if (v !== r.note) save(r, { note: v }); }}
                      className="w-full min-w-[120px] text-xs border border-transparent hover:border-slate-200 focus:border-sky-400 rounded px-1 py-0.5 bg-transparent" />}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap text-xs text-slate-400">
                    {r.stale && <>visto {r.last_seen ? new Date(r.last_seen).toLocaleDateString('es-UY', { timeZone: 'America/Montevideo' }) : 'nunca'} <button onClick={() => remove(r)} title="Quitar de la lista" className="align-middle text-slate-400 hover:text-red-600"><Trash2 className="w-3.5 h-3.5" /></button></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function Box({ x, y, w, title, sub, on, dim, onClick }: { x: number; y: number; w: number; title: string; sub: number; on: boolean; dim: boolean; onClick: () => void }) {
  return (
    <g transform={`translate(${x},${y})`} opacity={dim ? 0.3 : 1} style={{ cursor: 'pointer' }} role="button" aria-label={title} onClick={e => { e.stopPropagation(); onClick(); }}>
      <title>{title}</title>
      <rect width={w} height={30} rx={8} fill={on ? '#0f172a' : '#f8fafc'} stroke={on ? '#0f172a' : '#cbd5e1'} />
      <text x={10} y={19} fontSize={12} fontWeight={600} fill={on ? '#fff' : '#0f172a'}>{cut(title, 25)}</text>
      <text x={w - 10} y={19} fontSize={11} textAnchor="end" fill={on ? '#cbd5e1' : '#64748b'}>{sub}</text>
    </g>
  );
}

function ServerAccess({ s, copy, copied }: { s: Svc; copy: (t: string) => void; copied: string }) {
  const spec = (k: string) => (s.specifications?.[k] ? String(s.specifications[k]) : '');
  const ips = [['Internet', s.ip_public], ['Red local', s.ip_internal !== s.ip_public ? s.ip_internal : null], ['Tailscale', spec('tailscale_ip')]].filter(([, v]) => v) as [string, string][];
  return (
    <div className="text-xs text-slate-600 space-y-1">
      {s.provider && <p>{s.provider}</p>}
      {ips.map(([l, v]) => (
        <button key={l} onClick={() => copy(v)} title="Copiar" className="flex items-center gap-1 hover:text-sky-700">
          {l}: <span className="font-mono">{v}</span>{copied === v && <Check className="w-3 h-3 text-emerald-500" />}
        </button>
      ))}
      {spec('anydesk_id') && <AnyDeskButton id={spec('anydesk_id')} />}
    </div>
  );
}
