import { netwatchDown, type RouterSecurity } from '../../lib/routerBaseline';
import { routerVpn, type NetPayload } from '../../lib/routerVpn';
import { timeAgo } from '../../lib/shareSummary';
import type { ShareServiceHeartbeat as ServiceHeartbeat } from '../../lib/shareColumns';

// VPN anotada como servicio (specifications.vpn): el estado sale del reporte de red del router
// que tiene ese peer de WireGuard (mk-network-report.rsc).
export type VpnSpec = { protocol?: string; peer?: string; access?: string; sites?: string };
/** Prueba de VPN que hace un servidor (system-health, $VPN_CHECKS) */
export type VpnCheck = { name?: string; host?: string; port?: number; ok?: boolean; ms?: number | null; from: string; at: string };
type WgPeerReport = { name?: string; comment?: string; disabled?: boolean; last_handshake_s?: number };

export function VpnTunnelStatus({ vpn, net, checks }: { vpn: VpnSpec; net: ServiceHeartbeat[]; checks: VpnCheck[] }) {
  // Prueba desde un servidor del cliente hacia la IP de acceso de esta VPN ("Escritorio remoto a 10.10.10.1")
  const accessIp = (vpn.access ?? '').match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)?.[0];
  const check = accessIp ? checks.find(c => c.host === accessIp) : undefined;
  const checkLine = check && (
    <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
      <span className={`w-2 h-2 rounded-full shrink-0 ${check.ok ? 'bg-emerald-500' : 'bg-red-500'}`} />
      <span>Prueba desde {check.from}: {check.ok ? `responde${check.ms != null ? ` en ${check.ms} ms` : ''}` : 'sin respuesta'}</span>
      <span className="text-gray-400">(revisado {timeAgo(check.at)})</span>
    </div>
  );
  // El reporte más nuevo que trae ese peer
  let found: { peer: WgPeerReport; at: string; everyH: number } | null = null;
  for (const hb of net) {
    const pl = hb.payload as Record<string, unknown> | null;
    const wgs = (pl?.wireguard ?? []) as { peers?: WgPeerReport[] }[];
    const peer = wgs.flatMap(w => w.peers ?? []).find(p => !p.disabled && vpn.peer && (p.name === vpn.peer || (p.comment ?? '').toLowerCase().startsWith(vpn.peer.toLowerCase())));
    if (peer) { found = { peer, at: hb.received_at, everyH: (Number(pl?.report_interval_s) || 8 * 3600) / 3600 }; break; }
  }
  const hs = found?.peer.last_handshake_s ?? -1;
  // Reporte más viejo que 1,5 veces el intervalo del router: no se sabe el estado actual del router
  const staleH = found ? Math.round((Date.now() - new Date(found.at).getTime()) / 3_600_000) : 0;
  if (found && staleH > Math.max(3, found.everyH * 1.5)) {
    return (
      <div className="mt-3 space-y-1">
        <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
          <span className="w-2 h-2 rounded-full shrink-0 bg-gray-300 dark:bg-gray-600" />
          <span>Estado del túnel sin actualizar (último dato hace {staleH} h)</span>
        </div>
        {checkLine}
        {vpn.access && <div className="text-xs text-gray-500 dark:text-gray-400">Acceso: <span className="font-mono text-gray-700 dark:text-gray-300">{vpn.access}</span></div>}
      </div>
    );
  }
  const up = found && hs >= 0 && hs <= 300;
  const ago = (sec: number) => sec < 120 ? `${sec} s` : sec < 7200 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} h`;
  const color = !found ? 'bg-gray-300 dark:bg-gray-600' : up ? 'bg-emerald-500' : 'bg-red-500';
  const text = !found ? 'Monitoreo del túnel en preparación'
    : up ? `Túnel conectado · último contacto hace ${ago(hs)}`
    : hs < 0 ? 'Túnel sin conexión' : `Túnel sin conexión hace ${ago(hs)}`;
  return (
    <div className="mt-3 space-y-1">
      <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
        <span className={`w-2 h-2 rounded-full shrink-0 ${color}`} />
        <span>{text}</span>
        {found && <span className="text-gray-400">(revisado {timeAgo(found.at)})</span>}
      </div>
      {checkLine}
      {(vpn.protocol || vpn.sites) && (
        <div className="text-xs text-gray-500 dark:text-gray-400">{[vpn.protocol, vpn.sites].filter(Boolean).join(' · ')}</div>
      )}
      {vpn.access && <div className="text-xs text-gray-500 dark:text-gray-400">Acceso: <span className="font-mono text-gray-700 dark:text-gray-300">{vpn.access}</span></div>}
    </div>
  );
}

// VPN del router (mk-network-report): cada sede remota con el túnel que está en uso (WireGuard o IPsec) y el
// que queda de respaldo, y cuántos equipos tienen acceso remoto por WireGuard. Sale del último reporte.
export function RouterVpnSummary({ serviceId, net }: { serviceId: string; net: ServiceHeartbeat[] }) {
  const hb = net.find(h => {
    if (h.service_id !== serviceId) return false;
    const pl = h.payload as NetPayload | null;
    return !!(pl?.wireguard?.length || pl?.ipsec_policies?.length);
  });
  if (!hb) return null;
  const pl = hb.payload as NetPayload & { report_interval_s?: number };
  const { links, remote } = routerVpn(pl);
  if (!links.length && !remote.total) return null;
  const everyH = (Number(pl.report_interval_s) || 8 * 3600) / 3600;
  const staleH = Math.round((Date.now() - new Date(hb.received_at).getTime()) / 3_600_000);
  const stale = staleH > Math.max(3, everyH * 1.5);
  const kind = (k: 'wireguard' | 'ipsec') => k === 'wireguard' ? 'WireGuard' : 'IPsec';
  return (
    <div className="mt-3 space-y-1">
      <p className="text-[11px] font-medium text-gray-500 dark:text-gray-400">VPN entre sedes</p>
      {links.map(l => {
        const generic = !l.name || /^ipsec$/i.test(l.name);
        const backup = l.inUse === 'wireguard' && l.ipsec ? 'IPsec de respaldo'
          : l.inUse === 'ipsec' && l.wg ? `WireGuard de respaldo${l.wg.up ? '' : ' (sin conexión)'}` : null;
        const color = stale || !l.inUse ? 'bg-gray-300 dark:bg-gray-600' : l.ok ? 'bg-emerald-500' : 'bg-red-500';
        const text = !l.inUse ? 'sin túnel activo'
          : l.ok ? `conectada por ${kind(l.inUse)}` : `sin conexión (${kind(l.inUse)})`;
        return (
          <div key={l.network} className="flex items-start gap-2 text-xs text-gray-600 dark:text-gray-400">
            <span className={`mt-1 w-2 h-2 rounded-full shrink-0 ${color}`} />
            <span className="min-w-0">
              <span className="text-gray-800 dark:text-gray-200">{generic ? l.network : l.name}</span>
              {!generic && <span className="font-mono text-[10px] text-gray-400"> {l.network}</span>}
              <span> · {text}</span>
              {backup && <span className="text-gray-400"> · {backup}</span>}
            </span>
          </div>
        );
      })}
      {remote.total > 0 && (
        <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
          <span className={`w-2 h-2 rounded-full shrink-0 ${remote.connected ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'}`} />
          <span>Acceso remoto por WireGuard: {remote.total} {remote.total === 1 ? 'equipo' : 'equipos'}{remote.connected ? ` · ${remote.connected} conectado${remote.connected === 1 ? '' : 's'} ahora` : ''}</span>
        </div>
      )}
      <div className="text-[11px] text-gray-400">{stale ? `Sin actualizar (último dato hace ${staleH} h)` : `Revisado ${timeAgo(hb.received_at)}`}</div>
    </div>
  );
}

// Seguridad del router (mk-network-report 1.3.0+): un resumen para el cliente, sin detalles técnicos
export function RouterSecuritySummary({ serviceId, net }: { serviceId: string; net: ServiceHeartbeat[] }) {
  const hb = net.find(h => h.service_id === serviceId && (h.payload as Record<string, unknown> | null)?.security);
  if (!hb) return null;
  const sec = (hb.payload as { security: RouterSecurity }).security;
  const vpn = sec.vpn_servers ?? {};
  const pptpPorts = (sec.fw_ports ?? []).filter(p => String(p.port ?? '').split(',').includes('1723'));
  const vpnProtected = !vpn.pptp || (pptpPorts.length > 0 && pptpPorts.every(p => !!p.only_from) && !!sec.pptp_bruteforce);
  const watched = (sec.netwatch ?? []).filter(n => !n.disabled);
  const down = netwatchDown(sec);
  const internet = watched.find(n => /internet|gateway/i.test(n.comment ?? ''));
  const line = (ok: boolean, text: string) => (
    <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
      <span className={`w-2 h-2 rounded-full shrink-0 ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />
      <span>{text}</span>
    </div>
  );
  return (
    <div className="mt-3 space-y-1">
      {line(!!sec.drop_wan, sec.drop_wan ? 'Firewall protegiendo la red' : 'Firewall en revisión por Cenas IT')}
      {vpn.pptp && line(vpnProtected, vpnProtected
        ? 'VPN de acceso remoto protegida (solo desde Uruguay, con bloqueo de intentos)'
        : 'VPN de acceso remoto: protección en curso')}
      {(sec.blocked_ips ?? 0) > 0 && line(true, `${sec.blocked_ips} ${sec.blocked_ips === 1 ? 'dirección bloqueada' : 'direcciones bloqueadas'} ahora por intentos de acceso`)}
      {watched.length > 0 && line(down.length === 0, down.length === 0
        ? `Conexión vigilada cada 10 s: ${internet ? 'Internet y ' : ''}${watched.length - (internet ? 1 : 0)} equipos responden`
        : `Sin respuesta ahora: ${down.map(n => n.comment || n.host).join(', ')}`)}
      <div className="text-[11px] text-gray-400">Revisado {timeAgo(hb.received_at)}</div>
    </div>
  );
}
