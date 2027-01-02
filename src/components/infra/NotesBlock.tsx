import { useState } from 'react';
import { Pin, Plus, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { PlanSteps } from '../plans/PlanSteps';
import type { Note } from '../../lib/infra';

export function NotesBlock({ serviceId, notes, onChanged }: { serviceId: string | null; notes: Note[]; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function run(action: PromiseLike<{ error: { message: string } | null }>) {
    setBusy(true);
    const { error: e } = await action;
    setBusy(false);
    setError(e ? `No se pudo guardar: ${e.message}` : '');
    if (!e) onChanged();
    return !e;
  }
  const add = async () => {
    if (await run(supabase.from('critical_notes').insert({ site_service_id: serviceId, label: label.trim() || null, body: body.trim(), kind: 'note' }))) {
      setLabel(''); setBody(''); setAdding(false);
    }
  };
  const field = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-cyan-600';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-semibold text-slate-900">Notas internas</h4>
        {serviceId && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1 text-[13px] font-semibold text-cyan-700 hover:text-cyan-900"><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Agregar</button>
        )}
      </div>
      {error && <p role="alert" className="text-[13px] text-red-700">{error}</p>}
      {adding && (
        <div className="space-y-2">
          <input value={label} onChange={e => setLabel(e.target.value)} placeholder="Título" aria-label="Título de la nota" className={field} />
          <textarea value={body} onChange={e => setBody(e.target.value)} placeholder="Cómo entrar, qué pasó, cómo quedó armado. Sin claves." aria-label="Texto de la nota" rows={4} className={`${field} resize-y`} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:text-slate-900">Cancelar</button>
            <button type="button" onClick={add} disabled={busy || !body.trim()} className="rounded-lg bg-[#0B192C] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40">Guardar</button>
          </div>
        </div>
      )}
      {notes.length === 0 && !adding && <p className="text-[13px] text-slate-500">Sin notas.</p>}
      {notes.map(n => (
        <details key={n.id} className="group rounded-xl border border-slate-200 bg-white">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 text-sm text-slate-900 [&::-webkit-details-marker]:hidden">
            {n.pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-label="Fijada" />}
            <span className="min-w-0 flex-1 truncate">{n.kind === 'plan' ? 'Plan: ' : ''}{n.label || n.body.split('\n')[0]}</span>
            <span className="shrink-0 text-[13px] text-slate-500">{new Date(n.created_at).toLocaleDateString('es-UY', { day: 'numeric', month: 'short', timeZone: 'America/Montevideo' }).replace('.', '')}</span>
          </summary>
          <div className="border-t border-slate-100 px-3.5 py-3">
            {n.kind === 'plan'
              ? <><p className="mb-4 text-[13px] text-slate-500">Los pasos se tildan en Roadmap → Planes.</p><PlanSteps body={n.body} /></>
              : <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">{n.body}</p>}
            <div className="mt-3 flex items-center gap-4 text-[13px]">
              <button type="button" disabled={busy} onClick={() => run(supabase.from('critical_notes').update({ pinned: !n.pinned }).eq('id', n.id))} className="text-slate-600 hover:text-slate-900">{n.pinned ? 'Dejar de fijar' : 'Fijar'}</button>
              {confirming === n.id ? (
                <span className="inline-flex items-center gap-3 text-slate-600">¿Borrar esta nota?
                  <button type="button" disabled={busy} onClick={() => run(supabase.from('critical_notes').delete().eq('id', n.id))} className="font-semibold text-red-700">Sí, borrar</button>
                  <button type="button" onClick={() => setConfirming(null)} className="text-slate-600">No</button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirming(n.id)} className="inline-flex items-center gap-1 text-slate-500 hover:text-red-700"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Borrar</button>
              )}
            </div>
          </div>
        </details>
      ))}
    </div>
  );
}
