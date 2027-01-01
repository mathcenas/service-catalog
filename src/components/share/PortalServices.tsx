import { useState } from 'react';
import { appKind } from '../../lib/appKinds';
import { levelOf, nameOf, when } from '../../lib/shareSummary';
import type { ManagedRole } from '../../lib/supabase';
import type {
  ShareClientApp, ShareService as Service, ShareServiceHeartbeat as ServiceHeartbeat,
} from '../../lib/shareColumns';
import { DiskDiagram, hasDiskData } from './DiskDiagram';
import { RouterSecuritySummary, RouterVpnSummary, VpnTunnelStatus, type VpnCheck, type VpnSpec } from './NetworkStatus';
import { CARD, Dot, Empty, Fold, LINK, MUTED, ROWS, Section } from './ui';

const GROUPS: { label: string; types: string[] }[] = [
  { label: 'Servidores', types: ['VPS', 'Dedicated Server'] },
  { label: 'Red y conexión', types: ['Firewall', 'Router / Firewall', 'Router / Switch', 'VPN'] },
  { label: 'Bases de datos', types: ['Database'] },
  { label: 'Web y correo', types: ['Web Hosting', 'Email Hosting', 'CDN', 'Domain', 'SSL Certificate'] },
  { label: 'Respaldos', types: ['Backup'] },
  { label: 'Servicios administrados', types: ['Managed Service', 'Monitoring'] },
];
const CYCLE: Record<string, string> = { Monthly: 'por mes', Quarterly: 'por trimestre', 'Semi-Annually': 'por semestre', Annually: 'por año', Biennially: 'cada 2 años', 'One-Time': 'pago único' };
const PLACE: Record<string, string> = { Cloud: 'En la nube', Physical: 'Equipo físico', 'Managed Service': 'Servicio administrado' };
const STATUS: Record<string, string> = { Paused: 'En pausa', Cancelled: 'Dado de baja', Inactive: 'Inactivo', Pending: 'Pendiente', Suspended: 'Suspendido' };
const RESTORE: Record<string, string> = { success: 'salió bien', failed: 'falló', partial: 'parcial' };
const money = (currency: string, n: number) => `${currency} ${n.toLocaleString('es-UY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Lo que hoy no está incluido en el servicio (clients.risk_flags)
const SCOPE: Record<string, string> = {
  no_isp_redundancy: 'Segunda conexión a internet', no_endpoint_backup: 'Respaldo de las PCs', no_offsite_backup: 'Respaldo fuera de la oficina',
  no_321_rule: 'Regla 3-2-1 de respaldos', no_ups: 'UPS', no_mfa: 'Doble factor de autenticación', no_password_manager: 'Gestor de contraseñas',
  free_antivirus: 'Antivirus con gestión centralizada', no_bco_plan: 'Plan de continuidad documentado',
};

type Props = {
  services: Service[]; typeName: (id: string) => string; projectName: (id?: string) => string | null; speed: ServiceHeartbeat[];
  health: ServiceHeartbeat[]; net: ServiceHeartbeat[]; apps: ShareClientApp[]; riskFlags: string[]; spofFree: boolean | null | undefined;
};

export function PortalServices({ services, typeName, projectName, speed, health, net, apps, riskFlags, spofFree }: Props) {
  const [costs, setCosts] = useState(false);
  const billable = services.filter(s => s.price > 0 || (s.infrastructure_cost ?? 0) > 0);
  const known = new Set(GROUPS.flatMap(g => g.types));
  const groups = [
    ...GROUPS.map(g => ({ label: g.label, items: services.filter(s => g.types.includes(typeName(s.service_type_id))) })),
    { label: 'Otros', items: services.filter(s => !known.has(typeName(s.service_type_id))) },
  ].filter(g => g.items.length);

  // Pruebas de VPN que hacen los servidores (el último informe de cada uno; vienen del más nuevo al más viejo)
  const vpnChecks: VpnCheck[] = [];
  const seen = new Set<string>();
  for (const h of health) {
    if (h.source !== 'system-health' || seen.has(h.service_id)) continue;
    seen.add(h.service_id);
    const from = services.find(x => x.id === h.service_id);
    for (const c of ((h.payload as Record<string, unknown> | null)?.vpn_checks ?? []) as Omit<VpnCheck, 'from' | 'at'>[])
      vpnChecks.push({ ...c, from: from ? nameOf(from) : 'un servidor', at: h.received_at });
  }

  if (!services.length) return <Empty>Todavía no hay servicios cargados.</Empty>;
  return (
    <div className="space-y-8">
      {costs && <Costs services={billable} />}
      {groups.map((g, i) => (
        <Section key={g.label} title={g.label} action={i === 0 && billable.length > 0
          ? <button type="button" aria-pressed={costs} onClick={() => setCosts(c => !c)} className={LINK}>{costs ? 'Ocultar costos' : 'Ver costos'}</button> : undefined}>
          <div className={ROWS}>
            {g.items.map(s => (
              <ServiceRow key={s.id} service={s} project={projectName(s.project_id)} costs={costs} net={net} vpnChecks={vpnChecks}
                speed={speed.filter(h => h.service_id === s.id)}
                health={health.find(h => h.service_id === s.id && h.source === 'system-health') ?? null}
                dbCheck={health.find(h => h.service_id === s.id && h.source === 'db-check') ?? null} />
            ))}
          </div>
        </Section>
      ))}
      <Apps apps={apps} services={services} />
      {(riskFlags.length > 0 || spofFree != null) && (
        <Section title="Fuera del servicio actual">
          <div className={`${CARD} px-5 py-4 text-sm text-slate-700 dark:text-slate-300`}>
            {riskFlags.length > 0 && <p>Hoy no está incluido: {riskFlags.map(f => SCOPE[f] ?? f).join(', ')}.</p>}
            {spofFree != null && <p className={riskFlags.length ? 'mt-2' : ''}>{spofFree
              ? 'No hay un punto único de falla crítico: si falla un componente, la operación sigue.'
              : 'Hay al menos un punto único de falla: un componente que, si falla, detiene la operación.'}</p>}
          </div>
        </Section>
      )}
    </div>
  );
}

function Costs({ services }: { services: Service[] }) {
  // Cada moneda por separado: no se suman dólares con pesos
  const totals = new Map<string, number>();
  for (const s of services) totals.set(s.currency, (totals.get(s.currency) ?? 0) + monthlyEquivalent(s));
  return (
    <section className={`${CARD} px-5 py-4`}>
      <p className={`text-sm ${MUTED}`}>Estimado por mes</p>
      <p className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">{[...totals].map(([c, n]) => money(c, n)).join(' + ')}</p>
      <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100 text-sm dark:divide-slate-800 dark:border-slate-800">
        {services.map(s => (
          <li key={s.id} className="flex items-baseline justify-between gap-4 py-2">
            <span className="min-w-0 text-slate-700 dark:text-slate-300">{nameOf(s)}
              <span className={`text-xs ${MUTED}`}> · {(s.confirmed_hours_monthly ?? 0) > 0 && s.price > 0 ? `${s.confirmed_hours_monthly} h a ${money(s.currency, s.price)}` : CYCLE[s.billing_cycle] ?? s.billing_cycle}</span>
            </span>
            <span className="shrink-0 tabular-nums text-slate-900 dark:text-white">{money(s.currency, monthlyEquivalent(s))}</span>
          </li>
        ))}
      </ul>
      <p className={`mt-2 text-xs ${MUTED}`}>Horas confirmadas más infraestructura. No incluye licencias de software.</p>
    </section>
  );
}

function ServiceRow({ service: s, project, costs, net, vpnChecks, speed, health, dbCheck }: {
  service: Service; project: string | null; costs: boolean; net: ServiceHeartbeat[]; vpnChecks: VpnCheck[]; speed: ServiceHeartbeat[];
  health: ServiceHeartbeat | null; dbCheck: ServiceHeartbeat | null;
}) {
  const desc = s.business_description || s.description;
  const tone = s.status !== 'Active' ? 'off' : s.operational_status === 'Down' ? 'bad' : s.operational_status === 'Degraded' ? 'warn' : 'ok';
  const state = s.status !== 'Active' ? STATUS[s.status] ?? s.status : s.operational_status === 'Down' ? 'No responde' : s.operational_status === 'Degraded' ? 'Con problemas' : s.operational_status === 'Maintenance' ? 'En mantenimiento' : '';
  const specs = s.specifications || {};
  const disks = health?.payload as Record<string, unknown> | undefined;
  const fields: [string, string | null | undefined][] = [
    ['Dónde está', [PLACE[s.infrastructure_type ?? ''] ?? s.infrastructure_type, s.location].filter(Boolean).join(' · ')],
    ['Proveedor', s.provider],
    ['Disponibilidad acordada', s.sla_level ? (/^[\d.,]+$/.test(s.sla_level) ? `${s.sla_level.replace('.', ',')} %` : s.sla_level) : null],
    ['Tiempo de recuperación', s.rto], ['Pérdida máxima de datos', s.rpo], ['Mantenimiento', s.maintenance_window],
    ['Renovación', s.next_renewal_date ? new Date(`${s.next_renewal_date.slice(0, 10)}T12:00:00`).toLocaleDateString('es-UY') : null],
    ['Último respaldo', s.last_backup_at ? when(s.last_backup_at) : null],
    ['Prueba de restauración', s.last_restore_test_at ? `${when(s.last_restore_test_at)}, ${RESTORE[s.last_restore_test_result ?? 'partial'] ?? s.last_restore_test_result}` : null],
    ['Respaldo en la nube', s.cloud_backup_enabled ? (s.cloud_backup_retention_days ? `Sí, guarda ${s.cloud_backup_retention_days} días` : 'Sí') : null],
    ['Características', [specs.cpu, specs.ram && `${specs.ram} de memoria`, specs.storage, specs.bandwidth].filter(Boolean).join(' · ')],
    ['Qué administramos', (s.managed_roles as ManagedRole[] | undefined)?.join(', ')],
    ...(costs ? [
      ['Precio', s.price > 0 ? `${money(s.currency, s.price)} ${(s.confirmed_hours_monthly ?? 0) > 0 ? 'por hora' : CYCLE[s.billing_cycle] ?? ''}` : null],
      ['Infraestructura', (s.infrastructure_cost ?? 0) > 0 ? money(s.currency, s.infrastructure_cost!) : null],
      ['Horas incluidas', (s.allocated_hours ?? 0) > 0 ? `${s.allocated_hours} h por mes` : null],
      ['Hora adicional', (s.extra_hour_rate ?? 0) > 0 ? money(s.currency, s.extra_hour_rate!) : null],
    ] as [string, string | null][] : []),
  ];
  return (
    <Fold summary={
      <div className="flex items-start gap-3 text-sm">
        <Dot tone={tone} className="mt-1.5" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <p className="font-medium text-slate-900 dark:text-white">{nameOf(s)}</p>
            <p className={`text-xs ${MUTED}`}>{[state, project].filter(Boolean).join(' · ')}</p>
          </div>
          {desc && <p className={`mt-0.5 line-clamp-1 ${MUTED}`}>{desc}</p>}
        </div>
      </div>
    }>
      <div className="space-y-4 px-4 py-4 sm:px-5 sm:pl-10">
        {desc && desc.length > 80 && <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700 dark:text-slate-300">{desc}</p>}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          {fields.filter(([, v]) => v).map(([k, v]) => <Field key={k} label={k} value={v!} />)}
        </dl>
        {specs.vpn && <VpnTunnelStatus vpn={specs.vpn as VpnSpec} net={net} checks={vpnChecks} />}
        <RouterSecuritySummary serviceId={s.id} net={net} />
        <RouterVpnSummary serviceId={s.id} net={net} />
        {s.spof === false && s.recovery_steps && (
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-white">Plan de recuperación</p>
            <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-700 dark:text-slate-300">{s.recovery_steps}</p>
          </div>
        )}
        {(s.storage_used_pct != null || s.ram_used_pct != null) && (
          <div className="grid gap-3 sm:grid-cols-2">
            {s.storage_used_pct != null && <ResourceBar label="Disco" pct={s.storage_used_pct} />}
            {s.ram_used_pct != null && <ResourceBar label="Memoria" pct={s.ram_used_pct} />}
          </div>
        )}
        {(s.includes?.length || s.excludes?.length || s.client_responsibilities?.length) ? (
          <div className="grid gap-4 border-t border-slate-100 pt-4 dark:border-slate-800 sm:grid-cols-3">
            <BulletList title="Incluye" items={s.includes ?? []} />
            <BulletList title="No incluye" items={s.excludes ?? []} />
            <BulletList title="De tu lado" items={s.client_responsibilities ?? []} />
          </div>
        ) : null}
        {dbCheck && <DbCheckStatus hb={dbCheck} />}
        {disks && hasDiskData(disks) && <div className="border-t border-slate-100 pt-4 dark:border-slate-800"><DiskDiagram payload={disks} /></div>}
        {speed.length > 0 && <SpeedChart heartbeats={speed} />}
      </div>
    </Fold>
  );
}

/** Qué corre en cada equipo, con el contacto de soporte del proveedor */
function Apps({ apps, services }: { apps: ShareClientApp[]; services: Service[] }) {
  if (!apps.length) return null;
  const groups = new Map<string, ShareClientApp[]>();
  for (const a of apps) groups.set(a.service_id ?? '', [...(groups.get(a.service_id ?? '') ?? []), a]);
  const label = (id: string) => { const s = services.find(x => x.id === id); return !id ? 'Generales' : s ? nameOf(s) : 'Otro equipo'; };
  return (
    <Section title="Programas y proveedores">
      <div className={ROWS}>
        {[...groups].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : label(a).localeCompare(label(b), 'es'))).map(([id, list]) => (
          <Fold key={id || 'general'} summary={<p className="text-sm font-medium text-slate-900 dark:text-white">{label(id)} <span className={`font-normal ${MUTED}`}>({list.length})</span></p>}>
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {list.map(a => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm sm:px-5">
                  <div className="min-w-0">
                    <p className="text-slate-900 dark:text-white">{a.name}</p>
                    <p className={MUTED}>{[appKind(a.kind).label, a.vendor, a.notes].filter(Boolean).join(' · ')}</p>
                  </div>
                  <div className="flex gap-4">
                    {a.whatsapp_url && <a href={a.whatsapp_url} target="_blank" rel="noopener noreferrer" className={LINK}>WhatsApp</a>}
                    {a.support_phone && <a href={`tel:${a.support_phone}`} className={LINK}>{a.support_phone}</a>}
                  </div>
                </li>
              ))}
            </ul>
          </Fold>
        ))}
      </div>
    </Section>
  );
}

function billingCycleMonths(cycle: string): number {
  return cycle === 'Monthly' ? 1 : cycle === 'Quarterly' ? 3 : cycle === 'Semi-Annually' ? 6 : cycle === 'Annually' ? 12 : cycle === 'Biennially' ? 24 : 0;
}

function monthlyEquivalent(service: Service): number {
  const months = billingCycleMonths(service.billing_cycle);
  const safeMonths = months > 0 ? months : 1;
  const hours = service.confirmed_hours_monthly ?? 0;
  const infra = service.infrastructure_cost ?? 0;
  if (service.price > 0 && hours > 0) return service.price * hours + infra / safeMonths;
  if (service.price > 0) return service.price / safeMonths + infra / safeMonths;
  return infra / safeMonths;
}

function ResourceBar({ label, pct }: { label: string; pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const barColor = clamped >= 90 ? 'bg-red-500' : clamped >= 80 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs text-gray-600 dark:text-gray-400">{label}</span>
        <span className="text-xs font-semibold text-gray-900 dark:text-white">{Math.round(clamped)}%</span>
      </div>
      <div className="w-full h-1.5 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${clamped}%` }} />
      </div>
    </div>
  );
}

type Speed = { download_mbps?: number; upload_mbps?: number; ping_ms?: number };

function SpeedChart({ heartbeats }: { heartbeats: ServiceHeartbeat[] }) {
  const points = heartbeats.map(h => ({
    download: Number((h.payload as Speed).download_mbps) || 0,
    upload: Number((h.payload as Speed).upload_mbps) || 0,
    ping: Number((h.payload as Speed).ping_ms) || 0,
  }));
  if (points.length === 0) return null;

  const maxSpeed = Math.max(...points.map(p => Math.max(p.download, p.upload)), 1);
  const chartH = 80;
  const toY = (val: number) => chartH - (val / maxSpeed) * (chartH - 8);
  const makePath = (values: number[]) => values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${points.length === 1 ? 50 : (i / (points.length - 1)) * 100} ${toY(v)}`).join(' ');
  const latest = points[points.length - 1];

  return (
    <div className="pt-3 border-t border-gray-200 dark:border-gray-700">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] uppercase tracking-wider text-gray-400 font-medium">Velocidad de internet (48 h)</span>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-brand-accent dark:text-brand-accent font-medium">{latest.download.toFixed(0)} Mbps de bajada</span>
          <span className="text-emerald-600 dark:text-emerald-400 font-medium">{latest.upload.toFixed(0)} Mbps de subida</span>
          <span className="text-gray-500">{latest.ping.toFixed(0)}ms</span>
        </div>
      </div>
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
        <svg viewBox={`0 0 100 ${chartH}`} preserveAspectRatio="none" className="w-full h-16">
          <path d={`${makePath(points.map(p => p.download))} L 100 ${chartH} L 0 ${chartH} Z`} fill="rgba(37,99,235,0.06)" />
          <path d={`${makePath(points.map(p => p.upload))} L 100 ${chartH} L 0 ${chartH} Z`} fill="rgba(16,185,129,0.06)" />
          <path d={makePath(points.map(p => p.download))} fill="none" stroke="#2563eb" strokeWidth="0.8" />
          <path d={makePath(points.map(p => p.upload))} fill="none" stroke="#10b981" strokeWidth="0.8" />
        </svg>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className={`text-xs ${MUTED}`}>{label}</dt>
      <dd className="break-words text-sm text-slate-900 dark:text-white">{value}</dd>
    </div>
  );
}

function BulletList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="text-sm font-medium text-slate-900 dark:text-white">{title}</p>
      <ul className="mt-1 space-y-1 text-sm text-slate-600 dark:text-slate-300">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </div>
  );
}

function DbCheckStatus({ hb }: { hb: ServiceHeartbeat }) {
  const stale = Date.now() - new Date(hb.received_at).getTime() > 2 * 3_600_000;
  const level = levelOf(hb.status);
  const ms = (hb.payload as { latency_ms?: number } | null)?.latency_ms;
  return (
    <div className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-300">
      <Dot tone={stale ? 'off' : level} className="mt-1.5" />
      <p>Base de datos: {stale ? 'sin datos recientes' : level === 'ok' ? `responde${ms != null ? ` en ${ms} ms` : ''}` : hb.message || 'sin conexión'} <span className={MUTED}>({when(hb.received_at)})</span></p>
    </div>
  );
}
