import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../../lib/infra';
import { parsePlan, type Block } from '../../lib/plan';

function CodeBlock({ where, text }: { where: string; text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[13px]">
        <span className="min-w-0 truncate text-slate-600">{where ? <>En <strong className="font-semibold text-slate-900">{where}</strong></> : 'Comando'}</span>
        <button type="button" onClick={() => { copyText(text); setDone(true); setTimeout(() => setDone(false), 1500); }} className="inline-flex shrink-0 items-center gap-1 font-semibold text-cyan-700 hover:text-cyan-900">
          {done ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}{done ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[13px] leading-relaxed text-slate-800">{text}</pre>
    </div>
  );
}

const Blocks = ({ blocks }: { blocks: Block[] }) => <>{blocks.map((b, i) => b.type === 'code'
  ? <CodeBlock key={i} where={b.where} text={b.text} />
  : <p key={i} className="whitespace-pre-line break-words text-sm leading-relaxed text-slate-600">{b.text}</p>)}</>;

/** Un plan por etapas. Los pasos hechos se pliegan: a la vista queda lo que falta. */
export function PlanSteps({ body, busy, onToggle }: { body: string; busy?: boolean; onToggle?: (line: number) => void }) {
  const [shown, setShown] = useState<Set<number>>(new Set());
  const stages = parsePlan(body);
  return (
    <div className="space-y-6">
      {stages.map((s, i) => {
        const done = s.steps.filter(x => x.done).length;
        return (
          <section key={i} className="space-y-3">
            {s.title && <h4 className="flex items-baseline justify-between gap-3 text-sm font-semibold text-slate-900">{s.title}{s.steps.length > 0 && <span className="shrink-0 text-[13px] font-normal text-slate-500">{done} de {s.steps.length}</span>}</h4>}
            <Blocks blocks={s.intro} />
            {s.steps.length > 0 && (
              <ol className="space-y-4">
                {s.steps.map(x => {
                  const open = !x.done || shown.has(x.line);
                  return (
                    <li key={x.line} className="flex gap-3">
                      <input type="checkbox" checked={x.done} disabled={busy || !onToggle} onChange={() => onToggle?.(x.line)} aria-label={x.title} className="mt-0.5 h-[18px] w-[18px] shrink-0 rounded border-slate-300 text-cyan-700" />
                      <div className="min-w-0 flex-1 space-y-2">
                        {x.done && x.blocks.length > 0
                          ? <button type="button" aria-expanded={open} onClick={() => setShown(p => { const n = new Set(p); if (!n.delete(x.line)) n.add(x.line); return n; })} className="text-left text-sm text-slate-500 line-through hover:text-slate-900">{x.title}</button>
                          : <p className={`text-sm ${x.done ? 'text-slate-500 line-through' : 'font-medium text-slate-900'}`}>{x.title}</p>}
                        {open && <Blocks blocks={x.blocks} />}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        );
      })}
    </div>
  );
}
