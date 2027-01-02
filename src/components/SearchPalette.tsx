import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X, ExternalLink } from 'lucide-react';
import { supabase, Service, Client } from '../lib/supabase';
import { accessLabel, type Via } from '../lib/access';
import { search, snippet, serviceDocs, clientDocs, KIND_LABEL, KIND_ORDER, type Doc, type Hit, type Kind } from '../lib/portalSearch';

type Props = { services: Service[]; clients: Client[]; onClose: () => void; onOpen: (d: Doc) => void };
const PER_KIND = 6;
const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('es-UY', { timeZone: 'America/Montevideo', day: 'numeric', month: 'numeric', year: 'numeric' }) : '');
const OPEN_LABEL: Record<Kind, string> = {
  servicio: 'Abrir servicio', nota: 'Ir a Red', roadmap: 'Ir al Roadmap', ticket: 'Ir a los tickets', cliente: 'Ir al cliente',
  contacto: 'Ir al cliente', publicado: 'Ir a Red', equipo: 'Ir a Red',
};

/** Lo que no está ya cargado en el panel. Se pide cada vez que se abre el buscador: son pocos registros. */
async function loadExtra(services: Service[], clients: Client[]): Promise<{ docs: Doc[]; access: Map<string, string[]>; failed: string[] }> {
  const company = new Map(clients.map(c => [c.id, c.company_name]));
  const svc = new Map(services.map(s => [s.id, s]));
  const clientOf = (serviceId?: string | null) => svc.get(serviceId ?? '')?.client_id ?? null;
  const name = (id?: string | null) => company.get(id ?? '') ?? '';
  const failed: string[] = [];
  const get = async <T,>(what: string, q: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> => {
    const { data, error } = await q;
    if (error) failed.push(what);
    return (data ?? []) as T[];
  };
  const [road, notes, tickets, contacts, pubs, sites, devs] = await Promise.all([
    get<{ id: string; title: string; description: string | null; status: string; client_id: string | null; service_id: string | null; updated_at: string }>('Roadmap',
      supabase.from('roadmap_items').select('id, title, description, status, client_id, service_id, updated_at').limit(1000)),
    get<{ id: string; kind: string; label: string | null; body: string | null; site_service_id: string | null; updated_at: string }>('Notas',
      supabase.from('critical_notes').select('id, kind, label, body, site_service_id, updated_at').limit(1000)),
    get<{ id: string; title: string; detail: string | null; client_id: string | null; service_id: string | null; opened_at: string; resolved_at: string | null; resolve_note: string | null }>('Tickets',
      supabase.from('alert_tickets').select('id, title, detail, client_id, service_id, opened_at, resolved_at, resolve_note').order('opened_at', { ascending: false }).limit(1000)),
    get<{ id: string; name: string; email: string; role: string | null; client_id: string }>('Contactos',
      supabase.from('client_contacts').select('id, name, email, role, client_id').limit(1000)),
    get<{ id: string; address: string; target: string | null; note: string | null; service_id: string; client_id: string | null; source: string; is_public: boolean; restricted: boolean; via: Via | null }>('Publicado',
      supabase.from('published_services').select('id, address, target, note, service_id, client_id, source, is_public, restricted, via').order('address').limit(1000)),
    get<{ id: string; name: string; client_id: string }>('Sitios', supabase.from('sites').select('id, name, client_id').limit(1000)),
    get<{ id: string; name: string; ip_address: string | null; mac_address: string | null; model: string | null; site_id: string; last_seen: string | null }>('Equipos de red',
      supabase.from('net_devices').select('id, name, ip_address, mac_address, model, site_id, last_seen').order('last_seen', { ascending: false }).limit(1000)),
  ]);
  const site = new Map(sites.map(s => [s.id, s]));
  // "Cómo entrar" de cada servidor: lo que publica y por dónde (Cloudflare, Tailscale o directo)
  const access = new Map<string, string[]>();
  for (const p of pubs) access.set(p.service_id, [...(access.get(p.service_id) ?? []), `${p.address} — ${accessLabel(p)}`]);
  return { failed, access, docs: [
    ...road.map((r): Doc => { const c = r.client_id ?? clientOf(r.service_id); return { id: r.id, kind: 'roadmap', title: r.title, client: name(c), clientId: c, serviceId: r.service_id, closed: r.status === 'Released', at: r.updated_at, body: r.description ?? '' }; }),
    ...notes.map((n): Doc => { const c = clientOf(n.site_service_id); return { id: n.id, kind: 'nota', title: n.kind === 'plan' ? `Plan: ${n.label ?? ''}` : n.label || 'Nota', plan: n.kind === 'plan', client: name(c), clientId: c, serviceId: n.site_service_id, at: n.updated_at, body: n.body ?? '' }; }),
    ...tickets.map((t): Doc => { const c = t.client_id ?? clientOf(t.service_id); return { id: t.id, kind: 'ticket', title: t.title, client: name(c), clientId: c, serviceId: t.service_id, closed: !!t.resolved_at, at: t.opened_at, body: [t.detail, t.resolve_note].filter(Boolean).join('\n') }; }),
    ...contacts.map((c): Doc => ({ id: c.id, kind: 'contacto', title: c.name, client: name(c.client_id), clientId: c.client_id, body: [c.email, c.role].filter(Boolean).join('\n') })),
    ...pubs.map((p): Doc => { const c = p.client_id ?? clientOf(p.service_id); const s = svc.get(p.service_id); return { id: p.id, kind: 'publicado', title: p.address, client: name(c), clientId: c, serviceId: p.service_id, body: [accessLabel(p), p.target && `Va a: ${p.target}`, s && `Servidor: ${s.business_name || s.name}`, p.note].filter(Boolean).join('\n') }; }),
    ...devs.map((d): Doc => { const s = site.get(d.site_id); return { id: d.id, kind: 'equipo', title: d.name, client: name(s?.client_id), clientId: s?.client_id, at: d.last_seen, body: [d.ip_address && `IP: ${d.ip_address}`, d.mac_address && `MAC: ${d.mac_address}`, d.model && `Modelo: ${d.model}`, s && `Sitio: ${s.name}`, d.last_seen && `Visto: ${fmt(d.last_seen)}`].filter(Boolean).join('\n') }; }),
  ] };
}

export function SearchPalette({ services, clients, onClose, onOpen }: Props) {
  const [q, setQ] = useState('');
  const [extra, setExtra] = useState<Doc[] | null>(null);
  const [access, setAccess] = useState<Map<string, string[]>>(new Map());
  const [failed, setFailed] = useState<string[]>([]);
  const [sel, setSel] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [allOf, setAllOf] = useState<Kind | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    let alive = true;
    loadExtra(services, clients).then(r => { if (alive) { setExtra(r.docs); setAccess(r.access); setFailed(r.failed); } })
      .catch(() => { if (alive) { setExtra([]); setFailed(['lo demás']); } });
    return () => { alive = false; };
    // Se carga una vez por apertura: un refresco de fondo del panel no vuelve a pedir todo
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const docs = useMemo(() => [...serviceDocs(services, clients, access), ...clientDocs(clients), ...(extra ?? [])], [services, clients, extra, access]);
  const { hits, partial } = useMemo(() => search(docs, q), [docs, q]);
  const groups = useMemo(() => KIND_ORDER.map(k => {
    const all = hits.filter(h => h.kind === k);
    return { kind: k, total: all.length, top: all[0]?.score ?? 0, items: allOf === k ? all : all.slice(0, PER_KIND) };
  }).filter(g => g.total).sort((a, b) => b.top - a.top), [hits, allOf]);
  const flat = groups.flatMap(g => g.items);
  useEffect(() => { setSel(0); setOpenId(null); setAllOf(null); }, [q]);

  const key = (h: Hit) => `${h.kind}:${h.id}`;
  const toggle = (h: Hit) => setOpenId(id => (id === key(h) ? null : key(h)));
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(s + 1, flat.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
    else if (e.key === 'Enter' && e.target === input.current && flat[sel]) { e.preventDefault(); if (openId === key(flat[sel])) onOpen(flat[sel]); else toggle(flat[sel]); }
  };
  useEffect(() => { document.getElementById(`hit-${sel}`)?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  let i = -1;
  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center p-3 sm:pt-[10vh]" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={onKey}>
      <div role="dialog" aria-modal="true" aria-label="Buscar en el portal" className="w-full max-w-2xl bg-white rounded-xl shadow-xl flex flex-col max-h-[85vh] sm:max-h-[75vh]">
        <div className="flex items-center gap-2 px-4 border-b border-gray-200">
          <Search className="w-4 h-4 text-gray-400 shrink-0" />
          <input ref={input} value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar: NAS, una IP, un dominio, un cliente…" aria-label="Buscar"
            className="flex-1 min-w-0 py-3 text-base outline-none" />
          <button onClick={onClose} aria-label="Cerrar" className="p-1 text-gray-400 hover:text-gray-700"><X className="w-4 h-4" /></button>
        </div>
        <div className="overflow-y-auto p-2">
          {failed.length > 0 && <p className="px-2 py-1 text-xs text-red-700">No se pudo buscar en: {failed.join(', ')}.</p>}
          {!q.trim() ? (
            <p className="px-2 py-6 text-center text-sm text-gray-500">Busca en servicios, notas, Roadmap, tickets, contactos, dominios y equipos de red.<br />Las contraseñas no están acá: siguen en Bitwarden.</p>
          ) : !flat.length ? (
            <p className="px-2 py-6 text-center text-sm text-gray-500">{extra ? 'No hay nada con eso.' : 'Buscando…'}</p>
          ) : (
            <>
              {partial && <p className="px-2 py-1 text-xs text-amber-700">Nada tiene todas las palabras. Esto es lo que más se acerca:</p>}
              {groups.map(g => (
                <div key={g.kind} className="mb-2">
                  <div className="px-2 py-1 text-xs font-medium text-gray-500">{KIND_LABEL[g.kind]} ({g.total})</div>
                  {g.items.map(h => {
                    i++; const n = i; const isOpen = openId === key(h);
                    return (
                      <div key={key(h)} id={`hit-${n}`} className={`rounded-lg ${n === sel ? 'bg-blue-50' : ''}`}>
                        <button onClick={() => { setSel(n); toggle(h); }} aria-expanded={isOpen} className="w-full text-left px-2 py-1.5">
                          <span className="flex items-baseline gap-2 min-w-0">
                            <span className={`text-sm truncate ${h.closed ? 'text-gray-500' : 'text-gray-900 font-medium'}`}>{h.title}</span>
                            <span className="text-xs text-gray-500 shrink-0">{[h.client, h.closed ? (h.kind === 'cliente' ? 'inactivo' : h.kind === 'servicio' ? 'cancelado' : 'cerrado') : ''].filter(Boolean).join(' · ')}</span>
                          </span>
                          {!isOpen && h.body && <span className="block text-xs text-gray-500 truncate">{snippet(h.body, q)}</span>}
                        </button>
                        {isOpen && (
                          <div className="px-2 pb-2">
                            <p className="text-sm text-gray-700 whitespace-pre-wrap break-words select-text">{h.body || 'Sin más datos cargados.'}</p>
                            <div className="flex items-center gap-3 mt-2">
                              <button onClick={() => onOpen(h)} className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900"><ExternalLink className="w-3.5 h-3.5" /> {h.plan ? 'Abrir el plan' : OPEN_LABEL[h.kind]}</button>
                              {h.at && <span className="text-xs text-gray-400">{fmt(h.at)}</span>}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {g.total > g.items.length && <button onClick={() => setAllOf(g.kind)} className="px-2 py-1 text-xs text-blue-700 hover:text-blue-900">Ver los {g.total}</button>}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
