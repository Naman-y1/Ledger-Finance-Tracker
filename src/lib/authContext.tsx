import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AuthUser, SupportedCurrency } from '@shared/types';
import { api } from './api';
import { clearOfflineCachedData } from './offlineCache';

interface AuthContextValue {
  user: AuthUser | null;
  authLoading: boolean;
  pendingRecoveryCodes: string[] | null;
  refreshAuth: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  signup: (username: string, password: string, currency: SupportedCurrency) => Promise<void>;
  resetPassword: (username: string, recoveryCode: string, newPassword: string) => Promise<number>;
  logout: () => Promise<void>;
  setUser: (user: AuthUser | null) => void;
  showRecoveryCodes: (codes: string[]) => void;
  acknowledgeRecoveryCodes: () => void;
  clearClientSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [pendingRecoveryCodes, setPendingRecoveryCodes] = useState<string[] | null>(null);

  const refreshAuth = useCallback(async () => {
    try {
      const res = await api.getMe();
      setUser(res.user);
    } catch {
      setUser(null);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const clearClientSession = useCallback(async () => {
    setUser(null);
    setPendingRecoveryCodes(null);
    await clearOfflineCachedData();
  }, []);

  // Automatically drop back to login and clear offline caches on unexpected 401
  useEffect(() => {
    const handleUnauthorized = () => {
      void clearClientSession();
    };
    window.addEventListener('ledger:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('ledger:unauthorized', handleUnauthorized);
  }, [clearClientSession]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await api.login({ username, password });
    setUser(res.user);
  }, []);

  const signup = useCallback(
    async (username: string, password: string, currency: SupportedCurrency) => {
      const res = await api.signup({ username, password, currency });
      setUser(res.user);
      setPendingRecoveryCodes(res.recoveryCodes);
    },
    []
  );

  const resetPassword = useCallback(
    async (username: string, recoveryCode: string, newPassword: string) => {
      const res = await api.resetPassword({ username, recoveryCode, newPassword });
      setUser(res.user);
      return res.remaining_recovery_codes;
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      await clearClientSession();
    }
  }, [clearClientSession]);

  const showRecoveryCodes = useCallback((codes: string[]) => {
    setPendingRecoveryCodes(codes);
  }, []);

  const acknowledgeRecoveryCodes = useCallback(() => {
    setPendingRecoveryCodes(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authLoading,
        pendingRecoveryCodes,
        refreshAuth,
        login,
        signup,
        resetPassword,
        logout,
        setUser,
        showRecoveryCodes,
        acknowledgeRecoveryCodes,
        clearClientSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
