// VPN de un router MikroTik según su reporte de red (mk-network-report.rsc): los túneles entre sedes por red remota,
// con cuál está en uso (WireGuard o IPsec) y cuál queda de respaldo, más el acceso remoto por WireGuard.
// En RouterOS una política IPsec activa se aplica antes que las rutas: si la política de una red está habilitada,
// esa red va por IPsec aunque haya un túnel WireGuard; deshabilitada, va por WireGuard (la ruta) y el IPsec
// queda armado como respaldo. Por eso alcanza con lo que manda el script, sin leer la tabla de rutas.
//
// Migración IPsec→WireGuard de una sede (spoke): además de deshabilitar la política IPsec y agregar la ruta a la
// LAN remota por el túnel, el spoke DEBE enmascarar su LAN contra la IP del túnel, o el RDP/tráfico no vuelve.
//   /ip firewall nat add chain=srcnat action=masquerade out-interface=wg-regional comment="WG Regional: salir con IP del túnel"
// Sin esa regla la PC sale con su IP real (ej. 192.168.10.61); la respuesta del servidor remoto llega al spoke como
// un paquete a reenviar (wg-regional→LAN) y se pierde (se ve SEEN-REPLY en conntrack pero nunca sale al bridge).
// Con la regla, la PC sale como la IP del túnel (ej. 10.10.10.2) y la respuesta vuelve dirigida al propio spoke, que
// la des-NATea localmente. Es el patrón correcto hub-spoke y permite migrar sin cambiar la IP destino en los clientes.
// Carral (192.168.10.0/24 → SRV-MEMORY 192.168.88.150) quedó así el 2026-12-14, con los 25 PCs apuntando igual a 88.150.
//
// El masquerade es SIMÉTRICO: para el acceso inverso (hub LBBV → LAN del sitio, ej. imprimir en una impresora de
// Carral desde un server de LBBV) el hub también debe enmascarar su LAN contra la IP del túnel al salir hacia los sitios:
//   /ip firewall nat add chain=srcnat action=masquerade out-interface=wg-sitios comment="WG Sitios: salir con IP del túnel"
// OJO con el orden: esa regla debe ir ARRIBA de la exclusión de NAT que quedó de IPsec (un srcnat action=accept
// src=192.168.88.0/24 dst=<LAN del sitio>, ej. "ipsec out estudio contable"). Si queda debajo, el accept corta el
// srcnat y el tráfico sale sin enmascarar hacia el sitio (se ve en conntrack reply-dst = IP real del server, no la del
// túnel) y no vuelve. Con la regla arriba, el sitio ve el origen como 10.10.10.1 y responde por el túnel.
// Mismo par de reglas (spoke out-interface=wg-regional + hub out-interface=wg-sitios, arriba del accept IPsec) aplica
// para migrar un sitio a WireGuard.
//
// Damaso NO se migra a WireGuard (2026-12-14): su central telefónica (Grandstream UCM en 192.168.0.10) tiene VoIP
// que cruza el túnel — un nodo de LBBV (192.168.88.30) registra SIP (5060/tcp) contra 0.10 y hay un flujo grande en
// 192.168.88.30:3066. Hoy funciona porque IPsec NO enmascara (IPs reales). Con WG+masquerade la central vería los
// extremos como 10.10.10.1/10.10.10.3 y se rompería el registro y, sobre todo, el audio RTP (que suele ir directo
// entre teléfonos, no por la central, así que una excepción de NAT solo para 0.10↔88.30 no alcanza). Por eso Damaso
// queda en IPsec. Quien necesite velocidad puede apuntar el RDP a 10.10.10.1 (va por WG vía el dst-nat a 88.150, no
// toca la VoIP porque no matchea 88.0/24). El RB3011 + ventana de prueba es el momento para reevaluarlo.

export type WgPeer = {
  name?: string; comment?: string; disabled?: boolean; endpoint?: string; allowed_address?: string;
  last_handshake_s?: number; watched?: boolean; up?: boolean;
};
export type WgIface = { name?: string; address?: string; disabled?: boolean; running?: boolean; peers?: WgPeer[] };
export type IpsecPeer = { name?: string; address?: string; disabled?: boolean; established?: boolean };
export type IpsecPolicy = { peer?: string; dst_address?: string; src_address?: string; disabled?: boolean; ph2_state?: string; comment?: string };
export type NetPayload = { wireguard?: WgIface[]; ipsec_peers?: IpsecPeer[]; ipsec_policies?: IpsecPolicy[]; lans?: { network?: string }[] };

export type VpnLink = {
  network: string;
  name: string;
  inUse: 'wireguard' | 'ipsec' | null;
  ok: boolean;                       // el que está en uso anda
  wg?: { up: boolean; handshakeS: number; peer: string };
  ipsec?: { enabled: boolean; established: boolean; peer: string };
};
export type RemoteAccess = { total: number; connected: number };

const HANDSHAKE_OK_S = 300;   // WireGuard renueva el handshake cada 2 min si hay tráfico o keepalive
const isGeneric = (s: string) => !s || /^(ipsec|peer\d*|peer\/?)$/i.test(s);
const cleanName = (s?: string) => String(s ?? '').replace(/\[monitor\]/ig, '').trim();
// "10.10.10.3/24" → "10.10.10.0/24" (la red del propio túnel no es una sede)
function netOf(cidr?: string): string | null {
  const m = String(cidr ?? '').match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/);
  if (!m) return null;
  const bits = Number(m[5]);
  const ip = ((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + +m[4];
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  const n = (ip & mask) >>> 0;
  return `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}/${bits}`;
}

export function routerVpn(p: NetPayload | null | undefined): { links: VpnLink[]; remote: RemoteAccess } {
  const links = new Map<string, VpnLink>();
  const remote: RemoteAccess = { total: 0, connected: 0 };
  const get = (network: string, name: string) => {
    const l = links.get(network) ?? { network, name, inUse: null, ok: false };
    if (isGeneric(l.name) && !isGeneric(name)) l.name = name;
    links.set(network, l);
    return l;
  };

  for (const iface of p?.wireguard ?? []) {
    if (iface.disabled) continue;
    const own = netOf(iface.address);
    for (const peer of iface.peers ?? []) {
      if (peer.disabled) continue;
      const nets = String(peer.allowed_address ?? '').split(/[;,]/).map(s => s.trim())
        .filter(s => /\/\d+$/.test(s) && !s.endsWith('/32') && netOf(s) !== own);
      const hs = Number(peer.last_handshake_s ?? -1);
      const up = hs >= 0 && hs <= HANDSHAKE_OK_S;
      // Sin redes detrás y sin endpoint: un celular o una notebook (acceso remoto), no una sede
      if (!nets.length && !peer.endpoint) { remote.total++; if (up) remote.connected++; continue; }
      for (const n of nets) {
        const l = get(netOf(n) ?? n, cleanName(peer.comment) || peer.name || '');
        l.wg = { up, handshakeS: hs, peer: cleanName(peer.comment) || peer.name || '' };
      }
    }
  }

  const peers = new Map((p?.ipsec_peers ?? []).map(x => [x.name ?? '', x]));
  // Una política cubre el tráfico de la LAN solo si sale de una red de la LAN del router. Las que salen de otra
  // red (ej. 10.0.0.0/24 → Damaso en LBBV) son otro enlace: no deciden por dónde va la LAN.
  const lans = new Set((p?.lans ?? []).map(l => netOf(l.network)).filter(Boolean));
  for (const pol of p?.ipsec_policies ?? []) {
    const dst = netOf(pol.dst_address);
    if (!dst || !pol.peer) continue;
    const src = netOf(pol.src_address);
    const network = !lans.size || !src || lans.has(src) ? dst : `${src} → ${dst}`;
    const peer = peers.get(pol.peer);
    if (peer?.disabled && pol.disabled) continue;          // peer viejo apagado del todo: no es un respaldo
    const l = get(network, pol.peer.replace(/^peer[/_-]?/i, ''));
    const enabled = !pol.disabled;
    const established = enabled && /established/i.test(pol.ph2_state ?? '');
    // Si hay más de una política para la misma red, manda la habilitada
    if (!l.ipsec || (enabled && !l.ipsec.enabled)) l.ipsec = { enabled, established, peer: pol.peer };
  }

  for (const l of links.values()) {
    if (l.ipsec?.enabled) { l.inUse = 'ipsec'; l.ok = l.ipsec.established; }
    else if (l.wg) { l.inUse = 'wireguard'; l.ok = l.wg.up; }
  }
  return { links: [...links.values()].sort((a, b) => a.name.localeCompare(b.name) || a.network.localeCompare(b.network)), remote };
}
