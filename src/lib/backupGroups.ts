// Resumen para el cliente: un NAS con muchos trabajos (uno por carpeta y destino) se muestra como una fila por
// equipo de destino y frecuencia. Se configura en services.specifications.backup_groups:
//   [{ "label": "Copia en el servidor (.135)", "match": "→ (Mayo2025|RespaldoD)$" }, …]
// "match" es una expresión regular sobre el nombre del trabajo; la frecuencia sale del comienzo del nombre
// (Daily → Diario, Weekly → Semanal…). Un clonado (Clon/Sync: el destino queda igual al origen, sin versiones)
// no es un respaldo: va en su propia fila, sin frecuencia en el nombre (el label ya dice que es un clon). Cada fila toma, por día, el peor estado de sus trabajos y la
// copia más vieja: si un trabajo falla o se atrasa, la fila lo muestra aunque los demás estén bien.
// hidden: los trabajos que coinciden no se muestran al cliente (avisos internos, ej. un disco que se conecta más adelante)
type BackupGroup = { label: string; match: string; hidden?: boolean };
const FREQ_LABEL: [RegExp, string][] = [
  [/^(clon|sync)/i, ''], [/^(hourly)\b/i, 'Cada hora'], [/^(daily|diari)/i, 'Diario'], [/^(weekly|seman)/i, 'Semanal'],
  [/^(monthly|mensu)/i, 'Mensual'], [/^(yearly|anual)/i, 'Anual'],
];
const STATUS_RANK: Record<string, number> = { failed: 3, error: 3, warning: 2, success: 1 };
type BackupRow = {
  id: string; job_name: string | null; status: string; size_bytes: number | null;
  duration_seconds: number | null; backed_up_at: string; expected_interval_hours?: number | null;
};
export function groupBackupsForClient<T extends BackupRow>(service: { id: string; specifications?: unknown }, backups: T[]): T[] {
  const groups = ((service.specifications as Record<string, unknown> | null | undefined)?.backup_groups ?? []) as BackupGroup[];
  if (!Array.isArray(groups) || groups.length === 0) return backups;
  const rules = groups.flatMap(g => { try { return [{ label: g.label, re: new RegExp(g.match, 'i'), hidden: !!g.hidden }]; } catch { return []; } });
  const out: T[] = [];
  // grupo+frecuencia → día (UY) → trabajo → su última corrida de ese día
  const buckets = new Map<string, Map<string, Map<string, T>>>();
  for (const b of backups) {
    const name = b.job_name ?? '';
    const rule = rules.find(r => r.re.test(name));
    if (rule?.hidden) continue;
    // Sin frecuencia en el nombre (Veeam, Kopia, Cobian…): la fila es solo el label del grupo
    const freq = FREQ_LABEL.find(([re]) => re.test(name))?.[1] ?? '';
    if (!rule) { out.push(b); continue; }
    const key = freq ? `${rule.label} · ${freq}` : rule.label;
    const day = new Date(b.backed_up_at).toLocaleDateString('en-CA', { timeZone: 'America/Montevideo' });
    if (!buckets.has(key)) buckets.set(key, new Map());
    const byDay = buckets.get(key)!;
    if (!byDay.has(day)) byDay.set(day, new Map());
    const prev = byDay.get(day)!.get(name);
    if (!prev || prev.backed_up_at < b.backed_up_at) byDay.get(day)!.set(name, b);
  }
  for (const [key, byDay] of buckets) {
    for (const [day, jobs] of byDay) {
      const runs = [...jobs.values()];
      const worst = runs.reduce((w, r) => (STATUS_RANK[r.status] ?? 0) > (STATUS_RANK[w.status] ?? 0) ? r : w, runs[0]);
      const oldest = runs.reduce((o, r) => r.backed_up_at < o.backed_up_at ? r : o, runs[0]);
      out.push({
        ...worst, id: `${service.id}-${key}-${day}`, job_name: key, backed_up_at: oldest.backed_up_at,
        size_bytes: runs.reduce((n, r) => n + (r.size_bytes ?? 0), 0) || null,
        duration_seconds: null, expected_interval_hours: Math.max(...runs.map(r => Number(r.expected_interval_hours) || 0)) || null,
      });
    }
  }
  return out.sort((a, b) => b.backed_up_at.localeCompare(a.backed_up_at));
}

/** A qué grupo del resumen del cliente pertenece un trabajo (para identificarlo en la vista interna). */
export function groupLabelOf(service: { specifications?: unknown } | undefined, jobName: string | null): { label: string; hidden: boolean } | null {
  const groups = ((service?.specifications as Record<string, unknown> | null | undefined)?.backup_groups ?? []) as BackupGroup[];
  if (!Array.isArray(groups) || !jobName) return null;
  for (const g of groups) {
    try { if (new RegExp(g.match, 'i').test(jobName)) return { label: g.label, hidden: !!g.hidden }; } catch { /* regex inválida */ }
  }
  return null;
}
