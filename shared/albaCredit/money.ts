/**
 * Integer-cents monetary arithmetic and formatting utilities for Alba Credit.
 * Avoids floating-point rounding drift in USD/VES calculations.
 */

export function computeFeeCents(principalCents: number, feeBps: number): number {
  if (!Number.isFinite(principalCents) || principalCents <= 0 || !Number.isFinite(feeBps) || feeBps <= 0) {
    return 0;
  }
  return Math.floor((Math.round(principalCents) * Math.round(feeBps) + 5000) / 10000);
}

export function splitInstallmentsExact(totalCents: number, count: number): number[] {
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error('La cantidad de cuotas debe ser un número entero mayor a 0.');
  }
  const safeTotal = Math.max(0, Math.round(totalCents));
  const base = Math.floor(safeTotal / count);
  const rem = safeTotal - base * count;
  const parts = Array.from({ length: count }, () => base);
  parts[parts.length - 1] += rem;
  return parts;
}

export function convertUsdCentsToVesCents(usdCents: number, bcvRate: number): number {
  if (!Number.isFinite(usdCents) || !Number.isFinite(bcvRate) || bcvRate <= 0) {
    return 0;
  }
  const scaledRate = Math.round(bcvRate * 10000);
  return Math.floor((Math.round(usdCents) * scaledRate + 5000) / 10000);
}

export function formatUsdCents(cents: number): string {
  const safe = Number.isFinite(cents) ? cents : 0;
  const sign = safe < 0 ? '-' : '';
  return `${sign}$${(Math.abs(safe) / 100).toFixed(2)}`;
}

export function formatVesCents(vesCents: number): string {
  const safe = Number.isFinite(vesCents) ? vesCents : 0;
  const sign = safe < 0 ? '-' : '';
  const value = Math.abs(safe) / 100;
  return `${sign}Bs. ${value.toLocaleString('es-VE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
