import type { CreditRuleVersion, CreditTierId, ServiceModality } from './types';
import { SERVICE_CASH_PRICES_CENTS } from './types';

export const TIER_POINTS_THRESHOLDS: Record<CreditTierId, number> = {
  bronce: 0,
  plata: 30,
  oro: 100,
  platino: 220,
};

/** Single source of truth: 2-installment surcharge BPS on financed principal (1 installment = half). */
export const DEFAULT_TWO_INSTALLMENT_SURCHARGE_BPS: Record<CreditTierId, number> = {
  bronce: 1000, // 10% (2 cuotas) -> 5% (1 cuota)
  plata: 800, // 8% (2 cuotas) -> 4% (1 cuota)
  oro: 600, // 6% (2 cuotas) -> 3% (1 cuota)
  platino: 500, // 5% (2 cuotas) -> 2.5% (1 cuota)
};

export const DEFAULT_DOWN_PAYMENT_PERCENT_BY_TIER: Record<CreditTierId, number> = {
  bronce: 60,
  plata: 50,
  oro: 40,
  platino: 30,
};

export const MEMBERSHIP_DURATION_DAYS: Record<ServiceModality, number> = {
  mensualidad: 30,
  semana: 7,
  sesion: 1, // 1 use (deducted on gym check-in)
};

export interface PlanInstallmentItem {
  installmentNumber: number;
  dayOffset: number;
  dueDate: string; // YYYY-MM-DD
  dueMonth: string; // YYYY-MM
  amountUsdCents: number;
}

export interface UnifiedPlanQuote {
  serviceModality: ServiceModality;
  tierId: CreditTierId;
  installmentCount: 1 | 2;
  cashPriceCents: number;
  bonusAppliedCents: number;
  netAfterBonusCents: number;
  downPaymentPercent: number;
  /** "Hoy pagas" */
  downPaymentCents: number;
  financedPrincipalCents: number;
  surchargeBps: number;
  /** "Solo $X más que de contado" */
  surchargeCents: number;
  /** "Luego" (financed principal + surcharge, split into 1 or 2 installments) */
  laterTotalCents: number;
  /** "Total" (Hoy pagas + Luego) */
  totalPayableCents: number;
  installments: PlanInstallmentItem[];
}

export function addCalendarDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function diffIsoDays(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

/**
 * Returns the tier's 2-installment surcharge BPS from editable ruleVersion (fallback to defaults).
 * For 1 installment, returns exact half.
 * Inflation formula is completely removed (USD debt is already settled at daily BCV rate).
 */
export function getTierSurchargeBps(
  tierId: CreditTierId,
  installmentCount: 1 | 2,
  ruleVersion?: Partial<CreditRuleVersion> | null
): number {
  const configured2x = ruleVersion?.tiers?.[tierId]?.financingFeeBps;
  const twoInstBps =
    typeof configured2x === 'number' && Number.isFinite(configured2x) && configured2x >= 0 && configured2x <= 5000
      ? Math.round(configured2x)
      : DEFAULT_TWO_INSTALLMENT_SURCHARGE_BPS[tierId] ?? 1000;
  return installmentCount === 1 ? Math.round(twoInstBps / 2) : twoInstBps;
}

export function getTierDownPaymentPct(
  tierId: CreditTierId,
  ruleVersion?: Partial<CreditRuleVersion> | null
): number {
  const configured = ruleVersion?.tiers?.[tierId]?.downPaymentPercent;
  if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 0 && configured <= 95) {
    return Math.round(configured);
  }
  return DEFAULT_DOWN_PAYMENT_PERCENT_BY_TIER[tierId] ?? 60;
}

/**
 * Fixed installment day offsets (no manual date picker, no 3 installments):
 * - Mensualidad: 1 cuota -> [14], 2 cuotas -> [14, 28]
 * - Semana: 1 cuota -> [7] (never 2 cuotas)
 * - Sesión: cash only (cannot be financed)
 */
export function getFixedInstallmentOffsets(serviceModality: ServiceModality, installmentCount: number): number[] {
  if (serviceModality === 'sesion') {
    throw new Error('La sesión es solo de contado y no admite financiamiento.');
  }
  if (serviceModality === 'semana') {
    if (installmentCount !== 1) {
      throw new Error('El plan semanal solo permite inicial + 1 cuota (día 7).');
    }
    return [7];
  }
  // mensualidad
  if (installmentCount === 1) return [14];
  if (installmentCount === 2) return [14, 28];
  throw new Error('La mensualidad solo permite 1 cuota (día 14) o 2 cuotas (días 14 y 28).');
}

export function computeUnifiedPlanQuote(params: {
  serviceModality: ServiceModality;
  tierId: CreditTierId;
  installmentCount: 1 | 2;
  startDateIso: string; // Caracas YYYY-MM-DD
  bonusRequestedCents?: number;
  cashPriceCentsOverride?: number;
  ruleVersion?: Partial<CreditRuleVersion> | null;
}): UnifiedPlanQuote {
  const { serviceModality, tierId, installmentCount, startDateIso, ruleVersion } = params;
  const offsets = getFixedInstallmentOffsets(serviceModality, installmentCount);
  const cashPriceCents = params.cashPriceCentsOverride ?? SERVICE_CASH_PRICES_CENTS[serviceModality];

  const maxBonusPct = ruleVersion?.bonusMaxCoveragePercent ?? 50;
  const maxBonusCents = Math.floor((cashPriceCents * maxBonusPct) / 100);
  const bonusAppliedCents = Math.max(0, Math.min(maxBonusCents, Math.round(params.bonusRequestedCents || 0)));
  const netAfterBonusCents = Math.max(0, cashPriceCents - bonusAppliedCents);

  const downPaymentPercent = getTierDownPaymentPct(tierId, ruleVersion);
  const downPaymentCents = Math.round((netAfterBonusCents * downPaymentPercent) / 100);
  const financedPrincipalCents = Math.max(0, netAfterBonusCents - downPaymentCents);

  const surchargeBps = getTierSurchargeBps(tierId, installmentCount, ruleVersion);
  const surchargeCents = financedPrincipalCents > 0 ? Math.round((financedPrincipalCents * surchargeBps) / 10000) : 0;
  const laterTotalCents = financedPrincipalCents + surchargeCents;
  const totalPayableCents = downPaymentCents + laterTotalCents;

  const baseAmt = Math.floor(laterTotalCents / offsets.length);
  const remainder = laterTotalCents - baseAmt * offsets.length;
  const installments: PlanInstallmentItem[] = offsets.map((dayOffset, idx) => {
    const dueDate = addCalendarDaysIso(startDateIso, dayOffset);
    return {
      installmentNumber: idx + 1,
      dayOffset,
      dueDate,
      dueMonth: dueDate.slice(0, 7),
      amountUsdCents: baseAmt + (idx === offsets.length - 1 ? remainder : 0),
    };
  });

  return {
    serviceModality,
    tierId,
    installmentCount,
    cashPriceCents,
    bonusAppliedCents,
    netAfterBonusCents,
    downPaymentPercent,
    downPaymentCents,
    financedPrincipalCents,
    surchargeBps,
    surchargeCents,
    laterTotalCents,
    totalPayableCents,
    installments,
  };
}

// =========================================================================
// MEMBERSHIP DAY COUNTING (Caracas time, renewal stacks from current endDate)
// =========================================================================

export interface MembershipState {
  plan: ServiceModality;
  startDate: string; // YYYY-MM-DD (Caracas)
  endDate: string; // YYYY-MM-DD (Caracas)
  totalDays: number; // 30 for mensualidad, 7 for semana, 1 for sesion
  usesRemaining?: number; // For sesion: starts at 1, decremented on gym check-in
  status: 'activa' | 'vencida' | 'usada';
  updatedAt: string;
}

export function computeActivatedMembership(params: {
  plan: ServiceModality;
  todayCaracasIso: string;
  existing?: MembershipState | null;
  nowIso?: string;
}): MembershipState {
  const { plan, todayCaracasIso, existing } = params;
  const now = params.nowIso || new Date().toISOString();

  if (plan === 'sesion') {
    const prevUses = existing?.plan === 'sesion' && existing.status === 'activa' ? Number(existing.usesRemaining || 0) : 0;
    return {
      plan: 'sesion',
      startDate: todayCaracasIso,
      endDate: todayCaracasIso,
      totalDays: 1,
      usesRemaining: prevUses + 1,
      status: 'activa',
      updatedAt: now,
    };
  }

  const durationDays = MEMBERSHIP_DURATION_DAYS[plan];
  // Early renewal stacks directly onto current endDate so the client loses 0 days!
  const hasActiveFutureEnd =
    existing &&
    existing.plan !== 'sesion' &&
    existing.endDate &&
    existing.endDate >= todayCaracasIso;
  const effectiveStart = hasActiveFutureEnd ? existing.endDate : todayCaracasIso;
  const newEndDate = addCalendarDaysIso(effectiveStart, durationDays);
  const startDate = hasActiveFutureEnd ? existing.startDate : todayCaracasIso;
  const totalDays = hasActiveFutureEnd ? Math.max(durationDays, diffIsoDays(startDate, newEndDate)) : durationDays;

  return {
    plan,
    startDate,
    endDate: newEndDate,
    totalDays,
    status: 'activa',
    updatedAt: now,
  };
}

export interface MembershipDisplayStatus {
  hasMembership: boolean;
  plan: ServiceModality | null;
  daysLeft: number;
  totalDays: number;
  usesRemaining: number;
  endDate: string | null;
  /** verde >7, ambar 3-7, rojo 0-2, gris vencido */
  color: 'green' | 'amber' | 'red' | 'gray';
  label: string;
  canRenew: boolean; // true from 5 days before expiry or when expired/none
}

export function evaluateMembershipDisplay(
  membership: MembershipState | null | undefined,
  todayCaracasIso: string
): MembershipDisplayStatus {
  if (!membership) {
    return {
      hasMembership: false,
      plan: null,
      daysLeft: 0,
      totalDays: 30,
      usesRemaining: 0,
      endDate: null,
      color: 'gray',
      label: 'Sin membresía activa',
      canRenew: true,
    };
  }

  if (membership.plan === 'sesion') {
    const uses = Math.max(0, Number(membership.usesRemaining ?? (membership.status === 'activa' ? 1 : 0)));
    return {
      hasMembership: uses > 0,
      plan: 'sesion',
      daysLeft: uses,
      totalDays: 1,
      usesRemaining: uses,
      endDate: membership.endDate,
      color: uses > 0 ? 'green' : 'gray',
      label: uses > 0 ? `${uses} sesión disponible` : 'Sesión usada',
      canRenew: true,
    };
  }

  const daysLeft = diffIsoDays(todayCaracasIso, membership.endDate);
  const totalDays = Math.max(1, membership.totalDays || MEMBERSHIP_DURATION_DAYS[membership.plan]);
  if (daysLeft < 0) {
    return {
      hasMembership: false,
      plan: membership.plan,
      daysLeft: 0,
      totalDays,
      usesRemaining: 0,
      endDate: membership.endDate,
      color: 'gray',
      label: 'Membresía vencida',
      canRenew: true,
    };
  }
  const color: MembershipDisplayStatus['color'] =
    daysLeft > 7 ? 'green' : daysLeft >= 3 ? 'amber' : 'red';
  return {
    hasMembership: true,
    plan: membership.plan,
    daysLeft,
    totalDays,
    usesRemaining: 0,
    endDate: membership.endDate,
    color,
    label: `Te quedan ${daysLeft} de ${totalDays} días`,
    canRenew: daysLeft <= 5,
  };
}

/**
 * Payment date validation:
 * - Future date (> reportDateCaracas) or > 3 days old (< reportDateCaracas - 3 days) flags manual owner review.
 */
export function evaluatePaymentDateFlag(paymentDateIso: string, reportDateCaracasIso: string): {
  requiresManualReview: boolean;
  flagReason: string | null;
} {
  const diff = diffIsoDays(reportDateCaracasIso, paymentDateIso);
  if (diff > 0) {
    return {
      requiresManualReview: true,
      flagReason: `Fecha de pago futura (${paymentDateIso} > hoy ${reportDateCaracasIso}). Requiere revisión del dueño.`,
    };
  }
  if (diff < -3) {
    return {
      requiresManualReview: true,
      flagReason: `Fecha de pago con más de 3 días de antigüedad (${Math.abs(diff)} días atrás). Requiere revisión del dueño.`,
    };
  }
  return { requiresManualReview: false, flagReason: null };
}
