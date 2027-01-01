import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { nameOf } from '../../lib/shareSummary';
import type { ShareService } from '../../lib/shareColumns';
import { CARD, MUTED } from './ui';

const INPUT = 'mt-1 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-cyan-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white';
const LABEL = 'block text-sm font-medium text-slate-700 dark:text-slate-300';
// submit-support-request espera la prioridad en inglés
const PRIORITIES = [['Low', 'Baja'], ['Medium', 'Normal'], ['High', 'Alta'], ['Critical', 'Urgente: no podemos trabajar']] as const;

export function PortalSupport({ token, services }: { token: string; services: ShareService[] }) {
  const empty = { service: '', priority: 'Medium', subject: '', message: '' };
  const [form, setForm] = useState(empty);
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm(f => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState('sending');
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/submit-support-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: import.meta.env.VITE_SUPABASE_ANON_KEY },
        body: JSON.stringify({ token, service_id: form.service || undefined, priority: form.priority, subject: form.subject, message: form.message }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setForm(empty);
      setState('sent');
    } catch {
      setState('error');
    }
  };

  if (state === 'sent') {
    return (
      <div className={`${CARD} max-w-xl px-5 py-6`} role="status">
        <p className="font-semibold text-slate-900 dark:text-white">Recibimos tu pedido</p>
        <p className={`mt-1 text-sm ${MUTED}`}>Te respondemos por correo lo antes posible.</p>
        <button type="button" onClick={() => setState('idle')} className="mt-4 text-sm font-medium text-cyan-700 hover:underline dark:text-cyan-400">Mandar otro</button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className={`${CARD} max-w-xl space-y-4 p-5`}>
      <div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Pedir soporte</h2>
        <p className={`text-sm ${MUTED}`}>Nos llega directo. Te respondemos lo antes posible.</p>
      </div>
      <label className={LABEL}>Qué necesitás<input className={INPUT} value={form.subject} onChange={set('subject')} required placeholder="Ej.: no puedo imprimir desde la caja" /></label>
      <label className={LABEL}>Contanos más<textarea className={`${INPUT} resize-y`} rows={4} value={form.message} onChange={set('message')} required placeholder="Qué pasa, desde cuándo y a quién le pasa" /></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={LABEL}>Servicio
          <select className={INPUT} value={form.service} onChange={set('service')}>
            <option value="">No sé / otro</option>
            {services.map(s => <option key={s.id} value={s.id}>{nameOf(s)}</option>)}
          </select>
        </label>
        <label className={LABEL}>Prioridad
          <select className={INPUT} value={form.priority} onChange={set('priority')}>
            {PRIORITIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>
      {state === 'error' && <p role="alert" className="text-sm text-red-700 dark:text-red-400">No se pudo enviar. Lo que escribiste sigue acá: probá de nuevo en un momento.</p>}
      <button type="submit" disabled={state === 'sending'} className="inline-flex items-center gap-2 rounded-xl bg-[#0B192C] px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200">
        {state === 'sending' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{state === 'sending' ? 'Enviando' : 'Enviar'}
      </button>
    </form>
  );
}
