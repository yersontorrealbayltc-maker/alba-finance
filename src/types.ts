export type UserRole = 'client' | 'staff' | 'owner';

export type VerificationStatus = 'pendiente' | 'aprobado' | 'rechazado';

export type ReliabilityLevel = 'nuevo' | 'basico' | 'confiable' | 'preferencial';

export type ReputationTier = 'bronce' | 'plata' | 'oro' | 'platino';

export type CreditStatus = 'activa' | 'suspendida' | 'bloqueada' | 'mora_grave';

export type FiadoModality = 'sesion' | 'semana' | 'mensualidad';

export type TransactionType = FiadoModality | 'mora' | 'condonacion';

export type PaymentMethod = 'efectivo' | 'pago_movil' | 'zelle' | 'transferencia' | 'binance';

export interface UserProfile {
  uid: string;
  email: string;
  fullName: string;
  phone: string;
  idNumber: string;
  role: UserRole;
  verificationStatus: VerificationStatus;
  termsAccepted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IdentityVerification {
  uid: string;
  selfieDataUrl: string;
  idCardDataUrl?: string;
  status: VerificationStatus;
  submittedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
}

export interface FiadoAccount {
  customerId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  creditLimit: number;
  currentDebt: number;
  availableCredit: number;
  creditStatus: CreditStatus;
  paymentDueDate: string | null;
  reliabilityLevel: ReliabilityLevel;
  reputationTier: ReputationTier;
  onTimePayments: number;
  currentDelays: number;
  activeModality: FiadoModality | null;
  activePeriodKey: string | null;
  lateFeeAppliedForPeriod: boolean;
  lastPaymentId?: string | null;
  updatedAt: string;
}

export interface FiadoTransaction {
  id: string;
  customerId: string;
  customerName: string;
  type: TransactionType;
  amount: number;
  description: string;
  periodKey: string;
  authorizedBy: string;
  authorizedByEmail: string;
  reason?: string;
  status: 'pendiente' | 'saldada' | 'condonada';
  createdAt: string;
}

export interface FiadoPayment {
  id: string;
  customerId: string;
  customerName: string;
  amount: number;
  paymentMethod: PaymentMethod;
  receivedBy: string;
  receivedByEmail: string;
  receiptId: string;
  notes?: string;
  createdAt: string;
}

export interface ExtensionRequest {
  id: string;
  customerId: string;
  customerName: string;
  requestedDays: number;
  reason: string;
  currentDueDate: string | null;
  status: 'pendiente' | 'aprobada' | 'rechazada';
  reviewedBy?: string;
  createdAt: string;
  reviewedAt?: string;
}

export interface CollectionReminder {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  channel: 'whatsapp' | 'in_app' | 'email';
  stage: string;
  amountDue: number;
  dueDate: string | null;
  message: string;
  sentBy: string;
  createdAt: string;
}

export interface GymCreditConfig {
  sessionPrice: number;
  weekPrice: number;
  monthPrice: number;
  limits: Record<ReliabilityLevel, number>;
  globalCreditPercent: number;
  avgMonthlyIncome: number;
  lateFeeAmount: number;
  graceDays: number;
  suspendAfterDays: number;
  blockAfterDays: number;
  allowWeeklyOnCredit: boolean;
  allowMonthlyOnCredit: boolean;
  reminderBeforeEnabled: boolean;
  reminderDueDayEnabled: boolean;
  reminderAfterEnabled: boolean;
  updatedAt: string;
}

export interface FinanceLedgerEntry {
  id: string;
  kind: 'ingreso' | 'gasto' | 'reverso';
  category: string;
  amount: number;
  status: 'pagado' | 'pendiente' | 'por_confirmar' | 'rechazado';
  description: string;
  date: string; // YYYY-MM-DD
  linkedPaymentId?: string;
  createdBy: string;
  createdAt: string;
}

export interface FinanceDistributionConfig {
  personalPercent: number;
  gymPercent: number;
  reservePercent: number;
  customIncomeCategories: string[];
  customExpenseCategories: string[];
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  targetId: string;
  details: string;
  createdAt: string;
}

export const OWNER_EMAIL = 'yersontorrealbayltc@gmail.com';

export const DEFAULT_CREDIT_CONFIG: GymCreditConfig = {
  sessionPrice: 1.5,
  weekPrice: 5.0,
  monthPrice: 18.0,
  limits: {
    nuevo: 0,
    basico: 3,
    confiable: 5,
    preferencial: 10,
  },
  globalCreditPercent: 10,
  avgMonthlyIncome: 180,
  lateFeeAmount: 0.5,
  graceDays: 3,
  suspendAfterDays: 3,
  blockAfterDays: 7,
  allowWeeklyOnCredit: true,
  allowMonthlyOnCredit: true,
  reminderBeforeEnabled: true,
  reminderDueDayEnabled: true,
  reminderAfterEnabled: true,
  updatedAt: new Date().toISOString(),
};

export const DEFAULT_DISTRIBUTION_CONFIG: FinanceDistributionConfig = {
  personalPercent: 50,
  gymPercent: 30,
  reservePercent: 20,
  customIncomeCategories: [],
  customExpenseCategories: [],
  updatedAt: new Date().toISOString(),
};

export const BASE_INCOME_CATEGORIES = [
  'Mensualidades',
  'Pagos semanales',
  'Sesiones individuales',
  'Cobro de fiados',
  'Inscripciones',
  'Ventas de productos',
  'Otros ingresos',
];

export const BASE_EXPENSE_CATEGORIES = [
  'Reparación de máquinas',
  'Compra de tubos y materiales',
  'Equipamiento',
  'Limpieza',
  'Electricidad',
  'Mantenimiento',
  'Otros gastos',
];
