import { computeFeeCents, splitInstallmentsExact } from './money';
import { getEffectiveFinancingFeeBps } from './levelsEngine';
import type {
  CreditContract,
  CreditInstallment,
  CreditProfile,
  CreditRuleVersion,
  ServiceModality,
} from './types';

export interface CreditOriginationInput {
  contractId: string;
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  serviceModality: ServiceModality;
  servicePeriodKey: string;
  cashPriceCents: number;
  installmentCount: number;
  dueDates: string[]; // Explicit YYYY-MM-DD dates accepted by client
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
}

export function extractYearMonth(isoDate: string): string {
  const m = isoDate.match(/^(\d{4}-\d{2})-\d{2}$/);
  if (!m) {
    throw new Error(`Fecha de vencimiento inválida (use YYYY-MM-DD): ${isoDate}`);
  }
  return m[1];
}

export function previewCreditPlan(params: {
  cashPriceCents: number;
  tierId: CreditProfile['tierId'];
  installmentCount: number;
  ruleVersion: CreditRuleVersion;
  dueDates: string[];
}): {
  cashPriceCents: number;
  financingFeeBps: number;
  financingFeeCents: number;
  totalFinancedCents: number;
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

  const feeBps = getEffectiveFinancingFeeBps(tierId, ruleVersion);
  const feeCents = computeFeeCents(cashPriceCents, feeBps);
  const totalFinancedCents = cashPriceCents + feeCents;
  const amounts = splitInstallmentsExact(totalFinancedCents, installmentCount);

  return {
    cashPriceCents,
    financingFeeBps: feeBps,
    financingFeeCents: feeCents,
    totalFinancedCents,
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

  // 1. Block if any active installment is overdue
  const hasOverdue = existingActiveInstallments.some(
    (inst) => inst.status === 'vencida' && inst.remainingUsdCents > 0
  );
  if (hasOverdue) {
    throw new Error('No se puede aprobar un nuevo crédito mientras exista una cuota vencida sin regularizar.');
  }

  // 2. Prevent double financing of the same service/period
  const duplicatePeriod = existingContracts.some(
    (c) => c.servicePeriodKey === servicePeriodKey && c.status !== 'cancelado'
  );
  if (duplicatePeriod) {
    throw new Error(`El período de servicio "${servicePeriodKey}" ya fue financiado anteriormente.`);
  }

  // 3. Calculate exact plan using frozen rule version
  const plan = previewCreditPlan({
    cashPriceCents,
    tierId: profile.tierId,
    installmentCount,
    ruleVersion,
    dueDates,
  });

  // 4. Enforce individual credit limit (availableCredit never negative)
  if (plan.totalFinancedCents > profile.availableCreditCents) {
    throw new Error(
      `Cupo insuficiente. Total financiado: $${(plan.totalFinancedCents / 100).toFixed(2)}, disponible: $${(
        profile.availableCreditCents / 100
      ).toFixed(2)}.`
    );
  }

  // 5. Enforce global gym exposure limit
  if (gymCurrentExposureCents + plan.totalFinancedCents > ruleVersion.globalExposureLimitCents) {
    throw new Error('Límite global de exposición crediticia del gimnasio alcanzado.');
  }

  // 6. Enforce max 3 installments maturing in ANY single calendar month across ALL active contracts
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

  const nextUsed = profile.usedCreditCents + plan.totalFinancedCents;
  const updatedProfile: CreditProfile = {
    ...profile,
    usedCreditCents: nextUsed,
    availableCreditCents: Math.max(0, profile.creditLimitCents - nextUsed),
    lastReviewedAt: now,
  };

  return { contract, installments, updatedProfile };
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
    throw new Error('El monto confirmado excede el saldo pendiente de la cuota.');
  }

  const nextInstPaid = installment.paidUsdCents + confirmedUsdCents;
  const nextInstRemaining = installment.remainingUsdCents - confirmedUsdCents;
  const isPartial = nextInstRemaining > 0;

  const paidDateOnly = paidAtIso.slice(0, 10);
  const wasOnTime = paidDateOnly <= installment.dueDate;
  const isEarly = paidDateOnly < installment.dueDate;

  const updatedInstallment: CreditInstallment = {
    ...installment,
    paidUsdCents: nextInstPaid,
    remainingUsdCents: nextInstRemaining,
    status: isPartial ? 'pendiente' : 'pagada',
    paidAt: isPartial ? installment.paidAt || null : paidAtIso,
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
