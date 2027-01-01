import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Plus, Search, X } from 'lucide-react';
import { supabase, type Client, type RoadmapCategory, type RoadmapItem, type Service } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import {
  ARCHIVE_AFTER_DAYS, buildTracking, groupItems, isTicketKind, KIND_LABEL, KINDS, recipientOptionsFor, recipientsFor, todayIso,
  type ContactRow, type EmailClickRow, type EmailOpenRow, type RecipientTracking,
} from '../lib/roadmapView';
import { ClientPicker } from './telemetry/ClientPicker';
import { ItemRow, type ItemPatch } from './roadmap/ItemRow';
import type { MailKind } from './roadmap/MailPanel';
import { NewItem, type NewItemData } from './roadmap/NewItem';

type Props = { clients: Client[]; services: Service[]; focus?: { id: string; nonce: number } };

const SUBJECT: Partial<Record<RoadmapCategory, string>> = { problem: 'Incidente', change_request: 'Solicitud de cambio', visit: 'Visita programada', payment: 'Aviso de pago' };

export function RoadmapManager({ clients, services, focus }: Props) {
  const { user } = useAuth();
  const [items, setItems] = useState<RoadmapItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [tracking, setTracking] = useState<Record<string, RecipientTracking[]>>({});
  const [clientId, setClientId] = useState('all');
  const [kind, setKind] = useState<RoadmapCategory | 'all'>('all');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState({ done: false, archived: false });

  const loadTracking = useCallback(async () => {
    const [{ data: opens }, { data: clicks }] = await Promise.all([
      supabase.from('email_opens').select('roadmap_item_id, client_email, created_at, delivered_at, opened_at, resend_email_id').not('roadmap_item_id', 'is', null),
      supabase.from('email_clicks').select('resend_email_id, clicked_at').not('roadmap_item_id', 'is', null),
    ]);
    setTracking(buildTracking((opens as EmailOpenRow[]) || [], (clicks as EmailClickRow[]) || []));
  }, []);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.from('roadmap_items').select('*').order('created_at');
    if (err) setError('No se pudo cargar el roadmap.'); else setItems((data as RoadmapItem[]) || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    loadTracking();
    supabase.from('client_contacts').select('client_id, name, email, role').order('name').then(({ data }) => setContacts((data as ContactRow[]) || []));
  }, [load, loadTracking]);

  // Desde Inicio o el buscador: abre ese ítem
  useEffect(() => {
    if (!focus || loading) return;
    setClientId('all'); setKind('all'); setSearch(''); setShown({ done: true, archived: true }); setOpenId(focus.id);
    setTimeout(() => document.getElementById(`roadmap-${focus.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
  }, [focus, loading]);

  const byClient = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(i => (clientId === 'all' || i.client_id === clientId) &&
      (!q || [i.title, i.description, i.requested_by, clients.find(c => c.id === i.client_id)?.company_name].some(v => (v || '').toLowerCase().includes(q))));
  }, [items, clientId, search, clients]);
  const groups = useMemo(() => groupItems(byClient.filter(i => kind === 'all' || i.category === kind)), [byClient, kind]);
  const openItems = byClient.filter(i => i.status !== 'Released');

  const updateItem = async (id: string, patch: ItemPatch) => {
    const clean = { ...patch, updated_at: new Date().toISOString() };
    const before = items.find(i => i.id === id);
    setItems(prev => prev.map(i => (i.id === id ? { ...i, ...clean } as RoadmapItem : i)));
    const { error: err } = await supabase.from('roadmap_items').update(clean).eq('id', id);
    if (!err) { setError(''); return true; }
    setError('No se pudo guardar el cambio.');
    if (before) setItems(prev => prev.map(i => (i.id === id ? before : i)));
    return false;
  };

  const deleteItem = async (item: RoadmapItem) => {
    if (!confirm(`¿Borrar "${item.title}"? No se puede recuperar.`)) return;
    const { error: err } = await supabase.from('roadmap_items').delete().eq('id', item.id);
    if (err) setError('No se pudo borrar.'); else setItems(prev => prev.filter(i => i.id !== item.id));
  };

  const callFunction = async (name: string, body: unknown): Promise<{ error: string | null; data: Record<string, unknown> }> => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return { error: 'La sesión venció. Volvé a entrar.', data: {} };
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`, {
        method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const out = await res.json().catch(() => ({}));
      return { error: res.ok ? null : String(out.error || `HTTP ${res.status}`), data: out };
    } catch { return { error: 'No hay conexión.', data: {} }; }
  };

  /** Correo de un ítem. El primer destinatario va como principal y el resto en copia. */
  const mail = async (item: RoadmapItem, subject: string, extra: Record<string, unknown>): Promise<string | null> => {
    const client = clients.find(c => c.id === item.client_id);
    const list = client ? recipientsFor(item, client) : [];
    if (!client || !list.length) return 'El cliente no tiene correo cargado.';
    const contact = list.length === 1 ? contacts.find(c => c.client_id === client.id && c.email.toLowerCase() === list[0].toLowerCase()) : undefined;
    const service = services.find(s => s.id === item.service_id);
    const { data: tokens } = await supabase.from('client_share_tokens').select('token').eq('client_id', client.id).limit(1);
    const { error: err } = await callFunction('notify-client', {
      client_email: list[0], cc_emails: list.slice(1).join(',') || undefined,
      client_name: contact?.name || client.contact_name || client.company_name,
      subject, title: item.title, description: item.description || undefined, scheduled_date: item.scheduled_date || undefined,
      service_name: service ? service.business_name || service.name : undefined,
      share_url: tokens?.[0]?.token ? `${window.location.origin}/share/${tokens[0].token}` : undefined,
      sender_name: user?.email, roadmap_item_id: item.id, category: item.category, ...extra,
    });
    return err ? `No se envió: ${err}` : null;
  };

  const sendMail = async (item: RoadmapItem, what: MailKind, note: string): Promise<string | null> => {
    const prefix = what === 'reminder' ? 'Recordatorio' : what === 'update' ? 'Actualización' : SUBJECT[item.category] ?? 'Planificado';
    const err = await mail(item, `${prefix}: ${item.title}`, {
      event_type: 'notify',
      ...(what === 'notice' ? {} : { new_status: item.status, update_note: note || undefined }),
      ...(what === 'reminder' ? { note_label: 'Recordatorio' } : {}),
    });
    if (err) return err;
    const now = new Date().toISOString();
    // La novedad queda en el ticket del portal recién cuando el correo salió
    if (what !== 'notice') await supabase.from('roadmap_item_updates').insert({ roadmap_item_id: item.id, user_id: user!.id, note: note || null, status: item.status });
    await updateItem(item.id, what === 'reminder' ? { notified_at: now, reminded_at: now } : { notified_at: now });
    loadTracking();
    return null;
  };

  const finish = async (item: RoadmapItem, notify: boolean): Promise<string | null> => {
    if (!await updateItem(item.id, { status: 'Released' })) return 'No se pudo marcar como hecho.';
    if (item.publish_to_changelog && item.service_id) {
      await supabase.from('service_changes').insert({ user_id: user!.id, service_id: item.service_id, change_date: todayIso(), summary: item.title, details: item.description || null });
    }
    if (!notify) return null;
    const ticket = isTicketKind(item.category);
    const subject = item.category === 'problem' ? 'Incidente resuelto' : ticket ? 'Cambio completado' : 'Publicado';
    const err = await mail(item, `${subject}: ${item.title}`, { event_type: ticket ? 'closed' : 'released' });
    if (err) { setError(`"${item.title}" quedó hecho, pero el correo no salió. ${err}`); return null; }
    await updateItem(item.id, { notified_at: new Date().toISOString() });
    loadTracking();
    return null;
  };

  const addItem = async (d: NewItemData): Promise<string | null> => {
    const hours = Number(d.amount.replace(',', '.'));
    const amount = d.amount.trim() && Number.isFinite(hours) ? hours : null;
    const title = d.title.trim(), description = d.description.trim();
    const { data, error: err } = await supabase.from('roadmap_items').insert({
      user_id: user!.id, title, description: description || null, status: 'Planned', category: d.category,
      requested_by: d.requested_by.trim() || null, amount, amount_type: amount == null ? null : 'hours',
      scheduled_date: d.scheduled_date || null, client_id: d.client_id || null, service_id: d.service_id || null,
      publish_to_changelog: false, sort_order: 0, is_public: !!d.client_id && d.is_public,
    }).select('id').single();
    if (err) return 'No se pudo guardar.';
    if (d.ttProjectId) {
      // TaskTracker muestra la descripción como nombre de la tarea: el título va en el primer renglón
      const tt = await callFunction('push-roadmap-task', {
        project_id: d.ttProjectId, title, description: [title, description].filter(Boolean).join('\n'), status: 'not_started',
        type: isTicketKind(d.category) ? (d.category === 'problem' ? 'incident' : 'change') : 'request',
        priority: d.category === 'problem' ? 'high' : 'medium', hours: amount ?? undefined, due_date: d.scheduled_date || undefined, client_id: d.client_id || undefined,
      });
      if (tt.error || tt.data.ok !== true) setError('Se agregó acá, pero no se pudo crear la tarea en TaskTracker.');
    }
    setAdding(false);
    await load();
    setOpenId((data as { id: string }).id);
    return null;
  };

  const row = (item: RoadmapItem) => {
    const client = clients.find(c => c.id === item.client_id);
    return (
      <ItemRow key={item.id} item={item} clients={clients} services={services} open={openId === item.id} onOpen={() => setOpenId(o => (o === item.id ? null : item.id))}
        options={recipientOptionsFor(client, contacts)} recipients={client ? recipientsFor(item, client) : []} tracking={tracking[item.id] ?? []}
        onUpdate={updateItem} onDelete={deleteItem} onSend={sendMail} onFinish={finish} />
    );
  };
  const searching = !!search.trim();
  const heading = (text: string, n: number) => <h3 className="flex justify-between border-y border-slate-100 bg-slate-50/70 px-5 py-1.5 text-[13px] font-semibold text-slate-900 first:border-t-0">{text}<span className="font-normal text-slate-500">{n}</span></h3>;
  const folded = (key: 'done' | 'archived', text: string, hint: string) => {
    const list = groups[key];
    const isOpen = shown[key] || searching;
    return list.length > 0 && (
      <section>
        <button type="button" onClick={() => setShown(s => ({ ...s, [key]: !s[key] }))} aria-expanded={isOpen} className="flex w-full items-center gap-1.5 border-t border-slate-100 bg-slate-50/70 px-5 py-2 text-left text-[13px] hover:bg-slate-100">
          <ChevronRight className={`h-4 w-4 text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`} aria-hidden="true" />
          <span className="font-semibold text-slate-900">{text}</span><span className="text-slate-500">{hint}</span><span className="ml-auto text-slate-500">{list.length}</span>
        </button>
        {isOpen && list.map(row)}
      </section>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-60">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar en el roadmap" aria-label="Buscar en el roadmap" className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-cyan-600" />
        </div>
        <ClientPicker clients={clients.filter(c => c.status === 'Active')} value={clientId} onChange={setClientId} />
        <button type="button" onClick={() => setAdding(a => !a)} className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-[#0B192C] px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"><Plus className="h-4 w-4" aria-hidden="true" /> Nuevo</button>
      </div>

      {error && <p role="alert" className="flex items-start justify-between gap-3 rounded-xl border border-red-200 bg-white px-4 py-2.5 text-sm text-red-700">{error}<button type="button" onClick={() => setError('')} aria-label="Cerrar el aviso"><X className="h-4 w-4" /></button></p>}
      {adding && <NewItem clients={clients} services={services} clientId={clientId === 'all' ? '' : clientId} onSave={addItem} onCancel={() => setAdding(false)} />}

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tipo">
        {(['all', ...KINDS] as const).map(k => {
          const n = k === 'all' ? openItems.length : openItems.filter(i => i.category === k).length;
          if (!n && k !== 'all' && k !== kind) return null;
          return <button key={k} type="button" onClick={() => setKind(k)} aria-pressed={kind === k}
            className={`rounded-lg px-3 py-1 text-[13px] ${kind === k ? 'bg-slate-900 font-medium text-white' : 'border border-slate-200 bg-white text-slate-600 hover:text-slate-900'}`}>{k === 'all' ? 'Todo' : KIND_LABEL[k]} {n}</button>;
        })}
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {loading ? <p className="px-5 py-12 text-center text-sm text-slate-500">Cargando…</p> : (
          <>
            {groups.active.length > 0 && <section>{heading('En curso', groups.active.length)}{groups.active.map(row)}</section>}
            {groups.planned.length > 0 && <section>{heading('Planificado', groups.planned.length)}{groups.planned.map(row)}</section>}
            {!groups.active.length && !groups.planned.length && <p className="px-5 py-10 text-center text-sm text-slate-600">{items.length ? 'Nada abierto con este filtro.' : 'Todavía no hay nada cargado.'}</p>}
            {folded('done', 'Hecho', `últimos ${ARCHIVE_AFTER_DAYS} días`)}
            {folded('archived', 'Archivado', `terminado hace más de ${ARCHIVE_AFTER_DAYS} días`)}
          </>
        )}
      </div>
    </div>
  );
}
