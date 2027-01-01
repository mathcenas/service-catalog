import { useState } from 'react';
import { Mail, Send } from 'lucide-react';
import type { RoadmapItem, Service } from '../../lib/supabase';
import { buildReminderDraft, reminderDue } from '../../lib/reminderDraft';
import { shortDate, type RecipientOption, type RecipientTracking } from '../../lib/roadmapView';

export type MailKind = 'notice' | 'update' | 'reminder';
export type SendMail = (item: RoadmapItem, kind: MailKind, note: string) => Promise<string | null>;

const primary = 'inline-flex items-center gap-1.5 rounded-lg bg-[#0B192C] px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50';
const quiet = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-700 hover:border-slate-300 disabled:opacity-50';

/** Todo lo del correo en un solo lugar: a quién, qué se mandó, quién lo abrió. Nada sale sin un segundo clic. */
export function MailPanel({ item, services, options, recipients, tracking, onRecipients, onSend }: {
  item: RoadmapItem; services: Service[]; options: RecipientOption[]; recipients: string[]; tracking: RecipientTracking[];
  onRecipients: (emails: string[]) => void; onSend: SendMail;
}) {
  const [picking, setPicking] = useState(false);
  const [compose, setCompose] = useState<MailKind | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  if (!item.client_id) return <p className="text-sm text-slate-500">Elegí un cliente para poder avisarle por correo.</p>;

  const due = reminderDue(item);
  const people = `${recipients.length} ${recipients.length === 1 ? 'persona' : 'personas'}`;
  const open = (kind: MailKind) => { setResult(null); setNote(''); setCompose(kind); };
  const openReminder = async () => {
    setBusy(true);
    let text = 'Te escribimos de nuevo por el aviso anterior.\nQué sigue pasando: \nConsecuencia: \nNecesitamos tu confirmación para avanzar con la solución.';
    try { text = await buildReminderDraft(item, services); } catch { /* queda el texto base */ }
    setBusy(false); setResult(null); setNote(text); setCompose('reminder');
  };
  const send = async () => {
    if (!compose) return;
    setBusy(true);
    const error = await onSend(item, compose, note.trim());
    setBusy(false);
    setResult(error ? { ok: false, text: error } : { ok: true, text: `Enviado a ${people}.` });
    if (!error) { setCompose(null); setNote(''); }
  };
  const toggle = (email: string) => {
    const has = recipients.some(r => r.toLowerCase() === email.toLowerCase());
    onRecipients(has ? recipients.filter(r => r.toLowerCase() !== email.toLowerCase()) : [...recipients, email]);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 break-words text-sm text-slate-700">
          <span className="text-slate-500">Para: </span>{recipients.length ? recipients.join(', ') : 'nadie, el cliente no tiene correo cargado'}
        </p>
        {options.length > 0 && <button type="button" onClick={() => setPicking(p => !p)} aria-expanded={picking} className="shrink-0 text-[13px] font-semibold text-cyan-700 hover:underline">{picking ? 'Listo' : 'Cambiar'}</button>}
      </div>
      {picking && (
        <div className="rounded-lg border border-slate-200 bg-white p-2">
          {options.map(o => (
            <label key={o.email} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-slate-50">
              <input type="checkbox" checked={recipients.some(r => r.toLowerCase() === o.email.toLowerCase())} disabled={recipients.length === 1 && recipients[0].toLowerCase() === o.email.toLowerCase()} onChange={() => toggle(o.email)} className="mt-1 accent-cyan-700" />
              <span className="min-w-0 text-sm text-slate-800">{o.label}
                <span className="block truncate text-[13px] text-slate-500">{[o.label !== o.email ? o.email : '', o.source].filter(Boolean).join(' · ')}</span></span>
            </label>
          ))}
          {!!item.notify_emails?.length && <button type="button" onClick={() => onRecipients([])} className="px-2 py-1 text-[13px] font-semibold text-cyan-700 hover:underline">Volver a los de siempre</button>}
        </div>
      )}

      {tracking.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white text-[13px]">
          {tracking.map(t => (
            <li key={t.email} className="flex flex-wrap justify-between gap-x-3 px-3 py-1.5">
              <span className="min-w-0 truncate text-slate-800">{t.email}</span>
              <span className={t.openedAt || t.clickedAt ? 'text-emerald-700' : 'text-slate-500'}
                title={t.scannerOnly ? 'Solo hubo clics al instante de la entrega: es el filtro de seguridad del correo, no una persona' : 'La apertura depende de que el cliente cargue las imágenes'}>
                {t.clickedAt ? `Entró al link ${shortDate(t.clickedAt)}` : t.openedAt ? `Lo abrió ${shortDate(t.openedAt)}` : t.deliveredAt ? `Entregado ${shortDate(t.deliveredAt)}, sin abrir` : `Enviado ${shortDate(t.sentAt)}`}
              </span>
            </li>
          ))}
        </ul>
      )}

      {compose ? (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
          {compose === 'notice'
            ? <p className="text-sm text-slate-700">Se manda el título, la descripción{item.scheduled_date ? ', la fecha' : ''} y el link a su portal.</p>
            : (
              <label className="block text-sm text-slate-700">{compose === 'reminder' ? 'Recordatorio (editalo antes de mandar)' : 'Qué hay de nuevo'}
                <textarea autoFocus value={note} onChange={e => setNote(e.target.value)} rows={compose === 'reminder' ? 7 : 3}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-cyan-600" placeholder="Ej.: Empezamos hoy, estimamos terminar mañana." />
              </label>
            )}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={send} disabled={busy || !recipients.length || (compose !== 'notice' && !note.trim())} className={primary}>
              <Send className="h-4 w-4" aria-hidden="true" /> {busy ? 'Enviando…' : `Enviar a ${people}`}
            </button>
            <button type="button" onClick={() => setCompose(null)} disabled={busy} className={quiet}>Cancelar</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {!item.notified_at
            ? <button type="button" onClick={() => open('notice')} className={quiet}><Mail className="h-4 w-4" aria-hidden="true" /> Avisar al cliente</button>
            : <>
                <button type="button" onClick={() => open('update')} className={quiet}><Mail className="h-4 w-4" aria-hidden="true" /> Mandar novedad</button>
                <button type="button" onClick={() => open('notice')} className="px-1 text-[13px] text-slate-500 hover:text-slate-900 hover:underline">Reenviar el aviso</button>
              </>}
          {due != null && <button type="button" onClick={openReminder} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-3.5 py-2 text-sm font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50">{busy ? 'Armando…' : `Recordar: pasaron ${due} días`}</button>}
        </div>
      )}
      {result && <p role="status" className={`text-sm ${result.ok ? 'text-emerald-700' : 'text-red-700'}`}>{result.text}</p>}
    </div>
  );
}
