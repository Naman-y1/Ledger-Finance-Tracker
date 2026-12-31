import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ThemeProvider } from './lib/theme';
import { ToastProvider } from './lib/toast';
import { AuthProvider, useAuth } from './lib/authContext';
import { LedgerProvider } from './lib/ledgerContext';
import { Layout } from './components/Layout';
import { TransactionModal } from './components/TransactionModal';
import { RecoveryCodesModal } from './components/RecoveryCodesModal';
import { HomePage } from './pages/HomePage';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { AccountsPage } from './pages/AccountsPage';
import { BudgetsPage } from './pages/BudgetsPage';
import { RecurringPage } from './pages/RecurringPage';
import { GoalsPage } from './pages/GoalsPage';
import { ReportsPage } from './pages/ReportsPage';
import { ImportPage } from './pages/ImportPage';

function ProtectedShell({ children }: { children: React.ReactNode }) {
  const { user, authLoading } = useAuth();
  const location = useLocation();

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--text-secondary)] text-sm">
        <div className="flex items-center gap-2.5">
          <div className="h-2 w-2 rounded-full bg-[var(--accent)]" />
          <span>Checking session...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }

  return (
    <LedgerProvider>
      <Layout>{children}</Layout>
      <TransactionModal />
      <RecoveryCodesModal />
    </LedgerProvider>
  );
}

function GuestOnlyAuth({ mode }: { mode: 'login' | 'signup' | 'reset' }) {
  const { user, authLoading } = useAuth();

  if (!authLoading && user) {
    return <Navigate to="/dashboard" replace />;
  }

  return <AuthPage initialMode={mode} />;
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <BrowserRouter>
          <AuthProvider>
            <Routes>
              {/* Public home page — always accessible without logging in */}
              <Route path="/" element={<HomePage />} />

              {/* Dedicated auth pages */}
              <Route path="/login" element={<GuestOnlyAuth mode="login" />} />
              <Route path="/signup" element={<GuestOnlyAuth mode="signup" />} />
              <Route path="/reset-password" element={<GuestOnlyAuth mode="reset" />} />

              {/* Protected tracker pages */}
              <Route
                path="/dashboard"
                element={
                  <ProtectedShell>
                    <DashboardPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/transactions"
                element={
                  <ProtectedShell>
                    <TransactionsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/accounts"
                element={
                  <ProtectedShell>
                    <AccountsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/budgets"
                element={
                  <ProtectedShell>
                    <BudgetsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/recurring"
                element={
                  <ProtectedShell>
                    <RecurringPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/goals"
                element={
                  <ProtectedShell>
                    <GoalsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/reports"
                element={
                  <ProtectedShell>
                    <ReportsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/import"
                element={
                  <ProtectedShell>
                    <ImportPage />
                  </ProtectedShell>
                }
              />

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </AuthProvider>
        </BrowserRouter>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
