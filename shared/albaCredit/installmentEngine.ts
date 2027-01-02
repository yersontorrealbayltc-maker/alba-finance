import { computeFeeCents, splitInstallmentsExact } from './money';
import {
  INFLACION_MENSUAL_BCV,
  type CreditContract,
  type CreditInstallment,
  type CreditProfile,
  type CreditRuleVersion,
  type ServiceModality,
} from './types';

export function addDaysToIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Generates due dates every 15 days with the calendar rule for 3 installments:
 * - 1 cuota:  [start + 15d]
 * - 2 cuotas: [start + 15d, start + 30d]
 * - 3 cuotas: [start + 15d, start + 30d, d3] where if (start + 45d) falls in the SAME
 *   calendar month as the 2nd installment, d3 moves to day 1 of the next calendar month;
 *   if it already falls in the next month, it is kept as-is.
 */
export function generateQuincenalDueDates(
  startDateIso: string,
  installmentCount: number,
  intervalDays = 15
): string[] {
  const count = Math.max(1, Math.min(3, Math.round(installmentCount)));
  const d1 = addDaysToIsoDate(startDateIso, intervalDays);
  if (count === 1) return [d1];
  const d2 = addDaysToIsoDate(startDateIso, intervalDays * 2);
  if (count === 2) return [d1, d2];
  const d3Candidate = addDaysToIsoDate(startDateIso, intervalDays * 3);
  if (d3Candidate.slice(0, 7) === d2.slice(0, 7)) {
    const [y, m] = d2.slice(0, 7).split('-').map(Number);
    const nextMonthFirst = new Date(Date.UTC(y, m, 1)); // m is 1-based -> 1st of next month
    const d3Adjusted = `${nextMonthFirst.getUTCFullYear()}-${String(nextMonthFirst.getUTCMonth() + 1).padStart(2, '0')}-01`;
    return [d1, d2, d3Adjusted];
  }
  return [d1, d2, d3Candidate];
}

/**
 * Dynamic simple surcharge by installment count (1/2/3 cuotas every 15 days):
 *   recargo = recargo_base + inflacion_mensual * factor_cuotas (+5% if inflacion_mensual > 10%)
 * At default INFLACION_MENSUAL_BCV = 0.037 (3.7%):
 *   - 1 cuota  (15 días): 6.3% + 3.7%*1 = 10.0% (1000 bps)
 *   - 2 cuotas (30 días): 10.6% + 3.7%*2 = 18.0% (1800 bps)
 *   - 3 cuotas (45 días): 14.9% + 3.7%*3 = 26.0% (2600 bps)
 * Always applied as simple surcharge on principal (never compound interest).
 */
export function computeInstallmentSurchargeBps(
  installmentCount: number,
  ruleVersion?: Partial<CreditRuleVersion>
): {
  feeBps: number;
  baseBps: number;
  inflationBps: number;
  highInflationBoostBps: number;
  monthlyInflationRate: number;
} {
  const k = (installmentCount <= 1 ? 1 : installmentCount === 2 ? 2 : 3) as 1 | 2 | 3;
  const baseMap = ruleVersion?.installmentFeeBaseBps ?? { 1: 630, 2: 1060, 3: 1490 };
  const factorMap = ruleVersion?.installmentInflationFactor ?? { 1: 1, 2: 2, 3: 3 };
  const monthlyInflationRate =
    typeof ruleVersion?.bcvMonthlyInflationRate === 'number' && Number.isFinite(ruleVersion.bcvMonthlyInflationRate)
      ? Math.max(0, ruleVersion.bcvMonthlyInflationRate)
      : INFLACION_MENSUAL_BCV;
  const highThreshold = ruleVersion?.highInflationThreshold ?? 0.1;
  const highExtraBps = ruleVersion?.highInflationExtraBps ?? 500;

  const baseBps = baseMap[k] ?? (k === 1 ? 630 : k === 2 ? 1060 : 1490);
  const factor = factorMap[k] ?? k;
  const inflationBps = Math.round(monthlyInflationRate * 10000 * factor);
  const highInflationBoostBps = monthlyInflationRate > highThreshold ? highExtraBps : 0;
  const feeBps = baseBps + inflationBps + highInflationBoostBps;

  return {
    feeBps,
    baseBps,
    inflationBps,
    highInflationBoostBps,
    monthlyInflationRate,
  };
}

/**
 * Mora calculated ONLY on the unpaid overdue installment (never on total contract principal),
 * accumulating per 15-day period (0.5%–1% per 15 days; default 0.75% = 75 bps), NOT daily.
 */
export function computeInstallmentLateFeeCents(params: {
  overdueInstallmentRemainingCents: number;
  dueDateIso: string;
  todayIso: string;
  lateFeeRatePer15DaysBps?: number;
  periodDays?: number;
}): {
  overdueDays: number;
  periods: number;
  appliedLateFeeBps: number;
  lateFeeCents: number;
} {
  const {
    overdueInstallmentRemainingCents,
    dueDateIso,
    todayIso,
    lateFeeRatePer15DaysBps = 75,
    periodDays = 15,
  } = params;
  if (overdueInstallmentRemainingCents <= 0) {
    return { overdueDays: 0, periods: 0, appliedLateFeeBps: 0, lateFeeCents: 0 };
  }
  const dueMs = Date.parse(`${dueDateIso.slice(0, 10)}T00:00:00Z`);
  const todayMs = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(dueMs) || !Number.isFinite(todayMs)) {
    return { overdueDays: 0, periods: 0, appliedLateFeeBps: 0, lateFeeCents: 0 };
  }
  const overdueDays = Math.floor((todayMs - dueMs) / 86_400_000);
  if (overdueDays <= 0) {
    return { overdueDays: 0, periods: 0, appliedLateFeeBps: 0, lateFeeCents: 0 };
  }
  const periods = Math.ceil(overdueDays / periodDays);
  const appliedLateFeeBps = lateFeeRatePer15DaysBps * periods;
  const lateFeeCents = computeFeeCents(overdueInstallmentRemainingCents, appliedLateFeeBps);
  return { overdueDays, periods, appliedLateFeeBps, lateFeeCents };
}

export interface CreditOriginationInput {
  contractId: string;
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  serviceModality: ServiceModality;
  servicePeriodKey: string;
  cashPriceCents: number;
  bonusAppliedCents?: number; // Rule 1B-A optional promotional discount
  installmentCount: number;
  dueDates: string[]; // Explicit YYYY-MM-DD dates
  existingActiveInstallments: CreditInstallment[];
  existingContracts: CreditContract[];
  gymCurrentExposureCents: number;
  acceptedByCustomerAt: string;
  createdBy: string;
  nowIso?: string;
}

export interface CreditOriginationResult {
  contract: CreditContract;
  installments: CreditInstallment[];
  updatedProfile: CreditProfile;
  globalExposureAlert: boolean;
}

export function extractYearMonth(isoDate: string): string {
  const m = isoDate.match(/^(\d{4}-\d{2})-\d{2}$/);
  if (!m) {
    throw new Error(`Fecha de vencimiento inválida (use YYYY-MM-DD): ${isoDate}`);
  }
  return m[1];
}

function addOneMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 1)); // m is already 1-based, so Date.UTC(y, m, 1) is 1st of next month
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function daysInYearMonth(yearMonth: string): number {
  const [y, m] = yearMonth.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Rule 1B-C: App assigns the month; client ONLY chooses the days.
 * - If >= 10 days remain in current month, candidate month = current month; else next month.
 * - Max 3 installments per calendar month per client. If candidate month lacks room for the full plan,
 *   the entire plan moves to the next month.
 * - Days must be distinct, in ascending order, and starting from tomorrow (if current month).
 */
export function assignInstallmentMonthAndDays(params: {
  todayIso: string; // YYYY-MM-DD
  installmentCount: number;
  existingActiveInstallments: CreditInstallment[];
  maxPerCalendarMonth?: number;
}): {
  assignedMonth: string; // YYYY-MM
  minDay: number;
  maxDay: number;
  validDays: number[];
  suggestedDates: string[];
  shiftedForCapacity: boolean;
} {
  const { todayIso, installmentCount, existingActiveInstallments } = params;
  const maxPerMonth = Math.min(3, params.maxPerCalendarMonth ?? 3);
  const [y, m, day] = todayIso.split('-').map(Number);
  const currentYm = `${y}-${String(m).padStart(2, '0')}`;
  const totalDaysCur = daysInYearMonth(currentYm);
  const daysRemaining = totalDaysCur - day;

  let assignedMonth = daysRemaining >= 10 ? currentYm : addOneMonth(currentYm);
  let shiftedForCapacity = false;

  const countInMonth = (ym: string) =>
    existingActiveInstallments.filter(
      (i) => i.status !== 'pagada' && i.remainingUsdCents > 0 && i.dueMonth === ym
    ).length;

  // Find first month with enough room for the ENTIRE plan (up to 6 months ahead safety)
  for (let guard = 0; guard < 6; guard++) {
    if (countInMonth(assignedMonth) + installmentCount <= maxPerMonth) break;
    assignedMonth = addOneMonth(assignedMonth);
    shiftedForCapacity = true;
  }

  const isCurrent = assignedMonth === currentYm;
  const minDay = isCurrent ? Math.min(totalDaysCur, day + 1) : 1;
  const maxDay = daysInYearMonth(assignedMonth);
  const validDays: number[] = [];
  for (let d = minDay; d <= maxDay; d++) validDays.push(d);

  // Propose evenly spaced distinct days inside [minDay, maxDay]
  const suggestedDays: number[] = [];
  const span = Math.max(1, maxDay - minDay);
  for (let i = 0; i < installmentCount; i++) {
    const raw =
      installmentCount === 1
        ? Math.min(maxDay, minDay + Math.min(5, Math.floor(span / 2)))
        : Math.round(minDay + (span * i) / (installmentCount - 1));
    const candidate = Math.max(minDay, Math.min(maxDay, raw));
    const prev = suggestedDays[suggestedDays.length - 1] ?? minDay - 1;
    suggestedDays.push(Math.min(maxDay, Math.max(prev + 1, candidate)));
  }

  const suggestedDates = suggestedDays.map(
    (d) => `${assignedMonth}-${String(d).padStart(2, '0')}`
  );

  return {
    assignedMonth,
    minDay,
    maxDay,
    validDays,
    suggestedDates,
    shiftedForCapacity,
  };
}

export const DEFAULT_DOWN_PAYMENT_PERCENT: Record<CreditProfile['tierId'], number> = {
  bronce: 60,
  plata: 50,
  oro: 40,
  platino: 30,
};

export function getTierDownPaymentPercent(
  tierId: CreditProfile['tierId'],
  ruleVersion?: CreditRuleVersion | null
): number {
  const configured = ruleVersion?.tiers?.[tierId]?.downPaymentPercent;
  if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 0 && configured <= 95) {
    return Math.round(configured);
  }
  return DEFAULT_DOWN_PAYMENT_PERCENT[tierId] ?? 60;
}

/**
 * Exact integer-cent down payment breakdown:
 * 1) Deduct optional gift bonus first (max 50% of cashPriceCents)
 * 2) Compute mandatory down payment on what remains after bonus (Bronce 60%, Plata 50%, Oro 40%, Platino 30%)
 * 3) Financed principal = remainder after down payment
 * 4) Surcharge applies ONLY to financedPrincipalCents (never to the down payment)
 */
export function computeDownPaymentBreakdown(params: {
  cashPriceCents: number;
  bonusAppliedCents?: number;
  tierId: CreditProfile['tierId'];
  installmentCount: number;
  ruleVersion: CreditRuleVersion;
  dueDates: string[];
}): {
  cashPriceCents: number;
  bonusAppliedCents: number;
  netAfterBonusCents: number;
  downPaymentPercent: number;
  downPaymentCents: number;
  financedPrincipalCents: number;
  financingFeeBps: number;
  financingFeeCents: number;
  totalFinancedCents: number;
  totalCustomerPayableCents: number;
  installments: { installmentNumber: number; dueDate: string; dueMonth: string; amountUsdCents: number }[];
} {
  const { cashPriceCents, tierId, installmentCount, ruleVersion, dueDates } = params;
  if (!Number.isInteger(cashPriceCents) || cashPriceCents <= 0) {
    throw new Error('El precio de contado debe ser mayor a $0.00.');
  }
  if (installmentCount < 1 || installmentCount > ruleVersion.maxInstallmentsPerCredit || installmentCount > 3) {
    throw new Error(`Cada financiamiento admite como máximo ${Math.min(3, ruleVersion.maxInstallmentsPerCredit)} cuotas.`);
  }
  if (dueDates.length !== installmentCount) {
    throw new Error('Debes indicar una fecha de vencimiento explícita por cada cuota.');
  }

  const maxPct = ruleVersion.bonusMaxCoveragePercent ?? 50;
  const maxBonus = Math.floor((cashPriceCents * maxPct) / 100);
  const bonusAppliedCents = Math.max(0, Math.min(maxBonus, Math.round(params.bonusAppliedCents || 0)));
  const netAfterBonusCents = Math.max(0, cashPriceCents - bonusAppliedCents);

  const downPaymentPercent = getTierDownPaymentPercent(tierId, ruleVersion);
  const downPaymentCents = Math.round((netAfterBonusCents * downPaymentPercent) / 100);
  const financedPrincipalCents = Math.max(0, netAfterBonusCents - downPaymentCents);

  const { feeBps } = computeInstallmentSurchargeBps(installmentCount, ruleVersion);
  const financingFeeCents = financedPrincipalCents > 0 ? computeFeeCents(financedPrincipalCents, feeBps) : 0;
  const totalFinancedCents = financedPrincipalCents + financingFeeCents;
  const totalCustomerPayableCents = downPaymentCents + totalFinancedCents;
  const amounts = totalFinancedCents > 0
    ? splitInstallmentsExact(totalFinancedCents, installmentCount)
    : Array.from({ length: installmentCount }, () => 0);

  return {
    cashPriceCents,
    bonusAppliedCents,
    netAfterBonusCents,
    downPaymentPercent,
    downPaymentCents,
    financedPrincipalCents,
    financingFeeBps: feeBps,
    financingFeeCents,
    totalFinancedCents,
    totalCustomerPayableCents,
    installments: amounts.map((amountUsdCents, idx) => ({
      installmentNumber: idx + 1,
      dueDate: dueDates[idx],
      dueMonth: extractYearMonth(dueDates[idx]),
      amountUsdCents,
    })),
  };
}

export function previewCreditPlan(params: {
  cashPriceCents: number;
  bonusAppliedCents?: number;
  tierId: CreditProfile['tierId'];
  installmentCount: number;
  ruleVersion: CreditRuleVersion;
  dueDates: string[];
  includeDownPayment?: boolean;
}): {
  cashPriceCents: number;
  bonusAppliedCents: number;
  netPrincipalCents: number;
  downPaymentPercent: number;
  downPaymentCents: number;
  financedPrincipalCents: number;
  financingFeeBps: number;
  financingFeeCents: number;
  totalFinancedCents: number;
  totalCustomerPayableCents: number;
  installments: { installmentNumber: number; dueDate: string; dueMonth: string; amountUsdCents: number }[];
} {
  if (params.includeDownPayment) {
    const bd = computeDownPaymentBreakdown(params);
    return {
      cashPriceCents: bd.cashPriceCents,
      bonusAppliedCents: bd.bonusAppliedCents,
      netPrincipalCents: bd.netAfterBonusCents,
      downPaymentPercent: bd.downPaymentPercent,
      downPaymentCents: bd.downPaymentCents,
      financedPrincipalCents: bd.financedPrincipalCents,
      financingFeeBps: bd.financingFeeBps,
      financingFeeCents: bd.financingFeeCents,
      totalFinancedCents: bd.totalFinancedCents,
      totalCustomerPayableCents: bd.totalCustomerPayableCents,
      installments: bd.installments,
    };
  }

  const { cashPriceCents, installmentCount, ruleVersion, dueDates } = params;
  if (!Number.isInteger(cashPriceCents) || cashPriceCents <= 0) {
    throw new Error('El precio de contado debe ser mayor a $0.00.');
  }
  if (installmentCount < 1 || installmentCount > ruleVersion.maxInstallmentsPerCredit || installmentCount > 3) {
    throw new Error(`Cada financiamiento admite como máximo ${Math.min(3, ruleVersion.maxInstallmentsPerCredit)} cuotas.`);
  }
  if (dueDates.length !== installmentCount) {
    throw new Error('Debes indicar una fecha de vencimiento explícita por cada cuota.');
  }

  const maxPct = ruleVersion.bonusMaxCoveragePercent ?? 50;
  const maxBonus = Math.floor((cashPriceCents * maxPct) / 100);
  const bonusAppliedCents = Math.max(0, Math.min(maxBonus, Math.round(params.bonusAppliedCents || 0)));
  const netPrincipalCents = Math.max(1, cashPriceCents - bonusAppliedCents);

  const { feeBps } = computeInstallmentSurchargeBps(installmentCount, ruleVersion);
  const feeCents = computeFeeCents(netPrincipalCents, feeBps);
  const totalFinancedCents = netPrincipalCents + feeCents;
  const amounts = splitInstallmentsExact(totalFinancedCents, installmentCount);

  return {
    cashPriceCents,
    bonusAppliedCents,
    netPrincipalCents,
    downPaymentPercent: 0,
    downPaymentCents: 0,
    financedPrincipalCents: netPrincipalCents,
    financingFeeBps: feeBps,
    financingFeeCents: feeCents,
    totalFinancedCents,
    totalCustomerPayableCents: totalFinancedCents,
    installments: amounts.map((amountUsdCents, idx) => ({
      installmentNumber: idx + 1,
      dueDate: dueDates[idx],
      dueMonth: extractYearMonth(dueDates[idx]),
      amountUsdCents,
    })),
  };
}

export function originateCredit(input: CreditOriginationInput): CreditOriginationResult {
  const {
    contractId,
    profile,
    ruleVersion,
    serviceModality,
    servicePeriodKey,
    cashPriceCents,
    bonusAppliedCents = 0,
    installmentCount,
    dueDates,
    existingActiveInstallments,
    existingContracts,
    gymCurrentExposureCents,
    acceptedByCustomerAt,
    createdBy,
  } = input;
  const now = input.nowIso || new Date().toISOString();

  if (!ruleVersion.albaCreditEnabled) {
    throw new Error('Alba Credit está deshabilitado temporalmente por feature flag.');
  }
  if (profile.status === 'bloqueado' || profile.status === 'suspendido') {
    throw new Error(`La cuenta de crédito está en estado "${profile.status}".`);
  }

  // 1. Block if any active installment is overdue (Rule 1B-B)
  const hasOverdue = existingActiveInstallments.some(
    (inst) => inst.status === 'vencida' && inst.remainingUsdCents > 0
  );
  if (hasOverdue) {
    throw new Error('No se puede aprobar un nuevo crédito mientras exista una cuota vencida sin regularizar.');
  }

  // 2. Prevent double financing of the same service/period (Rule 1B-B)
  const duplicatePeriod = existingContracts.some(
    (c) => c.servicePeriodKey === servicePeriodKey && c.status !== 'cancelado'
  );
  if (duplicatePeriod) {
    throw new Error(`El período de servicio "${servicePeriodKey}" ya fue financiado anteriormente.`);
  }

  // 3. Validate distinct ascending due dates
  for (let i = 1; i < dueDates.length; i++) {
    if (dueDates[i] <= dueDates[i - 1]) {
      throw new Error('Las fechas de las cuotas deben ser días distintos y en orden ascendente.');
    }
  }

  // 4. Calculate exact plan using frozen rule version (bonus deducted BEFORE fee per 1B-B)
  const plan = previewCreditPlan({
    cashPriceCents,
    bonusAppliedCents,
    tierId: profile.tierId,
    installmentCount,
    ruleVersion,
    dueDates,
  });

  // Rule 1B-B: NO individual tier limit block! Gift bonus does NOT limit credit requests.
  // Global exposure threshold only alerts the owner, never blocks origination.
  const globalExposureAlert =
    gymCurrentExposureCents + plan.totalFinancedCents > ruleVersion.globalExposureLimitCents;

  // 5. Enforce max 3 installments maturing in ANY single calendar month across ALL active contracts
  const maxPerMonth = Math.min(3, ruleVersion.maxInstallmentsPerCalendarMonth);
  const monthCounts: Record<string, number> = {};
  for (const inst of existingActiveInstallments) {
    if (inst.status !== 'pagada' && inst.remainingUsdCents > 0) {
      monthCounts[inst.dueMonth] = (monthCounts[inst.dueMonth] || 0) + 1;
    }
  }
  for (const planned of plan.installments) {
    const nextCount = (monthCounts[planned.dueMonth] || 0) + 1;
    if (nextCount > maxPerMonth) {
      throw new Error(
        `Límite mensual excedido: no se puede programar una 4ta cuota venciendo en ${planned.dueMonth} (máximo ${maxPerMonth} cuotas/mes sumando todos los créditos activos).`
      );
    }
    monthCounts[planned.dueMonth] = nextCount;
  }

  const contract: CreditContract = {
    id: contractId,
    customerId: profile.customerId,
    customerName: profile.customerName,
    serviceModality,
    servicePeriodKey,
    cashPriceCents: plan.cashPriceCents,
    bonusAppliedCents: plan.bonusAppliedCents,
    tierId: profile.tierId,
    ruleVersionId: ruleVersion.versionId,
    financingFeeBpsApplied: plan.financingFeeBps,
    financingFeeCents: plan.financingFeeCents,
    totalFinancedCents: plan.totalFinancedCents,
    paidUsdCents: 0,
    remainingUsdCents: plan.totalFinancedCents,
    installmentCount,
    bcvPolicySnapshot: ruleVersion.bcvPolicyDescription,
    contractVersion: `alba-credit-${ruleVersion.versionId}`,
    acceptedByCustomerAt,
    status: 'activo',
    createdBy,
    createdAt: now,
  };

  const installments: CreditInstallment[] = plan.installments.map((p) => ({
    id: `${contractId}_I${p.installmentNumber}`,
    contractId,
    customerId: profile.customerId,
    installmentNumber: p.installmentNumber,
    totalInstallments: installmentCount,
    dueDate: p.dueDate,
    dueMonth: p.dueMonth,
    amountUsdCents: p.amountUsdCents,
    paidUsdCents: 0,
    remainingUsdCents: p.amountUsdCents,
    status: p.installmentNumber === 1 ? 'pendiente' : 'proxima',
    paidAt: null,
    confirmedRateBcv: null,
    confirmedRateDate: null,
    confirmedAmountVesCents: null,
  }));

  const prevBonus =
    typeof profile.bonusBalanceCents === 'number'
      ? profile.bonusBalanceCents
      : profile.creditLimitCents;
  const nextBonus = Math.max(0, prevBonus - plan.bonusAppliedCents);
  const nextUsed = profile.usedCreditCents + plan.totalFinancedCents;
  const updatedProfile: CreditProfile = {
    ...profile,
    usedCreditCents: nextUsed,
    bonusBalanceCents: nextBonus,
    bonusDepletedAt: nextBonus === 0 && !profile.bonusDepletedAt ? now : profile.bonusDepletedAt ?? null,
    availableCreditCents: nextBonus,
    lastReviewedAt: now,
  };

  return { contract, installments, updatedProfile, globalExposureAlert };
}

/**
 * Applies a confirmed USD payment (full, early, or partial) to an installment and its contract.
 * Never charges interest on interest or capitalizes overdue fees.
 */
export function applyConfirmedInstallmentPayment(params: {
  contract: CreditContract;
  installment: CreditInstallment;
  confirmedUsdCents: number;
  confirmedRateBcv: number;
  confirmedRateDate: string;
  confirmedAmountVesCents: number;
  paidAtIso: string;
}): {
  updatedInstallment: CreditInstallment;
  updatedContract: CreditContract;
  isPartial: boolean;
  isEarly: boolean;
  wasOnTime: boolean;
  contractCompleted: boolean;
} {
  const {
    contract,
    installment,
    confirmedUsdCents,
    confirmedRateBcv,
    confirmedRateDate,
    confirmedAmountVesCents,
    paidAtIso,
  } = params;

  if (!Number.isInteger(confirmedUsdCents) || confirmedUsdCents <= 0) {
    throw new Error('El monto confirmado en USD debe ser mayor a $0.00.');
  }
  if (confirmedUsdCents > installment.remainingUsdCents) {
    throw new Error('El monto confirmado supera el saldo pendiente de la cuota.');
  }

  const nextInstRemaining = installment.remainingUsdCents - confirmedUsdCents;
  const nextInstPaid = installment.paidUsdCents + confirmedUsdCents;
  const isPartial = nextInstRemaining > 0;
  const paidDateOnly = paidAtIso.slice(0, 10);
  const wasOnTime = paidDateOnly <= installment.dueDate;
  const isEarly = paidDateOnly < installment.dueDate;

  const updatedInstallment: CreditInstallment = {
    ...installment,
    paidUsdCents: nextInstPaid,
    remainingUsdCents: nextInstRemaining,
    status: isPartial ? 'pendiente' : 'pagada',
    paidAt: isPartial ? installment.paidAt ?? null : paidAtIso,
    confirmedRateBcv,
    confirmedRateDate,
    confirmedAmountVesCents: (installment.confirmedAmountVesCents || 0) + confirmedAmountVesCents,
  };

  const nextContractPaid = contract.paidUsdCents + confirmedUsdCents;
  const nextContractRemaining = Math.max(0, contract.remainingUsdCents - confirmedUsdCents);
  const contractCompleted = nextContractRemaining === 0;

  const updatedContract: CreditContract = {
    ...contract,
    paidUsdCents: nextContractPaid,
    remainingUsdCents: nextContractRemaining,
    status: contractCompleted ? 'saldado' : contract.status,
  };

  return {
    updatedInstallment,
    updatedContract,
    isPartial,
    isEarly,
    wasOnTime,
    contractCompleted,
  };
}
