import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, devAuth, setDevToken, setOnAuthLost, supabase, requiresPasswordSetup } from './api';

export const PROFILE_LABEL = { OWNER: 'Proprietário', MANAGER: 'Gerente', SELLER: 'Vendedor' } as const;
export type Session = {
  user_id: string; name: string; avatar?: string | null; email: string | null; username?: string | null; profile: keyof typeof PROFILE_LABEL; scope: 'STORE' | 'ASSIGNED';
  permissions: string[]; mfa_recent: boolean;
};
type Ctx = { session: Session | null; loading: boolean; needsPassword: boolean; reload: () => Promise<void>; signOut: () => Promise<void>; can: (p: string) => boolean };
const SessionContext = createContext<Ctx>(null as never);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    try {
      if (supabase) {
        const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (error) throw error;
        if (data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2') {
          setSession(null);
          return;
        }
      }
      const profile = await api.get<Session>('/api/v1/session');
      setNeedsPassword(await requiresPasswordSetup(profile.user_id));
      setSession(profile);
    } catch {
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);
  const signOut = useCallback(async () => {
    if (supabase) await supabase.auth.signOut();
    setDevToken(null);
    setSession(null);
  }, []);
  useEffect(() => {
    setOnAuthLost(() => setSession(null));
    void reload();
    let pending: number | undefined;
    const sub = supabase?.auth.onAuthStateChange(() => {
      window.clearTimeout(pending);
      pending = window.setTimeout(() => void reload(), 0);
    });
    return () => { window.clearTimeout(pending); sub?.data.subscription.unsubscribe(); };
  }, [reload]);
  const can = useCallback((p: string) => !!session?.permissions.includes(p), [session]);
  return <SessionContext.Provider value={{ session, loading, needsPassword, reload, signOut, can }}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);
export const isDevAuth = devAuth;
