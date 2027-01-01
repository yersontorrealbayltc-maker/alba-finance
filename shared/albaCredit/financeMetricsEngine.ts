import type { CreditContract, CreditInstallment, PaymentReport, ServiceModality } from './types';

export type LedgerOrigin =
  | 'contado_app'
  | 'contado_caja'
  | 'cuota'
  | 'recargo'
  | 'mora'
  | 'fiado_anterior'
  | 'gasto'
  | 'reverso';

export type LedgerStatus = 'por_confirmar' | 'pagado' | 'pendiente' | 'rechazado';

export interface UnifiedLedgerEntry {
  id: string;
  kind: 'ingreso' | 'gasto' | 'reverso';
  origin?: LedgerOrigin;
  category: string;
  serviceModality?: ServiceModality | null;
  customerId?: string | null;
  customerName?: string | null;
  contractId?: string | null;
  paymentReportId?: string | null;
  method?: string;
  amount: number;
  amountUsdCents?: number;
  amountVesCents?: number | null;
  bcvRate?: number | null;
  capitalUsdCents?: number;
  surchargeUsdCents?: number;
  lateFeeUsdCents?: number;
  bonusDiscountUsdCents?: number;
  status: LedgerStatus;
  date: string;
  description: string;
  receiptImageDataUrl?: string | null;
  recurringMonthly?: boolean;
  reversedEntryId?: string | null;
  reversedKind?: 'ingreso' | 'gasto' | null;
  reversalReason?: string | null;
  createdBy: string;
  createdAt: string;
}

export interface LegacyFiadoSnapshot {
  customerId: string;
  customerName?: string;
  currentDebt: number;
  paymentDueDate?: string | null;
}

export interface DistributionPercentages {
  personalPercent: number;
  gymPercent: number;
  reservePercent: number;
}

export interface AgingBuckets {
  days1to7Cents: number;
  days8to30Cents: number;
  daysOver30Cents: number;
  count1to7: number;
  count8to30: number;
  countOver30: number;
}

export interface ProjectionPoint {
  label: string;
  horizonDays: number;
  actualCents: number | null;
  estimatedCents: number;
  scheduledInflowCents: number;
  estimatedExpenseCents: number;
}

export interface FinanceMetricsResult {
  // Core cash & balances (all integer USD cents)
  cashInBoxCents: number;
  pendingConfirmCents: number;
  pendingConfirmCount: number;
  periodIncomeCents: number;
  periodExpenseCents: number;
  periodReversalCents: number;
  periodNetCents: number;
  prevPeriodIncomeCents: number;
  prevPeriodExpenseCents: number;
  incomeDeltaPct: number | null;
  expenseDeltaPct: number | null;

  // Receivables & Delinquency
  receivableAlbaCreditCents: number;
  receivableLegacyCents: number;
  totalReceivableCents: number;
  overdueTotalCents: number;
  aging: AgingBuckets;

  // Recovery rate
  periodDueCents: number;
  periodCollectedCents: number;
  recoveryRatePct: number;

  // Breakdowns
  incomeByOriginCents: Record<string, number>;
  incomeByServiceCents: Record<string, number>;
  capitalCents: number;
  surchargeCents: number;
  lateFeeCents: number;
  bonusDiscountUsedCents: number;

  // Distribution on positive cash / period net
  distributionOnCash: {
    personalCents: number;
    gymCents: number;
    reserveCents: number;
  };
  distributionOnPeriodNet: {
    personalCents: number;
    gymCents: number;
    reserveCents: number;
  };

  // 30 / 60 / 90 day projection
  projection: ProjectionPoint[];
}

export function entryAmountCents(entry: Pick<UnifiedLedgerEntry, 'amount' | 'amountUsdCents'>): number {
  if (typeof entry.amountUsdCents === 'number' && Number.isFinite(entry.amountUsdCents)) {
    return Math.round(entry.amountUsdCents);
  }
  return Math.round(Number(entry.amount || 0) * 100);
}

export function inferLedgerOrigin(entry: UnifiedLedgerEntry): LedgerOrigin {
  if (entry.origin) return entry.origin;
  if (entry.kind === 'reverso') return 'reverso';
  if (entry.kind === 'gasto') return 'gasto';
  const desc = (entry.description || '').toLowerCase();
  const cat = (entry.category || '').toLowerCase();
  if (desc.includes('contado') && desc.includes('caja')) return 'contado_caja';
  if (desc.includes('contado')) return 'contado_app';
  if (desc.includes('cuota') || cat.includes('cuota')) return 'cuota';
  if (desc.includes('fiado') || cat.includes('fiado')) return 'fiado_anterior';
  return 'contado_caja';
}

export function inferServiceModality(entry: UnifiedLedgerEntry): ServiceModality | 'otros' {
  if (entry.serviceModality) return entry.serviceModality;
  const text = `${entry.category || ''} ${entry.description || ''}`.toLowerCase();
  if (text.includes('mensual')) return 'mensualidad';
  if (text.includes('seman')) return 'semana';
  if (text.includes('sesi')) return 'sesion';
  return 'otros';
}

/**
 * Distributes an integer cent amount across personal / gym / reserve percentages
 * using largest-remainder rounding so the 3 parts ALWAYS sum to the exact total.
 */
export function distributeCentsExact(
  totalCents: number,
  pct: DistributionPercentages
): { personalCents: number; gymCents: number; reserveCents: number } {
  const safeTotal = Math.max(0, Math.round(totalCents));
  if (safeTotal === 0) return { personalCents: 0, gymCents: 0, reserveCents: 0 };

  const raw = [
    { key: 'personalCents' as const, exact: (safeTotal * pct.personalPercent) / 100 },
    { key: 'gymCents' as const, exact: (safeTotal * pct.gymPercent) / 100 },
    { key: 'reserveCents' as const, exact: (safeTotal * pct.reservePercent) / 100 },
  ];
  const floored = raw.map((r) => ({
    key: r.key,
    floor: Math.floor(r.exact),
    frac: r.exact - Math.floor(r.exact),
  }));
  let remainder = safeTotal - floored.reduce((s, x) => s + x.floor, 0);
  const byFrac = [...floored].sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < byFrac.length && remainder > 0; i += 1) {
    byFrac[i].floor += 1;
    remainder -= 1;
  }
  const map = Object.fromEntries(byFrac.map((x) => [x.key, x.floor])) as {
    personalCents: number;
    gymCents: number;
    reserveCents: number;
  };
  return map;
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${toIso.slice(0, 10)}T00:00:00Z`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.floor((b - a) / 86400000);
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function computePercentDelta(current: number, previous: number): number | null {
  if (previous === 0) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

export function computeFinanceDashboardMetrics(params: {
  ledger: UnifiedLedgerEntry[];
  contracts: CreditContract[];
  installments: CreditInstallment[];
  legacyAccounts: LegacyFiadoSnapshot[];
  distribution: DistributionPercentages;
  todayIso: string;
  periodStartIso: string;
  periodEndIso: string;
  monthlyRecurringExpenseCents?: number;
}): FinanceMetricsResult {
  const {
    ledger,
    contracts,
    installments,
    legacyAccounts,
    distribution,
    todayIso,
    periodStartIso,
    periodEndIso,
    monthlyRecurringExpenseCents = 0,
  } = params;

  // Previous equivalent period for comparison deltas
  const spanDays = Math.max(1, diffDaysIso(periodStartIso, periodEndIso) + 1);
  const prevEndIso = shiftIsoDate(periodStartIso, -1);
  const prevStartIso = shiftIsoDate(prevEndIso, -(spanDays - 1));

  const inRange = (d: string, start: string, end: string) => {
    const day = (d || '').slice(0, 10);
    return day >= start && day <= end;
  };

  let allIncomeCents = 0;
  let allExpenseCents = 0;
  let allReversalIncomeCents = 0;
  let allReversalExpenseCents = 0;

  let pendingConfirmCents = 0;
  let pendingConfirmCount = 0;

  let periodIncomeCents = 0;
  let periodExpenseCents = 0;
  let periodReversalCents = 0;
  let prevPeriodIncomeCents = 0;
  let prevPeriodExpenseCents = 0;

  const incomeByOriginCents: Record<string, number> = {};
  const incomeByServiceCents: Record<string, number> = {
    mensualidad: 0,
    semana: 0,
    sesion: 0,
    otros: 0,
  };

  let capitalCents = 0;
  let surchargeCents = 0;
  let lateFeeCents = 0;
  let bonusDiscountUsedCents = 0;

  for (const e of ledger) {
    const cents = entryAmountCents(e);
    if (e.status === 'por_confirmar') {
      pendingConfirmCents += cents;
      pendingConfirmCount += 1;
      continue;
    }
    if (e.status !== 'pagado') continue;

    const d = (e.date || e.createdAt || '').slice(0, 10);
    const isCurrent = inRange(d, periodStartIso, periodEndIso);
    const isPrev = inRange(d, prevStartIso, prevEndIso);

    if (e.kind === 'ingreso') {
      allIncomeCents += cents;
      if (isCurrent) {
        periodIncomeCents += cents;
        const orig = inferLedgerOrigin(e);
        incomeByOriginCents[orig] = (incomeByOriginCents[orig] || 0) + cents;
        const svc = inferServiceModality(e);
        incomeByServiceCents[svc] = (incomeByServiceCents[svc] || 0) + cents;

        const cap = typeof e.capitalUsdCents === 'number' ? Math.round(e.capitalUsdCents) : cents;
        const sur = typeof e.surchargeUsdCents === 'number' ? Math.round(e.surchargeUsdCents) : 0;
        const late = typeof e.lateFeeUsdCents === 'number' ? Math.round(e.lateFeeUsdCents) : 0;
        capitalCents += cap;
        surchargeCents += sur;
        lateFeeCents += late;
        bonusDiscountUsedCents += Math.round(Number(e.bonusDiscountUsdCents || 0));
      } else if (isPrev) {
        prevPeriodIncomeCents += cents;
      }
    } else if (e.kind === 'gasto') {
      allExpenseCents += cents;
      if (isCurrent) periodExpenseCents += cents;
      else if (isPrev) prevPeriodExpenseCents += cents;
    } else if (e.kind === 'reverso') {
      if (e.reversedKind === 'gasto') {
        allReversalExpenseCents += cents;
        if (isCurrent) periodExpenseCents = Math.max(0, periodExpenseCents - cents);
        else if (isPrev) prevPeriodExpenseCents = Math.max(0, prevPeriodExpenseCents - cents);
      } else {
        allReversalIncomeCents += cents;
        if (isCurrent) {
          periodReversalCents += cents;
          const orig = 'reverso';
          incomeByOriginCents[orig] = (incomeByOriginCents[orig] || 0) - cents;
        } else if (isPrev) {
          prevPeriodIncomeCents = Math.max(0, prevPeriodIncomeCents - cents);
        }
      }
    }
  }

  // Caja = cobros confirmados - gastos pagados - reversos
  const cashInBoxCents = allIncomeCents - allExpenseCents - allReversalIncomeCents + allReversalExpenseCents;
  const periodNetCents = periodIncomeCents - periodExpenseCents - periodReversalCents;

  // Receivables & Aging buckets (1-7, 8-30, +30 days)
  const receivableAlbaCreditCents = contracts.reduce(
    (s, c) => s + (c.status !== 'cancelado' ? Math.max(0, Math.round(Number(c.remainingUsdCents || 0))) : 0),
    0
  );
  const receivableLegacyCents = legacyAccounts.reduce(
    (s, a) => s + Math.max(0, Math.round(Number(a.currentDebt || 0) * 100)),
    0
  );
  const totalReceivableCents = receivableAlbaCreditCents + receivableLegacyCents;

  const aging: AgingBuckets = {
    days1to7Cents: 0,
    days8to30Cents: 0,
    daysOver30Cents: 0,
    count1to7: 0,
    count8to30: 0,
    countOver30: 0,
  };
  let overdueTotalCents = 0;

  for (const inst of installments) {
    if (inst.status === 'pagada' || Number(inst.remainingUsdCents || 0) <= 0) continue;
    const rem = Math.round(Number(inst.remainingUsdCents || 0));
    const daysLate = diffDaysIso(inst.dueDate, todayIso);
    if (daysLate > 0) {
      overdueTotalCents += rem;
      if (daysLate <= 7) {
        aging.days1to7Cents += rem;
        aging.count1to7 += 1;
      } else if (daysLate <= 30) {
        aging.days8to30Cents += rem;
        aging.count8to30 += 1;
      } else {
        aging.daysOver30Cents += rem;
        aging.countOver30 += 1;
      }
    }
  }

  for (const acc of legacyAccounts) {
    const rem = Math.round(Number(acc.currentDebt || 0) * 100);
    if (rem <= 0 || !acc.paymentDueDate) continue;
    const daysLate = diffDaysIso(acc.paymentDueDate, todayIso);
    if (daysLate > 0) {
      overdueTotalCents += rem;
      if (daysLate <= 7) {
        aging.days1to7Cents += rem;
        aging.count1to7 += 1;
      } else if (daysLate <= 30) {
        aging.days8to30Cents += rem;
        aging.count8to30 += 1;
      } else {
        aging.daysOver30Cents += rem;
        aging.countOver30 += 1;
      }
    }
  }

  // Recovery rate = cobrado / exigible del período
  const periodDueCents = installments
    .filter((i) => inRange(i.dueDate, periodStartIso, periodEndIso))
    .reduce((s, i) => s + Math.round(Number(i.amountUsdCents || 0)), 0);
  const periodCollectedCents = Math.max(0, periodIncomeCents - periodReversalCents);
  const recoveryRatePct =
    periodDueCents > 0
      ? Math.min(100, Math.round((periodCollectedCents / periodDueCents) * 1000) / 10)
      : periodCollectedCents > 0
        ? 100
        : 0;

  // 30 / 60 / 90 day projection
  const monthlyExpenseBaseline =
    monthlyRecurringExpenseCents > 0
      ? monthlyRecurringExpenseCents
      : Math.max(0, periodExpenseCents);

  const scheduledUpTo = (days: number) => {
    const limitIso = shiftIsoDate(todayIso, days);
    return installments
      .filter((i) => i.status !== 'pagada' && i.remainingUsdCents > 0 && i.dueDate <= limitIso)
      .reduce((s, i) => s + Math.round(Number(i.remainingUsdCents || 0)), 0);
  };

  const inflow30 = scheduledUpTo(30);
  const inflow60 = scheduledUpTo(60);
  const inflow90 = scheduledUpTo(90);

  const projection: ProjectionPoint[] = [
    {
      label: 'Hoy',
      horizonDays: 0,
      actualCents: cashInBoxCents,
      estimatedCents: cashInBoxCents,
      scheduledInflowCents: 0,
      estimatedExpenseCents: 0,
    },
    {
      label: '30 días',
      horizonDays: 30,
      actualCents: null,
      estimatedCents: cashInBoxCents + inflow30 - monthlyExpenseBaseline,
      scheduledInflowCents: inflow30,
      estimatedExpenseCents: monthlyExpenseBaseline,
    },
    {
      label: '60 días',
      horizonDays: 60,
      actualCents: null,
      estimatedCents: cashInBoxCents + inflow60 - monthlyExpenseBaseline * 2,
      scheduledInflowCents: inflow60,
      estimatedExpenseCents: monthlyExpenseBaseline * 2,
    },
    {
      label: '90 días',
      horizonDays: 90,
      actualCents: null,
      estimatedCents: cashInBoxCents + inflow90 - monthlyExpenseBaseline * 3,
      scheduledInflowCents: inflow90,
      estimatedExpenseCents: monthlyExpenseBaseline * 3,
    },
  ];

  return {
    cashInBoxCents,
    pendingConfirmCents,
    pendingConfirmCount,
    periodIncomeCents: Math.max(0, periodIncomeCents - periodReversalCents),
    periodExpenseCents,
    periodReversalCents,
    periodNetCents,
    prevPeriodIncomeCents,
    prevPeriodExpenseCents,
    incomeDeltaPct: computePercentDelta(Math.max(0, periodIncomeCents - periodReversalCents), prevPeriodIncomeCents),
    expenseDeltaPct: computePercentDelta(periodExpenseCents, prevPeriodExpenseCents),
    receivableAlbaCreditCents,
    receivableLegacyCents,
    totalReceivableCents,
    overdueTotalCents,
    aging,
    periodDueCents,
    periodCollectedCents,
    recoveryRatePct,
    incomeByOriginCents,
    incomeByServiceCents,
    capitalCents,
    surchargeCents,
    lateFeeCents,
    bonusDiscountUsedCents,
    distributionOnCash: distributeCentsExact(cashInBoxCents, distribution),
    distributionOnPeriodNet: distributeCentsExact(periodNetCents, distribution),
    projection,
  };
}

export interface ReconcileDifference {
  code: string;
  severity: 'alta' | 'media';
  title: string;
  detail: string;
  expectedCents?: number;
  actualCents?: number;
  targetId?: string;
}

/**
 * Pure reconciliation checker ("Verificar cuadre"):
 * Compares ledger vs confirmed payment reports vs installment/contract debts.
 * NEVER modifies anything automatically.
 */
export function checkLedgerReconciliation(params: {
  ledger: UnifiedLedgerEntry[];
  reports: PaymentReport[];
  contracts: CreditContract[];
  installments: CreditInstallment[];
}): { balanced: boolean; differences: ReconcileDifference[] } {
  const differences: ReconcileDifference[] = [];
  const ledgerByReportId = new Map<string, UnifiedLedgerEntry[]>();
  for (const e of params.ledger) {
    if (e.paymentReportId) {
      const arr = ledgerByReportId.get(e.paymentReportId) || [];
      arr.push(e);
      ledgerByReportId.set(e.paymentReportId, arr);
    }
  }

  // 1. Every confirmed/partial payment report should have a paid ingreso entry in alba_finance_ledger
  for (const r of params.reports) {
    if (r.status !== 'CONFIRMED' && r.status !== 'PARTIAL') continue;
    const matched = (ledgerByReportId.get(r.id) || []).filter(
      (e) => e.kind === 'ingreso' && e.status === 'pagado'
    );
    const expectedRealCents = Math.max(
      0,
      Math.round(Number(r.confirmedUsdCents ?? r.expectedAmountUsdCents ?? 0)) -
        Math.round(Number(r.bonusAppliedCents || 0))
    );
    if (matched.length === 0 && expectedRealCents > 0) {
      differences.push({
        code: 'MISSING_LEDGER_ENTRY',
        severity: 'alta',
        title: `Pago aprobado sin asiento en libro (Ref. ${r.referenceNumber})`,
        detail: `Cliente ${r.customerName} · Reporte ${r.id} confirmado por $${(expectedRealCents / 100).toFixed(2)} sin ingreso en alba_finance_ledger.`,
        expectedCents: expectedRealCents,
        actualCents: 0,
        targetId: r.id,
      });
    } else if (matched.length > 1) {
      differences.push({
        code: 'DUPLICATE_LEDGER_ENTRY',
        severity: 'alta',
        title: `Asiento duplicado en libro (Ref. ${r.referenceNumber})`,
        detail: `El reporte ${r.id} tiene ${matched.length} ingresos registrados en alba_finance_ledger.`,
        targetId: r.id,
      });
    } else if (matched.length === 1) {
      const actual = entryAmountCents(matched[0]);
      if (Math.abs(actual - expectedRealCents) > 1) {
        differences.push({
          code: 'AMOUNT_MISMATCH',
          severity: 'alta',
          title: `Diferencia de monto en Ref. ${r.referenceNumber}`,
          detail: `Libro registra $${(actual / 100).toFixed(2)}, pero el pago confirmado real es $${(expectedRealCents / 100).toFixed(2)}.`,
          expectedCents: expectedRealCents,
          actualCents: actual,
          targetId: r.id,
        });
      }
    }
  }

  // 2. Every reversed report should have a compensating reverso entry
  for (const r of params.reports) {
    if (!r.reversedAt) continue;
    const revEntries = (ledgerByReportId.get(r.id) || []).filter(
      (e) => e.kind === 'reverso' && e.status === 'pagado'
    );
    const hadIngreso = (ledgerByReportId.get(r.id) || []).some(
      (e) => e.kind === 'ingreso' && e.status === 'pagado'
    );
    if (hadIngreso && revEntries.length === 0) {
      differences.push({
        code: 'MISSING_REVERSAL_ENTRY',
        severity: 'alta',
        title: `Pago reversado sin asiento de reverso (Ref. ${r.referenceNumber})`,
        detail: `El reporte ${r.id} fue reversado pero el ingreso original sigue sumando en caja.`,
        targetId: r.id,
      });
    }
  }

  // 3. Contract remaining balance vs sum of its installments remaining
  const instByContract = new Map<string, CreditInstallment[]>();
  for (const i of params.installments) {
    const arr = instByContract.get(i.contractId) || [];
    arr.push(i);
    instByContract.set(i.contractId, arr);
  }
  for (const c of params.contracts) {
    if (c.status === 'cancelado') continue;
    const list = instByContract.get(c.id) || [];
    const sumRem = list.reduce((s, i) => s + Math.round(Number(i.remainingUsdCents || 0)), 0);
    const contractRem = Math.round(Number(c.remainingUsdCents || 0));
    if (Math.abs(sumRem - contractRem) > 1) {
      differences.push({
        code: 'CONTRACT_DEBT_MISMATCH',
        severity: 'media',
        title: `Descuadre entre contrato ${c.id} y sus cuotas`,
        detail: `Contrato marca pendiente $${(contractRem / 100).toFixed(2)}, pero la suma de sus cuotas pendientes es $${(sumRem / 100).toFixed(2)}.`,
        expectedCents: sumRem,
        actualCents: contractRem,
        targetId: c.id,
      });
    }
  }

  return {
    balanced: differences.length === 0,
    differences,
  };
}
