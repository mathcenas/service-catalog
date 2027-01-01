import { useEffect } from 'react';
import { ChevronRight } from 'lucide-react';
import { DiskDiagram, hasDiskData } from './DiskDiagram';
import { BackupStatus } from './BackupStatus';
import { CpuWatchPanel, HealthMeter } from './DeviceDetail';
import { WorkList } from './PortalWork';
import { Dot, Fold, LINK, MUTED, ROWS, Section } from './ui';
import {
  backupRows, dateText, deviceRows, headline, hoursText, isDiskAlert, minutesText, monthKey, nameOf, pctText, splitAlerts, timeAgo, uptimeRows, when,
  type DeviceRow, type PortalAlert, type PortalBackup, type PortalUptimeEvent, type Tone,
} from '../../lib/shareSummary';
import type {
  ShareClientLicense, ShareRoadmapItem, ShareRoadmapItemUpdate, ShareService, ShareServiceHeartbeat, ShareServiceIncident, ShareSupportHour,
} from '../../lib/shareColumns';

type Props = {
  services: ShareService[]; roadmap: ShareRoadmapItem[]; updates: ShareRoadmapItemUpdate[]; backups: PortalBackup[];
  uptimeEvents: PortalUptimeEvent[]; hours: ShareSupportHour[]; heartbeats: ShareServiceHeartbeat[]; cpuWatch: ShareServiceHeartbeat[];
  licenses: ShareClientLicense[]; incidents: ShareServiceIncident[]; statusPageUrl: string | null;
  onOpen: (section: 'work' | 'hours') => void;
};
const BANNER: Record<Tone, string> = {
  ok: 'border-emerald-200 bg-emerald-50 dark:border-emerald-500/30 dark:bg-emerald-500/10',
  warn: 'border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10',
  bad: 'border-red-200 bg-red-50 dark:border-red-500/30 dark:bg-red-500/10',
  off: 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900',
};

/** Inicio del portal: una frase, los renglones que la respaldan, lo que está en curso y lo último terminado. */
export function PortalHome({ services, roadmap, updates, backups, uptimeEvents, hours, heartbeats, cpuWatch, licenses, incidents, statusPageUrl, onOpen }: Props) {
  const copies = backupRows(services, backups);
  const devices = deviceRows(services, heartbeats);
  const uptime = uptimeRows(services, uptimeEvents);
  const { alerts, handled } = splitAlerts(services, heartbeats, roadmap);
  const lastCheck = heartbeats.reduce<string | null>((m, h) => (!m || h.received_at > m ? h.received_at : m), null);
  const head = headline({ incidents, alerts, backups: copies, devices, uptime, services, roadmap, handled, lastCheck });
  const open = roadmap.filter(r => r.status !== 'Released');
  const done = roadmap.filter(r => r.status === 'Released');
  const activeIncidents = incidents.filter(i => i.status !== 'resolved');

  // Links de los correos: /share/<token>#atencion. Si la falla ya se está atendiendo, lleva a "En curso".
  useEffect(() => {
    if (window.location.hash === '#atencion') (document.getElementById('atencion') ?? document.getElementById('en-curso'))?.scrollIntoView({ block: 'start' });
  }, []);

  return (
    <div className="space-y-8">
      <div className={`flex items-start gap-4 rounded-2xl border px-5 py-5 ${BANNER[head.tone]}`}>
        <Dot tone={head.tone} className="mt-2 !h-3 !w-3" />
        <div className="min-w-0">
          <h1 className="text-balance text-xl font-semibold text-slate-900 dark:text-white">{head.title}</h1>
          {head.text && <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-300">{head.text}</p>}
        </div>
      </div>

      {activeIncidents.length > 0 && (
        <Section title="Incidente en curso">
          <ul className={ROWS}>
            {activeIncidents.map(i => (
              <li key={i.id} className="px-5 py-4 text-sm">
                <p className="font-medium text-slate-900 dark:text-white">{i.title}</p>
                <p className={`mt-0.5 ${MUTED}`}>{i.notes?.length ? i.notes[i.notes.length - 1].note : i.description !== i.title ? i.description : ''}</p>
                <p className={`mt-1 text-xs ${MUTED}`}>Empezó {when(i.started_at)}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {alerts.length > 0 && <Attention alerts={alerts} />}

      <StatusRows {...{ services, backups, copies, devices, uptime, cpuWatch, statusPageUrl, handled, hours }} onHours={() => onOpen('hours')} />

      {open.length > 0 && (
        <Section id="en-curso" title="En curso" action={open.length > 4 ? <button type="button" className={LINK} onClick={() => onOpen('work')}>Ver los {open.length}</button> : undefined}>
          <WorkList items={open.slice(0, 4)} updates={updates} />
        </Section>
      )}

      <Renewals services={services} licenses={licenses} />

      {done.length > 0 && (
        <Section title="Lo último que terminamos" action={done.length > 3 ? <button type="button" className={LINK} onClick={() => onOpen('work')}>Ver todo</button> : undefined}>
          <WorkList items={recentFirst(done, updates).slice(0, 3)} updates={updates} />
        </Section>
      )}
    </div>
  );
}

/** Lo terminado, de más nuevo a más viejo según su último aviso */
function recentFirst(items: ShareRoadmapItem[], updates: ShareRoadmapItemUpdate[]) {
  const at = (i: ShareRoadmapItem) => updates.filter(u => u.roadmap_item_id === i.id).reduce((m, u) => (u.created_at > m ? u.created_at : m), i.scheduled_date ?? i.created_at);
  return [...items].sort((a, b) => at(b).localeCompare(at(a)));
}

function Line({ tone, label, value }: { tone: Tone; label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 text-sm">
      <Dot tone={tone} className="mt-1.5" />
      <div className="min-w-0 flex-1 sm:flex sm:gap-4">
        <p className="w-28 shrink-0 font-medium text-slate-900 dark:text-white">{label}</p>
        <p className="min-w-0 text-slate-600 dark:text-slate-300">{value}</p>
      </div>
    </div>
  );
}

function StatusRows({ services, backups, copies, devices, uptime, cpuWatch, statusPageUrl, handled, hours, onHours }: Pick<Props, 'services' | 'backups' | 'cpuWatch' | 'statusPageUrl' | 'hours'> & {
  copies: ReturnType<typeof backupRows>; devices: DeviceRow[]; uptime: ReturnType<typeof uptimeRows>; handled: Map<string, string>; onHours: () => void;
}) {
  const worst = (tones: Tone[]): Tone => tones.includes('bad') ? 'bad' : tones.includes('warn') ? 'warn' : 'ok';
  const failing = copies.filter(c => c.counts).length, pending = copies.filter(c => c.tone !== 'ok' && !c.counts).length;
  const newest = copies.map(c => c.lastGood).filter((x): x is string => !!x).sort().pop();
  const backupText = failing ? `${failing === 1 ? 'Una copia en revisión' : `${failing} copias en revisión`}${newest ? ` · última buena ${when(newest)}` : ''}`
    : pending ? `${pending === 1 ? 'Una copia pendiente' : `${pending} copias pendientes`}${newest ? ` · última ${when(newest)}` : ''}`
    : `Al día${newest ? ` · última copia ${when(newest)}` : ''}`;

  const reporting = devices.filter(d => d.label !== 'Sin contacto' && d.label !== 'Desactualizado').length;
  const problems = devices.filter(d => d.tone !== 'ok');
  const silent = devices.length - reporting, critical = problems.filter(d => d.label === 'Crítico').length, minor = problems.filter(d => d.label === 'Atención').length;
  const deviceText = [
    reporting ? `${reporting} ${reporting === 1 ? 'equipo controlado' : 'equipos controlados'}${problems.length ? '' : ', todo bien'}` : '',
    critical ? `${critical} en revisión` : '', minor ? `${minor} con avisos menores` : '', silent ? `${silent} sin informar` : '',
  ].filter(Boolean).join(' · ');

  const cuts = uptime.reduce((n, u) => n + u.cuts, 0), minutes = uptime.reduce((n, u) => n + u.minutes, 0);
  const live = services.filter(s => s.uptime_status_url);
  const now = monthKey(), sum = (m: string) => hours.filter(h => h.work_date.startsWith(m)).reduce((n, h) => n + Number(h.hours), 0);
  const prev = monthKey(new Date(`${now}-01T12:00:00`).getTime() - 5 * 86_400_000);
  const included = services.reduce((n, s) => n + (s.confirmed_hours_monthly || 0), 0);
  const showHours = hours.length > 0 || included > 0;
  if (!copies.length && !devices.length && !uptime.length && !live.length && !statusPageUrl && !showHours) return null;

  return (
    <div className={ROWS}>
      {copies.length > 0 && (
        <Fold summary={<Line tone={worst(copies.map(c => c.tone))} label="Respaldos" value={backupText} />}>
          <BackupStatus services={services} backups={backups} />
        </Fold>
      )}
      {devices.length > 0 && (
        <Fold summary={<Line tone={worst(devices.map(d => (d.tone === 'bad' && handled.has(d.id) ? 'warn' : d.tone)))} label="Equipos" value={deviceText} />}>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {devices.map(d => <Device key={d.id} device={d} cpuWatch={cpuWatch.filter(c => c.service_id === d.id)} inProgress={handled.has(d.id)} />)}
          </ul>
        </Fold>
      )}
      {(uptime.length > 0 || live.length > 0 || statusPageUrl) && (
        <Fold summary={<Line tone={uptime.some(u => u.downSince) ? 'bad' : 'ok'} label="Conexión"
          value={cuts ? `${cuts} ${cuts === 1 ? 'corte' : 'cortes'} en 30 días · ${minutesText(minutes)} en total` : 'Sin cortes registrados en 30 días'} />}>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {uptime.map(u => (
              <li key={u.id} className="flex items-start gap-3 px-4 py-3 text-sm sm:px-5">
                <Dot tone={u.downSince ? 'bad' : 'ok'} className="mt-1.5" />
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4">
                  <span className="text-slate-900 dark:text-white">{u.name}</span>
                  <span className={`tabular-nums ${MUTED}`}>
                    {u.downSince ? `Sin respuesta desde ${when(u.downSince)}` : `${pctText(u.pct)} disponible · último corte ${when(u.last)}`}
                  </span>
                </div>
              </li>
            ))}
            {(statusPageUrl || live.length > 0) && (
              <li className="flex flex-wrap gap-x-5 gap-y-1 px-4 py-3 sm:px-5">
                {statusPageUrl && <a href={statusPageUrl} target="_blank" rel="noopener noreferrer" className={LINK}>Ver el estado en vivo ↗</a>}
                {live.filter(s => s.uptime_status_url !== statusPageUrl).map(s => (
                  <a key={s.id} href={s.uptime_status_url} target="_blank" rel="noopener noreferrer" className={LINK}>{nameOf(s)} en vivo ↗</a>
                ))}
              </li>
            )}
          </ul>
        </Fold>
      )}
      {showHours && (
        <button type="button" onClick={onHours} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 sm:px-5">
          <div className="min-w-0 flex-1">
            <Line tone="off" label="Horas" value={`${hoursText(sum(now))}${included ? ` de ${hoursText(included)}` : ''} este mes${sum(prev) ? ` · ${hoursText(sum(prev))} el mes pasado` : ''}`} />
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function Device({ device: d, cpuWatch, inProgress }: { device: DeviceRow; cpuWatch: ShareServiceHeartbeat[]; inProgress: boolean }) {
  const p = (d.health?.payload ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (v != null && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : null);
  const cpu = num(p.cpu_pct), ram = num(p.ram_pct), disk = num(p.disk_pct), free = num(p.disk_free_gb), ramTotal = num(p.ram_total_gb);
  const os = p.os_updates as { pending?: number; security?: number; reboot_required?: boolean } | null | undefined;
  const old = d.label === 'Sin contacto' || d.label === 'Desactualizado';
  const facts = [
    `Actualizado ${timeAgo(d.at)}`,
    !old && p.uptime_str ? `encendido hace ${p.uptime_str}` : '',
    !old && typeof os?.pending === 'number' ? (os.pending === 0 ? 'sistema al día' : `${os.pending} ${os.pending === 1 ? 'actualización pendiente' : 'actualizaciones pendientes'}${os.security ? ` (${os.security} de seguridad)` : ''}`) : '',
    !old && os?.reboot_required ? 'reinicio pendiente' : '',
  ].filter(Boolean).join(' · ');
  return (
    <li>
      <details className="group/dev">
        <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50 sm:px-5 [&::-webkit-details-marker]:hidden">
          <Dot tone={inProgress && d.tone === 'bad' ? 'warn' : d.tone} className="mt-1.5" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className="text-slate-900 dark:text-white">{d.name}</span>
              <span className={MUTED}>{inProgress ? 'En curso' : d.label}</span>
            </div>
            {d.reason && <p className={`mt-0.5 break-words ${MUTED}`}>{d.reason}{inProgress ? ' · lo ves en “En curso”' : ''}</p>}
          </div>
          <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-open/dev:rotate-90" aria-hidden="true" />
        </summary>
        <div className="space-y-3 px-4 pb-4 pl-9 sm:px-5 sm:pl-10">
          {!old && (cpu ?? ram ?? disk) !== null && (
            <div className="grid grid-cols-3 gap-4">
              {cpu != null && <HealthMeter label="CPU" pct={cpu} warnAt={80} critAt={95} />}
              {ram != null && <HealthMeter label="Memoria" pct={ram} warnAt={80} critAt={92} detail={ramTotal ? `de ${ramTotal} GB` : undefined} />}
              {disk != null && <HealthMeter label="Disco" pct={disk} warnAt={75} critAt={90} detail={free != null ? `${free} GB libres` : undefined} />}
            </div>
          )}
          {d.health && hasDiskData(p) && <DiskDiagram payload={p} compact />}
          {cpuWatch.length > 0 && <CpuWatchPanel entries={cpuWatch} />}
          <p className={`text-xs ${MUTED}`}>{facts}</p>
        </div>
      </details>
    </li>
  );
}

// "Requiere tu atención": lo que el cliente tiene que decidir o comprar, explicado sin tecnicismos.
function Attention({ alerts }: { alerts: PortalAlert[] }) {
  const drawn = new Set<string>();   // un dibujo de discos por equipo, en su primer aviso
  return (
    <Section id="atencion" title="Requiere tu atención">
      <div className={ROWS}>
        {alerts.map(a => {
          const draw = isDiskAlert(a.key) && hasDiskData(a.payload) && !drawn.has(a.serviceId);
          if (draw) drawn.add(a.serviceId);
          return (
            <article key={a.key} className="px-5 py-4 text-sm">
              <div className="flex items-start gap-3">
                <Dot tone={a.severity === 'critical' ? 'bad' : 'warn'} className="mt-1.5" />
                <div className="min-w-0 flex-1 space-y-2">
                  <h3 className="font-semibold text-slate-900 dark:text-white">{a.title}</h3>
                  <p className="text-slate-700 dark:text-slate-200">{a.action}</p>
                  <details className="group/why">
                    <summary className={`${LINK} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>Qué pasa y qué puede pasar</summary>
                    <div className="mt-2 space-y-2 text-slate-600 dark:text-slate-300">
                      {draw && <DiskDiagram payload={a.payload} compact />}
                      <p>{a.what}</p>
                      <p>{a.risk}</p>
                      {a.part && <p>Pieza a reemplazar: <span className="break-words font-mono text-xs">{a.part}</span></p>}
                      <p className={`text-xs ${MUTED}`}>{a.since ? `Detectado ${when(a.since)} · ` : ''}último control {timeAgo(a.reportedAt)}</p>
                    </div>
                  </details>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </Section>
  );
}

const RENEWS = new Set(['Annually', 'Biennially', 'Semi-Annually', 'One-Time']);
const daysTo = (ymd: string) => Math.round((new Date(`${ymd.slice(0, 10)}T12:00:00`).getTime() - new Date(new Date().toDateString()).getTime() - 12 * 3_600_000) / 86_400_000);

function Renewals({ services, licenses }: { services: ShareService[]; licenses: ShareClientLicense[] }) {
  const list = [
    ...services.filter(s => s.next_renewal_date && RENEWS.has(s.billing_cycle ?? '')).map(s => ({ id: s.id, name: nameOf(s), date: s.next_renewal_date!, max: 60 })),
    ...licenses.filter(l => l.expiration_date).map(l => ({ id: l.id, name: l.software_name, date: l.expiration_date!, max: 30 })),
  ].map(x => ({ ...x, days: daysTo(x.date) })).filter(x => x.days >= 0 && x.days <= x.max).sort((a, b) => a.days - b.days);
  if (!list.length) return null;
  return (
    <Section title="Próximos vencimientos">
      <ul className={ROWS}>
        {list.map(x => (
          <li key={x.id} className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-3 text-sm sm:px-5">
            <span className="text-slate-900 dark:text-white">{x.name}</span>
            <span className={MUTED}>{dateText(x.date)} · {x.days === 0 ? 'hoy' : x.days === 1 ? 'mañana' : `en ${x.days} días`}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
