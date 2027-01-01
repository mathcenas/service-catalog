// Consumo de un router MikroTik por conexión a Internet y por túnel entre sedes (WireGuard / IPsec), a partir de los
// contadores acumulados que manda mk-network-report.rsc en cada reporte. No mide por usuario: los peers de WireGuard
// sin red detrás ni endpoint (celulares, notebooks) y las sesiones L2TP quedan afuera.
// WireGuard se manda desde siempre; Internet e IPsec, desde la versión 1.6.0.

type WgPeer = { name?: string; comment?: string; disabled?: boolean; endpoint?: string; allowed_address?: string; rx_bytes?: number; tx_bytes?: number };
type Ipsec = { name?: string; disabled?: boolean; rx_bytes?: number; tx_bytes?: number };
export type TrafficReport = {
  received_at: string;
  wans?: { interface?: string; rx_bytes?: number; tx_bytes?: number }[] | null;
  wireguard?: { name?: string; disabled?: boolean; peers?: WgPeer[] }[] | null;
  ipsec?: Ipsec[] | null;
};
export type TrafficKind = 'internet' | 'wireguard' | 'ipsec';
export type TrafficLink = {
  key: string; kind: TrafficKind; name: string;
  rx: number; tx: number;             // bytes en el período
  days: number;                       // días con datos
  peakMbps: number; peakAt: string | null;   // intervalo más cargado (promedio entre dos reportes, no pico de segundos)
};

type Counter = { key: string; kind: TrafficKind; name: string; rx: number; tx: number };
const clean = (s?: string) => String(s ?? '').replace(/\[monitor\]/ig, '').trim();
const MIN_PEAK_S = 600;   // un reporte corrido a mano segundos después de otro no cuenta como pico

function counters(r: TrafficReport): Map<string, Counter> {
  const out = new Map<string, Counter>();
  const add = (kind: TrafficKind, id: string, name: string, rx?: number, tx?: number) => {
    if (rx == null || tx == null || !Number.isFinite(Number(rx)) || !Number.isFinite(Number(tx))) return;
    const key = `${kind}:${id}`;
    if (!out.has(key)) out.set(key, { key, kind, name, rx: Number(rx), tx: Number(tx) });
  };
  for (const w of r.wans ?? []) add('internet', w.interface ?? '', w.interface ?? '', w.rx_bytes, w.tx_bytes);
  for (const i of r.wireguard ?? []) {
    if (i.disabled) continue;
    for (const p of i.peers ?? []) {
      const site = !!p.endpoint || String(p.allowed_address ?? '').split(/[;,]/).some(n => /\/\d+$/.test(n.trim()) && !n.trim().endsWith('/32'));
      if (p.disabled || !site) continue;
      add('wireguard', `${i.name}/${p.name}`, clean(p.comment) || p.name || '', p.rx_bytes, p.tx_bytes);
    }
  }
  for (const p of r.ipsec ?? []) if (!p.disabled) add('ipsec', p.name ?? '', p.name ?? '', p.rx_bytes, p.tx_bytes);
  return out;
}

export function routerTraffic(reports: TrafficReport[]): TrafficLink[] {
  const sorted = [...reports].sort((a, b) => a.received_at.localeCompare(b.received_at));
  const prev = new Map<string, Counter & { t: number }>();
  const acc = new Map<string, TrafficLink & { secs: number }>();
  for (const r of sorted) {
    const t = Date.parse(r.received_at);
    for (const c of counters(r).values()) {
      const p = prev.get(c.key);
      prev.set(c.key, { ...c, t });
      if (!p || t <= p.t) continue;
      // Si alguno de los dos bajó, el contador arrancó de 0 (reinicio o túnel renegociado): lo nuevo es lo que marca ahora
      const reset = c.rx < p.rx || c.tx < p.tx;
      const rx = reset ? c.rx : c.rx - p.rx;
      const tx = reset ? c.tx : c.tx - p.tx;
      const secs = (t - p.t) / 1000;
      const l = acc.get(c.key) ?? { key: c.key, kind: c.kind, name: c.name, rx: 0, tx: 0, days: 0, peakMbps: 0, peakAt: null, secs: 0 };
      l.name = c.name; l.rx += rx; l.tx += tx; l.secs += secs;
      const mbps = Math.max(rx, tx) * 8 / secs / 1e6;
      if (secs >= MIN_PEAK_S && mbps > l.peakMbps) { l.peakMbps = mbps; l.peakAt = r.received_at; }
      acc.set(c.key, l);
    }
  }
  const order: Record<TrafficKind, number> = { internet: 0, ipsec: 1, wireguard: 2 };
  return [...acc.values()].map(({ secs, ...l }) => ({ ...l, days: secs / 86400 }))
    .sort((a, b) => order[a.kind] - order[b.kind] || (b.rx + b.tx) - (a.rx + a.tx));
}

export const fmtBytes = (b: number) => {
  const n = (v: number, d: number) => v.toLocaleString('es-UY', { maximumFractionDigits: d });
  return b >= 1e12 ? `${n(b / 1e12, 2)} TB` : b >= 1e9 ? `${n(b / 1e9, 1)} GB` : b >= 1e6 ? `${n(b / 1e6, 0)} MB` : `${n(b / 1e3, 0)} KB`;
};
export const fmtMbps = (m: number) => m > 0 && m < 0.1 ? '< 0,1 Mbps' : `${m.toLocaleString('es-UY', { maximumFractionDigits: m < 10 ? 1 : 0 })} Mbps`;
