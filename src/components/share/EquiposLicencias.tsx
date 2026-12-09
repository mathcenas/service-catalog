import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, ClipboardCopy, Download, Search, X } from 'lucide-react';
import { deviceHealth, type Level } from '../../lib/deviceHealth';

// Pestaña "Equipos y licencias" de /filtros/<token>: los equipos del cliente con su Office, la licencia que usa
// cada uno y las cuentas con sesión. Cruza el agente (device-report), el inventario de ManageEngine, Entra y el
// informe de activaciones de Microsoft. Arriba, números que filtran; abajo, tres vistas (tabla, por tenant,
// por cuenta) y una ficha lateral por equipo con "Copiar resumen".

export type Equipo = {
  name: string; user: string | null; office: string | null; license_ok: boolean | null; personal_license: boolean;
  copilot: boolean; last: string | null; source: 'agente' | 'inventario'; account?: string | null; licenses?: string[];
  antivirus?: string | null; accounts?: { email: string; kind: string; foreign?: boolean }[];
  state?: string | null; deprovisioned?: boolean; script?: string | null;
  /** Nombre completo (Windows corta el hostname en 15 caracteres) */ full_name?: string | null;
  conexion?: string | null;
  hw?: { maker: string | null; model: string | null; os_build: string | null; ram_gb: number | null; ips: string[];
    last_boot?: string | null; disk_free_gb?: number | null; disk_total_gb?: number | null; antivirus?: string | null };
};
export type Cuenta = { email: string; license: string | null; devices: number; max_devices: number; equipos: string[] };
export type Licencia = { name: string; quantity: number; unit: string; kind: string; in_use: number; devices?: number; max_devices?: number | null };
export type Activacion = { tenant: string; license: string | null; user: string | null; windows: number; mac: number; mobile: number; limit: number; last_activated: string | null; report_date: string | null };

// ── Clasificación ──────────────────────────────────────────────────────────────────────────────────────────
const officeKind = (e: Equipo) => {
  const o = e.office ?? '';
  if (!o) return 'Sin Office';
  if (/365/.test(o)) return 'Microsoft 365';
  const y = o.match(/\b(2010|2013|2016|2019|2021|2024)\b/);
  if (y) return `Office ${y[1]}`;
  if (/libreoffice/i.test(o)) return 'LibreOffice';
  return o.replace(/\s*\(.*?\)\s*/g, ' ').trim();
};
type Cat = 'all' | 'm365' | 'legacy' | 'none';
const catOf = (e: Equipo): Exclude<Cat, 'all'> => {
  const k = officeKind(e);
  return k === 'Sin Office' ? 'none' : k === 'Microsoft 365' ? 'm365' : 'legacy';
};
// 2016 y 2019 dejaron de tener soporte en octubre de 2025
const OUT_OF_SUPPORT = new Set(['Office 2010', 'Office 2013', 'Office 2016', 'Office 2019']);
// "Microsoft 365 (chapalia.onmicrosoft.com)" → "chapalia"; la Familia compartida → "Familia"
const shortLic = (l: Licencia) => l.kind === 'm365_personal' ? 'Familia' : (l.name.match(/\(([^.)\s]+)[.)]/)?.[1] ?? l.name);
const shortName = (n: string) => n.match(/\(([^.)\s]+)[.)]/)?.[1] ?? n;
const fmtDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('es-UY', { day: 'numeric', month: 'short' }) : '';
const officeShort = (e: Equipo) => {
  const o = e.office ?? '';
  if (/365 Apps/i.test(o)) return 'Microsoft 365 Apps';
  return o.replace(/\s*\(.*?\)\s*/g, ' ').trim();
};

/** Semáforo del equipo con lo que reporta su agente (solo los que tienen device-report) */
const healthOf = (e: Equipo) => e.source !== 'agente' ? null : deviceHealth({ last: e.last, os_build: e.hw?.os_build,
  last_boot: e.hw?.last_boot, disk_free_gb: e.hw?.disk_free_gb, disk_total_gb: e.hw?.disk_total_gb,
  antivirus: e.hw && 'antivirus' in e.hw ? e.hw.antivirus ?? null : undefined }, Date.now(), 'cliente');
/** Cuenta de empresa con la que se usa la licencia (la que figura en Office) */
const acctOf = (e: Equipo) => (e.accounts ?? []).find(a => a.kind === 'empresa' && !a.foreign)?.email ?? null;

/** Licencia + cuenta en una sola celda: el cliente quiere saber qué licencia usa cada equipo y con qué cuenta */
function LicCell({ e, lics }: { e: Equipo; lics: string[] }) {
  const others = (e.accounts ?? []).filter(a => a.kind === 'personal' || a.foreign);
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        {lics.map(n => <span key={n} className="font-mono text-xs text-cyan-300">{n}</span>)}
        {stateBadge(e)}
      </span>
      {acctOf(e) && <span className="block text-xs text-slate-400 break-all">{acctOf(e)}</span>}
      {others.length > 0 && <span className="block text-xs text-amber-300 break-all" title={others.map(a => a.email).join(', ')}>
        + {others.length === 1 ? 'cuenta personal' : `${others.length} cuentas personales`}</span>}
    </>
  );
}

/** Nombre para mostrar: el completo si lo sabemos */
const nm = (e: Equipo) => e.full_name || e.name;
const DOT: Record<Level, string> = { ok: 'bg-emerald-400', warn: 'bg-amber-400', bad: 'bg-red-400' };
const TXT: Record<Level, string> = { ok: 'text-emerald-300', warn: 'text-amber-300', bad: 'text-red-300' };

/** Motivos para revisar un equipo, en palabras del cliente: solo lo confirmado (lo que reporta el equipo) */
export function reasons(e: Equipo): string[] {
  const r: string[] = (healthOf(e)?.checks ?? []).filter(c => c.level !== 'ok').map(c => c.text);
  const k = officeKind(e);
  if (OUT_OF_SUPPORT.has(k)) r.push(`${k}: Microsoft ya no lo actualiza`);
  if (e.deprovisioned) r.push('Licencia desconectada: la cuenta se quitó de este equipo, Office va a dejar de funcionar');
  else if (e.license_ok === false) r.push('Licencia sin activar');
  if (e.personal_license) r.push('Tiene además Microsoft 365 Familia');
  const pers = (e.accounts ?? []).filter(a => a.kind === 'personal');
  if (pers.length) r.push(`Cuenta personal en Office: ${pers.map(a => a.email).join(', ')}`);
  const foreign = (e.accounts ?? []).filter(a => a.foreign);
  if (foreign.length) r.push(`Cuenta de otra empresa: ${foreign.map(a => a.email).join(', ')}`);
  return r;
}

// ── Estilos compartidos ────────────────────────────────────────────────────────────────────────────────────
const LINE = 'border-white/[0.07]';
const btnGhost = 'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors';

function Badge({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'muted' | 'info'; children: React.ReactNode }) {
  const c = { ok: 'text-emerald-300 bg-emerald-400/10', warn: 'text-amber-300 bg-amber-400/10', bad: 'text-red-300 bg-red-400/10',
    muted: 'text-slate-400 bg-white/5', info: 'text-cyan-300 bg-cyan-400/10' }[tone];
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${c}`}>{children}</span>;
}

function stateBadge(e: Equipo) {
  if (catOf(e) === 'none') return null;
  if (catOf(e) === 'legacy') return <Badge tone={OUT_OF_SUPPORT.has(officeKind(e)) ? 'warn' : 'muted'}>{OUT_OF_SUPPORT.has(officeKind(e)) ? 'Sin soporte' : 'Compra única'}</Badge>;
  if (e.deprovisioned) return <Badge tone="bad">Desconectada</Badge>;
  if (e.license_ok === true) return <Badge tone="ok">Activa</Badge>;
  if (e.license_ok === false) return <Badge tone="warn">Sin activar</Badge>;
  return <Badge tone="muted">Sin dato</Badge>;
}

function Bar({ value, max }: { value: number; max: number }) {
  const pct = Math.min(100, (value / Math.max(1, max)) * 100);
  const tone = value > max ? 'bg-red-400' : value >= max ? 'bg-amber-400' : 'bg-cyan-400';
  return <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden"><div className={`h-full rounded-full ${tone}`} style={{ width: `${pct}%` }} /></div>;
}

// ── Componente ─────────────────────────────────────────────────────────────────────────────────────────────
export function EquiposLicencias({ equipos, licencias, cuentas = [], activaciones = [] }: {
  equipos: Equipo[]; licencias: Licencia[]; cuentas?: Cuenta[]; activaciones?: Activacion[];
}) {
  const [cat, setCat] = useState<Cat>('all');
  const [tenant, setTenant] = useState<string | null>(null);   // nombre de la licencia M365
  const [review, setReview] = useState(false);
  const [q, setQ] = useState('');
  const [view, setView] = useState<'tabla' | 'tenant' | 'cuenta'>('tabla');
  const [showUser, setShowUser] = useState(false);              // sesión de Windows: oculta salvo que se pida
  const [open, setOpen] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2200); return () => clearTimeout(t); }, [toast]);

  const avNames = useMemo(() => new Set(licencias.filter(l => l.kind === 'antivirus').map(l => l.name)), [licencias]);
  const m365Lics = licencias.filter(l => l.kind === 'm365' || l.kind === 'm365_personal');
  const bizLics = licencias.filter(l => l.kind === 'm365');
  const officeLics = (e: Equipo) => (e.licenses ?? []).filter(n => !avNames.has(n));
  const tenantOf = (e: Equipo) => bizLics.find(l => (e.licenses ?? []).includes(l.name)) ?? null;
  const why = (e: Equipo) => reasons(e);
  // Nombre corto de una licencia por su nombre completo ("chapalia", "Familia", "Malwarebytes Premium Security")
  const short = (n: string) => { const l = licencias.find(x => x.name === n); return l ? shortLic(l) : shortName(n); };
  const toReview = equipos.filter(e => why(e).length > 0);

  const matches = (e: Equipo) => {
    if (cat !== 'all' && catOf(e) !== cat) return false;
    if (tenant && !(e.licenses ?? []).includes(tenant)) return false;
    if (review && !why(e).length) return false;
    if (q) {
      const hay = `${e.name} ${e.full_name ?? ''} ${showUser ? e.user ?? '' : ''} ${e.office ?? ''} ${(e.accounts ?? []).map(a => a.email).join(' ')} ${officeLics(e).join(' ')}`.toLowerCase();
      if (!hay.includes(q.toLowerCase())) return false;
    }
    return true;
  };
  const shown = equipos.filter(matches);
  const count = (c: Exclude<Cat, 'all'>) => equipos.filter(e => catOf(e) === c).length;
  const legacyVers = [...new Set(equipos.filter(e => catOf(e) === 'legacy').map(officeKind))].sort();
  const actOf = (l: Licencia) => activaciones.filter(a => a.license === l.name);

  const kpis: { id: Cat; value: number; label: string; detail: string; tone: string }[] = [
    { id: 'all', value: equipos.length, label: 'Equipos', detail: toReview.length ? `${toReview.length} para revisar` : 'todo en orden', tone: 'text-white' },
    { id: 'm365', value: count('m365'), label: 'Microsoft 365', detail: [bizLics.length && `${bizLics.length} ${bizLics.length === 1 ? 'tenant' : 'tenants'}`, m365Lics.some(l => l.kind === 'm365_personal') && 'Familia'].filter(Boolean).join(' · ') || 'suscripción', tone: 'text-emerald-300' },
    { id: 'legacy', value: count('legacy'), label: 'Office de compra única', detail: legacyVers.length ? `${legacyVers.join(', ').replace(/Office /g, '')}${legacyVers.some(v => OUT_OF_SUPPORT.has(v)) ? ' · sin soporte' : ''}` : 'ninguno', tone: legacyVers.some(v => OUT_OF_SUPPORT.has(v)) ? 'text-amber-300' : 'text-slate-200' },
    { id: 'none', value: count('none'), label: 'Sin Office', detail: 'sin instalación detectada', tone: 'text-slate-400' },
  ];

  // ── Exportar ──
  const rowsFor = (list: Equipo[]) => list.map(e => ({
    Equipo: nm(e), 'Usuario de Windows': e.user ?? '', Office: e.office ?? '', Licencia: officeLics(e).map(short).join(' + '),
    Estado: e.deprovisioned ? 'Desconectada' : e.license_ok === true ? 'Activa' : e.license_ok === false ? 'Sin activar' : '',
    Cuenta: (e.accounts ?? []).map(a => `${a.email}${a.kind === 'personal' ? ' (personal)' : a.foreign ? ' (otra empresa)' : ''}`).join('; '),
    Antivirus: e.antivirus ?? '', 'Visto': e.last ? new Date(e.last).toLocaleDateString('es-UY') : '', 'Para revisar': why(e).join('; '),
  }));
  const copy = async (text: string, msg: string) => {
    try { await navigator.clipboard.writeText(text); setToast(msg); } catch { setToast('No se pudo copiar'); }
  };
  const copyTable = () => {
    const rows = rowsFor(shown);
    if (!rows.length) return;
    const head = Object.keys(rows[0]);
    copy([head.join('\t'), ...rows.map(r => head.map(h => (r as Record<string, string>)[h]).join('\t'))].join('\n'), `${rows.length} equipos copiados`);
  };
  const exportCsv = () => {
    const rows = rowsFor(shown);
    if (!rows.length) return;
    const head = Object.keys(rows[0]);
    const esc = (v: string) => /[",;\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    const csv = '﻿' + [head.join(','), ...rows.map(r => head.map(h => esc((r as Record<string, string>)[h])).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `equipos-office-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const pick = (e: Equipo) => setOpen(e.name);
  const current = equipos.find(e => e.name === open) ?? null;
  const filtersOn = cat !== 'all' || !!tenant || review || !!q;

  // Fila compacta (vistas por tenant y por cuenta)
  const Row = ({ e }: { e: Equipo }) => (
    <button onClick={() => pick(e)} className="group grid w-full grid-cols-1 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto_1rem] items-center gap-x-4 gap-y-1 px-2 py-2.5 text-left hover:bg-white/[0.03] transition-colors">
      <span className="font-mono text-[13px] text-white truncate">{nm(e)}</span>
      <span className="text-[13px] text-slate-300 truncate">{officeShort(e) || <span className="text-slate-500">Sin Office</span>}
        {acctOf(e) && <span className="text-slate-500"> · {acctOf(e)}</span>}
        {(e.accounts ?? []).some(a => a.kind === 'personal' || a.foreign) && <span className="text-amber-300"> · + cuenta personal</span>}</span>
      <span className="flex gap-1.5">{stateBadge(e)}{why(e).length > 0 && !e.deprovisioned && <Badge tone="warn">Revisar</Badge>}</span>
      <ChevronRight className="hidden sm:block w-4 h-4 text-slate-600 group-hover:text-cyan-300" aria-hidden="true" />
    </button>
  );

  return (
    <section className="space-y-6">
      {/* Números que filtran */}
      <div>
        <div className={`grid grid-cols-2 lg:grid-cols-4 border-y ${LINE} divide-x divide-white/[0.07]`}>
          {kpis.map((k, i) => {
            const on = cat === k.id && !tenant;
            return (
              <button key={k.id} onClick={() => { setTenant(null); setCat(k.id); }} aria-pressed={on}
                className={`relative flex flex-col items-start px-4 py-4 sm:px-5 text-left transition-colors ${on ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]'} ${i >= 2 ? 'border-t lg:border-t-0 border-white/[0.07]' : ''}`}>
                <span className={`font-mono text-[26px] leading-none tabular-nums ${k.tone}`}>{k.value}</span>
                <span className="mt-2 text-[13px] font-medium text-slate-100">{k.label}</span>
                <span className="mt-0.5 text-xs text-slate-400">{k.detail}</span>
                {on && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-cyan-400" />}
              </button>
            );
          })}
        </div>
        {/* Cupo por tenant: equipos que vemos usando la licencia y lo que dice Microsoft */}
        {m365Lics.length > 0 && (
          <div className={`flex flex-wrap items-center gap-x-6 gap-y-2 border-b ${LINE} py-3 text-[13px]`}>
            {m365Lics.map(l => {
              const on = tenant === l.name;
              const max = l.kind === 'm365' ? (l.max_devices ?? l.quantity * 5) : l.quantity;
              const act = actOf(l).reduce((n, a) => n + a.windows + a.mac, 0);
              const actMax = actOf(l).reduce((n, a) => n + a.limit, 0);
              return (
                <button key={l.name} onClick={() => { setCat('all'); setTenant(on ? null : l.name); }} aria-pressed={on} title={l.name}
                  className={`flex items-baseline gap-2 rounded px-1.5 -mx-1.5 py-0.5 transition-colors ${on ? 'bg-cyan-400/10' : 'hover:bg-white/5'}`}>
                  <span className={`font-mono ${on ? 'text-cyan-300' : 'text-slate-200'}`}>{shortLic(l)}</span>
                  <span className="tabular-nums text-slate-400">{l.devices ?? 0} de {max} equipos</span>
                  {act > 0 && <span className={`tabular-nums ${act > actMax ? 'text-red-300' : 'text-slate-500'}`}>· Microsoft: {act} activaciones</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Barra de herramientas */}
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Vista" className="inline-flex rounded-md bg-white/[0.04] p-0.5">
          {([['tabla', 'Tabla'], ['tenant', 'Por tenant'], ['cuenta', 'Por cuenta']] as const).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
              className={`rounded px-3 py-1 text-xs transition-colors ${view === k ? 'bg-[#1E293B] text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'}`}>{label}</button>
          ))}
        </div>
        <button onClick={() => setReview(!review)} aria-pressed={review}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${review ? 'border-amber-400/50 bg-amber-400/10 text-amber-200' : 'border-white/10 text-slate-300 hover:border-white/25'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${toReview.length ? 'bg-amber-400' : 'bg-slate-500'}`} aria-hidden="true" />
          Para revisar <span className="tabular-nums text-slate-400">{toReview.length}</span>
        </button>
        <label className="relative ml-auto flex items-center">
          <Search className="absolute left-2 w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar equipo o cuenta" aria-label="Buscar equipo o cuenta"
            className="w-48 rounded-md border border-white/10 bg-[#0B192C] py-1 pl-7 pr-2 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none" />
        </label>
        <label className="inline-flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer select-none">
          <input type="checkbox" checked={showUser} onChange={e => setShowUser(e.target.checked)} className="accent-cyan-400" />
          Sesión de Windows
        </label>
        <button onClick={copyTable} className={btnGhost}><ClipboardCopy className="w-3.5 h-3.5" aria-hidden="true" />Copiar</button>
        <button onClick={exportCsv} className={btnGhost}><Download className="w-3.5 h-3.5" aria-hidden="true" />CSV</button>
      </div>
      {filtersOn && (
        <p className="-mt-3 text-xs text-slate-400">
          {shown.length} de {equipos.length} equipos
          {tenant && <> · licencia <span className="text-cyan-300">{short(tenant)}</span></>}
          {' '}<button onClick={() => { setCat('all'); setTenant(null); setReview(false); setQ(''); }} className="text-cyan-300 hover:underline">Quitar filtros</button>
        </p>
      )}

      {view === 'tabla' && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="hidden md:table-header-group">
              <tr className={`text-left text-[11px] uppercase tracking-wider text-slate-500 border-b ${LINE}`}>
                <th className="py-2 pr-4 font-medium">Equipo</th>
                {showUser && <th className="py-2 pr-4 font-medium">Sesión de Windows</th>}
                <th className="py-2 pr-4 font-medium">Office</th>
                <th className="py-2 pr-4 font-medium">Licencia</th>
                <th className="py-2 font-medium">Estado del equipo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {shown.map(e => {
                const w = why(e);
                return (
                  <tr key={e.name} onClick={() => pick(e)} className="group block md:table-row cursor-pointer py-3 md:py-0 hover:bg-white/[0.03] align-top">
                    <td className="block md:table-cell md:py-3 md:pr-4">
                      <span className="flex items-center gap-2">
                        {w.length > 0 && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title={w.join(' · ')} aria-label="Para revisar" />}
                        <span className="font-mono text-[13px] font-medium text-white">{nm(e)}</span>
                      </span>
                      {e.hw?.model && <span className="block text-[11px] text-slate-500 truncate max-w-[14rem]">{[e.hw.maker, e.hw.model].filter(Boolean).join(' ')}</span>}
                    </td>
                    {showUser && <td className="block md:table-cell md:py-3 md:pr-4 text-xs md:text-[13px] text-slate-300">{e.user ?? <span className="text-slate-500">—</span>}</td>}
                    <td className="block md:table-cell md:py-3 md:pr-4 text-[13px] text-slate-200">
                      {officeShort(e) || <span className="text-slate-500">Sin Office</span>}
                      {e.copilot && <span className="ml-1.5"><Badge tone="info">Copilot</Badge></span>}
                    </td>
                    <td className="block md:table-cell md:py-3 md:pr-4 min-w-0">
                      <LicCell e={e} lics={officeLics(e).map(short)} />
                    </td>
                    <td className="block md:table-cell md:py-3 text-xs">
                      {(() => {
                        const h = healthOf(e);
                        if (!h) return <span className="text-slate-500">Solo inventario de ManageEngine</span>;
                        const bad = h.checks.filter(c => c.level !== 'ok');
                        return (
                          <span className="flex items-start gap-2">
                            <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${DOT[h.level]}`} aria-hidden="true" />
                            <span className="min-w-0">
                              <span className={`block ${TXT[h.level]}`}>{bad.length ? bad[0].label + (bad.length > 1 ? ` y ${bad.length - 1} más` : '') : 'Al día'}</span>
                              <span className="block text-slate-500">{[e.conexion && `por ${e.conexion}`, e.last && `reportó ${fmtDate(e.last)}`].filter(Boolean).join(' · ')}</span>
                            </span>
                            <ChevronRight className="hidden md:inline ml-auto w-4 h-4 shrink-0 text-slate-600 group-hover:text-cyan-300" aria-hidden="true" />
                          </span>
                        );
                      })()}
                    </td>
                  </tr>
                );
              })}
              {!shown.length && <tr className="block md:table-row"><td colSpan={5} className="block md:table-cell py-6 text-center text-sm text-slate-400">Ningún equipo con ese filtro.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {view === 'tenant' && (
        <div className="space-y-8">
          {m365Lics.map(l => {
            const list = shown.filter(e => (e.licenses ?? []).includes(l.name));
            const acts = actOf(l);
            const max = l.kind === 'm365' ? (l.max_devices ?? l.quantity * 5) : l.quantity;
            if (!list.length && filtersOn) return null;
            return (
              <div key={l.name} className={`border-t ${LINE} pt-4`}>
                <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <h3 className="font-mono text-[15px] text-cyan-300">{shortLic(l)}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">{l.name} · {l.quantity} {l.kind === 'm365' ? (l.quantity === 1 ? 'usuario' : 'usuarios') : 'personas'}{l.kind === 'm365' && ', hasta 5 equipos cada uno'}</p>
                  </div>
                  <div className="w-full sm:w-56 space-y-2">
                    <div>
                      <div className="mb-1 flex justify-between text-[11px] tabular-nums"><span className="text-slate-500">Equipos que vemos</span><span className="text-slate-300">{l.devices ?? 0} / {max}</span></div>
                      <Bar value={l.devices ?? 0} max={max} />
                    </div>
                    {acts.map(a => (
                      <div key={`${a.tenant}-${a.user}`}>
                        <div className="mb-1 flex justify-between text-[11px] tabular-nums"><span className="text-slate-500">Activadas según Microsoft</span><span className={a.windows > a.limit ? 'text-red-300' : 'text-slate-300'}>{a.windows} / {a.limit}</span></div>
                        <Bar value={a.windows} max={a.limit} />
                      </div>
                    ))}
                  </div>
                </div>
                {acts.some(a => a.windows > a.limit) && (
                  <p className="mb-3 text-xs text-red-300/90 leading-relaxed">
                    Microsoft cuenta {acts.reduce((n, a) => n + a.windows, 0)} instalaciones en Windows para un límite de {acts.reduce((n, a) => n + a.limit, 0)}
                    {acts[0]?.report_date && ` (informe del ${fmtDate(acts[0].report_date)})`}. Las que no son de esta lista están en equipos que no vemos: hay que cerrar sesión en las que ya no se usan.
                  </p>
                )}
                <div className={`divide-y divide-white/[0.05] border-t ${LINE}`}>
                  {list.map(e => <Row key={e.name} e={e} />)}
                  {!list.length && <p className="px-2 py-3 text-xs text-slate-500">Ningún equipo con ese filtro.</p>}
                </div>
              </div>
            );
          })}
          {(() => {
            const groups: [string, string, Equipo[]][] = [
              ['Office de compra única', 'Sin cuenta: la licencia va con el equipo', shown.filter(e => catOf(e) === 'legacy')],
              ['Microsoft 365 sin licencia identificada', 'Office no informa con qué cuenta se activó', shown.filter(e => catOf(e) === 'm365' && !officeLics(e).length)],
              ['Sin Office', 'Sin instalación detectada', shown.filter(e => catOf(e) === 'none')],
            ];
            return groups.filter(g => g[2].length).map(([title, sub, list]) => (
              <div key={title} className={`border-t ${LINE} pt-4`}>
                <h3 className={`text-[15px] font-medium ${title.startsWith('Office') && list.some(e => OUT_OF_SUPPORT.has(officeKind(e))) ? 'text-amber-300' : 'text-slate-300'}`}>{title}</h3>
                <p className="text-xs text-slate-400 mt-0.5 mb-3">{sub} · {list.length} {list.length === 1 ? 'equipo' : 'equipos'}</p>
                <div className={`divide-y divide-white/[0.05] border-t ${LINE}`}>{list.map(e => <Row key={e.name} e={e} />)}</div>
              </div>
            ));
          })()}
        </div>
      )}

      {view === 'cuenta' && (
        <div className="space-y-8">
          {cuentas.map(c => {
            const list = shown.filter(e => c.equipos.includes(e.name));
            if (!list.length && filtersOn) return null;
            const tone = c.devices > c.max_devices ? 'text-red-300' : c.devices >= c.max_devices ? 'text-amber-300' : 'text-slate-300';
            return (
              <div key={c.email} className={`border-t ${LINE} pt-4`}>
                <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="text-[15px] text-white break-all">{c.email}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">{c.license ? <span className="font-mono text-cyan-300">{short(c.license)}</span> : 'licencia sin identificar'} · cuenta de empresa</p>
                  </div>
                  <div className="w-full sm:w-44">
                    <div className="mb-1 flex justify-between text-[11px] tabular-nums"><span className="text-slate-500">Equipos</span><span className={tone}>{c.devices} de {c.max_devices}</span></div>
                    <Bar value={c.devices} max={c.max_devices} />
                  </div>
                </div>
                <div className={`divide-y divide-white/[0.05] border-t ${LINE}`}>{list.map(e => <Row key={e.name} e={e} />)}</div>
              </div>
            );
          })}
          {(() => {
            // Cuentas personales con sesión en PCs de la empresa (la Familia, o el Outlook de alguien)
            const pers = new Map<string, Equipo[]>();
            for (const e of shown) for (const a of e.accounts ?? []) if (a.kind === 'personal') pers.set(a.email, [...(pers.get(a.email) ?? []), e]);
            return [...pers.entries()].map(([email, list]) => (
              <div key={email} className={`border-t ${LINE} pt-4`}>
                <h3 className="text-[15px] text-amber-300 break-all">{email}</h3>
                <p className="text-xs text-slate-400 mt-0.5 mb-3">Cuenta personal de Microsoft con sesión en {list.length} {list.length === 1 ? 'equipo' : 'equipos'} de la empresa · no cuenta para la licencia de empresa</p>
                <div className={`divide-y divide-white/[0.05] border-t ${LINE}`}>{list.map(e => <Row key={e.name} e={e} />)}</div>
              </div>
            ));
          })()}
          {(() => {
            const sinCuenta = shown.filter(e => catOf(e) === 'm365' && !(e.accounts ?? []).some(a => a.kind === 'empresa'));
            return sinCuenta.length > 0 && (
              <div className={`border-t ${LINE} pt-4`}>
                <h3 className="text-[15px] text-slate-300">Microsoft 365 sin cuenta de empresa en Office</h3>
                <p className="text-xs text-slate-400 mt-0.5 mb-3">Office está activado pero la cuenta no figura en su lista (suele ser la cuenta de Windows) · {sinCuenta.length} {sinCuenta.length === 1 ? 'equipo' : 'equipos'}</p>
                <div className={`divide-y divide-white/[0.05] border-t ${LINE}`}>{sinCuenta.map(e => <Row key={e.name} e={e} />)}</div>
              </div>
            );
          })()}
        </div>
      )}

      {current && <Ficha e={current} why={why(current)} lics={officeLics(current)} tenant={tenantOf(current)} showUser={showUser}
        onClose={() => setOpen(null)} onCopy={t => copy(t, 'Resumen copiado')} />}

      {toast && <div role="status" className="fixed bottom-5 right-5 z-[60] rounded-md border border-white/10 bg-[#1E293B] px-4 py-2.5 text-[13px] text-slate-100 shadow-lg">{toast}</div>}
    </section>
  );
}

// ── Ficha lateral de un equipo ─────────────────────────────────────────────────────────────────────────────
function Ficha({ e, why, lics, tenant, showUser, onClose, onCopy }: {
  e: Equipo; why: string[]; lics: string[]; tenant: Licencia | null; showUser: boolean; onClose: () => void; onCopy: (t: string) => void;
}) {
  useEffect(() => {
    const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const health = healthOf(e);
  const estado = e.deprovisioned ? 'Desconectada (la cuenta se quitó de este equipo)' : e.license_ok === true ? 'Activa' : e.license_ok === false ? 'Sin activar' : catOf(e) === 'legacy' ? 'Compra única' : '—';
  const items: [string, React.ReactNode][] = [
    ['Office', e.office ?? 'Sin Office'],
    ['Licencia', lics.length ? lics.join(' + ') : catOf(e) === 'm365' ? 'Sin identificar' : '—'],
    ['Cuenta', acctOf(e) ?? '—'],
    ['Estado', estado],
    ...((e.accounts ?? []).some(a => a.kind === 'personal' || a.foreign)
      ? [['Otras cuentas', e.accounts!.filter(a => a.kind === 'personal' || a.foreign).map(a => `${a.email} (${a.kind === 'personal' ? 'personal' : 'otra empresa'})`).join('\n')] as [string, React.ReactNode]] : []),
    ...(e.conexion ? [['Conexión', e.conexion === 'Wi-Fi' ? 'Wi-Fi' : e.conexion === 'cable' ? 'Cable' : 'Cable y Wi-Fi'] as [string, React.ReactNode]] : []),
    ...(showUser ? [['Sesión de Windows', e.user ?? '—'] as [string, React.ReactNode]] : []),
    ['Equipo', [e.hw?.maker, e.hw?.model].filter(Boolean).join(' ') || '—'],
    ...(e.hw?.ram_gb ? [['Memoria', `${e.hw.ram_gb} GB`] as [string, React.ReactNode]] : []),
    ['Último reporte', e.last ? new Date(e.last).toLocaleString('es-UY', { dateStyle: 'medium', timeStyle: 'short' }) : e.source === 'inventario' ? 'Solo en el inventario de ManageEngine' : '—'],
  ];
  const resumen = [
    `Equipo: ${nm(e)}`,
    ...items.map(([k, v]) => `${k}: ${typeof v === 'string' ? v.replace(/\n/g, ', ') : ''}`).filter(l => !/: $/.test(l)),
    ...(health ? health.checks.map(c => `${c.label}: ${c.text}`) : []),
    ...(why.length ? ['Para revisar:', ...why.map(w => `- ${w}`)] : ['Para revisar: nada']),
  ].join('\n');
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Equipo ${nm(e)}`}>
      <div className="fixed inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <aside className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-white/10 bg-[#0F1D33] text-slate-200 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-5">
          <div className="min-w-0">
            <p className="text-xs text-slate-400">{tenant ? `Microsoft 365 · ${shortLic(tenant)}` : officeKind(e)}</p>
            <h2 className="mt-1 font-mono text-lg text-white truncate">{nm(e)}</h2>
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-white/5 hover:text-white">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {why.length > 0 && (
            <div className="rounded-md border border-amber-400/25 bg-amber-400/[0.06] px-4 py-3">
              <p className="text-[11px] uppercase tracking-wider text-amber-300/80 mb-1">Para revisar</p>
              <ul className="space-y-1 text-[13px] text-amber-100">{why.map(w => <li key={w}>{w}</li>)}</ul>
            </div>
          )}
          {health && (
            <div>
              <p className="text-[11px] uppercase tracking-wider text-slate-500 mb-1">Estado del equipo</p>
              <ul className="divide-y divide-white/[0.06]">
                {health.checks.map(c => (
                  <li key={c.key} className="grid grid-cols-[8.5rem_1fr] gap-3 py-2">
                    <span className="flex items-center gap-2 text-xs text-slate-500"><span className={`h-2 w-2 rounded-full ${DOT[c.level]}`} aria-hidden="true" />{c.label}</span>
                    <span className={`text-[13px] ${c.level === 'ok' ? 'text-slate-200' : TXT[c.level]}`}>{c.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <dl className="divide-y divide-white/[0.06]">
            {items.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[8.5rem_1fr] gap-3 py-2.5">
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd className="text-[13px] text-slate-200 whitespace-pre-line break-words min-w-0">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="border-t border-white/10 px-6 py-4">
          <button onClick={() => onCopy(resumen)} className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-cyan-500/15 px-4 py-2 text-sm font-medium text-cyan-200 hover:bg-cyan-500/25 transition-colors">
            <ClipboardCopy className="w-4 h-4" aria-hidden="true" /> Copiar resumen
          </button>
        </div>
      </aside>
    </div>
  );
}
