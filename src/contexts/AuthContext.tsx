import { createContext, useContext, useEffect, useState } from 'react';
import { User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

type AuthContextType = {
  user: User | null;
  loading: boolean;
  /** Entró con la contraseña pero falta el código del segundo factor */
  mfaPending: boolean;
  recheckMfa: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<{ error: any }>;
  signUp: (email: string, password: string) => Promise<{ error: any }>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

async function needsMfaCode(): Promise<boolean> {
  const { data: level } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (!level?.currentLevel || level.currentLevel === 'aal2') return false;
  // Del servidor: pudo activarse desde otro equipo con esta sesión ya abierta
  const { data: factors, error } = await supabase.auth.mfa.listFactors();
  return error ? level.nextLevel === 'aal2' : factors.totp.length > 0;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [mfaPending, setMfaPending] = useState(false);

  const recheckMfa = async () => setMfaPending(await needsMfaCode().catch(() => false));

  useEffect(() => {
    // Primero se sabe si falta el código y después se muestra algo: así el panel no asoma ni consulta antes
    const apply = async (next: User | null) => {
      if (next) await recheckMfa(); else setMfaPending(false);
      setUser(next);
    };

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      await apply(session?.user ?? null);
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      // Fuera del callback: llamar a supabase.auth acá adentro lo deja trabado
      setTimeout(() => { apply(session?.user ?? null); }, 0);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error };
  };

  const signUp = async (email: string, password: string) => {
    const { error } = await supabase.auth.signUp({ email, password });
    return { error };
  };

  const signOut = async () => {
    await supabase.auth.signOut();
  };

  return (
    <AuthContext.Provider value={{ user, loading, mfaPending, recheckMfa, signIn, signUp, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
