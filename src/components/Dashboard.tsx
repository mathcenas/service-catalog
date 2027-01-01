import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';
import { Users, Server, DollarSign, Plus, LogOut, Upload, FolderOpen, CreditCard, Rocket, FileText, Activity, Database, Settings, Clock, CheckCircle2, AlertTriangle, Wrench, XCircle, Globe, MonitorSmartphone, Mail, Menu, X, Network, Bell, ShieldAlert, WifiOff, HardDrive, BookOpen, CalendarDays, Flag, Search } from 'lucide-react';
import { supabase, Client, Service, Project, ServiceType } from '../lib/supabase';
import { backupMaxAgeHours } from '../lib/backupSchedule';
import { useAuth } from '../contexts/AuthContext';
import { AddClientModal } from './AddClientModal';
import { AlertTicketsPanel } from './AlertTicketsPanel';
import { PortalHealthPanel } from './PortalHealthPanel';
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
const LicenseManager = lazy(() => import('./LicenseManager').then(m => ({ default: m.LicenseManager })));
import type { TelemetryFocus } from './TelemetryDashboard';
const TelemetryDashboard = lazy(() => import('./TelemetryDashboard').then(m => ({ default: m.TelemetryDashboard })));
const DataExportImport = lazy(() => import('./DataExportImport').then(m => ({ default: m.DataExportImport })));
const SettingsPanel = lazy(() => import('./SettingsPanel').then(m => ({ default: m.SettingsPanel })));
const SupportHoursManager = lazy(() => import('./SupportHoursManager').then(m => ({ default: m.SupportHoursManager })));
const InfrastructureView = lazy(() => import('./InfrastructureView').then(m => ({ default: m.InfrastructureView })));
import { AnyDeskButton, anydeskIdOf } from './AnyDeskButton';
const SoftwareInventoryView = lazy(() => import('./SoftwareInventoryView').then(m => ({ default: m.SoftwareInventoryView })));
const EmailAuditAdminView = lazy(() => import('./EmailAuditAdminView').then(m => ({ default: m.EmailAuditAdminView })));
const MonthlySummaryView = lazy(() => import('./MonthlySummaryView').then(m => ({ default: m.MonthlySummaryView })));
const NotificationCenterView = lazy(() => import('./NotificationCenterView').then(m => ({ default: m.NotificationCenterView })));
const NetworkTopologyPage = lazy(() => import('../pages/NetworkTopologyPage'));
const VpsMapView = lazy(() => import('./VpsMapView').then(m => ({ default: m.VpsMapView })));
const DependencyView = lazy(() => import('./DependencyView').then(m => ({ default: m.DependencyView })));
const PublishedView = lazy(() => import('./PublishedView').then(m => ({ default: m.PublishedView })));
const RunningView = lazy(() => import('./RunningView').then(m => ({ default: m.RunningView })));
const NetworkInventoryView = lazy(() => import('./NetworkInventoryView').then(m => ({ default: m.NetworkInventoryView })));
const CriticalDevicesView = lazy(() => import('./CriticalDevicesView').then(m => ({ default: m.CriticalDevicesView })));

/** Red: topología de la red del cliente, lo que se publica (dominios, de quién y en qué servidor), el mapa de un servidor con sus contenedores, qué corre en cada equipo, las dependencias (qué se cae si algo falla), o los equipos críticos sin agente ante un incidente */
function NetworkTab() {
  const [view, setView] = useState<'red' | 'publicado' | 'servidores' | 'corre' | 'dependencias' | 'equipos' | 'incidentes'>('red');
  const pill = (on: boolean) => `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${on ? 'bg-sky-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'}`;
  return (
    <div className="space-y-3 h-full flex flex-col">
      <div className="flex gap-2 flex-wrap">
        <button className={pill(view === 'red')} onClick={() => setView('red')}>Red</button>
        <button className={pill(view === 'publicado')} onClick={() => setView('publicado')}>Publicado</button>
        <button className={pill(view === 'servidores')} onClick={() => setView('servidores')}>Servidores</button>
        <button className={pill(view === 'corre')} onClick={() => setView('corre')}>Qué corre</button>
        <button className={pill(view === 'dependencias')} onClick={() => setView('dependencias')}>Dependencias</button>
        <button className={pill(view === 'equipos')} onClick={() => setView('equipos')}>Equipos</button>
        <button className={pill(view === 'incidentes')} onClick={() => setView('incidentes')}>Incidentes</button>
      </div>
      <div className="flex-1 min-h-0">{view === 'red' ? <NetworkTopologyPage /> : view === 'publicado' ? <PublishedView /> : view === 'servidores' ? <VpsMapView /> : view === 'corre' ? <RunningView /> : view === 'dependencias' ? <DependencyView /> : view === 'equipos' ? <NetworkInventoryView /> : <CriticalDevicesView />}</div>
    </div>
  );
}

/** Roadmap, y las mejoras que surgen de los reportes de los equipos (internas hasta pasarlas al roadmap) */
function RoadmapTab(props: ComponentProps<typeof RoadmapManager>) {
  const [view, setView] = useState<'roadmap' | 'mejoras'>('roadmap');
  const pill = (on: boolean) => `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${on ? 'bg-sky-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'}`;
  return (
    <div className="space-y-3">
      <div className="flex gap-2 flex-wrap">
        <button className={pill(view === 'roadmap')} onClick={() => setView('roadmap')}>Roadmap</button>
        <button className={pill(view === 'mejoras')} onClick={() => setView('mejoras')}>Mejoras posibles</button>
      </div>
      {view === 'roadmap' ? <RoadmapManager {...props} /> : <ImprovementsView />}
    </div>
  );
}

type Stats = {
  totalClients: number;
  activeClients: number;
  totalServices: number;
  activeServices: number;
  monthlyRevenue: number;
};

export function Dashboard() {
  const { signOut } = useAuth();
  const [activeTab, setActiveTab] = useState<'dashboard' | 'clients' | 'projects' | 'services' | 'payments' | 'licenses' | 'roadmap' | 'hours' | 'monthly_summary' | 'telemetry' | 'infrastructure' | 'network' | 'notifications' | 'software' | 'email_audit' | 'data' | 'settings'>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [stats, setStats] = useState<Stats>({
    totalClients: 0,
    activeClients: 0,
    totalServices: 0,
    activeServices: 0,
    monthlyRevenue: 0,
  });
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
    else if (d.kind === 'roadmap') setActiveTab('roadmap');
    else if (d.kind === 'ticket') setActiveTab('dashboard');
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

    const activeClients = clients.filter(c => c.status === 'Active').length;
    const activeServices = services.filter(s => s.status === 'Active').length;

    const revenueTypeIds = new Set((typesData || []).filter(t => t.is_revenue).map(t => t.id));
    const monthlyRevenue = services
      .filter(s => s.status === 'Active' && revenueTypeIds.has(s.service_type_id))
      .reduce((sum, s) => {
        const months = s.billing_cycle === 'Monthly' ? 1 :
                       s.billing_cycle === 'Quarterly' ? 3 :
                       s.billing_cycle === 'Semi-Annually' ? 6 :
                       s.billing_cycle === 'Annually' ? 12 :
                       s.billing_cycle === 'Biennially' ? 24 : 0;
        if (months === 0) return sum;
        const hours = s.confirmed_hours_monthly;
        const perMonth = (hours && hours > 0) ? s.price * hours : s.price / months;
        return sum + perMonth;
      }, 0);

    setStats({
      totalClients: clients.length,
      activeClients,
      totalServices: services.length,
      activeServices,
      monthlyRevenue,
    });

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
    { id: 'infrastructure',  label: 'Infrastructure', icon: Globe },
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
              onClick={() => { setActiveTab(id as typeof activeTab); setSidebarOpen(false); }}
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
          <div className="space-y-8">
            <DailyOpsPanel
              services={services}
              clients={clients}
              onNavigate={setActiveTab}
              onOpenTelemetry={(serviceId, view) => {
                setTelemetryFocus({ serviceId, view, nonce: Date.now() });
                setActiveTab('telemetry');
              }}
            />

            <AlertTicketsPanel clients={clients} />

            <PortalHealthPanel clients={clients} />

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="bg-blue-100 p-3 rounded-lg">
                    <Users className="w-6 h-6 text-blue-600" />
                  </div>
                  <div className="text-right">
                    <div className="text-2xl font-bold text-gray-900">{stats.activeClients}</div>
                    <div className="text-sm text-gray-600">of {stats.totalClients}</div>
                  </div>
                </div>
                <h3 className="text-sm font-medium text-gray-700">Active Clients</h3>
              </div>

              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="bg-green-100 p-3 rounded-lg">
                    <Server className="w-6 h-6 text-green-600" />
                  </div>
                  <div className="text-right">
                    <div className="text-2xl font-bold text-gray-900">{stats.activeServices}</div>
                    <div className="text-sm text-gray-600">of {stats.totalServices}</div>
                  </div>
                </div>
                <h3 className="text-sm font-medium text-gray-700">Active Services</h3>
              </div>

              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="bg-emerald-100 p-3 rounded-lg">
                    <DollarSign className="w-6 h-6 text-emerald-600" />
                  </div>
                  <div className="text-right">
                    <div className="text-2xl font-bold text-gray-900">
                      ${stats.monthlyRevenue.toFixed(2)}
                    </div>
                    <div className="text-sm text-gray-600">per month</div>
                  </div>
                </div>
                <h3 className="text-sm font-medium text-gray-700">Monthly Revenue</h3>
              </div>
            </div>

            {/* Operational Status Overview — only when there's something worth flagging */}
            {services.some(s => s.status === 'Active' && (s.operational_status === 'Degraded' || s.operational_status === 'Down' || s.operational_status === 'Maintenance')) && (
              <OperationalStatusPanel services={services} clients={clients} />
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-semibold text-gray-900">Recent Clients</h3>
                  <button
                    onClick={() => setActiveTab('clients')}
                    className="text-blue-600 hover:text-blue-700 text-sm font-medium"
                  >
                    View All
                  </button>
                </div>
                {clients.slice(0, 5).map(client => (
                  <button
                    key={client.id}
                    onClick={() => { setFocusClientId(client.id); setActiveTab('clients'); }}
                    className="w-full flex items-center justify-between py-3 border-b border-gray-100 last:border-0 hover:bg-gray-50 -mx-2 px-2 rounded transition-colors text-left"
                  >
                    <div>
                      <div className="font-medium text-gray-900">{client.company_name}</div>
                      <div className="text-sm text-gray-600">{client.contact_name}</div>
                    </div>
                    <span className={`px-3 py-1 text-xs font-medium rounded-full ${
                      client.status === 'Active' ? 'bg-green-100 text-green-800' :
                      client.status === 'Inactive' ? 'bg-gray-100 text-gray-800' :
                      'bg-yellow-100 text-yellow-800'
                    }`}>
                      {client.status}
                    </span>
                  </button>
                ))}
                {clients.length === 0 && (
                  <p className="text-gray-500 text-sm text-center py-4">No clients yet</p>
                )}
              </div>

              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-semibold text-gray-900">Recent Services</h3>
                  <button
                    onClick={() => setShowAddService(true)}
                    className="text-blue-600 hover:text-blue-700 text-sm font-medium"
                  >
                    View All
                  </button>
                </div>
                {services.slice(0, 5).map(service => (
                  <div key={service.id} className="flex items-center justify-between py-3 border-b border-gray-100 last:border-0">
                    <div>
                      <div className="font-medium text-gray-900">{service.name}</div>
                      <div className="text-sm text-gray-600">
                        ${service.price} / {service.billing_cycle}
                      </div>
                    </div>
                    <span className={`px-3 py-1 text-xs font-medium rounded-full ${
                      service.status === 'Active' ? 'bg-green-100 text-green-800' :
                      service.status === 'Suspended' ? 'bg-red-100 text-red-800' :
                      service.status === 'Cancelled' ? 'bg-gray-100 text-gray-800' :
                      'bg-yellow-100 text-yellow-800'
                    }`}>
                      {service.status}
                    </span>
                  </div>
                ))}
                {services.length === 0 && (
                  <p className="text-gray-500 text-sm text-center py-4">No services yet</p>
                )}
              </div>
            </div>

            {services.filter(s => s.status === 'Active').length > 0 && (
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                <div className="px-6 py-4 border-b border-gray-100">
                  <h3 className="text-lg font-semibold text-gray-900">Infrastructure Overview</h3>
                  <p className="text-xs text-gray-500 mt-0.5">Quick reference for AnyDesk, IPs, providers, and domains across active services.</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm min-w-[760px]">
                    <thead className="bg-gray-50 border-b border-gray-200">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium text-gray-600 whitespace-nowrap">Service</th>
                        <th className="text-left px-4 py-2.5 font-medium text-gray-600 whitespace-nowrap">Client</th>
                        <th className="text-left px-4 py-2.5 font-medium text-gray-600 whitespace-nowrap">AnyDesk</th>
                        <th className="text-left px-4 py-2.5 font-medium text-gray-600 whitespace-nowrap">IP</th>
                        <th className="text-left px-4 py-2.5 font-medium text-gray-600 whitespace-nowrap">Provider</th>
                        <th className="text-left px-4 py-2.5 font-medium text-gray-600 whitespace-nowrap">Domain / Proxy</th>
                        <th className="text-left px-4 py-2.5 font-medium text-gray-600 whitespace-nowrap">Type</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {services.filter(s => s.status === 'Active').map(svc => {
                        const client = clients.find(c => c.id === svc.client_id);
                        return (
                          <tr key={svc.id} className="hover:bg-gray-50">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-gray-900">{svc.business_name || svc.name}</div>
                            </td>
                            <td className="px-4 py-2.5 text-gray-600">{client?.company_name || '--'}</td>
                            <td className="px-4 py-2.5">
                              {anydeskIdOf(svc) ? <AnyDeskButton id={anydeskIdOf(svc)!} compact /> : <span className="text-gray-400">--</span>}
                            </td>
                            <td className="px-4 py-2.5">
                              {(svc.server_ip || svc.ip_public || svc.ip_internal) ? (
                                <div className="flex flex-col gap-0.5">
                                  {svc.ip_public && <code className="text-xs bg-gray-100 px-1.5 py-0.5 rounded font-mono text-gray-800">{svc.ip_public}</code>}
                                  {svc.server_ip && svc.server_ip !== svc.ip_public && <code className="text-xs bg-gray-100 px-1.5 py-0.5 rounded font-mono text-gray-800">{svc.server_ip}</code>}
                                  {svc.ip_internal && <code className="text-xs bg-slate-50 text-slate-500 px-1.5 py-0.5 rounded font-mono border border-slate-200">{svc.ip_internal}</code>}
                                </div>
                              ) : <span className="text-gray-400">--</span>}
                            </td>
                            <td className="px-4 py-2.5 text-gray-600">{svc.provider || svc.cloud_provider || '--'}</td>
                            <td className="px-4 py-2.5">
                              {(svc.reverse_proxy_domain || svc.dns_record) ? (
                                <div className="flex flex-col gap-0.5">
                                  {svc.reverse_proxy_domain && <code className="text-xs bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded font-mono">{svc.reverse_proxy_domain}</code>}
                                  {svc.dns_record && <code className="text-xs bg-violet-50 text-violet-700 px-1.5 py-0.5 rounded font-mono">{svc.dns_record}</code>}
                                </div>
                              ) : <span className="text-gray-400">--</span>}
                            </td>
                            <td className="px-4 py-2.5">
                              {svc.infrastructure_type ? (
                                <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                                  svc.infrastructure_type === 'Cloud' ? 'bg-sky-50 text-sky-700' :
                                  svc.infrastructure_type === 'Physical' ? 'bg-orange-50 text-orange-700' :
                                  'bg-teal-50 text-teal-700'
                                }`}>{svc.infrastructure_type}</span>
                              ) : <span className="text-gray-400">--</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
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
          <RoadmapTab clients={clients} services={services} />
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

// ── Daily Ops Panel ──────────────────────────────────────────────────────────

type DailyOpsKind = 'backup' | 'signal' | 'operation' | 'renewal';
type DailyOpsSeverity = 'urgent' | 'high' | 'normal';

type DailyOpsItem = {
  id: string;
  serviceId: string;
  kind: DailyOpsKind;
  severity: DailyOpsSeverity;
  serviceName: string;
  clientName: string;
  detail: string;
  /** ISO date the problem started (past) or is due (renewals, future) */
  when?: string;
  /** Short extra fact shown as a chip: job name, expected frequency, billing cycle… */
  tag?: string;
};

const SEVERITY_ORDER: Record<DailyOpsSeverity, number> = { urgent: 0, high: 1, normal: 2 };

const SEVERITY_META: Record<DailyOpsSeverity, { label: string; cls: string }> = {
  urgent: { label: 'Urgente', cls: 'text-red-600 bg-red-50 border-red-100' },
  high:   { label: 'Alta',    cls: 'text-amber-600 bg-amber-50 border-amber-100' },
  normal: { label: 'Normal',  cls: 'text-blue-600 bg-blue-50 border-blue-100' },
};

const KIND_META: Record<DailyOpsKind, { label: string; dot: string; icon: typeof HardDrive; tab: typeof activeTabValues[number] }> = {
  backup:    { label: 'Backups',       dot: 'bg-orange-500', icon: HardDrive,   tab: 'telemetry' },
  signal:    { label: 'Sin señal',     dot: 'bg-red-500',    icon: WifiOff,     tab: 'telemetry' },
  operation: { label: 'Operación',     dot: 'bg-amber-500',  icon: ShieldAlert, tab: 'infrastructure' },
  renewal:   { label: 'Renovaciones',  dot: 'bg-blue-500',   icon: CalendarDays, tab: 'services' },
};

const FREQUENCY_LABEL: Record<number, string> = { 26: 'Diario', 74: 'Días hábiles', 194: 'Semanal', 770: 'Mensual' };

const BILLING_CYCLE_ES: Record<string, string> = {
  Monthly: 'Mensual', Quarterly: 'Trimestral', 'Semi-Annually': 'Semestral',
  Annually: 'Anual', Biennially: 'Bienal', 'One-Time': 'Pago único',
};

function relativeEs(iso: string, now: Date): string {
  const diffH = (new Date(iso).getTime() - now.getTime()) / 3_600_000;
  const abs = Math.abs(diffH);
  if (diffH >= 0) {
    const days = Math.ceil(diffH / 24);
    return days <= 0 ? 'hoy' : days === 1 ? 'mañana' : `en ${days} días`;
  }
  if (abs < 1) return 'hace minutos';
  if (abs < 48) return `hace ${Math.round(abs)} h`;
  return `hace ${Math.floor(abs / 24)} días`;
}

function DailyOpsPanel({
  services,
  clients,
  onNavigate,
  onOpenTelemetry,
}: {
  services: Service[];
  clients: Client[];
  onNavigate: (tab: typeof activeTabValues[number]) => void;
  onOpenTelemetry: (serviceId: string, view: 'cards' | 'backups') => void;
}) {
  const [items, setItems] = useState<DailyOpsItem[]>([]);
  const [loading, setLoading] = useState(true);
  // Tickets que sync-alert-tickets abrió en Task Tracker, por alert_key ("backup:<id>", "signal:<id>", "ops:<id>")
  const [tickets, setTickets] = useState<Record<string, { tt_task_id: string | null; tt_error: string | null; opened_at: string }>>({});

  const clientMap = Object.fromEntries(clients.map(c => [c.id, c]));
  const activeIds = services.filter(s => s.status === 'Active').map(s => s.id);

  const load = useCallback(async () => {
    if (activeIds.length === 0) { setLoading(false); return; }
    setLoading(true);
    const result: DailyOpsItem[] = [];
    const now = new Date();
    const active = services.filter(s => s.status === 'Active');
    const base = (svc: Service) => ({
      serviceId: svc.id,
      serviceName: svc.business_name || svc.name,
      clientName: clientMap[svc.client_id]?.company_name ?? '',
    });

    // 1a. Backup fallido en las últimas 48h sin uno bueno después (last_backup_at
    //     solo avanza con success/warning). Traer todo el historial chocaba con el
    //     límite de 1000 filas y dejaba afuera a los servicios más atrasados.
    const failCutoff = new Date(now.getTime() - 48 * 60 * 60 * 1000).toISOString();
    const { data: recentFails } = await supabase
      .from('service_backups')
      .select('service_id, job_name, backed_up_at')
      // Por la hora del backup, no la de carga: un registro cargado tarde (backfill) no es un fallo nuevo
      .in('service_id', activeIds)
      .in('status', ['failed', 'error'])
      .gte('backed_up_at', failCutoff)
      .order('backed_up_at', { ascending: false });

    const latestFail: Record<string, { job_name: string | null; backed_up_at: string }> = {};
    for (const b of recentFails ?? []) {
      if (!latestFail[b.service_id]) latestFail[b.service_id] = b;
    }
    const failedIds = new Set<string>();
    for (const svc of active) {
      const fail = latestFail[svc.id];
      if (!fail || backupMaxAgeHours(svc) === null) continue;
      if (svc.last_backup_at && new Date(svc.last_backup_at) > new Date(fail.backed_up_at)) continue;
      failedIds.add(svc.id);
      result.push({
        id: `backup-fail-${svc.id}`, kind: 'backup', severity: 'urgent', ...base(svc),
        detail: 'Último backup fallido',
        when: fail.backed_up_at,
        tag: fail.job_name ?? undefined,
      });
    }

    // 1b. Sin backup dentro de la frecuencia esperada del servicio — mismo criterio
    //     que el mail de alert-backup-stale.
    for (const svc of active) {
      const maxAge = backupMaxAgeHours(svc);
      if (maxAge === null || !svc.last_backup_at || failedIds.has(svc.id)) continue;
      const ageH = (now.getTime() - new Date(svc.last_backup_at).getTime()) / 3_600_000;
      if (ageH < maxAge) continue;
      result.push({
        id: `backup-stale-${svc.id}`, kind: 'backup', severity: ageH > maxAge * 2 ? 'urgent' : 'high', ...base(svc),
        detail: 'Sin backup reciente',
        when: svc.last_backup_at,
        tag: FREQUENCY_LABEL[maxAge] ?? `Cada ${maxAge} h`,
      });
    }

    // 2. Servicios con telemetría activada sin ningún heartbeat en 2h. Cuenta cualquier
    //    fuente (system-health, smb-check, mikrotik…): un share SMB o un router no
    //    corren system-health, su señal es el script que los chequea.
    const hbCutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const monitored = active.filter(s => s.telemetry_enabled);
    if (monitored.length > 0) {
      const { data: recentHb } = await supabase
        .from('service_heartbeats')
        .select('service_id')
        .in('service_id', monitored.map(s => s.id))
        .gte('received_at', hbCutoff);
      const alive = new Set((recentHb ?? []).map(h => h.service_id));
      const silent = monitored.filter(s => !alive.has(s.id));
      const lastSeen = await Promise.all(silent.map(s =>
        supabase.from('service_heartbeats')
          .select('received_at')
          .eq('service_id', s.id)
          .order('received_at', { ascending: false })
          .limit(1)
          .maybeSingle()
          .then(r => r.data?.received_at ?? null)
      ));
      silent.forEach((svc, i) => {
        const seen = lastSeen[i];
        const ageH = seen ? (now.getTime() - new Date(seen).getTime()) / 3_600_000 : null;
        result.push({
          id: `no-hb-${svc.id}`, kind: 'signal', ...base(svc),
          severity: ageH === null ? 'normal' : ageH > 24 ? 'urgent' : 'high',
          detail: seen ? 'Dejó de reportar' : 'Telemetría activada, nunca reportó',
          when: seen ?? undefined,
        });
      });
    }

    // 3. Servicios caídos o degradados
    for (const svc of active.filter(s => s.operational_status === 'Down' || s.operational_status === 'Degraded')) {
      result.push({
        id: `ops-${svc.id}`, kind: 'operation', ...base(svc),
        severity: svc.operational_status === 'Down' ? 'urgent' : 'high',
        detail: svc.operational_status === 'Down' ? 'Servicio caído' : 'Servicio degradado',
      });
    }

    // 4. Renovaciones en los próximos 30 días
    const in30 = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    for (const svc of active) {
      if (!svc.next_renewal_date) continue;
      const due = new Date(svc.next_renewal_date + 'T00:00:00');
      if (due < new Date(now.toDateString()) || due > in30) continue;
      const days = (due.getTime() - now.getTime()) / 86_400_000;
      result.push({
        id: `renewal-${svc.id}`, kind: 'renewal', ...base(svc),
        severity: days <= 7 ? 'high' : 'normal',
        detail: 'Renovación',
        when: due.toISOString(),
        tag: svc.billing_cycle ? (BILLING_CYCLE_ES[svc.billing_cycle] ?? svc.billing_cycle) : undefined,
      });
    }

    // 5. Trabajos de backup fallidos o atrasados aunque otro trabajo del mismo servicio esté bien
    //    (los calcula sync-alert-tickets, una alerta por trabajo)
    const { data: tk } = await supabase.from('alert_tickets').select('alert_key, title, detail, tt_task_id, tt_error, opened_at').eq('status', 'open');
    for (const t of tk ?? []) {
      const m = /^backup-job:([0-9a-f-]{36}):(.+)$/.exec(t.alert_key);
      const svc = m && active.find(s => s.id === m[1]);
      if (!m || !svc) continue;
      const failed = t.title.startsWith('Backup fallido');
      // La falla del último backup del servicio ya está en la lista
      if (failed && failedIds.has(svc.id) && latestFail[svc.id]?.job_name === m[2]) continue;
      result.push({
        id: t.alert_key, kind: 'backup', severity: failed ? 'urgent' : 'high', ...base(svc),
        detail: failed ? 'Trabajo fallido' : 'Trabajo atrasado',
        when: t.opened_at,
        tag: m[2],
      });
    }

    result.sort((a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (a.when && b.when ? a.when.localeCompare(b.when) : 0)
    );
    setItems(result);
    setTickets(Object.fromEntries((tk ?? []).map(t => [t.alert_key, t])));
    setLoading(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services.length, clients.length]);

  useEffect(() => { load(); }, [load]);

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 px-5 py-4 text-sm text-gray-400">
        Revisando backups, señal y renovaciones…
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex items-center gap-3 px-5 py-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-800">
        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
        <span className="font-medium">Todo en orden</span>
        <span className="text-emerald-600">· Backups, señal, operación y renovaciones sin pendientes</span>
      </div>
    );
  }

  const now = new Date();
  const kinds = (['backup', 'signal', 'operation', 'renewal'] as DailyOpsKind[])
    .filter(kind => items.some(i => i.kind === kind));
  const urgent = items.filter(i => i.severity === 'urgent').length;

  return (
    <section>
      <div className="flex items-baseline gap-2 mb-3">
        <h2 className="text-lg font-semibold text-gray-900">Para hoy</h2>
        <span className="text-sm text-gray-400">{items.length} pendiente{items.length === 1 ? '' : 's'}</span>
        {urgent > 0 && <span className="text-sm font-medium text-red-600">· {urgent} urgente{urgent === 1 ? '' : 's'}</span>}
      </div>
      <div className={`grid gap-4 grid-cols-1 sm:grid-cols-2 ${kinds.length === 3 ? 'xl:grid-cols-3' : kinds.length >= 4 ? 'xl:grid-cols-4' : ''}`}>
        {kinds.map(kind => {
          const meta = KIND_META[kind];
          const list = items.filter(i => i.kind === kind);
          return (
            <div key={kind} className="min-w-0">
              <button
                onClick={() => onNavigate(meta.tab)}
                className="flex items-center gap-2 mb-2 px-1 text-sm font-semibold text-gray-800 hover:text-gray-950"
              >
                <span className={`w-2 h-2 rounded-full ${meta.dot}`} />
                {meta.label}
                <span className="font-normal text-gray-400">{list.length}</span>
              </button>
              <div className="space-y-2">
                {list.map(item => {
                  const sev = SEVERITY_META[item.severity];
                  const isFuture = item.when ? new Date(item.when) > now : false;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        if (item.kind === 'backup' || item.kind === 'signal') {
                          onOpenTelemetry(item.serviceId, item.kind === 'backup' ? 'backups' : 'cards');
                        } else {
                          onNavigate(meta.tab);
                        }
                      }}
                      className="w-full text-left bg-white rounded-xl border border-gray-200 hover:border-gray-300 hover:shadow-sm transition p-3.5"
                    >
                      <p className="text-sm font-semibold text-gray-900 truncate">{item.serviceName}</p>
                      <p className="text-xs text-gray-500 mt-0.5 truncate">
                        {item.detail}{item.clientName && <> · {item.clientName}</>}
                      </p>
                      <div className="flex flex-wrap gap-1.5 mt-2.5">
                        {item.when && (
                          <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                            item.severity === 'urgent' && !isFuture ? 'border-red-100 text-red-600' : 'border-gray-200 text-gray-600'
                          }`}>
                            <Clock className="w-3 h-3" />{relativeEs(item.when, now)}
                          </span>
                        )}
                        {item.tag && (
                          <span className="inline-flex items-center rounded-md border border-gray-200 px-1.5 py-0.5 text-[11px] text-gray-600 max-w-full truncate">
                            {item.tag}
                          </span>
                        )}
                        {(() => {
                          const key = item.id.startsWith('backup-job:') ? item.id
                            // El ticket de una falla es el del trabajo que falló; el del servicio, si no tiene trabajo propio
                            : item.id.startsWith('backup-fail-') && tickets[`backup-job:${item.serviceId}:${item.tag}`] ? `backup-job:${item.serviceId}:${item.tag}`
                            : item.id.startsWith('backup-') ? `backup:${item.id.replace(/^backup-(fail|stale)-/, '')}`
                            : item.id.startsWith('no-hb-') ? `signal:${item.id.slice(6)}`
                            : item.id.startsWith('ops-') ? `ops:${item.id.slice(4)}` : null;
                          const t = key ? tickets[key] : undefined;
                          if (!t) return null;
                          return t.tt_task_id ? (
                            <span className="inline-flex items-center rounded-md border border-blue-100 bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700"
                              title={`Tarea abierta en Task Tracker ${relativeEs(t.opened_at, now)}; se cierra sola cuando la alerta desaparece`}>
                              Ticket TT
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-md border border-gray-200 px-1.5 py-0.5 text-[11px] text-gray-400"
                              title={t.tt_error ?? 'Sin tarea en Task Tracker'}>
                              Sin ticket
                            </span>
                          );
                        })()}
                        <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${sev.cls}`}>
                          <Flag className="w-3 h-3" />{sev.label}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const activeTabValues = ['dashboard', 'clients', 'projects', 'services', 'payments', 'licenses', 'roadmap', 'hours', 'monthly_summary', 'telemetry', 'infrastructure', 'network', 'notifications', 'software', 'email_audit', 'data', 'settings'] as const;

// ── Operational Status Panel ─────────────────────────────────────────────────

function OperationalStatusPanel({ services, clients }: { services: Service[]; clients: Client[] }) {
  const [filter, setFilter] = useState<'all' | 'issues' | 'monitored'>('all');

  const active = services.filter(s => s.status === 'Active');

  const categorized = {
    operational: active.filter(s => s.operational_status === 'Operational'),
    maintenance: active.filter(s => s.operational_status === 'Maintenance'),
    degraded: active.filter(s => s.operational_status === 'Degraded'),
    down: active.filter(s => s.operational_status === 'Down'),
    unset: active.filter(s => !s.operational_status),
  };

  const issueCount = categorized.maintenance.length + categorized.degraded.length + categorized.down.length;
  const monitoredCount = active.filter(s => s.uptime_badge_url).length;

  const displayed = filter === 'issues'
    ? [...categorized.down, ...categorized.degraded, ...categorized.maintenance]
    : filter === 'monitored'
    ? active.filter(s => s.uptime_badge_url)
    : active;

  const getClientName = (clientId: string) => clients.find(c => c.id === clientId)?.company_name || '';

  const statusMeta = (s: Service) => {
    switch (s.operational_status) {
      case 'Operational': return { icon: CheckCircle2, color: 'text-emerald-600', bg: 'bg-emerald-50', label: 'Operational' };
      case 'Maintenance': return { icon: Wrench, color: 'text-blue-600', bg: 'bg-blue-50', label: 'Maintenance' };
      case 'Degraded': return { icon: AlertTriangle, color: 'text-amber-600', bg: 'bg-amber-50', label: 'Degraded' };
      case 'Down': return { icon: XCircle, color: 'text-red-600', bg: 'bg-red-50', label: 'Down' };
      default: return { icon: Server, color: 'text-gray-400', bg: 'bg-gray-50', label: 'Not Set' };
    }
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Operational Status</h3>
          <p className="text-xs text-gray-500 mt-0.5">Service health overview across all clients</p>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-3 text-xs">
            <span className="flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> {categorized.operational.length}</span>
            <span className="flex items-center gap-1"><Wrench className="w-3.5 h-3.5 text-blue-600" /> {categorized.maintenance.length}</span>
            <span className="flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> {categorized.degraded.length}</span>
            <span className="flex items-center gap-1"><XCircle className="w-3.5 h-3.5 text-red-600" /> {categorized.down.length}</span>
          </div>
          <div className="inline-flex rounded-lg border border-gray-200 p-0.5 bg-gray-50 text-xs font-medium">
            <button onClick={() => setFilter('all')}
              className={`px-2.5 py-1 rounded-md transition-colors ${filter === 'all' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>
              All ({active.length})
            </button>
            {issueCount > 0 && (
              <button onClick={() => setFilter('issues')}
                className={`px-2.5 py-1 rounded-md transition-colors ${filter === 'issues' ? 'bg-white text-red-600 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>
                Issues ({issueCount})
              </button>
            )}
            {monitoredCount > 0 && (
              <button onClick={() => setFilter('monitored')}
                className={`px-2.5 py-1 rounded-md transition-colors ${filter === 'monitored' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>
                Monitored ({monitoredCount})
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="divide-y divide-gray-100 max-h-80 overflow-y-auto">
        {displayed.length === 0 ? (
          <div className="px-6 py-8 text-center text-sm text-gray-500">No services match this filter.</div>
        ) : displayed.map(svc => {
          const meta = statusMeta(svc);
          const Icon = meta.icon;
          return (
            <div key={svc.id} className="px-6 py-3 flex items-center gap-3 hover:bg-gray-50 transition-colors">
              <div className={`p-1.5 rounded-md ${meta.bg}`}>
                <Icon className={`w-4 h-4 ${meta.color}`} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-gray-900 truncate">{svc.business_name || svc.name}</span>
                  <span className={`text-[10px] font-semibold uppercase tracking-wider ${meta.color}`}>{meta.label}</span>
                </div>
                <span className="text-xs text-gray-500">{getClientName(svc.client_id)}</span>
              </div>
              {svc.uptime_badge_url && (
                <img src={svc.uptime_badge_url} alt="uptime" className="h-5" loading="lazy" />
              )}
              {svc.uptime_status_url && (
                <a href={svc.uptime_status_url} target="_blank" rel="noopener noreferrer"
                  className="text-[10px] text-blue-600 hover:text-blue-700 font-medium whitespace-nowrap">
                  Live
                </a>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
