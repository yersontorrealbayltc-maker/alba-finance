import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SIMULATION_DEFAULT_RULE_VERSION,
  type BankAccountConfig,
  type BcvRateRecord,
  type CreditInstallment,
  type CreditProfile,
  type InflationObservation,
  type PaymentReport,
} from '../shared/albaCredit/types';
import {
  computeFeeCents,
  convertUsdCentsToVesCents,
  splitInstallmentsExact,
} from '../shared/albaCredit/money';
import {
  applyConfirmedPaymentToProfile,
  computeMaxUsableBonusCents,
  createInitialCreditProfile,
  getEffectiveBonusBalanceCents,
} from '../shared/albaCredit/levelsEngine';
import {
  applyConfirmedInstallmentPayment,
  assignInstallmentMonthAndDays,
  computeInstallmentLateFeeCents,
  computeInstallmentSurchargeBps,
  generateQuincenalDueDates,
  originateCredit,
  previewCreditPlan,
} from '../shared/albaCredit/installmentEngine';
import { quoteVesFromOfficialBcv } from '../shared/albaCredit/bcvEngine';
import { evaluateInflationMonitor } from '../shared/albaCredit/inflationMonitor';
import {
  confirmPaymentReport,
  createPaymentReport,
  summarizeDoubleLedger,
} from '../shared/albaCredit/paymentVerificationEngine';
import { evaluateInstallmentReminder } from '../shared/albaCredit/collectionsEngine';

function makePlataProfile(limitCents = 2500): CreditProfile {
  return {
    ...createInitialCreditProfile({
      customerId: 'client-1',
      customerName: 'Carlos Test',
      customerEmail: 'carlos@example.com',
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
    }),
    tierId: 'plata',
    creditLimitCents: limitCents,
    availableCreditCents: limitCents,
  };
}

const SAMPLE_BANK: BankAccountConfig = {
  id: 'bank-1',
  bankName: 'Banco de Venezuela',
  accountHolder: 'Alba Fitness C.A.',
  taxOrPersonalId: 'J-50123456-7',
  accountNumberOrPhone: '0412-1234567',
  accountType: 'pago_movil',
  currency: 'VES',
  instructions: 'Enviar captura legible',
  active: true,
  updatedBy: 'owner-1',
  updatedAt: '2026-12-31T10:00:00.000Z',
};

const SAMPLE_BCV: BcvRateRecord = {
  id: 'bcv-1',
  source: 'Banco Central de Venezuela',
  sourceUrl: 'https://www.bcv.org.ve/',
  rate: 52.5,
  currencyPair: 'USD/VES',
  effectiveDate: '2026-12-31',
  publishedAt: '2026-12-31T08:00:00.000Z',
  fetchedAt: '2026-12-31T09:00:00.000Z',
  verificationStatus: 'VERIFICADO',
  payloadHash: 'sha256-sample',
};

describe('Alba Credit — 24 Pruebas Obligatorias (Fase 12)', () => {
  it('1. Cálculo USD 18 + 15% = USD 20.70 (aritmética entera en centavos)', () => {
    const feeCents = computeFeeCents(1800, 1500);
    expect(feeCents).toBe(270);
    expect(1800 + feeCents).toBe(2070);
  });

  it('2. Tres cuotas suman exactamente USD 22.68 ($7.56 cada una con recargo 26% a 45 días)', () => {
    const plan = previewCreditPlan({
      cashPriceCents: 1800,
      tierId: 'plata',
      installmentCount: 3,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: ['2027-01-16', '2027-01-31', '2027-02-15'],
    });
    expect(plan.totalFinancedCents).toBe(2268);
    expect(plan.installments.map((i) => i.amountUsdCents)).toEqual([756, 756, 756]);
    expect(plan.installments.reduce((s, i) => s + i.amountUsdCents, 0)).toBe(2268);
  });

  it('3. Redondeo y residuo de centavos correctos (último centavo asignado a cuota final)', () => {
    // 1000 cents / 3 = 333, 333, 334 -> sum === 1000
    const parts = splitInstallmentsExact(1000, 3);
    expect(parts).toEqual([333, 333, 334]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1000);
  });

  it('4. Cuarta cuota con vencimiento en el mismo mes calendario se bloquea (sumando todos los créditos)', () => {
    const profile = makePlataProfile(5000);
    const first = originateCredit({
      contractId: 'CR-1',
      profile,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2027-01',
      cashPriceCents: 1800,
      installmentCount: 3,
      dueDates: ['2027-01-05', '2027-01-15', '2027-01-25'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    // Attempting a 2nd credit with a 4th installment in 2027-01 MUST throw
    expect(() =>
      originateCredit({
        contractId: 'CR-2',
        profile: first.updatedProfile,
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
        serviceModality: 'semana',
        servicePeriodKey: 'SEM-2027-W02',
        cashPriceCents: 500,
        installmentCount: 1,
        dueDates: ['2027-01-28'],
        existingActiveInstallments: first.installments,
        existingContracts: [first.contract],
        gymCurrentExposureCents: first.contract.totalFinancedCents,
        acceptedByCustomerAt: '2027-01-02T10:00:00.000Z',
        createdBy: 'owner-1',
      })
    ).toThrow(/Límite mensual excedido/);
  });

  it('5. Regla 1B-B: el bono del nivel NO bloquea solicitar crédito y el tope global emite alerta sin bloquear al cliente', () => {
    const lowProfile = makePlataProfile(0); // $0 bonus / limit -> still allowed to request/originate credit
    const res = originateCredit({
      contractId: 'CR-LOW',
      profile: lowProfile,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2027-01',
      cashPriceCents: 1800,
      installmentCount: 3,
      dueDates: ['2027-01-10', '2027-02-10', '2027-03-10'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 50000, // Exceeds global threshold -> alert only, no throw
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });
    expect(res.contract.totalFinancedCents).toBe(2268);
    expect(res.globalExposureAlert).toBe(true);
  });

  it('6. Cliente con deuda vencida no obtiene nuevo crédito', () => {
    const profile = makePlataProfile(5000);
    const overdueInst: CreditInstallment = {
      id: 'CR-OLD_I1',
      contractId: 'CR-OLD',
      customerId: 'client-1',
      installmentNumber: 1,
      totalInstallments: 1,
      dueDate: '2026-12-01',
      dueMonth: '2026-12',
      amountUsdCents: 500,
      paidUsdCents: 0,
      remainingUsdCents: 500,
      status: 'vencida',
    };
    expect(() =>
      originateCredit({
        contractId: 'CR-NEW',
        profile,
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
        serviceModality: 'sesion',
        servicePeriodKey: 'SES-2027-01-02',
        cashPriceCents: 150,
        installmentCount: 1,
        dueDates: ['2027-01-10'],
        existingActiveInstallments: [overdueInst],
        existingContracts: [],
        gymCurrentExposureCents: 0,
        acceptedByCustomerAt: '2027-01-02T10:00:00.000Z',
        createdBy: 'owner-1',
      })
    ).toThrow(/cuota vencida/);
  });

  it('7. Pago anticipado actualiza saldo correctamente y marca pago anticipado', () => {
    const orig = originateCredit({
      contractId: 'CR-EARLY',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2027-01',
      cashPriceCents: 1800,
      installmentCount: 3,
      dueDates: ['2027-01-15', '2027-02-15', '2027-03-15'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const res = applyConfirmedInstallmentPayment({
      contract: orig.contract,
      installment: orig.installments[0],
      confirmedUsdCents: 756,
      confirmedRateBcv: 52.5,
      confirmedRateDate: '2027-01-05',
      confirmedAmountVesCents: convertUsdCentsToVesCents(756, 52.5),
      paidAtIso: '2027-01-05T12:00:00.000Z', // 10 days early
    });
    expect(res.isEarly).toBe(true);
    expect(res.wasOnTime).toBe(true);
    expect(res.updatedInstallment.status).toBe('pagada');
    expect(res.updatedInstallment.remainingUsdCents).toBe(0);
    expect(res.updatedContract.remainingUsdCents).toBe(1512);
  });

  it('8. Pago parcial mantiene saldo pendiente exacto', () => {
    const orig = originateCredit({
      contractId: 'CR-PART',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2027-01',
      cashPriceCents: 1800,
      installmentCount: 3,
      dueDates: ['2027-01-15', '2027-02-15', '2027-03-15'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const res = applyConfirmedInstallmentPayment({
      contract: orig.contract,
      installment: orig.installments[0],
      confirmedUsdCents: 300, // $3.00 partial out of $7.56
      confirmedRateBcv: 52.5,
      confirmedRateDate: '2027-01-10',
      confirmedAmountVesCents: convertUsdCentsToVesCents(300, 52.5),
      paidAtIso: '2027-01-10T12:00:00.000Z',
    });
    expect(res.isPartial).toBe(true);
    expect(res.updatedInstallment.remainingUsdCents).toBe(456);
    expect(res.updatedContract.remainingUsdCents).toBe(1968);
  });

  it('9. Tasa BCV faltante/no verificable no produce un monto inventado', () => {
    const quote = quoteVesFromOfficialBcv({
      usdCents: 690,
      latestOfficialRate: null,
      todayIso: '2027-01-05',
      allowWeekendHolidayFallback: true,
    });
    expect(quote.available).toBe(false);
    expect(quote.vesCents).toBeNull();
    expect(quote.verificationStatus).toBe('INDISPONIBLE');
  });

  it('10. Fin de semana/feriado utiliza únicamente última tasa oficial vigente si la política lo permite', () => {
    // 2027-01-02 is Saturday; Friday rate is 2027-01-01
    const fridayBcv: BcvRateRecord = { ...SAMPLE_BCV, effectiveDate: '2027-01-01' };
    const allowed = quoteVesFromOfficialBcv({
      usdCents: 690,
      latestOfficialRate: fridayBcv,
      todayIso: '2027-01-02',
      allowWeekendHolidayFallback: true,
    });
    expect(allowed.available).toBe(true);
    expect(allowed.usedWeekendHolidayFallback).toBe(true);
    expect(allowed.effectiveDate).toBe('2027-01-01');

    const disallowed = quoteVesFromOfficialBcv({
      usdCents: 690,
      latestOfficialRate: fridayBcv,
      todayIso: '2027-01-02',
      allowWeekendHolidayFallback: false,
    });
    expect(disallowed.available).toBe(false);
  });

  it('11. Pago conserva fotografía de tasa histórica', () => {
    const orig = originateCredit({
      contractId: 'CR-HIST',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'semana',
      servicePeriodKey: 'SEM-2027-W01',
      cashPriceCents: 500,
      installmentCount: 1,
      dueDates: ['2027-01-10'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const paid = applyConfirmedInstallmentPayment({
      contract: orig.contract,
      installment: orig.installments[0],
      confirmedUsdCents: orig.installments[0].amountUsdCents,
      confirmedRateBcv: 51.25,
      confirmedRateDate: '2027-01-04',
      confirmedAmountVesCents: convertUsdCentsToVesCents(orig.installments[0].amountUsdCents, 51.25),
      paidAtIso: '2027-01-04T15:00:00.000Z',
    });
    expect(paid.updatedInstallment.confirmedRateBcv).toBe(51.25);
    expect(paid.updatedInstallment.confirmedRateDate).toBe('2027-01-04');
  });

  it('12. IPC no publicado aparece como pendiente', () => {
    const mon = evaluateInflationMonitor({
      periodStart: '2026-11-01',
      periodEnd: '2026-12-31',
      bcvStartRate: 45,
      bcvEndRate: 52.5,
      ipcStart: null,
      ipcEnd: null,
    });
    expect(mon.qualityStatus).toBe('PENDIENTE');
    expect(mon.inflacionIPCPercent).toBeNull();
    expect(mon.brechaPercent).toBeNull();
  });

  it('13. Brecha BCV/IPC se calcula correctamente con periodos comparables', () => {
    const ipcStart: InflationObservation = {
      id: 'ipc-1',
      period: '2026-11',
      ipcIndex: 100,
      source: 'BCV',
      methodology: 'INPC',
      publishedAt: '2026-12-01T00:00:00.000Z',
      fetchedAt: '2026-12-01T00:00:00.000Z',
      qualityStatus: 'VERIFICADO',
    };
    const ipcEnd: InflationObservation = {
      ...ipcStart,
      id: 'ipc-2',
      period: '2026-12',
      ipcIndex: 112,
    };
    // BCV: 50 -> 55 (+10%), IPC: 100 -> 112 (+12%) => brecha = -2%
    const mon = evaluateInflationMonitor({
      periodStart: '2026-11-01',
      periodEnd: '2026-12-31',
      bcvStartRate: 50,
      bcvEndRate: 55,
      ipcStart,
      ipcEnd,
    });
    expect(mon.variacionBCVPercent).toBe(10);
    expect(mon.inflacionIPCPercent).toBe(12);
    expect(mon.brechaPercent).toBe(-2);
    expect(mon.qualityStatus).toBe('VERIFICADO');
  });

  it('14. Inflation Monitor es solo lectura y jamás modifica deudas existentes', () => {
    const orig = originateCredit({
      contractId: 'CR-MON',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2027-01',
      cashPriceCents: 1800,
      installmentCount: 3,
      dueDates: ['2027-01-15', '2027-02-15', '2027-03-15'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });
    const beforeSnapshot = JSON.stringify(orig.contract);
    evaluateInflationMonitor({
      periodStart: '2026-11-01',
      periodEnd: '2026-12-31',
      bcvStartRate: 40,
      bcvEndRate: 60,
      ipcStart: null,
      ipcEnd: null,
    });
    expect(JSON.stringify(orig.contract)).toBe(beforeSnapshot);
  });

  it('15. Referencia bancaria duplicada no puede reportarse ni confirmarse dos veces', () => {
    const orig = originateCredit({
      contractId: 'CR-DUP',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2027-01',
      cashPriceCents: 1800,
      installmentCount: 3,
      dueDates: ['2027-01-15', '2027-02-15', '2027-03-15'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const first = createPaymentReport({
      reportId: 'REP-1',
      customerId: 'client-1',
      customerName: 'Carlos Test',
      contract: orig.contract,
      installment: orig.installments[0],
      activeBankAccounts: [SAMPLE_BANK],
      selectedBankAccountId: SAMPLE_BANK.id,
      originBank: 'Banesco',
      referenceNumber: '99887766',
      reportedAmountVesCents: convertUsdCentsToVesCents(690, 52.5),
      expectedAmountVesCents: convertUsdCentsToVesCents(690, 52.5),
      expectedAmountUsdCents: 690,
      appliedBcvRate: 52.5,
      appliedBcvEffectiveDate: '2026-12-31',
      paymentDate: '2026-12-31',
      receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      existingReports: [],
      idempotencyKey: 'idem-1',
    });

    expect(() =>
      createPaymentReport({
        reportId: 'REP-2',
        customerId: 'client-1',
        customerName: 'Carlos Test',
        contract: orig.contract,
        installment: orig.installments[1],
        activeBankAccounts: [SAMPLE_BANK],
        selectedBankAccountId: SAMPLE_BANK.id,
        originBank: 'Banesco',
        referenceNumber: '99887766',
        reportedAmountVesCents: convertUsdCentsToVesCents(690, 52.5),
        expectedAmountVesCents: convertUsdCentsToVesCents(690, 52.5),
        expectedAmountUsdCents: 690,
        appliedBcvRate: 52.5,
        appliedBcvEffectiveDate: '2026-12-31',
        paymentDate: '2026-12-31',
        receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        existingReports: [first.report],
        idempotencyKey: 'idem-2',
      })
    ).toThrow(/ya fue reportada/);
  });

  it('16. Cliente nunca puede confirmar su propio pago', () => {
    const orig = originateCredit({
      contractId: 'CR-SELF',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'semana',
      servicePeriodKey: 'SEM-2027-W01',
      cashPriceCents: 500,
      installmentCount: 1,
      dueDates: ['2027-01-10'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const rep = createPaymentReport({
      reportId: 'REP-SELF',
      customerId: 'client-1',
      customerName: 'Carlos Test',
      contract: orig.contract,
      installment: orig.installments[0],
      activeBankAccounts: [SAMPLE_BANK],
      selectedBankAccountId: SAMPLE_BANK.id,
      originBank: 'Mercantil',
      referenceNumber: '11223344',
      reportedAmountVesCents: 30000,
      expectedAmountVesCents: 30000,
      expectedAmountUsdCents: orig.installments[0].amountUsdCents,
      appliedBcvRate: 52.5,
      appliedBcvEffectiveDate: '2026-12-31',
      paymentDate: '2026-12-31',
      receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      existingReports: [],
      idempotencyKey: 'idem-self',
    });

    expect(() =>
      confirmPaymentReport({
        report: rep.report,
        contract: orig.contract,
        installment: orig.installments[0],
        profile: orig.updatedProfile,
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
        actorUid: 'client-1',
        actorRole: 'client',
        existingConfirmedReports: [],
      })
    ).toThrow(/cliente nunca puede confirmar/);
  });

  it('17-19. Reglas de seguridad Firestore aíslan clientes, bloquean finanzas a staff/entrenadores y tasas a no-owner', () => {
    const rulesText = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    // 17. Client cannot read other clients' credit contracts/installments/payment_reports
    expect(rulesText).toContain('match /credit_contracts/{contractId}');
    expect(rulesText).toContain('resource.data.customerId == request.auth.uid');
    // 18. Trainer/staff cannot read Alba Finance ledger or double ledger (owner ONLY)
    expect(rulesText).toContain('match /alba_finance_ledger/{entryId}');
    expect(rulesText).toContain('match /finance_double_ledger/{entryId}');
    expect(rulesText).toMatch(/match \/finance_double_ledger\/\{entryId\}\s*\{\s*allow get, list: if isOwner\(\);/);
    // 19. Unauthorized admin/staff cannot modify credit_rule_versions or bcv_rates directly
    expect(rulesText).toMatch(/match \/bcv_rates\/\{rateId\}\s*\{\s*allow get, list: if isAuthorizedStaff\(\);\s*allow write: if false;/);
    expect(rulesText).toMatch(/match \/credit_rule_versions\/\{versionId\}[\s\S]*?allow create: if isOwner\(\)/);
  });

  it('20. Confirmación simultánea / repetida no duplica el pago', () => {
    const orig = originateCredit({
      contractId: 'CR-CONC',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'semana',
      servicePeriodKey: 'SEM-2027-W01',
      cashPriceCents: 500,
      installmentCount: 1,
      dueDates: ['2027-01-10'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const rep = createPaymentReport({
      reportId: 'REP-CONC',
      customerId: 'client-1',
      customerName: 'Carlos Test',
      contract: orig.contract,
      installment: orig.installments[0],
      activeBankAccounts: [SAMPLE_BANK],
      selectedBankAccountId: SAMPLE_BANK.id,
      originBank: 'Banesco',
      referenceNumber: '55443322',
      reportedAmountVesCents: 30000,
      expectedAmountVesCents: 30000,
      expectedAmountUsdCents: orig.installments[0].amountUsdCents,
      appliedBcvRate: 52.5,
      appliedBcvEffectiveDate: '2026-12-31',
      paymentDate: '2026-12-31',
      receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      existingReports: [],
      idempotencyKey: 'idem-conc',
    });

    const firstConfirm = confirmPaymentReport({
      report: rep.report,
      contract: orig.contract,
      installment: orig.installments[0],
      profile: orig.updatedProfile,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      actorUid: 'owner-1',
      actorRole: 'owner',
      existingConfirmedReports: [],
    });

    expect(() =>
      confirmPaymentReport({
        report: firstConfirm.updatedReport,
        contract: firstConfirm.updatedContract,
        installment: firstConfirm.updatedInstallment,
        profile: firstConfirm.updatedProfile,
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
        actorUid: 'owner-1',
        actorRole: 'owner',
        existingConfirmedReports: [firstConfirm.updatedReport],
      })
    ).toThrow(/ya fue confirmado/);
  });

  it('21. Reporte pendiente NO incrementa efectivo recibido ni ingresos cobrados', () => {
    const orig = originateCredit({
      contractId: 'CR-PEND',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'semana',
      servicePeriodKey: 'SEM-2027-W01',
      cashPriceCents: 500,
      installmentCount: 1,
      dueDates: ['2027-01-10'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const rep = createPaymentReport({
      reportId: 'REP-PEND',
      customerId: 'client-1',
      customerName: 'Carlos Test',
      contract: orig.contract,
      installment: orig.installments[0],
      activeBankAccounts: [SAMPLE_BANK],
      selectedBankAccountId: SAMPLE_BANK.id,
      originBank: 'BDV',
      referenceNumber: '77665544',
      reportedAmountVesCents: 30000,
      expectedAmountVesCents: 30000,
      expectedAmountUsdCents: orig.installments[0].amountUsdCents,
      appliedBcvRate: 52.5,
      appliedBcvEffectiveDate: '2026-12-31',
      paymentDate: '2026-12-31',
      receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      existingReports: [],
      idempotencyKey: 'idem-pend',
    });

    const summary = summarizeDoubleLedger([rep.ledgerEntry]);
    expect(summary.confirmedCashUsdCents).toBe(0);
    expect(summary.pendingReportedUsdCents).toBe(orig.installments[0].amountUsdCents);
  });

  it('22. Recordatorio NO se envía si la cuota ya fue pagada', () => {
    const paidInst: CreditInstallment = {
      id: 'CR-1_I1',
      contractId: 'CR-1',
      customerId: 'client-1',
      installmentNumber: 1,
      totalInstallments: 1,
      dueDate: '2027-01-10',
      dueMonth: '2027-01',
      amountUsdCents: 690,
      paidUsdCents: 690,
      remainingUsdCents: 0,
      status: 'pagada',
    };
    const ev = evaluateInstallmentReminder({
      installment: paidInst,
      todayIso: '2027-01-10',
      confirmedReportsForInstallment: [],
    });
    expect(ev.shouldSend).toBe(false);
  });

  it('23. Datos bancarios no configurados bloquean el flujo de reporte de pago', () => {
    const orig = originateCredit({
      contractId: 'CR-NOBANK',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'semana',
      servicePeriodKey: 'SEM-2027-W01',
      cashPriceCents: 500,
      installmentCount: 1,
      dueDates: ['2027-01-10'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    expect(() =>
      createPaymentReport({
        reportId: 'REP-NOBANK',
        customerId: 'client-1',
        customerName: 'Carlos Test',
        contract: orig.contract,
        installment: orig.installments[0],
        activeBankAccounts: [],
        selectedBankAccountId: 'bank-1',
        originBank: 'BDV',
        referenceNumber: '123456',
        reportedAmountVesCents: 30000,
        expectedAmountVesCents: 30000,
        expectedAmountUsdCents: orig.installments[0].amountUsdCents,
        appliedBcvRate: 52.5,
        appliedBcvEffectiveDate: '2026-12-31',
        paymentDate: '2026-12-31',
        receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        existingReports: [],
        idempotencyKey: 'idem-nobank',
      })
    ).toThrow(/datos bancarios receptores no están configurados/);
  });

  it('24. Cambiar reglas futuras NO altera contratos históricos ya congelados', () => {
    const orig = originateCredit({
      contractId: 'CR-FREEZE',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2027-01',
      cashPriceCents: 1800,
      installmentCount: 3,
      dueDates: ['2027-01-15', '2027-02-15', '2027-03-15'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const newRules = {
      ...SIMULATION_DEFAULT_RULE_VERSION,
      versionId: 'sim-v3.0.0',
      tiers: {
        ...SIMULATION_DEFAULT_RULE_VERSION.tiers,
        plata: {
          ...SIMULATION_DEFAULT_RULE_VERSION.tiers.plata,
          financingFeeBps: 2500, // Changed from 15% to 25%
        },
      },
    };

    // Historical contract retains frozen snapshot (26% / $22.68)
    expect(orig.contract.ruleVersionId).toBe(SIMULATION_DEFAULT_RULE_VERSION.versionId);
    expect(orig.contract.financingFeeBpsApplied).toBe(2600);
    expect(orig.contract.totalFinancedCents).toBe(2268);

    // New contract uses updated inflation/surcharge rule version without altering historical contract
    const futurePlan = previewCreditPlan({
      cashPriceCents: 1800,
      tierId: 'plata',
      installmentCount: 3,
      ruleVersion: { ...newRules, installmentFeeBaseBps: { 1: 630, 2: 1060, 3: 1890 } },
      dueDates: ['2027-04-15', '2027-05-15', '2027-06-15'],
    });
    expect(futurePlan.totalFinancedCents).toBe(2340); // 1800 * (1 + 30%) = 2340
  });

  it('25. Proyección mensual de flujo de caja y asistente financiero son estrictamente de solo lectura', async () => {
    const { buildCashflowForecast, answerFinancialQuestion } = await import('../shared/albaCredit/financialAssistant');
    const sampleInstallments = [
      {
        id: 'i1',
        contractId: 'c1',
        customerId: 'u1',
        installmentNumber: 1,
        totalInstallments: 2,
        dueDate: '2027-01-15',
        dueMonth: '2027-01',
        amountUsdCents: 690,
        paidUsdCents: 0,
        remainingUsdCents: 690,
        status: 'pendiente' as const,
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
      {
        id: 'i2',
        contractId: 'c1',
        customerId: 'u1',
        installmentNumber: 2,
        totalInstallments: 2,
        dueDate: '2027-02-20',
        dueMonth: '2027-02',
        amountUsdCents: 690,
        paidUsdCents: 0,
        remainingUsdCents: 690,
        status: 'proxima' as const,
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    ];
    const forecast = buildCashflowForecast(sampleInstallments);
    expect(forecast).toEqual([
      { month: '2027-01', expectedInstallmentCents: 690, installmentCount: 1 },
      { month: '2027-02', expectedInstallmentCents: 690, installmentCount: 1 },
    ]);

    const ans = answerFinancialQuestion({
      question: '¿Cuánto hay por cobrar en cartera?',
      todayIso: '2027-01-01',
      realCashCents: 14500,
      monthIncomeCents: 18000,
      monthExpensesCents: 3500,
      fiadoReceivableCents: 500,
      creditReceivableCents: 1380,
      recoveredThisMonthCents: 2500,
      overdueClients: [],
      installments: sampleInstallments,
      topExpenseCategories: [{ category: 'Mantenimiento', cents: 2000 }],
    });
    expect(ans.answer).toContain('$18.80');
    expect(ans.disclaimer).toContain('solo lectura');
  });

  it('26. Regla 1B-A: Bono de regalo limitado al 50%, descontado antes del recargo y regeneración Platino cada 90 días', () => {
    // Max 50% of $18.00 = $9.00 even if client has $27.00 Platino bonus
    expect(
      computeMaxUsableBonusCents({
        amountCents: 1800,
        availableBonusCents: 2700,
      }).maxUsableCents
    ).toBe(900);

    // Monthly gym budget cap protection
    const capped = computeMaxUsableBonusCents({
      amountCents: 1800,
      availableBonusCents: 2700,
      monthlyBudgetRemainingCents: 400,
    });
    expect(capped.maxUsableCents).toBe(400);
    expect(capped.budgetExhausted).toBe(true);

    // Bonus deducted before fee: $18 - $6 bonus = $12 principal -> +15% ($1.80) = $13.80
    const plan = previewCreditPlan({
      cashPriceCents: 1800,
      bonusAppliedCents: 600,
      tierId: 'plata',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: ['2027-01-10', '2027-01-25'],
    });
    expect(plan.netPrincipalCents).toBe(1200);
    expect(plan.financingFeeCents).toBe(216);
    expect(plan.totalFinancedCents).toBe(1416);

    // Platino $9 refill ONLY when ALL 3 conditions hold: >=180 days (6 months), >=$108 (10800c) real cash paid on time, no overdue
    const platinoDepletedEarly: CreditProfile = {
      ...makePlataProfile(2700),
      tierId: 'platino',
      bonusBalanceCents: 0,
      bonusReservedCents: 0,
      bonusDepletedAt: '2026-06-01T00:00:00.000Z',
      paidSinceDepletedCents: 5400, // Only $54 paid (< $108 required)
    };
    // 200 days elapsed, but only $54 paid -> NOT eligible
    expect(
      getEffectiveBonusBalanceCents({
        profile: platinoDepletedEarly,
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
        nowIso: '2026-12-20T12:00:00.000Z',
      }).availableBonusCents
    ).toBe(0);

    // $108 paid, but only 90 days elapsed -> NOT eligible
    expect(
      getEffectiveBonusBalanceCents({
        profile: { ...platinoDepletedEarly, paidSinceDepletedCents: 10800 },
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
        nowIso: '2026-09-01T12:00:00.000Z',
      }).availableBonusCents
    ).toBe(0);

    // 180+ days AND $108 paid AND no overdue -> eligible for $9 (900c)
    const regen = getEffectiveBonusBalanceCents({
      profile: { ...platinoDepletedEarly, paidSinceDepletedCents: 10800 },
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      nowIso: '2026-12-20T12:00:00.000Z',
    });
    expect(regen.availableBonusCents).toBe(900);
    expect(regen.regenerated).toBe(true);

    // grantedTiers[] prevents repeating a tier's bonus if user already received Plata
    const repeatGuard = applyConfirmedPaymentToProfile({
      profile: {
        ...createInitialCreditProfile({
          customerId: 'client-repeat',
          customerName: 'Repeat Guard',
          customerEmail: 'repeat@example.com',
          ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
        }),
        points: 25,
        bonusBalanceCents: 0,
        grantedTiers: ['bronce', 'plata'],
      },
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      paidUsdCents: 1000,
      wasOnTime: true,
      wasEarly: false,
      contractCompleted: false,
      nowIso: '2027-01-10T12:00:00.000Z',
    });
    expect(repeatGuard.tierId).toBe('plata');
    expect(repeatGuard.bonusBalanceCents).toBe(0); // Did NOT repeat Plata $9 bonus!
  });

  it('27. Regla 1B-C: Asignación inteligente de mes (>=10 días mes actual, <10 días mes siguiente, o salto si >3 cuotas)', () => {
    // 2027-01-05 -> 26 days left in Jan (>=10) -> stays in 2027-01
    const earlyMonth = assignInstallmentMonthAndDays({
      todayIso: '2027-01-05',
      installmentCount: 2,
      existingActiveInstallments: [],
    });
    expect(earlyMonth.assignedMonth).toBe('2027-01');
    expect(earlyMonth.shiftedForCapacity).toBe(false);
    expect(earlyMonth.suggestedDates).toHaveLength(2);
    expect(earlyMonth.suggestedDates[0] < earlyMonth.suggestedDates[1]).toBe(true);

    // 2027-01-25 -> 6 days left in Jan (<10) -> shifts to 2027-02
    const lateMonth = assignInstallmentMonthAndDays({
      todayIso: '2027-01-25',
      installmentCount: 2,
      existingActiveInstallments: [],
    });
    expect(lateMonth.assignedMonth).toBe('2027-02');

    // 2027-01-05 with 2 existing installments in 2027-01 + 2 new (>3) -> shifts whole plan to 2027-02
    const existingTwo: CreditInstallment[] = [1, 2].map((n) => ({
      id: `EX_${n}`,
      contractId: 'EX',
      customerId: 'client-1',
      installmentNumber: n,
      totalInstallments: 2,
      dueDate: `2027-01-${10 + n}`,
      dueMonth: '2027-01',
      amountUsdCents: 500,
      paidUsdCents: 0,
      remainingUsdCents: 500,
      status: 'pendiente',
    }));
    const crowdedMonth = assignInstallmentMonthAndDays({
      todayIso: '2027-01-05',
      installmentCount: 2,
      existingActiveInstallments: existingTwo,
    });
    expect(crowdedMonth.assignedMonth).toBe('2027-02');
    expect(crowdedMonth.shiftedForCapacity).toBe(true);
  });

  it('28. Regla 1B-D: Puntos (1 pt/$1 real, +5 plan completado, -10 atraso mín 0) y bono no acumulable al subir nivel', () => {
    const start: CreditProfile = {
      ...createInitialCreditProfile({
        customerId: 'client-pts',
        customerName: 'Ana Puntos',
        customerEmail: 'ana@example.com',
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      }),
      points: 20,
      bonusBalanceCents: 400, // Spent $2 of initial $6 Bronce bonus
    };

    // Pays $10 real cash on time + completes contract -> +10 + 5 = +15 pts => 35 pts -> upgrades to Plata ($9 bonus, NOT $4+$9=$13!)
    const upgraded = applyConfirmedPaymentToProfile({
      profile: start,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      paidUsdCents: 1000,
      wasOnTime: true,
      wasEarly: false,
      contractCompleted: true,
      nowIso: '2027-01-10T12:00:00.000Z',
    });
    expect(upgraded.points).toBe(35);
    expect(upgraded.tierId).toBe('plata');
    expect(upgraded.bonusBalanceCents).toBe(900); // Non-stacking Math.max(400, 900)
    expect(upgraded.pointsHistory?.[upgraded.pointsHistory.length - 1]?.delta).toBe(15);

    // Late payment deducts 10 points (never below 0)
    const late = applyConfirmedPaymentToProfile({
      profile: { ...upgraded, points: 6 },
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      paidUsdCents: 500,
      wasOnTime: false,
      wasEarly: false,
      contractCompleted: false,
      nowIso: '2027-01-20T12:00:00.000Z',
    });
    expect(late.points).toBe(0);
    expect(late.pointsHistory?.[late.pointsHistory.length - 1]?.delta).toBe(-10);
  });

  it('29. Métodos de pago: comprobante opcional, Binance Pay y validación de order en firestore.rules', () => {
    const binanceMethod: BankAccountConfig = {
      id: 'bank-binance-1',
      label: 'Binance Pay Alba Fitness',
      bankCode: '',
      bankName: 'Binance Pay',
      accountHolder: 'Alba Fitness C.A.',
      taxOrPersonalId: 'N/A',
      accountNumberOrPhone: 'pagos@albafitness.com',
      accountType: 'binance',
      currency: 'USD',
      instructions: 'Envía solo USDT por Binance Pay',
      order: 2,
      active: true,
      updatedBy: 'owner-1',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };

    const orig = originateCredit({
      contractId: 'CR-BINANCE',
      profile: makePlataProfile(3000),
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      serviceModality: 'semana',
      servicePeriodKey: 'SEM-2027-W02',
      cashPriceCents: 500,
      installmentCount: 1,
      dueDates: ['2027-01-12'],
      existingActiveInstallments: [],
      existingContracts: [],
      gymCurrentExposureCents: 0,
      acceptedByCustomerAt: '2027-01-01T10:00:00.000Z',
      createdBy: 'owner-1',
    });

    const rep = createPaymentReport({
      reportId: 'REP-BINANCE-1',
      customerId: 'client-1',
      customerName: 'Carlos Test',
      contract: orig.contract,
      installment: orig.installments[0],
      activeBankAccounts: [binanceMethod],
      selectedBankAccountId: binanceMethod.id,
      originBank: 'Binance Pay',
      referenceNumber: 'ORD-2839401928',
      reportedAmountVesCents: convertUsdCentsToVesCents(orig.installments[0].remainingUsdCents, 52.5),
      expectedAmountVesCents: convertUsdCentsToVesCents(orig.installments[0].remainingUsdCents, 52.5),
      expectedAmountUsdCents: orig.installments[0].remainingUsdCents,
      appliedBcvRate: 52.5,
      appliedBcvEffectiveDate: '2027-01-01',
      paymentDate: '2027-01-01',
      receiptImageDataUrl: '', // Comprobante opcional
      existingReports: [],
      idempotencyKey: 'idem-binance-1',
    });

    expect(rep.report.status).toBe('PENDING');
    expect(rep.report.receiptImageDataUrl).toBe('');
    expect(rep.report.originBank).toBe('Binance Pay');

    const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rulesText).toContain("'order'");
    expect(rulesText).toContain("data.get('order', 0) is number");
  });

  it('30. Recargos dinámicos 1/2/3 cuotas cada 15 días (10%/18%/26%), ajuste por inflación >10% y mora sobre cuota vencida', () => {
    // 1. Default INFLACION_MENSUAL_BCV = 0.037 (3.7%) -> 10%, 18%, 26%
    expect(computeInstallmentSurchargeBps(1).feeBps).toBe(1000);
    expect(computeInstallmentSurchargeBps(2).feeBps).toBe(1800);
    expect(computeInstallmentSurchargeBps(3).feeBps).toBe(2600);

    // 2. Worked example: principal 1000 (100000c), 2 cuotas, 18% -> total 1180 (118000c), 590 (59000c) each
    const due2 = generateQuincenalDueDates('2027-01-01', 2, 15);
    expect(due2).toEqual(['2027-01-16', '2027-01-31']);
    const plan2 = previewCreditPlan({
      cashPriceCents: 100000,
      tierId: 'bronce',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: due2,
    });
    expect(plan2.financingFeeBps).toBe(1800);
    expect(plan2.totalFinancedCents).toBe(118000);
    expect(plan2.installments.map((i) => i.amountUsdCents)).toEqual([59000, 59000]);

    // 3. 3 cuotas calendar rule:
    // 3a. start=2027-01-01 -> d1=2027-01-16, d2=2027-01-31, d3=2027-02-15 (already next month -> kept)
    const due3AlreadyNext = generateQuincenalDueDates('2027-01-01', 3, 15);
    expect(due3AlreadyNext).toEqual(['2027-01-16', '2027-01-31', '2027-02-15']);
    // 3b. start=2027-01-10 -> d1=2027-01-25, d2=2027-02-09, start+45d=2027-02-24 (same month as d2!) -> moves to 2027-03-01
    const due3MovedNextMonth = generateQuincenalDueDates('2027-01-10', 3, 15);
    expect(due3MovedNextMonth).toEqual(['2027-01-25', '2027-02-09', '2027-03-01']);

    // Mora on 3rd installment counts from its adjusted next-month due date (2027-03-01), NOT day 45 (2027-02-24)
    const moraBeforeAdjustedDue = computeInstallmentLateFeeCents({
      overdueInstallmentRemainingCents: 10000,
      dueDateIso: due3MovedNextMonth[2],
      todayIso: '2027-02-28',
      lateFeeRatePer15DaysBps: 75,
    });
    expect(moraBeforeAdjustedDue.lateFeeCents).toBe(0);
    expect(moraBeforeAdjustedDue.periods).toBe(0);

    // 4. High monthly inflation (>10%) adds +5 percentage points (+500 bps) to all tiers
    const highInfRule = { ...SIMULATION_DEFAULT_RULE_VERSION, bcvMonthlyInflationRate: 0.12 };
    expect(computeInstallmentSurchargeBps(1, highInfRule).highInflationBoostBps).toBe(500);
    expect(computeInstallmentSurchargeBps(1, highInfRule).feeBps).toBe(630 + 1200 + 500);
    expect(computeInstallmentSurchargeBps(2, highInfRule).feeBps).toBe(1060 + 2400 + 500);
    expect(computeInstallmentSurchargeBps(3, highInfRule).feeBps).toBe(1490 + 3600 + 500);

    // 5. Mora calculated ONLY on unpaid overdue installment, per 15-day period (0.75% = 75 bps), NOT daily
    const moraDay5 = computeInstallmentLateFeeCents({
      overdueInstallmentRemainingCents: 10000, // $100 overdue installment (not full principal)
      dueDateIso: '2027-01-16',
      todayIso: '2027-01-21', // 5 days late -> 1 period of 15 days
      lateFeeRatePer15DaysBps: 75,
    });
    expect(moraDay5.periods).toBe(1);
    expect(moraDay5.lateFeeCents).toBe(75); // 0.75% of 10000

    const moraDay14 = computeInstallmentLateFeeCents({
      overdueInstallmentRemainingCents: 10000,
      dueDateIso: '2027-01-16',
      todayIso: '2027-01-30', // 14 days late -> still 1 period (not daily!)
      lateFeeRatePer15DaysBps: 75,
    });
    expect(moraDay14.periods).toBe(1);
    expect(moraDay14.lateFeeCents).toBe(75);

    const moraDay20 = computeInstallmentLateFeeCents({
      overdueInstallmentRemainingCents: 10000,
      dueDateIso: '2027-01-16',
      todayIso: '2027-02-05', // 20 days late -> 2 periods of 15 days
      lateFeeRatePer15DaysBps: 75,
    });
    expect(moraDay20.periods).toBe(2);
    expect(moraDay20.lateFeeCents).toBe(150); // 1.50% of 10000
  });
});
