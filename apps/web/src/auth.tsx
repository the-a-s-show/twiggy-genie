import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { UNAUTHORIZED_EVENT, api, tokenStore, type ProfileInput } from "./lib/api";
import type { User } from "./lib/types";

interface AuthState {
  user: User | null;
  /** True while restoring a session from a stored token. */
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (input: { email: string; password: string; name: string } & ProfileInput) => Promise<void>;
  logout: () => void;
  updateProfile: (input: ProfileInput) => Promise<void>;
  /** Deletes the account and everything stored with it, then signs out. */
  deleteAccount: (password: string) => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(() => tokenStore.get() !== null);

  const logout = useCallback(() => {
    tokenStore.clear();
    setUser(null);
  }, []);

  // Restore the session from a stored token.
  useEffect(() => {
    if (!tokenStore.get()) return;
    api
      .me()
      .then(({ user }) => setUser(user))
      .catch(() => tokenStore.clear())
      .finally(() => setLoading(false));
  }, []);

  // Any 401 (expired token, deleted user) signs out.
  useEffect(() => {
    window.addEventListener(UNAUTHORIZED_EVENT, logout);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, logout);
  }, [logout]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      logout,
      login: async (email, password) => {
        const { token, user } = await api.login(email, password);
        tokenStore.set(token);
        setUser(user);
      },
      signup: async (input) => {
        const { token, user } = await api.signup(input);
        tokenStore.set(token);
        setUser(user);
      },
      updateProfile: async (input) => {
        const { user } = await api.updateProfile(input);
        setUser(user);
      },
      deleteAccount: async (password) => {
        await api.deleteAccount(password);
        localStorage.removeItem("twiggy.guestName");
        logout();
      },
    }),
    [user, loading, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
