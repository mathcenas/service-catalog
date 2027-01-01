import { useEffect, useState, useMemo, Fragment } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Clock, RefreshCw, Search, Trash2, HardDrive, Wifi, Monitor, Server, LayoutGrid, List, Users, Download, ChevronRight, ChevronDown, TrendingUp, Globe, Network, MonitorSmartphone, Lock, X, Loader2, Inbox } from 'lucide-react';
import { supabase, Service, Client, ServiceHeartbeat } from '../lib/supabase';
import { ServiceMetricsModal } from './ServiceMetricsModal';
import { BackupMetricsModal } from './BackupMetricsModal';
import { BRAND, pdfHeader, pdfSection, openPrintWindow } from '../lib/pdfBrand';
import { WifiClientsView } from './WifiClientsView';
import { ScriptUpdatesView } from './ScriptUpdatesView';
import { RouterSecurityView } from './RouterSecurityView';
import { IngestRejectsView } from './IngestRejectsView';
import { AclReviewSendModal } from './AclReviewSendModal';
import { BackupStatus, ShareClientContext } from '../pages/SharePage';
import { groupLabelOf } from '../lib/backupGroups';

interface ServiceBackup {
  id: string;
  service_id: string;
  job_name: string | null;
  status: string;
  size_bytes: number | null;
  duration_seconds: number | null;
  backed_up_at: string;
}

interface AclUser { name: string; uid?: string; comment?: string; groups?: string[] }
interface AclPrivilege { type: 'user' | 'group'; name: string; access: 'read/write' | 'read only' | 'no access'; perms: number }
interface AclShare {
  smb_name: string; folder_name: string; rel_path?: string; comment?: string;
  readonly: boolean; guest_access: boolean; enabled: boolean;
  users: AclPrivilege[]; groups: AclPrivilege[];
}
interface AclSnapshot {
  id: string;
  service_id: string;
  generated_at: string;
  snapshot: { shares: AclShare[]; users: AclUser[]; hostname?: string; generated_at: string };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Stale threshold per source — rdp/network scripts run every 5min, system-health every hour
function staleThresholdForSource(source: string): number {
  if (source === 'rdp' || source === 'network') return 30 * 60 * 1000;
  if (source === 'speedtest') return 2 * 60 * 60 * 1000;
  if (source === 'server-snapshot') return 25 * 60 * 60 * 1000; // runs once daily
  if (source === 'mikrotik') return 5 * 60 * 1000; // every minute
  return 2 * 60 * 60 * 1000; // system-health
}

function isHbStale(hb: ServiceHeartbeat): boolean {
  return (Date.now() - new Date(hb.received_at).getTime()) > staleThresholdForSource(hb.source);
}

// Card-level silence alert — independent of per-source thresholds
function cardStaleLevel(latest: ServiceHeartbeat | undefined): 'none' | 'warn' | 'dead' {
  if (!latest) return 'none';
  const hours = (Date.now() - new Date(latest.received_at).getTime()) / 3600000;
  if (hours > 72) return 'dead';
  if (hours > 24) return 'warn';
  return 'none';
}

/** Abre la vista enfocada en un servicio (desde el tablero "Para hoy"). nonce fuerza re-aplicar el mismo foco. */
export type TelemetryFocus = { serviceId: string; view: 'cards' | 'backups'; nonce: number };

type Props = {
  services: Service[];
  clients: Client[];
  focus?: TelemetryFocus;
};

interface DiskRaidEntry {
  pool: string;
  name: string;
  resiliency: string;
  health: string;
  operational: string;
  status: 'ok' | 'warning' | 'error';
  size_gb: number | null;
  allocated_gb: number | null;
}

interface DiskSmartEntry {
  dev: string;
  type: 'SSD' | 'NVMe' | 'HDD' | string;
  model: string;
  serial: string;
  capacity: string;
  smart_health: string;
  status: 'ok' | 'warning' | 'error';
  temp_c: number | null;
  power_on_hours: number | null;
  pct_used: number | null;
  operational_status: string | null;
  read_uncorrectable: number | null;
  write_uncorrectable: number | null;
  uncorrectable_errors: number | null;
}

// Maps heartbeat source → { windows, linux } script paths
const SCRIPT_SOURCE_FILES: Record<string, { windows: string; windowsServer?: string; linux?: string }> = {
  'system-health':   { windows: 'scripts/windows/system-health.ps1', windowsServer: 'scripts/windows/system-health-server.ps1', linux: 'scripts/linux/system-health.sh' },
  'rdp':             { windows: 'scripts/windows/system-health.ps1', windowsServer: 'scripts/windows/system-health-server.ps1' },
  'network':         { windows: 'scripts/windows/system-health.ps1', windowsServer: 'scripts/windows/system-health-server.ps1' },
  'server-snapshot': { windows: 'scripts/windows/server-snapshot.ps1' },
  'speedtest':       { windows: 'scripts/windows/system-health.ps1' },
  'mikrotik':        { windows: 'scripts/windows/system-health.ps1',   linux: 'scripts/linux/mikrotik-heartbeat.sh' },
  'smb-check':       { windows: 'scripts/windows/smb-check.ps1' },
  'kopia':           { windows: 'scripts/windows/kopia-report.ps1' },
  'veeam':           { windows: 'scripts/windows/veeam-report.ps1' },
};

// Detect OS and variant from heartbeat payload.
// Linux: always has disk_mounts or docker_containers.
// Windows Server: rdp payload has rdp_sessions/rdp_disconnects; system-health has disk_raid but no disk_mounts.
// Windows Workstation: no rdp_sessions, no disk_raid (usually).
function detectOS(payload: Record<string, unknown>): 'linux' | 'windows' {
  if ('disk_mounts' in payload || 'docker_containers' in payload) return 'linux';
  return 'windows';
}

type LatestVersions = Record<string, { windows?: string; windowsServer?: string; linux?: string }>;

const cmpVer = (a: string, b: string) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
};

/**
 * Última versión con la que comparar el script que mandó este heartbeat.
 * - Si el script dice su nombre (script_name, system-health 1.16.1 / server 1.13.1 / linux 1.13.1),
 *   se compara con ese archivo del repo.
 * - Si no: en Windows puede ser system-health.ps1 o system-health-server.ps1 (los dos corren en
 *   servidores); se toma la versión de los dos que sigue a la actual, y nunca se marca vieja una
 *   versión más nueva que ambas.
 */
function latestFor(source: string, p: Record<string, unknown>, latest: LatestVersions): string | undefined {
  const name = typeof p.script_name === 'string' ? p.script_name : null;
  if (name) {
    const f = latest[`file:${name}`] as Record<string, string> | undefined;
    const v = f?.windows ?? f?.linux ?? f?.['windows-manual'] ?? f?.['linux-manual'];
    if (v) return v;
  }
  const versions = latest[source];
  if (!versions) return undefined;
  if (detectOS(p) === 'linux') return versions.linux ?? versions.windows;
  const cands = [versions.windows, versions.windowsServer].filter((v): v is string => !!v);
  if (!cands.length) return undefined;
  const cur = p.script_version != null ? String(p.script_version) : null;
  if (!cur) return cands.sort(cmpVer)[cands.length - 1];
  return cands.filter(c => cmpVer(c, cur) >= 0).sort(cmpVer)[0] ?? cur;
}

async function fetchLatestVersions(): Promise<Record<string, { windows?: string; windowsServer?: string; linux?: string }>> {
  const { data, error } = await supabase
    .from('script_versions')
    .select('source, variant, version');

  if (error || !data || data.length === 0) {
    console.warn('[versions] script_versions empty or error — run sync-script-versions');
    return {};
  }

  const result: Record<string, { windows?: string; windowsServer?: string; linux?: string }> = {};
  for (const row of data as { source: string; variant: string; version: string }[]) {
    if (!result[row.source]) result[row.source] = {};
    (result[row.source] as Record<string, string>)[row.variant] = row.version;
  }
  return result;
}

function MetricChips({ hb, latestVersions }: { hb: ServiceHeartbeat; latestVersions: Record<string, { windows?: string; windowsServer?: string; linux?: string }> }) {
  const p = hb.payload as Record<string, unknown>;
  if (!p) return null;

  const chips: { label: string; value: string; warn?: boolean; error?: boolean }[] = [];

  if (hb.source === 'system-health') {
    if (p.cpu_pct != null) chips.push({ label: 'CPU', value: `${p.cpu_pct}%`, warn: Number(p.cpu_pct) > 80, error: Number(p.cpu_pct) > 95 });
    if (p.load_avg != null) chips.push({ label: 'Load', value: String(p.load_avg) });
    if (p.ram_pct != null) chips.push({ label: 'RAM', value: `${p.ram_pct}%`, warn: Number(p.ram_pct) > 80, error: Number(p.ram_pct) > 92 });
    if (p.disk_pct != null) chips.push({ label: 'Disk', value: `${p.disk_pct}%`, warn: Number(p.disk_pct) > 75, error: Number(p.disk_pct) > 90 });
    if (p.disk_free_gb != null) chips.push({ label: 'Free', value: `${p.disk_free_gb} GB` });
    if (p.uptime_str != null) chips.push({ label: 'Up', value: String(p.uptime_str) });
    if (p.local_ip  != null) chips.push({ label: 'LAN', value: String(p.local_ip) });
    if (p.public_ip != null) chips.push({ label: 'WAN', value: String(p.public_ip) });
    if (Array.isArray(p.disk_smart) && (p.disk_smart as DiskSmartEntry[]).length > 0) {
      const disks = p.disk_smart as DiskSmartEntry[];
      const worst = disks.some(d => d.status === 'error') ? 'error' : disks.some(d => d.status === 'warning') ? 'warning' : false;
      chips.push({ label: 'SMART', value: `${disks.length} disk${disks.length !== 1 ? 's' : ''}`, warn: worst === 'warning', error: worst === 'error' });
    }
  } else if (hb.source === 'network') {
    if (p.gateway_ok != null) chips.push({ label: 'GW', value: p.gateway_ok ? 'ok' : '✗', error: !p.gateway_ok });
    if (p.internet_ok != null) chips.push({ label: 'Internet', value: p.internet_ok ? 'ok' : '✗', error: !p.internet_ok });
    if (p.ping_ms != null) chips.push({ label: 'Ping', value: `${p.ping_ms}ms`, warn: Number(p.ping_ms) > 100, error: Number(p.ping_ms) > 200 });
    if (p.packet_loss_pct != null) chips.push({ label: 'Loss', value: `${p.packet_loss_pct}%`, warn: Number(p.packet_loss_pct) > 2, error: Number(p.packet_loss_pct) > 10 });
  } else if (hb.source === 'rdp') {
    if (p.rdp_disconnects != null) chips.push({ label: 'Disconnects', value: `${p.rdp_disconnects}`, warn: Number(p.rdp_disconnects) > 0, error: Number(p.rdp_disconnects) > 3 });
    if (p.rdp_tcp_connections != null) chips.push({ label: 'TCP 3389', value: `${p.rdp_tcp_connections}` });
    if (p.disk_latency_sec != null && Number(p.disk_latency_sec) > 0) chips.push({ label: 'DiskIO', value: `${p.disk_latency_sec}s`, warn: Number(p.disk_latency_sec) > 0.03, error: Number(p.disk_latency_sec) > 0.05 });
    if (p.anydesk_id != null) chips.push({ label: 'AnyDesk', value: String(p.anydesk_id) });
    if (p.anydesk_status != null && p.anydesk_status !== 'Running') chips.push({ label: 'AD svc', value: String(p.anydesk_status), warn: p.anydesk_status === 'Restarted', error: p.anydesk_status === 'NotFound' });
  } else if (hb.source === 'speedtest') {
    const icmpOk = p.icmp_available !== false;
    if (icmpOk && p.ping_ms != null) chips.push({ label: 'Ping', value: `${p.ping_ms}ms`, warn: Number(p.ping_ms) > 100, error: Number(p.ping_ms) > 200 });
    if (icmpOk && p.packet_loss_pct != null) chips.push({ label: 'Loss', value: `${p.packet_loss_pct}%`, warn: Number(p.packet_loss_pct) > 2 });
    if (!icmpOk) chips.push({ label: 'ICMP', value: 'N/A', warn: false, error: false });
    if (p.download_mbps != null) chips.push({ label: '↓', value: `${p.download_mbps} Mbps` });
    if (p.upload_mbps != null) chips.push({ label: '↑', value: `${p.upload_mbps} Mbps` });
    if (p.quality != null) chips.push({ label: 'Quality', value: String(p.quality), warn: p.quality === 'fair', error: p.quality === 'degraded' || p.quality === 'offline' });
  } else if (hb.source === 'mikrotik') {
    if (p.cpu_pct != null) chips.push({ label: 'CPU', value: `${p.cpu_pct}%`, warn: Number(p.cpu_pct) > 80, error: Number(p.cpu_pct) > 95 });
    if (p.ram_pct != null) chips.push({ label: 'RAM', value: `${p.ram_pct}%`, warn: Number(p.ram_pct) > 85, error: Number(p.ram_pct) > 92 });
    if (p.wan_in_mbps != null) chips.push({ label: 'WAN', value: `${p.wan_in_mbps} Mbps` });
    if (p.ipsec_status != null) chips.push({ label: 'IPsec', value: String(p.ipsec_status), warn: p.ipsec_status === 'OFFLINE', error: false });
    if (p.client) chips.push({ label: 'Router', value: String(p.client) });
  } else if (hb.source === 'backup-folder') {
    if (p.latest_folder != null) chips.push({ label: 'Carpeta', value: String(p.latest_folder) });
    if (p.age_hours != null) chips.push({ label: 'Edad', value: `${p.age_hours}h`, warn: Number(p.age_hours) > 25, error: Number(p.age_hours) > 48 });
    if (p.size_mb != null) chips.push({ label: 'Tamaño', value: `${p.size_mb} MB`, warn: Number(p.size_mb) < 10 });
    if (p.total_folders != null) chips.push({ label: 'Total', value: `${p.total_folders}` });
  } else if (hb.source === 'server-snapshot') {
    if (p.cpu_percent != null) chips.push({ label: 'CPU', value: `${p.cpu_percent}%`, warn: Number(p.cpu_percent) > 80, error: Number(p.cpu_percent) > 95 });
    if (p.disk_latency_ms != null) chips.push({ label: 'DiskIO', value: `${p.disk_latency_ms}ms`, warn: Number(p.disk_latency_ms) > 50, error: Number(p.disk_latency_ms) > 150 });
    if (p.disk_queue != null) chips.push({ label: 'Queue', value: `${p.disk_queue}`, warn: Number(p.disk_queue) > 10, error: Number(p.disk_queue) > 30 });
    if (p.gateway_ping != null) chips.push({ label: 'GW', value: p.gateway_ping ? 'ok' : '✗', error: !p.gateway_ping });
    if (p.internet_ping != null) chips.push({ label: 'Net', value: p.internet_ping ? 'ok' : '✗', error: !p.internet_ping });
    if (p.rdp_disconnect_events != null && Number(p.rdp_disconnect_events) > 0) chips.push({ label: 'Disc', value: `${p.rdp_disconnect_events}`, warn: true });
    if (p.probable_cause && p.probable_cause !== 'Normal') chips.push({ label: 'Cause', value: String(p.probable_cause), warn: true });
  } else {
    // Generic: show all numeric/boolean values
    for (const [k, v] of Object.entries(p)) {
      if (typeof v === 'number' || typeof v === 'boolean') {
        chips.push({ label: k.replace(/_/g, ' '), value: String(v) });
      }
    }
  }

  // Script version chip — pick latest based on detected OS and server/workstation variant
  const scriptVer  = p.script_version != null ? String(p.script_version) : null;
  const latestVer  = latestFor(hb.source, p, latestVersions);
  const versionOutdated = !!latestVer && (scriptVer === null || cmpVer(scriptVer, latestVer) < 0);
  const versionUnknown  = false; // null script_version = script too old to report → treated as outdated
  if (scriptVer) {
    chips.push({ label: 'v', value: scriptVer, warn: versionOutdated });
  } else if (latestVer) {
    chips.push({ label: 'v', value: '?', warn: true });
  }

  // Problemas que detectó el script (discos, RAID, puntos de control, Tailscale, actualizaciones…)
  const issues = hb.source === 'system-health' && typeof p.issues === 'string' && p.issues !== 'Normal'
    ? p.issues.split(/\s+[·�]\s+/).filter(Boolean) : [];

  return (
    <>
    <div className="flex flex-wrap gap-2 mt-1">
      {chips.map(c => {
        const isVersionChip = c.label === 'v';
        const needsUpdate = isVersionChip && (versionOutdated || versionUnknown);
        return (
          <span key={c.label} title={needsUpdate ? `Script desactualizado — última versión: ${latestVer}` : undefined}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium border ${
              c.error                  ? 'bg-red-50 border-red-200 text-red-700' :
              needsUpdate              ? 'bg-amber-100 border-amber-400 text-amber-800 ring-1 ring-amber-300' :
              c.warn                   ? 'bg-amber-50 border-amber-200 text-amber-700' :
                                         'bg-gray-50 border-gray-200 text-gray-600'
            }`}>
            {needsUpdate && <span>⚠</span>}
            <span className={needsUpdate ? 'text-amber-600' : 'text-gray-400'}>{c.label}</span>
            <span>{c.value}</span>
          </span>
        );
      })}
    </div>
    {issues.length > 0 && (
      <ul className={`mt-1.5 space-y-0.5 text-[11px] leading-snug ${['error', 'failed'].includes(String(hb.status)) ? 'text-red-700' : 'text-amber-700'}`}>
        {issues.map((t, i) => <li key={i} className="flex gap-1"><span aria-hidden="true">•</span><span>{t}</span></li>)}
      </ul>
    )}
    </>
  );
}

// Extract key network/identity info from all sources of a card for the header summary
function extractCardSummary(sources: ServiceHeartbeat[]) {
  let wanIp: string | null = null;
  let lanIp: string | null = null;
  let anydeskId: string | null = null;

  for (const hb of sources) {
    const p = (hb.payload ?? {}) as Record<string, unknown>;
    if (hb.source === 'system-health' || hb.source === 'network') {
      if (!wanIp && p.public_ip) wanIp = String(p.public_ip);
      if (!lanIp && p.local_ip)  lanIp  = String(p.local_ip);
    }
    if (hb.source === 'rdp') {
      if (!anydeskId && p.anydesk_id) anydeskId = String(p.anydesk_id);
    }
  }
  return { wanIp, lanIp, anydeskId };
}

function CardIdentityHeader({ sources }: { sources: ServiceHeartbeat[] }) {
  const { wanIp, lanIp, anydeskId } = extractCardSummary(sources);
  const [copied, setCopied] = useState<string | null>(null);
  if (!wanIp && !lanIp && !anydeskId) return null;

  const copy = (text: string, label: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(label);
    setTimeout(() => setCopied(null), 1500);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-1.5 ml-4">
      {wanIp && (
        <button
          onClick={() => copy(wanIp, 'wan')}
          className="inline-flex items-center gap-1 text-[10px] text-blue-700 bg-blue-50 border border-blue-100 rounded px-1.5 py-0.5 font-mono hover:bg-blue-100 transition-colors"
          title="WAN IP — click para copiar"
        >
          <Globe className="w-2.5 h-2.5 shrink-0" />
          {copied === 'wan' ? '¡Copiado!' : wanIp}
        </button>
      )}
      {lanIp && (
        <button
          onClick={() => copy(lanIp, 'lan')}
          className="inline-flex items-center gap-1 text-[10px] text-slate-600 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 font-mono hover:bg-slate-100 transition-colors"
          title="LAN IP — click para copiar"
        >
          <Network className="w-2.5 h-2.5 shrink-0" />
          {copied === 'lan' ? '¡Copiado!' : lanIp}
        </button>
      )}
      {anydeskId && (
        <button
          onClick={() => copy(anydeskId, 'anydesk')}
          className="inline-flex items-center gap-1 text-[10px] text-violet-700 bg-violet-50 border border-violet-200 rounded px-1.5 py-0.5 font-mono hover:bg-violet-100 transition-colors"
          title="AnyDesk ID — click para copiar"
        >
          <MonitorSmartphone className="w-2.5 h-2.5 shrink-0" />
          {copied === 'anydesk' ? '¡Copiado!' : anydeskId}
        </button>
      )}
    </div>
  );
}

const SOURCE_ICONS: Record<string, typeof Monitor> = {
  'system-health': Server,
  'network': Wifi,
  'rdp': Monitor,
  'speedtest': Wifi,
  'server-snapshot': Server,
  'mikrotik': Wifi,
};

function SourceIcon({ source }: { source: string }) {
  const Icon = SOURCE_ICONS[source] || Activity;
  return <Icon className="w-3.5 h-3.5" />;
}

export function TelemetryDashboard({ services, clients, focus }: Props) {
  const [heartbeats, setHeartbeats] = useState<ServiceHeartbeat[]>([]);
  const [backups, setBackups] = useState<ServiceBackup[]>([]);
  const [aclSnapshots, setAclSnapshots] = useState<AclSnapshot[]>([]);
  const [aclClientFilter, setAclClientFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [clientFilter, setClientFilter] = useState<string>('all');
  const [outdatedExpanded, setOutdatedExpanded] = useState(false);
  const [backupSearch, setBackupSearch] = useState('');
  const [backupClientFilter, setBackupClientFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'warning' | 'error' | 'stale' | 'no-data'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showAllBackups, setShowAllBackups] = useState(false);
  const [viewMode, setViewMode] = useState<'cards' | 'log' | 'backups' | 'acl' | 'sessions' | 'wifi' | 'routers' | 'updates' | 'rejects'>('cards');
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [liveDevices, setLiveDevices] = useState<Record<string, SoftwareImport[]>>({});
  useEffect(() => {
    if (viewMode === 'acl') fetchLiveDeviceImports().then(setLiveDevices);
  }, [viewMode]);

  useEffect(() => {
    if (!focus) return;
    const svc = services.find(s => s.id === focus.serviceId);
    if (!svc) return;
    const name = svc.business_name || svc.name;
    if (focus.view === 'backups') {
      setBackupClientFilter('all');
      setBackupSearch(name);
      setShowAllBackups(false);
    } else {
      setClientFilter('all');
      setStatusFilter('all');
      setSearch(name);
      setExpandedId(null);
    }
    setViewMode(focus.view);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce]);
  const [companyName, setCompanyName] = useState<string>('Cenas-Support');
  const [reviewSnap, setReviewSnap] = useState<AclSnapshot | null>(null);
  const [reviewLinks, setReviewLinks] = useState<Record<string, string>>({});
  const [latestVersions, setLatestVersions] = useState<Record<string, { windows?: string; windowsServer?: string; linux?: string }>>({});
  const [metricsModal, setMetricsModal]       = useState<{ serviceId: string; name: string } | null>(null);
  const [backupModal, setBackupModal]         = useState<{ serviceId: string; name: string } | null>(null);
  const [offlineBackupModal, setOfflineBackupModal] = useState(false);
  const [offlineBackupServiceId, setOfflineBackupServiceId] = useState('');
  const [offlineBackupNote, setOfflineBackupNote] = useState('Copia física almacenada bajo llave en la caja fuerte del cliente. Esta copia permite reactivar toda la operativa de la empresa ante pérdida total de hardware.');
  const [offlineBackupSubmitting, setOfflineBackupSubmitting] = useState(false);
  const [offlineBackupResult, setOfflineBackupResult] = useState<'ok' | 'err' | null>(null);
  const [yesterdayOutdated, setYesterdayOutdated] = useState<number | null>(null);

  const load = async () => {
    setLoading(true);
    const [{ data: hbData }, { data: backupData }, { data: aclData }, { data: settingsData }] = await Promise.all([
      supabase.from('service_heartbeats').select('*').order('received_at', { ascending: false }).limit(500),
      supabase.from('service_backups').select('*').order('backed_up_at', { ascending: false }).limit(200),
      supabase.from('service_acl_snapshots').select('id,service_id,generated_at,snapshot').order('generated_at', { ascending: false }).limit(50),
      supabase.from('user_settings').select('logo_url,company_name').maybeSingle(),
    ]);
    setHeartbeats(hbData || []);
    setBackups(backupData || []);
    setAclSnapshots((aclData as AclSnapshot[]) || []);
    if (settingsData) {
      if (settingsData.logo_url) setLogoUrl(settingsData.logo_url);
      if (settingsData.company_name) setCompanyName(settingsData.company_name);
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
    fetchLatestVersions().then(setLatestVersions);
  }, []);


  const getServiceName = (id: string) => {
    const s = services.find(sv => sv.id === id);
    return s?.business_name || s?.name || 'Unknown';
  };

  const getClientForService = (serviceId: string) => {
    const s = services.find(sv => sv.id === serviceId);
    if (!s) return null;
    return clients.find(c => c.id === s.client_id);
  };

  // Normalize status values: backup scripts send "success"/"failed",
  // heartbeat scripts send "ok"/"warning"/"error"
  const normalizeStatus = (status: string): string => {
    if (status === 'success') return 'ok';
    if (status === 'failed') return 'error';
    return status;
  };

  // Latest heartbeat per service per source
  const latestPerServiceSource = useMemo(() => {
    const map = new Map<string, ServiceHeartbeat>(); // key: serviceId|source
    for (const hb of heartbeats) {
      const key = `${hb.service_id}|${hb.source}`;
      if (!map.has(key)) map.set(key, hb);
    }
    return map;
  }, [heartbeats]);

  // Latest heartbeat per service (any source, most recent)
  const latestPerService = useMemo(() => {
    const map = new Map<string, ServiceHeartbeat>();
    for (const hb of heartbeats) {
      if (!map.has(hb.service_id)) map.set(hb.service_id, hb);
    }
    return map;
  }, [heartbeats]);

  // Services that have sent at least one heartbeat, grouped
  const serviceCards = useMemo(() => {
    const serviceIds = new Set<string>();
    for (const hb of heartbeats) serviceIds.add(hb.service_id);

    const withHeartbeat = Array.from(serviceIds).map(serviceId => {
      const svc = services.find(s => s.id === serviceId && s.telemetry_enabled === true);
      const client = svc ? clients.find(c => c.id === svc.client_id) : null;

      // All sources for this service
      const sources: ServiceHeartbeat[] = [];
      for (const [key, hb] of latestPerServiceSource.entries()) {
        if (key.startsWith(serviceId + '|')) sources.push(hb);
      }
      sources.sort((a, b) => a.source.localeCompare(b.source));

      const worstStatus = sources.reduce((worst, hb) => {
        if (isHbStale(hb)) return worst === 'error' ? 'error' : 'stale';
        const s = normalizeStatus(hb.status);
        if (s === 'error') return 'error';
        if (s === 'warning' && worst !== 'error') return 'warning';
        return worst;
      }, 'ok' as string);

      const latest = latestPerService.get(serviceId);

      return { serviceId, svc, client, sources, worstStatus, latest };
    });

    // Services that have never reported — shown as 'no-data'
    const silent = services
      .filter(s => !serviceIds.has(s.id) && s.status === 'Active' && s.telemetry_enabled === true)
      .map(svc => {
        const client = clients.find(c => c.id === svc.client_id) ?? null;
        return { serviceId: svc.id, svc, client, sources: [], worstStatus: 'no-data', latest: undefined };
      });

    const order = { error: 0, stale: 1, warning: 2, ok: 3, 'no-data': 4 };
    return [...withHeartbeat, ...silent].sort((a, b) =>
      (order[a.worstStatus as keyof typeof order] ?? 5) - (order[b.worstStatus as keyof typeof order] ?? 5)
    );
  }, [heartbeats, latestPerServiceSource, latestPerService, services, clients]);

  const stats = useMemo(() => {
    const ok       = serviceCards.filter(c => c.worstStatus === 'ok').length;
    const warnings = serviceCards.filter(c => c.worstStatus === 'warning').length;
    const errors   = serviceCards.filter(c => c.worstStatus === 'error').length;
    const stale    = serviceCards.filter(c => c.worstStatus === 'stale').length;
    const noData   = serviceCards.filter(c => c.worstStatus === 'no-data').length;
    return { ok, warnings, errors, stale, noData };
  }, [serviceCards]);

  const outdatedScripts = useMemo(() => {
    if (Object.keys(latestVersions).length === 0) return [];
    const results: { serviceId: string; serviceName: string; clientName: string; source: string; current: string; latest: string; critical: boolean }[] = [];

    function semverSteps(current: string, latest: string): number {
      const parse = (v: string) => v.replace(/^v/, '').split('.').map(Number);
      const [cMaj, cMin, cPatch] = parse(current);
      const [lMaj, lMin, lPatch] = parse(latest);
      if (isNaN(cMaj) || isNaN(lMaj)) return 1;
      if (lMaj !== cMaj) return (lMaj - cMaj) * 100;
      if (lMin !== cMin) return (lMin - cMin) * 10;
      return lPatch - cPatch;
    }

    for (const [, hb] of latestPerServiceSource.entries()) {
      const versions = latestVersions[hb.source];
      if (!versions) continue;
      const payload  = (hb.payload ?? {}) as Record<string, unknown>;
      const latest   = latestFor(hb.source, payload, latestVersions);
      if (!latest) continue;
      const current = payload.script_version != null ? String(payload.script_version) : null;
      if (current === null || cmpVer(current, latest) < 0) {
        const svc = services.find(s => s.id === hb.service_id);
        const steps = current ? semverSteps(current, latest) : 99;
        const client = svc ? clients.find(c => c.id === svc.client_id) : null;
        results.push({
          serviceId: hb.service_id,
          serviceName: svc?.business_name || svc?.name || hb.service_id.slice(0, 8),
          clientName: client?.company_name || '',
          source: hb.source,
          current: current ?? 'unknown',
          latest,
          critical: steps >= 2,
        });
      }
    }
    return results.sort((a, b) => (b.critical ? 1 : 0) - (a.critical ? 1 : 0));
  }, [latestPerServiceSource, latestVersions, services]);

  // Write today's snapshot once outdated count is known; read yesterday's for delta
  useEffect(() => {
    if (Object.keys(latestVersions).length === 0 || outdatedScripts.length === 0) return;
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

    (async () => {
      const { data: yd } = await supabase
        .from('script_version_snapshots')
        .select('outdated_count')
        .eq('snapshot_date', yesterday)
        .maybeSingle();
      if (yd) setYesterdayOutdated(yd.outdated_count);

      // user_id es obligatorio: sin él no se guardaba nunca y la comparación con ayer no aparecía
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const { error } = await supabase
        .from('script_version_snapshots')
        .upsert({ user_id: session.user.id, snapshot_date: today, outdated_count: outdatedScripts.length }, { onConflict: 'user_id,snapshot_date' });
      if (error) console.error('script_version_snapshots:', error.message);
    })();
  }, [latestVersions, outdatedScripts.length]);

  const filteredCards = useMemo(() => {
    let list = serviceCards;
    if (clientFilter !== 'all') list = list.filter(c => c.client?.id === clientFilter);
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(c =>
        (c.svc?.name || '').toLowerCase().includes(q) ||
        (c.svc?.business_name || '').toLowerCase().includes(q) ||
        (c.client?.company_name || '').toLowerCase().includes(q)
      );
    }
    if (statusFilter !== 'all') {
      list = list.filter(c => {
        if (statusFilter === 'stale') return c.worstStatus === 'stale';
        return c.worstStatus === statusFilter;
      });
    }
    return list;
  }, [serviceCards, clientFilter, search, statusFilter]);

  const filteredLog = useMemo(() => {
    let list = heartbeats;
    if (clientFilter !== 'all') {
      const svcIds = new Set(services.filter(s => s.client_id === clientFilter).map(s => s.id));
      list = list.filter(h => svcIds.has(h.service_id));
    }
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(h => {
        const name = getServiceName(h.service_id).toLowerCase();
        return name.includes(q) || h.source.toLowerCase().includes(q) || (h.message || '').toLowerCase().includes(q);
      });
    }
    if (statusFilter === 'stale') {
      list = list.filter(h => isHbStale(h));
    } else if (statusFilter !== 'all') {
      list = list.filter(h => h.status === statusFilter);
    }
    return list;
  }, [heartbeats, clientFilter, search, statusFilter]);

  const timeAgo = (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  };

  const deleteOld = async () => {
    if (!confirm('Delete heartbeats older than 7 days?')) return;
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    await supabase.from('service_heartbeats').delete().lt('received_at', cutoff);
    load();
  };

  const statusDot = (status: string, stale: boolean) => {
    if (stale) return 'bg-gray-300';
    const s = normalizeStatus(status);
    if (s === 'ok') return 'bg-emerald-500';
    if (s === 'warning') return 'bg-amber-500';
    return 'bg-red-500';
  };

  const statusIcon = (status: string, isStale: boolean) => {
    if (isStale) return <Clock className="w-4 h-4 text-gray-400" />;
    const s = normalizeStatus(status);
    if (s === 'ok') return <CheckCircle2 className="w-4 h-4 text-emerald-500" />;
    if (s === 'warning') return <AlertTriangle className="w-4 h-4 text-amber-500" />;
    return <AlertTriangle className="w-4 h-4 text-red-500" />;
  };

  return (
    <>
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Telemetry & Heartbeats</h2>
          <p className="text-sm text-gray-600 mt-1">Monitor incoming data from your automation scripts.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={deleteOld}
            className="flex items-center gap-2 text-gray-600 hover:text-red-600 border border-gray-300 hover:border-red-300 px-3 py-2 rounded-lg text-sm transition-colors">
            <Trash2 className="w-4 h-4" /> Purge 7d+
          </button>
          <button onClick={load}
            className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors">
            <RefreshCw className="w-4 h-4" /> Refresh
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 md:grid-cols-6 gap-3">
        <StatBadge label="Todos" value={stats.ok + stats.warnings + stats.errors + stats.stale + stats.noData} color="blue" onClick={() => { setStatusFilter('all'); setViewMode('cards'); }} active={statusFilter === 'all'} />
        <StatBadge label="Healthy" value={stats.ok} color="emerald" onClick={() => { setStatusFilter(statusFilter === 'ok' ? 'all' : 'ok'); setViewMode('cards'); }} active={statusFilter === 'ok'} />
        <StatBadge label="Warnings" value={stats.warnings} color="amber" onClick={() => { setStatusFilter(statusFilter === 'warning' ? 'all' : 'warning'); setViewMode('cards'); }} active={statusFilter === 'warning'} />
        <StatBadge label="Errors" value={stats.errors} color="red" onClick={() => { setStatusFilter(statusFilter === 'error' ? 'all' : 'error'); setViewMode('cards'); }} active={statusFilter === 'error'} />
        <StatBadge label="Stale" value={stats.stale} color="gray" onClick={() => { setStatusFilter(statusFilter === 'stale' ? 'all' : 'stale'); setViewMode('cards'); }} active={statusFilter === 'stale'} />
        <StatBadge label="No Data" value={stats.noData} color="slate" onClick={() => { setStatusFilter(statusFilter === 'no-data' ? 'all' : 'no-data'); setViewMode('cards'); }} active={statusFilter === 'no-data'} />
      </div>

      {/* Outdated scripts banner */}
      {outdatedScripts.length > 0 && (() => {
        const critical = outdatedScripts.filter(s => s.critical);
        const minor    = outdatedScripts.filter(s => !s.critical);
        const visibleMinor = outdatedExpanded ? minor : [];
        const chip = ({ serviceId, serviceName, clientName, source, current, latest, critical: isCrit }: typeof outdatedScripts[0]) => (
          <div
            key={`${serviceId}-${source}`}
            title={`${clientName ? clientName + ' · ' : ''}${serviceName} · ${source}: ${current} → ${latest}`}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs border cursor-default ${isCrit ? 'bg-red-50 border-red-200' : 'bg-white border-amber-200'}`}
          >
            {clientName && <span className="text-gray-500 truncate max-w-[80px]">{clientName}</span>}
            {clientName && <span className="text-gray-300">·</span>}
            <span className="font-medium text-gray-800 truncate max-w-[100px]">{serviceName}</span>
            <span className="text-gray-400">·</span>
            <span className={`font-mono ${isCrit ? 'text-red-700' : 'text-amber-700'}`}>{source}</span>
            <span className="text-gray-400">·</span>
            <span className="text-gray-400 line-through">{current}</span>
            <span className="text-gray-400">→</span>
            <span className="text-emerald-700 font-semibold">{latest}</span>
          </div>
        );
        return (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span className="text-sm font-semibold text-amber-800">
                {outdatedScripts.length} script{outdatedScripts.length !== 1 ? 's' : ''} outdated
              </span>
              {critical.length > 0 && (
                <span className="text-xs bg-red-100 text-red-700 font-medium px-2 py-0.5 rounded-full">
                  {critical.length} crítico{critical.length !== 1 ? 's' : ''} (2+ versiones)
                </span>
              )}
              {yesterdayOutdated !== null && (() => {
                const delta = yesterdayOutdated - outdatedScripts.length;
                if (delta === 0) return null;
                return (
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${delta > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                    {delta > 0 ? `↓ ${delta} less than yesterday` : `↑ ${Math.abs(delta)} more than yesterday`}
                  </span>
                );
              })()}
            </div>
            {critical.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {critical.map(chip)}
              </div>
            )}
            {minor.length > 0 && (
              <div>
                <button
                  onClick={() => setOutdatedExpanded(v => !v)}
                  className="flex items-center gap-1 text-xs text-amber-700 hover:text-amber-900 font-medium"
                >
                  {outdatedExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  {outdatedExpanded ? 'Ocultar' : `Ver ${minor.length} más (un step atrás)`}
                </button>
                {outdatedExpanded && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {visibleMinor.map(chip)}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Filters + view toggle */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        {(viewMode === 'cards' || viewMode === 'log') && (
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input type="text" value={search} onChange={e => setSearch(e.target.value)}
                placeholder="Search service, client..."
                className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none" />
            </div>
            <select value={clientFilter} onChange={e => setClientFilter(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white">
              <option value="all">— Todos los clientes —</option>
              {clients.filter(c => c.status === 'Active').map(c => (
                <option key={c.id} value={c.id}>{c.company_name}</option>
              ))}
            </select>
          </div>
        )}
        <div className="overflow-x-auto sm:ml-auto shrink-0">
          <div className="inline-flex rounded-lg border border-gray-200 p-0.5 bg-gray-50 whitespace-nowrap">
            <button onClick={() => setViewMode('cards')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'cards' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <LayoutGrid className="w-3.5 h-3.5" /> Cards
            </button>
            <button onClick={() => setViewMode('log')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'log' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <List className="w-3.5 h-3.5" /> Log
            </button>
            <button onClick={() => setViewMode('backups')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'backups' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <HardDrive className="w-3.5 h-3.5" /> Backups
            </button>
            <button onClick={() => setViewMode('acl')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'acl' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Users className="w-3.5 h-3.5" /> ACL
            </button>
            <button onClick={() => setViewMode('sessions')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'sessions' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Monitor className="w-3.5 h-3.5" /> Sesiones
            </button>
            <button onClick={() => setViewMode('wifi')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'wifi' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Wifi className="w-3.5 h-3.5" /> Wi-Fi
            </button>
            <button onClick={() => setViewMode('routers')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'routers' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Lock className="w-3.5 h-3.5" /> Routers
            </button>
            <button onClick={() => setViewMode('updates')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'updates' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Download className="w-3.5 h-3.5" /> Actualizaciones
            </button>
            <button onClick={() => setViewMode('rejects')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${viewMode === 'rejects' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              <Inbox className="w-3.5 h-3.5" /> Envíos
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="text-center py-12 text-gray-500">Loading heartbeats...</div>
      ) : viewMode === 'cards' ? (
        /* ── CARDS VIEW ── */
        filteredCards.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
            <Activity className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500 font-medium">No heartbeats received yet</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredCards.map(({ serviceId, svc, client, sources, worstStatus, latest }) => {
              const slevel = cardStaleLevel(latest);
              return (
              <div key={serviceId} className={`rounded-xl border overflow-hidden ${
                slevel === 'dead'        ? 'bg-orange-50/40 border-orange-300 border-l-4 border-l-orange-500' :
                slevel === 'warn'        ? 'bg-yellow-50/30 border-yellow-300 border-l-4 border-l-yellow-400' :
                worstStatus === 'error'  ? 'bg-white border-red-200' :
                worstStatus === 'warning'? 'bg-white border-amber-200' :
                worstStatus === 'stale'  ? 'bg-white border-gray-200' :
                worstStatus === 'no-data'? 'bg-slate-50 border-slate-200 border-dashed' : 'bg-white border-gray-200'
              }`}>
                {/* Card header */}
                <div className={`px-4 py-3 border-b flex items-start justify-between gap-2 ${
                  worstStatus === 'error' ? 'bg-red-50 border-red-100' :
                  worstStatus === 'warning' ? 'bg-amber-50 border-amber-100' :
                  worstStatus === 'stale' ? 'bg-gray-50 border-gray-100' :
                  worstStatus === 'no-data' ? 'bg-slate-100 border-slate-200' : 'bg-gray-50 border-gray-100'
                }`}>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${statusDot(worstStatus, worstStatus === 'stale')}`} />
                      <span className="font-semibold text-gray-900 text-sm truncate">
                        {svc?.business_name || svc?.name || serviceId.slice(0, 8)}
                      </span>
                    </div>
                    {client && <div className="text-xs text-gray-500 mt-0.5 ml-4">{client.company_name}</div>}
                    <CardIdentityHeader sources={sources} />
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {latest && (
                      <span className="text-xs text-gray-400 whitespace-nowrap">{timeAgo(latest.received_at)}</span>
                    )}
                    <button
                      onClick={() => setMetricsModal({ serviceId, name: svc?.business_name || svc?.name || serviceId.slice(0, 8) })}
                      className="p-1 rounded hover:bg-white/70 text-gray-400 hover:text-blue-600 transition-colors"
                      title="Ver historial de métricas"
                    >
                      <TrendingUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setBackupModal({ serviceId, name: svc?.business_name || svc?.name || serviceId.slice(0, 8) })}
                      className="p-1 rounded hover:bg-white/70 text-gray-400 hover:text-emerald-600 transition-colors"
                      title="Ver historial de backups"
                    >
                      <HardDrive className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Stale banner */}
                {slevel === 'dead' && latest && (
                  <div className="px-4 py-2.5 bg-orange-50 border-b border-orange-200 flex flex-col gap-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-orange-700">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      Script caído o desconectado — sin datos hace más de 72 hs
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-orange-600">
                      <span><span className="text-orange-400">Última señal:</span> {new Date(latest.received_at).toLocaleString('es-UY', { dateStyle: 'short', timeStyle: 'short' })}</span>
                      <span><span className="text-orange-400">Source:</span> {latest.source}</span>
                      {(latest.payload as Record<string, unknown>)?.script_version != null && (
                        <span><span className="text-orange-400">v</span> {String((latest.payload as Record<string, unknown>).script_version)}</span>
                      )}
                    </div>
                  </div>
                )}
                {slevel === 'warn' && (
                  <div className="px-4 py-2 bg-yellow-50 border-b border-yellow-200 flex items-center gap-1.5 text-xs font-medium text-yellow-700">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    Sin datos hace más de 24 hs — verificar script o conexión
                  </div>
                )}

                {/* Sources */}
                <div className="divide-y divide-gray-100">
                  {worstStatus === 'no-data' && (
                    <div className="px-4 py-3 text-xs text-slate-400 italic">No heartbeat received yet</div>
                  )}
                  {sources.map(hb => {
                    const stale = isHbStale(hb);
                    return (
                      <div key={hb.id} className={`px-4 py-2.5 ${stale ? 'opacity-50' : ''}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs text-gray-500">
                            <SourceIcon source={hb.source} />
                            <span className="font-mono font-medium">{hb.source}</span>
                            {stale && <span className="text-gray-400 text-[10px]">(stale)</span>}
                          </div>
                          <div className="flex items-center gap-1">
                            <span className={`w-1.5 h-1.5 rounded-full ${statusDot(hb.status, stale)}`} />
                            <span className={`text-[11px] font-semibold ${
                              stale ? 'text-gray-400' :
                              normalizeStatus(hb.status) === 'ok' ? 'text-emerald-700' :
                              normalizeStatus(hb.status) === 'warning' ? 'text-amber-700' : 'text-red-700'
                            }`}>{stale ? 'stale' : hb.status}</span>
                          </div>
                        </div>
                        <MetricChips hb={hb} latestVersions={latestVersions} />
                        {hb.source === 'system-health' && Array.isArray((hb.payload as Record<string,unknown>)?.disk_smart) && ((hb.payload as Record<string,unknown>).disk_smart as DiskSmartEntry[]).length > 0 && (
                          <DiskSmartPanel disks={(hb.payload as Record<string,unknown>).disk_smart as DiskSmartEntry[]} />
                        )}
                        {hb.source === 'system-health' && Array.isArray((hb.payload as Record<string,unknown>)?.disk_raid) && ((hb.payload as Record<string,unknown>).disk_raid as DiskRaidEntry[]).length > 0 && (
                          <DiskRaidPanel volumes={(hb.payload as Record<string,unknown>).disk_raid as DiskRaidEntry[]} />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              );
            })}
          </div>
        )
      ) : viewMode === 'backups' || viewMode === 'acl' || viewMode === 'sessions' || viewMode === 'wifi' || viewMode === 'routers' || viewMode === 'updates' || viewMode === 'rejects' ? null : (
        /* ── LOG VIEW ── */
        filteredLog.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
            <Activity className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500 font-medium">No entries match your filters</p>
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-gray-600 w-8"></th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Service</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Source</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Status</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Message</th>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Received</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredLog.slice(0, 100).map(hb => {
                    const stale = isHbStale(hb);
                    const client = getClientForService(hb.service_id);
                    const expanded = expandedId === hb.id;
                    return (
                      <Fragment key={hb.id}>
                        <tr className={`hover:bg-gray-50 cursor-pointer ${stale ? 'opacity-60' : ''}`}
                          onClick={() => setExpandedId(expanded ? null : hb.id)}>
                          <td className="px-4 py-3">
                            {expanded ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-gray-900">{getServiceName(hb.service_id)}</div>
                            {client && <div className="text-xs text-gray-500">{client.company_name}</div>}
                          </td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center gap-1 bg-gray-100 px-2 py-0.5 rounded text-xs font-mono">
                              <SourceIcon source={hb.source} />
                              {hb.source}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5">
                              {statusIcon(hb.status, stale)}
                              <span className={`text-xs font-medium ${
                                stale ? 'text-gray-400' :
                                hb.status === 'ok' ? 'text-emerald-700' :
                                hb.status === 'warning' ? 'text-amber-700' : 'text-red-700'
                              }`}>{stale ? 'Stale' : hb.status.toUpperCase()}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-gray-600 max-w-xs truncate">{hb.message || '--'}</td>
                          <td className="px-4 py-3 text-gray-500 text-xs whitespace-nowrap">{timeAgo(hb.received_at)}</td>
                        </tr>
                        {expanded && (
                          <tr className="bg-slate-50">
                            <td colSpan={6} className="px-6 py-4">
                              <div className="mb-3">
                                <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Metrics</div>
                                <MetricChips hb={hb} latestVersions={latestVersions} />
                              </div>
                              <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Raw Payload</div>
                              <pre className="bg-gray-900 text-gray-100 rounded-lg p-4 text-xs overflow-x-auto max-h-48 font-mono">
                                {JSON.stringify(hb.payload, null, 2)}
                              </pre>
                              <div className="mt-2 text-xs text-gray-400">
                                {new Date(hb.received_at).toLocaleString()}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filteredLog.length > 100 && (
              <div className="border-t border-gray-200 px-4 py-3 text-sm text-gray-500 text-center">
                Showing 100 of {filteredLog.length} entries
              </div>
            )}
          </div>
        )
      )}

      {/* Backup History */}
      {viewMode === 'backups' && <div className="space-y-4">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div className="flex items-center gap-2">
            <HardDrive className="w-5 h-5 text-gray-500" />
            <div>
              <h2 className="text-xl font-bold text-gray-900">Backup History</h2>
              <p className="text-sm text-gray-600 mt-0.5">All backup reports received from your scripts.</p>
            </div>
          </div>
          <div className="flex gap-2 flex-wrap items-center">
            <select value={backupClientFilter} onChange={e => setBackupClientFilter(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white">
              <option value="all">All clients</option>
              {clients.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
            </select>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input type="text" value={backupSearch} onChange={e => setBackupSearch(e.target.value)}
                placeholder="Search service, job..."
                className="pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none w-56" />
            </div>
            <button
              onClick={() => { setOfflineBackupModal(true); setOfflineBackupResult(null); }}
              className="flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-sm font-medium transition-colors"
            >
              <Lock className="w-3.5 h-3.5" /> Registrar copia física
            </button>
          </div>
        </div>

        {backupClientFilter !== 'all' && (
          <ClientBackupSummary services={services.filter(s => s.client_id === backupClientFilter)} />
        )}

        {backups.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
            <HardDrive className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500 font-medium">No backup records yet</p>
          </div>
        ) : (() => {
          const filtered = backups.filter(b => {
            const svc = services.find(s => s.id === b.service_id);
            if (backupClientFilter !== 'all' && svc?.client_id !== backupClientFilter) return false;
            if (!backupSearch) return true;
            const q = backupSearch.toLowerCase();
            const name = (svc?.business_name || svc?.name || '').toLowerCase();
            return name.includes(q) || (b.job_name || '').toLowerCase().includes(q) || b.status.includes(q);
          });
          const visible = showAllBackups ? filtered : filtered.slice(0, 25);
          return (
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="text-left px-4 py-3 font-medium text-gray-600">Service</th>
                      <th className="text-left px-4 py-3 font-medium text-gray-600">Client</th>
                      <th className="text-left px-4 py-3 font-medium text-gray-600">Job</th>
                      <th className="text-left px-4 py-3 font-medium text-gray-600">Status</th>
                      <th className="text-left px-4 py-3 font-medium text-gray-600">Size</th>
                      <th className="text-left px-4 py-3 font-medium text-gray-600">Duration</th>
                      <th className="text-left px-4 py-3 font-medium text-gray-600">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {visible.map(b => {
                      const svc = services.find(s => s.id === b.service_id);
                      const client = svc ? clients.find(c => c.id === svc.client_id) : null;
                      return (
                        <tr key={b.id} className="hover:bg-gray-50">
                          <td className="px-4 py-3 font-medium text-gray-900">{svc?.business_name || svc?.name || b.service_id.slice(0, 8)}</td>
                          <td className="px-4 py-3 text-gray-500 text-xs">{client?.company_name || '—'}</td>
                          <td className="px-4 py-3 text-gray-600 font-mono text-xs">
                            {b.job_name || '—'}
                            {(() => { const g = groupLabelOf(svc, b.job_name); return g && (
                              <div className={`font-sans text-[11px] mt-0.5 ${g.hidden ? 'text-gray-400' : 'text-sky-700'}`}>
                                {g.hidden ? `oculto al cliente · ${g.label}` : `cliente ve: ${g.label}`}
                              </div>); })()}
                          </td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                              b.status === 'failed' ? 'text-red-600' :
                              b.status === 'warning' ? 'text-amber-600' : 'text-emerald-600'
                            }`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${b.status === 'failed' ? 'bg-red-500' : b.status === 'warning' ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                              {b.status.toUpperCase()}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-gray-500 text-xs">{b.size_bytes != null ? formatBytes(b.size_bytes) : '—'}</td>
                          <td className="px-4 py-3 text-gray-500 text-xs">{b.duration_seconds != null ? `${b.duration_seconds}s` : '—'}</td>
                          <td className="px-4 py-3 text-gray-500 text-xs whitespace-nowrap">
                            {new Date(b.backed_up_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}{' '}
                            <span className="text-gray-400">{new Date(b.backed_up_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {filtered.length > 25 && (
                <div className="border-t border-gray-200 px-4 py-3 text-center">
                  <button onClick={() => setShowAllBackups(!showAllBackups)} className="text-sm text-blue-600 hover:underline">
                    {showAllBackups ? 'Show less' : `Show all ${filtered.length} records`}
                  </button>
                </div>
              )}
            </div>
          );
        })()}
      </div>}

      {/* NAS SMB Access Control */}
      {viewMode === 'acl' && aclSnapshots.length === 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
          <Users className="w-12 h-12 text-gray-300 mx-auto mb-3" />
          <p className="text-gray-500 font-medium">Sin snapshots ACL todavía</p>
          <p className="text-gray-400 text-sm mt-1">Los scripts NAS/SMB envían reportes de acceso automáticamente.</p>
        </div>
      )}
      {viewMode === 'acl' && aclSnapshots.length > 0 && (
        <div className="space-y-4">
          <div className="flex items-start justify-between flex-wrap gap-4">
            <div className="flex items-center gap-2">
              <Users className="w-5 h-5 text-gray-500" />
              <div>
                <h2 className="text-xl font-bold text-gray-900">Accesos SMB</h2>
                <p className="text-sm text-gray-600 mt-0.5">Usuarios y permisos por carpeta compartida.</p>
              </div>
            </div>
            <select value={aclClientFilter} onChange={e => setAclClientFilter(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white">
              <option value="all">All services</option>
              {services.map(s => <option key={s.id} value={s.id}>{s.business_name || s.name}</option>)}
            </select>
          </div>

          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Servidor</th>
                  <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Generado</th>
                  <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Shares / Usuarios</th>
                  <th className="px-4 py-2.5"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {aclSnapshots
                  .filter(snap => aclClientFilter === 'all' || snap.service_id === aclClientFilter)
                  .map(snap => {
                    const svc = services.find(s => s.id === snap.service_id);
                    const client = clients.find(c => c.id === svc?.client_id);
                    const { shares, users, hostname } = snap.snapshot;
                    return (
                      <tr key={snap.id} className="hover:bg-gray-50">
                        <td className="px-4 py-3">
                          <span className="font-medium text-gray-900">{svc?.business_name || svc?.name || snap.service_id.slice(0, 8)}</span>
                          {hostname && <span className="text-xs text-gray-400 ml-1.5">({hostname})</span>}
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-500 whitespace-nowrap">
                          {new Date(snap.generated_at).toLocaleString('es-UY', { dateStyle: 'short', timeStyle: 'short' })}
                        </td>
                        <td className="px-4 py-3">
                          <span className="text-xs bg-blue-50 text-blue-700 border border-blue-100 px-2 py-0.5 rounded-full font-medium mr-1.5">{shares.length} shares</span>
                          <span className="text-xs bg-gray-50 text-gray-600 border border-gray-200 px-2 py-0.5 rounded-full">{users.length} usuarios</span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2 justify-end">
                            <button
                              onClick={() => exportAclHtml(snap, svc?.business_name || svc?.name || 'NAS', client?.company_name || '', logoUrl, companyName, client?.id, client ? liveDevices[client.id] : [])}
                              className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 border border-blue-200 hover:border-blue-400 px-2 py-1 rounded-lg transition-colors"
                            >
                              <Download className="w-3 h-3" /> PDF
                            </button>
                            {reviewLinks[snap.id] && (
                              <button
                                onClick={() => navigator.clipboard.writeText(reviewLinks[snap.id]).catch(() => {})}
                                className="flex items-center gap-1 text-xs text-emerald-600 hover:text-emerald-800 border border-emerald-200 hover:border-emerald-400 px-2 py-1 rounded-lg transition-colors"
                              >
                                📋 Copiar enlace
                              </button>
                            )}
                            <button
                              onClick={() => setReviewSnap(snap)}
                              className="flex items-center gap-1 text-xs text-violet-600 hover:text-violet-800 border border-violet-200 hover:border-violet-400 px-2 py-1 rounded-lg transition-colors"
                              title="Vista previa: revisá destinatarios y mail antes de enviar"
                            >
                              📨 Revisión
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reviewSnap && (
        <AclReviewSendModal
          snap={reviewSnap}
          service={services.find(s => s.id === reviewSnap.service_id)}
          client={clients.find(c => c.id === services.find(s => s.id === reviewSnap.service_id)?.client_id) ?? null}
          logoUrl={logoUrl}
          onClose={() => setReviewSnap(null)}
          onLink={link => setReviewLinks(p => ({ ...p, [reviewSnap.id]: link }))}
        />
      )}

      {viewMode === 'wifi' && <WifiClientsView services={services} clients={clients} logoUrl={logoUrl} />}
      {viewMode === 'routers' && <RouterSecurityView services={services} clients={clients} />}
      {viewMode === 'updates' && <ScriptUpdatesView services={services} clients={clients} />}
      {viewMode === 'rejects' && <IngestRejectsView services={services} clients={clients} />}

      {/* Sesiones activas SMB / RDP */}
      {viewMode === 'sessions' && (() => {
        type SessionRow = { serviceId: string; serviceName: string; clientName: string; source: string; receivedAt: string; smbSessions: { user: string; machine: string }[]; rdpSessions: number };
        const rows: SessionRow[] = [];
        for (const [, hb] of latestPerServiceSource.entries()) {
          if (hb.source !== 'system-health' && hb.source !== 'rdp') continue;
          const p = (hb.payload ?? {}) as Record<string, unknown>;
          const smbSessions = Array.isArray(p.smb_sessions) ? (p.smb_sessions as { user: string; machine: string }[]) : [];
          const rdpSessions = hb.source === 'rdp' && typeof p.sessions === 'number' ? p.sessions : 0;
          if (smbSessions.length === 0 && rdpSessions === 0) continue;
          const svc = services.find(s => s.id === hb.service_id);
          const client = clients.find(c => c.id === svc?.client_id);
          rows.push({
            serviceId: hb.service_id,
            serviceName: svc?.business_name || svc?.name || hb.service_id.slice(0, 8),
            clientName: client?.company_name || '—',
            source: hb.source,
            receivedAt: hb.received_at,
            smbSessions,
            rdpSessions,
          });
        }
        return (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Monitor className="w-5 h-5 text-gray-500" />
              <div>
                <h2 className="text-xl font-bold text-gray-900">Sesiones activas</h2>
                <p className="text-sm text-gray-600 mt-0.5">Usuarios conectados según el último heartbeat de cada servicio.</p>
              </div>
            </div>
            {rows.length === 0 ? (
              <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
                <Monitor className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                <p className="text-gray-500 font-medium">Sin sesiones activas reportadas</p>
                <p className="text-gray-400 text-sm mt-1">Los scripts reportan sesiones SMB y RDP en el payload del heartbeat.</p>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200">
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Cliente</th>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Servicio</th>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Tipo</th>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Sesiones</th>
                      <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500">Actualizado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {rows.map(r => (
                      <tr key={`${r.serviceId}-${r.source}`} className="hover:bg-gray-50">
                        <td className="px-4 py-3 font-medium text-gray-800 whitespace-nowrap">{r.clientName}</td>
                        <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{r.serviceName}</td>
                        <td className="px-4 py-3">
                          <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full font-mono">{r.source === 'rdp' ? 'RDP' : 'SMB'}</span>
                        </td>
                        <td className="px-4 py-3">
                          {r.smbSessions.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {r.smbSessions.map((s, i) => (
                                <span key={i} className="text-xs bg-blue-50 text-blue-700 border border-blue-100 px-2 py-0.5 rounded-full">
                                  {s.user}{s.machine ? ` · ${s.machine}` : ''}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-xs text-gray-500">{r.rdpSessions} sesión{r.rdpSessions !== 1 ? 'es' : ''} RDP</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-400 whitespace-nowrap">
                          {new Date(r.receivedAt).toLocaleString('es-UY', { dateStyle: 'short', timeStyle: 'short' })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })()}
    </div>

    {metricsModal && (
      <ServiceMetricsModal
        serviceId={metricsModal.serviceId}
        serviceName={metricsModal.name}
        onClose={() => setMetricsModal(null)}
      />
    )}
    {backupModal && (
      <BackupMetricsModal
        serviceId={backupModal.serviceId}
        serviceName={backupModal.name}
        onClose={() => setBackupModal(null)}
      />
    )}
    {offlineBackupModal && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md">
          <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-slate-600" />
              <h2 className="font-semibold text-gray-900">Registrar copia física</h2>
            </div>
            <button onClick={() => setOfflineBackupModal(false)} className="text-gray-400 hover:text-gray-600">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="px-6 py-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Servicio</label>
              <select
                value={offlineBackupServiceId}
                onChange={e => setOfflineBackupServiceId(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white"
              >
                <option value="">Seleccionar servicio…</option>
                {services.map(s => <option key={s.id} value={s.id}>{s.business_name || s.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Nota de custodia</label>
              <textarea
                rows={4}
                value={offlineBackupNote}
                onChange={e => setOfflineBackupNote(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none resize-none"
              />
            </div>
            {offlineBackupResult === 'ok' && (
              <p className="text-sm text-emerald-600 font-medium">✓ Copia física registrada correctamente.</p>
            )}
            {offlineBackupResult === 'err' && (
              <p className="text-sm text-red-600 font-medium">Error al registrar. Verificar servicio e ingest secret.</p>
            )}
          </div>
          <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-3">
            <button onClick={() => setOfflineBackupModal(false)} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-900">Cancelar</button>
            <button
              disabled={!offlineBackupServiceId || offlineBackupSubmitting}
              onClick={async () => {
                if (!offlineBackupServiceId) return;
                setOfflineBackupSubmitting(true);
                setOfflineBackupResult(null);
                try {
                  const { data: svc } = await supabase.from('services').select('ingest_secret').eq('id', offlineBackupServiceId).single();
                  if (!svc?.ingest_secret) throw new Error('no secret');
                  const detailsJson = JSON.stringify([{ job: 'Copia física — Disco externo', status: 'success', size: 0, dur: 0, note: offlineBackupNote }]);
                  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ingest-backup`, {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
                      'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
                      'X-Ingest-Secret': svc.ingest_secret,
                    },
                    body: JSON.stringify({
                      service_id: offlineBackupServiceId,
                      job_name: 'Copia física — Disco externo',
                      status: 'success',
                      size_bytes: 0,
                      duration_seconds: 0,
                      details: detailsJson,
                      backed_up_at: new Date().toISOString(),
                      suppress_email: false,
                    }),
                  });
                  if (!res.ok) throw new Error(await res.text());
                  setOfflineBackupResult('ok');
                  load();
                } catch {
                  setOfflineBackupResult('err');
                } finally {
                  setOfflineBackupSubmitting(false);
                }
              }}
              className="flex items-center gap-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium transition-colors"
            >
              {offlineBackupSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
              Registrar
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

type SoftwareImport = {
  id: string; clientId: string; filename: string; importedAt: string;
  type: 'managengine' | 'entra' | 'device_report';
  rows: { computer: string; os: string; suites: string[]; hasCopilot: boolean; loggedOnUser?: string }[];
  entraDevices?: { deviceName: string; owner: string; osVersion: string; lastSignIn: string }[];
  deviceReportRows?: { hostname: string; ip: string; localUser: string; m365User: string; nasUser: string; os: string; office: string; hasCopilot: boolean; timestamp: string }[];
};

type DeviceReportEntry = { office: string; m365User: string; localUser: string; nasUser: string; os: string; hasCopilot: boolean; timestamp: string; ip: string };

function loadSoftwareForClient(clientId?: string): SoftwareImport[] {
  if (!clientId) return [];
  try {
    const all = JSON.parse(localStorage.getItem('software_inventory_imports') || '[]') as SoftwareImport[];
    return all.filter(f => f.clientId === clientId);
  } catch { return []; }
}

function buildOwnerMapFromImports(files: SoftwareImport[]): Map<string, string> {
  const map = new Map<string, string>();
  files.filter(f => f.type === 'entra').flatMap(f => f.entraDevices ?? [])
    .forEach(d => { if (d.deviceName && d.owner) map.set(d.deviceName.toLowerCase(), d.owner); });
  return map;
}

function buildSuiteMapFromImports(files: SoftwareImport[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  files.filter(f => f.type === 'managengine').flatMap(f => f.rows)
    .forEach(r => { if (r.computer) map.set(r.computer.toLowerCase(), r.suites); });
  return map;
}

// Mapa hostname (lowercase) → datos del device-report.ps1
function buildDeviceReportMap(files: SoftwareImport[]): Map<string, DeviceReportEntry> {
  const map = new Map<string, DeviceReportEntry>();
  files.filter(f => f.type === 'device_report').flatMap(f => f.deviceReportRows ?? [])
    .forEach(r => {
      if (!r.hostname) return;
      const existing = map.get(r.hostname.toLowerCase());
      // Quedar con el registro más reciente si hay varios
      if (!existing || r.timestamp > existing.timestamp) {
        map.set(r.hostname.toLowerCase(), {
          office: r.office, m365User: r.m365User, localUser: r.localUser,
          nasUser: r.nasUser, os: r.os, hasCopilot: r.hasCopilot,
          timestamp: r.timestamp, ip: r.ip,
        });
      }
    });
  return map;
}

/** Equipos que reportan solos (device-report.ps1 v2 → device_reports), agrupados por cliente con la forma de un import */
async function fetchLiveDeviceImports(): Promise<Record<string, SoftwareImport[]>> {
  const { data } = await supabase
    .from('device_reports')
    .select('client_id, hostname, ip, local_user, m365_user, nas_user, os, office, has_copilot, reported_at');
  const out: Record<string, SoftwareImport[]> = {};
  for (const r of data ?? []) {
    if (!out[r.client_id]) {
      out[r.client_id] = [{
        id: `live-${r.client_id}`, clientId: r.client_id, filename: 'Reporte automático',
        importedAt: new Date().toISOString(), type: 'device_report', rows: [], deviceReportRows: [],
      }];
    }
    out[r.client_id][0].deviceReportRows!.push({
      hostname: r.hostname, ip: r.ip ?? '', localUser: r.local_user ?? '', m365User: r.m365_user ?? '',
      nasUser: r.nas_user ?? '', os: r.os ?? '', office: r.office ?? '', hasCopilot: r.has_copilot,
      timestamp: r.reported_at,
    });
  }
  return out;
}

function exportAclHtml(snap: AclSnapshot, serviceName: string, clientName: string, logoUrl: string | null, companyName: string, clientId?: string, liveFiles: SoftwareImport[] = []) {
  const { shares, users, hostname, generated_at } = snap.snapshot;
  const dateStr = new Date(generated_at).toLocaleString('es-UY', { dateStyle: 'long', timeStyle: 'short' });
  const softwareFiles  = [...liveFiles, ...loadSoftwareForClient(clientId)];
  const ownerMap       = buildOwnerMapFromImports(softwareFiles);
  const suiteMap       = buildSuiteMapFromImports(softwareFiles);
  const deviceMap      = buildDeviceReportMap(softwareFiles);
  const hasOwners      = ownerMap.size > 0;
  const hasSuites      = suiteMap.size > 0;
  const hasDeviceReport = deviceMap.size > 0;

  const accessBadge = (access: string) => {
    if (access === 'read/write') return `<span style="background:#d1fae5;color:#065f46;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;">R/W</span>`;
    if (access === 'read only') return `<span style="background:#dbeafe;color:#1e40af;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;">Solo lectura</span>`;
    return `<span style="background:#f3f4f6;color:#6b7280;padding:2px 8px;border-radius:4px;font-size:11px;">Sin acceso</span>`;
  };

  const diskBar = (share: Record<string, any>) => {
    if (share.disk_total_gb == null) return '';
    const pct = share.disk_used_pct ?? 0;
    const barColor = pct >= 90 ? '#ef4444' : pct >= 75 ? '#f59e0b' : '#22c55e';
    return `
      <div style="padding:6px 14px 8px;border-top:1px solid #f3f4f6;display:flex;align-items:center;gap:10px;">
        <span style="font-size:10px;color:#6b7280;white-space:nowrap;">💾 Disco</span>
        <div style="flex:1;background:#f1f5f9;border-radius:4px;height:6px;overflow:hidden;">
          <div style="width:${pct}%;background:${barColor};height:6px;border-radius:4px;"></div>
        </div>
        <span style="font-size:11px;color:#374151;white-space:nowrap;font-weight:600;">${share.disk_used_pct}%</span>
        <span style="font-size:10px;color:#94a3b8;white-space:nowrap;">${share.disk_free_gb} GB libres / ${share.disk_total_gb} GB</span>
      </div>`;
  };

  const sharesHtml = shares.filter(s => s.enabled).map((share: Record<string, any>) => {
    const allPrivs = [
      ...share.users.map((u: any) => ({ name: u.name, access: u.access })),
      ...share.groups.map((g: any) => ({ name: `[${g.name}]`, access: g.access })),
    ];
    const rows = allPrivs.length
      ? allPrivs.map((p: any) => `<tr style="border-top:1px solid #f3f4f6;"><td style="padding:7px 14px;color:#374151;font-size:13px;">${p.name}</td><td style="padding:7px 14px;">${accessBadge(p.access)}</td></tr>`).join('')
      : `<tr><td colspan="2" style="padding:7px 14px;color:#9ca3af;font-style:italic;font-size:12px;">Sin permisos explícitos configurados</td></tr>`;

    const badges = [
      share.readonly ? `<span style="background:#f3f4f6;color:#6b7280;padding:2px 7px;border-radius:4px;font-size:10px;font-weight:700;margin-left:8px;vertical-align:middle;">SOLO LECTURA</span>` : '',
      share.guest_access ? `<span style="background:#fef3c7;color:#92400e;padding:2px 7px;border-radius:4px;font-size:10px;font-weight:700;margin-left:8px;vertical-align:middle;">GUEST</span>` : '',
    ].join('');

    return `
      <div style="margin-bottom:18px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
        <div style="background:#f8fafc;padding:9px 14px;border-bottom:1px solid #e5e7eb;">
          <span style="font-weight:700;color:#111827;font-size:13px;">📁 ${share.smb_name}</span>${badges}
          ${share.comment ? `<span style="color:#94a3b8;font-size:11px;margin-left:10px;">${share.comment}</span>` : ''}
        </div>
        <table style="width:100%;border-collapse:collapse;">
          <thead><tr style="background:#f9fafb;">
            <th style="padding:6px 14px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.5px;">Usuario</th>
            <th style="padding:6px 14px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.5px;">Acceso</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${diskBar(share)}
      </div>`;
  }).join('');

  // Build machine-centric index from NAS login_history
  // machine key → { nasUsers: Set, lastAccess, ip, isActive }
  type MachineEntry = { nasUsers: Map<string, string>; lastAccess: string; ip: string; isActive: boolean };
  const machineIndex = new Map<string, MachineEntry>();

  const typedUsers = users as (AclUser & { active_sessions?: { machine: string; ip: string }[]; login_history?: { machine: string; timestamp: string; ip: string }[] })[];

  // Valid machine name: Windows hostname (alphanum+hyphen, max 63 chars) or IPv4.
  // Rejects UUIDs, user-agents, IPs, empty strings, and anything with spaces/slashes.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const IP_RE   = /^\d{1,3}(\.\d{1,3}){3}$/;
  const isValidMachine = (m: string) =>
    m.length > 0 && m.length <= 63 && /^[\w.\-]+$/.test(m) && !UUID_RE.test(m) && !IP_RE.test(m);
  // Also filter UUID-looking NAS usernames (Entra device auth artifacts)
  const isValidNasUser = (name: string) => name.length > 0 && !UUID_RE.test(name);

  // Index active sessions
  typedUsers.forEach(u => {
    (u.active_sessions ?? []).forEach(s => {
      if (!isValidMachine(s.machine)) return;
      const key = s.machine.toLowerCase();
      if (!machineIndex.has(key)) machineIndex.set(key, { nasUsers: new Map(), lastAccess: '', ip: s.ip, isActive: false });
      const entry = machineIndex.get(key)!;
      entry.nasUsers.set(u.name, u.comment || '');
      entry.isActive = true;
      entry.ip = s.ip;
    });
  });

  // Index login_history
  typedUsers.forEach(u => {
    (u.login_history ?? []).forEach(h => {
      if (!isValidMachine(h.machine)) return;
      const key = h.machine.toLowerCase();
      if (!machineIndex.has(key)) machineIndex.set(key, { nasUsers: new Map(), lastAccess: '', ip: h.ip, isActive: false });
      const entry = machineIndex.get(key)!;
      entry.nasUsers.set(u.name, u.comment || '');
      if (!entry.lastAccess || h.timestamp > entry.lastAccess) {
        entry.lastAccess = h.timestamp;
        entry.ip = h.ip;
      }
    });
  });

  // Union with ManageEngine machines
  suiteMap.forEach((_, key) => { if (isValidMachine(key) && !machineIndex.has(key)) machineIndex.set(key, { nasUsers: new Map(), lastAccess: '', ip: '', isActive: false }); });

  // Build unified rows — sort by machine name, active first
  const allMachines = Array.from(machineIndex.entries()).sort((a, b) => {
    if (a[1].isActive !== b[1].isActive) return a[1].isActive ? -1 : 1;
    return a[0].localeCompare(b[0]);
  });

  // ── Tiempo relativo ───────────────────────────────────────────
  const relativeTime = (ts: string): string => {
    if (!ts) return '—';
    const diffMs = Date.now() - new Date(ts).getTime();
    const days = Math.floor(diffMs / 86400000);
    if (days === 0) return 'hoy';
    if (days === 1) return 'ayer';
    if (days < 30) return `hace ${days} días`;
    const months = Math.floor(days / 30);
    if (months < 12) return `hace ${months} ${months === 1 ? 'mes' : 'meses'}`;
    const years = Math.floor(days / 365);
    return `hace ${years} ${years === 1 ? 'año' : 'años'}`;
  };

  // ── KPIs para resumen ejecutivo ───────────────────────────────
  const totalMachines = allMachines.length;
  const withOffice    = allMachines.filter(([key]) => {
    const dr = deviceMap.get(key);
    const suites = suiteMap.get(key) ?? [];
    return !!(dr?.office || suites.length);
  }).length;
  const withoutOffice = totalMachines - withOffice;
  const inactive90    = allMachines.filter(([, e]) => {
    if (!e.lastAccess) return false;
    return (Date.now() - new Date(e.lastAccess).getTime()) > 90 * 86400000;
  }).length;

  const kpiCard = (value: number | string, label: string, color: string, bg: string) =>
    `<div style="flex:1;min-width:110px;background:${bg};border-radius:10px;padding:12px 16px;text-align:center;">
      <div style="font-size:28px;font-weight:800;color:${color};line-height:1;">${value}</div>
      <div style="font-size:11px;color:#64748b;margin-top:4px;line-height:1.3;">${label}</div>
    </div>`;

  const kpisHtml = `
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:24px;">
      ${kpiCard(totalMachines,  'equipos<br>inventariados', '#1e293b', '#f8fafc')}
      ${kpiCard(withOffice,     'con licencia<br>Office', '#065f46', '#d1fae5')}
      ${withoutOffice > 0 ? kpiCard(withoutOffice, 'sin Office<br>detectado', '#92400e', '#fef3c7') : ''}
      ${inactive90 > 0 ? kpiCard(inactive90, 'sin actividad<br>+90 días', '#991b1b', '#fee2e2') : ''}
    </div>`;

  // ── Equipos sin Office (sección de alertas) ───────────────────
  const noOfficeMachines = allMachines.filter(([key, entry]) => {
    // Solo incluir si tiene historial NAS (está en el radar) pero sin Office
    if (entry.nasUsers.size === 0 && !deviceMap.has(key)) return false;
    const dr = deviceMap.get(key);
    const suites = suiteMap.get(key) ?? [];
    return !dr?.office && suites.length === 0;
  });

  const noOfficeHtml = noOfficeMachines.length > 0 ? `
    <div style="margin-bottom:24px;border:1px solid #fcd34d;border-radius:8px;overflow:hidden;background:#fffbeb;">
      <div style="padding:9px 14px;border-bottom:1px solid #fcd34d;display:flex;align-items:center;gap:8px;">
        <span style="font-size:14px;">⚠️</span>
        <span style="font-weight:700;color:#92400e;font-size:13px;">Equipos sin Office detectado (${noOfficeMachines.length})</span>
        <span style="font-size:11px;color:#b45309;margin-left:4px;">— requieren verificación de licencia</span>
      </div>
      <div style="padding:10px 14px;display:flex;flex-wrap:wrap;gap:8px;">
        ${noOfficeMachines.map(([key, entry]) => {
          const displayName = [...typedUsers.flatMap(u => [...(u.active_sessions ?? []), ...(u.login_history ?? [])]).map(h => h.machine)]
            .find(n => n.toLowerCase() === key) ?? key;
          const last = entry.lastAccess ? relativeTime(entry.lastAccess) : '—';
          return `<span style="background:#fff;border:1px solid #fcd34d;border-radius:6px;padding:4px 10px;font-size:11px;font-family:monospace;color:#78350f;">${displayName} <span style="color:#b45309;font-style:italic;">${last}</span></span>`;
        }).join('')}
      </div>
    </div>` : '';

  // ── Usuarios NAS sin máquina registrada ───────────────────────
  // Usuarios que tienen historial NAS pero ninguna de sus máquinas aparece en machineIndex
  const ghostUsers = typedUsers.filter(u => {
    const hasHistory = (u.login_history ?? []).length > 0 || (u.active_sessions ?? []).length > 0;
    if (!hasHistory) return false;
    const machines = [
      ...(u.active_sessions ?? []).map(s => s.machine),
      ...(u.login_history ?? []).map(h => h.machine),
    ].filter(isValidMachine);
    // Si todas sus máquinas son desconocidas (no están en deviceMap ni suiteMap)
    return machines.length > 0 && machines.every(m => !deviceMap.has(m.toLowerCase()) && !suiteMap.has(m.toLowerCase()));
  });

  const ghostUsersHtml = ghostUsers.length > 0 ? `
    <div style="margin-bottom:24px;border:1px solid #fca5a5;border-radius:8px;overflow:hidden;background:#fff1f2;">
      <div style="padding:9px 14px;border-bottom:1px solid #fca5a5;display:flex;align-items:center;gap:8px;">
        <span style="font-size:14px;">🔍</span>
        <span style="font-weight:700;color:#991b1b;font-size:13px;">Usuarios sin equipo inventariado (${ghostUsers.length})</span>
        <span style="font-size:11px;color:#b91c1c;margin-left:4px;">— acceden al NAS desde máquinas no registradas</span>
      </div>
      <div style="padding:10px 14px;display:flex;flex-wrap:wrap;gap:8px;">
        ${ghostUsers.map(u => {
          const lastTs = [...(u.login_history ?? [])].sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0]?.timestamp ?? '';
          const machines = [...new Set([...(u.active_sessions ?? []), ...(u.login_history ?? [])].map(s => s.machine).filter(isValidMachine))];
          return `<span style="background:#fff;border:1px solid #fca5a5;border-radius:6px;padding:4px 10px;font-size:11px;color:#7f1d1d;">
            <strong>${u.name}</strong>${u.comment ? ` <span style="color:#b91c1c;">(${u.comment})</span>` : ''}
            ${machines.length ? `<span style="color:#94a3b8;margin-left:4px;">vía ${machines.slice(0,2).join(', ')}${machines.length > 2 ? '…' : ''}</span>` : ''}
            ${lastTs ? `<span style="color:#b91c1c;margin-left:4px;font-style:italic;">${relativeTime(lastTs)}</span>` : ''}
          </span>`;
        }).join('')}
      </div>
    </div>` : '';

  const th = (label: string) =>
    `<th style="padding:4px 8px;text-align:left;font-size:10px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.5px;white-space:nowrap;">${label}</th>`;

  const machineRows = allMachines.map(([key, entry]) => {
    const displayName = [...typedUsers.flatMap(u => [...(u.active_sessions ?? []), ...(u.login_history ?? [])]).map(h => h.machine), ...Array.from(suiteMap.keys())]
      .find(n => n.toLowerCase() === key) ?? key;

    const dr    = deviceMap.get(key);                        // device-report.ps1 (fuente prioritaria)
    const meRow = softwareFiles.filter(f => f.type === 'managengine').flatMap(f => f.rows).find(r => r.computer.toLowerCase() === key);

    // Office: device report > ManageEngine (el dr tiene versión exacta del build)
    const suites     = suiteMap.get(key) ?? [];
    const officeText = dr?.office || (suites.length ? suites[0] : '');

    // OS: device report > ManageEngine
    const os = dr?.os || meRow?.os || '';

    // Copilot: device report OR ManageEngine
    const hasCopilot = dr?.hasCopilot ?? meRow?.hasCopilot ?? false;

    // M365 user: device report (leído directo del equipo) > Entra CSV (por deviceName)
    const m365 = dr?.m365User || ownerMap.get(key) || '';

    // IP: sesión activa tiene prioridad, luego device report, luego historial
    const ip = entry.ip || dr?.ip || '';

    // Usuario Windows local (solo disponible desde device report)
    const localUser = dr?.localUser || '';

    // Filtrar usuarios NAS con nombres tipo UUID (auth de dispositivo Entra)
    const nasUsersList = Array.from(entry.nasUsers.entries())
      .filter(([name]) => isValidNasUser(name))
      .map(([name, comment]) =>
        `<span style="display:inline-block;background:#f1f5f9;color:#334155;padding:1px 5px;border-radius:3px;font-size:10px;margin:1px;">${name}${comment ? ` <span style="color:#94a3b8;">(${comment})</span>` : ''}</span>`
      ).join('');

    const isInactive90 = entry.lastAccess && (Date.now() - new Date(entry.lastAccess).getTime()) > 90 * 86400000;
    const rowBg = isInactive90 ? 'background:#fff7f7;' : '';

    const lastAccessHtml = entry.lastAccess
      ? `<span style="font-weight:600;color:${isInactive90 ? '#dc2626' : '#475569'};">${relativeTime(entry.lastAccess)}</span>
         <div style="font-size:9px;color:#94a3b8;">${entry.lastAccess.slice(0, 10)}</div>`
      : '<span style="color:#d1d5db;">—</span>';

    const m365Line = m365 || localUser
      ? `${m365 || ''}${localUser && m365 ? `<div style="font-size:10px;color:#94a3b8;">${localUser}</div>` : localUser ? `<span style="font-size:11px;color:#374151;">${localUser}</span>` : ''}`
      : '<span style="color:#d1d5db;">—</span>';

    return `<tr style="border-top:1px solid #f3f4f6;${rowBg}">
      <td style="padding:3px 8px;font-family:monospace;font-size:11px;font-weight:700;color:#1e293b;white-space:nowrap;">${displayName}</td>
      <td style="padding:3px 8px;font-size:10px;color:#64748b;font-family:monospace;white-space:nowrap;">${ip || '—'}</td>
      <td style="padding:3px 8px;font-size:11px;color:#374151;">${m365Line}</td>
      <td style="padding:3px 8px;font-size:11px;">${nasUsersList || '<span style="color:#d1d5db;font-size:10px;">—</span>'}</td>
      <td style="padding:3px 8px;font-size:10px;color:#64748b;">${os || '—'}</td>
      <td style="padding:3px 8px;font-size:11px;${!officeText ? 'color:#d97706;font-style:italic;' : 'color:#374151;'}">${officeText || 'sin Office'}</td>
      <td style="padding:3px 8px;font-size:10px;white-space:nowrap;">${lastAccessHtml}</td>
    </tr>`;
  }).join('');

  const subtitle = clientName
    ? `Cliente: <strong>${clientName}</strong>${hostname ? ` &nbsp;·&nbsp; Servidor: ${hostname}` : ''}`
    : `${serviceName}${hostname ? ` &nbsp;·&nbsp; ${hostname}` : ''}`;

  const bodyContent = `
    ${pdfHeader({ logoUrl, companyName, title: 'Reporte de Accesos SMB', subtitle, date: dateStr })}

    ${kpisHtml}
    ${noOfficeHtml}
    ${ghostUsersHtml}

    ${pdfSection('Carpetas Compartidas')}
    ${sharesHtml}

    ${pdfSection('Equipos')}
    <p style="font-size:11px;color:${BRAND.textSoft};margin:0 0 12px;">
      <span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px;"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#22c55e;"></span> Sesión activa</span>
      Fuentes: NAS${hasSuites ? ' · ManageEngine' : ''}${hasOwners ? ' · Entra ID' : ''}${hasDeviceReport ? ' · Inventario PowerShell' : ''}
    </p>
    <div style="border:1px solid ${BRAND.border};border-radius:8px;overflow:hidden;">
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr style="background:${BRAND.bg};">
          ${th('Equipo')}${th('IP LAN')}${th('Usuario Windows / M365')}${th('Usuario NAS')}${th('OS')}${th('Office')}${th('Último acceso NAS')}
        </tr></thead>
        <tbody>${machineRows}</tbody>
      </table>
    </div>

    <p class="footer" style="text-align:center;margin-top:20px;padding-top:16px;border-top:1px solid ${BRAND.border};">${companyName} &nbsp;·&nbsp; Reporte generado automáticamente &nbsp;·&nbsp; ${dateStr}</p>
  `;

  openPrintWindow(`Reporte de Accesos SMB — ${clientName || serviceName}`, bodyContent);
}

function StatBadge({ label, value, color, onClick, active }: { label: string; value: number; color: string; onClick: () => void; active: boolean }) {
  const colors: Record<string, string> = {
    blue: 'bg-blue-50 border-blue-200 text-blue-700',
    emerald: 'bg-emerald-50 border-emerald-200 text-emerald-700',
    amber: 'bg-amber-50 border-amber-200 text-amber-700',
    red: 'bg-red-50 border-red-200 text-red-700',
    gray: 'bg-gray-50 border-gray-200 text-gray-700',
    slate: 'bg-slate-50 border-slate-200 text-slate-700',
  };
  return (
    <button onClick={onClick}
      className={`rounded-lg border p-3 text-left transition-all ${colors[color]} ${active ? 'ring-2 ring-offset-1 ring-blue-400' : 'hover:shadow-sm'}`}>
      <div className="text-xl font-bold">{value}</div>
      <div className="text-xs font-medium opacity-80">{label}</div>
    </button>
  );
}

function DiskRaidPanel({ volumes }: { volumes: DiskRaidEntry[] }) {
  return (
    <div className="mt-2 space-y-1.5">
      {volumes.map((v, i) => {
        const dotColor = v.status === 'ok' ? 'bg-emerald-500' : v.status === 'warning' ? 'bg-amber-400' : 'bg-red-500';
        const labelColor = v.status === 'ok' ? 'text-emerald-700' : v.status === 'warning' ? 'text-amber-700' : 'text-red-700';
        return (
          <div key={i} className="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2 text-[11px]">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColor}`} />
              <span className="font-mono font-semibold text-gray-700">{v.name}</span>
              {v.resiliency && (
                <span className="bg-gray-200 text-gray-600 px-1.5 py-0.5 rounded text-[10px] font-medium">{v.resiliency}</span>
              )}
              {v.pool && <span className="text-gray-400 text-[10px]">pool: {v.pool}</span>}
              {v.size_gb != null && <span className="text-gray-400">{v.size_gb} GB</span>}
              <span className={`ml-auto font-semibold ${labelColor}`}>{v.health}</span>
            </div>
            {v.operational && v.operational !== 'OK' && (
              <div className="mt-0.5 text-amber-600 text-[10px]">Estado operacional: {v.operational}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function DiskSmartPanel({ disks }: { disks: DiskSmartEntry[] }) {
  return (
    <div className="mt-2 space-y-1.5">
      {disks.map((d, i) => {
        const dotColor = d.status === 'ok' ? 'bg-emerald-500' : d.status === 'warning' ? 'bg-amber-400' : 'bg-red-500';
        const pctUsedNum = typeof d.pct_used === 'number' ? d.pct_used : null;
        const pctBar = pctUsedNum !== null ? Math.min(pctUsedNum, 100) : null;
        const barColor = pctUsedNum == null ? '' : pctUsedNum > 90 ? 'bg-red-400' : pctUsedNum > 75 ? 'bg-amber-400' : 'bg-emerald-400';
        return (
          <div key={i} className="bg-gray-50 border border-gray-100 rounded-lg px-3 py-2 text-[11px] space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColor}`} />
              <span className="font-mono font-semibold text-gray-700">{d.dev}</span>
              <span className="bg-gray-200 text-gray-600 px-1.5 py-0.5 rounded text-[10px] font-medium">{d.type}</span>
              {d.model && <span className="text-gray-500 truncate max-w-[180px]">{d.model}</span>}
              {d.capacity && <span className="text-gray-400">{d.capacity}</span>}
              <span className={`ml-auto font-semibold ${d.status === 'ok' ? 'text-emerald-700' : d.status === 'warning' ? 'text-amber-700' : 'text-red-700'}`}>
                SMART: {d.smart_health}
              </span>
            </div>
            <div className="flex items-center gap-3 flex-wrap text-gray-500">
              {d.temp_c !== null && (
                <span className={d.temp_c > 65 ? 'text-red-600 font-semibold' : d.temp_c > 55 ? 'text-amber-600' : ''}>
                  🌡 {d.temp_c}°C
                </span>
              )}
              {d.power_on_hours !== null && (
                <span title="Power-On Hours">⏱ {d.power_on_hours.toLocaleString()}h ({Math.round(d.power_on_hours / 24 / 365 * 10) / 10}yr)</span>
              )}
              {d.operational_status && d.operational_status !== 'OK' && (
                <span className="text-amber-600 font-semibold">Op: {d.operational_status}</span>
              )}
              {d.uncorrectable_errors !== null && d.uncorrectable_errors > 0 && (
                <span className="text-amber-600 font-semibold">⚠ {d.uncorrectable_errors} err. incorregibles</span>
              )}
            </div>
            {pctBar !== null && (
              <div className="flex items-center gap-2">
                <span className="text-gray-400 shrink-0">Vida usada:</span>
                <div className="flex-1 bg-gray-200 rounded-full h-1.5 overflow-hidden">
                  <div className={`h-1.5 rounded-full transition-all ${barColor}`} style={{ width: `${pctBar}%` }} />
                </div>
                <span className={`shrink-0 font-semibold ${pctUsedNum! > 90 ? 'text-red-600' : pctUsedNum! > 75 ? 'text-amber-600' : 'text-emerald-700'}`}>
                  {pctUsedNum}%
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Resumen de respaldos del cliente, igual al de su portal (grupos y frecuencias, con historial por día). */
function ClientBackupSummary({ services }: { services: Service[] }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const ids = services.map(s => s.id).join(',');
  useEffect(() => {
    if (!ids) { setRows([]); return; }
    supabase.from('service_backups').select('id,service_id,job_name,status,size_bytes,duration_seconds,backed_up_at,expected_interval_hours')
      .in('service_id', ids.split(',')).order('backed_up_at', { ascending: false }).limit(600)
      .then(({ data }) => setRows(data ?? []));
  }, [ids]);
  if (!rows) return <div className="text-sm text-gray-400 px-1">Cargando el resumen…</div>;
  if (!rows.length) return null;
  return (
    <div className="rounded-xl bg-[#0B192C] p-4">
      <p className="text-xs text-slate-400 mb-3">Así lo ve el cliente en su portal (agrupado según backup_groups de cada servicio).</p>
      <ShareClientContext.Provider value={supabase}>
        <BackupStatus services={services.filter(s => s.status === 'Active')} backups={rows} />
      </ShareClientContext.Provider>
    </div>
  );
}
