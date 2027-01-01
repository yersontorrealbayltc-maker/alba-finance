import type { CreditProfile, CreditRuleVersion, CreditTierId } from './types';

const TIER_ORDER: CreditTierId[] = ['bronce', 'plata', 'oro', 'platino'];

export function createInitialCreditProfile(params: {
  customerId: string;
  customerName: string;
  customerEmail: string;
  ruleVersion: CreditRuleVersion;
  nowIso?: string;
}): CreditProfile {
  const now = params.nowIso || new Date().toISOString();
  const baseBonus = params.ruleVersion.tiers.bronce.creditLimitCents; // $6.00 gift bonus
  return {
    customerId: params.customerId,
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    tierId: 'bronce',
    points: 0,
    creditLimitCents: baseBonus,
    usedCreditCents: 0,
    availableCreditCents: baseBonus,
    bonusBalanceCents: baseBonus,
    bonusReservedCents: 0,
    bonusDepletedAt: null,
    lastLateAt: null,
    pointsHistory: [],
    status: 'activo',
    punctualPayments: 0,
    latePayments: 0,
    completedCredits: 0,
    lastReviewedAt: now,
  };
}

export function getEffectiveFinancingFeeBps(
  tierId: CreditTierId,
  ruleVersion: CreditRuleVersion
): number {
  if (ruleVersion.environmentMode === 'produccion' && !ruleVersion.financingFeesLegalApproved) {
    return 0;
  }
  return ruleVersion.tiers[tierId]?.financingFeeBps ?? 0;
}

/**
 * Rule 1B-A: Computes effective available Gift Bonus balance (cents),
 * including Platino 90-day $6 regeneration once depleted to $0 without overdue installments.
 */
export function getEffectiveBonusBalanceCents(params: {
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  hasOverdueInstallments?: boolean;
  nowIso?: string;
}): { availableBonusCents: number; regenerated: boolean } {
  const { profile, ruleVersion, hasOverdueInstallments = false } = params;
  const nowMs = new Date(params.nowIso || new Date().toISOString()).getTime();
  const rawBalance =
    typeof profile.bonusBalanceCents === 'number'
      ? profile.bonusBalanceCents
      : profile.creditLimitCents ?? ruleVersion.tiers[profile.tierId]?.creditLimitCents ?? 600;
  const reserved = Math.max(0, Number(profile.bonusReservedCents || 0));

  // Platino regeneration: 90 days after reaching $0, without overdue installments -> +$6 (600c)
  if (
    profile.tierId === 'platino' &&
    rawBalance === 0 &&
    reserved === 0 &&
    !hasOverdueInstallments &&
    profile.bonusDepletedAt
  ) {
    const depletedMs = new Date(profile.bonusDepletedAt).getTime();
    const regenDays = ruleVersion.platinumRegenDays ?? 90;
    const regenCents = ruleVersion.platinumRegenCents ?? 600;
    if (Number.isFinite(depletedMs) && (nowMs - depletedMs) / 86400000 >= regenDays) {
      return { availableBonusCents: regenCents, regenerated: true };
    }
  }

  return { availableBonusCents: Math.max(0, rawBalance - reserved), regenerated: false };
}

/**
 * Rule 1B-A Protections 1 & 2:
 * - Protection 1: Bonus covers at most 50% (configurable) of each purchase or payment.
 * - Protection 2: Gym monthly bonus budget (default 10% of previous month's real income).
 */
export function computeMaxUsableBonusCents(params: {
  amountCents: number;
  availableBonusCents: number;
  maxCoveragePercent?: number;
  monthlyBudgetRemainingCents?: number | null;
}): { maxUsableCents: number; budgetExhausted: boolean } {
  const maxPct = Math.max(0, Math.min(100, params.maxCoveragePercent ?? 50));
  const capByOrder = Math.floor((Math.max(0, params.amountCents) * maxPct) / 100);
  const byClient = Math.min(Math.max(0, params.availableBonusCents), capByOrder);

  if (typeof params.monthlyBudgetRemainingCents === 'number') {
    const budgetRem = Math.max(0, params.monthlyBudgetRemainingCents);
    if (budgetRem <= 0 && byClient > 0) {
      return { maxUsableCents: 0, budgetExhausted: true };
    }
    return {
      maxUsableCents: Math.min(byClient, budgetRem),
      budgetExhausted: budgetRem < byClient,
    };
  }

  return { maxUsableCents: byClient, budgetExhausted: false };
}

/**
 * Rule 1B-D: Automatic tier progression:
 * Bronce 0 pts ($6), Plata 30 pts ($9), Oro 100 pts ($18), Platino 220 pts ($27).
 * No late payments in the last 90 days to upgrade.
 */
export function evaluateTierProgression(
  profile: CreditProfile,
  ruleVersion: CreditRuleVersion,
  nowIso?: string
): CreditTierId {
  if (profile.status === 'bloqueado' || profile.status === 'suspendido') {
    return 'bronce';
  }
  const nowMs = new Date(nowIso || new Date().toISOString()).getTime();
  const noLateDays = ruleVersion.noLateDaysForUpgrade ?? 90;
  const hasRecentLate = Boolean(
    profile.lastLateAt && (nowMs - new Date(profile.lastLateAt).getTime()) / 86400000 < noLateDays
  );

  let eligible: CreditTierId = 'bronce';
  for (const tierId of TIER_ORDER) {
    const rule = ruleVersion.tiers[tierId];
    if (profile.points >= rule.minPointsRequired) {
      eligible = tierId;
    }
  }

  // If user had a late payment in the last 90 days, cannot upgrade above current tier
  if (hasRecentLate && TIER_ORDER.indexOf(eligible) > TIER_ORDER.indexOf(profile.tierId)) {
    return profile.tierId;
  }
  return eligible;
}

/**
 * Rule 1B-D: Updates points, tier, and non-stacking gift bonus ONLY on confirmed real-money payments.
 * - 1 point per $1 real cash paid on time (bonus NEVER gives points).
 * - +5 points for completed plan with no late payments.
 * - -10 points for a late payment (min 0).
 * - On tier upgrade, bonus becomes Math.max(currentBonus, newTierBonus) — never stacks.
 */
export function applyConfirmedPaymentToProfile(params: {
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  paidUsdCents: number; // Real money confirmed ONLY (excludes gift bonus)
  wasOnTime: boolean;
  wasEarly: boolean;
  contractCompleted: boolean;
  nowIso?: string;
}): CreditProfile {
  const { profile, ruleVersion, paidUsdCents, wasOnTime, contractCompleted } = params;
  const now = params.nowIso || new Date().toISOString();

  const nextUsed = Math.max(0, profile.usedCreditCents - paidUsdCents);
  const ptsPerDollar = ruleVersion.pointsPerDollarPaid ?? 1;
  const planCompletedPts = ruleVersion.bonusPointsPlanCompleted ?? 5;
  const latePenalty = ruleVersion.penaltyPointsLate ?? 10;

  let pointsDelta = 0;
  let reason = '';
  if (wasOnTime) {
    const dollarPts = Math.floor(Math.max(0, paidUsdCents) / 100) * ptsPerDollar;
    pointsDelta = dollarPts + (contractCompleted ? planCompletedPts : 0);
    reason = contractCompleted
      ? `Pago puntual ($${(paidUsdCents / 100).toFixed(2)}) + plan completado`
      : `Pago puntual ($${(paidUsdCents / 100).toFixed(2)})`;
  } else {
    pointsDelta = -latePenalty;
    reason = 'Pago con atraso (-10 pts)';
  }

  const nextPoints = Math.max(0, profile.points + pointsDelta);
  const nextPunctual = wasOnTime ? profile.punctualPayments + 1 : profile.punctualPayments;
  const nextLate = wasOnTime ? profile.latePayments : profile.latePayments + 1;
  const nextCompleted = contractCompleted ? profile.completedCredits + 1 : profile.completedCredits;
  const nextLastLateAt = wasOnTime ? profile.lastLateAt ?? null : now;

  const draft: CreditProfile = {
    ...profile,
    points: nextPoints,
    usedCreditCents: nextUsed,
    punctualPayments: nextPunctual,
    latePayments: nextLate,
    completedCredits: nextCompleted,
    lastLateAt: nextLastLateAt,
    lastReviewedAt: now,
  };

  const prevTier = profile.tierId;
  const nextTier = evaluateTierProgression(draft, ruleVersion, now);
  const curBonus =
    typeof profile.bonusBalanceCents === 'number'
      ? profile.bonusBalanceCents
      : profile.creditLimitCents ?? ruleVersion.tiers[prevTier].creditLimitCents;

  // Rule 1B-A: Non-stacking bonus upgrade: Math.max(remainingBonus, newTierBonus)
  const upgraded = TIER_ORDER.indexOf(nextTier) > TIER_ORDER.indexOf(prevTier);
  const nextBonus = upgraded ? Math.max(curBonus, ruleVersion.tiers[nextTier].creditLimitCents) : curBonus;

  const history = [
    ...(profile.pointsHistory || []).slice(-19),
    ...(pointsDelta !== 0 ? [{ delta: pointsDelta, reason, createdAt: now }] : []),
  ];

  return {
    ...draft,
    tierId: nextTier,
    creditLimitCents: ruleVersion.tiers[nextTier].creditLimitCents,
    bonusBalanceCents: nextBonus,
    availableCreditCents: nextBonus,
    pointsHistory: history,
  };
}
