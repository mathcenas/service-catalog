// Semáforo de una PC con lo que reporta su propio agente (device-report, que corre ManageEngine cada 90 min).
// Solo datos confirmados por el equipo: se usa igual en la página del cliente y en la vista interna.
// Lo que sale de cruzar fuentes (NAS, router, Entra) no entra acá: eso lo suma la vista interna aparte.

export type Level = 'ok' | 'warn' | 'bad';
export type Check = { key: string; label: string; level: Level; text: string };
export type HealthInput = {
  last: string | null;                // último reporte del agente
  os_build?: string | null;           // "10.0.19045"
  last_boot?: string | null;
  disk_free_gb?: number | string | null;
  disk_total_gb?: number | string | null;
  antivirus?: string | null;          // tal como lo da Windows: "Malwarebytes, Windows Defender"
};

const days = (iso: string | null | undefined, now: number) => iso ? (now - new Date(iso).getTime()) / 86_400_000 : null;
// "hace 3 h" / "hace 2 días"
const ago = (d: number) => d < 1 / 24 ? 'hace minutos' : d < 1 ? `hace ${Math.floor(d * 24)} h` : `hace ${Math.floor(d)} ${Math.floor(d) === 1 ? 'día' : 'días'}`;
const worst = (a: Level, b: Level): Level => (a === 'bad' || b === 'bad') ? 'bad' : (a === 'warn' || b === 'warn') ? 'warn' : 'ok';

/** scope 'cliente': solo lo que le sirve al cliente (contacto, disco, antivirus). Las actualizaciones (Windows sin
 *  soporte, reinicio pendiente) son trabajo nuestro: van solo en la vista interna. */
export function deviceHealth(h: HealthInput, now = Date.now(), scope: 'cliente' | 'interno' = 'interno'): { level: Level; checks: Check[] } {
  const checks: Check[] = [];
  const d = days(h.last, now);
  if (d === null) checks.push({ key: 'contacto', label: 'Contacto', level: 'bad', text: 'El agente nunca reportó' });
  else checks.push({ key: 'contacto', label: 'Contacto', level: d < 2 ? 'ok' : d <= 7 ? 'warn' : 'bad',
    text: d < 2 ? `Reportó ${ago(d)}` : `Sin reportar ${ago(d)}` });

  const build = Number(String(h.os_build ?? '').split('.')[2] ?? 0);
  if (build && scope === 'interno') checks.push(build >= 22000
    ? { key: 'windows', label: 'Windows', level: 'ok', text: 'Windows 11' }
    : { key: 'windows', label: 'Windows', level: 'bad', text: 'Windows 10: sin actualizaciones de seguridad desde octubre de 2025' });

  const b = days(h.last_boot, now);
  if (b !== null && scope === 'interno') checks.push({ key: 'reinicio', label: 'Reinicio', level: b < 14 ? 'ok' : b <= 30 ? 'warn' : 'bad',
    text: b < 14 ? `Reiniciado ${ago(b)}` : `Sin reiniciar ${ago(b)}: las actualizaciones quedan pendientes` });

  const free = Number(h.disk_free_gb), total = Number(h.disk_total_gb);
  if (free >= 0 && total > 0) {
    const pct = (free / total) * 100;
    checks.push({ key: 'disco', label: 'Disco', level: pct > 15 ? 'ok' : pct >= 10 ? 'warn' : 'bad', text: `${Math.round(free)} GB libres (${Math.round(pct)} %)` });
  }

  if (h.antivirus !== undefined) {
    const all = String(h.antivirus ?? '').split(/,\s*/).filter(Boolean);
    const third = all.filter(a => !/windows defender|microsoft defender/i.test(a));
    checks.push(!all.length ? { key: 'antivirus', label: 'Antivirus', level: 'bad', text: 'Ninguno activo' }
      : third.length > 1 ? { key: 'antivirus', label: 'Antivirus', level: 'warn', text: `${third.join(' y ')} a la vez: dejar uno solo` }
      : { key: 'antivirus', label: 'Antivirus', level: 'ok', text: third[0] ?? 'Microsoft Defender' });
  }
  return { level: checks.reduce<Level>((l, c) => worst(l, c.level), 'ok'), checks };
}
