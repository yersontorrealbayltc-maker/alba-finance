import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  AlertTriangle,
  Award,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  History,
  Info,
  Receipt,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db } from '../firebase';
import { albaCreditApi } from '../services/albaCreditClient';
import { compressImageToDataUrl, formatShortDate, todayIsoDate } from '../utils/financeEngine';
import {
  SIMULATION_DEFAULT_RULE_VERSION,
  type BankAccountConfig,
  type CreditContract,
  type CreditInstallment,
  type CreditProfile,
  type CreditRuleVersion,
  type PaymentReport,
} from '../../shared/albaCredit/types';
import { convertUsdCentsToVesCents, formatUsdCents, formatVesCents } from '../../shared/albaCredit/money';

type ClientTab = 'credito' | 'calendario' | 'pagos' | 'historial';

const STATUS_BADGES: Record<string, string> = {
  proxima: 'border-slate-700 bg-slate-800/80 text-slate-300',
  pendiente: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  en_revision: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
  pagada: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
  vencida: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
};

export const ClientCreditHub: React.FC = () => {
  const { firebaseUser, profile, loading, effectiveRole } = useAuth();
  const [tab, setTab] = useState<ClientTab>('credito');

  const [creditProfile, setCreditProfile] = useState<CreditProfile | null>(null);
  const [ruleVersion, setRuleVersion] = useState<CreditRuleVersion>(SIMULATION_DEFAULT_RULE_VERSION);
  const [contracts, setContracts] = useState<CreditContract[]>([]);
  const [installments, setInstallments] = useState<CreditInstallment[]>([]);
  const [reports, setReports] = useState<PaymentReport[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccountConfig[]>([]);

  const [bcvQuote, setBcvQuote] = useState<{
    available: boolean;
    verificationStatus: string;
    rate: number | null;
    effectiveDate: string | null;
    fetchedAt?: string | null;
    source?: string | null;
    warning?: string;
  } | null>(null);

  // Payment report form
  const [selectedInstallmentId, setSelectedInstallmentId] = useState('');
  const [selectedBankId, setSelectedBankId] = useState('');
  const [originBank, setOriginBank] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [reportedVes, setReportedVes] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayIsoDate());
  const [receiptImage, setReceiptImage] = useState('');
  const [copiedBankId, setCopiedBankId] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!firebaseUser || !profile) return;
    const uid = firebaseUser.uid;
    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'credit_profiles', uid),
        (snap) => setCreditProfile(snap.exists() ? (snap.data() as CreditProfile) : null),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        doc(db, 'credit_rule_versions', 'active'),
        (snap) => {
          if (snap.exists()) setRuleVersion({ ...SIMULATION_DEFAULT_RULE_VERSION, ...(snap.data() as CreditRuleVersion) });
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'credit_contracts'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as CreditContract);
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setContracts(list);
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'credit_installments'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as CreditInstallment);
          list.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
          setInstallments(list);
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'payment_reports'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => d.data() as PaymentReport);
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setReports(list);
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'bank_accounts'), where('active', '==', true)),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BankAccountConfig, 'id'>) }));
          setBankAccounts(list);
          if (list.length > 0 && !selectedBankId) {
            setSelectedBankId(list[0].id);
          }
        },
        () => {}
      )
    );

    albaCreditApi
      .getLatestBcvQuote()
      .then(setBcvQuote)
      .catch(() =>
        setBcvQuote({
          available: false,
          verificationStatus: 'INDISPONIBLE',
          rate: null,
          effectiveDate: null,
          warning: 'No se pudo consultar la tasa oficial BCV en este momento.',
        })
      );

    return () => unsubs.forEach((u) => u());
  }, [firebaseUser, profile]);

  const unpaidInstallments = useMemo(
    () => installments.filter((i) => i.status !== 'pagada' && i.remainingUsdCents > 0),
    [installments]
  );

  const selectedInstallment = useMemo(
    () => unpaidInstallments.find((i) => i.id === selectedInstallmentId) || unpaidInstallments[0] || null,
    [unpaidInstallments, selectedInstallmentId]
  );

  const installmentsByMonth = useMemo(() => {
    const groups: Record<string, CreditInstallment[]> = {};
    for (const inst of installments) {
      if (!groups[inst.dueMonth]) groups[inst.dueMonth] = [];
      groups[inst.dueMonth].push(inst);
    }
    return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
  }, [installments]);

  if (loading) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
      </div>
    );
  }
  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole === 'owner') return <Navigate to="/admin/finance" replace />;
  if (!profile) return <Navigate to="/registro" replace />;

  const activeTierRule = ruleVersion.tiers[creditProfile?.tierId || 'bronce'];
  const totalBalanceCents = contracts.reduce((s, c) => s + (c.remainingUsdCents || 0), 0);

  const handleCopyBank = async (bank: BankAccountConfig) => {
    const text =
      `Banco: ${bank.bankName}\n` +
      `Titular: ${bank.accountHolder}\n` +
      `RIF/Cédula: ${bank.taxOrPersonalId}\n` +
      `Cuenta/Pago Móvil: ${bank.accountNumberOrPhone}\n` +
      `Tipo: ${bank.accountType.toUpperCase()} (${bank.currency})`;
    await navigator.clipboard.writeText(text);
    setCopiedBankId(bank.id);
    setTimeout(() => setCopiedBankId(null), 2200);
  };

  const handleReceiptUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file, 720, 0.72);
      setReceiptImage(dataUrl);
      setErrorMsg(null);
    } catch {
      setErrorMsg('No se pudo procesar la imagen del comprobante.');
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInstallment) {
      setErrorMsg('No hay una cuota pendiente seleccionada.');
      return;
    }
    if (bankAccounts.length === 0 || !selectedBankId) {
      setErrorMsg('Los datos bancarios aún no están configurados por el administrador.');
      return;
    }
    if (!bcvQuote?.available || !bcvQuote.rate) {
      setErrorMsg('Tasa oficial BCV no disponible. Espera a que el sistema verifique la tasa vigente.');
      return;
    }
    if (!receiptImage) {
      setErrorMsg('Debes adjuntar el comprobante de transferencia.');
      return;
    }
    const vesCents = Math.round(Number(reportedVes) * 100);
    if (!Number.isInteger(vesCents) || vesCents <= 0) {
      setErrorMsg('Ingresa el monto exacto transferido en VES.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await albaCreditApi.submitPaymentReport({
        installmentId: selectedInstallment.id,
        bankAccountId: selectedBankId,
        originBank,
        referenceNumber,
        reportedAmountVesCents: vesCents,
        paymentDate,
        receiptImageDataUrl: receiptImage,
        idempotencyKey: `${selectedInstallment.id}_${referenceNumber.trim()}_${Date.now()}`,
      });
      setOriginBank('');
      setReferenceNumber('');
      setReportedVes('');
      setReceiptImage('');
      setFeedback('Reporte de pago enviado (estado: EN REVISIÓN). Un administrador verificará el abono en cuenta bancaria.');
      setTab('historial');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo enviar el reporte de pago.');
    } finally {
      setSubmitting(false);
    }
  };

  const expectedSelectedVesCents =
    selectedInstallment && bcvQuote?.available && bcvQuote.rate
      ? convertUsdCentsToVesCents(selectedInstallment.remainingUsdCents, bcvQuote.rate)
      : null;

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-[11px] font-bold text-orange-300">
            Alba Credit · Cuotas en USD pagaderas en VES (BCV)
          </span>
          <h1 className="mt-2 text-2xl font-extrabold text-white">Mi Crédito y Pagos Bancarios</h1>
        </div>

        <div className="flex gap-1.5 overflow-x-auto">
          {(
            [
              { id: 'credito', label: 'Mi crédito', icon: CreditCard },
              { id: 'calendario', label: 'Calendario', icon: Calendar },
              { id: 'pagos', label: 'Mis pagos', icon: Building2 },
              { id: 'historial', label: 'Historial', icon: History },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                tab === item.id
                  ? 'bg-orange-500 text-slate-950'
                  : 'border border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <item.icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {!ruleVersion.albaCreditEnabled && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
          Alba Credit está pausado temporalmente por el administrador. Tus cuotas existentes siguen visibles para consulta.
        </div>
      )}

      {feedback && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{feedback}</span>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* TAB: MI CREDITO */}
      {tab === 'credito' && (
        <div className="space-y-6">
          <section className="rounded-3xl border border-slate-800 bg-gradient-to-br from-slate-900 to-slate-950 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-orange-400">
                  Nivel {activeTierRule?.label || 'Bronce'}
                </p>
                <p className="mt-1 text-3xl font-extrabold text-white tabular-nums">
                  {creditProfile?.points ?? 0} <span className="text-sm font-semibold text-slate-400">puntos confirmados</span>
                </p>
              </div>
              <div className="text-right text-xs">
                <p className="text-slate-400">Regla vigente</p>
                <p className="font-bold text-slate-200">{ruleVersion.versionId}</p>
                <p className="text-[11px] text-amber-300">
                  {ruleVersion.financingFeesLegalApproved
                    ? `Cargo nivel: ${((activeTierRule?.financingFeeBps || 0) / 100).toFixed(2)}%`
                    : 'Cargos de financiamiento: 0% (simulación / pendiente aprobación legal)'}
                </p>
              </div>
            </div>

            <div className="mt-6 grid gap-3 sm:grid-cols-4">
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
                <p className="text-xs text-slate-400">Cupo total</p>
                <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">
                  {formatUsdCents(creditProfile?.creditLimitCents ?? activeTierRule.creditLimitCents)}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
                <p className="text-xs text-slate-400">Cupo utilizado</p>
                <p className="mt-1 text-2xl font-extrabold text-orange-300 tabular-nums">
                  {formatUsdCents(creditProfile?.usedCreditCents ?? 0)}
                </p>
              </div>
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4">
                <p className="text-xs text-emerald-300">Cupo disponible</p>
                <p className="mt-1 text-2xl font-extrabold text-emerald-400 tabular-nums">
                  {formatUsdCents(creditProfile?.availableCreditCents ?? activeTierRule.creditLimitCents)}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
                <p className="text-xs text-slate-400">Saldo total activo</p>
                <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">
                  {formatUsdCents(totalBalanceCents)}
                </p>
              </div>
            </div>

            <div className="mt-5 rounded-2xl border border-slate-800/80 bg-slate-950/60 p-4 text-xs text-slate-300">
              <p className="flex items-center gap-1.5 font-bold text-white">
                <Award className="h-4 w-4 text-orange-400" />
                Condiciones para subir de nivel
              </p>
              <p className="mt-1 text-slate-400">
                Acumula puntos únicamente con pagos bancarios confirmados (+{ruleVersion.pointsPerPunctualPayment} pts por pago puntual, +
                {ruleVersion.bonusPointsEarlyPayment} pts por pago anticipado) y mantén 0 cuotas vencidas. Máximo 3 cuotas por financiamiento y máximo 3 cuotas venciendo en el mismo mes calendario.
              </p>
            </div>
          </section>

          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-3 text-sm font-bold text-white">Créditos activos ({contracts.length})</h2>
            {contracts.length === 0 ? (
              <p className="text-xs text-slate-400">No tienes contratos de Alba Credit registrados todavía.</p>
            ) : (
              <div className="space-y-3">
                {contracts.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">
                        {c.serviceModality.toUpperCase()} · Período {c.servicePeriodKey}
                      </p>
                      <p className="mt-0.5 text-slate-400">
                        Contado: {formatUsdCents(c.cashPriceCents)} · Cargo: {formatUsdCents(c.financingFeeCents)} · Total:{' '}
                        <strong className="text-slate-200">{formatUsdCents(c.totalFinancedCents)}</strong> ({c.installmentCount} cuotas)
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-extrabold text-orange-300 tabular-nums">
                        Pendiente: {formatUsdCents(c.remainingUsdCents)}
                      </p>
                      <p className="text-[11px] uppercase text-slate-400">{c.status}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB: CALENDARIO */}
      {tab === 'calendario' && (
        <section className="space-y-4">
          {bcvQuote && (
            <div
              className={`rounded-2xl border p-4 text-xs ${
                bcvQuote.available
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              }`}
            >
              {bcvQuote.available ? (
                <p>
                  <strong>Tasa oficial BCV vigente:</strong> Bs. {bcvQuote.rate?.toFixed(4)} / USD · Vigencia:{' '}
                  {formatShortDate(bcvQuote.effectiveDate)} · Estado: {bcvQuote.verificationStatus}
                </p>
              ) : (
                <p className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{bcvQuote.warning}</span>
                </p>
              )}
            </div>
          )}

          {installmentsByMonth.length === 0 ? (
            <div className="rounded-3xl border border-slate-800 bg-slate-900/60 p-8 text-center text-xs text-slate-400">
              No tienes cuotas programadas en tu calendario mensual.
            </div>
          ) : (
            installmentsByMonth.map(([month, items]) => (
              <div key={month} className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-bold text-white">Mes {month}</h2>
                  <span className="text-[11px] text-slate-400">
                    {items.length} / {ruleVersion.maxInstallmentsPerCalendarMonth} cuotas en este mes
                  </span>
                </div>
                <div className="space-y-2.5">
                  {items.map((inst) => {
                    const ves =
                      bcvQuote?.available && bcvQuote.rate
                        ? convertUsdCentsToVesCents(inst.remainingUsdCents, bcvQuote.rate)
                        : null;
                    return (
                      <div
                        key={inst.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-white">
                              Cuota {inst.installmentNumber}/{inst.totalInstallments}
                            </span>
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${STATUS_BADGES[inst.status]}`}>
                              {inst.status.replace('_', ' ')}
                            </span>
                          </div>
                          <p className="mt-1 text-slate-400">Vence: {formatShortDate(inst.dueDate)}</p>
                        </div>
                        <div className="flex items-center gap-4">
                          <div className="text-right tabular-nums">
                            <p className="text-sm font-extrabold text-white">{formatUsdCents(inst.remainingUsdCents)}</p>
                            <p className="text-[11px] text-orange-300">
                              {ves !== null ? formatVesCents(ves) : 'VES no disponible (BCV)'}
                            </p>
                          </div>
                          {inst.status !== 'pagada' && inst.remainingUsdCents > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedInstallmentId(inst.id);
                                setTab('pagos');
                              }}
                              className="rounded-xl bg-orange-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-orange-400"
                            >
                              Pagar cuota
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </section>
      )}

      {/* TAB: MIS PAGOS */}
      {tab === 'pagos' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-5">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Building2 className="h-4 w-4 text-orange-400" />
              Datos bancarios oficiales de Alba Fitness
            </h2>

            {bankAccounts.length === 0 ? (
              <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
                Los datos bancarios receptores aún no están configurados por un administrador autorizado. El reporte de pagos permanece bloqueado hasta su configuración.
              </div>
            ) : (
              bankAccounts.map((b) => (
                <div
                  key={b.id}
                  className={`rounded-2xl border p-4 text-xs transition ${
                    selectedBankId === b.id
                      ? 'border-orange-500 bg-orange-500/10'
                      : 'border-slate-800 bg-slate-950/70'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">{b.bankName}</span>
                    <button
                      type="button"
                      onClick={() => handleCopyBank(b)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-orange-300 hover:bg-slate-700"
                    >
                      {copiedBankId === b.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedBankId === b.id ? 'Copiado' : 'Copiar datos'}</span>
                    </button>
                  </div>
                  <div className="mt-2 space-y-1 text-slate-300">
                    <p><strong>Titular:</strong> {b.accountHolder}</p>
                    <p><strong>RIF / Cédula:</strong> {b.taxOrPersonalId}</p>
                    <p><strong>Cuenta / Pago Móvil:</strong> {b.accountNumberOrPhone}</p>
                    <p><strong>Tipo:</strong> {b.accountType.toUpperCase()} · {b.currency}</p>
                    {b.instructions && <p className="pt-1 text-[11px] text-slate-400">{b.instructions}</p>}
                  </div>
                </div>
              ))
            )}
          </section>

          <form
            onSubmit={handleSubmitReport}
            className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-7"
          >
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Receipt className="h-4 w-4 text-orange-400" />
              Reportar transferencia bancaria
            </h2>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">Cuota a pagar</label>
              <select
                value={selectedInstallment?.id || ''}
                onChange={(e) => setSelectedInstallmentId(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
              >
                {unpaidInstallments.length === 0 ? (
                  <option value="">No tienes cuotas pendientes</option>
                ) : (
                  unpaidInstallments.map((i) => (
                    <option key={i.id} value={i.id}>
                      Cuota {i.installmentNumber}/{i.totalInstallments} · Vence {formatShortDate(i.dueDate)} · Saldo{' '}
                      {formatUsdCents(i.remainingUsdCents)}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* Authoritative USD -> BCV -> VES summary */}
            {selectedInstallment && (
              <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <p className="text-slate-400">Saldo de cuota (USD)</p>
                    <p className="text-lg font-extrabold text-white tabular-nums">
                      {formatUsdCents(selectedInstallment.remainingUsdCents)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-400">Total exacto en VES</p>
                    <p className="text-lg font-extrabold text-orange-400 tabular-nums">
                      {expectedSelectedVesCents !== null ? formatVesCents(expectedSelectedVesCents) : 'No disponible'}
                    </p>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-800 pt-2 text-[11px] text-slate-400">
                  <span>Tasa BCV: {bcvQuote?.rate ? `Bs. ${bcvQuote.rate.toFixed(4)}` : 'Indisponible'}</span>
                  <span>Vigencia: {formatShortDate(bcvQuote?.effectiveDate)}</span>
                  <span>Fuente: {bcvQuote?.verificationStatus || 'INDISPONIBLE'}</span>
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">Banco de origen *</label>
                <input
                  type="text"
                  required
                  value={originBank}
                  onChange={(e) => setOriginBank(e.target.value)}
                  placeholder="Ej. Banco de Venezuela / Banesco"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">Número de referencia *</label>
                <input
                  type="text"
                  required
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="Ej. 0048291042"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">Monto transferido (VES) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={reportedVes}
                  onChange={(e) => setReportedVes(e.target.value)}
                  placeholder="Ej. 360.50"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">Fecha de transferencia *</label>
                <input
                  type="date"
                  required
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs">
              <div>
                <p className="font-semibold text-slate-200">Comprobante de transferencia *</p>
                <p className="text-[11px] text-slate-400">
                  {receiptImage ? 'Imagen lista para enviar (privada)' : 'Captura o foto del comprobante'}
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-semibold text-slate-200 hover:bg-slate-800">
                <Upload className="h-3.5 w-3.5" />
                <span>{receiptImage ? 'Cambiar' : 'Adjuntar'}</span>
                <input type="file" accept="image/*" onChange={handleReceiptUpload} className="hidden" />
              </label>
            </div>

            <p className="flex items-start gap-1.5 text-[11px] text-slate-400">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orange-400" />
              <span>
                El comprobante queda en estado <strong>EN REVISIÓN</strong> hasta que un administrador verifique el abono real en la cuenta bancaria.
              </span>
            </p>

            <button
              type="submit"
              disabled={submitting || bankAccounts.length === 0 || !selectedInstallment || !bcvQuote?.available}
              className="w-full rounded-xl bg-orange-500 py-3 text-xs font-bold text-slate-950 transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {submitting ? 'Enviando reporte...' : 'Enviar reporte de transferencia'}
            </button>
          </form>
        </div>
      )}

      {/* TAB: HISTORIAL */}
      {tab === 'historial' && (
        <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
          <h2 className="mb-4 text-sm font-bold text-white">Historial de reportes y pagos ({reports.length})</h2>
          {reports.length === 0 ? (
            <p className="text-xs text-slate-400">Aún no has reportado pagos bancarios.</p>
          ) : (
            <div className="space-y-3">
              {reports.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs"
                >
                  <div>
                    <p className="font-bold text-white">
                      Ref. {r.referenceNumber} · {r.originBank}
                    </p>
                    <p className="mt-0.5 text-slate-400">
                      Fecha: {formatShortDate(r.paymentDate)} · Tasa histórica BCV: Bs. {r.appliedBcvRate.toFixed(4)} ({formatShortDate(r.appliedBcvEffectiveDate)})
                    </p>
                    {r.rejectionReason && (
                      <p className="mt-1 text-rose-300">Motivo de rechazo: {r.rejectionReason}</p>
                    )}
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="font-extrabold text-white">{formatVesCents(r.reportedAmountVesCents)}</p>
                    <span
                      className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                        r.status === 'CONFIRMED'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : r.status === 'REJECTED'
                            ? 'bg-rose-500/15 text-rose-300'
                            : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </main>
  );
};
