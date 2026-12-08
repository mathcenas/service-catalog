import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, LayoutDashboard, Monitor, ShieldBan } from 'lucide-react';
import { summarizeBlocks, type Beat } from '../components/share/BrowsingBlocks';

// /filtros/<token> ("Tus equipos"): página propia de un cliente con sus equipos (Office y licencia), las apps
// que se le bloquean a cada equipo (y cuántas veces se intentó abrirlas) y las que usa. Se llega también desde
// el portal compartido. Los datos vienen de la función browsing-report (mk-apps-report.rsc cada 5 min):
// solo nombres de apps, nunca dominios ni el resto de la navegación.

type AppStat = { app: string; today: number; week: number; last: string | null; days: { day: string; n: number }[]; first_today?: string | null; last_today?: string | null; active_days?: number };
type Device = { device: string; name: string; pcs?: string[]; ips?: string[]; last_report: string; blocked: AppStat[]; allowed: AppStat[] };
type Equipo = { name: string; user: string | null; office: string | null; license_ok: boolean | null; personal_license: boolean; copilot: boolean; last: string | null; source: 'agente' | 'inventario'; account?: string | null; licenses?: string[]; antivirus?: string | null;
  /** Cuentas con sesión en Office (device-report 2.1.7) */ accounts?: { email: string; kind: string; foreign?: boolean }[] };
type Cuenta = { email: string; license: string | null; devices: number; max_devices: number; equipos: string[] };
type Licencia = { name: string; quantity: number; unit: string; kind: string; in_use: number; devices?: number; max_devices?: number | null };
type Data = { client: string | null; label: string | null; share_path?: string | null; days: string[]; devices: Device[]; beats: Beat[]; equipos?: Equipo[]; licencias?: Licencia[]; cuentas?: Cuenta[] };

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const fmt = (n: number) => n.toLocaleString('es-UY');
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-UY', { weekday: 'short', day: 'numeric' });
const veces = (n: number) => `${fmt(n)} ${n === 1 ? 'vez' : 'veces'}`;
// Uso: por DNS no se puede medir el tiempo (el equipo guarda las respuestas y deja de consultar mientras la
// app está abierta), así que se muestra cuándo se usó: "de 09:10 a 12:16" y en cuántos días de la semana.
const span = (a: AppStat) => !a.first_today ? 'Sin uso hoy' : a.first_today === a.last_today ? `En uso hoy a las ${a.first_today}` : `En uso hoy, de ${a.first_today} a ${a.last_today}`;
// "2026-12-04 11:42" → "hoy 11:42" / "ayer 18:05" / "lun 1 18:05"
function when(stamp: string | null, today: string, yesterday: string) {
  if (!stamp) return '';
  const [d, t] = stamp.split(' ');
  return d === today ? `hoy ${t}` : d === yesterday ? `ayer ${t}` : `${dayLabel(d)} ${t}`;
}

function Bars({ days, tone }: { days: { day: string; n: number }[]; tone: 'block' | 'ok' }) {
  const max = Math.max(1, ...days.map(d => d.n));
  const color = tone === 'block' ? 'bg-[#06B6D4]/70' : 'bg-emerald-500/60';
  return (
    <div className="grid grid-cols-7 gap-1 items-end h-8 w-32 shrink-0" role="img"
      aria-label={days.map(d => `${dayLabel(d.day)}: ${d.n}`).join(', ')}>
      {days.map(d => <div key={d.day} title={`${dayLabel(d.day)}: ${d.n}`} className={`rounded-sm ${d.n ? color : 'bg-white/5'}`} style={{ height: `${Math.max(2, (d.n / max) * 32)}px` }} />)}
    </div>
  );
}

// Tipo de Office para agrupar y filtrar: "Microsoft 365 Apps para empresas (…)" → "Microsoft 365 Apps para empresas"
// Agrupado por familia: todo lo de suscripción va junto; las versiones de compra única, por año
const officeKind = (e: Equipo) => {
  const o = e.office ?? '';
  if (!o) return 'Sin Office';
  if (/365/.test(o)) return 'Microsoft 365';
  const y = o.match(/\b(2010|2013|2016|2019|2021|2024)\b/);
  if (y) return `Office ${y[1]}`;
  if (/libreoffice/i.test(o)) return 'LibreOffice';
  return o.replace(/\s*\(.*?\)\s*/g, ' ').trim();
};
// Familia para los filtros: las versiones de compra única (2010…2024) van juntas como "Office legacy"
const LEGACY = 'Office legacy';
const officeFamily = (e: Equipo) => /^Office \d{4}$/.test(officeKind(e)) ? LEGACY : officeKind(e);
// Versiones de Office que Microsoft ya no actualiza (2016 y 2019 dejaron de tener soporte en octubre de 2025)
const OUT_OF_SUPPORT = new Set(['Office 2010', 'Office 2013', 'Office 2016', 'Office 2019']);

function EquiposOffice({ equipos, licencias, cuentas = [] }: { equipos: Equipo[]; licencias: Licencia[]; cuentas?: Cuenta[] }) {
  const [kind, setKind] = useState<string | null>(null);
  const [lic, setLic] = useState<string | null>(null);   // filtro por licencia (tocar la tarjeta)
  const [ver, setVer] = useState<string | null>(null);   // dentro de Office legacy: una versión
  const [q, setQ] = useState('');
  const counts = new Map<string, number>();
  for (const e of equipos) counts.set(officeFamily(e), (counts.get(officeFamily(e)) ?? 0) + 1);
  const legacy = equipos.filter(e => officeFamily(e) === LEGACY);
  const legacyVers = [...new Set(legacy.map(officeKind))].sort();
  const pickKind = (k: string | null) => { setKind(k); setVer(null); };
  const chips = [...counts.entries()].sort((a, b) => (a[0] === 'Sin Office' ? 1 : 0) - (b[0] === 'Sin Office' ? 1 : 0) || b[1] - a[1]);
  const noLic = equipos.filter(e => e.license_ok === false).length;
  const oldOffice = equipos.filter(e => OUT_OF_SUPPORT.has(officeKind(e))).length;
  // Cuenta personal de Microsoft en la PC: la licencia Familia/Personal o una cuenta personal con sesión en Office
  const hasPersonal = (e: Equipo) => e.personal_license || (e.accounts ?? []).some(a => a.kind === 'personal');
  const personal = equipos.filter(hasPersonal).length;
  const foreign = equipos.filter(e => (e.accounts ?? []).some(a => a.foreign)).length;
  // Dentro de Microsoft 365: por tenant de la empresa (cristar, chapalia…) y la Familia/Home compartida
  const avNames = new Set(licencias.filter(l => l.kind === 'antivirus').map(l => l.name));
  const m365Lics = licencias.filter(l => l.kind === 'm365' || l.kind === 'm365_personal');
  const shortLic = (l: Licencia) => l.kind === 'm365_personal' ? 'Home / Familia'
    : (l.name.match(/\(([^.)\s]+)[.)]/)?.[1] ?? l.name);
  const officeLics = (e: Equipo) => (e.licenses ?? []).filter(n => !avNames.has(n));
  const NONE = '__sin_licencia__';
  const shown = equipos.filter(e => (!kind || officeFamily(e) === kind) && (!ver || officeKind(e) === ver)
    && (!lic || (lic === NONE ? !officeLics(e).length : (e.licenses ?? []).includes(lic)))
    && (!q || `${e.name} ${e.user ?? ''} ${e.office ?? ''} ${(e.accounts ?? []).map(a => a.email).join(' ')} ${e.account ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  const chip = (on: boolean) => `text-xs px-2.5 py-1 rounded-full border transition-colors ${on ? 'bg-[#06B6D4]/20 border-[#06B6D4]/60 text-white' : 'border-white/10 text-slate-300 hover:border-white/30'}`;
  return (
    <section className="bg-[#1E293B] rounded-xl border border-white/5 p-5 space-y-4">
      {licencias.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {licencias.map(l => {
            const over = l.in_use > l.quantity, free = l.quantity - l.in_use;
            const m365 = l.kind === 'm365';
            const on = lic === l.name;
            return (
              <button key={l.name} onClick={() => setLic(on ? null : l.name)} aria-pressed={on}
                className={`text-left rounded-lg bg-[#0B192C] border px-3 py-2 transition-colors ${on ? 'border-[#06B6D4]/70' : 'border-white/5 hover:border-white/20'}`}>
                <p className="text-xs text-slate-400 truncate" title={l.name}>{l.name}</p>
                <p className="text-sm text-white tabular-nums">
                  <span className={over ? 'text-amber-400 font-semibold' : 'font-semibold'}>{l.in_use}</span>
                  <span className="text-slate-400"> {m365 ? (l.in_use === 1 ? 'usuario' : 'usuarios') : 'en uso'} de {l.quantity}</span>
                </p>
                <p className={`text-[11px] ${over ? 'text-amber-400' : 'text-slate-500'}`}>
                  {m365 && l.max_devices
                    ? `en ${l.devices ?? 0} ${l.devices === 1 ? 'equipo' : 'equipos'} · hasta ${l.max_devices} (5 por usuario)`
                    : over ? `${l.in_use - l.quantity} más de las contratadas` : free > 0 ? `${free} disponibles` : 'todas en uso'}
                </p>
                {m365 && over && <p className="text-[11px] text-amber-400">{l.in_use - l.quantity} usuario(s) más de los contratados</p>}
              </button>
            );
          })}
        </div>
      )}

      {/* M365 de empresa: cada usuario puede usar Office en hasta 5 equipos. Tocar una cuenta filtra sus equipos. */}
      {(cuentas.length > 0 || legacy.length > 0) && (
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">Cuentas de Microsoft 365 · equipos que usa cada una (hasta 5)</p>
          <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {cuentas.map(c => {
              const tone = c.devices > c.max_devices ? 'text-red-400' : c.devices >= c.max_devices - 1 ? 'text-amber-400' : 'text-slate-400';
              const lic = licencias.find(l => l.name === c.license);
              return (
                <li key={c.email} className="min-w-0">
                  <button onClick={() => setQ(q === c.email ? '' : c.email)} title={c.equipos.join(', ')}
                    className={`w-full flex items-baseline gap-2 text-left text-xs rounded px-1 -mx-1 hover:bg-white/5 ${q === c.email ? 'bg-white/5' : ''}`}>
                    <span className="text-slate-200 truncate min-w-0 flex-1">{c.email}</span>
                    {lic && <span className="text-[#06B6D4] shrink-0">{shortLic(lic)}</span>}
                    <span className={`tabular-nums shrink-0 ${tone}`}>{c.devices} de {c.max_devices}</span>
                  </button>
                </li>
              );
            })}
            {/* Office de compra única: no usa cuenta, la licencia va con el equipo */}
            {legacy.length > 0 && (
              <li className="min-w-0">
                <button onClick={() => pickKind(kind === LEGACY ? null : LEGACY)} title={legacy.map(e => e.name).join(', ')}
                  className={`w-full flex items-baseline gap-2 text-left text-xs rounded px-1 -mx-1 hover:bg-white/5 ${kind === LEGACY ? 'bg-white/5' : ''}`}>
                  <span className="text-slate-200 truncate min-w-0 flex-1">{LEGACY} <span className="text-slate-500">· sin cuenta, va con el equipo</span></span>
                  <span className={`shrink-0 ${legacyVers.some(v => OUT_OF_SUPPORT.has(v)) ? 'text-amber-400' : 'text-slate-400'}`}>{legacyVers.join(', ')}</span>
                  <span className="tabular-nums shrink-0 text-slate-400">{legacy.length} {legacy.length === 1 ? 'equipo' : 'equipos'}</span>
                </button>
              </li>
            )}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button className={chip(!kind && !lic)} onClick={() => { pickKind(null); setLic(null); }}>Todos ({equipos.length})</button>
        {lic && lic !== NONE && !m365Lics.some(l => l.name === lic) && <span className="text-xs text-[#06B6D4]">Licencia: {lic}</span>}
        {chips.map(([k, n]) => (
          <button key={k} className={chip(kind === k)} onClick={() => pickKind(kind === k ? null : k)}>
            {k} ({n}){k === LEGACY && legacyVers.some(v => OUT_OF_SUPPORT.has(v)) && <span className="text-amber-400"> ·  sin soporte</span>}
          </button>
        ))}
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar equipo, usuario o cuenta"
          className="ml-auto bg-[#0B192C] border border-white/10 rounded-lg px-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 w-44" />
      </div>
      {kind === 'Microsoft 365' && m365Lics.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pl-3 border-l-2 border-[#06B6D4]/30">
          <span className="text-[11px] uppercase tracking-wide text-slate-500">Cuenta</span>
          {m365Lics.map(l => {
            const n = equipos.filter(e => officeKind(e) === kind && (e.licenses ?? []).includes(l.name)).length;
            return <button key={l.name} title={l.name} className={chip(lic === l.name)} onClick={() => setLic(lic === l.name ? null : l.name)}>{shortLic(l)} ({n})</button>;
          })}
          {(() => {
            const n = equipos.filter(e => officeKind(e) === kind && !officeLics(e).length).length;
            return n > 0 && <button className={chip(lic === NONE)} onClick={() => setLic(lic === NONE ? null : NONE)}>Sin identificar ({n})</button>;
          })()}
        </div>
      )}
      {kind === LEGACY && legacyVers.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 pl-3 border-l-2 border-[#06B6D4]/30">
          <span className="text-[11px] uppercase tracking-wide text-slate-500">Versión</span>
          {legacyVers.map(v => (
            <button key={v} className={chip(ver === v)} onClick={() => setVer(ver === v ? null : v)}>
              {v} ({legacy.filter(e => officeKind(e) === v).length}){OUT_OF_SUPPORT.has(v) && <span className="text-amber-400"> · sin soporte</span>}
            </button>
          ))}
        </div>
      )}
      {(oldOffice > 0 || noLic > 0 || personal > 0 || foreign > 0) && (
        <p className="text-xs text-amber-400">
          {[
            oldOffice > 0 && `${oldOffice} con un Office que Microsoft ya no actualiza (2010 a 2019): conviene pasarlos a Microsoft 365 o a Office 2024`,
            noLic > 0 && `${noLic} con la licencia sin activar`,
            personal > 0 && `${personal} con una cuenta personal de Microsoft además de la de la empresa`,
            foreign > 0 && `${foreign} con una cuenta de otra empresa`,
          ].filter(Boolean).join(' · ')}
        </p>
      )}

      {/* Tabla en pantalla ancha; en el celular cada equipo queda como una ficha apilada */}
      <table className="w-full text-sm">
        <thead className="hidden md:table-header-group">
          <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-white/5">
            <th className="py-2 pr-4 font-semibold">Equipo</th>
            <th className="py-2 pr-4 font-semibold">Usuario</th>
            <th className="py-2 pr-4 font-semibold">Office</th>
            <th className="py-2 pr-4 font-semibold">Licencia y cuenta</th>
            <th className="py-2 font-semibold">Estado</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/5">
          {shown.map(e => (
            <tr key={e.name} className="block md:table-row py-2.5 md:py-0 align-top">
              <td className="block md:table-cell md:py-2.5 md:pr-4 font-mono font-medium text-white">{e.name}</td>
              <td className="block md:table-cell md:py-2.5 md:pr-4 text-xs md:text-sm text-slate-300">
                {e.user ?? <span className="text-slate-500">sin usuario</span>}
              </td>
              <td className="block md:table-cell md:py-2.5 md:pr-4 text-slate-200">
                {e.office || <span className="text-slate-500">Sin Office</span>}
                {e.copilot && <span className="ml-1.5 text-[10px] bg-purple-500/20 text-purple-300 font-semibold px-1.5 py-0.5 rounded-full">Copilot</span>}
              </td>
              <td className="block md:table-cell md:py-2.5 md:pr-4 min-w-0">
                {!!officeLics(e).length && <p className="text-xs text-[#06B6D4]">{officeLics(e).join(' · ')}</p>}
                {e.accounts?.length
                  ? e.accounts.map(a => (
                      <p key={a.email} className={`text-xs break-all ${a.kind === 'personal' || a.foreign ? 'text-amber-400' : 'text-slate-400'}`}>
                        {a.email}{a.kind === 'personal' ? ' (personal)' : a.foreign ? ' (otra empresa)' : ''}
                      </p>))
                  : e.account && <p className="text-xs text-slate-400 break-all">{e.account}</p>}
                {e.antivirus && <p className="text-[11px] text-slate-500">Antivirus: {e.antivirus}</p>}
              </td>
              <td className="block md:table-cell md:py-2.5 text-xs whitespace-nowrap">
                {e.license_ok === true && <span className="text-emerald-400">Activa</span>}
                {e.license_ok === false && <span className="text-amber-400">Sin activar</span>}
                {hasPersonal(e) && <span className="text-amber-400">{e.license_ok !== null ? ' · ' : ''}+ cuenta personal</span>}
                {e.last && <span className="block text-slate-500">visto {new Date(e.last).toLocaleDateString('es-UY')}</span>}
              </td>
            </tr>
          ))}
          {!shown.length && <tr className="block md:table-row"><td colSpan={5} className="block md:table-cell py-3 text-sm text-slate-400">Ningún equipo con ese filtro.</td></tr>}
        </tbody>
      </table>
    </section>
  );
}

export function BrowsingReportPage({ token }: { token: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => fetch(`${SUPABASE_URL}/functions/v1/browsing-report?token=${encodeURIComponent(token)}`)
      .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? 'Error'); return j as Data; })
      .then(d => { setData(d); setError(null); })
      .catch(e => setError(e.message));
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => clearInterval(t);
  }, [token]);

  const today = data?.days.at(-1) ?? '';
  const yesterday = data?.days.at(-2) ?? '';
  // Sin datos de apps todavía: al menos qué se bloquea, según las reglas del router
  const ruleRows = data && !data.devices.length ? summarizeBlocks(data.beats) : [];
  // Primero el equipo con más bloqueos esta semana (hoy: la PC Canada)
  const sortedDevices = [...(data?.devices ?? [])].sort((a, b) =>
    b.blocked.reduce((n, x) => n + x.week, 0) - a.blocked.reduce((n, x) => n + x.week, 0) || a.name.localeCompare(b.name));

  // Dos pestañas: "Navegación" (filtros del router, primero) y "Equipos y licencias" (Office). Si solo hay una
  // de las dos cosas, se muestra directo sin pestañas. #equipos en el enlace abre la segunda.
  const [tab, setTab] = useState<'navegacion' | 'equipos'>(() =>
    typeof window !== 'undefined' && window.location.hash === '#equipos' ? 'equipos' : 'navegacion');
  const pickTab = (k: 'navegacion' | 'equipos') => {
    setTab(k);
    try { history.replaceState(null, '', k === 'equipos' ? '#equipos' : location.pathname + location.search); } catch { /* sin historial */ }
  };
  const hasNav = sortedDevices.length > 0;
  const hasEquipos = !!data?.equipos?.length;
  const showNav = hasNav && (tab === 'navegacion' || !hasEquipos);
  const showEquipos = hasEquipos && (tab === 'equipos' || !hasNav);
  const navCount = sortedDevices.length;
  const weekBlocks = sortedDevices.reduce((n, d) => n + d.blocked.reduce((m, x) => m + x.week, 0), 0);
  const officeAlerts = (data?.equipos ?? []).filter(e => e.license_ok === false || e.personal_license || (e.accounts ?? []).some(a => a.kind === 'personal' || a.foreign) || OUT_OF_SUPPORT.has(officeKind(e))).length;

  return (
    <div className="min-h-screen bg-[#0B192C] text-slate-200">
      <div className="max-w-6xl mx-auto px-4 py-8 space-y-6">
        <header className="space-y-1">
          <div className="inline-flex items-center bg-[#1E293B] px-3 py-1.5 rounded-lg">
            <span className="text-[#06B6D4] font-bold text-xs tracking-widest">CENAS IT</span>
          </div>
          <h1 className="text-2xl font-bold text-white text-balance pt-3 flex items-center gap-2">
            <Monitor className="w-6 h-6 text-[#06B6D4] shrink-0" aria-hidden="true" />
            Tus equipos
          </h1>
          {data && <p className="text-sm text-slate-400">{data.label || data.client}</p>}
        </header>

        {error && (
          <div className="bg-[#1E293B] rounded-xl border border-white/5 p-6 text-center">
            <p className="text-white font-medium">{error}</p>
            <p className="text-sm text-slate-400 mt-1">Si recibiste este enlace por correo, verificá que esté completo.</p>
          </div>
        )}
        {!data && !error && <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-10 w-10 border-b-2 border-[#06B6D4]" /></div>}

        {data && (hasNav || hasEquipos) && (
          <>
            {/* Resumen corto arriba de todo */}
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-400">
              {hasEquipos && <span><span className="text-white font-semibold tabular-nums">{data.equipos!.length}</span> equipos</span>}
              {hasNav && <span><span className="text-white font-semibold tabular-nums">{navCount}</span> con filtro de navegación</span>}
              {hasNav && <span><span className="text-white font-semibold tabular-nums">{fmt(weekBlocks)}</span> intentos bloqueados en 7 días</span>}
              {officeAlerts > 0 && <span className="text-amber-400"><span className="font-semibold tabular-nums">{officeAlerts}</span> {officeAlerts === 1 ? 'equipo a revisar' : 'equipos a revisar'} en Office</span>}
            </div>

            {hasNav && hasEquipos && (
              <div role="tablist" className="flex gap-1 border-b border-white/10">
                {([['navegacion', 'Navegación'], ['equipos', 'Equipos y licencias']] as const).map(([k, label]) => (
                  <button key={k} role="tab" aria-selected={tab === k} onClick={() => pickTab(k)}
                    className={`px-4 py-2 text-sm -mb-px border-b-2 transition-colors ${tab === k ? 'border-[#06B6D4] text-white font-medium' : 'border-transparent text-slate-400 hover:text-slate-200'}`}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {showNav && (
        <div className="grid gap-6 lg:grid-cols-2 items-start">
          {sortedDevices.map(d => (
            <section key={d.device} className="bg-[#1E293B] rounded-xl border border-white/5 p-5 space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-white">{d.name || `Equipo ${d.device}`}</h2>
                  {/* A qué PC corresponde (por IP o MAC del agente); si son varias, el filtro abarca más de un equipo */}
                  {!!d.pcs?.length && (
                    <p className={`text-xs font-mono ${d.pcs.length > 1 ? 'text-amber-400' : 'text-slate-400'}`}>
                      {d.pcs.join(' · ')}{d.pcs.length > 1 && <span className="font-sans"> — el filtro alcanza a {d.pcs.length} equipos</span>}
                    </p>
                  )}
                </div>
                <span className="text-[11px] text-slate-500">actualizado {when(`${new Date(d.last_report).toLocaleDateString('en-CA', { timeZone: 'America/Montevideo' })} ${new Date(d.last_report).toLocaleTimeString('en-GB', { timeZone: 'America/Montevideo', hour: '2-digit', minute: '2-digit' })}`, today, yesterday)}</span>
              </div>
  
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2 flex items-center gap-1.5">
                  <ShieldBan className="w-3.5 h-3.5" aria-hidden="true" /> Bloqueado
                </p>
                {d.blocked.length === 0
                  ? <p className="text-sm text-slate-400">Sin intentos de abrir apps bloqueadas en los últimos 7 días.</p>
                  : <ul className="divide-y divide-white/5">
                      {d.blocked.map(a => (
                        <li key={a.app} className="py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <div className="flex-1 min-w-[10rem]">
                            <p className="text-sm font-medium text-white">{a.app}</p>
                            <p className="text-xs text-slate-400">
                              {a.today ? `Intentó abrirla ${veces(a.today)} hoy` : 'Sin intentos hoy'}
                              {a.last && <span className="text-slate-500"> · último: {when(a.last, today, yesterday)}</span>}
                            </p>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="text-xs text-slate-400 tabular-nums w-28 text-right whitespace-nowrap">{veces(a.week)} en 7 días</span>
                            <Bars days={a.days} tone="block" />
                          </div>
                        </li>
                      ))}
                    </ul>}
              </div>
  
              {d.allowed.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> Apps en uso
                  </p>
                  <ul className="divide-y divide-white/5">
                    {d.allowed.map(a => (
                      <li key={a.app} className="py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                        <div className="flex-1 min-w-[10rem]">
                          <p className="text-sm font-medium text-white">{a.app}</p>
                          <p className="text-xs text-slate-400">{span(a)}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-xs text-slate-400 tabular-nums w-28 text-right whitespace-nowrap">{a.active_days ?? 0} de 7 días</span>
                          <Bars days={a.days} tone="ok" />
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          ))}
        </div>
        )}

        {showEquipos && <EquiposOffice equipos={data!.equipos!} licencias={data!.licencias ?? []} cuentas={data!.cuentas ?? []} />}

        {ruleRows.map(r => (
          <section key={r.device} className="bg-[#1E293B] rounded-xl border border-white/5 p-5">
            <h2 className="text-base font-semibold text-white">{r.device}</h2>
            <p className="text-sm text-slate-400 mt-1">Bloqueado: {r.items.join(' · ')}</p>
            <p className="text-xs text-slate-500 mt-2">El detalle de intentos aparece en cuanto el router mande su primer informe.</p>
          </section>
        ))}

        {data && !data.devices.length && !ruleRows.length && !data.equipos?.length && !error && (
          <div className="bg-[#1E293B] rounded-xl border border-white/5 p-6 text-center text-sm text-slate-400">Todavía no hay datos de tus equipos.</div>
        )}

        {showNav && (
          <p className="text-xs text-slate-500 leading-relaxed">
            Cada intento cuenta una vez por minuto, aunque la app reintente varias veces en ese minuto. Para las apps en
            uso se muestra el horario en que hubo actividad, no el tiempo exacto de uso. Solo se registran las apps de
            esta lista: el resto de la navegación no se guarda. Se actualiza cada 5 minutos.
          </p>
        )}
        {data?.share_path && (
          <a href={data.share_path}
            className="flex items-center gap-3 bg-[#1E293B] hover:bg-[#243349] rounded-xl border border-white/5 p-4 transition-colors group">
            <LayoutDashboard className="w-5 h-5 text-[#06B6D4] shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-white">Podés ver tu infraestructura actual acá</p>
              <p className="text-xs text-slate-400">Servidores, respaldos, red y el estado de cada servicio, en tu portal de Cenas IT.</p>
            </div>
            <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#06B6D4] shrink-0" aria-hidden="true" />
          </a>
        )}
        <p className="text-slate-600 text-xs pt-4">Cenas IT Solutions — cenas.uy</p>
      </div>
    </div>
  );
}
