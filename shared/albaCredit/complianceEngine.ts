import type { CreditInstallment, CreditTierId, PaymentReport } from './types';

export interface ComplianceConfig {
  reminderDaysBefore: number[]; // Default [3, 1, 0]
  dayBlockNewCreditAndBonus: number; // Default 1
  dayFixedFeeAndGymPause: number; // Default 3
  fixedLateFeeUsdCents: number; // Default 100 ($1.00 unique fixed fee per installment; replaces percentage mora)
  dayPointsPenalty: number; // Default 7
  pointsPenaltyPercent: number; // Default 20
  dayTierDowngrade: number; // Default 21
  dayFormalNoticeAndSuspend: number; // Default 30
  dayCashOnlyAndOwnerReview: number; // Default 60
  bronzeRequiresFirstInstallmentUpfront: boolean; // Default true
  bronzeMaxActiveCredits: number; // Default 1
}

export const DEFAULT_COMPLIANCE_CONFIG: ComplianceConfig = {
  reminderDaysBefore: [3, 1, 0],
  dayBlockNewCreditAndBonus: 1,
  dayFixedFeeAndGymPause: 3,
  fixedLateFeeUsdCents: 100,
  dayPointsPenalty: 7,
  pointsPenaltyPercent: 20,
  dayTierDowngrade: 21,
  dayFormalNoticeAndSuspend: 30,
  dayCashOnlyAndOwnerReview: 60,
  bronzeRequiresFirstInstallmentUpfront: false, // Replaced by mandatory tier down payment (60/50/40/30%)
  bronzeMaxActiveCredits: 1,
};

export type ComplianceStageId =
  | 'al_dia'
  | 'pausa_revision'
  | 'pausa_acuerdo'
  | 'dia_1_bloqueo'
  | 'dia_3_cargo_y_pausa'
  | 'dia_7_puntos'
  | 'dia_21_baja_nivel'
  | 'dia_30_aviso_suspension'
  | 'dia_60_solo_contado';

export type GymAccessStatus = 'al_dia' | 'en_pausa';

export interface PaymentAgreementRecord {
  id: string;
  customerId: string;
  customerName: string;
  promisedDate: string; // YYYY-MM-DD
  proposedAmountUsdCents: number;
  note?: string;
  status: 'pendiente' | 'aprobado' | 'rechazado' | 'cumplido' | 'incumplido';
  reviewReason?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
}

export interface ComplianceEvaluationInput {
  customerId: string;
  tierId: CreditTierId;
  points: number;
  cashOnly?: boolean;
  installments: Pick<
    CreditInstallment,
    'id' | 'dueDate' | 'remainingUsdCents' | 'status' | 'installmentNumber' | 'totalInstallments'
  >[];
  /** Optional map of installmentId -> fixed late fee already applied or waived */
  installmentLateFeeAppliedIds?: Set<string>;
  installmentLateFeeWaivedIds?: Set<string>;
  /** Any payment reports currently IN_REVIEW or PENDING for this customer */
  pendingReviewReports: Pick<PaymentReport, 'id' | 'status' | 'installmentId'>[];
  /** Payment agreements for this customer */
  agreements?: PaymentAgreementRecord[];
  /** Already-applied cycle milestones (keyed by `${cycleKey}:${milestone}`) */
  appliedMilestones?: Record<string, string>;
  todayIso: string; // YYYY-MM-DD
  config?: Partial<ComplianceConfig>;
}

export interface ComplianceEvaluationResult {
  stage: ComplianceStageId;
  stageLabel: string;
  overdueDays: number;
  oldestOverdueDueDate: string | null;
  overdueDebtUsdCents: number;
  overdueInstallmentIds: string[];
  /** Installments that newly qualify for the unique $1 fixed fee at day >= 3 */
  installmentsDueForFixedFee: string[];
  fixedFeePerInstallmentCents: number;
  /** Ladder pauses */
  pausedByReview: boolean;
  pausedByAgreement: boolean;
  activeAgreement: PaymentAgreementRecord | null;
  breachedAgreementIds: string[];
  /** Resulting permissions & status */
  gymAccessStatus: GymAccessStatus;
  canRequestNewCredit: boolean;
  canUseBonus: boolean;
  creditSuspended: boolean;
  cashOnly: boolean;
  ownerReviewRequired: boolean;
  /** Always false: legal steps are never sent automatically */
  autoLegalSent: false;
  /** One-time actions to execute on this cycle (idempotent via appliedMilestones) */
  shouldApplyPointsPenalty: boolean;
  pointsToDeduct: number;
  shouldDowngradeTier: boolean;
  nextTierId: CreditTierId;
  shouldSendFormalNotice: boolean;
  shouldFlagOwnerReview: boolean;
  /** Reminders for upcoming/due-today installments (empty if paused by agreement or review) */
  upcomingReminders: {
    installmentId: string;
    daysBeforeDue: number;
    dueDate: string;
    amountUsdCents: number;
    title: string;
    body: string;
  }[];
  /** Client banner summary: what they lose and in how many days */
  currentConsequence: string;
  nextConsequence: string | null;
  daysUntilNextConsequence: number | null;
}

const TIER_ORDER: CreditTierId[] = ['bronce', 'plata', 'oro', 'platino'];

export function downgradeTierOneStep(tierId: CreditTierId): CreditTierId {
  const idx = TIER_ORDER.indexOf(tierId);
  if (idx <= 0) return 'bronce';
  return TIER_ORDER[idx - 1];
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

export function mergeComplianceConfig(partial?: Partial<ComplianceConfig> | null): ComplianceConfig {
  if (!partial) return { ...DEFAULT_COMPLIANCE_CONFIG };
  return {
    reminderDaysBefore:
      Array.isArray(partial.reminderDaysBefore) && partial.reminderDaysBefore.length > 0
        ? partial.reminderDaysBefore.map((n) => Math.max(0, Math.round(Number(n))))
        : [...DEFAULT_COMPLIANCE_CONFIG.reminderDaysBefore],
    dayBlockNewCreditAndBonus: Math.max(
      1,
      Math.round(Number(partial.dayBlockNewCreditAndBonus ?? DEFAULT_COMPLIANCE_CONFIG.dayBlockNewCreditAndBonus))
    ),
    dayFixedFeeAndGymPause: Math.max(
      1,
      Math.round(Number(partial.dayFixedFeeAndGymPause ?? DEFAULT_COMPLIANCE_CONFIG.dayFixedFeeAndGymPause))
    ),
    fixedLateFeeUsdCents: Math.max(
      0,
      Math.round(Number(partial.fixedLateFeeUsdCents ?? DEFAULT_COMPLIANCE_CONFIG.fixedLateFeeUsdCents))
    ),
    dayPointsPenalty: Math.max(
      1,
      Math.round(Number(partial.dayPointsPenalty ?? DEFAULT_COMPLIANCE_CONFIG.dayPointsPenalty))
    ),
    pointsPenaltyPercent: Math.min(
      100,
      Math.max(0, Math.round(Number(partial.pointsPenaltyPercent ?? DEFAULT_COMPLIANCE_CONFIG.pointsPenaltyPercent)))
    ),
    dayTierDowngrade: Math.max(
      1,
      Math.round(Number(partial.dayTierDowngrade ?? DEFAULT_COMPLIANCE_CONFIG.dayTierDowngrade))
    ),
    dayFormalNoticeAndSuspend: Math.max(
      1,
      Math.round(Number(partial.dayFormalNoticeAndSuspend ?? DEFAULT_COMPLIANCE_CONFIG.dayFormalNoticeAndSuspend))
    ),
    dayCashOnlyAndOwnerReview: Math.max(
      1,
      Math.round(Number(partial.dayCashOnlyAndOwnerReview ?? DEFAULT_COMPLIANCE_CONFIG.dayCashOnlyAndOwnerReview))
    ),
    bronzeRequiresFirstInstallmentUpfront:
      partial.bronzeRequiresFirstInstallmentUpfront ??
      DEFAULT_COMPLIANCE_CONFIG.bronzeRequiresFirstInstallmentUpfront,
    bronzeMaxActiveCredits: Math.max(
      1,
      Math.round(Number(partial.bronzeMaxActiveCredits ?? DEFAULT_COMPLIANCE_CONFIG.bronzeMaxActiveCredits))
    ),
  };
}

export function evaluateCustomerCompliance(input: ComplianceEvaluationInput): ComplianceEvaluationResult {
  const cfg = mergeComplianceConfig(input.config);
  const today = input.todayIso.slice(0, 10);
  const applied = input.appliedMilestones || {};
  const feeAppliedSet = input.installmentLateFeeAppliedIds || new Set<string>();
  const feeWaivedSet = input.installmentLateFeeWaivedIds || new Set<string>();

  const unpaid = input.installments.filter(
    (i) => i.status !== 'pagada' && Number(i.remainingUsdCents || 0) > 0
  );

  // Check if any payment is currently "En revisión" -> stops the ladder
  const pausedByReview = input.pendingReviewReports.some(
    (r) => r.status === 'IN_REVIEW' || r.status === 'PENDING'
  );

  // Check approved payment agreements
  const agreements = input.agreements || [];
  let activeAgreement: PaymentAgreementRecord | null = null;
  const breachedAgreementIds: string[] = [];

  for (const ag of agreements) {
    if (ag.status !== 'aprobado') continue;
    if (today <= ag.promisedDate.slice(0, 10)) {
      if (!activeAgreement || ag.promisedDate > activeAgreement.promisedDate) {
        activeAgreement = ag;
      }
    } else if (unpaid.some((i) => i.dueDate.slice(0, 10) < today)) {
      breachedAgreementIds.push(ag.id);
    }
  }
  const pausedByAgreement = Boolean(activeAgreement);

  // Find overdue installments (counted from the OLDEST overdue installment)
  const overdueInsts = unpaid
    .filter((i) => i.dueDate.slice(0, 10) < today)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const overdueDebtUsdCents = overdueInsts.reduce((s, i) => s + Math.round(Number(i.remainingUsdCents || 0)), 0);
  const oldestOverdueDueDate = overdueInsts.length > 0 ? overdueInsts[0].dueDate.slice(0, 10) : null;
  const overdueDays = oldestOverdueDueDate ? Math.max(0, diffCalendarDays(oldestOverdueDueDate, today)) : 0;
  const cycleKey = oldestOverdueDueDate || 'none';

  // Upcoming pre-due & due-today reminders (3, 1, 0 days before dueDate)
  const upcomingReminders: ComplianceEvaluationResult['upcomingReminders'] = [];
  if (!pausedByAgreement && !pausedByReview) {
    for (const inst of unpaid) {
      const due = inst.dueDate.slice(0, 10);
      const daysBeforeDue = diffCalendarDays(today, due);
      if (daysBeforeDue >= 0 && cfg.reminderDaysBefore.includes(daysBeforeDue)) {
        const amt = `$${(Number(inst.remainingUsdCents || 0) / 100).toFixed(2)}`;
        const title =
          daysBeforeDue === 0
            ? 'Tu cuota vence hoy'
            : daysBeforeDue === 1
              ? 'Recordatorio: tu cuota vence mañana'
              : `Recordatorio: tu cuota vence en ${daysBeforeDue} días`;
        const body = `Cuota ${inst.installmentNumber}/${inst.totalInstallments} por ${amt} USD (vence ${due}). Paga a tiempo para mantener tu racha.`;
        upcomingReminders.push({
          installmentId: inst.id,
          daysBeforeDue,
          dueDate: due,
          amountUsdCents: Math.round(Number(inst.remainingUsdCents || 0)),
          title,
          body,
        });
      }
    }
  }

  // Case 1: Up to date (0 overdue days) -> instant access recovery
  if (overdueDays === 0) {
    return {
      stage: 'al_dia',
      stageLabel: 'Al día',
      overdueDays: 0,
      oldestOverdueDueDate: null,
      overdueDebtUsdCents: 0,
      overdueInstallmentIds: [],
      installmentsDueForFixedFee: [],
      fixedFeePerInstallmentCents: cfg.fixedLateFeeUsdCents,
      pausedByReview,
      pausedByAgreement,
      activeAgreement,
      breachedAgreementIds,
      gymAccessStatus: 'al_dia',
      canRequestNewCredit: !input.cashOnly,
      canUseBonus: !input.cashOnly,
      creditSuspended: false,
      cashOnly: Boolean(input.cashOnly),
      ownerReviewRequired: false,
      autoLegalSent: false,
      shouldApplyPointsPenalty: false,
      pointsToDeduct: 0,
      shouldDowngradeTier: false,
      nextTierId: input.tierId,
      shouldSendFormalNotice: false,
      shouldFlagOwnerReview: false,
      upcomingReminders,
      currentConsequence: 'Estás al día con tus pagos.',
      nextConsequence: null,
      daysUntilNextConsequence: null,
    };
  }

  // Case 2: Payment "En revisión" pauses the ladder
  if (pausedByReview) {
    return {
      stage: 'pausa_revision',
      stageLabel: 'Escalera detenida (pago en revisión)',
      overdueDays,
      oldestOverdueDueDate,
      overdueDebtUsdCents,
      overdueInstallmentIds: overdueInsts.map((i) => i.id),
      installmentsDueForFixedFee: [],
      fixedFeePerInstallmentCents: cfg.fixedLateFeeUsdCents,
      pausedByReview: true,
      pausedByAgreement,
      activeAgreement,
      breachedAgreementIds,
      gymAccessStatus: 'al_dia',
      canRequestNewCredit: false,
      canUseBonus: false,
      creditSuspended: false,
      cashOnly: Boolean(input.cashOnly),
      ownerReviewRequired: false,
      autoLegalSent: false,
      shouldApplyPointsPenalty: false,
      pointsToDeduct: 0,
      shouldDowngradeTier: false,
      nextTierId: input.tierId,
      shouldSendFormalNotice: false,
      shouldFlagOwnerReview: false,
      upcomingReminders: [],
      currentConsequence: 'Tu pago está en revisión. La escalera de atraso está detenida mientras lo validamos.',
      nextConsequence: null,
      daysUntilNextConsequence: null,
    };
  }

  // Case 3: Approved active Payment Agreement pauses reminders & ladder until promisedDate
  if (pausedByAgreement && activeAgreement) {
    return {
      stage: 'pausa_acuerdo',
      stageLabel: `Acuerdo de pago vigente hasta ${activeAgreement.promisedDate}`,
      overdueDays,
      oldestOverdueDueDate,
      overdueDebtUsdCents,
      overdueInstallmentIds: overdueInsts.map((i) => i.id),
      installmentsDueForFixedFee: [],
      fixedFeePerInstallmentCents: cfg.fixedLateFeeUsdCents,
      pausedByReview: false,
      pausedByAgreement: true,
      activeAgreement,
      breachedAgreementIds,
      gymAccessStatus: 'al_dia',
      canRequestNewCredit: false,
      canUseBonus: false,
      creditSuspended: false,
      cashOnly: Boolean(input.cashOnly),
      ownerReviewRequired: false,
      autoLegalSent: false,
      shouldApplyPointsPenalty: false,
      pointsToDeduct: 0,
      shouldDowngradeTier: false,
      nextTierId: input.tierId,
      shouldSendFormalNotice: false,
      shouldFlagOwnerReview: false,
      upcomingReminders: [],
      currentConsequence: `Acuerdo de pago aprobado hasta el ${activeAgreement.promisedDate}. Recordatorios pausados.`,
      nextConsequence: 'Si se vence la fecha del acuerdo sin pagar, continúa la escalera.',
      daysUntilNextConsequence: Math.max(0, diffCalendarDays(today, activeAgreement.promisedDate)),
    };
  }

  // Active ladder progression
  const hitDay1 = overdueDays >= cfg.dayBlockNewCreditAndBonus;
  const hitDay3 = overdueDays >= cfg.dayFixedFeeAndGymPause;
  const hitDay7 = overdueDays >= cfg.dayPointsPenalty;
  const hitDay21 = overdueDays >= cfg.dayTierDowngrade;
  const hitDay30 = overdueDays >= cfg.dayFormalNoticeAndSuspend;
  const hitDay60 = overdueDays >= cfg.dayCashOnlyAndOwnerReview;

  // Fixed $1 fee per installment overdue >= dayFixedFeeAndGymPause (unique, never stacked with % mora)
  const installmentsDueForFixedFee: string[] = [];
  if (hitDay3 && cfg.fixedLateFeeUsdCents > 0) {
    for (const inst of overdueInsts) {
      const instOverdueDays = diffCalendarDays(inst.dueDate.slice(0, 10), today);
      if (
        instOverdueDays >= cfg.dayFixedFeeAndGymPause &&
        !feeAppliedSet.has(inst.id) &&
        !feeWaivedSet.has(inst.id)
      ) {
        installmentsDueForFixedFee.push(inst.id);
      }
    }
  }

  const pointsKey = `${cycleKey}:day7_points`;
  const tierKey = `${cycleKey}:day21_tier`;
  const noticeKey = `${cycleKey}:day30_notice`;
  const reviewKey = `${cycleKey}:day60_review`;

  const shouldApplyPointsPenalty = hitDay7 && !applied[pointsKey] && input.points > 0;
  const pointsToDeduct = shouldApplyPointsPenalty
    ? Math.max(1, Math.round((input.points * cfg.pointsPenaltyPercent) / 100))
    : 0;

  const nextTierId = hitDay21 && !applied[tierKey] ? downgradeTierOneStep(input.tierId) : input.tierId;
  const shouldDowngradeTier = hitDay21 && !applied[tierKey] && nextTierId !== input.tierId;

  const shouldSendFormalNotice = hitDay30 && !applied[noticeKey];
  const shouldFlagOwnerReview = hitDay60 && !applied[reviewKey];

  let stage: ComplianceStageId = 'dia_1_bloqueo';
  let stageLabel = `Día ${overdueDays}: sin crédito nuevo ni bono`;
  let currentConsequence = 'Sin acceso a crédito nuevo ni uso de bono hasta ponerte al día.';
  let nextConsequence: string | null = null;
  let daysUntilNextConsequence: number | null = null;

  if (hitDay60) {
    stage = 'dia_60_solo_contado';
    stageLabel = `Día ${overdueDays}: solo contado y revisión administrativa`;
    currentConsequence = 'Cuenta en modalidad solo contado y enviada a revisión del administrador.';
    nextConsequence = null;
    daysUntilNextConsequence = null;
  } else if (hitDay30) {
    stage = 'dia_30_aviso_suspension';
    stageLabel = `Día ${overdueDays}: aviso formal y crédito suspendido`;
    currentConsequence = 'Aviso formal emitido y línea de crédito suspendida.';
    nextConsequence = 'Modalidad solo contado y revisión de cuenta por administración';
    daysUntilNextConsequence = Math.max(1, cfg.dayCashOnlyAndOwnerReview - overdueDays);
  } else if (hitDay21) {
    stage = 'dia_21_baja_nivel';
    stageLabel = `Día ${overdueDays}: baja de nivel`;
    currentConsequence = 'Tu nivel bajó un escalón y tu acceso al gym sigue en pausa.';
    nextConsequence = 'Aviso formal por escrito y suspensión de crédito';
    daysUntilNextConsequence = Math.max(1, cfg.dayFormalNoticeAndSuspend - overdueDays);
  } else if (hitDay7) {
    stage = 'dia_7_puntos';
    stageLabel = `Día ${overdueDays}: pérdida de ${cfg.pointsPenaltyPercent}% de puntos`;
    currentConsequence = `Perdiste ${cfg.pointsPenaltyPercent}% de tus puntos y el acceso al gym está en pausa.`;
    nextConsequence = 'Bajarás un nivel en Alba Credit';
    daysUntilNextConsequence = Math.max(1, cfg.dayTierDowngrade - overdueDays);
  } else if (hitDay3) {
    stage = 'dia_3_cargo_y_pausa';
    stageLabel = `Día ${overdueDays}: cargo fijo $${(cfg.fixedLateFeeUsdCents / 100).toFixed(2)} y gym en pausa`;
    currentConsequence = `Cargo fijo único de $${(cfg.fixedLateFeeUsdCents / 100).toFixed(2)} por cuota vencida y acceso al gym en pausa.`;
    nextConsequence = `Perderás el ${cfg.pointsPenaltyPercent}% de tus puntos`;
    daysUntilNextConsequence = Math.max(1, cfg.dayPointsPenalty - overdueDays);
  } else if (hitDay1) {
    stage = 'dia_1_bloqueo';
    stageLabel = `Día ${overdueDays}: sin crédito nuevo ni bono`;
    currentConsequence = 'No puedes solicitar nuevos créditos ni usar tu bono.';
    nextConsequence = `Cargo fijo único de $${(cfg.fixedLateFeeUsdCents / 100).toFixed(2)} por cuota y acceso al gym en pausa`;
    daysUntilNextConsequence = Math.max(1, cfg.dayFixedFeeAndGymPause - overdueDays);
  }

  return {
    stage,
    stageLabel,
    overdueDays,
    oldestOverdueDueDate,
    overdueDebtUsdCents,
    overdueInstallmentIds: overdueInsts.map((i) => i.id),
    installmentsDueForFixedFee,
    fixedFeePerInstallmentCents: cfg.fixedLateFeeUsdCents,
    pausedByReview: false,
    pausedByAgreement: false,
    activeAgreement: null,
    breachedAgreementIds,
    gymAccessStatus: hitDay3 ? 'en_pausa' : 'al_dia',
    canRequestNewCredit: !hitDay1 && !input.cashOnly,
    canUseBonus: !hitDay1 && !input.cashOnly,
    creditSuspended: hitDay30,
    cashOnly: Boolean(input.cashOnly || hitDay60),
    ownerReviewRequired: hitDay60,
    autoLegalSent: false,
    shouldApplyPointsPenalty,
    pointsToDeduct,
    shouldDowngradeTier,
    nextTierId,
    shouldSendFormalNotice,
    shouldFlagOwnerReview,
    upcomingReminders,
    currentConsequence,
    nextConsequence,
    daysUntilNextConsequence,
  };
}

export interface PreLendingCheckInput {
  verificationStatus: string;
  termsAccepted: boolean;
  tierId: CreditTierId;
  activeContractsCount: number;
  overdueInstallmentsCount: number;
  creditStatus: string;
  cashOnly?: boolean;
  firstInstallmentPaidUpfront?: boolean;
  config?: Partial<ComplianceConfig>;
}

export interface PreLendingCheckResult {
  allowed: boolean;
  reason?: string;
  requiresFirstInstallmentUpfront: boolean;
}

export function evaluatePreLendingEligibility(input: PreLendingCheckInput): PreLendingCheckResult {
  const cfg = mergeComplianceConfig(input.config);
  const requiresFirstInstallmentUpfront =
    input.tierId === 'bronce' && cfg.bronzeRequiresFirstInstallmentUpfront;

  if (input.verificationStatus !== 'aprobado') {
    return {
      allowed: false,
      reason: 'Tu identidad debe estar aprobada antes de solicitar crédito.',
      requiresFirstInstallmentUpfront,
    };
  }
  if (!input.termsAccepted) {
    return {
      allowed: false,
      reason: 'Debes aceptar el contrato y las reglas de cumplimiento antes de solicitar crédito.',
      requiresFirstInstallmentUpfront,
    };
  }
  if (input.cashOnly) {
    return {
      allowed: false,
      reason: 'Tu cuenta está en modalidad solo contado. Regulariza tu situación con administración.',
      requiresFirstInstallmentUpfront,
    };
  }
  if (input.creditStatus === 'suspendido' || input.creditStatus === 'bloqueado') {
    return {
      allowed: false,
      reason: 'Tu línea de crédito está suspendida actualmente.',
      requiresFirstInstallmentUpfront,
    };
  }
  if (input.overdueInstallmentsCount > 0) {
    return {
      allowed: false,
      reason: 'Tienes cuotas vencidas. Ponte al día para volver a solicitar crédito.',
      requiresFirstInstallmentUpfront,
    };
  }
  if (input.tierId === 'bronce' && input.activeContractsCount >= cfg.bronzeMaxActiveCredits) {
    return {
      allowed: false,
      reason: `En nivel Bronce solo puedes tener ${cfg.bronzeMaxActiveCredits} crédito activo a la vez.`,
      requiresFirstInstallmentUpfront,
    };
  }
  if (requiresFirstInstallmentUpfront && input.firstInstallmentPaidUpfront === false) {
    return {
      allowed: false,
      reason: 'En nivel Bronce debes pagar la primera cuota al inscribirte para activar el crédito.',
      requiresFirstInstallmentUpfront,
    };
  }

  return {
    allowed: true,
    requiresFirstInstallmentUpfront,
  };
}
