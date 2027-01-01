import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeftRight,
  CreditCard,
  Dumbbell,
  LogOut,
  ShieldCheck,
  Store,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { NotificationBell } from './NotificationBell';

export const Navbar: React.FC = () => {
  const { firebaseUser, profile, effectiveRole, logout, switchAccount } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [switching, setSwitching] = useState(false);

  const isActive = (path: string) => location.pathname === path;

  const handleLogout = async () => {
    await logout();
    navigate('/', { replace: true });
  };

  const handleSwitchAccount = async () => {
    setSwitching(true);
    try {
      const nextUser = await switchAccount();
      if (nextUser) {
        navigate('/', { replace: true });
      }
    } finally {
      setSwitching(false);
    }
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
        <Link to="/" className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 text-slate-950 shadow-lg shadow-orange-500/20">
            <Dumbbell className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-extrabold tracking-tight text-white">Alba Finance</span>
              <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-orange-400">
                Alba Fitness
              </span>
            </div>
            <p className="text-[11px] text-slate-400">Fiados inteligentes y control financiero</p>
          </div>
        </Link>

        {firebaseUser && (
          <nav className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {effectiveRole === 'client' && (
              <>
                <Link
                  to="/mi-cuenta"
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                    isActive('/mi-cuenta')
                      ? 'bg-orange-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800/80'
                  }`}
                >
                  <Wallet className="h-4 w-4" />
                  <span>Mi cuenta</span>
                </Link>
                <Link
                  to="/mi-credito"
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                    isActive('/mi-credito')
                      ? 'bg-orange-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800/80'
                  }`}
                >
                  <CreditCard className="h-4 w-4" />
                  <span>Mi crédito</span>
                </Link>
              </>
            )}

            {(effectiveRole === 'staff' || effectiveRole === 'owner') && (
              <Link
                to="/staff/caja"
                className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                  isActive('/staff/caja')
                    ? 'bg-orange-500 text-slate-950'
                    : 'text-slate-300 hover:bg-slate-800/80'
                }`}
              >
                <Store className="h-4 w-4" />
                <span className="hidden sm:inline">Caja y Fiados</span>
                <span className="sm:hidden">Caja</span>
              </Link>
            )}

            {effectiveRole === 'owner' && (
              <Link
                to="/admin/finance"
                className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                  isActive('/admin/finance')
                    ? 'bg-orange-500 text-slate-950'
                    : 'text-slate-300 hover:bg-slate-800/80'
                }`}
              >
                <ShieldCheck className="h-4 w-4" />
                <span className="hidden sm:inline">Alba Finance</span>
                <span className="sm:hidden">Admin</span>
              </Link>
            )}

            <div className="ml-1 hidden items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-1.5 md:flex">
              <UserCheck className="h-3.5 w-3.5 text-orange-400" />
              <div className="text-left">
                <p className="max-w-[140px] truncate text-xs font-semibold text-slate-200">
                  {profile?.fullName || firebaseUser.displayName || firebaseUser.email}
                </p>
                <p className="text-[10px] uppercase tracking-wider text-slate-400">
                  {effectiveRole === 'owner' ? 'Dueño' : effectiveRole === 'staff' ? 'Encargado' : 'Cliente'}
                </p>
              </div>
            </div>

            <NotificationBell />

            <button
              type="button"
              disabled={switching}
              onClick={handleSwitchAccount}
              title="Cerrar sesión y abrir con otra cuenta de Google"
              className="flex items-center gap-1.5 rounded-xl border border-orange-500/35 bg-orange-500/10 px-3 py-2 text-xs font-semibold text-orange-300 transition hover:bg-orange-500/20 disabled:opacity-50"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              <span>{switching ? 'Cambiando...' : 'Cambiar cuenta'}</span>
            </button>

            <button
              type="button"
              onClick={handleLogout}
              title="Cerrar sesión"
              className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Salir</span>
            </button>
          </nav>
        )}
      </div>
    </header>
  );
};
