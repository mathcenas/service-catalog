import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { addTaskNoteInTracker, pushTaskToTracker, reopenTaskInTracker, resolveDefaultProject, resolveTaskInTracker } from "../_shared/taskTracker.ts";

// Cada hora (cron sync-alert-tickets-hourly): calcula las alertas del tablero "Para hoy"
// (mismo criterio que src/components/Dashboard.tsx) y las sincroniza con Task Tracker:
//   - alerta nueva            → abre una tarea (si el cliente tiene proyecto por defecto)
//   - alerta que sigue        → actualiza last_seen_at; si cambiaron los problemas (o pasó un día)
//                               agrega una nota a la tarea con la novedad
//   - alerta que desapareció  → después de 2 chequeos seguidos sin ella, cierra la tarea con una nota
//     (hay una sola tarea abierta por alerta: mientras siga el problema, días o semanas, se suman notas)
//   - problema de equipo nuevo → queda 'pending' y se abre recién si sigue en el chequeo siguiente
//     (un pico de CPU de un solo reporte no abre tarea)
//   - alerta que vuelve dentro de las 24 h del cierre → se reabre esa tarea en vez de crear otra
// Con eso cada tarea cerrada en Task Tracker es una confirmación de que el problema se resolvió.

const DEFAULT_BACKUP_MAX_AGE_HOURS = 26;
const SIGNAL_HOURS = 6;          // sin heartbeat: más tolerante que el tablero (2 h) para no abrir tickets por un corte corto
const CRITICAL_SIGNAL_HOURS = 1; // servicio crítico (services.critical: facturación, dominio, base de datos): avisa a la hora
// Corte de energía: 2+ equipos del mismo sitio que arrancaron con menos de POWER_CLUSTER_MIN de diferencia
// en las últimas POWER_WINDOW_H horas. El ticket sigue abierto mientras algún equipo no haya vuelto.
const POWER_CLUSTER_MIN = 20;
const POWER_WINDOW_H = 12;
const POWER_SILENT_MIN = 75;     // un equipo que reporta cada hora y no aparece hace más que esto: "no volvió"
const CLEAR_CHECKS_TO_RESOLVE = 2;
const HEALTH_HOURS = 3;          // reporte de system-health más viejo que esto no cuenta (lo cubre "dejó de reportar")
// Los MikroTik (mk-network-report) reportan cada 1 a 8 h según su scheduler (lo mandan en
// report_interval_s): los plazos de "dejó de reportar" y de vigencia del reporte se estiran a 1,5 veces
const ROUTER_DEFAULT_INTERVAL_S = 8 * 3600;
const routerEveryH = (p: any) => (Number(p?.report_interval_s) || ROUTER_DEFAULT_INTERVAL_S) / 3600;
const NOTE_EVERY_HOURS = 24;     // aunque nada cambie, una nota por día con el estado actual
const SAME_WORK_HOURS = 3;       // corridas a mano del mismo cliente a menos de esto: un solo arreglo, una sola hora
const REOPEN_WITHIN_HOURS = 24;  // la misma alerta vuelve dentro de este plazo del cierre: se reabre la tarea
// Problemas pasajeros que solos no justifican un ticket (un pico de CPU o RAM)
const TRANSIENT_ISSUE = /^(CPU alta|RAM alta|Load alto)/i;
const FREQUENCY_LABEL: Record<number, string> = { 26: "diario", 74: "días hábiles", 194: "semanal", 770: "mensual" };

type Kind = "backup" | "signal" | "ops" | "health" | "power";
type Alert = {
  key: string; kind: Kind; userId: string; clientId: string | null; serviceId: string;
  title: string; detail: string; priority: "low" | "medium" | "high";
  covered?: boolean;   // ya la cuenta otra alerta: no abre ticket nuevo, pero tampoco cierra el que esté abierto
  failJob?: string | null;   // alerta del servicio por un backup fallido: de qué trabajo es
  issues?: string[];   // problemas sueltos (salud del equipo): para avisar en la tarea qué apareció o se resolvió
};

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const TT_API_KEY = Deno.env.get("TASK_TRACKER_API_KEY");
const TT_BASE = Deno.env.get("TASK_TRACKER_URL");

const fmtUY = (iso: string) => new Date(iso).toLocaleString("es-UY", { timeZone: "America/Montevideo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const hoursSince = (iso: string) => (Date.now() - new Date(iso).getTime()) / 3_600_000;
// "RAM alta (92.4%) · Visor de eventos: 2487× error…" → lista de problemas
// (el reporte de red de los MikroTik ya manda una lista)
const splitIssues = (s: string | string[] | null | undefined) =>
  (Array.isArray(s) ? s.map(String) : String(s ?? "").split(/\s+[·\uFFFD]\s+/))
    .map(t => t.trim()).filter(t => t && t !== "Normal");
// Firma sin números: que un contador suba (2483 → 2487 errores) no es una novedad
const issueSig = (list: string[]) => list.map(t => t.replace(/[\d.,]+/g, "#")).sort().join(" | ");

// Equipos sin un system-health reciente: no se sabe si el problema sigue, así que su ticket de salud
// no cuenta ese chequeo para cerrarse (que deje de reportar no es lo mismo que se haya arreglado)
const healthUnknown = new Set<string>();
// Equipos con un dato de Tailscale reciente (system-health o el control de kopia-report): su ticket de Tailscale
// puede cerrarse aunque el equipo no mande system-health (ej. un NAS o una PC que solo corre kopia-report)
const tailscaleKnown = new Set<string>();

// Backups por trabajo: si no se pudo leer el estado, ningún ticket de trabajo se cierra en este chequeo
let jobsUnknown = false;
// Tickets que se cierran sin horas porque el trabajo dejó de controlarse (no porque se haya arreglado): clave → motivo
const jobGone = new Map<string, string>();
// Trabajos cuya falla ya quedó superada por una corrida buena más nueva informada por objeto ("Veeam - X" →
// "Veeam - X · carpeta"): su ticket se cierra aunque esa copia haya llegado antes de abrirse el ticket
const okByObject = new Set<string>();
// Ticket del servicio ("backup:<id>") que en realidad es de un trabajo: pasa a la clave del trabajo
const rekey = new Map<string, string>();

async function currentAlerts(openKeys: Set<string>): Promise<Alert[]> {
  healthUnknown.clear();
  tailscaleKnown.clear();
  jobsUnknown = false;
  jobGone.clear();
  okByObject.clear();
  rekey.clear();
  const { data: services } = await supabase
    .from("services")
    .select("id, name, business_name, client_id, user_id, status, operational_status, telemetry_enabled, last_backup_at, backup_max_age_hours, site_id, critical, specifications")
    .eq("status", "Active");
  const active = (services ?? []) as any[];
  if (!active.length) return [];
  const ids = active.map(s => s.id);
  const alerts: Alert[] = [];
  const name = (s: any) => s.business_name || s.name;
  const base = (s: any) => ({ userId: s.user_id, clientId: s.client_id ?? null, serviceId: s.id });

  // Backups: fallido en 48 h sin uno bueno después, o sin backup dentro de su frecuencia
  const since48 = new Date(Date.now() - 48 * 3_600_000).toISOString();
  const { data: fails } = await supabase
    .from("service_backups")
    .select("service_id, job_name, backed_up_at")
    // Por la hora del backup, no la de carga: un registro cargado tarde (backfill) no es un fallo nuevo
    .in("service_id", ids).in("status", ["failed", "error"]).gte("backed_up_at", since48)
    .order("backed_up_at", { ascending: false });
  const lastFail: Record<string, any> = {};
  for (const f of fails ?? []) if (!lastFail[f.service_id]) lastFail[f.service_id] = f;

  for (const s of active) {
    const maxAge = s.backup_max_age_hours === 0 ? null : (s.backup_max_age_hours ?? DEFAULT_BACKUP_MAX_AGE_HOURS);
    if (maxAge === null) continue;
    const fail = lastFail[s.id];
    if (fail && !(s.last_backup_at && new Date(s.last_backup_at) > new Date(fail.backed_up_at))) {
      alerts.push({ ...base(s), key: `backup:${s.id}`, kind: "backup", priority: "high", failJob: fail.job_name,
        title: `Backup fallido — ${name(s)}`,
        detail: `Último backup fallido el ${fmtUY(fail.backed_up_at)}${fail.job_name ? ` (${fail.job_name})` : ""}.` });
      continue;
    }
    if (s.last_backup_at && hoursSince(s.last_backup_at) >= maxAge) {
      const h = Math.round(hoursSince(s.last_backup_at));
      alerts.push({ ...base(s), key: `backup:${s.id}`, kind: "backup", priority: h > maxAge * 2 ? "high" : "medium",
        title: `Backup vencido — ${name(s)}`,
        detail: `Sin backup hace ${h} h (frecuencia ${FREQUENCY_LABEL[maxAge] ?? `cada ${maxAge} h`}). Último: ${fmtUY(s.last_backup_at)}.` });
    }
  }
  // Cada trabajo tiene su propia alerta: que uno falle no tapa ni cierra la de otro (RMI, 12/2026: el ticket
  // de una Kopia parada se cerraba como "Resuelto" cada vez que fallaba Cobian en el mismo servicio)
  const jobAlerts = await backupJobAlerts(active, openKeys);
  const jobKeys = new Set(jobAlerts.map(a => a.key));
  for (let i = alerts.length - 1; i >= 0; i--) {
    const a = alerts[i];
    if (a.failJob === undefined) {
      // Vencido: no reporta ningún trabajo. Un solo ticket por el servicio, sin abrir uno por trabajo
      for (const j of jobAlerts) if (j.serviceId === a.serviceId) j.covered = true;
    } else if (a.failJob && jobKeys.has(`backup-job:${a.serviceId}:${a.failJob}`)) {
      rekey.set(a.key, `backup-job:${a.serviceId}:${a.failJob}`);
      alerts.splice(i, 1);
    } else if (a.failJob && JOB_SKIP.test(a.failJob) && jobAlerts.some(j => j.serviceId === a.serviceId)) {
      a.covered = true;   // el resumen repite la falla de un trabajo que ya tiene su alerta
    }
  }
  alerts.push(...jobAlerts);

  // Dejó de reportar: telemetría activada, reportó alguna vez y no reporta hace SIGNAL_HOURS
  // Último reporte de cada servicio con una consulta por servicio (limit 1). Antes se pedían todos
  // los heartbeats de las últimas horas de una vez: la API devuelve como máximo 1000 filas y, con
  // más reportes que eso, los servicios que quedaban afuera parecían "sin reportar" (tickets falsos).
  const monitored = active.filter(s => s.telemetry_enabled);
  const lastBeat: Record<string, string | null> = {};
  const lastBeatEveryH: Record<string, number> = {};   // cada cuánto se espera reporte (0 = el estándar)
  const lastHealth: Record<string, any> = {};
  for (let i = 0; i < monitored.length; i += 10) {
    await Promise.all(monitored.slice(i, i + 10).map(async (s) => {
      const [{ data: any1 }, { data: sh }] = await Promise.all([
        supabase.from("service_heartbeats").select("received_at, source, every:payload->report_interval_s")
          .eq("service_id", s.id).order("received_at", { ascending: false }).limit(1).maybeSingle(),
        supabase.from("service_heartbeats").select("service_id, source, status, payload, received_at")
          .eq("service_id", s.id).in("source", ["system-health", "mk-network"]).order("received_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      lastBeat[s.id] = any1?.received_at ?? null;
      lastBeatEveryH[s.id] = any1?.source === "mk-network" ? routerEveryH({ report_interval_s: any1?.every }) : 0;
      if (sh) lastHealth[s.id] = sh;
    }));
  }
  if (monitored.length) {
    for (const s of monitored) {
      const lastAt = lastBeat[s.id];
      if (!lastAt) continue; // nunca reportó: es configuración pendiente, no un incidente
      const signalH = s.critical ? CRITICAL_SIGNAL_HOURS : SIGNAL_HOURS;
      if (hoursSince(lastAt) < Math.max(signalH, (lastBeatEveryH[s.id] ?? 0) * 1.5)) continue;
      const last = { received_at: lastAt };
      const h = Math.round(hoursSince(last.received_at));
      alerts.push({ ...base(s), key: `signal:${s.id}`, kind: "signal", priority: h > 24 ? "high" : "medium",
        title: `Dejó de reportar — ${name(s)}`,
        detail: `Sin heartbeats desde el ${fmtUY(last.received_at)} (${h} h).` });
    }
  }

  // Salud del equipo: el último system-health está en "failed" por algo más que un pico de CPU/RAM
  // (disco con errores de hardware, disco lleno, RAID, discos que Windows dejó de ver…).
  // En los routers, el reporte de red (mk-network) cumple el mismo papel: túnel VPN caído.
  if (monitored.length) {
    for (const s of monitored) {
      const lh = lastHealth[s.id];
      const validH = lh?.source === "mk-network" ? Math.max(HEALTH_HOURS, routerEveryH(lh.payload) * 1.5) : HEALTH_HOURS;
      const h = lh && hoursSince(lh.received_at) < validH ? lh : null;
      if (!h) { healthUnknown.add(s.id); continue; }
      if (!["failed", "error"].includes(h.status)) continue;
      const issues = splitIssues(h.payload?.issues);
      const serious = issues.filter(t => !TRANSIENT_ISSUE.test(t));
      if (!serious.length) continue;
      alerts.push({ ...base(s), key: `health:${s.id}`, kind: "health", priority: "high", issues,
        title: `Problema en el equipo — ${name(s)}`,
        detail: issues.map(t => `• ${t}`).join("\n") + `\n(reporte de ${h.source === "mk-network" ? "red del router" : "system-health"} del ${fmtUY(h.received_at)})` });
    }
  }

  // Tailscale desconectado (los backups a la nube viajan por ahí)
  alerts.push(...await tailscaleAlerts(monitored, lastHealth));

  // Corte de energía por sitio
  alerts.push(...await powerAlerts(monitored, lastBeat, lastHealth, lastBeatEveryH));

  // Recursos compartidos que desaparecieron (snapshot de permisos de smb-check / NAS)
  alerts.push(...await shareAlerts(active));

  // Túnel VPN sitio a sitio caído más de 10 min (peers WireGuard "watched" del reporte de red)
  alerts.push(...siteVpnAlerts(monitored, lastHealth));

  // Servicio caído o degradado
  for (const s of active.filter(s => s.operational_status === "Down" || s.operational_status === "Degraded")) {
    const down = s.operational_status === "Down";
    alerts.push({ ...base(s), key: `ops:${s.id}`, kind: "ops", priority: down ? "high" : "medium",
      title: `${down ? "Servicio caído" : "Servicio degradado"} — ${name(s)}`,
      detail: `Estado operativo: ${s.operational_status}.` });
  }
  return alerts;
}

// Backups por trabajo. La alerta del servicio mira el último backup de cualquier trabajo: con un Cobian
// diario OK, un Kopia parado días no se veía (RMI, 30/11), ni una réplica de Veeam que falla todas las
// noches mientras otro trabajo sale bien. Acá cada trabajo se compara con su propia frecuencia.
const JOB_RETIRED_DAYS = 14;  // sin correr hace más: dado de baja o renombrado (la alerta del servicio cubre el silencio total)
const JOB_FAILED_HOURS = 72;
// Trabajo dado de baja a propósito (ej. una copia que se desactivó): se marca con expected_interval_hours = 87600
// en su última corrida. No alerta más, cierra su ticket y conserva el historial.
const JOB_OFF_INTERVAL_H = 87600;
// Nombre que usan todos los servidores Linux (backup.sh): el mismo nombre en otro servicio no es el mismo trabajo
const JOB_GENERIC = /^Resumen diario\b/i;
const JOB_KEY = /^backup-job:([0-9a-f-]{36}):(.+)$/;
const JOB_SKIP =/^veeam\s*-\s*resumen diario\b|^Copia física/i;   // resúmenes que repiten otros trabajos; copias manuales
async function backupJobAlerts(active: any[], openKeys: Set<string>): Promise<Alert[]> {
  const { data, error } = await supabase.rpc("backup_job_status", { p_days: 35 });
  if (error) { console.error("[sync-alert-tickets] backup_job_status:", error.message); jobsUnknown = true; return []; }
  const rows = (data ?? []) as { service_id: string; job_name: string; last_at: string; last_status: string;
    expected_h: number | null; run_days: number; median_gap_h: number | null; last_failed_at: string | null }[];
  const byId = new Map(active.map(s => [s.id, s]));
  // Un trabajo que ahora reporta en otro servicio del mismo cliente (se cambió el servicio del script): el viejo no cuenta
  const newestByClientJob = new Map<string, string>();
  for (const r of rows) {
    const s = byId.get(r.service_id); if (!s) continue;
    const k = `${s.client_id}|${r.job_name}`;
    if ((newestByClientJob.get(k) ?? "") < r.last_at) newestByClientJob.set(k, r.last_at);
  }
  // El mismo trabajo con más detalle en el nombre y una corrida buena más nueva: "Daily · NASFiles" (destino sin
  // montar) → "Daily · NASFiles → Mayo2025"; "Veeam - X" (falló entero) → "Veeam - X · (carpeta)"
  const okAfter = (r: { service_id: string; job_name: string; last_at: string }, sep: string) => rows.some(o =>
    o.service_id === r.service_id && o.job_name.startsWith(r.job_name + sep) && o.last_at > r.last_at &&
    o.last_status !== "failed" && o.last_status !== "error");
  for (const key of openKeys) {
    const m = key.match(JOB_KEY);
    if (!m) continue;
    const s = byId.get(m[1]);
    if (!s) jobGone.set(key, "el servicio ya no está activo");
    else if (s.backup_max_age_hours === 0) jobGone.set(key, "el servicio no controla backups");
  }
  const out: Alert[] = [];
  for (const r of rows) {
    const s = byId.get(r.service_id);
    if (!s || s.backup_max_age_hours === 0 || JOB_SKIP.test(r.job_name)) continue;
    const jobKey = `backup-job:${s.id}:${r.job_name}`;
    if (Number(r.expected_h) >= JOB_OFF_INTERVAL_H) { jobGone.set(jobKey, `el trabajo "${r.job_name}" se dio de baja`); continue; }
    const age = hoursSince(r.last_at);
    // Con ticket abierto no se da por retirado: un trabajo parado dos semanas sigue siendo un problema
    if (age > JOB_RETIRED_DAYS * 24 && !openKeys.has(jobKey)) continue;
    if (!JOB_GENERIC.test(r.job_name) && newestByClientJob.get(`${s.client_id}|${r.job_name}`) !== r.last_at) { jobGone.set(jobKey, "ahora reporta en otro servicio del cliente"); continue; }
    if (okAfter(r, " → ")) { jobGone.set(jobKey, "ahora se informa por destino, y esas copias están bien"); continue; }
    if (okAfter(r, " · ")) { okByObject.add(jobKey); continue; }
    const label = `${s.business_name || s.name} (${r.job_name})`;
    const base = { userId: s.user_id, clientId: s.client_id ?? null, serviceId: s.id, key: jobKey, kind: "backup" as Kind };
    // Fallido: abre ticket solo si es reciente, y el que ya está abierto sigue hasta que haya una corrida buena
    if ((r.last_status === "failed" || r.last_status === "error") && (age <= JOB_FAILED_HOURS || openKeys.has(jobKey))) {
      out.push({ ...base, priority: "high", title: `Backup fallido — ${label}`,
        detail: `La última corrida del trabajo "${r.job_name}" falló (${fmtUY(r.last_at)}). Otros trabajos del equipo pueden estar bien: este no.` });
      continue;
    }
    const cadence = Number(r.expected_h) || (r.run_days >= 3 ? Number(r.median_gap_h) : 0);
    if (!cadence) continue;   // trabajo nuevo o manual: todavía no se sabe cada cuánto corre
    let late = age;
    let limit = Math.max(cadence * 1.5, cadence + 12);
    // Trabajo diario que no corre algunos días (ej. "Respaldo memory 11am", de lunes a sábado): esos días
    // no cuentan como atraso, y se da un día de margen porque el informe de Veeam llega recién a la mañana
    // siguiente (la corrida del lunes 11:00 se informa el martes 07:00)
    if (cadence <= 30 && age > limit) {
      const off = await offDays(r.service_id, r.job_name);
      if (off.size) {
        late = age - offHoursSince(r.last_at, off);
        limit = Math.max(cadence * 2, cadence + 24);
      }
    }
    // Retraso del informe: Veeam manda una vez por día (07:00) las corridas del día anterior; una corrida de
    // las 11:00 llega ~20 h después. Se suma al margen el retraso que tuvo el último informe de este trabajo.
    if (late > limit) late -= await reportLagHours(r.service_id, r.job_name, r.last_at);
    if (late <= limit) continue;
    out.push({ ...base, priority: age > cadence * 3 ? "high" : "medium", title: `Backup atrasado — ${label}`,
      detail: `El trabajo "${r.job_name}" corre ${cadence >= 23 && cadence <= 25 ? "una vez por día" : `cada ${Math.round(cadence)} h`}${late !== age ? " (sin contar los días que no corre)" : ""} y no reporta desde el ${fmtUY(r.last_at)} (${Math.round(age)} h).` });
  }
  return out;
}

// ¿El trabajo volvió a correr bien después de abrirse el ticket? Que la alerta no aparezca no alcanza
// manualAt: la copia buena se corrió a mano (trabajo de una persona). jobName null = cualquier trabajo del servicio
async function jobRecovered(serviceId: string, jobName: string | null, openedAt: string): Promise<{ records: number; ok: boolean; manualAt?: string }> {
  const { data, error } = await supabase.from("service_backups").select("job_name, status, created_at, run_mode")
    .eq("service_id", serviceId).order("backed_up_at", { ascending: false }).limit(1000);
  if (error || !data) return { records: 1, ok: false };
  const same = (data as any[]).filter(b => jobName === null || b.job_name === jobName || String(b.job_name ?? "").startsWith(jobName + " · "));
  const last = same[0];
  if (jobName !== null && !same.some(b => b.job_name === jobName)) {
    const { count, error: cErr } = await supabase.from("service_backups").select("id", { count: "exact", head: true })
      .eq("service_id", serviceId).eq("job_name", jobName);
    if (cErr || count === null) return { records: 1, ok: false };
    if (!count) return { records: 0, ok: false };
  }
  const good = (b: any) => !["failed", "error"].includes(b.status) && Date.parse(b.created_at) >= Date.parse(openedAt);
  return { records: 1, ok: !!last && good(last), manualAt: same.find(b => b.run_mode === "manual" && good(b))?.created_at };
}

// Días de la semana en Uruguay: 0 = domingo, 6 = sábado
const dowUY = (t: number) => new Date(new Date(t).toLocaleString("en-US", { timeZone: "America/Montevideo" })).getDay();
// Horas entre la corrida y su llegada al portal (último informe del trabajo; como mucho 24 h)
async function reportLagHours(serviceId: string, jobName: string, lastAt: string): Promise<number> {
  const { data } = await supabase.from("service_backups").select("created_at")
    .eq("service_id", serviceId).eq("job_name", jobName).eq("backed_up_at", lastAt).limit(1).maybeSingle();
  if (!data?.created_at) return 0;
  return Math.min(24, Math.max(0, (Date.parse(data.created_at) - Date.parse(lastAt)) / 3_600_000));
}
// Horas de los días "off" (hora de Uruguay) desde "iso" hasta ahora
function offHoursSince(iso: string, off: Set<number>): number {
  let h = 0;
  for (let t = Date.parse(iso); t < Date.now(); t += 3_600_000) if (off.has(dowUY(t))) h++;
  return h;
}
// Días de la semana en que el trabajo no corrió ninguna vez en las últimas 5 semanas (con al menos 8 corridas;
// como mucho 3 días, si no es un trabajo semanal o irregular y se usa la regla normal)
async function offDays(serviceId: string, jobName: string): Promise<Set<number>> {
  const { data } = await supabase.from("service_backups").select("backed_up_at")
    .eq("service_id", serviceId).eq("job_name", jobName)
    .gte("backed_up_at", new Date(Date.now() - 35 * 86_400_000).toISOString()).limit(300);
  const runs = (data ?? []).map((x: any) => Date.parse(x.backed_up_at));
  if (runs.length < 8) return new Set();
  const seen = new Set(runs.map(dowUY));
  const off = new Set([0, 1, 2, 3, 4, 5, 6].filter(d => !seen.has(d)));
  return off.size <= 3 ? off : new Set();
}

// Tailscale: el system-health manda el estado (backend) y kopia-report el ping al repositorio.
// Avisa si se desconectó un equipo donde estaba funcionando (NeedsLogin = se cerró la sesión o venció la
// clave), si kopia-report no llega al repositorio, o si la clave del equipo vence en una semana.
const TS_KEY_WARN_DAYS = 7;
async function tailscaleAlerts(monitored: any[], lastHealth: Record<string, any>): Promise<Alert[]> {
  const out: Alert[] = [];
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  for (const s of monitored) {
    const lh = lastHealth[s.id];
    const ts = lh?.source === "system-health" && hoursSince(lh.received_at) < HEALTH_HOURS ? lh.payload?.tailscale : null;
    const issues: string[] = [];
    if (ts && typeof ts === "object" && ts.backend && ts.backend !== "Running") {
      const { count } = await supabase.from("service_heartbeats").select("id", { count: "exact", head: true })
        .eq("service_id", s.id).eq("source", "system-health").gte("received_at", since).eq("payload->tailscale->>backend", "Running");
      if (count) issues.push(ts.backend === "NeedsLogin"
        ? "Tailscale desconectado: pide iniciar sesión (se cerró la sesión del usuario o venció la clave)"
        : `Tailscale detenido (${ts.backend})`);
    }
    // key_days_left viene vacío en el script de Windows: se calcula con key_expiry (Number(null) daba 0 = "vence hoy")
    const kdl = ts?.self?.key_days_left != null ? Number(ts.self.key_days_left)
      : ts?.self?.key_expiry ? (Date.parse(ts.self.key_expiry) - Date.now()) / 86_400_000 : NaN;
    if (ts?.backend === "Running" && ts?.self?.key_expiry && Number.isFinite(kdl) && kdl <= TS_KEY_WARN_DAYS) {
      issues.push(`La clave de Tailscale de ${ts.self.name ?? "este equipo"} vence en ${Math.max(0, Math.round(kdl))} días: desactivar el vencimiento en la consola`);
    }
    const { data: ping } = await supabase.from("service_heartbeats").select("status, message, received_at")
      .eq("service_id", s.id).eq("source", "tailscale").order("received_at", { ascending: false }).limit(1).maybeSingle();
    if (ts || (ping && hoursSince(ping.received_at) < 26)) tailscaleKnown.add(s.id);
    if (ping && hoursSince(ping.received_at) < 26 && ping.status === "failed") {
      issues.push(`${ping.message ?? "Sin conectividad Tailscale"} (control de Kopia del ${fmtUY(ping.received_at)}): los backups a la nube no salen`);
    }
    if (!issues.length) continue;
    out.push({ userId: s.user_id, clientId: s.client_id ?? null, serviceId: s.id, key: `tailscale:${s.id}`, kind: "health",
      priority: issues.some(t => !t.startsWith("La clave")) ? "high" : "medium", issues,
      title: `Tailscale — ${s.business_name || s.name}`, detail: issues.map(t => `• ${t}`).join("\n") });
  }
  return out;
}

// Un recurso compartido que se vio en los últimos 7 días y no está en el último snapshot de permisos:
// las apps que apuntan a \\SERVIDOR\<recurso> dejan de encontrar sus datos (pasó con Memory en RMI)
// Túneles VPN entre sedes: en el reporte de red (mk-network) los peers WireGuard de monitoreo vienen con
// watched=true. Si al momento del reporte el handshake tiene más de SITE_VPN_DOWN_S (10 min), el túnel está
// caído. Como el router reporta cada 1 a 8 h, un corte corto entre reportes no genera ruido (no se alerta).
const SITE_VPN_DOWN_S = 600;
function siteVpnAlerts(monitored: any[], lastHealth: Record<string, any>): Alert[] {
  const out: Alert[] = [];
  for (const s of monitored) {
    const lh = lastHealth[s.id];
    if (lh?.source !== "mk-network") continue;
    const validH = Math.max(HEALTH_HOURS, routerEveryH(lh.payload) * 1.5);
    if (hoursSince(lh.received_at) >= validH) continue;   // reporte viejo: lo cubre "dejó de reportar"
    const down: string[] = [];
    for (const iface of (lh.payload?.wireguard ?? []) as any[]) {
      if (iface?.disabled) continue;
      for (const peer of (iface.peers ?? []) as any[]) {
        if (!peer?.watched || peer?.disabled) continue;
        const hs = Number(peer.last_handshake_s ?? -1);
        if (hs < 0 || hs > SITE_VPN_DOWN_S) {
          const name = String(peer.comment ?? peer.name ?? "sede").replace(/\[monitor\]/ig, "").trim();
          const since = hs < 0 ? "sin handshake" : `hace ${Math.round(hs / 60)} min`;
          down.push(`${name} (${iface.name}): túnel WireGuard caído, ${since}`);
        }
      }
    }
    if (!down.length) continue;
    out.push({ userId: s.user_id, clientId: s.client_id ?? null, serviceId: s.id, key: `vpnsite:${s.id}`, kind: "ops", priority: "high", issues: down,
      title: `VPN entre sedes caída — ${s.business_name || s.name}`,
      detail: down.map(t => `• ${t}`).join("\n") + `\n(reporte de red del ${fmtUY(lh.received_at)})` });
  }
  return out;
}

async function shareAlerts(active: any[]): Promise<Alert[]> {
  const { data, error } = await supabase.rpc("acl_missing_shares");
  if (error || !data) return [];
  const byId = new Map(active.map(s => [s.id, s]));
  const out: Alert[] = [];
  for (const r of data as any[]) {
    const s = byId.get(r.service_id);
    if (!s || !r.missing?.length) continue;
    const issues = (r.missing as string[]).map(n => `El recurso compartido "${n}" ya no está compartido (visto por última vez ${fmtUY(r.last_seen)})`);
    out.push({ userId: s.user_id, clientId: s.client_id ?? null, serviceId: s.id, key: `share:${s.id}`, kind: "ops", priority: "high", issues,
      title: `Recurso compartido eliminado — ${s.business_name || s.name}`,
      detail: issues.map(t => `• ${t}`).join("\n") + `\n(último snapshot de permisos: ${fmtUY(r.latest_at)}). Si se quitó a propósito, la alerta se va sola a los 7 días.` });
  }
  return out;
}

// Hora de arranque de un equipo según su último reporte: boot_time (scripts nuevos), o hora del reporte menos
// uptime_seconds; en los MikroTik, el uptime ("1w2d15:49:24", "00:35:49") del reporte de red.
function bootTimeOf(h: any): number | null {
  const p = h?.payload ?? {};
  if (typeof p.boot_time === "string" && !isNaN(Date.parse(p.boot_time))) return Date.parse(p.boot_time);
  const at = Date.parse(h?.received_at ?? "");
  if (isNaN(at)) return null;
  if (typeof p.uptime_seconds === "number") return at - p.uptime_seconds * 1000;
  if (typeof p.uptime === "string") {
    const m = p.uptime.match(/^(?:(\d+)w)?(?:(\d+)d)?(\d+):(\d+):(\d+)$/);
    if (m) return at - (((+(m[1] ?? 0) * 7 + +(m[2] ?? 0)) * 24 + +m[3]) * 3600 + +m[4] * 60 + +m[5]) * 1000;
  }
  return null;
}

async function powerAlerts(monitored: any[], lastBeat: Record<string, string | null>, lastHealth: Record<string, any>, everyH: Record<string, number>): Promise<Alert[]> {
  const out: Alert[] = [];
  const bySite = new Map<string, any[]>();
  for (const s of monitored) if (s.site_id) bySite.set(s.site_id, [...(bySite.get(s.site_id) ?? []), s]);
  const name = (s: any) => s.business_name || s.name;
  const since = Date.now() - POWER_WINDOW_H * 3_600_000;
  for (const [siteId, list] of bySite) {
    if (list.length < 2) continue;
    const boots = list.map(s => ({ s, t: bootTimeOf(lastHealth[s.id]) }))
      .filter((b): b is { s: any; t: number } => b.t !== null && b.t >= since).sort((a, b) => a.t - b.t);
    // El grupo más reciente de arranques con menos de POWER_CLUSTER_MIN entre uno y el siguiente
    let cluster: { s: any; t: number }[] = [];
    for (const b of boots) {
      if (cluster.length && b.t - cluster[cluster.length - 1].t > POWER_CLUSTER_MIN * 60_000) cluster = [];
      cluster.push(b);
    }
    // Solo equipos físicos distintos: una VM que arranca con su host no es otro equipo
    const ids = new Set(cluster.map(c => c.s.id));
    const physical = cluster.filter(c => !ids.has(String(c.s.specifications?.vm_host_id ?? "")));
    if (physical.length < 2) continue;
    const eventT = cluster[0].t;
    // Reinicios pedidos (1074) sin ningún apagado de golpe (41) cerca: mantenimiento, no un corte
    const evs = cluster.flatMap(c => ((lastHealth[c.s.id]?.payload?.power_events ?? []) as any[])
      .filter(e => Math.abs(Date.parse(e?.at) - c.t) < 30 * 60_000));
    if (evs.some(e => e.kind === "requested") && !evs.some(e => e.kind === "unexpected")) continue;
    // Sin reportar más de lo normal para ese equipo (los routers reportan cada 1 a 8 h)
    const silent = (s: any) => !lastBeat[s.id] ||
      (Date.now() - Date.parse(lastBeat[s.id]!)) > Math.max(POWER_SILENT_MIN * 60_000, (everyH[s.id] ?? 0) * 1.5 * 3_600_000);
    const notBack = list.filter(s => silent(s));
    // El ticket se cierra solo: 6 h después del corte si todos volvieron
    if (Date.now() - eventT > 6 * 3_600_000 && !notBack.length) continue;
    const { data: site } = await supabase.from("sites").select("name").eq("id", siteId).maybeSingle();
    const siteName = site?.name ?? "sitio";
    const lines = list.map(s => {
      const r = cluster.find(c => c.s.id === s.id);
      const state = silent(s) ? `no reporta desde ${lastBeat[s.id] ? fmtUY(lastBeat[s.id]!) : "—"}` : "funcionando";
      return `• ${name(s)}: ${r ? `arrancó ${fmtUY(new Date(r.t).toISOString())}` : "no se reinició"} · ${state}`;
    });
    // Horas exactas de los cortes según el registro de Windows del equipo que más eventos tenga
    const withEvents = list.map(s => (lastHealth[s.id]?.payload?.power_events ?? []) as any[])
      .map(ev => ev.filter(e => Date.parse(e?.at) >= eventT - 6 * 3_600_000)).sort((a, b) => b.length - a.length)[0] ?? [];
    const evLines = withEvents.filter(e => e.kind === "unexpected_prev" || e.kind === "unexpected" || e.kind === "requested")
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .map(e => e.kind === "unexpected_prev" ? `apagado de golpe (${e.detail ?? "hora en el registro"})`
        : e.kind === "unexpected" ? `volvió a arrancar ${fmtUY(e.at)}` : `apagado/reinicio pedido ${fmtUY(e.at)}${e.detail ? ` (${e.detail})` : ""}`);
    const anchor = list.find(s => /router|mikrotik/i.test(`${s.name} ${s.business_name ?? ""}`)) ?? cluster[0].s;
    out.push({
      userId: anchor.user_id, clientId: anchor.client_id ?? null, serviceId: anchor.id,
      key: `power:${siteId}:${new Date(eventT - 3 * 3_600_000).toISOString().slice(0, 10)}`, kind: "power",
      priority: notBack.length ? "high" : "medium",
      title: `Corte de energía — ${siteName}${notBack.length ? ` (${notBack.length} sin volver)` : ""}`,
      detail: `${cluster.length} equipos de ${siteName} arrancaron juntos el ${fmtUY(new Date(eventT).toISOString())}: probable corte de energía.\n` +
        lines.join("\n") + (evLines.length ? `\nRegistro de Windows: ${evLines.join(" · ")}` : ""),
      issues: notBack.map(s => `${name(s)} sin volver`),
    });
  }
  return out;
}

async function openTask(a: Alert): Promise<{ taskId: string | null; error: string | null }> {
  if (!TT_API_KEY || !TT_BASE) return { taskId: null, error: "Task Tracker no configurado" };
  if (!a.clientId) return { taskId: null, error: "Servicio sin cliente" };
  const proj = await resolveDefaultProject(supabase, a.clientId);
  if (!proj) return { taskId: null, error: "El cliente no tiene proyecto por defecto en Task Tracker" };
  const taskId = await pushTaskToTracker({
    project_id: proj.ttProjectId,
    client_id: proj.ttClientId,
    title: a.title,
    description: `${a.title}\n${a.detail}\n\nAbierta automáticamente por Service Catalog. Se cierra sola cuando la alerta desaparece.`,
    type: "incident",
    status: "not_started",
    priority: a.priority,
    reported_by: "integration:service-catalog",
  }, TT_API_KEY, TT_BASE, supabase as any, { source: "sync-alert-tickets", clientId: a.clientId });
  return { taskId, error: taskId ? null : "No se pudo crear la tarea (ver task_tracker_log)" };
}

// Lo llama el cron (service role) y el botón "Revisar ahora" del Dashboard (navegador: necesita CORS)
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  const now = new Date().toISOString();
  const { data: openRows, error: openErr } = await supabase.from("alert_tickets").select("*").eq("status", "open");
  if (openErr) return new Response(JSON.stringify({ error: openErr.message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  const open = new Map((openRows ?? []).map((r: any) => [r.alert_key, r]));
  const alerts = await currentAlerts(new Set(open.keys()));
  const byKey = new Map(alerts.map(a => [a.key, a]));

  // El ticket del servicio pasa a ser el del trabajo que falla (misma tarea en Task Tracker)
  for (const [from, to] of rekey) {
    const row = open.get(from);
    if (!row) continue;
    if (open.has(to)) { jobGone.set(from, "sigue en el ticket de ese trabajo"); continue; }
    const { error } = await supabase.from("alert_tickets").update({ alert_key: to }).eq("id", row.id);
    if (error) { jobGone.delete(from); byKey.set(from, byKey.get(to)!); continue; }
    row.alert_key = to;
    open.delete(from); open.set(to, row);
  }
  const { data: pendingRows } = await supabase.from("alert_tickets").select("*").eq("status", "pending");
  const pending = new Map((pendingRows ?? []).map((r: any) => [r.alert_key, r]));
  const result = { alerts: alerts.length, opened: 0, reopened: 0, pending: 0, still_open: 0, notes: 0, resolved: 0, waiting_to_resolve: 0, errors: [] as string[] };

  // Alertas activas: abrir o refrescar
  for (const a of alerts) {
    const row = open.get(a.key);
    if (!row) {
      if (a.covered) continue;
      // Problema de equipo visto por primera vez: esperar al chequeo siguiente antes de abrir tarea
      const pend = pending.get(a.key);
      if (a.kind === "health" && !pend) {
        const { error: pErr } = await supabase.from("alert_tickets").insert({
          alert_key: a.key, kind: a.kind, user_id: a.userId, client_id: a.clientId, service_id: a.serviceId,
          title: a.title, detail: a.detail, status: "pending", opened_at: now, last_seen_at: now,
          last_note_at: now, last_note_sig: issueSig(a.issues ?? [a.detail]),
        });
        if (pErr) result.errors.push(`${a.key} pendiente: ${pErr.message}`); else result.pending++;
        continue;
      }
      // Volvió poco después del cierre: reabrir esa tarea con una nota
      const { data: recent } = await supabase.from("alert_tickets").select("*")
        .eq("alert_key", a.key).eq("status", "resolved").is("merged_into", null)
        .gte("resolved_at", new Date(Date.now() - REOPEN_WITHIN_HOURS * 3_600_000).toISOString())
        .order("resolved_at", { ascending: false }).limit(1).maybeSingle();
      if (recent?.tt_task_id && TT_API_KEY && TT_BASE) {
        const agoH = Math.max(1, Math.round(hoursSince(recent.resolved_at)));
        const r = await reopenTaskInTracker(recent.tt_task_id, `Volvió a aparecer (se había cerrado hace ${agoH} h):\n${a.detail}`, TT_API_KEY, TT_BASE);
        if (r.ok) {
          await supabase.from("alert_tickets").update({
            status: "open", resolved_at: null, resolve_note: null, worked_at: null, clear_count: 0, last_seen_at: now,
            detail: a.detail, title: a.title, last_note_at: now, last_note_sig: issueSig(a.issues ?? [a.detail]), tt_error: null,
          }).eq("id", recent.id);
          if (pend) await supabase.from("alert_tickets").delete().eq("id", pend.id);
          result.reopened++;
          continue;
        }
        result.errors.push(`${a.key} reabrir: ${r.error}`);   // si no se pudo reabrir, se abre una nueva
      }
      const { taskId, error } = await openTask(a);
      if (pend) {
        // Confirmado en el segundo chequeo: el pendiente pasa a abierto (desde la primera vez que se vio)
        const { error: upErr } = await supabase.from("alert_tickets").update({
          status: "open", tt_task_id: taskId, tt_error: error, last_seen_at: now, detail: a.detail, title: a.title,
        }).eq("id", pend.id);
        if (upErr) result.errors.push(`${a.key}: ${upErr.message}`); else result.opened++;
        continue;
      }
      const { error: insErr } = await supabase.from("alert_tickets").insert({
        alert_key: a.key, kind: a.kind, user_id: a.userId, client_id: a.clientId, service_id: a.serviceId,
        title: a.title, detail: a.detail, tt_task_id: taskId, tt_error: error, opened_at: now, last_seen_at: now,
        last_note_at: now, last_note_sig: issueSig(a.issues ?? [a.detail]),
      });
      if (insErr) result.errors.push(`${a.key}: ${insErr.message}`); else result.opened++;
      continue;
    }
    const patch: Record<string, unknown> = { last_seen_at: now, clear_count: 0, detail: a.detail, title: a.title };
    // Novedades para la tarea: problemas nuevos o resueltos, o un resumen diario si sigue igual
    const list = a.issues ?? [a.detail];
    const sig = issueSig(list);
    const prevSig: string = row.last_note_sig ?? sig;   // fila anterior a esta versión: arranca sin novedad
    const changed = sig !== prevSig;
    const daily = hoursSince(row.last_note_at ?? row.opened_at) >= NOTE_EVERY_HOURS;
    if (!row.last_note_sig) patch.last_note_sig = sig;
    if (row.tt_task_id && TT_API_KEY && TT_BASE && (changed || daily)) {
      const before = new Set(prevSig.split(" | ").filter(Boolean));
      const nowSigs = new Set(list.map(t => issueSig([t])));
      const added = list.filter(t => !before.has(issueSig([t])));
      const gone = [...before].filter(x => !nowSigs.has(x));
      const age = `${Math.round(hoursSince(row.opened_at))} h desde que se abrió`;
      const note = changed && a.issues
        ? `Novedad (${age}):\n` + [...added.map(t => `+ ${t}`), ...gone.map(t => `✓ ya no aparece: ${t.replace(/#/g, "…")}`)].join("\n") + `\n\nEstado actual:\n${a.detail}`
        : `${changed ? "Novedad" : "Sigue abierta"} (${age}):\n${a.detail}`;
      const r = await addTaskNoteInTracker(row.tt_task_id, note, TT_API_KEY, TT_BASE);
      if (r.ok) { patch.last_note_sig = sig; patch.last_note_at = now; patch.notes_sent = (row.notes_sent ?? 0) + 1; result.notes++; }
      else result.errors.push(`${a.key} nota: ${r.error}`);
    }
    if (!row.tt_task_id) {
      // Se vinculó el cliente después: crear la tarea ahora
      const { taskId, error } = await openTask(a);
      patch.tt_task_id = taskId; patch.tt_error = error;
    }
    await supabase.from("alert_tickets").update(patch).eq("id", row.id);
    result.still_open++;
  }

  // Pendientes que no se confirmaron (el problema duró un solo reporte): se descartan
  for (const row of pendingRows ?? []) {
    if (!byKey.has(row.alert_key)) await supabase.from("alert_tickets").delete().eq("id", row.id);
  }

  // Alertas que ya no están: cerrar después de CLEAR_CHECKS_TO_RESOLVE chequeos seguidos
  for (const row of openRows ?? []) {
    if (byKey.has(row.alert_key)) continue;
    // Sin reporte: sigue abierta tal cual. Tailscale se mira con su propio dato (system-health o el de kopia-report)
    if (String(row.alert_key).startsWith("tailscale:") ? !tailscaleKnown.has(row.service_id)
      : row.kind === "health" && healthUnknown.has(row.service_id)) continue;
    // Ticket de un trabajo: se cierra si volvió a correr bien, se dio de baja o dejó de controlarse
    const gone = jobGone.get(row.alert_key);
    const jm = String(row.alert_key).match(JOB_KEY);
    let retiredJob = false;
    let manualAt: string | undefined;
    if (jm && !gone) {
      const rec = jobsUnknown ? { records: 1, ok: false } : await jobRecovered(jm[1], jm[2], row.opened_at);
      retiredJob = rec.records === 0;
      manualAt = rec.manualAt;
      if (!retiredJob && !rec.ok && !okByObject.has(row.alert_key)) {
        if (row.clear_count) await supabase.from("alert_tickets").update({ clear_count: 0 }).eq("id", row.id);
        continue;
      }
    }
    const clear = (row.clear_count ?? 0) + 1;
    if (clear < CLEAR_CHECKS_TO_RESOLVE) {
      await supabase.from("alert_tickets").update({ clear_count: clear }).eq("id", row.id);
      result.waiting_to_resolve++;
      continue;
    }
    const openH = Math.max(1, Math.round((Date.now() - new Date(row.opened_at).getTime()) / 3_600_000));
    const openFor = openH < 48 ? `${openH} h` : `${Math.round(openH / 24)} días`;
    // Solo se carga 1 h si la copia buena se corrió a mano: lo que volvió en su horario pudo arreglarse solo, y
    // el resto de las alertas (equipos, routers, señal) no dicen si alguien trabajó. Una hora por arreglo, no por
    // ticket. Las horas cargadas a mano en Task Tracker no se tocan.
    // Trabajo de respaldo dado de baja (ya no queda ningún registro con ese nombre, ej. se borraron los
    // de un trabajo eliminado o renombrado): no se arregló nada, no se cargan horas.
    if (!manualAt && !gone && String(row.alert_key).startsWith("backup:")) manualAt = (await jobRecovered(row.service_id, null, row.opened_at)).manualAt;
    let sameWork = false;
    if (manualAt && row.client_id) {
      const at = Date.parse(manualAt);
      const { data: prev } = await supabase.from("alert_tickets").select("id").eq("client_id", row.client_id)
        .gte("worked_at", new Date(at - SAME_WORK_HOURS * 3_600_000).toISOString())
        .lte("worked_at", new Date(at + SAME_WORK_HOURS * 3_600_000).toISOString()).limit(1);
      sameWork = !!prev?.length;
    }
    const workHours = manualAt && !sameWork ? 1 : 0;
    const workNote = workHours ? ` Se cargó 1 h de trabajo (corrida a mano, ${fmtUY(manualAt!)}).`
      : sameWork ? " Sin horas: es el mismo arreglo de otro ticket que ya la tiene."
      : " Sin horas: no se ve una corrida a mano. Si trabajaste en esto, cargala en la tarea.";
    const note = retiredJob
      ? `Cerrado: el trabajo "${jm![2]}" se dio de baja (ya no reporta y se quitó su historial). Abierta el ${fmtUY(row.opened_at)}. Sin horas. Cierre automático de Service Catalog.`
      : gone ? `Cerrado: ${gone}. Abierta el ${fmtUY(row.opened_at)}. Sin horas. Cierre automático de Service Catalog.`
      : `Resuelto: la alerta desapareció. Abierta el ${fmtUY(row.opened_at)}, última vez vista el ${fmtUY(row.last_seen_at)} (estuvo abierta ${openFor}).${workNote} Cierre automático de Service Catalog.`;
    if (row.tt_task_id && TT_API_KEY && TT_BASE) {
      const r = await resolveTaskInTracker(row.tt_task_id, note, TT_API_KEY, TT_BASE, workHours || undefined);
      if (!r.ok) {
        await supabase.from("alert_tickets").update({ clear_count: clear, tt_error: `Cierre: ${r.error}` }).eq("id", row.id);
        result.errors.push(`${row.alert_key}: ${r.error}`);
        continue; // se reintenta la próxima hora
      }
    }
    await supabase.from("alert_tickets").update({ status: "resolved", resolved_at: now, clear_count: clear, resolve_note: note, tt_error: null, worked_at: workHours ? manualAt : null }).eq("id", row.id);
    result.resolved++;
  }

  console.log("[sync-alert-tickets]", JSON.stringify(result));
  return new Response(JSON.stringify(result), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
});
