// Lo que el portal del cliente dice en su inicio, calculado aparte de la pantalla para poder probarlo.
// Regla: solo lo confirmado. Una copia pendiente se ve en su renglón, pero no cambia la frase de arriba.
import { backupMaxAgeHours, isRetiredJob, jobMaxAgeHours } from './backupSchedule';
import { groupLabelOf } from './backupGroups';
import { hardwareAlerts, type HardwareAlert } from './hardwareAlerts';
import type { ShareRoadmapItem, ShareRoadmapItemUpdate, ShareService, ShareServiceHeartbeat, ShareServiceIncident } from './shareColumns';

export type Tone = 'ok' | 'warn' | 'bad' | 'off';

export type PortalBackup = {
  id: string; service_id: string; job_name: string | null; status: string; size_bytes: number | null;
  duration_seconds: number | null; backed_up_at: string;
  /** Cada cuánto corre el trabajo según la herramienta (kopia-report lo lee de la política de Kopia) */
  expected_interval_hours?: number | null;
};
export type PortalUptimeEvent = {
  id: string; service_id: string; monitor_name: string | null; event_type: string; message: string | null;
  duration_seconds: number | null; occurred_at: string;
};
type NamedService = Pick<ShareService, 'name' | 'business_name'>;

const TZ = 'America/Montevideo';
const HOUR = 3_600_000;
export const nameOf = (s?: NamedService | null) => (s?.business_name || s?.name || 'Equipo').trim();
const dayKey = (d: Date | number) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });
export const monthKey = (d: Date | number = Date.now()) => dayKey(d).slice(0, 7);

/** "hoy 06:16", "ayer 22:00", "27 dic" (con año si es de otro y no es reciente) */
export function when(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('es-UY', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
  if (dayKey(d) === dayKey(now)) return `hoy ${time}`;
  if (dayKey(d) === dayKey(now - 24 * HOUR)) return `ayer ${time}`;
  const old = now - d.getTime() > 300 * 24 * HOUR;
  return d.toLocaleDateString('es-UY', { timeZone: TZ, day: 'numeric', month: 'short', ...(old ? { year: 'numeric' as const } : {}) });
}
/** Fechas sin hora ("2027-01-12"): no pasan por UTC, así no se corren un día */
export const dateText = (ymd: string, year = false) =>
  new Date(`${ymd.slice(0, 10)}T12:00:00`).toLocaleDateString('es-UY', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' as const } : {}) });

export function timeAgo(iso: string, now = Date.now()): string {
  const mins = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'recién';
  if (mins < 60) return `hace ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'ayer' : `hace ${days} días`;
}
export const minutesText = (min: number) => min < 1 ? 'menos de 1 min' : min < 90 ? `${Math.round(min)} min` : `${(min / 60).toLocaleString('es-UY', { maximumFractionDigits: 1 })} h`;
export const hoursText = (n: number) => `${n.toLocaleString('es-UY', { maximumFractionDigits: 2 })} h`;

/* ---------- Respaldos: un renglón por servicio ---------- */

export type BackupRow = { id: string; name: string; tone: Tone; text: string; note?: string; lastGood: string | null; counts: boolean };

export const isPhysicalCopy = (job: string | null) => !!job?.startsWith('Copia física');

export function backupRows(services: ShareService[], backups: PortalBackup[], now = Date.now()): BackupRow[] {
  const rank: Record<Tone, number> = { bad: 0, warn: 1, ok: 2, off: 3 };
  return services.flatMap((s): BackupRow[] => {
    const runs = backups
      .filter(b => b.service_id === s.id && !isPhysicalCopy(b.job_name)
        // El resumen diario de Veeam repite los trabajos; el de backup.sh (Linux) sí es la copia
        && !/^veeam\s*-\s*resumen diario\b/i.test(b.job_name ?? '') && !groupLabelOf(s, b.job_name)?.hidden)
      .sort((a, b) => b.backed_up_at.localeCompare(a.backed_up_at));
    if (!runs.length && !s.last_backup_at) return [];

    const jobs = new Map<string, PortalBackup[]>();
    for (const r of runs) jobs.set(r.job_name ?? '', [...(jobs.get(r.job_name ?? '') ?? []), r]);
    const live = [...jobs.entries()]
      .filter(([, list]) => !isRetiredJob(list[0].backed_up_at, runs[0].backed_up_at, list[0].expected_interval_hours))
      .map(([job, list]) => ({ job, last: list[0], maxAge: jobMaxAgeHours(backupMaxAgeHours(s), job, list.map(r => r.backed_up_at), list[0].expected_interval_hours) }));
    if (runs.length && !live.length) return [];   // todo dado de baja a propósito

    const lastGood = runs.find(r => r.status !== 'failed' && r.status !== 'error')?.backed_up_at ?? (runs.length ? null : s.last_backup_at!);
    // El trabajo más seguido marca cada cuánto tiene que haber una copia nueva
    const limits = live.map(j => j.maxAge).filter((n): n is number => n !== null);
    const limit = limits.length ? Math.min(...limits) : backupMaxAgeHours(s);
    const age = lastGood ? (now - new Date(lastGood).getTime()) / HOUR : Infinity;
    const base = { id: s.id, name: nameOf(s), lastGood };

    if (!lastGood) return [{ ...base, tone: 'bad', text: 'La copia falló', note: 'Lo estamos revisando.', counts: true }];
    if (limit !== null && age > limit * 2) return [{ ...base, tone: 'bad', text: `Atrasado · última ${when(lastGood, now)}`, note: 'Lo estamos revisando.', counts: true }];

    // Fallas de ahora. Las de un trabajo que no volvió a correr en más de una semana suelen ser de uno renombrado.
    const failed = live.filter(j => ['failed', 'error'].includes(j.last.status) && (now - new Date(j.last.backed_up_at).getTime()) / HOUR <= Math.max(j.maxAge ?? 0, 168));
    if (failed.length) {
      const label = groupLabelOf(s, failed[0].job)?.label;
      const what = failed.length > 1 ? `Fallaron ${failed.length} copias` : label ? `Falló “${label}” (${when(failed[0].last.backed_up_at, now)})` : `Una copia falló (${when(failed[0].last.backed_up_at, now)})`;
      return [{ ...base, tone: 'warn', text: when(lastGood, now), note: `${what}. Lo estamos revisando.`, counts: true }];
    }
    if (limit !== null && age > limit) return [{ ...base, tone: 'warn', text: `Pendiente · última ${when(lastGood, now)}`, counts: false }];
    return [{ ...base, tone: 'ok', text: when(lastGood, now), counts: false }];
  }).sort((a, b) => rank[a.tone] - rank[b.tone] || a.name.localeCompare(b.name, 'es'));
}

/* ---------- Equipos: uno por servicio, con su peor estado ---------- */

export type DeviceRow = {
  id: string; name: string; tone: Tone; label: string; reason: string | null; at: string;
  health: ShareServiceHeartbeat | null; counts: boolean;
};
type DiskLike = { status?: string; smart_health?: string; temp_c?: number | null; pct_used?: number | null; uncorrectable_errors?: number; model?: string; dev?: string; name?: string; health?: string };

// Los scripts de Linux informan success/warning/failed y los de Windows ok/warning/error
export const levelOf = (status?: string | null): Tone => status === 'error' || status === 'failed' ? 'bad' : status === 'warning' ? 'warn' : 'ok';

/** El motivo, sin lo interno: quién reinició el equipo y los nombres de los contenedores quedan en el panel */
export function clientIssues(text: string): string {
  return text
    .replace(/\s*\([^()]*\\[^()]*\)/g, '')
    .replace(/Containers ca[ií]dos:\s*([^·]*)/gi, (_, list: string) => {
      const n = (list.match(/\([^()]*\)/g) ?? []).length || 1;
      return `${n} ${n === 1 ? 'servicio interno detenido' : 'servicios internos detenidos'} `;
    })
    .replace(/\s+·/g, ' ·').trim();
}

function healthIssues(p: Record<string, unknown>): string | null {
  if (typeof p.issues === 'string' && p.issues.trim() && p.issues !== 'Normal') return clientIssues(p.issues);
  // Scripts viejos no mandan "issues": armar el motivo con los discos que no están bien
  const list = (v: unknown) => (Array.isArray(v) ? v : []) as DiskLike[];
  const bad = (d: DiskLike) => d?.status && d.status !== 'ok';
  return [
    ...list(p.disk_raid).filter(bad).map(r => `Volumen ${r.name}: ${r.health}`),
    ...list(p.disk_smart).filter(bad).map(d => {
      const why = [
        d.smart_health && !/^(healthy|passed|ok)$/i.test(d.smart_health) ? d.smart_health : null,
        d.temp_c != null ? `${d.temp_c} °C` : null,
        (d.pct_used ?? 0) > 75 ? `desgaste ${d.pct_used}%` : null,
        (d.uncorrectable_errors ?? 0) > 0 ? `${d.uncorrectable_errors} errores de lectura o escritura` : null,
      ].filter(Boolean).join(', ');
      return `Disco ${d.model ?? d.dev}${why ? `: ${why}` : ''}`;
    }),
  ].join(' · ') || null;
}

/** El último informe de cada servicio y origen */
export function latestReports(heartbeats: ShareServiceHeartbeat[]): ShareServiceHeartbeat[] {
  const last = new Map<string, ShareServiceHeartbeat>();
  for (const h of heartbeats) {
    const key = `${h.service_id}|${h.source}`;
    if (!last.has(key) || h.received_at > last.get(key)!.received_at) last.set(key, h);
  }
  return [...last.values()];
}

export function deviceRows(services: ShareService[], heartbeats: ShareServiceHeartbeat[], now = Date.now()): DeviceRow[] {
  const rank: Record<Tone, number> = { bad: 0, warn: 1, off: 2, ok: 3 };
  const reports = latestReports(heartbeats).filter(h => h.source !== 'tailscale');
  return services.flatMap((s): DeviceRow[] => {
    const mine = reports.filter(h => h.service_id === s.id);
    if (!mine.length) return [];
    const rows = mine.map(h => {
      const ageH = (now - new Date(h.received_at).getTime()) / HOUR;
      const level = levelOf(h.status);
      const p = (h.payload ?? {}) as Record<string, unknown>;
      const base = { id: s.id, name: nameOf(s), at: h.received_at, health: h.source === 'system-health' ? h : null };
      if (ageH > 72) return { ...base, tone: 'bad' as Tone, label: 'Sin contacto', reason: `No informa desde hace ${Math.round(ageH / 24)} días`, counts: true };
      if (ageH > 25) return { ...base, tone: 'off' as Tone, label: 'Desactualizado', reason: `Último informe hace ${Math.round(ageH)} h`, counts: false };
      if (level === 'ok') return { ...base, tone: level, label: 'Operativo', reason: null, counts: false };
      const hw = base.health ? hardwareAlerts(p, '')[0]?.title : undefined;
      return { ...base, tone: level, label: level === 'bad' ? 'Crítico' : 'Atención', reason: hw ?? (base.health ? healthIssues(p) : h.message) ?? null, counts: level === 'bad' };
    }).sort((a, b) => rank[a.tone] - rank[b.tone]);
    return [{ ...rows[0], health: rows.find(r => r.health)?.health ?? null }];
  }).sort((a, b) => rank[a.tone] - rank[b.tone] || a.name.localeCompare(b.name, 'es'));
}

/* ---------- Cortes ---------- */

export type UptimeRow = { id: string; name: string; cuts: number; minutes: number; pct: number; downSince: string | null; last: string };
const WINDOW_MS = 30 * 24 * HOUR;

/** Cortes de los últimos 30 días. La duración viene en el aviso de "volvió" (up), no en el de caída. */
export function uptimeRows(services: ShareService[], events: PortalUptimeEvent[], now = Date.now()): UptimeRow[] {
  return services.flatMap((s): UptimeRow[] => {
    const mine = events.filter(e => e.service_id === s.id);
    const spans: [number, number][] = [];
    let downSince: string | null = null;
    for (const monitor of new Set(mine.map(e => e.monitor_name ?? ''))) {
      const list = mine.filter(e => (e.monitor_name ?? '') === monitor).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
      for (const e of list) {
        const t = new Date(e.occurred_at).getTime(), ms = (e.duration_seconds ?? 0) * 1000;
        if (ms) spans.push(e.event_type === 'up' ? [t - ms, t] : [t, t + ms]);
      }
      const end = list[list.length - 1];
      if (end?.event_type === 'down' && !end.duration_seconds) {
        spans.push([new Date(end.occurred_at).getTime(), now]);
        if (!downSince || end.occurred_at < downSince) downSince = end.occurred_at;
      }
    }
    if (!spans.length) return [];
    // Dos monitores del mismo servicio que caen juntos son un solo corte
    spans.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [from, to] of spans.map(([a, b]) => [Math.max(a, now - WINDOW_MS), Math.min(b, now)] as [number, number])) {
      const prev = merged[merged.length - 1];
      if (prev && from <= prev[1]) prev[1] = Math.max(prev[1], to);
      else merged.push([from, to]);
    }
    const ms = merged.reduce((n, [a, b]) => n + Math.max(0, b - a), 0);
    return [{ id: s.id, name: nameOf(s), cuts: merged.length, minutes: ms / 60000, pct: 100 - ms / WINDOW_MS * 100, downSince, last: new Date(merged[merged.length - 1][0]).toISOString() }];
  }).sort((a, b) => a.pct - b.pct);
}
/** Redondea para abajo: con cortes nunca dice 100 % */
export const pctText = (pct: number) => `${(Math.floor(pct * 100) / 100).toLocaleString('es-UY', { maximumFractionDigits: 2 })} %`;

/* ---------- Avisos de hardware y trabajos ---------- */

export type PortalAlert = HardwareAlert & { serviceId: string; reportedAt: string; payload: Record<string, unknown> };
export const isDiskAlert = (key: string) => /-(disk-(?!full)|smart-|raid-)/.test(key);

/**
 * Avisos de hardware de los últimos 3 días. Si la falla de disco ya tiene su trabajo abierto, no se vuelve a
 * pedir: el cliente la ve en "En curso", con la última novedad (ej. "el disco ya se compró").
 */
export function splitAlerts(services: ShareService[], heartbeats: ShareServiceHeartbeat[], roadmap: ShareRoadmapItem[], now = Date.now()) {
  const alerts: PortalAlert[] = latestReports(heartbeats)
    .filter(h => h.source === 'system-health' && now - new Date(h.received_at).getTime() < 72 * HOUR)
    .flatMap(h => {
      const s = services.find(x => x.id === h.service_id);
      const payload = (h.payload ?? {}) as Record<string, unknown>;
      return s ? hardwareAlerts(payload, nameOf(s)).map(a => ({ ...a, key: `${s.id}-${a.key}`, serviceId: s.id, reportedAt: h.received_at, payload })) : [];
    })
    .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1));

  const diskServices = new Set(alerts.filter(a => isDiskAlert(a.key)).map(a => a.serviceId));
  const diskItems = roadmap.filter(r => r.status !== 'Released' && r.category === 'problem' && /\bdiscos?\b/i.test(r.title));
  const handled = new Map<string, string>();   // servicio → trabajo que ya lo atiende
  for (const id of diskServices) {
    // El trabajo puede estar cargado en otro servicio del mismo equipo: vale si no hay duda de cuál es
    const item = diskItems.find(r => r.service_id === id) ?? (diskServices.size === 1 && diskItems.length === 1 ? diskItems[0] : undefined);
    if (item) handled.set(id, item.id);
  }
  return { alerts: alerts.filter(a => !(isDiskAlert(a.key) && handled.has(a.serviceId))), handled };
}

const plain = (t?: string | null) => (t ?? '').split('\n').map(l => l.replace(/^[-•·\s]+/, '').trim()).find(Boolean) ?? '';
/** Una línea para la lista: la última novedad o, si no hay, el comienzo de la descripción */
export function latestNote(item: ShareRoadmapItem, updates: ShareRoadmapItemUpdate[]): { text: string; at: string | null } {
  const last = updates.filter(u => u.roadmap_item_id === item.id && plain(u.note)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return last ? { text: plain(last.note), at: last.created_at } : { text: plain(item.description), at: null };
}

/* ---------- La frase de arriba ---------- */

export function headline(d: {
  incidents: ShareServiceIncident[]; alerts: PortalAlert[]; backups: BackupRow[]; devices: DeviceRow[]; uptime: UptimeRow[];
  services: ShareService[]; roadmap: ShareRoadmapItem[]; handled: Map<string, string>; lastCheck: string | null;
}): { tone: Tone; title: string; text: string } {
  const check = d.lastCheck ? `Último control ${timeAgo(d.lastCheck)}.` : '';
  const active = d.incidents.filter(i => i.status !== 'resolved');
  if (active.length) return { tone: 'bad', title: active.length === 1 ? 'Hay un incidente en curso' : `Hay ${active.length} incidentes en curso`, text: 'Ya lo estamos atendiendo.' };

  const down = d.services.filter(s => s.operational_status === 'Down' || d.uptime.some(u => u.id === s.id && u.downSince));
  if (down.length) return { tone: 'bad', title: down.length === 1 ? `${nameOf(down[0])} no responde` : `${down.length} servicios no responden`, text: 'Ya lo estamos viendo.' };

  if (d.alerts.length) return { tone: d.alerts.some(a => a.severity === 'critical') ? 'bad' : 'warn', title: d.alerts.length === 1 ? 'Hay algo que requiere tu atención' : `Hay ${d.alerts.length} cosas que requieren tu atención`, text: 'Abajo te contamos qué pasa y qué recomendamos.' };

  const review = new Set([
    ...d.backups.filter(b => b.counts).map(b => `b${b.id}`),
    // La falla que ya tiene su trabajo abierto cuenta una sola vez, como trabajo
    ...d.devices.filter(x => x.counts && !d.handled.has(x.id)).map(x => `e${x.id}`),
    ...d.handled.values(),
    // Un problema abierto sigue contando aunque el equipo ya no informe el error
    ...d.roadmap.filter(r => r.category === 'problem' && r.status !== 'Released' && r.status !== 'Planned').map(r => r.id),
    ...d.services.filter(s => s.operational_status === 'Degraded').map(s => `s${s.id}`),
  ]);
  if (review.size) return { tone: 'warn', title: review.size === 1 ? 'Estamos atendiendo un tema' : `Estamos atendiendo ${review.size} temas`, text: `No tenés que hacer nada. ${check}`.trim() };

  // Sin equipos ni respaldos que informen no hay con qué afirmar que todo está bien
  if (!d.devices.length && !d.backups.length) return { tone: 'off', title: 'Tu portal', text: 'Tus servicios, trabajos y horas de soporte.' };
  return { tone: 'ok', title: 'Todo en orden', text: check };
}
