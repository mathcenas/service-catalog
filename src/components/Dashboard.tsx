import { useState, useEffect, lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';
import { Users, Server, Plus, LogOut, Upload, FolderOpen, CreditCard, Rocket, FileText, Activity, Database, Settings, Clock, CheckCircle2, Globe, MonitorSmartphone, Mail, Menu, X, Network, Bell, BookOpen, Search } from 'lucide-react';
import { supabase, Client, Service, Project, ServiceType } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { AddClientModal } from './AddClientModal';
import { HomeView } from './HomeView';
import { AddServiceModal } from './AddServiceModal';
import { AddProjectModal } from './AddProjectModal';
import type { Doc } from '../lib/portalSearch';

// Each tab loads its own code when it is first opened.
const ClientList = lazy(() => import('./ClientList').then(m => ({ default: m.ClientList })));
const SearchPalette = lazy(() => import('./SearchPalette').then(m => ({ default: m.SearchPalette })));
const EditServiceModal = lazy(() => import('./EditServiceModal').then(m => ({ default: m.EditServiceModal })));
const ServiceList = lazy(() => import('./ServiceList').then(m => ({ default: m.ServiceList })));
const ProjectList = lazy(() => import('./ProjectList').then(m => ({ default: m.ProjectList })));
const ImportModal = lazy(() => import('./ImportModal').then(m => ({ default: m.ImportModal })));
const PaymentsView = lazy(() => import('./PaymentsView').then(m => ({ default: m.PaymentsView })));
const RoadmapManager = lazy(() => import('./RoadmapManager').then(m => ({ default: m.RoadmapManager })));
const ImprovementsView = lazy(() => import('./ImprovementsView').then(m => ({ default: m.ImprovementsView })));
const PlansView = lazy(() => import('./plans/PlansView').then(m => ({ default: m.PlansView })));
const LicenseManager = lazy(() => import('./LicenseManager').then(m => ({ default: m.LicenseManager })));
import type { TelemetryFocus } from './TelemetryDashboard';
const TelemetryDashboard = lazy(() => import('./TelemetryDashboard').then(m => ({ default: m.TelemetryDashboard })));
const DataExportImport = lazy(() => import('./DataExportImport').then(m => ({ default: m.DataExportImport })));
const SettingsPanel = lazy(() => import('./SettingsPanel').then(m => ({ default: m.SettingsPanel })));
const SupportHoursManager = lazy(() => import('./SupportHoursManager').then(m => ({ default: m.SupportHoursManager })));
const InfrastructureView = lazy(() => import('./InfrastructureView').then(m => ({ default: m.InfrastructureView })));
const SoftwareInventoryView = lazy(() => import('./SoftwareInventoryView').then(m => ({ default: m.SoftwareInventoryView })));
const EmailAuditAdminView = lazy(() => import('./EmailAuditAdminView').then(m => ({ default: m.EmailAuditAdminView })));
const MonthlySummaryView = lazy(() => import('./MonthlySummaryView').then(m => ({ default: m.MonthlySummaryView })));
const NotificationCenterView = lazy(() => import('./NotificationCenterView').then(m => ({ default: m.NotificationCenterView })));
const NetworkTopologyPage = lazy(() => import('../pages/NetworkTopologyPage'));
const VpsMapView = lazy(() => import('./VpsMapView').then(m => ({ default: m.VpsMapView })));
const DependencyView = lazy(() => import('./DependencyView').then(m => ({ default: m.DependencyView })));
const PublishedView = lazy(() => import('./PublishedView').then(m => ({ default: m.PublishedView })));
const RunningView = lazy(() => import('./RunningView').then(m => ({ default: m.RunningView })));

/** Red: topología de la red del cliente, lo que se publica (dominios, de quién y en qué servidor), el mapa de un servidor con sus contenedores, qué corre en cada equipo o las dependencias (qué se cae si algo falla). Las PC y los equipos críticos están en Infraestructura */
function NetworkTab() {
  const [view, setView] = useState<'red' | 'publicado' | 'servidores' | 'corre' | 'dependencias'>('red');
  const pill = (on: boolean) => `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${on ? 'bg-sky-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'}`;
  return (
    <div className="space-y-3 h-full flex flex-col">
      <div className="flex gap-2 flex-wrap">
        <button className={pill(view === 'red')} onClick={() => setView('red')}>Red</button>
        <button className={pill(view === 'publicado')} onClick={() => setView('publicado')}>Publicado</button>
        <button className={pill(view === 'servidores')} onClick={() => setView('servidores')}>Servidores</button>
        <button className={pill(view === 'corre')} onClick={() => setView('corre')}>Qué corre</button>
        <button className={pill(view === 'dependencias')} onClick={() => setView('dependencias')}>Dependencias</button>
      </div>
      <div className="flex-1 min-h-0">{view === 'red' ? <NetworkTopologyPage /> : view === 'publicado' ? <PublishedView /> : view === 'servidores' ? <VpsMapView /> : view === 'corre' ? <RunningView /> : <DependencyView />}</div>
    </div>
  );
}

/** Roadmap, los planes por pasos (internos) y las mejoras que surgen de los reportes de los equipos (internas hasta pasarlas al roadmap) */
function RoadmapTab({ planFocus, ...props }: ComponentProps<typeof RoadmapManager> & { planFocus?: { id: string; nonce: number } }) {
  const [view, setView] = useState<'roadmap' | 'planes' | 'mejoras'>(planFocus ? 'planes' : 'roadmap');
  useEffect(() => { if (planFocus) setView('planes'); }, [planFocus]);
  useEffect(() => { if (props.focus) setView('roadmap'); }, [props.focus]);
  const tab = (on: boolean) => `border-b-2 px-3.5 py-2 text-sm ${on ? 'border-cyan-600 font-semibold text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-900'}`;
  return (
    <div className="space-y-5">
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Roadmap</h2>
      <nav aria-label="Secciones del Roadmap" className="flex gap-1 border-b border-slate-200">
        <button className={tab(view === 'roadmap')} aria-current={view === 'roadmap' ? 'page' : undefined} onClick={() => setView('roadmap')}>Trabajos</button>
        <button className={tab(view === 'planes')} aria-current={view === 'planes' ? 'page' : undefined} onClick={() => setView('planes')}>Planes</button>
        <button className={tab(view === 'mejoras')} aria-current={view === 'mejoras' ? 'page' : undefined} onClick={() => setView('mejoras')}>Mejoras posibles</button>
      </nav>
      {view === 'roadmap' ? <RoadmapManager {...props} /> : view === 'planes' ? <PlansView clients={props.clients} services={props.services} focus={planFocus} /> : <ImprovementsView />}
    </div>
  );
}

export function Dashboard() {
  const { signOut } = useAuth();
  const [activeTab, setActiveTab] = useState<'dashboard' | 'clients' | 'projects' | 'services' | 'payments' | 'licenses' | 'roadmap' | 'hours' | 'monthly_summary' | 'telemetry' | 'infrastructure' | 'network' | 'notifications' | 'software' | 'email_audit' | 'data' | 'settings'>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [serviceTypes, setServiceTypes] = useState<ServiceType[]>([]);
  const [, setLoading] = useState(true);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [showAddClient, setShowAddClient] = useState(false);
  const [showAddService, setShowAddService] = useState(false);
  const [showAddProject, setShowAddProject] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [focusClientId, setFocusClientId] = useState<string | undefined>();
  const [telemetryFocus, setTelemetryFocus] = useState<TelemetryFocus | undefined>();
  const [roadmapFocus, setRoadmapFocus] = useState<{ id: string; nonce: number } | undefined>();
  const [planFocus, setPlanFocus] = useState<{ id: string; nonce: number } | undefined>();
  const [homeTickets, setHomeTickets] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [editingService, setEditingService] = useState<Service | null>(null);

  // Ctrl+K (o Cmd+K) abre el buscador desde cualquier pestaña
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const openResult = (d: Doc) => {
    setSearchOpen(false); setSidebarOpen(false);
    if (d.kind === 'servicio') setEditingService(services.find(s => s.id === d.serviceId) ?? null);
    else if (d.plan) { setRoadmapFocus(undefined); setPlanFocus({ id: d.id, nonce: Date.now() }); setActiveTab('roadmap'); }
    else if (d.kind === 'roadmap') { setPlanFocus(undefined); setRoadmapFocus({ id: d.id, nonce: Date.now() }); setActiveTab('roadmap'); }
    else if (d.kind === 'ticket') { setHomeTickets(true); setActiveTab('dashboard'); }
    else if (d.kind === 'cliente' || d.kind === 'contacto') { setFocusClientId(d.clientId ?? undefined); setActiveTab('clients'); }
    else setActiveTab('network');
  };

  useEffect(() => {
    supabase.from('user_settings').select('logo_url').maybeSingle()
      .then(({ data }) => { if (data?.logo_url) setLogoUrl(data.logo_url); });
  }, []);

  // silent: refresco en segundo plano (cada 5 min y al volver a la pestaña), sin la ruedita de carga
  const fetchData = async (silent = false) => {
    if (!silent) setLoading(true);
    const { data: clientsData } = await supabase
      .from('clients')
      .select('*')
      .order('created_at', { ascending: false });

    const { data: servicesData } = await supabase
      .from('services')
      .select('*')
      .order('created_at', { ascending: false });

    const { data: projectsData } = await supabase
      .from('projects')
      .select('*')
      .order('created_at', { ascending: false });

    const { data: typesData } = await supabase
      .from('service_types')
      .select('*')
      .order('name');

    const clients = clientsData || [];
    const services = servicesData || [];

    setClients(clients);
    setServices(services);
    setProjects(projectsData || []);
    setServiceTypes(typesData || []);

    setLoading(false);
  };

  useEffect(() => {
    fetchData();
    // Los scripts actualizan IPs, AnyDesk, hostname, uso de disco… en los servicios: que el panel
    // no quede con lo que había al abrir la página
    const refresh = () => { if (document.visibilityState === 'visible') fetchData(true); };
    const timer = setInterval(refresh, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  const handleClientAdded = () => {
    fetchData();
    setShowAddClient(false);
  };

  const handleServiceAdded = () => {
    fetchData();
    setShowAddService(false);
  };

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: Server },
    { id: 'clients',   label: 'Clients',   icon: Users },
    { id: 'projects',  label: 'Projects',  icon: FolderOpen },
    { id: 'services',  label: 'Services',  icon: Server },
    { id: 'payments',  label: 'Payments',  icon: CreditCard },
    { id: 'licenses',  label: 'Licenses',  icon: FileText },
    { id: 'roadmap',   label: 'Roadmap',   icon: Rocket },
    { id: 'hours',          label: 'Hours',           icon: Clock },
    { id: 'monthly_summary', label: 'Monthly Summary', icon: CheckCircle2 },
    { id: 'telemetry',       label: 'Telemetry',       icon: Activity },
    { id: 'infrastructure',  label: 'Infraestructura', icon: Globe },
    { id: 'network',         label: 'Network',        icon: Network },
    { id: 'notifications',   label: 'Notifications',  icon: Bell },
    { id: 'software',        label: 'Software',       icon: MonitorSmartphone },
    { id: 'email_audit',     label: 'Email Audit',    icon: Mail },
    { id: 'data',            label: 'Data',           icon: Database },
    { id: 'settings',  label: 'Settings',  icon: Settings },
  ] as const;

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Watermark logo */}
      {logoUrl && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-30 flex items-end justify-center px-4 pb-5">
          <img
            src={logoUrl}
            alt=""
            draggable={false}
            className="h-auto w-full max-w-[8rem] select-none object-contain opacity-[0.12] drop-shadow-[0_1px_6px_rgba(255,255,255,0.6)]"
          />
        </div>
      )}
      <Suspense fallback={null}>
        {searchOpen && <SearchPalette services={services} clients={clients} onClose={() => setSearchOpen(false)} onOpen={openResult} />}
        {editingService && (
          <EditServiceModal service={editingService} clients={clients} projects={projects} onClose={() => setEditingService(null)}
            onSuccess={() => { setEditingService(null); fetchData(); }} />
        )}
      </Suspense>
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Sidebar */}
      <aside className={`fixed inset-y-0 left-0 z-50 w-56 bg-white border-r border-gray-200 flex flex-col transition-transform duration-200 md:static md:translate-x-0 md:shrink-0 md:h-screen md:sticky md:top-0 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex items-center gap-2.5 px-4 h-14 border-b border-gray-100">
          <div className="bg-blue-600 p-1.5 rounded-lg">
            <Server className="w-4 h-4 text-white" />
          </div>
          <span className="text-sm font-bold text-gray-900">Client Manager</span>
          <button className="ml-auto md:hidden text-gray-400 hover:text-gray-600" onClick={() => setSidebarOpen(false)}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-2 pt-3">
          <button onClick={() => setSearchOpen(true)} className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 text-sm text-gray-500 hover:border-gray-300 hover:text-gray-700">
            <Search className="w-4 h-4 shrink-0" /> Buscar
            <kbd className="ml-auto text-[11px] font-sans text-gray-400">Ctrl K</kbd>
          </button>
        </div>
        <nav className="flex-1 px-2 py-3 space-y-0.5 overflow-y-auto">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => { setTelemetryFocus(undefined); setRoadmapFocus(undefined); setPlanFocus(undefined); setHomeTickets(false); setActiveTab(id as typeof activeTab); setSidebarOpen(false); }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                activeTab === id
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {label}
            </button>
          ))}
        </nav>

        <div className="px-2 pb-3 border-t border-gray-100 pt-2 space-y-0.5">
          <a
            href="https://claude.ai/artifact/2B9ZPDecvP8Bg162MESAuV"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-gray-500 hover:bg-gray-100 hover:text-gray-900 transition-colors"
          >
            <BookOpen className="w-4 h-4 shrink-0" />
            Guía del operador
          </a>
          <button
            onClick={() => signOut()}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-gray-500 hover:bg-gray-100 hover:text-gray-900 transition-colors"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 min-w-0">
        {/* Mobile top bar */}
        <div className="md:hidden flex items-center gap-3 px-4 h-14 bg-white border-b border-gray-200 sticky top-0 z-30">
          <button onClick={() => setSidebarOpen(true)} className="text-gray-500 hover:text-gray-700">
            <Menu className="w-5 h-5" />
          </button>
          <div className="bg-blue-600 p-1 rounded-md">
            <Server className="w-3.5 h-3.5 text-white" />
          </div>
          <span className="text-sm font-bold text-gray-900">
            {navItems.find(n => n.id === activeTab)?.label ?? 'Client Manager'}
          </span>
          <button onClick={() => setSearchOpen(true)} aria-label="Buscar" className="ml-auto text-gray-500 hover:text-gray-700">
            <Search className="w-5 h-5" />
          </button>
        </div>
        <div className="max-w-6xl mx-auto px-4 py-6 md:px-6 md:py-8">
        <Suspense fallback={
          <div className="flex justify-center py-16">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
          </div>
        }>

        {activeTab === 'dashboard' && (
          <HomeView
            services={services}
            clients={clients}
            showTickets={homeTickets}
            onOpenService={(serviceId, view) => { setTelemetryFocus({ serviceId, view, nonce: Date.now() }); setActiveTab('telemetry'); }}
            onOpenClient={clientId => { setTelemetryFocus({ clientId, view: 'cards', nonce: Date.now() }); setActiveTab('telemetry'); }}
            onOpenWork={id => { setRoadmapFocus({ id, nonce: Date.now() }); setActiveTab('roadmap'); }}
            onNavigate={tab => { if (tab === 'telemetry') setTelemetryFocus({ view: 'backups', nonce: Date.now() }); setActiveTab(tab); }}
          />
        )}

        {activeTab === 'clients' && (
          <div>
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-gray-900">Clients</h2>
              <button
                onClick={() => setShowAddClient(true)}
                className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg transition-colors"
              >
                <Plus className="w-5 h-5" />
                Add Client
              </button>
            </div>
            <ClientList clients={clients} services={services} onUpdate={fetchData} focusClientId={focusClientId} />
          </div>
        )}

        {activeTab === 'projects' && (
          <div>
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-gray-900">Projects</h2>
              {clients.length > 0 && (
                <button
                  onClick={() => setShowAddProject(true)}
                  className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg transition-colors"
                >
                  <FolderOpen className="w-5 h-5" />
                  New Project
                </button>
              )}
            </div>
            <ProjectList projects={projects} clients={clients} services={services} serviceTypes={serviceTypes} onUpdate={fetchData} />
          </div>
        )}

        {activeTab === 'services' && (
          <div>
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-gray-900">Services</h2>
              <div className="flex gap-3">
                <button
                  onClick={() => setShowImport(true)}
                  className="flex items-center gap-2 bg-white border border-gray-300 hover:border-gray-400 text-gray-700 px-4 py-2 rounded-lg transition-colors"
                >
                  <Upload className="w-4 h-4" />
                  Import CSV
                </button>
                <button
                  onClick={() => setShowAddService(true)}
                  className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg transition-colors"
                >
                  <Plus className="w-5 h-5" />
                  Add Service
                </button>
              </div>
            </div>
            <ServiceList services={services} clients={clients} projects={projects} onUpdate={fetchData} />
          </div>
        )}

        {activeTab === 'payments' && (
          <PaymentsView services={services} clients={clients} />
        )}

        {activeTab === 'licenses' && (
          <LicenseManager clients={clients} services={services} />
        )}

        {activeTab === 'roadmap' && (
          <RoadmapTab clients={clients} services={services} focus={roadmapFocus} planFocus={planFocus} />
        )}

        {activeTab === 'hours' && (
          <SupportHoursManager clients={clients} services={services} />
        )}

        {activeTab === 'monthly_summary' && (
          <MonthlySummaryView clients={clients} services={services} />
        )}

        {activeTab === 'telemetry' && (
          <TelemetryDashboard services={services} clients={clients} focus={telemetryFocus} />
        )}

        {activeTab === 'infrastructure' && (
          <InfrastructureView services={services} clients={clients} />
        )}

        {activeTab === 'network' && <NetworkTab />}

        {activeTab === 'notifications' && (
          <NotificationCenterView clients={clients} />
        )}

        {activeTab === 'software' && (
          <SoftwareInventoryView clients={clients} />
        )}

        {activeTab === 'email_audit' && (
          <EmailAuditAdminView clients={clients} />
        )}

        {activeTab === 'data' && (
          <DataExportImport clients={clients} services={services} onRefresh={fetchData} />
        )}

        {activeTab === 'settings' && (
          <SettingsPanel />
        )}
        </Suspense>
        </div>
      </div>

      {showAddClient && (
        <AddClientModal onClose={() => setShowAddClient(false)} onSuccess={handleClientAdded} />
      )}

      {showAddService && (
        <AddServiceModal onClose={() => setShowAddService(false)} onSuccess={handleServiceAdded} clients={clients} projects={projects} />
      )}

      {showAddProject && (
        <AddProjectModal
          clients={clients}
          onClose={() => setShowAddProject(false)}
          onSuccess={() => { setShowAddProject(false); fetchData(); }}
        />
      )}

      {showImport && (
        <Suspense fallback={null}>
        <ImportModal
          onClose={() => setShowImport(false)}
          onSuccess={() => { setShowImport(false); fetchData(); }}
          clients={clients}
        />
        </Suspense>
      )}
    </div>
  );

}
