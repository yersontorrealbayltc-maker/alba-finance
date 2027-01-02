export type CreditTierId = 'bronce' | 'plata' | 'oro' | 'platino';

export type CreditProfileStatus = 'activo' | 'observacion' | 'suspendido' | 'bloqueado';

export type InstallmentStatus = 'proxima' | 'pendiente' | 'en_revision' | 'pagada' | 'vencida';

export type PaymentReportStatus =
  | 'DRAFT'
  | 'PENDING'
  | 'IN_REVIEW'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'PARTIAL';

export type BcvVerificationStatus =
  | 'VERIFICADO'
  | 'REGISTRO_MANUAL'
  | 'PENDIENTE_APROBACION'
  | 'DESACTUALIZADO'
  | 'INDISPONIBLE'
  | 'DISCREPANCIA';

export type DataQualityStatus = 'VERIFICADO' | 'DESACTUALIZADO' | 'SIN_FUENTE' | 'PENDIENTE';

export type ServiceModality = 'sesion' | 'semana' | 'mensualidad';

export interface CreditTierRule {
  tierId: CreditTierId;
  label: string;
  creditLimitCents: number; // Integer USD cents (Gift Bonus amount per tier: $6/$9/$18/$27)
  downPaymentPercent?: number; // Mandatory initial down payment % (Bronce 60, Plata 50, Oro 40, Platino 30)
  financingFeeBps: number; // Basis points: 1500 = 15.00%
  minPointsRequired: number;
  minCompletedCredits: number;
  maxAllowedLatePayments: number;
}

export interface CreditRuleVersion {
  versionId: string;
  effectiveFrom: string; // ISO timestamp
  environmentMode: 'simulacion' | 'produccion';
  financingFeesLegalApproved: boolean;
  legalApprovalNote: string;
  albaCreditEnabled: boolean;
  maxInstallmentsPerCredit: number; // <= 3
  maxInstallmentsPerCalendarMonth: number; // <= 3
  allowWeekendHolidayLastOfficialBcv: boolean;
  bcvPolicyDescription: string;
  globalExposureLimitCents: number;
  pointsPerPunctualPayment: number;
  bonusPointsEarlyPayment: number;
  penaltyPointsLatePayment: number;
  // Rule 1B-A & 1B-D configurable gift bonus & points parameters
  bonusMaxCoveragePercent?: number; // Default 50%
  monthlyBonusBudgetPercent?: number; // Default 10% of previous month's real income
  initialMonthlyBonusBudgetCents?: number; // Editable initial monthly budget if no previous income history
  platinumRegenDays?: number; // Default 180 days (6 months) after reaching $0
  platinumRegenCents?: number; // Default 900 ($9)
  platinumRegenMinPaidCents?: number; // Default 10800 (6 mensualidades = $108 paid on time in real money)
  pointsPerDollarPaid?: number; // Default 1 pt per $1 real cash paid on time
  bonusPointsPlanCompleted?: number; // Default +5 pts
  penaltyPointsLate?: number; // Default -10 pts
  noLateDaysForUpgrade?: number; // Default 90 days
  // 15-day installment surcharge & inflation adjustment parameters
  installmentIntervalDays?: number; // Default 15 days
  bcvMonthlyInflationRate?: number; // Default INFLACION_MENSUAL_BCV (0.037 = 3.7%)
  highInflationThreshold?: number; // Default 0.10 (10% monthly)
  highInflationExtraBps?: number; // Default 500 (+5% when inflation > 10%)
  installmentFeeBaseBps?: { 1: number; 2: number; 3: number }; // Default { 1: 630, 2: 1060, 3: 1490 }
  installmentInflationFactor?: { 1: number; 2: number; 3: number }; // Default { 1: 1, 2: 2, 3: 3 }
  lateFeeRatePer15DaysBps?: number; // Deprecated: replaced by unique fixed late fee at Day 3
  complianceConfig?: {
    reminderDaysBefore: number[];
    dayBlockNewCreditAndBonus: number;
    dayFixedFeeAndGymPause: number;
    fixedLateFeeUsdCents: number;
    dayPointsPenalty: number;
    pointsPenaltyPercent: number;
    dayTierDowngrade: number;
    dayFormalNoticeAndSuspend: number;
    dayCashOnlyAndOwnerReview: number;
    bronzeRequiresFirstInstallmentUpfront: boolean;
    bronzeMaxActiveCredits: number;
  };
  tiers: Record<CreditTierId, CreditTierRule>;
  updatedBy: string;
  updatedAt: string;
}

export const INFLACION_MENSUAL_BCV = 0.037; // 3.7% mensual BCV (referencia inicial editable)

export interface PointsHistoryEntry {
  delta: number;
  reason: string;
  createdAt: string;
}

export interface CreditProfile {
  customerId: string;
  customerName: string;
  customerEmail: string;
  tierId: CreditTierId;
  points: number;
  creditLimitCents: number;
  usedCreditCents: number;
  availableCreditCents: number;
  // Rule 1B-A: Gift Bonus state (optional discount, NEVER credit limit)
  bonusBalanceCents?: number;
  bonusReservedCents?: number;
  bonusDepletedAt?: string | null;
  paidSinceDepletedCents?: number; // Real money paid on time since bonus reached $0 (for Platino $108 requirement)
  grantedTiers?: CreditTierId[]; // Prevents repeating a tier's gift bonus if user drops and climbs again
  lastLateAt?: string | null;
  pointsHistory?: PointsHistoryEntry[];
  status: CreditProfileStatus;
  punctualPayments: number;
  onTimeStreak?: number; // Consecutive punctual payments streak
  latePayments: number;
  completedCredits: number;
  gymAccessStatus?: 'al_dia' | 'en_pausa';
  cashOnly?: boolean;
  ownerReviewRequired?: boolean;
  complianceMilestonesApplied?: Record<string, string>;
  membership?: {
    plan: ServiceModality;
    startDate: string;
    endDate: string;
    totalDays: number;
    usesRemaining?: number;
    status: 'activa' | 'vencida' | 'usada';
    updatedAt: string;
  } | null;
  lastReviewedAt: string;
  reviewReason?: string;
}

export interface CreditInstallment {
  id: string;
  contractId: string;
  customerId: string;
  installmentNumber: number; // 1..3
  totalInstallments: number;
  dueDate: string; // YYYY-MM-DD
  dueMonth: string; // YYYY-MM
  amountUsdCents: number;
  paidUsdCents: number;
  remainingUsdCents: number;
  lateFeeCents?: number;
  fixedLateFeeApplied?: boolean;
  fixedLateFeeWaived?: boolean;
  fixedLateFeeWaivedReason?: string;
  status: InstallmentStatus;
  paidAt?: string | null;
  confirmedRateBcv?: number | null;
  confirmedRateDate?: string | null;
  confirmedAmountVesCents?: number | null;
}

export interface CreditContract {
  id: string;
  customerId: string;
  customerName: string;
  serviceModality: ServiceModality;
  servicePeriodKey: string; // Unique per customer + service period
  cashPriceCents: number;
  bonusAppliedCents?: number; // Rule 1B-A promotional discount (never cash)
  tierId: CreditTierId;
  ruleVersionId: string;
  financingFeeBpsApplied: number;
  financingFeeCents: number;
  totalFinancedCents: number;
  paidUsdCents: number;
  remainingUsdCents: number;
  installmentCount: number; // 1..3
  fecha_inicio?: string; // YYYY-MM-DD
  fecha_vencimiento?: string; // Última fecha de vencimiento
  fechas_vencimiento?: string[]; // Array YYYY-MM-DD de cada cuota
  fechas_pago?: string[]; // Array ISO timestamps calculados por el Motor Inteligente
  perfil_solicitud?: 'principios' | 'mitad' | 'finales';
  advertencias?: string[];
  ajustes_dia_habil?: boolean[];
  recargo_porcentaje?: number; // e.g. 10, 18, 26
  bcvMonthlyInflationApplied?: number;
  bcvPolicySnapshot: string;
  contractVersion: string;
  acceptedByCustomerAt: string;
  status: 'activo' | 'saldado' | 'vencido' | 'cancelado';
  createdBy: string;
  createdAt: string;
}

export interface BcvRateRecord {
  id: string;
  source: string;
  sourceUrl: string;
  rate: number; // VES per 1 USD (e.g. 52.3456)
  currencyPair: 'USD/VES';
  effectiveDate: string; // YYYY-MM-DD
  publishedAt?: string | null;
  fetchedAt: string;
  verificationStatus: BcvVerificationStatus;
  payloadHash: string;
  secondarySourceRate?: number | null;
  discrepancyPercent?: number | null;
  metadata?: string;
}

export interface InflationObservation {
  id: string;
  period: string; // YYYY-MM
  ipcIndex: number | null;
  source: string;
  methodology: string;
  publishedAt: string | null;
  fetchedAt: string;
  qualityStatus: DataQualityStatus;
}

export interface BankAccountConfig {
  id: string;
  bankName: string;
  accountHolder: string;
  taxOrPersonalId: string;
  accountNumberOrPhone: string;
  accountType: 'corriente' | 'ahorro' | 'pago_movil' | 'binance';
  currency: 'VES' | 'USD';
  label?: string;
  bankCode?: string;
  order?: number;
  instructions: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface PaymentReport {
  id: string;
  paymentKind?: 'cuota' | 'contado' | 'inicial';
  creditRequestId?: string;
  customerId: string;
  customerName: string;
  contractId: string;
  installmentId: string;
  installmentIds?: string[];
  serviceModality?: ServiceModality;
  servicePeriodKey?: string;
  cashPriceUsdCents?: number;
  bankAccountId: string;
  originBank: string;
  referenceNumber: string;
  reportedAmountVesCents: number;
  expectedAmountVesCents: number;
  expectedAmountUsdCents: number;
  bonusAppliedCents?: number; // Rule 1B-A optional bonus discount applied on payment
  appliedBcvRate: number;
  appliedBcvEffectiveDate: string;
  paymentDate: string; // YYYY-MM-DD
  receiptImageDataUrl: string;
  status: PaymentReportStatus;
  rejectionReason?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reversedBy?: string | null;
  reversedAt?: string | null;
  confirmedUsdCents?: number | null;
  requiresManualDateReview?: boolean;
  dateFlagReason?: string | null;
  idempotencyKey: string;
  createdAt: string;
}

export type DoubleLedgerAccount =
  | 'SERVICIO_VENDIDO_CONTADO'
  | 'OBLIGACION_FINANCIADA'
  | 'CARGO_FINANCIAMIENTO'
  | 'CUENTA_POR_COBRAR'
  | 'PAGO_REPORTADO_PENDIENTE'
  | 'CONTRA_PAGO_REPORTADO'
  | 'EFECTIVO_RECIBIDO_CONFIRMADO'
  | 'DESCUENTO_PROMOCIONAL_BONO'
  | 'REVERSION_AJUSTE_AUTORIZADO';

export interface DoubleLedgerEntry {
  id: string;
  eventId: string;
  eventType:
    | 'CREDIT_ORIGINATION'
    | 'PAYMENT_REPORTED'
    | 'PAYMENT_CONFIRMED'
    | 'PAYMENT_REJECTED'
    | 'AUTHORIZED_ADJUSTMENT';
  customerId: string;
  contractId?: string | null;
  installmentId?: string | null;
  paymentReportId?: string | null;
  debitAccount: DoubleLedgerAccount;
  creditAccount: DoubleLedgerAccount;
  amountUsdCents: number;
  amountVesCents?: number | null;
  bcvRateSnapshot?: number | null;
  description: string;
  actorUid: string;
  createdAt: string;
}

export const SIMULATION_DEFAULT_RULE_VERSION: CreditRuleVersion = {
  versionId: 'sim-v2.0.0',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  environmentMode: 'simulacion',
  financingFeesLegalApproved: false,
  legalApprovalNote:
    'Tasas ilustrativas solo para pruebas/simulación. No habilitar cargos reales en producción sin validación jurídica en Venezuela.',
  albaCreditEnabled: true,
  maxInstallmentsPerCredit: 3,
  maxInstallmentsPerCalendarMonth: 3,
  allowWeekendHolidayLastOfficialBcv: true,
  bcvPolicyDescription:
    'Deuda expresada en USD como referencia y pagadera en VES a la tasa oficial BCV vigente del día de pago.',
  globalExposureLimitCents: 18000, // $180.00 alert threshold for owner
  pointsPerPunctualPayment: 1,
  bonusPointsEarlyPayment: 0,
  penaltyPointsLatePayment: 10,
  bonusMaxCoveragePercent: 50,
  monthlyBonusBudgetPercent: 10,
  initialMonthlyBonusBudgetCents: 3600, // $36.00 editable default when no previous month history exists
  platinumRegenDays: 180, // 6 months
  platinumRegenCents: 900, // $9.00
  platinumRegenMinPaidCents: 10800, // 6 mensualidades = $108.00 paid on time in real money
  pointsPerDollarPaid: 1,
  bonusPointsPlanCompleted: 5,
  penaltyPointsLate: 10,
  noLateDaysForUpgrade: 90,
  installmentIntervalDays: 15,
  bcvMonthlyInflationRate: INFLACION_MENSUAL_BCV,
  highInflationThreshold: 0.1,
  highInflationExtraBps: 500,
  installmentFeeBaseBps: { 1: 630, 2: 1060, 3: 1490 }, // -> 10%, 18%, 26% at 3.7% inflation
  installmentInflationFactor: { 1: 1, 2: 2, 3: 3 },
  lateFeeRatePer15DaysBps: 75, // 0.75% per 15-day period on overdue installment only
  tiers: {
    bronce: {
      tierId: 'bronce',
      label: 'Bronce',
      creditLimitCents: 600, // $6.00 Gift Bonus
      downPaymentPercent: 60,
      financingFeeBps: 1000, // 10% (2 cuotas) / 5% (1 cuota)
      minPointsRequired: 0,
      minCompletedCredits: 0,
      maxAllowedLatePayments: 0,
    },
    plata: {
      tierId: 'plata',
      label: 'Plata',
      creditLimitCents: 900, // $9.00 Gift Bonus
      downPaymentPercent: 50,
      financingFeeBps: 800, // 8% (2 cuotas) / 4% (1 cuota)
      minPointsRequired: 30,
      minCompletedCredits: 0,
      maxAllowedLatePayments: 0,
    },
    oro: {
      tierId: 'oro',
      label: 'Oro',
      creditLimitCents: 1800, // $18.00 Gift Bonus
      downPaymentPercent: 40,
      financingFeeBps: 600, // 6% (2 cuotas) / 3% (1 cuota)
      minPointsRequired: 100,
      minCompletedCredits: 0,
      maxAllowedLatePayments: 0,
    },
    platino: {
      tierId: 'platino',
      label: 'Platino',
      creditLimitCents: 2700, // $27.00 Gift Bonus (+ $9 regen after 6m & $108)
      downPaymentPercent: 30,
      financingFeeBps: 500, // 5% (2 cuotas) / 2.5% (1 cuota)
      minPointsRequired: 220,
      minCompletedCredits: 0,
      maxAllowedLatePayments: 0,
    },
  },
  updatedBy: 'system',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

export const SERVICE_CASH_PRICES_CENTS: Record<ServiceModality, number> = {
  sesion: 150, // $1.50
  semana: 500, // $5.00
  mensualidad: 1800, // $18.00
};
