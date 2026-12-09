import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { deviceHealth, type Check, type Level } from '../lib/deviceHealth';

// Red → Equipos: un solo tablero por cliente, una fila por equipo. El cruce lo hace la base (client_devices):
// por MAC (agente 2.1.6 ↔ router ↔ Wi-Fi), por nombre (agente, DHCP, ManageEngine, Entra, NAS) y, si no hay otra,
// por IP. Acá se suma lo que es solo de esta vista: qué es cada cosa (servicios del catálogo, tipo del router,
// máquina virtual), el Office del agente, a qué carpetas del NAS entra cada usuario, y los avisos:
// cuentas del NAS compartidas o sin uso, PCs sin agente, el usuario guardado en la PC que no coincide con el del NAS.

type Dev = {
  device_key: string; name: string | null; name_from: string | null; hostname: string | null; macs: string[]; ips: string[];
  sources: string[]; win_user: string | null; m365_user: string | null; nas_saved: string | null; nas_users: string[];
  device_type: string | null; port: string | null; service_id: string | null; last_seen: string | null; in_network: boolean;
  managengine: boolean; entra: boolean;
};
type SvcInfo = { id: string; name: string; vmHost: string | null };
type AclUser = { name: string };
type AclShare = { smb_name?: string; folder_name?: string; users?: { name: string; access: string }[] };
type Row = {
  key: string; ips: string[]; macs: string[]; name: string; nameFrom: string; port: string; seen: string | null;
  winUser: string; office: string; savedNas: string; nasUsers: string[]; sources: string[];
  flags: string[]; inNetwork: boolean;
  /** Semáforo con lo que reporta el agente; null si no tiene agente */
  health: { level: Level; checks: Check[] } | null;
  /** PC Windows que el NAS o el router ven en la oficina y no tiene nuestro agente */
  noAgent: boolean;
  /** ManageEngine: true = tiene el agente (CSV de ME o reporta el device-report); false = PC Windows sin agente */
  me: boolean | null;
  /** Qué es: servicio del catálogo (NAS, servidor, VM y su host), tipo que reconoce el router o MAC virtual */
  kind: string;
};

const ipNum = (ip: string) => ip.split('.').reduce((n, x) => n * 256 + (parseInt(x) || 0), 0);
const portLabel = (p?: string | null) => !p ? '' : p === 'bridge' ? 'Wi-Fi del router' : /^ether|^sfp/.test(p) ? `Cable · ${p}` : p;
const TYPE_LABEL: Record<string, string> = { phone: 'Teléfono IP', ap: 'Access Point', google_wifi: 'Access Point', router: 'Router', mikrotik: 'Router',
  switch_managed: 'Switch', switch_unmanaged: 'Switch', server: 'Servidor', nvr: 'NVR (cámaras)', firewall: 'Firewall', workstation: 'PC' };
// MAC de máquina virtual: VMware, Hyper-V, Proxmox/QEMU, VirtualBox
const virtualMac = (mac: string) => /^(00:0C:29|00:50:56|00:05:69|00:15:5D|BC:24:11|52:54:00|08:00:27)/i.test(mac);
const daysAgo = (iso: string | null) => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null;
const SOURCE_LABEL: Record<string, string> = { agente: 'agente', router: 'router', wifi: 'Wi-Fi', manageengine: 'ManageEngine', entra: 'Entra', nas: 'NAS' };

export function NetworkInventoryView() {
  const [clients, setClients] = useState<{ id: string; company_name: string }[]>([]);
  const [clientId, setClientId] = useState('');
  const [devs, setDevs] = useState<Dev[]>([]);
  const [office, setOffice] = useState<Map<string, string>>(new Map());
  const [health, setHealth] = useState<Map<string, { level: Level; checks: Check[] }>>(new Map());
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [acl, setAcl] = useState<{ at: string; users: AclUser[]; shares: AclShare[] } | null>(null);
  const [hasMe, setHasMe] = useState(false);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [onlyNoMe, setOnlyNoMe] = useState(false);
  // Servicios del catálogo por IP (system-health) y por equipo de red asociado (net_devices.service_id)
  const [svcByIp, setSvcByIp] = useState<Map<string, SvcInfo>>(new Map());
  const [svcById, setSvcById] = useState<Map<string, SvcInfo>>(new Map());

  useEffect(() => {
    (async () => {
      // Clientes con router que guarda los equipos de la LAN o con agentes
      const [{ data: cl }, { data: sites }, { data: dr }] = await Promise.all([
        supabase.from('clients').select('id, company_name').order('company_name'),
        supabase.from('sites').select('client_id').eq('keep_lan_hosts', true),
        supabase.from('device_reports').select('client_id'),
      ]);
      const ok = new Set([...(sites ?? []), ...(dr ?? [])].map((r: { client_id: string }) => r.client_id));
      const list = ((cl ?? []) as { id: string; company_name: string }[]).filter(c => ok.has(c.id));
      setClients(list);
      setClientId(list.find(c => /cristar/i.test(c.company_name))?.id ?? list[0]?.id ?? '');
    })();
  }, []);

  useEffect(() => {
    if (!clientId) return;
    (async () => {
      setLoading(true);
      const { data: svcs } = await supabase.from('services').select('id, name, business_name, specifications').eq('client_id', clientId);
      const svcList = (svcs ?? []) as { id: string; name: string; business_name: string | null; specifications: Record<string, unknown> | null }[];
      const byId = new Map<string, SvcInfo>(svcList.map(x => [x.id, { id: x.id, name: x.business_name || x.name, vmHost: null }]));
      for (const x of svcList) {
        const h = String(x.specifications?.vm_host_id ?? '');
        if (h && byId.has(h)) byId.get(x.id)!.vmHost = byId.get(h)!.name;
      }
      setSvcById(byId);
      const ids = svcList.map(x => x.id);
      const [{ data: sh }, { data: cd }, { data: dr }, { data: snaps }, { data: meImp }] = await Promise.all([
        ids.length ? supabase.from('service_heartbeats').select('service_id, payload, received_at')
          .in('service_id', ids).eq('source', 'system-health')
          .gte('received_at', new Date(Date.now() - 3 * 86_400_000).toISOString()).order('received_at', { ascending: false }).limit(500) : Promise.resolve({ data: [] }),
        supabase.rpc('client_devices', { p_client: clientId }),
        supabase.from('device_reports').select('hostname, office, office_license, reported_at, hardware').eq('client_id', clientId),
        ids.length ? supabase.from('service_acl_snapshots').select('generated_at, snapshot').in('service_id', ids).order('generated_at', { ascending: false }).limit(20) : Promise.resolve({ data: [] }),
        supabase.from('inventory_imports').select('id').eq('client_id', clientId).eq('type', 'managengine').limit(1),
      ]);
      const byIp = new Map<string, SvcInfo>();
      for (const h of (sh ?? []) as { service_id: string; payload: { local_ip?: string; local_ips?: string[] } | null }[]) {
        for (const ip of [h.payload?.local_ip, ...(h.payload?.local_ips ?? [])]) if (ip && !byIp.has(ip) && byId.has(h.service_id)) byIp.set(ip, byId.get(h.service_id)!);
      }
      setSvcByIp(byIp);
      setDevs((cd ?? []) as Dev[]);
      setOffice(new Map(((dr ?? []) as { hostname: string; office: string | null; office_license: { product?: string; state?: string } | null }[])
        .map(d => [d.hostname.toUpperCase(), [d.office_license?.product ?? d.office, d.office_license?.state].filter(Boolean).join(' · ')])));
      setHealth(new Map(((dr ?? []) as { hostname: string; reported_at: string; hardware: { os_build?: string; last_boot?: string; disk_free_gb?: number; disk_total_gb?: number; antivirus?: string } | null }[]).map(d => [d.hostname.toUpperCase(),
        deviceHealth({ last: d.reported_at, os_build: d.hardware?.os_build, last_boot: d.hardware?.last_boot,
          disk_free_gb: d.hardware?.disk_free_gb, disk_total_gb: d.hardware?.disk_total_gb, antivirus: d.hardware?.antivirus ?? null })])));
      setHasMe(!!meImp?.length);
      // El reporte del NAS: el más nuevo que tenga usuarios con historial de conexiones (el del OMV)
      const s = ((snaps ?? []) as { generated_at: string; snapshot: { users?: (AclUser & { login_history?: unknown; active_sessions?: unknown })[]; shares?: AclShare[] | string } }[])
        .find(x => Array.isArray(x.snapshot?.users) && x.snapshot.users.some(u => u.login_history || u.active_sessions));
      if (s) {
        const shares = typeof s.snapshot.shares === 'string' ? JSON.parse(s.snapshot.shares) : (s.snapshot.shares ?? []);
        setAcl({ at: s.generated_at, users: s.snapshot.users ?? [], shares });
      } else setAcl(null);
      setLoading(false);
    })();
  }, [clientId]);

  const { rows, unusedNas, sharedNas, accessByUser, entraNoMe } = useMemo(() => {
    // Google Wifi en modo router (NAT) reparte 192.168.86.x: lo que está ahí el MikroTik no lo ve
    const hasGoogle = devs.some(d => d.device_type === 'google_wifi');
    const rows: Row[] = devs.map(d => {
      const svc = (d.service_id && svcById.get(d.service_id)) || d.ips.map(ip => svcByIp.get(ip)).find(Boolean);
      let kind = svc ? (svc.vmHost ? `VM en ${svc.vmHost}` : 'Servicio del catálogo') : (d.device_type && TYPE_LABEL[d.device_type]) || '';
      if (d.macs.some(virtualMac) && !kind.startsWith('VM')) kind = kind ? `${kind} · máquina virtual` : 'Máquina virtual';
      const behindNat = hasGoogle && d.ips.length > 0 && d.ips.every(ip => ip.startsWith('192.168.86.'));
      const r: Row = {
        key: d.device_key, ips: d.ips, macs: d.macs,
        name: svc?.name ?? d.name ?? '', nameFrom: svc ? 'catálogo' : d.name_from ?? '',
        port: portLabel(d.port), seen: d.last_seen, winUser: d.win_user ?? '',
        office: d.hostname ? office.get(d.hostname.toUpperCase()) ?? '' : '',
        savedNas: d.nas_saved ?? '', nasUsers: d.nas_users, sources: d.sources, flags: [], inNetwork: d.in_network, me: null, kind,
        health: d.hostname ? health.get(d.hostname.toUpperCase()) ?? null : null, noAgent: false,
      };
      if (r.savedNas && r.nasUsers.length && !r.nasUsers.some(n => n.toLowerCase() === r.savedNas.toLowerCase().split('\\').pop()))
        r.flags.push(`guarda "${r.savedNas}" pero entra al NAS como ${r.nasUsers.join(', ')}`);
      if (behindNat) r.flags.push('detrás del Google Wifi en modo router (NAT): el MikroTik no lo ve ni lo filtra; pasar el Google Wifi a modo puente');
      if (r.nasUsers.length > 1) r.flags.push('varios usuarios del NAS desde este equipo');
      if (!r.inNetwork && d.sources.includes('nas') && !d.sources.some(x => x === 'agente' || x === 'manageengine' || x === 'entra'))
        r.flags.push('no está en la red ahora (visto solo en el NAS)');
      // PC Windows = tiene agente, entra al NAS por SMB, o está en ManageEngine / Entra ID (y no es un servicio del catálogo)
      const isWindows = !kind && d.sources.some(x => x === 'agente' || x === 'nas' || x === 'entra' || x === 'manageengine');
      if (isWindows) r.me = d.managengine;
      // En la oficina sin agente: el router lo ve ahora o entra a las carpetas del NAS. No sabemos si tiene Windows
      // al día, antivirus ni parches: es lo primero a resolver (instalar el agente de ManageEngine o revisar por qué no reporta)
      if (isWindows && !d.sources.includes('agente') && (r.inNetwork || d.sources.includes('nas'))) r.noAgent = true;
      if (behindNat) { r.inNetwork = true; r.port = r.port || 'Wi-Fi del Google Wifi (NAT)'; }
      return r;
    });
    const byNas = new Map<string, number>();
    for (const r of rows) for (const u of r.nasUsers) byNas.set(u, (byNas.get(u) ?? 0) + 1);
    const access = new Map<string, string[]>();
    for (const s of acl?.shares ?? []) for (const u of s.users ?? []) {
      const list = access.get(u.name) ?? [];
      list.push(`${s.smb_name ?? s.folder_name}${/write/.test(u.access) ? '' : ' (lectura)'}`);
      access.set(u.name, list);
    }
    const firstIp = (r: Row) => r.ips[0] ? ipNum(r.ips[0]) : Number.MAX_SAFE_INTEGER;
    return {
      rows: rows.sort((a, b) => Number(b.inNetwork) - Number(a.inNetwork) || firstIp(a) - firstIp(b) || a.name.localeCompare(b.name)),
      unusedNas: (acl?.users ?? []).filter(u => !byNas.has(u.name)).map(u => u.name),
      // Compartida = la misma cuenta en varios equipos distintos (ya no por IP: una PC con cable y Wi-Fi es un equipo)
      sharedNas: [...byNas.entries()].filter(([, n]) => n > 1).map(([user, n]) => ({ user, n })),
      accessByUser: access,
      // Equipos de Entra ID que no tienen ManageEngine (aunque hoy no estén en la red)
      entraNoMe: devs.filter(d => d.entra && !d.managengine).map(d => d.name ?? d.device_key).sort(),
    };
  }, [devs, office, health, acl, svcByIp, svcById]);

  const issue = (r: Row) => r.noAgent || (r.health?.level ?? 'ok') !== 'ok';
  const noAgentRows = rows.filter(r => r.noAgent);
  const filtered = rows.filter(r => !onlyNoMe || r.me === false).filter(r => !onlyIssues || issue(r)).filter(r => !q || [...r.ips, ...r.macs, r.name, r.winUser, r.kind, ...r.nasUsers].some(x => x.toLowerCase().includes(q.toLowerCase())));
  const aclAge = acl ? daysAgo(acl.at) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <select value={clientId} onChange={e => setClientId(e.target.value)} className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white">
          {clients.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
        </select>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar IP, equipo, usuario…"
          className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white w-56" />
        <span className="text-xs text-slate-500">
          {rows.filter(r => r.inNetwork).length} en la red · {rows.filter(r => r.sources.includes('agente')).length} con agente · {rows.length} equipos en total
          {acl ? ` · reporte del NAS del ${new Date(acl.at).toLocaleDateString('es-UY')}` : ' · sin reporte de usuarios del NAS'}
        </span>
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={onlyNoMe} onChange={e => setOnlyNoMe(e.target.checked)} />
          Solo PCs sin ManageEngine ({rows.filter(r => r.me === false).length})
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={onlyIssues} onChange={e => setOnlyIssues(e.target.checked)} />
          Solo con problemas ({rows.filter(issue).length})
        </label>
        {!hasMe && <span className="text-xs text-slate-400">sin CSV de ManageEngine: cuenta solo las que tienen el device-report</span>}
        {aclAge !== null && aclAge > 7 && <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">el reporte del NAS tiene {aclAge} días: volver a correrlo</span>}
      </div>

      {(unusedNas.length > 0 || sharedNas.length > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          {sharedNas.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 text-sm">
              <p className="font-semibold text-slate-800">Cuentas del NAS usadas en varios equipos</p>
              <p className="text-xs text-slate-500 mb-2">Una misma cuenta compartida: no se sabe quién modificó o borró un archivo.</p>
              <p className="text-slate-700">{sharedNas.map(s => `${s.user} (${s.n} equipos)`).join(' · ')}</p>
            </div>
          )}
          {unusedNas.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 text-sm">
              <p className="font-semibold text-slate-800">Cuentas del NAS sin conexiones registradas</p>
              <p className="text-xs text-slate-500 mb-2">Posibles cuentas viejas para dar de baja (revisar antes: algunas son de servicio, como el escáner o los respaldos).</p>
              <p className="text-slate-700">{unusedNas.join(' · ')}</p>
            </div>
          )}
        </div>
      )}

      {noAgentRows.length > 0 && (
        <div className="bg-white border border-red-200 rounded-xl p-4 text-sm">
          <p className="font-semibold text-red-700">En la oficina, sin agente ({noAgentRows.length})</p>
          <p className="text-xs text-slate-500 mb-2">El NAS o el router los ven, pero no reportan: no sabemos si tienen Windows al día, antivirus ni parches. Solo para nosotros: el cliente no lo ve.</p>
          <p className="text-slate-700 font-mono text-xs">{noAgentRows.map(r => `${r.name || r.ips[0] || r.key}${r.me ? ' (en ManageEngine: no corre el device-report)' : ''}`).join(' · ')}</p>
        </div>
      )}

      {entraNoMe.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 text-sm">
          <p className="font-semibold text-slate-800">En Entra ID pero sin ManageEngine ({entraNoMe.length})</p>
          <p className="text-xs text-slate-500 mb-2">Registrados en Microsoft 365 y sin el agente: instalarlo, o dar de baja el registro si el equipo ya no existe.</p>
          <p className="text-slate-700 font-mono text-xs">{entraNoMe.join(' · ')}</p>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        {loading ? <div className="flex justify-center py-12"><div className="animate-spin rounded-full h-7 w-7 border-b-2 border-sky-600" /></div> : (
          <table className="w-full text-left text-sm">
            <thead><tr className="text-xs text-slate-400 uppercase tracking-wide">
              <th className="px-3 py-2">IP / MAC</th><th className="px-3 py-2">Equipo</th><th className="px-3 py-2">Conexión</th>
              <th className="px-3 py-2">Usuario Windows</th><th className="px-3 py-2">Usuario del NAS · carpetas</th><th className="px-3 py-2">Office</th>
            </tr></thead>
            <tbody>
              {filtered.map(r => (
                <tr key={r.key} className={`border-t border-slate-50 align-top ${r.inNetwork ? '' : 'opacity-60'}`}>
                  <td className="px-3 py-2">
                    {r.ips.length ? r.ips.map(ip => <p key={ip} className="font-mono text-slate-700">{ip}</p>) : <p className="text-slate-300">—</p>}
                    {r.macs.map(m => <p key={m} className="font-mono text-[11px] text-slate-400">{m}</p>)}
                  </td>
                  <td className="px-3 py-2">
                    <p className="font-medium text-slate-800">{r.name || <span className="text-slate-300">—</span>}</p>
                    {r.kind && <p className="text-[11px] font-medium text-sky-700">{r.kind}</p>}
                    {r.nameFrom && <p className="text-[11px] text-slate-400">según {r.nameFrom}</p>}
                    <p className="text-[11px] text-slate-400">visto por: {r.sources.map(x => SOURCE_LABEL[x] ?? x).join(' · ')}</p>
                    {r.me === true && <p className="text-[11px] text-emerald-700">✓ ManageEngine</p>}
                    {r.me === false && <p className="text-[11px] text-red-600">✕ sin agente de ManageEngine</p>}
                    {r.noAgent && <p className="text-[11px] font-medium text-red-600">● en la oficina, sin agente</p>}
                    {r.health && (
                      <div className="mt-0.5">
                        {r.health.checks.filter(c => c.level !== 'ok').map(c => (
                          <p key={c.key} className={`text-[11px] ${c.level === 'bad' ? 'text-red-600' : 'text-amber-700'}`}>● {c.label}: {c.text}</p>
                        ))}
                        {r.health.level === 'ok' && <p className="text-[11px] text-emerald-700">● al día</p>}
                      </div>
                    )}
                    {r.flags.map(f => <p key={f} className="text-[11px] text-amber-700">⚠ {f}</p>)}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{r.port || <span className="text-slate-300">{r.inNetwork ? '—' : 'no está en la red'}</span>}
                    {r.seen && <p className="text-[11px] text-slate-400">visto {new Date(r.seen).toLocaleDateString('es-UY')}</p>}</td>
                  <td className="px-3 py-2 text-slate-600">{r.winUser || <span className="text-slate-300">—</span>}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {r.nasUsers.length ? r.nasUsers.map(n => (
                      <div key={n}>
                        <span className="font-medium">{n}</span>
                        {!!accessByUser.get(n)?.length && <p className="text-[11px] text-slate-400">{accessByUser.get(n)!.join(', ')}</p>}
                      </div>
                    )) : r.savedNas ? <span className="text-xs text-slate-500">guardado en la PC: {r.savedNas}</span> : <span className="text-slate-300">—</span>}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">{r.office || <span className="text-slate-300">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
