import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { MfaCodeForm } from './MfaCodeForm';

type Factor = { id: string; friendly_name?: string; created_at: string };
type Enrolling = { id: string; qr: string; secret: string };

const day = (iso: string) => new Date(iso).toLocaleDateString('es-UY', { timeZone: 'America/Montevideo' });

/** Activar o sacar el segundo factor (aplicación de códigos) de la propia cuenta. */
export function MfaSettings() {
  const [factors, setFactors] = useState<Factor[] | null>(null);
  const [enrolling, setEnrolling] = useState<Enrolling | null>(null);
  const [error, setError] = useState('');

  const load = async () => {
    const { data, error: e } = await supabase.auth.mfa.listFactors();
    if (e) setError('No se pudo consultar el segundo factor.');
    else setFactors(data.totp);
  };
  useEffect(() => { load(); }, []);

  const start = async () => {
    setError('');
    // Un intento anterior sin terminar no deja empezar otro
    const { data: current } = await supabase.auth.mfa.listFactors();
    for (const f of current?.all ?? []) if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data, error: e } = await supabase.auth.mfa.enroll({
      factorType: 'totp', issuer: 'Portal Cenas IT', friendlyName: `Códigos ${new Date().toISOString().slice(0, 16)}`,
    });
    if (e) { setError(`No se pudo empezar: ${e.message}`); return; }
    setEnrolling({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  };

  const confirmCode = async (code: string) => {
    if (!enrolling) return;
    setError('');
    const { error: e } = await supabase.auth.mfa.challengeAndVerify({ factorId: enrolling.id, code });
    if (e) { setError('El código no es correcto o ya venció. Probá con el siguiente.'); return; }
    setEnrolling(null);
    await load();
  };

  const cancel = async () => {
    if (enrolling) await supabase.auth.mfa.unenroll({ factorId: enrolling.id });
    setEnrolling(null);
    setError('');
  };

  const remove = async (f: Factor) => {
    if (!confirm('¿Sacar el segundo factor? Para entrar va a alcanzar con la contraseña.')) return;
    const { error: e } = await supabase.auth.mfa.unenroll({ factorId: f.id });
    if (e) { setError(`No se pudo sacar: ${e.message}`); return; }
    await supabase.auth.refreshSession();
    await load();
  };

  const active = (factors?.length ?? 0) > 0;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <ShieldCheck className={`h-4 w-4 ${active ? 'text-emerald-600' : 'text-slate-400'}`} /> Segundo factor para entrar
      </h3>
      <p className="mt-1 text-[13px] text-slate-500">
        {active
          ? 'Activado: después de la contraseña se pide un código del celular.'
          : 'Además de la contraseña, pide un código de una aplicación (Bitwarden, Google Authenticator).'}
      </p>

      {factors?.map(f => (
        <div key={f.id} className="mt-3 flex items-center justify-between gap-3 text-[13px] text-slate-700">
          <span>Activado el {day(f.created_at)}</span>
          <button onClick={() => remove(f)} className="text-red-700 hover:underline">Sacar</button>
        </div>
      ))}

      {enrolling ? (
        <div className="mt-4 max-w-sm space-y-4">
          <p className="text-[13px] text-slate-700">
            1. Escaneá el código o copiá la clave en la aplicación. <strong>Guardá también la clave en Bitwarden</strong>: si perdés el celular, es la forma de volver a entrar.
          </p>
          <img src={enrolling.qr} alt="Código QR del segundo factor" className="h-44 w-44 rounded-xl border border-slate-200 bg-white p-2" />
          <code className="block select-all break-all rounded-xl bg-slate-100 px-3 py-2 text-[13px] text-slate-800">{enrolling.secret}</code>
          <p className="text-[13px] text-slate-700">2. Escribí el código de 6 números que muestra:</p>
          <MfaCodeForm label="Activar" onSubmit={confirmCode} error={error} />
          <button onClick={cancel} className="text-[13px] text-slate-500 hover:underline">Cancelar</button>
        </div>
      ) : (
        <>
          {error && <p role="alert" className="mt-3 text-[13px] text-red-700">{error}</p>}
          {factors && !active && (
            <button onClick={start} className="mt-4 rounded-xl bg-[#0B192C] px-4 py-2 text-[13px] font-medium text-white hover:bg-slate-800">Activar</button>
          )}
        </>
      )}
    </div>
  );
}
