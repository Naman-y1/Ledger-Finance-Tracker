import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AuthUser, SupportedCurrency } from '@shared/types';
import { api } from './api';
import { clearOfflineCachedData } from './offlineCache';

export interface LoginStepResult {
  requires2fa: boolean;
  challengeToken?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  authLoading: boolean;
  pendingRecoveryCodes: string[] | null;
  refreshAuth: () => Promise<void>;
  login: (identifier: string, password: string) => Promise<LoginStepResult>;
  verify2faLogin: (
    challengeToken: string,
    code: string
  ) => Promise<{ usedRecoveryCode: boolean }>;
  signup: (
    username: string,
    email: string,
    password: string,
    currency: SupportedCurrency
  ) => Promise<void>;
  resetPassword: (
    identifier: string,
    recoveryCode: string,
    newPassword: string
  ) => Promise<number>;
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

  const login = useCallback(
    async (identifier: string, password: string): Promise<LoginStepResult> => {
      const res = await api.login({ identifier, password });
      if (res.requires_2fa && res.challenge_token) {
        return { requires2fa: true, challengeToken: res.challenge_token };
      }
      if (res.user) {
        setUser(res.user);
      }
      return { requires2fa: false };
    },
    []
  );

  const verify2faLogin = useCallback(async (challengeToken: string, code: string) => {
    const res = await api.verify2faLogin({ challenge_token: challengeToken, code });
    setUser(res.user);
    return { usedRecoveryCode: res.used_recovery_code };
  }, []);

  const signup = useCallback(
    async (username: string, email: string, password: string, currency: SupportedCurrency) => {
      const res = await api.signup({ username, email, password, currency });
      setUser(res.user);
      setPendingRecoveryCodes(res.recoveryCodes);
    },
    []
  );

  const resetPassword = useCallback(
    async (identifier: string, recoveryCode: string, newPassword: string) => {
      const res = await api.resetPassword({ identifier, recoveryCode, newPassword });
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
        verify2faLogin,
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
