import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Calendar,
  CheckCircle2,
  CreditCard,
  DollarSign,
  FileCheck2,
  MessageCircle,
  PieChart,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart as RechartsPieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  BASE_EXPENSE_CATEGORIES,
  BASE_INCOME_CATEGORIES,
  DEFAULT_CREDIT_CONFIG,
  DEFAULT_DISTRIBUTION_CONFIG,
  type AuditLog,
  type CollectionReminder,
  type CreditStatus,
  type ExtensionRequest,
  type FiadoAccount,
  type FiadoPayment,
  type FinanceDistributionConfig,
  type FinanceLedgerEntry,
  type GymCreditConfig,
  type ReliabilityLevel,
  type ReputationTier,
  type UserProfile,
} from '../types';
import {
  addFinanceLedgerEntry,
  applyLateFeeAtomic,
  forgiveDebtAtomic,
  logCollectionReminder,
  markLedgerEntryPaid,
  reviewExtensionRequest,
  saveCreditConfig,
  saveDistributionConfig,
  updateAccountAdminControls,
  updateUserRole,
} from '../services/firestoreService';
import {
  buildWhatsAppReminderUrl,
  evaluateDelinquency,
  formatMoney,
  formatShortDate,
  getLevelLabel,
  getModalityLabel,
  roundMoney,
  todayIsoDate,
} from '../utils/financeEngine';
import { AlbaCreditAdminPanel } from '../components/admin/AlbaCreditAdminPanel';
import { FinancialAssistantCard } from '../components/admin/FinancialAssistantCard';
import type { CreditInstallment } from '../../shared/albaCredit/types';

type AdminTab = 'resumen' | 'cash' | 'credit' | 'cuotas_bcv' | 'collections' | 'reports' | 'team';

const PIE_COLORS = ['#f97316', '#10b981', '#38bdf8', '#eab308', '#a855f7', '#ec4899', '#64748b'];

export const AdminFinancePage: React.FC = () => {
  const { firebaseUser, loading, effectiveRole } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTab>('resumen');

  const [accounts, setAccounts] = useState<FiadoAccount[]>([]);
  const [payments, setPayments] = useState<FiadoPayment[]>([]);
  const [extensions, setExtensions] = useState<ExtensionRequest[]>([]);
  const [reminders, setReminders] = useState<CollectionReminder[]>([]);
  const [ledger, setLedger] = useState<FinanceLedgerEntry[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [creditInstallments, setCreditInstallments] = useState<CreditInstallment[]>([]);
  const [shiftClosings, setShiftClosings] = useState<
    {
      id: string;
      actorEmail: string;
      date: string;
      cashUsd: number;
      transferUsd: number;
      pagoMovilUsd: number;
      otherUsd: number;
      expectedUsd: number;
      receivedUsd: number;
      differenceUsd: number;
      notes?: string;
      createdAt: string;
    }[]
  >([]);
  const [periodFilter, setPeriodFilter] = useState<'hoy' | 'semana' | 'mes' | 'anio' | 'todo'>('mes');

  const [creditConfig, setCreditConfig] = useState<GymCreditConfig>(DEFAULT_CREDIT_CONFIG);
  const [distConfig, setDistConfig] = useState<FinanceDistributionConfig>(DEFAULT_DISTRIBUTION_CONFIG);

  // Ledger form state
  const [entryKind, setEntryKind] = useState<'ingreso' | 'gasto'>('ingreso');
  const [entryCategory, setEntryCategory] = useState(BASE_INCOME_CATEGORIES[0]);
  const [entryAmount, setEntryAmount] = useState('');
  const [entryStatus, setEntryStatus] = useState<'pagado' | 'pendiente'>('pagado');
  const [entryDesc, setEntryDesc] = useState('');
  const [entryDate, setEntryDate] = useState(todayIsoDate());
  const [newCategoryName, setNewCategoryName] = useState('');

  // Account edit / forgiveness modals
  const [editingAccount, setEditingAccount] = useState<FiadoAccount | null>(null);
  const [editLimit, setEditLimit] = useState(0);
  const [editLevel, setEditLevel] = useState<ReliabilityLevel>('nuevo');
  const [editTier, setEditTier] = useState<ReputationTier>('bronce');
  const [editStatus, setEditStatus] = useState<CreditStatus>('activa');

  const [forgiveAccount, setForgiveAccount] = useState<FiadoAccount | null>(null);
  const [forgiveAmount, setForgiveAmount] = useState('');
  const [forgiveReason, setForgiveReason] = useState('');

  const [busy, setBusy] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!firebaseUser || effectiveRole !== 'owner') return;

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
        collection(db, 'fiado_payments'),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FiadoPayment, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setPayments(list);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'extension_requests'),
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
        collection(db, 'collection_reminders'),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CollectionReminder, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setReminders(list);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'alba_finance_ledger'),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FinanceLedgerEntry, 'id'>) }));
          list.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
          setLedger(list);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'alba_finance_ledger');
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
          const list = snap.docs.map((d) => d.data() as UserProfile);
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setUsers(list);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'audit_logs'),
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setAuditLogs(list);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'credit_installments'),
        (snap) => {
          setCreditInstallments(snap.docs.map((d) => d.data() as CreditInstallment));
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'shift_closings'),
        (snap) => {
          const list = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as {
              actorEmail: string;
              date: string;
              cashUsd: number;
              transferUsd: number;
              pagoMovilUsd: number;
              otherUsd: number;
              expectedUsd: number;
              receivedUsd: number;
              differenceUsd: number;
              notes?: string;
              createdAt: string;
            }),
          }));
          list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setShiftClosings(list);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'gym_credit_config', 'default'),
        (snap) => {
          if (snap.exists()) setCreditConfig({ ...DEFAULT_CREDIT_CONFIG, ...(snap.data() as GymCreditConfig) });
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'alba_finance_settings', 'distribution'),
        (snap) => {
          if (snap.exists()) {
            setDistConfig({ ...DEFAULT_DISTRIBUTION_CONFIG, ...(snap.data() as FinanceDistributionConfig) });
          }
        },
        () => {}
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [firebaseUser, effectiveRole]);

  const todayStr = todayIsoDate();
  const currentMonthPrefix = todayStr.slice(0, 7);
  const currentYearPrefix = todayStr.slice(0, 4);

  const metrics = useMemo(() => {
    const weekStartDate = new Date();
    weekStartDate.setDate(weekStartDate.getDate() - 7);
    const weekStartStr = weekStartDate.toISOString().slice(0, 10);

    const matchesPeriod = (dateStr: string) => {
      if (periodFilter === 'todo') return true;
      if (periodFilter === 'hoy') return dateStr === todayStr;
      if (periodFilter === 'semana') return dateStr >= weekStartStr;
      if (periodFilter === 'mes') return dateStr.startsWith(currentMonthPrefix);
      if (periodFilter === 'anio') return dateStr.startsWith(currentYearPrefix);
      return true;
    };

    const totalCollectedIncome = ledger
      .filter((e) => e.kind === 'ingreso' && e.status === 'pagado')
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const totalPaidExpenses = ledger
      .filter((e) => e.kind === 'gasto' && e.status === 'pagado')
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const pendingExpenses = ledger
      .filter((e) => e.kind === 'gasto' && e.status === 'pendiente')
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const periodIncome = ledger
      .filter((e) => e.kind === 'ingreso' && e.status === 'pagado' && matchesPeriod(e.date))
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const periodExpenses = ledger
      .filter((e) => e.kind === 'gasto' && e.status === 'pagado' && matchesPeriod(e.date))
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const monthIncome = ledger
      .filter((e) => e.kind === 'ingreso' && e.status === 'pagado' && e.date.startsWith(currentMonthPrefix))
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const monthExpenses = ledger
      .filter((e) => e.kind === 'gasto' && e.status === 'pagado' && e.date.startsWith(currentMonthPrefix))
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const realAvailableCash = roundMoney(totalCollectedIncome - totalPaidExpenses);
    const operatingProfit = roundMoney(periodIncome - periodExpenses);

    const totalReceivable = roundMoney(
      accounts.reduce((s, a) => s + Number(a.currentDebt || 0), 0)
    );
    const overdueReceivable = roundMoney(
      accounts.reduce((s, a) => {
        const d = evaluateDelinquency(a, creditConfig);
        return s + (d.overdueDays > 0 ? Number(a.currentDebt || 0) : 0);
      }, 0)
    );
    const clientsWithDebt = accounts.filter((a) => a.currentDebt > 0).length;
    const recoveredThisMonth = roundMoney(
      payments
        .filter((p) => p.createdAt.startsWith(currentMonthPrefix))
        .reduce((s, p) => s + Number(p.amount || 0), 0)
    );

    const globalCap = roundMoney(
      (creditConfig.avgMonthlyIncome * creditConfig.globalCreditPercent) / 100
    );
    const globalUsagePct = globalCap > 0 ? Math.min(100, Math.round((totalReceivable / globalCap) * 100)) : 0;

    return {
      totalCollectedIncome: roundMoney(totalCollectedIncome),
      totalPaidExpenses: roundMoney(totalPaidExpenses),
      pendingExpenses: roundMoney(pendingExpenses),
      periodIncome: roundMoney(periodIncome),
      periodExpenses: roundMoney(periodExpenses),
      monthIncome: roundMoney(monthIncome),
      monthExpenses: roundMoney(monthExpenses),
      realAvailableCash,
      operatingProfit,
      totalReceivable,
      overdueReceivable,
      clientsWithDebt,
      recoveredThisMonth,
      globalCap,
      globalUsagePct,
    };
  }, [ledger, accounts, payments, creditConfig, currentMonthPrefix, currentYearPrefix, todayStr, periodFilter]);

  const unlinkedStaffPayments = useMemo(() => {
    const linked = new Set(ledger.map((l) => l.linkedPaymentId).filter(Boolean));
    return payments.filter((p) => !linked.has(p.id));
  }, [payments, ledger]);

  const expensesByCategory = useMemo(() => {
    const map: Record<string, number> = {};
    ledger
      .filter((e) => e.kind === 'gasto')
      .forEach((e) => {
        map[e.category] = roundMoney((map[e.category] || 0) + e.amount);
      });
    return Object.entries(map).map(([name, value]) => ({ name, value }));
  }, [ledger]);

  const monthlyChartData = useMemo(() => {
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
      <div className="flex min-h-[70vh] items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
      </div>
    );
  }

  if (!firebaseUser) return <Navigate to="/" replace />;
  if (effectiveRole !== 'owner') return <Navigate to="/mi-cuenta" replace />;

  const incomeCategories = [...BASE_INCOME_CATEGORIES, ...(distConfig.customIncomeCategories || [])];
  const expenseCategories = [...BASE_EXPENSE_CATEGORIES, ...(distConfig.customExpenseCategories || [])];
  const pendingExtensions = extensions.filter((ex) => ex.status === 'pendiente');

  const healthAlerts: string[] = [];
  if (metrics.globalUsagePct >= 80) {
    healthAlerts.push(`El crédito global está al ${metrics.globalUsagePct}% del tope (${formatMoney(metrics.globalCap)}).`);
  }
  if (metrics.overdueReceivable > 0) {
    healthAlerts.push(`Tienes ${formatMoney(metrics.overdueReceivable)} en cuentas vencidas pendientes de cobro.`);
  }
  if (metrics.monthExpenses > metrics.monthIncome && metrics.monthExpenses > 0) {
    healthAlerts.push('Los gastos del mes superan a los ingresos cobrados reales.');
  }
  if (unlinkedStaffPayments.length > 0) {
    healthAlerts.push(`Hay ${unlinkedStaffPayments.length} pago(s) registrados por encargados pendientes de conciliar en caja.`);
  }

  const handleAddLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(entryAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Ingresa un monto válido.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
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
      setSuccessMsg(`${entryKind === 'ingreso' ? 'Ingreso' : 'Gasto'} registrado en Alba Finance.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al registrar movimiento.');
    } finally {
      setBusy(false);
    }
  };

  const handleReconcilePayment = async (p: FiadoPayment) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await addFinanceLedgerEntry({
        kind: 'ingreso',
        category: 'Cobro de fiados',
        amount: p.amount,
        status: 'pagado',
        description: `Conciliación recibo ${p.receiptId} · ${p.customerName}`,
        date: p.createdAt.slice(0, 10),
        linkedPaymentId: p.id,
        createdBy: firebaseUser.uid,
      });
      setSuccessMsg(`Recibo ${p.receiptId} conciliado en caja real.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo conciliar.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddCustomCategory = async () => {
    const name = newCategoryName.trim();
    if (!name) return;
    const next: FinanceDistributionConfig = {
      ...distConfig,
      customIncomeCategories:
        entryKind === 'ingreso'
          ? Array.from(new Set([...(distConfig.customIncomeCategories || []), name]))
          : distConfig.customIncomeCategories || [],
      customExpenseCategories:
        entryKind === 'gasto'
          ? Array.from(new Set([...(distConfig.customExpenseCategories || []), name]))
          : distConfig.customExpenseCategories || [],
      updatedAt: new Date().toISOString(),
    };
    await saveDistributionConfig(next);
    setNewCategoryName('');
    setEntryCategory(name);
    setSuccessMsg(`Categoría "${name}" agregada.`);
  };

  const handleSaveDistribution = async (e: React.FormEvent) => {
    e.preventDefault();
    const sum = distConfig.personalPercent + distConfig.gymPercent + distConfig.reservePercent;
    if (sum !== 100) {
      setErrorMsg(`La distribución debe sumar 100% (actualmente suma ${sum}%).`);
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await saveDistributionConfig(distConfig);
      setSuccessMsg('Distribución automática actualizada.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al guardar distribución.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCreditConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await saveCreditConfig(creditConfig, firebaseUser.uid, firebaseUser.email || '');
      setSuccessMsg('Configuración de tarifas, límites y mora guardada.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al guardar configuración.');
    } finally {
      setBusy(false);
    }
  };

  const openEditAccount = (acc: FiadoAccount) => {
    setEditingAccount(acc);
    setEditLimit(acc.creditLimit);
    setEditLevel(acc.reliabilityLevel);
    setEditTier(acc.reputationTier);
    setEditStatus(acc.creditStatus);
  };

  const handleSaveAccountEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await updateAccountAdminControls({
        customerId: editingAccount.customerId,
        creditLimit: editLimit,
        reliabilityLevel: editLevel,
        reputationTier: editTier,
        creditStatus: editStatus,
        currentDebt: editingAccount.currentDebt,
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
      });
      setEditingAccount(null);
      setSuccessMsg('Cuenta actualizada y registrada en auditoría.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al actualizar cuenta.');
    } finally {
      setBusy(false);
    }
  };

  const handleForgiveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgiveAccount) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await forgiveDebtAtomic({
        customerId: forgiveAccount.customerId,
        amount: Number(forgiveAmount),
        reason: forgiveReason,
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
      });
      setForgiveAccount(null);
      setForgiveAmount('');
      setForgiveReason('');
      setSuccessMsg('Condonación registrada de forma inmutable en el historial y auditoría.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al registrar condonación.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyLateFee = async (acc: FiadoAccount) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await applyLateFeeAtomic({
        customerId: acc.customerId,
        config: creditConfig,
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
      });
      setSuccessMsg(`Cargo único de mora (${formatMoney(creditConfig.lateFeeAmount)}) aplicado a ${acc.customerName}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo aplicar mora.');
    } finally {
      setBusy(false);
    }
  };

  const handleReviewExtension = async (ex: ExtensionRequest, decision: 'aprobada' | 'rechazada') => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await reviewExtensionRequest({
        requestId: ex.id,
        customerId: ex.customerId,
        requestedDays: ex.requestedDays,
        currentDueDate: ex.currentDueDate,
        decision,
        actorUid: firebaseUser.uid,
        actorEmail: firebaseUser.email || '',
      });
      setSuccessMsg(`Prórroga de ${ex.customerName} marcada como ${decision}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al revisar prórroga.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendWhatsApp = async (acc: FiadoAccount) => {
    const evalRes = evaluateDelinquency(acc, creditConfig);
    const concept = acc.activeModality ? getModalityLabel(acc.activeModality) : 'Saldo pendiente';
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
      setSuccessMsg(`Recordatorio enviado y registrado para ${acc.customerName}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al enviar recordatorio.');
    }
  };

  const tabs: { id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }[] = [
    { id: 'resumen', label: 'Resumen', icon: Wallet },
    { id: 'cash', label: 'Alba Cash', icon: DollarSign, badge: unlinkedStaffPayments.length || undefined },
    { id: 'credit', label: 'Alba Credit', icon: CreditCard, badge: pendingExtensions.length || undefined },
    { id: 'cuotas_bcv', label: 'Cuotas, BCV y Bancos', icon: RefreshCw },
    { id: 'collections', label: 'Cobranza', icon: Bell },
    { id: 'reports', label: 'Calendario y Reportes', icon: BarChart3 },
    { id: 'team', label: 'Equipo y Auditoría', icon: Users },
  ];

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-full border border-orange-500/40 bg-orange-500/15 px-2.5 py-0.5 text-[11px] font-bold text-orange-300">
              Privado · Solo Dueño
            </span>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              Motor Financiero Activo
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-extrabold text-white sm:text-3xl">
            Alba Finance · Centro de Control Económico
          </h1>
          <p className="text-xs text-slate-400">
            Dinero real cobrado separado estrictamente de fiados pendientes, cobranza inteligente y auditoría.
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3 text-xs">
          <p className="font-bold text-orange-300">Revisión semanal sugerida</p>
          <p className="mt-0.5 text-slate-400">Cada domingo: revisa deudas vencidas y gastos de caja.</p>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex shrink-0 items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold transition ${
                active
                  ? 'bg-orange-500 text-slate-950 shadow-lg shadow-orange-500/20'
                  : 'border border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{t.label}</span>
              {t.badge ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold ${
                    active ? 'bg-slate-950 text-orange-400' : 'bg-orange-500 text-slate-950'
                  }`}
                >
                  {t.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {successMsg && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* TAB 1: RESUMEN */}
      {activeTab === 'resumen' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-400">Período de análisis financiero</p>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'hoy', label: 'Hoy' },
                  { id: 'semana', label: '7 días' },
                  { id: 'mes', label: 'Mes' },
                  { id: 'anio', label: 'Año' },
                  { id: 'todo', label: 'Todo' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPeriodFilter(p.id)}
                  className={`rounded-xl px-3 py-1 text-xs font-bold transition ${
                    periodFilter === p.id
                      ? 'bg-orange-500 text-slate-950'
                      : 'border border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-3xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/15 to-slate-900 p-5">
              <p className="text-xs font-semibold text-emerald-300">Dinero real disponible</p>
              <p className="mt-2 text-3xl font-extrabold text-white tabular-nums">
                {formatMoney(metrics.realAvailableCash)}
              </p>
              <p className="mt-1 text-[11px] text-emerald-200/70">Solo caja efectivamente cobrada</p>
            </div>
            <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-5">
              <p className="text-xs text-slate-400">Ingresos ({periodFilter.toUpperCase()})</p>
              <p className="mt-2 text-2xl font-extrabold text-white tabular-nums">
                {formatMoney(metrics.periodIncome)}
              </p>
              <p className="mt-1 text-[11px] text-emerald-400">Cobrado en período</p>
            </div>
            <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-5">
              <p className="text-xs text-slate-400">Gastos ({periodFilter.toUpperCase()})</p>
              <p className="mt-2 text-2xl font-extrabold text-rose-300 tabular-nums">
                {formatMoney(metrics.periodExpenses)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Pendientes: {formatMoney(metrics.pendingExpenses)}
              </p>
            </div>
            <div className="rounded-3xl border border-orange-500/30 bg-orange-500/10 p-5">
              <p className="text-xs text-orange-300">Por cobrar (Fiados)</p>
              <p className="mt-2 text-2xl font-extrabold text-white tabular-nums">
                {formatMoney(metrics.totalReceivable)}
              </p>
              <p className="mt-1 text-[11px] text-orange-200/80">
                No suma a caja real · {metrics.clientsWithDebt} clientes
              </p>
            </div>
            <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-5">
              <p className="text-xs text-slate-400">Ganancia operativa</p>
              <p
                className={`mt-2 text-2xl font-extrabold tabular-nums ${
                  metrics.operatingProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatMoney(metrics.operatingProfit)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">Ingresos - Gastos ({periodFilter})</p>
            </div>
          </div>

          {/* Global Cap + Health Indicator */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">Protección global de fiados ({creditConfig.globalCreditPercent}%)</h2>
                <span className="text-xs font-bold text-orange-300 tabular-nums">
                  {formatMoney(metrics.totalReceivable)} / {formatMoney(metrics.globalCap)}
                </span>
              </div>
              <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full transition-all ${
                    metrics.globalUsagePct >= 85 ? 'bg-rose-500' : 'bg-gradient-to-r from-orange-500 to-amber-400'
                  }`}
                  style={{ width: `${metrics.globalUsagePct}%` }}
                />
              </div>
              <p className="mt-3 text-xs text-slate-400">
                Basado en ingresos mensuales promedio de {formatMoney(creditConfig.avgMonthlyIncome)}. El
                sistema bloquea automáticamente nuevos fiados si se supera este tope.
              </p>
            </section>

            <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <AlertTriangle className="h-4 w-4 text-orange-400" />
                Alba Alerts · Salud Financiera
              </h2>
              {healthAlerts.length === 0 ? (
                <p className="mt-3 flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  Finanzas saludables: caja positiva, morosidad controlada y crédito global dentro del límite.
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {healthAlerts.map((al) => (
                    <li
                      key={al}
                      className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
                    >
                      {al}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Real Cash Distribution Preview */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                  <PieChart className="h-4 w-4 text-orange-400" />
                  Distribución del dinero real disponible ({formatMoney(Math.max(0, metrics.realAvailableCash))})
                </h2>
                <p className="text-[11px] text-slate-400">
                  Aplicada exclusivamente sobre dinero cobrado real (nunca sobre fiados pendientes).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('cash')}
                className="text-xs font-semibold text-orange-400 hover:text-orange-300"
              >
                Configurar porcentajes →
              </button>
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              {[
                {
                  label: 'Gastos personales',
                  pct: distConfig.personalPercent,
                  val: (Math.max(0, metrics.realAvailableCash) * distConfig.personalPercent) / 100,
                  accent: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
                },
                {
                  label: 'Operación del gimnasio',
                  pct: distConfig.gymPercent,
                  val: (Math.max(0, metrics.realAvailableCash) * distConfig.gymPercent) / 100,
                  accent: 'border-orange-500/30 bg-orange-500/10 text-orange-300',
                },
                {
                  label: 'Reserva de reparaciones y emergencias',
                  pct: distConfig.reservePercent,
                  val: (Math.max(0, metrics.realAvailableCash) * distConfig.reservePercent) / 100,
                  accent: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
                },
              ].map((b) => (
                <div key={b.label} className={`rounded-2xl border p-4 ${b.accent}`}>
                  <p className="text-xs font-semibold">{b.label} ({b.pct}%)</p>
                  <p className="mt-1.5 text-2xl font-extrabold text-white tabular-nums">{formatMoney(b.val)}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: ALBA CASH */}
      {activeTab === 'cash' && (
        <div className="space-y-6">
          {unlinkedStaffPayments.length > 0 && (
            <section className="rounded-3xl border border-amber-500/35 bg-amber-500/10 p-5">
              <h2 className="flex items-center gap-2 text-sm font-bold text-amber-200">
                <RefreshCw className="h-4 w-4" />
                Conciliación de pagos recibidos por encargados ({unlinkedStaffPayments.length})
              </h2>
              <div className="mt-3 space-y-2">
                {unlinkedStaffPayments.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">
                        {p.customerName} · {formatMoney(p.amount)} ({p.paymentMethod})
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Recibo {p.receiptId} · Recibido por {p.receivedByEmail} el {formatShortDate(p.createdAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReconcilePayment(p)}
                      className="rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                    >
                      Conciliar en Caja
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="grid gap-6 lg:grid-cols-12">
            {/* Add income / expense form */}
            <form
              onSubmit={handleAddLedger}
              className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-7"
            >
              <h2 className="text-base font-bold text-white">Registrar ingreso real o gasto</h2>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEntryKind('ingreso');
                    setEntryCategory(incomeCategories[0]);
                  }}
                  className={`flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold ${
                    entryKind === 'ingreso'
                      ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                      : 'border-slate-800 bg-slate-950 text-slate-400'
                  }`}
                >
                  <TrendingUp className="h-4 w-4" />
                  <span>Ingreso cobrado</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEntryKind('gasto');
                    setEntryCategory(expenseCategories[0]);
                  }}
                  className={`flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold ${
                    entryKind === 'gasto'
                      ? 'border-rose-500 bg-rose-500/15 text-rose-300'
                      : 'border-slate-800 bg-slate-950 text-slate-400'
                  }`}
                >
                  <TrendingDown className="h-4 w-4" />
                  <span>Gasto del gimnasio</span>
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">Categoría</label>
                  <select
                    value={entryCategory}
                    onChange={(e) => setEntryCategory(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                  >
                    {(entryKind === 'ingreso' ? incomeCategories : expenseCategories).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">Monto ($)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={entryAmount}
                    onChange={(e) => setEntryAmount(e.target.value)}
                    placeholder="Ej. 18.00"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white tabular-nums"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">Fecha</label>
                  <input
                    type="date"
                    required
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                  />
                </div>
                {entryKind === 'gasto' && (
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">Estado del gasto</label>
                    <select
                      value={entryStatus}
                      onChange={(e) => setEntryStatus(e.target.value as 'pagado' | 'pendiente')}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                    >
                      <option value="pagado">Pagado (descuenta de caja hoy)</option>
                      <option value="pendiente">Pendiente (obligación programada)</option>
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">Descripción</label>
                <input
                  type="text"
                  maxLength={220}
                  value={entryDesc}
                  onChange={(e) => setEntryDesc(e.target.value)}
                  placeholder="Ej. Compra de cable para polea alta"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white"
                />
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="Nueva categoría personalizada..."
                  className="flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
                />
                <button
                  type="button"
                  onClick={handleAddCustomCategory}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Agregar categoría</span>
                </button>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-orange-500 py-3 text-xs font-bold text-slate-950 hover:bg-orange-400 disabled:opacity-50"
              >
                {busy ? 'Guardando...' : `Guardar ${entryKind === 'ingreso' ? 'ingreso' : 'gasto'}`}
              </button>
            </form>

            {/* Distribution settings */}
            <form
              onSubmit={handleSaveDistribution}
              className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-5"
            >
              <h2 className="text-base font-bold text-white">Distribución automática de ingresos</h2>
              <p className="text-xs text-slate-400">
                Separa tu dinero personal del mantenimiento y reserva de emergencias del gimnasio. Debe sumar 100%.
              </p>
              <div className="space-y-3">
                <div>
                  <label className="mb-1 flex justify-between text-xs font-semibold text-sky-300">
                    <span>Gastos personales</span>
                    <span>{distConfig.personalPercent}%</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={distConfig.personalPercent}
                    onChange={(e) => setDistConfig({ ...distConfig, personalPercent: Number(e.target.value) })}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 flex justify-between text-xs font-semibold text-orange-300">
                    <span>Gimnasio (operación y mejoras)</span>
                    <span>{distConfig.gymPercent}%</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={distConfig.gymPercent}
                    onChange={(e) => setDistConfig({ ...distConfig, gymPercent: Number(e.target.value) })}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 flex justify-between text-xs font-semibold text-emerald-300">
                    <span>Reserva de reparaciones y emergencias</span>
                    <span>{distConfig.reservePercent}%</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={distConfig.reservePercent}
                    onChange={(e) => setDistConfig({ ...distConfig, reservePercent: Number(e.target.value) })}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl border border-orange-500/40 bg-orange-500/15 py-2.5 text-xs font-bold text-orange-300 hover:bg-orange-500/25"
              >
                Guardar porcentajes
              </button>
            </form>
          </div>

          {/* Ledger Table */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-4 text-sm font-bold text-white">Caja y movimientos recientes ({ledger.length})</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="pb-2.5">Fecha</th>
                    <th className="pb-2.5">Tipo / Categoría</th>
                    <th className="pb-2.5">Descripción</th>
                    <th className="pb-2.5">Estado</th>
                    <th className="pb-2.5 text-right">Monto</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {ledger.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400">
                        Sin movimientos en caja todavía.
                      </td>
                    </tr>
                  ) : (
                    ledger.slice(0, 40).map((e) => (
                      <tr key={e.id}>
                        <td className="py-3 text-slate-400 tabular-nums">{formatShortDate(e.date)}</td>
                        <td className="py-3">
                          <span
                            className={`font-bold ${
                              e.kind === 'ingreso' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {e.category}
                          </span>
                        </td>
                        <td className="py-3 text-slate-300">{e.description}</td>
                        <td className="py-3">
                          {e.status === 'pendiente' ? (
                            <button
                              type="button"
                              onClick={() => markLedgerEntryPaid(e.id)}
                              className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-300 hover:bg-amber-500/30"
                            >
                              Pendiente · Marcar pagado
                            </button>
                          ) : (
                            <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                              Pagado
                            </span>
                          )}
                        </td>
                        <td
                          className={`py-3 text-right font-bold tabular-nums ${
                            e.kind === 'ingreso' ? 'text-emerald-400' : 'text-rose-300'
                          }`}
                        >
                          {e.kind === 'ingreso' ? '+' : '-'}
                          {formatMoney(e.amount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Shift Closings Reconciliation Table */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-3 text-sm font-bold text-white">Cierres de turno registrados por el equipo ({shiftClosings.length})</h2>
            {shiftClosings.length === 0 ? (
              <p className="text-xs text-slate-400">Sin cierres de turno registrados todavía.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="pb-2 pr-3">Fecha</th>
                      <th className="pb-2 pr-3">Encargado</th>
                      <th className="pb-2 pr-3">Efectivo</th>
                      <th className="pb-2 pr-3">Transf. / PM</th>
                      <th className="pb-2 pr-3">Recibido</th>
                      <th className="pb-2 pr-3">Esperado</th>
                      <th className="pb-2 pr-3">Diferencia</th>
                      <th className="pb-2">Notas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {shiftClosings.slice(0, 15).map((sc) => (
                      <tr key={sc.id}>
                        <td className="py-2.5 pr-3 font-semibold text-white">{formatShortDate(sc.date)}</td>
                        <td className="py-2.5 pr-3 text-slate-300">{sc.actorEmail}</td>
                        <td className="py-2.5 pr-3 text-slate-300">{formatMoney(sc.cashUsd)}</td>
                        <td className="py-2.5 pr-3 text-slate-300">{formatMoney(roundMoney(sc.transferUsd + sc.pagoMovilUsd))}</td>
                        <td className="py-2.5 pr-3 font-bold text-emerald-300">{formatMoney(sc.receivedUsd)}</td>
                        <td className="py-2.5 pr-3 text-slate-300">{formatMoney(sc.expectedUsd)}</td>
                        <td className={`py-2.5 pr-3 font-bold ${sc.differenceUsd === 0 ? 'text-emerald-400' : 'text-amber-300'}`}>
                          {sc.differenceUsd >= 0 ? '+' : ''}
                          {formatMoney(sc.differenceUsd)}
                        </td>
                        <td className="py-2.5 text-[11px] text-slate-400">{sc.notes || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: ALBA CREDIT */}
      {activeTab === 'credit' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-4">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs text-slate-400">Por cobrar</p>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">{formatMoney(metrics.totalReceivable)}</p>
            </div>
            <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4">
              <p className="text-xs text-rose-300">Vencido</p>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">{formatMoney(metrics.overdueReceivable)}</p>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs text-slate-400">Clientes con fiado</p>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">{metrics.clientsWithDebt}</p>
            </div>
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
              <p className="text-xs text-emerald-300">Recuperado este mes</p>
              <p className="mt-1 text-2xl font-extrabold text-white tabular-nums">{formatMoney(metrics.recoveredThisMonth)}</p>
            </div>
          </div>

          {/* Pending Extension Requests */}
          {pendingExtensions.length > 0 && (
            <section className="rounded-3xl border border-orange-500/35 bg-orange-500/10 p-5">
              <h2 className="text-sm font-bold text-orange-200">
                Solicitudes de prórroga pendientes ({pendingExtensions.length})
              </h2>
              <div className="mt-3 space-y-2.5">
                {pendingExtensions.map((ex) => (
                  <div
                    key={ex.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">
                        {ex.customerName} solicita +{ex.requestedDays} días
                      </p>
                      <p className="mt-0.5 text-slate-300">{ex.reason}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Vencimiento actual: {formatShortDate(ex.currentDueDate)}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReviewExtension(ex, 'rechazada')}
                        className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 font-bold text-rose-300 hover:bg-rose-500/20"
                      >
                        Rechazar
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReviewExtension(ex, 'aprobada')}
                        className="rounded-xl bg-emerald-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-emerald-400"
                      >
                        Aprobar prórroga
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Accounts Control Table */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-4 text-sm font-bold text-white">Control de cuentas, mora y condonaciones</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="pb-2.5">Cliente</th>
                    <th className="pb-2.5">Nivel / Límite</th>
                    <th className="pb-2.5">Deuda</th>
                    <th className="pb-2.5">Estado</th>
                    <th className="pb-2.5 text-right">Controles</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {accounts.map((acc) => {
                    const del = evaluateDelinquency(acc, creditConfig);
                    return (
                      <tr key={acc.customerId}>
                        <td className="py-3">
                          <p className="font-bold text-white">{acc.customerName}</p>
                          <p className="text-[11px] text-slate-400">
                            Puntuales: {acc.onTimePayments} · Retrasos: {acc.currentDelays}
                          </p>
                        </td>
                        <td className="py-3 text-slate-300 tabular-nums">
                          {getLevelLabel(acc.reliabilityLevel)} · {formatMoney(acc.creditLimit)}
                        </td>
                        <td className="py-3 font-bold text-white tabular-nums">
                          {formatMoney(acc.currentDebt)}
                        </td>
                        <td className="py-3">
                          <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${del.badgeClass}`}>
                            {del.stageLabel}
                          </span>
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditAccount(acc)}
                              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-orange-500"
                            >
                              Límite / Nivel
                            </button>
                            {del.lateFeeDue > 0 && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleApplyLateFee(acc)}
                                className="rounded-lg bg-rose-500/20 px-2.5 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-500/30"
                              >
                                Aplicar mora ({formatMoney(del.lateFeeDue)})
                              </button>
                            )}
                            {acc.currentDebt > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setForgiveAccount(acc);
                                  setForgiveAmount(acc.currentDebt.toFixed(2));
                                }}
                                className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20"
                              >
                                Condonar
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Tariffs & Limits Configuration */}
          <form
            onSubmit={handleSaveCreditConfig}
            className="space-y-4 rounded-3xl border border-slate-800 bg-slate-900/70 p-5"
          >
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Settings className="h-4 w-4 text-orange-400" />
              Configuración de tarifas, niveles de crédito y regla global
            </h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs text-slate-400">Sesión ($)</label>
                <input
                  type="number"
                  step="0.1"
                  value={creditConfig.sessionPrice}
                  onChange={(e) => setCreditConfig({ ...creditConfig, sessionPrice: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Semana ($)</label>
                <input
                  type="number"
                  step="0.5"
                  value={creditConfig.weekPrice}
                  onChange={(e) => setCreditConfig({ ...creditConfig, weekPrice: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Mensualidad ($)</label>
                <input
                  type="number"
                  step="1"
                  value={creditConfig.monthPrice}
                  onChange={(e) => setCreditConfig({ ...creditConfig, monthPrice: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              {(['nuevo', 'basico', 'confiable', 'preferencial'] as ReliabilityLevel[]).map((lvl) => (
                <div key={lvl}>
                  <label className="mb-1 block text-xs text-slate-400">Límite {getLevelLabel(lvl)} ($)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={creditConfig.limits[lvl]}
                    onChange={(e) =>
                      setCreditConfig({
                        ...creditConfig,
                        limits: { ...creditConfig.limits, [lvl]: Number(e.target.value) },
                      })
                    }
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  />
                </div>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs text-slate-400">Ingresos mensuales promedio ($)</label>
                <input
                  type="number"
                  value={creditConfig.avgMonthlyIncome}
                  onChange={(e) => setCreditConfig({ ...creditConfig, avgMonthlyIncome: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Tope global de fiados (%)</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={creditConfig.globalCreditPercent}
                  onChange={(e) => setCreditConfig({ ...creditConfig, globalCreditPercent: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Cargo único de mora días 8–14 ($)</label>
                <input
                  type="number"
                  step="0.1"
                  value={creditConfig.lateFeeAmount}
                  onChange={(e) => setCreditConfig({ ...creditConfig, lateFeeAmount: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-xs text-slate-300">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={creditConfig.allowWeeklyOnCredit}
                  onChange={(e) => setCreditConfig({ ...creditConfig, allowWeeklyOnCredit: e.target.checked })}
                  className="accent-orange-500"
                />
                <span>Permitir semanas a crédito</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={creditConfig.allowMonthlyOnCredit}
                  onChange={(e) => setCreditConfig({ ...creditConfig, allowMonthlyOnCredit: e.target.checked })}
                  className="accent-orange-500"
                />
                <span>Permitir mensualidades a crédito</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="rounded-xl bg-orange-500 px-5 py-2.5 text-xs font-bold text-slate-950 hover:bg-orange-400"
            >
              Guardar configuración
            </button>
          </form>
        </div>
      )}

      {/* TAB 3B: CUOTAS, BCV, INFLATION MONITOR Y BANCOS */}
      {activeTab === 'cuotas_bcv' && <AlbaCreditAdminPanel />}

      {/* TAB 4: COBRANZA INTELIGENTE */}
      {activeTab === 'collections' && (
        <div className="space-y-6">
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="text-sm font-bold text-white">Configuración de recordatorios automáticos</h2>
            <p className="mt-1 text-xs text-slate-400">
              El sistema verifica automáticamente que la deuda siga pendiente antes de emitir cualquier recordatorio.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {[
                { key: 'reminderBeforeEnabled' as const, label: 'Avisar antes del vencimiento (3d y 1d antes)' },
                { key: 'reminderDueDayEnabled' as const, label: 'Avisar el día de vencimiento' },
                { key: 'reminderAfterEnabled' as const, label: 'Avisar después del vencimiento (3d y 7d después)' },
              ].map((item) => (
                <label
                  key={item.key}
                  className="flex cursor-pointer items-center justify-between rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs"
                >
                  <span className="text-slate-200">{item.label}</span>
                  <input
                    type="checkbox"
                    checked={creditConfig[item.key]}
                    onChange={async (e) => {
                      const updated = { ...creditConfig, [item.key]: e.target.checked };
                      setCreditConfig(updated);
                      await saveCreditConfig(updated, firebaseUser.uid, firebaseUser.email || '');
                    }}
                    className="h-4 w-4 accent-orange-500"
                  />
                </label>
              ))}
            </div>
          </section>

          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-4 text-sm font-bold text-white">
              Cobranza activa ({accounts.filter((a) => a.currentDebt > 0).length} cuentas con saldo)
            </h2>
            <div className="space-y-3">
              {accounts.filter((a) => a.currentDebt > 0).length === 0 ? (
                <p className="text-xs text-slate-400">No hay cuentas pendientes por cobrar.</p>
              ) : (
                accounts
                  .filter((a) => a.currentDebt > 0)
                  .map((acc) => {
                    const del = evaluateDelinquency(acc, creditConfig);
                    return (
                      <div
                        key={acc.customerId}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-bold text-white">{acc.customerName}</p>
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${del.badgeClass}`}>
                              {del.stageLabel}
                            </span>
                          </div>
                          <p className="mt-1 text-slate-400">
                            Deuda: <strong className="text-white">{formatMoney(acc.currentDebt)}</strong> · Vence:{' '}
                            {formatShortDate(acc.paymentDueDate)} · Tel: {acc.customerPhone || 'Sin teléfono'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSendWhatsApp(acc)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                        >
                          <MessageCircle className="h-4 w-4" />
                          <span>Enviar WhatsApp + Aviso</span>
                        </button>
                      </div>
                    );
                  })
              )}
            </div>
          </section>

          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-3 text-sm font-bold text-white">Historial de recordatorios enviados ({reminders.length})</h2>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {reminders.slice(0, 20).map((r) => (
                <div key={r.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs">
                  <div className="flex justify-between">
                    <span className="font-bold text-white">{r.customerName} · {formatMoney(r.amountDue)}</span>
                    <span className="text-slate-400">{formatShortDate(r.createdAt)} · {r.stage}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 5: CALENDARIO Y REPORTES */}
      {activeTab === 'reports' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
              <h2 className="mb-4 text-sm font-bold text-white">Evolución mensual: Ingresos vs. Gastos</h2>
              <div className="h-64 w-full">
                {monthlyChartData.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">
                    Registra ingresos y gastos en Alba Cash para visualizar la evolución mensual.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={monthlyChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="month" stroke="#94a3b8" fontSize={11} />
                      <YAxis stroke="#94a3b8" fontSize={11} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', fontSize: 12 }}
                      />
                      <Bar dataKey="ingresos" name="Ingresos ($)" fill="#10b981" radius={[6, 6, 0, 0]} />
                      <Bar dataKey="gastos" name="Gastos ($)" fill="#f43f5e" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </section>

            <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
              <h2 className="mb-4 text-sm font-bold text-white">Gastos por categoría</h2>
              <div className="h-64 w-full">
                {expensesByCategory.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">
                    Sin gastos registrados todavía.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <RechartsPieChart>
                      <Pie data={expensesByCategory} dataKey="value" nameKey="name" outerRadius={85} label>
                        {expensesByCategory.map((entry, idx) => (
                          <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', fontSize: 12 }}
                      />
                    </RechartsPieChart>
                  </ResponsiveContainer>
                )}
              </div>
            </section>
          </div>

          {/* Financial Calendar */}
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-4 flex items-center gap-2 text-sm font-bold text-white">
              <Calendar className="h-4 w-4 text-orange-400" />
              Calendario financiero: Próximos vencimientos y gastos programados
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {accounts
                .filter((a) => a.currentDebt > 0 && a.paymentDueDate)
                .map((a) => (
                  <div
                    key={a.customerId}
                    className="flex items-center justify-between rounded-2xl border border-orange-500/20 bg-orange-500/5 px-4 py-3 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">Cobro fiado · {a.customerName}</p>
                      <p className="text-slate-400">Vence: {formatShortDate(a.paymentDueDate)}</p>
                    </div>
                    <span className="font-extrabold text-orange-300 tabular-nums">{formatMoney(a.currentDebt)}</span>
                  </div>
                ))}
              {ledger
                .filter((e) => e.kind === 'gasto' && e.status === 'pendiente')
                .map((e) => (
                  <div
                    key={e.id}
                    className="flex items-center justify-between rounded-2xl border border-rose-500/20 bg-rose-500/5 px-4 py-3 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">Gasto programado · {e.category}</p>
                      <p className="text-slate-400">Fecha: {formatShortDate(e.date)} · {e.description}</p>
                    </div>
                    <span className="font-extrabold text-rose-300 tabular-nums">-{formatMoney(e.amount)}</span>
                  </div>
                ))}
            </div>
          </section>

          <FinancialAssistantCard
            realCashCents={Math.round(metrics.realAvailableCash * 100)}
            monthIncomeCents={Math.round(metrics.monthIncome * 100)}
            monthExpensesCents={Math.round(metrics.monthExpenses * 100)}
            fiadoReceivableCents={Math.round(metrics.totalReceivable * 100)}
            recoveredThisMonthCents={Math.round(metrics.recoveredThisMonth * 100)}
            overdueClients={accounts
              .map((a) => ({ acc: a, del: evaluateDelinquency(a, creditConfig) }))
              .filter((x) => x.del.overdueDays > 0 && x.acc.currentDebt > 0)
              .map((x) => ({
                name: x.acc.customerName,
                debtCents: Math.round(x.acc.currentDebt * 100),
                overdueDays: x.del.overdueDays,
              }))}
            installments={creditInstallments}
            ledger={ledger}
            accounts={accounts}
            users={users}
            topExpenseCategories={expensesByCategory.map((e) => ({
              category: e.name,
              cents: Math.round(e.value * 100),
            }))}
          />
        </div>
      )}

      {/* TAB 6: EQUIPO Y AUDITORÍA */}
      {activeTab === 'team' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-4 flex items-center gap-2 text-sm font-bold text-white">
              <Shield className="h-4 w-4 text-orange-400" />
              Permisos y encargados autorizados (RBAC)
            </h2>
            <div className="space-y-2.5">
              {users.map((u) => (
                <div
                  key={u.uid}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs"
                >
                  <div>
                    <p className="font-bold text-white">{u.fullName}</p>
                    <p className="text-[11px] text-slate-400">
                      {u.email} · KYC: {u.verificationStatus}
                    </p>
                  </div>
                  {u.role === 'owner' ? (
                    <span className="rounded-full bg-orange-500/20 px-2.5 py-1 text-[11px] font-bold text-orange-300">
                      Owner
                    </span>
                  ) : (
                    <select
                      value={u.role}
                      onChange={(e) =>
                        updateUserRole({
                          targetUid: u.uid,
                          newRole: e.target.value as 'client' | 'staff',
                          actorUid: firebaseUser.uid,
                          actorEmail: firebaseUser.email || '',
                        })
                      }
                      className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="client">Cliente (solo su cuenta)</option>
                      <option value="staff">Encargado (Caja y Fiados)</option>
                    </select>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-3xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="mb-4 flex items-center gap-2 text-sm font-bold text-white">
              <FileCheck2 className="h-4 w-4 text-orange-400" />
              Registro de auditoría inmutable ({auditLogs.length})
            </h2>
            <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
              {auditLogs.slice(0, 40).map((log) => (
                <div key={log.id} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                  <div className="flex justify-between">
                    <span className="font-bold text-orange-300">{log.action}</span>
                    <span className="text-[11px] text-slate-500">{formatShortDate(log.createdAt)}</span>
                  </div>
                  <p className="mt-1 text-slate-200">{log.details}</p>
                  <p className="mt-0.5 text-[10px] text-slate-500">Por: {log.actorEmail}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* Edit Account Modal */}
      {editingAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleSaveAccountEdit}
            className="w-full max-w-md space-y-4 rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-white">
                Editar crédito · {editingAccount.customerName}
              </h3>
              <button type="button" onClick={() => setEditingAccount(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">Nivel de confianza</label>
              <select
                value={editLevel}
                onChange={(e) => {
                  const lvl = e.target.value as ReliabilityLevel;
                  setEditLevel(lvl);
                  setEditLimit(creditConfig.limits[lvl] ?? editLimit);
                }}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="nuevo">Nuevo ($0)</option>
                <option value="basico">Básico ({formatMoney(creditConfig.limits.basico)})</option>
                <option value="confiable">Confiable ({formatMoney(creditConfig.limits.confiable)})</option>
                <option value="preferencial">Preferencial ({formatMoney(creditConfig.limits.preferencial)})</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">Límite de crédito individual ($)</label>
              <input
                type="number"
                step="0.5"
                min={0}
                value={editLimit}
                onChange={(e) => setEditLimit(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-slate-300">Reputación</label>
                <select
                  value={editTier}
                  onChange={(e) => setEditTier(e.target.value as ReputationTier)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  <option value="bronce">Bronce</option>
                  <option value="plata">Plata</option>
                  <option value="oro">Oro</option>
                  <option value="platino">Platino</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Estado de crédito</label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as CreditStatus)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  <option value="activa">Activa</option>
                  <option value="suspendida">Suspendida</option>
                  <option value="bloqueada">Bloqueada</option>
                  <option value="mora_grave">Mora grave</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                className="rounded-xl border border-slate-700 px-4 py-2 text-xs text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-xl bg-orange-500 px-4 py-2 text-xs font-bold text-slate-950"
              >
                Guardar cambios
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Forgive Debt Modal (audited, never deletes history) */}
      {forgiveAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleForgiveSubmit}
            className="w-full max-w-md space-y-4 rounded-3xl border border-amber-500/40 bg-slate-900 p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-amber-300">
                Condonar deuda (auditada) · {forgiveAccount.customerName}
              </h3>
              <button type="button" onClick={() => setForgiveAccount(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Las deudas nunca se borran del historial. Esta condonación quedará registrada con tu autorización y motivo.
            </p>
            <div>
              <label className="mb-1 block text-xs text-slate-300">Monto a condonar ($)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={forgiveAccount.currentDebt}
                required
                value={forgiveAmount}
                onChange={(e) => setForgiveAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">Motivo obligatorio *</label>
              <textarea
                rows={3}
                required
                minLength={6}
                maxLength={280}
                value={forgiveReason}
                onChange={(e) => setForgiveReason(e.target.value)}
                placeholder="Ej. Acuerdo excepcional por lesión deportiva."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setForgiveAccount(null)}
                className="rounded-xl border border-slate-700 px-4 py-2 text-xs text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950"
              >
                Registrar condonación
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
