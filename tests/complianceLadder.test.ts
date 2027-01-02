import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPLIANCE_CONFIG,
  evaluateCustomerCompliance,
  evaluatePreLendingEligibility,
  type PaymentAgreementRecord,
} from '../shared/albaCredit/complianceEngine';

const BASE_DUE = '2027-01-10';

function makeInst(id: string, dueDate: string, remainingUsdCents = 600, num = 1) {
  return {
    id,
    dueDate,
    remainingUsdCents,
    status: 'pendiente' as const,
    installmentNumber: num,
    totalInstallments: 3,
  };
}

describe('Sistema de Cumplimiento y Cobranza — Escalera día por día', () => {
  it('Antes de prestar: exige identidad aprobada, contrato aceptado, sin deuda vencida y Bronce (1 crédito activo + 1ra cuota al inscribirse)', () => {
    expect(
      evaluatePreLendingEligibility({
        verificationStatus: 'pendiente',
        termsAccepted: true,
        tierId: 'bronce',
        activeContractsCount: 0,
        overdueInstallmentsCount: 0,
        creditStatus: 'activo',
      }).allowed
    ).toBe(false);

    expect(
      evaluatePreLendingEligibility({
        verificationStatus: 'aprobado',
        termsAccepted: false,
        tierId: 'bronce',
        activeContractsCount: 0,
        overdueInstallmentsCount: 0,
        creditStatus: 'activo',
      }).allowed
    ).toBe(false);

    // Bronce with 1 active credit is blocked
    expect(
      evaluatePreLendingEligibility({
        verificationStatus: 'aprobado',
        termsAccepted: true,
        tierId: 'bronce',
        activeContractsCount: 1,
        overdueInstallmentsCount: 0,
        creditStatus: 'activo',
      }).allowed
    ).toBe(false);

    // Old Bronce first-installment upfront rule is now replaced by mandatory tier down payment (60/50/40/30%)
    const bronzeDefault = evaluatePreLendingEligibility({
      verificationStatus: 'aprobado',
      termsAccepted: true,
      tierId: 'bronce',
      activeContractsCount: 0,
      overdueInstallmentsCount: 0,
      creditStatus: 'activo',
      firstInstallmentPaidUpfront: false,
    });
    expect(bronzeDefault.allowed).toBe(true);
    expect(bronzeDefault.requiresFirstInstallmentUpfront).toBe(false);

    // Bronce eligible
    const bronzeOk = evaluatePreLendingEligibility({
      verificationStatus: 'aprobado',
      termsAccepted: true,
      tierId: 'bronce',
      activeContractsCount: 0,
      overdueInstallmentsCount: 0,
      creditStatus: 'activo',
      firstInstallmentPaidUpfront: true,
    });
    expect(bronzeOk.allowed).toBe(true);
  });

  it('Recordatorios previos: -3 días, -1 día y Día 0 (sin penalización, gym al día)', () => {
    const inst = makeInst('i1', BASE_DUE);

    const dMinus3 = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 120,
      installments: [inst],
      pendingReviewReports: [],
      todayIso: '2027-01-07',
    });
    expect(dMinus3.stage).toBe('al_dia');
    expect(dMinus3.upcomingReminders).toHaveLength(1);
    expect(dMinus3.upcomingReminders[0].daysBeforeDue).toBe(3);
    expect(dMinus3.gymAccessStatus).toBe('al_dia');

    const dMinus1 = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 120,
      installments: [inst],
      pendingReviewReports: [],
      todayIso: '2027-01-09',
    });
    expect(dMinus1.upcomingReminders).toHaveLength(1);
    expect(dMinus1.upcomingReminders[0].daysBeforeDue).toBe(1);

    const d0 = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 120,
      installments: [inst],
      pendingReviewReports: [],
      todayIso: '2027-01-10',
    });
    expect(d0.upcomingReminders).toHaveLength(1);
    expect(d0.upcomingReminders[0].daysBeforeDue).toBe(0);
    expect(d0.gymAccessStatus).toBe('al_dia');
  });

  it('Día 1 de atraso: sin crédito nuevo ni bono, acceso aún al día, avisa que en 2 días aplica cargo fijo $1 y pausa', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 120,
      installments: [makeInst('i1', BASE_DUE)],
      pendingReviewReports: [],
      todayIso: '2027-01-11',
    });
    expect(res.overdueDays).toBe(1);
    expect(res.stage).toBe('dia_1_bloqueo');
    expect(res.canRequestNewCredit).toBe(false);
    expect(res.canUseBonus).toBe(false);
    expect(res.gymAccessStatus).toBe('al_dia');
    expect(res.installmentsDueForFixedFee).toEqual([]);
    expect(res.daysUntilNextConsequence).toBe(2);
  });

  it('Día 3 de atraso: cargo fijo único de $1 por cuota (sustituye mora porcentual) y acceso al gym En pausa', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 120,
      installments: [makeInst('i1', BASE_DUE)],
      pendingReviewReports: [],
      todayIso: '2027-01-13',
    });
    expect(res.overdueDays).toBe(3);
    expect(res.stage).toBe('dia_3_cargo_y_pausa');
    expect(res.fixedFeePerInstallmentCents).toBe(100);
    expect(res.installmentsDueForFixedFee).toEqual(['i1']);
    expect(res.gymAccessStatus).toBe('en_pausa');
    expect(res.daysUntilNextConsequence).toBe(4); // 4 days until Day 7

    // Idempotency: once applied, never charged twice on Day 4
    const day4 = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 120,
      installments: [makeInst('i1', BASE_DUE)],
      installmentLateFeeAppliedIds: new Set(['i1']),
      pendingReviewReports: [],
      todayIso: '2027-01-14',
    });
    expect(day4.installmentsDueForFixedFee).toEqual([]);
  });

  it('Día 7 de atraso: pierde 20% de los puntos (una sola vez por ciclo)', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 100,
      installments: [makeInst('i1', BASE_DUE)],
      installmentLateFeeAppliedIds: new Set(['i1']),
      pendingReviewReports: [],
      todayIso: '2027-01-17',
    });
    expect(res.overdueDays).toBe(7);
    expect(res.stage).toBe('dia_7_puntos');
    expect(res.shouldApplyPointsPenalty).toBe(true);
    expect(res.pointsToDeduct).toBe(20);
    expect(res.gymAccessStatus).toBe('en_pausa');
    expect(res.daysUntilNextConsequence).toBe(14); // 14 days until Day 21
  });

  it('Día 21 de atraso: baja un nivel (Oro -> Plata)', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 80,
      installments: [makeInst('i1', BASE_DUE)],
      installmentLateFeeAppliedIds: new Set(['i1']),
      appliedMilestones: { [`${BASE_DUE}:day7_points`]: '2027-01-17T00:00:00Z' },
      pendingReviewReports: [],
      todayIso: '2027-01-31',
    });
    expect(res.overdueDays).toBe(21);
    expect(res.stage).toBe('dia_21_baja_nivel');
    expect(res.shouldDowngradeTier).toBe(true);
    expect(res.nextTierId).toBe('plata');
    expect(res.daysUntilNextConsequence).toBe(9); // 9 days until Day 30
  });

  it('Día 30 de atraso: aviso formal por escrito y crédito suspendido', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'plata',
      points: 80,
      installments: [makeInst('i1', BASE_DUE)],
      installmentLateFeeAppliedIds: new Set(['i1']),
      appliedMilestones: {
        [`${BASE_DUE}:day7_points`]: '2027-01-17T00:00:00Z',
        [`${BASE_DUE}:day21_tier`]: '2027-01-31T00:00:00Z',
      },
      pendingReviewReports: [],
      todayIso: '2027-02-09',
    });
    expect(res.overdueDays).toBe(30);
    expect(res.stage).toBe('dia_30_aviso_suspension');
    expect(res.shouldSendFormalNotice).toBe(true);
    expect(res.creditSuspended).toBe(true);
    expect(res.cashOnly).toBe(false);
    expect(res.autoLegalSent).toBe(false);
  });

  it('Día 60 de atraso: solo contado y pasa a revisión del dueño (NADA legal se envía solo)', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'plata',
      points: 80,
      installments: [makeInst('i1', BASE_DUE)],
      installmentLateFeeAppliedIds: new Set(['i1']),
      appliedMilestones: {
        [`${BASE_DUE}:day7_points`]: '2027-01-17T00:00:00Z',
        [`${BASE_DUE}:day21_tier`]: '2027-01-31T00:00:00Z',
        [`${BASE_DUE}:day30_notice`]: '2027-02-09T00:00:00Z',
      },
      pendingReviewReports: [],
      todayIso: '2027-03-11',
    });
    expect(res.overdueDays).toBe(60);
    expect(res.stage).toBe('dia_60_solo_contado');
    expect(res.cashOnly).toBe(true);
    expect(res.ownerReviewRequired).toBe(true);
    expect(res.shouldFlagOwnerReview).toBe(true);
    expect(res.autoLegalSent).toBe(false);
  });

  it('Varias cuotas: cuenta siempre desde la cuota vencida más antigua', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 100,
      installments: [
        makeInst('i2', '2027-01-25', 600, 2), // 1 day overdue
        makeInst('i1', '2027-01-10', 600, 1), // 16 days overdue (oldest!)
      ],
      pendingReviewReports: [],
      todayIso: '2027-01-26',
    });
    expect(res.oldestOverdueDueDate).toBe('2027-01-10');
    expect(res.overdueDays).toBe(16);
    expect(res.stage).toBe('dia_7_puntos');
    expect(res.overdueDebtUsdCents).toBe(1200);
  });

  it('Un pago "En revisión" detiene la escalera', () => {
    const res = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 100,
      installments: [makeInst('i1', BASE_DUE)],
      pendingReviewReports: [{ id: 'rep-1', status: 'IN_REVIEW', installmentId: 'i1' }],
      todayIso: '2027-01-20', // 10 days late, but report is IN_REVIEW
    });
    expect(res.pausedByReview).toBe(true);
    expect(res.stage).toBe('pausa_revision');
    expect(res.gymAccessStatus).toBe('al_dia');
    expect(res.installmentsDueForFixedFee).toEqual([]);
    expect(res.shouldApplyPointsPenalty).toBe(false);
  });

  it('Acuerdo de pago aprobado pausa recordatorios y escalera; si incumple, la escalera continúa', () => {
    const ag: PaymentAgreementRecord = {
      id: 'ag-1',
      customerId: 'c1',
      customerName: 'Cliente',
      promisedDate: '2027-01-20',
      proposedAmountUsdCents: 600,
      status: 'aprobado',
      createdAt: '2027-01-12T10:00:00Z',
    };

    // During agreement window (Jan 17 = 7 days overdue, but agreed until Jan 20)
    const paused = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 100,
      installments: [makeInst('i1', BASE_DUE)],
      pendingReviewReports: [],
      agreements: [ag],
      todayIso: '2027-01-17',
    });
    expect(paused.pausedByAgreement).toBe(true);
    expect(paused.stage).toBe('pausa_acuerdo');
    expect(paused.gymAccessStatus).toBe('al_dia');
    expect(paused.shouldApplyPointsPenalty).toBe(false);
    expect(paused.upcomingReminders).toEqual([]);

    // After breach (Jan 21 > promisedDate Jan 20, still unpaid) -> ladder resumes!
    const breached = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 100,
      installments: [makeInst('i1', BASE_DUE)],
      pendingReviewReports: [],
      agreements: [ag],
      todayIso: '2027-01-21',
    });
    expect(breached.pausedByAgreement).toBe(false);
    expect(breached.breachedAgreementIds).toEqual(['ag-1']);
    expect(breached.stage).toBe('dia_7_puntos');
    expect(breached.gymAccessStatus).toBe('en_pausa');
    expect(breached.shouldApplyPointsPenalty).toBe(true);
  });

  it('Configuración editable: respeta valores personalizados', () => {
    const custom = evaluateCustomerCompliance({
      customerId: 'c1',
      tierId: 'oro',
      points: 100,
      installments: [makeInst('i1', BASE_DUE)],
      pendingReviewReports: [],
      todayIso: '2027-01-15', // 5 days overdue
      config: {
        ...DEFAULT_COMPLIANCE_CONFIG,
        dayFixedFeeAndGymPause: 5,
        fixedLateFeeUsdCents: 200,
      },
    });
    expect(custom.stage).toBe('dia_3_cargo_y_pausa');
    expect(custom.fixedFeePerInstallmentCents).toBe(200);
    expect(custom.installmentsDueForFixedFee).toEqual(['i1']);
  });
});
