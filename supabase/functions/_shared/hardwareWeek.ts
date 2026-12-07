// Salud de los servidores para los informes (semanal del cliente y el interno):
//   - el último reporte system-health de cada servicio (una consulta por servicio: la API corta en 1000 filas y
//     un cliente con varios servidores pasa de 3000 reportes por semana)
//   - los errores de disco de TODA la semana. El script manda los eventos de las últimas ~24 h, así que un
//     "bloque defectuoso" del martes ya no está en el reporte del lunes siguiente: hay que recorrer la semana.
// Los eventos se repiten en reportes seguidos: se cuentan una vez por (id de evento, primera vez, disco).

type Supa = { from: (t: string) => any };

export type DiskIssue = {
  service_id: string;
  severity: "error" | "warning";
  disk: string;          // "Disco 1 · ST2000DM008 · 2 TB · serie ZK20JR94" (lo que se sepa)
  what: string;          // "bloque defectuoso", "errores de lectura/escritura", "reintentos de E/S"…
  count: number;
  first: string | null;
  last: string | null;
};

const marketSize = (cap?: string) => {
  const gb = Number(String(cap ?? "").replace(/[^\d.]/g, ""));
  if (!gb) return String(cap ?? "").trim();
  const real = gb * 1.0737;
  return real >= 900 ? `${Math.round(real / 1000 * 2) / 2} TB` : `${Math.round(real / 10) * 10} GB`;
};

// Qué dice el evento, en palabras simples (Windows: disk 7 / 51 / 153 / 11, ntfs 55 / 98…)
const whatOf = (e: any) => {
  const s = String(e.sample ?? "");
  if (/bloque defectuoso|bad block/i.test(s) || e.id === 7) return "bloque defectuoso";
  if (/paginaci|paging/i.test(s) || e.id === 51) return "error durante la paginación";
  if (/reintent|retried/i.test(s) || e.id === 153) return "reintentos de lectura/escritura";
  if (e.id === 11 || /controlador|controller/i.test(s)) return "error de la controladora";
  if (/ntfs|sistema de archivos|file system/i.test(s) || e.source === "ntfs") return "error del sistema de archivos";
  return "error de disco";
};

export async function fetchHealth(supabase: Supa, serviceIds: string[], since: string) {
  const latest = new Map<string, any>();
  await Promise.all(serviceIds.map(async id => {
    const { data } = await supabase.from("service_heartbeats").select("service_id, source, status, message, payload, received_at")
      .eq("service_id", id).eq("source", "system-health").gte("received_at", since).order("received_at", { ascending: false }).limit(1);
    if (data?.[0]) latest.set(id, data[0]);
  }));

  // Solo los reportes de la semana que traen eventos de disco (liviano: no se trae el payload entero)
  const evRows: any[] = [];
  if (serviceIds.length) for (let from = 0; from < 20000; from += 1000) {
    const { data } = await supabase.from("service_heartbeats").select("service_id, received_at, ev:payload->disk_events")
      .in("service_id", serviceIds).eq("source", "system-health").gte("received_at", since)
      .not("payload->disk_events", "is", null).neq("payload->>disk_events", "[]")
      .order("received_at", { ascending: false }).range(from, from + 999);
    evRows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }

  // (servicio, evento) → máximo conteo visto; después se agrupa por disco y tipo de problema
  const seen = new Map<string, any>();
  for (const r of evRows) for (const e of (Array.isArray(r.ev) ? r.ev : [])) {
    if (e?.severity !== "error" && e?.severity !== "warning") continue;
    const n = String(e.sample ?? "").match(/Harddisk(\d+)\\DR\d+/i)?.[1] ?? e.disk ?? null;
    const k = `${r.service_id}|${e.source}|${e.id}|${e.first ?? ""}|${n ?? e.serial ?? ""}`;
    const prev = seen.get(k);
    if (!prev || (e.count ?? 0) > (prev.e.count ?? 0)) seen.set(k, { service_id: r.service_id, e, n });
  }
  // Una fila por disco físico (por número de serie si se conoce): los distintos eventos del mismo disco se suman
  const groups = new Map<string, DiskIssue & { whats: Set<string>; label: string | null }>();
  for (const { service_id, e, n } of seen.values()) {
    const smart: any[] = Array.isArray(latest.get(service_id)?.payload?.disk_smart) ? latest.get(service_id).payload.disk_smart : [];
    const d = (e.serial && smart.find(x => String(x.serial ?? "").trim() === String(e.serial).trim())) || (n != null ? smart.find(x => String(x.dev) === String(n)) : undefined);
    const serial = String(e.serial ?? d?.serial ?? "").trim() || null;
    const label = [e.model ?? d?.model, marketSize(d?.capacity), serial ? `serie ${serial}` : ""].filter(Boolean).join(" · ") || null;
    const key = `${service_id}|${serial ?? (n != null ? `n${n}` : e.volume ?? "?")}`;
    const g = groups.get(key) ?? { service_id, severity: "warning" as const, disk: "", what: "", count: 0, first: null, last: null, whats: new Set<string>(), label: null };
    if (e.severity === "error") g.severity = "error";
    g.whats.add(whatOf(e));
    g.count += e.count || 1;
    g.label = g.label ?? label ?? (e.volume ? `unidad ${e.volume}` : n != null ? `disco ${n}` : null);
    if (e.first && (!g.first || e.first < g.first)) g.first = e.first;
    const last = e.last ?? e.first;
    if (last && (!g.last || last > g.last)) g.last = last;
    groups.set(key, g);
  }
  // Eventos sin disco identificado (NTFS, la controladora): si el servidor tiene un solo disco con problemas, son de ese
  for (const [k, g] of groups) {
    if (!k.endsWith("|?")) continue;
    const others = [...groups.entries()].filter(([k2, g2]) => k2 !== k && g2.service_id === g.service_id);
    if (others.length !== 1) continue;
    const t = others[0][1];
    g.whats.forEach(w => t.whats.add(w));
    t.count += g.count;
    if (g.severity === "error") t.severity = "error";
    if (g.first && (!t.first || g.first < t.first)) t.first = g.first;
    if (g.last && (!t.last || g.last > t.last)) t.last = g.last;
    groups.delete(k);
  }
  const list = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs.at(-1)}`;
  // Errores siempre; advertencias sueltas (algún reintento aislado) solo si se repiten
  const diskIssues: DiskIssue[] = [...groups.values()]
    .filter(g => g.severity === "error" || g.count >= 10)
    .map(({ whats, label, ...g }) => ({ ...g, disk: label ?? "un disco", what: list([...whats]) }))
    .sort((a, b) => (a.severity === "error" ? 0 : 1) - (b.severity === "error" ? 0 : 1) || b.count - a.count);
  return { latest, diskIssues };
}

export const fmtDay = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("es-UY", { day: "numeric", month: "short", timeZone: "America/Montevideo" }) : "";
