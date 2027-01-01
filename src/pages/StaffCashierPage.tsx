import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import {
  AlertCircle,
  CheckCircle2,
  DollarSign,
  Eye,
  MessageCircle,
  PlusCircle,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  DEFAULT_CREDIT_CONFIG,
  type FiadoAccount,
  type FiadoModality,
  type GymCreditConfig,
  type IdentityVerification,
  type PaymentMethod,
  type ReliabilityLevel,
  type UserProfile,
} from '../types';
import {
  logCollectionReminder,
  registerFiadoAtomic,
  registerPaymentAtomic,
  reviewClientVerification,
} from '../services/firestoreService';
import {
  buildWhatsAppReminderUrl,
  evaluateDelinquency,
  formatMoney,
  formatShortDate,
  getLevelLabel,
  getModalityLabel,
} from '../utils/financeEngine';
import { ShiftClosingPanel } from '../components/staff/ShiftClosingPanel';
import { StaffBankVerificationPanel } from '../components/staff/StaffBankVerificationPanel';

export const StaffCashierPage: React.FC = () => {
  const { firebaseUser, loading, effectiveRole } = useAuth();

  const [accounts, setAccounts] = useState<FiadoAccount[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [verifications, setVerifications] = useState<Record<string, IdentityVerification>>({});
  const [config, setConfig] = useState<GymCreditConfig>(DEFAULT_CREDIT_CONFIG);

  const [search, setSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [fiadoModality, setFiadoModality] = useState<FiadoModality>('sesion');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('efectivo');
  const [paymentNotes, setPaymentNotes] = useState('');

  const [inspectKycUid, setInspectKycUid] = useState<string | null>(null);
  const [approveInitialLevel, setApproveInitialLevel] = useState<ReliabilityLevel>('nuevo');

  const [busy, setBusy] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!firebaseUser || (effectiveRole !== 'staff' && effectiveRole !== 'owner')) return;

    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(
        collection(db, 'fiado_accounts'),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as FiadoAccount);
          list.sort((a, b) => b.currentDebt - a.currentDebt);
          setAccounts(list);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'fiado_accounts');
          } catch (e) {
            setErrorMsg(e instanceof Error ? e.message : String(e));
          }
        }
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'users'),
        (snap) => {
          setUsers(snap.docs.map((d) => d.data() as UserProfile));
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'identity_verifications'),
        (snap) => {
          const map: Record<string, IdentityVerification> = {};
          snap.docs.forEach((d) => {
            map[d.id] = d.data() as IdentityVerification;
          });
          setVerifications(map);
        },
        () => {}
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

    return () => unsubs.forEach((u) => u());
  }, [firebaseUser, effectiveRole]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) =>
        a.customerName.toLowerCase().includes(q) ||
        a.customerEmail.toLowerCase().includes(q) ||
        a.customerPhone.includes(q)
    );
  }, [accounts, search]);

  const pendingKycUsers = useMemo(
    () => users.filter((u) => u.role === 'client' && u.verificationStatus === 'pendiente'),
    [users]
  );

  const overdueOrDueAccounts = useMemo(
    () =>
      accounts.filter((a) => {
        if (a.currentDebt <= 0) return false;
        const evalRes = evaluateDelinquency(a, config);
        return evalRes.overdueDays > 0 || evalRes.stageLabel.includes('Vence');
      }),
    [accounts, config]
  );

  if (loading) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
      </div>
    );
  }

  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole !== 'staff' && effectiveRole !== 'owner') {
    return <Navigate to="/mi-cuenta" replace />;
  }

  const totalDebt = accounts.reduce((sum, a) => sum + Number(a.currentDebt || 0), 0);
  const globalCap = (config.avgMonthlyIncome * config.globalCreditPercent) / 100;
  const selectedAccount = accounts.find((a) => a.customerId === selectedCustomerId) || null;

  const handleRegisterFiado = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomerId) {
      setErrorMsg('Selecciona un cliente.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const txId = await registerFiadoAtomic({
        customerId: selectedCustomerId,
        modality: fiadoModality,
        config,
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
      });
      setSuccessMsg(`Fiado registrado correctamente (${txId}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo registrar el fiado.');
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomerId) {
      setErrorMsg('Selecciona un cliente.');
      return;
    }
    const amt = Number(paymentAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Ingresa un monto de pago válido.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const receiptId = await registerPaymentAtomic({
        customerId: selectedCustomerId,
        amount: amt,
        paymentMethod,
        notes: paymentNotes,
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
        actorRole: effectiveRole,
        config,
      });
      setPaymentAmount('');
      setPaymentNotes('');
      setSuccessMsg(`Pago registrado. Recibo emitido: ${receiptId}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo registrar el pago.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendWhatsAppReminder = async (acc: FiadoAccount) => {
    const evalRes = evaluateDelinquency(acc, config);
    const concept = acc.activeModality ? getModalityLabel(acc.activeModality) : 'Saldo pendiente de fiado';
    const { url, message } = buildWhatsAppReminderUrl(
      acc.customerPhone,
      acc.customerName,
      acc.currentDebt,
      concept,
      acc.paymentDueDate
    );
    try {
      await logCollectionReminder({
        account: acc,
        channel: 'whatsapp',
        stage: evalRes.stageLabel,
        message,
        sentBy: firebaseUser.uid,
      });
      window.open(url, '_blank', 'noopener,noreferrer');
      setSuccessMsg(`Recordatorio registrado y abierto en WhatsApp para ${acc.customerName}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo registrar el recordatorio.');
    }
  };

  const handleKycDecision = async (uid: string, decision: 'aprobado' | 'rechazado') => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await reviewClientVerification({
        customerId: uid,
        status: decision,
        reviewerUid: firebaseUser.uid,
        reviewerEmail: firebaseUser.email || '',
        initialLevel: decision === 'aprobado' ? approveInitialLevel : undefined,
        config,
      });
      setInspectKycUid(null);
      setSuccessMsg(`Verificación marcada como ${decision}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al actualizar verificación.');
    } finally {
      setBusy(false);
    }
  };

  const inspectUser = inspectKycUid ? users.find((u) => u.uid === inspectKycUid) : null;
  const inspectVerification = inspectKycUid ? verifications[inspectKycUid] : null;

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-white">Panel Operativo · Caja y Fiados</h1>
          <p className="text-xs text-slate-400">
            Registro de asistencias fiadas, cobros/abonos, validación KYC y recordatorios del día.
          </p>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-2.5 text-right">
          <p className="text-[11px] text-slate-400">Límite global del gimnasio ({config.globalCreditPercent}%)</p>
          <p className="text-sm font-bold text-white tabular-nums">
            {formatMoney(totalDebt)}{' '}
            <span className="text-xs font-normal text-slate-400">/ {formatMoney(globalCap)}</span>
          </p>
        </div>
      </div>

      {successMsg && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Quick Action Forms */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Register Fiado */}
        <form
          onSubmit={handleRegisterFiado}
          className="rounded-3xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <PlusCircle className="h-5 w-5 text-orange-400" />
            <h2 className="text-base font-bold text-white">Registrar sesión o plan fiado</h2>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">Cliente</label>
            <select
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
            >
              <option value="">Selecciona un cliente...</option>
              {accounts.map((a) => (
                <option key={a.customerId} value={a.customerId}>
                  {a.customerName} · Disp: {formatMoney(a.availableCredit)} · Deuda: {formatMoney(a.currentDebt)}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'sesion', label: 'Sesión', price: config.sessionPrice, enabled: true },
                { id: 'semana', label: 'Semana', price: config.weekPrice, enabled: config.allowWeeklyOnCredit },
                { id: 'mensualidad', label: 'Mensual', price: config.monthPrice, enabled: config.allowMonthlyOnCredit },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={!opt.enabled}
                onClick={() => setFiadoModality(opt.id)}
                className={`rounded-xl border p-3 text-left transition disabled:opacity-40 ${
                  fiadoModality === opt.id
                    ? 'border-orange-500 bg-orange-500/15 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                }`}
              >
                <p className="text-xs font-bold">{opt.label}</p>
                <p className="mt-0.5 text-sm font-extrabold text-orange-300 tabular-nums">
                  {formatMoney(opt.price)}
                </p>
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={busy || !selectedCustomerId}
            className="w-full rounded-xl bg-orange-500 py-3 text-xs font-bold text-slate-950 transition hover:bg-orange-400 disabled:opacity-50"
          >
            {busy ? 'Validando límites...' : 'Autorizar y registrar fiado'}
          </button>
        </form>

        {/* Register Payment */}
        <form
          onSubmit={handleRegisterPayment}
          className="rounded-3xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-emerald-400" />
              <h2 className="text-base font-bold text-white">Registrar pago o abono</h2>
            </div>
            {selectedAccount && selectedAccount.currentDebt > 0 && (
              <button
                type="button"
                onClick={() => setPaymentAmount(selectedAccount.currentDebt.toFixed(2))}
                className="rounded-lg bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25"
              >
                Cobrar total ({formatMoney(selectedAccount.currentDebt)})
              </button>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">Monto recibido ($)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                placeholder="Ej. 3.00"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">Método de pago</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
              >
                <option value="efectivo">Efectivo ($)</option>
                <option value="pago_movil">Pago Móvil</option>
                <option value="zelle">Zelle</option>
                <option value="transferencia">Transferencia</option>
                <option value="binance">Binance</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">Referencia / nota (opcional)</label>
            <input
              type="text"
              maxLength={200}
              value={paymentNotes}
              onChange={(e) => setPaymentNotes(e.target.value)}
              placeholder="Ej. Ref. 4829 · Pago completo"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={busy || !selectedCustomerId || !paymentAmount}
            className="w-full rounded-xl bg-emerald-500 py-3 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            {busy ? 'Procesando cobro...' : 'Registrar pago y generar recibo'}
          </button>
        </form>
      </div>

      {/* Pending KYC Verifications */}
      {pendingKycUsers.length > 0 && (
        <section className="rounded-3xl border border-amber-500/30 bg-amber-500/5 p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-amber-300">
            <UserCheck className="h-4 w-4" />
            Clientes pendientes por verificación de identidad ({pendingKycUsers.length})
          </h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pendingKycUsers.map((u) => (
              <div
                key={u.uid}
                className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-900/80 p-3.5"
              >
                <div>
                  <p className="text-sm font-bold text-white">{u.fullName}</p>
                  <p className="text-xs text-slate-400">ID {u.idNumber} · {u.phone}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectKycUid(u.uid)}
                  className="inline-flex items-center gap-1 rounded-xl bg-amber-500/20 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/30"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>Revisar</span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Overdue & Due Today Reminders */}
      <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-white">Cuentas de clientes y cobranza del día</h2>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar cliente..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-white focus:border-orange-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="pb-3 font-semibold">Cliente</th>
                <th className="pb-3 font-semibold">Nivel</th>
                <th className="pb-3 font-semibold">Deuda / Límite</th>
                <th className="pb-3 font-semibold">Vencimiento</th>
                <th className="pb-3 font-semibold">Estado</th>
                <th className="pb-3 text-right font-semibold">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredAccounts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-400">
                    No hay clientes registrados todavía.
                  </td>
                </tr>
              ) : (
                filteredAccounts.map((acc) => {
                  const del = evaluateDelinquency(acc, config);
                  return (
                    <tr key={acc.customerId} className="hover:bg-slate-800/30">
                      <td className="py-3">
                        <p className="font-bold text-white">{acc.customerName}</p>
                        <p className="text-[11px] text-slate-400">{acc.customerPhone || acc.customerEmail}</p>
                      </td>
                      <td className="py-3 text-slate-300">{getLevelLabel(acc.reliabilityLevel)}</td>
                      <td className="py-3 tabular-nums">
                        <span className="font-bold text-white">{formatMoney(acc.currentDebt)}</span>
                        <span className="text-slate-500"> / {formatMoney(acc.creditLimit)}</span>
                      </td>
                      <td className="py-3 text-slate-300 tabular-nums">
                        {formatShortDate(acc.paymentDueDate)}
                      </td>
                      <td className="py-3">
                        <span className={`inline-block rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${del.badgeClass}`}>
                          {del.stageLabel}
                        </span>
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedCustomerId(acc.customerId)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-orange-500"
                          >
                            Seleccionar
                          </button>
                          {acc.currentDebt > 0 && acc.customerPhone && (
                            <button
                              type="button"
                              onClick={() => handleSendWhatsAppReminder(acc)}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                              <span>WhatsApp</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {overdueOrDueAccounts.length > 0 && (
          <p className="mt-3 text-[11px] text-amber-300">
            Hay {overdueOrDueAccounts.length} cuenta(s) por vencer o vencidas hoy que requieren seguimiento.
          </p>
        )}
      </section>

      {/* KYC Inspection Modal */}
      {inspectKycUid && inspectUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-white">Validar identidad del cliente</h3>
              <button
                type="button"
                onClick={() => setInspectKycUid(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-3 space-y-1 text-xs text-slate-300">
              <p><strong className="text-white">Nombre:</strong> {inspectUser.fullName}</p>
              <p><strong className="text-white">Cédula:</strong> {inspectUser.idNumber}</p>
              <p><strong className="text-white">Teléfono:</strong> {inspectUser.phone}</p>
              <p><strong className="text-white">Correo:</strong> {inspectUser.email}</p>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <p className="mb-1 text-[11px] font-semibold text-slate-400">Selfie de rostro</p>
                {inspectVerification?.selfieDataUrl ? (
                  <img
                    src={inspectVerification.selfieDataUrl}
                    alt="Selfie"
                    className="h-44 w-full rounded-2xl border border-slate-700 object-cover"
                  />
                ) : (
                  <div className="flex h-44 items-center justify-center rounded-2xl border border-slate-800 text-xs text-slate-500">
                    Sin foto
                  </div>
                )}
              </div>
              <div>
                <p className="mb-1 text-[11px] font-semibold text-slate-400">Cédula (opcional)</p>
                {inspectVerification?.idCardDataUrl ? (
                  <img
                    src={inspectVerification.idCardDataUrl}
                    alt="Cédula"
                    className="h-44 w-full rounded-2xl border border-slate-700 object-cover"
                  />
                ) : (
                  <div className="flex h-44 items-center justify-center rounded-2xl border border-slate-800 text-xs text-slate-500">
                    No adjuntada
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4">
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                Nivel inicial al aprobar
              </label>
              <select
                value={approveInitialLevel}
                onChange={(e) => setApproveInitialLevel(e.target.value as ReliabilityLevel)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="nuevo">Nuevo ($0 — recomendado para clientes nuevos)</option>
                <option value="basico">Básico ({formatMoney(config.limits.basico)} — cliente conocido)</option>
                <option value="confiable">Confiable ({formatMoney(config.limits.confiable)})</option>
              </select>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleKycDecision(inspectKycUid, 'rechazado')}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20"
              >
                Rechazar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleKycDecision(inspectKycUid, 'aprobado')}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                Aprobar cliente
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Verificaciones bancarias */}
      <StaffBankVerificationPanel />

      {/* Cierre de turno operativo */}
      <ShiftClosingPanel />
    </main>
  );
};
