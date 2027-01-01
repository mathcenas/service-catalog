import { ChevronDown } from 'lucide-react';
import type { Tone } from '../../lib/shareSummary';

const DOT: Record<Tone, string> = { ok: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', off: 'bg-slate-300 dark:bg-slate-600' };

export const CARD = 'overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900';
export const ROWS = `${CARD} divide-y divide-slate-100 dark:divide-slate-800`;
export const TITLE = 'text-sm font-semibold text-slate-900 dark:text-white';
export const MUTED = 'text-slate-500 dark:text-slate-400';
export const LINK = 'text-sm font-medium text-cyan-700 hover:underline dark:text-cyan-400';

export function Dot({ tone, className = '' }: { tone: Tone; className?: string }) {
  return <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${DOT[tone]} ${className}`} />;
}

export function Section({ id, title, action, children }: { id?: string; title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20">
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h2 className={TITLE}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className={`${CARD} px-5 py-10 text-center text-sm ${MUTED}`}>{children}</p>;
}

/** Renglón que se abre. El nativo <details> ya anda con teclado y lector de pantalla. */
export function Fold({ summary, children, open, id }: { summary: React.ReactNode; children: React.ReactNode; open?: boolean; id?: string }) {
  return (
    <details id={id} open={open} className="group/fold">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-600 dark:hover:bg-slate-800/50 sm:px-5 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0 flex-1">{summary}</div>
        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open/fold:rotate-180" aria-hidden="true" />
      </summary>
      <div className="border-t border-slate-100 dark:border-slate-800">{children}</div>
    </details>
  );
}
