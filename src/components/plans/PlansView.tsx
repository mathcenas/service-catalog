import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Plus } from 'lucide-react';
import { supabase, type Client, type Service } from '../../lib/supabase';
import { PLAN_TEMPLATE, planProgress, toggleStep } from '../../lib/plan';
import { Empty, LoadError, Panel } from '../infra/parts';
import { PlanSteps } from './PlanSteps';

// Roadmap → Planes: trabajos por pasos (cortes, mudanzas), con los comandos listos. Solo interno.

type Plan = { id: string; site_service_id: string | null; label: string | null; body: string; updated_at: string };
type Draft = { id: string | null; label: string; service: string; body: string };
const COLS = 'id, site_service_id, label, body, updated_at';
const field = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-cyan-600';

export function PlansView({ clients, services, focus }: { clients: Client[]; services: Service[]; focus?: { id: string; nonce: number } }) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [openId, setOpenId] = useState<string | null>(focus?.id ?? null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('critical_notes').select(COLS).eq('kind', 'plan').order('created_at', { ascending: false });
    setFailed(!!e);
    if (!e) setPlans(data as Plan[]);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (focus) setOpenId(focus.id); }, [focus]);

  const about = (p: Plan) => {
    const s = services.find(x => x.id === p.site_service_id);
    return s ? [clients.find(c => c.id === s.client_id)?.company_name, s.business_name || s.name].filter(Boolean).join(' · ') : '';
  };

  /** Guarda solo si nadie lo cambió mientras estaba abierto: así dos pestañas no se pisan los tildes */
  const update = async (p: Plan, patch: Partial<Plan>) => {
    setBusy(true); setError('');
    const { data, error: e } = await supabase.from('critical_notes').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', p.id).eq('updated_at', p.updated_at).select(COLS);
    setBusy(false);
    if (e) { setError(`No se pudo guardar: ${e.message}`); return false; }
    if (!data?.length) { setError('El plan cambió desde otra pestaña. Se volvió a cargar: probá de nuevo.'); load(); return false; }
    setPlans(list => (list ?? []).map(x => (x.id === p.id ? data[0] as Plan : x)));
    return true;
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const row = { label: draft.label.trim(), site_service_id: draft.service || null, body: draft.body };
    const current = plans?.find(p => p.id === draft.id);
    if (current) { if (await update(current, row)) setDraft(null); return; }
    setBusy(true); setError('');
    const { data, error: err } = await supabase.from('critical_notes').insert({ ...row, kind: 'plan' }).select(COLS).single();
    setBusy(false);
    if (err) { setError(`No se pudo guardar: ${err.message}`); return; }
    setPlans(list => [data as Plan, ...(list ?? [])]); setOpenId((data as Plan).id); setDraft(null);
  };
  const remove = async (p: Plan) => {
    setBusy(true); setError('');
    const { error: e } = await supabase.from('critical_notes').delete().eq('id', p.id);
    setBusy(false); setConfirming(null);
    if (e) setError(`No se pudo borrar: ${e.message}`); else setPlans(list => (list ?? []).filter(x => x.id !== p.id));
  };

  const form = draft && (
    <form onSubmit={save} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[13px] text-slate-600">Título<input autoFocus required value={draft.label} onChange={e => setDraft({ ...draft, label: e.target.value })} className={`mt-1 ${field}`} /></label>
        <label className="text-[13px] text-slate-600">Equipo
          <select value={draft.service} onChange={e => setDraft({ ...draft, service: e.target.value })} className={`mt-1 ${field}`}>
            <option value="">Ninguno</option>
            {clients.map(c => { const own = services.filter(s => s.client_id === c.id && (s.status !== 'Cancelled' || s.id === draft.service)); return own.length > 0 && <optgroup key={c.id} label={c.company_name}>{own.map(s => <option key={s.id} value={s.id}>{s.business_name || s.name}</option>)}</optgroup>; })}
          </select></label>
      </div>
      <label className="block text-[13px] text-slate-600">Pasos
        <textarea required value={draft.body} onChange={e => setDraft({ ...draft, body: e.target.value })} rows={18} spellCheck={false} className={`mt-1 resize-y font-mono text-[13px] leading-relaxed ${field}`} /></label>
      <p className="text-[13px] text-slate-500"><code>## </code>abre una etapa, <code>- [ ] </code>es un paso y los comandos van entre <code>```Equipo</code> y <code>```</code>. Sin claves: esas van en Bitwarden.</p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => { setDraft(null); setError(''); }} className="rounded-xl px-4 py-2 text-sm text-slate-600 hover:text-slate-900">Cancelar</button>
        <button type="submit" disabled={busy} className="rounded-xl bg-[#0B192C] px-4 py-2 text-sm font-medium text-white disabled:opacity-40">Guardar</button>
      </div>
    </form>
  );

  if (!plans) return failed ? <LoadError onRetry={load} /> : <p className="py-16 text-center text-sm text-slate-500">Cargando…</p>;
  // Con pasos pendientes primero; los terminados, al final
  const list = plans.map(p => ({ p, n: planProgress(p.body) })).sort((a, b) => Number(a.n.total > 0 && a.n.done === a.n.total) - Number(b.n.total > 0 && b.n.done === b.n.total));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">Trabajos por pasos, con los comandos listos para pegar. El cliente no los ve.</p>
        {!draft && <button type="button" onClick={() => setDraft({ id: null, label: '', service: '', body: PLAN_TEMPLATE })} className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B192C] px-4 py-2 text-sm font-medium text-white"><Plus className="h-4 w-4" aria-hidden="true" /> Nuevo plan</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {draft && !draft.id && form}
      <Panel>
        {list.length === 0 && <Empty>Todavía no hay planes.</Empty>}
        <ul className="divide-y divide-slate-100">
          {list.map(({ p, n }) => {
            const open = openId === p.id, finished = n.total > 0 && n.done === n.total;
            return (
              <li key={p.id}>
                <button type="button" onClick={() => setOpenId(open ? null : p.id)} aria-expanded={open} className={`flex w-full items-center gap-4 px-5 py-3 text-left hover:bg-slate-50 ${open ? 'bg-slate-50' : ''}`}>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-sm font-medium ${finished ? 'text-slate-500' : 'text-slate-900'}`}>{p.label || 'Plan sin título'}</span>
                    <span className="block truncate text-[13px] text-slate-500">{[about(p), !finished && n.next && `Sigue: ${n.next}`].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className={`shrink-0 rounded-md px-2 py-0.5 text-[13px] ${finished ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{finished ? 'Terminado' : `${n.done} de ${n.total}`}</span>
                  <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {open && (draft?.id === p.id ? <div className="p-3">{form}</div> : (
                  <div className="border-t border-slate-100 px-5 py-5">
                    <PlanSteps body={p.body} busy={busy} onToggle={line => update(p, { body: toggleStep(p.body, line) })} />
                    <div className="mt-6 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-3 text-[13px]">
                      <button type="button" onClick={() => setDraft({ id: p.id, label: p.label ?? '', service: p.site_service_id ?? '', body: p.body })} className="font-semibold text-cyan-700 hover:text-cyan-900">Editar</button>
                      {confirming === p.id
                        ? <span className="inline-flex items-center gap-3 text-slate-600">¿Borrar este plan?<button type="button" disabled={busy} onClick={() => remove(p)} className="font-semibold text-red-700">Sí, borrar</button><button type="button" onClick={() => setConfirming(null)}>No</button></span>
                        : <button type="button" onClick={() => setConfirming(p.id)} className="text-slate-500 hover:text-red-700">Borrar</button>}
                    </div>
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
