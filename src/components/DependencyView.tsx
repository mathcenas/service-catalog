import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';

// Red → Dependencias: qué depende de qué en cada cliente, y qué se cae si algo falla.
// Se arma solo con lo que ya reportan los scripts:
//   - router (mk-network) ← equipos con la misma IP pública (system-health): salen a Internet por ese router
//   - host ← VM (ficha del servicio: specifications.vm_host_id)
//   - servidor ← app del catálogo que corre en un contenedor (service_map_nodes.service_id)
//   - servicio ┄→ destino de respaldo (service_backups: "… → Destino"); si el destino falla, se pierde el respaldo
// Al elegir un equipo se marcan los que dependen de él (directa o indirectamente).

type Svc = { id: string; name: string; business_name: string | null; client_id: string; site_id: string | null; critical: boolean | null; specifications: Record<string, unknown> | null };
type Kind = 'router' | 'server' | 'vm' | 'app' | 'vpn' | 'dest';
type DNode = { id: string; label: string; kind: Kind; sub: string; level: number; critical: boolean; fresh: boolean | null; y: number };
type DEdge = { from: string; to: string; backup: boolean };   // from depende de to

const KIND_LABEL: Record<Kind, string> = { router: 'Router · Internet', server: 'Servidor / host', vm: 'Máquina virtual', app: 'App', vpn: 'VPN', dest: 'Destino de respaldo' };
const COL_W = 236, NODE_W = 196, NODE_H = 46, ROW_H = 58, PAD = 16;
const FRESH_MS = 3 * 3_600_000;

const ipOf = (v: unknown) => (typeof v === 'string' ? v.split('/')[0].trim() : '');

export function DependencyView() {
  const [clients, setClients] = useState<{ id: string; company_name: string }[]>([]);
  const [clientId, setClientId] = useState('');
  const [svcs, setSvcs] = useState<Svc[]>([]);
  const [beats, setBeats] = useState<Map<string, { src: string; at: string; p: Record<string, any> }[]>>(new Map());
  const [mapNodes, setMapNodes] = useState<{ host_service_id: string; service_id: string }[]>([]);
  const [jobs, setJobs] = useState<{ service_id: string; job_name: string }[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
      const [{ data: cl }, { data: sv }, { data: hb }, { data: mn }, { data: bk }] = await Promise.all([
        supabase.from('clients').select('id, company_name').order('company_name'),
        supabase.from('services').select('id, name, business_name, client_id, site_id, critical, specifications').eq('status', 'Active'),
        supabase.from('service_heartbeats').select('service_id, source, received_at, payload')
          .in('source', ['system-health', 'mk-network']).gte('received_at', since).order('received_at', { ascending: false }).limit(1000),
        supabase.from('service_map_nodes').select('host_service_id, service_id').not('service_id', 'is', null),
        supabase.from('service_backups').select('service_id, job_name').gte('backed_up_at', new Date(Date.now() - 14 * 86_400_000).toISOString()).limit(1000),
      ]);
      const m = new Map<string, { src: string; at: string; p: Record<string, any> }[]>();
      for (const h of (hb ?? []) as { service_id: string; source: string; received_at: string; payload: Record<string, any> | null }[]) {
        const list = m.get(h.service_id) ?? [];
        if (!list.some(x => x.src === h.source)) list.push({ src: h.source, at: h.received_at, p: h.payload ?? {} });
        m.set(h.service_id, list);
      }
      const svList = (sv ?? []) as Svc[];
      setSvcs(svList); setBeats(m);
      setMapNodes((mn ?? []) as { host_service_id: string; service_id: string }[]);
      setJobs((bk ?? []) as { service_id: string; job_name: string }[]);
      const withSvc = new Set(svList.map(s => s.client_id));
      const cls = ((cl ?? []) as { id: string; company_name: string }[]).filter(c => withSvc.has(c.id));
      setClients(cls);
      // Por defecto, el cliente con más equipos que reportan
      const score = (cid: string) => svList.filter(s => s.client_id === cid && m.has(s.id)).length;
      setClientId(c => c || [...cls].sort((a, b) => score(b.id) - score(a.id))[0]?.id || '');
      setLoading(false);
    })();
  }, []);

  const graph = useMemo(() => {
    const mine = svcs.filter(s => s.client_id === clientId);
    const ids = new Set(mine.map(s => s.id));
    const nodes = new Map<string, DNode>();
    const edges: DEdge[] = [];
    const last = (id: string, src: string) => beats.get(id)?.find(b => b.src === src);
    const label = (s: Svc) => s.business_name || s.name;

    // Routers y su IP pública
    const routerByIp = new Map<string, string>();
    for (const s of mine) {
      const mk = last(s.id, 'mk-network');
      if (!mk) continue;
      const pub = ipOf(mk.p.public_ip) || ipOf(mk.p.wans?.[0]?.address);
      if (pub) routerByIp.set(pub, s.id);
      nodes.set(s.id, { id: s.id, label: label(s), kind: 'router', sub: [mk.p.board, pub].filter(Boolean).join(' · '), level: 0, critical: !!s.critical, fresh: Date.now() - new Date(mk.at).getTime() < FRESH_MS, y: 0 });
    }
    const add = (s: Svc, kind: Kind, sub: string) => {
      const sh = last(s.id, 'system-health');
      if (!nodes.has(s.id)) nodes.set(s.id, { id: s.id, label: label(s), kind, sub, level: 1, critical: !!s.critical, fresh: sh ? Date.now() - new Date(sh.at).getTime() < FRESH_MS : null, y: 0 });
    };
    const hostOf = (s: Svc) => { const h = String(s.specifications?.vm_host_id ?? ''); return h && ids.has(h) ? h : ''; };

    for (const s of mine) {
      if (nodes.get(s.id)?.kind === 'router') continue;
      const sh = last(s.id, 'system-health');
      const host = hostOf(s);
      const isVpn = !!(s.specifications as any)?.vpn;
      const os = String((s.specifications as any)?.os ?? sh?.p.os_caption ?? '');
      if (host) { add(s, 'vm', os || 'VM'); edges.push({ from: s.id, to: host, backup: false }); continue; }
      if (isVpn) {
        add(s, 'vpn', String((s.specifications as any).vpn?.protocol ?? 'VPN'));
        for (const r of mine.filter(r => r.site_id && r.site_id === s.site_id && nodes.get(r.id)?.kind === 'router')) edges.push({ from: s.id, to: r.id, backup: false });
        continue;
      }
      if (sh) {
        add(s, 'server', os || 'equipo');
        const r = routerByIp.get(ipOf(sh.p.public_ip));
        if (r) edges.push({ from: s.id, to: r, backup: false });
      }
    }
    // Apps del catálogo que corren como contenedor en un servidor
    for (const mn of mapNodes) {
      if (!ids.has(mn.service_id) || !ids.has(mn.host_service_id) || mn.service_id === mn.host_service_id) continue;
      const s = mine.find(x => x.id === mn.service_id)!;
      if (nodes.get(s.id)?.kind === 'router') continue;
      if (!nodes.has(s.id)) add(s, 'app', 'contenedor');
      if (!edges.some(e => e.from === s.id && e.to === mn.host_service_id)) edges.push({ from: s.id, to: mn.host_service_id, backup: false });
      if (!nodes.has(mn.host_service_id)) add(mine.find(x => x.id === mn.host_service_id)!, 'server', 'servidor');
    }
    // Destinos de respaldo ("Diaria · NASFiles → Respaldo-B" → Respaldo-B)
    for (const j of jobs) {
      if (!nodes.has(j.service_id)) continue;
      const m = j.job_name.match(/→\s*([^→]+?)\s*$/);
      if (!m) continue;
      const did = `dest:${m[1].toLowerCase()}`;
      if (!nodes.has(did)) nodes.set(did, { id: did, label: m[1], kind: 'dest', sub: 'destino de respaldo', level: 0, critical: false, fresh: null, y: 0 });
      if (!edges.some(e => e.from === j.service_id && e.to === did)) edges.push({ from: j.service_id, to: did, backup: true });
    }

    // Niveles: router 0; cada uno, uno más que aquello de lo que depende; destinos en la última columna
    const deps = (id: string) => edges.filter(e => e.from === id && !e.backup).map(e => e.to);
    const levelOf = (id: string, seen = new Set<string>()): number => {
      const n = nodes.get(id)!;
      if (n.kind === 'router') return 0;
      if (seen.has(id)) return 1;
      seen.add(id);
      const ps = deps(id).filter(p => nodes.has(p));
      return ps.length ? 1 + Math.max(...ps.map(p => levelOf(p, seen))) : 1;
    };
    for (const n of nodes.values()) if (n.kind !== 'dest') n.level = levelOf(n.id);
    const maxLevel = Math.max(1, ...[...nodes.values()].filter(n => n.kind !== 'dest').map(n => n.level));
    for (const n of nodes.values()) if (n.kind === 'dest') n.level = maxLevel + 1;

    // Filas: cada columna en el orden de sus padres, para que las líneas no se crucen tanto
    const cols: DNode[][] = [];
    for (const n of nodes.values()) (cols[n.level] ??= []).push(n);
    for (let l = 0; l < cols.length; l++) {
      const col = cols[l] ?? [];
      const parentY = (n: DNode) => {
        const ps = edges.filter(e => e.from === n.id && !e.backup).map(e => nodes.get(e.to)?.y ?? 0);
        const cs = n.kind === 'dest' ? edges.filter(e => e.to === n.id).map(e => nodes.get(e.from)?.y ?? 0) : [];
        const all = [...ps, ...cs];
        return all.length ? all.reduce((a, b) => a + b, 0) / all.length : 1e6;
      };
      col.sort((a, b) => parentY(a) - parentY(b) || a.label.localeCompare(b.label));
      col.forEach((n, i) => { n.y = i; });
    }
    return { nodes, edges, cols };
  }, [svcs, beats, mapNodes, jobs, clientId]);

  // Impacto: todo lo que depende (directa o indirectamente) del elegido; y quién pierde el respaldo
  const impact = useMemo(() => {
    if (!selected) return { down: new Set<string>(), noBackup: new Set<string>() };
    const down = new Set<string>([selected]);
    const queue = [selected];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const e of graph.edges) if (!e.backup && e.to === cur && !down.has(e.from)) { down.add(e.from); queue.push(e.from); }
    }
    const noBackup = new Set<string>();
    for (const e of graph.edges) if (e.backup && down.has(e.to)) noBackup.add(e.from);
    return { down, noBackup };
  }, [selected, graph]);

  const height = Math.max(...graph.cols.map(c => c?.length ?? 0), 1) * ROW_H + PAD * 2;
  const width = Math.max(graph.cols.length, 1) * COL_W + PAD;
  const pos = (n: DNode) => ({ x: PAD + n.level * COL_W, y: PAD + n.y * ROW_H });
  const sel = selected ? graph.nodes.get(selected) : null;
  const affected = [...impact.down].filter(id => id !== selected).map(id => graph.nodes.get(id)!).filter(Boolean);
  const lostBackup = [...impact.noBackup].filter(id => !impact.down.has(id)).map(id => graph.nodes.get(id)!).filter(Boolean);

  if (loading) return <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-sky-600" /></div>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <select value={clientId} onChange={e => { setClientId(e.target.value); setSelected(null); }}
          className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white">
          {clients.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
        </select>
        <span className="text-xs text-slate-500">Tocá un equipo para ver qué se cae si falla.</span>
      </div>

      {graph.nodes.size === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
          Este cliente todavía no tiene equipos que reporten (router con mk-network o servidores con system-health).
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-[1fr_300px]">
          <div className="bg-white border border-slate-200 rounded-xl overflow-auto">
            <svg width={width} height={height} className="block" onClick={() => setSelected(null)}>
              {graph.cols.map((_, l) => (
                <text key={l} x={PAD + l * COL_W} y={11} fontSize={10} fill="#94a3b8" fontWeight={600}>
                  {l === 0 ? 'INTERNET' : l === graph.cols.length - 1 && graph.cols[l]?.[0]?.kind === 'dest' ? 'RESPALDOS' : ''}
                </text>
              ))}
              {graph.edges.map((e, i) => {
                const a = graph.nodes.get(e.from), b = graph.nodes.get(e.to);
                if (!a || !b) return null;
                const pa = pos(a), pb = pos(b);
                // la línea va del que provee (izquierda) al que depende (derecha); el respaldo, del servicio a su destino
                const [l, r] = e.backup ? [pa, pb] : [pb, pa];
                const x1 = l.x + NODE_W, y1 = l.y + NODE_H / 2, x2 = r.x, y2 = r.y + NODE_H / 2;
                const hot = selected && (e.backup ? impact.down.has(e.to) && impact.noBackup.has(e.from) : impact.down.has(e.from) && impact.down.has(e.to));
                return <path key={i} d={`M${x1},${y1} C${x1 + 40},${y1} ${x2 - 40},${y2} ${x2},${y2}`} fill="none"
                  stroke={hot ? '#ef4444' : e.backup ? '#a5b4fc' : '#cbd5e1'} strokeWidth={hot ? 2.2 : 1.4} strokeDasharray={e.backup ? '5 4' : undefined} />;
              })}
              {[...graph.nodes.values()].map(n => {
                const p = pos(n);
                const isSel = n.id === selected, isDown = impact.down.has(n.id) && !isSel, isNoBk = impact.noBackup.has(n.id) && !impact.down.has(n.id);
                const dim = selected && !isSel && !isDown && !isNoBk;
                const fill = isSel ? '#0f172a' : isDown ? '#fee2e2' : isNoBk ? '#fef3c7' : n.kind === 'dest' ? '#eef2ff' : '#f8fafc';
                const stroke = isSel ? '#0f172a' : isDown ? '#ef4444' : isNoBk ? '#f59e0b' : n.critical ? '#0ea5e9' : '#cbd5e1';
                const fg = isSel ? '#fff' : '#0f172a';
                return (
                  <g key={n.id} transform={`translate(${p.x},${p.y})`} opacity={dim ? 0.35 : 1} style={{ cursor: 'pointer' }}
                    onClick={ev => { ev.stopPropagation(); setSelected(isSel ? null : n.id); }} role="button" aria-label={n.label}>
                    <rect width={NODE_W} height={NODE_H} rx={8} fill={fill} stroke={stroke} strokeWidth={isSel || isDown || n.critical ? 1.8 : 1} />
                    {n.fresh !== null && <circle cx={NODE_W - 10} cy={10} r={4} fill={n.fresh ? '#10b981' : '#94a3b8'}><title>{n.fresh ? 'reportando' : 'sin reporte hace más de 3 h'}</title></circle>}
                    <text x={10} y={19} fontSize={11.5} fontWeight={600} fill={fg}>{n.label.length > 26 ? n.label.slice(0, 25) + '…' : n.label}</text>
                    <text x={10} y={35} fontSize={10} fill={isSel ? '#cbd5e1' : '#64748b'}>{(KIND_LABEL[n.kind] + (n.sub ? ` · ${n.sub}` : '')).slice(0, 34)}</text>
                  </g>
                );
              })}
            </svg>
          </div>

          <aside className="bg-white border border-slate-200 rounded-xl p-4 text-sm space-y-3 h-fit">
            {!sel ? (
              <>
                <p className="font-semibold text-slate-800">Cómo leerlo</p>
                <ul className="text-xs text-slate-600 space-y-1.5 list-disc pl-4">
                  <li>De izquierda a derecha: cada equipo depende del que tiene a su izquierda (Internet → router → host → VM → app).</li>
                  <li>Línea punteada: a dónde se respalda.</li>
                  <li>Borde celeste: servicio marcado como crítico. Punto verde: reportó en las últimas 3 h.</li>
                </ul>
              </>
            ) : (
              <>
                <div>
                  <p className="text-xs text-slate-500">{KIND_LABEL[sel.kind]}</p>
                  <p className="font-semibold text-slate-900">{sel.label}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-red-600">Si falla, se cae ({affected.length})</p>
                  {affected.length ? (
                    <ul className="mt-1 space-y-0.5">{affected.map(n => <li key={n.id} className="text-slate-700">{n.label} <span className="text-xs text-slate-400">· {KIND_LABEL[n.kind]}</span></li>)}</ul>
                  ) : <p className="text-xs text-slate-500 mt-1">Nada más depende de este equipo.</p>}
                </div>
                {lostBackup.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-amber-600">Se quedan sin respaldo ({lostBackup.length})</p>
                    <ul className="mt-1 space-y-0.5">{lostBackup.map(n => <li key={n.id} className="text-slate-700">{n.label}</li>)}</ul>
                  </div>
                )}
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
