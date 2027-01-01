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
    paidSinceDepletedCents: 0,
    grantedTiers: ['bronce'],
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
 * Computes Platino refill progress ($9 when ALL 3 conditions hold):
 * a) >= 180 days (6 months) since bonusDepletedAt ($0);
 * b) paidSinceDepletedCents >= 10800 ($108 = 6 mensualidades) paid on time in real money;
 * c) no overdue installments.
 */
export function getPlatinumRefillProgress(params: {
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  hasOverdueInstallments?: boolean;
  nowIso?: string;
}): {
  daysElapsed: number;
  daysRequired: number;
  daysRemaining: number;
  paidCents: number;
  paidRequiredCents: number;
  refillCents: number;
  eligibleDateIso: string | null;
  eligible: boolean;
} {
  const { profile, ruleVersion, hasOverdueInstallments = false } = params;
  const nowMs = new Date(params.nowIso || new Date().toISOString()).getTime();
  const daysRequired = ruleVersion.platinumRegenDays ?? 180;
  const paidRequiredCents = ruleVersion.platinumRegenMinPaidCents ?? 10800;
  const refillCents = ruleVersion.platinumRegenCents ?? 900;
  const paidCents = Math.max(0, Number(profile.paidSinceDepletedCents || 0));

  if (!profile.bonusDepletedAt) {
    return {
      daysElapsed: 0,
      daysRequired,
      daysRemaining: daysRequired,
      paidCents,
      paidRequiredCents,
      refillCents,
      eligibleDateIso: null,
      eligible: false,
    };
  }

  const depletedMs = new Date(profile.bonusDepletedAt).getTime();
  const daysElapsed = Number.isFinite(depletedMs) ? Math.max(0, Math.floor((nowMs - depletedMs) / 86400000)) : 0;
  const daysRemaining = Math.max(0, daysRequired - daysElapsed);
  const eligibleDateIso = Number.isFinite(depletedMs)
    ? new Date(depletedMs + daysRequired * 86400000).toISOString().slice(0, 10)
    : null;

  const rawBalance =
    typeof profile.bonusBalanceCents === 'number'
      ? profile.bonusBalanceCents
      : profile.creditLimitCents ?? ruleVersion.tiers[profile.tierId]?.creditLimitCents ?? 600;
  const reserved = Math.max(0, Number(profile.bonusReservedCents || 0));

  const eligible =
    profile.tierId === 'platino' &&
    rawBalance === 0 &&
    reserved === 0 &&
    !hasOverdueInstallments &&
    daysElapsed >= daysRequired &&
    paidCents >= paidRequiredCents;

  return {
    daysElapsed,
    daysRequired,
    daysRemaining,
    paidCents,
    paidRequiredCents,
    refillCents,
    eligibleDateIso,
    eligible,
  };
}

/**
 * Computes effective available Gift Bonus balance (cents),
 * including Platino $9 refill when ALL 3 conditions (6 months, $108 real cash on time, no overdue) are met.
 */
export function getEffectiveBonusBalanceCents(params: {
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  hasOverdueInstallments?: boolean;
  nowIso?: string;
}): { availableBonusCents: number; regenerated: boolean } {
  const { profile, ruleVersion, hasOverdueInstallments = false, nowIso } = params;
  const rawBalance =
    typeof profile.bonusBalanceCents === 'number'
      ? profile.bonusBalanceCents
      : profile.creditLimitCents ?? ruleVersion.tiers[profile.tierId]?.creditLimitCents ?? 600;
  const reserved = Math.max(0, Number(profile.bonusReservedCents || 0));

  const refill = getPlatinumRefillProgress({ profile, ruleVersion, hasOverdueInstallments, nowIso });
  if (refill.eligible) {
    return { availableBonusCents: refill.refillCents, regenerated: true };
  }

  return { availableBonusCents: Math.max(0, rawBalance - reserved), regenerated: false };
}

/**
 * Protections 1 & 2:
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
 * Automatic tier progression:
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

  if (hasRecentLate && TIER_ORDER.indexOf(eligible) > TIER_ORDER.indexOf(profile.tierId)) {
    return profile.tierId;
  }
  return eligible;
}

/**
 * Updates points, tier, grantedTiers[], paidSinceDepletedCents, and non-stacking gift bonus
 * ONLY on confirmed real-money payments.
 * - 1 point per $1 real cash paid on time (bonus NEVER gives points).
 * - +5 points for completed plan with no late payments.
 * - -10 points for a late payment (min 0).
 * - On tier upgrade, bonus becomes Math.max(currentBonus, newTierBonus) ONLY if tier is not in grantedTiers[].
 * - Tracks paidSinceDepletedCents when bonus is $0 and triggers Platino $9 refill once 6m + $108 + no overdue met.
 */
export function applyConfirmedPaymentToProfile(params: {
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  paidUsdCents: number; // Real money confirmed ONLY (excludes gift bonus)
  wasOnTime: boolean;
  wasEarly: boolean;
  contractCompleted: boolean;
  hasOverdueInstallments?: boolean;
  nowIso?: string;
}): CreditProfile {
  const { profile, ruleVersion, paidUsdCents, wasOnTime, contractCompleted, hasOverdueInstallments = false } = params;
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

  const curBonus =
    typeof profile.bonusBalanceCents === 'number'
      ? profile.bonusBalanceCents
      : profile.creditLimitCents ?? ruleVersion.tiers[profile.tierId].creditLimitCents;

  const prevGranted: CreditTierId[] = Array.isArray(profile.grantedTiers)
    ? [...profile.grantedTiers]
    : [profile.tierId];

  // Track real cash paid on time since bonus hit $0
  let nextPaidSinceDepleted = Math.max(0, Number(profile.paidSinceDepletedCents || 0));
  if (curBonus === 0 && profile.bonusDepletedAt && wasOnTime && paidUsdCents > 0) {
    nextPaidSinceDepleted += paidUsdCents;
  }

  const draft: CreditProfile = {
    ...profile,
    points: nextPoints,
    usedCreditCents: nextUsed,
    punctualPayments: nextPunctual,
    latePayments: nextLate,
    completedCredits: nextCompleted,
    lastLateAt: nextLastLateAt,
    paidSinceDepletedCents: nextPaidSinceDepleted,
    grantedTiers: prevGranted,
    lastReviewedAt: now,
  };

  const prevTier = profile.tierId;
  const nextTier = evaluateTierProgression(draft, ruleVersion, now);
  const upgraded = TIER_ORDER.indexOf(nextTier) > TIER_ORDER.indexOf(prevTier);

  let nextBonus = curBonus;
  let nextDepletedAt = profile.bonusDepletedAt ?? null;
  const nextGranted = [...prevGranted];

  // Non-stacking tier upgrade grant ONLY if nextTier was never granted before (grantedTiers guard)
  if (upgraded && !nextGranted.includes(nextTier)) {
    nextBonus = Math.max(curBonus, ruleVersion.tiers[nextTier].creditLimitCents);
    nextGranted.push(nextTier);
    if (nextBonus > 0) {
      nextDepletedAt = null;
      nextPaidSinceDepleted = 0;
    }
  } else if (nextTier === 'platino' && nextBonus === 0 && nextDepletedAt) {
    const refill = getPlatinumRefillProgress({
      profile: {
        ...draft,
        tierId: nextTier,
        bonusBalanceCents: nextBonus,
        bonusDepletedAt: nextDepletedAt,
        paidSinceDepletedCents: nextPaidSinceDepleted,
      },
      ruleVersion,
      hasOverdueInstallments,
      nowIso: now,
    });
    if (refill.eligible) {
      nextBonus = refill.refillCents;
      nextDepletedAt = null;
      nextPaidSinceDepleted = 0;
    }
  }

  const history = [
    ...(profile.pointsHistory || []).slice(-19),
    ...(pointsDelta !== 0 ? [{ delta: pointsDelta, reason, createdAt: now }] : []),
  ];

  return {
    ...draft,
    tierId: nextTier,
    creditLimitCents: ruleVersion.tiers[nextTier].creditLimitCents,
    bonusBalanceCents: nextBonus,
    bonusDepletedAt: nextDepletedAt,
    paidSinceDepletedCents: nextPaidSinceDepleted,
    grantedTiers: nextGranted,
    availableCreditCents: Math.max(0, nextBonus - Number(profile.bonusReservedCents || 0)),
    pointsHistory: history,
  };
}
