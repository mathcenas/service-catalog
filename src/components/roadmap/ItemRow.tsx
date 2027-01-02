import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ChevronRight, CreditCard, Database, Eye, Lightbulb, MapPin, ShieldCheck, Trash2, Wrench, type LucideIcon } from 'lucide-react';
import type { Client, RoadmapCategory, RoadmapItem, RoadmapStatus, Service } from '../../lib/supabase';
import { reminderDue } from '../../lib/reminderDraft';
import { isOverdue, KIND_LABEL, KINDS, mailSummary, shortDate, STATUS_LABEL, type RecipientOption, type RecipientTracking } from '../../lib/roadmapView';
import { MailPanel, type SendMail } from './MailPanel';

const ICON: Record<RoadmapCategory, LucideIcon> = { idea: Lightbulb, payment: CreditCard, backup: Database, visit: MapPin, problem: AlertCircle, change_request: Wrench, audit: ShieldCheck };
export const field = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-cyan-600';
export const label = 'block text-[13px] text-slate-500';
/** null borra el dato guardado (con undefined la base lo dejaba como estaba). */
export type ItemPatch = { [K in keyof RoadmapItem]?: RoadmapItem[K] | null };

export function ItemRow(props: {
  item: RoadmapItem; clients: Client[]; services: Service[]; open: boolean; onOpen: () => void;
  options: RecipientOption[]; recipients: string[]; tracking: RecipientTracking[];
  onUpdate: (id: string, patch: ItemPatch) => void; onDelete: (item: RoadmapItem) => void; onSend: SendMail;
  onFinish: (item: RoadmapItem, notify: boolean) => Promise<string | null>;
}) {
  const { item, clients, services, open, tracking } = props;
  const Icon = ICON[item.category] ?? Lightbulb;
  const client = clients.find(c => c.id === item.client_id);
  const service = services.find(s => s.id === item.service_id);
  const mail = mailSummary(item, tracking);
  const overdue = isOverdue(item);
  const done = item.status === 'Released';
  const remind = reminderDue(item) != null;
  return (
    <div id={`roadmap-${item.id}`} className="border-b border-slate-100 last:border-b-0">
      <button type="button" onClick={props.onOpen} aria-expanded={open}
        className={`flex w-full items-start gap-3 px-5 py-3 text-left hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-600 ${open ? 'bg-slate-50' : ''}`}>
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${item.category === 'problem' && !done ? 'text-red-600' : 'text-slate-400'}`} aria-hidden="true" />
        <span className="min-w-0 flex-1 sm:flex sm:items-start sm:gap-4">
          <span className="block min-w-0 flex-1">
            <span className={`block text-sm font-medium ${done ? 'text-slate-600' : 'text-slate-900'}`}>{item.title}</span>
            <span className="block text-[13px] text-slate-500">{[KIND_LABEL[item.category], client?.company_name ?? 'Sin cliente', service && (service.business_name || service.name)].filter(Boolean).join(' · ')}</span>
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-500 sm:mt-0 sm:w-72 sm:justify-end sm:text-right">
            {item.status === 'Next Release' && <span className="rounded-md bg-cyan-50 px-2 text-cyan-800">Por cerrar</span>}
            {!done && remind && <span className="rounded-md bg-amber-50 px-2 text-amber-800">Conviene recordar</span>}
            {item.scheduled_date && <span className={overdue ? 'font-medium text-amber-700' : ''} title={overdue ? 'La fecha ya pasó' : 'Fecha prevista'}>{overdue ? `Era para el ${shortDate(item.scheduled_date)}` : shortDate(item.scheduled_date)}</span>}
            {!done && mail && <span>{mail}</span>}
            {item.is_public && <Eye className="h-4 w-4 text-slate-400" aria-label="Visible en el portal del cliente" />}
          </span>
        </span>
        <ChevronRight className={`mt-0.5 h-4 w-4 shrink-0 text-slate-300 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
      </button>
      {open && <Detail {...props} client={client} />}
    </div>
  );
}

function Detail({ item, clients, services, client, options, recipients, tracking, onUpdate, onDelete, onSend, onFinish }: Parameters<typeof ItemRow>[0] & { client?: Client }) {
  const [finishing, setFinishing] = useState(false);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const done = item.status === 'Released';
  const clientServices = services.filter(s => !item.client_id || s.client_id === item.client_id);
  const canMail = !!item.client_id && recipients.length > 0;

  const askFinish = () => { setNotify(canMail && !!item.notified_at); setError(''); setFinishing(true); };
  const finish = async () => {
    setBusy(true);
    const err = await onFinish(item, notify && canMail);
    setBusy(false);
    if (err) setError(err); else setFinishing(false);
  };
  const setStatus = (s: RoadmapStatus) => { if (s === 'Released' && !done) askFinish(); else onUpdate(item.id, { status: s }); };

  return (
    <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-4">
      <div className="grid gap-x-8 gap-y-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-3">
          <AutoText label="Título" value={item.title} onSave={v => { if (v.trim()) onUpdate(item.id, { title: v.trim() }); }} />
          <AutoText label="Descripción" multiline value={item.description ?? ''} onSave={v => onUpdate(item.id, { description: v || null })} />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <label className={label}>Estado
              <select value={item.status} onChange={e => setStatus(e.target.value as RoadmapStatus)} className={`mt-1 ${field}`}>
                {(Object.keys(STATUS_LABEL) as RoadmapStatus[]).map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select></label>
            <label className={label}>Tipo
              <select value={item.category} onChange={e => onUpdate(item.id, { category: e.target.value as RoadmapCategory })} className={`mt-1 ${field}`}>
                {KINDS.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select></label>
            <label className={label}>Fecha
              <input type="date" value={item.scheduled_date ?? ''} onChange={e => onUpdate(item.id, { scheduled_date: e.target.value || null })} className={`mt-1 ${field}`} /></label>
            <label className={label}>Cliente
              <select value={item.client_id ?? ''} onChange={e => onUpdate(item.id, { client_id: e.target.value || null, service_id: null, notify_emails: null })} className={`mt-1 ${field}`}>
                <option value="">Ninguno</option>
                {clients.filter(c => c.status === 'Active' || c.id === item.client_id).map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
              </select></label>
            <label className={label}>Servicio
              <select value={item.service_id ?? ''} onChange={e => onUpdate(item.id, { service_id: e.target.value || null })} className={`mt-1 ${field}`}>
                <option value="">Ninguno</option>
                {clientServices.map(s => <option key={s.id} value={s.id}>{s.business_name || s.name}</option>)}
              </select></label>
            <div className={label}>Monto
              <div className="mt-1 flex gap-1">
                <AutoNumber value={item.amount} onSave={v => onUpdate(item.id, { amount: v, amount_type: v == null ? null : item.amount_type ?? 'hours' })} />
                <select aria-label="Unidad del monto" value={item.amount_type ?? 'hours'} onChange={e => onUpdate(item.id, { amount_type: e.target.value as 'money' | 'hours' })} className={`${field} !w-16 !px-2`}>
                  <option value="hours">h</option><option value="money">$</option>
                </select>
              </div>
            </div>
          </div>
          <div className="space-y-1.5 text-sm text-slate-700">
            <label className="flex items-start gap-2"><input type="checkbox" checked={item.is_public} onChange={e => onUpdate(item.id, { is_public: e.target.checked })} className="mt-1 accent-cyan-700" />
              <span>Visible en el portal del cliente{item.is_public && !item.client_id && <span className="block text-[13px] text-red-700">No tiene cliente: lo están viendo todos.</span>}</span></label>
            {item.service_id && <label className="flex items-start gap-2"><input type="checkbox" checked={item.publish_to_changelog} onChange={e => onUpdate(item.id, { publish_to_changelog: e.target.checked })} className="mt-1 accent-cyan-700" /> Al terminar, anotarlo en los cambios del servicio</label>}
          </div>
          {item.requested_by && <p className="text-[13px] text-slate-500">Lo pidió {item.requested_by}</p>}
        </div>

        <section aria-label="Correo al cliente">
          <h4 className="mb-2 text-sm font-semibold text-slate-900">Correo al cliente</h4>
          <MailPanel item={item} services={services} options={options} recipients={recipients} tracking={tracking}
            onRecipients={list => onUpdate(item.id, { notify_emails: list.length ? list : null })} onSend={onSend} />
        </section>
      </div>

      <div className="mt-5 border-t border-slate-200 pt-4">
        {finishing ? (
          <div className="space-y-3">
            <p className="text-sm font-medium text-slate-900">Marcar como hecho</p>
            {canMail
              ? <label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} className="mt-1 accent-cyan-700" />
                  <span className="min-w-0 break-words">Avisar a {client?.company_name} que está listo<span className="block text-[13px] text-slate-500">{recipients.join(', ')}</span></span></label>
              : <p className="text-sm text-slate-600">No se manda ningún correo.</p>}
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={finish} disabled={busy} className="rounded-lg bg-emerald-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50">{busy ? 'Guardando…' : notify && canMail ? 'Terminar y avisar' : 'Terminar sin avisar'}</button>
              <button type="button" onClick={() => setFinishing(false)} disabled={busy} className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-700 hover:border-slate-300">Cancelar</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {item.status === 'Planned' && <button type="button" onClick={() => onUpdate(item.id, { status: 'In Progress' })} className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-700 hover:border-slate-300">Empezar</button>}
            {done
              ? <button type="button" onClick={() => onUpdate(item.id, { status: 'In Progress' })} className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-700 hover:border-slate-300">Reabrir</button>
              : <button type="button" onClick={askFinish} className="rounded-lg border border-emerald-200 bg-white px-3.5 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-50">Marcar como hecho</button>}
            <button type="button" onClick={() => onDelete(item)} className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-2 text-sm text-slate-500 hover:text-red-700"><Trash2 className="h-4 w-4" aria-hidden="true" /> Borrar</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Guarda solo, un momento después de dejar de escribir y al salir del campo. */
function AutoText({ label: text, value, multiline, onSave }: { label: string; value: string; multiline?: boolean; onSave: (v: string) => void }) {
  const [local, setLocal] = useState(value);
  const [saved, setSaved] = useState(false);
  const dirty = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const save = useRef(onSave);
  save.current = onSave;
  useEffect(() => { if (dirty.current === null) setLocal(value); }, [value]);
  const flush = () => {
    clearTimeout(timer.current);
    if (dirty.current === null) return;
    save.current(dirty.current);
    dirty.current = null;
    setSaved(true);
  };
  // Si se cierra la fila antes de que se guarde, no se pierde lo escrito
  useEffect(() => () => { clearTimeout(timer.current); if (dirty.current !== null) save.current(dirty.current); }, []);
  const change = (v: string) => { setLocal(v); setSaved(false); dirty.current = v; clearTimeout(timer.current); timer.current = setTimeout(flush, 800); };
  return (
    <label className={label}><span className="flex justify-between">{text}{saved && <span className="text-emerald-700">Guardado</span>}</span>
      {multiline
        ? <textarea value={local} onChange={e => change(e.target.value)} onBlur={flush} rows={Math.min(16, Math.max(3, local.split('\n').length + 1))} className={`mt-1 resize-y leading-relaxed ${field}`} />
        : <input value={local} onChange={e => change(e.target.value)} onBlur={flush} className={`mt-1 font-medium ${field}`} />}
    </label>
  );
}

function AutoNumber({ value, onSave }: { value?: number | null; onSave: (v: number | null) => void }) {
  const [local, setLocal] = useState(value == null ? '' : String(value));
  const flush = () => { const n = local.trim() === '' ? null : Number(local.replace(',', '.')); if (n === null || Number.isFinite(n)) { if (n !== (value ?? null)) onSave(n); } else setLocal(value == null ? '' : String(value)); };
  return <input aria-label="Monto" inputMode="decimal" value={local} onChange={e => setLocal(e.target.value)} onBlur={flush} className={field} />;
}
