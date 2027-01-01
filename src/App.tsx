import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './components/ui/ToastProvider';
import { OfflineBanner } from './components/OfflineBanner';
import { Navbar } from './components/Navbar';
import { LandingPage } from './pages/LandingPage';
import { RegisterPage } from './pages/RegisterPage';
import { ClientCreditHub } from './pages/ClientCreditHub';
import { StaffCashierPage } from './pages/StaffCashierPage';
import { AdminFinancePage } from './pages/AdminFinancePage';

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

  render() {
    if (this.state.hasError) {
      return (
        <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center gap-4 px-4 text-center">
          <h1 className="text-xl font-extrabold text-white">Algo se interrumpió al cambiar de vista</h1>
          <p className="text-sm text-[#94a3b8]">
            Tu sesión y tus datos están seguros. Toca el botón para continuar sin perder nada.
          </p>
          <button
            type="button"
            onClick={() => window.location.assign('/')}
            className="min-h-[48px] rounded-[14px] bg-[#f97316] px-6 text-sm font-extrabold text-slate-950"
          >
            Continuar
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

const AppShell: React.FC = () => {
  const { firebaseUser } = useAuth();
  const userKey = firebaseUser?.uid || 'anon';
  return (
    <div className="min-h-screen bg-[#090b10] text-[#f1f5f9]">
      <OfflineBanner />
      <Navbar />
      <AppErrorBoundary key={userKey}>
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
      </AppErrorBoundary>
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <ToastProvider>
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      </ToastProvider>
    </AuthProvider>
  );
};

export default App;
