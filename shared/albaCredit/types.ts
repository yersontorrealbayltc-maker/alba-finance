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
  | 'DESACTUALIZADO'
  | 'INDISPONIBLE'
  | 'DISCREPANCIA';

export type DataQualityStatus = 'VERIFICADO' | 'DESACTUALIZADO' | 'SIN_FUENTE' | 'PENDIENTE';

export type ServiceModality = 'sesion' | 'semana' | 'mensualidad';

export interface CreditTierRule {
  tierId: CreditTierId;
  label: string;
  creditLimitCents: number; // Integer USD cents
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
  tiers: Record<CreditTierId, CreditTierRule>;
  updatedBy: string;
  updatedAt: string;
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
  status: CreditProfileStatus;
  punctualPayments: number;
  latePayments: number;
  completedCredits: number;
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
  tierId: CreditTierId;
  ruleVersionId: string;
  financingFeeBpsApplied: number;
  financingFeeCents: number;
  totalFinancedCents: number;
  paidUsdCents: number;
  remainingUsdCents: number;
  installmentCount: number; // 1..3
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
  accountType: 'corriente' | 'ahorro' | 'pago_movil';
  currency: 'VES';
  instructions: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface PaymentReport {
  id: string;
  customerId: string;
  customerName: string;
  contractId: string;
  installmentId: string;
  bankAccountId: string;
  originBank: string;
  referenceNumber: string;
  reportedAmountVesCents: number;
  expectedAmountVesCents: number;
  expectedAmountUsdCents: number;
  appliedBcvRate: number;
  appliedBcvEffectiveDate: string;
  paymentDate: string; // YYYY-MM-DD
  receiptImageDataUrl: string;
  status: PaymentReportStatus;
  rejectionReason?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  confirmedUsdCents?: number | null;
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
  versionId: 'sim-v1.0.0',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  environmentMode: 'simulacion',
  financingFeesLegalApproved: false, // Must remain false until legal approval in Venezuela
  legalApprovalNote:
    'Tasas ilustrativas solo para pruebas/simulación. No habilitar cargos reales en producción sin validación jurídica en Venezuela.',
  albaCreditEnabled: true,
  maxInstallmentsPerCredit: 3,
  maxInstallmentsPerCalendarMonth: 3,
  allowWeekendHolidayLastOfficialBcv: true,
  bcvPolicyDescription:
    'Deuda expresada en USD como referencia y pagadera en VES a la tasa oficial BCV vigente del día de pago (o última tasa oficial vigente en fines de semana/feriados).',
  globalExposureLimitCents: 18000, // $180.00 default simulation cap
  pointsPerPunctualPayment: 10,
  bonusPointsEarlyPayment: 5,
  penaltyPointsLatePayment: 15,
  tiers: {
    bronce: {
      tierId: 'bronce',
      label: 'Bronce',
      creditLimitCents: 600, // $6.00
      financingFeeBps: 1800, // 18% illustrative
      minPointsRequired: 0,
      minCompletedCredits: 0,
      maxAllowedLatePayments: 0,
    },
    plata: {
      tierId: 'plata',
      label: 'Plata',
      creditLimitCents: 900, // $9.00
      financingFeeBps: 1500, // 15% illustrative
      minPointsRequired: 30,
      minCompletedCredits: 1,
      maxAllowedLatePayments: 0,
    },
    oro: {
      tierId: 'oro',
      label: 'Oro',
      creditLimitCents: 1800, // $18.00
      financingFeeBps: 1200, // 12% illustrative
      minPointsRequired: 70,
      minCompletedCredits: 2,
      maxAllowedLatePayments: 0,
    },
    platino: {
      tierId: 'platino',
      label: 'Platino',
      creditLimitCents: 2700, // $27.00
      financingFeeBps: 1000, // 10% illustrative
      minPointsRequired: 120,
      minCompletedCredits: 4,
      maxAllowedLatePayments: 0,
    },
  },
  updatedBy: 'system-simulation',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

export const SERVICE_CASH_PRICES_CENTS: Record<ServiceModality, number> = {
  sesion: 150, // $1.50
  semana: 500, // $5.00
  mensualidad: 1800, // $18.00
};
