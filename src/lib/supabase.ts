import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

/**
 * Cliente para el portal del cliente (/share/<token>). Manda el token en el header
 * `x-share-token`, que las políticas RLS anon validan (has_valid_share_token y
 * compañía). Sin sesión: siempre consulta como anon, aunque el admin esté logueado
 * en el mismo navegador, y no pisa la sesión del cliente principal.
 */
export function createShareClient(token: string) {
  // Si una consulta del portal falla (permiso, columna…), se avisa a portal-error para que
  // quede en el Dashboard del admin. Una vez por consulta y carga de página.
  const reported = new Set<string>();
  const reportingFetch: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    try {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (!res.ok && url.pathname.includes('/rest/v1/')) {
        const table = url.pathname.split('/rest/v1/')[1] ?? '';
        const path = `${table}?select=${url.searchParams.get('select') ?? ''}`;
        if (!reported.has(path)) {
          reported.add(path);
          const text = await res.clone().text().catch(() => '');
          let message = text.slice(0, 300);
          try { const j = JSON.parse(text); message = j.message || message; } catch { /* texto */ }
          const body = JSON.stringify({ token, path, status: res.status, message });
          const endpoint = `${supabaseUrl}/functions/v1/portal-error`;
          if (!navigator.sendBeacon?.(endpoint, body)) fetch(endpoint, { method: 'POST', body, keepalive: true }).catch(() => {});
        }
      }
    } catch { /* nunca romper el portal por avisar */ }
    return res;
  };
  return createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { 'x-share-token': token }, fetch: reportingFetch },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'sb-share-portal',
    },
  });
}

export type Client = {
  id: string;
  user_id: string;
  company_name: string;
  contact_name: string;
  email: string;
  alt_email?: string;
  cc_emails?: string;
  phone?: string;
  address?: string;
  status: 'Active' | 'Inactive' | 'Pending';
  notes?: string;
  risk_flags?: string[];
  spof_free?: boolean;
  uptime_status_url?: string;
  digest_enabled?: boolean;
  task_tracker_id?: string;
  created_at: string;
  updated_at: string;
};

export type ServiceIncident = {
  id: string;
  user_id: string;
  client_id: string | null;
  service_id: string | null;
  external_id: string | null;
  source: 'manual' | 'task_tracker' | 'kuma';
  type: 'incident' | 'maintenance' | 'change';
  status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
  title: string;
  description: string | null;
  reported_by: string | null;
  notes: { note: string; author?: string; timestamp?: string }[];
  started_at: string;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ClientContact = {
  id: string;
  user_id: string;
  client_id: string;
  name: string;
  email: string;
  role?: string;
  digest_frequency: 'none' | 'weekly' | 'monthly' | 'all';
  welcome_sent_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type UserSettings = {
  id: string;
  user_id: string;
  logo_url?: string;
  company_name?: string;
  weekly_digest_enabled: boolean;
  weekly_digest_day: number;
  weekly_digest_email?: string;
  webhook_url?: string;
  webhook_token?: string;
  created_at: string;
  updated_at: string;
};

export type ServiceType = {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  is_revenue: boolean;
  created_at: string;
};

export type InfrastructureType = 'Cloud' | 'Physical' | 'Managed Service';

export type ManagedRole =
  | 'Active Directory'
  | 'VPN Site-to-Site'
  | 'Backups'
  | 'Firewall'
  | 'Monitoring'
  | 'DNS'
  | 'DHCP'
  | 'File Server'
  | 'Mail Server'
  | 'Web Server'
  | 'Database Server'
  | 'Other';

export const MANAGED_ROLES: ManagedRole[] = [
  'Active Directory',
  'VPN Site-to-Site',
  'Backups',
  'Firewall',
  'Monitoring',
  'DNS',
  'DHCP',
  'File Server',
  'Mail Server',
  'Web Server',
  'Database Server',
  'Other',
];

export type Project = {
  id: string;
  user_id: string;
  client_id: string;
  name: string;
  description?: string;
  status: 'Active' | 'On Hold' | 'Completed' | 'Cancelled';
  start_date?: string;
  end_date?: string;
  created_at: string;
  updated_at: string;
};

export type Service = {
  id: string;
  user_id: string;
  client_id: string;
  project_id?: string;
  service_type_id: string;
  name: string;
  description?: string;
  status: 'Active' | 'Suspended' | 'Cancelled' | 'Pending';
  price: number;
  currency: string;
  billing_cycle: 'Monthly' | 'Quarterly' | 'Semi-Annually' | 'Annually' | 'Biennially' | 'One-Time';
  next_renewal_date?: string;
  provider?: string;
  server_ip?: string;
  specifications?: Record<string, any>;
  login_url?: string;
  infrastructure_type?: InfrastructureType;
  cloud_provider?: string;
  cloud_account_payer?: string;
  confirmed_hours_monthly?: number;
  managed_roles?: ManagedRole[];
  location?: string;
  site_id?: string;
  business_name?: string;
  business_description?: string;
  sla_level?: string;
  includes?: string[];
  excludes?: string[];
  client_responsibilities?: string[];
  operational_status?: OperationalStatus;
  uptime_badge_url?: string;
  uptime_status_url?: string;
  rto?: string;
  rpo?: string;
  maintenance_window?: string;
  spof?: boolean | null;
  recovery_steps?: string | null;
  last_backup_at?: string;
  last_backup_size_bytes?: number;
  last_restore_test_at?: string;
  last_restore_test_result?: 'success' | 'failed' | 'partial';
  storage_used_pct?: number;
  ram_used_pct?: number;
  resource_updated_at?: string;
  reverse_proxy_domain?: string;
  ip_internal?: string;
  ip_public?: string;
  /** MAC del equipo: con ella el servicio "absorbe" al equipo que descubre el router en el mapa */
  mac_address?: string | null;
  dns_record?: string;
  infrastructure_cost?: number;
  cloud_backup_enabled?: boolean;
  cloud_backup_retention_days?: number;
  telemetry_enabled?: boolean;
  critical?: boolean | null;
  backup_max_age_hours?: number | null;
  allocated_hours?: number;
  extra_hour_rate?: number;
  paid_by?: PaidBy;
  payment_card_last4?: string;
  ingest_secret?: string;
  notification_email?: string;
  provider_email?: string;
  created_at: string;
  updated_at: string;
};

export type PaidBy = 'Me' | 'Client';

export const PAID_BY_OPTIONS: PaidBy[] = ['Me', 'Client'];

export type OperationalStatus = 'Operational' | 'Maintenance' | 'Degraded' | 'Down';

export const OPERATIONAL_STATUSES: OperationalStatus[] = ['Operational', 'Maintenance', 'Degraded', 'Down'];

export type ServiceChange = {
  id: string;
  user_id: string;
  service_id: string;
  change_date: string;
  summary: string;
  details?: string;
  created_at: string;
};

export type RoadmapStatus = 'Planned' | 'In Progress' | 'Next Release' | 'Released';

export const ROADMAP_STATUSES: RoadmapStatus[] = ['Planned', 'In Progress', 'Next Release', 'Released'];

export type RoadmapCategory = 'idea' | 'payment' | 'backup' | 'visit' | 'problem' | 'change_request' | 'audit';

export const ROADMAP_CATEGORIES: { value: RoadmapCategory; label: string }[] = [
  { value: 'idea', label: 'New Service / Idea' },
  { value: 'payment', label: 'Pending Payment' },
  { value: 'backup', label: 'Backup Integration' },
  { value: 'visit', label: 'Visit / Coordination' },
  { value: 'problem', label: 'Problem / Incident' },
  { value: 'change_request', label: 'Change Request' },
  { value: 'audit', label: 'Auditoría de Accesos' },
];

export type RoadmapItem = {
  id: string;
  user_id: string;
  title: string;
  description?: string;
  eta?: string;
  status: RoadmapStatus;
  category: RoadmapCategory;
  requested_by?: string;
  service_id?: string;
  client_id?: string;
  amount?: number;
  amount_type?: 'money' | 'hours';
  scheduled_date?: string;
  notified_at?: string;
  /** Recordatorio (segundo aviso) enviado: no se sugiere otro */
  reminded_at?: string | null;
  /** Destinatarios elegidos; null/vacío = principal + alternativo + CC del cliente */
  notify_emails?: string[] | null;
  publish_to_changelog: boolean;
  sort_order: number;
  is_public: boolean;
  created_at: string;
  updated_at: string;
};

export type RoadmapItemUpdate = {
  id: string;
  roadmap_item_id: string;
  user_id: string;
  note?: string;
  status?: string;
  created_at: string;
};

export type ClientLicense = {
  id: string;
  user_id: string;
  client_id: string;
  service_id?: string;
  software_name: string;
  license_key?: string;
  quantity: number;
  quantity_label: string;
  expiration_date?: string;
  billing_cycle: string;
  cost?: number;
  currency: string;
  paid_by?: PaidBy;
  payment_card_last4?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
  /** Última renovación registrada con el botón Renovar (aviso "Licencia renovada") */
  last_renewed_at?: string | null;
  /** Cómo se cuenta el uso con el inventario de equipos (license_usage): m365 por usuario, Familia, antivirus */
  usage_kind?: 'm365' | 'm365_personal' | 'antivirus' | null;
  /** Tenant/dominio de M365 o parte del nombre del antivirus; vacío = cualquiera */
  usage_match?: string | null;
};

export type ServiceHeartbeat = {
  id: string;
  user_id: string;
  service_id: string;
  source: string;
  payload: Record<string, unknown>;
  status: 'ok' | 'warning' | 'error';
  message?: string;
  received_at: string;
};

export type ShareToken = {
  id: string;
  user_id: string;
  client_id: string;
  token: string;
  label: string;
  expires_at?: string;
  created_at: string;
  open_count: number;
  first_opened_at: string | null;
  service_ids: string[] | null;
};

export type SupportHour = {
  id: string;
  user_id: string;
  client_id: string;
  service_id?: string;
  work_date: string;
  hours: number;
  description: string;
  type: 'work' | 'incident';
  title?: string;
  created_at: string;
  /** 'manual' (cargada en el portal) o 'task-tracker' (sync-support-hours) */
  source?: string;
  tt_task_id?: string | null;
  project_name?: string | null;
};

export type ClientApp = {
  id: string;
  user_id: string;
  client_id: string;
  name: string;
  vendor?: string;
  support_phone?: string;
  whatsapp_url?: string;
  notes?: string;
  sort_order: number;
  /** Equipo (servicio) donde corre; null = del cliente en general */
  service_id?: string | null;
  kind?: AppKind;
  created_at: string;
  updated_at: string;
};

export type AppKind = 'app' | 'printer' | 'share' | 'database' | 'service' | 'other';

export type DeviceTelemetry = {
  id: string;
  user_id: string;
  service_id: string;
  hostname: string;
  cpu_pct?: number;
  ram_used_mb?: number;
  ram_total_mb?: number;
  bandwidth_in_bps?: number;
  bandwidth_out_bps?: number;
  uptime_seconds?: number;
  firmware_version?: string;
  recorded_at: string;
  created_at: string;
};

export type TunnelType = 'ipsec' | 'wireguard';

export type VpnPeer = {
  id: string;
  user_id: string;
  service_id: string;
  peer_name: string;
  tunnel_type: TunnelType;
  remote_address?: string;
  local_address?: string;
  status: string;
  last_handshake_at?: string;
  rx_bytes?: number;
  tx_bytes?: number;
  uptime_seconds?: number;
  comment?: string;
  recorded_at: string;
  created_at: string;
};
