import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { addDoc, collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  Activity,
  Award,
  Calculator,
  Calendar,
  CreditCard,
  Download,
  FileText,
  Home,
  Receipt,
  Search,
  User,
} from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { useAuth } from '../context/AuthContext';
import { db } from '../firebase';
import { albaCreditApi } from '../services/albaCreditClient';
import { submitExtensionRequest } from '../services/firestoreService';
import type { FiadoAccount } from '../types';
import { addDaysIso, computePeriodKey, formatShortDate, todayIsoDate } from '../utils/financeEngine';
import { downloadCsv } from '../utils/csvExport';
import { openPrintablePdf } from '../utils/pdfExport';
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
import {
  assignInstallmentMonthAndDays,
  computeInstallmentLateFeeCents,
  computeInstallmentSurchargeBps,
  previewCreditPlan,
} from '../../shared/albaCredit/installmentEngine';
import {
  computeMaxUsableBonusCents,
  getEffectiveBonusBalanceCents,
  getPlatinumRefillProgress,
} from '../../shared/albaCredit/levelsEngine';
import { Badge, Button, Card, DateRange, EmptyState, HelpTerm, Input, Skeleton, Stepper, Tabs } from '../components/ui/Primitives';
import { BottomNav, BottomSheet, CoachMark, Modal } from '../components/ui/Overlays';
import { useToast } from '../components/ui/ToastProvider';
import { ClientCalendarGrid } from '../components/client/ClientCalendarGrid';
import { ClientPayWizard } from '../components/client/ClientPayWizard';
import { ClientProfileSections } from '../components/client/ClientProfileSections';

type ClientTab = 'inicio' | 'credito' | 'pagar' | 'actividad' | 'perfil';
type CreditSubTab = 'linea' | 'contratos' | 'calendario';
type ContractFilter = 'activos' | 'finalizados' | 'solicitudes';

interface CreditRequestDoc {
  id: string;
  customerId: string;
  customerName: string;
  serviceModality: ServiceModality;
  servicePeriodKey: string;
  installmentCount: number;
  dueDates: string[];
  estimatedTotalUsdCents: number;
  bonusReservedCents?: number;
  status: 'pendiente' | 'aprobada' | 'rechazada';
  rejectionReason?: string | null;
  createdAt: string;
}

const TIER_ORDER: CreditTierId[] = ['bronce', 'plata', 'oro', 'platino'];

const CLIENT_COACH_STEPS = [
  { title: '🎁 Tu Bono de regalo es un descuento', body: 'El Bono de regalo NO limita tus solicitudes de crédito: puedes pedir crédito aunque tu bono sea $0 y decidir si usarlo para descontar hasta el 50%.' },
  { title: 'Fechas fáciles por día', body: 'Al solicitar un crédito en 1 a 3 cuotas, la app asigna el mes automáticamente y tú solo eliges los días que prefieras.' },
  { title: 'Paga, suma puntos y sube de nivel', body: 'Cada $1 real pagado a tiempo suma 1 punto (+5 al completar el plan). Sube de Bronce ($6) a Plata ($9), Oro ($18) y Platino ($27).' },
];

export const ClientCreditHub: React.FC = () => {
  const { firebaseUser, profile, loading, effectiveRole, switchAccount } = useAuth();
  const toast = useToast();

  const [tab, setTab] = useState<ClientTab>('inicio');
  const [creditSubTab, setCreditSubTab] = useState<CreditSubTab>('linea');
  const [contractFilter, setContractFilter] = useState<ContractFilter>('activos');

  const [creditProfile, setCreditProfile] = useState<CreditProfile | null>(null);
  const [legacyAccount, setLegacyAccount] = useState<FiadoAccount | null>(null);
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
    nextRate?: number | null;
    nextEffectiveDate?: string | null;
    fetchedAt?: string | null;
    warning?: string;
  } | null>(null);

  // Pay wizard pre-selection
  const [paySelectedIds, setPaySelectedIds] = useState<string[]>([]);

  // 3-step Simulator Sheet (Rule 1B-A, 1B-B, 1B-C)
  const [simOpen, setSimOpen] = useState(false);
  const [simStep, setSimStep] = useState(0);
  const [simModality, setSimModality] = useState<ServiceModality>('mensualidad');
  const [simCount, setSimCount] = useState(3);
  const [simSelectedDays, setSimSelectedDays] = useState<number[]>([]);
  const [simBonusCents, setSimBonusCents] = useState(0);
  const [simAcceptedTerms, setSimAcceptedTerms] = useState(false);
  const [simSubmitting, setSimSubmitting] = useState(false);

  // Contract detail sheet
  const [detailContract, setDetailContract] = useState<CreditContract | null>(null);

  // Extension request modal
  const [extOpen, setExtOpen] = useState(false);
  const [extDays, setExtDays] = useState(7);
  const [extReason, setExtReason] = useState('');
  const [extSending, setExtSending] = useState(false);

  // Activity filters
  const [activityChip, setActivityChip] = useState<'todo' | 'pago' | 'credito' | 'ajuste'>('todo');
  const [activitySearch, setActivitySearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // First-time tutorial
  const [coachOpen, setCoachOpen] = useState(false);

  // Rule 1B-A Protection 2: Gym monthly bonus budget status
  const [bonusBudget, setBonusBudget] = useState<{
    remainingBudgetCents: number;
    budgetExhausted: boolean;
  } | null>(null);

  // Rule 1B-G: One-time level-up medal + confetti celebration
  const [levelUpTier, setLevelUpTier] = useState<string | null>(null);
  const [animatedSimTotal, setAnimatedSimTotal] = useState<number>(0);

  const uid = firebaseUser?.uid || null;
  const hasProfile = Boolean(profile);

  useEffect(() => {
    if (loading || !uid) return;
    const key = `alba_tutorial_seen_client_${uid}`;
    if (!localStorage.getItem(key)) {
      setCoachOpen(true);
    }
    albaCreditApi
      .getBonusBudgetStatus()
      .then((b) => setBonusBudget({ remainingBudgetCents: b.remainingBudgetCents, budgetExhausted: b.budgetExhausted }))
      .catch(() => {});
  }, [uid, loading]);

  const finishCoach = () => {
    if (uid) localStorage.setItem(`alba_tutorial_seen_client_${uid}`, '1');
    setCoachOpen(false);
  };

  useEffect(() => {
    if (loading || !uid || !hasProfile || effectiveRole !== 'client') return;
    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(doc(db, 'credit_profiles', uid), (snap) => setCreditProfile(snap.exists() ? (snap.data() as CreditProfile) : null), () => {})
    );
    unsubs.push(
      onSnapshot(doc(db, 'fiado_accounts', uid), (snap) => setLegacyAccount(snap.exists() ? (snap.data() as FiadoAccount) : null), () => {})
    );
    unsubs.push(
      onSnapshot(doc(db, 'credit_rule_versions', 'active'), (snap) => {
        if (snap.exists()) setRuleVersion({ ...SIMULATION_DEFAULT_RULE_VERSION, ...(snap.data() as CreditRuleVersion) });
      }, () => {})
    );
    unsubs.push(
      onSnapshot(query(collection(db, 'credit_contracts'), where('customerId', '==', uid)), (snap) => {
        const list = snap.docs.map((d) => d.data() as CreditContract);
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setContracts(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(query(collection(db, 'credit_installments'), where('customerId', '==', uid)), (snap) => {
        const list = snap.docs.map((d) => d.data() as CreditInstallment);
        list.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
        setInstallments(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(query(collection(db, 'payment_reports'), where('customerId', '==', uid)), (snap) => {
        const list = snap.docs.map((d) => d.data() as PaymentReport);
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setReports(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(query(collection(db, 'credit_requests'), where('customerId', '==', uid)), (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CreditRequestDoc, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setCreditRequests(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(query(collection(db, 'bank_accounts'), where('active', '==', true)), (snap) => {
        setBankAccounts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BankAccountConfig, 'id'>) })));
      }, () => {})
    );

    albaCreditApi
      .getLatestBcvQuote()
      .then(setBcvQuote)
      .catch((err) =>
        setBcvQuote({
          available: false,
          verificationStatus: 'INDISPONIBLE',
          rate: null,
          effectiveDate: null,
          warning: err instanceof Error ? err.message : 'No se pudo consultar la tasa oficial BCV.',
        })
      );

    return () => {
      unsubs.forEach((u) => u());
      setCreditProfile(null);
      setLegacyAccount(null);
      setContracts([]);
      setInstallments([]);
      setReports([]);
      setCreditRequests([]);
    };
  }, [uid, hasProfile, effectiveRole, loading]);

  const handleRetryBcv = async () => {
    try {
      const fresh = await albaCreditApi.getLatestBcvQuote(undefined, true);
      setBcvQuote(fresh);
    } catch (err) {
      setBcvQuote({
        available: false,
        verificationStatus: 'INDISPONIBLE',
        rate: null,
        effectiveDate: null,
        warning: err instanceof Error ? err.message : 'No se pudo consultar la tasa oficial BCV.',
      });
    }
  };

  const today = todayIsoDate();
  const unpaidInstallments = useMemo(
    () => installments.filter((i) => i.status !== 'pagada' && i.remainingUsdCents > 0),
    [installments]
  );
  const hasOverdue = useMemo(
    () => unpaidInstallments.some((i) => i.status === 'vencida' || i.dueDate < today),
    [unpaidInstallments, today]
  );
  const nextInstallment = unpaidInstallments[0] || null;

  const timelineItems = useMemo(() => {
    const list = [
      ...contracts.map((c) => ({
        id: c.id,
        kind: 'credito' as const,
        title: `Plan ${c.serviceModality.toUpperCase()} (${c.installmentCount} cuota/s)`,
        subtitle: `Período ${c.servicePeriodKey} · ${c.status}`,
        amountLabel: formatUsdCents(c.totalFinancedCents),
        date: c.createdAt,
        status: c.status,
        report: null as PaymentReport | null,
      })),
      ...reports.map((r) => ({
        id: r.id,
        kind: (r.rejectionReason?.startsWith('REVERSADO') ? 'ajuste' : 'pago') as 'pago' | 'ajuste',
        title: `Pago Ref. ${r.referenceNumber} (${r.originBank})`,
        subtitle: r.rejectionReason ? r.rejectionReason : `BCV Bs. ${r.appliedBcvRate.toFixed(4)}`,
        amountLabel: formatVesCents(r.reportedAmountVesCents),
        date: r.createdAt,
        status: r.status,
        report: r as PaymentReport | null,
      })),
    ];
    list.sort((a, b) => b.date.localeCompare(a.date));
    return list.filter((it) => {
      if (activityChip !== 'todo' && it.kind !== activityChip) return false;
      const d = it.date.slice(0, 10);
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      if (activitySearch.trim()) {
        const q = activitySearch.toLowerCase();
        return it.title.toLowerCase().includes(q) || it.subtitle.toLowerCase().includes(q);
      }
      return true;
    });
  }, [contracts, reports, activityChip, activitySearch, dateFrom, dateTo]);

  // Unified single-system numbers (Rule 1B-A Gift Bonus + Rule 1B-D Points)
  const currentTierId: CreditTierId = creditProfile?.tierId || 'bronce';
  const activeTierRule = ruleVersion.tiers[currentTierId];
  const nextTierIdx = Math.min(TIER_ORDER.length - 1, TIER_ORDER.indexOf(currentTierId) + 1);
  const nextTierRule = ruleVersion.tiers[TIER_ORDER[nextTierIdx]];

  const legacyFiadoCents = Math.round(Number(legacyAccount?.currentDebt || 0) * 100);
  const albaUsedCents = creditProfile?.usedCreditCents ?? 0;
  const totalDebtCents = albaUsedCents + legacyFiadoCents;
  const tierBonusCents = activeTierRule.creditLimitCents; // $6 / $9 / $18 / $27
  const bonusState = creditProfile
    ? getEffectiveBonusBalanceCents({ profile: creditProfile, ruleVersion, hasOverdueInstallments: hasOverdue })
    : { availableBonusCents: tierBonusCents, regenerated: false };
  const availableBonusCents = bonusState.availableBonusCents;
  const usedBonusCents = Math.max(0, tierBonusCents - availableBonusCents);

  const ringData = [
    { name: 'Usado', value: Math.max(0, usedBonusCents), color: '#334155' },
    { name: 'Disponible', value: Math.max(1, availableBonusCents), color: '#10b981' },
  ];

  const currentPoints = creditProfile?.points ?? 0;
  const pointsNeededForNext = Math.max(0, nextTierRule.minPointsRequired - currentPoints);

  const nextInstDays = nextInstallment
    ? Math.round((new Date(`${nextInstallment.dueDate}T00:00:00Z`).getTime() - new Date(`${today}T00:00:00Z`).getTime()) / 86400000)
    : null;
  const nextInstVes =
    nextInstallment && bcvQuote?.available && bcvQuote.rate
      ? convertUsdCentsToVesCents(nextInstallment.remainingUsdCents, bcvQuote.rate)
      : null;

  // Rule 1B-C: App assigns month (>=10 days remaining -> current month, else next; shifts if >3/month)
  const monthAssignment = assignInstallmentMonthAndDays({
    todayIso: today,
    installmentCount: simCount,
    existingActiveInstallments: installments,
    maxPerCalendarMonth: ruleVersion.maxInstallmentsPerCalendarMonth,
  });

  const activeSimDates =
    simSelectedDays.length === simCount
      ? [...simSelectedDays]
          .sort((a, b) => a - b)
          .map((d) => `${monthAssignment.assignedMonth}-${String(d).padStart(2, '0')}`)
      : monthAssignment.suggestedDates;

  const simCashPriceCents = SERVICE_CASH_PRICES_CENTS[simModality];
  const simBonusCap = computeMaxUsableBonusCents({
    amountCents: simCashPriceCents,
    availableBonusCents,
    maxCoveragePercent: ruleVersion.bonusMaxCoveragePercent ?? 50,
    monthlyBudgetRemainingCents: bonusBudget ? bonusBudget.remainingBudgetCents : null,
  });
  const effectiveSimBonusCents = Math.min(simBonusCents, simBonusCap.maxUsableCents);

  const simPreview = (() => {
    try {
      return previewCreditPlan({
        cashPriceCents: simCashPriceCents,
        bonusAppliedCents: effectiveSimBonusCents,
        tierId: currentTierId,
        installmentCount: simCount,
        ruleVersion,
        dueDates: activeSimDates,
      });
    } catch {
      return null;
    }
  })();

  // Rule 1B-G: 300ms animated count-down when adjusting Gift Bonus
  const targetSimTotal = simPreview?.totalFinancedCents ?? 0;
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setAnimatedSimTotal(targetSimTotal);
      return;
    }
    const startVal = animatedSimTotal || targetSimTotal;
    const diff = targetSimTotal - startVal;
    if (diff === 0) {
      setAnimatedSimTotal(targetSimTotal);
      return;
    }
    const duration = 300;
    const startTime = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setAnimatedSimTotal(Math.round(startVal + diff * eased));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [targetSimTotal]);

  // Rule 1B-G: One-time level-up medal + confetti celebration
  useEffect(() => {
    if (!firebaseUser || !creditProfile || currentTierId === 'bronce') return;
    const key = `alba_tier_celebrated_${firebaseUser.uid}_${currentTierId}`;
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, '1');
      setLevelUpTier(activeTierRule.label);
    }
  }, [firebaseUser, creditProfile, currentTierId, activeTierRule.label]);

  if (loading) {
    return (
      <main className="mx-auto max-w-4xl space-y-4 px-4 py-8">
        <Skeleton className="h-44" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </main>
    );
  }
  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole === 'owner') return <Navigate to="/admin/finance" replace />;
  if (effectiveRole === 'staff') return <Navigate to="/staff/caja" replace />;
  if (!profile) return <Navigate to="/registro" replace />;

  const openPayWith = (ids: string[]) => {
    setPaySelectedIds(ids);
    setTab('pagar');
  };

  const toggleSimDay = (day: number) => {
    setSimSelectedDays((prev) => {
      if (prev.includes(day)) return prev.filter((d) => d !== day);
      if (prev.length >= simCount) return [...prev.slice(1), day].sort((a, b) => a - b);
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const handleSubmitCreditRequest = async () => {
    if (!simPreview) return;
    if (!simAcceptedTerms) {
      toast.warning('Debes aceptar las condiciones antes de enviar tu solicitud');
      return;
    }
    if (profile.verificationStatus !== 'aprobado') {
      toast.warning('Verificación pendiente', 'Tu identidad (KYC) debe estar aprobada antes de solicitar crédito.');
      return;
    }
    if (hasOverdue) {
      toast.warning('Cuota vencida', 'Regulariza tu cuota vencida antes de solicitar un nuevo crédito.');
      return;
    }
    setSimSubmitting(true);
    try {
      await albaCreditApi.submitCreditRequest({
        serviceModality: simModality,
        servicePeriodKey: computePeriodKey(simModality),
        installmentCount: simCount,
        dueDates: activeSimDates,
        estimatedTotalUsdCents: simPreview.totalFinancedCents,
        bonusReservedCents: effectiveSimBonusCents,
      });
      setSimOpen(false);
      setSimStep(0);
      setSimBonusCents(0);
      setSimSelectedDays([]);
      setSimAcceptedTerms(false);
      toast.success(
        'Solicitud enviada (En revisión)',
        effectiveSimBonusCents > 0
          ? `Tu bono de ${formatUsdCents(effectiveSimBonusCents)} quedó reservado. Si se rechaza, vuelve a tu cuenta automáticamente.`
          : 'El dueño revisará tu solicitud y te avisaremos en la campana.'
      );
      setTab('credito');
      setCreditSubTab('contratos');
      setContractFilter('solicitudes');
    } catch (err) {
      toast.error('Error al enviar solicitud', err instanceof Error ? err.message : '');
    } finally {
      setSimSubmitting(false);
    }
  };

  const handleExportPdfStatement = () => {
    openPrintablePdf({
      title: `Estado de Cuenta · ${profile.fullName}`,
      subtitle: `Cédula ${profile.idNumber} · Nivel ${activeTierRule.label} · Generado el ${formatShortDate(today)}`,
      summaryRows: [
        { label: '🎁 Bono de regalo disponible', value: formatUsdCents(availableBonusCents) },
        { label: 'Puntos acumulados', value: `${currentPoints} pts` },
        { label: 'Deuda total (Alba Credit + Fiado anterior)', value: formatUsdCents(totalDebtCents) },
        { label: 'Cuotas pendientes', value: String(unpaidInstallments.length) },
      ],
      tableHeaders: ['Fecha', 'Tipo', 'Detalle', 'Monto', 'Estado'],
      tableRows: timelineItems.map((it) => [formatShortDate(it.date), it.kind, it.title, it.amountLabel, it.status]),
    });
  };

  const handleExportCsvStatement = () => {
    downloadCsv(
      `estado-cuenta-alba-${today}.csv`,
      ['Fecha', 'Tipo', 'Detalle', 'Referencia', 'Monto', 'Estado'],
      timelineItems.map((it) => [formatShortDate(it.date), it.kind, it.title, it.subtitle, it.amountLabel, it.status])
    );
    toast.success('Estado de cuenta CSV descargado');
  };

  const handlePrintReceipt = (rep: PaymentReport) => {
    openPrintablePdf({
      title: `Recibo Oficial de Pago · Ref. ${rep.referenceNumber}`,
      subtitle: `Alba Fitness · Alba Credit · Cliente: ${profile.fullName} (${profile.idNumber})`,
      summaryRows: [
        { label: 'Recibo Nº', value: rep.id },
        { label: 'Estado', value: rep.status },
        { label: 'Banco origen / Referencia', value: `${rep.originBank} · ${rep.referenceNumber}` },
        { label: 'Fecha de pago', value: formatShortDate(rep.paymentDate) },
        { label: 'Monto reportado (Bs)', value: formatVesCents(rep.reportedAmountVesCents) },
        { label: 'Tasa oficial BCV', value: `Bs. ${rep.appliedBcvRate.toFixed(4)} (${formatShortDate(rep.appliedBcvEffectiveDate)})` },
        { label: 'Acreditado (USD)', value: formatUsdCents(rep.confirmedUsdCents ?? rep.expectedAmountUsdCents) },
        { label: 'Confirmado el', value: formatShortDate(rep.reviewedAt || rep.createdAt) },
      ],
    });
  };

  const handleRequestExtension = async () => {
    if (extReason.trim().length < 5) {
      toast.warning('Indica un motivo claro (mínimo 5 caracteres)');
      return;
    }
    setExtSending(true);
    try {
      await submitExtensionRequest({
        customerId: firebaseUser.uid,
        customerName: profile.fullName,
        requestedDays: extDays,
        reason: extReason.trim(),
        currentDueDate: nextInstallment?.dueDate || legacyAccount?.paymentDueDate || null,
      });
      setExtOpen(false);
      setExtReason('');
      toast.success('Prórroga solicitada', 'El administrador revisará tu solicitud.');
    } catch (err) {
      toast.error('No se pudo solicitar prórroga', err instanceof Error ? err.message : '');
    } finally {
      setExtSending(false);
    }
  };

  const activeContracts = contracts.filter((c) => c.status !== 'saldado');
  const finishedContracts = contracts.filter((c) => c.status === 'saldado');

  const bottomItems = [
    { id: 'inicio' as const, label: 'Inicio', icon: Home },
    { id: 'credito' as const, label: 'Crédito', icon: CreditCard },
    { id: 'pagar' as const, label: 'Pagar', icon: Receipt, elevated: true, dot: hasOverdue },
    { id: 'actividad' as const, label: 'Actividad', icon: Activity },
    { id: 'perfil' as const, label: 'Perfil', icon: User },
  ];

  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 pb-28 pt-5 sm:px-6 md:pb-10">
      {/* Desktop Tabs */}
      <div className="hidden items-center justify-between gap-3 md:flex">
        <div>
          <Badge tone="info">Nivel {activeTierRule.label}</Badge>
          <h1 className="mt-1 text-2xl font-extrabold text-white">Hola, {profile.fullName.split(' ')[0]}</h1>
        </div>
        <Tabs
          items={bottomItems.map((b) => ({ id: b.id, label: b.label }))}
          active={tab}
          onChange={setTab}
        />
      </div>

      {/* TAB 1: INICIO (Rule 1B-G order: 1 Próximo pago, 2 🎁 Bono, 3 Simular/Estado, 4 Créditos, 5 Puntos) */}
      {tab === 'inicio' && (
        <div className="animate-alba-tab space-y-4">
          <div className="flex items-center justify-between md:hidden">
            <div>
              <h1 className="text-xl font-extrabold text-white">Hola, {profile.fullName.split(' ')[0]}</h1>
              <p className="text-xs text-[#94a3b8]">Tu cuenta Alba Credit</p>
            </div>
            <Badge tone="info">Nivel {activeTierRule.label}</Badge>
          </div>

          {/* 1. Próximo pago (Single Primary Orange CTA) */}
          <Card className="border-orange-500/35 bg-orange-500/10">
            {nextInstallment ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-orange-300">Próximo pago</p>
                    <p className="mt-0.5 text-2xl font-extrabold text-white tabular-nums">
                      {formatUsdCents(nextInstallment.remainingUsdCents)}
                    </p>
                    {nextInstVes !== null && bcvQuote?.rate && (
                      <p className="text-xs font-semibold text-orange-200 tabular-nums">
                        {formatVesCents(nextInstVes)} · BCV Bs. {bcvQuote.rate.toFixed(2)} ({formatShortDate(bcvQuote.effectiveDate)})
                      </p>
                    )}
                    {bcvQuote?.nextRate && bcvQuote.nextEffectiveDate && (
                      <p className="text-[11px] text-slate-400 tabular-nums">
                        Próxima BCV: Bs. {bcvQuote.nextRate.toFixed(2)} ({formatShortDate(bcvQuote.nextEffectiveDate)})
                      </p>
                    )}
                    <p className="mt-1 text-xs text-slate-300">
                      Vence {formatShortDate(nextInstallment.dueDate)} ·{' '}
                      <strong>
                        {nextInstDays !== null && nextInstDays < 0
                          ? `Vencida hace ${Math.abs(nextInstDays)} día(s)`
                          : nextInstDays === 0
                            ? 'Vence hoy'
                            : `Faltan ${nextInstDays} día(s)`}
                      </strong>
                    </p>
                  </div>
                  {nextInstDays !== null && nextInstDays < 0 && <Badge tone="danger">Vencida</Badge>}
                </div>
                <Button variant="primary" className="w-full" onClick={() => openPayWith([nextInstallment.id])}>
                  Pagar cuota
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <Badge tone="success">Estás al día</Badge>
                  <p className="mt-1.5 text-sm font-bold text-white">No tienes cuotas pendientes por vencer.</p>
                  {bcvQuote?.available && bcvQuote.rate && (
                    <p className="mt-0.5 text-[11px] text-[#94a3b8] tabular-nums">
                      Tasa BCV vigente: Bs. {bcvQuote.rate.toFixed(2)} ({formatShortDate(bcvQuote.effectiveDate)})
                    </p>
                  )}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setTab('credito');
                    setCreditSubTab('calendario');
                  }}
                >
                  <Calendar className="h-4 w-4" />
                  <span>Ver mi calendario</span>
                </Button>
              </div>
            )}
          </Card>

          {/* 2. Tarjeta 🎁 Bono de regalo (discount ONLY, never credit limit) */}
          <Card onClick={() => setTab('credito')} className="bg-gradient-to-br from-[#0f172a] via-[#0f172a] to-[#090b10]">
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-emerald-400">
                  <HelpTerm
                    term="🎁 Bono de regalo"
                    explanation="Descuento opcional de hasta el 50% en tus compras o pagos. No es el límite para solicitar crédito."
                  />
                </p>
                <p className="text-3xl font-extrabold text-white tabular-nums">{formatUsdCents(availableBonusCents)}</p>
                <p className="text-xs text-[#94a3b8] tabular-nums">
                  Debes <strong className="text-white">{formatUsdCents(totalDebtCents)}</strong> · Nivel {activeTierRule.label}
                </p>
                {availableBonusCents > 0 ? (
                  <p className="text-[11px] text-emerald-300/90">
                    Úsalo como descuento (hasta el {ruleVersion.bonusMaxCoveragePercent ?? 50}% de cada compra o pago).
                  </p>
                ) : currentTierId === 'platino' ? (
                  (() => {
                    const refill = creditProfile
                      ? getPlatinumRefillProgress({
                          profile: creditProfile,
                          ruleVersion,
                          hasOverdueInstallments: hasOverdue,
                        })
                      : null;
                    return (
                      <p className="text-[11px] text-amber-300">
                        {refill
                          ? `Próximo reintegro Platino (${formatUsdCents(refill.refillCents)}): ${refill.daysElapsed}/${refill.daysRequired} días · ${formatUsdCents(refill.paidCents)} / ${formatUsdCents(refill.paidRequiredCents)} pagados a tiempo${refill.eligibleDateIso ? ` (desde ${formatShortDate(refill.eligibleDateIso)})` : ''}.`
                          : 'Reintegro Platino ($9.00) al cumplir 6 meses y 6 mensualidades ($108) pagadas a tiempo sin atrasos.'}
                      </p>
                    );
                  })()
                ) : nextTierRule ? (
                  <p className="text-[11px] text-amber-300">
                    Sube a <strong>{nextTierRule.label}</strong> para ganar{' '}
                    <strong>{formatUsdCents(nextTierRule.creditLimitCents)}</strong>.
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400">Úsalo como descuento en tus próximos pagos.</p>
                )}
              </div>
              <div className="h-24 w-24 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={ringData} dataKey="value" innerRadius={28} outerRadius={42} stroke="none" startAngle={90} endAngle={-270}>
                      {ringData.map((d) => (
                        <Cell key={d.name} fill={d.color} />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          </Card>

          {/* 3. Two quick accesses: Simular & Estado de cuenta */}
          <div className="grid grid-cols-2 gap-3">
            <Button
              variant="secondary"
              onClick={() => {
                setSimStep(0);
                setSimOpen(true);
              }}
            >
              <Calculator className="h-4 w-4 text-orange-400" />
              <span>Simular</span>
            </Button>
            <Button variant="secondary" onClick={handleExportPdfStatement}>
              <Download className="h-4 w-4 text-orange-400" />
              <span>Estado de cuenta</span>
            </Button>
          </div>

          {/* 4. Active Credits (max 2) + Fiado anterior */}
          {(activeContracts.length > 0 || legacyFiadoCents > 0) && (
            <Card className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold text-white">Créditos activos</h2>
                <button
                  type="button"
                  onClick={() => {
                    setTab('credito');
                    setCreditSubTab('contratos');
                  }}
                  className="text-xs font-bold text-orange-400"
                >
                  Ver todos
                </button>
              </div>
              {legacyFiadoCents > 0 && (
                <div className="flex items-center justify-between rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs">
                  <div>
                    <Badge tone="warning">Fiado anterior</Badge>
                    <p className="mt-1 font-bold text-white">Saldo pendiente de fiado previo</p>
                  </div>
                  <strong className="text-sm text-amber-200 tabular-nums">{formatUsdCents(legacyFiadoCents)}</strong>
                </div>
              )}
              {activeContracts.slice(0, 2).map((c) => {
                const paidPct = c.totalFinancedCents > 0 ? Math.round((c.paidUsdCents / c.totalFinancedCents) * 100) : 0;
                const contractInsts = installments
                  .filter((i) => i.contractId === c.id && i.status !== 'pagada' && i.remainingUsdCents > 0)
                  .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
                const nextDue = contractInsts[0];
                const finalDueDate =
                  c.fecha_vencimiento || contractInsts[contractInsts.length - 1]?.dueDate || null;
                const overdueMoraCents = contractInsts.reduce(
                  (sum, inst) =>
                    sum +
                    computeInstallmentLateFeeCents({
                      overdueInstallmentRemainingCents: inst.remainingUsdCents,
                      dueDateIso: inst.dueDate,
                      todayIso: today,
                      lateFeeRatePer15DaysBps: ruleVersion.lateFeeRatePer15DaysBps ?? 75,
                    }).lateFeeCents,
                  0
                );
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setDetailContract(c)}
                    className="w-full space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 text-left hover:border-[#334155]"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-white">{c.serviceModality.toUpperCase()} · {c.servicePeriodKey}</span>
                      <span className="font-extrabold text-orange-300 tabular-nums">Debes {formatUsdCents(c.remainingUsdCents)}</span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-[#94a3b8] tabular-nums">
                      <span>
                        Cuotas restantes: <strong className="text-white">{contractInsts.length}/{c.installmentCount}</strong>
                        {nextDue ? ` · ${formatUsdCents(nextDue.remainingUsdCents)} c/u` : ''}
                      </span>
                      {finalDueDate && (
                        <span>
                          Vence: <strong className="text-white">{formatShortDate(finalDueDate)}</strong>
                        </span>
                      )}
                    </div>
                    {contractInsts.length > 0 && (
                      <div className="space-y-1 rounded-xl border border-[#1e293b]/80 bg-[#0f172a]/70 p-2 text-[11px] tabular-nums">
                        {contractInsts.map((inst) => (
                          <div key={inst.id} className="flex items-center justify-between gap-2">
                            <span className="text-[#94a3b8]">
                              Cuota {inst.installmentNumber}
                              {inst.installmentNumber === 3 && (
                                <span className="ml-1 rounded bg-orange-500/20 px-1 py-0.5 text-[9px] font-bold text-orange-300">
                                  Mes sig.
                                </span>
                              )}
                            </span>
                            <span className="font-bold text-white">
                              {formatShortDate(inst.dueDate)} · {formatUsdCents(inst.remainingUsdCents)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {overdueMoraCents > 0 && (
                      <p className="text-[11px] font-semibold text-rose-300 tabular-nums">
                        Mora acumulada sobre cuota vencida (c/15d): +{formatUsdCents(overdueMoraCents)}
                      </p>
                    )}
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div className="h-full rounded-full bg-emerald-400" style={{ width: `${paidPct}%` }} />
                    </div>
                  </button>
                );
              })}
            </Card>
          )}

          {/* 5. Progreso de puntos (Rule 1B-D) */}
          <Card className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-extrabold text-white">
                <Award className="h-4 w-4 text-orange-400" />
                Puntos ({currentPoints} pts) · Hacia {nextTierRule.label}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setTab('credito');
                  setCreditSubTab('linea');
                }}
                className="text-xs font-bold text-orange-400"
              >
                Ver beneficios
              </button>
            </div>
            <p className="text-xs text-[#94a3b8]">
              {pointsNeededForNext > 0
                ? `Te faltan ${pointsNeededForNext} punto(s) para subir a ${nextTierRule.label} (🎁 Bono ${formatUsdCents(nextTierRule.creditLimitCents)}).`
                : `¡Alcanzaste los puntos de ${nextTierRule.label}!`}
            </p>
          </Card>

          {/* Recent Activity (3) */}
          <Card className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold text-white">Actividad reciente</h2>
              <button type="button" onClick={() => setTab('actividad')} className="text-xs font-bold text-orange-400">
                Ver todo
              </button>
            </div>
            {timelineItems.length === 0 ? (
              <p className="text-xs text-[#94a3b8]">Aún no tienes movimientos registrados.</p>
            ) : (
              <div className="space-y-2">
                {timelineItems.slice(0, 3).map((it) => (
                  <div key={it.id} className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 text-xs">
                    <div>
                      <p className="font-bold text-white">{it.title}</p>
                      <p className="text-[11px] text-[#94a3b8]">{formatShortDate(it.date)}</p>
                    </div>
                    <span className="font-extrabold text-orange-300 tabular-nums">{it.amountLabel}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 2: CRÉDITO (Mi línea · Contratos · Calendario) */}
      {tab === 'credito' && (
        <div className="animate-alba-tab space-y-4">
          <Tabs
            items={[
              { id: 'linea', label: 'Mi línea' },
              { id: 'contratos', label: 'Contratos', badge: activeContracts.length },
              { id: 'calendario', label: 'Calendario' },
            ]}
            active={creditSubTab}
            onChange={setCreditSubTab}
          />

          {creditSubTab === 'linea' && (
            <div className="space-y-4">
              <Card className="space-y-4">
                <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
                  <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                    <p className="text-[11px] text-[#94a3b8]">🎁 Bono</p>
                    <p className="mt-0.5 text-base font-extrabold text-emerald-400">{formatUsdCents(availableBonusCents)}</p>
                  </div>
                  <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                    <p className="text-[11px] text-[#94a3b8]">Deuda actual</p>
                    <p className="mt-0.5 text-base font-extrabold text-amber-300">{formatUsdCents(totalDebtCents)}</p>
                  </div>
                  <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3">
                    <p className="text-[11px] text-[#94a3b8]">Puntos</p>
                    <p className="mt-0.5 text-base font-extrabold text-white">{currentPoints} pts</p>
                  </div>
                </div>

                <div className="space-y-2">
                  <h3 className="text-sm font-extrabold text-white">Niveles y Bono de regalo</h3>
                  <p className="text-xs text-[#94a3b8]">
                    1 punto por cada $1 real pagado a tiempo (+5 por plan completado, -10 por atraso). El bono es un descuento opcional (máx. {ruleVersion.bonusMaxCoveragePercent ?? 50}%).
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {TIER_ORDER.map((tId) => {
                      const t = ruleVersion.tiers[tId];
                      const isCurrent = tId === currentTierId;
                      return (
                        <div
                          key={tId}
                          className={`rounded-2xl border p-3.5 text-xs ${
                            isCurrent ? 'border-[#f97316] bg-orange-500/15' : 'border-[#1e293b] bg-[#090b10]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-extrabold text-white">{t.label}</span>
                            {isCurrent && <Badge tone="warning">Tu nivel</Badge>}
                          </div>
                          <p className="mt-1 text-base font-extrabold text-emerald-300 tabular-nums">
                            🎁 Bono {formatUsdCents(t.creditLimitCents)}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[#94a3b8]">
                            Desde {t.minPointsRequired} pts · Sin atrasos en 90 días
                            {tId === 'platino' ? ' · Regenera $6 cada 90d tras llegar a $0' : ''}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {creditProfile?.pointsHistory && creditProfile.pointsHistory.length > 0 && (
                  <div className="space-y-1.5 border-t border-[#1e293b] pt-3">
                    <p className="text-xs font-bold text-white">Historial reciente de puntos</p>
                    {creditProfile.pointsHistory.slice(-5).reverse().map((ph, idx) => (
                      <div key={idx} className="flex justify-between text-xs text-[#94a3b8]">
                        <span>{ph.reason}</span>
                        <strong className={ph.delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          {ph.delta >= 0 ? `+${ph.delta}` : ph.delta} pts
                        </strong>
                      </div>
                    ))}
                  </div>
                )}

                <Button
                  variant="primary"
                  className="w-full"
                  onClick={() => {
                    setSimStep(0);
                    setSimSelectedDays([]);
                    setSimBonusCents(0);
                    setSimOpen(true);
                  }}
                >
                  Solicitar crédito
                </Button>
              </Card>
            </div>
          )}

          {creditSubTab === 'contratos' && (
            <div className="space-y-4">
              <div className="flex gap-1.5">
                {(
                  [
                    { id: 'activos', label: `Activos (${activeContracts.length})` },
                    { id: 'finalizados', label: `Finalizados (${finishedContracts.length})` },
                    { id: 'solicitudes', label: `Solicitudes (${creditRequests.length})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setContractFilter(f.id)}
                    className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                      contractFilter === f.id ? 'bg-[#f97316] text-slate-950' : 'border border-[#1e293b] bg-[#0f172a] text-slate-300'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {contractFilter === 'solicitudes' ? (
                creditRequests.length === 0 ? (
                  <EmptyState
                    title="Sin solicitudes"
                    description="Simula tu plan en 3 pasos para enviar tu primera solicitud."
                    actionLabel="Simular y solicitar"
                    onAction={() => {
                      setSimStep(0);
                      setSimOpen(true);
                    }}
                  />
                ) : (
                  <div className="space-y-2.5">
                    {creditRequests.map((req) => (
                      <Card key={req.id} className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs">
                          <p className="font-bold text-white">
                            {req.serviceModality.toUpperCase()} · {req.installmentCount} cuota(s) ({req.servicePeriodKey})
                          </p>
                          <p className="text-[#94a3b8]">Estimado {formatUsdCents(req.estimatedTotalUsdCents)}</p>
                          {req.rejectionReason && <p className="text-rose-300">Motivo: {req.rejectionReason}</p>}
                        </div>
                        <Badge tone={req.status === 'aprobada' ? 'success' : req.status === 'rechazada' ? 'danger' : 'warning'}>
                          {req.status}
                        </Badge>
                      </Card>
                    ))}
                  </div>
                )
              ) : (
                <div className="space-y-2.5">
                  {contractFilter === 'activos' && legacyFiadoCents > 0 && (
                    <Card className="border-amber-500/30 bg-amber-500/10">
                      <div className="flex items-center justify-between">
                        <div>
                          <Badge tone="warning">Fiado anterior</Badge>
                          <p className="mt-1 text-sm font-bold text-white">Saldo acumulado de fiado previo</p>
                        </div>
                        <p className="text-base font-extrabold text-amber-200 tabular-nums">{formatUsdCents(legacyFiadoCents)}</p>
                      </div>
                    </Card>
                  )}
                  {(contractFilter === 'activos' ? activeContracts : finishedContracts).length === 0 ? (
                    <EmptyState
                      title="Sin contratos en esta lista"
                      description="Cuando tengas contratos aquí podrás ver su detalle, pagar o adelantar cuotas."
                    />
                  ) : (
                    (contractFilter === 'activos' ? activeContracts : finishedContracts).map((c) => (
                      <Card key={c.id} onClick={() => setDetailContract(c)} className="flex items-center justify-between gap-3">
                        <div className="text-xs">
                          <p className="text-sm font-extrabold text-white">{c.serviceModality.toUpperCase()} · {c.servicePeriodKey}</p>
                          <p className="text-[#94a3b8]">
                            Total {formatUsdCents(c.totalFinancedCents)} · Pendiente <strong className="text-orange-300">{formatUsdCents(c.remainingUsdCents)}</strong>
                          </p>
                        </div>
                        <Badge tone={c.status === 'saldado' ? 'success' : 'info'}>{c.status}</Badge>
                      </Card>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {creditSubTab === 'calendario' && (
            <ClientCalendarGrid
              installments={installments}
              bcvRate={bcvQuote?.available ? bcvQuote.rate : null}
              onPayInstallment={(inst) => openPayWith([inst.id])}
            />
          )}
        </div>
      )}

      {/* TAB 3: PAGAR (5-screen Binance-style wizard) */}
      {tab === 'pagar' && (
        <div className="animate-alba-tab">
          <ClientPayWizard
            unpaidInstallments={unpaidInstallments}
            initialSelectedIds={paySelectedIds}
            bankAccounts={bankAccounts}
            bcvQuote={bcvQuote}
            availableBonusCents={availableBonusCents}
            maxBonusCoveragePct={ruleVersion.bonusMaxCoveragePercent ?? 50}
            legacyFiadoDebtUsd={legacyFiadoCents / 100}
            onRetryBcv={handleRetryBcv}
            onSuccess={() => setTab('actividad')}
            onGoHome={() => setTab('inicio')}
          />
        </div>
      )}

      {/* TAB 4: ACTIVIDAD */}
      {tab === 'actividad' && (
        <div className="animate-alba-tab space-y-4">
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-white">Actividad ({timelineItems.length})</h2>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={handleExportPdfStatement}>
                  <FileText className="h-3.5 w-3.5" />
                  <span>PDF</span>
                </Button>
                <Button size="sm" variant="secondary" onClick={handleExportCsvStatement}>
                  <Download className="h-3.5 w-3.5" />
                  <span>CSV</span>
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'todo', label: 'Todo' },
                  { id: 'pago', label: 'Pagos' },
                  { id: 'credito', label: 'Créditos' },
                  { id: 'ajuste', label: 'Ajustes' },
                ] as const
              ).map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setActivityChip(ch.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                    activityChip === ch.id ? 'bg-[#f97316] text-slate-950' : 'border border-[#1e293b] bg-[#090b10] text-slate-300'
                  }`}
                >
                  {ch.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-500" />
                <input
                  type="text"
                  value={activitySearch}
                  onChange={(e) => setActivitySearch(e.target.value)}
                  placeholder="Buscar referencia o plan..."
                  className="min-h-[40px] w-full rounded-xl border border-[#334155] bg-[#090b10] pl-9 pr-3 text-xs text-white"
                />
              </div>
              <DateRange from={dateFrom} to={dateTo} onChange={(f, t) => { setDateFrom(f); setDateTo(t); }} />
            </div>

            {timelineItems.length === 0 ? (
              <EmptyState title="Sin movimientos" description="No encontramos movimientos con estos filtros." />
            ) : (
              <div className="space-y-2.5">
                {timelineItems.map((it) => (
                  <div
                    key={it.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-white">{it.title}</p>
                      <p className="text-[11px] text-[#94a3b8]">{formatShortDate(it.date)} · {it.subtitle}</p>
                      {it.report?.status === 'REJECTED' && it.report.rejectionReason && (
                        <p className="mt-1 text-[11px] font-semibold text-rose-300">
                          Motivo de rechazo: {it.report.rejectionReason}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5">
                      {it.report && (it.report.status === 'CONFIRMED' || it.report.status === 'PARTIAL') && (
                        <Button size="sm" variant="secondary" onClick={() => handlePrintReceipt(it.report!)}>
                          Recibo
                        </Button>
                      )}
                      {it.report?.status === 'REJECTED' && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            try {
                              sessionStorage.removeItem('alba_pay_wizard_v2');
                            } catch {
                              // ignore
                            }
                            openPayWith(it.report?.installmentId ? [it.report.installmentId] : []);
                          }}
                        >
                          Reportar de nuevo
                        </Button>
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

            {(nextInstallment || legacyFiadoCents > 0) && (
              <div className="border-t border-[#1e293b] pt-3">
                <Button size="sm" variant="ghost" onClick={() => setExtOpen(true)}>
                  ¿Necesitas más días? Pedir prórroga
                </Button>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 5: PERFIL */}
      {tab === 'perfil' && (
        <div className="animate-alba-tab">
          <ClientProfileSections
            profile={profile}
            creditProfile={creditProfile}
            ruleVersion={ruleVersion}
            currentTierId={currentTierId}
            onReplayTutorial={() => setCoachOpen(true)}
            onSwitchAccount={() => switchAccount().catch(() => {})}
          />
        </div>
      )}

      {/* 3-Step Credit Simulator & Request BottomSheet */}
      <BottomSheet open={simOpen} onClose={() => setSimOpen(false)} title="Simular y solicitar Alba Credit">
        <div className="space-y-4">
          <Stepper steps={['Servicio', 'Cuotas', 'Revisar y solicitar']} current={simStep} />

          {simStep === 0 && (
            <div className="space-y-2.5">
              {(
                [
                  { id: 'sesion', name: 'Sesión individual', price: '$1.50' },
                  { id: 'semana', name: 'Plan semanal', price: '$5.00' },
                  { id: 'mensualidad', name: 'Mensualidad completa', price: '$18.00' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSimModality(opt.id)}
                  className={`flex min-h-[56px] w-full items-center justify-between rounded-2xl border px-4 text-sm font-bold ${
                    simModality === opt.id ? 'border-[#f97316] bg-orange-500/15 text-white' : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                  }`}
                >
                  <span>{opt.name}</span>
                  <span className="text-orange-300 tabular-nums">{opt.price}</span>
                </button>
              ))}
            </div>
          )}

          {simStep === 1 && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2">
                {[1, 2, 3].map((n) => {
                  const { feeBps } = computeInstallmentSurchargeBps(n, ruleVersion);
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setSimCount(n);
                        setSimSelectedDays([]);
                      }}
                      className={`min-h-[56px] rounded-xl border px-2 py-2 text-center transition ${
                        simCount === n ? 'border-[#f97316] bg-orange-500/15 text-white' : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                      }`}
                    >
                      <span className="block text-sm font-extrabold">
                        {n} cuota{n > 1 ? 's' : ''}
                      </span>
                      <span className="block text-[10px] font-bold text-orange-300 tabular-nums">
                        {n * 15}d · +{(feeBps / 100).toFixed(1)}%
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white">Mes asignado: {monthAssignment.assignedMonth}</span>
                  <Badge tone="info">{simSelectedDays.length || simCount} / {simCount} día(s)</Badge>
                </div>
                <p className="text-[11px] text-[#94a3b8]">
                  {monthAssignment.shiftedForCapacity
                    ? 'Se asignó el mes siguiente para respetar el máximo de 3 cuotas por mes.'
                    : 'La app asigna el mes automáticamente. Toca los días que prefieras (o deja los sugeridos).'}
                </p>
                <div className="grid grid-cols-7 gap-1.5 pt-1">
                  {monthAssignment.validDays.map((d) => {
                    const iso = `${monthAssignment.assignedMonth}-${String(d).padStart(2, '0')}`;
                    const picked =
                      simSelectedDays.length > 0
                        ? simSelectedDays.includes(d)
                        : activeSimDates.includes(iso);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => toggleSimDay(d)}
                        className={`press-scale min-h-[38px] rounded-lg border text-xs font-bold tabular-nums ${
                          picked
                            ? 'border-[#f97316] bg-[#f97316] text-slate-950'
                            : 'border-[#1e293b] bg-[#0f172a] text-slate-300 hover:border-[#334155]'
                        }`}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {simStep === 2 && simPreview && (
            <div className="space-y-3 text-xs">
              {/* Rule 1B-A: Optional Gift Bonus slider ($0 to max 50% of purchase) */}
              {simBonusCap.maxUsableCents > 0 && (
                <div className="space-y-2 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-200">🎁 Usar mi bono de regalo</span>
                    <strong className="text-emerald-300 tabular-nums">
                      -{formatUsdCents(effectiveSimBonusCents)} / {formatUsdCents(simBonusCap.maxUsableCents)} máx.
                    </strong>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={simBonusCap.maxUsableCents}
                    step={50}
                    value={effectiveSimBonusCents}
                    onChange={(e) => setSimBonusCents(Number(e.target.value))}
                    className="w-full accent-emerald-500"
                  />
                  <div className="flex justify-between text-[11px] text-emerald-200/80">
                    <button type="button" onClick={() => setSimBonusCents(0)} className="underline">No usar ($0)</button>
                    <button type="button" onClick={() => setSimBonusCents(simBonusCap.maxUsableCents)} className="underline">
                      Usar máximo ({formatUsdCents(simBonusCap.maxUsableCents)})
                    </button>
                  </div>
                </div>
              )}

              {simBonusCap.budgetExhausted && availableBonusCents > 0 && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  El presupuesto mensual de bonos del gimnasio se agotó este mes. <strong>Tu saldo de {formatUsdCents(availableBonusCents)} se conserva íntegro para el mes siguiente.</strong>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 tabular-nums transition-all duration-300">
                <div>
                  <p className="text-[#94a3b8]">Precio</p>
                  <p className="font-bold text-white">{formatUsdCents(simPreview.cashPriceCents)}</p>
                  {simPreview.bonusAppliedCents > 0 && (
                    <p className="text-[10px] text-emerald-400">Bono -{formatUsdCents(simPreview.bonusAppliedCents)}</p>
                  )}
                </div>
                <div>
                  <p className="text-[#94a3b8]">Cargo ({(simPreview.financingFeeBps / 100).toFixed(1)}%)</p>
                  <p className="font-bold text-amber-300">{formatUsdCents(simPreview.financingFeeCents)}</p>
                </div>
                <div>
                  <p className="text-[#94a3b8]">Total</p>
                  <p className="font-extrabold text-orange-400">{formatUsdCents(animatedSimTotal || simPreview.totalFinancedCents)}</p>
                </div>
              </div>
              <div className="space-y-1 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 tabular-nums">
                {simPreview.installments.map((inst) => (
                  <div key={inst.installmentNumber} className="flex justify-between">
                    <span className="text-[#94a3b8]">Cuota {inst.installmentNumber} · {formatShortDate(inst.dueDate)}</span>
                    <strong className="text-white">{formatUsdCents(inst.amountUsdCents)}</strong>
                  </div>
                ))}
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 text-slate-200">
                <input
                  type="checkbox"
                  checked={simAcceptedTerms}
                  onChange={(e) => setSimAcceptedTerms(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#f97316]"
                />
                <span>Acepto las condiciones, fechas de pago y cálculo en Bs a tasa oficial BCV. Tu solicitud quedará En revisión hasta aprobación.</span>
              </label>
            </div>
          )}

          <div className="flex justify-between gap-2 pt-2">
            <Button variant="ghost" disabled={simStep === 0 || simSubmitting} onClick={() => setSimStep((s) => Math.max(0, s - 1))}>
              Atrás
            </Button>
            {simStep < 2 ? (
              <Button variant="primary" onClick={() => setSimStep((s) => s + 1)}>
                Continuar
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={simSubmitting}
                disabled={!simAcceptedTerms}
                onClick={handleSubmitCreditRequest}
              >
                Enviar solicitud
              </Button>
            )}
          </div>
        </div>
      </BottomSheet>

      {/* Contract Detail BottomSheet */}
      <BottomSheet
        open={detailContract !== null}
        onClose={() => setDetailContract(null)}
        title={detailContract ? `Contrato ${detailContract.serviceModality.toUpperCase()} · ${detailContract.servicePeriodKey}` : ''}
      >
        {detailContract && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 tabular-nums">
              <p>Precio: <strong className="text-white">{formatUsdCents(detailContract.cashPriceCents)}</strong></p>
              <p>Cargo: <strong className="text-amber-300">{formatUsdCents(detailContract.financingFeeCents)}</strong></p>
              <p>Total: <strong className="text-orange-300">{formatUsdCents(detailContract.totalFinancedCents)}</strong></p>
              <p>Pendiente: <strong className="text-white">{formatUsdCents(detailContract.remainingUsdCents)}</strong></p>
            </div>
            <div className="space-y-2">
              {installments
                .filter((i) => i.contractId === detailContract.id)
                .map((i) => (
                  <div key={i.id} className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2.5">
                    <span>Cuota {i.installmentNumber}/{i.totalInstallments} · {formatShortDate(i.dueDate)}</span>
                    <Badge tone={i.status === 'pagada' ? 'success' : i.dueDate < today ? 'danger' : 'warning'}>
                      {formatUsdCents(i.amountUsdCents)} · {i.status}
                    </Badge>
                  </div>
                ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {detailContract.remainingUsdCents > 0 && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    const ids = installments
                      .filter((i) => i.contractId === detailContract.id && i.status !== 'pagada' && i.remainingUsdCents > 0)
                      .map((i) => i.id);
                    setDetailContract(null);
                    openPayWith(ids);
                  }}
                >
                  Pagar / Adelantar
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  openPrintablePdf({
                    title: `Contrato Alba Credit · ${detailContract.servicePeriodKey}`,
                    subtitle: `Cliente: ${profile.fullName} · Regla congelada: ${detailContract.ruleVersionId}`,
                    summaryRows: [
                      { label: 'Servicio', value: detailContract.serviceModality.toUpperCase() },
                      { label: 'Total financiado', value: formatUsdCents(detailContract.totalFinancedCents) },
                      { label: 'Pagado', value: formatUsdCents(detailContract.paidUsdCents) },
                      { label: 'Pendiente', value: formatUsdCents(detailContract.remainingUsdCents) },
                    ],
                  })
                }
              >
                Descargar PDF
              </Button>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* Extension Request Modal */}
      <Modal open={extOpen} onClose={() => setExtOpen(false)} title="Pedir prórroga de pago">
        <div className="space-y-4">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-300">Días adicionales solicitados</label>
            <select
              value={extDays}
              onChange={(e) => setExtDays(Number(e.target.value))}
              className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
            >
              <option value={3}>3 días</option>
              <option value={5}>5 días</option>
              <option value={7}>7 días</option>
            </select>
          </div>
          <Input
            label="Motivo de la prórroga *"
            value={extReason}
            onChange={(e) => setExtReason(e.target.value)}
            placeholder="Cuéntanos brevemente por qué necesitas unos días más..."
          />
          <Button variant="primary" loading={extSending} onClick={handleRequestExtension} className="w-full">
            Enviar solicitud de prórroga
          </Button>
        </div>
      </Modal>

      {/* Rule 1B-G: One-time Level-Up Medal + Confetti celebration */}
      <Modal
        open={levelUpTier !== null}
        onClose={() => setLevelUpTier(null)}
        title={`¡Subiste a nivel ${levelUpTier || ''}!`}
      >
        <div className="relative overflow-hidden py-4 text-center">
          <div className="pointer-events-none absolute inset-0 flex justify-around opacity-80" aria-hidden="true">
            {['🎉', '✨', '🏅', '🎊', '✨'].map((icon, idx) => (
              <span
                key={idx}
                className="animate-bounce text-xl"
                style={{ animationDelay: `${idx * 90}ms`, animationIterationCount: 2 }}
              >
                {icon}
              </span>
            ))}
          </div>
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full border-2 border-amber-400 bg-gradient-to-br from-[#f97316] to-amber-500 text-3xl shadow-lg shadow-orange-500/30">
            🏅
          </div>
          <h3 className="text-lg font-extrabold text-white">¡Felicidades por tu constancia!</h3>
          <p className="mt-1.5 text-xs text-slate-300">
            Alcanzaste el nivel <strong className="text-amber-300">{levelUpTier}</strong>. Tu 🎁 Bono de regalo disponible ahora es{' '}
            <strong className="text-emerald-300">{formatUsdCents(availableBonusCents)}</strong>.
          </p>
          <Button variant="primary" className="mt-5 w-full" onClick={() => setLevelUpTier(null)}>
            ¡Entendido!
          </Button>
        </div>
      </Modal>

      <CoachMark open={coachOpen} steps={CLIENT_COACH_STEPS} onFinish={finishCoach} />

      <BottomNav items={bottomItems} active={tab} onChange={setTab} />
    </main>
  );
};
