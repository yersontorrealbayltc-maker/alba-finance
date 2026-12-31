import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  AlertTriangle,
  Award,
  Bell,
  CalendarClock,
  CheckCircle2,
  Clock,
  Receipt,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  DEFAULT_CREDIT_CONFIG,
  type CollectionReminder,
  type ExtensionRequest,
  type FiadoAccount,
  type FiadoPayment,
  type FiadoTransaction,
  type GymCreditConfig,
} from '../types';
import { submitExtensionRequest } from '../services/firestoreService';
import {
  evaluateDelinquency,
  formatMoney,
  formatShortDate,
  getLevelLabel,
  getReputationLabel,
} from '../utils/financeEngine';

export const ClientAccountPage: React.FC = () => {
  const { firebaseUser, profile, loading, effectiveRole } = useAuth();

  const [account, setAccount] = useState<FiadoAccount | null>(null);
  const [config, setConfig] = useState<GymCreditConfig>(DEFAULT_CREDIT_CONFIG);
  const [transactions, setTransactions] = useState<FiadoTransaction[]>([]);
  const [payments, setPayments] = useState<FiadoPayment[]>([]);
  const [extensions, setExtensions] = useState<ExtensionRequest[]>([]);
  const [reminders, setReminders] = useState<CollectionReminder[]>([]);

  const [showExtensionModal, setShowExtensionModal] = useState(false);
  const [requestedDays, setRequestedDays] = useState(7);
  const [extensionReason, setExtensionReason] = useState('');
  const [extensionSubmitting, setExtensionSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!firebaseUser || !profile) return;

    const uid = firebaseUser.uid;
    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'fiado_accounts', uid),
        (snap) => {
          if (snap.exists()) setAccount(snap.data() as FiadoAccount);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.GET, `fiado_accounts/${uid}`);
          } catch (e) {
            setErrorMsg(e instanceof Error ? e.message : String(e));
          }
        }
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'gym_credit_config', 'default'),
        (snap) => {
          if (snap.exists()) setConfig({ ...DEFAULT_CREDIT_CONFIG, ...(snap.data() as GymCreditConfig) });
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'fiado_transactions'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FiadoTransaction, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setTransactions(list);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'fiado_transactions');
          } catch (e) {
            setErrorMsg(e instanceof Error ? e.message : String(e));
          }
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'fiado_payments'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FiadoPayment, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setPayments(list);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'fiado_payments');
          } catch (e) {
            setErrorMsg(e instanceof Error ? e.message : String(e));
          }
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'extension_requests'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExtensionRequest, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setExtensions(list);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'collection_reminders'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CollectionReminder, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setReminders(list);
        },
        () => {}
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [firebaseUser, profile]);

  const combinedMovements = useMemo(() => {
    const items = [
      ...transactions.map((t) => ({
        id: t.id,
        kind: t.type === 'condonacion' ? ('credit' as const) : ('debit' as const),
        title: t.description,
        subtitle: t.type === 'mora' ? 'Cargo de mora' : t.type === 'condonacion' ? 'Condonación' : `Período ${t.periodKey}`,
        amount: t.amount,
        createdAt: t.createdAt,
      })),
      ...payments.map((p) => ({
        id: p.id,
        kind: 'credit' as const,
        title: 'Pago recibido',
        subtitle: `Recibo ${p.receiptId} · ${p.paymentMethod.replace('_', ' ')}`,
        amount: p.amount,
        createdAt: p.createdAt,
      })),
    ];
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return items;
  }, [transactions, payments]);

  if (loading) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
      </div>
    );
  }

  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole === 'owner') return <Navigate to="/admin/finance" replace />;
  if (effectiveRole === 'staff') return <Navigate to="/staff/caja" replace />;
  if (!profile) return <Navigate to="/registro" replace />;

  const delinquency = account ? evaluateDelinquency(account, config) : null;
  const rep = account ? getReputationLabel(account.reputationTier) : getReputationLabel('bronce');
  const usedPercent =
    account && account.creditLimit > 0
      ? Math.min(100, Math.round((account.currentDebt / account.creditLimit) * 100))
      : 0;
  const hasPendingExtension = extensions.some((ex) => ex.status === 'pendiente');

  const handleExtensionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!account) return;
    if (extensionReason.trim().length < 8) {
      setErrorMsg('Explica brevemente el motivo de tu solicitud de prórroga.');
      return;
    }
    setExtensionSubmitting(true);
    setErrorMsg(null);
    try {
      await submitExtensionRequest({
        customerId: account.customerId,
        customerName: account.customerName,
        requestedDays,
        reason: extensionReason,
        currentDueDate: account.paymentDueDate,
      });
      setShowExtensionModal(false);
      setExtensionReason('');
      setFeedback('Solicitud de prórroga enviada. El administrador la revisará pronto.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo enviar la solicitud.');
    } finally {
      setExtensionSubmitting(false);
    }
  };

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
      {/* Verification status banner */}
      {profile.verificationStatus !== 'aprobado' && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-200">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <p className="font-bold">
              Verificación de identidad:{' '}
              {profile.verificationStatus === 'pendiente' ? 'En revisión' : 'Requiere atención'}
            </p>
            <p className="mt-0.5 text-amber-100/80">
              El equipo de Alba Fitness revisará tu foto de rostro y cédula para habilitar tu nivel de
              crédito. Mientras tanto, siempre puedes entrenar pagando de contado.
            </p>
          </div>
        </div>
      )}

      {feedback && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{feedback}</span>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Main Cashea-style Account Card */}
      <section className="overflow-hidden rounded-3xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-950 p-6 shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-orange-400">
              Mi cuenta Alba Fitness
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-white">{profile.fullName}</h1>
            <p className="text-xs text-slate-400">
              {profile.email} · ID {profile.idNumber}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {delinquency && (
              <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${delinquency.badgeClass}`}>
                {delinquency.stageLabel}
              </span>
            )}
            <span className="rounded-full border border-slate-700 bg-slate-800/80 px-3 py-1 text-xs font-semibold text-slate-200">
              Nivel {account ? getLevelLabel(account.reliabilityLevel) : 'Nuevo'}
            </span>
          </div>
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
            <p className="text-xs text-slate-400">Saldo pendiente</p>
            <p className="mt-1 text-3xl font-extrabold text-white tabular-nums">
              {formatMoney(account?.currentDebt || 0)}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
            <p className="text-xs text-slate-400">Límite de crédito</p>
            <p className="mt-1 text-2xl font-bold text-slate-100 tabular-nums">
              {formatMoney(account?.creditLimit || 0)}
            </p>
          </div>
          <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4">
            <p className="text-xs text-emerald-300/80">Crédito disponible</p>
            <p className="mt-1 text-2xl font-extrabold text-emerald-400 tabular-nums">
              {formatMoney(account?.availableCredit || 0)}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
            <p className="text-xs text-slate-400">Fecha de vencimiento</p>
            <p className="mt-1 text-lg font-bold text-orange-300 tabular-nums">
              {formatShortDate(account?.paymentDueDate)}
            </p>
          </div>
        </div>

        {/* Credit usage bar */}
        <div className="mt-5">
          <div className="mb-1.5 flex items-center justify-between text-xs text-slate-400">
            <span>Uso de crédito</span>
            <span className="font-semibold text-slate-200 tabular-nums">{usedPercent}%</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-400 transition-all"
              style={{ width: `${usedPercent}%` }}
            />
          </div>
        </div>

        {/* Action row: Solicitar prórroga */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
          <p className="text-xs text-slate-400">
            ¿Tienes un imprevisto antes de tu fecha de vencimiento? Comunícate a tiempo y solicita una prórroga.
          </p>
          <button
            type="button"
            disabled={!account || account.currentDebt <= 0 || hasPendingExtension}
            onClick={() => setShowExtensionModal(true)}
            className="inline-flex items-center gap-2 rounded-xl border border-orange-500/40 bg-orange-500/15 px-4 py-2 text-xs font-bold text-orange-300 transition hover:bg-orange-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <CalendarClock className="h-4 w-4" />
            <span>{hasPendingExtension ? 'Prórroga en revisión' : 'Solicitar prórroga'}</span>
          </button>
        </div>
      </section>

      {/* Reputation + Reminders Grid */}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Award className="h-4 w-4 text-orange-400" />
              Reputación financiera Alba
            </h2>
            <span className={`text-xs font-bold ${rep.color}`}>Nivel {rep.levelNum}</span>
          </div>
          <p className={`mt-2 text-xl font-extrabold ${rep.color}`}>{rep.label}</p>

          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5">
              <p className="text-[11px] text-slate-400">Pagos puntuales</p>
              <p className="mt-1 text-2xl font-extrabold text-emerald-400 tabular-nums">
                {account?.onTimePayments ?? 0}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5">
              <p className="text-[11px] text-slate-400">Retrasos actuales</p>
              <p className="mt-1 text-2xl font-extrabold text-rose-400 tabular-nums">
                {account?.currentDelays ?? 0}
              </p>
            </div>
          </div>

          <ul className="mt-4 space-y-1.5 text-xs text-slate-300">
            <li className="flex items-center gap-2">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>3 pagos puntuales → Nivel Básico ({formatMoney(config.limits.basico)})</span>
            </li>
            <li className="flex items-center gap-2">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>6 pagos puntuales → Nivel Confiable ({formatMoney(config.limits.confiable)})</span>
            </li>
            <li className="flex items-center gap-2">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>3 meses sin retrasos → Preferencial ({formatMoney(config.limits.preferencial)})</span>
            </li>
          </ul>
        </section>

        <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <Bell className="h-4 w-4 text-orange-400" />
            Avisos y recordatorios
          </h2>

          {reminders.length === 0 && extensions.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-slate-800/70 bg-slate-950/50 p-4 text-xs text-slate-400">
              No tienes avisos pendientes. Mantén tu cuenta al día para subir de nivel.
            </p>
          ) : (
            <div className="mt-3 max-h-56 space-y-2.5 overflow-y-auto pr-1">
              {extensions.slice(0, 3).map((ex) => (
                <div
                  key={ex.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">
                      Prórroga (+{ex.requestedDays} días)
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        ex.status === 'aprobada'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : ex.status === 'rechazada'
                            ? 'bg-rose-500/15 text-rose-300'
                            : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {ex.status}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">{ex.reason}</p>
                </div>
              ))}

              {reminders.slice(0, 5).map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl border border-orange-500/20 bg-orange-500/5 p-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-orange-300">{r.stage}</span>
                    <span className="text-[11px] text-slate-400">{formatShortDate(r.createdAt)}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-line text-[11px] text-slate-300">{r.message}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Recent Movements */}
      <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-bold text-white">
            <Receipt className="h-4 w-4 text-orange-400" />
            Movimientos recientes
          </h2>
          <span className="text-xs text-slate-400">{combinedMovements.length} registros</span>
        </div>

        {combinedMovements.length === 0 ? (
          <div className="rounded-2xl border border-slate-800/70 bg-slate-950/50 p-6 text-center text-xs text-slate-400">
            Aún no tienes sesiones fiadas ni pagos registrados en tu historial.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {combinedMovements.map((m) => (
              <div key={m.id} className="flex items-center justify-between py-3.5">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                      m.kind === 'credit'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-rose-500/15 text-rose-400'
                    }`}
                  >
                    {m.kind === 'credit' ? (
                      <TrendingUp className="h-4 w-4" />
                    ) : (
                      <TrendingDown className="h-4 w-4" />
                    )}
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-white">{m.title}</p>
                    <p className="text-xs text-slate-400">
                      {formatShortDate(m.createdAt)} · {m.subtitle}
                    </p>
                  </div>
                </div>
                <span
                  className={`text-sm font-bold tabular-nums ${
                    m.kind === 'credit' ? 'text-emerald-400' : 'text-rose-300'
                  }`}
                >
                  {m.kind === 'credit' ? '+' : '-'}
                  {formatMoney(m.amount)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Extension Request Modal */}
      {showExtensionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-white">Solicitar prórroga de pago</h3>
            <p className="mt-1 text-xs text-slate-400">
              Si tienes una dificultad temporal, el administrador puede autorizarte días adicionales antes
              de aplicar restricciones.
            </p>
            <form onSubmit={handleExtensionSubmit} className="mt-4 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Días adicionales solicitados
                </label>
                <select
                  value={requestedDays}
                  onChange={(e) => setRequestedDays(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
                >
                  <option value={3}>3 días</option>
                  <option value={5}>5 días</option>
                  <option value={7}>7 días (recomendado)</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Motivo de la solicitud *
                </label>
                <textarea
                  rows={3}
                  required
                  maxLength={300}
                  value={extensionReason}
                  onChange={(e) => setExtensionReason(e.target.value)}
                  placeholder="Ej. Cobro quincena el viernes y cancelo la totalidad ese día."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowExtensionModal(false)}
                  className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={extensionSubmitting}
                  className="rounded-xl bg-orange-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-orange-400 disabled:opacity-60"
                >
                  {extensionSubmitting ? 'Enviando...' : 'Enviar solicitud'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delinquency notice if blocked */}
      {delinquency && !delinquency.canAccessGym && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <p>
            Tu cuenta presenta un retraso importante. Acércate a recepción para regularizar tu saldo y
            recuperar progresivamente tu reputación en Alba Fitness.
          </p>
        </div>
      )}
    </main>
  );
};
