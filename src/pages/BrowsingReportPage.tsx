import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, LayoutDashboard, Monitor, ShieldBan } from 'lucide-react';
import { summarizeBlocks, type Beat } from '../components/share/BrowsingBlocks';

// /filtros/<token> ("Tus equipos"): página propia de un cliente con sus equipos (Office y licencia), las apps
// que se le bloquean a cada equipo (y cuántas veces se intentó abrirlas) y las que usa. Se llega también desde
// el portal compartido. Los datos vienen de la función browsing-report (mk-apps-report.rsc cada 5 min):
// solo nombres de apps, nunca dominios ni el resto de la navegación.

type AppStat = { app: string; today: number; week: number; last: string | null; days: { day: string; n: number }[]; first_today?: string | null; last_today?: string | null; active_days?: number };
type Device = { device: string; name: string; last_report: string; blocked: AppStat[]; allowed: AppStat[] };
type Equipo = { name: string; user: string | null; office: string | null; license_ok: boolean | null; personal_license: boolean; copilot: boolean; last: string | null; source: 'agente' | 'inventario' };
type Data = { client: string | null; label: string | null; share_path?: string | null; days: string[]; devices: Device[]; beats: Beat[]; equipos?: Equipo[] };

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

        {/* Izquierda: los equipos con filtros (el más vigilado primero); derecha: todos los equipos y su Office */}
        <div className="grid gap-6 lg:grid-cols-2 items-start">
          <div className="space-y-6 min-w-0">
          {sortedDevices.map(d => (
            <section key={d.device} className="bg-[#1E293B] rounded-xl border border-white/5 p-5 space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-base font-semibold text-white">{d.name || `Equipo ${d.device}`}</h2>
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
                            <span className="text-xs text-slate-400 tabular-nums w-24 text-right">{veces(a.week)} en 7 días</span>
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
                          <span className="text-xs text-slate-400 tabular-nums w-24 text-right">{a.active_days ?? 0} de 7 días</span>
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
          <div className="space-y-6 min-w-0">
          {!!data?.equipos?.length && (
            <section className="bg-[#1E293B] rounded-xl border border-white/5 p-5 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-base font-semibold text-white">Equipos y Office</h2>
                <span className="text-[11px] text-slate-500">{data.equipos.length} equipos</span>
              </div>
              <ul className="divide-y divide-white/5">
                {data.equipos.map(e => (
                  <li key={e.name} className="py-2.5 flex flex-wrap items-start gap-x-4 gap-y-1">
                    <div className="flex-1 min-w-[10rem]">
                      <p className="text-sm font-medium text-white font-mono">{e.name}</p>
                      <p className="text-xs text-slate-400">{e.user ? `Usuario: ${e.user}` : 'Sin usuario registrado'}</p>
                    </div>
                    <div className="min-w-[12rem] text-right">
                      <p className="text-sm text-slate-200">{e.office || 'Sin Office detectado'}
                        {e.copilot && <span className="ml-1.5 text-[10px] bg-purple-500/20 text-purple-300 font-semibold px-1.5 py-0.5 rounded-full">Copilot</span>}</p>
                      <p className="text-xs">
                        {e.license_ok === true && <span className="text-emerald-400">Licencia activa</span>}
                        {e.license_ok === false && <span className="text-amber-400">Licencia sin activar</span>}
                        {e.personal_license && <span className="text-amber-400">{e.license_ok !== null ? ' · ' : ''}también tiene una cuenta personal de Microsoft</span>}
                        {e.last && <span className="text-slate-500">{e.license_ok !== null || e.personal_license ? ' · ' : ''}visto {new Date(e.last).toLocaleDateString('es-UY')}</span>}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          </div>
        </div>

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

        {data && data.devices.length > 0 && (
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
