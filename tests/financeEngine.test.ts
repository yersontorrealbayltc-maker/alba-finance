import { describe, expect, it } from 'vitest';
import {
  checkLedgerReconciliation,
  computeFinanceDashboardMetrics,
  distributeCentsExact,
  type UnifiedLedgerEntry,
} from '../shared/albaCredit/financeMetricsEngine';

describe('Motor Financiero Automático — Aceptación y cálculos exactos', () => {
  it('Aceptación exacta: contado $18 + cuota $7.08 - gasto $5 = $20.08; reparto 50/30/20 = $10.04, $6.02, $4.02; reverso cuota -$7.08 = $13.00', () => {
    const ledger: UnifiedLedgerEntry[] = [
      {
        id: 'MOV_REP_CONTADO_1',
        kind: 'ingreso',
        origin: 'contado_app',
        category: 'Mensualidades',
        serviceModality: 'mensualidad',
        method: 'Pago móvil',
        amount: 18,
        amountUsdCents: 1800,
        capitalUsdCents: 1800,
        surchargeUsdCents: 0,
        lateFeeUsdCents: 0,
        bonusDiscountUsdCents: 0,
        status: 'pagado',
        date: '2027-01-01',
        description: 'Pago de contado mensualidad',
        createdBy: 'owner-1',
        createdAt: '2027-01-01T10:00:00.000Z',
      },
      {
        id: 'MOV_REP_CUOTA_1',
        kind: 'ingreso',
        origin: 'cuota',
        category: 'Cuota Alba Credit',
        serviceModality: 'mensualidad',
        method: 'Transferencia',
        amount: 7.08,
        amountUsdCents: 708,
        capitalUsdCents: 600,
        surchargeUsdCents: 108,
        lateFeeUsdCents: 0,
        bonusDiscountUsdCents: 0,
        status: 'pagado',
        date: '2027-01-01',
        description: 'Cuota 1/3 Alba Credit',
        createdBy: 'owner-1',
        createdAt: '2027-01-01T11:00:00.000Z',
      },
      {
        id: 'MOV_GASTO_1',
        kind: 'gasto',
        origin: 'gasto',
        category: 'Limpieza',
        method: 'Efectivo USD',
        amount: 5,
        amountUsdCents: 500,
        status: 'pagado',
        date: '2027-01-01',
        description: 'Productos de limpieza',
        createdBy: 'owner-1',
        createdAt: '2027-01-01T12:00:00.000Z',
      },
      // Un pago "por_confirmar" NO debe entrar en caja todavía
      {
        id: 'MOV_REP_PEND_1',
        kind: 'ingreso',
        origin: 'contado_app',
        category: 'Pagos semanales',
        serviceModality: 'semana',
        method: 'Pago móvil',
        amount: 5,
        amountUsdCents: 500,
        status: 'por_confirmar',
        date: '2027-01-01',
        description: 'Pago semana en revisión',
        createdBy: 'client-1',
        createdAt: '2027-01-01T12:30:00.000Z',
      },
    ];

    const m1 = computeFinanceDashboardMetrics({
      ledger,
      contracts: [],
      installments: [],
      legacyAccounts: [],
      distribution: { personalPercent: 50, gymPercent: 30, reservePercent: 20 },
      todayIso: '2027-01-01',
      periodStartIso: '2027-01-01',
      periodEndIso: '2027-01-31',
    });

    // Caja = $18.00 + $7.08 - $5.00 = $20.08 (2008 cents), ignorando el de "por_confirmar"
    expect(m1.cashInBoxCents).toBe(2008);
    expect(m1.pendingConfirmCents).toBe(500);
    expect(m1.pendingConfirmCount).toBe(1);
    expect(m1.periodNetCents).toBe(2008);

    // Reparto 50/30/20 de $20.08 = $10.04, $6.02 y $4.02
    expect(m1.distributionOnCash.personalCents).toBe(1004);
    expect(m1.distributionOnCash.gymCents).toBe(602);
    expect(m1.distributionOnCash.reserveCents).toBe(402);
    expect(
      m1.distributionOnCash.personalCents +
        m1.distributionOnCash.gymCents +
        m1.distributionOnCash.reserveCents
    ).toBe(2008);

    // Capital vs Recargo separados
    expect(m1.capitalCents).toBe(2400);
    expect(m1.surchargeCents).toBe(108);

    // Reversar la cuota de $7.08 (asiento inmutable kind: 'reverso', sin borrar el original)
    const ledgerAfterReverse: UnifiedLedgerEntry[] = [
      ...ledger,
      {
        id: 'MOV_REV_CUOTA_1',
        kind: 'reverso',
        origin: 'reverso',
        category: 'Reverso contable',
        method: 'Transferencia',
        amount: 7.08,
        amountUsdCents: 708,
        status: 'pagado',
        date: '2027-01-01',
        description: 'Reverso cuota 1/3',
        reversedEntryId: 'MOV_REP_CUOTA_1',
        reversedKind: 'ingreso',
        reversalReason: 'Referencia duplicada',
        createdBy: 'owner-1',
        createdAt: '2027-01-01T13:00:00.000Z',
      },
    ];

    const m2 = computeFinanceDashboardMetrics({
      ledger: ledgerAfterReverse,
      contracts: [],
      installments: [],
      legacyAccounts: [],
      distribution: { personalPercent: 50, gymPercent: 30, reservePercent: 20 },
      todayIso: '2027-01-01',
      periodStartIso: '2027-01-01',
      periodEndIso: '2027-01-31',
    });

    // Caja baja exactamente $7.08 -> $13.00 (1300 cents)
    expect(m2.cashInBoxCents).toBe(1300);
    expect(m2.periodReversalCents).toBe(708);
  });

  it('Antigüedad de vencidos (1-7d, 8-30d, +30d), proyección 30/60/90d y cuadre exacto', () => {
    const m = computeFinanceDashboardMetrics({
      ledger: [],
      contracts: [],
      installments: [
        {
          id: 'i1',
          contractId: 'c1',
          customerId: 'u1',
          installmentNumber: 1,
          totalInstallments: 3,
          dueDate: '2026-12-28', // 4 días de atraso -> 1-7
          dueMonth: '2026-12',
          amountUsdCents: 500,
          paidUsdCents: 0,
          remainingUsdCents: 500,
          status: 'vencida',
        },
        {
          id: 'i2',
          contractId: 'c1',
          customerId: 'u1',
          installmentNumber: 2,
          totalInstallments: 3,
          dueDate: '2026-12-15', // 17 días de atraso -> 8-30
          dueMonth: '2026-12',
          amountUsdCents: 700,
          paidUsdCents: 0,
          remainingUsdCents: 700,
          status: 'vencida',
        },
        {
          id: 'i3',
          contractId: 'c1',
          customerId: 'u1',
          installmentNumber: 3,
          totalInstallments: 3,
          dueDate: '2026-11-20', // 42 días de atraso -> +30
          dueMonth: '2026-11',
          amountUsdCents: 900,
          paidUsdCents: 0,
          remainingUsdCents: 900,
          status: 'vencida',
        },
      ],
      legacyAccounts: [],
      distribution: { personalPercent: 50, gymPercent: 30, reservePercent: 20 },
      todayIso: '2027-01-01',
      periodStartIso: '2027-01-01',
      periodEndIso: '2027-01-31',
    });

    expect(m.overdueTotalCents).toBe(2100);
    expect(m.aging.days1to7Cents).toBe(500);
    expect(m.aging.days8to30Cents).toBe(700);
    expect(m.aging.daysOver30Cents).toBe(900);
    expect(m.projection.length).toBe(4);
    expect(distributeCentsExact(100, { personalPercent: 33, gymPercent: 33, reservePercent: 34 })).toEqual({
      personalCents: 33,
      gymCents: 33,
      reserveCents: 34,
    });

    const check = checkLedgerReconciliation({ ledger: [], reports: [], contracts: [], installments: [] });
    expect(check.balanced).toBe(true);
  });
});
