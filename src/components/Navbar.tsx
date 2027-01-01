import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { BookOpen, Dumbbell, LogOut, RefreshCw, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { NotificationBell } from './NotificationBell';
import { CoachMark, type CoachStep } from './ui/Overlays';
import { useToast } from './ui/ToastProvider';

const ROLE_TUTORIALS: Record<string, CoachStep[]> = {
  client: [
    { title: 'Tu línea Alba Credit', body: 'En Inicio ves cuánto cupo tienes disponible, cuánto has usado y tu próximo vencimiento en USD y Bs (tasa oficial BCV).', highlight: 'Toca la tarjeta de línea para ver niveles y beneficios.' },
    { title: 'Pagar o adelantar cuotas', body: 'El botón naranja central Pagar te guía en 4 pasos: elegir cuotas (incluso varias o liquidar todo), copiar datos bancarios, subir comprobante y confirmar.' },
    { title: 'Calendario y nivel', body: 'En Crédito → Calendario ves cada mes con puntos verde, ámbar y rojo. Pagar a tiempo sube tu nivel de Bronce a Platino.' },
  ],
  staff: [
    { title: 'Abre tu caja al iniciar turno', body: 'En Inicio abre la caja registrando el fondo inicial antes de cobrar o vender.' },
    { title: 'Venta rápida en 2 toques', body: 'Usa el botón central ➕ Registrar para ventas de contado, ventas a crédito o abonos desde el catálogo de servicios.' },
    { title: 'Cobros, promesas y cierre', body: 'En Cobros verificas comprobantes y registras promesas de pago. Al finalizar, cierra tu turno con conteo por método.' },
  ],
  owner: [
    { title: 'Resumen y alertas clave', body: 'Ves dinero real en caja separado de cuentas por cobrar, variaciones por período y la bandeja "Requiere tu atención".' },
    { title: 'Aprobaciones centralizadas', body: 'Todas las solicitudes de crédito, KYC, prórrogas y condonaciones se revisan con rastro desde Cartera → Aprobaciones.' },
    { title: 'Conciliación, proyección y configuración', body: 'Importa extractos bancarios CSV en Pagos, revisa escenarios de cobro (100/80/60%) en Caja y edita tu catálogo de servicios en Configuración.' },
  ],
};

export const Navbar: React.FC = () => {
  const { firebaseUser, profile, effectiveRole, logout, switchAccount } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);

  const pageTitle = (() => {
    if (location.pathname.startsWith('/admin')) return 'Alba Finance · Administración';
    if (location.pathname.startsWith('/staff')) return 'Alba Finance · Caja';
    if (location.pathname.startsWith('/mi-credito')) return 'Alba Credit';
    if (location.pathname.startsWith('/registro')) return 'Registro y verificación';
    return 'Alba Finance';
  })();

  const homePath =
    effectiveRole === 'owner'
      ? '/admin/finance'
      : effectiveRole === 'staff'
        ? '/staff/caja'
        : firebaseUser
          ? '/mi-credito'
          : '/';

  const initials = (profile?.fullName || firebaseUser?.displayName || firebaseUser?.email || 'AF')
    .split(' ')
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleSwitch = async () => {
    setMenuOpen(false);
    try {
      const nextUser = await switchAccount();
      if (nextUser) {
        navigate('/', { replace: true });
        toast.success('Cuenta cambiada', `Sesión iniciada como ${nextUser.email || 'usuario'}.`);
      }
    } catch {
      toast.error('No se pudo cambiar de cuenta');
    }
  };

  const handleLogout = async () => {
    setMenuOpen(false);
    await logout();
    navigate('/');
    toast.info('Sesión cerrada');
  };

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-[#1e293b] bg-[#090b10]/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <Link to={homePath} className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#f97316] to-[#d97706] shadow-lg shadow-orange-500/20">
              <Dumbbell className="h-5 w-5 text-slate-950" />
            </div>
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-extrabold text-[#f1f5f9]">{pageTitle}</p>
              <p className="truncate text-[11px] font-medium text-[#94a3b8]">Alba Fitness</p>
            </div>
          </Link>

          {firebaseUser && (
            <div className="flex items-center gap-2">
              <NotificationBell />
              <div className="relative">
                <button
                  type="button"
                  aria-label="Menú de cuenta"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((o) => !o)}
                  className="press-scale flex h-11 items-center gap-2 rounded-xl border border-[#1e293b] bg-[#0f172a] px-2.5 text-xs font-bold text-white hover:border-[#334155]"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#f97316] to-[#d97706] text-[11px] font-extrabold text-slate-950">
                    {initials}
                  </span>
                  <span className="hidden max-w-[120px] truncate sm:inline">
                    {profile?.fullName?.split(' ')[0] || firebaseUser.email?.split('@')[0]}
                  </span>
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    className="animate-alba-sheet absolute right-0 z-50 mt-2 w-56 overflow-hidden rounded-[20px] border border-[#334155] bg-[#0f172a] p-1.5 shadow-2xl"
                  >
                    <div className="border-b border-[#1e293b] px-3 py-2 text-xs">
                      <p className="truncate font-bold text-white">{profile?.fullName || firebaseUser.displayName || 'Usuario'}</p>
                      <p className="truncate text-[11px] text-[#94a3b8]">{firebaseUser.email}</p>
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        navigate(homePath);
                      }}
                      className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                    >
                      <User className="h-4 w-4 text-orange-400" />
                      <span>Mi perfil</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setTutorialOpen(true);
                      }}
                      className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                    >
                      <BookOpen className="h-4 w-4 text-orange-400" />
                      <span>Ver tutorial</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleSwitch}
                      className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                    >
                      <RefreshCw className="h-4 w-4 text-slate-400" />
                      <span>Cambiar cuenta</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleLogout}
                      className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-semibold text-rose-300 hover:bg-rose-500/10"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>Salir</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </header>

      <CoachMark
        open={tutorialOpen}
        steps={ROLE_TUTORIALS[effectiveRole] || ROLE_TUTORIALS.client}
        onFinish={() => setTutorialOpen(false)}
      />
    </>
  );
};
