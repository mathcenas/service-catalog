import { useState, useEffect } from 'react';
import { Node, Edge } from '@xyflow/react';
import { TopologyCanvas, edgeStyleFor, type StoredEdgeStyle } from '../components/TopologyCanvas';
import { supabase, Client } from '../lib/supabase';
import type { DeviceNodeData, DeviceStatus } from '../components/nodes/DeviceNode';
import { guessDeviceKind, type DeviceKind } from '../components/nodes/deviceIcons';

type Site = { id: string; name: string; city?: string; keep_lan_hosts?: boolean };

type ServiceRow = {
  id: string;
  name: string;
  business_name?: string;
  server_ip?: string;
  status: string;
  operational_status?: string | null;
  telemetry_enabled?: boolean | null;
  uptime_status_url?: string | null;
  mac_address?: string | null;
  ip_internal?: string | null;
  ip_public?: string | null;
  site_id?: string;
  specifications?: Record<string, unknown> | null;
  service_types: { name: string } | null;
};

/** Peer de WireGuard tal como lo manda mk-network-report.rsc */
type WgPeer = {
  name?: string; comment?: string; disabled?: boolean; endpoint?: string; current_endpoint?: string;
  allowed_address?: string; public_key?: string; last_handshake_s?: number; watched?: boolean;
};
type NetReport = {
  /** Equipos de la LAN (script 1.2.0+): IP, MAC y puerto del router donde se los ve */
  hosts?: { ip?: string; mac?: string; port?: string }[];
  /** Velocidad de cada puerto físico (script 1.5.0+): rate/estado del link */
  ports?: { name?: string; status?: string; rate?: string; full_duplex?: string; gigabit_capable?: boolean }[];
  ddns_name?: string; public_ip?: string; lans?: { network?: string }[];
  wans?: { interface?: string; address?: string }[];
  wireguard?: { name?: string; peers?: WgPeer[] }[];
  ipsec_policies?: { dst_address?: string; peer?: string; disabled?: boolean; ph2_state?: string }[];
};

/** ¿La IPv4 está dentro de la red "a.b.c.d/nn"? */
function ipInNet(ip: string, net: string): boolean {
  const toInt = (v: string) => v.split('.').reduce((acc, o) => (acc << 8) + (Number(o) & 255), 0) >>> 0;
  const [base, bitsRaw] = net.split('/');
  const bits = Number(bitsRaw);
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || !base || !(bits >= 0 && bits <= 32)) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((toInt(ip) & mask) >>> 0) === ((toInt(base) & mask) >>> 0);
}

/** Id estable con forma de uuid (las posiciones se guardan en una columna uuid) */
function stableUuid(str: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57, h3 = 0x1b873593, h4 = 0x85ebca6b;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
    h3 = Math.imul(h3 ^ c, 2246822507); h4 = Math.imul(h4 ^ c, 3266489909);
  }
  const hex = [h1, h2, h3, h4].map(h => (h >>> 0).toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const tunnelAgo = (sec: number) => sec < 120 ? `${sec} s` : sec < 7200 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} h`;

/** Equipo que descubre el router (net-topology-report.rsc) */
export type DiscoveredDevice = {
  id: string;
  site_id: string;
  name: string;
  device_type: string;
  ip_address: string | null;
  mac_address: string | null;
  model: string | null;
  last_seen: string | null;
  service_id: string | null;
  map_visibility: 'auto' | 'show' | 'hide';
  raw_data?: { lan_port?: string } | null;
};
type NetLink = { source_device_id: string; target_device_id: string; source_port: string | null; target_port: string | null; link_type: string | null };

/** Infraestructura de red: es lo único que el mapa muestra solo, sin que lo pidas */
const INFRA_TYPES = new Set(['router', 'mikrotik', 'switch_managed', 'switch_unmanaged', 'ap', 'google_wifi', 'firewall']);

const KIND_BY_TYPE: Record<string, DeviceKind> = {
  router: 'router', mikrotik: 'router', switch_managed: 'switch', switch_unmanaged: 'switch',
  ap: 'ap', google_wifi: 'ap', firewall: 'firewall', phone: 'phone', endpoint: 'pc',
  workstation: 'pc', server: 'server', nvr: 'nas',
};

export const DEVICE_TYPE_LABEL: Record<string, string> = {
  router: 'Router', mikrotik: 'Router', switch_managed: 'Switch', switch_unmanaged: 'Switch',
  ap: 'Access Point', google_wifi: 'Access Point', firewall: 'Firewall', phone: 'Teléfono IP',
  endpoint: 'Equipo final', workstation: 'PC', server: 'Servidor', nvr: 'NVR',
};

export const isOnMap = (d: DiscoveredDevice) =>
  d.map_visibility === 'show' || (d.map_visibility === 'auto' && INFRA_TYPES.has(d.device_type));

/** Puerto legible: "ether2,bridge" → "ether2" */
// "ether3;bridge" / "bridge/ether10" → el puerto físico (RouterOS separa con ; o anuncia bridge/puerto)
/** Tipos que reenvían tráfico: un equipo "detrás" de ellos en un puerto del router */
const FORWARDING_KINDS = new Set(['switch', 'ap', 'router', 'firewall']);
/** MAC de máquina virtual (VMware, Proxmox, Hyper-V, KVM, VirtualBox, Xen) o vacía: no es un equipo físico */
const VIRTUAL_OUIS = ['00:0C:29', '00:50:56', '00:05:69', 'BC:24:11', '00:15:5D', '52:54:00', '08:00:27', '00:16:3E'];
const isVirtualMac = (mac: string) => mac === '00:00:00:00:00:00' || VIRTUAL_OUIS.some(o => mac.startsWith(o));
const cleanPort = (p?: string | null) => (p || '').split(/[,;]/).map(x => x.trim().replace(/^bridge\//i, '')).find(x => x && !/^bridge$/i.test(x)) || undefined;

/** Un equipo que se anuncia como router pero se llama "SW…"/"switch" es un switch (Huawei, MikroTik usado de switch) */
const kindOfDiscovered = (d: { name: string; device_type: string }): DeviceKind =>
  /(^|[^a-z])(sw|switch)/i.test(d.name) && ['router', 'mikrotik', 'switch_managed', 'switch_unmanaged'].includes(d.device_type)
    ? 'switch' : (KIND_BY_TYPE[d.device_type] || 'switch');

function discoveredStatus(d: DiscoveredDevice): { status: DeviceStatus; text?: string } {
  if (!d.last_seen) return { status: 'unknown' };
  const ageH = (Date.now() - new Date(d.last_seen).getTime()) / 3_600_000;
  if (ageH <= 2) return { status: 'up', text: `Visto ${relativeEs(d.last_seen)}` };
  if (ageH <= 24) return { status: 'warn', text: `No se ve · ${relativeEs(d.last_seen)}` };
  return { status: 'down', text: `No se ve · ${relativeEs(d.last_seen)}` };
}

/** Estado de Uptime Kuma (página de estado del servicio): caído si algún monitor está caído */
async function kumaStatus(url: string): Promise<'up' | 'down' | null> {
  try {
    const base = (import.meta.env.VITE_SUPABASE_URL as string).replace(/\/$/, '');
    const r = await fetch(`${base}/functions/v1/kuma-proxy?url=${encodeURIComponent(url)}`);
    if (!r.ok) return null;
    const data = await r.json();
    const lists = Object.values(data?.heartbeatList ?? {}) as { status: number }[][];
    const last = lists.map(l => l[l.length - 1]).filter(Boolean);
    if (!last.length) return null;
    return last.some(h => h.status === 0) ? 'down' : 'up';
  } catch {
    return null;
  }
}

type LayoutOverride = { device_id: string; x: number; y: number; kind?: string | null; critical?: boolean | null };
type CustomNodeRow = { id: string; kind: string; label: string; ip: string | null; note: string | null; x: number; y: number };
type NetEdge = {
  id: string;
  source_id: string;
  target_id: string;
  label?: string | null;
  edge_style?: (StoredEdgeStyle & { style?: unknown }) | null;
};
type Heartbeat = { service_id: string; status: string; received_at: string };

function relativeEs(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `hace ${Math.max(mins, 1)} min`;
  const h = Math.round(mins / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
}

/** Estado del equipo: operativo del catálogo + último heartbeat de cualquier script */
function deviceStatus(svc: ServiceRow, hb?: Heartbeat): { status: DeviceStatus; text?: string } {
  if (svc.operational_status === 'Down') return { status: 'down', text: 'Caído' };
  if (svc.operational_status === 'Degraded') return { status: 'warn', text: 'Degradado' };
  if (hb) {
    const ageH = (Date.now() - new Date(hb.received_at).getTime()) / 3_600_000;
    if (ageH > 2) return { status: 'down', text: `Sin señal · ${relativeEs(hb.received_at)}` };
    if (hb.status === 'error') return { status: 'down', text: `Error · ${relativeEs(hb.received_at)}` };
    if (hb.status === 'warning') return { status: 'warn', text: `Advertencia · ${relativeEs(hb.received_at)}` };
    return { status: 'up', text: relativeEs(hb.received_at) };
  }
  if (svc.telemetry_enabled) return { status: 'down', text: 'Nunca reportó' };
  return { status: 'unknown' };
}

/**
 * Ubicación inicial de los equipos que todavía no moviste: en niveles siguiendo los enlaces
 * (routers arriba, lo que cuelga de ellos debajo) y los sueltos en una fila al final.
 * No toca los que ya tienen posición guardada.
 */
function autoLayout(nodes: Node[], fixed: Set<string>, links: [string, string][]) {
  const ids = new Set(nodes.map(n => n.id));
  const adj = new Map<string, Set<string>>();
  for (const [a, b] of links) {
    if (!ids.has(a) || !ids.has(b) || a === b) continue;
    (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b);
    (adj.get(b) ?? adj.set(b, new Set()).get(b)!).add(a);
  }
  const kindOf = (id: string) => (nodes.find(n => n.id === id)?.data as DeviceNodeData | undefined)?.kind;
  const rank: Record<string, number> = { internet: 0, firewall: 1, router: 1, sdwan: 1, switch: 2, ap: 3 };
  const roots = [...adj.keys()].sort((a, b) => (rank[kindOf(a) ?? ''] ?? 9) - (rank[kindOf(b) ?? ''] ?? 9) || (adj.get(b)!.size - adj.get(a)!.size));
  const level = new Map<string, number>();
  for (const r of roots) {
    if (level.has(r)) continue;
    level.set(r, 0);
    const queue = [r];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const nb of adj.get(cur) ?? []) if (!level.has(nb)) { level.set(nb, level.get(cur)! + 1); queue.push(nb); }
    }
  }
  const rows = new Map<number, Node[]>();
  const loose: Node[] = [];
  for (const n of nodes) {
    if (fixed.has(n.id)) continue;
    const l = level.get(n.id);
    if (l === undefined) loose.push(n); else (rows.get(l) ?? rows.set(l, []).get(l)!).push(n);
  }
  const maxLevel = rows.size ? Math.max(...rows.keys()) : -1;
  const place = (list: Node[], y: number) => {
    const width = (list.length - 1) * 260;
    list.forEach((n, i) => { n.position = { x: 400 - width / 2 + i * 260, y }; });
  };
  for (const [l, list] of rows) place(list, 60 + l * 210);
  place(loose, 60 + (maxLevel + 1) * 210 + 40);
}

function defaultGrid(index: number): { x: number; y: number } {
  const col = index % 4;
  const row = Math.floor(index / 4);
  return { x: 60 + col * 240, y: 80 + row * 200 };
}

export default function NetworkTopologyPage() {
  const [clients, setClients]     = useState<Client[]>([]);
  const [clientId, setClientId]   = useState<string>('');
  const [sites, setSites]         = useState<Site[]>([]);
  const [siteId, setSiteId]       = useState<string>('');
  const [nodes, setNodes]         = useState<Node[]>([]);
  const [edges, setEdges]         = useState<Edge[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading]     = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredDevice[]>([]);
  const [showDiscovered, setShowDiscovered] = useState(false);
  const [svcOptions, setSvcOptions] = useState<{ id: string; name: string }[]>([]);
  const [slowPorts, setSlowPorts] = useState<{ router: string; port: string; rate: string; gig: boolean }[]>([]);

  // Load clients once
  useEffect(() => {
    supabase.from('clients').select('id, company_name').order('company_name')
      .then(({ data }) => {
        if (data?.length) {
          setClients(data as Client[]);
          setClientId(data[0].id);
        }
      });
  }, []);

  // Load sites when client changes
  useEffect(() => {
    if (!clientId) return;
    supabase.from('sites').select('id, name, city, keep_lan_hosts').eq('client_id', clientId).order('name')
      .then(({ data }) => {
        const list = (data ?? []) as Site[];
        setSites(list);
        setSiteId(list[0]?.id ?? '');
      });
  }, [clientId]);

  // Load services + layout + edges when site or client changes
  useEffect(() => {
    if (!clientId) return;
    loadTopology();
  }, [clientId, siteId, refreshKey]);

  async function loadTopology() {
    setLoading(true);

    let svcQuery = supabase
      .from('services')
      .select('id, name, business_name, server_ip, ip_internal, ip_public, mac_address, status, operational_status, telemetry_enabled, uptime_status_url, site_id, specifications, service_types(name)')
      .eq('client_id', clientId)
      .neq('status', 'Cancelled');
    if (siteId) svcQuery = svcQuery.eq('site_id', siteId);

    const byScope = (table: string, cols: string) => siteId
      ? supabase.from(table).select(cols).eq('site_id', siteId)
      : supabase.from(table).select(cols).eq('client_id', clientId).is('site_id', null);

    // Equipos y enlaces que descubre el router (por sitio; en "Todos", los de todos los sitios del cliente)
    let devQuery = supabase.from('net_devices')
      .select('id, site_id, name, device_type, ip_address, mac_address, model, last_seen, service_id, map_visibility, raw_data, sites!inner(client_id)')
      .eq('sites.client_id', clientId);
    let linkQuery = supabase.from('net_links')
      .select('source_device_id, target_device_id, source_port, target_port, link_type, sites!inner(client_id)')
      .eq('sites.client_id', clientId);
    if (siteId) { devQuery = devQuery.eq('site_id', siteId); linkQuery = linkQuery.eq('site_id', siteId); }

    const [{ data: svcs }, { data: layoutRows }, { data: edgeRows }, { data: customRows }, { data: devRows }, { data: linkRows }] = await Promise.all([
      svcQuery,
      byScope('net_layout_overrides', 'device_id, x, y, kind, critical'),
      byScope('net_edges', 'id, source_id, target_id, label, edge_style'),
      byScope('net_custom_nodes', 'id, kind, label, ip, note, x, y'),
      devQuery,
      linkQuery,
    ]);
    const discovered = ((devRows ?? []) as unknown as DiscoveredDevice[]).map(d => ({ ...d, map_visibility: d.map_visibility ?? 'auto' }));
    setDiscovered(discovered);

    // Los servicios de tipo VPN (specifications.vpn) se ven como enlaces entre routers, no como equipos
    const services = ((svcs ?? []) as unknown as ServiceRow[])
      .filter(s => !(s.specifications as Record<string, unknown> | null)?.vpn);
    setSvcOptions(services.map(s => ({ id: s.id, name: s.business_name || s.name })));

    // Último heartbeat por servicio (cualquier script), últimas 48 h
    const latestHb: Record<string, Heartbeat> = {};
    if (services.length) {
      const { data: hbs } = await supabase
        .from('service_heartbeats')
        .select('service_id, status, received_at')
        .in('service_id', services.map(s => s.id))
        .gte('received_at', new Date(Date.now() - 48 * 3_600_000).toISOString())
        .order('received_at', { ascending: false })
        .limit(1000);
      for (const h of (hbs ?? []) as Heartbeat[]) if (!latestHb[h.service_id]) latestHb[h.service_id] = h;
    }

    const overrides: Record<string, LayoutOverride> = {};
    for (const r of (layoutRows ?? []) as unknown as LayoutOverride[]) overrides[r.device_id] = r;

    // Uptime Kuma (si el servicio tiene página de estado): un monitor caído manda
    const kumaUrls = [...new Set(services.map(s => s.uptime_status_url).filter(Boolean) as string[])];
    const kuma: Record<string, 'up' | 'down' | null> = {};
    await Promise.all(kumaUrls.map(async u => { kuma[u] = await kumaStatus(u); }));

    // Equipo descubierto → servicio que lo "absorbe" (vínculo guardado, o misma MAC)
    const norm = (v?: string | null) => (v || '').trim().toUpperCase();
    const svcByMac = new Map(services.filter(s => s.mac_address).map(s => [norm(s.mac_address), s.id]));
    const ownerOf = (d: DiscoveredDevice) =>
      (d.service_id && services.some(s => s.id === d.service_id) ? d.service_id : null) ?? svcByMac.get(norm(d.mac_address)) ?? null;
    const absorbedBy = new Map<string, DiscoveredDevice>();
    for (const d of discovered) { const sid = ownerOf(d); if (sid) absorbedBy.set(sid, d); }

    const serviceNodes: Node[] = services.map((svc, i) => {
      const o = overrides[svc.id];
      let st = deviceStatus(svc, latestHb[svc.id]);
      const k = svc.uptime_status_url ? kuma[svc.uptime_status_url] : null;
      if (k === 'down') st = { status: 'down', text: 'Kuma: caído' };
      else if (k === 'up' && st.status === 'unknown') st = { status: 'up', text: 'Kuma: OK' };
      const disc = absorbedBy.get(svc.id);
      if (st.status === 'unknown' && disc) st = discoveredStatus(disc);
      const data: DeviceNodeData = {
        label: svc.business_name || svc.name,
        ip: svc.server_ip || svc.ip_internal || disc?.ip_address || '',
        kind: (o?.kind as DeviceKind) || guessDeviceKind(svc.service_types?.name, `${svc.name} ${svc.business_name ?? ''}`),
        status: st.status,
        statusText: st.text,
        critical: !!o?.critical,
      };
      if (o?.kind) data._kindOverride = o.kind;
      return { id: svc.id, type: 'device', position: o ? { x: o.x, y: o.y } : defaultGrid(i), data };
    });

    const customNodes: Node[] = ((customRows ?? []) as unknown as CustomNodeRow[]).map(c => ({
      id: c.id,
      type: 'device',
      position: { x: c.x, y: c.y },
      data: {
        label: c.label, ip: c.ip ?? '', note: c.note ?? '', kind: (c.kind as DeviceKind) || 'internet',
        status: 'unknown', custom: true,
      } satisfies DeviceNodeData,
    }));

    // Equipos descubiertos sin servicio que los absorba: solo infraestructura (o los que marcaste "mostrar")
    const discNodeId = new Map<string, string>();   // id net_device → id del nodo en el mapa
    for (const d of discovered) { const sid = ownerOf(d); if (sid) discNodeId.set(d.id, sid); }
    const discoveredNodes: Node[] = discovered
      .filter(d => !ownerOf(d) && isOnMap(d))
      .map((d, i) => {
        discNodeId.set(d.id, d.id);
        const o = overrides[d.id];
        const st = discoveredStatus(d);
        const unnamed = !d.name || norm(d.name) === norm(d.mac_address);
        const data: DeviceNodeData = {
          label: unnamed ? (d.model || DEVICE_TYPE_LABEL[d.device_type] || 'Equipo') : d.name,
          ip: d.ip_address ?? '',
          kind: (o?.kind as DeviceKind) || kindOfDiscovered(d),
          note: unnamed ? '' : (d.model ?? ''),
          status: st.status,
          statusText: st.text,
          critical: !!o?.critical,
          discovered: true,
        };
        if (o?.kind) data._kindOverride = o.kind;
        return { id: d.id, type: 'device', position: o ? { x: o.x, y: o.y } : defaultGrid(services.length + i), data };
      });

    const nodeIds = new Set([...serviceNodes, ...customNodes, ...discoveredNodes].map(n => n.id));
    const builtEdges: Edge[] = ((edgeRows ?? []) as unknown as NetEdge[])
      .filter(e => nodeIds.has(e.source_id) && nodeIds.has(e.target_id))
      .map(e => {
        const st = e.edge_style ?? {};
        const data: StoredEdgeStyle = {
          type: st.type,
          sourcePort: st.sourcePort,
          targetPort: st.targetPort,
          // Enlaces viejos tenían una sola etiqueta en la columna label
          midLabel: st.midLabel ?? e.label ?? undefined,
          sourceHandle: st.sourceHandle,
          targetHandle: st.targetHandle,
        };
        return {
          id: e.id, source: e.source_id, target: e.target_id, type: 'port',
          sourceHandle: st.sourceHandle ?? undefined, targetHandle: st.targetHandle ?? undefined,
          style: edgeStyleFor(st.type), data,
        };
      });

    // Túneles VPN que reporta cada router (mk-network-report.rsc): si el otro extremo es un router
    // de este mapa se unen los dos; si no (otro sitio u otro cliente), aparece como un nodo aparte.
    // Último reporte de cada router de los últimos 7 días. Si es viejo (el router dejó de reportar,
    // o falta el scheduler) se dibuja igual lo último conocido, en gris y con la antigüedad.
    const netReports = new Map<string, NetReport>();
    const reportAgeH = new Map<string, number>();
    if (services.length) {
      const { data: netHbs } = await supabase.from('service_heartbeats')
        .select('service_id, payload, received_at')
        .in('service_id', services.map(s => s.id)).eq('source', 'mk-network')
        .gte('received_at', new Date(Date.now() - 7 * 86_400_000).toISOString())
        .order('received_at', { ascending: false }).limit(500);
      for (const h of (netHbs ?? []) as { service_id: string; payload: NetReport | null; received_at: string }[])
        if (!netReports.has(h.service_id)) {
          netReports.set(h.service_id, h.payload ?? {});
          reportAgeH.set(h.service_id, (Date.now() - new Date(h.received_at).getTime()) / 3_600_000);
        }
    }
    // Enlaces activos a 100M/10M directos a un puerto del router (lo que está detrás de un switch gigabit
    // no aparece: el router ve el uplink a 1G). gig=true: puerto gigabit lento (cable/duplex). gig=false:
    // puerto Fast Ethernet → mover el equipo a un puerto gigabit. Script 1.5.0+; routers viejos no aportan.
    const slow: { router: string; port: string; rate: string; gig: boolean }[] = [];
    for (const s of services)
      for (const p of (netReports.get(s.id)?.ports ?? []))
        if (p.status === 'link-ok' && p.rate && /^(10|100)Mbps$/.test(p.rate))
          slow.push({ router: s.business_name || s.name, port: p.name ?? '', rate: p.rate, gig: !!p.gigabit_capable });
    setSlowPorts(slow);
    // Viejo = más de 1,5 veces el intervalo del scheduler del router (report_interval_s; 8 h si no lo manda)
    const staleH = (id: string) => {
      const a = reportAgeH.get(id);
      const everyH = (Number((netReports.get(id) as { report_interval_s?: number } | undefined)?.report_interval_s) || 8 * 3600) / 3600;
      return a != null && a > Math.max(3, everyH * 1.5) ? Math.round(a) : 0;
    };
    const vpnNodes: Node[] = [];
    const routerInfo = services.map(s => {
      const r = netReports.get(s.id) ?? {};
      const sp = (s.specifications ?? {}) as { ddns_name?: string; lan_networks?: string[] };
      return {
        id: s.id,
        ddns: String(r.ddns_name || sp.ddns_name || '').toLowerCase(),
        pub: String(r.public_ip || s.ip_public || ''),
        nets: [...(r.lans ?? []).map(l => l.network ?? ''), ...(sp.lan_networks ?? [])].filter(Boolean),
      };
    });
    // Access points en modo router (NAT): arman su propia red y el MikroTik no ve lo que hay detrás (Google Wifi
    // reparte 192.168.86.x). Las PCs con agente que informan una IP privada fuera de las redes del router quedan
    // "detrás" de ese AP: se anotan en su nodo, para que el mapa muestre que ahí hay una red aparte.
    const lanNets = routerInfo.flatMap(r => r.nets);
    const natAps = discoveredNodes.filter(n => discovered.find(d => d.id === n.id)?.device_type === 'google_wifi'
      || (n.data as DeviceNodeData).kind === 'ap');
    if (natAps.length) {
      const { data: reps } = await supabase.from('device_reports').select('hostname, ip, hardware').eq('client_id', clientId)
        .gte('reported_at', new Date(Date.now() - 30 * 86_400_000).toISOString());
      const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
      const behind = new Map<string, { net: string; pcs: string[] }>();
      for (const r of (reps ?? []) as { hostname: string; ip: string | null; hardware: { nics?: { ip?: string }[] } | null }[]) {
        const ips = [r.ip, ...(r.hardware?.nics ?? []).map(n => n.ip)].filter((x): x is string => !!x && isPrivate(x));
        if (!ips.length || (lanNets.length && ips.some(ip => lanNets.some(n => ipInNet(ip, n))))) continue;
        if (!lanNets.length && !ips.some(ip => ip.startsWith('192.168.86.'))) continue;
        const ip = ips[0];
        // Google Wifi usa 192.168.86.0/24; si hay uno solo, lo de afuera de las redes del router es suyo
        const ap = natAps.find(n => discovered.find(d => d.id === n.id)?.device_type === 'google_wifi' && ip.startsWith('192.168.86.'))
          ?? (natAps.length === 1 ? natAps[0] : undefined);
        if (!ap) continue;
        const g = behind.get(ap.id) ?? { net: ip.replace(/\.\d+$/, '.x'), pcs: [] };
        g.pcs.push(r.hostname);
        behind.set(ap.id, g);
      }
      for (const [id, g] of behind) {
        const n = natAps.find(x => x.id === id)!;
        const d = n.data as DeviceNodeData;
        d.note = [d.note, `Red propia ${g.net} (NAT) · detrás: ${g.pcs.sort().join(', ')}`].filter(Boolean).join(' · ');
        if (d.status === 'up' || d.status === 'unknown') d.statusText = 'Modo router: pasarlo a puente (bridge)';
      }
    }

    // Routers del cliente en otros sitios (fuera de esta vista): para nombrar el otro extremo de un túnel
    const { data: clientRouters } = await supabase.from('services')
      .select('id, name, business_name, ip_public, specifications, sites(name)')
      .eq('client_id', clientId).neq('status', 'Cancelled').not('specifications->lan_networks', 'is', null);
    const remoteRouters = ((clientRouters ?? []) as unknown as { id: string; name: string; business_name?: string; ip_public?: string; specifications?: { lan_networks?: string[]; ddns_name?: string }; sites?: { name?: string } | null }[])
      .map(r => ({
        name: r.business_name || r.name, site: r.sites?.name ?? '',
        nets: r.specifications?.lan_networks ?? [], ddns: String(r.specifications?.ddns_name ?? '').toLowerCase(), pub: r.ip_public ?? '',
      }));
    const remoteName = (net: string, ep = '') => {
      const r = remoteRouters.find(x => (net && x.nets.includes(net)) || (ep && (ep.toLowerCase() === x.ddns || ep === x.pub)));
      return r ? (r.site ? `${r.name} (${r.site})` : r.name) : null;
    };
    // Mismo nodo para el mismo sitio remoto aunque se llegue por WireGuard e IPsec a la vez
    const remoteNode = (net: string, fallbackKey: string, label: string, ip: string, note: string, up: boolean, statusText: string) => {
      const id = stableUuid(`remote:${net || fallbackKey}`);
      if (!nodeIds.has(id)) {
        nodeIds.add(id);
        const o = overrides[id];
        vpnNodes.push({
          id, type: 'device', position: o ? { x: o.x, y: o.y } : { x: 0, y: 0 },
          data: { label, ip, note, kind: (o?.kind as DeviceKind) || 'router', status: up ? 'up' : 'down', statusText } satisfies DeviceNodeData,
        });
      }
      return id;
    };
    const tunnelTarget = (srcId: string, p: WgPeer) => {
      const ep = String(p.endpoint || '').toLowerCase();
      const cur = String(p.current_endpoint || '').split(':')[0];
      const allowed = String(p.allowed_address || '').split(/[,;\s]+/).filter(Boolean);
      return routerInfo.find(r => r.id !== srcId &&
        ((ep && r.ddns && ep === r.ddns) || (ep && r.pub && ep === r.pub) || (cur && r.pub && cur === r.pub) || r.nets.some(n => allowed.includes(n))))?.id ?? null;
    };
    // staleH: horas desde el reporte más nuevo que trae el túnel (0 = al día)
    type Tunnel = { a: string; b: string; up: boolean; hs: number; label: string; staleH?: number };
    const tunnels = new Map<string, Tunnel>();
    for (const [svcId, rep] of netReports) {
      if (!nodeIds.has(svcId)) continue;
      for (const wg of rep.wireguard ?? []) {
        for (const p of wg.peers ?? []) {
          // Solo los túneles entre sitios (los que el router vigila), no notebooks ni celulares
          if (p.disabled || !p.watched) continue;
          const hs = typeof p.last_handshake_s === 'number' ? p.last_handshake_s : -1;
          const up = hs >= 0 && hs <= 300;
          let other = tunnelTarget(svcId, p);
          if (!other || !nodeIds.has(other)) {
            const net = String(p.allowed_address || '').split(/[,;\s]+/).find(a => a.includes('/') && !a.endsWith('/32')) ?? '';
            const name = String(p.name || p.comment || '').replace(/\[monitor\]/i, '').trim();
            other = remoteNode(net, `wg:${p.public_key || p.name || p.endpoint}`,
              remoteName(net, p.endpoint) || name || p.endpoint || 'Sitio remoto',
              net || p.endpoint || '', 'Otro sitio, por VPN', up, up ? `VPN OK · hace ${tunnelAgo(hs)}` : 'VPN caída');
          }
          const key = [svcId, other].sort().join('|');
          const prev = tunnels.get(key);
          // Si los dos routers reportan el mismo túnel, vale el contacto más reciente
          const st = staleH(svcId);
          if (!prev || (up && !prev.up) || (hs >= 0 && (prev.hs < 0 || hs < prev.hs)))
            tunnels.set(key, { a: svcId, b: other, up, hs, label: wg.name ? `WireGuard (${wg.name})` : 'WireGuard', staleH: prev ? Math.min(prev.staleH ?? 0, st) : st });
          else if (prev) prev.staleH = Math.min(prev.staleH ?? 0, st);
        }
      }
    }

    // Túneles IPsec (policies del router). Una red remota que no es de ningún router del mapa
    // aparece como un nodo propio, compartido si varios routers llegan a ella (ej. otra oficina).
    for (const [svcId, rep] of netReports) {
      if (!nodeIds.has(svcId)) continue;
      for (const pol of rep.ipsec_policies ?? []) {
        const dst = String(pol.dst_address || '');
        if (pol.disabled || !dst.includes('/') || dst.startsWith('0.0.0.0')) continue;
        const up = pol.ph2_state === 'established';
        let other = routerInfo.find(r => r.id !== svcId && nodeIds.has(r.id) && r.nets.includes(dst))?.id ?? null;
        if (!other) {
          // Nombre: el router del cliente que tiene esa red; si no, el del peer (salvo genéricos como "ipsec")
          const peerName = String(pol.peer || '').replace(/^peer[-_]?/i, '');
          const generic = !peerName || /^(ipsec|peer\d*|vpn)$/i.test(peerName);
          other = remoteNode(dst, `ipsec:${dst}`, remoteName(dst) || (generic ? `Red ${dst}` : `Sitio ${peerName}`),
            dst, 'Otro sitio, por IPsec', up, up ? 'IPsec OK' : 'IPsec caído');
        }
        const key = [svcId, other].sort().join('|');
        const prev = tunnels.get(key);
        if (prev) {
          if (!prev.label.includes('IPsec')) prev.label = `${prev.label} + IPsec`;
          prev.up = prev.up || up;
          prev.staleH = Math.min(prev.staleH ?? 0, staleH(svcId));
        } else {
          tunnels.set(key, { a: svcId, b: other, up, hs: -1, label: 'IPsec', staleH: staleH(svcId) });
        }
      }
    }

    // Tailscale entre equipos del mapa: el system-health de cada uno manda su IP de Tailscale y la
    // lista de pares conectados. Un par en línea que es otro equipo del mapa = enlace "Tailscale".
    if (services.length) {
      const since = new Date(Date.now() - 6 * 3_600_000).toISOString();
      const ids = services.map(s => s.id);
      const [{ data: tsRows }, { data: peerRows }] = await Promise.all([
        supabase.from('service_heartbeats').select('service_id, received_at, ts:payload->tailscale')
          .in('service_id', ids).eq('source', 'system-health').gte('received_at', since)
          .order('received_at', { ascending: false }).limit(500),
        // Los equipos que ve cada servidor van en tabla propia: pueden ser de otros clientes
        supabase.from('tailscale_peers').select('service_id, peers').in('service_id', ids).gte('seen_at', since),
      ]);
      type TsPeers = { ip?: string; online?: boolean }[];
      type TsInfo = { self?: { ip?: string }; peers?: TsPeers } | null;
      const peersBySvc = new Map(((peerRows ?? []) as { service_id: string; peers: TsPeers }[]).map(r => [r.service_id, r.peers]));
      const tsBySvc = new Map<string, TsInfo>();
      for (const r of (tsRows ?? []) as { service_id: string; ts: TsInfo }[])
        if (!tsBySvc.has(r.service_id) && r.ts) tsBySvc.set(r.service_id, { ...r.ts, peers: peersBySvc.get(r.service_id) ?? [] });
      const svcByTsIp = new Map<string, string>();
      for (const [sid, t] of tsBySvc) if (t?.self?.ip) svcByTsIp.set(t.self.ip, sid);
      for (const svc of services) {
        const tsIp = String((svc.specifications as Record<string, unknown> | null)?.tailscale_ip ?? '');
        if (tsIp && !svcByTsIp.has(tsIp)) svcByTsIp.set(tsIp, svc.id);
      }
      for (const [sid, t] of tsBySvc) {
        if (!nodeIds.has(sid)) continue;
        for (const peer of t?.peers ?? []) {
          const other = peer.ip ? svcByTsIp.get(peer.ip) : undefined;
          if (!other || other === sid || !nodeIds.has(other) || !peer.online) continue;
          const key = [sid, other].sort().join('|');
          const prev = tunnels.get(key);
          if (prev) { if (!prev.label.includes('Tailscale')) prev.label = `${prev.label} + Tailscale`; prev.up = true; }
          else tunnels.set(key, { a: sid, b: other, up: true, hs: -1, label: 'Tailscale' });
        }
      }
    }

    // Internet de cada router (sus WAN): salvo que ya hayas dibujado a mano una nube de Internet
    const customInternet = new Set(customNodes.filter(n => (n.data as DeviceNodeData).kind === 'internet').map(n => n.id));
    const routersWithInternet = new Set(builtEdges.flatMap(e =>
      customInternet.has(e.source) ? [e.target] : customInternet.has(e.target) ? [e.source] : []));
    const wanLinks: { a: string; b: string; label: string }[] = [];
    for (const [svcId, rep] of netReports) {
      const wan = (rep.wans ?? [])[0];
      if (!nodeIds.has(svcId) || !wan || routersWithInternet.has(svcId)) continue;
      const id = stableUuid(`wan:${svcId}`);
      const o = overrides[id];
      nodeIds.add(id);
      vpnNodes.push({
        id, type: 'device', position: o ? { x: o.x, y: o.y } : { x: 0, y: 0 },
        data: { label: 'Internet', ip: rep.public_ip || '', note: wan.interface?.startsWith('pppoe') ? 'PPPoE' : (wan.interface ?? ''), kind: 'internet', status: 'up' } satisfies DeviceNodeData,
      });
      wanLinks.push({ a: svcId, b: id, label: `WAN · ${wan.interface ?? ''}`.trim() });
    }

    // Equipos de la LAN de un router que no tienen ningún otro enlace (ni a mano, ni LLDP, ni VPN):
    // se cuelgan del router con un enlace "LAN" (puede haber un switch en el medio que no se anuncia)
    // Máquinas virtuales: van unidas a su host (specifications.vm_host_id, se carga en la ficha), no al router
    const vmLinks: { a: string; b: string }[] = [];
    const vmHostOf = (id: string) => String((services.find(s => s.id === id)?.specifications as Record<string, unknown> | null)?.vm_host_id ?? '');
    for (const svc of services) {
      const hostId = vmHostOf(svc.id);
      // Un host que figura como VM de su propia VM (dato mal cargado) dejaría a los dos sueltos del resto de la red:
      // se ignora el vínculo del que es físico (MAC que no es de máquina virtual)
      if (hostId && vmHostOf(hostId) === svc.id && !isVirtualMac((svc.mac_address || '').toUpperCase())) continue;
      if (hostId && hostId !== svc.id && nodeIds.has(svc.id) && nodeIds.has(hostId)) vmLinks.push({ a: hostId, b: svc.id });
    }

    const linked = new Set<string>([
      ...vmLinks.map(l => l.b),
      ...builtEdges.flatMap(e => [e.source, e.target]),
      // Un enlace Tailscale no reemplaza la conexión física a la LAN
      ...[...tunnels.values()].filter(t => t.label !== 'Tailscale').flatMap(t => [t.a, t.b]),
      ...((linkRows ?? []) as unknown as NetLink[]).flatMap(l => [discNodeId.get(l.source_device_id) ?? '', discNodeId.get(l.target_device_id) ?? '']),
    ]);
    // Puerto del router donde se ve a cada equipo (ARP + bridge del script 1.2.0). Si ese puerto es
    // el que va a un switch descubierto por LLDP, el equipo está detrás de ese switch.
    // Solo cuenta como "detrás de" un vecino que reenvía tráfico (switch, AP, router), no una PC con LLDP
    const kindOfNode = new Map([...serviceNodes, ...customNodes, ...discoveredNodes].map(n => [n.id, (n.data as DeviceNodeData).kind]));
    const neighborAtPort = new Map<string, string>();   // "routerNodeId|ether2" → nodo del vecino
    const lldpMacsAtPort = new Map<string, Set<string>>();
    const macOfDevice = new Map(discovered.map(d => [d.id, (d.mac_address || '').toUpperCase()]));
    for (const l of (linkRows ?? []) as unknown as NetLink[]) {
      const a = discNodeId.get(l.source_device_id), b = discNodeId.get(l.target_device_id);
      const port = cleanPort(l.source_port);
      if (!a || !port) continue;
      const key = `${a}|${port}`;
      const m = macOfDevice.get(l.target_device_id);
      if (m) { if (!lldpMacsAtPort.has(key)) lldpMacsAtPort.set(key, new Set()); lldpMacsAtPort.get(key)!.add(m); }
      if (b && nodeIds.has(b) && FORWARDING_KINDS.has(kindOfNode.get(b) ?? '')) neighborAtPort.set(key, b);
    }

    // Switches no administrables: no se anuncian (sin LLDP ni IP), pero si por un puerto del router se
    // ven 3 o más equipos físicos (sin contar máquinas virtuales), en ese puerto hay un switch.
    const inferredSwitch = new Map<string, string>();   // "routerNodeId|ether2" → nodo del switch deducido
    const inferredLinks: { a: string; b: string; port: string }[] = [];
    for (const [rid, rep] of netReports) {
      if (!nodeIds.has(rid)) continue;
      const macsAtPort = new Map<string, Set<string>>();
      for (const h of rep.hosts ?? []) {
        const port = cleanPort(h.port);
        const mac = (h.mac ?? '').toUpperCase();
        if (!port || !mac || isVirtualMac(mac)) continue;
        if (!macsAtPort.has(port)) macsAtPort.set(port, new Set());
        macsAtPort.get(port)!.add(mac);
      }
      for (const [key, macs] of lldpMacsAtPort) {
        if (!key.startsWith(`${rid}|`)) continue;
        const port = key.slice(rid.length + 1);
        if (!macsAtPort.has(port)) macsAtPort.set(port, new Set());
        for (const m of macs) if (!isVirtualMac(m)) macsAtPort.get(port)!.add(m);
      }
      for (const [port, macs] of macsAtPort) {
        if (macs.size < 3 || neighborAtPort.has(`${rid}|${port}`)) continue;
        const id = stableUuid(`switch:${rid}:${port}`);
        const o = overrides[id];
        nodeIds.add(id);
        vpnNodes.push({
          id, type: 'device', position: o ? { x: o.x, y: o.y } : { x: 0, y: 0 },
          data: {
            label: `Switch (${port})`, ip: '', note: `No administrable · deducido, ${macs.size} equipos detrás`,
            kind: (o?.kind as DeviceKind) || 'switch', status: 'unknown',
          } satisfies DeviceNodeData,
        });
        inferredSwitch.set(`${rid}|${port}`, id);
        inferredLinks.push({ a: rid, b: id, port });
      }
    }
    const lanLinks: { a: string; b: string; port?: string; via?: string }[] = [];
    for (const svc of services) {
      if (netReports.has(svc.id) || linked.has(svc.id) || !nodeIds.has(svc.id)) continue;
      const ip = svc.ip_internal || svc.server_ip || '';
      const mac = (svc.mac_address || '').toUpperCase();
      // Router que lo ve: primero por la tabla de equipos (MAC o IP), si no, por la red de su LAN
      let router: string | null = null;
      let port: string | undefined;
      for (const [rid, rep] of netReports) {
        if (!nodeIds.has(rid)) continue;
        const h = (rep.hosts ?? []).find(x => (mac && (x.mac ?? '').toUpperCase() === mac) || (ip && x.ip === ip));
        if (h) { router = rid; port = cleanPort(h.port); break; }
      }
      if (!router) router = routerInfo.find(r => netReports.has(r.id) && nodeIds.has(r.id) && r.nets.some(n => ipInNet(ip, n)))?.id ?? null;
      if (!router) continue;
      const via = port ? (neighborAtPort.get(`${router}|${port}`) ?? inferredSwitch.get(`${router}|${port}`)) : undefined;
      if (via) lanLinks.push({ a: via, b: svc.id, port, via });
      else lanLinks.push({ a: router, b: svc.id, port });
    }

    // Enlaces que detecta el router (LLDP), con el puerto en cada punta. Un enlace dibujado
    // a mano entre los mismos equipos tiene prioridad.
    const allNodes = [...serviceNodes, ...customNodes, ...discoveredNodes, ...vpnNodes];
    autoLayout(allNodes, new Set(Object.keys(overrides).concat(customNodes.map(n => n.id))),
      [...builtEdges.map(e => [e.source, e.target] as [string, string]),
       ...[...tunnels.values()].map(t => [t.a, t.b] as [string, string]),
       ...wanLinks.map(l => [l.a, l.b] as [string, string]),
       ...lanLinks.map(l => [l.a, l.b] as [string, string]),
       ...inferredLinks.map(l => [l.a, l.b] as [string, string]),
       ...vmLinks.map(l => [l.a, l.b] as [string, string]),
       ...((linkRows ?? []) as unknown as NetLink[]).map(l => [discNodeId.get(l.source_device_id) ?? '', discNodeId.get(l.target_device_id) ?? ''] as [string, string])]);
    const pos = new Map(allNodes.map(n => [n.id, n.position]));
    const manualPairs = new Set(builtEdges.flatMap(e => [`${e.source}|${e.target}`, `${e.target}|${e.source}`]));
    const autoEdges: Edge[] = [];
    for (const l of (linkRows ?? []) as unknown as NetLink[]) {
      const b = discNodeId.get(l.target_device_id);
      // Un vecino LLDP en un puerto con switch deducido cuelga del switch, no del router
      const rawA = discNodeId.get(l.source_device_id);
      const swA = rawA ? inferredSwitch.get(`${rawA}|${cleanPort(l.source_port)}`) : undefined;
      const a = swA ?? rawA;
      if (!a || !b || a === b || !nodeIds.has(a) || !nodeIds.has(b) || manualPairs.has(`${a}|${b}`)) continue;
      manualPairs.add(`${a}|${b}`); manualPairs.add(`${b}|${a}`);
      const pa = pos.get(a)!, pb = pos.get(b)!;
      const vertical = Math.abs(pb.y - pa.y) >= Math.abs(pb.x - pa.x);
      const [sh, th] = vertical ? (pb.y > pa.y ? ['bottom', 'top'] : ['top', 'bottom']) : (pb.x > pa.x ? ['right', 'left'] : ['left', 'right']);
      const type = l.link_type === 'fiber' ? 'fibra' : l.link_type === 'mesh_wifi' ? 'wifi' : 'utp';
      autoEdges.push({
        id: `auto-${l.source_device_id}-${l.target_device_id}`, source: a, target: b, type: 'port',
        sourceHandle: sh, targetHandle: th, style: edgeStyleFor(type),
        data: { type, sourcePort: swA ? undefined : cleanPort(l.source_port), targetPort: cleanPort(l.target_port), auto: true } as StoredEdgeStyle,
      });
    }

    for (const t of tunnels.values()) {
      if (manualPairs.has(`${t.a}|${t.b}`)) continue;
      const pa = pos.get(t.a), pb = pos.get(t.b);
      if (!pa || !pb) continue;
      const vertical = Math.abs(pb.y - pa.y) >= Math.abs(pb.x - pa.x);
      const [sh, th] = vertical ? (pb.y > pa.y ? ['bottom', 'top'] : ['top', 'bottom']) : (pb.x > pa.x ? ['right', 'left'] : ['left', 'right']);
      autoEdges.push({
        id: `vpn-${t.a}-${t.b}`, source: t.a, target: t.b, type: 'port',
        sourceHandle: sh, targetHandle: th,
        style: t.staleH ? { ...edgeStyleFor('vpn'), stroke: '#94a3b8' } : t.up ? edgeStyleFor('vpn') : { ...edgeStyleFor('vpn'), stroke: '#ef4444' },
        data: {
          type: 'vpn', auto: true,
          midLabel: t.staleH ? `${t.label} · sin datos hace ${t.staleH} h` : t.up ? t.label : `${t.label} · caída`,
        } as StoredEdgeStyle,
      });
    }

    const handlesFor = (a: string, b: string) => {
      const pa = pos.get(a)!, pb = pos.get(b)!;
      const vertical = Math.abs(pb.y - pa.y) >= Math.abs(pb.x - pa.x);
      return vertical ? (pb.y > pa.y ? ['bottom', 'top'] : ['top', 'bottom']) : (pb.x > pa.x ? ['right', 'left'] : ['left', 'right']);
    };
    for (const l of wanLinks) {
      if (!pos.get(l.a) || !pos.get(l.b)) continue;
      const [sh, th] = handlesFor(l.a, l.b);
      autoEdges.push({
        id: `wan-${l.a}`, source: l.a, target: l.b, type: 'port', sourceHandle: sh, targetHandle: th,
        style: edgeStyleFor('fibra'), data: { type: 'fibra', midLabel: l.label, auto: true } as StoredEdgeStyle,
      });
    }
    for (const l of vmLinks) {
      if (!pos.get(l.a) || !pos.get(l.b) || manualPairs.has(`${l.a}|${l.b}`)) continue;
      const [sh, th] = handlesFor(l.a, l.b);
      autoEdges.push({
        id: `vm-${l.a}-${l.b}`, source: l.a, target: l.b, type: 'port', sourceHandle: sh, targetHandle: th,
        style: edgeStyleFor('vm'), data: { type: 'vm', midLabel: 'VM', auto: true } as StoredEdgeStyle,
      });
    }
    const inferredIds = new Set(inferredSwitch.values());
    for (const l of inferredLinks) {
      if (!pos.get(l.a) || !pos.get(l.b)) continue;
      const [sh, th] = handlesFor(l.a, l.b);
      autoEdges.push({
        id: `sw-${l.b}`, source: l.a, target: l.b, type: 'port', sourceHandle: sh, targetHandle: th,
        style: edgeStyleFor('utp'), data: { type: 'utp', sourcePort: l.port, auto: true } as StoredEdgeStyle,
      });
    }
    for (const l of lanLinks) {
      if (!pos.get(l.a) || !pos.get(l.b) || manualPairs.has(`${l.a}|${l.b}`)) continue;
      const [sh, th] = handlesFor(l.a, l.b);
      autoEdges.push({
        id: `lan-${l.a}-${l.b}`, source: l.a, target: l.b, type: 'port', sourceHandle: sh, targetHandle: th,
        // Con puerto conocido: línea llena con el puerto en la punta del router; detrás de un switch
        // no se sabe su puerto (sin acceso al switch), se indica por qué puerto del router llega
        style: l.port && !l.via ? edgeStyleFor('utp') : { ...edgeStyleFor('utp'), strokeDasharray: '2 4', opacity: 0.6 },
        data: {
          type: 'utp', auto: true,
          sourcePort: l.via ? undefined : l.port,
          // Detrás de un switch deducido ya se ve el puerto en el enlace router → switch
          midLabel: l.via && !inferredIds.has(l.via) ? `LAN (por ${l.port} del router)` : l.port || l.via ? undefined : 'LAN',
        } as StoredEdgeStyle,
      });
    }

    setNodes(allNodes);
    setEdges([...builtEdges, ...autoEdges]);
    setLoading(false);
  }

  const selectedSite = sites.find(s => s.id === siteId);

  const pill = (active: boolean) =>
    `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
      active ? 'bg-sky-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
    }`;

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <div>
          <h1 className="text-lg font-semibold text-gray-900">Topología de red</h1>
          <p className="text-xs text-gray-500">Diagrama por site, con el estado de cada equipo según la telemetría</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={clientId}
            onChange={e => setClientId(e.target.value)}
            className="bg-white border border-slate-200 text-slate-700 text-xs rounded-lg px-3 py-1.5 outline-none focus:ring-2 focus:ring-sky-500"
          >
            {clients.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
          </select>
          {discovered.length > 0 && (
            <button onClick={() => setShowDiscovered(v => !v)} className={pill(showDiscovered)}>
              Descubiertos · {discovered.length}
            </button>
          )}
          {sites.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {sites.map(s => (
                <button key={s.id} onClick={() => setSiteId(s.id)} className={pill(siteId === s.id)}>{s.name}</button>
              ))}
              <button onClick={() => setSiteId('')} className={pill(!siteId)}>Todos</button>
            </div>
          ) : (
            <span className="text-xs text-slate-500 italic">Sin sites: asigná servicios a un site</span>
          )}
        </div>
      </div>

      {slowPorts.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium">⚠ Enlaces a 100M/10M:</span>
          {slowPorts.map((p, i) => (
            <span
              key={i}
              className="whitespace-nowrap"
              title={p.gig ? 'Puerto gigabit negociando lento: revisá cable o el equipo' : 'Puerto Fast Ethernet: mová el equipo a un puerto gigabit'}
            >
              {p.router} · {p.port} <span className="font-mono">{p.rate}</span>
              <span className="text-amber-600">{p.gig ? ' ·cable?' : ' ·puerto FE'}</span>
            </span>
          ))}
        </div>
      )}

      {showDiscovered && (
        <DiscoveredPanel
          devices={discovered}
          services={svcOptions}
          site={selectedSite}
          onSiteChanged={keep => setSites(list => list.map(x => x.id === siteId ? { ...x, keep_lan_hosts: keep } : x))}
          onChanged={() => setRefreshKey(k => k + 1)}
        />
      )}

      <div className="flex-1 min-h-0">
        {loading ? (
          <div className="flex items-center justify-center h-64 text-slate-500 text-sm">Cargando…</div>
        ) : nodes.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-slate-500 text-sm gap-2 bg-white border border-slate-200 rounded-xl">
            <p>No hay servicios en este site.</p>
            <p className="text-xs text-slate-400">Asigná un site a los servicios desde el panel de servicios del cliente.</p>
          </div>
        ) : (
          <TopologyCanvas
            key={`${clientId}-${siteId}-${refreshKey}`}
            initialNodes={nodes}
            initialEdges={edges}
            clientId={clientId}
            siteId={siteId}
            siteName={selectedSite?.name ?? clients.find(c => c.id === clientId)?.company_name ?? 'Todos'}
            onRefresh={() => setRefreshKey(k => k + 1)}
          />
        )}
      </div>
    </div>
  );
}

/** Lista de todo lo que vio el router: qué se muestra en el mapa y a qué servicio corresponde */
function DiscoveredPanel({ devices, services, site, onSiteChanged, onChanged }: {
  devices: DiscoveredDevice[];
  services: { id: string; name: string }[];
  site?: Site;
  onSiteChanged: (keep: boolean) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const toggleKeepLan = async () => {
    if (!site) return;
    const keep = !site.keep_lan_hosts;
    const { error } = await supabase.from('sites').update({ keep_lan_hosts: keep }).eq('id', site.id);
    if (error) { alert('No se pudo guardar: ' + error.message); return; }
    onSiteChanged(keep);
  };
  const sorted = [...devices].sort((a, b) =>
    Number(isOnMap(b)) - Number(isOnMap(a)) || (a.device_type || '').localeCompare(b.device_type || '') || a.name.localeCompare(b.name));

  const setVisibility = async (d: DiscoveredDevice, v: DiscoveredDevice['map_visibility']) => {
    setBusy(d.id);
    await supabase.from('net_devices').update({ map_visibility: v }).eq('id', d.id);
    setBusy(null);
    onChanged();
  };
  const linkService = async (d: DiscoveredDevice, serviceId: string) => {
    setBusy(d.id);
    await supabase.from('net_devices').update({ service_id: serviceId || null }).eq('id', d.id);
    if (serviceId && d.mac_address) {
      // El servicio "absorbe" la MAC si no tenía una cargada
      await supabase.from('services').update({ mac_address: d.mac_address }).eq('id', serviceId).is('mac_address', null);
    }
    setBusy(null);
    onChanged();
  };

  return (
    <div className="mb-3 bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-2.5 border-b border-slate-100 text-xs text-slate-500">
        Lo que ve el router (LLDP/CDP). En el mapa aparece solo la infraestructura (routers, switches, APs) y lo que marques
        para mostrar. Si un equipo es un servicio del catálogo, vinculalo: el nodo pasa a ser el del servicio y toma su MAC.
        {site && (
          <label className="mt-2 flex items-center gap-2 text-slate-700 cursor-pointer w-fit">
            <input type="checkbox" checked={!!site.keep_lan_hosts} onChange={toggleKeepLan} />
            <span>
              Guardar también los equipos de la LAN de <b>{site.name}</b> (PCs, servers, NAS, teléfonos: IP, MAC, puerto y última vez visto)
              <span className="text-slate-400"> · se suman con cada reporte del router y no se borran; apagado, el mapa usa solo el último reporte</span>
            </span>
          </label>
        )}
      </div>
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-left text-slate-500">
            <tr>
              <th className="px-3 py-2 font-semibold">Equipo</th>
              <th className="px-3 py-2 font-semibold">Tipo</th>
              <th className="px-3 py-2 font-semibold">IP / MAC</th>
              <th className="px-3 py-2 font-semibold">En el mapa</th>
              <th className="px-3 py-2 font-semibold">Servicio</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sorted.map(d => {
              const unnamed = !d.name || d.name.toUpperCase() === (d.mac_address || '').toUpperCase();
              return (
                <tr key={d.id} className={busy === d.id ? 'opacity-50' : ''}>
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-800">{unnamed ? <span className="italic text-slate-400">Sin nombre</span> : d.name}</div>
                    {d.model && <div className="text-slate-400">{d.model}</div>}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{DEVICE_TYPE_LABEL[d.device_type] ?? d.device_type}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                    {d.ip_address || '—'}{d.raw_data?.lan_port ? <span className="text-slate-400"> · {d.raw_data.lan_port}</span> : null}<br />{d.mac_address}
                    {d.last_seen && <div className="font-sans text-slate-400">visto {relativeEs(d.last_seen)}</div>}
                  </td>
                  <td className="px-3 py-2">
                    <select value={d.map_visibility} onChange={e => setVisibility(d, e.target.value as DiscoveredDevice['map_visibility'])}
                      className="border border-slate-200 rounded px-1.5 py-1 bg-white">
                      <option value="auto">{INFRA_TYPES.has(d.device_type) ? 'Auto (se muestra)' : 'Auto (oculto)'}</option>
                      <option value="show">Mostrar</option>
                      <option value="hide">Ocultar</option>
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <select value={d.service_id ?? ''} onChange={e => linkService(d, e.target.value)}
                      className="border border-slate-200 rounded px-1.5 py-1 bg-white max-w-[12rem]">
                      <option value="">— ninguno —</option>
                      {services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
