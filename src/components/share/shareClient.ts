import { createContext } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

// Cliente supabase del portal (manda x-share-token); lo usan los modales que consultan por su cuenta.
export const ShareClientContext = createContext<SupabaseClient | undefined>(undefined);
