import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, LayoutDashboard, Monitor, ShieldBan } from 'lucide-react';
import { summarizeBlocks, type Beat } from '../components/share/BrowsingBlocks';
import { EquiposLicencias, type Activacion, type Cuenta, type EntraSinVer, type Equipo, type Licencia } from '../components/share/EquiposLicencias';

// /filtros/<token> ("Tus equipos"): página propia de un cliente con sus equipos (Office y licencia), las apps
// que se le bloquean a cada equipo (y cuántas veces se intentó abrirlas) y las que usa. Se llega también desde
// el portal compartido. Los datos vienen de la función browsing-report (mk-apps-report.rsc cada 5 min):
// solo nombres de apps, nunca dominios ni el resto de la navegación.

type AppStat = { app: string; today: number; week: number; last: string | null; days: { day: string; n: number }[]; first_today?: string | null; last_today?: string | null; active_days?: number };
type Device = { device: string; name: string; pcs?: string[]; ips?: string[]; last_report: string; blocked: AppStat[]; allowed: AppStat[] };
type Data = { client: string | null; label: string | null; share_path?: string | null; days: string[]; devices: Device[]; beats: Beat[];
  equipos?: Equipo[]; licencias?: Licencia[]; cuentas?: Cuenta[]; entra_sin_ver?: EntraSinVer[]; activaciones?: Activacion[] };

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

const OUT_OF_SUPPORT = /\b(2010|2013|2016|2019)\b/;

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
  const officeAlerts = (data?.equipos ?? []).filter(e => e.license_ok === false || e.deprovisioned || e.personal_license || (e.accounts ?? []).some(a => a.kind === 'personal' || a.foreign) || (!/365/.test(e.office ?? '') && OUT_OF_SUPPORT.test(e.office ?? ''))).length;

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

        {showEquipos && <EquiposLicencias equipos={data!.equipos!} licencias={data!.licencias ?? []} cuentas={data!.cuentas ?? []}
          entra={data!.entra_sin_ver ?? []} activaciones={data!.activaciones ?? []} />}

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
