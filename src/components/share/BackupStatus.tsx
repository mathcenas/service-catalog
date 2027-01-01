import { useContext, useState } from 'react';
import { Lock } from 'lucide-react';
import { BackupMetricsModal } from '../BackupMetricsModal';
import { backupRows, dateText, isPhysicalCopy, nameOf, type PortalBackup } from '../../lib/shareSummary';
import type { ShareService } from '../../lib/shareColumns';
import { ShareClientContext } from './shareClient';
import { Dot, MUTED } from './ui';

/** Respaldos como los ve el cliente: un renglón por servicio, sin la lista de trabajos. */
export function BackupStatus({ services, backups }: { services: ShareService[]; backups: PortalBackup[] }) {
  const client = useContext(ShareClientContext);
  const [history, setHistory] = useState<{ id: string; name: string } | null>(null);
  const rows = backupRows(services, backups);
  const physical = backups.find(b => isPhysicalCopy(b.job_name) && services.some(s => s.id === b.service_id));

  return (
    <>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {rows.map(r => (
          <li key={r.id} className="flex items-start gap-3 px-4 py-3 text-sm sm:px-5">
            <Dot tone={r.tone} className="mt-1.5" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className="text-slate-900 dark:text-white">{r.name}</span>
                <span className={`tabular-nums ${MUTED}`}>{r.text}</span>
              </div>
              {r.note && <p className={`mt-0.5 ${MUTED}`}>{r.note}</p>}
            </div>
            <button type="button" onClick={() => setHistory({ id: r.id, name: r.name })} aria-label={`Historial de ${r.name}`}
              className="shrink-0 text-xs leading-5 text-cyan-700 hover:underline dark:text-cyan-400">Historial</button>
          </li>
        ))}
        {physical && (
          <li className={`flex items-start gap-3 px-4 py-3 text-sm sm:px-5 ${MUTED}`}>
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Copia física de {nameOf(services.find(s => s.id === physical.service_id))}, bajo tu custodia: {dateText(physical.backed_up_at, true)}</span>
          </li>
        )}
      </ul>
      {history && <BackupMetricsModal serviceId={history.id} serviceName={history.name} onClose={() => setHistory(null)} client={client} />}
    </>
  );
}
