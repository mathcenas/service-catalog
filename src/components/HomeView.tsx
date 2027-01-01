import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import { supabase, type Client, type Service, type ServiceHeartbeat } from '../lib/supabase';
import {
  agoEs, backupWeek, buildAttention, buildRows, clientSummaries, failedWithoutTicket, latestByServiceSource, servicesToBackfill,
  type AttentionItem, type BackupLite, type OpenTicket, type SummaryStatus,
} from '../lib/telemetryRows';
import { AttentionPanel, BackupWeekPanel } from './telemetry/TelemetrySide';
import { AlertTicketsPanel } from './AlertTicketsPanel';
import { PortalHealthPanel } from './PortalHealthPanel';

// Inicio: solo lo que hace falta para saber si hay que hacer algo. Lo demás está en su pestaña
// (ingresos en Payments; AnyDesk, IP y proveedores en Infrastructure; el detalle en Telemetry).

type WorkItem = { id: string; title: string; client_id: string | null; status: string; scheduled_date: string | null };
type Data = { heartbeats: ServiceHeartbeat[]; tickets: OpenTicket[]; backups: BackupLite[]; work: WorkItem[]; at: number };
type Props = {
  services: Service[]; clients: Client[]; showTickets?: boolean;
  onOpenService: (serviceId: string, view: 'cards' | 'backups') => void;
  onOpenClient: (clientId: string) => void;
  onOpenWork: (roadmapId: string) => void;
  onNavigate: (tab: 'telemetry' | 'roadmap' | 'services') => void;
};

const DOT: Record<SummaryStatus, string> = { bad: 'bg-red-600', warn: 'bg-amber-500', ok: 'bg-emerald-500', none: 'bg-slate-300' };
const HB_COLS = 'id, service_id, source, status, received_at';
const dayMonth = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('es-UY', { day: 'numeric', month: 'short' }).replace('.', '');

export function HomeView({ services, clients, showTickets = false, onOpenService, onOpenClient, onOpenWork, onNavigate }: Props) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [ticketsOpen, setTicketsOpen] = useState(showTickets);

  const load = useCallback(async () => {
    if (!services.length) return;
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const backupPage = (from: number) => supabase.from('service_backups')
      .select('service_id, job_name, status, backed_up_at, expected_interval_hours')
      .gte('backed_up_at', weekAgo).order('backed_up_at', { ascending: false }).range(from, from + 999);
    const [hb, tk, b1, b2, rm] = await Promise.all([
      supabase.from('service_heartbeats').select(HB_COLS).order('received_at', { ascending: false }).limit(1000),
      supabase.from('alert_tickets').select('id, alert_key, kind, title, detail, client_id, service_id, opened_at').eq('status', 'open'),
      backupPage(0), backupPage(1000),
      supabase.from('roadmap_items').select('id, title, client_id, status, scheduled_date').in('status', ['In Progress', 'Planned']),
    ]);
    // Si no se pudo leer, decirlo: un "todo en orden" sin datos sería mentira
    if (hb.error || tk.error || b1.error) { setFailed(true); return; }
    const heartbeats = (hb.data ?? []) as unknown as ServiceHeartbeat[];
    const extra = await Promise.all(servicesToBackfill(services, heartbeats).map(id =>
      supabase.from('service_heartbeats').select(HB_COLS).eq('service_id', id).order('received_at', { ascending: false }).limit(20)));
    setFailed(false);
    setData({
      heartbeats: [...heartbeats, ...extra.flatMap(r => (r.data ?? []) as unknown as ServiceHeartbeat[])],
      tickets: (tk.data ?? []) as OpenTicket[],
      backups: [...(b1.data ?? []), ...(b2.data ?? [])] as BackupLite[],
      work: (rm.data ?? []) as WorkItem[],
      at: Date.now(),
    });
  }, [services]);
  // services se renueva cada 5 minutos (Dashboard.fetchData), y con eso se vuelve a cargar esto
  useEffect(() => { load(); }, [load]);

  const view = useMemo(() => {
    if (!data) return null;
    const rows = buildRows(services, clients, latestByServiceSource(data.heartbeats), data.at);
    const activeIds = new Set(services.filter(s => s.status === 'Active').map(s => s.id));
    const items = [
      ...buildAttention(data.tickets, rows),
      ...failedWithoutTicket(data.backups.filter(b => activeIds.has(b.service_id)), data.tickets, services, data.at),
      ...services.filter(s => s.status === 'Active' && (s.operational_status === 'Down' || s.operational_status === 'Degraded') && !data.tickets.some(t => t.kind === 'ops' && t.service_id === s.id))
        .map((s): AttentionItem => ({ id: `ops-${s.id}`, title: s.operational_status === 'Down' ? 'Servicio caído' : 'Servicio degradado', about: s.business_name || s.name, detail: '', clientId: s.client_id, serviceId: s.id, target: 'cards', since: s.updated_at ?? new Date(data.at).toISOString() })),
    ].sort((a, b) => b.since.localeCompare(a.since));
    return { rows, items, summaries: clientSummaries(clients, rows, items), week: backupWeek(data.backups.filter(b => activeIds.has(b.service_id)), data.at) };
  }, [data, services, clients]);

  // Renovaciones a 30 días (las mensuales se repiten siempre: no avisan nada) y trabajos con fecha o en curso
  const upcoming = useMemo(() => {
    const today = new Date().toLocaleDateString('en-CA');
    const limit = new Date(Date.now() + 30 * 86_400_000).toLocaleDateString('en-CA');
    const name = (id: string | null) => clients.find(c => c.id === id)?.company_name ?? '';
    const renewals = services
      .filter(s => s.status === 'Active' && s.billing_cycle !== 'Monthly' && s.next_renewal_date && s.next_renewal_date >= today && s.next_renewal_date <= limit)
      .map(s => ({ id: s.id, title: `Renovar ${s.business_name || s.name}`, client: name(s.client_id), date: s.next_renewal_date as string, tab: 'services' as const }));
    const work = (data?.work ?? [])
      .filter(w => w.status === 'In Progress' || (w.scheduled_date && w.scheduled_date >= today && w.scheduled_date <= limit))
      .map(w => ({ id: w.id, title: w.title, client: name(w.client_id), date: w.scheduled_date && w.scheduled_date >= today ? w.scheduled_date : '', tab: 'roadmap' as const }));
    return [...renewals, ...work].sort((a, b) => (a.date || '9').localeCompare(b.date || '9') || a.title.localeCompare(b.title, 'es'));
  }, [services, clients, data]);

  if (!view) {
    return failed
      ? <p className="rounded-2xl border border-red-200 bg-white px-5 py-4 text-sm text-red-700">No se pudo cargar el estado. <button onClick={load} className="font-semibold underline">Reintentar</button></p>
      : <p className="py-16 text-center text-sm text-slate-500">Cargando…</p>;
  }

  const { rows, items, summaries, week } = view;
  const informing = rows.filter(r => r.status !== 'silent' && r.status !== 'no-data').length;
  const clientsWithItems = new Set(items.map(i => i.clientId)).size;
  const clientName = (id: string | null) => clients.find(c => c.id === id)?.company_name ?? '';

  return (
    <div className="space-y-5">
      <header>
        <p className="text-sm text-slate-500">{new Date().toLocaleDateString('es-UY', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        <h2 className="mt-0.5 flex items-center gap-2 text-2xl font-semibold tracking-tight text-slate-900">
          {items.length === 0 ? <><CheckCircle2 className="h-6 w-6 text-emerald-600" aria-hidden="true" /> Todo en orden</>
            : `${items.length} ${items.length === 1 ? 'cosa' : 'cosas'} para atender en ${clientsWithItems} ${clientsWithItems === 1 ? 'cliente' : 'clientes'}`}
        </h2>
        <p className="mt-1 text-sm text-slate-600">{informing} de {rows.length} equipos informando. Actualizado hace {agoEs(new Date(data!.at).toISOString()).replace('recién', 'instantes')}.</p>
        {failed && <p role="alert" className="mt-1 text-sm text-red-700">No se pudo actualizar: esto es lo último que se cargó.</p>}
      </header>

      <PortalHealthPanel clients={clients} onlyIfBroken />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-5">
          {items.length > 0 && <AttentionPanel items={items} clientName={clientName} onPick={i => { if (i.serviceId) onOpenService(i.serviceId, i.target); }} />}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <h3 className="border-b border-slate-100 px-5 py-3.5 text-base font-semibold text-slate-900">Clientes</h3>
            <ul className="grid gap-px bg-slate-100 sm:grid-cols-2">
              {summaries.map(c => (
                <li key={c.id} className="bg-white">
                  <button type="button" onClick={() => onOpenClient(c.id)} className="flex h-full w-full items-center gap-3 px-5 py-3 text-left hover:bg-slate-50">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[c.status]}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900">{c.name}</span>
                      <span className="block text-[13px] text-slate-500">{c.text}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />
                  </button>
                </li>
              ))}
              {summaries.length % 2 === 1 && <li className="hidden bg-white sm:block" aria-hidden="true" />}
            </ul>
          </section>
        </div>
        <div className="space-y-5">
          <BackupWeekPanel days={week} onOpen={() => onNavigate('telemetry')} />
          {upcoming.length > 0 && (
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
              <h3 className="border-b border-slate-100 px-5 py-3.5 text-base font-semibold text-slate-900">En curso y próximo</h3>
              <ul className="divide-y divide-slate-100">
                {upcoming.slice(0, 5).map(u => (
                  <li key={u.id}>
                    <button type="button" onClick={() => (u.tab === 'roadmap' ? onOpenWork(u.id) : onNavigate(u.tab))} className="block w-full px-5 py-2.5 text-left hover:bg-slate-50">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="line-clamp-2 text-sm text-slate-900">{u.title}</span>
                        {u.date && <span className="shrink-0 text-[13px] text-slate-500">{dayMonth(u.date)}</span>}
                      </span>
                      {u.client && <span className="block truncate text-[13px] text-slate-500">{u.client}</span>}
                    </button>
                  </li>
                ))}
              </ul>
              {upcoming.length > 5 && (
                <button type="button" onClick={() => onNavigate('roadmap')} className="w-full border-t border-slate-100 px-5 py-2.5 text-left text-[13px] font-semibold text-cyan-700 hover:bg-slate-50">Ver los {upcoming.length}</button>
              )}
            </section>
          )}
        </div>
      </div>

      <div>
        <button type="button" onClick={() => setTicketsOpen(o => !o)} aria-expanded={ticketsOpen} className="flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900">
          <ChevronRight className={`h-4 w-4 text-slate-400 transition-transform ${ticketsOpen ? 'rotate-90' : ''}`} aria-hidden="true" /> Tickets automáticos y prueba del portal
        </button>
        {ticketsOpen && <div className="mt-3 space-y-4"><AlertTicketsPanel clients={clients} /><PortalHealthPanel clients={clients} /></div>}
      </div>
    </div>
  );
}
