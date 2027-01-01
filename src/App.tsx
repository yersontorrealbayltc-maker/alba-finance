import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { Navbar } from './components/Navbar';
import { LandingPage } from './pages/LandingPage';
import { RegisterPage } from './pages/RegisterPage';
import { ClientAccountPage } from './pages/ClientAccountPage';
import { ClientCreditHub } from './pages/ClientCreditHub';
import { StaffCashierPage } from './pages/StaffCashierPage';
import { AdminFinancePage } from './pages/AdminFinancePage';

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <BrowserRouter>
        <div className="min-h-screen bg-[#090b10] text-slate-100">
          <Navbar />
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/registro" element={<RegisterPage />} />
            <Route path="/mi-cuenta" element={<ClientAccountPage />} />
            <Route path="/mi-credito" element={<ClientCreditHub />} />
            <Route path="/staff/caja" element={<StaffCashierPage />} />
            <Route path="/admin/finance" element={<AdminFinancePage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
};

export default App;
