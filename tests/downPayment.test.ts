import { describe, expect, it } from 'vitest';
import { computeDownPaymentBreakdown } from '../shared/albaCredit/installmentEngine';
import { SIMULATION_DEFAULT_RULE_VERSION } from '../shared/albaCredit/types';

const DUE_2 = ['2027-02-15', '2027-02-28'];

describe('Inicial Obligatoria por Nivel — Cálculo exacto en centavos', () => {
  it('$18 sin bono: Bronce $10.80 (60%), Plata $9.00 (50%), Oro $7.20 (40%), Platino $5.40 (30%)', () => {
    const bronce = computeDownPaymentBreakdown({
      cashPriceCents: 1800,
      bonusAppliedCents: 0,
      tierId: 'bronce',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: DUE_2,
    });
    expect(bronce.downPaymentPercent).toBe(60);
    expect(bronce.downPaymentCents).toBe(1080);
    expect(bronce.financedPrincipalCents).toBe(720);

    const plata = computeDownPaymentBreakdown({
      cashPriceCents: 1800,
      bonusAppliedCents: 0,
      tierId: 'plata',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: DUE_2,
    });
    expect(plata.downPaymentPercent).toBe(50);
    expect(plata.downPaymentCents).toBe(900);
    expect(plata.financedPrincipalCents).toBe(900);

    const oro = computeDownPaymentBreakdown({
      cashPriceCents: 1800,
      bonusAppliedCents: 0,
      tierId: 'oro',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: DUE_2,
    });
    expect(oro.downPaymentPercent).toBe(40);
    expect(oro.downPaymentCents).toBe(720);
    expect(oro.financedPrincipalCents).toBe(1080);

    const platino = computeDownPaymentBreakdown({
      cashPriceCents: 1800,
      bonusAppliedCents: 0,
      tierId: 'platino',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: DUE_2,
    });
    expect(platino.downPaymentPercent).toBe(30);
    expect(platino.downPaymentCents).toBe(540);
    expect(platino.financedPrincipalCents).toBe(1260);
  });

  it('Con bono: primero descuenta el bono (máx 50%), la inicial se calcula sobre lo que queda y el recargo solo sobre lo financiado', () => {
    // $18.00 - $6.00 bono = $12.00 -> Bronce 60% = $7.20 inicial, $4.80 financiado
    const res = computeDownPaymentBreakdown({
      cashPriceCents: 1800,
      bonusAppliedCents: 600,
      tierId: 'bronce',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: DUE_2,
    });
    expect(res.bonusAppliedCents).toBe(600);
    expect(res.netAfterBonusCents).toBe(1200);
    expect(res.downPaymentCents).toBe(720);
    expect(res.financedPrincipalCents).toBe(480);
    // Surcharge (18% for 2 installments at 3.7% BCV inflation) applies ONLY to financedPrincipalCents ($4.80 = 480c)
    expect(res.financingFeeCents).toBe(Math.round((480 * res.financingFeeBps) / 10000));
    expect(res.totalFinancedCents).toBe(480 + res.financingFeeCents);
    expect(res.totalCustomerPayableCents).toBe(720 + res.totalFinancedCents);
    expect(res.installments.reduce((s, i) => s + i.amountUsdCents, 0)).toBe(res.totalFinancedCents);

    // Bonus capped at 50% of $18.00 ($9.00 = 900c even if client requests $15.00)
    const capped = computeDownPaymentBreakdown({
      cashPriceCents: 1800,
      bonusAppliedCents: 1500,
      tierId: 'plata',
      installmentCount: 2,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: DUE_2,
    });
    expect(capped.bonusAppliedCents).toBe(900);
    expect(capped.netAfterBonusCents).toBe(900);
    expect(capped.downPaymentCents).toBe(450); // 50% of $9.00
    expect(capped.financedPrincipalCents).toBe(450);
  });

  it('Redondeo exacto en centavos sin pérdida ni descuadre en montos impares y tarifas pequeñas', () => {
    // $1.50 (150c) en Bronce (60%) -> 90c inicial, 60c financiado
    const sesion = computeDownPaymentBreakdown({
      cashPriceCents: 150,
      bonusAppliedCents: 0,
      tierId: 'bronce',
      installmentCount: 1,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: ['2027-02-15'],
    });
    expect(sesion.downPaymentCents).toBe(90);
    expect(sesion.financedPrincipalCents).toBe(60);
    expect(sesion.downPaymentCents + sesion.financedPrincipalCents).toBe(150);

    // Odd amount 333c en Platino (30%) -> 100c inicial + 233c financiado = 333c exacto
    const odd = computeDownPaymentBreakdown({
      cashPriceCents: 333,
      bonusAppliedCents: 0,
      tierId: 'platino',
      installmentCount: 3,
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      dueDates: ['2027-02-15', '2027-02-28', '2027-03-15'],
    });
    expect(odd.downPaymentCents).toBe(100);
    expect(odd.financedPrincipalCents).toBe(233);
    expect(odd.downPaymentCents + odd.financedPrincipalCents).toBe(333);
    expect(odd.installments.reduce((s, i) => s + i.amountUsdCents, 0)).toBe(odd.totalFinancedCents);
  });
});
