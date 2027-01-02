import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { MfaCodeForm } from './MfaCodeForm';

/** Entre la contraseña y el panel: pide el código de la aplicación del celular. */
export function MfaChallenge() {
  const { signOut, recheckMfa } = useAuth();
  const [error, setError] = useState('');

  const verify = async (code: string) => {
    setError('');
    const { data, error: listError } = await supabase.auth.mfa.listFactors();
    if (listError) { setError('No se pudo consultar. Probá de nuevo.'); return; }
    // Puede haber más de un equipo registrado: sirve el código de cualquiera
    for (const factor of data.totp) {
      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
      if (!verifyError) { await recheckMfa(); return; }
    }
    setError('El código no es correcto o ya venció. Probá con el siguiente.');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <ShieldCheck className="mb-3 h-8 w-8 text-cyan-600" />
        <h1 className="text-lg font-bold text-[#0B192C]">Código de verificación</h1>
        <p className="mb-4 mt-1 text-[13px] text-slate-500">Abrí la aplicación de códigos y escribí los 6 números.</p>
        <MfaCodeForm label="Entrar" onSubmit={verify} error={error} />
        <button onClick={signOut} className="mt-4 text-[13px] text-slate-500 hover:text-slate-800 hover:underline">
          Salir y entrar con otra cuenta
        </button>
      </div>
    </div>
  );
}
