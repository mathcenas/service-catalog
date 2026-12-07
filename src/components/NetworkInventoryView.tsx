import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';

// Red → Equipos: un solo tablero por cliente que cruza, por IP:
//   - el router MikroTik (net_devices: lo que está en la red, MAC y puerto)
//   - el agente de las PCs (device_reports: nombre, usuario de Windows, usuario del NAS guardado, Office)
//   - el reporte de usuarios/permisos del NAS (service_acl_snapshots: qué usuario del NAS entra desde cada IP
//     y con qué nombre de máquina, y a qué carpetas tiene acceso)
// y marca lo que no cierra: cuentas del NAS compartidas o sin uso, PCs sin agente, el usuario guardado en la PC
// que no coincide con el que entra al NAS.

type NetDev = { ip_address: string | null; mac_address: string; name: string; device_type: string; last_seen: string | null; raw_data: { lan_port?: string; dhcp_host?: string; dhcp_comment?: string } | null; service_id: string | null };
type SvcInfo = { id: string; name: string; vmHost: string | null };
type DevRep = { hostname: string; ip: string | null; local_user: string | null; nas_user: string | null; office: string | null; office_license: { product?: string; state?: string } | null; reported_at: string };
type AclUser = { name: string; last_login?: string; login_history?: { ip: string; machine: string; timestamp: string }[]; active_sessions?: { ip: string; machine: string }[] };
type AclShare = { smb_name?: string; folder_name?: string; users?: { name: string; access: string }[] };
type Row = {
  ip: string; mac: string; name: string; nameFrom: string; port: string; seen: string | null;
  winUser: string; office: string; savedNas: string; nasUsers: { user: string; last: string; active: boolean }[];
  flags: string[]; inNetwork: boolean;
  /** ManageEngine: true = tiene el agente (CSV de ME o reporta el device-report); false = PC Windows sin agente */
  me: boolean | null;
  /** Qué es: servicio del catálogo (NAS, servidor, VM y su host), tipo que reconoce el router o MAC virtual */
  kind: string;
};

const ipNum = (ip: string) => ip.split('.').reduce((n, x) => n * 256 + (parseInt(x) || 0), 0);
const portLabel = (p?: string) => !p ? '' : p === 'bridge' ? 'Wi-Fi del router' : /^ether|^sfp/.test(p) ? `Cable · ${p}` : p;
// Nombre de equipo comparable: sin dominio y cortado a 15 caracteres (el NAS ve el nombre NetBIOS, que Windows corta
// a 15: "hp-labplantabaj" es "hp-labplantabaja")
const hostKey = (h: string) => (h || '').trim().toUpperCase().split('.')[0].slice(0, 15);
const TYPE_LABEL: Record<string, string> = { phone: 'Teléfono IP', ap: 'Access Point', google_wifi: 'Access Point', router: 'Router', mikrotik: 'Router',
  switch_managed: 'Switch', switch_unmanaged: 'Switch', server: 'Servidor', nvr: 'NVR (cámaras)', firewall: 'Firewall', workstation: 'PC' };
// MAC de máquina virtual: VMware, Hyper-V, Proxmox/QEMU, VirtualBox
const virtualMac = (mac: string) => /^(00:0C:29|00:50:56|00:05:69|00:15:5D|BC:24:11|52:54:00|08:00:27)/i.test(mac);
const daysAgo = (iso: string | null) => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null;

export function NetworkInventoryView() {
  const [clients, setClients] = useState<{ id: string; company_name: string }[]>([]);
  const [clientId, setClientId] = useState('');
  const [net, setNet] = useState<NetDev[]>([]);
  const [reps, setReps] = useState<DevRep[]>([]);
  const [acl, setAcl] = useState<{ at: string; users: AclUser[]; shares: AclShare[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [onlyNoMe, setOnlyNoMe] = useState(false);
  // Último CSV de ManageEngine y de Entra ID importados en el inventario (nombres de equipo)
  const [meHosts, setMeHosts] = useState<Set<string> | null>(null);
  const [entraHosts, setEntraHosts] = useState<string[]>([]);
  // Servicios del catálogo por IP (system-health) y por equipo de red asociado (net_devices.service_id)
  const [svcByIp, setSvcByIp] = useState<Map<string, SvcInfo>>(new Map());
  const [svcById, setSvcById] = useState<Map<string, SvcInfo>>(new Map());
  // Nombres puestos a mano por MAC en el tablero de Wi-Fi (celulares, impresoras…)
  const [macLabels, setMacLabels] = useState<Map<string, string>>(new Map());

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
      const { data: sh } = svcList.length ? await supabase.from('service_heartbeats').select('service_id, payload, received_at')
        .in('service_id', svcList.map(x => x.id)).eq('source', 'system-health')
        .gte('received_at', new Date(Date.now() - 3 * 86_400_000).toISOString()).order('received_at', { ascending: false }).limit(500) : { data: [] };
      const byIp = new Map<string, SvcInfo>();
      for (const h of (sh ?? []) as { service_id: string; payload: { local_ip?: string; local_ips?: string[] } | null }[]) {
        for (const ip of [h.payload?.local_ip, ...(h.payload?.local_ips ?? [])]) if (ip && !byIp.has(ip) && byId.has(h.service_id)) byIp.set(ip, byId.get(h.service_id)!);
      }
      setSvcByIp(byIp);
      const { data: wc } = await supabase.from('wifi_clients').select('mac, label, hostname').eq('client_id', clientId);
      setMacLabels(new Map(((wc ?? []) as { mac: string; label: string | null; hostname: string | null }[])
        .filter(w => w.label || w.hostname).map(w => [w.mac.toUpperCase(), (w.label || w.hostname)!])));
      const ids = (svcs ?? []).map((s: { id: string }) => s.id);
      const [{ data: nd }, { data: dr }, { data: snaps }] = await Promise.all([
        supabase.from('net_devices').select('ip_address, mac_address, name, device_type, last_seen, raw_data, service_id, sites!inner(client_id)').eq('sites.client_id', clientId),
        supabase.from('device_reports').select('hostname, ip, local_user, nas_user, office, office_license, reported_at').eq('client_id', clientId),
        ids.length ? supabase.from('service_acl_snapshots').select('generated_at, snapshot').in('service_id', ids).order('generated_at', { ascending: false }).limit(20) : Promise.resolve({ data: [] }),
      ]);
      const { data: imp } = await supabase.from('inventory_imports').select('type, imported_at, data').eq('client_id', clientId)
        .in('type', ['managengine', 'entra']).order('imported_at', { ascending: false });
      const lastOf = (t: string) => ((imp ?? []) as { type: string; data: any }[]).find(i => i.type === t)?.data;
      // ManageEngine: todos los CSV de los 30 días anteriores al último (a veces se exportan dos reportes distintos)
      const meImports = ((imp ?? []) as { type: string; imported_at: string; data: any }[]).filter(i => i.type === 'managengine');
      const meCut = meImports[0] ? new Date(meImports[0].imported_at).getTime() - 30 * 86_400_000 : 0;
      setMeHosts(meImports.length ? new Set(meImports.filter(i => new Date(i.imported_at).getTime() >= meCut)
        .flatMap(i => ((i.data?.rows ?? []) as { computer: string }[]).map(r => hostKey(r.computer)))) : null);
      setEntraHosts((((lastOf('entra')?.entraDevices ?? []) as { deviceName: string; trustType?: string }[])).map(d => hostKey(d.deviceName)));
      setNet((nd ?? []) as unknown as NetDev[]);
      setReps((dr ?? []) as DevRep[]);
      // El reporte del NAS: el más nuevo que tenga usuarios con historial de conexiones (el del OMV)
      const s = ((snaps ?? []) as { generated_at: string; snapshot: { users?: AclUser[]; shares?: AclShare[] | string } }[])
        .find(x => Array.isArray(x.snapshot?.users) && x.snapshot.users.some(u => u.login_history || u.active_sessions));
      if (s) {
        const shares = typeof s.snapshot.shares === 'string' ? JSON.parse(s.snapshot.shares) : (s.snapshot.shares ?? []);
        setAcl({ at: s.generated_at, users: s.snapshot.users ?? [], shares });
      } else setAcl(null);
      setLoading(false);
    })();
  }, [clientId]);

  const { rows, unusedNas, sharedNas, accessByUser } = useMemo(() => {
    const byIp = new Map<string, Row>();
    const get = (ip: string) => {
      if (!byIp.has(ip)) byIp.set(ip, { ip, mac: '', name: '', nameFrom: '', port: '', seen: null, winUser: '', office: '', savedNas: '', nasUsers: [], flags: [], inNetwork: false, me: null, kind: '' });
      return byIp.get(ip)!;
    };
    for (const d of net) {
      if (!d.ip_address) continue;
      const r = get(d.ip_address);
      r.inNetwork = true; r.mac = d.mac_address; r.port = portLabel(d.raw_data?.lan_port); r.seen = d.last_seen;
      if (d.name && d.name !== d.ip_address && d.name !== d.mac_address) {
        r.name = d.name;
        r.nameFrom = d.name === d.raw_data?.dhcp_comment ? 'comentario del DHCP' : d.name === d.raw_data?.dhcp_host ? 'DHCP' : 'router';
      }
      const tag = macLabels.get(d.mac_address.toUpperCase());
      if (tag && r.nameFrom !== 'catálogo') { r.name = tag; r.nameFrom = 'etiqueta (Wi-Fi)'; }
      const svc = (d.service_id && svcById.get(d.service_id)) || svcByIp.get(d.ip_address);
      if (svc) { r.name = svc.name; r.nameFrom = 'catálogo'; r.kind = svc.vmHost ? `VM en ${svc.vmHost}` : 'Servicio del catálogo'; }
      else if (TYPE_LABEL[d.device_type]) r.kind = TYPE_LABEL[d.device_type];
      if (virtualMac(d.mac_address) && !r.kind.startsWith('VM')) r.kind = r.kind ? `${r.kind} · máquina virtual` : 'Máquina virtual';
    }
    // Servicios que reportan su IP aunque el router no los haya visto
    for (const [ip, svc] of svcByIp) {
      const r = get(ip);
      if (!r.kind) { r.kind = svc.vmHost ? `VM en ${svc.vmHost}` : 'Servicio del catálogo'; if (!r.name) { r.name = svc.name; r.nameFrom = 'catálogo'; } }
    }
    for (const d of reps) {
      if (!d.ip) continue;
      const r = get(d.ip);
      if (r.nameFrom !== 'catálogo') { r.name = d.hostname; r.nameFrom = 'agente'; }
      r.winUser = d.local_user ?? '';
      r.office = [d.office_license?.product ?? d.office, d.office_license?.state].filter(Boolean).join(' · ');
      r.savedNas = d.nas_user ?? '';
    }
    const ipsByNas = new Map<string, Set<string>>();
    for (const u of acl?.users ?? []) {
      const seen = new Map<string, { last: string; active: boolean; machine: string }>();
      for (const h of u.login_history ?? []) {
        const p = seen.get(h.ip);
        if (!p || h.timestamp > p.last) seen.set(h.ip, { last: h.timestamp, active: p?.active ?? false, machine: h.machine });
      }
      for (const a of u.active_sessions ?? []) {
        const p = seen.get(a.ip);
        seen.set(a.ip, { last: p?.last ?? '', active: true, machine: p?.machine ?? (a.machine !== a.ip ? a.machine : '') });
      }
      for (const [ip, v] of seen) {
        const r = get(ip);
        r.nasUsers.push({ user: u.name, last: v.last, active: v.active });
        if (!r.name && v.machine) { r.name = v.machine; r.nameFrom = 'NAS'; }
        if (!ipsByNas.has(u.name)) ipsByNas.set(u.name, new Set());
        ipsByNas.get(u.name)!.add(ip);
      }
    }
    // Avisos por equipo
    for (const r of byIp.values()) {
      if (r.savedNas && r.nasUsers.length && !r.nasUsers.some(n => n.user.toLowerCase() === r.savedNas.toLowerCase().split('\\').pop()))
        r.flags.push(`guarda "${r.savedNas}" pero entra al NAS como ${r.nasUsers.map(n => n.user).join(', ')}`);
      if (r.nasUsers.length > 1) r.flags.push('varios usuarios del NAS desde este equipo');
      if (!r.inNetwork && r.nasUsers.length) r.flags.push('no está en la red ahora (IP vista solo en el NAS)');
      if (r.inNetwork && !reps.some(d => d.ip === r.ip) && (r.nasUsers.length || r.nameFrom === 'NAS')) r.flags.push('PC sin agente');
    }
    // ManageEngine: PC Windows = la ve el agente, entra al NAS por SMB o está en Entra ID
    const agentHosts = new Set(reps.map(d => hostKey(d.hostname)));
    const entra = new Set(entraHosts);
    for (const r of byIp.values()) {
      const k = hostKey(r.name);
      const isWindows = !r.kind && (r.nameFrom === 'agente' || r.nameFrom === 'NAS' || (!!k && entra.has(k)));
      if (!isWindows) continue;
      r.me = agentHosts.has(k) || !!meHosts?.has(k);
    }
    const used = new Set([...ipsByNas.keys()]);
    const access = new Map<string, string[]>();
    for (const s of acl?.shares ?? []) for (const u of s.users ?? []) {
      const list = access.get(u.name) ?? [];
      list.push(`${s.smb_name ?? s.folder_name}${/write/.test(u.access) ? '' : ' (lectura)'}`);
      access.set(u.name, list);
    }
    return {
      rows: [...byIp.values()].sort((a, b) => ipNum(a.ip) - ipNum(b.ip)),
      unusedNas: (acl?.users ?? []).filter(u => !used.has(u.name)).map(u => u.name),
      sharedNas: [...ipsByNas.entries()].filter(([, ips]) => ips.size > 1).map(([u, ips]) => ({ user: u, n: ips.size })),
      accessByUser: access,
    };
  }, [net, reps, acl, meHosts, entraHosts, svcByIp, svcById, macLabels]);
  // Equipos de Entra ID que no tienen ManageEngine (aunque hoy no estén en la red)
  const entraNoMe = useMemo(() => {
    const agentHosts = new Set(reps.map(d => hostKey(d.hostname)));
    return [...new Set(entraHosts)].filter(h => h && !agentHosts.has(h) && !meHosts?.has(h)).sort();
  }, [entraHosts, reps, meHosts]);

  const filtered = rows.filter(r => !onlyNoMe || r.me === false).filter(r => !q || [r.ip, r.mac, r.name, r.winUser, r.kind, ...r.nasUsers.map(n => n.user)].some(x => x.toLowerCase().includes(q.toLowerCase())));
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
          {rows.filter(r => r.inNetwork).length} en la red · {reps.length} con agente
          {acl ? ` · reporte del NAS del ${new Date(acl.at).toLocaleDateString('es-UY')}` : ' · sin reporte de usuarios del NAS'}
        </span>
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={onlyNoMe} onChange={e => setOnlyNoMe(e.target.checked)} />
          Solo PCs sin ManageEngine ({rows.filter(r => r.me === false).length})
        </label>
        {meHosts === null && <span className="text-xs text-slate-400">sin CSV de ManageEngine: cuenta solo las que tienen el device-report</span>}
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
                <tr key={r.ip} className={`border-t border-slate-50 align-top ${r.inNetwork ? '' : 'opacity-60'}`}>
                  <td className="px-3 py-2"><p className="font-mono text-slate-700">{r.ip}</p><p className="font-mono text-[11px] text-slate-400">{r.mac}</p></td>
                  <td className="px-3 py-2">
                    <p className="font-medium text-slate-800">{r.name || <span className="text-slate-300">—</span>}</p>
                    {r.kind && <p className="text-[11px] font-medium text-sky-700">{r.kind}</p>}
                    {r.nameFrom && <p className="text-[11px] text-slate-400">según {r.nameFrom}</p>}
                    {r.me === true && <p className="text-[11px] text-emerald-700">✓ ManageEngine</p>}
                    {r.me === false && <p className="text-[11px] text-red-600">✕ sin agente de ManageEngine</p>}
                    {r.flags.map(f => <p key={f} className="text-[11px] text-amber-700">⚠ {f}</p>)}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{r.port || <span className="text-slate-300">{r.inNetwork ? '—' : 'no está en la red'}</span>}
                    {r.seen && <p className="text-[11px] text-slate-400">visto {new Date(r.seen).toLocaleDateString('es-UY')}</p>}</td>
                  <td className="px-3 py-2 text-slate-600">{r.winUser || <span className="text-slate-300">—</span>}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {r.nasUsers.length ? r.nasUsers.map(n => (
                      <div key={n.user}>
                        <span className="font-medium">{n.user}</span>{n.active && <span className="ml-1 text-[10px] text-emerald-700 bg-emerald-50 px-1 rounded">conectado</span>}
                        {!!accessByUser.get(n.user)?.length && <p className="text-[11px] text-slate-400">{accessByUser.get(n.user)!.join(', ')}</p>}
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
