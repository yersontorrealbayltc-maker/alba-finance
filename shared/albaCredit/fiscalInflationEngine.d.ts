export interface FiscalConfig {
  islrAnnualLimitEur: number;
  islrLimitConfirmedByAccountant: boolean;
  taxCondition: 'no_configurado' | 'contribuyente_ordinario' | 'exento';
  ivaRatePercent: number | null;
  municipalRatePercent: number | null;
  municipalityName: string;
}

export interface FiscalObligation {
  id: string;
  type: 'ISLR' | 'IVA' | 'Alcaldía' | string;
  title: string;
  dueDate: string;
  remindDaysBefore: number;
  status: 'pendiente' | 'en_curso' | 'cumplida';
  note?: string;
}

export interface InpcRecord {
  month: string;
  value: number;
  source: 'bcv.org.ve' | 'manual_owner' | string;
  published?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export interface VesUsageRecord {
  id?: string;
  ledgerId: string;
  usedVesCents: number;
  usedDate: string;
  destination: 'gasto' | 'cambio_divisas' | 'otro' | string;
  note?: string;
  frozenBcvRate?: number;
  frozenInpc?: number;
}

export const DEFAULT_FISCAL_CONFIG: FiscalConfig;
export const DEFAULT_FISCAL_OBLIGATIONS: FiscalObligation[];
export const RECEIPT_TAX_DISCLAIMER: string;

export function isVesPaymentMethod(method: string | null | undefined): boolean;
export function resolveBcvRatesForDate(
  bcvRates: Array<{ effectiveDate: string; rate: number; eurRate?: number }>,
  targetDateIso: string,
  fallbackUsdRate?: number,
  fallbackEurRatio?: number
): { effectiveDate: string; usdRate: number; eurRate: number; eurRateEstimated: boolean };

export function resolveInpcForDate(
  inpcSeries: InpcRecord[],
  targetDateIso: string
): {
  available: boolean;
  month: string | null;
  value: number | null;
  source: string | null;
  isEstimated: boolean;
  estimatedFromMonth: string | null;
};

export function computeFiscalLedger(params: {
  entries?: Array<Record<string, unknown>>;
  bcvRates?: Array<{ effectiveDate: string; rate: number; eurRate?: number }>;
  fiscalConfig?: Partial<FiscalConfig>;
  mode?: 'mensual' | 'anual';
  year?: string;
  month?: string;
  fallbackUsdRate?: number;
}): {
  mode: 'mensual' | 'anual';
  periodKey: string;
  year: string;
  receiptDisclaimer: string;
  incomeByOrigin: Array<{ origin: string; count: number; vesCents: number; eurCents: number; usdCents: number }>;
  totalIncomeVesCents: number;
  totalIncomeEurCents: number;
  totalIncomeUsdCents: number;
  expensesWithInvoice: { count: number; vesCents: number; eurCents: number; usdCents: number };
  expensesWithoutInvoice: { count: number; vesCents: number; eurCents: number; usdCents: number };
  totalExpenseVesCents: number;
  totalExpenseEurCents: number;
  totalExpenseUsdCents: number;
  netProfitVesCents: number;
  netProfitEurCents: number;
  netProfitUsdCents: number;
  islr: {
    annualLimitEur: number;
    annualLimitEurCents: number;
    annualIncomeEurCents: number;
    annualIncomeVesCents: number;
    progressPercent: number;
    remainingEurCents: number;
    exceeded: boolean;
    confirmedByAccountant: boolean;
    statusLabel: string;
  };
  iva: { enabled: boolean; ratePercent: number | null; estimatedVesCents: number | null; estimatedEurCents: number | null };
  municipal: { enabled: boolean; municipalityName: string; ratePercent: number | null; estimatedVesCents: number | null; estimatedEurCents: number | null };
  usedEstimatedEurRateCount: number;
  rows: Array<{
    id: string;
    date: string;
    kind: string;
    origin: string;
    category: string;
    description: string;
    method: string;
    hasInvoice: boolean | null;
    invoiceNumber: string | null;
    usdCents: number;
    vesCents: number;
    eurCents: number;
    bcvUsdRate: number;
    bcvEurRate: number;
    eurRateEstimated: boolean;
  }>;
};

export function computeInflationMetrics(params: {
  entries?: Array<Record<string, unknown>>;
  vesUsages?: VesUsageRecord[];
  inpcSeries?: InpcRecord[];
  bcvRates?: Array<{ effectiveDate: string; rate: number; eurRate?: number }>;
  openUsdDebts?: Array<{ id?: string; customerName?: string; remainingUsdCents: number; originatedDate?: string; originatedBcvRate?: number }>;
  todayIso?: string;
  fallbackUsdRate?: number;
}): {
  todayIso: string;
  todayBcvRate: number;
  currentInpc: {
    available: boolean;
    month: string | null;
    value: number | null;
    source: string | null;
    isEstimated: boolean;
    estimatedFromMonth: string | null;
  };
  nominalProfitUsdCents: number;
  totalFxLossUsdCents: number;
  totalInflationLossVesCents: number;
  totalInflationLossUsdCents: number;
  nonDuplicatedLossUsdCents: number;
  dominantLossType: 'cambio' | 'inflacion';
  realProfitUsdCents: number;
  totalActiveVesCents: number;
  totalFrozenVesCents: number;
  usdDebtProtection: {
    openUsdDebtCents: number;
    protectedVesCents: number;
    protectedUsdCents: number;
  };
  monthlySeries: Array<{
    month: string;
    nominalProfitUsd: number;
    fxLossUsd: number;
    inflationLossUsd: number;
    realProfitUsd: number;
  }>;
  vesItems: Array<{
    ledgerId: string;
    date: string;
    customerName: string;
    description: string;
    method: string;
    totalVesCents: number;
    usedVesCents: number;
    remainingVesCents: number;
    frozen: boolean;
    rateAtCollection: number;
    usdAtCollectionCents: number;
    fxLossUsdCents: number;
    purchasingPowerVesCents: number;
    inflationLossVesCents: number;
    inflationLossUsdCents: number;
    inpcAtCollection: number | null;
    inpcEstimated: boolean;
    usages: VesUsageRecord[];
  }>;
};
