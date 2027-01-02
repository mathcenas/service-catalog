import { useState } from 'react';

export function MfaCodeForm({ label, onSubmit, error }: { label: string; onSubmit: (code: string) => Promise<void>; error: string }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await onSubmit(code); } finally { setBusy(false); setCode(''); }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <input
        value={code}
        onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        inputMode="numeric" autoComplete="one-time-code" autoFocus aria-label="Código de 6 números" placeholder="000000"
        className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-center font-mono text-xl tracking-[0.4em] text-slate-900 outline-none focus:border-cyan-600 focus:ring-1 focus:ring-cyan-600"
      />
      {error && <p role="alert" className="text-[13px] text-red-700">{error}</p>}
      <button
        type="submit" disabled={busy || code.length !== 6}
        className="w-full rounded-xl bg-[#0B192C] px-4 py-2.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
      >
        {busy ? 'Verificando…' : label}
      </button>
    </form>
  );
}
