import React from 'react';
import { Navigate } from 'react-router-dom';
import {
  ArrowRight,
  Award,
  CalendarClock,
  CheckCircle2,
  Dumbbell,
  ExternalLink,
  ShieldCheck,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const LandingPage: React.FC = () => {
  const {
    firebaseUser,
    profile,
    loading,
    authError,
    needsExternalBrowser,
    standaloneUrl,
    effectiveRole,
    signInWithGoogle,
  } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
      </div>
    );
  }

  if (firebaseUser) {
    if (effectiveRole === 'owner') return <Navigate to="/admin/finance" replace />;
    if (effectiveRole === 'staff') return <Navigate to="/staff/caja" replace />;
    if (!profile) return <Navigate to="/registro" replace />;
    return <Navigate to="/mi-cuenta" replace />;
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:py-16">
      <div className="grid items-center gap-10 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/30 bg-orange-500/10 px-3.5 py-1.5 text-xs font-semibold text-orange-300">
            <Sparkles className="h-3.5 w-3.5" />
            Exclusivo para miembros de Alba Fitness
          </div>

          <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-5xl lg:leading-[1.1]">
            Entrena hoy en{' '}
            <span className="bg-gradient-to-r from-orange-400 to-amber-300 bg-clip-text text-transparent">
              Alba Fitness
            </span>{' '}
            y paga después con tu reputación.
          </h1>

          <p className="max-w-xl text-base leading-relaxed text-slate-300">
            Registra tu cuenta verificada con tu identificación y selfie, construye tu historial de pagos
            puntuales y desbloquea crédito inteligente para tus sesiones, semanas o mensualidades.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={signInWithGoogle}
              className="inline-flex items-center gap-2.5 rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 px-6 py-3.5 text-sm font-bold text-slate-950 shadow-lg shadow-orange-500/25 transition hover:brightness-110 active:scale-[0.99]"
            >
              <span>Continuar con Google</span>
              <ArrowRight className="h-4 w-4" />
            </button>

            {needsExternalBrowser && (
              <a
                href={standaloneUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-2xl border border-orange-400/50 bg-orange-500/10 px-5 py-3.5 text-sm font-semibold text-orange-200 transition hover:bg-orange-500/20"
              >
                <ExternalLink className="h-4 w-4" />
                <span>Abrir en el navegador para iniciar sesión</span>
              </a>
            )}
          </div>

          {authError && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
            >
              {authError}
            </div>
          )}

          <div className="grid grid-cols-3 gap-3 pt-4">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs font-medium text-slate-400">Por sesión</p>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">$1.50</p>
              <p className="mt-0.5 text-[11px] text-slate-500">Tarifa normal</p>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs font-medium text-slate-400">Por semana</p>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">$5.00</p>
              <p className="mt-0.5 text-[11px] text-slate-500">Acceso semanal</p>
            </div>
            <div className="rounded-2xl border border-orange-500/30 bg-orange-500/10 p-4">
              <p className="text-xs font-medium text-orange-300">Por mes</p>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">$18.00</p>
              <p className="mt-0.5 text-[11px] text-orange-200/70">Plan mensual</p>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5">
          <div className="relative overflow-hidden rounded-3xl border border-slate-800 bg-gradient-to-b from-slate-900 to-slate-950 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-500/20 text-orange-400">
                  <Wallet className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-xs font-semibold text-white">Mi cuenta Alba Fitness</p>
                  <p className="text-[11px] text-slate-400">Vista previa de tu crédito</p>
                </div>
              </div>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                Activa
              </span>
            </div>

            <div className="mt-6 grid grid-cols-2 gap-4 rounded-2xl border border-slate-800/90 bg-slate-950/70 p-4">
              <div>
                <p className="text-[11px] text-slate-400">Saldo pendiente</p>
                <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">$3.00</p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">Crédito disponible</p>
                <p className="mt-1 text-2xl font-extrabold text-emerald-400 tabular-nums">$2.00</p>
              </div>
            </div>

            <div className="mt-5 space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Niveles de crédito inteligente
              </p>
              {[
                { level: 'Nuevo (Bronce)', req: 'Sin historial', limit: '$0' },
                { level: 'Básico (Plata)', req: '3 pagos puntuales', limit: '$3' },
                { level: 'Confiable (Oro)', req: '6 pagos puntuales', limit: '$5' },
                { level: 'Preferencial (Platino)', req: '3 meses sin retrasos', limit: '$10' },
              ].map((item) => (
                <div
                  key={item.level}
                  className="flex items-center justify-between rounded-xl border border-slate-800/70 bg-slate-900/60 px-3.5 py-2.5 text-xs"
                >
                  <div>
                    <p className="font-semibold text-slate-100">{item.level}</p>
                    <p className="text-[11px] text-slate-400">{item.req}</p>
                  </div>
                  <span className="rounded-lg bg-slate-800 px-2.5 py-1 font-bold text-orange-300 tabular-nums">
                    {item.limit}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-5 grid grid-cols-3 gap-2 border-t border-slate-800 pt-4 text-[11px] text-slate-400">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-orange-400" />
                <span>Historial seguro</span>
              </div>
              <div className="flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-orange-400" />
                <span>Prórrogas</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Award className="h-3.5 w-3.5 text-orange-400" />
                <span>Reputación</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <section className="mt-14 grid gap-4 sm:grid-cols-3">
        {[
          {
            icon: CheckCircle2,
            title: 'Registro verificado',
            desc: 'Completa tu alta con correo, teléfono, cédula y foto de rostro para activar tu cuenta personal.',
          },
          {
            icon: Dumbbell,
            title: 'El fiado es un método de pago',
            desc: 'Mantienes exactamente las mismas tarifas de Alba Fitness ($1.50 sesión, $5 semana, $18 mes).',
          },
          {
            icon: CalendarClock,
            title: 'Recordatorios y prórroga',
            desc: 'Consulta siempre cuánto debes, cuándo vence tu pago y solicita prórroga si tienes un imprevisto.',
          },
        ].map((card) => (
          <div key={card.title} className="rounded-2xl border border-slate-800/80 bg-slate-900/50 p-5">
            <card.icon className="h-5 w-5 text-orange-400" />
            <h2 className="mt-3 text-sm font-bold text-white">{card.title}</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{card.desc}</p>
          </div>
        ))}
      </section>
    </main>
  );
};
