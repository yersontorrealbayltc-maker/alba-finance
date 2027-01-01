import { convertUsdCentsToVesCents } from './money';
import type { BcvRateRecord, BcvVerificationStatus } from './types';

export const DEFAULT_VENEZUELA_HOLIDAYS: readonly string[] = [
  '2026-01-01',
  '2026-04-19',
  '2026-05-01',
  '2026-06-24',
  '2026-07-05',
  '2026-07-24',
  '2026-10-12',
  '2026-12-25',
  '2027-01-01',
];

export interface BcvQuoteInput {
  usdCents: number;
  latestOfficialRate: BcvRateRecord | null;
  todayIso: string;
  allowWeekendHolidayFallback: boolean;
  holidays?: readonly string[];
}

export interface BcvQuoteResult {
  available: boolean;
  vesCents: number | null;
  rate: number | null;
  effectiveDate: string | null;
  verificationStatus: BcvVerificationStatus;
  usedWeekendHolidayFallback: boolean;
  warning?: string;
}

export function isVenezuelaNonBusinessDay(
  dateIso: string,
  holidays: readonly string[] = DEFAULT_VENEZUELA_HOLIDAYS
): boolean {
  const clean = dateIso.slice(0, 10);
  const dt = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return false;
  const day = dt.getUTCDay();
  return day === 0 || day === 6 || holidays.includes(clean);
}

/**
 * Quotes VES cents from an official BCV rate record.
 * Never fabricates a rate when missing or unverifiable, and respects weekend/holiday fallback policy.
 */
export function quoteVesFromOfficialBcv(input: BcvQuoteInput): BcvQuoteResult {
  const {
    usdCents,
    latestOfficialRate,
    todayIso,
    allowWeekendHolidayFallback,
    holidays = DEFAULT_VENEZUELA_HOLIDAYS,
  } = input;

  if (
    !latestOfficialRate ||
    !Number.isFinite(latestOfficialRate.rate) ||
    latestOfficialRate.rate <= 0 ||
    latestOfficialRate.verificationStatus === 'INDISPONIBLE' ||
    latestOfficialRate.verificationStatus === 'DISCREPANCIA'
  ) {
    return {
      available: false,
      vesCents: null,
      rate: null,
      effectiveDate: null,
      verificationStatus: 'INDISPONIBLE',
      usedWeekendHolidayFallback: false,
      warning: 'Tasa oficial BCV no disponible o no verificable.',
    };
  }

  const today = todayIso.slice(0, 10);
  const effDate = latestOfficialRate.effectiveDate.slice(0, 10);

  if (effDate === today) {
    return {
      available: true,
      vesCents: convertUsdCentsToVesCents(usdCents, latestOfficialRate.rate),
      rate: latestOfficialRate.rate,
      effectiveDate: effDate,
      verificationStatus: latestOfficialRate.verificationStatus,
      usedWeekendHolidayFallback: false,
    };
  }

  if (effDate < today) {
    const nonBiz = isVenezuelaNonBusinessDay(today, holidays);
    if (nonBiz && allowWeekendHolidayFallback) {
      return {
        available: true,
        vesCents: convertUsdCentsToVesCents(usdCents, latestOfficialRate.rate),
        rate: latestOfficialRate.rate,
        effectiveDate: effDate,
        verificationStatus: latestOfficialRate.verificationStatus,
        usedWeekendHolidayFallback: true,
      };
    }

    return {
      available: false,
      vesCents: null,
      rate: latestOfficialRate.rate,
      effectiveDate: effDate,
      verificationStatus: 'DESACTUALIZADO',
      usedWeekendHolidayFallback: false,
      warning: nonBiz
        ? 'La política actual no permite usar la última tasa oficial en fin de semana o feriado.'
        : 'La tasa oficial BCV registrada no corresponde al día hábil actual.',
    };
  }

  return {
    available: false,
    vesCents: null,
    rate: null,
    effectiveDate: effDate,
    verificationStatus: 'INDISPONIBLE',
    usedWeekendHolidayFallback: false,
    warning: 'La única tasa registrada tiene fecha futura y aún no entra en vigencia.',
  };
}
