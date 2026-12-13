import { useState } from 'react';

export type Snippet = { id: string; title: string; body: string; lang: string; created_at: string; expires_at: string };

// Comandos que carga el técnico (tabla share_snippets) para copiarlos en un equipo del cliente
// sin portapapeles compartido. Vencen solos (expires_at).
export function SnippetsPanel({ snippets }: { snippets: Snippet[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  if (!snippets.length) return null;

  const copy = async (s: Snippet) => {
    try {
      await navigator.clipboard.writeText(s.body);
      setCopied(s.id);
      setTimeout(() => setCopied(c => (c === s.id ? null : c)), 2000);
    } catch {
      // Sin permiso de portapapeles: seleccionar el texto para Ctrl+C
      const el = document.getElementById(`snip-${s.id}`);
      if (el) {
        const r = document.createRange(); r.selectNodeContents(el);
        const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
      }
    }
  };

  const fmt = (iso: string) => new Date(iso).toLocaleString('es-UY', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <section className="mb-6 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900">
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between px-4 py-3 text-left">
        <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">Comandos de soporte <span className="font-normal text-gray-400">({snippets.length})</span></span>
        <span className="text-xs text-gray-400">{open ? 'Ocultar' : 'Mostrar'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-4">
          {snippets.map(s => (
            <div key={s.id} className="min-w-0">
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{s.title}</div>
                  <div className="text-[11px] text-gray-400">{s.lang} · cargado {fmt(s.created_at)} · vence {fmt(s.expires_at)}</div>
                </div>
                <button onClick={() => copy(s)}
                  className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium bg-brand-accent/10 text-brand-accent hover:bg-brand-accent/20">
                  {copied === s.id ? 'Copiado ✓' : 'Copiar'}
                </button>
              </div>
              <pre id={`snip-${s.id}`} className="text-xs leading-relaxed bg-gray-50 dark:bg-gray-950 border border-gray-100 dark:border-gray-800 rounded-lg p-3 overflow-x-auto whitespace-pre font-mono text-gray-800 dark:text-gray-200">{s.body}</pre>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
