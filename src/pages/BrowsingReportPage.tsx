import { useEffect, useState } from 'react';
import { ShieldBan } from 'lucide-react';
import { summarizeBlocks, type Beat, type BlockRow } from '../components/share/BrowsingBlocks';

// /filtros/<token>: página propia de un cliente con los filtros de navegación de su red (qué se bloquea a
// cada equipo y cuánto frenó por día). Aparte del portal compartido, que ven varias personas. Los datos
// vienen de la función browsing-report, que con el token devuelve solo los bloqueos.

type Data = { client: string | null; label: string | null; beats: Beat[] };
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const fmt = (n: number) => n.toLocaleString('es-UY');
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-UY', { weekday: 'short', day: 'numeric' });

export function BrowsingReportPage({ token }: { token: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => fetch(`${SUPABASE_URL}/functions/v1/browsing-report?token=${encodeURIComponent(token)}`)
      .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? 'Error'); return j as Data; })
      .then(d => { setData(d); setError(null); })
      .catch(e => setError(e.message));
    load();
    const t = setInterval(load, 10 * 60_000);
    return () => clearInterval(t);
  }, [token]);

  const rows: BlockRow[] = data ? summarizeBlocks(data.beats) : [];
  const last = data?.beats.at(-1)?.received_at;

  return (
    <div className="min-h-screen bg-[#0B192C] text-slate-200">
      <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
        <header className="space-y-1">
          <div className="inline-flex items-center bg-[#1E293B] px-3 py-1.5 rounded-lg">
            <span className="text-[#06B6D4] font-bold text-xs tracking-widest">CENAS IT</span>
          </div>
          <h1 className="text-2xl font-bold text-white text-balance pt-3 flex items-center gap-2">
            <ShieldBan className="w-6 h-6 text-[#06B6D4] shrink-0" aria-hidden="true" />
            Filtros de navegación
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

        {data && !rows.length && !error && (
          <div className="bg-[#1E293B] rounded-xl border border-white/5 p-6 text-center text-sm text-slate-400">
            No hay filtros activos en este momento.
          </div>
        )}

        {rows.map(r => {
          const max = Math.max(1, ...r.days.map(d => d.n));
          return (
            <section key={r.device} className="bg-[#1E293B] rounded-xl border border-white/5 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-white">{r.device}</h2>
                  <p className="text-sm text-slate-400 mt-0.5">Bloqueado: {r.items.join(' · ')}</p>
                  {r.sites.length > 0 && (
                    <ul className="flex flex-wrap gap-1.5 mt-2" aria-label="Sitios bloqueados">
                      {r.sites.map(n => <li key={n} className="text-[11px] text-slate-300 bg-[#0B192C] border border-white/5 rounded-full px-2 py-0.5">{n}</li>)}
                    </ul>
                  )}
                </div>
                <div className="flex gap-5 text-right">
                  <div><p className="text-2xl font-bold text-white tabular-nums leading-none">{fmt(r.today)}</p><p className="text-[11px] text-slate-500 mt-1">hoy</p></div>
                  <div><p className="text-2xl font-bold text-slate-300 tabular-nums leading-none">{fmt(r.week)}</p><p className="text-[11px] text-slate-500 mt-1">últimos 7 días</p></div>
                </div>
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">Conexiones frenadas por día</p>
                <div className="grid grid-cols-7 gap-2 items-end h-28" role="img"
                  aria-label={r.days.map(d => `${dayLabel(d.day)}: ${d.n}`).join(', ')}>
                  {r.days.map(d => (
                    <div key={d.day} className="flex flex-col items-center justify-end h-full gap-1 min-w-0">
                      <span className="text-[10px] text-slate-400 tabular-nums">{d.n ? fmt(d.n) : ''}</span>
                      <div className="w-full rounded-t bg-[#06B6D4]/70" style={{ height: `${Math.max(d.n ? 4 : 1, (d.n / max) * 80)}px` }} />
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-2 mt-1">
                  {r.days.map(d => <span key={d.day} className="text-[10px] text-slate-500 text-center truncate">{dayLabel(d.day)}</span>)}
                </div>
              </div>
            </section>
          );
        })}

        {rows.length > 0 && (
          <p className="text-xs text-slate-500 leading-relaxed">
            Cada intento de abrir una de estas aplicaciones genera varias conexiones: el número muestra la actividad
            frenada, no la cantidad de veces que se intentó. El router informa cada hora
            {last ? ` (último informe: ${new Date(last).toLocaleString('es-UY', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })})` : ''}.
          </p>
        )}
        <p className="text-slate-600 text-xs pt-4">Cenas IT Solutions — cenas.uy</p>
      </div>
    </div>
  );
}
