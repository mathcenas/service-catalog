import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { ChevronDown } from 'lucide-react';
import { deviceHealth, type Check, type Level } from '../lib/deviceHealth';
import { CopyValue, Empty, Field, LoadError, Panel } from './infra/parts';
import { matches } from '../lib/infra';

// Infraestructura → PC: un solo tablero por cliente, una fila por equipo. El cruce lo hace la base (client_devices):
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

type Filter = 'all' | 'issues' | 'no-me';
const LEVEL: Record<Level | 'none' | 'away', { label: string; dot: string; cls: string }> = {
  ok:   { label: 'Al día',      dot: 'bg-emerald-500', cls: 'bg-emerald-50 text-emerald-700' },
  warn: { label: 'Para mirar',  dot: 'bg-amber-500',   cls: 'bg-amber-50 text-amber-700' },
  bad:  { label: 'Con problema', dot: 'bg-red-600',    cls: 'bg-red-50 text-red-700' },
  none: { label: 'En la red',   dot: 'bg-slate-400',   cls: 'bg-slate-100 text-slate-600' },
  away: { label: 'No está ahora', dot: 'bg-slate-300', cls: 'bg-slate-100 text-slate-600' },
};
const COLS = 'lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_9rem_minmax(0,1fr)_7.5rem_1.25rem] lg:items-center lg:gap-5';

export function NetworkInventoryView({ clientId: picked, query: q, onPickClient }: { clientId: string; query: string; onPickClient: (id: string) => void }) {
  const [clients, setClients] = useState<{ id: string; company_name: string }[] | null>(null);
  const clientId = clients?.some(c => c.id === picked) ? picked : '';
  const [devs, setDevs] = useState<Dev[]>([]);
  const [office, setOffice] = useState<Map<string, string>>(new Map());
  const [health, setHealth] = useState<Map<string, { level: Level; checks: Check[] }>>(new Map());
  const [acl, setAcl] = useState<{ at: string; users: AclUser[]; shares: AclShare[] } | null>(null);
  const [hasMe, setHasMe] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [openKey, setOpenKey] = useState<string | null>(null);
  // Servicios del catálogo por IP (system-health) y por equipo de red asociado (net_devices.service_id)
  const [svcByIp, setSvcByIp] = useState<Map<string, SvcInfo>>(new Map());
  const [svcById, setSvcById] = useState<Map<string, SvcInfo>>(new Map());

  useEffect(() => {
    (async () => {
      // Clientes con router que guarda los equipos de la LAN o con agentes
      const [cl, sites, dr] = await Promise.all([
        supabase.from('clients').select('id, company_name').order('company_name'),
        supabase.from('sites').select('client_id').eq('keep_lan_hosts', true),
        supabase.from('device_reports').select('client_id'),
      ]);
      if (cl.error || sites.error || dr.error) { setFailed(true); return; }
      const ok = new Set([...(sites.data ?? []), ...(dr.data ?? [])].map((r: { client_id: string }) => r.client_id));
      setClients(((cl.data ?? []) as { id: string; company_name: string }[]).filter(c => ok.has(c.id)));
    })();
  }, [attempt]);

  useEffect(() => {
    if (!clientId) return;
    let stale = false;   // si cambian de cliente mientras carga, lo viejo no pisa lo nuevo
    (async () => {
      setLoading(true); setOpenKey(null);
      const { data: svcs } = await supabase.from('services').select('id, name, business_name, specifications').eq('client_id', clientId);
      const svcList = (svcs ?? []) as { id: string; name: string; business_name: string | null; specifications: Record<string, unknown> | null }[];
      const byId = new Map<string, SvcInfo>(svcList.map(x => [x.id, { id: x.id, name: x.business_name || x.name, vmHost: null }]));
      for (const x of svcList) {
        const h = String(x.specifications?.vm_host_id ?? '');
        if (h && byId.has(h)) byId.get(x.id)!.vmHost = byId.get(h)!.name;
      }
      const ids = svcList.map(x => x.id);
      const [{ data: sh }, { data: cd, error: cdError }, { data: dr }, { data: snaps }, { data: meImp }] = await Promise.all([
        ids.length ? supabase.from('service_heartbeats').select('service_id, payload, received_at')
          .in('service_id', ids).eq('source', 'system-health')
          .gte('received_at', new Date(Date.now() - 3 * 86_400_000).toISOString()).order('received_at', { ascending: false }).limit(500) : Promise.resolve({ data: [] }),
        supabase.rpc('client_devices', { p_client: clientId }),
        supabase.from('device_reports').select('hostname, office, office_license, reported_at, hardware').eq('client_id', clientId),
        ids.length ? supabase.from('service_acl_snapshots').select('generated_at, snapshot').in('service_id', ids).order('generated_at', { ascending: false }).limit(20) : Promise.resolve({ data: [] }),
        supabase.from('inventory_imports').select('id').eq('client_id', clientId).eq('type', 'managengine').limit(1),
      ]);
      if (stale) return;
      setFailed(!!cdError);
      setSvcById(byId);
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
    return () => { stale = true; };
  }, [clientId, attempt]);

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

  if (failed) return <LoadError onRetry={() => { setFailed(false); setAttempt(n => n + 1); }} />;
  if (!clients || (clientId && loading)) return <p className="py-16 text-center text-sm text-slate-500">Cargando…</p>;
  if (!clientId) return (
    <Panel>
      <p className="border-b border-slate-100 px-5 py-3.5 text-sm text-slate-700">{picked === 'all' ? 'Elegí un cliente para ver sus PC.' : 'Este cliente todavía no informa sus PC. Estos sí:'}</p>
      <ul className="divide-y divide-slate-100">
        {clients.map(c => <li key={c.id}><button type="button" onClick={() => onPickClient(c.id)} className="w-full px-5 py-3 text-left text-sm font-medium text-slate-900 hover:bg-slate-50">{c.company_name}</button></li>)}
      </ul>
    </Panel>
  );

  const issue = (r: Row) => r.noAgent || (r.health && r.health.level !== 'ok');
  const levelOf = (r: Row) => LEVEL[r.noAgent ? 'bad' : r.health ? r.health.level : r.inNetwork ? 'none' : 'away'];
  const reason = (r: Row) => r.noAgent ? 'Sin agente' : r.health?.checks.find(c => c.level === r.health!.level && c.level !== 'ok')?.text ?? '';
  const noAgentRows = rows.filter(r => r.noAgent);
  const noMe = rows.filter(r => r.me === false).length;
  const filtered = rows
    .filter(r => filter === 'all' || (filter === 'issues' ? issue(r) : r.me === false))
    .filter(r => matches(q, ...r.ips, ...r.macs, r.name, r.winUser, r.kind, ...r.nasUsers));
  const aclAge = acl ? daysAgo(acl.at) : null;
  const review = [
    noAgentRows.length > 0 && { title: `${noAgentRows.length} ${noAgentRows.length === 1 ? 'equipo está' : 'equipos están'} en la oficina sin agente`, why: 'El NAS o el router los ven, pero no informan: no sabemos si tienen Windows al día ni antivirus.',
      list: noAgentRows.map(r => `${r.name || r.ips[0] || r.key}${r.me ? ' (en ManageEngine, no corre el device-report)' : ''}`) },
    entraNoMe.length > 0 && { title: `${entraNoMe.length} en Microsoft 365 sin ManageEngine`, why: 'Instalar el agente, o dar de baja el registro si el equipo ya no existe.', list: entraNoMe },
    sharedNas.length > 0 && { title: `${sharedNas.length} ${sharedNas.length === 1 ? 'cuenta' : 'cuentas'} del NAS en varios equipos`, why: 'Con una cuenta compartida no se sabe quién modificó o borró un archivo.', list: sharedNas.map(s => `${s.user} (${s.n} equipos)`) },
    unusedNas.length > 0 && { title: `${unusedNas.length} ${unusedNas.length === 1 ? 'cuenta' : 'cuentas'} del NAS sin conexiones`, why: 'Pueden ser cuentas viejas. Revisar antes de borrar: algunas son de servicio, como el escáner o los respaldos.', list: unusedNas },
  ].filter((x): x is { title: string; why: string; list: string[] } => !!x);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-700">
          {rows.length} equipos, {rows.filter(r => r.inNetwork).length} en la red y {rows.filter(r => r.sources.includes('agente')).length} con agente
          {aclAge !== null && aclAge > 7 && <span className="text-amber-700">. El reporte del NAS tiene {aclAge} días</span>}
        </p>
        <select value={filter} onChange={e => setFilter(e.target.value as Filter)} aria-label="Filtrar equipos" title={hasMe ? undefined : 'Sin CSV de ManageEngine: cuenta solo las que tienen el device-report'}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900">
          <option value="all">Todos los equipos ({rows.length})</option>
          <option value="issues">Con problemas ({rows.filter(issue).length})</option>
          <option value="no-me">Sin ManageEngine ({noMe})</option>
        </select>
      </div>

      {review.length > 0 && (
        <Panel>
          <h3 className="border-b border-slate-100 px-5 py-3.5 text-base font-semibold text-slate-900">Para revisar</h3>
          <div className="divide-y divide-slate-100">
            {review.map(x => (
              <details key={x.title} className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-2.5 text-sm text-slate-900 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">{x.title}<ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" aria-hidden="true" /></summary>
                <div className="px-5 pb-4"><p className="text-[13px] text-slate-600">{x.why}</p><p className="mt-1.5 break-words text-sm text-slate-900">{x.list.join(', ')}</p></div>
              </details>
            ))}
          </div>
        </Panel>
      )}

      <Panel>
        {filtered.length === 0 && <Empty>{rows.length ? 'Nada coincide con los filtros.' : 'Todavía no hay equipos informados.'}</Empty>}
        {filtered.length > 0 && <div className={`hidden border-b border-slate-100 px-5 py-2 text-[13px] text-slate-500 ${COLS}`} aria-hidden="true"><span>Equipo</span><span>Usuario</span><span>IP</span><span>Conexión</span><span>Estado</span><span /></div>}
        <ul className="divide-y divide-slate-100">
          {filtered.map(r => {
            const open = openKey === r.key, st = levelOf(r);
            return (
              <li key={r.key}>
                <div className={`relative px-5 py-2.5 hover:bg-slate-50 ${open ? 'bg-slate-50' : ''} ${COLS}`}>
                  <button type="button" onClick={() => setOpenKey(open ? null : r.key)} aria-expanded={open} className="flex w-full min-w-0 items-center gap-2.5 pr-8 text-left after:absolute after:inset-0 lg:pr-0">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} />
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-sm font-medium ${r.name ? 'text-slate-900' : 'text-slate-500'}`}>{r.name || 'Sin nombre'}</span>
                      {(issue(r) ? reason(r) : r.kind) && <span className="block truncate text-[13px] text-slate-500">{issue(r) ? reason(r) : r.kind}</span>}
                    </span>
                    <span className={`shrink-0 rounded-md px-2 py-0.5 text-[13px] lg:hidden ${st.cls}`}>{st.label}</span>
                  </button>
                  <span className="hidden truncate text-[13px] text-slate-700 lg:block">{r.winUser || r.nasUsers[0] || <span className="text-slate-300">—</span>}</span>
                  <span className="relative z-10 mt-1 block pl-[18px] lg:mt-0 lg:pl-0">{r.ips[0] ? <CopyValue value={r.ips[0]} /> : <span className="hidden text-slate-300 lg:inline">—</span>}</span>
                  <span className="hidden truncate text-[13px] text-slate-600 lg:block">{r.port || <span className="text-slate-300">—</span>}</span>
                  <span className={`hidden justify-self-start rounded-md px-2 py-0.5 text-[13px] lg:inline-block ${st.cls}`}>{st.label}</span>
                  <ChevronDown className={`pointer-events-none absolute right-5 top-3.5 h-4 w-4 text-slate-400 transition-transform lg:static ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
                </div>
                {open && (
                  <div className="space-y-4 border-t border-slate-100 bg-slate-50/60 px-5 py-4">
                    {(r.flags.length > 0 || r.noAgent || r.health) && (
                      <ul className="space-y-1 text-sm">
                        {r.noAgent && <li className="text-red-700">Está en la oficina y no tiene agente.</li>}
                        {r.health?.checks.map(c => <li key={c.key} className={c.level === 'bad' ? 'text-red-700' : c.level === 'warn' ? 'text-amber-700' : 'text-slate-600'}>{c.label}: {c.text}</li>)}
                        {r.flags.map(f => <li key={f} className="text-amber-700">{f.charAt(0).toUpperCase() + f.slice(1)}</li>)}
                      </ul>
                    )}
                    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {r.ips.length > 0 && <Field label="IP">{r.ips.map(ip => <CopyValue key={ip} value={ip} />)}</Field>}
                      {r.macs.length > 0 && <Field label="MAC">{r.macs.map(m => <CopyValue key={m} value={m} />)}</Field>}
                      {r.kind && <Field label="Qué es">{r.kind}</Field>}
                      {r.winUser && <Field label="Usuario de Windows">{r.winUser}</Field>}
                      {r.office && <Field label="Office">{r.office}</Field>}
                      {r.nasUsers.map(n => <Field key={n} label="Entra al NAS como">{n}{!!accessByUser.get(n)?.length && <span className="block text-[13px] text-slate-500">{accessByUser.get(n)!.join(', ')}</span>}</Field>)}
                      {!r.nasUsers.length && r.savedNas && <Field label="Usuario del NAS guardado">{r.savedNas}</Field>}
                      {r.port && <Field label="Conexión">{r.port}</Field>}
                      {r.me !== null && <Field label="ManageEngine">{r.me ? 'Instalado' : 'No instalado'}</Field>}
                      <Field label="Visto por">{r.sources.map(x => SOURCE_LABEL[x] ?? x).join(', ')}{r.seen && <span className="block text-[13px] text-slate-500">Última vez: {new Date(r.seen).toLocaleDateString('es-UY', { timeZone: 'America/Montevideo' })}</span>}</Field>
                      {r.nameFrom && <Field label="El nombre sale de">{SOURCE_LABEL[r.nameFrom] ?? r.nameFrom}</Field>}
                    </dl>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
