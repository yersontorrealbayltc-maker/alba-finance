import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  Banknote,
  BarChart3,
  Bell,
  Bot,
  Briefcase,
  Building2,
  CheckCircle2,
  CreditCard,
  DollarSign,
  Eye,
  EyeOff,
  FileCheck2,
  LayoutDashboard,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Tag,
  TrendingDown,
  Users,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { db } from '../firebase';
import {
  DEFAULT_CREDIT_CONFIG,
  DEFAULT_DISTRIBUTION_CONFIG,
  type AuditLog,
  type ExtensionRequest,
  type FiadoAccount,
  type FiadoPayment,
  type FinanceDistributionConfig,
  type GymCreditConfig,
  type UserProfile,
} from '../types';
import { evaluateDelinquency, formatMoney, formatShortDate, roundMoney, todayIsoDate } from '../utils/financeEngine';
import type { CreditContract, CreditInstallment, PaymentReport, ServiceModality } from '../../shared/albaCredit/types';
import { SERVICE_CASH_PRICES_CENTS } from '../../shared/albaCredit/types';
import { convertUsdCentsToVesCents, formatUsdCents, formatVesCents } from '../../shared/albaCredit/money';
import {
  computeFinanceDashboardMetrics,
  type UnifiedLedgerEntry,
} from '../../shared/albaCredit/financeMetricsEngine';
import { albaCreditApi } from '../services/albaCreditClient';
import { Badge, Button, Card, ChartCard, DateRange, Skeleton } from '../components/ui/Primitives';
import { BottomNav, BottomSheet, CoachMark, Drawer, Modal, Sidebar, type SidebarGroup } from '../components/ui/Overlays';
import { useToast } from '../components/ui/ToastProvider';
import { AlbaCreditAdminPanel } from '../components/admin/AlbaCreditAdminPanel';
import { Client360AndRequestsSection } from '../components/admin/Client360AndRequestsSection';
import { FinancialAssistantCard } from '../components/admin/FinancialAssistantCard';
import { OwnerApprovalsModule } from '../components/admin/OwnerApprovalsModule';
import { OwnerReconciliationModule } from '../components/admin/OwnerReconciliationModule';
import { OwnerCollectionsModule } from '../components/admin/OwnerCollectionsModule';
import { OwnerReportsModule } from '../components/admin/OwnerReportsModule';
import { OwnerConfigModule, OwnerTeamModule } from '../components/admin/OwnerConfigAndTeamModule';
import { OwnerFinanzasModule, type FinanzasTab } from '../components/admin/OwnerFinanzasModule';
import { OwnerMembershipsSummaryWidget } from '../components/admin/OwnerMembershipsSummaryWidget';
import { OwnerOffersModule } from '../components/admin/OwnerOffersModule';

type AdminModuleId =
  | 'resumen'
  | 'creditos'
  | 'clientes'
  | 'aprobaciones'
  | 'pagos'
  | 'metodos_pago'
  | 'ofertas'
  | 'cobranza'
  | 'caja'
  | 'reportes'
  | 'equipo'
  | 'configuracion';

type PeriodKey = 'hoy' | '7d' | 'mes' | 'anio' | 'personalizado';

const OWNER_COACH_STEPS = [
  { title: '10 módulos organizados', body: 'Usa la barra lateral en escritorio (o Cartera / Caja / Más en móvil) para acceder a cada área sin enredos.' },
  { title: 'Requiere tu atención', body: 'En Resumen ves al instante pagos por verificar, solicitudes, KYC y prórrogas con botón directo Revisar.' },
  { title: 'Asistente, conciliación y reportes', body: 'Importa extractos bancarios CSV, consulta proyecciones 30/60/90 días y pregunta al asistente financiero en solo lectura.' },
];

export const AdminFinancePage: React.FC = () => {
  const { firebaseUser, loading, effectiveRole } = useAuth();
  const toast = useToast();

  const [activeMod, setActiveMod] = useState<AdminModuleId>('resumen');
  const [pagosInitialTab, setPagosInitialTab] = useState<'revisar' | 'cuentas'>('revisar');
  const [pagosReviewFilter, setPagosReviewFilter] = useState<'todos' | 'cuotas' | 'contado'>('todos');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [period, setPeriod] = useState<PeriodKey>('mes');
  const [customFrom, setCustomFrom] = useState(todayIsoDate().slice(0, 8) + '01');
  const [customTo, setCustomTo] = useState(todayIsoDate());
  const [globalSearch, setGlobalSearch] = useState('');

  // Sheets & Drawers
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [hideBalance, setHideBalance] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number>(() => Date.now());
  const [refreshingSummary, setRefreshingSummary] = useState(false);

  // Finanzas sub-tab control
  const [finanzasTab, setFinanzasTab] = useState<FinanzasTab>('balance');
  const [openExpenseNonce, setOpenExpenseNonce] = useState(0);
  const [offerPrefillClient, setOfferPrefillClient] = useState<{ uid: string; fullName: string } | null>(null);

  // Quick Cash Sale modal (from "+" sheet or Resumen "Venta")
  const [quickSaleOpen, setQuickSaleOpen] = useState(false);
  const [quickSaleClientUid, setQuickSaleClientUid] = useState('');
  const [quickSaleModality, setQuickSaleModality] = useState<ServiceModality>('mensualidad');
  const [quickSaleMethod, setQuickSaleMethod] = useState('Efectivo USD');
  const [quickSaleSaving, setQuickSaleSaving] = useState(false);

  // Live Firestore collections
  const [accounts, setAccounts] = useState<FiadoAccount[]>([]);
  const [payments, setPayments] = useState<FiadoPayment[]>([]);
  const [extensions, setExtensions] = useState<ExtensionRequest[]>([]);
  const [ledger, setLedger] = useState<UnifiedLedgerEntry[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [contracts, setContracts] = useState<CreditContract[]>([]);
  const [installments, setInstallments] = useState<CreditInstallment[]>([]);
  const [paymentReports, setPaymentReports] = useState<PaymentReport[]>([]);
  const [shiftClosings, setShiftClosings] = useState<
    { id: string; actorEmail: string; date: string; receivedUsd: number; expectedUsd: number; differenceUsd: number; notes?: string; createdAt: string }[]
  >([]);
  const [creditConfig, setCreditConfig] = useState<GymCreditConfig>(DEFAULT_CREDIT_CONFIG);
  const [distConfig, setDistConfig] = useState<FinanceDistributionConfig>(DEFAULT_DISTRIBUTION_CONFIG);
  const [hasBankAccount, setHasBankAccount] = useState(false);
  const [hasBcvRate, setHasBcvRate] = useState(false);
  const [latestBcvRate, setLatestBcvRate] = useState<number | null>(null);
  const [pendingCreditReqCount, setPendingCreditReqCount] = useState(0);
  const [bonusBudget, setBonusBudget] = useState<{
    monthlyBudgetCents: number;
    usedThisMonthCents: number;
    remainingBudgetCents: number;
  } | null>(null);

  const uid = firebaseUser?.uid || null;
  const [clockNow, setClockNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setClockNow(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (loading || !uid || effectiveRole !== 'owner') return;
    const key = `alba_tutorial_seen_owner_${uid}`;
    if (!localStorage.getItem(key)) setCoachOpen(true);
    albaCreditApi
      .getBonusBudgetStatus()
      .then((b) =>
        setBonusBudget({
          monthlyBudgetCents: b.monthlyBudgetCents,
          usedThisMonthCents: b.usedThisMonthCents,
          remainingBudgetCents: b.remainingBudgetCents,
        })
      )
      .catch(() => {});
  }, [uid, effectiveRole, loading]);

  const finishCoach = () => {
    if (uid) localStorage.setItem(`alba_tutorial_seen_owner_${uid}`, '1');
    setCoachOpen(false);
  };

  useEffect(() => {
    if (loading || !uid || effectiveRole !== 'owner') return;
    const unsubs: (() => void)[] = [];

    unsubs.push(onSnapshot(collection(db, 'fiado_accounts'), (s) => setAccounts(s.docs.map((d) => d.data() as FiadoAccount)), () => {}));
    unsubs.push(
      onSnapshot(collection(db, 'fiado_payments'), (s) => {
        const list = s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FiadoPayment, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setPayments(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'extension_requests'), (s) => {
        setExtensions(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExtensionRequest, 'id'>) })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'alba_finance_ledger'), (s) => {
        const list = s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UnifiedLedgerEntry, 'id'>) }));
        list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
        setLedger(list);
        setLastUpdatedAt(Date.now());
      }, () => {})
    );
    unsubs.push(onSnapshot(collection(db, 'users'), (s) => setUsers(s.docs.map((d) => d.data() as UserProfile)), () => {}));
    unsubs.push(
      onSnapshot(collection(db, 'audit_logs'), (s) => {
        const list = s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setAuditLogs(list);
      }, () => {})
    );
    unsubs.push(onSnapshot(collection(db, 'credit_contracts'), (s) => setContracts(s.docs.map((d) => d.data() as CreditContract)), () => {}));
    unsubs.push(onSnapshot(collection(db, 'credit_installments'), (s) => setInstallments(s.docs.map((d) => d.data() as CreditInstallment)), () => {}));
    unsubs.push(onSnapshot(collection(db, 'payment_reports'), (s) => setPaymentReports(s.docs.map((d) => d.data() as PaymentReport)), () => {}));
    unsubs.push(onSnapshot(collection(db, 'bank_accounts'), (s) => setHasBankAccount(!s.empty), () => {}));
    unsubs.push(
      onSnapshot(collection(db, 'bcv_rates'), (s) => {
        setHasBcvRate(!s.empty);
        const valid = s.docs
          .map((d) => d.data() as { rate?: number; effectiveDate?: string; verificationStatus?: string })
          .filter((r) => typeof r.rate === 'number' && r.rate > 0 && r.verificationStatus !== 'INDISPONIBLE' && r.verificationStatus !== 'PENDIENTE_APROBACION')
          .sort((a, b) => String(b.effectiveDate || '').localeCompare(String(a.effectiveDate || '')));
        setLatestBcvRate(valid[0]?.rate ?? null);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'credit_requests'), (s) => {
        setPendingCreditReqCount(s.docs.filter((d) => d.data().status === 'pendiente').length);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(collection(db, 'shift_closings'), (s) => {
        const list = s.docs.map((d) => ({
          id: d.id,
          ...(d.data() as { actorEmail: string; date: string; receivedUsd: number; expectedUsd: number; differenceUsd: number; notes?: string; createdAt: string }),
        }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setShiftClosings(list);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(doc(db, 'gym_credit_config', 'default'), (s) => {
        if (s.exists()) setCreditConfig({ ...DEFAULT_CREDIT_CONFIG, ...(s.data() as GymCreditConfig) });
      }, () => {})
    );
    unsubs.push(
      onSnapshot(doc(db, 'alba_finance_settings', 'distribution'), (s) => {
        if (s.exists()) setDistConfig({ ...DEFAULT_DISTRIBUTION_CONFIG, ...(s.data() as FinanceDistributionConfig) });
      }, () => {})
    );

    return () => {
      unsubs.forEach((u) => u());
      setAccounts([]);
      setPayments([]);
      setExtensions([]);
      setLedger([]);
      setUsers([]);
      setAuditLogs([]);
      setContracts([]);
      setInstallments([]);
      setPaymentReports([]);
      setShiftClosings([]);
    };
  }, [uid, effectiveRole, loading]);

  const today = todayIsoDate();
  const currentMonth = today.slice(0, 7);
  const currentYear = today.slice(0, 4);

  const periodRange = useMemo(() => {
    if (period === 'hoy') return { start: today, end: today };
    if (period === '7d') {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 6);
      return { start: d.toISOString().slice(0, 10), end: today };
    }
    if (period === 'mes') return { start: `${currentMonth}-01`, end: today };
    if (period === 'anio') return { start: `${currentYear}-01-01`, end: today };
    return { start: customFrom || `${currentMonth}-01`, end: customTo || today };
  }, [period, today, currentMonth, currentYear, customFrom, customTo]);

  const engineMetrics = useMemo(
    () =>
      computeFinanceDashboardMetrics({
        ledger,
        contracts,
        installments,
        legacyAccounts: accounts.map((a) => ({
          customerId: a.customerId,
          customerName: a.customerName,
          currentDebt: Number(a.currentDebt || 0),
          paymentDueDate: a.paymentDueDate,
        })),
        distribution: {
          personalPercent: distConfig.personalPercent,
          gymPercent: distConfig.gymPercent,
          reservePercent: distConfig.reservePercent,
        },
        todayIso: today,
        periodStartIso: periodRange.start,
        periodEndIso: periodRange.end,
      }),
    [ledger, contracts, installments, accounts, distConfig, today, periodRange]
  );

  const metrics = useMemo(() => {
    const globalCap = roundMoney((creditConfig.avgMonthlyIncome * creditConfig.globalCreditPercent) / 100);
    const totalReceivable = roundMoney(engineMetrics.totalReceivableCents / 100);
    const globalUsagePct = globalCap > 0 ? Math.min(100, Math.round((totalReceivable / globalCap) * 100)) : 0;
    return {
      realAvailableCash: roundMoney(engineMetrics.cashInBoxCents / 100),
      periodIncome: roundMoney(engineMetrics.periodIncomeCents / 100),
      periodExpenses: roundMoney(engineMetrics.periodExpenseCents / 100),
      totalReceivable,
      legacyReceivable: roundMoney(engineMetrics.receivableLegacyCents / 100),
      albaCreditReceivable: roundMoney(engineMetrics.receivableAlbaCreditCents / 100),
      overdueTotal: roundMoney(engineMetrics.overdueTotalCents / 100),
      recoveredPeriod: roundMoney(engineMetrics.periodCollectedCents / 100),
      globalCap,
      globalUsagePct,
    };
  }, [engineMetrics, creditConfig]);

  const monthlyBars = useMemo(() => {
    const map: Record<string, { month: string; ingresos: number; gastos: number }> = {};
    ledger
      .filter((e) => e.status === 'pagado')
      .forEach((e) => {
        const m = (e.date || e.createdAt || today).slice(0, 7);
        if (!map[m]) map[m] = { month: m, ingresos: 0, gastos: 0 };
        const amt = typeof e.amountUsdCents === 'number' ? e.amountUsdCents / 100 : Number(e.amount || 0);
        if (e.kind === 'ingreso') map[m].ingresos = roundMoney(map[m].ingresos + amt);
        else if (e.kind === 'gasto') map[m].gastos = roundMoney(map[m].gastos + amt);
        else if (e.kind === 'reverso' && e.reversedKind !== 'gasto') map[m].ingresos = Math.max(0, roundMoney(map[m].ingresos - amt));
      });
    return Object.values(map).sort((a, b) => a.month.localeCompare(b.month));
  }, [ledger, today]);

  const originDonutData = useMemo(() => {
    const palette: Record<string, { label: string; color: string }> = {
      contado_app: { label: 'Contado app', color: '#10b981' },
      contado_caja: { label: 'Contado caja', color: '#38bdf8' },
      cuota: { label: 'Cuotas', color: '#f97316' },
      fiado_anterior: { label: 'Fiado anterior', color: '#a855f7' },
    };
    return Object.entries(engineMetrics.incomeByOriginCents)
      .filter(([k, v]) => k !== 'reverso' && v > 0)
      .map(([k, v]) => ({
        name: palette[k]?.label || k,
        value: Number((v / 100).toFixed(2)),
        color: palette[k]?.color || '#94a3b8',
      }));
  }, [engineMetrics.incomeByOriginCents]);

  if (loading) {
    return (
      <main className="mx-auto max-w-6xl space-y-4 px-4 py-8">
        <Skeleton className="h-28" />
        <Skeleton className="h-64" />
      </main>
    );
  }
  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole !== 'owner') return <Navigate to="/mi-credito" replace />;

  const pendingReportsCount = paymentReports.filter((r) => r.status === 'PENDING' || r.status === 'IN_REVIEW').length;
  const pendingContadoCount = paymentReports.filter(
    (r) => (r.status === 'PENDING' || r.status === 'IN_REVIEW') && r.paymentKind === 'contado'
  ).length;
  const pendingKycCount = users.filter((u) => u.role === 'client' && u.verificationStatus === 'pendiente').length;
  const pendingExtCount = extensions.filter((e) => e.status === 'pendiente').length;
  const totalApprovalsBadge = pendingCreditReqCount + pendingKycCount + pendingExtCount;
  const dueTodayInstCount = installments.filter((i) => i.status !== 'pagada' && i.dueDate === today).length;

  const sidebarGroups: SidebarGroup<AdminModuleId>[] = [
    {
      label: 'General',
      items: [{ id: 'resumen', label: 'Resumen', icon: LayoutDashboard }],
    },
    {
      label: 'Cartera',
      items: [
        { id: 'cobranza', label: 'Cartera y Cobranza', icon: Bell, badge: dueTodayInstCount },
        { id: 'creditos', label: 'Créditos', icon: CreditCard },
        { id: 'clientes', label: 'Clientes 360°', icon: Users },
        { id: 'aprobaciones', label: 'Aprobaciones', icon: FileCheck2, badge: totalApprovalsBadge },
      ],
    },
    {
      label: 'Dinero',
      items: [
        { id: 'caja', label: 'Finanzas', icon: Wallet },
        { id: 'pagos', label: 'Pagos y conciliación', icon: ShieldCheck, badge: pendingReportsCount },
        { id: 'metodos_pago', label: 'Métodos de pago', icon: Building2 },
        { id: 'ofertas', label: 'Ofertas', icon: Tag },
      ],
    },
    {
      label: 'Sistema',
      items: [
        { id: 'reportes', label: 'Reportes', icon: BarChart3 },
        { id: 'equipo', label: 'Equipo y Auditoría', icon: Briefcase },
        { id: 'configuracion', label: 'Configuración', icon: Settings },
      ],
    },
  ];

  const handleRefreshSummary = async () => {
    setRefreshingSummary(true);
    try {
      await albaCreditApi.getFinanceSummary(periodRange.start, periodRange.end);
      setLastUpdatedAt(Date.now());
      toast.success('Resumen financiero sincronizado');
    } catch (err) {
      toast.error('Error sincronizando resumen', err instanceof Error ? err.message : '');
    } finally {
      setRefreshingSummary(false);
    }
  };

  const handleQuickCashSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickSaleClientUid) {
      toast.warning('Selecciona un cliente');
      return;
    }
    setQuickSaleSaving(true);
    try {
      const priceCents = SERVICE_CASH_PRICES_CENTS[quickSaleModality];
      const label = quickSaleModality === 'mensualidad' ? 'Mensualidad' : quickSaleModality === 'semana' ? 'Semana' : 'Sesión';
      await albaCreditApi.recordCashSale({
        customerId: quickSaleClientUid,
        serviceName: label,
        amountUsdCents: priceCents,
        paymentMethod: quickSaleMethod,
      });
      setQuickSaleOpen(false);
      setQuickSaleClientUid('');
      toast.success('Venta de contado registrada', `${label} (${formatUsdCents(priceCents)}) sumada a caja automáticamente.`);
    } catch (err) {
      toast.error('Error registrando venta', err instanceof Error ? err.message : '');
    } finally {
      setQuickSaleSaving(false);
    }
  };

  const secondsSinceUpdate = Math.max(0, Math.floor((clockNow - lastUpdatedAt) / 1000));
  const updatedAgoLabel =
    secondsSinceUpdate < 60
      ? 'Actualizado hace unos segundos'
      : `Actualizado hace ${Math.floor(secondsSinceUpdate / 60)} min`;

  const clientsList = users.filter((u) => u.role === 'client');
  const searchResults = globalSearch.trim()
    ? clientsList.filter(
        (c) =>
          c.fullName.toLowerCase().includes(globalSearch.toLowerCase()) ||
          c.idNumber.toLowerCase().includes(globalSearch.toLowerCase())
      )
    : [];

  return (
    <div className="mx-auto flex min-h-[calc(100vh-64px)] max-w-[1440px]">
      <Sidebar
        groups={sidebarGroups}
        active={activeMod === 'pagos' && pagosInitialTab === 'cuentas' ? 'metodos_pago' : activeMod}
        onChange={(id) => {
          if (id === 'metodos_pago') {
            setPagosInitialTab('cuentas');
            setActiveMod('pagos');
          } else if (id === 'pagos') {
            setPagosInitialTab('revisar');
            setActiveMod('pagos');
          } else {
            setActiveMod(id);
          }
        }}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
      />

      <main className="min-w-0 flex-1 space-y-5 px-4 pb-28 pt-5 sm:px-6 md:pb-10">
        {/* Top Period Bar & Global Search */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'hoy', label: 'Hoy' },
                { id: '7d', label: '7 días' },
                { id: 'mes', label: 'Mes' },
                { id: 'anio', label: 'Año' },
                { id: 'personalizado', label: 'Personalizado' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriod(p.id)}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                  period === p.id ? 'bg-[#f97316] text-slate-950' : 'border border-[#1e293b] bg-[#0f172a] text-slate-300'
                }`}
              >
                {p.label}
              </button>
            ))}
            {period === 'personalizado' && (
              <DateRange from={customFrom} to={customTo} onChange={(f, t) => { setCustomFrom(f); setCustomTo(t); }} />
            )}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative w-56 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Buscar cliente o cédula..."
                className="min-h-[40px] w-full rounded-xl border border-[#334155] bg-[#0f172a] pl-9 pr-3 text-xs text-white"
              />
              {searchResults.length > 0 && (
                <div className="absolute right-0 top-11 z-40 w-full rounded-xl border border-[#334155] bg-[#0f172a] p-1 shadow-2xl">
                  {searchResults.slice(0, 5).map((c) => (
                    <button
                      key={c.uid}
                      type="button"
                      onClick={() => {
                        setGlobalSearch('');
                        setActiveMod('clientes');
                      }}
                      className="block w-full rounded-lg px-3 py-2 text-left text-xs text-white hover:bg-slate-800"
                    >
                      <strong>{c.fullName}</strong> · <span className="text-[#94a3b8]">{c.idNumber}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <Button size="sm" variant="secondary" onClick={() => setAssistantOpen(true)}>
              <Bot className="h-4 w-4 text-orange-400" />
              <span className="hidden sm:inline">Preguntar al asistente</span>
            </Button>
          </div>
        </div>

        {/* MODULE 1: RESUMEN (1. Dinero en caja, 2. Acciones, 3. 4 tarjetas 2x2, 4. Atención, 5. Gráfica + Dona) */}
        {activeMod === 'resumen' && (
          <div className="animate-alba-tab space-y-5">
            {/* 1. Hero: Dinero en caja (USD + Bs + Ojo + Actualizado hace X) */}
            <Card className="relative overflow-hidden rounded-[16px] border-[#1e293b] bg-gradient-to-br from-[#0f172a] via-[#0f172a] to-[#090b10] p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#94a3b8]">Dinero en caja</span>
                    <button
                      type="button"
                      aria-label={hideBalance ? 'Mostrar saldo' : 'Ocultar saldo'}
                      onClick={() => setHideBalance((v) => !v)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#1e293b] bg-[#090b10] text-[#94a3b8] hover:text-white"
                    >
                      {hideBalance ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <p className="text-3xl font-extrabold tracking-tight text-white tabular-nums sm:text-4xl">
                    {hideBalance ? '••••••' : formatUsdCents(engineMetrics.cashInBoxCents)}
                  </p>
                  <p className="text-sm font-semibold text-[#f97316] tabular-nums">
                    {hideBalance
                      ? 'Bs. ••••••'
                      : latestBcvRate
                        ? `${formatVesCents(convertUsdCentsToVesCents(Math.max(0, engineMetrics.cashInBoxCents), latestBcvRate))} · BCV Bs. ${latestBcvRate.toFixed(2)}`
                        : 'Sin tasa BCV vigente'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleRefreshSummary}
                  disabled={refreshingSummary}
                  className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#1e293b] bg-[#090b10] px-3 text-[11px] font-bold text-[#94a3b8] hover:border-[#f97316] hover:text-white"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingSummary ? 'animate-spin text-[#f97316]' : ''}`} />
                  <span className="hidden sm:inline">{updatedAgoLabel}</span>
                </button>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#1e293b]/80 pt-3 text-[11px]">
                <span className="text-[#94a3b8] sm:hidden">{updatedAgoLabel}</span>
                {engineMetrics.pendingConfirmCents > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPagosInitialTab('revisar');
                      setPagosReviewFilter('todos');
                      setActiveMod('pagos');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 font-bold text-amber-200 tabular-nums"
                  >
                    <span>Por confirmar: {formatUsdCents(engineMetrics.pendingConfirmCents)} ({engineMetrics.pendingConfirmCount})</span>
                  </button>
                ) : (
                  <span className="font-semibold text-emerald-400">Sin pagos pendientes por confirmar</span>
                )}
                <span className="text-[#94a3b8] tabular-nums">
                  🎁 Bonos mes: {formatMoney((bonusBudget?.usedThisMonthCents ?? 0) / 100)} /{' '}
                  {formatMoney((bonusBudget?.monthlyBudgetCents ?? Math.round((creditConfig.avgMonthlyIncome || 180) * 10)) / 100)}
                </span>
              </div>
            </Card>

            {/* 2. Acciones rápidas: Aprobar pagos · Venta · Gasto · Cobrar */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <button
                type="button"
                onClick={() => {
                  setPagosInitialTab('revisar');
                  setPagosReviewFilter('todos');
                  setActiveMod('pagos');
                }}
                className="press-scale flex min-h-[52px] items-center justify-center gap-2 rounded-[16px] bg-[#f97316] px-3 text-xs font-extrabold text-slate-950 shadow-sm"
              >
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span className="truncate">Aprobar pagos{pendingReportsCount > 0 ? ` (${pendingReportsCount})` : ''}</span>
              </button>
              <button
                type="button"
                onClick={() => setQuickSaleOpen(true)}
                className="press-scale flex min-h-[52px] items-center justify-center gap-2 rounded-[16px] border border-[#1e293b] bg-[#0f172a] px-3 text-xs font-extrabold text-white hover:border-emerald-500/60"
              >
                <Banknote className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>Venta</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFinanzasTab('gastos');
                  setOpenExpenseNonce((n) => n + 1);
                  setActiveMod('caja');
                }}
                className="press-scale flex min-h-[52px] items-center justify-center gap-2 rounded-[16px] border border-[#1e293b] bg-[#0f172a] px-3 text-xs font-extrabold text-white hover:border-rose-500/60"
              >
                <TrendingDown className="h-4 w-4 shrink-0 text-rose-400" />
                <span>Gasto</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveMod('cobranza')}
                className="press-scale flex min-h-[52px] items-center justify-center gap-2 rounded-[16px] border border-[#1e293b] bg-[#0f172a] px-3 text-xs font-extrabold text-white hover:border-[#f97316]"
              >
                <Bell className="h-4 w-4 shrink-0 text-[#f97316]" />
                <span>Cobrar</span>
              </button>
            </div>

            {/* 3. Cuatro tarjetas 2x2: Ingresos, Gastos, Por cobrar, Vencido con variación */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => {
                  setFinanzasTab('balance');
                  setActiveMod('caja');
                }}
                className="rounded-[16px] border border-emerald-500/25 bg-[#0f172a] p-4 text-left transition hover:border-emerald-400"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[#94a3b8]">Ingresos</span>
                  {engineMetrics.incomeDeltaPct !== null && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
                        engineMetrics.incomeDeltaPct >= 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {engineMetrics.incomeDeltaPct >= 0 ? '+' : ''}
                      {engineMetrics.incomeDeltaPct}%
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-xl font-extrabold text-emerald-400 tabular-nums">
                  {hideBalance ? '••••' : formatUsdCents(engineMetrics.periodIncomeCents)}
                </p>
                <p className="mt-0.5 text-[11px] text-[#94a3b8]">Período {period.toUpperCase()}</p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setFinanzasTab('gastos');
                  setActiveMod('caja');
                }}
                className="rounded-[16px] border border-rose-500/25 bg-[#0f172a] p-4 text-left transition hover:border-rose-400"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[#94a3b8]">Gastos</span>
                  {engineMetrics.expenseDeltaPct !== null && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
                        engineMetrics.expenseDeltaPct <= 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {engineMetrics.expenseDeltaPct >= 0 ? '+' : ''}
                      {engineMetrics.expenseDeltaPct}%
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-xl font-extrabold text-rose-400 tabular-nums">
                  {hideBalance ? '••••' : formatUsdCents(engineMetrics.periodExpenseCents)}
                </p>
                <p className="mt-0.5 text-[11px] text-[#94a3b8]">Pagados en período</p>
              </button>

              <button
                type="button"
                onClick={() => setActiveMod('cobranza')}
                className="rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-4 text-left transition hover:border-[#f97316]"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[#94a3b8]">Por cobrar</span>
                  <span className="rounded-full bg-orange-500/15 px-1.5 py-0.5 text-[10px] font-extrabold text-orange-300 tabular-nums">
                    {metrics.globalUsagePct}% tope
                  </span>
                </div>
                <p className="mt-1.5 text-xl font-extrabold text-white tabular-nums">
                  {hideBalance ? '••••' : formatUsdCents(engineMetrics.totalReceivableCents)}
                </p>
                <p className="mt-0.5 text-[11px] text-[#94a3b8]">Créditos + fiado</p>
              </button>

              <button
                type="button"
                onClick={() => setActiveMod('cobranza')}
                className="rounded-[16px] border border-[#1e293b] bg-[#0f172a] p-4 text-left transition hover:border-rose-400"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[#94a3b8]">Vencido</span>
                  <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] font-extrabold text-[#94a3b8] tabular-nums">
                    {engineMetrics.recoveryRatePct}% rec.
                  </span>
                </div>
                <p
                  className={`mt-1.5 text-xl font-extrabold tabular-nums ${
                    engineMetrics.overdueTotalCents > 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {hideBalance ? '••••' : formatUsdCents(engineMetrics.overdueTotalCents)}
                </p>
                <p className="mt-0.5 text-[11px] text-[#94a3b8]">
                  {engineMetrics.aging.count1to7 + engineMetrics.aging.count8to30 + engineMetrics.aging.countOver30} vencida(s)
                </p>
              </button>
            </div>

            {/* 3b. Membresías y asistencia (4 contadores clicables + lista paginada 20/pág) */}
            <OwnerMembershipsSummaryWidget
              onCollect={() => {
                setActiveMod('cobranza');
              }}
              onSpecialPrice={(client) => {
                setOfferPrefillClient(client);
                setActiveMod('ofertas');
              }}
            />

            {/* 4. Requiere tu atención */}
            <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
              <h2 className="flex items-center gap-2 text-sm font-extrabold text-white">
                <AlertTriangle className="h-4 w-4 text-[#f97316]" />
                Requiere tu atención
              </h2>
              <div className="space-y-2 text-xs">
                {[
                  {
                    label: `Pagos de contado por revisar (${pendingContadoCount})`,
                    active: pendingContadoCount > 0,
                    onOpen: () => {
                      setPagosInitialTab('revisar');
                      setPagosReviewFilter('contado');
                      setActiveMod('pagos');
                    },
                  },
                  {
                    label: `Pagos bancarios por verificar (${pendingReportsCount})`,
                    active: pendingReportsCount > 0,
                    onOpen: () => {
                      setPagosInitialTab('revisar');
                      setPagosReviewFilter('todos');
                      setActiveMod('pagos');
                    },
                  },
                  {
                    label: `Solicitudes de crédito, KYC y prórrogas (${totalApprovalsBadge})`,
                    active: totalApprovalsBadge > 0,
                    onOpen: () => setActiveMod('aprobaciones'),
                  },
                  {
                    label: `Cuotas que vencen hoy (${dueTodayInstCount})`,
                    active: dueTodayInstCount > 0,
                    onOpen: () => setActiveMod('cobranza'),
                  },
                  {
                    label: hasBcvRate ? 'Tasa BCV sincronizada' : 'Falta registrar tasa oficial BCV',
                    active: !hasBcvRate,
                    onOpen: () => setActiveMod('creditos'),
                  },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5">
                    <span className={row.active ? 'font-bold text-amber-200' : 'text-[#94a3b8]'}>{row.label}</span>
                    <Button size="sm" variant={row.active ? 'primary' : 'ghost'} onClick={row.onOpen}>
                      Revisar
                    </Button>
                  </div>
                ))}
              </div>
            </Card>

            {/* 5. Gráfica Ingresos vs. Gastos + Dona por origen */}
            <div className="grid gap-5 lg:grid-cols-2">
              <ChartCard
                questionTitle="Ingresos vs. Gastos"
                keyFigure={formatUsdCents(engineMetrics.periodNetCents)}
                isEmpty={monthlyBars.length === 0}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={monthlyBars}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="month" stroke="#94a3b8" fontSize={11} />
                    <YAxis stroke="#94a3b8" fontSize={11} />
                    <Tooltip contentStyle={{ backgroundColor: '#090b10', borderColor: '#334155', borderRadius: 12 }} />
                    <Bar dataKey="ingresos" name="Ingresos" fill="#10b981" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="gastos" name="Gastos" fill="#f43f5e" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              <Card className="space-y-4 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-white">Ingresos por origen</h3>
                  <Badge tone="info">{period.toUpperCase()}</Badge>
                </div>
                {originDonutData.length === 0 ? (
                  <p className="py-10 text-center text-xs text-[#94a3b8]">Aún no hay ingresos confirmados en este período.</p>
                ) : (
                  <div className="flex flex-col items-center gap-4 sm:flex-row">
                    <div className="h-44 w-44 shrink-0">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={originDonutData}
                            dataKey="value"
                            nameKey="name"
                            innerRadius={46}
                            outerRadius={72}
                            paddingAngle={3}
                            stroke="none"
                          >
                            {originDonutData.map((d) => (
                              <Cell key={d.name} fill={d.color} />
                            ))}
                          </Pie>
                          <Tooltip contentStyle={{ backgroundColor: '#090b10', borderColor: '#334155', borderRadius: 12, fontSize: 12 }} />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="w-full space-y-2 text-xs tabular-nums">
                      {originDonutData.map((d) => (
                        <div key={d.name} className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3 py-2">
                          <span className="flex items-center gap-2 text-slate-200">
                            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: d.color }} />
                            <span>{d.name}</span>
                          </span>
                          <strong className="text-white">${d.value.toFixed(2)}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>
            </div>
          </div>
        )}

        {/* MODULE 2: CRÉDITOS */}
        {activeMod === 'creditos' && (
          <div className="animate-alba-tab">
            <AlbaCreditAdminPanel />
          </div>
        )}

        {/* MODULE 3: CLIENTES */}
        {activeMod === 'clientes' && (
          <div className="animate-alba-tab">
            <Client360AndRequestsSection clients={clientsList} contracts={contracts} reports={paymentReports} />
          </div>
        )}

        {/* MODULE 4: APROBACIONES */}
        {activeMod === 'aprobaciones' && (
          <div className="animate-alba-tab">
            <OwnerApprovalsModule
              users={users}
              accounts={accounts}
              extensions={extensions}
              globalExposureExceeded={metrics.totalReceivable > metrics.globalCap}
            />
          </div>
        )}

        {/* MODULE 5: PAGOS Y CONCILIACIÓN */}
        {(activeMod === 'pagos' || activeMod === 'metodos_pago') && (
          <div className="animate-alba-tab">
            <OwnerReconciliationModule
              initialSubTab={activeMod === 'metodos_pago' ? 'cuentas' : pagosInitialTab}
              initialReviewFilter={pagosReviewFilter}
            />
          </div>
        )}

        {/* MODULE 6: CARTERA Y COBRANZA */}
        {activeMod === 'cobranza' && (
          <div className="animate-alba-tab">
            <OwnerCollectionsModule
              accounts={accounts}
              config={creditConfig}
              installments={installments}
              users={users}
              aging={engineMetrics.aging}
              totalReceivableCents={engineMetrics.totalReceivableCents}
              onCobrar={() => {
                setPagosInitialTab('revisar');
                setPagosReviewFilter('todos');
                setActiveMod('pagos');
              }}
            />
          </div>
        )}

        {/* MODULE 7: FINANZAS (Balance · Movimientos · Gastos · Proyección) */}
        {activeMod === 'caja' && (
          <div className="animate-alba-tab space-y-5">
            <OwnerFinanzasModule
              key={`${finanzasTab}_${openExpenseNonce}`}
              initialTab={finanzasTab}
              openExpenseOnMount={openExpenseNonce > 0 && finanzasTab === 'gastos'}
              period={period}
              onPeriodChange={setPeriod}
              customFrom={customFrom}
              customTo={customTo}
              onCustomRangeChange={(f, t) => {
                setCustomFrom(f);
                setCustomTo(t);
              }}
              ledger={ledger}
              metrics={engineMetrics}
              distConfig={distConfig}
              onDistConfigChange={setDistConfig}
              bcvRate={latestBcvRate}
            />

            {shiftClosings.length > 0 && (
              <Card className="space-y-3 rounded-[16px] border-[#1e293b] bg-[#0f172a] p-4">
                <h3 className="text-sm font-extrabold text-white">Cierres de turno recientes ({shiftClosings.length})</h3>
                <div className="space-y-2 text-xs">
                  {shiftClosings.slice(0, 6).map((sc) => (
                    <div key={sc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 tabular-nums">
                      <span><strong className="text-white">{formatShortDate(sc.date)}</strong> · {sc.actorEmail}</span>
                      <span>
                        Recibido <strong className="text-emerald-400">{formatMoney(sc.receivedUsd)}</strong> · Dif.{' '}
                        <strong className={sc.differenceUsd === 0 ? 'text-emerald-400' : 'text-amber-300'}>{formatMoney(sc.differenceUsd)}</strong>
                      </span>
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </div>
        )}

        {/* MODULE 8: REPORTES */}
        {activeMod === 'reportes' && (
          <div className="animate-alba-tab">
            <OwnerReportsModule accounts={accounts} payments={payments} ledger={ledger} installments={installments} config={creditConfig} />
          </div>
        )}

        {/* MODULE 9: EQUIPO Y AUDITORÍA */}
        {activeMod === 'equipo' && (
          <div className="animate-alba-tab">
            <OwnerTeamModule users={users} auditLogs={auditLogs} />
          </div>
        )}

        {activeMod === 'ofertas' && (
          <div className="animate-alba-tab">
            <OwnerOffersModule
              clients={users}
              prefillClient={offerPrefillClient}
              onClearPrefill={() => setOfferPrefillClient(null)}
            />
          </div>
        )}

        {/* MODULE 10: CONFIGURACIÓN */}
        {activeMod === 'configuracion' && (
          <div className="animate-alba-tab">
            <OwnerConfigModule
              creditConfig={creditConfig}
              onOpenBanks={() => {
                setPagosInitialTab('cuentas');
                setActiveMod('pagos');
              }}
            />
          </div>
        )}
      </main>

      {/* Financial Assistant Side Drawer */}
      <Drawer open={assistantOpen} onClose={() => setAssistantOpen(false)} title="Asistente Financiero (Solo lectura)">
        <FinancialAssistantCard
          realCashCents={Math.round(metrics.realAvailableCash * 100)}
          monthIncomeCents={Math.round(metrics.periodIncome * 100)}
          monthExpensesCents={Math.round(metrics.periodExpenses * 100)}
          fiadoReceivableCents={Math.round(metrics.legacyReceivable * 100)}
          recoveredThisMonthCents={Math.round(metrics.recoveredPeriod * 100)}
          overdueClients={accounts
            .filter((a) => a.currentDebt > 0 && evaluateDelinquency(a, creditConfig).overdueDays > 0)
            .map((a) => ({
              name: a.customerName,
              debtCents: Math.round(a.currentDebt * 100),
              overdueDays: evaluateDelinquency(a, creditConfig).overdueDays,
            }))}
          accounts={accounts}
          users={users}
          installments={installments}
          ledger={ledger}
          topExpenseCategories={Object.entries(
            ledger
              .filter((e) => e.kind === 'gasto')
              .reduce<Record<string, number>>((acc, e) => {
                acc[e.category] = (acc[e.category] || 0) + Math.round(e.amount * 100);
                return acc;
              }, {})
          )
            .map(([category, cents]) => ({ category, cents }))
            .sort((a, b) => b.cents - a.cents)}
        />
      </Drawer>

      {/* Mobile "Más" Menu Sheet */}
      <BottomSheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Más módulos">
        <div className="grid grid-cols-2 gap-2.5">
          {[
            { id: 'aprobaciones' as const, label: 'Aprobaciones', badge: totalApprovalsBadge },
            { id: 'pagos' as const, label: 'Pagos', badge: pendingReportsCount },
            { id: 'metodos_pago' as const, label: 'Métodos de pago' },
            { id: 'ofertas' as const, label: 'Ofertas' },
            { id: 'reportes' as const, label: 'Reportes' },
            { id: 'equipo' as const, label: 'Equipo' },
            { id: 'configuracion' as const, label: 'Configuración' },
            { id: 'clientes' as const, label: 'Clientes 360°' },
            { id: 'creditos' as const, label: 'Créditos y BCV' },
          ].map((m) => (
            <Button
              key={m.id}
              variant={m.id === 'metodos_pago' ? 'secondary' : 'secondary'}
              size="sm"
              className={
                m.id === 'metodos_pago' || m.id === 'ofertas'
                  ? 'min-h-[48px] border-orange-500/35 bg-orange-500/10 text-orange-200'
                  : 'min-h-[48px]'
              }
              onClick={() => {
                if (m.id === 'metodos_pago') {
                  setPagosInitialTab('cuentas');
                  setActiveMod('pagos');
                } else if (m.id === 'pagos') {
                  setPagosInitialTab('revisar');
                  setPagosReviewFilter('todos');
                  setActiveMod('pagos');
                } else {
                  setActiveMod(m.id);
                }
                setMoreOpen(false);
              }}
            >
              {m.id === 'metodos_pago' && <Building2 className="h-4 w-4 text-orange-400" />}
              {m.id === 'ofertas' && <Tag className="h-4 w-4 text-orange-400" />}
              <span>
                {m.label} {m.badge ? `(${m.badge})` : ''}
              </span>
            </Button>
          ))}
        </div>
      </BottomSheet>

      {/* Mobile Quick Action Sheet (➕): Venta de contado · Venta a crédito · Abono · Gasto */}
      <BottomSheet open={quickOpen} onClose={() => setQuickOpen(false)} title="Acción rápida">
        <div className="grid gap-2.5">
          <Button
            variant="primary"
            className="min-h-[52px] rounded-[16px]"
            onClick={() => {
              setQuickOpen(false);
              setQuickSaleOpen(true);
            }}
          >
            <Banknote className="h-4 w-4" />
            <span>Venta de contado</span>
          </Button>
          <Button
            variant="secondary"
            className="min-h-[52px] rounded-[16px]"
            onClick={() => {
              setQuickOpen(false);
              setActiveMod('creditos');
            }}
          >
            <CreditCard className="h-4 w-4 text-[#f97316]" />
            <span>Venta a crédito</span>
          </Button>
          <Button
            variant="secondary"
            className="min-h-[52px] rounded-[16px]"
            onClick={() => {
              setQuickOpen(false);
              setPagosInitialTab('revisar');
              setPagosReviewFilter('todos');
              setActiveMod('pagos');
            }}
          >
            <DollarSign className="h-4 w-4 text-emerald-400" />
            <span>Abono / Aprobar pago</span>
          </Button>
          <Button
            variant="secondary"
            className="min-h-[52px] rounded-[16px]"
            onClick={() => {
              setQuickOpen(false);
              setFinanzasTab('gastos');
              setOpenExpenseNonce((n) => n + 1);
              setActiveMod('caja');
            }}
          >
            <TrendingDown className="h-4 w-4 text-rose-400" />
            <span>Gasto</span>
          </Button>
        </div>
      </BottomSheet>

      {/* Quick Cash Sale Modal (direct to /sales/cash -> alba_finance_ledger) */}
      <Modal open={quickSaleOpen} onClose={() => setQuickSaleOpen(false)} title="Registrar venta de contado">
        <form onSubmit={handleQuickCashSale} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[#94a3b8]">Cliente *</label>
            <select
              value={quickSaleClientUid}
              onChange={(e) => setQuickSaleClientUid(e.target.value)}
              className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
            >
              <option value="">Selecciona un cliente...</option>
              {clientsList.map((c) => (
                <option key={c.uid} value={c.uid}>
                  {c.fullName} · {c.idNumber}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'mensualidad', label: 'Mensualidad', price: '$18' },
                { id: 'semana', label: 'Semana', price: '$5' },
                { id: 'sesion', label: 'Sesión', price: '$1.50' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setQuickSaleModality(opt.id)}
                className={`min-h-[54px] rounded-[14px] border px-2 py-2 text-center text-xs transition ${
                  quickSaleModality === opt.id
                    ? 'border-[#f97316] bg-orange-500/15 text-white'
                    : 'border-[#1e293b] bg-[#090b10] text-slate-300'
                }`}
              >
                <span className="block font-extrabold">{opt.label}</span>
                <span className="block text-[#f97316] tabular-nums">{opt.price}</span>
              </button>
            ))}
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[#94a3b8]">Método de cobro *</label>
            <select
              value={quickSaleMethod}
              onChange={(e) => setQuickSaleMethod(e.target.value)}
              className="min-h-[48px] w-full rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
            >
              <option value="Efectivo USD">Efectivo USD</option>
              <option value="Efectivo Bs">Efectivo Bs</option>
              <option value="Pago móvil">Pago móvil</option>
              <option value="Transferencia">Transferencia</option>
              <option value="Binance Pay">Binance Pay</option>
            </select>
          </div>
          <Button type="submit" variant="primary" loading={quickSaleSaving} className="min-h-[52px] w-full rounded-[16px]">
            Cobrar {formatUsdCents(SERVICE_CASH_PRICES_CENTS[quickSaleModality])} y sumar a caja
          </Button>
        </form>
      </Modal>

      <CoachMark open={coachOpen} steps={OWNER_COACH_STEPS} onFinish={finishCoach} />

      {/* Mobile 5-tab BottomNav: Resumen · Cartera · ➕ · Finanzas · Más */}
      <BottomNav
        items={[
          { id: 'resumen' as const, label: 'Resumen', icon: LayoutDashboard },
          { id: 'cobranza' as const, label: 'Cartera', icon: CreditCard, dot: dueTodayInstCount > 0 },
          { id: 'quick' as const, label: 'Nuevo', icon: Plus, elevated: true },
          { id: 'caja' as const, label: 'Finanzas', icon: Wallet },
          { id: 'mas' as const, label: 'Más', icon: MoreHorizontal, dot: totalApprovalsBadge + pendingReportsCount > 0 },
        ]}
        active={
          activeMod === 'resumen'
            ? 'resumen'
            : activeMod === 'cobranza' || activeMod === 'creditos'
              ? 'cobranza'
              : activeMod === 'caja'
                ? 'caja'
                : 'mas'
        }
        onChange={(id) => {
          if (id === 'quick') setQuickOpen(true);
          else if (id === 'mas') setMoreOpen(true);
          else setActiveMod(id);
        }}
      />
    </div>
  );
};
