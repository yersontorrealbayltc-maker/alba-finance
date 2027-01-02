import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './components/ui/ToastProvider';
import { OfflineBanner } from './components/OfflineBanner';
import { Navbar } from './components/Navbar';

// Carga diferida por pantalla (code splitting) para acelerar el inicio en móvil 360px
const LandingPage = lazy(() =>
  import('./pages/LandingPage').then((m) => ({ default: m.LandingPage }))
);
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage').then((m) => ({ default: m.RegisterPage }))
);
const ClientCreditHub = lazy(() =>
  import('./pages/ClientCreditHub').then((m) => ({ default: m.ClientCreditHub }))
);
const StaffCashierPage = lazy(() =>
  import('./pages/StaffCashierPage').then((m) => ({ default: m.StaffCashierPage }))
);
const AdminFinancePage = lazy(() =>
  import('./pages/AdminFinancePage').then((m) => ({ default: m.AdminFinancePage }))
);

const ScreenFallback: React.FC = () => (
  <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
    <div className="h-9 w-9 animate-spin rounded-full border-2 border-[#f97316] border-t-transparent" />
    <p className="text-sm font-bold text-white">Cargando pantalla…</p>
  </main>
);

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Log strictly non-sensitive diagnostics (no emails, tokens, cedulas, or balances)
    console.error('[AlbaFinance ErrorBoundary]', {
      name: error?.name || 'Error',
      message: error?.message || 'Unexpected render error',
      componentStack: (info?.componentStack || '').slice(0, 500),
    });
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center gap-4 px-4 text-center">
          <h1 className="text-xl font-extrabold text-white">Algo salió mal en esta pantalla</h1>
          <p className="text-sm text-[#94a3b8]">
            Tu sesión y tus datos están seguros. Toca Recargar para continuar.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-[48px] rounded-[14px] bg-[#f97316] px-6 text-sm font-extrabold text-slate-950"
          >
            Recargar
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

const AppShell: React.FC = () => {
  const { firebaseUser, loading, signingIn } = useAuth();
  const userKey = firebaseUser?.uid || 'anon';
  return (
    <div className="min-h-screen bg-[#090b10] text-[#f1f5f9]">
      <OfflineBanner />
      <Navbar />
      <AppErrorBoundary key={userKey}>
        {loading || signingIn ? (
          <main className="mx-auto flex min-h-[65vh] max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
            <div className="h-10 w-10 animate-spin rounded-full border-2 border-[#f97316] border-t-transparent" />
            <p className="text-base font-extrabold text-white">Entrando…</p>
            <p className="text-xs text-[#94a3b8]">Cargando tu cuenta de Alba Fitness</p>
          </main>
        ) : (
          <Suspense fallback={<ScreenFallback />}>
            <Routes key={userKey}>
              <Route path="/" element={<LandingPage />} />
              <Route path="/registro" element={<RegisterPage />} />
              {/* Unified client area: /mi-cuenta permanently redirects to /mi-credito */}
              <Route path="/mi-cuenta" element={<Navigate to="/mi-credito" replace />} />
              <Route path="/mi-credito" element={<ClientCreditHub />} />
              <Route path="/staff/caja" element={<StaffCashierPage />} />
              <Route path="/admin/finance" element={<AdminFinancePage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        )}
      </AppErrorBoundary>
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <AppErrorBoundary>
      <AuthProvider>
        <ToastProvider>
          <BrowserRouter>
            <AppShell />
          </BrowserRouter>
        </ToastProvider>
      </AuthProvider>
    </AppErrorBoundary>
  );
};

export default App;
