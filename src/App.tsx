import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ToastProvider } from './components/ui/ToastProvider';
import { OfflineBanner } from './components/OfflineBanner';
import { Navbar } from './components/Navbar';
import { LandingPage } from './pages/LandingPage';
import { RegisterPage } from './pages/RegisterPage';
import { ClientCreditHub } from './pages/ClientCreditHub';
import { StaffCashierPage } from './pages/StaffCashierPage';
import { AdminFinancePage } from './pages/AdminFinancePage';

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <ToastProvider>
        <BrowserRouter>
          <div className="min-h-screen bg-[#090b10] text-[#f1f5f9]">
            <OfflineBanner />
            <Navbar />
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/registro" element={<RegisterPage />} />
              {/* Unified client area: /mi-cuenta permanently redirects to /mi-credito */}
              <Route path="/mi-cuenta" element={<Navigate to="/mi-credito" replace />} />
              <Route path="/mi-credito" element={<ClientCreditHub />} />
              <Route path="/staff/caja" element={<StaffCashierPage />} />
              <Route path="/admin/finance" element={<AdminFinancePage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </BrowserRouter>
      </ToastProvider>
    </AuthProvider>
  );
};

export default App;
