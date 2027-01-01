import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Bot,
  Briefcase,
  Building2,
  CheckCircle2,
  CreditCard,
  DollarSign,
  FileCheck2,
  LayoutDashboard,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useAuth } from '../context/AuthContext';
import { db } from '../firebase';
import {
  BASE_EXPENSE_CATEGORIES,
  BASE_INCOME_CATEGORIES,
  DEFAULT_CREDIT_CONFIG,
  DEFAULT_DISTRIBUTION_CONFIG,
  type AuditLog,
  type ExtensionRequest,
  type FiadoAccount,
  type FiadoPayment,
  type FinanceDistributionConfig,
  type FinanceLedgerEntry,
  type GymCreditConfig,
  type UserProfile,
} from '../types';
import { addFinanceLedgerEntry, markLedgerEntryPaid, saveDistributionConfig } from '../services/firestoreService';
import { evaluateDelinquency, formatMoney, formatShortDate, roundMoney, todayIsoDate } from '../utils/financeEngine';
import type { CreditContract, CreditInstallment, PaymentReport } from '../../shared/albaCredit/types';
import { Badge, Button, Card, ChartCard, DateRange, Input, MoneyInput, Skeleton, StatCard, Tabs } from '../components/ui/Primitives';
import { BottomNav, BottomSheet, CoachMark, Drawer, Sidebar, type SidebarGroup } from '../components/ui/Overlays';
import { useToast } from '../components/ui/ToastProvider';
import { AlbaCreditAdminPanel } from '../components/admin/AlbaCreditAdminPanel';
import { Client360AndRequestsSection } from '../components/admin/Client360AndRequestsSection';
import { FinancialAssistantCard } from '../components/admin/FinancialAssistantCard';
import { OwnerApprovalsModule } from '../components/admin/OwnerApprovalsModule';
import { OwnerReconciliationModule } from '../components/admin/OwnerReconciliationModule';
import { OwnerCollectionsModule } from '../components/admin/OwnerCollectionsModule';
import { OwnerReportsModule } from '../components/admin/OwnerReportsModule';
import { OwnerConfigModule, OwnerTeamModule } from '../components/admin/OwnerConfigAndTeamModule';

type AdminModuleId =
  | 'resumen'
  | 'creditos'
  | 'clientes'
  | 'aprobaciones'
  | 'pagos'
  | 'metodos_pago'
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

  // Live Firestore collections
  const [accounts, setAccounts] = useState<FiadoAccount[]>([]);
  const [payments, setPayments] = useState<FiadoPayment[]>([]);
  const [extensions, setExtensions] = useState<ExtensionRequest[]>([]);
  const [ledger, setLedger] = useState<FinanceLedgerEntry[]>([]);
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
  const [pendingCreditReqCount, setPendingCreditReqCount] = useState(0);
  const [bonusBudget, setBonusBudget] = useState<{
    monthlyBudgetCents: number;
    usedThisMonthCents: number;
    remainingBudgetCents: number;
  } | null>(null);

  // Caja & Finanzas form state
  const [cajaTab, setCajaTab] = useState<'caja' | 'movimientos' | 'gastos' | 'proyeccion'>('caja');
  const [entryKind, setEntryKind] = useState<'ingreso' | 'gasto'>('ingreso');
  const [entryCategory, setEntryCategory] = useState(BASE_INCOME_CATEGORIES[0]);
  const [entryAmount, setEntryAmount] = useState('');
  const [entryStatus, setEntryStatus] = useState<'pagado' | 'pendiente'>('pagado');
  const [entryDesc, setEntryDesc] = useState('');
  const [entryDate, setEntryDate] = useState(todayIsoDate());
  const [savingEntry, setSavingEntry] = useState(false);

  const uid = firebaseUser?.uid || null;

  useEffect(() => {
    if (loading || !uid || effectiveRole !== 'owner') return;
    const key = `alba_tutorial_seen_owner_${uid}`;
    if (!localStorage.getItem(key)) setCoachOpen(true);
    import('../services/albaCreditClient')
      .then(({ albaCreditApi }) => albaCreditApi.getBonusBudgetStatus())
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
        const list = s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FinanceLedgerEntry, 'id'>) }));
        list.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
        setLedger(list);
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
    unsubs.push(onSnapshot(collection(db, 'bcv_rates'), (s) => setHasBcvRate(!s.empty), () => {}));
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

  const metrics = useMemo(() => {
    const wDate = new Date();
    wDate.setDate(wDate.getDate() - 7);
    const weekStart = wDate.toISOString().slice(0, 10);

    const inPeriod = (d: string) => {
      if (period === 'hoy') return d === today;
      if (period === '7d') return d >= weekStart;
      if (period === 'mes') return d.startsWith(currentMonth);
      if (period === 'anio') return d.startsWith(currentYear);
      return d >= customFrom && d <= customTo;
    };

    const totalCollected = ledger.filter((e) => e.kind === 'ingreso' && e.status === 'pagado').reduce((s, e) => s + Number(e.amount || 0), 0);
    const totalExpenses = ledger.filter((e) => e.kind === 'gasto' && e.status === 'pagado').reduce((s, e) => s + Number(e.amount || 0), 0);
    const periodIncome = ledger.filter((e) => e.kind === 'ingreso' && e.status === 'pagado' && inPeriod(e.date)).reduce((s, e) => s + Number(e.amount || 0), 0);
    const periodExpenses = ledger.filter((e) => e.kind === 'gasto' && e.status === 'pagado' && inPeriod(e.date)).reduce((s, e) => s + Number(e.amount || 0), 0);

    const realAvailableCash = roundMoney(totalCollected - totalExpenses);
    const legacyReceivable = roundMoney(accounts.reduce((s, a) => s + Number(a.currentDebt || 0), 0));
    const albaCreditReceivable = roundMoney(contracts.reduce((s, c) => s + Number(c.remainingUsdCents || 0), 0) / 100);
    const totalReceivable = roundMoney(legacyReceivable + albaCreditReceivable);

    const overdueLegacy = accounts.reduce((s, a) => s + (evaluateDelinquency(a, creditConfig).overdueDays > 0 ? a.currentDebt : 0), 0);
    const overdueInstallments =
      installments.filter((i) => i.status !== 'pagada' && i.dueDate < today).reduce((s, i) => s + i.remainingUsdCents, 0) / 100;
    const overdueTotal = roundMoney(overdueLegacy + overdueInstallments);

    const recoveredPeriod = roundMoney(
      payments.filter((p) => inPeriod(p.createdAt.slice(0, 10))).reduce((s, p) => s + Number(p.amount || 0), 0)
    );

    const globalCap = roundMoney((creditConfig.avgMonthlyIncome * creditConfig.globalCreditPercent) / 100);
    const globalUsagePct = globalCap > 0 ? Math.min(100, Math.round((totalReceivable / globalCap) * 100)) : 0;

    return {
      realAvailableCash,
      periodIncome: roundMoney(periodIncome),
      periodExpenses: roundMoney(periodExpenses),
      totalReceivable,
      legacyReceivable,
      albaCreditReceivable,
      overdueTotal,
      recoveredPeriod,
      globalCap,
      globalUsagePct,
    };
  }, [ledger, accounts, contracts, installments, payments, creditConfig, period, today, currentMonth, currentYear, customFrom, customTo]);

  const monthlyBars = useMemo(() => {
    const map: Record<string, { month: string; ingresos: number; gastos: number }> = {};
    ledger
      .filter((e) => e.status === 'pagado')
      .forEach((e) => {
        const m = e.date.slice(0, 7);
        if (!map[m]) map[m] = { month: m, ingresos: 0, gastos: 0 };
        if (e.kind === 'ingreso') map[m].ingresos = roundMoney(map[m].ingresos + e.amount);
        else map[m].gastos = roundMoney(map[m].gastos + e.amount);
      });
    return Object.values(map).sort((a, b) => a.month.localeCompare(b.month));
  }, [ledger]);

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
      items: [{ id: 'resumen', label: '1 Resumen', icon: LayoutDashboard }],
    },
    {
      label: 'Cartera',
      items: [
        { id: 'creditos', label: '2 Créditos', icon: CreditCard },
        { id: 'clientes', label: '3 Clientes', icon: Users },
        { id: 'aprobaciones', label: '4 Aprobaciones', icon: FileCheck2, badge: totalApprovalsBadge },
      ],
    },
    {
      label: 'Dinero',
      items: [
        { id: 'pagos', label: '5 Pagos y conciliación', icon: ShieldCheck, badge: pendingReportsCount },
        { id: 'metodos_pago', label: 'Métodos de pago', icon: Building2 },
        { id: 'cobranza', label: '6 Cobranza', icon: Bell, badge: dueTodayInstCount },
        { id: 'caja', label: '7 Caja y finanzas', icon: Wallet },
      ],
    },
    {
      label: 'Análisis',
      items: [{ id: 'reportes', label: '8 Reportes', icon: BarChart3 }],
    },
    {
      label: 'Sistema',
      items: [
        { id: 'equipo', label: '9 Equipo y auditoría', icon: Briefcase },
        { id: 'configuracion', label: '10 Configuración', icon: Settings },
      ],
    },
  ];

  const handleSaveLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(entryAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.warning('Ingresa un monto válido');
      return;
    }
    setSavingEntry(true);
    try {
      await addFinanceLedgerEntry({
        kind: entryKind,
        category: entryCategory,
        amount: amt,
        status: entryKind === 'ingreso' ? 'pagado' : entryStatus,
        description: entryDesc.trim() || entryCategory,
        date: entryDate,
        createdBy: firebaseUser.uid,
      });
      setEntryAmount('');
      setEntryDesc('');
      toast.success(`${entryKind === 'ingreso' ? 'Ingreso' : 'Gasto'} registrado en caja`);
    } catch (err) {
      toast.error('Error guardando movimiento', err instanceof Error ? err.message : '');
    } finally {
      setSavingEntry(false);
    }
  };

  const handleSaveDist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (distConfig.personalPercent + distConfig.gymPercent + distConfig.reservePercent !== 100) {
      toast.warning('La distribución debe sumar exactamente 100%');
      return;
    }
    try {
      await saveDistributionConfig({ ...distConfig, updatedAt: new Date().toISOString() });
      toast.success('Porcentajes de distribución guardados');
    } catch {
      toast.error('No se pudo guardar distribución');
    }
  };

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

        {/* MODULE 1: RESUMEN */}
        {activeMod === 'resumen' && (
          <div className="animate-alba-tab space-y-5">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Dinero real en caja"
                value={formatMoney(metrics.realAvailableCash)}
                sublabel="Solo cobrado efectivo"
                tone="emerald"
                onClick={() => setActiveMod('caja')}
              />
              <StatCard
                label="Te deben (Por cobrar)"
                value={formatMoney(metrics.totalReceivable)}
                sublabel={`Alba Credit + Fiado anterior`}
                tone="orange"
                onClick={() => setActiveMod('creditos')}
              />
              <StatCard
                label="Vencido"
                value={formatMoney(metrics.overdueTotal)}
                sublabel="Requiere seguimiento"
                tone={metrics.overdueTotal > 0 ? 'rose' : 'default'}
                onClick={() => setActiveMod('cobranza')}
              />
              <StatCard
                label="Recuperado"
                value={formatMoney(metrics.recoveredPeriod)}
                sublabel={`Período: ${period.toUpperCase()}`}
                onClick={() => setActiveMod('pagos')}
              />
            </div>

            {/* Bonos del mes: usado / presupuesto */}
            <Card className="flex flex-wrap items-center justify-between gap-4 border-emerald-500/25 bg-emerald-500/5">
              <div className="space-y-1">
                <p className="text-xs font-bold text-emerald-300">🎁 Bonos del mes: usado / presupuesto</p>
                <p className="text-lg font-extrabold text-white tabular-nums">
                  {formatMoney((bonusBudget?.usedThisMonthCents ?? 0) / 100)} /{' '}
                  {formatMoney((bonusBudget?.monthlyBudgetCents ?? Math.round((creditConfig.avgMonthlyIncome || 180) * 10)) / 100)}
                </p>
                <p className="text-[11px] text-[#94a3b8] tabular-nums">
                  Disponible este mes: {formatMoney((bonusBudget?.remainingBudgetCents ?? 0) / 100)} · Tope 10% del ingreso real del mes anterior
                </p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setActiveMod('configuracion')}>
                Configurar bonos
              </Button>
            </Card>

            {/* Requiere tu atención + Primeros pasos */}
            <div className="grid gap-5 lg:grid-cols-2">
              <Card className="space-y-3">
                <h2 className="flex items-center gap-2 text-sm font-extrabold text-white">
                  <AlertTriangle className="h-4 w-4 text-orange-400" />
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
                    <div key={row.label} className="flex items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5">
                      <span className={row.active ? 'font-bold text-amber-200' : 'text-[#94a3b8]'}>{row.label}</span>
                      <Button size="sm" variant={row.active ? 'primary' : 'ghost'} onClick={row.onOpen}>
                        Revisar
                      </Button>
                    </div>
                  ))}
                </div>
              </Card>

              <Card className="space-y-3">
                <h2 className="text-sm font-extrabold text-white">Primeros pasos de Alba Finance</h2>
                <div className="space-y-2 text-xs">
                  {[
                    { label: 'Servicios y precios configurados', done: true, mod: 'configuracion' as const },
                    { label: 'Cuenta bancaria receptora activa', done: hasBankAccount, mod: 'metodos_pago' as const },
                    { label: 'Tasa oficial BCV registrada', done: hasBcvRate, mod: 'creditos' as const },
                    { label: 'Equipo y roles revisados', done: users.length > 0, mod: 'equipo' as const },
                  ].map((step) => (
                    <button
                      key={step.label}
                      type="button"
                      onClick={() => setActiveMod(step.mod)}
                      className="flex w-full items-center justify-between rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 text-left hover:border-[#334155]"
                    >
                      <span className="flex items-center gap-2 text-slate-200">
                        <CheckCircle2 className={`h-4 w-4 ${step.done ? 'text-emerald-400' : 'text-slate-600'}`} />
                        <span>{step.label}</span>
                      </span>
                      <Badge tone={step.done ? 'success' : 'warning'}>{step.done ? 'Listo' : 'Pendiente'}</Badge>
                    </button>
                  ))}
                </div>
              </Card>
            </div>

            {/* Income vs Expenses + Global Cap & Distribution */}
            <div className="grid gap-5 lg:grid-cols-2">
              <ChartCard
                questionTitle="¿Cuánto cobraste vs. cuánto gastaste?"
                keyFigure={formatMoney(roundMoney(metrics.periodIncome - metrics.periodExpenses))}
                isEmpty={monthlyBars.length === 0}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={monthlyBars}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="month" stroke="#94a3b8" fontSize={11} />
                    <YAxis stroke="#94a3b8" fontSize={11} />
                    <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: 12 }} />
                    <Bar dataKey="ingresos" fill="#10b981" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="gastos" fill="#f43f5e" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              <Card className="space-y-4">
                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-white">Protección global ({creditConfig.globalCreditPercent}%)</span>
                    <span className="font-extrabold text-orange-300 tabular-nums">
                      {formatMoney(metrics.totalReceivable)} / {formatMoney(metrics.globalCap)}
                    </span>
                  </div>
                  <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full ${metrics.globalUsagePct >= 85 ? 'bg-rose-500' : 'bg-[#f97316]'}`}
                      style={{ width: `${metrics.globalUsagePct}%` }}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                  {[
                    { label: 'Personal', pct: distConfig.personalPercent, val: (Math.max(0, metrics.realAvailableCash) * distConfig.personalPercent) / 100 },
                    { label: 'Gimnasio', pct: distConfig.gymPercent, val: (Math.max(0, metrics.realAvailableCash) * distConfig.gymPercent) / 100 },
                    { label: 'Reserva', pct: distConfig.reservePercent, val: (Math.max(0, metrics.realAvailableCash) * distConfig.reservePercent) / 100 },
                  ].map((d) => (
                    <div key={d.label} className="rounded-xl border border-[#1e293b] bg-[#090b10] p-3">
                      <p className="text-[#94a3b8]">{d.label} ({d.pct}%)</p>
                      <p className="mt-1 text-base font-extrabold text-white">{formatMoney(d.val)}</p>
                    </div>
                  ))}
                </div>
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

        {/* MODULE 6: COBRANZA */}
        {activeMod === 'cobranza' && (
          <div className="animate-alba-tab">
            <OwnerCollectionsModule accounts={accounts} config={creditConfig} />
          </div>
        )}

        {/* MODULE 7: CAJA Y FINANZAS */}
        {activeMod === 'caja' && (
          <div className="animate-alba-tab space-y-5">
            <Tabs
              items={[
                { id: 'caja', label: 'Caja y distribución' },
                { id: 'movimientos', label: 'Movimientos', badge: ledger.length },
                { id: 'gastos', label: 'Gastos pendientes' },
                { id: 'proyeccion', label: 'Proyección 30/60/90' },
              ]}
              active={cajaTab}
              onChange={setCajaTab}
            />

            {cajaTab === 'caja' && (
              <div className="grid gap-5 lg:grid-cols-12">
                <Card className="lg:col-span-7">
                  <form onSubmit={handleSaveLedger} className="space-y-4">
                    <h3 className="text-sm font-extrabold text-white">Registrar ingreso real o gasto</h3>
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={entryKind === 'ingreso' ? 'primary' : 'secondary'}
                        onClick={() => { setEntryKind('ingreso'); setEntryCategory(BASE_INCOME_CATEGORIES[0]); }}
                      >
                        <TrendingUp className="h-4 w-4" />
                        <span>Ingreso cobrado</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={entryKind === 'gasto' ? 'danger' : 'secondary'}
                        onClick={() => { setEntryKind('gasto'); setEntryCategory(BASE_EXPENSE_CATEGORIES[0]); }}
                      >
                        <TrendingDown className="h-4 w-4" />
                        <span>Gasto</span>
                      </Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <select
                        value={entryCategory}
                        onChange={(e) => setEntryCategory(e.target.value)}
                        className="min-h-[48px] rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
                      >
                        {(entryKind === 'ingreso' ? BASE_INCOME_CATEGORIES : BASE_EXPENSE_CATEGORIES).map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                      <MoneyInput label="" value={entryAmount} onChange={setEntryAmount} placeholder="Monto USD" />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Input type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
                      {entryKind === 'gasto' && (
                        <select
                          value={entryStatus}
                          onChange={(e) => setEntryStatus(e.target.value as 'pagado' | 'pendiente')}
                          className="min-h-[48px] rounded-[14px] border border-[#334155] bg-[#090b10] px-3 text-sm text-white"
                        >
                          <option value="pagado">Pagado hoy</option>
                          <option value="pendiente">Pendiente / Recurrente</option>
                        </select>
                      )}
                    </div>
                    <Input placeholder="Descripción..." value={entryDesc} onChange={(e) => setEntryDesc(e.target.value)} />
                    <Button type="submit" variant="primary" loading={savingEntry} className="w-full">
                      Guardar movimiento
                    </Button>
                  </form>
                </Card>

                <Card className="lg:col-span-5">
                  <form onSubmit={handleSaveDist} className="space-y-3">
                    <h3 className="text-sm font-extrabold text-white">Distribución automática (100%)</h3>
                    <Input label="Personal (%)" type="number" value={String(distConfig.personalPercent)} onChange={(e) => setDistConfig({ ...distConfig, personalPercent: Number(e.target.value) })} />
                    <Input label="Gimnasio (%)" type="number" value={String(distConfig.gymPercent)} onChange={(e) => setDistConfig({ ...distConfig, gymPercent: Number(e.target.value) })} />
                    <Input label="Reserva emergencias (%)" type="number" value={String(distConfig.reservePercent)} onChange={(e) => setDistConfig({ ...distConfig, reservePercent: Number(e.target.value) })} />
                    <Button type="submit" variant="secondary" className="w-full">Guardar porcentajes</Button>
                  </form>
                </Card>

                <Card className="lg:col-span-12 space-y-3">
                  <h3 className="text-sm font-extrabold text-white">Cierres de turno del equipo ({shiftClosings.length})</h3>
                  {shiftClosings.length === 0 ? (
                    <p className="text-xs text-[#94a3b8]">Sin cierres de turno registrados.</p>
                  ) : (
                    <div className="space-y-2 text-xs">
                      {shiftClosings.slice(0, 10).map((sc) => (
                        <div key={sc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 tabular-nums">
                          <span><strong className="text-white">{formatShortDate(sc.date)}</strong> · {sc.actorEmail}</span>
                          <span>Recibido <strong className="text-emerald-400">{formatMoney(sc.receivedUsd)}</strong> · Dif. <strong className={sc.differenceUsd === 0 ? 'text-emerald-400' : 'text-amber-300'}>{formatMoney(sc.differenceUsd)}</strong></span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>
            )}

            {(cajaTab === 'movimientos' || cajaTab === 'gastos') && (
              <Card className="space-y-2.5">
                {(cajaTab === 'gastos' ? ledger.filter((e) => e.kind === 'gasto' && e.status === 'pendiente') : ledger).slice(0, 40).map((e) => (
                  <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1e293b] bg-[#090b10] px-3.5 py-2.5 text-xs">
                    <div>
                      <p className="font-bold text-white">{e.category} · {e.description}</p>
                      <p className="text-[#94a3b8]">{formatShortDate(e.date)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {e.status === 'pendiente' && (
                        <Button size="sm" variant="secondary" onClick={() => markLedgerEntryPaid(e.id)}>
                          Marcar pagado
                        </Button>
                      )}
                      <strong className={`tabular-nums ${e.kind === 'ingreso' ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {e.kind === 'ingreso' ? '+' : '-'}{formatMoney(e.amount)}
                      </strong>
                    </div>
                  </div>
                ))}
              </Card>
            )}

            {cajaTab === 'proyeccion' && (
              <OwnerReportsModule accounts={accounts} payments={payments} ledger={ledger} installments={installments} config={creditConfig} />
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
      <BottomSheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Todos los módulos">
        <div className="grid grid-cols-2 gap-2.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setPagosInitialTab('cuentas');
              setActiveMod('pagos');
              setMoreOpen(false);
            }}
            className="border-orange-500/35 bg-orange-500/10 text-orange-200"
          >
            <Building2 className="h-4 w-4 text-orange-400" />
            <span>Métodos de pago</span>
          </Button>
          {[
            { id: 'aprobaciones' as const, label: 'Aprobaciones', badge: totalApprovalsBadge },
            { id: 'pagos' as const, label: 'Pagos y CSV', badge: pendingReportsCount },
            { id: 'cobranza' as const, label: 'Cobranza' },
            { id: 'clientes' as const, label: 'Clientes 360°' },
            { id: 'reportes' as const, label: 'Reportes PDF/CSV' },
            { id: 'equipo' as const, label: 'Equipo y Auditoría' },
            { id: 'configuracion' as const, label: 'Configuración' },
          ].map((m) => (
            <Button
              key={m.id}
              variant="secondary"
              size="sm"
              onClick={() => {
                if (m.id === 'pagos') setPagosInitialTab('revisar');
                setActiveMod(m.id);
                setMoreOpen(false);
              }}
            >
              {m.label} {m.badge ? `(${m.badge})` : ''}
            </Button>
          ))}
        </div>
      </BottomSheet>

      {/* Mobile Quick Action Sheet (+) */}
      <BottomSheet open={quickOpen} onClose={() => setQuickOpen(false)} title="Acción rápida">
        <div className="grid gap-2.5">
          <Button variant="primary" onClick={() => { setQuickOpen(false); setActiveMod('caja'); }}>
            <DollarSign className="h-4 w-4" />
            <span>Registrar ingreso o gasto</span>
          </Button>
          <Button variant="secondary" onClick={() => { setQuickOpen(false); setActiveMod('creditos'); }}>
            <CreditCard className="h-4 w-4" />
            <span>Nuevo contrato Alba Credit</span>
          </Button>
          <Button variant="secondary" onClick={() => { setQuickOpen(false); setActiveMod('pagos'); }}>
            <ShieldCheck className="h-4 w-4" />
            <span>Verificar comprobante bancario</span>
          </Button>
        </div>
      </BottomSheet>

      <CoachMark open={coachOpen} steps={OWNER_COACH_STEPS} onFinish={finishCoach} />

      {/* Mobile 5-tab BottomNav */}
      <BottomNav
        items={[
          { id: 'resumen' as const, label: 'Resumen', icon: LayoutDashboard },
          { id: 'creditos' as const, label: 'Cartera', icon: CreditCard },
          { id: 'quick' as const, label: 'Nuevo', icon: Plus, elevated: true },
          { id: 'caja' as const, label: 'Caja', icon: Wallet },
          { id: 'mas' as const, label: 'Más', icon: MoreHorizontal, dot: totalApprovalsBadge + pendingReportsCount > 0 },
        ]}
        active={
          activeMod === 'resumen'
            ? 'resumen'
            : activeMod === 'creditos' || activeMod === 'clientes' || activeMod === 'aprobaciones'
              ? 'creditos'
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
