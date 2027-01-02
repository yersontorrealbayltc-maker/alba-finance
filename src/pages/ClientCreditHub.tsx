import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { addDoc, collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  Award,
  Banknote,
  Calculator,
  Calendar,
  CreditCard,
  Download,
  FileText,
  Flame,
  Handshake,
  Home,
  Plus,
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
  computeInstallmentLateFeeCents,
  computeInstallmentSurchargeBps,
  previewCreditPlan,
} from '../../shared/albaCredit/installmentEngine';
import { calcularCalendarioPagos, parseIsoToUtcNoon } from '../../shared/albaCredit/smartCalendarEngine';
import {
  computeMaxUsableBonusCents,
  getEffectiveBonusBalanceCents,
  getPlatinumRefillProgress,
} from '../../shared/albaCredit/levelsEngine';
import {
  DEFAULT_COMPLIANCE_CONFIG,
  evaluateCustomerCompliance,
  type ComplianceConfig,
  type PaymentAgreementRecord,
} from '../../shared/albaCredit/complianceEngine';
import {
  computeUnifiedPlanQuote,
  getTierSurchargeBps,
} from '../../shared/albaCredit/plansEngine';
import type { ComputedMembershipSnapshot } from '../../shared/albaCredit/membershipEngine';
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
  tierId?: CreditTierId;
  serviceModality: ServiceModality;
  servicePeriodKey: string;
  installmentCount: number;
  dueDates: string[];
  cashPriceCents?: number;
  bonusReservedCents?: number;
  netAfterBonusCents?: number;
  downPaymentPercent?: number;
  downPaymentCents?: number;
  financedPrincipalCents?: number;
  financingFeeCents?: number;
  totalFinancedCents?: number;
  estimatedTotalUsdCents: number;
  downPaymentExpiresAt?: string | null;
  lastDownPaymentRejectionReason?: string | null;
  status: 'pendiente' | 'pendiente_inicial' | 'inicial_en_revision' | 'aprobada' | 'rechazada' | 'expirada' | 'reversada';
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

  // Authoritative server-clock membership snapshot (NEVER uses device new Date() / todayIsoDate())
  const [serverMembership, setServerMembership] = useState<ComputedMembershipSnapshot | null>(null);
  const [membershipStale, setMembershipStale] = useState(false);
  const [membershipLoading, setMembershipLoading] = useState(true);

  useEffect(() => {
    const activeUid = firebaseUser?.uid || null;
    if (!activeUid) {
      setServerMembership(null);
      setMembershipStale(false);
      setMembershipLoading(false);
      return;
    }
    const cacheKey = `alba_membership_cache_${activeUid}`;
    let cancelled = false;

    const loadCached = (): ComputedMembershipSnapshot | null => {
      try {
        const raw = localStorage.getItem(cacheKey);
        return raw ? (JSON.parse(raw) as ComputedMembershipSnapshot) : null;
      } catch {
        return null;
      }
    };

    const cached = loadCached();
    if (cached && !serverMembership) {
      setServerMembership(cached);
    }

    const fetchServerMembership = async () => {
      setMembershipLoading(true);
      try {
        const res = await albaCreditApi.getMyMembership();
        if (cancelled) return;
        setServerMembership(res.snapshot);
        setMembershipStale(false);
        try {
          localStorage.setItem(cacheKey, JSON.stringify(res.snapshot));
        } catch {
          // ignore storage quota errors
        }
      } catch {
        if (cancelled) return;
        const fallback = loadCached();
        if (fallback) setServerMembership(fallback);
        setMembershipStale(true);
      } finally {
        if (!cancelled) setMembershipLoading(false);
      }
    };

    fetchServerMembership();
    const onOnline = () => fetchServerMembership();
    const onOffline = () => setMembershipStale(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [firebaseUser?.uid, creditProfile?.membership?.updatedAt]);

  // Pay wizard pre-selection & Contado mode
  const [payMode, setPayMode] = useState<'cuotas' | 'contado'>('cuotas');
  const [contadoWizardOpen, setContadoWizardOpen] = useState<boolean>(() => {
    try {
      return Boolean(sessionStorage.getItem('alba_pay_contado_v1'));
    } catch {
      return false;
    }
  });
  const [contadoPrefill, setContadoPrefill] = useState<{ service?: ServiceModality; period?: string }>({});
  const [paySelectedIds, setPaySelectedIds] = useState<string[]>([]);

  // 3-step Simulator Sheet (Rule 1B-A, 1B-B, 1B-C)
  const [simOpen, setSimOpen] = useState(false);
  const [simStep, setSimStep] = useState(0);
  const [simModality, setSimModality] = useState<ServiceModality>('mensualidad');
  const [simCount, setSimCount] = useState(2);
  const [simSelectedDays, setSimSelectedDays] = useState<number[]>([]);
  const [simBonusCents, setSimBonusCents] = useState(0);
  const [simAcceptedTerms, setSimAcceptedTerms] = useState(false);
  const [simSubmitting, setSimSubmitting] = useState(false);

  // Contract & payment detail sheets
  const [detailContract, setDetailContract] = useState<CreditContract | null>(null);
  const [detailReport, setDetailReport] = useState<PaymentReport | null>(null);

  // Extension request modal
  const [extOpen, setExtOpen] = useState(false);
  const [extDays, setExtDays] = useState(7);
  const [extReason, setExtReason] = useState('');
  const [extSending, setExtSending] = useState(false);

  // Activity filters
  const [activityChip, setActivityChip] = useState<'todo' | 'pago' | 'contado' | 'credito' | 'ajuste'>('todo');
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

  // Compliance & Payment Agreements state
  const [agreements, setAgreements] = useState<PaymentAgreementRecord[]>([]);
  const [complianceCfg, setComplianceCfg] = useState<ComplianceConfig>(DEFAULT_COMPLIANCE_CONFIG);
  const [agreementSheetOpen, setAgreementSheetOpen] = useState(false);
  const [agreementDate, setAgreementDate] = useState(() => addDaysIso(todayIsoDate(), 5));
  const [agreementNote, setAgreementNote] = useState('');
  const [agreementSaving, setAgreementSaving] = useState(false);
  const [payDownPaymentReq, setPayDownPaymentReq] = useState<CreditRequestDoc | null>(null);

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
    albaCreditApi
      .getComplianceConfig()
      .then((res) => setComplianceCfg(res.config))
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
    unsubs.push(
      onSnapshot(query(collection(db, 'payment_agreements'), where('customerId', '==', uid)), (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentAgreementRecord, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setAgreements(list);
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
      setAgreements([]);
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

  const contadoReports = useMemo(
    () => reports.filter((r) => r.paymentKind === 'contado'),
    [reports]
  );

  const timelineItems = useMemo(() => {
    const getModalityLabel = (mod?: ServiceModality) =>
      mod === 'mensualidad' ? 'Mensualidad' : mod === 'semana' ? 'Semana' : 'Sesión';
    const list = [
      ...contracts.map((c) => ({
        id: c.id,
        kind: 'credito' as const,
        isContado: false,
        title: `Plan ${c.serviceModality.toUpperCase()} (${c.installmentCount} cuota/s)`,
        subtitle: `Período ${c.servicePeriodKey} · ${c.status}`,
        amountLabel: formatUsdCents(c.totalFinancedCents),
        date: c.createdAt,
        status: c.status,
        report: null as PaymentReport | null,
      })),
      ...reports.map((r) => {
        const isContadoRep = r.paymentKind === 'contado';
        return {
          id: r.id,
          kind: (r.rejectionReason?.startsWith('REVERSADO') ? 'ajuste' : isContadoRep ? 'contado' : 'pago') as
            | 'pago'
            | 'contado'
            | 'ajuste',
          isContado: isContadoRep,
          title: isContadoRep
            ? `Contado · ${getModalityLabel(r.serviceModality)}${r.servicePeriodKey ? ` (${r.servicePeriodKey})` : ''}`
            : `Pago Ref. ${r.referenceNumber} (${r.originBank})`,
          subtitle: r.rejectionReason
            ? r.rejectionReason
            : isContadoRep
              ? `Ref. ${r.referenceNumber} · ${r.originBank}`
              : `BCV Bs. ${r.appliedBcvRate.toFixed(4)}`,
          amountLabel: formatVesCents(r.reportedAmountVesCents),
          date: r.createdAt,
          status: r.status,
          report: r as PaymentReport | null,
        };
      }),
    ];
    list.sort((a, b) => b.date.localeCompare(a.date));
    return list.filter((it) => {
      if (activityChip === 'pago') {
        if (it.kind !== 'pago' && it.kind !== 'contado') return false;
      } else if (activityChip !== 'todo' && it.kind !== activityChip) {
        return false;
      }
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

  // Motor Inteligente de Calendario de Pagos: anclado a fecha de solicitud (el usuario NO edita fechas)
  const simCashPriceCents = SERVICE_CASH_PRICES_CENTS[simModality];
  const simSurcharge = computeInstallmentSurchargeBps(simCount, ruleVersion);
  const smartSimCalendar = calcularCalendarioPagos({
    fechaSolicitud: parseIsoToUtcNoon(today),
    cuotas: (simCount <= 1 ? 1 : simCount === 2 ? 2 : 3) as 1 | 2 | 3,
    montoPrincipal: simCashPriceCents / 100,
    recargoPorcentaje: simSurcharge.feeBps / 10000,
  });
  const activeSimDates = smartSimCalendar.fechasPagoIso;
  const simBonusCap = computeMaxUsableBonusCents({
    amountCents: simCashPriceCents,
    availableBonusCents,
    maxCoveragePercent: ruleVersion.bonusMaxCoveragePercent ?? 50,
    monthlyBudgetRemainingCents: bonusBudget ? bonusBudget.remainingBudgetCents : null,
  });
  const effectiveSimBonusCents = Math.min(simBonusCents, simBonusCap.maxUsableCents);

  const effectiveSimModality: 'mensualidad' | 'semana' = simModality === 'semana' ? 'semana' : 'mensualidad';
  const effectiveSimCount: 1 | 2 = effectiveSimModality === 'semana' ? 1 : simCount === 1 ? 1 : 2;

  const simPreview = (() => {
    try {
      const q = computeUnifiedPlanQuote({
        serviceModality: effectiveSimModality,
        tierId: currentTierId,
        installmentCount: effectiveSimCount,
        startDateIso: today,
        bonusRequestedCents: effectiveSimBonusCents,
        ruleVersion,
      });
      return {
        cashPriceCents: q.cashPriceCents,
        bonusAppliedCents: q.bonusAppliedCents,
        netPrincipalCents: q.netAfterBonusCents,
        downPaymentPercent: q.downPaymentPercent,
        downPaymentCents: q.downPaymentCents,
        financedPrincipalCents: q.financedPrincipalCents,
        financingFeeBps: q.surchargeBps,
        financingFeeCents: q.surchargeCents,
        totalFinancedCents: q.laterTotalCents,
        totalCustomerPayableCents: q.totalPayableCents,
        installments: q.installments,
      };
    } catch {
      return null;
    }
  })();

  // Rule 1B-G: 250ms animated count-down when adjusting Gift Bonus
  const targetSimTotal = simPreview?.totalCustomerPayableCents ?? 0;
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
    setPayMode('cuotas');
    setTab('pagar');
  };

  const openContadoPay = (prefill?: { service?: ServiceModality; period?: string }, resetDraft = false) => {
    if (resetDraft) {
      try {
        sessionStorage.removeItem('alba_pay_contado_v1');
      } catch {
        // ignore
      }
    }
    setContadoPrefill(prefill || {});
    setPayMode('contado');
    setContadoWizardOpen(true);
    setTab('pagar');
  };

  const getReportStatusDisplay = (status: PaymentReport['status']) => {
    if (status === 'CONFIRMED' || status === 'PARTIAL') {
      return { label: 'Aprobado', tone: 'success' as const };
    }
    if (status === 'REJECTED') {
      return { label: 'Rechazado', tone: 'danger' as const };
    }
    return { label: 'En revisión', tone: 'warning' as const };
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
        serviceModality: effectiveSimModality,
        servicePeriodKey: computePeriodKey(effectiveSimModality),
        installmentCount: effectiveSimCount,
        dueDates: simPreview.installments.map((i) => i.dueDate),
        estimatedTotalUsdCents: simPreview.totalCustomerPayableCents,
        bonusReservedCents: effectiveSimBonusCents,
        contractAccepted: simAcceptedTerms,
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

  const complianceEval = useMemo(
    () =>
      evaluateCustomerCompliance({
        customerId: uid || 'client',
        tierId: activeTierRule.tierId,
        points: creditProfile?.points ?? 0,
        cashOnly: Boolean(creditProfile?.cashOnly),
        installments,
        pendingReviewReports: reports.filter((r) => r.status === 'IN_REVIEW' || r.status === 'PENDING'),
        agreements,
        appliedMilestones: creditProfile?.complianceMilestonesApplied,
        todayIso: todayIsoDate(),
        config: complianceCfg,
      }),
    [uid, activeTierRule.tierId, creditProfile, installments, reports, agreements, complianceCfg]
  );

  const onTimeStreak = Math.max(0, Number(creditProfile?.onTimeStreak ?? creditProfile?.punctualPayments ?? 0));

  const handleProposeAgreement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agreementDate) {
      toast.warning('Elige una fecha para tu acuerdo de pago.');
      return;
    }
    setAgreementSaving(true);
    try {
      await albaCreditApi.proposePaymentAgreement({
        promisedDate: agreementDate,
        proposedAmountUsdCents: complianceEval.overdueDebtUsdCents,
        note: agreementNote.trim(),
      });
      setAgreementSheetOpen(false);
      setAgreementNote('');
      toast.success('Acuerdo enviado', 'Cuando administración lo apruebe, se pausarán los recordatorios hasta la fecha acordada.');
    } catch (err) {
      toast.error('No se pudo enviar el acuerdo', err instanceof Error ? err.message : '');
    } finally {
      setAgreementSaving(false);
    }
  };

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
          <div className="flex items-center gap-2">
            <Badge tone="info">Nivel {activeTierRule.label}</Badge>
            <Badge tone={onTimeStreak > 0 ? 'success' : 'neutral'}>
              <Flame className="mr-1 inline h-3 w-3 text-orange-400" />
              Racha: {onTimeStreak} puntual{onTimeStreak === 1 ? '' : 'es'}
            </Badge>
          </div>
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
          <div className="flex items-center justify-between gap-2 md:hidden">
            <div>
              <h1 className="text-xl font-extrabold text-white">Hola, {profile.fullName.split(' ')[0]}</h1>
              <p className="flex items-center gap-1.5 text-xs text-[#94a3b8]">
                <span>Tu cuenta Alba Credit</span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                  <Flame className="h-3 w-3 text-orange-400" />
                  Racha: {onTimeStreak}
                </span>
              </p>
            </div>
            <Badge tone="info">Nivel {activeTierRule.label}</Badge>
          </div>

          {/* 0. Anillo de Membresía (Reloj exclusivo del servidor America/Caracas — nunca new Date() del teléfono) */}
          {(() => {
            if (membershipLoading && !serverMembership) {
              return (
                <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
                  <div className="flex items-center gap-4">
                    <Skeleton className="h-20 w-20 rounded-full" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-4 w-24 rounded-lg" />
                      <Skeleton className="h-5 w-44 rounded-lg" />
                      <Skeleton className="h-3 w-32 rounded-lg" />
                    </div>
                  </div>
                </Card>
              );
            }
            const memInfo = serverMembership || {
              serverTodayCaracas: '',
              hasMembership: false,
              plan: null,
              startDate: null,
              endDate: null,
              daysLeft: 0,
              totalOpenDays: 30,
              usesRemaining: 0,
              status: 'sin_plan' as const,
              color: 'gray' as const,
              label: 'Sin membresía activa',
              canRenew: true,
              gymClosedToday: false,
              closedTodayReason: null,
              activeAdjustmentsCount: 0,
              netAdjustmentDays: 0,
            };
            const ringColor =
              memInfo.color === 'green'
                ? '#10b981'
                : memInfo.color === 'amber'
                  ? '#f59e0b'
                  : memInfo.color === 'red'
                    ? '#f43f5e'
                    : '#64748b';
            const badgeTone =
              memInfo.color === 'green'
                ? 'success'
                : memInfo.color === 'amber'
                  ? 'warning'
                  : memInfo.color === 'red'
                    ? 'danger'
                    : 'neutral';
            const pct = memInfo.hasMembership
              ? Math.max(4, Math.min(100, Math.round((memInfo.daysLeft / Math.max(1, memInfo.totalOpenDays)) * 100)))
              : 0;
            const ringData = [
              { name: 'restante', value: pct },
              { name: 'usado', value: Math.max(0, 100 - pct) },
            ];
            return (
              <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4 transition-all duration-[250ms]">
                <div className="flex items-center gap-4">
                  <div className="relative h-20 w-20 shrink-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={ringData}
                          dataKey="value"
                          innerRadius={27}
                          outerRadius={36}
                          startAngle={90}
                          endAngle={-270}
                          stroke="none"
                          animationDuration={250}
                        >
                          <Cell fill={ringColor} />
                          <Cell fill="#1e293b" />
                        </Pie>
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center tabular-nums">
                      <span className="text-base font-extrabold text-white">{memInfo.daysLeft}</span>
                      <span className="text-[9px] font-bold uppercase text-[#94a3b8]">
                        {memInfo.plan === 'sesion' ? 'uso' : 'días'}
                      </span>
                    </div>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={badgeTone}>
                        {memInfo.color === 'green'
                          ? 'Activa'
                          : memInfo.color === 'amber'
                            ? 'Por vencer'
                            : memInfo.color === 'red'
                              ? 'Urgente'
                              : 'Vencida'}
                      </Badge>
                      {memInfo.plan && (
                        <span className="text-[11px] font-bold uppercase text-[#94a3b8]">{memInfo.plan}</span>
                      )}
                      {membershipStale && (
                        <Badge tone="warning">Sin actualizar</Badge>
                      )}
                    </div>
                    <p className="text-sm font-extrabold text-white tabular-nums">{memInfo.label}</p>
                    <p className="text-[11px] text-[#94a3b8]">
                      {memInfo.endDate && memInfo.plan !== 'sesion'
                        ? `Fecha final: ${formatShortDate(memInfo.endDate)}`
                        : memInfo.plan === 'sesion'
                          ? 'Se descuenta al verificar tu entrada en caja'
                          : 'Activa tu plan de contado o a cuotas'}
                    </p>
                  </div>
                </div>

                {memInfo.gymClosedToday && (
                  <div className="rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs font-bold text-sky-200">
                    Gym cerrado hoy: tu día no se descuenta
                    {memInfo.closedTodayReason ? (
                      <span className="block text-[11px] font-normal text-sky-200/80">
                        {memInfo.closedTodayReason}
                      </span>
                    ) : null}
                  </div>
                )}

                {memInfo.canRenew && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setContadoPrefill({ service: memInfo.plan === 'semana' ? 'semana' : 'mensualidad' });
                        setPayMode('contado');
                        setContadoWizardOpen(true);
                        setTab('pagar');
                      }}
                      className="min-h-[46px] w-full rounded-[12px]"
                    >
                      Renovar · Contado
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={hasOverdue}
                      onClick={() => {
                        setSimModality(memInfo.plan === 'semana' ? 'semana' : 'mensualidad');
                        setSimCount(memInfo.plan === 'semana' ? 1 : 2);
                        setSimStep(0);
                        setSimBonusCents(0);
                        setSimOpen(true);
                      }}
                      className="min-h-[46px] w-full rounded-[12px]"
                    >
                      {hasOverdue ? 'Fiado (paga atraso)' : 'Renovar · Fiado'}
                    </Button>
                  </div>
                )}
              </Card>
            );
          })()}

          {/* Compliance Alert Banner (Red when overdue, Amber when paused by payment review, Emerald when approved agreement) */}
          {complianceEval.overdueDays > 0 && !complianceEval.pausedByReview && !complianceEval.pausedByAgreement && (
            <Card className="space-y-3 rounded-[16px] border-rose-500/50 bg-rose-500/15 p-4 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
                  <div>
                    <p className="text-xs font-extrabold uppercase tracking-wide text-rose-200">
                      Atraso de {complianceEval.overdueDays} día{complianceEval.overdueDays === 1 ? '' : 's'}
                    </p>
                    <p className="mt-0.5 text-xl font-extrabold text-white tabular-nums">
                      Deuda vencida: {formatUsdCents(complianceEval.overdueDebtUsdCents)}
                    </p>
                  </div>
                </div>
                <Badge tone="danger">
                  {complianceEval.gymAccessStatus === 'en_pausa' ? 'Gym en pausa' : 'Atención'}
                </Badge>
              </div>
              <div className="space-y-1 rounded-xl border border-rose-500/30 bg-[#090b10]/70 p-3 text-rose-100">
                <p>
                  <strong>Qué aplica hoy:</strong> {complianceEval.currentConsequence}
                </p>
                {complianceEval.nextConsequence && complianceEval.daysUntilNextConsequence !== null && (
                  <p className="text-rose-200/90">
                    <strong>En {complianceEval.daysUntilNextConsequence} día{complianceEval.daysUntilNextConsequence === 1 ? '' : 's'}:</strong>{' '}
                    {complianceEval.nextConsequence}.
                  </p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="primary"
                  onClick={() => openPayWith(complianceEval.overdueInstallmentIds)}
                  className="min-h-[48px] w-full rounded-[14px]"
                >
                  Pagar ahora
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setAgreementSheetOpen(true)}
                  className="min-h-[48px] w-full rounded-[14px]"
                >
                  <Handshake className="h-4 w-4 text-orange-400" />
                  <span>Proponer acuerdo</span>
                </Button>
              </div>
            </Card>
          )}

          {complianceEval.pausedByReview && complianceEval.overdueDays > 0 && (
            <Card className="rounded-[16px] border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-100">
              <p className="font-extrabold">Pago en revisión · Escalera detenida</p>
              <p className="mt-0.5 text-amber-200/90">
                Recibimos tu reporte de pago. Mientras lo verificamos no se aplican cargos ni pausas adicionales.
              </p>
            </Card>
          )}

          {complianceEval.pausedByAgreement && complianceEval.activeAgreement && (
            <Card className="rounded-[16px] border-emerald-500/40 bg-emerald-500/10 p-3.5 text-xs text-emerald-100">
              <p className="font-extrabold">
                Acuerdo de pago aprobado hasta el {formatShortDate(complianceEval.activeAgreement.promisedDate)}
              </p>
              <p className="mt-0.5 text-emerald-200/90">
                Los recordatorios y la escalera están pausados hasta esa fecha. Al pagar recuperarás tu estado al día.
              </p>
            </Card>
          )}

          {/* Tarjeta "Paga tu inicial" (cuando el dueño aprobó la solicitud y falta la inicial en 24h) */}
          {(() => {
            const pendingInit = creditRequests.find((r) => r.status === 'pendiente_inicial');
            const inReviewInit = creditRequests.find((r) => r.status === 'inicial_en_revision');
            if (pendingInit) {
              const dpCents = Number(pendingInit.downPaymentCents || 0);
              const dpPct = Number(pendingInit.downPaymentPercent || 60);
              const dpVes = bcvQuote?.available && bcvQuote.rate ? convertUsdCentsToVesCents(dpCents, bcvQuote.rate) : null;
              const remMs = pendingInit.downPaymentExpiresAt
                ? Math.max(0, Date.parse(pendingInit.downPaymentExpiresAt) - Date.now())
                : 0;
              const remHrs = Math.floor(remMs / 3600000);
              const remMins = Math.floor((remMs % 3600000) / 60000);
              return (
                <Card className="space-y-3 rounded-[16px] border-[#f97316] bg-orange-500/15 p-4 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-extrabold uppercase tracking-wider text-orange-300">
                        Aprobado · Paga tu inicial ({dpPct}%)
                      </p>
                      <p className="mt-1 text-2xl font-extrabold text-[#f97316] tabular-nums">
                        {formatUsdCents(dpCents)}
                      </p>
                      {dpVes !== null && bcvQuote?.rate && (
                        <p className="text-xs font-semibold text-orange-200 tabular-nums">
                          {formatVesCents(dpVes)} · BCV Bs. {bcvQuote.rate.toFixed(2)}
                        </p>
                      )}
                    </div>
                    <Badge tone="warning">
                      {remMs > 0 ? `${remHrs}h ${remMins}m` : 'Por vencer'}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-slate-200">
                    Al aprobarse tu inicial se activa tu crédito ({pendingInit.installmentCount} cuota(s)) y tu acceso al gimnasio. Si pasan 24h sin reportarla, la solicitud se cancela y tu bono vuelve.
                  </p>
                  {pendingInit.lastDownPaymentRejectionReason && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-[11px] text-rose-200">
                      <strong>Pago anterior rechazado:</strong> {pendingInit.lastDownPaymentRejectionReason}. Puedes reportarlo de nuevo.
                    </div>
                  )}
                  <Button
                    variant="primary"
                    className="min-h-[48px] w-full rounded-[14px]"
                    onClick={() => {
                      setPayDownPaymentReq(pendingInit);
                      setTab('pagar');
                    }}
                  >
                    Pagar ahora
                  </Button>
                </Card>
              );
            }
            if (inReviewInit) {
              return (
                <Card className="rounded-[16px] border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-100">
                  <p className="font-extrabold">Inicial en revisión · Reloj de 24h detenido</p>
                  <p className="mt-0.5 text-amber-200/90">
                    Recibimos el reporte de tu inicial ({formatUsdCents(Number(inReviewInit.downPaymentCents || 0))}). Apenas administración la confirme, se activará tu crédito y tu acceso.
                  </p>
                </Card>
              );
            }
            return null;
          })()}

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

          {/* 1B. Pago de contado entry point (Inicio -> Pagar en modo Contado) */}
          <button
            type="button"
            onClick={() => openContadoPay(undefined, false)}
            className="press-scale flex min-h-[52px] w-full items-center justify-center gap-2 rounded-[16px] border border-[#f97316] bg-[#0f172a] px-4 text-sm font-extrabold text-[#f1f5f9] transition hover:bg-orange-500/10"
          >
            <Banknote className="h-5 w-5 text-[#f97316]" />
            <span>+ Agregar pago de contado</span>
          </button>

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
                              {c.ajustes_dia_habil?.[inst.installmentNumber - 1] && (
                                <span className="ml-1 rounded bg-sky-500/20 px-1 py-0.5 text-[9px] font-bold text-sky-300">
                                  Ajustada a día hábil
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

                <div className="space-y-2.5">
                  <h3 className="text-sm font-extrabold text-white">Niveles, inicial y Bono de regalo</h3>
                  <p className="text-xs text-[#94a3b8]">
                    1 punto por cada $1 real pagado a tiempo (+5 por plan completado, 0,5 pts/$1 en inicial y contado). A mayor nivel, menor inicial pagas hoy.
                  </p>
                  {nextTierRule.tierId !== currentTierId && (
                    <div className="rounded-2xl border border-orange-500/40 bg-orange-500/15 px-3.5 py-2.5 text-xs font-extrabold text-orange-200">
                      En {nextTierRule.label} pagas solo {nextTierRule.downPaymentPercent ?? (nextTierRule.tierId === 'plata' ? 50 : nextTierRule.tierId === 'oro' ? 40 : 30)}% de inicial
                    </div>
                  )}
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {TIER_ORDER.map((tId) => {
                      const t = ruleVersion.tiers[tId];
                      const isCurrent = tId === currentTierId;
                      const dpPct =
                        t.downPaymentPercent ??
                        (tId === 'bronce' ? 60 : tId === 'plata' ? 50 : tId === 'oro' ? 40 : 30);
                      return (
                        <div
                          key={tId}
                          className={`rounded-2xl border p-3.5 text-xs ${
                            isCurrent ? 'border-[#f97316] bg-orange-500/15' : 'border-[#1e293b] bg-[#090b10]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-extrabold text-white">{t.label}</span>
                            {isCurrent ? (
                              <Badge tone="warning">Tu nivel</Badge>
                            ) : (
                              <Badge tone="neutral">Inicial {dpPct}%</Badge>
                            )}
                          </div>
                          <div className="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
                            <p className="text-sm font-extrabold text-[#f97316]">Inicial {dpPct}%</p>
                            <p className="text-sm font-extrabold text-emerald-300">
                              🎁 Bono {formatUsdCents(t.creditLimitCents)}
                            </p>
                          </div>
                          <p className="mt-0.5 text-[11px] text-[#94a3b8]">
                            Desde {t.minPointsRequired} pts
                            {tId === 'platino' ? ' · Reintegro $9 tras 6m y $108 a tiempo' : ''}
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

      {/* TAB 3: PAGAR (Cuotas | Contado) */}
      {tab === 'pagar' && (
        <div className="animate-alba-tab space-y-4">
          <div className="grid grid-cols-2 gap-1.5 rounded-full border border-[#1e293b] bg-[#0f172a] p-1">
            <button
              type="button"
              onClick={() => setPayMode('cuotas')}
              className={`min-h-[44px] rounded-full text-sm font-extrabold transition duration-200 ${
                payMode === 'cuotas' ? 'bg-[#f97316] text-slate-950 shadow' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
              }`}
            >
              Cuotas
            </button>
            <button
              type="button"
              onClick={() => setPayMode('contado')}
              className={`min-h-[44px] rounded-full text-sm font-extrabold transition duration-200 ${
                payMode === 'contado' ? 'bg-[#f97316] text-slate-950 shadow' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
              }`}
            >
              Contado
            </button>
          </div>

          {payDownPaymentReq ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-2xl border border-[#f97316]/50 bg-orange-500/15 px-3.5 py-2.5 text-xs">
                <span className="font-extrabold text-orange-200">
                  Pagando inicial ({payDownPaymentReq.downPaymentPercent ?? 60}%) · {formatUsdCents(Number(payDownPaymentReq.downPaymentCents || 0))}
                </span>
                <button
                  type="button"
                  onClick={() => setPayDownPaymentReq(null)}
                  className="font-bold text-slate-300 underline"
                >
                  Cancelar
                </button>
              </div>
              <ClientPayWizard
                key={`inicial_${payDownPaymentReq.id}`}
                mode="inicial"
                pendingDownPayment={{
                  creditRequestId: payDownPaymentReq.id,
                  downPaymentCents: Number(payDownPaymentReq.downPaymentCents || 0),
                  downPaymentPercent: Number(payDownPaymentReq.downPaymentPercent || 60),
                  serviceModality: payDownPaymentReq.serviceModality,
                  servicePeriodKey: payDownPaymentReq.servicePeriodKey,
                }}
                unpaidInstallments={unpaidInstallments}
                initialSelectedIds={[]}
                bankAccounts={bankAccounts}
                bcvQuote={bcvQuote}
                availableBonusCents={0}
                maxBonusCoveragePct={0}
                legacyFiadoDebtUsd={0}
                onRetryBcv={handleRetryBcv}
                onSuccess={() => {
                  setPayDownPaymentReq(null);
                  setTab('inicio');
                }}
                onGoHome={() => {
                  setPayDownPaymentReq(null);
                  setTab('inicio');
                }}
              />
            </div>
          ) : payMode === 'cuotas' ? (
            <ClientPayWizard
              key="cuotas"
              mode="cuotas"
              unpaidInstallments={unpaidInstallments}
              initialSelectedIds={paySelectedIds}
              bankAccounts={bankAccounts}
              bcvQuote={bcvQuote}
              availableBonusCents={availableBonusCents}
              maxBonusCoveragePct={ruleVersion.bonusMaxCoveragePercent ?? 50}
              legacyFiadoDebtUsd={legacyFiadoCents / 100}
              onRetryBcv={handleRetryBcv}
              onSuccess={() => {
                setActivityChip('pago');
                setTab('actividad');
              }}
              onGoHome={() => setTab('inicio')}
            />
          ) : contadoWizardOpen ? (
            <ClientPayWizard
              key="contado"
              mode="contado"
              unpaidInstallments={unpaidInstallments}
              initialSelectedIds={[]}
              initialContadoService={contadoPrefill.service}
              initialContadoPeriod={contadoPrefill.period}
              bankAccounts={bankAccounts}
              bcvQuote={bcvQuote}
              availableBonusCents={availableBonusCents}
              maxBonusCoveragePct={ruleVersion.bonusMaxCoveragePercent ?? 50}
              legacyFiadoDebtUsd={0}
              onRetryBcv={handleRetryBcv}
              onSuccess={() => {
                setContadoWizardOpen(false);
                setActivityChip('contado');
                setTab('actividad');
              }}
              onGoHome={() => {
                setContadoWizardOpen(false);
                setTab('inicio');
              }}
              onCancelContado={() => setContadoWizardOpen(false)}
            />
          ) : (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => openContadoPay(undefined, true)}
                className="press-scale flex min-h-[56px] w-full items-center justify-center gap-2 rounded-[16px] bg-[#f97316] px-4 text-base font-extrabold text-slate-950 shadow-md shadow-orange-500/20 transition hover:bg-orange-400"
              >
                <Plus className="h-5 w-5 stroke-[2.5]" />
                <span>Agregar pago de contado</span>
              </button>

              <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-extrabold text-white">Mis pagos de contado recientes</h2>
                  <Badge tone="neutral">{contadoReports.length}</Badge>
                </div>
                {contadoReports.length === 0 ? (
                  <p className="text-xs text-[#94a3b8]">
                    Aún no has reportado pagos de contado. Toca el botón naranja para pagar Mensualidad, Semana o Sesión sin recargo.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {contadoReports.slice(0, 8).map((r) => {
                      const statusMeta = getReportStatusDisplay(r.status);
                      const modLabel =
                        r.serviceModality === 'mensualidad'
                          ? 'Mensualidad'
                          : r.serviceModality === 'semana'
                            ? 'Semana'
                            : 'Sesión';
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => setDetailReport(r)}
                          className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 text-left text-xs transition hover:border-[#334155]"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-bold text-white">
                              {modLabel} {r.servicePeriodKey ? `· ${r.servicePeriodKey}` : ''}
                            </p>
                            <p className="text-[11px] text-[#94a3b8]">
                              {formatShortDate(r.createdAt)} · Ref. {r.referenceNumber}
                            </p>
                          </div>
                          <div className="shrink-0 text-right tabular-nums">
                            <p className="font-extrabold text-white">{formatUsdCents(r.expectedAmountUsdCents)}</p>
                            <Badge tone={statusMeta.tone} className="mt-1">
                              {statusMeta.label}
                            </Badge>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </Card>
            </div>
          )}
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
                  { id: 'contado', label: 'Contado' },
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
                {timelineItems.map((it) => {
                  const statusMeta = it.report ? getReportStatusDisplay(it.report.status) : null;
                  return (
                    <div
                      key={it.id}
                      onClick={() => {
                        if (it.report) setDetailReport(it.report);
                      }}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 text-xs ${
                        it.report ? 'cursor-pointer transition hover:border-[#334155]' : ''
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-bold text-white">{it.title}</p>
                          {it.isContado && <Badge tone="info">Contado</Badge>}
                        </div>
                        <p className="text-[11px] text-[#94a3b8]">{formatShortDate(it.date)} · {it.subtitle}</p>
                        {it.report?.status === 'REJECTED' && it.report.rejectionReason && (
                          <p className="mt-1 text-[11px] font-semibold text-rose-300">
                            Motivo de rechazo: {it.report.rejectionReason}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5">
                        {it.report && (it.report.status === 'CONFIRMED' || it.report.status === 'PARTIAL') && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePrintReceipt(it.report!);
                            }}
                          >
                            Recibo
                          </Button>
                        )}
                        {it.report?.status === 'REJECTED' && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (it.report?.paymentKind === 'contado') {
                                openContadoPay(
                                  {
                                    service: it.report.serviceModality,
                                    period: it.report.servicePeriodKey,
                                  },
                                  true
                                );
                              } else {
                                try {
                                  sessionStorage.removeItem('alba_pay_wizard_v2');
                                } catch {
                                  // ignore
                                }
                                openPayWith(it.report?.installmentId ? [it.report.installmentId] : []);
                              }
                            }}
                          >
                            Reportar de nuevo
                          </Button>
                        )}
                        <div className="text-right tabular-nums">
                          <p className="font-extrabold text-white">{it.amountLabel}</p>
                          {statusMeta ? (
                            <Badge tone={statusMeta.tone} className="mt-1">
                              {statusMeta.label}
                            </Badge>
                          ) : (
                            <span className="text-[10px] font-bold uppercase text-orange-300">{it.status}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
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
                  {
                    id: 'mensualidad',
                    name: 'Mensualidad completa',
                    sub: '30 días · Inicial + 1 o 2 cuotas (días 14 y 28)',
                    price: '$18.00',
                  },
                  {
                    id: 'semana',
                    name: 'Plan semanal',
                    sub: '7 días · Inicial + 1 cuota (día 7)',
                    price: '$5.00',
                  },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setSimModality(opt.id);
                    if (opt.id === 'semana') setSimCount(1);
                  }}
                  className={`flex min-h-[60px] w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left transition-colors duration-[250ms] ${
                    effectiveSimModality === opt.id
                      ? 'border-[#f97316] bg-orange-500/15 text-white'
                      : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="block text-sm font-bold">{opt.name}</span>
                    <span className="block text-[11px] text-[#94a3b8]">{opt.sub}</span>
                  </div>
                  <span className="shrink-0 text-sm font-extrabold text-orange-300 tabular-nums">{opt.price}</span>
                </button>
              ))}
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 text-[11px] text-[#94a3b8]">
                <span>Sesión individual ($1.50) es solo de contado.</span>
                <button
                  type="button"
                  onClick={() => {
                    setSimOpen(false);
                    setPayMode('contado');
                    setContadoWizardOpen(true);
                    setTab('pagar');
                  }}
                  className="shrink-0 font-bold text-[#f97316] underline"
                >
                  Pagar contado
                </button>
              </div>
            </div>
          )}

          {simStep === 1 && (
            <div className="space-y-4">
              {effectiveSimModality === 'mensualidad' ? (
                <div className="grid grid-cols-2 gap-2.5">
                  {([1, 2] as const).map((n) => {
                    const feeBps = getTierSurchargeBps(currentTierId, n, ruleVersion);
                    return (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setSimCount(n)}
                        className={`min-h-[64px] rounded-2xl border px-3 py-2.5 text-center transition-colors duration-[250ms] ${
                          effectiveSimCount === n
                            ? 'border-[#f97316] bg-orange-500/15 text-white'
                            : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                        }`}
                      >
                        <span className="block text-sm font-extrabold">
                          Inicial + {n} cuota{n > 1 ? 's' : ''}
                        </span>
                        <span className="block text-[11px] font-bold text-orange-300 tabular-nums">
                          {n === 1 ? 'Día 14' : 'Días 14 y 28'} · +{(feeBps / 100).toFixed(1)}%
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-2xl border border-[#f97316] bg-orange-500/15 px-4 py-3 text-center">
                  <p className="text-sm font-extrabold text-white">Plan Semanal: Inicial + 1 cuota</p>
                  <p className="mt-0.5 text-[11px] font-bold text-orange-300 tabular-nums">
                    Vence al día 7 · +{(getTierSurchargeBps(currentTierId, 1, ruleVersion) / 100).toFixed(1)}% sobre lo financiado
                  </p>
                </div>
              )}

              {simPreview && (
                <div className="space-y-2.5 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white">Calendario fijo del plan</span>
                    <Badge tone="info">Nivel {activeTierRule.label}</Badge>
                  </div>
                  <p className="text-[11px] text-[#94a3b8]">
                    Las fechas son fijas y se activan al aprobar tu inicial (hora de Caracas).
                  </p>
                  <div className="space-y-1.5 pt-1 tabular-nums">
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[#f97316]/40 bg-orange-500/10 px-3 py-2">
                      <span className="font-bold text-orange-200">Hoy pagas (Inicial {simPreview.downPaymentPercent}%)</span>
                      <span className="font-extrabold text-[#f97316]">{formatUsdCents(simPreview.downPaymentCents)}</span>
                    </div>
                    {simPreview.installments.map((inst) => (
                      <div
                        key={inst.installmentNumber}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#0f172a] px-3 py-2"
                      >
                        <span className="font-bold text-slate-200">
                          Cuota {inst.installmentNumber} · {formatShortDate(inst.dueDate)}
                        </span>
                        <span className="font-extrabold text-white">{formatUsdCents(inst.amountUsdCents)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {simStep === 2 && simPreview && (
            <div className="space-y-3 text-xs">
              {/* Optional Gift Bonus slider ($0 to max 50% of purchase) */}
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

              {/* Resumen claro: Hoy pagas · Luego · Total · Solo $X más que de contado */}
              <div className="space-y-3 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 tabular-nums transition-all duration-[250ms]">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#94a3b8]">Precio de contado</span>
                  <strong className="text-white">{formatUsdCents(simPreview.cashPriceCents)}</strong>
                </div>
                {simPreview.bonusAppliedCents > 0 && (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-emerald-300">🎁 Bono aplicado</span>
                    <strong className="text-emerald-400">-{formatUsdCents(simPreview.bonusAppliedCents)}</strong>
                  </div>
                )}
                <div className="rounded-2xl border border-[#f97316]/60 bg-orange-500/15 px-3.5 py-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-extrabold uppercase tracking-wide text-orange-200">
                      Hoy pagas ({simPreview.downPaymentPercent}%)
                    </span>
                    <span className="text-2xl font-extrabold text-[#f97316]">
                      {formatUsdCents(simPreview.downPaymentCents)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-orange-200/80">
                    Inicial obligatoria nivel {activeTierRule.label} · Sin recargo · +{(Math.round((simPreview.downPaymentCents / 100) * 0.5 * 100) / 100)} pts al aprobarse
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1 text-xs">
                  <div className="rounded-xl border border-[#1e293b] bg-[#0f172a] p-2.5">
                    <p className="text-[11px] text-[#94a3b8]">Luego ({effectiveSimCount} cuota{effectiveSimCount > 1 ? 's' : ''})</p>
                    <p className="mt-0.5 text-base font-extrabold text-white">{formatUsdCents(simPreview.totalFinancedCents)}</p>
                    <p className="text-[10px] text-amber-300">
                      Recargo {(simPreview.financingFeeBps / 100).toFixed(1)}% sobre {formatUsdCents(simPreview.financedPrincipalCents)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#1e293b] bg-[#0f172a] p-2.5 text-right">
                    <p className="text-[11px] text-[#94a3b8]">Total</p>
                    <p className="mt-0.5 text-base font-extrabold text-white">
                      {formatUsdCents(animatedSimTotal || simPreview.totalCustomerPayableCents)}
                    </p>
                    <p className="text-[10px] font-bold text-emerald-400">
                      Solo {formatUsdCents(simPreview.financingFeeCents)} más que de contado
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-1 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 tabular-nums">
                <p className="mb-1 text-[11px] font-bold text-[#94a3b8]">
                  Detalle de cuotas ({effectiveSimCount === 1 ? (effectiveSimModality === 'semana' ? 'día 7' : 'día 14') : 'días 14 y 28'}):
                </p>
                {simPreview.installments.map((inst) => (
                  <div key={inst.installmentNumber} className="flex justify-between">
                    <span className="text-[#94a3b8]">Cuota {inst.installmentNumber} · {formatShortDate(inst.dueDate)}</span>
                    <strong className="text-white">{formatUsdCents(inst.amountUsdCents)}</strong>
                  </div>
                ))}
              </div>

              <div className="space-y-1.5 rounded-2xl border border-[#1e293b] bg-[#090b10] p-3 text-[11px] text-[#94a3b8]">
                <p className="font-extrabold text-white">Reglas de inicial y cumplimiento</p>
                <p className="text-orange-300">
                  • <strong>Inicial obligatoria ({simPreview.downPaymentPercent}%):</strong> al aprobarse tu solicitud tendrás 24 horas para reportar tu inicial y activar el crédito y acceso.
                </p>
                {activeTierRule.tierId === 'bronce' && (
                  <p>• Nivel Bronce: máximo {complianceCfg.bronzeMaxActiveCredits} crédito activo a la vez.</p>
                )}
                <p>• Recordatorios 3 y 1 días antes y el día del vencimiento.</p>
                <p>• Día {complianceCfg.dayBlockNewCreditAndBonus} de atraso: sin crédito nuevo ni uso de bono.</p>
                <p>
                  • Día {complianceCfg.dayFixedFeeAndGymPause}: cargo fijo único de {formatUsdCents(complianceCfg.fixedLateFeeUsdCents)} por cuota y acceso al gym en pausa (se reactiva al instante al ponerte al día).
                </p>
                <p>
                  • Día {complianceCfg.dayPointsPenalty}: -{complianceCfg.pointsPenaltyPercent}% puntos · Día {complianceCfg.dayTierDowngrade}: baja 1 nivel · Día {complianceCfg.dayFormalNoticeAndSuspend}: aviso formal y suspensión · Día {complianceCfg.dayCashOnlyAndOwnerReview}: solo contado.
                </p>
                <p className="text-emerald-300/90">
                  • Si reportas un pago (“En revisión”) o acuerdas una fecha de pago aprobada, la escalera se detiene.
                </p>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 text-slate-200">
                <input
                  type="checkbox"
                  checked={simAcceptedTerms}
                  onChange={(e) => setSimAcceptedTerms(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#f97316]"
                />
                <span>Acepto el contrato, las reglas de cumplimiento, fechas de pago y cálculo en Bs a tasa oficial BCV.</span>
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

      {/* Proponer Acuerdo de Pago BottomSheet */}
      <BottomSheet
        open={agreementSheetOpen}
        onClose={() => setAgreementSheetOpen(false)}
        title="Proponer acuerdo de pago"
      >
        <form onSubmit={handleProposeAgreement} className="space-y-4 text-xs">
          <div className="rounded-2xl border border-[#1e293b] bg-[#090b10] p-3.5 text-[#94a3b8]">
            <p className="font-bold text-white">¿Cómo funciona?</p>
            <p className="mt-1">
              Propón la fecha en la que podrás pagar tu deuda vencida ({formatUsdCents(complianceEval.overdueDebtUsdCents)}).
              Al aprobarse, los recordatorios y la escalera quedan pausados hasta esa fecha.
            </p>
          </div>
          <Input
            label="Fecha propuesta de pago"
            type="date"
            value={agreementDate}
            min={todayIsoDate()}
            onChange={(e) => setAgreementDate(e.target.value)}
            required
          />
          <Input
            label="Nota o comentario (opcional)"
            placeholder="Ej: Cobro quincena el día 15 y abono el total"
            value={agreementNote}
            onChange={(e) => setAgreementNote(e.target.value)}
          />
          <Button
            type="submit"
            variant="primary"
            loading={agreementSaving}
            className="min-h-[48px] w-full rounded-[14px]"
          >
            Enviar propuesta de acuerdo
          </Button>
        </form>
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

      {/* Payment Detail Modal (Contado & Cuotas) */}
      <Modal
        open={detailReport !== null}
        onClose={() => setDetailReport(null)}
        title={
          detailReport
            ? detailReport.paymentKind === 'contado'
              ? 'Detalle · Pago de contado'
              : 'Detalle de pago'
            : ''
        }
      >
        {detailReport && (() => {
          const statusMeta = getReportStatusDisplay(detailReport.status);
          const bankLabel =
            bankAccounts.find((b) => b.id === detailReport.bankAccountId)?.label ||
            detailReport.originBank;
          const modLabel =
            detailReport.serviceModality === 'mensualidad'
              ? 'Mensualidad'
              : detailReport.serviceModality === 'semana'
                ? 'Semana'
                : 'Sesión';
          return (
            <div className="space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                {detailReport.paymentKind === 'contado' && <Badge tone="info">Contado</Badge>}
              </div>

              <div className="space-y-2 rounded-2xl border border-[#1e293b] bg-[#090b10] p-4 tabular-nums">
                {detailReport.paymentKind === 'contado' && detailReport.serviceModality && (
                  <div className="flex justify-between gap-2">
                    <span className="text-[#94a3b8]">Servicio / Período</span>
                    <strong className="text-white">
                      {modLabel} {detailReport.servicePeriodKey ? `· ${detailReport.servicePeriodKey}` : ''}
                    </strong>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Referencia</span>
                  <strong className="text-[#f97316]">{detailReport.referenceNumber}</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Método / Banco</span>
                  <strong className="text-white">{bankLabel}</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Fecha del pago</span>
                  <strong className="text-white">{formatShortDate(detailReport.paymentDate)}</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Monto reportado</span>
                  <strong className="text-white">
                    {formatVesCents(detailReport.reportedAmountVesCents)} ({formatUsdCents(detailReport.expectedAmountUsdCents)})
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">Tasa BCV</span>
                  <strong className="text-white">Bs. {detailReport.appliedBcvRate.toFixed(4)}</strong>
                </div>
                {typeof detailReport.bonusAppliedCents === 'number' && detailReport.bonusAppliedCents > 0 && (
                  <div className="flex justify-between gap-2 text-emerald-300">
                    <span>🎁 Bono aplicado</span>
                    <strong>-{formatUsdCents(detailReport.bonusAppliedCents)}</strong>
                  </div>
                )}
              </div>

              {detailReport.receiptImageDataUrl && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold text-[#94a3b8]">Comprobante adjunto</p>
                  <img
                    src={detailReport.receiptImageDataUrl}
                    alt="Comprobante de pago"
                    className="max-h-56 w-full rounded-2xl border border-[#1e293b] object-contain bg-[#090b10]"
                  />
                </div>
              )}

              {detailReport.status === 'REJECTED' && (
                <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-rose-200">
                  <p className="font-bold">Motivo de rechazo</p>
                  <p className="mt-0.5">{detailReport.rejectionReason || 'El administrador rechazó este reporte.'}</p>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {(detailReport.status === 'CONFIRMED' || detailReport.status === 'PARTIAL') && (
                  <Button
                    variant="secondary"
                    className="flex-1"
                    onClick={() => handlePrintReceipt(detailReport)}
                  >
                    Descargar recibo
                  </Button>
                )}
                {detailReport.status === 'REJECTED' && (
                  <Button
                    variant="primary"
                    className="flex-1"
                    onClick={() => {
                      const rep = detailReport;
                      setDetailReport(null);
                      if (rep.paymentKind === 'contado') {
                        openContadoPay(
                          { service: rep.serviceModality, period: rep.servicePeriodKey },
                          true
                        );
                      } else {
                        try {
                          sessionStorage.removeItem('alba_pay_wizard_v2');
                        } catch {
                          // ignore
                        }
                        openPayWith(rep.installmentId ? [rep.installmentId] : []);
                      }
                    }}
                  >
                    Reportar de nuevo
                  </Button>
                )}
              </div>
            </div>
          );
        })()}
      </Modal>

      <CoachMark open={coachOpen} steps={CLIENT_COACH_STEPS} onFinish={finishCoach} />

      <BottomNav items={bottomItems} active={tab} onChange={setTab} />
    </main>
  );
};
