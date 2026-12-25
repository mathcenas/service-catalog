// Mejoras posibles de cada equipo a partir de lo que ya informa system-health (función equipment_stats: últimos
// 14 días). Es interno: son sugerencias para cotizar o planificar, no hechos. El cliente ve solo lo que se pasa al roadmap.

export type HardwareInfo = {
  virtual?: boolean; model?: string; ram_slots?: number; ram_max_gb?: number;
  ram_modules?: { slot?: string; gb: number; type?: string | null; form?: string | null; mhz?: number; part?: string }[];
} | null;
type Disk = { model?: string; serial?: string; capacity?: string; type?: string; temp_c?: number | null; power_on_hours?: number | null; reallocated_sectors?: number | null };
export type EquipmentStats = {
  service_id: string; last_at: string; reports: number; ram_p50: number | null; cpu_p50: number | null; cpu_p95: number | null; disk_free_then: number | null;
  payload: {
    os?: string | null; cpu?: string | null; ram_total_gb?: number | null; disk_pct?: number | null; disk_free_gb?: number | null;
    disk_smart?: Disk[] | null; disk_raid?: unknown[] | null; vms?: { running?: boolean }[] | null;
    os_updates?: { security?: number | null; security_since?: string | null } | null; hardware?: HardwareInfo;
    public_ip?: string | null; local_ip?: string | null;
  };
};
export type Improvement = { kind: 'ram' | 'cpu' | 'disk' | 'disk_health' | 'disk_age' | 'mirror' | 'os' | 'patches'; level: 'alta' | 'media'; title: string; why: string; what: string };

const DAY = 86_400_000;
// Fin del soporte normal del fabricante (en Debian, el de LTS). Hay extensiones pagas que no se detectan.
const OS_END: [RegExp, string][] = [
  [/windows 7\b/i, '2020-01-14'], [/windows 8/i, '2023-01-10'], [/windows 10\b(?!.*(ltsc|iot))/i, '2025-10-14'],
  [/server 2008/i, '2020-01-14'], [/server 2012/i, '2023-10-10'], [/server 2016/i, '2027-01-12'], [/server 2019/i, '2029-01-09'],
  [/debian.*\b9\b/i, '2022-06-30'], [/debian.*\b10\b/i, '2024-06-30'], [/debian.*\b11\b/i, '2026-08-31'], [/debian.*\b12\b/i, '2028-06-30'],
  [/ubuntu 18\.04/i, '2023-05-31'], [/ubuntu 20\.04/i, '2025-05-31'], [/ubuntu 22\.04/i, '2027-04-30'],
];
const fecha = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('es-UY', { timeZone: 'America/Montevideo', month: '2-digit', year: 'numeric' });
const n0 = (n: number) => Math.round(n).toLocaleString('es-UY');
// Temperatura para preocuparse: un NVMe trabaja caliente, uno mecánico no
const hot = (d: Disk) => (d.temp_c ?? 0) >= (/nvme/i.test(`${d.type} ${d.model}`) ? 75 : /ssd/i.test(d.type ?? '') ? 65 : 55);
const worn = (d: Disk) => (d.reallocated_sectors ?? 0) > 0;
const diskName = (d: Disk) => [d.model?.trim() || 'Disco sin modelo', d.capacity, d.serial?.trim() && !/^0000_/.test(d.serial) && `serie ${d.serial.trim()}`].filter(Boolean).join(' · ');

function ramPlan(st: EquipmentStats, isVirtual: boolean): string {
  if (isVirtual) return 'Es virtual: asignarle más memoria desde el host o subir el plan del proveedor.';
  const hw = st.payload.hardware, mods = hw?.ram_modules ?? [];
  if (!hw?.ram_slots || !mods.length) return 'Falta saber qué memoria admite: lo informa la próxima versión de system-health.';
  const total = mods.reduce((s, m) => s + m.gb, 0), free = hw.ram_slots - mods.length;
  const kinds = [...new Set(mods.map(m => [m.type, m.form, m.mhz && `${m.mhz} MHz`].filter(Boolean).join(' ')))].filter(Boolean).join(' / ');
  const now = `Tiene ${mods.map(m => `${n0(m.gb)} GB`).join(' + ')}${kinds ? ` (${kinds})` : ''} en ${mods.length} de ${hw.ram_slots} ranuras.`;
  const max = hw.ram_max_gb && hw.ram_max_gb >= total ? hw.ram_max_gb : null;
  const room = `${free > 0 ? `Quedan ${free} libres: se puede sumar sin sacar lo que hay.` : 'No quedan libres: hay que reemplazar módulos.'}`;
  // El máximo del BIOS suele quedar corto (visto: declara 32 GB y el fabricante admite 64): nunca descartar por ese dato
  return `${now} ${room}${!max ? '' : max > total ? ` El BIOS declara hasta ${n0(max)} GB.` : ` El BIOS declara ${n0(max)} GB como máximo, pero ese dato suele quedar corto: confirmarlo en la ficha del modelo${hw.model ? ` (${hw.model})` : ''}.`}`;
}

export function improvementsFor(st: EquipmentStats, opts: { isVirtual: boolean; hostsVms: boolean; now?: number }): Improvement[] {
  const out: Improvement[] = [], p = st.payload, now = opts.now ?? Date.now();
  const isVirtual = p.hardware?.virtual ?? opts.isVirtual;
  const enough = st.reports >= 24;   // con menos de unos días de reportes la mediana no dice nada

  if (enough && st.ram_p50 != null && st.ram_p50 >= 85) {
    out.push({ kind: 'ram', level: st.ram_p50 >= 92 ? 'alta' : 'media', title: 'Ampliar la memoria',
      why: `${p.ram_total_gb ? `Tiene ${n0(p.ram_total_gb)} GB y l` : 'L'}a mitad del tiempo usa ${n0(st.ram_p50)} % o más de la memoria.`, what: ramPlan(st, isVirtual) });
  }
  if (enough && st.cpu_p50 != null && st.cpu_p50 >= 50) {
    out.push({ kind: 'cpu', level: st.cpu_p50 >= 80 ? 'alta' : 'media', title: 'Procesador exigido',
      why: `${st.cpu_p50 >= 99 ? 'Está al 100 % la mitad del tiempo o más' : `La mitad del tiempo está en ${n0(st.cpu_p50)} % o más${st.cpu_p95 != null ? `, con picos de ${n0(st.cpu_p95)} %` : ''}`}.`,
      what: 'Primero ver qué lo consume: puede ser un proceso o un contenedor trabado. Si es uso normal, ampliar.' });
  }
  if (p.disk_pct != null && p.disk_pct >= 85) {
    const then = st.disk_free_then, free = p.disk_free_gb;
    const fell = then != null && free != null && then - free >= 1;
    out.push({ kind: 'disk', level: p.disk_pct >= 95 ? 'alta' : 'media', title: 'Liberar o ampliar el disco',
      why: `El disco principal está al ${n0(p.disk_pct)} %${free != null ? `, con ${n0(free)} GB libres` : ''}${fell ? ` (hace unas 2 semanas tenía ${n0(then!)} GB)` : ''}.`,
      what: isVirtual ? 'Ver qué ocupa y, si hace falta, agrandar el disco virtual.' : 'Ver qué ocupa y, si hace falta, un disco más grande.' });
  }
  const disks = Array.isArray(p.disk_smart) ? p.disk_smart : [];
  const bad = disks.filter(d => worn(d) || hot(d));
  if (bad.length) {
    out.push({ kind: 'disk_health', level: bad.some(d => (d.reallocated_sectors ?? 0) >= 50) ? 'alta' : 'media', title: bad.some(worn) ? 'Cambiar un disco desgastado' : 'Revisar la temperatura de un disco',
      why: bad.map(d => `${diskName(d)}: ${[worn(d) && `${n0(d.reallocated_sectors!)} sectores reemplazados`, hot(d) && `${d.temp_c} °C`].filter(Boolean).join(', ')}`).join('. ') + '.',
      what: bad.some(worn) ? 'Los sectores reemplazados indican desgaste: tener la copia al día y cotizar el cambio.' : 'Mirar la ventilación y el polvo del equipo.' });
  }
  const old = disks.filter(d => (d.power_on_hours ?? 0) >= 5 * 8766 && !bad.includes(d));
  if (old.length) {
    out.push({ kind: 'disk_age', level: 'media', title: old.length > 1 ? 'Renovar discos con muchos años' : 'Renovar un disco con muchos años',
      why: old.map(d => `${diskName(d)}: ${(d.power_on_hours! / 8766).toLocaleString('es-UY', { maximumFractionDigits: 1 })} años encendido`).join('. ') + '.',
      what: 'Todavía figura sano. Conviene planificar el cambio antes de que falle, sobre todo si guarda respaldos.' });
  }
  const mirrored = (p.disk_raid?.length ?? 0) > 0 || disks.some(d => /raid|mirror|virtual disk|perc|smart array/i.test(d.model ?? ''));
  if (opts.hostsVms && !isVirtual && disks.length > 0 && !mirrored) {
    out.push({ kind: 'mirror', level: 'media', title: 'Poner los discos en espejo',
      why: 'Aloja máquinas virtuales y no se ve ningún espejo (RAID): si falla el disco, se caen todas juntas.',
      what: 'Confirmarlo en el equipo (un RAID por hardware puede no verse) y cotizar dos discos en espejo.' });
  }
  const end = OS_END.find(([re]) => re.test(p.os ?? ''))?.[1];
  if (end && Date.parse(end) - now < 180 * DAY) {
    const past = Date.parse(end) < now;
    out.push({ kind: 'os', level: past && now - Date.parse(end) > 365 * DAY ? 'alta' : 'media', title: 'Actualizar el sistema operativo',
      why: `${p.os!.replace(/^Microsoft /, '').trim()}: el soporte normal ${past ? 'terminó' : 'termina'} en ${fecha(end)}.`,
      what: 'Planificar la migración. Antes, revisar que los programas que usa funcionen en la versión nueva.' });
  }
  const up = p.os_updates;
  if (up?.security && up.security_since && now - Date.parse(up.security_since) > 14 * DAY) {
    out.push({ kind: 'patches', level: up.security >= 20 ? 'alta' : 'media', title: 'Instalar parches de seguridad',
      why: `Tiene ${n0(up.security)} pendientes; el más viejo, desde hace ${n0((now - Date.parse(up.security_since)) / DAY)} días.`,
      what: 'Coordinar un horario con el cliente: puede requerir reiniciar.' });
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'alta' ? -1 : 1));
}
