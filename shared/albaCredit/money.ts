/**
 * Exact integer-cent monetary arithmetic for Alba Credit.
 * Avoids binary floating-point drift by representing USD and VES amounts in minor units (cents).
 */

export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new Error('Monto numérico inválido.');
  }
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  if (!Number.isInteger(cents)) {
    throw new Error(`Se esperaba un entero en centavos, recibido: ${cents}`);
  }
  return cents / 100;
}

export function formatUsdCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}$${dollars}.${String(rem).padStart(2, '0')}`;
}

export function formatVesCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const units = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}Bs. ${units.toLocaleString('es-VE')},${String(rem).padStart(2, '0')}`;
}

/**
 * Computes fee in integer cents from principal cents and basis points (100 bps = 1%).
 * Uses half-up rounding to the nearest cent.
 */
export function computeFeeCents(principalCents: number, feeBps: number): number {
  if (!Number.isInteger(principalCents) || principalCents < 0) {
    throw new Error('principalCents debe ser un entero >= 0.');
  }
  if (!Number.isInteger(feeBps) || feeBps < 0) {
    throw new Error('feeBps debe ser un entero >= 0.');
  }
  // Half-up integer division: (principalCents * feeBps + 5000) / 10000
  return Math.floor((principalCents * feeBps + 5000) / 10000);
}

/**
 * Splits totalCents into `count` integer installments whose sum equals totalCents EXACTLY.
 * Rule: base = floor(totalCents / count), remainder cents are assigned to the last installment
 * (explicitly documented rounding & last-cent assignment rule).
 */
export function splitInstallmentsExact(totalCents: number, count: number): number[] {
  if (!Number.isInteger(totalCents) || totalCents <= 0) {
    throw new Error('totalCents debe ser un entero > 0.');
  }
  if (!Number.isInteger(count) || count < 1 || count > 3) {
    throw new Error('El número de cuotas debe estar entre 1 y 3.');
  }
  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;
  const parts = Array.from({ length: count }, () => base);
  parts[parts.length - 1] += remainder;
  return parts;
}

/**
 * Converts USD cents to VES cents using an official BCV rate (VES per 1 USD)
 * scaled to 10,000 (4 decimal precision) for exact integer arithmetic with half-up rounding.
 */
export function convertUsdCentsToVesCents(usdCents: number, bcvRate: number): number {
  if (!Number.isInteger(usdCents) || usdCents < 0) {
    throw new Error('usdCents debe ser un entero >= 0.');
  }
  if (!Number.isFinite(bcvRate) || bcvRate <= 0) {
    throw new Error('La tasa BCV debe ser un número positivo válido.');
  }
  const scaledRate = Math.round(bcvRate * 10000);
  // usdCents * (scaledRate / 10000) with half-up rounding
  return Math.floor((usdCents * scaledRate + 5000) / 10000);
}
