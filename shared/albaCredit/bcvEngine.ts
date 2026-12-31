import { convertUsdCentsToVesCents } from './money';
import type { BcvRateRecord } from './types';

export interface BcvQuoteResult {
  available: boolean;
  usdCents: number;
  vesCents: number | null;
  rate: number | null;
  effectiveDate: string | null;
  fetchedAt: string | null;
  source: string | null;
  verificationStatus: BcvRateRecord['verificationStatus'];
  usedWeekendHolidayFallback: boolean;
  warning?: string;
}

export function isWeekendIsoDate(dateIso: string): boolean {
  const d = new Date(`${dateIso.slice(0, 10)}T12:00:00Z`);
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

export function computeDiscrepancyPercent(primaryRate: number, secondaryRate: number): number {
  if (!Number.isFinite(primaryRate) || primaryRate <= 0 || !Number.isFinite(secondaryRate) || secondaryRate <= 0) {
    return 0;
  }
  return Math.round(Math.abs((primaryRate - secondaryRate) / primaryRate) * 10000) / 100;
}

/**
 * Computes an authoritative VES quote for a USD amount using an official BCV rate record.
 * NEVER invents a rate when missing, corrupted, or unverifiable.
 */
export function quoteVesFromOfficialBcv(params: {
  usdCents: number;
  latestOfficialRate: BcvRateRecord | null;
  todayIso: string; // YYYY-MM-DD
  allowWeekendHolidayFallback: boolean;
  isHoliday?: boolean;
}): BcvQuoteResult {
  const { usdCents, latestOfficialRate, todayIso, allowWeekendHolidayFallback, isHoliday = false } = params;

  if (
    !latestOfficialRate ||
    latestOfficialRate.verificationStatus === 'INDISPONIBLE' ||
    !Number.isFinite(latestOfficialRate.rate) ||
    latestOfficialRate.rate <= 0
  ) {
    return {
      available: false,
      usdCents,
      vesCents: null,
      rate: null,
      effectiveDate: null,
      fetchedAt: latestOfficialRate?.fetchedAt || null,
      source: latestOfficialRate?.source || null,
      verificationStatus: 'INDISPONIBLE',
      usedWeekendHolidayFallback: false,
      warning: 'Tasa oficial BCV no disponible o no verificable. No se permite calcular ni cobrar con tasas estimadas.',
    };
  }

  const isExactDate = latestOfficialRate.effectiveDate === todayIso;
  const nonBusinessDay = isWeekendIsoDate(todayIso) || isHoliday;

  if (!isExactDate && (!nonBusinessDay || !allowWeekendHolidayFallback)) {
    return {
      available: false,
      usdCents,
      vesCents: null,
      rate: latestOfficialRate.rate,
      effectiveDate: latestOfficialRate.effectiveDate,
      fetchedAt: latestOfficialRate.fetchedAt,
      source: latestOfficialRate.source,
      verificationStatus: 'DESACTUALIZADO',
      usedWeekendHolidayFallback: false,
      warning: `La última tasa BCV registrada (${latestOfficialRate.effectiveDate}) está desactualizada para la fecha ${todayIso} y no aplica contingencia de fin de semana/feriado.`,
    };
  }

  const vesCents = convertUsdCentsToVesCents(usdCents, latestOfficialRate.rate);
  return {
    available: true,
    usdCents,
    vesCents,
    rate: latestOfficialRate.rate,
    effectiveDate: latestOfficialRate.effectiveDate,
    fetchedAt: latestOfficialRate.fetchedAt,
    source: latestOfficialRate.source,
    verificationStatus: latestOfficialRate.verificationStatus,
    usedWeekendHolidayFallback: !isExactDate && nonBusinessDay && allowWeekendHolidayFallback,
    warning:
      !isExactDate && nonBusinessDay
        ? `Día no hábil: se utiliza la última tasa oficial BCV vigente (${latestOfficialRate.effectiveDate}) según política contractual aprobada.`
        : undefined,
  };
}
