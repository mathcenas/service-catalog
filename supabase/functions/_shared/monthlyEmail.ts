// Resumen mensual del cliente: tiene que entrar en la pantalla de un celular. Dice si su información está
// respaldada, si los equipos andan, qué se terminó y qué sigue abierto. Sin nombres de trabajos, sin tablas:
// el detalle está en el portal.
import { B, EMAIL_FONT, emailMeta } from "./emailBrand.ts";

const DAY = 86_400_000;
export type MonthlyInput = {
  company: string;
  monthStart: Date; monthEnd: Date; now: Date;
  /** Servicios con respaldo: horas admitidas entre copias (null = diario) y fechas de las copias buenas */
  backups: { name: string; maxAgeHours: number | null; good: string[] }[];
  /** Días del mes en que falló alguna copia, aunque otras salieran bien */
  failedDays: number;
  devices: { total: number; online: number };
  finished: string[];
  /** note: la última novedad cargada en el ticket ("ya se compró…"); reemplaza a la fecha de aviso */
  open: { title: string; since: string | null; note?: string | null }[];
  expiring: { name: string; date: string }[];
  portalUrl: string | null;
};
type Line = { ok: boolean; title: string; text: string };

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const TZ = "America/Montevideo";
const dayMonth = (d: string) => new Date(d.length === 10 ? `${d}T12:00:00Z` : d).toLocaleDateString("es-UY", { day: "numeric", month: "long", timeZone: TZ });
const days = (n: number) => `${n} ${n === 1 ? "día" : "días"}`;
const list = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`;

/** Mes cerrado anterior a hoy, en hora de Uruguay (UTC-3 todo el año). */
export function previousMonth(now: Date): { start: Date; end: Date } {
  const uy = new Date(now.getTime() - 3 * 3_600_000);
  const at = (m: number) => new Date(Date.UTC(uy.getUTCFullYear(), uy.getUTCMonth() + m, 1, 3));
  return { start: at(-1), end: at(0) };
}

/** Cada servicio se mide por su propia frecuencia, con un margen de media vuelta. */
export function backupLine(i: MonthlyInput): Line | null {
  const now = i.now.getTime(), from = i.monthStart.getTime(), to = i.monthEnd.getTime();
  const late: { name: string; d: number }[] = [], slipped: { name: string; d: number }[] = [];
  let maxGap = 0, counted = 0;
  for (const b of i.backups) {
    const t = b.good.map(x => new Date(x).getTime()).sort((a, c) => a - c);
    if (!t.length) continue;
    counted++;
    const limit = (b.maxAgeHours ?? 26) * 1.5 * 3_600_000;
    const sinceLast = now - t[t.length - 1];
    if (sinceLast > limit) { late.push({ name: b.name, d: Math.floor(sinceLast / DAY) }); continue; }
    let gap = 0;
    for (let n = 1; n < t.length; n++) if (t[n] >= from && t[n - 1] < to) gap = Math.max(gap, t[n] - t[n - 1]);
    maxGap = Math.max(maxGap, gap);
    if (gap > limit) slipped.push({ name: b.name, d: Math.round(gap / DAY) });
  }
  if (!counted) return null;
  if (late.length) return {
    ok: false, title: "Hay una copia de seguridad para revisar",
    text: late.length === 1 ? `${late[0].name}: la última copia es de hace ${days(Math.max(1, late[0].d))}. Lo estamos viendo.` : `${list(late.map(l => l.name))} no tienen una copia reciente. Lo estamos viendo.`,
  };
  const month = i.monthStart.toLocaleDateString("es-UY", { month: "long", timeZone: TZ }).toLowerCase();
  const d = Math.max(1, Math.ceil(maxGap / DAY));
  // Un día suelto no se cuenta; si se repitió, el cliente tiene que saberlo aunque hoy esté bien
  if (i.failedDays >= 3 && !slipped.length) return {
    ok: false, title: "Tu información está respaldada, pero hubo fallas",
    text: `Algunas copias fallaron en ${month}. ${d <= 3 ? `Aun así, ningún servicio pasó más de ${days(d)} sin una copia nueva.` : "Hoy todos los servicios tienen una copia reciente."}`,
  };
  return {
    ok: true, title: "Tu información está respaldada",
    text: slipped.length ? `En ${month}, ${list(slipped.slice(0, 2).map(s => `${s.name} estuvo ${days(s.d)} sin una copia nueva`))}. Ya está resuelto.`
      : d <= 3 ? `Ningún servicio pasó más de ${days(d)} sin una copia nueva.` : "Todos los servicios tienen una copia reciente.",
  };
}

export function deviceLine({ total, online }: { total: number; online: number }): Line | null {
  if (!total) return null;
  if (online >= total) return { ok: true, title: "Tus equipos están funcionando", text: total === 1 ? "El equipo que controlamos está en línea." : `Los ${total} equipos que controlamos están en línea.` };
  const off = total - online;
  return { ok: false, title: off === 1 ? "Un equipo no responde" : `${off} equipos no responden`, text: `${online} de ${total} están en línea. Lo estamos viendo.` };
}

export function monthlyEmail(i: MonthlyInput): { subject: string; html: string } {
  const month = i.monthStart.toLocaleDateString("es-UY", { month: "long", timeZone: TZ }).toLowerCase();
  const Month = month.charAt(0).toUpperCase() + month.slice(1);
  const lines = [backupLine(i), deviceLine(i.devices)].filter((l): l is Line => !!l);
  const open = i.open.slice(0, 2), finished = i.finished.slice(0, 3), expiring = i.expiring.slice(0, 2);
  const pending = i.open.length + i.expiring.length;
  const allOk = lines.every(l => l.ok);
  const subject = `${i.company}: ${allOk ? `${month} en orden` : `resumen de ${month}`}${pending ? `, ${pending} ${pending === 1 ? "tema en curso" : "temas en curso"}` : ""}`;

  const row = (l: Line) => `<tr>
      <td valign="top" width="30" style="padding:0 0 18px;"><div style="width:20px;height:20px;border-radius:10px;background:${l.ok ? "#059669" : "#D97706"};color:#ffffff;font-size:12px;line-height:20px;text-align:center;font-weight:700;">${l.ok ? "&#10003;" : "!"}</div></td>
      <td valign="top" style="padding:0 0 18px;"><div style="font-size:16px;font-weight:700;color:${B.primary};line-height:1.35;">${esc(l.title)}</div><div style="font-size:14px;color:${B.textMain};line-height:1.5;">${esc(l.text)}</div></td>
    </tr>`;
  const block = (title: string, items: string[]) => items.length ? `<div style="border-top:1px solid ${B.border};padding:16px 0;">
      <div style="font-size:14px;font-weight:700;color:${B.primary};margin-bottom:6px;">${title}</div>
      ${items.map(x => `<div style="font-size:14px;color:${B.textMain};line-height:1.5;margin-bottom:4px;">${x}</div>`).join("")}
    </div>` : "";

  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${B.bg};font-family:${EMAIL_FONT};"><tr><td align="center" style="padding:24px 12px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;border:1px solid ${B.border};"><tr><td style="padding:26px 24px 20px;">
    <div style="font-size:14px;color:${B.textMid};">${esc(i.company)}</div>
    <div style="font-size:24px;font-weight:700;color:${B.primary};margin:2px 0 20px;">${Month}, en resumen</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${lines.map(row).join("")}</table>
    ${block("Terminamos este mes", finished.map(esc))}
    ${block("En curso", [
      ...open.map(o => o.note ? `<strong style="color:${B.primary};">${esc(o.title)}</strong><br>${esc(o.note)}` : `${esc(o.title)}${o.since ? ` <span style="color:${B.textMid};">(avisado el ${dayMonth(o.since)})</span>` : ""}`),
      ...expiring.map(e => `${esc(e.name)} vence el ${dayMonth(e.date)}`),
    ])}
    ${i.portalUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 14px;"><tr><td style="background:${B.primary};border-radius:8px;"><a href="${esc(i.portalUrl)}" style="display:inline-block;padding:11px 20px;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;">Ver el detalle en tu portal</a></td></tr></table>` : ""}
    <div style="font-size:13px;color:${B.textMid};">¿Alguna duda? Respondé este correo.</div>
  </td></tr></table>
  <div style="max-width:480px;">${emailMeta(i.company)}</div>
  </td></tr></table>`;
  return { subject, html };
}
