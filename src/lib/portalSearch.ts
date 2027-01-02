// Buscador del panel interno (Ctrl+K): arma una lista de textos con lo que ya hay cargado y busca en el navegador.
// Nada sale del portal. Los secretos no se indexan: de cada servicio se toman solo los campos de SERVICE_FIELDS y
// de "specifications" se saltean las claves que suenan a contraseña o token.
import type { Service, Client } from './supabase';

export type Kind = 'servicio' | 'nota' | 'roadmap' | 'ticket' | 'cliente' | 'contacto' | 'publicado' | 'equipo';
export type Doc = {
  id: string; kind: Kind; title: string; client: string; body: string;
  clientId?: string | null; serviceId?: string | null; closed?: boolean; at?: string | null; plan?: boolean;
};
export type Hit = Doc & { score: number };

export const KIND_LABEL: Record<Kind, string> = {
  servicio: 'Servicios', nota: 'Notas', roadmap: 'Roadmap', ticket: 'Tickets', cliente: 'Clientes',
  contacto: 'Contactos', publicado: 'Publicado', equipo: 'Equipos de red',
};
export const KIND_ORDER: Kind[] = ['servicio', 'nota', 'roadmap', 'ticket', 'cliente', 'contacto', 'publicado', 'equipo'];

export const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const STOP = new Set('a al como con cual cuales de del donde el en entro es esta este hay la las lo los me para por que se su tiene un una y'.split(' '));
/** Palabras a buscar: sin tildes ni palabras de relleno ("¿cómo entro al NAS de X?" → nas, x) */
export function tokens(q: string): string[] {
  const all = fold(q).split(/[^a-z0-9.:_@/-]+/).map(t => t.replace(/^[.:_@/-]+|[.:_@/-]+$/g, '')).filter(Boolean);
  const useful = all.filter(t => !STOP.has(t));
  return [...new Set(useful.length ? useful : all)];
}

const SERVICE_FIELDS: [keyof Service, string][] = [
  ['description', ''], ['business_description', ''], ['recovery_steps', 'Recuperación'], ['name', 'Nombre interno'],
  ['server_ip', 'IP del servidor'], ['ip_internal', 'IP interna'], ['ip_public', 'IP pública'], ['mac_address', 'MAC'],
  ['login_url', 'Acceso'], ['dns_record', 'DNS'], ['reverse_proxy_domain', 'Dominio'], ['provider', 'Proveedor'],
  ['location', 'Ubicación'], ['maintenance_window', 'Mantenimiento'],
];
const SECRET_KEY = /secret|pass|contrase|clave|token|api_?key|private/i;
function specLines(v: unknown, path = '', depth = 0): string[] {
  if (v == null || v === '' || depth > 5) return [];
  if (Array.isArray(v)) return v.flatMap(x => specLines(x, path, depth + 1));
  if (typeof v === 'object') return Object.entries(v as Record<string, unknown>)
    .flatMap(([k, x]) => (SECRET_KEY.test(k) ? [] : specLines(x, path ? `${path}.${k}` : k, depth + 1)));
  return [`${path}: ${String(v)}`];
}

/** Cómo entrar: Tailscale, AnyDesk y lo que el servidor publica (access) */
function accessLines(s: Service, published: string[]): string[] {
  const sp = (s.specifications ?? {}) as Record<string, unknown>;
  const lines = [sp.tailscale_ip && `Tailscale: ${sp.tailscale_ip}`, sp.anydesk_id && `AnyDesk: ${sp.anydesk_id}`, ...published].filter(Boolean) as string[];
  return lines.length ? ['Cómo entrar:', ...lines.map(l => `• ${l}`), ''] : [];
}

export function serviceDocs(services: Service[], clients: Client[], access: Map<string, string[]> = new Map()): Doc[] {
  const company = new Map(clients.map(c => [c.id, c.company_name]));
  return services.map(s => ({
    id: s.id, kind: 'servicio', title: s.business_name || s.name, client: company.get(s.client_id) ?? '',
    clientId: s.client_id, serviceId: s.id, closed: s.status === 'Cancelled',
    body: [
      ...accessLines(s, access.get(s.id) ?? []),
      ...SERVICE_FIELDS.filter(([k]) => s[k] && !(k === 'name' && s.name === s.business_name)).map(([k, l]) => (l ? `${l}: ${s[k]}` : String(s[k]))),
      ...specLines(s.specifications),
    ].join('\n'),
  }));
}
export function clientDocs(clients: Client[]): Doc[] {
  return clients.map(c => {
    const x = c as unknown as Record<string, unknown>;
    return { id: c.id, kind: 'cliente', title: c.company_name, client: '', clientId: c.id, closed: c.status !== 'Active',
      body: ['contact_name', 'email', 'phone', 'address', 'notes'].map(k => x[k]).filter(Boolean).join('\n') };
  });
}

/** Busca todas las palabras. Si no hay nada con todas, devuelve lo que más se acerca y `partial` en true. */
export function search(docs: Doc[], query: string): { hits: Hit[]; partial: boolean } {
  const ts = tokens(query);
  if (!ts.length) return { hits: [], partial: false };
  const word = (text: string, t: string) => new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`).test(text);
  const scored = docs.map(d => {
    const title = fold(d.title), client = fold(d.client), body = fold(d.body);
    let n = 0, score = 0;
    for (const t of ts) {
      const s = title.includes(t) ? (word(title, t) ? 10 : 6) : client.includes(t) ? 5 : body.includes(t) ? (word(body, t) ? 3 : 1) : 0;
      if (s) n++;
      score += s;
    }
    return { d, n, score: d.closed ? score * 0.5 : score };
  }).filter(x => x.n > 0);
  const best = scored.reduce((m, x) => Math.max(m, x.n), 0);
  return {
    hits: scored.filter(x => x.n === best).sort((a, b) => b.score - a.score || (b.d.at ?? '').localeCompare(a.d.at ?? '') || a.d.title.localeCompare(b.d.title))
      .map(({ d, score }) => ({ ...d, score })),
    partial: best > 0 && best < ts.length,
  };
}

/** Pedazo del texto donde aparece lo buscado */
export function snippet(body: string, query: string, len = 140): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  const f = fold(flat);
  // fold puede cambiar el largo en casos raros: alcanza para ubicar la zona
  const at = tokens(query).map(t => f.indexOf(t)).filter(i => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const from = Math.max(0, at - 40);
  return (from > 0 ? '…' : '') + flat.slice(from, from + len) + (flat.length > from + len ? '…' : '');
}
