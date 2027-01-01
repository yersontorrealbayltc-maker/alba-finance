import { applyConfirmedInstallmentPayment } from './installmentEngine';
import { applyConfirmedPaymentToProfile } from './levelsEngine';
import type {
  BankAccountConfig,
  CreditContract,
  CreditInstallment,
  CreditProfile,
  CreditRuleVersion,
  DoubleLedgerEntry,
  PaymentReport,
} from './types';

export function buildReferenceFingerprint(originBank: string, referenceNumber: string): string {
  const bank = originBank.trim().toUpperCase().replace(/\s+/g, '_');
  const ref = referenceNumber.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `${bank}::${ref}`;
}

export function createPaymentReport(params: {
  reportId: string;
  customerId: string;
  customerName: string;
  contract: CreditContract;
  installment: CreditInstallment;
  activeBankAccounts: BankAccountConfig[];
  selectedBankAccountId: string;
  originBank: string;
  referenceNumber: string;
  reportedAmountVesCents: number;
  expectedAmountVesCents: number;
  expectedAmountUsdCents: number;
  appliedBcvRate: number;
  appliedBcvEffectiveDate: string;
  paymentDate: string;
  receiptImageDataUrl: string;
  existingReports: PaymentReport[];
  idempotencyKey: string;
  nowIso?: string;
}): { report: PaymentReport; ledgerEntry: DoubleLedgerEntry } {
  const now = params.nowIso || new Date().toISOString();

  // Block reporting if no active bank account is configured by an authorized admin
  const activeAccounts = params.activeBankAccounts.filter((b) => b.active);
  if (activeAccounts.length === 0) {
    throw new Error('Los datos bancarios receptores no están configurados. No se pueden reportar pagos todavía.');
  }
  const bankAccount = activeAccounts.find((b) => b.id === params.selectedBankAccountId);
  if (!bankAccount) {
    throw new Error('La cuenta bancaria receptora seleccionada no existe o no está activa.');
  }

  if (params.installment.customerId !== params.customerId) {
    throw new Error('No puedes reportar pagos para cuotas de otro cliente.');
  }
  if (params.installment.status === 'pagada' || params.installment.remainingUsdCents <= 0) {
    throw new Error('Esta cuota ya se encuentra pagada.');
  }
  if (!params.originBank.trim() || !params.referenceNumber.trim()) {
    throw new Error('Debes indicar el banco de origen y el número de referencia bancaria.');
  }
  if (params.receiptImageDataUrl && !params.receiptImageDataUrl.startsWith('data:image/')) {
    throw new Error('Debes adjuntar un comprobante de transferencia en formato imagen válido.');
  }
  if ((params.receiptImageDataUrl || '').length > 350000) {
    throw new Error('El comprobante excede el tamaño máximo permitido.');
  }
  if (!Number.isInteger(params.reportedAmountVesCents) || params.reportedAmountVesCents <= 0) {
    throw new Error('El monto reportado en VES debe ser mayor a 0.');
  }

  // Idempotency check
  const sameIdem = params.existingReports.find((r) => r.idempotencyKey === params.idempotencyKey);
  if (sameIdem) {
    throw new Error('Este reporte ya fue enviado (protección contra doble clic / reintentos).');
  }

  // Duplicate bank + reference check against non-rejected reports
  const fp = buildReferenceFingerprint(params.originBank, params.referenceNumber);
  const duplicateRef = params.existingReports.find(
    (r) =>
      r.status !== 'REJECTED' &&
      buildReferenceFingerprint(r.originBank, r.referenceNumber) === fp
  );
  if (duplicateRef) {
    throw new Error(
      `La referencia ${params.referenceNumber} del banco ${params.originBank} ya fue reportada o confirmada previamente.`
    );
  }

  const report: PaymentReport = {
    id: params.reportId,
    customerId: params.customerId,
    customerName: params.customerName,
    contractId: params.contract.id,
    installmentId: params.installment.id,
    bankAccountId: bankAccount.id,
    originBank: params.originBank.trim(),
    referenceNumber: params.referenceNumber.trim(),
    reportedAmountVesCents: params.reportedAmountVesCents,
    expectedAmountVesCents: params.expectedAmountVesCents,
    expectedAmountUsdCents: params.expectedAmountUsdCents,
    appliedBcvRate: params.appliedBcvRate,
    appliedBcvEffectiveDate: params.appliedBcvEffectiveDate,
    paymentDate: params.paymentDate,
    receiptImageDataUrl: params.receiptImageDataUrl,
    status: 'PENDING',
    rejectionReason: null,
    reviewedBy: null,
    reviewedAt: null,
    confirmedUsdCents: null,
    idempotencyKey: params.idempotencyKey,
    createdAt: now,
  };

  // Pending report uses order/suspense pair — NEVER credits CUENTA_POR_COBRAR or real cash
  const ledgerEntry: DoubleLedgerEntry = {
    id: `LED_REP_${params.reportId}`,
    eventId: `EVT_REP_${params.reportId}`,
    eventType: 'PAYMENT_REPORTED',
    customerId: params.customerId,
    contractId: params.contract.id,
    installmentId: params.installment.id,
    paymentReportId: params.reportId,
    debitAccount: 'PAGO_REPORTADO_PENDIENTE',
    creditAccount: 'CONTRA_PAGO_REPORTADO',
    amountUsdCents: params.expectedAmountUsdCents,
    amountVesCents: params.reportedAmountVesCents,
    bcvRateSnapshot: params.appliedBcvRate,
    description: `Reporte pendiente ref. ${report.referenceNumber} (${report.originBank}) — NO contado como efectivo`,
    actorUid: params.customerId,
    createdAt: now,
  };

  return { report, ledgerEntry };
}

export function confirmPaymentReport(params: {
  report: PaymentReport;
  contract: CreditContract;
  installment: CreditInstallment;
  profile: CreditProfile;
  ruleVersion: CreditRuleVersion;
  actorUid: string;
  actorRole: 'client' | 'staff' | 'owner';
  confirmedUsdCents?: number; // Defaults to expectedAmountUsdCents (supports partial)
  existingConfirmedReports: PaymentReport[];
  nowIso?: string;
}): {
  updatedReport: PaymentReport;
  updatedInstallment: CreditInstallment;
  updatedContract: CreditContract;
  updatedProfile: CreditProfile;
  ledgerEntry: DoubleLedgerEntry;
  ledgerEntries: DoubleLedgerEntry[];
} {
  const now = params.nowIso || new Date().toISOString();

  // Security: clients can NEVER confirm their own payments
  if (params.actorRole !== 'owner' && params.actorRole !== 'staff') {
    throw new Error('Permiso denegado: un cliente nunca puede confirmar pagos.');
  }
  if (params.report.customerId === params.actorUid && params.actorRole !== 'owner') {
    throw new Error('No puedes confirmar un pago propio.');
  }

  // Concurrency / idempotency guard: already confirmed or rejected cannot be confirmed again
  if (params.report.status === 'CONFIRMED' || params.report.status === 'PARTIAL') {
    throw new Error('Este reporte de pago ya fue confirmado previamente (protección contra duplicación).');
  }
  if (params.report.status === 'REJECTED') {
    throw new Error('No se puede confirmar un reporte previamente rechazado.');
  }

  // Duplicate confirmed reference protection
  const fp = buildReferenceFingerprint(params.report.originBank, params.report.referenceNumber);
  const alreadyConfirmedSameRef = params.existingConfirmedReports.some(
    (r) =>
      r.id !== params.report.id &&
      (r.status === 'CONFIRMED' || r.status === 'PARTIAL') &&
      buildReferenceFingerprint(r.originBank, r.referenceNumber) === fp
  );
  if (alreadyConfirmedSameRef) {
    throw new Error(
      `La referencia ${params.report.referenceNumber} ya fue confirmada en otro pago.`
    );
  }

  const usdToApply = params.confirmedUsdCents ?? params.report.expectedAmountUsdCents;
  const instResult = applyConfirmedInstallmentPayment({
    contract: params.contract,
    installment: params.installment,
    confirmedUsdCents: usdToApply,
    confirmedRateBcv: params.report.appliedBcvRate,
    confirmedRateDate: params.report.appliedBcvEffectiveDate,
    confirmedAmountVesCents: params.report.reportedAmountVesCents,
    paidAtIso: now,
  });

  const updatedProfile = applyConfirmedPaymentToProfile({
    profile: params.profile,
    ruleVersion: params.ruleVersion,
    paidUsdCents: usdToApply,
    wasOnTime: instResult.wasOnTime,
    wasEarly: instResult.isEarly,
    contractCompleted: instResult.contractCompleted,
    nowIso: now,
  });

  const updatedReport: PaymentReport = {
    ...params.report,
    status: instResult.isPartial ? 'PARTIAL' : 'CONFIRMED',
    reviewedBy: params.actorUid,
    reviewedAt: now,
    confirmedUsdCents: usdToApply,
  };

  // 1) Reverse order/suspense pair so pending report balance clears to 0
  const reversalEntry: DoubleLedgerEntry = {
    id: `LED_REV_${params.report.id}`,
    eventId: `EVT_CONF_${params.report.id}`,
    eventType: 'PAYMENT_CONFIRMED',
    customerId: params.report.customerId,
    contractId: params.contract.id,
    installmentId: params.installment.id,
    paymentReportId: params.report.id,
    debitAccount: 'CONTRA_PAGO_REPORTADO',
    creditAccount: 'PAGO_REPORTADO_PENDIENTE',
    amountUsdCents: params.report.expectedAmountUsdCents,
    amountVesCents: params.report.reportedAmountVesCents,
    bcvRateSnapshot: params.report.appliedBcvRate,
    description: `Cierre de reporte en tránsito ref. ${params.report.referenceNumber}`,
    actorUid: params.actorUid,
    createdAt: now,
  };

  // 2) ONLY upon confirmation does real cash enter EFECTIVO_RECIBIDO_CONFIRMADO and credit CUENTA_POR_COBRAR
  const ledgerEntry: DoubleLedgerEntry = {
    id: `LED_CONF_${params.report.id}`,
    eventId: `EVT_CONF_${params.report.id}`,
    eventType: 'PAYMENT_CONFIRMED',
    customerId: params.report.customerId,
    contractId: params.contract.id,
    installmentId: params.installment.id,
    paymentReportId: params.report.id,
    debitAccount: 'EFECTIVO_RECIBIDO_CONFIRMADO',
    creditAccount: 'CUENTA_POR_COBRAR',
    amountUsdCents: usdToApply,
    amountVesCents: params.report.reportedAmountVesCents,
    bcvRateSnapshot: params.report.appliedBcvRate,
    description: `Pago confirmado ref. ${params.report.referenceNumber} (${params.report.originBank}) @ BCV ${params.report.appliedBcvRate}`,
    actorUid: params.actorUid,
    createdAt: now,
  };

  return {
    updatedReport,
    updatedInstallment: instResult.updatedInstallment,
    updatedContract: instResult.updatedContract,
    updatedProfile,
    ledgerEntry,
    ledgerEntries: [reversalEntry, ledgerEntry],
  };
}

export function rejectPaymentReport(params: {
  report: PaymentReport;
  actorUid: string;
  actorRole: 'client' | 'staff' | 'owner';
  reason: string;
  nowIso?: string;
}): PaymentReport {
  if (params.actorRole !== 'owner' && params.actorRole !== 'staff') {
    throw new Error('Permiso denegado para rechazar reportes de pago.');
  }
  if (params.report.status === 'CONFIRMED' || params.report.status === 'PARTIAL') {
    throw new Error('No se puede rechazar un pago ya confirmado; registre una reversión autorizada.');
  }
  if (!params.reason.trim() || params.reason.trim().length < 5) {
    throw new Error('El rechazo requiere un motivo claro para notificar al cliente.');
  }
  return {
    ...params.report,
    status: 'REJECTED',
    rejectionReason: params.reason.trim(),
    reviewedBy: params.actorUid,
    reviewedAt: params.nowIso || new Date().toISOString(),
  };
}

/**
 * Computes real received cash vs net pending reported vs accounts receivable from double-entry ledger.
 * Pending payment reports NEVER increase real received cash or reduce CUENTA_POR_COBRAR.
 */
export function summarizeDoubleLedger(entries: DoubleLedgerEntry[]): {
  confirmedCashUsdCents: number;
  pendingReportedUsdCents: number;
  netAccountsReceivableCents: number;
  totalOriginatedPrincipalCents: number;
  totalFinancingFeesCents: number;
} {
  let confirmedCashUsdCents = 0;
  let pendingReportedUsdCents = 0;
  let netAccountsReceivableCents = 0;
  let totalOriginatedPrincipalCents = 0;
  let totalFinancingFeesCents = 0;

  for (const e of entries) {
    if (e.debitAccount === 'EFECTIVO_RECIBIDO_CONFIRMADO') {
      confirmedCashUsdCents += e.amountUsdCents;
    }
    if (e.creditAccount === 'EFECTIVO_RECIBIDO_CONFIRMADO') {
      confirmedCashUsdCents -= e.amountUsdCents;
    }
    if (e.debitAccount === 'PAGO_REPORTADO_PENDIENTE') {
      pendingReportedUsdCents += e.amountUsdCents;
    }
    if (e.creditAccount === 'PAGO_REPORTADO_PENDIENTE') {
      pendingReportedUsdCents -= e.amountUsdCents;
    }
    if (e.debitAccount === 'CUENTA_POR_COBRAR') {
      netAccountsReceivableCents += e.amountUsdCents;
    }
    if (e.creditAccount === 'CUENTA_POR_COBRAR') {
      netAccountsReceivableCents -= e.amountUsdCents;
    }
    if (e.eventType === 'CREDIT_ORIGINATION') {
      if (e.creditAccount === 'SERVICIO_VENDIDO_CONTADO') {
        totalOriginatedPrincipalCents += e.amountUsdCents;
      } else if (e.creditAccount === 'CARGO_FINANCIAMIENTO') {
        totalFinancingFeesCents += e.amountUsdCents;
      }
    }
  }

  return {
    confirmedCashUsdCents,
    pendingReportedUsdCents: Math.max(0, pendingReportedUsdCents),
    netAccountsReceivableCents: Math.max(0, netAccountsReceivableCents),
    totalOriginatedPrincipalCents,
    totalFinancingFeesCents,
  };
}
