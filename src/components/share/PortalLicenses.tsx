import { dateText, nameOf, when } from '../../lib/shareSummary';
import type { ShareClientLicense, ShareService } from '../../lib/shareColumns';
import { MUTED, ROWS, Section } from './ui';

export function PortalLicenses({ licenses, services, usage }: { licenses: ShareClientLicense[]; services: ShareService[]; usage: Record<string, number> }) {
  return (
    <Section title="Licencias y suscripciones">
      <ul className={ROWS}>
        {licenses.map(l => {
          const days = l.expiration_date ? Math.ceil((new Date(l.expiration_date).getTime() - Date.now()) / 86_400_000) : null;
          const svc = l.service_id ? services.find(s => s.id === l.service_id) : undefined;
          const used = usage[l.id];
          const tone = days === null ? MUTED : days < 0 ? 'text-red-700 dark:text-red-400' : days <= 30 ? 'text-amber-700 dark:text-amber-400' : MUTED;
          return (
            <li key={l.id} className="px-4 py-3 text-sm sm:px-5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className="font-medium text-slate-900 dark:text-white">{l.software_name}</span>
                <span className={tone}>
                  {days === null ? 'Sin vencimiento' : days < 0 ? `Venció el ${dateText(l.expiration_date!, true)}` : `Vence el ${dateText(l.expiration_date!, true)}${days <= 30 ? ` (${days === 0 ? 'hoy' : `en ${days} ${days === 1 ? 'día' : 'días'}`})` : ''}`}
                </span>
              </div>
              <p className={`mt-0.5 ${MUTED}`}>
                {[`${l.quantity} ${l.quantity_label ?? ''}`.trim(), used !== undefined ? `${used} en uso` : '', svc ? nameOf(svc) : '',
                  l.last_renewed_at && Date.now() - new Date(l.last_renewed_at).getTime() < 90 * 86_400_000 ? `renovada ${when(l.last_renewed_at)}` : ''].filter(Boolean).join(' · ')}
                {used !== undefined && used > l.quantity && <span className="text-red-700 dark:text-red-400"> · más uso que licencias</span>}
              </p>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
