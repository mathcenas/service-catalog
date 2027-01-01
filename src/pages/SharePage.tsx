import { useCallback, useEffect, useMemo, useState } from 'react';
import { Shield } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createShareClient } from '../lib/supabase';
import {
  shareSelect, type ShareUserSettings, type ShareClient, type ShareService, type ShareServiceType, type ShareProject,
  type ShareRoadmapItem, type ShareRoadmapItemUpdate, type ShareClientLicense, type ShareSupportHour,
  type ShareServiceHeartbeat, type ShareClientApp, type ShareServiceIncident,
} from '../lib/shareColumns';
import { monthKey, type PortalBackup, type PortalUptimeEvent } from '../lib/shareSummary';
import { SnippetsPanel, type Snippet } from '../components/share/SnippetsPanel';
import { ReferencesSection } from '../components/share/ReferencesSection';
import { PortalHome } from '../components/share/PortalHome';
import { PortalServices } from '../components/share/PortalServices';
import { PortalWork } from '../components/share/PortalWork';
import { PortalHours } from '../components/share/PortalHours';
import { PortalLicenses } from '../components/share/PortalLicenses';
import { PortalSupport } from '../components/share/PortalSupport';
import { ShareClientContext } from '../components/share/shareClient';

type Section = 'home' | 'services' | 'work' | 'hours' | 'licenses' | 'support' | 'referencias';

/** Lo que cambia solo: se vuelve a pedir cada 5 minutos */
type Live = { heartbeats: ShareServiceHeartbeat[]; backups: PortalBackup[]; net: ShareServiceHeartbeat[] };
type Data = {
  client: ShareClient; services: ShareService[]; projects: ShareProject[]; types: ShareServiceType[];
  roadmap: ShareRoadmapItem[]; updates: ShareRoadmapItemUpdate[]; licenses: ShareClientLicense[]; hours: ShareSupportHour[];
  speed: ShareServiceHeartbeat[]; cpuWatch: ShareServiceHeartbeat[]; apps: ShareClientApp[]; incidents: ShareServiceIncident[];
  uptimeEvents: PortalUptimeEvent[]; settings: ShareUserSettings | null;
};

const since = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

/**
 * Último informe de cada servicio y origen en 7 días. Primero una lista sin contenido y después solo esas filas:
 * el contenido de toda la semana pesa varios MB y además el tope de 1000 filas dejaba afuera a los equipos callados.
 */
async function latestHeartbeats(db: SupabaseClient, ids: string[]): Promise<ShareServiceHeartbeat[]> {
  const week = since(7 * 24);
  const [index, ...smb] = await Promise.all([
    db.from('service_heartbeats').select('id,service_id,source').in('service_id', ids)
      .in('source', ['system-health', 'backup-folder', 'db-check']).gte('received_at', week).order('received_at', { ascending: false }).limit(1000),
    // smb-check informa cada 5 minutos: llenaría la lista él solo
    ...ids.map(id => db.from('service_heartbeats').select('id').eq('service_id', id).eq('source', 'smb-check').gte('received_at', week).order('received_at', { ascending: false }).limit(1)),
  ]);
  const last = new Map<string, string>();
  for (const h of index.data ?? []) if (!last.has(`${h.service_id}|${h.source}`)) last.set(`${h.service_id}|${h.source}`, h.id);
  const wanted = [...last.values(), ...smb.flatMap(r => (r.data ?? []).map(h => h.id))];
  if (!wanted.length) return [];
  const { data } = await db.from('service_heartbeats').select(shareSelect('service_heartbeats')).in('id', wanted).order('received_at', { ascending: false });
  return (data ?? []) as unknown as ShareServiceHeartbeat[];
}

async function loadLive(db: SupabaseClient, ids: string[]): Promise<Live> {
  if (!ids.length) return { heartbeats: [], backups: [], net: [] };
  const [heartbeats, backups, net] = await Promise.all([
    latestHeartbeats(db, ids),
    db.from('service_backups').select('id,service_id,job_name,status,size_bytes,duration_seconds,backed_up_at,expected_interval_hours')
      .in('service_id', ids).order('backed_up_at', { ascending: false }).limit(600),
    db.from('service_heartbeats').select(shareSelect('service_heartbeats')).in('service_id', ids).eq('source', 'mk-network')
      .gte('received_at', since(7 * 24)).order('received_at', { ascending: false }).limit(30),
  ]);
  return { heartbeats, backups: (backups.data ?? []) as PortalBackup[], net: (net.data ?? []) as unknown as ShareServiceHeartbeat[] };
}

async function loadData(db: SupabaseClient, token: string): Promise<{ data: Data; live: Live } | null> {
  const { data: rows, error } = await db.rpc('resolve_share_token', { p_token: token });
  const t = rows?.[0];
  if (error || !t) return null;

  let servicesQuery = db.from('services').select(shareSelect('services')).eq('client_id', t.client_id).order('created_at');
  if (t.service_ids?.length) servicesQuery = servicesQuery.in('id', t.service_ids);
  const [client, services, projects, types, roadmap, settings, licenses, hours, apps, incidents] = await Promise.all([
    db.from('clients').select(shareSelect('clients')).eq('id', t.client_id).maybeSingle(),
    servicesQuery,
    db.from('projects').select(shareSelect('projects')).eq('client_id', t.client_id).order('created_at'),
    db.from('service_types').select(shareSelect('service_types')),
    db.from('roadmap_items').select(shareSelect('roadmap_items')).eq('user_id', t.user_id).eq('is_public', true)
      .or(`client_id.eq.${t.client_id},client_id.is.null`).order('sort_order').order('created_at'),
    db.from('user_settings').select('company_name,logo_url').eq('user_id', t.user_id).maybeSingle(),
    db.from('client_licenses').select(shareSelect('client_licenses')).eq('client_id', t.client_id).order('expiration_date', { ascending: true, nullsFirst: false }),
    // Los últimos 12 meses, no el año calendario: el 1 de enero no desaparece diciembre
    db.from('support_hours').select(shareSelect('support_hours')).eq('client_id', t.client_id)
      .gte('work_date', `${monthKey(Date.now() - 335 * 86_400_000)}-01`).order('work_date', { ascending: false }),
    db.from('client_apps').select(shareSelect('client_apps')).eq('client_id', t.client_id).order('sort_order'),
    db.from('service_incidents').select(shareSelect('service_incidents')).eq('client_id', t.client_id)
      .gte('started_at', since(90 * 24)).order('started_at', { ascending: false }),
  ]);
  if (!client.data) return null;

  const svc = (services.data ?? []) as unknown as ShareService[];
  const items = (roadmap.data ?? []) as unknown as ShareRoadmapItem[];
  const ids = svc.map(s => s.id);
  const none = Promise.resolve({ data: [] as unknown[] });
  const [updates, speed, cpuWatch, uptimeEvents, live] = await Promise.all([
    items.length ? db.from('roadmap_item_updates').select(shareSelect('roadmap_item_updates')).in('roadmap_item_id', items.map(i => i.id)).order('created_at') : none,
    ids.length ? db.from('service_heartbeats').select(shareSelect('service_heartbeats')).in('service_id', ids).eq('source', 'speedtest').gte('received_at', since(48)).order('received_at') : none,
    ids.length ? db.from('service_heartbeats').select(shareSelect('service_heartbeats')).in('service_id', ids).eq('source', 'cpu-watch').gte('received_at', since(21 * 24)).order('received_at') : none,
    ids.length ? db.from('uptime_events').select('id,service_id,monitor_name,event_type,message,duration_seconds,occurred_at').in('service_id', ids).gte('occurred_at', since(30 * 24)).order('occurred_at', { ascending: false }) : none,
    loadLive(db, ids),
  ]);
  return {
    live,
    data: {
      client: client.data as unknown as ShareClient, services: svc, roadmap: items,
      projects: (projects.data ?? []) as unknown as ShareProject[], types: (types.data ?? []) as unknown as ShareServiceType[],
      licenses: (licenses.data ?? []) as unknown as ShareClientLicense[], hours: (hours.data ?? []) as unknown as ShareSupportHour[],
      apps: (apps.data ?? []) as unknown as ShareClientApp[], incidents: (incidents.data ?? []) as unknown as ShareServiceIncident[],
      updates: (updates.data ?? []) as unknown as ShareRoadmapItemUpdate[], speed: (speed.data ?? []) as unknown as ShareServiceHeartbeat[],
      cpuWatch: (cpuWatch.data ?? []) as unknown as ShareServiceHeartbeat[], uptimeEvents: (uptimeEvents.data ?? []) as unknown as PortalUptimeEvent[],
      settings: settings.data,
    },
  };
}

export function SharePage({ token }: { token: string }) {
  // Cliente propio del portal: manda el token en `x-share-token`, que las políticas RLS de anon exigen
  // (sin él, o con el token de otro cliente, las tablas vienen vacías).
  const db = useMemo(() => createShareClient(token), [token]);
  const [data, setData] = useState<Data | null>(null);
  const [live, setLive] = useState<Live>({ heartbeats: [], backups: [], net: [] });
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  // #referencias abre directo esa página (link desde los correos)
  const [section, setSection] = useState<Section>(() => (window.location.hash === '#referencias' ? 'referencias' : 'home'));
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  // Página "Tus equipos" (/filtros/<token>): equipos, licencias y filtros de navegación
  const [devicesToken, setDevicesToken] = useState<string | null>(null);
  // Licencias en uso según el inventario de equipos (solo el número, sin nombres)
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    let active = true;
    loadData(db, token).then(r => {
      if (!active) return;
      if (r) { setData(r.data); setLive(r.live); }
      setState(r ? 'ready' : 'missing');
    }).catch(() => { if (active) setState('missing'); });
    db.rpc('snippets_for_share', { p_token: token }).then(({ data: d }) => { if (active) setSnippets((d ?? []) as Snippet[]); });
    db.rpc('client_page_token_for_share', { p_token: token }).then(({ data: d }) => { if (active) setDevicesToken(typeof d === 'string' ? d : null); });
    db.rpc('license_usage_for_share', { p_token: token }).then(({ data: d }) => {
      if (active) setUsage(Object.fromEntries(((d ?? []) as { license_id: string; in_use: number }[]).map(u => [u.license_id, u.in_use])));
    });
    return () => { active = false; };
  }, [db, token]);

  const services = data?.services;
  useEffect(() => {
    if (!services?.length) return;
    const ids = services.map(s => s.id);
    const timer = setInterval(() => {
      // Sin conexión un rato: queda lo último que se vio, no una página vacía
      loadLive(db, ids).then(l => { if (l.heartbeats.length || l.backups.length) setLive(l); }).catch(() => undefined);
    }, 5 * 60_000);
    return () => clearInterval(timer);
  }, [db, services]);

  const company = data?.client.company_name;
  useEffect(() => {
    document.documentElement.lang = 'es';
    if (company) document.title = `${company} · Portal`;
  }, [company]);

  const go = useCallback((s: Section) => { setSection(s); window.scrollTo({ top: 0 }); }, []);

  if (state !== 'ready' || !data) {
    return (
      <div className={dark ? 'dark' : ''}>
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
          {state === 'loading'
            ? <div role="status" aria-label="Cargando" className="h-10 w-10 animate-spin rounded-full border-2 border-cyan-600 border-t-transparent" />
            : (
              <div className="text-center">
                <h1 className="text-xl font-semibold text-slate-900 dark:text-white">No pudimos abrir el portal</h1>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">El link no es válido o venció.</p>
                <a href="/acceso" className="mt-4 inline-block text-sm font-medium text-cyan-700 hover:underline dark:text-cyan-400">Pedir uno nuevo</a>
              </div>
            )}
        </div>
      </div>
    );
  }

  const { client, settings, roadmap, hours, licenses } = data;
  const activeServices = data.services.filter(s => s.status === 'Active');
  const provider = settings?.company_name || 'Cenas IT Solutions';
  const tabs: [Section, string, boolean][] = [
    ['home', 'Inicio', true],
    ['services', 'Servicios', true],
    ['work', 'Trabajos', roadmap.length > 0],
    ['hours', 'Horas', hours.length > 0 || roadmap.some(r => r.amount_type === 'hours' && !!r.amount)],
    ['licenses', 'Licencias', licenses.length > 0],
  ];

  return (
    <ShareClientContext.Provider value={db}>
      <div className={dark ? 'dark' : ''}>
        <div className="flex min-h-screen flex-col bg-slate-50 dark:bg-slate-950">
          <header className="share-header">
            <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4">
              <div className="flex min-w-0 items-center gap-3">
                {settings?.logo_url
                  ? <img src={settings.logo_url} alt={provider} className="h-7 max-w-[110px] shrink-0 object-contain brightness-0 invert" />
                  : <Shield className="h-5 w-5 shrink-0 text-brand-accent" aria-hidden="true" />}
                <p className="truncate border-l border-white/20 pl-3 font-brand text-base font-semibold text-white">{client.company_name}</p>
              </div>
              <button type="button" onClick={() => go('support')} aria-current={section === 'support' ? 'page' : undefined}
                className="shrink-0 rounded-xl bg-brand-accent px-4 py-2 text-sm font-semibold text-[#0B192C] hover:opacity-90">Pedir soporte</button>
            </div>
          </header>

          <nav className="share-nav sticky top-0 z-10" aria-label="Secciones">
            <div className="mx-auto flex max-w-3xl overflow-x-auto px-2 sm:px-4">
              {tabs.filter(([, , show]) => show).map(([id, label]) => (
                <button key={id} type="button" onClick={() => go(id)} aria-current={section === id ? 'page' : undefined}
                  className={`whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium ${section === id ? 'border-brand-accent text-white' : 'border-transparent text-white/70 hover:text-white'}`}>{label}</button>
              ))}
              {devicesToken && <a href={`/filtros/${devicesToken}`} className="whitespace-nowrap px-3 py-3 text-sm font-medium text-white/70 hover:text-white">Tus equipos ↗</a>}
            </div>
          </nav>

          <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
            <SnippetsPanel snippets={snippets} />
            {section === 'home' && (
              <PortalHome services={activeServices} roadmap={roadmap} updates={data.updates} backups={live.backups} uptimeEvents={data.uptimeEvents}
                hours={hours} heartbeats={live.heartbeats} cpuWatch={data.cpuWatch} licenses={licenses} incidents={data.incidents}
                statusPageUrl={client.uptime_status_url || null} onOpen={go} />
            )}
            {section === 'services' && (
              <PortalServices services={data.services} typeName={id => data.types.find(t => t.id === id)?.name ?? ''}
                projectName={id => (id ? data.projects.find(p => p.id === id)?.name ?? null : null)}
                speed={data.speed} health={live.heartbeats} net={live.net} apps={data.apps} riskFlags={client.risk_flags ?? []} spofFree={client.spof_free} />
            )}
            {section === 'work' && <PortalWork items={roadmap} updates={data.updates} incidents={data.incidents} />}
            {section === 'hours' && <PortalHours hours={hours} roadmap={roadmap} services={data.services} />}
            {section === 'licenses' && <PortalLicenses licenses={licenses} services={data.services} usage={usage} />}
            {section === 'support' && <PortalSupport token={token} services={activeServices} />}
            {section === 'referencias' && <ReferencesSection companyName={settings?.company_name ?? undefined} />}
          </main>

          <footer className="border-t border-slate-200 py-6 dark:border-slate-800">
            <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 text-xs text-slate-500 dark:text-slate-400">
              <p>{provider} · gestión alineada a ISO/IEC 20000</p>
              <p className="flex gap-4">
                <button type="button" onClick={() => go('referencias')} className="hover:underline">Qué significa cada estado</button>
                <a href="/acceso" className="hover:underline">¿Perdiste tu link?</a>
              </p>
            </div>
          </footer>
        </div>
      </div>
    </ShareClientContext.Provider>
  );
}
