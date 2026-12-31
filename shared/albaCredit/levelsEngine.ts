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
  const baseTier = params.ruleVersion.tiers.bronce;
  return {
    customerId: params.customerId,
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    tierId: 'bronce',
    points: 0,
    creditLimitCents: baseTier.creditLimitCents,
    usedCreditCents: 0,
    availableCreditCents: baseTier.creditLimitCents,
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
  // Production safeguard: never apply real financing fees unless legally approved
  if (ruleVersion.environmentMode === 'produccion' && !ruleVersion.financingFeesLegalApproved) {
    return 0;
  }
  return ruleVersion.tiers[tierId]?.financingFeeBps ?? 0;
}

export function evaluateTierProgression(
  profile: CreditProfile,
  ruleVersion: CreditRuleVersion
): CreditTierId {
  if (profile.status === 'bloqueado' || profile.status === 'suspendido') {
    return 'bronce';
  }
  let eligible: CreditTierId = 'bronce';
  for (const tierId of TIER_ORDER) {
    const rule = ruleVersion.tiers[tierId];
    if (
      profile.points >= rule.minPointsRequired &&
      profile.completedCredits >= rule.minCompletedCredits &&
      profile.latePayments <= rule.maxAllowedLatePayments
    ) {
      eligible = tierId;
    }
  }
  return eligible;
}

/**
 * Updates points and tier ONLY after an authorized admin confirms a payment.
 * Pending payment reports NEVER call this function.
 */
export function applyConfirmedPaymentToProfile(params: {
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  paidUsdCents: number;
  wasOnTime: boolean;
  wasEarly: boolean;
  contractCompleted: boolean;
  nowIso?: string;
}): CreditProfile {
  const { profile, ruleVersion, paidUsdCents, wasOnTime, wasEarly, contractCompleted } = params;
  const now = params.nowIso || new Date().toISOString();

  const nextUsed = Math.max(0, profile.usedCreditCents - paidUsdCents);
  const pointsDelta = wasOnTime
    ? ruleVersion.pointsPerPunctualPayment + (wasEarly ? ruleVersion.bonusPointsEarlyPayment : 0)
    : -ruleVersion.penaltyPointsLatePayment;

  const nextPoints = Math.max(0, profile.points + pointsDelta);
  const nextPunctual = wasOnTime ? profile.punctualPayments + 1 : profile.punctualPayments;
  const nextLate = wasOnTime ? profile.latePayments : profile.latePayments + 1;
  const nextCompleted = contractCompleted ? profile.completedCredits + 1 : profile.completedCredits;

  const draft: CreditProfile = {
    ...profile,
    points: nextPoints,
    usedCreditCents: nextUsed,
    punctualPayments: nextPunctual,
    latePayments: nextLate,
    completedCredits: nextCompleted,
    lastReviewedAt: now,
  };

  const nextTier = evaluateTierProgression(draft, ruleVersion);
  const nextLimit = Math.max(profile.creditLimitCents, ruleVersion.tiers[nextTier].creditLimitCents);
  const nextAvailable = Math.max(0, nextLimit - nextUsed);

  return {
    ...draft,
    tierId: nextTier,
    creditLimitCents: nextLimit,
    availableCreditCents: nextAvailable,
  };
}
