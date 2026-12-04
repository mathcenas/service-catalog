import { ShieldBan } from 'lucide-react';

// "Filtros de navegación" en el portal del cliente: lo que el router bloquea a pedido del cliente
// (mk-network-report 1.4.0+, payload.blocks) y cuánto frenó. Agrupado por equipo, sin términos técnicos.
//
// El router manda el contador acumulado de paquetes de cada regla. Lo frenado en un período es la suma
// de las diferencias entre reportes; si el contador baja (el router se reinició) se cuenta desde 0.

type Block = {
  comment?: string; src?: string; src_list?: string; src_mac?: string; device_name?: string;
  dst_list?: string; tls_host?: string; packets?: number | string; disabled?: boolean | string;
  sites?: { address?: string; comment?: string }[];   // entradas fijas de la address list de destino (1.4.2+)
};
export type Beat = { service_id: string; received_at: string; payload: unknown };

const num = (v: unknown) => Number(String(v ?? '0').replace(/[^\d]/g, '')) || 0;
const off = (v: unknown) => v === true || v === 'true';
const ruleKey = (b: Block) => [b.comment, b.src, b.src_list, b.src_mac, b.dst_list, b.tls_host].map(x => x ?? '').join('|');

// "Bloquear Spotify, YouTube y WhatsApp a .176" → "Spotify, YouTube y WhatsApp"
// "Bloquear DoH a .176" → "DNS cifrado (para que no se salte el filtro)"; "Cortar QUIC…" → se omite (es técnico)
function what(comment: string): string | null {
  if (/^cortar\b/i.test(comment) || /\bquic\b/i.test(comment)) return null;
  if (/\bdoh\b|dns.*(https|cifrad)/i.test(comment)) return 'DNS cifrado (para que el filtro no se pueda saltear)';
  return comment.replace(/^bloque(ar|o)\s+/i, '').replace(/\s+(a|al|para)\s+(\.|\d|[\w-]+$).*$/i, '').trim() || comment;
}

/** Diferencia acumulada del contador entre reportes desde `since` (ms) */
function frenado(series: { t: number; p: number }[], since: number) {
  let total = 0;
  for (let i = 1; i < series.length; i++) {
    if (series[i].t < since) continue;
    const d = series[i].p - series[i - 1].p;
    total += d >= 0 ? d : series[i].p;   // contador reiniciado
  }
  return total;
}

export type BlockRow = { device: string; items: string[]; sites: string[]; today: number; week: number; days: { day: string; n: number }[] };

// "youtube.com" / "*.spotify.com" / comentario de la entrada si tiene ("WhatsApp Web")
const siteName = (x: { address?: string; comment?: string }) => (x.comment?.trim() || String(x.address ?? '').replace(/^\*\./, '')).trim();

// Por día (hora de Uruguay): cuánto se frenó, de los reportes de ese día
function perDay(series: { t: number; p: number }[], days: string[]) {
  const out = new Map(days.map(d => [d, 0]));
  for (let i = 1; i < series.length; i++) {
    const d = new Date(series[i].t).toLocaleDateString('en-CA', { timeZone: 'America/Montevideo' });
    if (!out.has(d)) continue;
    const diff = series[i].p - series[i - 1].p;
    out.set(d, out.get(d)! + (diff >= 0 ? diff : series[i].p));
  }
  return out;
}

/** Bloqueos activos por equipo, con lo frenado hoy, en 7 días y por día (últimos 7) */
export function summarizeBlocks(net: Beat[]): BlockRow[] {
  // Del más viejo al más nuevo, solo reportes que traen bloqueos
  const beats = net.filter(h => Array.isArray((h.payload as { blocks?: unknown } | null)?.blocks))
    .sort((a, b) => a.received_at.localeCompare(b.received_at));
  if (!beats.length) return [];
  const latestByRouter = new Map<string, Beat>();
  for (const h of beats) latestByRouter.set(h.service_id, h);

  const now = Date.now();
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, i) => new Date(now - (6 - i) * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Montevideo' }));
  const byDevice = new Map<string, BlockRow & { perDay: Map<string, number> }>();

  for (const [routerId, last] of latestByRouter) {
    const blocks = ((last.payload as { blocks: Block[] }).blocks ?? []).filter(b => !off(b.disabled));
    const history = beats.filter(h => h.service_id === routerId);
    for (const b of blocks) {
      const ip = b.src ?? '';
      const device = b.device_name || (ip ? `Equipo ${ip}` : b.src_list ? `Equipos de la lista "${b.src_list}"` : b.src_mac ? `Equipo ${b.src_mac}` : 'Toda la red');
      const key = `${device}|${ip}`;
      const series = history.map(h => {
        const r = ((h.payload as { blocks: Block[] }).blocks ?? []).find(x => ruleKey(x) === ruleKey(b));
        return r ? { t: new Date(h.received_at).getTime(), p: num(r.packets) } : null;
      }).filter((x): x is { t: number; p: number } => x !== null);
      const row = byDevice.get(key) ?? { device: ip && b.device_name ? `${b.device_name} (${ip})` : device, items: [], sites: [], today: 0, week: 0, days: [], perDay: new Map(days.map(d => [d, 0])) };
      const w = what(b.comment ?? '');
      if (w && !row.items.includes(w)) row.items.push(w);
      // Sitios: los de la address list (sin las IP sueltas, que no le dicen nada al cliente) y el tls-host
      const found = [...(b.sites ?? []).filter(x => x.comment || !/^[\d./:]+$/.test(String(x.address ?? ''))).map(siteName),
        ...(b.tls_host ? [siteName({ address: b.tls_host })] : [])];
      for (const n of found) if (n && !row.sites.includes(n)) row.sites.push(n);
      row.today += frenado(series, dayStart.getTime());
      row.week += frenado(series, now - 7 * 86_400_000);
      for (const [d, n] of perDay(series, days)) row.perDay.set(d, (row.perDay.get(d) ?? 0) + n);
      byDevice.set(key, row);
    }
  }
  return [...byDevice.values()].filter(r => r.items.length)
    .map(({ perDay: pd, ...r }) => ({ ...r, days: days.map(d => ({ day: d, n: pd.get(d) ?? 0 })) }));
}

export function BrowsingBlocks({ net }: { net: Beat[] }) {
  const rows = summarizeBlocks(net);
  if (!rows.length) return null;
  const fmt = (n: number) => n.toLocaleString('es-UY');

  return (
    <section>
      <div className="flex items-center gap-2 mb-3">
        <ShieldBan className="w-4 h-4 text-slate-400" />
        <h2 className="text-sm font-semibold text-white">Filtros de navegación</h2>
      </div>
      <div className="bg-[#1E293B] rounded-xl border border-white/5 divide-y divide-white/5">
        {rows.map(r => (
          <div key={r.device} className="px-4 py-3 flex flex-wrap items-start gap-x-4 gap-y-1">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-white">{r.device}</p>
              <p className="text-xs text-slate-400">Bloqueado: {r.items.join(' · ')}</p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-xs text-slate-300 tabular-nums">{fmt(r.today)} conexiones frenadas hoy</p>
              <p className="text-[11px] text-slate-500 tabular-nums">{fmt(r.week)} en los últimos 7 días</p>
            </div>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-slate-500">Cada intento de abrir una de estas aplicaciones genera varias conexiones: el número muestra la actividad frenada, no la cantidad de veces que se intentó.</p>
    </section>
  );
}
