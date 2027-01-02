// Infraestructura → Red y críticos (sin React, para poder probarla sola).
// Junta dos fuentes por IP: lo que el MikroTik vigila por netwatch (los equipos críticos: dice si responden)
// y los equipos de red que reconoce (net_devices: routers, switches, access points, teléfonos, NVR).

export type GearKind = 'router' | 'sw' | 'ap' | 'tel' | 'nvr' | 'nas' | 'srv' | 'fact' | 'printer' | 'net' | 'otros';
export type GearState = 'down' | 'up' | 'seen' | 'lost' | 'unknown';

export type Netwatch = { host: string; comment?: string; status?: string; since?: string; disabled?: boolean };
export type WatchReport = { serviceId: string; clientId: string; at: string; netwatch: Netwatch[] };
export type NetDevice = { id: string; clientId: string; site: string; name: string; type: string; ip: string | null; mac: string | null; model: string | null; lastSeen: string | null; serviceId: string | null };

export type Gear = {
  key: string; clientId: string; kind: GearKind; name: string; detail: string; ip: string; mac: string;
  /** Crítico: el router lo vigila y avisa si deja de responder */
  watched: boolean; state: GearState; since: string | null; seenAt: string | null;
};

export const KIND: Record<GearKind, { label: string; ps: string }> = {
  router:  { label: 'Router',            ps: 'Router' },
  sw:      { label: 'Switch',            ps: 'Switch' },
  ap:      { label: 'Access point',      ps: 'AP-WiFi' },
  tel:     { label: 'Telefonía',         ps: 'Telefonia' },
  nvr:     { label: 'Cámaras',           ps: 'NVR-Camaras' },
  nas:     { label: 'NAS y respaldo',    ps: 'NAS-Respaldo' },
  srv:     { label: 'Servidor',          ps: 'Servidor' },
  fact:    { label: 'Facturación',       ps: 'Facturacion' },
  printer: { label: 'Impresora',         ps: 'Impresora' },
  net:     { label: 'Salida a Internet', ps: 'Conectividad' },
  otros:   { label: 'Otro',              ps: 'Otros' },
};
const ORDER = Object.keys(KIND) as GearKind[];

const TAG: Record<string, GearKind> = { router: 'router', mk: 'router', tel: 'tel', ap: 'ap', sw: 'sw', switch: 'sw', nvr: 'nvr', cctv: 'nvr', nas: 'nas', srv: 'srv', server: 'srv',
  fact: 'fact', pos: 'fact', printer: 'printer', print: 'printer', net: 'net', gw: 'net' };
const BY_TYPE: Record<string, GearKind> = { router: 'router', mikrotik: 'router', firewall: 'router', switch_managed: 'sw', switch_unmanaged: 'sw',
  ap: 'ap', google_wifi: 'ap', phone: 'tel', nvr: 'nvr', server: 'srv' };

const tagOf = (comment: string): GearKind | null => TAG[comment.toLowerCase().match(/[[(]([a-z]+)[\])]/)?.[1] ?? ''] ?? null;

/** Tipo de un equipo vigilado: la etiqueta del comentario ([tel], [ap], [sw]…) o, si no hay, por palabras. */
export function classify(comment: string, host: string): GearKind {
  const tag = tagOf(comment);
  if (tag) return tag;
  const c = comment.toLowerCase();
  if (['8.8.8.8', '1.1.1.1', '8.8.4.4', '9.9.9.9'].includes(host) || /gateway|internet|\bwan\b|salida|uplink|antel|fibra/.test(c)) return 'net';
  if (/\btel|voip|\bsip\b|\bnec\b|c200|central|fanvil|grandstream|yealink|cisco\s*spa|\bata\b|phone/.test(c)) return 'tel';
  if (/\bap\b|unifi|wi-?fi|access\s*point|deco|omada|ubiquiti|aruba/.test(c)) return 'ap';
  if (/switch|\bsw-?\d|bdcom|\bl2\b|poe/.test(c)) return 'sw';
  if (/nvr|cctv|c[aá]mara|hikvision|dahua|\bdvr\b/.test(c)) return 'nvr';
  if (/\bnas|respaldo|backup|\bomv\b|synology|qnap|truenas/.test(c)) return 'nas';
  if (/factura|\bpos\b|\bcaja\b|punto\s*de\s*venta/.test(c)) return 'fact';
  if (/srv|server|servidor|\bhost\b|lenovo|\bvm\b|hyper-?v|proxmox/.test(c)) return 'srv';
  if (/impresora|printer|laserjet|officejet|deskjet|ecotank|epson|brother|kyocera|ricoh|lexmark|\bmfp\b/.test(c)) return 'printer';
  if (/\brouter\b|mikrotik|\bmk-?\d|\brb\d/.test(c)) return 'router';
  return 'otros';
}

const HOUR = 3_600_000;
/** Un router informa cada 1 a 8 h: pasado eso, lo que dijo ya no es "ahora" */
export const REPORT_FRESH_MS = 9 * HOUR;
/** Sin verse en la red más de un día */
export const LOST_AFTER_MS = 26 * HOUR;
const age = (iso: string | null, now: number) => (iso ? now - new Date(iso).getTime() : Infinity);
const isMac = (s: string) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s.trim());
const clean = (s: string) => s.replace(/[[(](router|mk|tel|ap|sw|switch|nvr|cctv|nas|srv|server|fact|pos|printer|print|net|gw)[\])]/gi, '').trim();

/** El último reporte de cada router (vienen ordenados del más nuevo al más viejo) */
export function latestReports(reports: WatchReport[]): WatchReport[] {
  const seen = new Set<string>();
  return reports.filter(r => !seen.has(r.serviceId) && seen.add(r.serviceId));
}

export function buildGear(reports: WatchReport[], devices: NetDevice[], serviceName: (id: string) => string | undefined, now = Date.now()): Gear[] {
  // Un mismo equipo lo pueden ver dos routers, o figurar dos veces: queda el visto más recientemente
  const known = new Map<string, NetDevice & { kind: GearKind }>();
  for (const d of [...devices].sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''))) {
    let kind = BY_TYPE[d.type];
    if (!kind) continue;
    if (kind === 'router' && /(^|[^a-z])(sw|switch)/i.test(d.name)) kind = 'sw';
    // Ya está en Servidores con su ficha: el router suele confundirlo con un access point
    if (d.serviceId && kind !== 'router') continue;
    const dup = [...known.values()].some(k => k.clientId === d.clientId &&
      ((d.ip && k.ip === d.ip) || (d.mac && k.mac === d.mac) || (kind === 'router' && !isMac(d.name) && k.name === d.name)));
    if (!dup) known.set(d.id, { ...d, kind });
  }
  const out: Gear[] = [];
  const used = new Set<string>();
  const watchedKeys = new Set<string>();
  for (const r of latestReports(reports)) {
    const fresh = age(r.at, now) < REPORT_FRESH_MS;
    for (const n of r.netwatch) {
      const key = `${r.clientId}|${n.host}`;
      if (n.disabled || !n.host || watchedKeys.has(key)) continue;
      const comment = n.comment ?? '';
      const mine = [...known.values()].filter(k => k.clientId === r.clientId && !used.has(k.id));
      // Un router tiene varias IP: si la vigilada no es la que informa, se reconoce por el nombre
      const label = clean(comment).toLowerCase();
      const dev = mine.find(k => k.ip === n.host) ?? (label ? mine.find(k => deviceName(k, serviceName).toLowerCase() === label) : undefined);
      const kind = tagOf(comment) ?? dev?.kind ?? classify(comment, n.host);
      if (kind === 'net') continue;   // Internet lo mira Telemetría: acá van equipos
      watchedKeys.add(key);
      if (dev) used.add(dev.id);
      out.push({
        key, clientId: r.clientId, kind, ip: n.host, mac: dev?.mac ?? '', watched: true,
        name: clean(comment) || deviceName(dev, serviceName) || n.host,
        detail: dev ? [dev.model?.replace(/[,\s]+$/, ''), dev.site].filter(Boolean).join(' · ') : '',
        state: !fresh ? 'unknown' : n.status === 'down' ? 'down' : n.status === 'up' ? 'up' : 'unknown',
        since: n.status === 'down' ? n.since || null : null, seenAt: r.at,
      });
    }
  }
  for (const d of known.values()) {
    if (used.has(d.id)) continue;
    out.push({
      key: d.id, clientId: d.clientId, kind: d.kind, ip: d.ip ?? '', mac: d.mac ?? '', watched: false,
      name: deviceName(d, serviceName) || KIND[d.kind].label, detail: [d.model?.replace(/[,\s]+$/, ''), d.site].filter(Boolean).join(' · '),
      state: age(d.lastSeen, now) < LOST_AFTER_MS ? 'seen' : 'lost', since: null, seenAt: d.lastSeen,
    });
  }
  const rank: Record<GearState, number> = { down: 0, unknown: 1, up: 1, seen: 1, lost: 2 };
  return out.sort((a, b) => rank[a.state] - rank[b.state] || Number(b.watched) - Number(a.watched) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, 'es'));
}

const deviceName = (d: NetDevice | undefined, serviceName: (id: string) => string | undefined) =>
  !d ? '' : (d.serviceId && serviceName(d.serviceId)) || (isMac(d.name) ? '' : d.name.trim());

/** Bloque de PowerShell que pinguea los equipos del cliente, agrupados por tipo. */
export function pingScript(title: string, gear: Gear[]): string {
  const lines = ORDER.map(k => [KIND[k].ps, gear.filter(g => g.kind === k && g.ip).map(g => `'${g.ip}'`)] as const)
    .filter(([, ips]) => ips.length).map(([ps, ips]) => `  '${ps}' = @(${ips.join(',')})`);
  if (!lines.length) return '';
  return [`# Ping agrupado - ${title}`, '# Correlo en una PC de la red interna del cliente.', '$grupos = [ordered]@{', ...lines, '}',
    'foreach ($g in $grupos.Keys) {', '  Write-Host "`n== $g ==" -ForegroundColor Cyan', '  foreach ($ip in $grupos[$g]) {',
    '    $ok = Test-Connection -ComputerName $ip -Count 1 -Quiet -ErrorAction SilentlyContinue',
    '    if ($ok) { Write-Host ("  [ OK ]  {0}" -f $ip) -ForegroundColor Green } else { Write-Host ("  [CAIDO] {0}" -f $ip) -ForegroundColor Red }',
    '  }', '}'].join('\n');
}
