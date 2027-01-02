/**
 * Pure deterministic calculation engines for:
 * A. Fiscal Ledger (monthly & annual in VES & EUR using BCV daily EUR rate, ISLR limit, optional IVA/Municipal)
 * B. Inflation & FX Purchasing Power (BCV INPC without inventing unpublished months, per-VES-collection FX loss
 *    and purchasing power, partial/full "Usé estos bolívares" freezing, USD debt protection, and real profit
 *    without double-counting FX + inflation losses).
 */

export const DEFAULT_FISCAL_CONFIG = {
  islrAnnualLimitEur: 8400,
  islrLimitConfirmedByAccountant: false,
  taxCondition: 'no_configurado', // 'no_configurado' | 'contribuyente_ordinario' | 'exento'
  ivaRatePercent: null,
  municipalRatePercent: null,
  municipalityName: 'Bruzual (Chivacoa)',
};

export const RECEIPT_TAX_DISCLAIMER =
  'Los recibos internos de Alba Finance son comprobantes operativos y NO constituyen facturas fiscales válidas ante el SENIAT.';

export const DEFAULT_FISCAL_OBLIGATIONS = [
  {
    id: 'OBL_ISLR',
    type: 'ISLR',
    title: 'Declaración definitiva de ISLR anual',
    dueDate: '2027-03-31',
    remindDaysBefore: 15,
    status: 'pendiente',
    note: 'Confirmar base imponible y límite anual con tu contador.',
  },
  {
    id: 'OBL_IVA',
    type: 'IVA',
    title: 'Declaración y pago de IVA mensual',
    dueDate: '2027-01-15',
    remindDaysBefore: 5,
    status: 'pendiente',
    note: 'Solo aplica si estás registrado como contribuyente ordinario.',
  },
  {
    id: 'OBL_ALCALDIA',
    type: 'Alcaldía',
    title: 'Impuesto de Actividades Económicas (Alcaldía)',
    dueDate: '2027-01-20',
    remindDaysBefore: 7,
    status: 'pendiente',
    note: 'Verificar alícuota municipal vigente en Chivacoa.',
  },
];

const USD_METHODS_RE = /(binance|zelle|efectivo usd|divisa|usdt)/i;

export function isVesPaymentMethod(method) {
  const m = String(method || '').trim();
  if (!m) return false;
  if (USD_METHODS_RE.test(m)) return false;
  return /(bs|bol[ií]var|pago m[oó]vil|transferencia|punto|biopago|debito|débito|bdv|banesco|mercantil|provincial)/i.test(m);
}

/**
 * Resolves the BCV USD and EUR rates for a given ISO date (YYYY-MM-DD).
 * Picks the greatest effectiveDate <= targetDate; falls back to earliest available if targetDate precedes history.
 */
export function resolveBcvRatesForDate(bcvRates, targetDateIso, fallbackUsdRate = 0, fallbackEurRatio = 1.08) {
  const valid = (Array.isArray(bcvRates) ? bcvRates : [])
    .filter((r) => r && Number(r.rate) > 0 && typeof r.effectiveDate === 'string')
    .sort((a, b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)));

  const dateKey = String(targetDateIso || '').slice(0, 10);
  let chosen = null;
  for (const r of valid) {
    if (String(r.effectiveDate).slice(0, 10) <= dateKey) {
      chosen = r;
    } else {
      break;
    }
  }
  if (!chosen && valid.length > 0) chosen = valid[0];

  const usdRate = chosen ? Number(chosen.rate) : Number(fallbackUsdRate || 0);
  const hasExplicitEur = Boolean(chosen && Number(chosen.eurRate) > 0);
  const eurRate = hasExplicitEur
    ? Number(chosen.eurRate)
    : usdRate > 0
      ? Math.round(usdRate * fallbackEurRatio * 10000) / 10000
      : 0;

  return {
    effectiveDate: chosen ? String(chosen.effectiveDate).slice(0, 10) : dateKey,
    usdRate,
    eurRate,
    eurRateEstimated: !hasExplicitEur && eurRate > 0,
  };
}

/**
 * Resolves official published INPC for a date (YYYY-MM-DD).
 * NEVER invents an unpublished month: if the target month is missing, returns the latest published month
 * with isEstimated = true and estimatedFromMonth.
 */
export function resolveInpcForDate(inpcSeries, targetDateIso) {
  const published = (Array.isArray(inpcSeries) ? inpcSeries : [])
    .filter((item) => item && Number(item.value) > 0 && /^\d{4}-\d{2}$/.test(String(item.month || '')))
    .sort((a, b) => String(a.month).localeCompare(String(b.month)));

  if (published.length === 0) {
    return {
      available: false,
      month: null,
      value: null,
      source: null,
      isEstimated: true,
      estimatedFromMonth: null,
    };
  }

  const targetMonth = String(targetDateIso || '').slice(0, 7);
  const exact = published.find((p) => p.month === targetMonth);
  if (exact) {
    return {
      available: true,
      month: exact.month,
      value: Number(exact.value),
      source: exact.source || 'bcv.org.ve',
      isEstimated: false,
      estimatedFromMonth: null,
    };
  }

  let latestBefore = null;
  for (const p of published) {
    if (p.month <= targetMonth) latestBefore = p;
    else break;
  }
  const fallback = latestBefore || published[0];
  return {
    available: true,
    month: targetMonth,
    value: Number(fallback.value),
    source: fallback.source || 'bcv.org.ve',
    isEstimated: true,
    estimatedFromMonth: fallback.month,
  };
}

/**
 * A. FISCAL LEDGER ENGINE (Monthly & Annual in VES and EUR)
 */
export function computeFiscalLedger({
  entries = [],
  bcvRates = [],
  fiscalConfig = DEFAULT_FISCAL_CONFIG,
  mode = 'mensual', // 'mensual' | 'anual'
  year = '2027',
  month = '01',
  fallbackUsdRate = 0,
}) {
  const cfg = { ...DEFAULT_FISCAL_CONFIG, ...(fiscalConfig || {}) };
  const targetPrefix = mode === 'anual' ? String(year) : `${year}-${String(month).padStart(2, '0')}`;
  const yearPrefix = String(year);

  const confirmedEntries = (Array.isArray(entries) ? entries : []).filter(
    (e) => e && e.status === 'pagado' && typeof e.date === 'string'
  );

  const incomeByOrigin = {};
  let totalIncomeVesCents = 0;
  let totalIncomeEurCents = 0;
  let totalIncomeUsdCents = 0;

  const expensesWithInvoice = { count: 0, vesCents: 0, eurCents: 0, usdCents: 0 };
  const expensesWithoutInvoice = { count: 0, vesCents: 0, eurCents: 0, usdCents: 0 };

  let annualIncomeEurCents = 0;
  let annualIncomeVesCents = 0;
  let usedEstimatedEurRateCount = 0;

  const rows = [];

  for (const e of confirmedEntries) {
    const entryDate = String(e.date).slice(0, 10);
    const inYear = entryDate.startsWith(yearPrefix);
    const inPeriod = entryDate.startsWith(targetPrefix);
    if (!inYear && !inPeriod) continue;

    const rateInfo = resolveBcvRatesForDate(bcvRates, entryDate, e.bcvRate || fallbackUsdRate);
    const usdCents = Math.round(Number(e.amountUsdCents ?? Math.round(Number(e.amount || 0) * 100)));
    const vesCents =
      typeof e.amountVesCents === 'number' && e.amountVesCents > 0
        ? Math.round(e.amountVesCents)
        : rateInfo.usdRate > 0
          ? Math.round(usdCents * rateInfo.usdRate)
          : 0;
    const eurCents = rateInfo.eurRate > 0 ? Math.round(vesCents / rateInfo.eurRate) : 0;

    if (inYear) {
      if (e.kind === 'ingreso') {
        annualIncomeEurCents += eurCents;
        annualIncomeVesCents += vesCents;
      } else if (e.kind === 'reverso') {
        annualIncomeEurCents = Math.max(0, annualIncomeEurCents - eurCents);
        annualIncomeVesCents = Math.max(0, annualIncomeVesCents - vesCents);
      }
    }

    if (!inPeriod) continue;

    if (rateInfo.eurRateEstimated) usedEstimatedEurRateCount += 1;

    const origin = String(e.origin || (e.kind === 'gasto' ? 'gasto' : 'contado_caja'));
    if (e.kind === 'ingreso') {
      totalIncomeVesCents += vesCents;
      totalIncomeEurCents += eurCents;
      totalIncomeUsdCents += usdCents;
      if (!incomeByOrigin[origin]) {
        incomeByOrigin[origin] = { origin, count: 0, vesCents: 0, eurCents: 0, usdCents: 0 };
      }
      incomeByOrigin[origin].count += 1;
      incomeByOrigin[origin].vesCents += vesCents;
      incomeByOrigin[origin].eurCents += eurCents;
      incomeByOrigin[origin].usdCents += usdCents;
    } else if (e.kind === 'reverso') {
      totalIncomeVesCents = Math.max(0, totalIncomeVesCents - vesCents);
      totalIncomeEurCents = Math.max(0, totalIncomeEurCents - eurCents);
      totalIncomeUsdCents = Math.max(0, totalIncomeUsdCents - usdCents);
    } else if (e.kind === 'gasto') {
      const bucket = e.hasInvoice === true ? expensesWithInvoice : expensesWithoutInvoice;
      bucket.count += 1;
      bucket.vesCents += vesCents;
      bucket.eurCents += eurCents;
      bucket.usdCents += usdCents;
    }

    rows.push({
      id: e.id,
      date: entryDate,
      kind: e.kind,
      origin,
      category: e.category || origin,
      description: e.description || e.category || '',
      method: e.method || '',
      hasInvoice: e.kind === 'gasto' ? Boolean(e.hasInvoice) : null,
      invoiceNumber: e.invoiceNumber || null,
      usdCents,
      vesCents,
      eurCents,
      bcvUsdRate: rateInfo.usdRate,
      bcvEurRate: rateInfo.eurRate,
      eurRateEstimated: rateInfo.eurRateEstimated,
    });
  }

  rows.sort((a, b) => b.date.localeCompare(a.date));

  const totalExpenseVesCents = expensesWithInvoice.vesCents + expensesWithoutInvoice.vesCents;
  const totalExpenseEurCents = expensesWithInvoice.eurCents + expensesWithoutInvoice.eurCents;
  const totalExpenseUsdCents = expensesWithInvoice.usdCents + expensesWithoutInvoice.usdCents;

  const netProfitVesCents = totalIncomeVesCents - totalExpenseVesCents;
  const netProfitEurCents = totalIncomeEurCents - totalExpenseEurCents;
  const netProfitUsdCents = totalIncomeUsdCents - totalExpenseUsdCents;

  const limitEurCents = Math.max(100, Math.round(Number(cfg.islrAnnualLimitEur || 8400) * 100));
  const islrProgressPercent = Math.min(100, Math.round((annualIncomeEurCents / limitEurCents) * 1000) / 10);
  const islrRemainingEurCents = Math.max(0, limitEurCents - annualIncomeEurCents);

  // Strictly DO NOT calculate IVA or Municipal until owner configures taxCondition and rate
  const canCalculateIva =
    cfg.taxCondition === 'contribuyente_ordinario' &&
    typeof cfg.ivaRatePercent === 'number' &&
    Number.isFinite(cfg.ivaRatePercent) &&
    cfg.ivaRatePercent > 0;

  const canCalculateMunicipal =
    cfg.taxCondition !== 'no_configurado' &&
    typeof cfg.municipalRatePercent === 'number' &&
    Number.isFinite(cfg.municipalRatePercent) &&
    cfg.municipalRatePercent > 0;

  const ivaEstimatedVesCents = canCalculateIva
    ? Math.round((totalIncomeVesCents * cfg.ivaRatePercent) / 100)
    : null;
  const ivaEstimatedEurCents = canCalculateIva
    ? Math.round((totalIncomeEurCents * cfg.ivaRatePercent) / 100)
    : null;

  const municipalEstimatedVesCents = canCalculateMunicipal
    ? Math.round((totalIncomeVesCents * cfg.municipalRatePercent) / 100)
    : null;
  const municipalEstimatedEurCents = canCalculateMunicipal
    ? Math.round((totalIncomeEurCents * cfg.municipalRatePercent) / 100)
    : null;

  return {
    mode,
    periodKey: targetPrefix,
    year: yearPrefix,
    receiptDisclaimer: RECEIPT_TAX_DISCLAIMER,
    incomeByOrigin: Object.values(incomeByOrigin).sort((a, b) => b.vesCents - a.vesCents),
    totalIncomeVesCents,
    totalIncomeEurCents,
    totalIncomeUsdCents,
    expensesWithInvoice,
    expensesWithoutInvoice,
    totalExpenseVesCents,
    totalExpenseEurCents,
    totalExpenseUsdCents,
    netProfitVesCents,
    netProfitEurCents,
    netProfitUsdCents,
    islr: {
      annualLimitEur: cfg.islrAnnualLimitEur,
      annualLimitEurCents: limitEurCents,
      annualIncomeEurCents,
      annualIncomeVesCents,
      progressPercent: islrProgressPercent,
      remainingEurCents: islrRemainingEurCents,
      exceeded: annualIncomeEurCents > limitEurCents,
      confirmedByAccountant: Boolean(cfg.islrLimitConfirmedByAccountant),
      statusLabel: cfg.islrLimitConfirmedByAccountant ? 'Confirmado con contador' : 'Por confirmar con contador',
    },
    iva: {
      enabled: canCalculateIva,
      ratePercent: canCalculateIva ? cfg.ivaRatePercent : null,
      estimatedVesCents: ivaEstimatedVesCents,
      estimatedEurCents: ivaEstimatedEurCents,
    },
    municipal: {
      enabled: canCalculateMunicipal,
      municipalityName: cfg.municipalityName,
      ratePercent: canCalculateMunicipal ? cfg.municipalRatePercent : null,
      estimatedVesCents: municipalEstimatedVesCents,
      estimatedEurCents: municipalEstimatedEurCents,
    },
    usedEstimatedEurRateCount,
    rows,
  };
}

/**
 * B. INFLATION & FX PURCHASING POWER ENGINE
 *
 * Formulas:
 * - FX Loss (USD):        usdAtCollection - (vesAmount / rateAtEvalOrFreeze)
 * - Purchasing Power (Bs): vesAmount / (inpcAtEvalOrFreeze / inpcAtCollection)
 * - Inflation Loss (Bs):  vesAmount - purchasingPowerVes
 * - Inflation Loss (USD): inflationLossVes / rateAtEvalOrFreeze
 * - Real Profit (USD):    nominalProfitUsd - max(fxLossUsd, inflationLossUsd)
 *                         (NEVER sums both losses to avoid double-counting VES deterioration!)
 */
export function computeInflationMetrics({
  entries = [],
  vesUsages = [],
  inpcSeries = [],
  bcvRates = [],
  openUsdDebts = [],
  todayIso = '2027-01-02',
  fallbackUsdRate = 0,
}) {
  const todayRateInfo = resolveBcvRatesForDate(bcvRates, todayIso, fallbackUsdRate);
  const todayBcvRate = todayRateInfo.usdRate;
  const currentInpc = resolveInpcForDate(inpcSeries, todayIso);

  const usagesByLedgerId = new Map();
  for (const u of Array.isArray(vesUsages) ? vesUsages : []) {
    if (!u || !u.ledgerId) continue;
    const list = usagesByLedgerId.get(u.ledgerId) || [];
    list.push(u);
    usagesByLedgerId.set(u.ledgerId, list);
  }

  const confirmed = (Array.isArray(entries) ? entries : []).filter(
    (e) => e && e.status === 'pagado' && typeof e.date === 'string'
  );

  let totalNominalIncomeUsdCents = 0;
  let totalNominalExpenseUsdCents = 0;

  let totalFxLossUsdCents = 0;
  let totalInflationLossVesCents = 0;
  let totalInflationLossUsdCents = 0;
  let totalActiveVesCents = 0;
  let totalFrozenVesCents = 0;

  const vesItems = [];
  const monthlyMap = new Map();

  const ensureMonth = (m) => {
    if (!monthlyMap.has(m)) {
      monthlyMap.set(m, {
        month: m,
        nominalIncomeUsdCents: 0,
        nominalExpenseUsdCents: 0,
        fxLossUsdCents: 0,
        inflationLossUsdCents: 0,
      });
    }
    return monthlyMap.get(m);
  };

  for (const e of confirmed) {
    const entryDate = String(e.date).slice(0, 10);
    const monthKey = entryDate.slice(0, 7);
    const mBucket = ensureMonth(monthKey);
    const usdCents = Math.round(Number(e.amountUsdCents ?? Math.round(Number(e.amount || 0) * 100)));

    if (e.kind === 'ingreso') {
      totalNominalIncomeUsdCents += usdCents;
      mBucket.nominalIncomeUsdCents += usdCents;
    } else if (e.kind === 'reverso') {
      totalNominalIncomeUsdCents -= usdCents;
      mBucket.nominalIncomeUsdCents -= usdCents;
      continue;
    } else if (e.kind === 'gasto') {
      totalNominalExpenseUsdCents += usdCents;
      mBucket.nominalExpenseUsdCents += usdCents;
      continue;
    } else {
      continue;
    }

    // Track VES collections only
    const hasExplicitVes = typeof e.amountVesCents === 'number' && e.amountVesCents > 0;
    const isVes = hasExplicitVes || isVesPaymentMethod(e.method);
    if (!isVes) continue;

    const rateAtCollection =
      Number(e.bcvRate) > 0
        ? Number(e.bcvRate)
        : resolveBcvRatesForDate(bcvRates, entryDate, fallbackUsdRate).usdRate;
    if (rateAtCollection <= 0) continue;

    const totalVesCents = hasExplicitVes
      ? Math.round(e.amountVesCents)
      : Math.round(usdCents * rateAtCollection);
    if (totalVesCents <= 0) continue;

    const inpcAtCollection = resolveInpcForDate(inpcSeries, entryDate);
    const itemUsages = usagesByLedgerId.get(e.id) || [];

    let usedVesCents = 0;
    let itemFxLossUsdCents = 0;
    let itemInflationLossVesCents = 0;
    let itemInflationLossUsdCents = 0;
    let itemPurchasingPowerVesCents = 0;
    let itemInpcEstimated = inpcAtCollection.isEstimated;

    for (const u of itemUsages) {
      const sliceVes = Math.min(Math.max(0, Math.round(Number(u.usedVesCents || 0))), totalVesCents - usedVesCents);
      if (sliceVes <= 0) continue;
      usedVesCents += sliceVes;

      const useDate = String(u.usedDate || todayIso).slice(0, 10);
      const rateAtUse =
        Number(u.frozenBcvRate) > 0
          ? Number(u.frozenBcvRate)
          : resolveBcvRatesForDate(bcvRates, useDate, todayBcvRate).usdRate || rateAtCollection;
      const inpcAtUseRes =
        Number(u.frozenInpc) > 0
          ? { available: true, value: Number(u.frozenInpc), isEstimated: false }
          : resolveInpcForDate(inpcSeries, useDate);
      if (inpcAtUseRes.isEstimated) itemInpcEstimated = true;

      const usdAtCol = sliceVes / rateAtCollection;
      const usdAtUse = rateAtUse > 0 ? sliceVes / rateAtUse : usdAtCol;
      itemFxLossUsdCents += Math.round(usdAtCol - usdAtUse);

      if (inpcAtCollection.available && inpcAtUseRes.available && inpcAtCollection.value > 0) {
        const factor = inpcAtUseRes.value / inpcAtCollection.value;
        const ppVes = factor > 0 ? Math.round(sliceVes / factor) : sliceVes;
        const lossVes = sliceVes - ppVes;
        itemPurchasingPowerVesCents += ppVes;
        itemInflationLossVesCents += lossVes;
        itemInflationLossUsdCents += rateAtUse > 0 ? Math.round(lossVes / rateAtUse) : 0;
      } else {
        itemPurchasingPowerVesCents += sliceVes;
      }
    }

    const remainingVesCents = Math.max(0, totalVesCents - usedVesCents);
    if (remainingVesCents > 0) {
      const evalRate = todayBcvRate > 0 ? todayBcvRate : rateAtCollection;
      const usdAtCol = remainingVesCents / rateAtCollection;
      const usdToday = evalRate > 0 ? remainingVesCents / evalRate : usdAtCol;
      itemFxLossUsdCents += Math.round(usdAtCol - usdToday);

      if (inpcAtCollection.available && currentInpc.available && inpcAtCollection.value > 0) {
        if (currentInpc.isEstimated) itemInpcEstimated = true;
        const factor = currentInpc.value / inpcAtCollection.value;
        const ppVes = factor > 0 ? Math.round(remainingVesCents / factor) : remainingVesCents;
        const lossVes = remainingVesCents - ppVes;
        itemPurchasingPowerVesCents += ppVes;
        itemInflationLossVesCents += lossVes;
        itemInflationLossUsdCents += evalRate > 0 ? Math.round(lossVes / evalRate) : 0;
      } else {
        itemPurchasingPowerVesCents += remainingVesCents;
      }
    }

    totalFrozenVesCents += usedVesCents;
    totalActiveVesCents += remainingVesCents;

    const clampedFxLoss = Math.max(0, itemFxLossUsdCents);
    const clampedInfLossUsd = Math.max(0, itemInflationLossUsdCents);
    const clampedInfLossVes = Math.max(0, itemInflationLossVesCents);

    totalFxLossUsdCents += clampedFxLoss;
    totalInflationLossUsdCents += clampedInfLossUsd;
    totalInflationLossVesCents += clampedInfLossVes;

    mBucket.fxLossUsdCents += clampedFxLoss;
    mBucket.inflationLossUsdCents += clampedInfLossUsd;

    vesItems.push({
      ledgerId: e.id,
      date: entryDate,
      customerName: e.customerName || 'Cliente',
      description: e.description || e.category || 'Cobro en Bs',
      method: e.method || 'Bs',
      totalVesCents,
      usedVesCents,
      remainingVesCents,
      frozen: remainingVesCents === 0,
      rateAtCollection,
      usdAtCollectionCents: Math.round(totalVesCents / rateAtCollection),
      fxLossUsdCents: clampedFxLoss,
      purchasingPowerVesCents: itemPurchasingPowerVesCents,
      inflationLossVesCents: clampedInfLossVes,
      inflationLossUsdCents: clampedInfLossUsd,
      inpcAtCollection: inpcAtCollection.value,
      inpcEstimated: itemInpcEstimated,
      usages: itemUsages,
    });
  }

  vesItems.sort((a, b) => Number(a.frozen) - Number(b.frozen) || b.date.localeCompare(a.date));

  // USD debt protection calculation
  let totalOpenUsdDebtCents = 0;
  let totalProtectedVesCents = 0;
  let totalProtectedUsdCents = 0;

  for (const debt of Array.isArray(openUsdDebts) ? openUsdDebts : []) {
    const remUsdCents = Math.max(0, Math.round(Number(debt.remainingUsdCents || 0)));
    if (remUsdCents <= 0) continue;
    totalOpenUsdDebtCents += remUsdCents;
    const origRate =
      Number(debt.originatedBcvRate) > 0
        ? Number(debt.originatedBcvRate)
        : resolveBcvRatesForDate(bcvRates, debt.originatedDate || todayIso, todayBcvRate).usdRate;
    if (origRate > 0 && todayBcvRate > origRate) {
      const protectedVes = Math.round(remUsdCents * (todayBcvRate - origRate));
      const protectedUsd = Math.round(protectedVes / todayBcvRate);
      totalProtectedVesCents += protectedVes;
      totalProtectedUsdCents += protectedUsd;
    }
  }

  const nominalProfitUsdCents = totalNominalIncomeUsdCents - totalNominalExpenseUsdCents;
  // CRITICAL: Do NOT add fxLoss + inflationLoss together (double-counting!).
  // Use max(fxLoss, inflationLoss) as the single non-duplicated erosion metric.
  const nonDuplicatedLossUsdCents = Math.max(totalFxLossUsdCents, totalInflationLossUsdCents);
  const dominantLossType =
    totalFxLossUsdCents >= totalInflationLossUsdCents ? 'cambio' : 'inflacion';
  const realProfitUsdCents = nominalProfitUsdCents - nonDuplicatedLossUsdCents;

  const monthlySeries = Array.from(monthlyMap.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => {
      const nomCents = m.nominalIncomeUsdCents - m.nominalExpenseUsdCents;
      const effLossCents = Math.max(m.fxLossUsdCents, m.inflationLossUsdCents);
      const realCents = nomCents - effLossCents;
      return {
        month: m.month,
        nominalProfitUsd: Number((nomCents / 100).toFixed(2)),
        fxLossUsd: Number((m.fxLossUsdCents / 100).toFixed(2)),
        inflationLossUsd: Number((m.inflationLossUsdCents / 100).toFixed(2)),
        realProfitUsd: Number((realCents / 100).toFixed(2)),
      };
    });

  return {
    todayIso,
    todayBcvRate,
    currentInpc,
    nominalProfitUsdCents,
    totalFxLossUsdCents,
    totalInflationLossVesCents,
    totalInflationLossUsdCents,
    nonDuplicatedLossUsdCents,
    dominantLossType,
    realProfitUsdCents,
    totalActiveVesCents,
    totalFrozenVesCents,
    usdDebtProtection: {
      openUsdDebtCents: totalOpenUsdDebtCents,
      protectedVesCents: totalProtectedVesCents,
      protectedUsdCents: totalProtectedUsdCents,
    },
    monthlySeries,
    vesItems,
  };
}
