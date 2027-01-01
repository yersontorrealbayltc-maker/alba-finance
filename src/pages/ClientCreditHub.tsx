import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { addDoc, collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  Award,
  Building2,
  Calculator,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  FileText,
  Home,
  Info,
  Receipt,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db } from '../firebase';
import { albaCreditApi } from '../services/albaCreditClient';
import { addDaysIso, computePeriodKey, compressImageToDataUrl, formatShortDate, todayIsoDate } from '../utils/financeEngine';
import { downloadCsv } from '../utils/csvExport';
import {
  SERVICE_CASH_PRICES_CENTS,
  SIMULATION_DEFAULT_RULE_VERSION,
  type BankAccountConfig,
  type CreditContract,
  type CreditInstallment,
  type CreditProfile,
  type CreditRuleVersion,
  type CreditTierId,
  type PaymentReport,
  type ServiceModality,
} from '../../shared/albaCredit/types';
import { convertUsdCentsToVesCents, formatUsdCents, formatVesCents } from '../../shared/albaCredit/money';
import { previewCreditPlan } from '../../shared/albaCredit/installmentEngine';

type ClientTab = 'inicio' | 'credito' | 'pagar' | 'actividad' | 'perfil';

interface CreditRequestDoc {
  id: string;
  customerId: string;
  customerName: string;
  serviceModality: ServiceModality;
  servicePeriodKey: string;
  installmentCount: number;
  dueDates: string[];
  estimatedTotalUsdCents: number;
  status: 'pendiente' | 'aprobada' | 'rechazada';
  rejectionReason?: string | null;
  createdAt: string;
}

const TIER_ORDER: CreditTierId[] = ['bronce', 'plata', 'oro', 'platino'];

const STATUS_BADGES: Record<string, string> = {
  proxima: 'border-slate-700 bg-slate-800/80 text-slate-300',
  pendiente: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  en_revision: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
  pagada: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
  vencida: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
};

export const ClientCreditHub: React.FC = () => {
  const { firebaseUser, profile, loading, effectiveRole } = useAuth();
  const [tab, setTab] = useState<ClientTab>('inicio');

  const [creditProfile, setCreditProfile] = useState<CreditProfile | null>(null);
  const [ruleVersion, setRuleVersion] = useState<CreditRuleVersion>(SIMULATION_DEFAULT_RULE_VERSION);
  const [contracts, setContracts] = useState<CreditContract[]>([]);
  const [installments, setInstallments] = useState<CreditInstallment[]>([]);
  const [reports, setReports] = useState<PaymentReport[]>([]);
  const [creditRequests, setCreditRequests] = useState<CreditRequestDoc[]>([]);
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

  // Simulator & credit request state
  const [simModality, setSimModality] = useState<ServiceModality>('mensualidad');
  const [simCount, setSimCount] = useState(3);
  const [simDueDates, setSimDueDates] = useState<string[]>([
    addDaysIso(todayIsoDate(), 10),
    addDaysIso(todayIsoDate(), 40),
    addDaysIso(todayIsoDate(), 70),
  ]);
  const [simAcceptedTerms, setSimAcceptedTerms] = useState(false);

  // Contract detail modal
  const [detailContract, setDetailContract] = useState<CreditContract | null>(null);

  // Payment report form
  const [selectedInstallmentId, setSelectedInstallmentId] = useState('');
  const [selectedBankId, setSelectedBankId] = useState('');
  const [originBank, setOriginBank] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [reportedVes, setReportedVes] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayIsoDate());
  const [receiptImage, setReceiptImage] = useState('');
  const [copiedBankId, setCopiedBankId] = useState<string | null>(null);

  // Activity filter
  const [activitySearch, setActivitySearch] = useState('');
  const [activityType, setActivityType] = useState<'todos' | 'contrato' | 'pago'>('todos');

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
        query(collection(db, 'credit_requests'), where('customerId', '==', uid)),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CreditRequestDoc, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setCreditRequests(list);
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

  const nextInstallment = unpaidInstallments[0] || null;

  const selectedInstallment = useMemo(
    () => unpaidInstallments.find((i) => i.id === selectedInstallmentId) || nextInstallment,
    [unpaidInstallments, selectedInstallmentId, nextInstallment]
  );

  const groupedInstallmentsByMonth = useMemo(() => {
    const groups: Record<string, CreditInstallment[]> = {};
    installments.forEach((inst) => {
      const m = inst.dueMonth || inst.dueDate.slice(0, 7);
      if (!groups[m]) groups[m] = [];
      groups[m].push(inst);
    });
    return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
  }, [installments]);

  const timelineItems = useMemo(() => {
    const items = [
      ...contracts.map((c) => ({
        id: c.id,
        kind: 'contrato' as const,
        title: `Contrato ${c.serviceModality.toUpperCase()} (${c.installmentCount} cuotas)`,
        subtitle: `Período ${c.servicePeriodKey} · Estado: ${c.status}`,
        amountLabel: formatUsdCents(c.totalFinancedCents),
        date: c.createdAt,
        status: c.status,
        report: null as PaymentReport | null,
      })),
      ...reports.map((r) => ({
        id: r.id,
        kind: 'pago' as const,
        title: `Pago Ref. ${r.referenceNumber} (${r.originBank})`,
        subtitle: r.rejectionReason ? `Rechazado: ${r.rejectionReason}` : `BCV Bs. ${r.appliedBcvRate.toFixed(4)}`,
        amountLabel: formatVesCents(r.reportedAmountVesCents),
        date: r.createdAt,
        status: r.status,
        report: r as PaymentReport | null,
      })),
    ];
    items.sort((a, b) => b.date.localeCompare(a.date));
    return items.filter((it) => {
      if (activityType !== 'todos' && it.kind !== activityType) return false;
      if (activitySearch.trim()) {
        const q = activitySearch.toLowerCase();
        return it.title.toLowerCase().includes(q) || it.subtitle.toLowerCase().includes(q);
      }
      return true;
    });
  }, [contracts, reports, activityType, activitySearch]);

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

  const currentTierId: CreditTierId = creditProfile?.tierId || 'bronce';
  const activeTierRule = ruleVersion.tiers[currentTierId];
  const nextTierIdx = Math.min(TIER_ORDER.length - 1, TIER_ORDER.indexOf(currentTierId) + 1);
  const nextTierRule = ruleVersion.tiers[TIER_ORDER[nextTierIdx]];
  const limitCents = creditProfile?.creditLimitCents ?? activeTierRule.creditLimitCents;
  const usedCents = creditProfile?.usedCreditCents ?? 0;
  const availableCents = creditProfile?.availableCreditCents ?? Math.max(0, limitCents - usedCents);
  const utilizationPct = limitCents > 0 ? Math.min(100, Math.round((usedCents / limitCents) * 100)) : 0;
  const points = creditProfile?.points ?? 0;
  const pointsPct =
    nextTierRule.minPointsRequired > 0
      ? Math.min(100, Math.round((points / nextTierRule.minPointsRequired) * 100))
      : 100;

  const simPreview = (() => {
    try {
      return previewCreditPlan({
        cashPriceCents: SERVICE_CASH_PRICES_CENTS[simModality],
        tierId: currentTierId,
        installmentCount: simCount,
        ruleVersion,
        dueDates: simDueDates.slice(0, simCount),
      });
    } catch {
      return null;
    }
  })();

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

  const handleSubmitCreditRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simPreview) return;
    if (!simAcceptedTerms) {
      setErrorMsg('Debes leer y aceptar las condiciones completas antes de solicitar financiamiento.');
      return;
    }
    if (profile.verificationStatus !== 'aprobado') {
      setErrorMsg('Tu verificación de identidad (KYC) debe estar aprobada antes de solicitar financiamiento.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await addDoc(collection(db, 'credit_requests'), {
        customerId: firebaseUser.uid,
        customerName: profile.fullName,
        serviceModality: simModality,
        servicePeriodKey: computePeriodKey(simModality),
        installmentCount: simCount,
        dueDates: simDueDates.slice(0, simCount),
        estimatedTotalUsdCents: simPreview.totalFinancedCents,
        status: 'pendiente',
        createdAt: new Date().toISOString(),
      });
      setSimAcceptedTerms(false);
      setFeedback('Solicitud de crédito enviada. El administrador la evaluará y aprobará en breve.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo enviar la solicitud.');
    } finally {
      setSubmitting(false);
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
      setFeedback('Reporte enviado (EN REVISIÓN). Un administrador confirmará tras verificar el abono bancario.');
      setTab('actividad');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo enviar el reporte de pago.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadStatement = () => {
    downloadCsv(
      `estado-cuenta-alba-${todayIsoDate()}.csv`,
      ['Fecha', 'Tipo', 'Detalle', 'Referencia / Período', 'Monto', 'Estado'],
      timelineItems.map((it) => [formatShortDate(it.date), it.kind, it.title, it.subtitle, it.amountLabel, it.status])
    );
  };

  const handleDownloadReceipt = (rep: PaymentReport) => {
    const safeHtml = (s: string) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Recibo Alba Credit · ${safeHtml(rep.id)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; padding: 32px; }
    .card { max-width: 540px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 20px; padding: 28px; }
    .brand { color: #f97316; font-weight: 800; font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; }
    h1 { margin: 6px 0 18px; font-size: 22px; }
    .row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #334155; font-size: 14px; }
    .row strong { color: #ffffff; }
    .muted { color: #94a3b8; font-size: 12px; margin-top: 18px; }
    @media print { body { background: #fff; color: #0f172a; } .card { background: #fff; border-color: #cbd5e1; } .row strong { color: #0f172a; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">Alba Fitness · Alba Credit</div>
    <h1>Comprobante Oficial de Pago</h1>
    <div class="row"><span>Recibo Nº</span><strong>${safeHtml(rep.id)}</strong></div>
    <div class="row"><span>Cliente</span><strong>${safeHtml(profile.fullName)} (${safeHtml(profile.idNumber)})</strong></div>
    <div class="row"><span>Estado</span><strong>${safeHtml(rep.status)}</strong></div>
    <div class="row"><span>Banco origen</span><strong>${safeHtml(rep.originBank)}</strong></div>
    <div class="row"><span>Referencia</span><strong>${safeHtml(rep.referenceNumber)}</strong></div>
    <div class="row"><span>Fecha de pago</span><strong>${safeHtml(formatShortDate(rep.paymentDate))}</strong></div>
    <div class="row"><span>Monto reportado (VES)</span><strong>${safeHtml(formatVesCents(rep.reportedAmountVesCents))}</strong></div>
    <div class="row"><span>Tasa oficial BCV aplicada</span><strong>Bs. ${rep.appliedBcvRate.toFixed(4)} (${safeHtml(formatShortDate(rep.appliedBcvEffectiveDate))})</strong></div>
    <div class="row"><span>Acreditado (USD)</span><strong>${safeHtml(formatUsdCents(rep.confirmedUsdCents ?? rep.expectedAmountUsdCents))}</strong></div>
    <div class="row"><span>Confirmado el</span><strong>${safeHtml(formatShortDate(rep.reviewedAt || rep.createdAt))}</strong></div>
    <p class="muted">Documento generado desde Alba Credit. Conserve este comprobante como respaldo verificable de su pago.</p>
  </div>
</body>
</html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `recibo-alba-${rep.referenceNumber || rep.id}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const nextInstVes =
    nextInstallment && bcvQuote?.available && bcvQuote.rate
      ? convertUsdCentsToVesCents(nextInstallment.remainingUsdCents, bcvQuote.rate)
      : null;

  const expectedSelectedVesCents =
    selectedInstallment && bcvQuote?.available && bcvQuote.rate
      ? convertUsdCentsToVesCents(selectedInstallment.remainingUsdCents, bcvQuote.rate)
      : null;

  const navTabs: { id: ClientTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'inicio', label: 'Inicio', icon: Home },
    { id: 'credito', label: 'Crédito', icon: CreditCard },
    { id: 'pagar', label: 'Pagar', icon: Building2 },
    { id: 'actividad', label: 'Actividad', icon: Activity },
    { id: 'perfil', label: 'Perfil', icon: User },
  ];

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 pb-24 pt-6 sm:px-6 md:pb-10">
      {/* Desktop Top Tabs */}
      <div className="hidden items-center justify-between gap-3 md:flex">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-[11px] font-bold text-orange-300">
            Alba Credit · {activeTierRule.label}
          </span>
          <h1 className="mt-1.5 text-2xl font-extrabold text-white">Hola, {profile.fullName.split(' ')[0]}</h1>
        </div>
        <div className="flex gap-1.5">
          {navTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                tab === item.id
                  ? 'bg-orange-500 text-slate-950 shadow-lg shadow-orange-500/20'
                  : 'border border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <item.icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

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

      {/* TAB 1: INICIO (Cashea-inspired priority actions) */}
      {tab === 'inicio' && (
        <div className="space-y-5">
          <section className="rounded-3xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-950 p-6 shadow-2xl">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-orange-400">Línea de crédito Alba · Nivel {activeTierRule.label}</p>
                <p className="mt-1 text-3xl font-extrabold text-white tabular-nums">
                  {formatUsdCents(availableCents)} <span className="text-xs font-semibold text-emerald-400">disponible</span>
                </p>
                <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
                  Utilizado: {formatUsdCents(usedCents)} de {formatUsdCents(limitCents)} ({utilizationPct}%)
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (nextInstallment) setSelectedInstallmentId(nextInstallment.id);
                  setTab('pagar');
                }}
                className="rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 px-5 py-3 text-xs font-extrabold text-slate-950 shadow-lg shadow-orange-500/25 transition hover:brightness-110"
              >
                PAGAR CUOTA
              </button>
            </div>

            <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-400 transition-all"
                style={{ width: `${utilizationPct}%` }}
              />
            </div>

            {/* Next installment hero */}
            <div className="mt-5 rounded-2xl border border-orange-500/30 bg-orange-500/10 p-4">
              {nextInstallment ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-orange-300">Próximo vencimiento</p>
                    <p className="mt-0.5 text-lg font-extrabold text-white tabular-nums">
                      {formatUsdCents(nextInstallment.remainingUsdCents)}{' '}
                      <span className="text-xs font-semibold text-orange-200">
                        {nextInstVes !== null ? `(${formatVesCents(nextInstVes)} @ BCV)` : '(VES pendiente BCV)'}
                      </span>
                    </p>
                    <p className="text-xs text-slate-300">
                      Cuota {nextInstallment.installmentNumber}/{nextInstallment.totalInstallments} · Vence el{' '}
                      <strong>{formatShortDate(nextInstallment.dueDate)}</strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedInstallmentId(nextInstallment.id);
                      setTab('pagar');
                    }}
                    className="rounded-xl bg-white px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-slate-200"
                  >
                    Reportar pago →
                  </button>
                </div>
              ) : (
                <p className="text-xs text-emerald-200">
                  ¡Excelente! No tienes cuotas pendientes por vencer. Puedes simular un financiamiento en la pestaña <strong>Crédito</strong>.
                </p>
              )}
            </div>
          </section>

          {/* Level Progress Card (Krece-inspired) */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <Award className="h-4 w-4 text-orange-400" />
                Progreso hacia {nextTierRule.label}
              </h2>
              <span className="text-xs font-bold text-orange-300 tabular-nums">
                {points} / {nextTierRule.minPointsRequired} pts
              </span>
            </div>
            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div className="h-full rounded-full bg-emerald-400" style={{ width: `${pointsPct}%` }} />
            </div>
            <p className="mt-2 text-xs text-slate-400">
              Cupo {nextTierRule.label}: <strong className="text-white">{formatUsdCents(nextTierRule.creditLimitCents)}</strong> · Requiere{' '}
              {nextTierRule.minCompletedCredits} crédito(s) completado(s) y 0 retrasos.
            </p>
          </section>

          {/* Recent Activity Preview */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-white">Actividad reciente</h2>
              <button type="button" onClick={() => setTab('actividad')} className="text-xs font-semibold text-orange-400">
                Ver todo →
              </button>
            </div>
            {timelineItems.length === 0 ? (
              <p className="text-xs text-slate-400">Sin movimientos registrados todavía.</p>
            ) : (
              <div className="space-y-2">
                {timelineItems.slice(0, 4).map((it) => (
                  <div key={it.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs">
                    <div>
                      <p className="font-bold text-white">{it.title}</p>
                      <p className="text-[11px] text-slate-400">{formatShortDate(it.date)} · {it.subtitle}</p>
                    </div>
                    <span className="font-extrabold text-orange-300 tabular-nums">{it.amountLabel}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: CRÉDITO (Simulator + Credit Requests + Active Contracts with Detail Modal) */}
      {tab === 'credito' && (
        <div className="space-y-6">
          {/* Transparent Credit Simulator */}
          <form onSubmit={handleSubmitCreditRequest} className="space-y-4 rounded-3xl border border-orange-500/30 bg-slate-900/70 p-5">
            <div className="flex items-center gap-2">
              <Calculator className="h-5 w-5 text-orange-400" />
              <div>
                <h2 className="text-sm font-bold text-white">Simulador y Solicitud de Alba Credit</h2>
                <p className="text-[11px] text-slate-400">
                  Conoce el costo total exacto y las fechas antes de enviar tu solicitud para evaluación y aprobación.
                </p>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-300">Servicio de Alba Fitness</label>
                <select
                  value={simModality}
                  onChange={(e) => setSimModality(e.target.value as ServiceModality)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                >
                  <option value="sesion">Sesión individual ($1.50)</option>
                  <option value="semana">Plan semanal ($5.00)</option>
                  <option value="mensualidad">Mensualidad ($18.00)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Número de cuotas (máx. 3)</label>
                <select
                  value={simCount}
                  onChange={(e) => setSimCount(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                >
                  <option value={1}>1 cuota</option>
                  <option value={2}>2 cuotas</option>
                  <option value={3}>3 cuotas mensuales</option>
                </select>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              {Array.from({ length: simCount }).map((_, idx) => (
                <div key={idx}>
                  <label className="mb-1 block text-[11px] text-slate-400">Fecha estimada cuota {idx + 1}</label>
                  <input
                    type="date"
                    value={simDueDates[idx]}
                    onChange={(e) => {
                      const next = [...simDueDates];
                      next[idx] = e.target.value;
                      setSimDueDates(next);
                    }}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  />
                </div>
              ))}
            </div>

            {simPreview && (
              <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4 text-xs space-y-2">
                <div className="grid grid-cols-3 gap-2 tabular-nums">
                  <div>
                    <p className="text-slate-400">Precio contado</p>
                    <p className="font-bold text-white">{formatUsdCents(simPreview.cashPriceCents)}</p>
                  </div>
                  <div>
                    <p className="text-slate-400">Cargo ({(simPreview.financingFeeBps / 100).toFixed(1)}%)</p>
                    <p className="font-bold text-amber-300">{formatUsdCents(simPreview.financingFeeCents)}</p>
                  </div>
                  <div>
                    <p className="text-slate-400">Total financiado</p>
                    <p className="font-extrabold text-orange-400">{formatUsdCents(simPreview.totalFinancedCents)}</p>
                  </div>
                </div>
                <div className="border-t border-slate-800 pt-2">
                  {simPreview.installments.map((inst) => (
                    <div key={inst.installmentNumber} className="flex justify-between py-0.5 text-[11px] text-slate-300 tabular-nums">
                      <span>Cuota {inst.installmentNumber} · Vence {formatShortDate(inst.dueDate)}</span>
                      <span className="font-bold text-white">{formatUsdCents(inst.amountUsdCents)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={simAcceptedTerms}
                onChange={(e) => setSimAcceptedTerms(e.target.checked)}
                className="mt-0.5 accent-orange-500"
              />
              <span>
                He leído las condiciones completas, el costo total en USD, las fechas de vencimiento y la política de pago en VES a tasa oficial BCV.
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting || !simAcceptedTerms}
              className="w-full rounded-xl bg-orange-500 py-3 text-xs font-bold text-slate-950 hover:bg-orange-400 disabled:opacity-40"
            >
              {submitting ? 'Enviando solicitud...' : 'Enviar solicitud de financiamiento'}
            </button>
          </form>

          {/* Credit Requests Status */}
          {creditRequests.length > 0 && (
            <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
              <h2 className="mb-3 text-sm font-bold text-white">Mis solicitudes ({creditRequests.length})</h2>
              <div className="space-y-2">
                {creditRequests.map((req) => (
                  <div key={req.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
                    <div>
                      <p className="font-bold text-white">
                        {req.serviceModality.toUpperCase()} · {req.installmentCount} cuota(s) ({req.servicePeriodKey})
                      </p>
                      <p className="text-[11px] text-slate-400">Estimado: {formatUsdCents(req.estimatedTotalUsdCents)}</p>
                    </div>
                    <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                      {req.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Active & Completed Contracts */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-3 text-sm font-bold text-white">Contratos ({contracts.length})</h2>
            {contracts.length === 0 ? (
              <p className="text-xs text-slate-400">Aún no tienes contratos formalizados.</p>
            ) : (
              <div className="space-y-3">
                {contracts.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">{c.serviceModality.toUpperCase()} · {c.servicePeriodKey}</p>
                      <p className="text-slate-400">
                        Total: {formatUsdCents(c.totalFinancedCents)} · Pendiente:{' '}
                        <strong className="text-orange-300">{formatUsdCents(c.remainingUsdCents)}</strong>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDetailContract(c)}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 font-semibold text-white hover:border-orange-500"
                    >
                      Ver expediente
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Monthly Installments Calendar */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-white">
              <Calendar className="h-4 w-4 text-orange-400" />
              Calendario de cuotas por mes ({installments.length})
            </h2>
            {groupedInstallmentsByMonth.length === 0 ? (
              <p className="text-xs text-slate-400">No tienes cuotas programadas en tu calendario.</p>
            ) : (
              <div className="space-y-4">
                {groupedInstallmentsByMonth.map(([monthKey, items]) => (
                  <div key={monthKey} className="space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-orange-300">{monthKey}</p>
                    {items.map((inst) => {
                      const instVes =
                        bcvQuote?.available && bcvQuote.rate
                          ? convertUsdCentsToVesCents(inst.remainingUsdCents, bcvQuote.rate)
                          : null;
                      return (
                        <div
                          key={inst.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/70 px-4 py-3 text-xs"
                        >
                          <div>
                            <p className="font-bold text-white">
                              Cuota {inst.installmentNumber}/{inst.totalInstallments} · Vence {formatShortDate(inst.dueDate)}
                            </p>
                            <p className="text-[11px] text-slate-400 tabular-nums">
                              Saldo: <strong className="text-white">{formatUsdCents(inst.remainingUsdCents)}</strong>
                              {instVes !== null && inst.remainingUsdCents > 0 ? ` (${formatVesCents(instVes)} @ BCV)` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                                STATUS_BADGES[inst.status] || STATUS_BADGES.pendiente
                              }`}
                            >
                              {inst.status}
                            </span>
                            {inst.status !== 'pagada' && inst.remainingUsdCents > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedInstallmentId(inst.id);
                                  setTab('pagar');
                                }}
                                className="rounded-lg bg-orange-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-orange-400"
                              >
                                Pagar
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: PAGAR */}
      {tab === 'pagar' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-5">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Building2 className="h-4 w-4 text-orange-400" />
              Cuentas bancarias receptoras
            </h2>
            {bankAccounts.length === 0 ? (
              <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
                Los datos bancarios aún no están configurados por el administrador. El reporte permanece bloqueado.
              </div>
            ) : (
              bankAccounts.map((b) => (
                <div
                  key={b.id}
                  onClick={() => setSelectedBankId(b.id)}
                  className={`cursor-pointer rounded-2xl border p-4 text-xs transition ${
                    selectedBankId === b.id ? 'border-orange-500 bg-orange-500/10' : 'border-slate-800 bg-slate-950/70'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">{b.bankName}</span>
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleCopyBank(b);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-orange-300"
                    >
                      {copiedBankId === b.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedBankId === b.id ? 'Copiado' : 'Copiar'}</span>
                    </button>
                  </div>
                  <div className="mt-2 space-y-1 text-slate-300">
                    <p><strong>Titular:</strong> {b.accountHolder}</p>
                    <p><strong>RIF / Cédula:</strong> {b.taxOrPersonalId}</p>
                    <p><strong>Cuenta / Pago Móvil:</strong> {b.accountNumberOrPhone}</p>
                    <p><strong>Tipo:</strong> {b.accountType.toUpperCase()} ({b.currency})</p>
                    {b.instructions && <p className="text-[11px] text-slate-400">{b.instructions}</p>}
                  </div>
                </div>
              ))
            )}
          </section>

          <form onSubmit={handleSubmitReport} className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-7">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Receipt className="h-4 w-4 text-orange-400" />
              Reportar pago bancario
            </h2>

            <div>
              <label className="mb-1 block text-xs text-slate-300">Cuota seleccionada</label>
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
                      Cuota {i.installmentNumber}/{i.totalInstallments} · Vence {formatShortDate(i.dueDate)} ·{' '}
                      {formatUsdCents(i.remainingUsdCents)} ({i.status})
                    </option>
                  ))
                )}
              </select>
            </div>

            {selectedInstallment && (
              <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-4 text-xs">
                <div className="grid grid-cols-2 gap-2 tabular-nums">
                  <div>
                    <p className="text-slate-400">Saldo cuota (USD)</p>
                    <p className="text-lg font-extrabold text-white">{formatUsdCents(selectedInstallment.remainingUsdCents)}</p>
                  </div>
                  <div>
                    <p className="text-slate-400">Total a transferir (VES)</p>
                    <p className="text-lg font-extrabold text-orange-400">
                      {expectedSelectedVesCents !== null ? formatVesCents(expectedSelectedVesCents) : 'No disponible'}
                    </p>
                  </div>
                </div>
                <p className="mt-2 border-t border-slate-800 pt-2 text-[11px] text-slate-400">
                  Tasa BCV: {bcvQuote?.rate ? `Bs. ${bcvQuote.rate.toFixed(4)}` : 'Indisponible'} · Vigencia:{' '}
                  {formatShortDate(bcvQuote?.effectiveDate)} · Estado: {bcvQuote?.verificationStatus || 'INDISPONIBLE'}
                </p>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <input required value={originBank} onChange={(e) => setOriginBank(e.target.value)} placeholder="Banco de origen *" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white" />
              <input required value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} placeholder="Número de referencia *" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white" />
              <input type="number" step="0.01" min="0.01" required value={reportedVes} onChange={(e) => setReportedVes(e.target.value)} placeholder="Monto transferido (VES) *" className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white tabular-nums" />
              <input type="date" required value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white" />
            </div>

            <div className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs">
              <span className="text-slate-300">{receiptImage ? 'Comprobante listo (privado)' : 'Adjuntar comprobante *'}</span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-semibold text-white">
                <Upload className="h-3.5 w-3.5" />
                <span>{receiptImage ? 'Cambiar' : 'Subir imagen'}</span>
                <input type="file" accept="image/*" onChange={handleReceiptUpload} className="hidden" />
              </label>
            </div>

            <p className="flex items-start gap-1.5 text-[11px] text-slate-400">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orange-400" />
              <span>Tu pago quedará en estado <strong>EN REVISIÓN</strong> hasta confirmación bancaria del administrador.</span>
            </p>

            <button
              type="submit"
              disabled={submitting || bankAccounts.length === 0 || !selectedInstallment || !bcvQuote?.available}
              className="w-full rounded-xl bg-orange-500 py-3 text-xs font-bold text-slate-950 hover:bg-orange-400 disabled:opacity-40"
            >
              {submitting ? 'Enviando...' : 'Enviar reporte de transferencia'}
            </button>
          </form>
        </div>
      )}

      {/* TAB 4: ACTIVIDAD */}
      {tab === 'actividad' && (
        <section className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-white">Línea de tiempo financiera ({timelineItems.length})</h2>
            <button
              type="button"
              onClick={handleDownloadStatement}
              className="inline-flex items-center gap-1.5 rounded-xl border border-orange-500/40 bg-orange-500/10 px-3.5 py-2 text-xs font-bold text-orange-300 hover:bg-orange-500/20"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Descargar estado de cuenta (CSV)</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="text"
                value={activitySearch}
                onChange={(e) => setActivitySearch(e.target.value)}
                placeholder="Buscar referencia o período..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-white"
              />
            </div>
            <select
              value={activityType}
              onChange={(e) => setActivityType(e.target.value as 'todos' | 'contrato' | 'pago')}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            >
              <option value="todos">Todos los eventos</option>
              <option value="contrato">Contratos</option>
              <option value="pago">Pagos bancarios</option>
            </select>
          </div>

          {timelineItems.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">No se encontraron movimientos.</p>
          ) : (
            <div className="space-y-2.5">
              {timelineItems.map((it) => (
                <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs">
                  <div>
                    <p className="font-bold text-white">{it.title}</p>
                    <p className="text-[11px] text-slate-400">{formatShortDate(it.date)} · {it.subtitle}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    {it.report && (it.report.status === 'CONFIRMED' || it.report.status === 'PARTIAL') && (
                      <button
                        type="button"
                        onClick={() => handleDownloadReceipt(it.report!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <Receipt className="h-3 w-3" />
                        <span>Recibo</span>
                      </button>
                    )}
                    <div className="text-right tabular-nums">
                      <p className="font-extrabold text-white">{it.amountLabel}</p>
                      <span className="text-[10px] font-bold uppercase text-orange-300">{it.status}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 5: PERFIL */}
      {tab === 'perfil' && (
        <div className="grid gap-6 md:grid-cols-2">
          <section className="space-y-3 rounded-3xl border border-slate-800 bg-slate-900/60 p-5 text-xs">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <User className="h-4 w-4 text-orange-400" />
              Información personal e identidad (KYC)
            </h2>
            <p><strong className="text-slate-400">Nombre:</strong> <span className="text-white">{profile.fullName}</span></p>
            <p><strong className="text-slate-400">Cédula:</strong> <span className="text-white">{profile.idNumber}</span></p>
            <p><strong className="text-slate-400">Correo:</strong> <span className="text-white">{profile.email}</span></p>
            <p><strong className="text-slate-400">Teléfono / WhatsApp:</strong> <span className="text-white">{profile.phone}</span></p>
            <p className="flex items-center gap-2 pt-1">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <span>Estado KYC: <strong className="uppercase text-emerald-300">{profile.verificationStatus}</strong></span>
            </p>
          </section>

          <section className="space-y-3 rounded-3xl border border-slate-800 bg-slate-900/60 p-5 text-xs">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Award className="h-4 w-4 text-orange-400" />
              Niveles y beneficios Alba Credit
            </h2>
            <div className="grid grid-cols-2 gap-2">
              {TIER_ORDER.map((tId) => {
                const t = ruleVersion.tiers[tId];
                const isCurrent = tId === currentTierId;
                return (
                  <div
                    key={tId}
                    className={`rounded-2xl border p-3 ${
                      isCurrent ? 'border-orange-500 bg-orange-500/15' : 'border-slate-800 bg-slate-950/70'
                    }`}
                  >
                    <p className="font-bold text-white">{t.label} {isCurrent ? '· Actual' : ''}</p>
                    <p className="mt-0.5 text-orange-300 font-extrabold tabular-nums">{formatUsdCents(t.creditLimitCents)}</p>
                    <p className="text-[10px] text-slate-400">{t.minPointsRequired} pts · {t.minCompletedCredits} créditos</p>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* Contract Detail Modal */}
      {detailContract && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg space-y-4 rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-extrabold text-white">
                <FileText className="h-4 w-4 text-orange-400" />
                Expediente de contrato · {detailContract.servicePeriodKey}
              </h3>
              <button type="button" onClick={() => setDetailContract(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs tabular-nums">
              <p>Contado: <strong>{formatUsdCents(detailContract.cashPriceCents)}</strong></p>
              <p>Cargo: <strong>{formatUsdCents(detailContract.financingFeeCents)}</strong></p>
              <p>Total: <strong className="text-orange-300">{formatUsdCents(detailContract.totalFinancedCents)}</strong></p>
              <p>Pendiente: <strong className="text-white">{formatUsdCents(detailContract.remainingUsdCents)}</strong></p>
              <p>Regla congelada: <strong>{detailContract.ruleVersionId}</strong></p>
              <p>Aceptado: <strong>{formatShortDate(detailContract.acceptedByCustomerAt)}</strong></p>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-300">Cuotas del contrato</p>
              {installments
                .filter((i) => i.contractId === detailContract.id)
                .map((i) => (
                  <div key={i.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs">
                    <span>Cuota {i.installmentNumber}/{i.totalInstallments} · Vence {formatShortDate(i.dueDate)}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${STATUS_BADGES[i.status]}`}>
                      {formatUsdCents(i.amountUsdCents)} · {i.status}
                    </span>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* Mobile Fixed 5-Tab Bottom Navigation Bar */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 grid grid-cols-5 border-t border-slate-800 bg-slate-950/95 px-2 py-2 backdrop-blur-xl md:hidden">
        {navTabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center gap-0.5 rounded-xl py-1 text-[10px] font-bold transition ${
                active ? 'text-orange-400' : 'text-slate-400'
              }`}
            >
              <item.icon className="h-4 w-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </main>
  );
};
