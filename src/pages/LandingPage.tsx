import React, { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { ArrowRight, Award, CalendarCheck, ChevronLeft, ChevronRight, CreditCard, Dumbbell, HelpCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Button, Skeleton } from '../components/ui/Primitives';
import { BottomSheet } from '../components/ui/Overlays';
import { useToast } from '../components/ui/ToastProvider';

const HOW_IT_WORKS_CARDS = [
  {
    icon: CreditCard,
    title: '1. Entrena hoy, paga en 1 a 3 cuotas',
    body: 'Consulta tu línea disponible en USD y Bs a tasa oficial BCV. Elige tu plan de Alba Fitness y revisa el total exacto antes de confirmar.',
  },
  {
    icon: CalendarCheck,
    title: '2. Paga fácil y sube tu comprobante',
    body: 'Copia los datos bancarios con un toque, paga una o varias cuotas juntas y recibe tu comprobante oficial al confirmarse.',
  },
  {
    icon: Award,
    title: '3. Sube de Bronce a Platino',
    body: 'Cada pago puntual suma puntos reales, aumenta tu cupo disponible y desbloquea mejores beneficios en Alba Fitness.',
  },
];

export const LandingPage: React.FC = () => {
  const { firebaseUser, profile, loading, signingIn, authError, clearAuthError, effectiveRole, signInWithGoogle } = useAuth();
  const toast = useToast();
  const [howOpen, setHowOpen] = useState(false);
  const [cardIdx, setCardIdx] = useState(0);

  if (loading || signingIn) {
    return (
      <main className="mx-auto flex min-h-[65vh] max-w-md flex-col items-center justify-center space-y-4 px-4 py-16 text-center">
        <Skeleton className="h-14 w-14 mx-auto rounded-2xl" />
        <p className="text-base font-extrabold text-white">Entrando…</p>
        <Skeleton className="h-10 w-3/4 mx-auto" />
        <Skeleton className="h-12 w-full" />
      </main>
    );
  }

  if (firebaseUser) {
    if (effectiveRole === 'owner') return <Navigate to="/admin/finance" replace />;
    if (effectiveRole === 'staff') return <Navigate to="/staff/caja" replace />;
    if (!profile) return <Navigate to="/registro" replace />;
    return <Navigate to="/mi-credito" replace />;
  }

  const handleLogin = async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      toast.error('No se pudo iniciar sesión', err instanceof Error ? err.message : 'Intenta nuevamente.');
    }
  };

  const activeCard = HOW_IT_WORKS_CARDS[cardIdx];
  const CardIcon = activeCard.icon;

  return (
    <main className="mx-auto flex min-h-[calc(100vh-72px)] max-w-md flex-col items-center justify-center px-5 py-12 text-center">
      <div className="animate-alba-card w-full space-y-6 rounded-[24px] border border-[#1e293b] bg-[#0f172a] p-7 shadow-2xl">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-[#f97316] to-[#d97706] shadow-xl shadow-orange-500/25">
          <Dumbbell className="h-8 w-8 text-slate-950" />
        </div>

        <div className="space-y-2">
          <h1 className="text-3xl font-extrabold tracking-tight text-[#f1f5f9]">Alba Finance</h1>
          <p className="text-sm text-[#94a3b8]">
            Tu línea de crédito inteligente, pagos claros a tasa oficial BCV y control financiero exclusivo para Alba Fitness.
          </p>
        </div>

        {authError && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-3 text-left text-xs text-rose-200"
          >
            <p className="font-bold">No pudimos completar el acceso</p>
            <p className="mt-1 break-words">{authError}</p>
            <button
              type="button"
              onClick={clearAuthError}
              className="mt-2 text-[11px] font-bold text-rose-300 underline"
            >
              Cerrar aviso
            </button>
          </div>
        )}

        <Button
          type="button"
          variant="primary"
          loading={signingIn}
          onClick={handleLogin}
          className="w-full"
        >
          <span>Entrar con Google</span>
          <ArrowRight className="h-4 w-4" />
        </Button>

        <button
          type="button"
          onClick={() => {
            setCardIdx(0);
            setHowOpen(true);
          }}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-sm font-semibold text-orange-400 hover:text-orange-300"
        >
          <HelpCircle className="h-4 w-4" />
          <span>¿Cómo funciona?</span>
        </button>
      </div>

      <BottomSheet open={howOpen} onClose={() => setHowOpen(false)} title="¿Cómo funciona Alba Finance?">
        <div className="space-y-5 text-left">
          <div className="rounded-[20px] border border-[#1e293b] bg-[#090b10] p-5">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-orange-500/15 text-orange-400">
              <CardIcon className="h-5 w-5" />
            </div>
            <h4 className="text-base font-extrabold text-white">{activeCard.title}</h4>
            <p className="mt-1.5 text-sm text-[#94a3b8]">{activeCard.body}</p>
          </div>

          <div className="flex items-center justify-between">
            <div className="flex gap-1.5">
              {HOW_IT_WORKS_CARDS.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  aria-label={`Tarjeta ${i + 1}`}
                  onClick={() => setCardIdx(i)}
                  className={`h-2 rounded-full transition-all ${
                    i === cardIdx ? 'w-6 bg-[#f97316]' : 'w-2 bg-slate-700'
                  }`}
                />
              ))}
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={cardIdx === 0}
                onClick={() => setCardIdx((i) => Math.max(0, i - 1))}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              {cardIdx < HOW_IT_WORKS_CARDS.length - 1 ? (
                <Button type="button" variant="primary" size="sm" onClick={() => setCardIdx((i) => i + 1)}>
                  <span>Siguiente</span>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setHowOpen(false);
                    handleLogin();
                  }}
                >
                  Entrar con Google
                </Button>
              )}
            </div>
          </div>
        </div>
      </BottomSheet>
    </main>
  );
};
