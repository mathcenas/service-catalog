// Lógica de la pantalla Telemetría → Equipos (sin React, para poder probarla sola).
import type { Client, Service, ServiceHeartbeat } from './supabase';

export type RowStatus = 'error' | 'silent' | 'warning' | 'ok' | 'no-data';

export type EquipmentRow = {
  serviceId: string;
  svc: Service;
  name: string;
  client: Client | null;
  kind: string;
  sources: ServiceHeartbeat[];
  status: RowStatus;
  cpu: number | null;
  ram: number | null;
  disk: number | null;
  lastSeen: string | null;
};

const HOUR = 3_600_000;
/** Mismo criterio que la vista service_liveness: los scripts informan cada hora, a las 3 h falta la señal. */
export const SILENT_AFTER_MS = 3 * HOUR;
/** Fuentes que dicen si el equipo está vivo, en orden. El resto (update-scripts, kopia…) corre cada muchas horas. */
const MAIN_SOURCES = ['system-health', 'mikrotik', 'mk-network', 'smb-check'];

export const normStatus = (s: string) => (s === 'success' ? 'ok' : s === 'failed' ? 'error' : s);
const age = (at: string, now: number) => now - new Date(at).getTime();
const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n) : null;
};

/** El informe más nuevo de cada servicio y fuente. */
export function latestByServiceSource(heartbeats: ServiceHeartbeat[]): Map<string, ServiceHeartbeat> {
  const map = new Map<string, ServiceHeartbeat>();
  for (const hb of heartbeats) {
    const key = `${hb.service_id}|${hb.source}`;
    const cur = map.get(key);
    if (!cur || hb.received_at > cur.received_at) map.set(key, hb);
  }
  return map;
}

/** Servicios cuyo estado no se puede saber con los últimos informes cargados: hay que pedir los suyos aparte. */
export function servicesToBackfill(services: Service[], heartbeats: ServiceHeartbeat[]): string[] {
  const withMain = new Set(heartbeats.filter(h => MAIN_SOURCES.includes(h.source)).map(h => h.service_id));
  return services.filter(s => s.telemetry_enabled === true && s.status === 'Active' && !withMain.has(s.id)).map(s => s.id);
}

function kindOf(sources: ServiceHeartbeat[]): string {
  if (sources.some(s => s.source === 'mikrotik' || s.source === 'mk-network')) return 'MikroTik';
  const p = (sources.find(s => s.source === 'system-health')?.payload ?? null) as Record<string, unknown> | null;
  if (!p) return '';
  const os = 'disk_mounts' in p || 'docker_containers' in p || 'load_avg' in p ? 'Linux' : 'Windows';
  const virtual = (p.hardware as { virtual?: boolean } | undefined)?.virtual;
  return virtual == null ? os : `${os} · ${virtual ? 'virtual' : 'físico'}`;
}

const ORDER: Record<RowStatus, number> = { error: 0, silent: 1, warning: 2, 'no-data': 3, ok: 4 };
export const needsAttention = (r: EquipmentRow) => r.status === 'error' || r.status === 'silent' || r.status === 'warning';

export function buildRows(services: Service[], clients: Client[], latest: Map<string, ServiceHeartbeat>, now = Date.now()): EquipmentRow[] {
  const bySvc = new Map<string, ServiceHeartbeat[]>();
  for (const hb of latest.values()) bySvc.set(hb.service_id, [...(bySvc.get(hb.service_id) ?? []), hb]);

  const rows = services
    .filter(s => s.telemetry_enabled === true && (s.status === 'Active' || bySvc.has(s.id)))
    .map((svc): EquipmentRow => {
      const sources = (bySvc.get(svc.id) ?? []).sort((a, b) => a.source.localeCompare(b.source));
      const main = MAIN_SOURCES.map(m => sources.find(s => s.source === m)).find(Boolean)
        ?? sources.reduce<ServiceHeartbeat | undefined>((m, s) => (!m || s.received_at > m.received_at ? s : m), undefined);
      const metrics = (sources.find(s => s.source === 'system-health') ?? sources.find(s => s.source === 'mikrotik'))?.payload as Record<string, unknown> | undefined;

      let status: RowStatus = 'no-data';
      if (main) {
        if (age(main.received_at, now) > SILENT_AFTER_MS) status = 'silent';
        else {
          // Un informe viejo de otra fuente no cuenta: ese problema puede haberse arreglado hace días
          const st = sources.filter(s => age(s.received_at, now) <= 26 * HOUR).map(s => normStatus(s.status));
          status = st.includes('error') ? 'error' : st.includes('warning') ? 'warning' : 'ok';
        }
      }
      return {
        serviceId: svc.id, svc, name: svc.business_name || svc.name,
        client: clients.find(c => c.id === svc.client_id) ?? null,
        kind: kindOf(sources), sources, status,
        cpu: num(metrics?.cpu_pct), ram: num(metrics?.ram_pct), disk: num(metrics?.disk_pct),
        lastSeen: main?.received_at ?? null,
      };
    });
  return rows.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name, 'es'));
}

/** Filas agrupadas por cliente: primero los que tienen algo para mirar. */
export function groupByClient(rows: EquipmentRow[]): { id: string; name: string; rows: EquipmentRow[] }[] {
  const map = new Map<string, { id: string; name: string; rows: EquipmentRow[] }>();
  for (const r of rows) {
    const id = r.client?.id ?? '';
    if (!map.has(id)) map.set(id, { id, name: r.client?.company_name ?? 'Sin cliente', rows: [] });
    map.get(id)!.rows.push(r);
  }
  const worst = (g: { rows: EquipmentRow[] }) => Math.min(...g.rows.map(r => ORDER[r.status]));
  return [...map.values()].sort((a, b) => worst(a) - worst(b) || a.name.localeCompare(b.name, 'es'));
}

export function agoEs(at: string, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000));
  if (min < 1) return 'recién';
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} días`;
}

export type OpenTicket = { id: string; kind: string; title: string; detail: string | null; client_id: string | null; service_id: string | null; opened_at: string };
export type AttentionItem = { id: string; title: string; about: string; detail: string; clientId: string | null; serviceId: string | null; target: 'backups' | 'cards'; since: string };

/** Los tickets abiertos, más los equipos sin señal que todavía no tienen ticket. */
export function buildAttention(tickets: OpenTicket[], rows: EquipmentRow[]): AttentionItem[] {
  const items = tickets.map((t): AttentionItem => {
    const cut = t.title.indexOf(' — ');
    return {
      id: t.id,
      title: cut > 0 ? t.title.slice(0, cut) : t.title,
      about: cut > 0 ? t.title.slice(cut + 3).replace(/\s+/g, ' ').trim() : '',
      // "• CPU alta (96%)\n• …\n(reporte de system-health del …)" → una sola frase
      detail: (t.detail ?? '').split('\n').map(l => l.replace(/^•\s*/, '').trim()).filter(l => l && !/^\(reporte de /.test(l)).join(' · '),
      clientId: t.client_id, serviceId: t.service_id, target: t.kind === 'backup' ? 'backups' : 'cards', since: t.opened_at,
    };
  });
  const withTicket = new Set(tickets.filter(t => t.kind !== 'backup').map(t => t.service_id));
  for (const r of rows) {
    if (r.status !== 'silent' || !r.lastSeen || withTicket.has(r.serviceId)) continue;
    items.push({ id: `silent-${r.serviceId}`, title: 'Sin señal', about: r.name, detail: 'No llegan informes de este equipo.', clientId: r.client?.id ?? null, serviceId: r.serviceId, target: 'cards', since: r.lastSeen });
  }
  return items.sort((a, b) => b.since.localeCompare(a.since));
}

export type BackupLite = { service_id: string; job_name: string | null; status: string; backed_up_at: string };
export type BackupDay = { day: string; ok: number; warning: number; failed: number; failedJobs: string[] };
const uyDay = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Montevideo' });

/** Un trabajo cuenta una vez por día, con su último resultado: reintentar o informar de nuevo no suma. */
export function backupWeek(backups: BackupLite[], now = Date.now()): BackupDay[] {
  const days = Array.from({ length: 7 }, (_, i) => uyDay(new Date(now - (6 - i) * 86_400_000)));
  const last = new Map<string, BackupLite>();
  for (const b of backups) {
    const key = `${uyDay(b.backed_up_at)}|${b.service_id}|${b.job_name ?? ''}`;
    const cur = last.get(key);
    if (!cur || b.backed_up_at > cur.backed_up_at) last.set(key, b);
  }
  return days.map(day => {
    const list = [...last.entries()].filter(([k]) => k.startsWith(`${day}|`)).map(([, b]) => b);
    const failed = list.filter(b => normStatus(b.status) === 'error');
    const warning = list.filter(b => normStatus(b.status) === 'warning');
    return { day, ok: list.length - failed.length - warning.length, warning: warning.length, failed: failed.length, failedJobs: failed.map(b => b.job_name ?? 'sin nombre') };
  });
}
