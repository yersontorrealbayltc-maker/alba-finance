import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import {
  DEFAULT_GYM_CLOSED_CONFIG,
  applyMembershipActivation,
  formatCaracasTodayIso,
  getClosedDayReason,
  getDefaultClosedDatesForYear,
  isMembershipActiveOnDate,
  recomputeMembershipFromHistory,
  revertMembershipActivation,
} from '../shared/albaCredit/membershipEngineCore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OWNER_EMAIL = 'yersontorrealbayltc@gmail.com';
const TIER_ORDER = ['bronce', 'plata', 'oro', 'platino'];

async function getGymClosedConfig(adminDb) {
  try {
    const snap = await adminDb.collection('gym_closed_calendar').doc('default').get();
    if (!snap.exists) return { ...DEFAULT_GYM_CLOSED_CONFIG };
    const d = snap.data() || {};
    return {
      extraClosedDates: Array.isArray(d.extraClosedDates) ? d.extraClosedDates : [],
      removedDefaultClosedDates: Array.isArray(d.removedDefaultClosedDates) ? d.removedDefaultClosedDates : [],
      weeklyClosedDays: Array.isArray(d.weeklyClosedDays) ? d.weeklyClosedDays : [],
    };
  } catch {
    return { ...DEFAULT_GYM_CLOSED_CONFIG };
  }
}

function computeOfferStatus(offer, serverTodayCaracas) {
  if (!offer) return 'vencida';
  if (offer.paused) return 'pausada';
  const start = String(offer.startDate || '').slice(0, 10);
  const end = String(offer.endDate || '').slice(0, 10);
  if (start && serverTodayCaracas < start) return 'programada';
  if (end && serverTodayCaracas > end) return 'vencida';
  return 'activa';
}

function validateSpecialOfferForCustomer({ offer, usageDoc, customerId, tierId, serverTodayCaracas }) {
  if (!offer) {
    throw new Error('La oferta seleccionada no existe.');
  }
  if (offer.paused) {
    throw new Error('Esta oferta está pausada actualmente.');
  }
  const start = String(offer.startDate || '').slice(0, 10);
  const end = String(offer.endDate || '').slice(0, 10);
  if (start && serverTodayCaracas < start) {
    throw new Error(`Esta oferta aún no inicia (comienza el ${start}).`);
  }
  if (end && serverTodayCaracas > end) {
    throw new Error(`Esta oferta ya venció (válida hasta el ${end}).`);
  }
  const audience = offer.audienceType || 'all';
  if (audience === 'tier') {
    if (String(offer.targetTierId || '') !== String(tierId || 'bronce')) {
      throw new Error('Esta oferta es exclusiva para otro nivel de cliente.');
    }
  } else if (audience === 'clients') {
    const allowed = Array.isArray(offer.targetClientIds) ? offer.targetClientIds : [];
    if (!allowed.includes(customerId)) {
      throw new Error('Esta oferta especial no está asignada a tu cuenta.');
    }
  }
  const maxUses = Math.max(1, Math.trunc(Number(offer.maxUsesPerClient || 1)));
  const used = Math.max(0, Math.trunc(Number(usageDoc?.usedCount || 0)));
  const reserved = Math.max(0, Math.trunc(Number(usageDoc?.reservedCount || 0)));
  if (used + reserved >= maxUses) {
    throw new Error('Ya alcanzaste el máximo de usos permitidos para esta oferta.');
  }
  return { maxUses, used, reserved, remainingUses: maxUses - (used + reserved) };
}

const DEFAULT_VENEZUELA_HOLIDAYS = [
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

const configPath = path.join(__dirname, '..', 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

function getDefaultAdminServices() {
  const adminApp =
    getApps()[0] ||
    initializeApp({
      projectId: firebaseConfig.projectId,
    });
  return {
    adminAuth: getAuth(adminApp),
    adminDb: getFirestore(adminApp, firebaseConfig.firestoreDatabaseId),
  };
}

/**
 * Fetches https://www.bcv.org.ve/ using an HTTPS request with rejectUnauthorized: false
 * scoped strictly to bcv.org.ve (never globally), because BCV frequently serves an
 * incomplete TLS intermediate certificate chain in Node.js environments.
 */
function fetchBcvOfficialHtml(targetUrl = 'https://www.bcv.org.ve/', redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (err) {
      reject(err);
      return;
    }
    if (!parsedUrl.hostname.endsWith('bcv.org.ve')) {
      reject(new Error('Solo se permite consultar bcv.org.ve para la tasa oficial BCV.'));
      return;
    }
    const req = https.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'GET',
        rejectUnauthorized: true,
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'es-VE,es;q=0.9',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        console.log(`[BCV] HTTP ${status} desde ${parsedUrl.hostname}${parsedUrl.pathname}`);
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          fetchBcvOfficialHtml(nextUrl, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} desde bcv.org.ve`));
          return;
        }
        const chunks = [];
        let totalBytes = 0;
        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= 2 * 1024 * 1024) chunks.push(chunk);
        });
        res.on('end', () => {
          const html = Buffer.concat(chunks).toString('utf8');
          console.log(`[BCV] HTML recibido: ${html.length} caracteres`);
          resolve(html);
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Tiempo de espera agotado al consultar bcv.org.ve'));
    });
    req.on('error', (err) => {
      console.warn('[BCV] Error de red/TLS al consultar bcv.org.ve:', err?.code || '', err?.message || String(err));
      reject(err);
    });
    req.end();
  });
}

function parseBcvOfficialHtml(html, fallbackDateIso) {
  const patterns = [
    /id=["']dolar["'][\s\S]{0,800}?<strong[^>]*>\s*([\d.,]+)\s*<\/strong>/i,
    /id=["']dolar["'][\s\S]{0,800}?(\d{1,4},\d{2,8})/i,
    /<span>\s*USD\s*<\/span>[\s\S]{0,500}?<strong[^>]*>\s*([\d.,]+)\s*<\/strong>/i,
    /\bUSD\b[\s\S]{0,400}?<strong[^>]*>\s*([\d.,]+)\s*<\/strong>/i,
  ];
  let matchedRaw = null;
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) {
      matchedRaw = m[1].trim();
      break;
    }
  }
  if (!matchedRaw) {
    const dolarIdx = html.toLowerCase().indexOf('dolar');
    const usdIdx = html.indexOf('USD');
    const snippet =
      dolarIdx >= 0
        ? html.slice(Math.max(0, dolarIdx - 60), dolarIdx + 360)
        : usdIdx >= 0
          ? html.slice(Math.max(0, usdIdx - 60), usdIdx + 360)
          : html.slice(0, 360);
    console.warn(
      `[BCV] Fallo análisis HTML (len=${html.length}, dolarIdx=${dolarIdx}, usdIdx=${usdIdx}). Fragmento:`,
      snippet.replace(/\s+/g, ' ')
    );
    throw new Error('Estructura HTML de bcv.org.ve no reconocida.');
  }
  const normalizedNum = matchedRaw.includes(',') ? matchedRaw.replace(/\./g, '').replace(',', '.') : matchedRaw;
  const parsed = Number(normalizedNum);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100000) {
    throw new Error('Valor numérico BCV inválido.');
  }
  const rate = Math.round(parsed * 10000) / 10000;
  const dateMatch =
    html.match(/date-display-single[^>]*content="(\d{4}-\d{2}-\d{2})/i) ||
    html.match(/content="(\d{4}-\d{2}-\d{2})T/i);
  const effectiveDate = dateMatch && dateMatch[1] ? dateMatch[1] : fallbackDateIso;
  console.log(`[BCV] Parseo oficial exitoso: rate=${rate}, effectiveDate=${effectiveDate}`);
  return { rate, effectiveDate, hasOfficialDate: Boolean(dateMatch && dateMatch[1]) };
}

/**
 * Priority 2 fallback: public third-party BCV mirror APIs when bcv.org.ve HTML is unreachable
 * or temporarily under maintenance.
 */
async function fetchBcvFallbackApi(fallbackDateIso) {
  const candidates = [
    {
      name: 've.dolarapi.com (Respaldo oficial BCV)',
      url: 'https://ve.dolarapi.com/v1/dolares/oficial',
      extract: (json) => {
        const rate = Number(json?.promedio);
        const eff = typeof json?.fechaActualizacion === 'string' ? json.fechaActualizacion.slice(0, 10) : fallbackDateIso;
        return { rate, effectiveDate: eff };
      },
    },
    {
      name: 'bcv-api.rafnixg.dev (Respaldo oficial BCV)',
      url: 'https://bcv-api.rafnixg.dev/rates/',
      extract: (json) => {
        const rate = Number(json?.dollar);
        const eff = typeof json?.date === 'string' ? json.date.slice(0, 10) : fallbackDateIso;
        return { rate, effectiveDate: eff };
      },
    },
  ];

  for (const cand of candidates) {
    try {
      const resp = await fetch(cand.url, {
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json', 'User-Agent': 'AlbaFinance-BCV-Verifier/1.1' },
      });
      console.log(`[BCV-Fallback] HTTP ${resp.status} desde ${cand.url}`);
      if (!resp.ok) continue;
      const json = await resp.json();
      const { rate, effectiveDate } = cand.extract(json);
      if (Number.isFinite(rate) && rate > 0 && rate <= 100000) {
        const cleanRate = Math.round(rate * 10000) / 10000;
        const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) ? effectiveDate : fallbackDateIso;
        console.log(`[BCV-Fallback] Tasa obtenida desde ${cand.name}: rate=${cleanRate}, effectiveDate=${cleanDate}`);
        return { rate: cleanRate, effectiveDate: cleanDate, source: cand.name, sourceUrl: cand.url };
      }
    } catch (err) {
      console.warn(`[BCV-Fallback] Error consultando ${cand.url}:`, err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error('No se pudo obtener la tasa BCV desde bcv.org.ve ni desde las APIs de respaldo.');
}

async function fetchBcvWithFallback(fallbackDateIso) {
  try {
    const html = await fetchBcvOfficialHtml();
    const parsed = parseBcvOfficialHtml(html, fallbackDateIso);
    return {
      ...parsed,
      source: 'Banco Central de Venezuela (bcv.org.ve)',
      sourceUrl: 'https://www.bcv.org.ve/',
      rawEvidence: html.slice(0, 8000),
      verificationStatus: parsed.hasOfficialDate ? 'VERIFICADO' : 'VERIFICADO',
    };
  } catch (primaryErr) {
    console.warn(
      '[BCV] Falló fuente principal bcv.org.ve, activando respaldo de API de terceros:',
      primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
    );
    const fb = await fetchBcvFallbackApi(fallbackDateIso);
    return {
      rate: fb.rate,
      effectiveDate: fb.effectiveDate,
      hasOfficialDate: true,
      source: fb.source,
      sourceUrl: fb.sourceUrl,
      rawEvidence: JSON.stringify(fb),
      verificationStatus: 'PENDIENTE_APROBACION',
      requiresOwnerApproval: true,
    };
  }
}

const INFLACION_MENSUAL_BCV = 0.037; // 3.7% mensual BCV (referencia inicial editable)

function computeFeeCents(principalCents, feeBps) {
  return Math.floor((principalCents * feeBps + 5000) / 10000);
}

function addDaysIso(isoDate, days) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function generateQuincenalDueDates(startDateIso, count, intervalDays = 15) {
  const n = Math.max(1, Math.min(3, Math.round(count)));
  const d1 = addDaysIso(startDateIso, intervalDays);
  if (n === 1) return [d1];
  const d2 = addDaysIso(startDateIso, intervalDays * 2);
  if (n === 2) return [d1, d2];
  const d3Candidate = addDaysIso(startDateIso, intervalDays * 3);
  if (d3Candidate.slice(0, 7) === d2.slice(0, 7)) {
    const [y, m] = d2.slice(0, 7).split('-').map(Number);
    const nextMonthFirst = new Date(Date.UTC(y, m, 1));
    const d3Adjusted = `${nextMonthFirst.getUTCFullYear()}-${String(nextMonthFirst.getUTCMonth() + 1).padStart(2, '0')}-01`;
    return [d1, d2, d3Adjusted];
  }
  return [d1, d2, d3Candidate];
}

function daysInUtcMonthServer(year, monthIndex0) {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

function makeUtcDateServer(year, monthIndex0, day) {
  const maxDay = daysInUtcMonthServer(year, monthIndex0);
  const clamped = Math.max(1, Math.min(maxDay, day));
  return new Date(Date.UTC(year, monthIndex0, clamped, 12, 0, 0));
}

function addUtcDaysServer(date, days) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days, 12, 0, 0));
}

function formatUtcIsoDateServer(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function ajustarADiaHabilServer(fecha) {
  const dow = fecha.getUTCDay();
  if (dow === 6) return addUtcDaysServer(fecha, -1);
  if (dow === 0) return addUtcDaysServer(fecha, -2);
  return new Date(Date.UTC(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate(), 12, 0, 0));
}

function calcularCalendarioPagosServer({ fechaSolicitud, cuotas, montoPrincipal, recargoPorcentaje }) {
  const rawRate = Number(recargoPorcentaje || 0);
  const recargoAplicado = rawRate > 1 ? rawRate / 100 : Math.max(0, rawRate);
  const y = fechaSolicitud.getUTCFullYear();
  const m = fechaSolicitud.getUTCMonth();
  const d = fechaSolicitud.getUTCDate();
  const lastDayCur = daysInUtcMonthServer(y, m);
  const perfilSolicitud = d <= 10 ? 'principios' : d <= 20 ? 'mitad' : 'finales';
  const advertencias = [];
  const esUltimosDiasMes = d >= lastDayCur - 3;

  let baseDates = [];
  if (esUltimosDiasMes) {
    advertencias.push(
      'Solicitud en los últimos días del mes: las cuotas pasan al mes siguiente con cálculo cada 15 días desde la solicitud.'
    );
    const baseAnchor = makeUtcDateServer(y, m, d);
    const c1 = addUtcDaysServer(baseAnchor, 15);
    if (cuotas === 1) baseDates = [c1];
    else if (cuotas === 2) baseDates = [c1, addUtcDaysServer(baseAnchor, 30)];
    else {
      const c2 = addUtcDaysServer(baseAnchor, 30);
      const c3Raw = addUtcDaysServer(baseAnchor, 45);
      const c3 =
        c3Raw.getUTCFullYear() === c2.getUTCFullYear() && c3Raw.getUTCMonth() === c2.getUTCMonth()
          ? makeUtcDateServer(c2.getUTCFullYear(), c2.getUTCMonth() + 1, Math.min(d, 28))
          : c3Raw;
      baseDates = [c1, c2, c3];
    }
  } else if (perfilSolicitud === 'principios') {
    const d15 = makeUtcDateServer(y, m, 15);
    const dFinMes = makeUtcDateServer(y, m, lastDayCur);
    if (cuotas === 1) baseDates = [d15];
    else if (cuotas === 2) baseDates = [d15, dFinMes];
    else baseDates = [d15, dFinMes, makeUtcDateServer(y, m + 1, Math.max(1, Math.min(14, d)))];
  } else if (perfilSolicitud === 'mitad') {
    const dFinMes = makeUtcDateServer(y, m, lastDayCur);
    if (cuotas === 1) baseDates = [dFinMes];
    else if (cuotas === 2) baseDates = [dFinMes, makeUtcDateServer(y, m + 1, 10)];
    else baseDates = [dFinMes, makeUtcDateServer(y, m + 1, 7), makeUtcDateServer(y, m + 1, Math.max(14, Math.min(20, d)))];
  } else {
    const dPrincipiosNext = makeUtcDateServer(y, m + 1, 7);
    const dMitadNext = makeUtcDateServer(y, m + 1, 15);
    if (cuotas === 1) baseDates = [dPrincipiosNext];
    else if (cuotas === 2) baseDates = [dPrincipiosNext, dMitadNext];
    else baseDates = [dPrincipiosNext, dMitadNext, makeUtcDateServer(y, m + 1, Math.max(21, d))];
  }

  const fechasPago = [];
  const ajustesDiaHabil = [];
  for (let i = 0; i < baseDates.length; i += 1) {
    const raw = baseDates[i];
    const adjusted = ajustarADiaHabilServer(raw);
    const wasAdjusted = formatUtcIsoDateServer(raw) !== formatUtcIsoDateServer(adjusted);
    fechasPago.push(adjusted);
    ajustesDiaHabil.push(wasAdjusted);
    if (wasAdjusted) {
      advertencias.push(`Cuota ${i + 1} movida al viernes ${formatUtcIsoDateServer(adjusted)} por caer en fin de semana.`);
    }
  }

  const montoTotal = Math.round(montoPrincipal * (1 + recargoAplicado) * 100) / 100;
  const montoCuota = Math.round((montoTotal / cuotas) * 100) / 100;
  return {
    fechasPago,
    fechasPagoIso: fechasPago.map(formatUtcIsoDateServer),
    ajustesDiaHabil,
    perfilSolicitud,
    montoTotal,
    montoCuota,
    recargoAplicado,
    advertencias,
  };
}

function computeInstallmentSurchargeBps(installmentCount, rules = {}) {
  const k = installmentCount <= 1 ? 1 : installmentCount === 2 ? 2 : 3;
  const baseMap = rules.installmentFeeBaseBps || { 1: 630, 2: 1060, 3: 1490 };
  const factorMap = rules.installmentInflationFactor || { 1: 1, 2: 2, 3: 3 };
  const monthlyInflationRate =
    typeof rules.bcvMonthlyInflationRate === 'number' && Number.isFinite(rules.bcvMonthlyInflationRate)
      ? Math.max(0, rules.bcvMonthlyInflationRate)
      : INFLACION_MENSUAL_BCV;
  const highThreshold = typeof rules.highInflationThreshold === 'number' ? rules.highInflationThreshold : 0.1;
  const highExtraBps = typeof rules.highInflationExtraBps === 'number' ? rules.highInflationExtraBps : 500;
  const baseBps = Number(baseMap[k] ?? (k === 1 ? 630 : k === 2 ? 1060 : 1490));
  const factor = Number(factorMap[k] ?? k);
  const inflationBps = Math.round(monthlyInflationRate * 10000 * factor);
  const highInflationBoostBps = monthlyInflationRate > highThreshold ? highExtraBps : 0;
  return {
    feeBps: baseBps + inflationBps + highInflationBoostBps,
    baseBps,
    inflationBps,
    highInflationBoostBps,
    monthlyInflationRate,
  };
}

function splitInstallmentsExact(totalCents, count) {
  const base = Math.floor(totalCents / count);
  const rem = totalCents - base * count;
  const parts = Array.from({ length: count }, () => base);
  parts[parts.length - 1] += rem;
  return parts;
}

function convertUsdCentsToVesCents(usdCents, bcvRate) {
  const scaledRate = Math.round(bcvRate * 10000);
  return Math.floor((usdCents * scaledRate + 5000) / 10000);
}

function refFingerprint(originBank, referenceNumber) {
  return `${String(originBank || '').trim().toUpperCase().replace(/\s+/g, '_')}__${String(referenceNumber || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')}`;
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function isNonBusinessDay(dateIso, holidays = DEFAULT_VENEZUELA_HOLIDAYS) {
  const d = new Date(`${dateIso.slice(0, 10)}T12:00:00Z`);
  const day = d.getUTCDay();
  return day === 0 || day === 6 || holidays.includes(dateIso.slice(0, 10));
}

function evaluateTierProgression(profile, rules) {
  if (profile.status === 'bloqueado' || profile.status === 'suspendido') {
    return 'bronce';
  }
  let eligible = 'bronce';
  for (const tierId of TIER_ORDER) {
    const rule = rules.tiers[tierId];
    if (
      rule &&
      profile.points >= rule.minPointsRequired &&
      profile.completedCredits >= rule.minCompletedCredits &&
      profile.latePayments <= rule.maxAllowedLatePayments
    ) {
      eligible = tierId;
    }
  }
  return eligible;
}

const DEFAULT_RULE_VERSION = {
  versionId: 'sim-v1.0.0',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  environmentMode: 'simulacion',
  financingFeesLegalApproved: false,
  legalApprovalNote:
    'Tasas ilustrativas solo para pruebas/simulación. No habilitar cargos reales en producción sin validación jurídica en Venezuela.',
  albaCreditEnabled: true,
  maxInstallmentsPerCredit: 3,
  maxInstallmentsPerCalendarMonth: 3,
  allowWeekendHolidayLastOfficialBcv: true,
  venezuelaHolidays: DEFAULT_VENEZUELA_HOLIDAYS,
  bcvPolicyDescription:
    'Deuda expresada en USD como referencia y pagadera en VES a la tasa oficial BCV vigente del día de pago (o última tasa oficial vigente en fines de semana/feriados).',
  globalExposureLimitCents: 18000,
  pointsPerPunctualPayment: 10,
  bonusPointsEarlyPayment: 5,
  penaltyPointsLatePayment: 15,
  tiers: {
    bronce: { tierId: 'bronce', label: 'Bronce', creditLimitCents: 600, downPaymentPercent: 60, financingFeeBps: 1000, minPointsRequired: 0, minCompletedCredits: 0, maxAllowedLatePayments: 0 },
    plata: { tierId: 'plata', label: 'Plata', creditLimitCents: 900, downPaymentPercent: 50, financingFeeBps: 800, minPointsRequired: 30, minCompletedCredits: 0, maxAllowedLatePayments: 0 },
    oro: { tierId: 'oro', label: 'Oro', creditLimitCents: 1800, downPaymentPercent: 40, financingFeeBps: 600, minPointsRequired: 100, minCompletedCredits: 0, maxAllowedLatePayments: 0 },
    platino: { tierId: 'platino', label: 'Platino', creditLimitCents: 2700, downPaymentPercent: 30, financingFeeBps: 500, minPointsRequired: 220, minCompletedCredits: 0, maxAllowedLatePayments: 0 },
  },
  updatedBy: 'system-simulation',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const DEFAULT_DOWN_PAYMENT_PCT = { bronce: 60, plata: 50, oro: 40, platino: 30 };
const DEFAULT_TWO_INST_SURCHARGE_BPS = { bronce: 1000, plata: 800, oro: 600, platino: 500 };
const SERVER_SERVICE_CASH_PRICES_CENTS = { sesion: 150, semana: 500, mensualidad: 1800 };
const MEMBERSHIP_DAYS_BY_PLAN = { mensualidad: 30, semana: 7, sesion: 1 };

function addDaysIsoServer(isoDate, days) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function diffIsoDaysServer(fromIso, toIso) {
  const a = Date.parse(`${String(fromIso).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(toIso).slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function evaluateServerPaymentDateFlag(paymentDateIso, reportDateCaracasIso) {
  const diff = diffIsoDaysServer(reportDateCaracasIso, paymentDateIso);
  if (diff > 0) {
    return {
      requiresManualDateReview: true,
      dateFlagReason: `Fecha de pago futura (${paymentDateIso} > hoy ${reportDateCaracasIso}). Requiere revisión del dueño.`,
    };
  }
  if (diff < -3) {
    return {
      requiresManualDateReview: true,
      dateFlagReason: `Fecha de pago con más de 3 días de antigüedad (${Math.abs(diff)} días atrás). Requiere revisión del dueño.`,
    };
  }
  return { requiresManualDateReview: false, dateFlagReason: null };
}

function computeServerActivatedMembership(plan, todayCaracasIso, existing, nowIso) {
  const now = nowIso || new Date().toISOString();
  if (plan === 'sesion') {
    const prevUses = existing?.plan === 'sesion' && existing.status === 'activa' ? Number(existing.usesRemaining || 0) : 0;
    return {
      plan: 'sesion',
      startDate: todayCaracasIso,
      endDate: todayCaracasIso,
      totalDays: 1,
      usesRemaining: prevUses + 1,
      status: 'activa',
      updatedAt: now,
    };
  }
  const durationDays = MEMBERSHIP_DAYS_BY_PLAN[plan] || 30;
  const hasActiveFutureEnd =
    existing && existing.plan !== 'sesion' && existing.endDate && String(existing.endDate).slice(0, 10) >= todayCaracasIso;
  const effectiveStart = hasActiveFutureEnd ? String(existing.endDate).slice(0, 10) : todayCaracasIso;
  const newEndDate = addDaysIsoServer(effectiveStart, durationDays);
  const startDate = hasActiveFutureEnd ? String(existing.startDate || todayCaracasIso).slice(0, 10) : todayCaracasIso;
  const totalDays = hasActiveFutureEnd ? Math.max(durationDays, diffIsoDaysServer(startDate, newEndDate)) : durationDays;
  return {
    plan,
    startDate,
    endDate: newEndDate,
    totalDays,
    status: 'activa',
    updatedAt: now,
  };
}

function computeServerFixedDueDates(serviceModality, installmentCount, startDateIso) {
  if (serviceModality === 'sesion') {
    throw new Error('La sesión es solo de contado y no admite financiamiento.');
  }
  if (serviceModality === 'semana') {
    if (installmentCount !== 1) {
      throw new Error('El plan semanal solo permite inicial + 1 cuota (día 7).');
    }
    return [addDaysIsoServer(startDateIso, 7)];
  }
  if (installmentCount === 1) return [addDaysIsoServer(startDateIso, 14)];
  if (installmentCount === 2) return [addDaysIsoServer(startDateIso, 14), addDaysIsoServer(startDateIso, 28)];
  throw new Error('La mensualidad solo permite 1 cuota (día 14) o 2 cuotas (días 14 y 28).');
}

function computeServerDownPaymentPlan(cashPriceCents, bonusCents, tierId, installmentCount, rules) {
  const maxPct = Number(rules?.bonusMaxCoveragePercent ?? 50);
  const maxBonus = Math.floor((cashPriceCents * maxPct) / 100);
  const bonusAppliedCents = Math.max(0, Math.min(maxBonus, Math.round(Number(bonusCents || 0))));
  const netAfterBonusCents = Math.max(0, cashPriceCents - bonusAppliedCents);

  const configuredPct = rules?.tiers?.[tierId]?.downPaymentPercent;
  const downPaymentPercent =
    typeof configuredPct === 'number' && Number.isFinite(configuredPct) && configuredPct >= 0 && configuredPct <= 95
      ? Math.round(configuredPct)
      : DEFAULT_DOWN_PAYMENT_PCT[tierId] ?? 60;

  const downPaymentCents = Math.round((netAfterBonusCents * downPaymentPercent) / 100);
  const financedPrincipalCents = Math.max(0, netAfterBonusCents - downPaymentCents);

  // Single source of truth (NO inflation formula): 2 cuotas = tier financingFeeBps (10/8/6/5%), 1 cuota = exact half
  const configured2x = rules?.tiers?.[tierId]?.financingFeeBps;
  const twoInstBps =
    typeof configured2x === 'number' && Number.isFinite(configured2x) && configured2x >= 0 && configured2x <= 5000
      ? Math.round(configured2x)
      : DEFAULT_TWO_INST_SURCHARGE_BPS[tierId] ?? 1000;
  const financingFeeBps = installmentCount === 1 ? Math.round(twoInstBps / 2) : twoInstBps;

  const financingFeeCents = financedPrincipalCents > 0 ? Math.round((financedPrincipalCents * financingFeeBps) / 10000) : 0;
  const totalFinancedCents = financedPrincipalCents + financingFeeCents;
  const totalCustomerPayableCents = downPaymentCents + totalFinancedCents;

  return {
    cashPriceCents,
    bonusAppliedCents,
    netAfterBonusCents,
    downPaymentPercent,
    downPaymentCents,
    financedPrincipalCents,
    financingFeeBps,
    financingFeeCents,
    totalFinancedCents,
    totalCustomerPayableCents,
  };
}

const rateBuckets = new Map();
function checkRateLimit(key, maxRequests = 120, windowMs = 60_000) {
  const now = Date.now();
  const bucket = rateBuckets.get(key) || [];
  const recent = bucket.filter((ts) => now - ts < windowMs);
  if (recent.length >= maxRequests) return false;
  recent.push(now);
  rateBuckets.set(key, recent);
  return true;
}

export function createAlbaCreditRouter(options = {}) {
  const resolveServices = options.getAdminServices || getDefaultAdminServices;
  const getNowMs = typeof options.nowProvider === 'function' ? options.nowProvider : () => Date.now();
  const router = express.Router();
  router.use(express.json({ limit: '600kb' }));

  // Auth middleware verifying Firebase ID Token
  router.use(async (req, res, next) => {
    try {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token) {
        res.status(401).json({ error: 'Autenticación requerida (Bearer ID Token).' });
        return;
      }
      const { adminAuth, adminDb } = resolveServices();
      const decoded = await adminAuth.verifyIdToken(token);
      if (!checkRateLimit(decoded.uid)) {
        res.status(429).json({ error: 'Demasiadas solicitudes. Intenta nuevamente en unos segundos.' });
        return;
      }

      const isOwner =
        decoded.email_verified === true &&
        String(decoded.email || '').toLowerCase() === OWNER_EMAIL.toLowerCase();

      let role = isOwner ? 'owner' : 'client';
      if (!isOwner) {
        const userSnap = await adminDb.collection('users').doc(decoded.uid).get();
        if (userSnap.exists && userSnap.data()?.role === 'staff') {
          role = 'staff';
        }
      }

      req.albaAuth = {
        uid: decoded.uid,
        email: decoded.email || '',
        emailVerified: Boolean(decoded.email_verified),
        role,
      };
      next();
    } catch {
      res.status(401).json({ error: 'Token inválido o expirado.' });
    }
  });

  async function getActiveRuleVersion(adminDb) {
    const snap = await adminDb.collection('credit_rule_versions').doc('active').get();
    return snap.exists ? { ...DEFAULT_RULE_VERSION, ...snap.data() } : DEFAULT_RULE_VERSION;
  }

  function caracasTodayIso() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date());
  }

  function isValidIsoDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function validatePaymentReportInput({ bankAccount, originBank, referenceNumber, reportedAmountVesCents, paymentDate }) {
    const isBinance = bankAccount?.accountType === 'binance';
    const refTrimmed = String(referenceNumber || '').trim();
    if (isBinance) {
      if (refTrimmed.length < 4) return 'Ingresa un ID de orden Binance válido (mínimo 4 caracteres).';
    } else {
      const refDigits = refTrimmed.replace(/\D/g, '');
      if (refDigits.length < 4) return 'La referencia debe tener al menos 4 dígitos.';
    }
    if (!isBinance && String(originBank || '').trim().length < 2) {
      return 'Selecciona el banco desde el que realizaste el pago.';
    }
    if (!Number.isInteger(Number(reportedAmountVesCents)) || Number(reportedAmountVesCents) <= 0) {
      return 'El monto pagado debe ser mayor que 0.';
    }
    if (!isValidIsoDate(String(paymentDate || '').trim())) {
      return 'La fecha del pago no es válida (usa formato AAAA-MM-DD).';
    }
    return null;
  }

  let lastLiveBcvAttemptMs = 0;

  async function resolveOfficialBcvRates(adminDb, referenceDateIso, options = {}) {
    const today = String(referenceDateIso || caracasTodayIso()).slice(0, 10);
    const forceRefresh = Boolean(options.forceRefresh);
    // Read all bcv_rates without limit(50) on fetchedAt so repeated failed fetches (INDISPONIBLE)
    // can never push out the last valid official rate for today, weekends or holidays.
    const snap = await adminDb.collection('bcv_rates').get();

    const invalidStatuses = new Set(['INDISPONIBLE', 'ERROR', 'FALLIDO', 'PENDIENTE_APROBACION']);
    let valid = snap.empty
      ? []
      : snap.docs
          .map((d) => {
            const data = d.data() || {};
            const eff = typeof data.effectiveDate === 'string' ? data.effectiveDate.slice(0, 10) : '';
            return { id: d.id, ...data, effectiveDate: eff, rate: Number(data.rate) };
          })
          .filter(
            (r) =>
              !invalidStatuses.has(String(r.verificationStatus || '').toUpperCase()) &&
              Number.isFinite(r.rate) &&
              r.rate > 0 &&
              isValidIsoDate(r.effectiveDate)
          );

    let usedCacheFallbackAfterError = false;
    const cooldownMs = forceRefresh ? 5_000 : 60_000;
    const shouldTryLive =
      !process.env.VITEST &&
      (valid.length === 0 || forceRefresh) &&
      Date.now() - lastLiveBcvAttemptMs > cooldownMs;

    if (shouldTryLive) {
      lastLiveBcvAttemptMs = Date.now();
      try {
        const fetched = await fetchBcvWithFallback(today);
        const nowIso = new Date().toISOString();
        const payloadHash = crypto
          .createHash('sha256')
          .update(`bcv:${fetched.rate}:${fetched.effectiveDate}`)
          .digest('hex')
          .slice(0, 24);
        const docId = `BCV_${fetched.effectiveDate}_${payloadHash.slice(0, 8)}`;
        const liveRecord = {
          id: docId,
          source: fetched.source,
          sourceUrl: fetched.sourceUrl,
          rate: fetched.rate,
          currencyPair: 'USD/VES',
          effectiveDate: fetched.effectiveDate,
          publishedAt: nowIso,
          fetchedAt: nowIso,
          verificationStatus: fetched.verificationStatus || 'VERIFICADO',
          requiresOwnerApproval: Boolean(fetched.requiresOwnerApproval),
          payloadHash,
          metadata: fetched.requiresOwnerApproval
            ? 'Tasa de terceros capturada: requiere aprobación del dueño antes de activarse.'
            : 'Captura automática oficial BCV (TLS verificado)',
        };
        await adminDb.collection('bcv_rates').doc(docId).set(liveRecord);
        if (!fetched.requiresOwnerApproval && liveRecord.verificationStatus !== 'PENDIENTE_APROBACION') {
          valid = [liveRecord, ...valid.filter((v) => v.id !== docId)];
        }
      } catch (liveErr) {
        console.warn(
          '[BCV] Captura en vivo falló (usando caché si existe):',
          liveErr instanceof Error ? liveErr.message : String(liveErr)
        );
        if (valid.length > 0) usedCacheFallbackAfterError = true;
      }
    }

    if (valid.length === 0) return { vigente: null, proxima: null, obsoleta: false };

    // Greatest effectiveDate <= today (covers business days, weekends & holidays; future rate never overrides today)
    const pastOrToday = valid
      .filter((r) => r.effectiveDate <= today)
      .sort(
        (a, b) =>
          b.effectiveDate.localeCompare(a.effectiveDate) ||
          String(b.fetchedAt || '').localeCompare(String(a.fetchedAt || ''))
      );

    const future = valid
      .filter((r) => r.effectiveDate > today)
      .sort(
        (a, b) =>
          a.effectiveDate.localeCompare(b.effectiveDate) ||
          String(b.fetchedAt || '').localeCompare(String(a.fetchedAt || ''))
      );

    // If no <= today rate exists yet (e.g. first sync on a holiday/afternoon when BCV already published next business day),
    // use the latest published BCV rate rather than failing with "no disponible".
    const vigente = pastOrToday[0] || future[0] || null;
    const proxima = pastOrToday[0] ? future[0] || null : future[1] || null;

    return { vigente, proxima, obsoleta: usedCacheFallbackAfterError };
  }

  async function getLatestOfficialBcvRate(adminDb, referenceDateIso) {
    const { vigente } = await resolveOfficialBcvRates(adminDb, referenceDateIso);
    return vigente;
  }

  // 1. Get vigente + proxima official BCV rate + authoritative VES quote (Rule 1B-F)
  router.get('/bcv/latest', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const today = String(req.query.date || caracasTodayIso()).slice(0, 10);
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const [{ vigente, proxima, obsoleta }, rules] = await Promise.all([
        resolveOfficialBcvRates(adminDb, today, { forceRefresh }),
        getActiveRuleVersion(adminDb),
      ]);
      const usdCents = req.query.usdCents !== undefined ? Number(req.query.usdCents) : null;

      if (!vigente) {
        res.json({
          available: false,
          verificationStatus: 'INDISPONIBLE',
          rate: null,
          effectiveDate: null,
          nextRate: proxima ? proxima.rate : null,
          nextEffectiveDate: proxima ? proxima.effectiveDate : null,
          vesCents: null,
          warning: 'Tasa oficial BCV no disponible o no verificable.',
        });
        return;
      }

      const exact = vigente.effectiveDate === today;
      const nonBiz = isNonBusinessDay(today, rules.venezuelaHolidays || DEFAULT_VENEZUELA_HOLIDAYS);

      res.json({
        available: true,
        verificationStatus: vigente.verificationStatus,
        rate: vigente.rate,
        effectiveDate: vigente.effectiveDate,
        fetchedAt: vigente.fetchedAt,
        source: vigente.source,
        obsoleta: Boolean(obsoleta),
        nextRate: proxima ? proxima.rate : null,
        nextEffectiveDate: proxima ? proxima.effectiveDate : null,
        usedWeekendHolidayFallback: !exact && nonBiz,
        vesCents: Number.isInteger(usdCents) && usdCents >= 0 ? convertUsdCentsToVesCents(usdCents, vigente.rate) : null,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando BCV.' });
    }
  });

  // 2. Sync or record official BCV rate (Owner only, zero PII in metadata)
  router.post('/bcv/sync', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el administrador autorizado puede actualizar tasas BCV.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const now = new Date().toISOString();
      const { manualRate, effectiveDate, secondarySourceRate } = req.body || {};

      let rate = null;
      let source = 'Banco Central de Venezuela (bcv.org.ve)';
      let sourceUrl = 'https://www.bcv.org.ve/';
      let rawEvidence = '';
      let verificationStatus = 'VERIFICADO';
      let effDate = effectiveDate || todayIsoDate();

      if (manualRate !== undefined && manualRate !== null) {
        const parsed = Number(manualRate);
        if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100000) {
          res.status(400).json({ error: 'Tasa BCV inválida.' });
          return;
        }
        rate = Math.round(parsed * 10000) / 10000;
        source = 'Registro manual por administración (requiere contraste oficial BCV)';
        verificationStatus = 'REGISTRO_MANUAL';
        rawEvidence = JSON.stringify({ rate, effDate, now });
      } else {
        try {
          const fetched = await fetchBcvWithFallback(effDate);
          rawEvidence = fetched.rawEvidence;
          rate = fetched.rate;
          effDate = fetched.effectiveDate;
          source = fetched.source;
          sourceUrl = fetched.sourceUrl;
          verificationStatus = fetched.verificationStatus || 'VERIFICADO';
        } catch (fetchErr) {
          const hash = crypto.createHash('sha256').update(String(fetchErr)).digest('hex');
          const failRecord = {
            source,
            sourceUrl,
            rate: 0,
            currencyPair: 'USD/VES',
            effectiveDate: effDate,
            publishedAt: null,
            fetchedAt: now,
            verificationStatus: 'INDISPONIBLE',
            payloadHash: hash,
            metadata: 'Fuente BCV no accesible temporalmente',
          };
          const ref = await adminDb.collection('bcv_rates').add(failRecord);
          res.status(503).json({
            id: ref.id,
            ...failRecord,
            error: 'No se pudo verificar la tasa oficial en bcv.org.ve. No se inventó ninguna tasa.',
          });
          return;
        }
      }

      const payloadHash = crypto.createHash('sha256').update(rawEvidence).digest('hex');
      let discrepancyPercent = null;
      if (Number.isFinite(Number(secondarySourceRate)) && Number(secondarySourceRate) > 0) {
        discrepancyPercent = Math.round(Math.abs((rate - Number(secondarySourceRate)) / rate) * 10000) / 100;
        if (discrepancyPercent >= 2) verificationStatus = 'DISCREPANCIA';
      }

      const record = {
        source,
        sourceUrl,
        rate,
        currencyPair: 'USD/VES',
        effectiveDate: effDate,
        publishedAt: now,
        fetchedAt: now,
        verificationStatus,
        payloadHash,
        secondarySourceRate: Number.isFinite(Number(secondarySourceRate)) ? Number(secondarySourceRate) : null,
        discrepancyPercent,
        metadata: 'Verificado por administración Alba Fitness',
      };
      const docRef = await adminDb.collection('bcv_rates').add(record);
      res.json({ id: docRef.id, ...record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error guardando tasa BCV.' });
    }
  });

  // 3. Authoritative credit origination (owner/staff only, approved KYC, authoritative tariff, atomic exposure counter)
  router.post('/contracts', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Solo personal autorizado puede aprobar y originar contratos Alba Credit.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const {
        customerId,
        serviceModality,
        servicePeriodKey,
        installmentCount,
        cuotas,
        dueDates: rawDueDates,
        acceptedByCustomerAt,
        idempotencyKey,
      } = req.body || {};

      const AUTHORIZED_TARIFFS_CENTS = {
        sesion: 150,
        semana: 500,
        mensualidad: 1800,
      };
      const targetCustomerId = String(customerId || '').trim();
      if (!targetCustomerId || !servicePeriodKey || !idempotencyKey) {
        res.status(400).json({ error: 'Datos incompletos para originar crédito.' });
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(AUTHORIZED_TARIFFS_CENTS, serviceModality)) {
        res.status(400).json({ error: 'Modalidad de servicio no autorizada (use sesion, semana o mensualidad).' });
        return;
      }

      const [rules, closedConfig] = await Promise.all([
        getActiveRuleVersion(adminDb),
        getGymClosedConfig(adminDb),
      ]);
      if (!rules.albaCreditEnabled) {
        res.status(403).json({ error: 'Alba Credit está deshabilitado por feature flag.' });
        return;
      }

      const count = Number(installmentCount ?? cuotas);
      const principalCents = AUTHORIZED_TARIFFS_CENTS[serviceModality];
      const fechaInicio = caracasTodayIso();
      const [fy, fm, fd] = fechaInicio.split('-').map(Number);
      const fechaSolicitudDate = new Date(Date.UTC(fy, fm - 1, fd, 12, 0, 0));
      const previewSurcharge = computeInstallmentSurchargeBps(count, rules);
      const smartPlan = calcularCalendarioPagosServer({
        fechaSolicitud: fechaSolicitudDate,
        cuotas: count === 1 ? 1 : count === 2 ? 2 : 3,
        montoPrincipal: principalCents / 100,
        recargoPorcentaje: previewSurcharge.feeBps / 10000,
      });
      const intervalDays = Number(rules.installmentIntervalDays || 15);
      const dueDates =
        Array.isArray(rawDueDates) && rawDueDates.length > 0
          ? rawDueDates
          : smartPlan.fechasPagoIso;

      if (!Number.isInteger(count) || count < 1 || count > 3 || dueDates.length !== count) {
        res.status(400).json({ error: 'Máximo 3 cuotas con fechas explícitas YYYY-MM-DD.' });
        return;
      }

      const contractId = `CR_${crypto.createHash('sha256').update(`${targetCustomerId}:${idempotencyKey}`).digest('hex').slice(0, 16)}`;
      const now = new Date().toISOString();

      const result = await adminDb.runTransaction(async (tx) => {
        const contractRef = adminDb.collection('credit_contracts').doc(contractId);
        const existingIdem = await tx.get(contractRef);
        if (existingIdem.exists) {
          return { contract: existingIdem.data(), idempotentReplay: true };
        }

        const profileRef = adminDb.collection('credit_profiles').doc(targetCustomerId);
        const userRef = adminDb.collection('users').doc(targetCustomerId);
        const exposureRef = adminDb.collection('gym_exposure').doc('summary');
        const [userSnap, profileSnap, activeInstSnap, contractsSnap, exposureSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(profileRef),
          tx.get(adminDb.collection('credit_installments').where('customerId', '==', targetCustomerId)),
          tx.get(adminDb.collection('credit_contracts').where('customerId', '==', targetCustomerId)),
          tx.get(exposureRef),
        ]);

        if (!userSnap.exists || userSnap.data()?.verificationStatus !== 'aprobado') {
          throw new Error('El cliente debe tener su verificación de identidad (KYC) aprobada antes de originar crédito.');
        }

        const u = userSnap.data();
        let profile;
        if (profileSnap.exists) {
          profile = profileSnap.data();
        } else {
          const baseLimit = rules.tiers.bronce.creditLimitCents;
          profile = {
            customerId: targetCustomerId,
            customerName: u.fullName || 'Cliente Alba Fitness',
            customerEmail: u.email || '',
            tierId: 'bronce',
            points: 0,
            creditLimitCents: baseLimit,
            usedCreditCents: 0,
            availableCreditCents: baseLimit,
            status: 'activo',
            punctualPayments: 0,
            latePayments: 0,
            completedCredits: 0,
            lastReviewedAt: now,
          };
        }

        if (profile.status === 'bloqueado' || profile.status === 'suspendido') {
          throw new Error(`Cuenta en estado ${profile.status}.`);
        }

        const activeInstallments = activeInstSnap.docs.map((d) => d.data());
        if (activeInstallments.some((i) => i.status === 'vencida' && i.remainingUsdCents > 0)) {
          throw new Error('No se aprueba un nuevo crédito con cuotas vencidas pendientes.');
        }

        if (contractsSnap.docs.some((d) => d.data().servicePeriodKey === servicePeriodKey && d.data().status !== 'cancelado')) {
          throw new Error(`El período ${servicePeriodKey} ya fue financiado.`);
        }

        const surchargeInfo = computeInstallmentSurchargeBps(count, rules);
        const feeBps =
          rules.environmentMode === 'produccion' && !rules.financingFeesLegalApproved
            ? 0
            : surchargeInfo.feeBps;

        // Rule 1B-A: Optional Gift Bonus discount (max 50% of purchase, never cash received)
        const curBonus =
          typeof profile.bonusBalanceCents === 'number'
            ? profile.bonusBalanceCents
            : profile.creditLimitCents ?? rules.tiers[profile.tierId]?.creditLimitCents ?? 600;
        const maxBonusPct = rules.bonusMaxCoveragePercent ?? 50;
        const maxByPurchase = Math.floor((principalCents * maxBonusPct) / 100);
        const requestedBonus = Math.max(0, Math.round(Number(req.body?.bonusAppliedCents || 0)));
        const bonusAppliedCents = Math.min(requestedBonus, curBonus, maxByPurchase);

        // Rule 1B-B: Simple surcharge calculated on (price - bonusUsed), never compound
        const netPrincipalCents = Math.max(1, principalCents - bonusAppliedCents);
        const feeCents = computeFeeCents(netPrincipalCents, feeBps);
        const totalFinancedCents = netPrincipalCents + feeCents;

        const gymExposure = exposureSnap.exists ? Number(exposureSnap.data().totalUsedCreditCents || 0) : 0;
        const globalExposureAlert = gymExposure + totalFinancedCents > rules.globalExposureLimitCents;
        tx.set(exposureRef, {
          totalUsedCreditCents: gymExposure + totalFinancedCents,
          updatedAt: now,
        });

        const monthCounts = {};
        for (const inst of activeInstallments) {
          if (inst.status !== 'pagada' && inst.remainingUsdCents > 0) {
            monthCounts[inst.dueMonth] = (monthCounts[inst.dueMonth] || 0) + 1;
          }
        }
        const amounts = splitInstallmentsExact(totalFinancedCents, count);
        const planned = amounts.map((amt, idx) => {
          const dueDate = String(dueDates[idx] || '');
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error(`Fecha inválida: ${dueDate}`);
          if (idx > 0 && dueDate <= String(dueDates[idx - 1])) {
            throw new Error('Las fechas de cuotas deben ser días distintos en orden ascendente.');
          }
          const dueMonth = dueDate.slice(0, 7);
          monthCounts[dueMonth] = (monthCounts[dueMonth] || 0) + 1;
          if (monthCounts[dueMonth] > Math.min(3, rules.maxInstallmentsPerCalendarMonth)) {
            throw new Error(`Límite mensual excedido: ya existen 3 cuotas venciendo en ${dueMonth}.`);
          }
          return { installmentNumber: idx + 1, dueDate, dueMonth, amountUsdCents: amt };
        });

        const fechasVencimiento = planned.map((p) => p.dueDate);
        const fechasPagoIsoTimestamps = fechasVencimiento.map((iso) => `${iso}T12:00:00.000Z`);
        const fechaVencimiento = fechasVencimiento[fechasVencimiento.length - 1] || addDaysIso(fechaInicio, count * intervalDays);
        const recargoPorcentaje = Math.round((feeBps / 100) * 100) / 100;

        const contract = {
          id: contractId,
          customerId: targetCustomerId,
          customerName: profile.customerName,
          serviceModality,
          servicePeriodKey,
          cashPriceCents: principalCents,
          bonusAppliedCents,
          principal: Number((netPrincipalCents / 100).toFixed(2)),
          cuotas: count,
          recargo_porcentaje: recargoPorcentaje,
          monto_total: Number((totalFinancedCents / 100).toFixed(2)),
          monto_cuota: Number(((amounts[0] || 0) / 100).toFixed(2)),
          fecha_inicio: fechaInicio,
          fecha_vencimiento: fechaVencimiento,
          fechas_vencimiento: fechasVencimiento,
          fechas_pago: fechasPagoIsoTimestamps,
          perfil_solicitud: smartPlan.perfilSolicitud,
          advertencias: smartPlan.advertencias,
          ajustes_dia_habil: smartPlan.ajustesDiaHabil,
          bcvMonthlyInflationApplied: surchargeInfo.monthlyInflationRate,
          tierId: profile.tierId,
          ruleVersionId: rules.versionId,
          financingFeeBpsApplied: feeBps,
          financingFeeCents: feeCents,
          totalFinancedCents,
          paidUsdCents: 0,
          remainingUsdCents: totalFinancedCents,
          installmentCount: count,
          bcvPolicySnapshot: rules.bcvPolicyDescription,
          contractVersion: `alba-credit-${rules.versionId}`,
          acceptedByCustomerAt: acceptedByCustomerAt || now,
          status: 'activo',
          globalExposureAlert,
          createdBy: req.albaAuth.uid,
          createdAt: now,
        };

        tx.set(contractRef, contract);
        tx.set(adminDb.collection('audit_logs').doc(`AUD_RECARGO_${contractId}`), {
          action: 'CREDIT_SURCHARGE_CALCULATION',
          contractId,
          customerId: targetCustomerId,
          principalCents: netPrincipalCents,
          cuotas: count,
          recargoPorcentaje,
          feeBps,
          feeCents,
          totalFinancedCents,
          bcvMonthlyInflationRate: surchargeInfo.monthlyInflationRate,
          fechaInicio,
          fechaVencimiento,
          fechas_vencimiento: fechasVencimiento,
          fechas_pago: fechasPagoIsoTimestamps,
          perfil_solicitud: smartPlan.perfilSolicitud,
          advertencias: smartPlan.advertencias,
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email || '',
          createdAt: now,
        });
        console.log(
          `[AlbaCredit][Recargo] contract=${contractId} perfil=${smartPlan.perfilSolicitud} principal=${netPrincipalCents}c cuotas=${count} recargo=${recargoPorcentaje}% inflacionBCV=${(surchargeInfo.monthlyInflationRate * 100).toFixed(1)}% total=${totalFinancedCents}c fechas=[${fechasVencimiento.join(',')}]`
        );
        if (bonusAppliedCents > 0) {
          tx.set(adminDb.collection('finance_double_ledger').doc(`LED_BONO_${contractId}`), {
            id: `LED_BONO_${contractId}`,
            eventId: `EVT_ORIG_${contractId}`,
            eventType: 'CREDIT_ORIGINATION',
            customerId: targetCustomerId,
            contractId,
            installmentId: null,
            paymentReportId: null,
            debitAccount: 'DESCUENTO_PROMOCIONAL_BONO',
            creditAccount: 'SERVICIO_VENDIDO_CONTADO',
            amountUsdCents: bonusAppliedCents,
            description: `Descuento promocional Bono de regalo aplicado en contrato ${contractId}`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
        }
        if (bonusAppliedCents > 0) {
          const curYm = caracasTodayIso().slice(0, 7);
          const budgetRef = adminDb.collection('bonus_monthly_budgets').doc(curYm);
          const budgetSnap = await tx.get(budgetRef);
          const prevB = budgetSnap.exists
            ? budgetSnap.data()
            : {
                month: curYm,
                budgetCents: rules.initialMonthlyBonusBudgetCents ?? 3600,
                reservedCents: 0,
                usedCents: 0,
              };
          tx.set(budgetRef, {
            ...prevB,
            month: curYm,
            reservedCents: Math.max(0, Number(prevB.reservedCents || 0) - bonusAppliedCents),
            usedCents: Number(prevB.usedCents || 0) + bonusAppliedCents,
            updatedAt: now,
          });
          tx.set(adminDb.collection('bonus_events').doc(), {
            customerId: targetCustomerId,
            type: 'USE',
            amountCents: bonusAppliedCents,
            contractId,
            description: `Uso de bono en contrato ${contractId}`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
        }
        const nextBonusBal = Math.max(0, curBonus - bonusAppliedCents);
        const nextReserved = Math.max(0, Number(profile.bonusReservedCents || 0) - bonusAppliedCents);
        profile.bonusBalanceCents = nextBonusBal;
        profile.bonusReservedCents = nextReserved;
        if (nextBonusBal === 0 && !profile.bonusDepletedAt) {
          profile.bonusDepletedAt = now;
          profile.paidSinceDepletedCents = 0;
        }
        const createdInstallments = [];
        for (const p of planned) {
          const instId = `${contractId}_I${p.installmentNumber}`;
          const instDoc = {
            id: instId,
            contractId,
            customerId: targetCustomerId,
            installmentNumber: p.installmentNumber,
            totalInstallments: count,
            dueDate: p.dueDate,
            dueMonth: p.dueMonth,
            amountUsdCents: p.amountUsdCents,
            paidUsdCents: 0,
            remainingUsdCents: p.amountUsdCents,
            status: p.installmentNumber === 1 ? 'pendiente' : 'proxima',
            paidAt: null,
            confirmedRateBcv: null,
            confirmedRateDate: null,
            confirmedAmountVesCents: null,
          };
          tx.set(adminDb.collection('credit_installments').doc(instId), instDoc);
          createdInstallments.push(instDoc);
        }

        const nextUsed = profile.usedCreditCents + totalFinancedCents;
        const { membership: contractMembership } = applyMembershipActivation({
          existing: profile.membership || null,
          sourceId: contractId,
          sourceType: 'contrato_caja',
          plan: serviceModality,
          serverTodayCaracas: fechaInicio,
          config: closedConfig,
          nowIso: now,
        });
        const updatedProfile = {
          ...profile,
          usedCreditCents: nextUsed,
          availableCreditCents: Math.max(0, nextBonusBal - nextReserved),
          gymAccessStatus: 'al_dia',
          membership: contractMembership,
          lastReviewedAt: now,
        };
        tx.set(profileRef, updatedProfile);

        tx.set(adminDb.collection('finance_double_ledger').doc(`LED_ORIG_P_${contractId}`), {
          id: `LED_ORIG_P_${contractId}`,
          eventId: `EVT_ORIG_${contractId}`,
          eventType: 'CREDIT_ORIGINATION',
          customerId: targetCustomerId,
          contractId,
          installmentId: null,
          paymentReportId: null,
          debitAccount: 'CUENTA_POR_COBRAR',
          creditAccount: 'SERVICIO_VENDIDO_CONTADO',
          amountUsdCents: principalCents,
          amountVesCents: null,
          bcvRateSnapshot: null,
          description: `Originación Alba Credit (${serviceModality}) · Principal`,
          actorUid: req.albaAuth.uid,
          createdAt: now,
        });

        if (feeCents > 0) {
          tx.set(adminDb.collection('finance_double_ledger').doc(`LED_ORIG_F_${contractId}`), {
            id: `LED_ORIG_F_${contractId}`,
            eventId: `EVT_ORIG_${contractId}`,
            eventType: 'CREDIT_ORIGINATION',
            customerId: targetCustomerId,
            contractId,
            installmentId: null,
            paymentReportId: null,
            debitAccount: 'CUENTA_POR_COBRAR',
            creditAccount: 'CARGO_FINANCIAMIENTO',
            amountUsdCents: feeCents,
            amountVesCents: null,
            bcvRateSnapshot: null,
            description: `Cargo financiamiento ${feeBps / 100}% (${rules.versionId})`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
        }

        return { contract, installments: createdInstallments, profile: updatedProfile };
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No se pudo aprobar el crédito.' });
    }
  });

  // 4. Client payment report with atomic deterministic reference lock & balanced order ledger
  router.post('/payments/report', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const {
        installmentId,
        bankAccountId,
        originBank,
        referenceNumber,
        reportedAmountVesCents,
        paymentDate,
        receiptImageDataUrl,
        idempotencyKey,
      } = req.body || {};

      if (!installmentId || !bankAccountId || !idempotencyKey) {
        res.status(400).json({ error: 'Faltan datos obligatorios del reporte de pago.' });
        return;
      }

      const [bankSnap, latestBcv] = await Promise.all([
        adminDb.collection('bank_accounts').where('active', '==', true).get(),
        getLatestOfficialBcvRate(adminDb),
      ]);

      if (bankSnap.empty) {
        res.status(400).json({ error: 'Los datos bancarios receptores aún no han sido configurados por el administrador.' });
        return;
      }
      const bankDoc = bankSnap.docs.find((d) => d.id === bankAccountId);
      if (!bankDoc) {
        res.status(400).json({ error: 'Cuenta bancaria receptora inválida o inactiva.' });
        return;
      }
      const bankAccountData = bankDoc.data() || {};
      const resolvedOriginBank =
        bankAccountData.accountType === 'binance'
          ? String(originBank || 'Binance Pay').trim() || 'Binance Pay'
          : String(originBank || '').trim();
      const normalizedPaymentDate = String(paymentDate || caracasTodayIso()).trim();

      const payloadErr = validatePaymentReportInput({
        bankAccount: bankAccountData,
        originBank: resolvedOriginBank,
        referenceNumber,
        reportedAmountVesCents,
        paymentDate: normalizedPaymentDate,
      });
      if (payloadErr) {
        res.status(400).json({ error: payloadErr });
        return;
      }

      if (!latestBcv || latestBcv.verificationStatus === 'INDISPONIBLE' || !latestBcv.rate) {
        res.status(503).json({ error: 'No hay una tasa oficial BCV vigente disponible. Intenta de nuevo o avisa al gimnasio.' });
        return;
      }

      const fp = refFingerprint(resolvedOriginBank, referenceNumber);
      const reportId = `PAY_${crypto.createHash('sha256').update(`${req.albaAuth.uid}:${idempotencyKey}`).digest('hex').slice(0, 16)}`;
      const now = new Date().toISOString();

      const report = await adminDb.runTransaction(async (tx) => {
        const reportRef = adminDb.collection('payment_reports').doc(reportId);
        const lockRef = adminDb.collection('payment_reference_locks').doc(fp);
        const instRef = adminDb.collection('credit_installments').doc(installmentId);

        const [existingIdem, lockSnap, instSnap] = await Promise.all([
          tx.get(reportRef),
          tx.get(lockRef),
          tx.get(instRef),
        ]);

        if (existingIdem.exists) return existingIdem.data();
        if (!instSnap.exists) throw new Error('Cuota no encontrada.');
        const inst = instSnap.data();

        if (inst.customerId !== req.albaAuth.uid && req.albaAuth.role === 'client') {
          throw new Error('No puedes reportar pagos para otro cliente.');
        }
        if (inst.status === 'pagada' || inst.remainingUsdCents <= 0) {
          throw new Error('Esta cuota ya está pagada.');
        }

        // Atomic deterministic lock prevents concurrent duplicate references even across different idempotencyKeys
        if (lockSnap.exists && lockSnap.data().status !== 'REJECTED') {
          throw new Error(`La referencia ${referenceNumber} del banco ${resolvedOriginBank} ya fue reportada o confirmada.`);
        }

        const expectedVesCents = convertUsdCentsToVesCents(inst.remainingUsdCents, latestBcv.rate);
        const docData = {
          id: reportId,
          customerId: inst.customerId,
          customerName: req.albaAuth.email,
          contractId: inst.contractId,
          installmentId,
          bankAccountId,
          originBank: resolvedOriginBank,
          referenceNumber: String(referenceNumber).trim(),
          referenceFingerprint: fp,
          reportedAmountVesCents: Number(reportedAmountVesCents),
          expectedAmountVesCents: expectedVesCents,
          expectedAmountUsdCents: inst.remainingUsdCents,
          appliedBcvRate: latestBcv.rate,
          appliedBcvEffectiveDate: latestBcv.effectiveDate,
          paymentDate: paymentDate || todayIsoDate(),
          receiptImageDataUrl: String(receiptImageDataUrl || '').slice(0, 350000),
          status: 'PENDING',
          rejectionReason: null,
          reviewedBy: null,
          reviewedAt: null,
          confirmedUsdCents: null,
          ...evaluateServerPaymentDateFlag(normalizedPaymentDate, caracasTodayIso()),
          idempotencyKey,
          createdAt: now,
        };

        tx.set(lockRef, {
          fingerprint: fp,
          reportId,
          status: 'PENDING',
          updatedAt: now,
        });
        tx.set(reportRef, docData);
        tx.update(instRef, { status: 'en_revision' });

        // Balanced order/suspense entry (does NOT touch CUENTA_POR_COBRAR or EFECTIVO)
        tx.set(adminDb.collection('finance_double_ledger').doc(`LED_REP_${reportId}`), {
          id: `LED_REP_${reportId}`,
          eventId: `EVT_REP_${reportId}`,
          eventType: 'PAYMENT_REPORTED',
          customerId: inst.customerId,
          contractId: inst.contractId,
          installmentId,
          paymentReportId: reportId,
          debitAccount: 'PAGO_REPORTADO_PENDIENTE',
          creditAccount: 'CONTRA_PAGO_REPORTADO',
          amountUsdCents: inst.remainingUsdCents,
          amountVesCents: Number(reportedAmountVesCents),
          bcvRateSnapshot: latestBcv.rate,
          description: `Reporte pendiente ref. ${referenceNumber} — cuenta de orden (NO efectivo)`,
          actorUid: req.albaAuth.uid,
          createdAt: now,
        });

        return docData;
      });

      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error al reportar pago.' });
    }
  });

  // 4b. Owner approval for pending third-party BCV rates
  router.post('/bcv/:rateId/approve', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede aprobar una tasa BCV de terceros.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { rateId } = req.params;
      const ref = adminDb.collection('bcv_rates').doc(rateId);
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Registro de tasa BCV no encontrado.' });
        return;
      }
      const now = new Date().toISOString();
      await ref.update({
        verificationStatus: 'VERIFICADO',
        requiresOwnerApproval: false,
        approvedBy: req.albaAuth.uid,
        approvedAt: now,
      });
      res.json({ id: rateId, ...snap.data(), verificationStatus: 'VERIFICADO', requiresOwnerApproval: false, approvedAt: now });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No se pudo aprobar la tasa BCV.' });
    }
  });

  // 4c. Client/Staff Pago de Contado report (NO debt created, server calculates price & total, blocks dup ref & paid/financed/in-review period)
  router.post('/payments/report-cash', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const {
        serviceModality,
        servicePeriodKey,
        bankAccountId,
        originBank,
        referenceNumber,
        reportedAmountVesCents,
        bonusAppliedCents: rawBonusReq,
        paymentDate,
        receiptImageDataUrl,
        idempotencyKey,
        offerId: rawOfferId,
      } = req.body || {};

      const cleanOfferId = rawOfferId ? String(rawOfferId).trim() : null;
      if (cleanOfferId && Number(rawBonusReq || 0) > 0) {
        res.status(400).json({ error: 'Las ofertas especiales no se pueden combinar con bono de regalo.' });
        return;
      }

      const AUTHORIZED_TARIFFS_CENTS = {
        sesion: 150,
        semana: 500,
        mensualidad: 1800,
      };
      if (!Object.prototype.hasOwnProperty.call(AUTHORIZED_TARIFFS_CENTS, serviceModality)) {
        res.status(400).json({ error: 'Servicio inválido (use sesion, semana o mensualidad).' });
        return;
      }
      if (!bankAccountId || !idempotencyKey) {
        res.status(400).json({ error: 'Faltan datos obligatorios del pago de contado.' });
        return;
      }
      const periodKey =
        serviceModality === 'sesion'
          ? String(servicePeriodKey || `SES-${caracasTodayIso()}`).trim()
          : String(servicePeriodKey || '').trim();
      if (serviceModality !== 'sesion' && periodKey.length < 4) {
        res.status(400).json({ error: 'Debes indicar el período para Mensualidad o Semana.' });
        return;
      }

      const [bankSnap, latestBcv, rules] = await Promise.all([
        adminDb.collection('bank_accounts').where('active', '==', true).get(),
        getLatestOfficialBcvRate(adminDb),
        getActiveRuleVersion(adminDb),
      ]);
      const bankDoc = bankSnap.docs.find((d) => d.id === bankAccountId);
      if (!bankDoc) {
        res.status(400).json({ error: 'Método de pago receptor inválido o inactivo.' });
        return;
      }
      const bankAccountData = bankDoc.data() || {};
      const resolvedOriginBank =
        bankAccountData.accountType === 'binance'
          ? String(originBank || 'Binance Pay').trim() || 'Binance Pay'
          : String(originBank || '').trim();
      const normalizedPaymentDate = String(paymentDate || caracasTodayIso()).trim();

      const payloadErr = validatePaymentReportInput({
        bankAccount: bankAccountData,
        originBank: resolvedOriginBank,
        referenceNumber,
        reportedAmountVesCents,
        paymentDate: normalizedPaymentDate,
      });
      if (payloadErr) {
        res.status(400).json({ error: payloadErr });
        return;
      }
      if (!latestBcv || latestBcv.verificationStatus === 'INDISPONIBLE' || !latestBcv.rate) {
        res.status(503).json({ error: 'No hay una tasa oficial BCV vigente disponible. Intenta de nuevo o avisa al gimnasio.' });
        return;
      }

      const customerId = req.albaAuth.uid;
      const fp = refFingerprint(resolvedOriginBank, referenceNumber);
      const reportId = `CASH_${crypto.createHash('sha256').update(`${customerId}:${idempotencyKey}`).digest('hex').slice(0, 16)}`;
      const now = new Date().toISOString();
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const periodLockId = `${customerId}_${periodKey.replace(/[^A-Za-z0-9_-]/g, '_')}`;

      const report = await adminDb.runTransaction(async (tx) => {
        const reportRef = adminDb.collection('payment_reports').doc(reportId);
        const lockRef = adminDb.collection('payment_reference_locks').doc(fp);
        const periodLockRef = adminDb.collection('cash_period_locks').doc(periodLockId);
        const profileRef = adminDb.collection('credit_profiles').doc(customerId);
        const userRef = adminDb.collection('users').doc(customerId);
        const curYm = serverTodayCaracas.slice(0, 7);
        const budgetRef = adminDb.collection('bonus_monthly_budgets').doc(curYm);
        const offerRef = cleanOfferId ? adminDb.collection('special_offers').doc(cleanOfferId) : null;
        const usageRef = cleanOfferId ? adminDb.collection('offer_usages').doc(`${cleanOfferId}_${customerId}`) : null;

        const [
          existingIdem,
          lockSnap,
          periodLockSnap,
          contractsSnap,
          profileSnap,
          userSnap,
          budgetSnap,
          offerSnap,
          usageSnap,
        ] = await Promise.all([
          tx.get(reportRef),
          tx.get(lockRef),
          tx.get(periodLockRef),
          tx.get(adminDb.collection('credit_contracts').where('customerId', '==', customerId)),
          tx.get(profileRef),
          tx.get(userRef),
          tx.get(budgetRef),
          offerRef ? tx.get(offerRef) : Promise.resolve(null),
          usageRef ? tx.get(usageRef) : Promise.resolve(null),
        ]);

        if (existingIdem.exists) return existingIdem.data();

        if (lockSnap.exists && lockSnap.data().status !== 'REJECTED') {
          throw new Error(`La referencia ${referenceNumber} (${resolvedOriginBank}) ya fue reportada o aprobada.`);
        }

        const user = userSnap.exists ? userSnap.data() : {};
        const profile = profileSnap.exists ? profileSnap.data() : null;

        let effectiveModality = serviceModality;
        let cashPriceUsdCents = AUTHORIZED_TARIFFS_CENTS[serviceModality];
        let appliedOffer = null;
        let usageDoc = null;

        if (cleanOfferId) {
          if (!offerSnap?.exists) throw new Error('La oferta seleccionada no existe.');
          appliedOffer = { id: cleanOfferId, ...offerSnap.data() };
          usageDoc = usageSnap?.exists ? usageSnap.data() : { offerId: cleanOfferId, customerId, usedCount: 0, reservedCount: 0 };
          validateSpecialOfferForCustomer({
            offer: appliedOffer,
            usageDoc,
            customerId,
            tierId: profile?.tierId || 'bronce',
            serverTodayCaracas,
          });
          effectiveModality = appliedOffer.serviceModality || serviceModality;
          cashPriceUsdCents = Math.max(1, Math.round(Number(appliedOffer.specialPriceUsdCents || 0)));
        }

        if (effectiveModality !== 'sesion') {
          if (periodLockSnap.exists && periodLockSnap.data().status !== 'REJECTED') {
            const st = periodLockSnap.data().status === 'PAID' ? 'ya fue pagado' : 'ya tiene un pago en revisión';
            throw new Error(`El período ${periodKey} ${st}.`);
          }
          if (contractsSnap.docs.some((d) => d.data().servicePeriodKey === periodKey && d.data().status !== 'cancelado')) {
            throw new Error(`El período ${periodKey} ya está financiado en un crédito activo.`);
          }
        }

        const curBonus = profile ? Number(profile.bonusBalanceCents ?? profile.creditLimitCents ?? 0) : 0;
        const curReserved = profile ? Number(profile.bonusReservedCents || 0) : 0;
        const availBonus = Math.max(0, curBonus - curReserved);
        const maxBy50 = Math.floor((cashPriceUsdCents * (rules.bonusMaxCoveragePercent ?? 50)) / 100);
        const prevB = budgetSnap.exists
          ? budgetSnap.data()
          : { month: curYm, budgetCents: rules.initialMonthlyBonusBudgetCents ?? 3600, reservedCents: 0, usedCents: 0 };
        const budgetRem = Math.max(0, Number(prevB.budgetCents || 0) - Number(prevB.usedCents || 0) - Number(prevB.reservedCents || 0));
        const bonusAppliedCents = appliedOffer
          ? 0
          : Math.min(Math.max(0, Math.round(Number(rawBonusReq || 0))), availBonus, maxBy50, budgetRem);

        const netPayableUsdCents = Math.max(1, cashPriceUsdCents - bonusAppliedCents);
        const expectedVesCents = convertUsdCentsToVesCents(netPayableUsdCents, latestBcv.rate);

        const docData = {
          id: reportId,
          paymentKind: 'contado',
          customerId,
          customerName: user.fullName || req.albaAuth.email || 'Cliente',
          contractId: 'CONTADO',
          installmentId: 'CONTADO',
          serviceModality: effectiveModality,
          servicePeriodKey: periodKey,
          cashPriceUsdCents,
          bonusAppliedCents,
          ...(appliedOffer
            ? {
                offerId: appliedOffer.id,
                offerName: appliedOffer.name,
                offerDurationDays: Math.max(1, Math.trunc(Number(appliedOffer.durationDays || 30))),
                regularPriceUsdCents: AUTHORIZED_TARIFFS_CENTS[effectiveModality] || cashPriceUsdCents,
              }
            : {}),
          bankAccountId,
          originBank: resolvedOriginBank,
          referenceNumber: String(referenceNumber).trim(),
          referenceFingerprint: fp,
          reportedAmountVesCents: Number(reportedAmountVesCents),
          expectedAmountVesCents: expectedVesCents,
          expectedAmountUsdCents: netPayableUsdCents,
          appliedBcvRate: latestBcv.rate,
          appliedBcvEffectiveDate: latestBcv.effectiveDate,
          paymentDate: normalizedPaymentDate,
          receiptImageDataUrl: String(receiptImageDataUrl || '').slice(0, 350000),
          ...evaluateServerPaymentDateFlag(normalizedPaymentDate, serverTodayCaracas),
          status: 'PENDING',
          idempotencyKey: String(idempotencyKey),
          createdAt: now,
        };

        tx.set(reportRef, docData);
        tx.set(lockRef, { fingerprint: fp, reportId, status: 'PENDING', createdAt: now });
        if (appliedOffer && usageRef && usageDoc) {
          tx.set(usageRef, {
            offerId: appliedOffer.id,
            customerId,
            usedCount: Number(usageDoc.usedCount || 0),
            reservedCount: Number(usageDoc.reservedCount || 0) + 1,
            updatedAt: now,
          });
        }
        if (serviceModality !== 'sesion') {
          tx.set(periodLockRef, {
            customerId,
            serviceModality,
            servicePeriodKey: periodKey,
            reportId,
            status: 'IN_REVIEW',
            updatedAt: now,
          });
        }
        if (bonusAppliedCents > 0 && profile) {
          tx.update(profileRef, { bonusReservedCents: curReserved + bonusAppliedCents, lastReviewedAt: now });
          tx.set(budgetRef, {
            ...prevB,
            month: curYm,
            reservedCents: Number(prevB.reservedCents || 0) + bonusAppliedCents,
            updatedAt: now,
          });
        }

        const catLabel =
          serviceModality === 'mensualidad'
            ? 'Mensualidades'
            : serviceModality === 'semana'
              ? 'Pagos semanales'
              : 'Sesiones individuales';
        tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REP_${reportId}`), {
          id: `MOV_REP_${reportId}`,
          kind: 'ingreso',
          origin: 'contado_app',
          category: catLabel,
          serviceModality,
          customerId,
          customerName: docData.customerName,
          contractId: 'CONTADO',
          paymentReportId: reportId,
          method: resolvedOriginBank,
          amount: Number((netPayableUsdCents / 100).toFixed(2)),
          amountUsdCents: netPayableUsdCents,
          amountVesCents: Number(reportedAmountVesCents),
          bcvRate: latestBcv.rate,
          capitalUsdCents: netPayableUsdCents,
          surchargeUsdCents: 0,
          lateFeeUsdCents: 0,
          bonusDiscountUsdCents: bonusAppliedCents,
          status: 'por_confirmar',
          date: normalizedPaymentDate,
          description: `Pago de contado ${serviceModality} (${periodKey}) · ${docData.customerName} · Ref. ${String(referenceNumber).trim()}`,
          createdBy: req.albaAuth.uid,
          createdAt: now,
        });

        return docData;
      });

      res.status(201).json(report);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo registrar el pago de contado.';
      const status = /ya fue|ya tiene|ya está/i.test(msg) ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // 5. Admin/Staff payment confirmation (atomic, idempotent, tier progression, balanced double-entry)
  router.post('/payments/:reportId/confirm', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Un cliente nunca puede confirmar pagos.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { reportId } = req.params;
      const { confirmedUsdCents } = req.body || {};
      const [rules, closedConfig] = await Promise.all([
        getActiveRuleVersion(adminDb),
        getGymClosedConfig(adminDb),
      ]);
      const now = new Date().toISOString();

      const out = await adminDb.runTransaction(async (tx) => {
        const reportRef = adminDb.collection('payment_reports').doc(reportId);
        const reportSnap = await tx.get(reportRef);
        if (!reportSnap.exists) throw new Error('Reporte de pago no encontrado.');
        const report = reportSnap.data();

        if (report.status === 'CONFIRMED' || report.status === 'PARTIAL') {
          throw new Error('Este pago ya fue confirmado anteriormente (protección concurrencia).');
        }
        if (report.status === 'REJECTED') {
          throw new Error('No se puede confirmar un pago rechazado.');
        }

        // Branch for Inicial Obligatoria: enters Finanzas as cobro, gives 0.5 pt/$1 real, consumes reserved bonus,
        // and ONLY NOW activates the credit contract, installments (for financed amount only), and gym access!
        if (report.paymentKind === 'inicial') {
          const reqId = String(report.creditRequestId || '');
          if (!reqId) throw new Error('Reporte de inicial sin solicitud de crédito asociada.');
          const reqRef = adminDb.collection('credit_requests').doc(reqId);
          const profileRef = adminDb.collection('credit_profiles').doc(report.customerId);
          const exposureRef = adminDb.collection('gym_exposure').doc('summary');
          const curYm = caracasTodayIso().slice(0, 7);
          const budgetRef = adminDb.collection('bonus_monthly_budgets').doc(curYm);

          const [reqSnap, profileSnap, exposureSnap, budgetSnap] = await Promise.all([
            tx.get(reqRef),
            tx.get(profileRef),
            tx.get(exposureRef),
            tx.get(budgetRef),
          ]);
          if (!reqSnap.exists) throw new Error('Solicitud de crédito asociada no encontrada.');
          const reqDoc = reqSnap.data();

          const downPaymentCents = Math.round(Number(reqDoc.downPaymentCents || report.expectedAmountUsdCents || 0));
          const financedPrincipalCents = Math.round(Number(reqDoc.financedPrincipalCents || 0));
          const financingFeeCents = Math.round(Number(reqDoc.financingFeeCents || 0));
          const totalFinancedCents = Math.round(Number(reqDoc.totalFinancedCents || financedPrincipalCents + financingFeeCents));
          const installmentCount = Math.max(1, Math.min(3, Number(reqDoc.installmentCount || 1)));
          const dueDates = Array.isArray(reqDoc.dueDates) && reqDoc.dueDates.length === installmentCount
            ? reqDoc.dueDates
            : Array.from({ length: installmentCount }, (_, idx) => {
                const d = new Date();
                d.setUTCDate(d.getUTCDate() + (idx + 1) * 15);
                return d.toISOString().slice(0, 10);
              });
          const bonusReserved = Math.max(0, Math.round(Number(reqDoc.bonusReservedCents || 0)));

          const contractId = `CR_${crypto.createHash('sha256').update(`${reqId}_${now}`).digest('hex').slice(0, 16)}`;
          const baseInstAmount = Math.floor(totalFinancedCents / installmentCount);
          const remainder = totalFinancedCents - baseInstAmount * installmentCount;

          // Create active contract (ONLY for financed amount, never including the down payment)
          const contractDoc = {
            id: contractId,
            customerId: report.customerId,
            customerName: report.customerName || reqDoc.customerName || 'Cliente',
            creditRequestId: reqId,
            downPaymentReportId: reportId,
            downPaymentPercent: Number(reqDoc.downPaymentPercent || 60),
            downPaymentCents,
            serviceModality: reqDoc.serviceModality || 'mensualidad',
            servicePeriodKey: reqDoc.servicePeriodKey || `${reqDoc.serviceModality}_${caracasTodayIso()}`,
            cashPriceCents: Number(reqDoc.cashPriceCents || downPaymentCents + financedPrincipalCents),
            bonusAppliedCents: bonusReserved,
            tierId: reqDoc.tierId || (profileSnap.exists ? profileSnap.data().tierId : 'bronce'),
            ruleVersionId: rules.versionId || 'active',
            financingFeeBpsApplied: Number(reqDoc.financingFeeBps || 0),
            financingFeeCents,
            totalFinancedCents,
            paidUsdCents: 0,
            remainingUsdCents: totalFinancedCents,
            installmentCount,
            fecha_inicio: caracasTodayIso(),
            fecha_vencimiento: dueDates[dueDates.length - 1],
            fechas_vencimiento: dueDates,
            status: totalFinancedCents > 0 ? 'activo' : 'saldado',
            acceptedByCustomerAt: reqDoc.createdAt || now,
            createdBy: req.albaAuth.uid,
            createdAt: now,
          };
          tx.set(adminDb.collection('credit_contracts').doc(contractId), contractDoc);

          const installmentIds = [];
          for (let i = 0; i < installmentCount; i += 1) {
            const amt = baseInstAmount + (i === installmentCount - 1 ? remainder : 0);
            const instId = `${contractId}_I${i + 1}`;
            installmentIds.push(instId);
            tx.set(adminDb.collection('credit_installments').doc(instId), {
              id: instId,
              contractId,
              customerId: report.customerId,
              installmentNumber: i + 1,
              totalInstallments: installmentCount,
              dueDate: dueDates[i],
              dueMonth: String(dueDates[i]).slice(0, 7),
              amountUsdCents: amt,
              paidUsdCents: 0,
              remainingUsdCents: amt,
              status: amt > 0 ? 'pendiente' : 'pagada',
              createdAt: now,
            });
          }

          // Award 0.5 points per $1 real on the down payment (preserves decimals)
          const ptsEarned = Math.round((downPaymentCents / 100) * 0.5 * 100) / 100;
          const profile = profileSnap.exists ? profileSnap.data() : {
            customerId: report.customerId,
            customerName: report.customerName || 'Cliente',
            customerEmail: '',
            tierId: reqDoc.tierId || 'bronce',
            points: 0,
            creditLimitCents: rules.tiers.bronce.creditLimitCents,
            usedCreditCents: 0,
            availableCreditCents: rules.tiers.bronce.creditLimitCents,
            bonusBalanceCents: rules.tiers.bronce.creditLimitCents,
            bonusReservedCents: 0,
            status: 'activo',
            punctualPayments: 0,
            onTimeStreak: 0,
            latePayments: 0,
            completedCredits: 0,
            gymAccessStatus: 'al_dia',
          };

          const prevBonus = typeof profile.bonusBalanceCents === 'number' ? profile.bonusBalanceCents : profile.creditLimitCents ?? 0;
          const nextBonus = Math.max(0, prevBonus - bonusReserved);
          const nextReserved = Math.max(0, Number(profile.bonusReservedCents || 0) - bonusReserved);
          const nextPoints = Math.round((Number(profile.points || 0) + ptsEarned) * 100) / 100;
          const nextUsed = Math.max(0, Number(profile.usedCreditCents || 0) + totalFinancedCents);

          const { membership: nextMembership } = applyMembershipActivation({
            existing: profile.membership || null,
            sourceId: reportId,
            sourceType: 'inicial_credito',
            plan: reqDoc.serviceModality || 'mensualidad',
            serverTodayCaracas: caracasTodayIso(),
            config: closedConfig,
            nowIso: now,
          });

          tx.set(profileRef, {
            ...profile,
            points: nextPoints,
            bonusBalanceCents: nextBonus,
            bonusReservedCents: nextReserved,
            bonusDepletedAt: nextBonus === 0 && !profile.bonusDepletedAt ? now : profile.bonusDepletedAt ?? null,
            usedCreditCents: nextUsed,
            availableCreditCents: Math.max(0, nextBonus - nextReserved),
            gymAccessStatus: 'al_dia',
            membership: nextMembership,
            pointsHistory: [
              ...(Array.isArray(profile.pointsHistory) ? profile.pointsHistory.slice(-19) : []),
              ...(ptsEarned > 0 ? [{ delta: ptsEarned, reason: `Inicial aprobada ($${(downPaymentCents / 100).toFixed(2)} × 0.5 pts/$1)`, createdAt: now }] : []),
            ],
            lastReviewedAt: now,
          });

          if (bonusReserved > 0 && budgetSnap.exists) {
            const b = budgetSnap.data();
            tx.update(budgetRef, {
              reservedCents: Math.max(0, Number(b.reservedCents || 0) - bonusReserved),
              usedCents: Number(b.usedCents || 0) + bonusReserved,
              updatedAt: now,
            });
            tx.set(adminDb.collection('bonus_events').doc(), {
              customerId: report.customerId,
              type: 'USE',
              amountCents: bonusReserved,
              contractId,
              paymentReportId: reportId,
              description: `Bono aplicado al activar crédito ${contractId}`,
              actorUid: req.albaAuth.uid,
              createdAt: now,
            });
          }

          const curExp = exposureSnap.exists ? Number(exposureSnap.data().totalUsedCreditCents || 0) : 0;
          tx.set(exposureRef, {
            totalUsedCreditCents: curExp + totalFinancedCents,
            updatedAt: now,
          });

          tx.update(reportRef, {
            status: 'CONFIRMED',
            contractId,
            confirmedUsdCents: downPaymentCents,
            reviewedBy: req.albaAuth.uid,
            reviewedAt: now,
          });

          tx.update(reqRef, {
            status: 'aprobada',
            contractId,
            activatedAt: now,
          });

          // Unified Finanzas ledger entry: cobro confirmado en caja
          tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REP_${reportId}`), {
            id: `MOV_REP_${reportId}`,
            kind: 'ingreso',
            origin: 'contado_app',
            category: 'Inicial Alba Credit',
            serviceModality: reqDoc.serviceModality || null,
            customerId: report.customerId,
            customerName: report.customerName || 'Cliente',
            contractId,
            paymentReportId: reportId,
            method: report.originBank || 'Banco',
            amount: Number((downPaymentCents / 100).toFixed(2)),
            amountUsdCents: downPaymentCents,
            amountVesCents: Number(report.reportedAmountVesCents || 0),
            bcvRate: Number(report.appliedBcvRate || 0) || null,
            capitalUsdCents: downPaymentCents,
            surchargeUsdCents: 0,
            lateFeeUsdCents: 0,
            bonusDiscountUsdCents: bonusReserved,
            status: 'pagado',
            date: report.paymentDate || caracasTodayIso(),
            description: `Inicial (${reqDoc.downPaymentPercent}%) · ${report.customerName} · Ref. ${report.referenceNumber}`,
            createdBy: req.albaAuth.uid,
            createdAt: now,
          });

          tx.set(adminDb.collection('notifications').doc(), {
            recipientUid: report.customerId,
            title: '¡Inicial aprobada! Crédito y acceso activos',
            body: `Confirmamos tu inicial de $${(downPaymentCents / 100).toFixed(2)} USD (+${ptsEarned} pts). Tu plan de ${installmentCount} cuota(s) y tu acceso al gimnasio ya están activos.`,
            category: 'inicial_aprobada',
            read: false,
            createdAt: now,
          });

          tx.set(adminDb.collection('audit_logs').doc(), {
            actorUid: req.albaAuth.uid,
            actorEmail: req.albaAuth.email,
            action: 'CONFIRM_DOWN_PAYMENT',
            targetId: reportId,
            details: `Inicial $${(downPaymentCents / 100).toFixed(2)} confirmada -> contrato ${contractId} activado ($${(totalFinancedCents / 100).toFixed(2)} en ${installmentCount} cuota(s), +${ptsEarned} pts).`,
            createdAt: now,
          });

          return {
            status: 'CONFIRMED',
            paymentKind: 'inicial',
            confirmedUsdCents: downPaymentCents,
            pointsEarned: ptsEarned,
            contractId,
            installmentIds,
            customerId: report.customerId,
          };
        }

        // Branch for Pago de Contado: NO debt reduction; registers income, marks period paid, consumes bonus, awards 0.5 pt/$1 real
        if (report.paymentKind === 'contado') {
          const profileRef = adminDb.collection('credit_profiles').doc(report.customerId);
          const userRef = adminDb.collection('users').doc(report.customerId);
          const lockRef = adminDb.collection('payment_reference_locks').doc(
            report.referenceFingerprint || refFingerprint(report.originBank, report.referenceNumber)
          );
          const curYm = caracasTodayIso().slice(0, 7);
          const budgetRef = adminDb.collection('bonus_monthly_budgets').doc(curYm);
          const periodKey = String(report.servicePeriodKey || '');
          const periodLockRef =
            report.serviceModality && report.serviceModality !== 'sesion' && periodKey
              ? adminDb.collection('cash_period_locks').doc(`${report.customerId}_${periodKey.replace(/[^A-Za-z0-9_-]/g, '_')}`)
              : null;
          const offerRef = report.offerId ? adminDb.collection('special_offers').doc(report.offerId) : null;
          const usageRef = report.offerId ? adminDb.collection('offer_usages').doc(`${report.offerId}_${report.customerId}`) : null;

          const [profileSnap, userSnap, budgetSnap, offerSnap, usageSnap] = await Promise.all([
            tx.get(profileRef),
            tx.get(userRef),
            tx.get(budgetRef),
            offerRef ? tx.get(offerRef) : Promise.resolve(null),
            usageRef ? tx.get(usageRef) : Promise.resolve(null),
          ]);

          const realPaidCents = Number.isInteger(Number(confirmedUsdCents))
            ? Number(confirmedUsdCents)
            : Number(report.expectedAmountUsdCents || 0);
          if (realPaidCents <= 0) throw new Error('Monto confirmado inválido.');

          const bonusUsedCents = Math.max(0, Number(report.bonusAppliedCents || 0));
          const ptsEarned = Math.round((realPaidCents / 100) * 0.5 * 100) / 100; // 0.5 pts por $1 real, conserva decimales

          const user = userSnap.exists ? userSnap.data() : {};
          const baseBonus = rules.tiers.bronce.creditLimitCents;
          const profile = profileSnap.exists
            ? profileSnap.data()
            : {
                customerId: report.customerId,
                customerName: user.fullName || report.customerName || '',
                customerEmail: user.email || '',
                tierId: 'bronce',
                points: 0,
                creditLimitCents: baseBonus,
                usedCreditCents: 0,
                availableCreditCents: baseBonus,
                bonusBalanceCents: baseBonus,
                bonusReservedCents: 0,
                paidSinceDepletedCents: 0,
                grantedTiers: ['bronce'],
                status: 'activo',
                punctualPayments: 0,
                latePayments: 0,
                completedCredits: 0,
                pointsHistory: [],
                lastReviewedAt: now,
              };

          const prevTier = profile.tierId || 'bronce';
          const curBonus =
            typeof profile.bonusBalanceCents === 'number'
              ? profile.bonusBalanceCents
              : profile.creditLimitCents ?? rules.tiers[prevTier]?.creditLimitCents ?? baseBonus;
          const nextBonusAfterUse = Math.max(0, curBonus - bonusUsedCents);
          const nextReservedAfterUse = Math.max(0, Number(profile.bonusReservedCents || 0) - bonusUsedCents);
          const nextPoints = Math.round(Math.max(0, Number(profile.points || 0) + ptsEarned) * 100) / 100;
          const prevGranted = Array.isArray(profile.grantedTiers) ? [...profile.grantedTiers] : [prevTier];
          let nextPaidSinceDepleted = Math.max(0, Number(profile.paidSinceDepletedCents || 0));
          let nextDepletedAt = profile.bonusDepletedAt || null;
          if (nextBonusAfterUse === 0 && !nextDepletedAt) {
            nextDepletedAt = now;
            nextPaidSinceDepleted = 0;
          } else if (curBonus === 0 && nextDepletedAt && realPaidCents > 0) {
            nextPaidSinceDepleted += realPaidCents;
          }

          const draftProfile = {
            ...profile,
            points: nextPoints,
            punctualPayments: Number(profile.punctualPayments || 0) + 1,
            bonusBalanceCents: nextBonusAfterUse,
            bonusReservedCents: nextReservedAfterUse,
            bonusDepletedAt: nextDepletedAt,
            paidSinceDepletedCents: nextPaidSinceDepleted,
            grantedTiers: prevGranted,
            lastReviewedAt: now,
          };
          const nextTier = evaluateTierProgression(draftProfile, rules);
          const TIER_SEQ = ['bronce', 'plata', 'oro', 'platino'];
          const upgraded = TIER_SEQ.indexOf(nextTier) > TIER_SEQ.indexOf(prevTier);
          let finalBonus = nextBonusAfterUse;
          const nextGranted = [...prevGranted];
          if (upgraded && !nextGranted.includes(nextTier)) {
            finalBonus = Math.max(nextBonusAfterUse, rules.tiers[nextTier]?.creditLimitCents ?? nextBonusAfterUse);
            nextGranted.push(nextTier);
          }

          const { membership: nextMembershipContado } = applyMembershipActivation({
            existing: profile.membership || null,
            sourceId: reportId,
            sourceType: 'contado_app',
            plan: report.serviceModality || 'mensualidad',
            serverTodayCaracas: formatCaracasTodayIso(getNowMs()),
            config: closedConfig,
            customDurationDays: report.offerDurationDays ? Number(report.offerDurationDays) : null,
            nowIso: now,
          });

          const offerSuffix = report.offerName ? ` · Oferta: ${report.offerName}` : '';

          tx.set(profileRef, {
            ...draftProfile,
            tierId: nextTier,
            bonusBalanceCents: finalBonus,
            availableCreditCents: Math.max(0, finalBonus - nextReservedAfterUse),
            grantedTiers: nextGranted,
            gymAccessStatus: 'al_dia',
            membership: nextMembershipContado,
            pointsHistory: [
              ...(Array.isArray(profile.pointsHistory) ? profile.pointsHistory.slice(-39) : []),
              {
                delta: ptsEarned,
                reason: `Pago de contado (${report.serviceModality || 'servicio'}${offerSuffix}) · $${(realPaidCents / 100).toFixed(2)}`,
                createdAt: now,
              },
            ],
          });

          if (report.offerId && usageRef) {
            const prevU = usageSnap?.exists ? usageSnap.data() : { usedCount: 0, reservedCount: 0 };
            tx.set(usageRef, {
              offerId: report.offerId,
              customerId: report.customerId,
              usedCount: Number(prevU.usedCount || 0) + 1,
              reservedCount: Math.max(0, Number(prevU.reservedCount || 0) - 1),
              updatedAt: now,
            });
            if (offerRef && offerSnap?.exists) {
              const prevO = offerSnap.data();
              tx.update(offerRef, {
                totalUsesCount: Number(prevO.totalUsesCount || 0) + 1,
                updatedAt: now,
              });
            }
          }

          if (bonusUsedCents > 0) {
            const prevB = budgetSnap.exists
              ? budgetSnap.data()
              : { month: curYm, budgetCents: rules.initialMonthlyBonusBudgetCents ?? 3600, reservedCents: 0, usedCents: 0 };
            tx.set(budgetRef, {
              ...prevB,
              month: curYm,
              reservedCents: Math.max(0, Number(prevB.reservedCents || 0) - bonusUsedCents),
              usedCents: Number(prevB.usedCents || 0) + bonusUsedCents,
              updatedAt: now,
            });
            tx.set(adminDb.collection('bonus_events').doc(), {
              customerId: report.customerId,
              type: 'USE',
              amountCents: bonusUsedCents,
              paymentReportId: reportId,
              description: `Uso de bono en pago de contado (${report.servicePeriodKey || report.serviceModality})`,
              actorUid: req.albaAuth.uid,
              createdAt: now,
            });
          }

          tx.update(reportRef, {
            status: 'CONFIRMED',
            confirmedUsdCents: realPaidCents,
            reviewedBy: req.albaAuth.uid,
            reviewedAt: now,
          });
          tx.set(lockRef, {
            fingerprint: report.referenceFingerprint || refFingerprint(report.originBank, report.referenceNumber),
            reportId,
            status: 'CONFIRMED',
            updatedAt: now,
          });
          if (periodLockRef) {
            tx.set(periodLockRef, {
              customerId: report.customerId,
              serviceModality: report.serviceModality,
              servicePeriodKey: periodKey,
              reportId,
              status: 'PAID',
              paidAt: now,
              updatedAt: now,
            });
          }

          // Record real income in Alba Finance ledger + double-entry ledger
          const catLabel =
            report.serviceModality === 'mensualidad'
              ? 'Mensualidades'
              : report.serviceModality === 'semana'
                ? 'Pagos semanales'
                : 'Sesiones individuales';
          tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REP_${reportId}`), {
            id: `MOV_REP_${reportId}`,
            kind: 'ingreso',
            origin: 'contado_app',
            category: catLabel,
            serviceModality: report.serviceModality || null,
            ...(report.offerId ? { offerId: report.offerId, offerName: report.offerName || null } : {}),
            customerId: report.customerId,
            customerName: report.customerName || 'Cliente',
            contractId: 'CONTADO',
            paymentReportId: reportId,
            method: report.originBank || 'Banco',
            amount: Number((realPaidCents / 100).toFixed(2)),
            amountUsdCents: realPaidCents,
            amountVesCents: Number(report.reportedAmountVesCents || 0),
            bcvRate: Number(report.appliedBcvRate || 0) || null,
            capitalUsdCents: realPaidCents,
            surchargeUsdCents: 0,
            lateFeeUsdCents: 0,
            bonusDiscountUsdCents: Number(report.bonusAppliedCents || 0),
            status: 'pagado',
            date: report.paymentDate || caracasTodayIso(),
            description: `Pago de contado ${report.serviceModality} (${periodKey}) · ${report.customerName} · Ref. ${report.referenceNumber}`,
            createdBy: req.albaAuth.uid,
            createdAt: now,
          });
          tx.set(adminDb.collection('finance_double_ledger').doc(`LED_CASH_${reportId}`), {
            id: `LED_CASH_${reportId}`,
            eventId: `EVT_CASH_${reportId}`,
            eventType: 'CASH_PAYMENT_CONFIRMED',
            customerId: report.customerId,
            contractId: 'CONTADO',
            installmentId: 'CONTADO',
            paymentReportId: reportId,
            debitAccount: 'EFECTIVO_RECIBIDO_CONFIRMADO',
            creditAccount: 'SERVICIO_VENDIDO_CONTADO',
            amountUsdCents: realPaidCents,
            amountVesCents: report.reportedAmountVesCents,
            bcvRateSnapshot: report.appliedBcvRate,
            description: `Pago de contado aprobado (${report.serviceModality} ${periodKey}) · Ref. ${report.referenceNumber}`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
          tx.set(adminDb.collection('notifications').doc(), {
            recipientUid: report.customerId,
            title: '¡Pago de contado aprobado!',
            body: `Tu pago de contado ref. ${report.referenceNumber} (${report.serviceModality} · ${periodKey}) fue aprobado. Sumaste +${ptsEarned} pts.`,
            category: 'pago_aprobado',
            read: false,
            createdAt: now,
          });

          return {
            reportId,
            status: 'CONFIRMED',
            paymentKind: 'contado',
            confirmedUsdCents: realPaidCents,
            pointsEarned: ptsEarned,
            tierId: nextTier,
            upgraded,
          };
        }

        const targetIds =
          Array.isArray(report.installmentIds) && report.installmentIds.length > 0
            ? report.installmentIds
            : [report.installmentId];

        const instRefs = targetIds.map((id) => adminDb.collection('credit_installments').doc(id));
        const profileRef = adminDb.collection('credit_profiles').doc(report.customerId);
        const exposureRef = adminDb.collection('gym_exposure').doc('summary');
        const lockRef = adminDb.collection('payment_reference_locks').doc(
          report.referenceFingerprint || refFingerprint(report.originBank, report.referenceNumber)
        );
        const [instSnaps, profileSnap, exposureSnap] = await Promise.all([
          Promise.all(instRefs.map((r) => tx.get(r))),
          tx.get(profileRef),
          tx.get(exposureRef),
        ]);

        const instList = instSnaps
          .map((s) => (s.exists ? { id: s.id, ...s.data() } : null))
          .filter(Boolean)
          .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
        if (instList.length === 0) throw new Error('Cuota(s) no encontrada(s).');

        const uniqueContractIds = Array.from(new Set(instList.map((i) => i.contractId)));
        const contractSnaps = await Promise.all(
          uniqueContractIds.map((cid) => tx.get(adminDb.collection('credit_contracts').doc(cid)))
        );
        const contractMap = new Map();
        contractSnaps.forEach((s) => {
          if (s.exists) contractMap.set(s.id, { ...s.data() });
        });

        const profile = profileSnap.data();
        const totalRemainingAcrossTargets = instList.reduce((sum, i) => sum + Number(i.remainingUsdCents || 0), 0);

        const usdToApply = Number.isInteger(Number(confirmedUsdCents))
          ? Number(confirmedUsdCents)
          : report.expectedAmountUsdCents;
        if (usdToApply <= 0 || usdToApply > totalRemainingAcrossTargets) {
          throw new Error('Monto confirmado inválido respecto al saldo de la(s) cuota(s).');
        }

        const currentExposure = exposureSnap.exists ? Number(exposureSnap.data().totalUsedCreditCents || 0) : 0;
        tx.set(exposureRef, {
          totalUsedCreditCents: Math.max(0, currentExposure - usdToApply),
          updatedAt: now,
        });

        let remainingToAllocate = usdToApply;
        const paidDateOnly = now.slice(0, 10);
        let punctualCount = 0;
        let earlyCount = 0;
        let lateCount = 0;
        let anyPartial = false;

        for (const inst of instList) {
          if (remainingToAllocate <= 0) break;
          const alloc = Math.min(remainingToAllocate, Number(inst.remainingUsdCents || 0));
          if (alloc <= 0) continue;
          remainingToAllocate -= alloc;

          const nextInstRem = inst.remainingUsdCents - alloc;
          const instPartial = nextInstRem > 0;
          if (instPartial) anyPartial = true;

          const wasOnTime = paidDateOnly <= inst.dueDate;
          const wasEarly = paidDateOnly < inst.dueDate;
          if (!instPartial) {
            if (wasOnTime) {
              punctualCount += 1;
              if (wasEarly) earlyCount += 1;
            } else {
              lateCount += 1;
            }
          }

          const propVes = Math.round((report.reportedAmountVesCents * alloc) / usdToApply);
          tx.update(adminDb.collection('credit_installments').doc(inst.id), {
            paidUsdCents: inst.paidUsdCents + alloc,
            remainingUsdCents: nextInstRem,
            status: instPartial ? 'pendiente' : 'pagada',
            paidAt: instPartial ? inst.paidAt || null : now,
            confirmedRateBcv: report.appliedBcvRate,
            confirmedRateDate: report.appliedBcvEffectiveDate,
            confirmedAmountVesCents: (inst.confirmedAmountVesCents || 0) + propVes,
          });

          const c = contractMap.get(inst.contractId);
          if (c) {
            c.paidUsdCents = Number(c.paidUsdCents || 0) + alloc;
            c.remainingUsdCents = Math.max(0, Number(c.remainingUsdCents || 0) - alloc);
            c.status = c.remainingUsdCents === 0 ? 'saldado' : c.status;
          }
        }

        let completedCreditsDelta = 0;
        for (const [cid, c] of contractMap.entries()) {
          if (c.remainingUsdCents === 0) completedCreditsDelta += 1;
          tx.update(adminDb.collection('credit_contracts').doc(cid), {
            paidUsdCents: c.paidUsdCents,
            remainingUsdCents: c.remainingUsdCents,
            status: c.status,
          });
        }

        const isPartial = anyPartial || usdToApply < report.expectedAmountUsdCents;
        const nextStatus = isPartial ? 'PARTIAL' : 'CONFIRMED';

        tx.update(reportRef, {
          status: nextStatus,
          reviewedBy: req.albaAuth.uid,
          reviewedAt: now,
          confirmedUsdCents: usdToApply,
        });
        tx.set(lockRef, {
          fingerprint: report.referenceFingerprint || refFingerprint(report.originBank, report.referenceNumber),
          reportId,
          status: nextStatus,
          updatedAt: now,
        });

        const realCashPaidCents = Math.max(0, usdToApply - Number(report.bonusAppliedCents || 0));
        const ptsPerDollar = rules.pointsPerDollarPaid ?? 1;
        const planCompletedPts = rules.bonusPointsPlanCompleted ?? 5;
        const latePenalty = rules.penaltyPointsLate ?? 10;

        let pointsDelta = 0;
        let pointsReason = '';
        if (lateCount > 0) {
          pointsDelta = -latePenalty * lateCount;
          pointsReason = `Atraso en cuota (${pointsDelta} pts)`;
        } else {
          const dollarPts = Math.floor(realCashPaidCents / 100) * ptsPerDollar;
          const completedPts = completedCreditsDelta * planCompletedPts;
          pointsDelta = dollarPts + completedPts;
          pointsReason =
            completedPts > 0
              ? `Pago puntual ($${(realCashPaidCents / 100).toFixed(2)}) + plan completado`
              : `Pago puntual ($${(realCashPaidCents / 100).toFixed(2)})`;
        }

        const nextUsed = Math.max(0, profile.usedCreditCents - usdToApply);
        const prevTier = profile.tierId || 'bronce';
        const curBonusRaw =
          typeof profile.bonusBalanceCents === 'number'
            ? profile.bonusBalanceCents
            : profile.creditLimitCents ?? rules.tiers[prevTier]?.creditLimitCents ?? 600;
        const reportBonusUsed = Math.min(curBonusRaw, Math.max(0, Number(report.bonusAppliedCents || 0)));
        const curBonus = Math.max(0, curBonusRaw - reportBonusUsed);

        const prevGranted = Array.isArray(profile.grantedTiers) ? [...profile.grantedTiers] : [prevTier];
        let nextDepletedAt = curBonus === 0 ? profile.bonusDepletedAt || now : profile.bonusDepletedAt || null;
        let nextPaidSinceDepleted = Math.max(0, Number(profile.paidSinceDepletedCents || 0));
        if (curBonus === 0 && nextDepletedAt && lateCount === 0 && realCashPaidCents > 0) {
          nextPaidSinceDepleted += realCashPaidCents;
        }

        const draftProfile = {
          ...profile,
          points: Math.max(0, (profile.points || 0) + pointsDelta),
          usedCreditCents: nextUsed,
          punctualPayments: (profile.punctualPayments || 0) + punctualCount,
          latePayments: (profile.latePayments || 0) + lateCount,
          lastLateAt: lateCount > 0 ? now : profile.lastLateAt || null,
          completedCredits: (profile.completedCredits || 0) + completedCreditsDelta,
          paidSinceDepletedCents: nextPaidSinceDepleted,
          grantedTiers: prevGranted,
          lastReviewedAt: now,
        };
        const nextTier = evaluateTierProgression(draftProfile, rules);
        const TIER_SEQ = ['bronce', 'plata', 'oro', 'platino'];
        const upgraded = TIER_SEQ.indexOf(nextTier) > TIER_SEQ.indexOf(prevTier);
        const newTierBonus = rules.tiers[nextTier]?.creditLimitCents ?? curBonus;

        let nextBonus = curBonus;
        const nextGranted = [...prevGranted];
        let refillGranted = false;

        if (upgraded && !nextGranted.includes(nextTier)) {
          nextBonus = Math.max(curBonus, newTierBonus);
          nextGranted.push(nextTier);
          if (nextBonus > 0) {
            nextDepletedAt = null;
            nextPaidSinceDepleted = 0;
          }
          tx.set(adminDb.collection('bonus_events').doc(), {
            customerId: report.customerId,
            type: 'GRANT',
            amountCents: nextBonus,
            tierId: nextTier,
            description: `Bono otorgado por subir a nivel ${nextTier.toUpperCase()}`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
        } else if (nextTier === 'platino' && nextBonus === 0 && nextDepletedAt && lateCount === 0) {
          const daysRequired = rules.platinumRegenDays ?? 180;
          const paidRequired = rules.platinumRegenMinPaidCents ?? 10800;
          const refillCents = rules.platinumRegenCents ?? 900;
          const daysElapsed = Math.floor((Date.now() - new Date(nextDepletedAt).getTime()) / 86400000);
          if (daysElapsed >= daysRequired && nextPaidSinceDepleted >= paidRequired) {
            nextBonus = refillCents;
            nextDepletedAt = null;
            nextPaidSinceDepleted = 0;
            refillGranted = true;
            tx.set(adminDb.collection('bonus_events').doc(), {
              customerId: report.customerId,
              type: 'PLATINUM_REFILL',
              amountCents: refillCents,
              tierId: 'platino',
              description: `Reintegro Platino ($${(refillCents / 100).toFixed(2)}) tras 6 meses y $108 pagados a tiempo`,
              actorUid: req.albaAuth.uid,
              createdAt: now,
            });
          }
        }

        if (reportBonusUsed > 0) {
          tx.set(adminDb.collection('bonus_events').doc(), {
            customerId: report.customerId,
            type: 'USE',
            amountCents: reportBonusUsed,
            paymentReportId: reportId,
            description: `Uso de bono en pago ref. ${report.referenceNumber}`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
        }

        const nextHistory = [
          ...(Array.isArray(profile.pointsHistory) ? profile.pointsHistory.slice(-19) : []),
          ...(pointsDelta !== 0 ? [{ delta: pointsDelta, reason: pointsReason, createdAt: now }] : []),
        ];

        const nextStreak =
          lateCount > 0
            ? 0
            : punctualCount > 0
              ? Math.max(0, Number(profile.onTimeStreak || 0)) + punctualCount
              : Math.max(0, Number(profile.onTimeStreak || 0));

        tx.update(profileRef, {
          ...draftProfile,
          tierId: nextTier,
          onTimeStreak: nextStreak,
          creditLimitCents: newTierBonus,
          bonusBalanceCents: nextBonus,
          bonusDepletedAt: nextDepletedAt,
          paidSinceDepletedCents: nextPaidSinceDepleted,
          grantedTiers: nextGranted,
          availableCreditCents: Math.max(0, nextBonus - Number(profile.bonusReservedCents || 0)),
          pointsHistory: nextHistory,
        });

        if (upgraded) {
          tx.set(adminDb.collection('notifications').doc(), {
            recipientUid: report.customerId,
            title: `¡Subiste a nivel ${nextTier.toUpperCase()}!`,
            body: `Tu bono de regalo ahora es de $${(nextBonus / 100).toFixed(2)} USD. Sigue pagando puntual para mantener tus beneficios.`,
            category: 'subida_nivel',
            read: false,
            createdAt: now,
          });
        } else if (refillGranted) {
          tx.set(adminDb.collection('notifications').doc(), {
            recipientUid: report.customerId,
            title: '¡Reintegro Platino acreditado!',
            body: `Cumpliste 6 meses y $108 pagados a tiempo. Recibiste $${(nextBonus / 100).toFixed(2)} USD en tu bono de regalo.`,
            category: 'subida_nivel',
            read: false,
            createdAt: now,
          });
        }

        // 1) Reverse order/suspense pair
        tx.set(adminDb.collection('finance_double_ledger').doc(`LED_REV_${reportId}`), {
          id: `LED_REV_${reportId}`,
          eventId: `EVT_CONF_${reportId}`,
          eventType: 'PAYMENT_CONFIRMED',
          customerId: report.customerId,
          contractId: report.contractId,
          installmentId: report.installmentId,
          paymentReportId: reportId,
          debitAccount: 'CONTRA_PAGO_REPORTADO',
          creditAccount: 'PAGO_REPORTADO_PENDIENTE',
          amountUsdCents: report.expectedAmountUsdCents,
          amountVesCents: report.reportedAmountVesCents,
          bcvRateSnapshot: report.appliedBcvRate,
          description: `Cierre de cuenta en tránsito ref. ${report.referenceNumber}`,
          actorUid: req.albaAuth.uid,
          createdAt: now,
        });

        // 2) Real cash entry reducing CUENTA_POR_COBRAR once
        tx.set(adminDb.collection('finance_double_ledger').doc(`LED_CONF_${reportId}`), {
          id: `LED_CONF_${reportId}`,
          eventId: `EVT_CONF_${reportId}`,
          eventType: 'PAYMENT_CONFIRMED',
          customerId: report.customerId,
          contractId: report.contractId,
          installmentId: report.installmentId,
          paymentReportId: reportId,
          debitAccount: 'EFECTIVO_RECIBIDO_CONFIRMADO',
          creditAccount: 'CUENTA_POR_COBRAR',
          amountUsdCents: usdToApply,
          amountVesCents: report.reportedAmountVesCents,
          bcvRateSnapshot: report.appliedBcvRate,
          description: `Pago bancario confirmado (${instList.length} cuota/s) ref. ${report.referenceNumber} @ BCV ${report.appliedBcvRate}`,
          actorUid: req.albaAuth.uid,
          createdAt: now,
        });

        // 3) Unified financial ledger entry (atomic with payment confirmation; splits capital vs surcharge vs mora)
        const primaryContract = contractMap.get(instList[0]?.contractId);
        const contractTotal = Math.max(1, Number(primaryContract?.totalFinancedCents || realCashPaidCents || 1));
        const contractFee = Math.max(0, Number(primaryContract?.financingFeeCents || 0));
        const surchargePartCents =
          contractFee > 0 ? Math.min(realCashPaidCents, Math.round((realCashPaidCents * contractFee) / contractTotal)) : 0;
        const lateFeePartCents = 0;
        const capitalPartCents = Math.max(0, realCashPaidCents - surchargePartCents - lateFeePartCents);

        tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REP_${reportId}`), {
          id: `MOV_REP_${reportId}`,
          kind: 'ingreso',
          origin: 'cuota',
          category: 'Cuota Alba Credit',
          serviceModality: primaryContract?.serviceModality || null,
          customerId: report.customerId,
          customerName: report.customerName || 'Cliente',
          contractId: report.contractId || instList[0]?.contractId || null,
          paymentReportId: reportId,
          method: report.originBank || 'Banco',
          amount: Number((realCashPaidCents / 100).toFixed(2)),
          amountUsdCents: realCashPaidCents,
          amountVesCents: Number(report.reportedAmountVesCents || 0),
          bcvRate: Number(report.appliedBcvRate || 0) || null,
          capitalUsdCents: capitalPartCents,
          surchargeUsdCents: surchargePartCents,
          lateFeeUsdCents: lateFeePartCents,
          bonusDiscountUsdCents: reportBonusUsed,
          status: 'pagado',
          date: report.paymentDate || caracasTodayIso(),
          description: `Cuota Alba Credit (${instList.length} cuota/s) · ${report.customerName} · Ref. ${report.referenceNumber}`,
          createdBy: req.albaAuth.uid,
          createdAt: now,
        });

        tx.set(adminDb.collection('audit_logs').doc(), {
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email,
          action: 'CONFIRM_PAYMENT_REPORT',
          targetId: reportId,
          details: `Confirmado $${(usdToApply / 100).toFixed(2)} USD en ${instList.length} cuota(s) (ref ${report.referenceNumber}) · Nivel ${nextTier}`,
          createdAt: now,
        });

        tx.set(adminDb.collection('notifications').doc(), {
          recipientUid: report.customerId,
          title: isPartial ? 'Abono parcial confirmado' : 'Pago bancario confirmado',
          body: `Se confirmó tu pago ref. ${report.referenceNumber} por $${(usdToApply / 100).toFixed(2)} USD (${instList.length} cuota/s). Nivel actual: ${nextTier.toUpperCase()}.`,
          category: 'pago_confirmado',
          read: false,
          createdAt: now,
        });

        return {
          status: nextStatus,
          confirmedUsdCents: usdToApply,
          tierId: nextTier,
          installmentsUpdated: instList.length,
          customerId: report.customerId,
        };
      });

      // Instant access recovery: if customer has 0 remaining overdue installments, restore gymAccessStatus = 'al_dia' immediately
      if (out?.customerId) {
        try {
          const todayIso = caracasTodayIso();
          const allInstSnap = await adminDb.collection('credit_installments').get();
          const stillOverdue = allInstSnap.docs.some((d) => {
            const inst = d.data();
            return (
              inst.customerId === out.customerId &&
              inst.status !== 'pagada' &&
              Number(inst.remainingUsdCents || 0) > 0 &&
              String(inst.dueDate || '').slice(0, 10) < todayIso
            );
          });
          if (!stillOverdue) {
            const profRef = adminDb.collection('credit_profiles').doc(out.customerId);
            const profSnap = await profRef.get();
            if (profSnap.exists) {
              const p = profSnap.data();
              const wasPaused = p.gymAccessStatus === 'en_pausa' || p.status === 'suspendido';
              const restorePatch = {
                gymAccessStatus: 'al_dia',
                lastReviewedAt: new Date().toISOString(),
              };
              if (p.status === 'suspendido' && !p.cashOnly) {
                restorePatch.status = 'activo';
              }
              await profRef.update(restorePatch);
              if (wasPaused) {
                await adminDb.collection('compliance_events').doc().set({
                  customerId: out.customerId,
                  type: 'ACCESS_RESTORED',
                  description: 'Cliente se puso al día: acceso al gimnasio restaurado al instante.',
                  actorUid: req.albaAuth.uid,
                  createdAt: new Date().toISOString(),
                });
                await adminDb.collection('notifications').doc().set({
                  recipientUid: out.customerId,
                  title: '¡Acceso al gimnasio reactivado!',
                  body: 'Tu pago fue confirmado y estás al día. Tu acceso al gimnasio está activo de inmediato.',
                  category: 'acceso_reactivado',
                  read: false,
                  createdAt: new Date().toISOString(),
                });
              }
            }
            // Mark any approved payment agreements as cumplido
            const agSnap = await adminDb.collection('payment_agreements').get();
            for (const d of agSnap.docs) {
              const ag = d.data();
              if (ag.customerId === out.customerId && ag.status === 'aprobado') {
                await adminDb.collection('payment_agreements').doc(d.id).update({
                  status: 'cumplido',
                  fulfilledAt: new Date().toISOString(),
                });
              }
            }
          }
        } catch {
          // Non-fatal post-confirm hook
        }
      }

      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error confirmando pago.' });
    }
  });

  // 6. Admin/Staff payment rejection (releases reference lock, reverses order ledger, notifies client)
  router.post('/payments/:reportId/reject', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Permiso denegado.' });
      return;
    }
    const { reason } = req.body || {};
    if (!reason || String(reason).trim().length < 5) {
      res.status(400).json({ error: 'Debes indicar un motivo de rechazo claro.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { reportId } = req.params;
      const now = new Date().toISOString();

      await adminDb.runTransaction(async (tx) => {
        const ref = adminDb.collection('payment_reports').doc(reportId);
        const snap = await tx.get(ref);
        if (!snap.exists) throw new Error('Reporte no encontrado.');
        const rep = snap.data();
        if (rep.status === 'CONFIRMED' || rep.status === 'PARTIAL') {
          throw new Error('No se puede rechazar un pago ya confirmado; use un reverso autorizado.');
        }

        const isContado = rep.paymentKind === 'contado';
        const periodKey = String(rep.servicePeriodKey || '');
        const periodLockRef =
          isContado && rep.serviceModality && rep.serviceModality !== 'sesion' && periodKey
            ? adminDb.collection('cash_period_locks').doc(`${rep.customerId}_${periodKey.replace(/[^A-Za-z0-9_-]/g, '_')}`)
            : null;
        const bonusReserved = isContado ? Math.max(0, Number(rep.bonusAppliedCents || 0)) : 0;
        const profileRef = bonusReserved > 0 ? adminDb.collection('credit_profiles').doc(rep.customerId) : null;
        const curYm = caracasTodayIso().slice(0, 7);
        const budgetRef = bonusReserved > 0 ? adminDb.collection('bonus_monthly_budgets').doc(curYm) : null;
        const offerUsageRef =
          isContado && rep.offerId
            ? adminDb.collection('offer_usages').doc(`${rep.offerId}_${rep.customerId}`)
            : null;

        const [profileSnap, budgetSnap, offerUsageSnap] = await Promise.all([
          profileRef ? tx.get(profileRef) : Promise.resolve(null),
          budgetRef ? tx.get(budgetRef) : Promise.resolve(null),
          offerUsageRef ? tx.get(offerUsageRef) : Promise.resolve(null),
        ]);

        if (offerUsageRef && offerUsageSnap?.exists) {
          const prevU = offerUsageSnap.data();
          tx.set(offerUsageRef, {
            ...prevU,
            reservedCount: Math.max(0, Number(prevU.reservedCount || 0) - 1),
            updatedAt: now,
          });
        }

        const lockRef = adminDb.collection('payment_reference_locks').doc(
          rep.referenceFingerprint || refFingerprint(rep.originBank, rep.referenceNumber)
        );
        tx.update(ref, {
          status: 'REJECTED',
          rejectionReason: String(reason).trim(),
          reviewedBy: req.albaAuth.uid,
          reviewedAt: now,
        });
        tx.set(lockRef, {
          fingerprint: rep.referenceFingerprint || refFingerprint(rep.originBank, rep.referenceNumber),
          reportId,
          status: 'REJECTED',
          updatedAt: now,
        });
        if (periodLockRef) {
          tx.set(periodLockRef, {
            customerId: rep.customerId,
            serviceModality: rep.serviceModality,
            servicePeriodKey: periodKey,
            reportId,
            status: 'REJECTED',
            updatedAt: now,
          });
        }
        if (bonusReserved > 0 && profileSnap?.exists && profileRef) {
          const p = profileSnap.data();
          tx.update(profileRef, {
            bonusReservedCents: Math.max(0, Number(p.bonusReservedCents || 0) - bonusReserved),
            lastReviewedAt: now,
          });
          if (budgetSnap?.exists && budgetRef) {
            const b = budgetSnap.data();
            tx.set(budgetRef, {
              ...b,
              reservedCents: Math.max(0, Number(b.reservedCents || 0) - bonusReserved),
              updatedAt: now,
            });
          }
        }
        const isInicial = rep.paymentKind === 'inicial';
        if (isInicial && rep.creditRequestId) {
          const freshExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          tx.update(adminDb.collection('credit_requests').doc(rep.creditRequestId), {
            status: 'pendiente_inicial',
            downPaymentExpiresAt: freshExpires,
            lastDownPaymentRejectionReason: String(reason).trim(),
          });
          if (rep.referenceNumber) {
            tx.set(adminDb.collection('payment_reference_locks').doc(`REF_${rep.referenceNumber}`), {
              referenceNumber: rep.referenceNumber,
              reportId,
              status: 'REJECTED',
              updatedAt: now,
            });
          }
          tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REP_${reportId}`), {
            id: `MOV_REP_${reportId}`,
            kind: 'ingreso',
            origin: 'contado_app',
            category: 'Inicial Alba Credit',
            customerId: rep.customerId,
            customerName: rep.customerName || 'Cliente',
            amount: 0,
            amountUsdCents: 0,
            status: 'rechazado',
            date: rep.paymentDate || caracasTodayIso(),
            description: `Inicial rechazada · Ref. ${rep.referenceNumber}: ${String(reason).trim()}`,
            createdBy: req.albaAuth.uid,
            createdAt: now,
          });
        } else if (!isContado && rep.installmentId && rep.installmentId !== 'CONTADO' && rep.installmentId !== 'INICIAL') {
          tx.update(adminDb.collection('credit_installments').doc(rep.installmentId), {
            status: 'pendiente',
          });
        }
        tx.set(adminDb.collection('finance_double_ledger').doc(`LED_REJ_${reportId}`), {
          id: `LED_REJ_${reportId}`,
          eventId: `EVT_REJ_${reportId}`,
          eventType: 'PAYMENT_REJECTED',
          customerId: rep.customerId,
          contractId: rep.contractId,
          installmentId: rep.installmentId,
          paymentReportId: reportId,
          debitAccount: 'CONTRA_PAGO_REPORTADO',
          creditAccount: 'PAGO_REPORTADO_PENDIENTE',
          amountUsdCents: rep.expectedAmountUsdCents,
          amountVesCents: rep.reportedAmountVesCents,
          bcvRateSnapshot: rep.appliedBcvRate,
          description: `Reversión de reporte rechazado ref. ${rep.referenceNumber}`,
          actorUid: req.albaAuth.uid,
          createdAt: now,
        });
        tx.set(adminDb.collection('notifications').doc(), {
          recipientUid: rep.customerId,
          title: isInicial ? 'Pago de inicial rechazado · Puedes reportarlo de nuevo' : 'Reporte de pago rechazado',
          body: isInicial
            ? `Tu pago de inicial ref. ${rep.referenceNumber} fue rechazado (${String(reason).trim()}). Puedes volver a reportarlo desde Inicio.`
            : `Tu reporte ref. ${rep.referenceNumber} fue rechazado. Motivo: ${String(reason).trim()}`,
          category: 'pago_rechazado',
          read: false,
          createdAt: now,
        });
      });

      res.json({ status: 'REJECTED' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error rechazando reporte.' });
    }
  });

  // 7. Owner-only authorized payment reversal (compensating double-entry ledger, NEVER deletes history)
  router.post('/payments/:reportId/reverse', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el propietario (owner) puede autorizar reversos contables.' });
      return;
    }
    const { reason } = req.body || {};
    if (!reason || String(reason).trim().length < 6) {
      res.status(400).json({ error: 'El reverso contable exige un motivo detallado (mínimo 6 caracteres).' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { reportId } = req.params;
      const closedConfig = await getGymClosedConfig(adminDb);
      const now = new Date().toISOString();

      const out = await adminDb.runTransaction(async (tx) => {
        const reportRef = adminDb.collection('payment_reports').doc(reportId);
        const reportSnap = await tx.get(reportRef);
        if (!reportSnap.exists) throw new Error('Reporte no encontrado.');
        const rep = reportSnap.data();
        if (rep.status !== 'CONFIRMED' && rep.status !== 'PARTIAL') {
          throw new Error('Solo se pueden reversar pagos previamente confirmados.');
        }
        if (rep.reversedAt) {
          throw new Error('Este pago ya fue reversado anteriormente.');
        }

        const amountToReverse = Math.max(
          0,
          Number(rep.confirmedUsdCents ?? rep.expectedAmountUsdCents ?? 0) -
            (rep.paymentKind === 'contado' ? 0 : Number(rep.bonusAppliedCents || 0))
        );
        const totalAppliedCents = Number(rep.confirmedUsdCents || rep.expectedAmountUsdCents || 0);
        const isInicial = rep.paymentKind === 'inicial';
        const isContado = rep.paymentKind === 'contado' || rep.contractId === 'CONTADO';

        if (isInicial) {
          const contractId = rep.contractId && rep.contractId !== 'INICIAL' ? rep.contractId : null;
          const contractRef = contractId ? adminDb.collection('credit_contracts').doc(contractId) : null;
          const reqRef = rep.creditRequestId ? adminDb.collection('credit_requests').doc(rep.creditRequestId) : null;
          const profileRef = adminDb.collection('credit_profiles').doc(rep.customerId);
          const exposureRef = adminDb.collection('gym_exposure').doc('summary');

          const [contractSnap, reqSnap, profileSnap, exposureSnap] = await Promise.all([
            contractRef ? tx.get(contractRef) : Promise.resolve(null),
            reqRef ? tx.get(reqRef) : Promise.resolve(null),
            tx.get(profileRef),
            tx.get(exposureRef),
          ]);

          const contractData = contractSnap?.exists ? contractSnap.data() : null;
          const financedToCancel = contractData ? Number(contractData.remainingUsdCents || 0) : 0;
          const bonusToRestore = contractData ? Number(contractData.bonusAppliedCents || 0) : 0;
          const instCount = contractData ? Number(contractData.installmentCount || 0) : 0;

          tx.update(reportRef, {
            status: 'REJECTED',
            rejectionReason: `REVERSADO: ${String(reason).trim()}`,
            reversedAt: now,
            reversedBy: req.albaAuth.uid,
          });

          if (contractRef && contractData) {
            tx.update(contractRef, {
              status: 'cancelado',
              remainingUsdCents: 0,
              cancelledAt: now,
              cancelledReason: `Reverso de inicial: ${String(reason).trim()}`,
            });
            for (let i = 1; i <= instCount; i += 1) {
              tx.update(adminDb.collection('credit_installments').doc(`${contractId}_I${i}`), {
                status: 'cancelada',
                remainingUsdCents: 0,
                updatedAt: now,
              });
            }
          }

          if (reqRef && reqSnap?.exists) {
            tx.update(reqRef, {
              status: 'reversada',
              reversedAt: now,
              rejectionReason: `Inicial reversada: ${String(reason).trim()}`,
            });
          }

          if (profileSnap.exists) {
            const p = profileSnap.data();
            const nextUsed = Math.max(0, Number(p.usedCreditCents || 0) - financedToCancel);
            const prevBonus = typeof p.bonusBalanceCents === 'number' ? p.bonusBalanceCents : p.creditLimitCents ?? 0;
            const nextBonus = prevBonus + bonusToRestore;
            const revMem = revertMembershipActivation({
              existing: p.membership || null,
              sourceId: reportId,
              reason: `Reverso inicial: ${String(reason).trim()}`,
              serverTodayCaracas: caracasTodayIso(),
              config: closedConfig,
              nowIso: now,
            });
            tx.update(profileRef, {
              usedCreditCents: nextUsed,
              bonusBalanceCents: nextBonus,
              availableCreditCents: Math.max(0, nextBonus - Number(p.bonusReservedCents || 0)),
              ...(revMem.reverted ? { membership: revMem.membership ?? null } : {}),
              lastReviewedAt: now,
            });
          }

          if (exposureSnap.exists && financedToCancel > 0) {
            const curExp = Number(exposureSnap.data().totalUsedCreditCents || 0);
            tx.set(exposureRef, {
              totalUsedCreditCents: Math.max(0, curExp - financedToCancel),
              updatedAt: now,
            });
          }

          tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REV_${reportId}`), {
            id: `MOV_REV_${reportId}`,
            kind: 'reverso',
            origin: 'reverso',
            category: 'Reverso inicial',
            serviceModality: rep.serviceModality || null,
            customerId: rep.customerId,
            customerName: rep.customerName || 'Cliente',
            contractId: contractId || 'INICIAL',
            paymentReportId: reportId,
            method: rep.originBank || 'Banco',
            amount: Number((amountToReverse / 100).toFixed(2)),
            amountUsdCents: amountToReverse,
            amountVesCents: Number(rep.reportedAmountVesCents || 0),
            bcvRate: Number(rep.appliedBcvRate || 0) || null,
            status: 'pagado',
            date: caracasTodayIso(),
            description: `Reverso inicial · ${rep.customerName} · Ref. ${rep.referenceNumber}: ${String(reason).trim()}`,
            reversedEntryId: `MOV_REP_${reportId}`,
            reversedKind: 'ingreso',
            reversalReason: String(reason).trim(),
            createdBy: req.albaAuth.uid,
            createdAt: now,
          });

          tx.set(adminDb.collection('audit_logs').doc(), {
            actorUid: req.albaAuth.uid,
            actorEmail: req.albaAuth.email,
            action: 'REVERSE_DOWN_PAYMENT',
            targetId: reportId,
            details: `Reverso inicial $${(amountToReverse / 100).toFixed(2)} USD · Contrato ${contractId || 'N/A'} cancelado · Motivo: ${String(reason).trim()}`,
            createdAt: now,
          });

          return {
            reversed: true,
            reportId,
            paymentKind: 'inicial',
            contractCancelled: contractId,
            amountReversedUsdCents: amountToReverse,
            bonusRestoredCents: bonusToRestore,
          };
        }

        if (isContado) {
          const periodKey = String(rep.servicePeriodKey || '').trim();
          const periodLockRef =
            rep.serviceModality && rep.serviceModality !== 'sesion' && periodKey
              ? adminDb.collection('cash_period_locks').doc(`${rep.customerId}_${periodKey.replace(/[^A-Za-z0-9_-]/g, '_')}`)
              : null;
          const contadoProfRef = adminDb.collection('credit_profiles').doc(rep.customerId);
          const revOfferRef = rep.offerId ? adminDb.collection('special_offers').doc(rep.offerId) : null;
          const revOfferUsageRef = rep.offerId
            ? adminDb.collection('offer_usages').doc(`${rep.offerId}_${rep.customerId}`)
            : null;
          const [contadoProfSnap, revOfferSnap, revOfferUsageSnap] = await Promise.all([
            tx.get(contadoProfRef),
            revOfferRef ? tx.get(revOfferRef) : Promise.resolve(null),
            revOfferUsageRef ? tx.get(revOfferUsageRef) : Promise.resolve(null),
          ]);

          tx.update(reportRef, {
            status: 'REJECTED',
            rejectionReason: `REVERSADO: ${String(reason).trim()}`,
            reversedAt: now,
            reversedBy: req.albaAuth.uid,
          });
          if (revOfferUsageRef && revOfferUsageSnap?.exists) {
            const prevU = revOfferUsageSnap.data();
            tx.set(revOfferUsageRef, {
              ...prevU,
              usedCount: Math.max(0, Number(prevU.usedCount || 0) - 1),
              updatedAt: now,
            });
          }
          if (revOfferRef && revOfferSnap?.exists) {
            const prevO = revOfferSnap.data();
            tx.update(revOfferRef, {
              totalUsesCount: Math.max(0, Number(prevO.totalUsesCount || 0) - 1),
              updatedAt: now,
            });
          }
          if (contadoProfSnap.exists) {
            const p = contadoProfSnap.data();
            const revMem = revertMembershipActivation({
              existing: p.membership || null,
              sourceId: reportId,
              reason: `Reverso contado: ${String(reason).trim()}`,
              serverTodayCaracas: caracasTodayIso(),
              config: closedConfig,
              nowIso: now,
            });
            if (revMem.reverted) {
              tx.update(contadoProfRef, {
                membership: revMem.membership ?? null,
                lastReviewedAt: now,
              });
            }
          }
          if (periodLockRef) {
            tx.set(periodLockRef, {
              customerId: rep.customerId,
              serviceModality: rep.serviceModality,
              servicePeriodKey: periodKey,
              reportId,
              status: 'REJECTED',
              updatedAt: now,
            });
          }
          tx.set(adminDb.collection('finance_double_ledger').doc(`LED_COMP_REV_${reportId}`), {
            id: `LED_COMP_REV_${reportId}`,
            eventId: `EVT_COMP_REV_${reportId}`,
            eventType: 'AUTHORIZED_ADJUSTMENT',
            customerId: rep.customerId,
            contractId: 'CONTADO',
            installmentId: 'CONTADO',
            paymentReportId: reportId,
            debitAccount: 'SERVICIO_VENDIDO_CONTADO',
            creditAccount: 'EFECTIVO_RECIBIDO_CONFIRMADO',
            amountUsdCents: amountToReverse,
            amountVesCents: rep.reportedAmountVesCents,
            bcvRateSnapshot: rep.appliedBcvRate,
            description: `Reverso pago de contado ref. ${rep.referenceNumber}: ${String(reason).trim()}`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
          tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REV_${reportId}`), {
            id: `MOV_REV_${reportId}`,
            kind: 'reverso',
            origin: 'reverso',
            category: 'Reverso contable',
            serviceModality: rep.serviceModality || null,
            customerId: rep.customerId,
            customerName: rep.customerName || 'Cliente',
            contractId: 'CONTADO',
            paymentReportId: reportId,
            method: rep.originBank || 'Banco',
            amount: Number((amountToReverse / 100).toFixed(2)),
            amountUsdCents: amountToReverse,
            amountVesCents: Number(rep.reportedAmountVesCents || 0),
            bcvRate: Number(rep.appliedBcvRate || 0) || null,
            status: 'pagado',
            date: caracasTodayIso(),
            description: `Reverso pago de contado · ${rep.customerName} · Ref. ${rep.referenceNumber}: ${String(reason).trim()}`,
            reversedEntryId: `MOV_REP_${reportId}`,
            reversedKind: 'ingreso',
            reversalReason: String(reason).trim(),
            createdBy: req.albaAuth.uid,
            createdAt: now,
          });
          tx.set(adminDb.collection('audit_logs').doc(), {
            actorUid: req.albaAuth.uid,
            actorEmail: req.albaAuth.email,
            action: 'REVERSE_PAYMENT_REPORT',
            targetId: reportId,
            details: `Reverso contado $${(amountToReverse / 100).toFixed(2)} USD · Motivo: ${String(reason).trim()}`,
            createdAt: now,
          });
          tx.set(adminDb.collection('notifications').doc(), {
            recipientUid: rep.customerId,
            title: 'Ajuste / Reverso en pago de contado',
            body: `Tu pago de contado ref. ${rep.referenceNumber} fue reversado. Motivo: ${String(reason).trim()}`,
            category: 'pago_reversado',
            read: false,
            createdAt: now,
          });
          return { reversed: true, reportId, paymentKind: 'contado', amountReversedUsdCents: amountToReverse };
        }

        const targetInstIds =
          Array.isArray(rep.installmentIds) && rep.installmentIds.length > 0
            ? Array.from(new Set(rep.installmentIds.filter(Boolean)))
            : rep.installmentId
              ? [rep.installmentId]
              : [];

        const profileRef = adminDb.collection('credit_profiles').doc(rep.customerId);
        const exposureRef = adminDb.collection('gym_exposure').doc('summary');

        const instRefs = targetInstIds.map((id) => adminDb.collection('credit_installments').doc(id));
        const [profileSnap, exposureSnap, ...instSnaps] = await Promise.all([
          tx.get(profileRef),
          tx.get(exposureRef),
          ...instRefs.map((ref) => tx.get(ref)),
        ]);

        const instRows = instSnaps
          .map((s, idx) => (s.exists ? { ref: instRefs[idx], data: s.data() } : null))
          .filter(Boolean);

        const contractIds = Array.from(
          new Set(
            [rep.contractId, ...instRows.map((r) => r.data.contractId)].filter(
              (cid) => cid && cid !== 'BATCH' && cid !== 'CONTADO'
            )
          )
        );
        const contractRefs = contractIds.map((cid) => adminDb.collection('credit_contracts').doc(cid));
        const contractSnaps = await Promise.all(contractRefs.map((ref) => tx.get(ref)));
        const contractMap = new Map();
        contractSnaps.forEach((cs, idx) => {
          if (cs.exists) contractMap.set(contractIds[idx], { ref: contractRefs[idx], data: cs.data(), delta: 0 });
        });

        const contract = contractMap.get(rep.contractId)?.data || Array.from(contractMap.values())[0]?.data || null;
        const profile = profileSnap.data();
        const curExposure = exposureSnap.exists ? Number(exposureSnap.data().totalUsedCreditCents || 0) : 0;

        tx.update(reportRef, {
          status: 'REJECTED',
          rejectionReason: `REVERSADO: ${String(reason).trim()}`,
          reversedAt: now,
          reversedBy: req.albaAuth.uid,
        });

        let remainingToRestore = totalAppliedCents;
        for (let idx = 0; idx < instRows.length && remainingToRestore > 0; idx += 1) {
          const { ref, data: inst } = instRows[idx];
          const isLast = idx === instRows.length - 1;
          const restoreForInst = isLast
            ? remainingToRestore
            : Math.min(remainingToRestore, Math.max(0, Number(inst.paidUsdCents || 0)));
          if (restoreForInst <= 0) continue;
          remainingToRestore -= restoreForInst;
          tx.update(ref, {
            paidUsdCents: Math.max(0, Number(inst.paidUsdCents || 0) - restoreForInst),
            remainingUsdCents: Number(inst.remainingUsdCents || 0) + restoreForInst,
            status: 'pendiente',
            paidAt: null,
          });
          const cEntry = contractMap.get(inst.contractId);
          if (cEntry) cEntry.delta += restoreForInst;
        }

        for (const [, cEntry] of contractMap) {
          if (cEntry.delta <= 0) continue;
          tx.update(cEntry.ref, {
            paidUsdCents: Math.max(0, Number(cEntry.data.paidUsdCents || 0) - cEntry.delta),
            remainingUsdCents: Number(cEntry.data.remainingUsdCents || 0) + cEntry.delta,
            status: 'activo',
          });
        }

        const nextUsed = Number(profile?.usedCreditCents || 0) + totalAppliedCents;
        if (profileSnap.exists) {
          tx.update(profileRef, {
            usedCreditCents: nextUsed,
            availableCreditCents: Math.max(0, Number(profile?.creditLimitCents || 0) - nextUsed),
            lastReviewedAt: now,
          });
        }

        tx.set(exposureRef, {
          totalUsedCreditCents: curExposure + totalAppliedCents,
          updatedAt: now,
        });

        // Compensating double-entry reversal: Debits CUENTA_POR_COBRAR, Credits EFECTIVO_RECIBIDO_CONFIRMADO
        tx.set(adminDb.collection('finance_double_ledger').doc(`LED_COMP_REV_${reportId}`), {
          id: `LED_COMP_REV_${reportId}`,
          eventId: `EVT_COMP_REV_${reportId}`,
          eventType: 'AUTHORIZED_ADJUSTMENT',
          customerId: rep.customerId,
          contractId: rep.contractId,
          installmentId: rep.installmentId,
          paymentReportId: reportId,
          debitAccount: 'CUENTA_POR_COBRAR',
          creditAccount: 'EFECTIVO_RECIBIDO_CONFIRMADO',
          amountUsdCents: totalAppliedCents,
          amountVesCents: rep.reportedAmountVesCents,
          bcvRateSnapshot: rep.appliedBcvRate,
          description: `Asiento compensatorio / Reverso ref. ${rep.referenceNumber}: ${String(reason).trim()}`,
          actorUid: req.albaAuth.uid,
          createdAt: now,
        });

        // Immutable compensating reverso in alba_finance_ledger (never edits/deletes original)
        tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REV_${reportId}`), {
          id: `MOV_REV_${reportId}`,
          kind: 'reverso',
          origin: 'reverso',
          category: 'Reverso contable',
          serviceModality: contract?.serviceModality || null,
          customerId: rep.customerId,
          customerName: rep.customerName || 'Cliente',
          contractId: rep.contractId,
          paymentReportId: reportId,
          method: rep.originBank || 'Banco',
          amount: Number((amountToReverse / 100).toFixed(2)),
          amountUsdCents: amountToReverse,
          amountVesCents: Number(rep.reportedAmountVesCents || 0),
          bcvRate: Number(rep.appliedBcvRate || 0) || null,
          status: 'pagado',
          date: caracasTodayIso(),
          description: `Reverso cuota · ${rep.customerName} · Ref. ${rep.referenceNumber}: ${String(reason).trim()}`,
          reversedEntryId: `MOV_REP_${reportId}`,
          reversedKind: 'ingreso',
          reversalReason: String(reason).trim(),
          createdBy: req.albaAuth.uid,
          createdAt: now,
        });

        tx.set(adminDb.collection('audit_logs').doc(), {
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email,
          action: 'REVERSE_PAYMENT_REPORT',
          targetId: reportId,
          details: `Reverso $${(amountToReverse / 100).toFixed(2)} USD · Motivo: ${String(reason).trim()}`,
          createdAt: now,
        });

        tx.set(adminDb.collection('notifications').doc(), {
          recipientUid: rep.customerId,
          title: 'Ajuste / Reverso en pago',
          body: `Tu pago ref. ${rep.referenceNumber} fue reversado por administración. Motivo: ${String(reason).trim()}`,
          category: 'ajuste_autorizado',
          read: false,
          createdAt: now,
        });

        return { reversed: true, amountUsdCents: amountToReverse };
      });

      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error ejecutando reverso.' });
    }
  });

  // 8. Multi-installment / Advance / Settle-all payment report (atomic reference lock + idempotency + suspense ledger)
  router.post('/payments/report-batch', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const {
        installmentIds,
        bankAccountId,
        originBank,
        referenceNumber,
        reportedAmountVesCents,
        paymentDate,
        receiptImageDataUrl,
        idempotencyKey,
      } = req.body || {};

      if (!Array.isArray(installmentIds) || installmentIds.length === 0 || installmentIds.length > 12) {
        res.status(400).json({ error: 'Selecciona entre 1 y 12 cuotas para reportar.' });
        return;
      }
      if (!bankAccountId || !idempotencyKey) {
        res.status(400).json({ error: 'Faltan datos obligatorios del reporte de pago.' });
        return;
      }

      const bankSnap = await adminDb.collection('bank_accounts').doc(String(bankAccountId)).get();
      if (!bankSnap.exists || bankSnap.data()?.active !== true) {
        res.status(400).json({ error: 'La cuenta bancaria receptora no está activa.' });
        return;
      }
      const bankAccountData = bankSnap.data() || {};
      const resolvedOriginBank =
        bankAccountData.accountType === 'binance'
          ? String(originBank || 'Binance Pay').trim() || 'Binance Pay'
          : String(originBank || '').trim();
      const normalizedPaymentDate = String(paymentDate || caracasTodayIso()).trim();

      const payloadErr = validatePaymentReportInput({
        bankAccount: bankAccountData,
        originBank: resolvedOriginBank,
        referenceNumber,
        reportedAmountVesCents,
        paymentDate: normalizedPaymentDate,
      });
      if (payloadErr) {
        res.status(400).json({ error: payloadErr });
        return;
      }

      const latestBcv = await getLatestOfficialBcvRate(adminDb);
      const todayIso = caracasTodayIso();
      if (!latestBcv || latestBcv.verificationStatus === 'INDISPONIBLE' || !latestBcv.rate) {
        res.status(503).json({ error: 'No hay una tasa oficial BCV vigente disponible. Intenta de nuevo o avisa al gimnasio.' });
        return;
      }

      const cleanIds = Array.from(new Set(installmentIds.map(String)));
      const reportId = `REP_${String(idempotencyKey).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)}`;
      const fingerprint = refFingerprint(resolvedOriginBank, referenceNumber);
      const now = new Date().toISOString();

      const out = await adminDb.runTransaction(async (tx) => {
        const reportRef = adminDb.collection('payment_reports').doc(reportId);
        const existingReport = await tx.get(reportRef);
        if (existingReport.exists) {
          return { idempotent: true, ...existingReport.data() };
        }

        const lockRef = adminDb.collection('payment_reference_locks').doc(fingerprint);
        const lockSnap = await tx.get(lockRef);
        if (lockSnap.exists && lockSnap.data()?.status !== 'REJECTED') {
          throw new Error(`La referencia bancaria ${referenceNumber} ya fue utilizada en otro reporte.`);
        }

        const instSnaps = await Promise.all(
          cleanIds.map((id) => tx.get(adminDb.collection('credit_installments').doc(id)))
        );
        const insts = instSnaps
          .map((s) => (s.exists ? { id: s.id, ...s.data() } : null))
          .filter(Boolean)
          .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));

        if (insts.length !== cleanIds.length) {
          throw new Error('Una o más cuotas seleccionadas no existen.');
        }

        const ownerUid = insts[0].customerId;
        for (const inst of insts) {
          if (inst.customerId !== ownerUid) {
            throw new Error('Todas las cuotas de un pago múltiple deben pertenecer al mismo cliente.');
          }
          if (req.albaAuth.role === 'client' && inst.customerId !== req.albaAuth.uid) {
            throw new Error('No puedes reportar pagos de otro cliente.');
          }
          if (inst.status === 'pagada' || Number(inst.remainingUsdCents || 0) <= 0) {
            throw new Error(`La cuota ${inst.installmentNumber} ya se encuentra pagada.`);
          }
        }

        const userSnap = await tx.get(adminDb.collection('users').doc(ownerUid));
        const customerName = userSnap.exists ? userSnap.data().fullName : req.albaAuth.email;
        const expectedAmountUsdCents = insts.reduce((s, i) => s + Number(i.remainingUsdCents || 0), 0);
        const rawReqBonus = Math.max(0, Math.round(Number(req.body?.bonusAppliedCents || 0)));
        const maxBonus50 = Math.floor((expectedAmountUsdCents * 50) / 100);
        const bonusAppliedCents = Math.min(rawReqBonus, maxBonus50);
        const netPayableUsdCents = Math.max(0, expectedAmountUsdCents - bonusAppliedCents);
        const expectedAmountVesCents = convertUsdCentsToVesCents(netPayableUsdCents, latestBcv.rate);

        const reportDoc = {
          id: reportId,
          installmentId: insts[0].id,
          installmentIds: insts.map((i) => i.id),
          contractId: insts[0].contractId,
          customerId: ownerUid,
          customerName,
          bankAccountId: String(bankAccountId),
          originBank: resolvedOriginBank,
          referenceNumber: String(referenceNumber).trim(),
          referenceFingerprint: fingerprint,
          reportedAmountVesCents: Number(reportedAmountVesCents),
          expectedAmountVesCents,
          expectedAmountUsdCents,
          bonusAppliedCents,
          appliedBcvRate: latestBcv.rate,
          appliedBcvEffectiveDate: latestBcv.effectiveDate,
          paymentDate: normalizedPaymentDate,
          receiptImageDataUrl: String(receiptImageDataUrl || ''),
          status: 'IN_REVIEW',
          idempotencyKey: String(idempotencyKey),
          createdAt: now,
        };

        tx.set(reportRef, reportDoc);
        tx.set(lockRef, {
          fingerprint,
          reportId,
          status: 'IN_REVIEW',
          updatedAt: now,
        });

        for (const inst of insts) {
          tx.update(adminDb.collection('credit_installments').doc(inst.id), {
            status: 'en_revision',
            updatedAt: now,
          });
        }

        tx.set(adminDb.collection('finance_double_ledger').doc(`LED_REP_${reportId}`), {
          id: `LED_REP_${reportId}`,
          eventId: `EVT_REP_${reportId}`,
          eventType: 'PAYMENT_REPORTED',
          customerId: ownerUid,
          contractId: insts[0].contractId,
          installmentId: insts[0].id,
          paymentReportId: reportId,
          debitAccount: 'PAGO_REPORTADO_PENDIENTE',
          creditAccount: 'CONTRA_PAGO_REPORTADO',
          amountUsdCents: expectedAmountUsdCents,
          amountVesCents: Number(reportedAmountVesCents),
          bcvRateSnapshot: latestBcv.rate,
          description: `Pago múltiple (${insts.length} cuotas) en revisión ref. ${referenceNumber}`,
          actorUid: req.albaAuth.uid,
          createdAt: now,
        });

        return reportDoc;
      });

      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error enviando reporte múltiple.' });
    }
  });

  // 9. Scheduled / On-demand internal collections reminder runner (idempotent per day, skips paid items)
  router.post('/collections/run-reminders', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Permiso denegado.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const now = new Date().toISOString();
      const todayIso = now.slice(0, 10);
      const todayMs = new Date(`${todayIso}T00:00:00Z`).getTime();

      const instSnap = await adminDb.collection('credit_installments').get();
      let sentCount = 0;
      let skippedCount = 0;
      const triggerOffsets = new Set([-3, -1, 0, 3, 7]);

      for (const docSnap of instSnap.docs) {
        const inst = docSnap.data();
        if (inst.status === 'pagada' || Number(inst.remainingUsdCents || 0) <= 0) {
          skippedCount += 1;
          continue;
        }
        const dueMs = new Date(`${inst.dueDate}T00:00:00Z`).getTime();
        const diffDays = Math.round((todayMs - dueMs) / 86400000); // negative = before due, positive = overdue
        if (!triggerOffsets.has(diffDays)) {
          skippedCount += 1;
          continue;
        }

        const notifId = `REM_${docSnap.id}_${todayIso}`;
        const notifRef = adminDb.collection('notifications').doc(notifId);
        const existing = await notifRef.get();
        if (existing.exists) {
          skippedCount += 1;
          continue;
        }

        const stageLabel =
          diffDays === -3
            ? 'Recordatorio: vence en 3 días'
            : diffDays === -1
              ? 'Tu cuota vence mañana'
              : diffDays === 0
                ? 'Tu cuota vence hoy'
                : `Cuota con ${diffDays} días de retraso`;

        await notifRef.set({
          recipientUid: inst.customerId,
          title: stageLabel,
          body: `Cuota ${inst.installmentNumber}/${inst.totalInstallments} por $${(inst.remainingUsdCents / 100).toFixed(2)} USD (vence ${inst.dueDate}).`,
          category: diffDays > 0 ? 'mora' : 'recordatorio',
          read: false,
          createdAt: now,
        });
        sentCount += 1;
      }

      res.json({ sentCount, skippedCount, evaluatedAt: now });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error ejecutando recordatorios.' });
    }
  });

  // 10. Bank statement CSV import & suggested matches (NEVER auto-confirms payments)
  router.post('/bank-reconciliation/import', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el propietario puede importar extractos bancarios.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { rows } = req.body || {};
      if (!Array.isArray(rows) || rows.length === 0 || rows.length > 500) {
        res.status(400).json({ error: 'Debes enviar entre 1 y 500 movimientos del extracto.' });
        return;
      }

      const reportsSnap = await adminDb.collection('payment_reports').get();
      const openReports = reportsSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.status === 'PENDING' || r.status === 'IN_REVIEW');

      const now = new Date().toISOString();
      let importedCount = 0;
      let suggestedMatches = 0;

      for (const row of rows) {
        const refClean = String(row.reference || '').trim().toUpperCase();
        const amountVesCents = Math.round(Number(row.amountVesCents) || 0);
        if (!refClean || amountVesCents <= 0) continue;

        const match = openReports.find(
          (r) =>
            String(r.referenceNumber || '').trim().toUpperCase() === refClean ||
            (Math.abs(Number(r.reportedAmountVesCents || 0) - amountVesCents) <= 50 &&
              String(r.paymentDate || '') === String(row.date || ''))
        );
        if (match) suggestedMatches += 1;

        await adminDb.collection('bank_statement_lines').add({
          date: String(row.date || now.slice(0, 10)),
          reference: refClean,
          amountVesCents,
          description: String(row.description || '').slice(0, 200),
          suggestedReportId: match ? match.id : null,
          linkedReportId: null,
          status: 'pendiente',
          importedBy: req.albaAuth.uid,
          createdAt: now,
        });
        importedCount += 1;
      }

      res.status(201).json({ importedCount, suggestedMatches });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error importando extracto.' });
    }
  });

  // 11. Rule 1B-A Protection 2: Gym monthly bonus budget status (10% of previous month's real income, stored in bonus_monthly_budgets/{YYYY-MM})
  async function computeMonthlyBonusBudget(adminDb, rules) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date());
    const curYm = today.slice(0, 7);
    const [y, m] = curYm.split('-').map(Number);
    const prevDate = new Date(Date.UTC(y, m - 2, 1));
    const prevYm = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;

    const [budgetDocSnap, cfgSnap, ledgerSnap, fiadoPaySnap, contractsSnap] = await Promise.all([
      adminDb.collection('bonus_monthly_budgets').doc(curYm).get(),
      adminDb.collection('gym_credit_config').doc('default').get(),
      adminDb.collection('alba_finance_ledger').get(),
      adminDb.collection('fiado_payments').get(),
      adminDb.collection('credit_contracts').get(),
    ]);

    let prevMonthIncomeCents = 0;
    ledgerSnap.docs.forEach((d) => {
      const e = d.data();
      if (e.type === 'income' && String(e.date || e.createdAt || '').startsWith(prevYm)) {
        prevMonthIncomeCents += Math.round(Number(e.amount || 0) * 100);
      }
    });
    fiadoPaySnap.docs.forEach((d) => {
      const p = d.data();
      if (String(p.createdAt || '').startsWith(prevYm)) {
        prevMonthIncomeCents += Math.round(Number(p.amount || 0) * 100);
      }
    });

    const budgetPct = Number(rules?.monthlyBonusBudgetPercent ?? 10);
    let monthlyBudgetCents = 0;
    if (prevMonthIncomeCents > 0) {
      monthlyBudgetCents = Math.floor((prevMonthIncomeCents * budgetPct) / 100);
    } else if (typeof rules?.initialMonthlyBonusBudgetCents === 'number' && rules.initialMonthlyBonusBudgetCents > 0) {
      monthlyBudgetCents = Math.round(rules.initialMonthlyBonusBudgetCents);
    } else {
      const avgIncomeUsd = cfgSnap.exists ? Number(cfgSnap.data().avgMonthlyIncome || 180) : 180;
      monthlyBudgetCents = Math.floor((Math.round(avgIncomeUsd * 100) * budgetPct) / 100);
    }

    let usedThisMonthCents = 0;
    let reservedThisMonthCents = 0;
    if (budgetDocSnap.exists) {
      const b = budgetDocSnap.data();
      usedThisMonthCents = Math.max(0, Number(b.usedCents || 0));
      reservedThisMonthCents = Math.max(0, Number(b.reservedCents || 0));
    } else {
      contractsSnap.docs.forEach((d) => {
        const c = d.data();
        if (String(c.createdAt || '').startsWith(curYm)) {
          usedThisMonthCents += Math.max(0, Number(c.bonusAppliedCents || 0));
        }
      });
    }

    const committedCents = usedThisMonthCents + reservedThisMonthCents;
    const remainingBudgetCents = Math.max(0, monthlyBudgetCents - committedCents);
    return {
      month: curYm,
      prevMonthIncomeCents,
      budgetPercent: budgetPct,
      monthlyBudgetCents,
      usedThisMonthCents,
      reservedThisMonthCents,
      remainingBudgetCents,
      budgetExhausted: remainingBudgetCents <= 0,
    };
  }

  router.get('/bonus/budget-status', async (_req, res) => {
    try {
      const { adminDb } = resolveServices();
      const rules = await getActiveRuleVersion(adminDb);
      const status = await computeMonthlyBonusBudget(adminDb, rules);
      res.json(status);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error consultando presupuesto de bonos.' });
    }
  });

  // 12. Rule 1B-A: Client submits credit request -> backend atomically reserves bonusReservedCents on profile + bonus_monthly_budgets/{YYYY-MM}
  router.post('/credit-requests', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const {
        serviceModality,
        servicePeriodKey,
        installmentCount,
        dueDates,
        estimatedTotalUsdCents,
        bonusReservedCents = 0,
        contractAccepted = false,
      } = req.body || {};

      const customerId = req.albaAuth.uid;
      if (serviceModality === 'sesion') {
        res.status(400).json({ error: 'La sesión es solo de contado y no admite financiamiento.' });
        return;
      }
      if (!['semana', 'mensualidad'].includes(serviceModality)) {
        res.status(400).json({ error: 'Modalidad de servicio inválida (use mensualidad o semana).' });
        return;
      }
      const todayIso = caracasTodayIso();
      let fixedDueDates;
      try {
        fixedDueDates = computeServerFixedDueDates(serviceModality, Number(installmentCount), todayIso);
      } catch (e) {
        res.status(400).json({ error: e instanceof Error ? e.message : 'Plan de cuotas inválido.' });
        return;
      }

      const rules = await getActiveRuleVersion(adminDb);
      const budgetBase = await computeMonthlyBonusBudget(adminDb, rules);
      const curYm = budgetBase.month;
      const now = new Date().toISOString();

      // Pre-lending checks outside transaction (contracts & overdue installments)
      const [allContractsSnap, allInstSnap, compCfgSnap] = await Promise.all([
        adminDb.collection('credit_contracts').get(),
        adminDb.collection('credit_installments').get(),
        adminDb.collection('gym_credit_config').doc('compliance').get(),
      ]);
      const compCfg = compCfgSnap.exists ? compCfgSnap.data() : {};
      const bronzeMaxActive = Math.max(1, Number(compCfg.bronzeMaxActiveCredits ?? 1));
      const bronzeFirstUpfront = compCfg.bronzeRequiresFirstInstallmentUpfront ?? true;

      const activeContractsCount = allContractsSnap.docs.filter((d) => {
        const c = d.data();
        return c.customerId === customerId && c.status !== 'saldado' && c.status !== 'cancelado' && Number(c.remainingUsdCents || 0) > 0;
      }).length;
      const overdueCount = allInstSnap.docs.filter((d) => {
        const i = d.data();
        return i.customerId === customerId && i.status !== 'pagada' && Number(i.remainingUsdCents || 0) > 0 && String(i.dueDate || '').slice(0, 10) < todayIso;
      }).length;

      const out = await adminDb.runTransaction(async (tx) => {
        const userRef = adminDb.collection('users').doc(customerId);
        const userSnap = await tx.get(userRef);
        const user = userSnap.exists ? userSnap.data() : null;
        if (!user || user.verificationStatus !== 'aprobado') {
          throw new Error('Tu identidad (KYC) debe estar aprobada antes de solicitar crédito.');
        }
        if (!user.termsAccepted && !contractAccepted) {
          throw new Error('Debes aceptar el contrato y las reglas de cumplimiento antes de solicitar crédito.');
        }
        if (!user.termsAccepted && contractAccepted) {
          tx.update(userRef, { termsAccepted: true, termsAcceptedAt: now });
        }
        if (overdueCount > 0) {
          throw new Error('Tienes cuotas vencidas. Ponte al día antes de solicitar un nuevo crédito.');
        }

        const profileRef = adminDb.collection('credit_profiles').doc(customerId);
        const budgetRef = adminDb.collection('bonus_monthly_budgets').doc(curYm);
        const [profileSnap, budgetSnap] = await Promise.all([tx.get(profileRef), tx.get(budgetRef)]);

        const baseBonus = rules.tiers.bronce.creditLimitCents;
        const profile = profileSnap.exists
          ? profileSnap.data()
          : {
              customerId,
              customerName: user.fullName || req.albaAuth.email,
              customerEmail: user.email || req.albaAuth.email,
              tierId: 'bronce',
              points: 0,
              creditLimitCents: baseBonus,
              usedCreditCents: 0,
              availableCreditCents: baseBonus,
              bonusBalanceCents: baseBonus,
              bonusReservedCents: 0,
              paidSinceDepletedCents: 0,
              grantedTiers: ['bronce'],
              status: 'activo',
              punctualPayments: 0,
              onTimeStreak: 0,
              latePayments: 0,
              completedCredits: 0,
              gymAccessStatus: 'al_dia',
              cashOnly: false,
              lastReviewedAt: now,
            };

        if (profile.cashOnly) {
          throw new Error('Tu cuenta está en modalidad solo contado. Contacta a administración.');
        }
        if (profile.status === 'suspendido' || profile.status === 'bloqueado') {
          throw new Error('Tu línea de crédito está suspendida actualmente.');
        }
        if (profile.tierId === 'bronce' && activeContractsCount >= bronzeMaxActive) {
          throw new Error(`En nivel Bronce solo puedes tener ${bronzeMaxActive} crédito activo a la vez.`);
        }

        const bDoc = budgetSnap.exists
          ? budgetSnap.data()
          : {
              month: curYm,
              budgetCents: budgetBase.monthlyBudgetCents,
              reservedCents: 0,
              usedCents: budgetBase.usedThisMonthCents,
            };
        const liveBudgetCents = Math.max(Number(bDoc.budgetCents || 0), budgetBase.monthlyBudgetCents);
        const liveRemaining = Math.max(0, liveBudgetCents - Number(bDoc.usedCents || 0) - Number(bDoc.reservedCents || 0));

        const rawBonus =
          typeof profile.bonusBalanceCents === 'number' ? profile.bonusBalanceCents : profile.creditLimitCents ?? baseBonus;
        const curReserved = Math.max(0, Number(profile.bonusReservedCents || 0));
        const availBonus = Math.max(0, rawBonus - curReserved);
        const requestedBonus = Math.max(0, Math.round(Number(bonusReservedCents || 0)));

        // Server ALWAYS computes price, bonus cap, down payment, financed principal, and surcharge in integer cents
        const cashPriceCents = SERVER_SERVICE_CASH_PRICES_CENTS[serviceModality] || 1800;
        const maxBy50 = Math.floor((cashPriceCents * (rules.bonusMaxCoveragePercent ?? 50)) / 100);
        const effectiveReserve = Math.min(requestedBonus, availBonus, maxBy50, liveRemaining);
        const tierId = profile.tierId || 'bronce';
        const dpPlan = computeServerDownPaymentPlan(cashPriceCents, effectiveReserve, tierId, installmentCount, rules);

        const reqRef = adminDb.collection('credit_requests').doc();
        const requestDoc = {
          customerId,
          customerName: user.fullName || req.albaAuth.email,
          tierId,
          serviceModality,
          servicePeriodKey: String(servicePeriodKey || ''),
          installmentCount,
          dueDates: fixedDueDates,
          cashPriceCents: dpPlan.cashPriceCents,
          bonusReservedCents: dpPlan.bonusAppliedCents,
          netAfterBonusCents: dpPlan.netAfterBonusCents,
          downPaymentPercent: dpPlan.downPaymentPercent,
          downPaymentCents: dpPlan.downPaymentCents,
          financedPrincipalCents: dpPlan.financedPrincipalCents,
          financingFeeBps: dpPlan.financingFeeBps,
          financingFeeCents: dpPlan.financingFeeCents,
          totalFinancedCents: dpPlan.totalFinancedCents,
          estimatedTotalUsdCents: dpPlan.totalCustomerPayableCents,
          status: 'pendiente',
          createdAt: now,
        };
        tx.set(reqRef, requestDoc);

        if (dpPlan.bonusAppliedCents > 0) {
          tx.set(profileRef, {
            ...profile,
            bonusBalanceCents: rawBonus,
            bonusReservedCents: curReserved + dpPlan.bonusAppliedCents,
            availableCreditCents: Math.max(0, rawBonus - (curReserved + dpPlan.bonusAppliedCents)),
            lastReviewedAt: now,
          });
          tx.set(budgetRef, {
            month: curYm,
            budgetCents: liveBudgetCents,
            usedCents: Number(bDoc.usedCents || 0),
            reservedCents: Number(bDoc.reservedCents || 0) + dpPlan.bonusAppliedCents,
            updatedAt: now,
          });
          tx.set(adminDb.collection('bonus_events').doc(), {
            customerId,
            type: 'RESERVE',
            amountCents: dpPlan.bonusAppliedCents,
            requestId: reqRef.id,
            description: `Reserva de bono al solicitar crédito (${serviceModality})`,
            actorUid: customerId,
            createdAt: now,
          });
        }

        return { id: reqRef.id, ...requestDoc, budgetExhausted: requestedBonus > 0 && liveRemaining <= 0 };
      });

      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error creando solicitud de crédito.' });
    }
  });

  // 12B. Owner approves credit request -> transitions to 'pendiente_inicial' with 24h deadline ("Aprobado, paga tu inicial")
  router.post('/credit-requests/:requestId/approve', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede aprobar solicitudes de crédito.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { requestId } = req.params;
      const rules = await getActiveRuleVersion(adminDb);
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();

      const out = await adminDb.runTransaction(async (tx) => {
        const reqRef = adminDb.collection('credit_requests').doc(requestId);
        const reqSnap = await tx.get(reqRef);
        if (!reqSnap.exists) throw new Error('Solicitud de crédito no encontrada.');
        const reqDoc = reqSnap.data();
        if (reqDoc.status !== 'pendiente') {
          throw new Error(`La solicitud ya está en estado "${reqDoc.status}".`);
        }

        const profSnap = await tx.get(adminDb.collection('credit_profiles').doc(reqDoc.customerId));
        const tierId = (profSnap.exists ? profSnap.data().tierId : reqDoc.tierId) || 'bronce';
        const cashPriceCents =
          Number(reqDoc.cashPriceCents || 0) || SERVER_SERVICE_CASH_PRICES_CENTS[reqDoc.serviceModality] || 1800;
        const dpPlan = computeServerDownPaymentPlan(
          cashPriceCents,
          Number(reqDoc.bonusReservedCents || 0),
          tierId,
          Number(reqDoc.installmentCount || 1),
          rules
        );

        const patch = {
          tierId,
          cashPriceCents: dpPlan.cashPriceCents,
          netAfterBonusCents: dpPlan.netAfterBonusCents,
          downPaymentPercent: dpPlan.downPaymentPercent,
          downPaymentCents: dpPlan.downPaymentCents,
          financedPrincipalCents: dpPlan.financedPrincipalCents,
          financingFeeBps: dpPlan.financingFeeBps,
          financingFeeCents: dpPlan.financingFeeCents,
          totalFinancedCents: dpPlan.totalFinancedCents,
          estimatedTotalUsdCents: dpPlan.totalCustomerPayableCents,
          status: 'pendiente_inicial',
          approvedAt: now,
          approvedBy: req.albaAuth.uid,
          downPaymentExpiresAt: expiresAt,
        };
        tx.update(reqRef, patch);

        tx.set(adminDb.collection('notifications').doc(), {
          recipientUid: reqDoc.customerId,
          title: 'Aprobado, paga tu inicial',
          body: `Tu solicitud de ${reqDoc.serviceModality} fue aprobada. Paga tu inicial de $${(dpPlan.downPaymentCents / 100).toFixed(2)} USD (${dpPlan.downPaymentPercent}%) en las próximas 24 horas para activar tu crédito y acceso.`,
          category: 'inicial_pendiente',
          read: false,
          createdAt: now,
        });

        tx.set(adminDb.collection('audit_logs').doc(), {
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email,
          action: 'APPROVE_CREDIT_REQUEST_PENDING_INITIAL',
          targetId: requestId,
          details: `Solicitud aprobada esperando inicial $${(dpPlan.downPaymentCents / 100).toFixed(2)} (${dpPlan.downPaymentPercent}% · nivel ${tierId}). Vence ${expiresAt}.`,
          createdAt: now,
        });

        return { id: requestId, ...reqDoc, ...patch };
      });

      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error aprobando solicitud.' });
    }
  });

  // 12C. Helper & Endpoint: Expire credit requests in 'pendiente_inicial' past 24h (stops if 'inicial_en_revision')
  async function expireOverdueDownPayments(adminDb, nowIsoOverride = null) {
    const nowIso = nowIsoOverride || new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const snap = await adminDb.collection('credit_requests').get();
    let expiredCount = 0;

    for (const d of snap.docs) {
      const r = d.data();
      // 'inicial_en_revision' STOPS the 24h clock! Only expire 'pendiente_inicial'.
      if (r.status !== 'pendiente_inicial') continue;
      if (!r.downPaymentExpiresAt || Date.parse(r.downPaymentExpiresAt) > nowMs) continue;

      const curYm = nowIso.slice(0, 7);
      await adminDb.runTransaction(async (tx) => {
        const reqRef = adminDb.collection('credit_requests').doc(d.id);
        const freshSnap = await tx.get(reqRef);
        if (!freshSnap.exists) return;
        const fresh = freshSnap.data();
        if (fresh.status !== 'pendiente_inicial') return;

        const reserved = Math.max(0, Number(fresh.bonusReservedCents || 0));
        const profRef = adminDb.collection('credit_profiles').doc(fresh.customerId);
        const budgetRef = adminDb.collection('bonus_monthly_budgets').doc(curYm);
        const [profSnap, budgetSnap] = await Promise.all([tx.get(profRef), tx.get(budgetRef)]);

        tx.update(reqRef, {
          status: 'expirada',
          expiredAt: nowIso,
          rejectionReason: 'Venció el plazo de 24 horas sin reportar el pago de la inicial.',
        });

        if (reserved > 0 && profSnap.exists) {
          const p = profSnap.data();
          const nextRes = Math.max(0, Number(p.bonusReservedCents || 0) - reserved);
          const rawBonus = typeof p.bonusBalanceCents === 'number' ? p.bonusBalanceCents : p.creditLimitCents ?? 0;
          tx.update(profRef, {
            bonusReservedCents: nextRes,
            availableCreditCents: Math.max(0, rawBonus - nextRes),
            lastReviewedAt: nowIso,
          });
          if (budgetSnap.exists) {
            const b = budgetSnap.data();
            tx.update(budgetRef, {
              reservedCents: Math.max(0, Number(b.reservedCents || 0) - reserved),
              updatedAt: nowIso,
            });
          }
          tx.set(adminDb.collection('bonus_events').doc(), {
            customerId: fresh.customerId,
            type: 'RELEASE',
            amountCents: reserved,
            requestId: d.id,
            description: 'Bono devuelto por vencimiento de 24h sin pago de inicial',
            actorUid: 'system',
            createdAt: nowIso,
          });
        }

        tx.set(adminDb.collection('notifications').doc(), {
          recipientUid: fresh.customerId,
          title: 'Solicitud cancelada por vencimiento de 24 horas',
          body: 'No se reportó el pago de la inicial en 24 horas. La solicitud fue cancelada y tu bono reservado volvió a tu cuenta.',
          category: 'solicitud_expirada',
          read: false,
          createdAt: nowIso,
        });

        expiredCount += 1;
      });
    }

    return { expiredCount, checkedAt: nowIso };
  }

  router.post('/credit-requests/expire-overdue', async (req, res) => {
    const cronSecret = process.env.ALBA_CRON_SECRET || '';
    const hasSecret = Boolean(cronSecret && req.headers['x-cron-secret'] === cronSecret);
    if (!hasSecret && req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Permiso denegado.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const out = await expireOverdueDownPayments(adminDb, req.body?.nowIso || null);
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error expirando solicitudes vencidas.' });
    }
  });

  // 12D. Client reports payment for the mandatory down payment ("Inicial") -> stops 24h clock ('inicial_en_revision')
  router.post('/payments/report-downpayment', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const {
        creditRequestId,
        bankAccountId,
        originBank = '',
        referenceNumber,
        reportedAmountVesCents,
        paymentDate,
        receiptImageDataUrl = '',
        idempotencyKey,
      } = req.body || {};

      if (!creditRequestId || !bankAccountId || !referenceNumber || !paymentDate) {
        res.status(400).json({ error: 'Faltan campos obligatorios para reportar la inicial.' });
        return;
      }

      const bankSnap = await adminDb.collection('bank_accounts').doc(bankAccountId).get();
      if (!bankSnap.exists || bankSnap.data().active === false) {
        res.status(400).json({ error: 'El método de pago seleccionado no está activo.' });
        return;
      }
      const bankDoc = bankSnap.data();
      const isBinance = bankDoc.accountType === 'binance' || bankDoc.currency === 'USD';
      const normRef = String(referenceNumber).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      const digitCount = normRef.replace(/\D/g, '').length;
      if (isBinance ? normRef.length < 4 : digitCount < 4) {
        res.status(400).json({ error: isBinance ? 'El ID de orden Binance debe tener al menos 4 caracteres.' : 'La referencia debe tener al menos 4 dígitos.' });
        return;
      }
      if (!isBinance && String(originBank).trim().length < 2) {
        res.status(400).json({ error: 'Indica el banco desde el que pagaste.' });
        return;
      }

      const reportDateCaracas = caracasTodayIso();
      const dateFlag = evaluateServerPaymentDateFlag(paymentDate, reportDateCaracas);
      const latestBcv = isBinance ? null : await getLatestOfficialBcvRate(adminDb, reportDateCaracas);
      const bcv = isBinance
        ? { available: true, rate: 1, effectiveDate: reportDateCaracas }
        : latestBcv && Number(latestBcv.rate) > 0
          ? { available: true, rate: Number(latestBcv.rate), effectiveDate: latestBcv.effectiveDate || reportDateCaracas }
          : { available: false, rate: null, effectiveDate: null, warning: 'Tasa BCV no disponible.' };
      if (!isBinance && (!bcv.available || !bcv.rate)) {
        res.status(400).json({ error: bcv.warning || 'Tasa BCV no disponible.' });
        return;
      }

      const now = new Date().toISOString();
      const result = await adminDb.runTransaction(async (tx) => {
        const reqRef = adminDb.collection('credit_requests').doc(creditRequestId);
        const reqSnap = await tx.get(reqRef);
        if (!reqSnap.exists) throw new Error('Solicitud de crédito no encontrada.');
        const reqDoc = reqSnap.data();
        if (reqDoc.customerId !== req.albaAuth.uid && req.albaAuth.role !== 'owner') {
          throw new Error('No puedes reportar la inicial de otro cliente.');
        }
        if (reqDoc.status !== 'pendiente_inicial') {
          throw new Error(`Esta solicitud no espera inicial (estado actual: ${reqDoc.status}).`);
        }
        if (reqDoc.downPaymentExpiresAt && Date.parse(reqDoc.downPaymentExpiresAt) < Date.now()) {
          throw new Error('El plazo de 24 horas para pagar la inicial ya venció.');
        }

        const lockId = `REF_${normRef}`;
        const lockRef = adminDb.collection('payment_reference_locks').doc(lockId);
        const lockSnap = await tx.get(lockRef);
        if (lockSnap.exists && lockSnap.data()?.status !== 'REJECTED') {
          throw new Error(`La referencia ${normRef} ya fue registrada anteriormente.`);
        }

        const downPaymentCents = Math.round(Number(reqDoc.downPaymentCents || 0));
        const expectedVesCents = isBinance ? downPaymentCents : Math.round(downPaymentCents * bcv.rate);
        const reportedVes = Number.isFinite(Number(reportedAmountVesCents)) && Number(reportedAmountVesCents) > 0
          ? Math.round(Number(reportedAmountVesCents))
          : expectedVesCents;

        const reportRef = adminDb.collection('payment_reports').doc();
        const reportDoc = {
          id: reportRef.id,
          paymentKind: 'inicial',
          creditRequestId,
          customerId: reqDoc.customerId,
          customerName: reqDoc.customerName || req.albaAuth.email,
          contractId: 'INICIAL',
          installmentId: 'INICIAL',
          serviceModality: reqDoc.serviceModality,
          servicePeriodKey: reqDoc.servicePeriodKey,
          cashPriceUsdCents: reqDoc.cashPriceCents,
          bankAccountId,
          originBank: isBinance ? 'Binance Pay' : String(originBank).trim(),
          referenceNumber: normRef,
          reportedAmountVesCents: reportedVes,
          expectedAmountVesCents: expectedVesCents,
          expectedAmountUsdCents: downPaymentCents,
          bonusAppliedCents: 0,
          appliedBcvRate: bcv.rate,
          appliedBcvEffectiveDate: bcv.effectiveDate,
          paymentDate,
          requiresManualDateReview: dateFlag.requiresManualDateReview,
          dateFlagReason: dateFlag.dateFlagReason,
          receiptImageDataUrl: String(receiptImageDataUrl || ''),
          status: 'IN_REVIEW',
          idempotencyKey: String(idempotencyKey || `init_${creditRequestId}_${normRef}`),
          createdAt: now,
        };

        tx.set(lockRef, { referenceNumber: normRef, reportId: reportRef.id, customerId: reqDoc.customerId, createdAt: now });
        tx.set(reportRef, reportDoc);
        // Stop 24h clock immediately by transitioning to 'inicial_en_revision'
        tx.update(reqRef, {
          status: 'inicial_en_revision',
          downPaymentReportId: reportRef.id,
          downPaymentReportedAt: now,
        });
        // Unified ledger pending confirmation entry
        tx.set(adminDb.collection('alba_finance_ledger').doc(`MOV_REP_${reportRef.id}`), {
          id: `MOV_REP_${reportRef.id}`,
          kind: 'ingreso',
          origin: 'contado_app',
          category: 'Inicial Alba Credit',
          serviceModality: reqDoc.serviceModality || null,
          customerId: reqDoc.customerId,
          customerName: reqDoc.customerName || 'Cliente',
          contractId: 'INICIAL',
          paymentReportId: reportRef.id,
          method: isBinance ? 'Binance Pay' : String(originBank).trim(),
          amount: Number((downPaymentCents / 100).toFixed(2)),
          amountUsdCents: downPaymentCents,
          amountVesCents: reportedVes,
          bcvRate: bcv.rate,
          capitalUsdCents: downPaymentCents,
          surchargeUsdCents: 0,
          lateFeeUsdCents: 0,
          bonusDiscountUsdCents: 0,
          status: 'por_confirmar',
          date: paymentDate,
          description: `Inicial (${reqDoc.downPaymentPercent}%) · ${reqDoc.customerName} · Ref. ${normRef}`,
          createdBy: req.albaAuth.uid,
          createdAt: now,
        });

        return reportDoc;
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error reportando inicial.' });
    }
  });

  // 13. Rule 1B-A: Owner/Staff rejects credit request -> atomically releases bonusReservedCents on profile + bonus_monthly_budgets
  router.post('/credit-requests/:requestId/reject', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Permiso denegado.' });
      return;
    }
    const { reason } = req.body || {};
    if (!reason || String(reason).trim().length < 4) {
      res.status(400).json({ error: 'Debes indicar un motivo claro para rechazar la solicitud.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { requestId } = req.params;
      const now = new Date().toISOString();

      await adminDb.runTransaction(async (tx) => {
        const reqRef = adminDb.collection('credit_requests').doc(requestId);
        const reqSnap = await tx.get(reqRef);
        if (!reqSnap.exists) throw new Error('Solicitud no encontrada.');
        const data = reqSnap.data();
        if (data.status !== 'pendiente') throw new Error('La solicitud ya fue procesada.');

        const reserved = Math.max(0, Number(data.bonusReservedCents || 0));
        if (reserved > 0) {
          const profileRef = adminDb.collection('credit_profiles').doc(data.customerId);
          const reqMonth = String(data.createdAt || now).slice(0, 7);
          const budgetRef = adminDb.collection('bonus_monthly_budgets').doc(reqMonth);
          const [profileSnap, budgetSnap] = await Promise.all([tx.get(profileRef), tx.get(budgetRef)]);
          if (profileSnap.exists) {
            const p = profileSnap.data();
            const nextReserved = Math.max(0, Number(p.bonusReservedCents || 0) - reserved);
            const rawBonus = typeof p.bonusBalanceCents === 'number' ? p.bonusBalanceCents : p.creditLimitCents ?? 0;
            tx.update(profileRef, {
              bonusReservedCents: nextReserved,
              availableCreditCents: Math.max(0, rawBonus - nextReserved),
              lastReviewedAt: now,
            });
          }
          if (budgetSnap.exists) {
            const b = budgetSnap.data();
            tx.update(budgetRef, {
              reservedCents: Math.max(0, Number(b.reservedCents || 0) - reserved),
              updatedAt: now,
            });
          }
          tx.set(adminDb.collection('bonus_events').doc(), {
            customerId: data.customerId,
            type: 'RELEASE',
            amountCents: reserved,
            requestId,
            description: `Devolución de bono reservado por solicitud rechazada (${String(reason).trim()})`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
        }

        tx.update(reqRef, {
          status: 'rechazada',
          rejectionReason: String(reason).trim(),
          reviewedBy: req.albaAuth.uid,
          reviewedAt: now,
        });

        tx.set(adminDb.collection('notifications').doc(), {
          recipientUid: data.customerId,
          title: 'Solicitud de crédito rechazada',
          body: `Tu solicitud fue rechazada (${String(reason).trim()}).${reserved > 0 ? ` Tu bono reservado de $${(reserved / 100).toFixed(2)} fue devuelto automáticamente.` : ''}`,
          category: 'credito_rechazado',
          read: false,
          createdAt: now,
        });
      });

      res.json({ status: 'rechazada' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error rechazando solicitud.' });
    }
  });

  // 14. Rule 1B-D: Cash sale ("venta de contado") awards 1 pt per $1 real cash paid, tracks paidSinceDepletedCents & auto-recalculates level
  router.post('/sales/cash', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Solo personal autorizado puede registrar ventas de contado.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const {
        customerId,
        serviceName,
        serviceModality: rawCashModality,
        amountUsdCents,
        paymentMethod = 'efectivo',
        offerId: rawCashOfferId,
        customAmountMode = false,
        customReason = '',
      } = req.body || {};
      const cleanOfferId = rawCashOfferId ? String(rawCashOfferId).trim() : null;
      let cents = Math.round(Number(amountUsdCents || 0));
      if (!customerId || (!cleanOfferId && (!Number.isFinite(cents) || cents <= 0))) {
        res.status(400).json({ error: 'Cliente y monto válido son obligatorios.' });
        return;
      }

      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const now = new Date().toISOString();

      // Caja "Otro monto": exige motivo obligatorio y queda PENDIENTE de aprobación del dueño antes de activar días
      if (customAmountMode) {
        const cleanReason = String(customReason || '').trim();
        if (cleanReason.length < 4) {
          res.status(400).json({ error: '«Otro monto» exige un motivo obligatorio (mínimo 4 caracteres).' });
          return;
        }
        const userSnap = await adminDb.collection('users').doc(customerId).get();
        if (!userSnap.exists) {
          res.status(404).json({ error: 'Cliente no encontrado.' });
          return;
        }
        const u = userSnap.data() || {};
        const modLower = String(rawCashModality || serviceName || '').toLowerCase();
        const resolvedMod = modLower.includes('mensual')
          ? 'mensualidad'
          : modLower.includes('seman')
            ? 'semana'
            : 'sesion';
        const reportId = `CASH_CUSTOM_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        const reportDoc = {
          id: reportId,
          paymentKind: 'contado',
          isCustomCashAmount: true,
          customAmountReason: cleanReason,
          customerId,
          customerName: u.fullName || u.email || 'Cliente',
          contractId: 'CONTADO',
          installmentId: 'CONTADO',
          serviceModality: resolvedMod,
          servicePeriodKey: `CUSTOM-${serverTodayCaracas}`,
          cashPriceUsdCents: cents,
          bonusAppliedCents: 0,
          bankAccountId: 'CAJA',
          originBank: `Caja (${paymentMethod})`,
          referenceNumber: reportId,
          referenceFingerprint: `CAJA:${reportId}`,
          reportedAmountVesCents: 0,
          expectedAmountVesCents: 0,
          expectedAmountUsdCents: cents,
          appliedBcvRate: 1,
          appliedBcvEffectiveDate: serverTodayCaracas,
          paymentDate: serverTodayCaracas,
          receiptImageDataUrl: '',
          status: 'PENDING',
          registeredByStaffUid: req.albaAuth.uid,
          registeredByStaffEmail: req.albaAuth.email || '',
          createdAt: now,
        };
        await adminDb.collection('payment_reports').doc(reportId).set(reportDoc);
        await adminDb.collection('alba_finance_ledger').doc(`MOV_REP_${reportId}`).set({
          id: `MOV_REP_${reportId}`,
          kind: 'ingreso',
          origin: 'contado_caja',
          category: 'Precio especial (por aprobar)',
          serviceModality: resolvedMod,
          customerId,
          customerName: reportDoc.customerName,
          paymentReportId: reportId,
          method: paymentMethod,
          amount: Number((cents / 100).toFixed(2)),
          amountUsdCents: cents,
          status: 'por_confirmar',
          date: serverTodayCaracas,
          description: `Otro monto en caja ($${(cents / 100).toFixed(2)}) · Motivo: ${cleanReason}`,
          createdBy: req.albaAuth.uid,
          createdAt: now,
        });
        res.status(202).json({
          pendingOwnerApproval: true,
          reportId,
          status: 'PENDING',
          message: 'Registrado con otro monto. Queda pendiente de aprobación del dueño antes de activar días.',
        });
        return;
      }

      const [rules, closedConfig] = await Promise.all([
        getActiveRuleVersion(adminDb),
        getGymClosedConfig(adminDb),
      ]);

      const out = await adminDb.runTransaction(async (tx) => {
        const userSnap = await tx.get(adminDb.collection('users').doc(customerId));
        if (!userSnap.exists) throw new Error('Cliente no encontrado.');
        const user = userSnap.data();

        const profileRef = adminDb.collection('credit_profiles').doc(customerId);
        const offerRef = cleanOfferId ? adminDb.collection('special_offers').doc(cleanOfferId) : null;
        const usageRef = cleanOfferId ? adminDb.collection('offer_usages').doc(`${cleanOfferId}_${customerId}`) : null;
        const [profileSnap, offerSnap, usageSnap] = await Promise.all([
          tx.get(profileRef),
          offerRef ? tx.get(offerRef) : Promise.resolve(null),
          usageRef ? tx.get(usageRef) : Promise.resolve(null),
        ]);
        const baseBonus = rules.tiers.bronce.creditLimitCents;
        const profile = profileSnap.exists
          ? profileSnap.data()
          : {
              customerId,
              customerName: user.fullName || '',
              customerEmail: user.email || '',
              tierId: 'bronce',
              points: 0,
              creditLimitCents: baseBonus,
              usedCreditCents: 0,
              availableCreditCents: baseBonus,
              bonusBalanceCents: baseBonus,
              bonusReservedCents: 0,
              paidSinceDepletedCents: 0,
              grantedTiers: ['bronce'],
              status: 'activo',
              punctualPayments: 0,
              latePayments: 0,
              completedCredits: 0,
              pointsHistory: [],
              lastReviewedAt: now,
            };

        let appliedOffer = null;
        let cashUsageDoc = null;
        if (cleanOfferId) {
          if (!offerSnap?.exists) throw new Error('La oferta seleccionada no existe.');
          appliedOffer = { id: cleanOfferId, ...offerSnap.data() };
          cashUsageDoc = usageSnap?.exists
            ? usageSnap.data()
            : { offerId: cleanOfferId, customerId, usedCount: 0, reservedCount: 0 };
          validateSpecialOfferForCustomer({
            offer: appliedOffer,
            usageDoc: cashUsageDoc,
            customerId,
            tierId: profile.tierId || 'bronce',
            serverTodayCaracas,
          });
          cents = Math.max(1, Math.round(Number(appliedOffer.specialPriceUsdCents || 0)));
        }

        const ptsEarned = Math.round((cents / 100) * 0.5 * 100) / 100; // Contado: 0.5 pts por $1 real, conserva decimales
        const prevTier = profile.tierId || 'bronce';
        const curBonus =
          typeof profile.bonusBalanceCents === 'number'
            ? profile.bonusBalanceCents
            : profile.creditLimitCents ?? rules.tiers[prevTier]?.creditLimitCents ?? baseBonus;
        const prevGranted = Array.isArray(profile.grantedTiers) ? [...profile.grantedTiers] : [prevTier];
        let nextDepletedAt = profile.bonusDepletedAt || null;
        let nextPaidSinceDepleted = Math.max(0, Number(profile.paidSinceDepletedCents || 0));
        if (curBonus === 0 && nextDepletedAt && cents > 0) {
          nextPaidSinceDepleted += cents;
        }

        const draftProfile = {
          ...profile,
          points: Math.round(Math.max(0, Number(profile.points || 0) + ptsEarned) * 100) / 100,
          punctualPayments: Number(profile.punctualPayments || 0) + 1,
          paidSinceDepletedCents: nextPaidSinceDepleted,
          grantedTiers: prevGranted,
          lastReviewedAt: now,
        };
        const nextTier = evaluateTierProgression(draftProfile, rules);
        const TIER_SEQ = ['bronce', 'plata', 'oro', 'platino'];
        const upgraded = TIER_SEQ.indexOf(nextTier) > TIER_SEQ.indexOf(prevTier);
        const newTierBonus = rules.tiers[nextTier]?.creditLimitCents ?? curBonus;

        let nextBonus = curBonus;
        const nextGranted = [...prevGranted];
        if (upgraded && !nextGranted.includes(nextTier)) {
          nextBonus = Math.max(curBonus, newTierBonus);
          nextGranted.push(nextTier);
          if (nextBonus > 0) {
            nextDepletedAt = null;
            nextPaidSinceDepleted = 0;
          }
          tx.set(adminDb.collection('bonus_events').doc(), {
            customerId,
            type: 'GRANT',
            amountCents: nextBonus,
            tierId: nextTier,
            description: `Bono otorgado por subir a nivel ${nextTier.toUpperCase()} (venta contado)`,
            actorUid: req.albaAuth.uid,
            createdAt: now,
          });
        } else if (nextTier === 'platino' && nextBonus === 0 && nextDepletedAt) {
          const daysRequired = rules.platinumRegenDays ?? 180;
          const paidRequired = rules.platinumRegenMinPaidCents ?? 10800;
          const refillCents = rules.platinumRegenCents ?? 900;
          const daysElapsed = Math.floor((Date.now() - new Date(nextDepletedAt).getTime()) / 86400000);
          if (daysElapsed >= daysRequired && nextPaidSinceDepleted >= paidRequired) {
            nextBonus = refillCents;
            nextDepletedAt = null;
            nextPaidSinceDepleted = 0;
            tx.set(adminDb.collection('bonus_events').doc(), {
              customerId,
              type: 'PLATINUM_REFILL',
              amountCents: refillCents,
              tierId: 'platino',
              description: `Reintegro Platino ($${(refillCents / 100).toFixed(2)}) tras 6 meses y $108 pagados a tiempo`,
              actorUid: req.albaAuth.uid,
              createdAt: now,
            });
          }
        }

        const nextHistory = [
          ...(Array.isArray(profile.pointsHistory) ? profile.pointsHistory.slice(-19) : []),
          ...(ptsEarned > 0
            ? [{ delta: ptsEarned, reason: `Pago de contado (${serviceName || 'Servicio'})`, createdAt: now }]
            : []),
        ];

        const rawIdem = req.body?.idempotencyKey ? String(req.body.idempotencyKey).trim() : '';
        const saleId = rawIdem
          ? `POS_${crypto.createHash('sha256').update(`${customerId}:${rawIdem}`).digest('hex').slice(0, 12).toUpperCase()}`
          : `POS-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        const receiptId = saleId;
        const ledgerRef = adminDb.collection('alba_finance_ledger').doc(`MOV_CAJA_${saleId}`);
        const existingLedger = rawIdem ? await tx.get(ledgerRef) : null;
        if (existingLedger?.exists) {
          return {
            receiptId,
            pointsEarned: ptsEarned,
            tierId: nextTier,
            upgraded: false,
            bonusBalanceCents: curBonus,
            idempotent: true,
          };
        }

        const svcLower = String(serviceName || '').toLowerCase();
        const inferredModality = svcLower.includes('mensual')
          ? 'mensualidad'
          : svcLower.includes('seman')
            ? 'semana'
            : svcLower.includes('sesi')
              ? 'sesion'
              : null;
        const catLabel =
          inferredModality === 'mensualidad'
            ? 'Mensualidades'
            : inferredModality === 'semana'
              ? 'Pagos semanales'
              : inferredModality === 'sesion'
                ? 'Sesiones individuales'
                : 'Venta de contado';

        tx.set(adminDb.collection('fiado_payments').doc(saleId), {
          customerId,
          customerName: user.fullName || '',
          amount: Number((cents / 100).toFixed(2)),
          paymentMethod,
          receivedBy: req.albaAuth.uid,
          receivedByEmail: req.albaAuth.email,
          receiptId,
          notes: `Venta de contado: ${serviceName || 'Servicio'}`,
          createdAt: now,
        });

        tx.set(ledgerRef, {
          id: `MOV_CAJA_${saleId}`,
          kind: 'ingreso',
          origin: 'contado_caja',
          category: catLabel,
          serviceModality: inferredModality,
          customerId,
          customerName: user.fullName || 'Cliente',
          contractId: 'CONTADO',
          paymentReportId: null,
          method: String(paymentMethod || 'efectivo'),
          amount: Number((cents / 100).toFixed(2)),
          amountUsdCents: cents,
          amountVesCents: null,
          bcvRate: null,
          capitalUsdCents: cents,
          surchargeUsdCents: 0,
          lateFeeUsdCents: 0,
          bonusDiscountUsdCents: 0,
          status: 'pagado',
          date: serverTodayCaracas,
          description: `Venta contado caja · ${serviceName || 'Servicio'}${appliedOffer ? ` · Oferta: ${appliedOffer.name}` : ''} · ${user.fullName || ''} (${receiptId})`,
          ...(appliedOffer ? { offerId: appliedOffer.id, offerName: appliedOffer.name } : {}),
          createdBy: req.albaAuth.uid,
          createdAt: now,
        });

        const cashPlanModality = appliedOffer?.serviceModality || inferredModality;
        const nextMembershipCash = cashPlanModality
          ? applyMembershipActivation({
              existing: profile.membership || null,
              sourceId: saleId,
              sourceType: 'contado_caja',
              plan: cashPlanModality,
              serverTodayCaracas,
              config: closedConfig,
              customDurationDays: appliedOffer?.durationDays ? Number(appliedOffer.durationDays) : null,
              nowIso: now,
            }).membership
          : profile.membership || null;

        if (appliedOffer && usageRef && cashUsageDoc) {
          tx.set(usageRef, {
            offerId: appliedOffer.id,
            customerId,
            usedCount: Number(cashUsageDoc.usedCount || 0) + 1,
            reservedCount: Number(cashUsageDoc.reservedCount || 0),
            updatedAt: now,
          });
          if (offerRef) {
            tx.update(offerRef, {
              totalUsesCount: Number(appliedOffer.totalUsesCount || 0) + 1,
              updatedAt: now,
            });
          }
        }

        tx.set(profileRef, {
          ...draftProfile,
          tierId: nextTier,
          creditLimitCents: newTierBonus,
          bonusBalanceCents: nextBonus,
          bonusDepletedAt: nextDepletedAt,
          paidSinceDepletedCents: nextPaidSinceDepleted,
          grantedTiers: nextGranted,
          availableCreditCents: Math.max(0, nextBonus - Number(profile.bonusReservedCents || 0)),
          pointsHistory: nextHistory,
          ...(nextMembershipCash ? { membership: nextMembershipCash } : {}),
        });

        if (upgraded) {
          tx.set(adminDb.collection('notifications').doc(), {
            recipientUid: customerId,
            title: `¡Subiste a nivel ${nextTier.toUpperCase()}!`,
            body: `Por tus pagos puntuales subiste a ${nextTier.toUpperCase()} con bono de regalo de $${(nextBonus / 100).toFixed(2)} USD.`,
            category: 'subida_nivel',
            read: false,
            createdAt: now,
          });
        }

        return { receiptId, pointsEarned: ptsEarned, tierId: nextTier, upgraded, bonusBalanceCents: nextBonus };
      });

      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error registrando venta de contado.' });
    }
  });

  // 15. Motor Financiero: Immutable expense registration (+ optional monthly recurring template)
  router.post('/finance/expenses', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede registrar gastos.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const {
        amountUsdCents,
        category,
        method = 'Efectivo USD',
        date,
        description = '',
        receiptImageDataUrl = '',
        recurringMonthly = false,
        idempotencyKey = '',
      } = req.body || {};
      const cents = Math.round(Number(amountUsdCents || 0));
      if (!Number.isFinite(cents) || cents <= 0) {
        res.status(400).json({ error: 'El monto del gasto debe ser mayor a $0.' });
        return;
      }
      if (!category || String(category).trim().length < 2) {
        res.status(400).json({ error: 'Selecciona o escribe una categoría de gasto.' });
        return;
      }
      const expDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : caracasTodayIso();
      const now = new Date().toISOString();
      const expId = idempotencyKey
        ? `MOV_GASTO_${crypto.createHash('sha256').update(String(idempotencyKey)).digest('hex').slice(0, 14)}`
        : `MOV_GASTO_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

      const docData = await adminDb.runTransaction(async (tx) => {
        const ref = adminDb.collection('alba_finance_ledger').doc(expId);
        const existing = await tx.get(ref);
        if (existing.exists) return existing.data();

        const entry = {
          id: expId,
          kind: 'gasto',
          origin: 'gasto',
          category: String(category).trim(),
          serviceModality: null,
          customerId: null,
          customerName: null,
          contractId: null,
          paymentReportId: null,
          method: String(method || 'Efectivo USD').trim(),
          amount: Number((cents / 100).toFixed(2)),
          amountUsdCents: cents,
          amountVesCents: null,
          bcvRate: null,
          capitalUsdCents: 0,
          surchargeUsdCents: 0,
          lateFeeUsdCents: 0,
          bonusDiscountUsdCents: 0,
          status: 'pagado',
          date: expDate,
          description: String(description || category).trim(),
          receiptImageDataUrl: String(receiptImageDataUrl || '').slice(0, 350000) || null,
          recurringMonthly: Boolean(recurringMonthly),
          createdBy: req.albaAuth.uid,
          createdAt: now,
        };
        tx.set(ref, entry);

        if (recurringMonthly) {
          const dayOfMonth = Math.min(28, Math.max(1, Number(expDate.slice(8, 10)) || 1));
          const recId = `REC_${crypto.createHash('sha256').update(`${category}:${cents}:${dayOfMonth}`).digest('hex').slice(0, 12)}`;
          tx.set(adminDb.collection('recurring_expenses').doc(recId), {
            id: recId,
            category: entry.category,
            method: entry.method,
            amountUsdCents: cents,
            description: entry.description,
            dayOfMonth,
            lastGeneratedMonth: expDate.slice(0, 7),
            active: true,
            createdBy: req.albaAuth.uid,
            createdAt: now,
          });
        }

        tx.set(adminDb.collection('audit_logs').doc(), {
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email,
          action: 'CREATE_EXPENSE',
          targetId: expId,
          details: `Gasto $${(cents / 100).toFixed(2)} USD (${entry.category} · ${entry.method})`,
          createdAt: now,
        });
        return entry;
      });

      res.status(201).json(docData);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error registrando gasto.' });
    }
  });

  // 16. Motor Financiero: Reverse any paid ledger entry (never edits or deletes original)
  router.post('/finance/ledger/:entryId/reverse', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede reversar movimientos.' });
      return;
    }
    const { reason } = req.body || {};
    if (!reason || String(reason).trim().length < 6) {
      res.status(400).json({ error: 'El reverso exige un motivo claro (mínimo 6 caracteres).' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { entryId } = req.params;
      const closedConfig = await getGymClosedConfig(adminDb);
      const now = new Date().toISOString();

      const revEntry = await adminDb.runTransaction(async (tx) => {
        const origRef = adminDb.collection('alba_finance_ledger').doc(entryId);
        const revId = `MOV_REV_LED_${entryId}`;
        const revRef = adminDb.collection('alba_finance_ledger').doc(revId);
        const [origSnap, revSnap] = await Promise.all([tx.get(origRef), tx.get(revRef)]);
        if (!origSnap.exists) throw new Error('Movimiento no encontrado.');
        if (revSnap.exists) throw new Error('Este movimiento ya fue reversado anteriormente.');
        const orig = origSnap.data();
        if (orig.status !== 'pagado') throw new Error('Solo se pueden reversar movimientos confirmados.');
        if (orig.kind === 'reverso') throw new Error('No se puede reversar un reverso.');

        const linkedSourceId =
          orig.paymentReportId ||
          (String(entryId).startsWith('MOV_CAJA_') ? String(entryId).slice('MOV_CAJA_'.length) : null) ||
          (orig.contractId && orig.contractId !== 'CONTADO' ? orig.contractId : null);
        const profRef = orig.customerId && linkedSourceId ? adminDb.collection('credit_profiles').doc(orig.customerId) : null;
        const profSnap = profRef ? await tx.get(profRef) : null;

        const cents =
          typeof orig.amountUsdCents === 'number'
            ? Math.round(orig.amountUsdCents)
            : Math.round(Number(orig.amount || 0) * 100);
        const entry = {
          id: revId,
          kind: 'reverso',
          origin: 'reverso',
          category: 'Reverso contable',
          serviceModality: orig.serviceModality || null,
          customerId: orig.customerId || null,
          customerName: orig.customerName || null,
          contractId: orig.contractId || null,
          paymentReportId: orig.paymentReportId || null,
          method: orig.method || 'Ajuste',
          amount: Number((cents / 100).toFixed(2)),
          amountUsdCents: cents,
          amountVesCents: orig.amountVesCents || null,
          bcvRate: orig.bcvRate || null,
          status: 'pagado',
          date: caracasTodayIso(),
          description: `Reverso (${orig.category}): ${String(reason).trim()}`,
          reversedEntryId: entryId,
          reversedKind: orig.kind === 'gasto' ? 'gasto' : 'ingreso',
          reversalReason: String(reason).trim(),
          createdBy: req.albaAuth.uid,
          createdAt: now,
        };
        tx.set(revRef, entry);
        if (profRef && profSnap?.exists && linkedSourceId) {
          const p = profSnap.data();
          const revMem = revertMembershipActivation({
            existing: p.membership || null,
            sourceId: linkedSourceId,
            reason: `Reverso movimiento ${entryId}: ${String(reason).trim()}`,
            serverTodayCaracas: caracasTodayIso(),
            config: closedConfig,
            nowIso: now,
          });
          if (revMem.reverted) {
            tx.update(profRef, { membership: revMem.membership ?? null, lastReviewedAt: now });
          }
        }
        tx.set(adminDb.collection('audit_logs').doc(), {
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email,
          action: 'REVERSE_LEDGER_ENTRY',
          targetId: entryId,
          details: `Reverso $${(cents / 100).toFixed(2)} USD · Motivo: ${String(reason).trim()}`,
          createdAt: now,
        });
        return entry;
      });

      res.status(201).json(revEntry);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error reversando movimiento.' });
    }
  });

  // 17. Motor Financiero: Server-computed summary + daily/monthly auto-snapshots
  router.get('/finance/summary', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede consultar el resumen financiero.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const todayIso = caracasTodayIso();
      const fromIso = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || ''))
        ? String(req.query.from)
        : `${todayIso.slice(0, 7)}-01`;
      const toIso = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || ''))
        ? String(req.query.to)
        : todayIso;

      const [ledgerSnap, contractsSnap, instSnap, legacySnap, distSnap, recSnap] = await Promise.all([
        adminDb.collection('alba_finance_ledger').get(),
        adminDb.collection('credit_contracts').get(),
        adminDb.collection('credit_installments').get(),
        adminDb.collection('fiado_accounts').get(),
        adminDb.collection('alba_finance_settings').doc('distribution').get(),
        adminDb.collection('recurring_expenses').get(),
      ]);

      const ledger = ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const dist = distSnap.exists
        ? distSnap.data()
        : { personalPercent: 50, gymPercent: 30, reservePercent: 20 };

      let cashInBoxCents = 0;
      let pendingConfirmCents = 0;
      let periodIncomeCents = 0;
      let periodExpenseCents = 0;
      let periodReversalCents = 0;

      for (const e of ledger) {
        const cents = typeof e.amountUsdCents === 'number' ? Math.round(e.amountUsdCents) : Math.round(Number(e.amount || 0) * 100);
        if (e.status === 'por_confirmar') {
          pendingConfirmCents += cents;
          continue;
        }
        if (e.status !== 'pagado') continue;
        const d = String(e.date || e.createdAt || '').slice(0, 10);
        const inRange = d >= fromIso && d <= toIso;
        if (e.kind === 'ingreso') {
          cashInBoxCents += cents;
          if (inRange) periodIncomeCents += cents;
        } else if (e.kind === 'gasto') {
          cashInBoxCents -= cents;
          if (inRange) periodExpenseCents += cents;
        } else if (e.kind === 'reverso') {
          if (e.reversedKind === 'gasto') {
            cashInBoxCents += cents;
            if (inRange) periodExpenseCents = Math.max(0, periodExpenseCents - cents);
          } else {
            cashInBoxCents -= cents;
            if (inRange) periodReversalCents += cents;
          }
        }
      }

      const periodNetCents = periodIncomeCents - periodExpenseCents - periodReversalCents;
      const now = new Date().toISOString();
      const monthlyRecurringCents = recSnap.docs
        .map((d) => d.data())
        .filter((r) => r.active !== false)
        .reduce((s, r) => s + Math.round(Number(r.amountUsdCents || 0)), 0);

      // Auto-persist daily & monthly summary snapshots
      await Promise.all([
        adminDb.collection('finance_summaries').doc(`daily_${todayIso}`).set({
          type: 'daily',
          date: todayIso,
          cashInBoxCents,
          pendingConfirmCents,
          periodIncomeCents: Math.max(0, periodIncomeCents - periodReversalCents),
          periodExpenseCents,
          periodNetCents,
          updatedAt: now,
        }),
        adminDb.collection('finance_summaries').doc(`monthly_${todayIso.slice(0, 7)}`).set({
          type: 'monthly',
          month: todayIso.slice(0, 7),
          cashInBoxCents,
          pendingConfirmCents,
          periodIncomeCents: Math.max(0, periodIncomeCents - periodReversalCents),
          periodExpenseCents,
          periodNetCents,
          updatedAt: now,
        }),
      ]);

      res.json({
        date: todayIso,
        from: fromIso,
        to: toIso,
        cashInBoxCents,
        pendingConfirmCents,
        periodIncomeCents: Math.max(0, periodIncomeCents - periodReversalCents),
        periodExpenseCents,
        periodReversalCents,
        periodNetCents,
        distribution: dist,
        monthlyRecurringCents,
        counts: {
          ledger: ledger.length,
          contracts: contractsSnap.size,
          installments: instSnap.size,
          legacyAccounts: legacySnap.size,
        },
        updatedAt: now,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error calculando resumen financiero.' });
    }
  });

  // 18. Motor Financiero: Historical Backfill (Preview BEFORE writing, then idempotent Apply)
  async function computeMissingBackfillEntries(adminDb) {
    const [ledgerSnap, reportsSnap, fiadoPaySnap] = await Promise.all([
      adminDb.collection('alba_finance_ledger').get(),
      adminDb.collection('payment_reports').get(),
      adminDb.collection('fiado_payments').get(),
    ]);
    const existingIds = new Set(ledgerSnap.docs.map((d) => d.id));
    const existingByReportId = new Set(
      ledgerSnap.docs.map((d) => d.data()?.paymentReportId).filter(Boolean)
    );
    const missing = [];

    for (const d of reportsSnap.docs) {
      const r = { id: d.id, ...d.data() };
      if (r.status !== 'CONFIRMED' && r.status !== 'PARTIAL') continue;
      const targetId = `MOV_REP_${r.id}`;
      if (existingIds.has(targetId) || existingIds.has(`INC_CASH_${r.id}`) || existingByReportId.has(r.id)) continue;
      const realCents = Math.max(
        0,
        Math.round(Number(r.confirmedUsdCents ?? r.expectedAmountUsdCents ?? 0)) -
          Math.round(Number(r.bonusAppliedCents || 0))
      );
      if (realCents <= 0) continue;
      const isContado = r.paymentKind === 'contado' || r.contractId === 'CONTADO';
      missing.push({
        id: targetId,
        kind: 'ingreso',
        origin: isContado ? 'contado_app' : 'cuota',
        category: isContado ? 'Pago de contado' : 'Cuota Alba Credit',
        serviceModality: r.serviceModality || null,
        customerId: r.customerId || null,
        customerName: r.customerName || 'Cliente',
        contractId: r.contractId || null,
        paymentReportId: r.id,
        method: r.originBank || 'Banco',
        amount: Number((realCents / 100).toFixed(2)),
        amountUsdCents: realCents,
        amountVesCents: Number(r.reportedAmountVesCents || 0) || null,
        bcvRate: Number(r.appliedBcvRate || 0) || null,
        capitalUsdCents: realCents,
        surchargeUsdCents: 0,
        lateFeeUsdCents: 0,
        bonusDiscountUsdCents: Math.round(Number(r.bonusAppliedCents || 0)),
        status: 'pagado',
        date: String(r.paymentDate || r.createdAt || caracasTodayIso()).slice(0, 10),
        description: `Carga histórica (${isContado ? 'Contado' : 'Cuota'}) · ${r.customerName || 'Cliente'} · Ref. ${r.referenceNumber}`,
        createdBy: 'backfill',
        createdAt: r.reviewedAt || r.createdAt || new Date().toISOString(),
      });
    }

    for (const d of fiadoPaySnap.docs) {
      const p = { id: d.id, ...d.data() };
      const isCashSale = String(p.notes || '').toLowerCase().includes('venta de contado');
      const targetId = isCashSale ? `MOV_CAJA_${p.receiptId || p.id}` : `MOV_FIADO_${p.id}`;
      if (existingIds.has(targetId)) continue;
      const cents = Math.round(Number(p.amount || 0) * 100);
      if (cents <= 0) continue;
      missing.push({
        id: targetId,
        kind: 'ingreso',
        origin: isCashSale ? 'contado_caja' : 'fiado_anterior',
        category: isCashSale ? 'Venta de contado' : 'Abono fiado anterior',
        serviceModality: null,
        customerId: p.customerId || null,
        customerName: p.customerName || 'Cliente',
        contractId: isCashSale ? 'CONTADO' : 'FIADO_ANTERIOR',
        paymentReportId: null,
        method: String(p.paymentMethod || 'efectivo'),
        amount: Number((cents / 100).toFixed(2)),
        amountUsdCents: cents,
        amountVesCents: null,
        bcvRate: null,
        capitalUsdCents: cents,
        surchargeUsdCents: 0,
        lateFeeUsdCents: 0,
        bonusDiscountUsdCents: 0,
        status: 'pagado',
        date: String(p.createdAt || caracasTodayIso()).slice(0, 10),
        description: `Carga histórica · ${p.notes || 'Pago recibido'} · ${p.customerName || ''}`,
        createdBy: 'backfill',
        createdAt: p.createdAt || new Date().toISOString(),
      });
    }

    return missing;
  }

  router.post('/finance/backfill-preview', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede previsualizar la carga histórica.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const missing = await computeMissingBackfillEntries(adminDb);
      const totalMissingUsdCents = missing.reduce((s, m) => s + m.amountUsdCents, 0);
      res.json({
        dryRun: true,
        missingCount: missing.length,
        totalMissingUsdCents,
        items: missing,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error en vista previa de carga histórica.' });
    }
  });

  router.post('/finance/backfill-apply', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede aplicar la carga histórica.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const missing = await computeMissingBackfillEntries(adminDb);
      let written = 0;
      for (const item of missing) {
        await adminDb.runTransaction(async (tx) => {
          const ref = adminDb.collection('alba_finance_ledger').doc(item.id);
          const snap = await tx.get(ref);
          if (!snap.exists) {
            tx.set(ref, { ...item, createdBy: req.albaAuth.uid });
            written += 1;
          }
        });
      }
      res.json({
        applied: true,
        writtenCount: written,
        skippedCount: missing.length - written,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error aplicando carga histórica.' });
    }
  });

  // 19. Motor Financiero: "Verificar cuadre" (read-only audit, NEVER modifies without permission)
  router.get('/finance/reconcile-check', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede ejecutar la verificación de cuadre.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const [ledgerSnap, reportsSnap, contractsSnap, instSnap] = await Promise.all([
        adminDb.collection('alba_finance_ledger').get(),
        adminDb.collection('payment_reports').get(),
        adminDb.collection('credit_contracts').get(),
        adminDb.collection('credit_installments').get(),
      ]);

      const ledger = ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const reports = reportsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const contracts = contractsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const installments = instSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

      const differences = [];
      const ledgerByReport = new Map();
      for (const e of ledger) {
        if (e.paymentReportId) {
          const arr = ledgerByReport.get(e.paymentReportId) || [];
          arr.push(e);
          ledgerByReport.set(e.paymentReportId, arr);
        }
      }

      for (const r of reports) {
        if (r.status === 'CONFIRMED' || r.status === 'PARTIAL') {
          const matched = (ledgerByReport.get(r.id) || []).filter(
            (e) => e.kind === 'ingreso' && e.status === 'pagado'
          );
          const expectedCents = Math.max(
            0,
            Math.round(Number(r.confirmedUsdCents ?? r.expectedAmountUsdCents ?? 0)) -
              Math.round(Number(r.bonusAppliedCents || 0))
          );
          if (matched.length === 0 && expectedCents > 0) {
            differences.push({
              code: 'MISSING_LEDGER_ENTRY',
              severity: 'alta',
              title: `Pago aprobado sin asiento en libro (Ref. ${r.referenceNumber})`,
              detail: `${r.customerName} · $${(expectedCents / 100).toFixed(2)} USD confirmado pero ausente en alba_finance_ledger.`,
              expectedCents,
              actualCents: 0,
              targetId: r.id,
            });
          } else if (matched.length > 1) {
            differences.push({
              code: 'DUPLICATE_LEDGER_ENTRY',
              severity: 'alta',
              title: `Asiento duplicado en libro (Ref. ${r.referenceNumber})`,
              detail: `El pago ${r.id} tiene ${matched.length} ingresos en el libro.`,
              targetId: r.id,
            });
          }
        }
        if (r.reversedAt) {
          const entries = ledgerByReport.get(r.id) || [];
          const hasIng = entries.some((e) => e.kind === 'ingreso' && e.status === 'pagado');
          const hasRev = entries.some((e) => e.kind === 'reverso' && e.status === 'pagado');
          if (hasIng && !hasRev) {
            differences.push({
              code: 'MISSING_REVERSAL_ENTRY',
              severity: 'alta',
              title: `Pago reversado sin asiento compensatorio (Ref. ${r.referenceNumber})`,
              detail: `El pago ${r.id} fue reversado pero el ingreso original sigue sumando en caja.`,
              targetId: r.id,
            });
          }
        }
      }

      const instByContract = new Map();
      for (const i of installments) {
        const arr = instByContract.get(i.contractId) || [];
        arr.push(i);
        instByContract.set(i.contractId, arr);
      }
      for (const c of contracts) {
        if (c.status === 'cancelado') continue;
        const sumRem = (instByContract.get(c.id) || []).reduce(
          (s, i) => s + Math.round(Number(i.remainingUsdCents || 0)),
          0
        );
        const cRem = Math.round(Number(c.remainingUsdCents || 0));
        if (Math.abs(sumRem - cRem) > 1) {
          differences.push({
            code: 'CONTRACT_DEBT_MISMATCH',
            severity: 'media',
            title: `Descuadre entre contrato ${c.id} y sus cuotas`,
            detail: `Contrato pendiente $${(cRem / 100).toFixed(2)} vs suma de cuotas $${(sumRem / 100).toFixed(2)}.`,
            expectedCents: sumRem,
            actualCents: cRem,
            targetId: c.id,
          });
        }
      }

      res.json({
        checkedAt: new Date().toISOString(),
        balanced: differences.length === 0,
        differenceCount: differences.length,
        differences,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error verificando cuadre.' });
    }
  });

  // 20. Cloud Scheduler daily maintenance task (vencimientos, mora, recordatorios, gastos recurrentes, BCV)
  router.post('/finance/cron/daily', async (req, res) => {
    const cronSecret = process.env.ALBA_CRON_SECRET || '';
    const hasSecret = Boolean(cronSecret && req.headers['x-cron-secret'] === cronSecret);
    if (!hasSecret && req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Permiso denegado para tarea programada.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const todayIso = caracasTodayIso();
      const curYm = todayIso.slice(0, 7);
      const todayDay = Number(todayIso.slice(8, 10)) || 1;
      const now = new Date().toISOString();

      // 1. Run full Compliance & Collections Ladder (replaces old percentage mora with unique $1 fixed fee at Day 3)
      const ladderStats = await runComplianceLadderEvaluation(adminDb, todayIso, 'cron_daily');
      await expireOverdueDownPayments(adminDb);
      const memStats = await runMembershipExpiryReminders(adminDb, todayIso);
      const markedOverdue = ladderStats.markedOverdue;
      const moraUpdated = ladderStats.fixedFeesApplied;
      const remindersSent = ladderStats.remindersSent + memStats.membershipRemindersSent;

      // 2. Generate recurring monthly expenses due today (idempotent by month)
      const recSnap = await adminDb.collection('recurring_expenses').get();
      let recurringCreated = 0;
      for (const d of recSnap.docs) {
        const rec = d.data();
        if (rec.active === false) continue;
        if (rec.lastGeneratedMonth === curYm) continue;
        if (todayDay < Number(rec.dayOfMonth || 1)) continue;
        const movId = `MOV_REC_${d.id}_${curYm}`;
        const recDocRef = adminDb.collection('recurring_expenses').doc(d.id);
        await adminDb.runTransaction(async (tx) => {
          const movRef = adminDb.collection('alba_finance_ledger').doc(movId);
          const snap = await tx.get(movRef);
          if (snap.exists) return;
          const cents = Math.round(Number(rec.amountUsdCents || 0));
          tx.set(movRef, {
            id: movId,
            kind: 'gasto',
            origin: 'gasto',
            category: rec.category || 'Gasto recurrente',
            serviceModality: null,
            customerId: null,
            customerName: null,
            contractId: null,
            paymentReportId: null,
            method: rec.method || 'Efectivo USD',
            amount: Number((cents / 100).toFixed(2)),
            amountUsdCents: cents,
            amountVesCents: null,
            bcvRate: null,
            status: 'pagado',
            date: todayIso,
            description: `Gasto recurrente (${curYm}): ${rec.description || rec.category}`,
            recurringMonthly: true,
            createdBy: 'cron_daily',
            createdAt: now,
          });
          tx.update(recDocRef, { lastGeneratedMonth: curYm, updatedAt: now });
          recurringCreated += 1;
        });
      }

      // 3. Attempt BCV sync safely using fetchBcvWithFallback (never fails the cron)
      let bcvStatus = 'skipped';
      try {
        const fetched = await fetchBcvWithFallback(todayIso);
        if (fetched?.rate && Number(fetched.rate) > 0) {
          const effectiveDate = fetched.effectiveDate || todayIso;
          const isOfficial = String(fetched.sourceUrl || '').includes('bcv.org.ve');
          const verificationStatus = isOfficial ? 'VERIFICADO' : 'PENDIENTE_APROBACION';
          const payloadHash = crypto
            .createHash('sha256')
            .update(`bcv:${fetched.rate}:${effectiveDate}`)
            .digest('hex')
            .slice(0, 24);
          const docId = `BCV_${effectiveDate}_${payloadHash.slice(0, 8)}`;
          await adminDb.collection('bcv_rates').doc(docId).set({
            id: docId,
            source: fetched.source || (isOfficial ? 'BCV Oficial (Cron)' : 'Respaldo Terceros (Cron)'),
            sourceUrl: fetched.sourceUrl || 'https://www.bcv.org.ve/',
            rate: Number(fetched.rate),
            currencyPair: 'USD/VES',
            effectiveDate,
            publishedAt: now,
            fetchedAt: now,
            verificationStatus,
            payloadHash,
            metadata: 'Sincronizado automáticamente por /finance/cron/daily',
          });
          bcvStatus = verificationStatus;
        }
      } catch {
        bcvStatus = 'unreachable';
      }

      // 4. Refresh daily & monthly finance_summaries snapshots automatically
      const ledgerSnap = await adminDb.collection('alba_finance_ledger').get();
      let cashInBoxCents = 0;
      let pendingConfirmCents = 0;
      let todayIncomeCents = 0;
      let todayExpenseCents = 0;
      let todayReversalCents = 0;
      let monthIncomeCents = 0;
      let monthExpenseCents = 0;
      let monthReversalCents = 0;

      for (const d of ledgerSnap.docs) {
        const e = d.data();
        const cents =
          typeof e.amountUsdCents === 'number'
            ? Math.round(e.amountUsdCents)
            : Math.round(Number(e.amount || 0) * 100);
        if (e.status === 'por_confirmar') {
          if (e.kind === 'ingreso') pendingConfirmCents += cents;
          continue;
        }
        if (e.status !== 'pagado') continue;
        const dayStr = String(e.date || e.createdAt || '').slice(0, 10);
        const isToday = dayStr === todayIso;
        const isMonth = dayStr.startsWith(curYm);
        if (e.kind === 'ingreso') {
          cashInBoxCents += cents;
          if (isToday) todayIncomeCents += cents;
          if (isMonth) monthIncomeCents += cents;
        } else if (e.kind === 'gasto') {
          cashInBoxCents -= cents;
          if (isToday) todayExpenseCents += cents;
          if (isMonth) monthExpenseCents += cents;
        } else if (e.kind === 'reverso') {
          if (e.reversedKind === 'gasto') {
            cashInBoxCents += cents;
            if (isToday) todayExpenseCents = Math.max(0, todayExpenseCents - cents);
            if (isMonth) monthExpenseCents = Math.max(0, monthExpenseCents - cents);
          } else {
            cashInBoxCents -= cents;
            if (isToday) todayReversalCents += cents;
            if (isMonth) monthReversalCents += cents;
          }
        }
      }

      await Promise.all([
        adminDb.collection('finance_summaries').doc(`daily_${todayIso}`).set({
          type: 'daily',
          date: todayIso,
          cashInBoxCents,
          pendingConfirmCents,
          periodIncomeCents: Math.max(0, todayIncomeCents - todayReversalCents),
          periodExpenseCents: todayExpenseCents,
          periodNetCents: todayIncomeCents - todayExpenseCents - todayReversalCents,
          updatedAt: now,
        }),
        adminDb.collection('finance_summaries').doc(`monthly_${curYm}`).set({
          type: 'monthly',
          month: curYm,
          cashInBoxCents,
          pendingConfirmCents,
          periodIncomeCents: Math.max(0, monthIncomeCents - monthReversalCents),
          periodExpenseCents: monthExpenseCents,
          periodNetCents: monthIncomeCents - monthExpenseCents - monthReversalCents,
          updatedAt: now,
        }),
      ]);

      res.json({
        ok: true,
        date: todayIso,
        markedOverdue,
        moraUpdated,
        remindersSent,
        recurringCreated,
        bcvStatus,
        summariesUpdated: true,
        ranAt: now,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error ejecutando tarea diaria.' });
    }
  });

  // 21. Staff Cashier: Expected cash/digital totals by payment method for today's shift closing
  router.get('/cashier/expected', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Solo personal autorizado puede consultar el esperado de caja.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
        ? String(req.query.date)
        : caracasTodayIso();
      const ledgerSnap = await adminDb.collection('alba_finance_ledger').get();
      const byMethod = {};
      let totalExpectedCents = 0;

      for (const d of ledgerSnap.docs) {
        const e = d.data();
        if (e.status !== 'pagado') continue;
        const day = String(e.date || e.createdAt || '').slice(0, 10);
        if (day !== targetDate) continue;
        const cents = typeof e.amountUsdCents === 'number' ? Math.round(e.amountUsdCents) : Math.round(Number(e.amount || 0) * 100);
        const m = String(e.method || 'Efectivo USD');
        if (e.kind === 'ingreso') {
          byMethod[m] = (byMethod[m] || 0) + cents;
          totalExpectedCents += cents;
        } else if (e.kind === 'reverso' && e.reversedKind !== 'gasto') {
          byMethod[m] = (byMethod[m] || 0) - cents;
          totalExpectedCents -= cents;
        }
      }

      res.json({
        date: targetDate,
        totalExpectedCents: Math.max(0, totalExpectedCents),
        byMethod,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error calculando esperado de caja.' });
    }
  });

  // =========================================================================
  // 22. COMPLIANCE & COLLECTIONS SYSTEM (Escalera automática + Acuerdos + Eximir + Verificar Entrada + Expediente)
  // =========================================================================
  const DEFAULT_COMPLIANCE_CFG = {
    reminderDaysBefore: [3, 1, 0],
    dayBlockNewCreditAndBonus: 1,
    dayFixedFeeAndGymPause: 3,
    fixedLateFeeUsdCents: 100, // $1.00 fixed unique fee per installment (replaces percentage mora)
    dayPointsPenalty: 7,
    pointsPenaltyPercent: 20,
    dayTierDowngrade: 21,
    dayFormalNoticeAndSuspend: 30,
    dayCashOnlyAndOwnerReview: 60,
    bronzeRequiresFirstInstallmentUpfront: true,
    bronzeMaxActiveCredits: 1,
  };

  async function getComplianceConfig(adminDb) {
    const snap = await adminDb.collection('gym_credit_config').doc('compliance').get();
    const raw = snap.exists ? snap.data() : {};
    return {
      reminderDaysBefore:
        Array.isArray(raw.reminderDaysBefore) && raw.reminderDaysBefore.length > 0
          ? raw.reminderDaysBefore.map((n) => Math.max(0, Math.round(Number(n))))
          : [...DEFAULT_COMPLIANCE_CFG.reminderDaysBefore],
      dayBlockNewCreditAndBonus: Math.max(1, Math.round(Number(raw.dayBlockNewCreditAndBonus ?? DEFAULT_COMPLIANCE_CFG.dayBlockNewCreditAndBonus))),
      dayFixedFeeAndGymPause: Math.max(1, Math.round(Number(raw.dayFixedFeeAndGymPause ?? DEFAULT_COMPLIANCE_CFG.dayFixedFeeAndGymPause))),
      fixedLateFeeUsdCents: Math.max(0, Math.round(Number(raw.fixedLateFeeUsdCents ?? DEFAULT_COMPLIANCE_CFG.fixedLateFeeUsdCents))),
      dayPointsPenalty: Math.max(1, Math.round(Number(raw.dayPointsPenalty ?? DEFAULT_COMPLIANCE_CFG.dayPointsPenalty))),
      pointsPenaltyPercent: Math.min(100, Math.max(0, Math.round(Number(raw.pointsPenaltyPercent ?? DEFAULT_COMPLIANCE_CFG.pointsPenaltyPercent)))),
      dayTierDowngrade: Math.max(1, Math.round(Number(raw.dayTierDowngrade ?? DEFAULT_COMPLIANCE_CFG.dayTierDowngrade))),
      dayFormalNoticeAndSuspend: Math.max(1, Math.round(Number(raw.dayFormalNoticeAndSuspend ?? DEFAULT_COMPLIANCE_CFG.dayFormalNoticeAndSuspend))),
      dayCashOnlyAndOwnerReview: Math.max(1, Math.round(Number(raw.dayCashOnlyAndOwnerReview ?? DEFAULT_COMPLIANCE_CFG.dayCashOnlyAndOwnerReview))),
      bronzeRequiresFirstInstallmentUpfront:
        raw.bronzeRequiresFirstInstallmentUpfront ?? DEFAULT_COMPLIANCE_CFG.bronzeRequiresFirstInstallmentUpfront,
      bronzeMaxActiveCredits: Math.max(1, Math.round(Number(raw.bronzeMaxActiveCredits ?? DEFAULT_COMPLIANCE_CFG.bronzeMaxActiveCredits))),
    };
  }

  function downgradeTierServer(tierId) {
    const order = ['bronce', 'plata', 'oro', 'platino'];
    const idx = order.indexOf(tierId);
    return idx <= 0 ? 'bronce' : order[idx - 1];
  }

  async function runComplianceLadderEvaluation(adminDb, todayIso, actorUid = 'cron_daily') {
    const cfg = await getComplianceConfig(adminDb);
    const now = new Date().toISOString();
    const todayUtcMs = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);

    const [instSnap, profSnap, repSnap, agSnap] = await Promise.all([
      adminDb.collection('credit_installments').get(),
      adminDb.collection('credit_profiles').get(),
      adminDb.collection('payment_reports').get(),
      adminDb.collection('payment_agreements').get(),
    ]);

    const profilesByUid = new Map();
    for (const d of profSnap.docs) profilesByUid.set(d.id, { id: d.id, ...d.data() });

    const instsByUid = new Map();
    for (const d of instSnap.docs) {
      const inst = { id: d.id, ...d.data() };
      if (!inst.customerId) continue;
      if (!instsByUid.has(inst.customerId)) instsByUid.set(inst.customerId, []);
      instsByUid.get(inst.customerId).push(inst);
    }

    const reviewByUid = new Set();
    for (const d of repSnap.docs) {
      const r = d.data();
      if ((r.status === 'IN_REVIEW' || r.status === 'PENDING') && r.customerId) {
        reviewByUid.add(r.customerId);
      }
    }

    const agreementsByUid = new Map();
    for (const d of agSnap.docs) {
      const ag = { id: d.id, ...d.data() };
      if (!ag.customerId) continue;
      if (!agreementsByUid.has(ag.customerId)) agreementsByUid.set(ag.customerId, []);
      agreementsByUid.get(ag.customerId).push(ag);
    }

    let markedOverdue = 0;
    let fixedFeesApplied = 0;
    let remindersSent = 0;
    let pointsPenalized = 0;
    let tiersDowngraded = 0;
    let formalNoticesSent = 0;
    let ownerReviewsFlagged = 0;
    let agreementsBreached = 0;
    const customerResults = [];

    const allCustomerIds = new Set([...profilesByUid.keys(), ...instsByUid.keys()]);

    for (const uid of allCustomerIds) {
      const profile = profilesByUid.get(uid);
      const insts = instsByUid.get(uid) || [];
      const unpaid = insts.filter((i) => i.status !== 'pagada' && i.status !== 'cancelada' && Number(i.remainingUsdCents || 0) > 0);
      const pausedByReview = reviewByUid.has(uid);

      // Evaluate payment agreements
      const customerAgreements = agreementsByUid.get(uid) || [];
      let activeAgreement = null;
      const overdueUnpaid = unpaid
        .filter((i) => String(i.dueDate || '').slice(0, 10) < todayIso)
        .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));

      for (const ag of customerAgreements) {
        if (ag.status !== 'aprobado') continue;
        const pDate = String(ag.promisedDate || '').slice(0, 10);
        if (todayIso <= pDate) {
          if (!activeAgreement || pDate > activeAgreement.promisedDate) activeAgreement = ag;
        } else if (overdueUnpaid.length > 0) {
          await adminDb.collection('payment_agreements').doc(ag.id).update({
            status: 'incumplido',
            breachedAt: now,
          });
          agreementsBreached += 1;
          await adminDb.collection('compliance_events').doc().set({
            customerId: uid,
            type: 'AGREEMENT_BREACHED',
            description: `Acuerdo de pago con fecha ${pDate} incumplido; la escalera continúa automáticamente.`,
            actorUid,
            createdAt: now,
          });
        }
      }

      const pausedByAgreement = Boolean(activeAgreement);

      // Pre-due & due-today reminders (-3, -1, 0 days) unless paused by agreement or payment in review
      if (!pausedByAgreement && !pausedByReview) {
        for (const inst of unpaid) {
          const dueStr = String(inst.dueDate || '').slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dueStr)) continue;
          const dueUtcMs = Date.parse(`${dueStr}T00:00:00Z`);
          const daysBeforeDue = Math.round((dueUtcMs - todayUtcMs) / 86400000);
          if (daysBeforeDue >= 0 && cfg.reminderDaysBefore.includes(daysBeforeDue)) {
            const remId = `REM_${inst.id}_${todayIso}`;
            const remRef = adminDb.collection('notifications').doc(remId);
            const remSnap = await remRef.get();
            if (!remSnap.exists) {
              const amt = `$${(Number(inst.remainingUsdCents || 0) / 100).toFixed(2)}`;
              const title =
                daysBeforeDue === 0
                  ? 'Tu cuota vence hoy'
                  : daysBeforeDue === 1
                    ? 'Recordatorio: tu cuota vence mañana'
                    : `Recordatorio: tu cuota vence en ${daysBeforeDue} días`;
              const body = `Tu cuota de ${amt} USD vence el ${dueStr}. Paga a tiempo para cuidar tu racha.`;
              await remRef.set({
                recipientUid: uid,
                title,
                body,
                category: 'recordatorio_pago',
                read: false,
                createdAt: now,
              });
              remindersSent += 1;
            }
          }
        }
      }

      if (overdueUnpaid.length === 0) {
        if (profile && profile.gymAccessStatus === 'en_pausa') {
          await adminDb.collection('credit_profiles').doc(uid).update({
            gymAccessStatus: 'al_dia',
            lastReviewedAt: now,
          });
        }
        continue;
      }

      // Payment in review OR approved active agreement stops the ladder
      if (pausedByReview || pausedByAgreement) {
        customerResults.push({
          customerId: uid,
          stage: pausedByReview ? 'pausa_revision' : 'pausa_acuerdo',
          overdueDays: Math.max(1, Math.round((todayUtcMs - Date.parse(`${overdueUnpaid[0].dueDate.slice(0, 10)}T00:00:00Z`)) / 86400000)),
          paused: true,
        });
        continue;
      }

      // Count from the OLDEST overdue installment
      const oldestDue = String(overdueUnpaid[0].dueDate).slice(0, 10);
      const overdueDays = Math.max(1, Math.round((todayUtcMs - Date.parse(`${oldestDue}T00:00:00Z`)) / 86400000));
      const cycleKey = oldestDue;

      // Mark overdue installments & apply unique $1 fixed fee at Day >= 3 (substitutes percentage mora; never stacked)
      for (const inst of overdueUnpaid) {
        const instDue = String(inst.dueDate).slice(0, 10);
        const instOverdueDays = Math.max(1, Math.round((todayUtcMs - Date.parse(`${instDue}T00:00:00Z`)) / 86400000));
        const patch = { updatedAt: now };
        let changed = false;
        if (inst.status === 'pendiente') {
          patch.status = 'vencida';
          markedOverdue += 1;
          changed = true;
        }
        if (
          instOverdueDays >= cfg.dayFixedFeeAndGymPause &&
          cfg.fixedLateFeeUsdCents > 0 &&
          !inst.fixedLateFeeApplied &&
          !inst.fixedLateFeeWaived
        ) {
          patch.lateFeeCents = cfg.fixedLateFeeUsdCents;
          patch.fixedLateFeeApplied = true;
          patch.remainingUsdCents = Math.round(Number(inst.remainingUsdCents || 0)) + cfg.fixedLateFeeUsdCents;
          fixedFeesApplied += 1;
          changed = true;
          await adminDb.collection('compliance_events').doc().set({
            customerId: uid,
            installmentId: inst.id,
            type: 'DAY_3_FIXED_FEE',
            description: `Cargo fijo único de $${(cfg.fixedLateFeeUsdCents / 100).toFixed(2)} aplicado a cuota vencida (sustituye mora porcentual).`,
            actorUid,
            createdAt: now,
          });
        }
        if (changed) {
          await adminDb.collection('credit_installments').doc(inst.id).update(patch);
        }
      }

      if (!profile) continue;

      const applied = { ...(profile.complianceMilestonesApplied || {}) };
      const profPatch = { lastReviewedAt: now };
      let profChanged = false;
      let stage = 'dia_1_bloqueo';

      // Day 1: Block new credit & bonus (enforced via overdue check + log once)
      const day1Key = `${cycleKey}:day1_block`;
      if (overdueDays >= cfg.dayBlockNewCreditAndBonus && !applied[day1Key]) {
        applied[day1Key] = now;
        profPatch.complianceMilestonesApplied = applied;
        profChanged = true;
        await adminDb.collection('compliance_events').doc().set({
          customerId: uid,
          type: 'DAY_1_BLOCK_CREDIT_BONUS',
          description: `Día ${overdueDays}: sin crédito nuevo ni uso de bono hasta regularizar.`,
          actorUid,
          createdAt: now,
        });
      }

      // Day 3: Gym access "En pausa"
      if (overdueDays >= cfg.dayFixedFeeAndGymPause) {
        stage = 'dia_3_cargo_y_pausa';
        if (profile.gymAccessStatus !== 'en_pausa') {
          profPatch.gymAccessStatus = 'en_pausa';
          profChanged = true;
          await adminDb.collection('compliance_events').doc().set({
            customerId: uid,
            type: 'DAY_3_GYM_PAUSED',
            description: `Día ${overdueDays}: acceso al gimnasio puesto "En pausa".`,
            actorUid,
            createdAt: now,
          });
        }
      }

      // Day 7: Lose 20% of points (once per cycle)
      const day7Key = `${cycleKey}:day7_points`;
      if (overdueDays >= cfg.dayPointsPenalty) {
        stage = 'dia_7_puntos';
        if (!applied[day7Key]) {
          applied[day7Key] = now;
          profPatch.complianceMilestonesApplied = applied;
          const curPts = Number(profile.points || 0);
          const loss = curPts > 0 ? Math.max(1, Math.round((curPts * cfg.pointsPenaltyPercent) / 100)) : 0;
          if (loss > 0) {
            profPatch.points = Math.max(0, curPts - loss);
            profPatch.pointsHistory = [
              ...(Array.isArray(profile.pointsHistory) ? profile.pointsHistory.slice(-19) : []),
              { delta: -loss, reason: `Atraso día ${cfg.dayPointsPenalty} (-${cfg.pointsPenaltyPercent}% puntos)`, createdAt: now },
            ];
            pointsPenalized += 1;
          }
          profChanged = true;
          await adminDb.collection('compliance_events').doc().set({
            customerId: uid,
            type: 'DAY_7_POINTS_PENALTY',
            description: `Día ${overdueDays}: descuento de ${cfg.pointsPenaltyPercent}% de puntos (-${loss} pts).`,
            actorUid,
            createdAt: now,
          });
        }
      }

      // Day 21: Downgrade 1 tier (once per cycle)
      const day21Key = `${cycleKey}:day21_tier`;
      if (overdueDays >= cfg.dayTierDowngrade) {
        stage = 'dia_21_baja_nivel';
        if (!applied[day21Key]) {
          applied[day21Key] = now;
          profPatch.complianceMilestonesApplied = applied;
          const nextTier = downgradeTierServer(profile.tierId || 'bronce');
          if (nextTier !== profile.tierId) {
            profPatch.tierId = nextTier;
            tiersDowngraded += 1;
          }
          profChanged = true;
          await adminDb.collection('compliance_events').doc().set({
            customerId: uid,
            type: 'DAY_21_TIER_DOWNGRADE',
            description: `Día ${overdueDays}: nivel ajustado de ${String(profile.tierId || 'bronce').toUpperCase()} a ${nextTier.toUpperCase()}.`,
            actorUid,
            createdAt: now,
          });
        }
      }

      // Day 30: Formal written notice + suspend credit
      const day30Key = `${cycleKey}:day30_notice`;
      if (overdueDays >= cfg.dayFormalNoticeAndSuspend) {
        stage = 'dia_30_aviso_suspension';
        if (profile.status !== 'suspendido') {
          profPatch.status = 'suspendido';
          profChanged = true;
        }
        if (!applied[day30Key]) {
          applied[day30Key] = now;
          profPatch.complianceMilestonesApplied = applied;
          profChanged = true;
          formalNoticesSent += 1;
          await adminDb.collection('notifications').doc(`FORMAL_${uid}_${cycleKey}`).set({
            recipientUid: uid,
            title: 'Aviso formal por escrito · Crédito suspendido',
            body: `Tu cuenta acumula ${overdueDays} días de atraso desde el ${oldestDue}. Tu línea de crédito queda suspendida hasta regularizar o aprobar un acuerdo de pago.`,
            category: 'aviso_formal',
            read: false,
            createdAt: now,
          });
          await adminDb.collection('compliance_events').doc().set({
            customerId: uid,
            type: 'DAY_30_FORMAL_NOTICE_SUSPEND',
            description: `Día ${overdueDays}: aviso formal emitido por escrito y crédito suspendido.`,
            actorUid,
            createdAt: now,
          });
        }
      }

      // Day 60: Cash only + Owner review (NEVER sends legal notices automatically)
      const day60Key = `${cycleKey}:day60_review`;
      if (overdueDays >= cfg.dayCashOnlyAndOwnerReview) {
        stage = 'dia_60_solo_contado';
        if (!profile.cashOnly || !profile.ownerReviewRequired) {
          profPatch.cashOnly = true;
          profPatch.ownerReviewRequired = true;
          profChanged = true;
        }
        if (!applied[day60Key]) {
          applied[day60Key] = now;
          profPatch.complianceMilestonesApplied = applied;
          profChanged = true;
          ownerReviewsFlagged += 1;
          await adminDb.collection('compliance_events').doc().set({
            customerId: uid,
            type: 'DAY_60_CASH_ONLY_OWNER_REVIEW',
            description: `Día ${overdueDays}: modalidad solo contado activada y caso asignado a revisión manual del dueño (sin envío legal automático).`,
            autoLegalSent: false,
            actorUid,
            createdAt: now,
          });
        }
      }

      if (profChanged) {
        await adminDb.collection('credit_profiles').doc(uid).update(profPatch);
      }

      customerResults.push({
        customerId: uid,
        stage,
        overdueDays,
        oldestDue,
        paused: false,
        autoLegalSent: false,
      });
    }

    return {
      date: todayIso,
      markedOverdue,
      fixedFeesApplied,
      remindersSent,
      pointsPenalized,
      tiersDowngraded,
      formalNoticesSent,
      ownerReviewsFlagged,
      agreementsBreached,
      autoLegalSent: false,
      customers: customerResults,
    };
  }

  router.get('/compliance/config', async (_req, res) => {
    try {
      const { adminDb } = resolveServices();
      const config = await getComplianceConfig(adminDb);
      res.json({ config });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error leyendo configuración de cumplimiento.' });
    }
  });

  router.put('/compliance/config', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede editar los parámetros de cumplimiento.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const now = new Date().toISOString();
      const current = await getComplianceConfig(adminDb);
      const body = req.body || {};
      const nextCfg = {
        reminderDaysBefore:
          Array.isArray(body.reminderDaysBefore) && body.reminderDaysBefore.length > 0
            ? body.reminderDaysBefore.map((n) => Math.max(0, Math.round(Number(n))))
            : current.reminderDaysBefore,
        dayBlockNewCreditAndBonus: Math.max(1, Math.round(Number(body.dayBlockNewCreditAndBonus ?? current.dayBlockNewCreditAndBonus))),
        dayFixedFeeAndGymPause: Math.max(1, Math.round(Number(body.dayFixedFeeAndGymPause ?? current.dayFixedFeeAndGymPause))),
        fixedLateFeeUsdCents: Math.max(0, Math.round(Number(body.fixedLateFeeUsdCents ?? current.fixedLateFeeUsdCents))),
        dayPointsPenalty: Math.max(1, Math.round(Number(body.dayPointsPenalty ?? current.dayPointsPenalty))),
        pointsPenaltyPercent: Math.min(100, Math.max(0, Math.round(Number(body.pointsPenaltyPercent ?? current.pointsPenaltyPercent)))),
        dayTierDowngrade: Math.max(1, Math.round(Number(body.dayTierDowngrade ?? current.dayTierDowngrade))),
        dayFormalNoticeAndSuspend: Math.max(1, Math.round(Number(body.dayFormalNoticeAndSuspend ?? current.dayFormalNoticeAndSuspend))),
        dayCashOnlyAndOwnerReview: Math.max(1, Math.round(Number(body.dayCashOnlyAndOwnerReview ?? current.dayCashOnlyAndOwnerReview))),
        bronzeRequiresFirstInstallmentUpfront:
          typeof body.bronzeRequiresFirstInstallmentUpfront === 'boolean'
            ? body.bronzeRequiresFirstInstallmentUpfront
            : current.bronzeRequiresFirstInstallmentUpfront,
        bronzeMaxActiveCredits: Math.max(1, Math.round(Number(body.bronzeMaxActiveCredits ?? current.bronzeMaxActiveCredits))),
        updatedBy: req.albaAuth.uid,
        updatedAt: now,
      };
      await adminDb.collection('gym_credit_config').doc('compliance').set(nextCfg);
      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'UPDATE_COMPLIANCE_CONFIG',
        targetId: 'compliance',
        details: `Cargo fijo $${(nextCfg.fixedLateFeeUsdCents / 100).toFixed(2)} (día ${nextCfg.dayFixedFeeAndGymPause}), -${nextCfg.pointsPenaltyPercent}% pts (día ${nextCfg.dayPointsPenalty}), baja nivel (día ${nextCfg.dayTierDowngrade}), aviso (día ${nextCfg.dayFormalNoticeAndSuspend}), revisión (día ${nextCfg.dayCashOnlyAndOwnerReview}).`,
        createdAt: now,
      });
      res.json({ config: nextCfg });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error guardando configuración.' });
    }
  });

  router.post('/compliance/evaluate', async (req, res) => {
    const cronSecret = process.env.ALBA_CRON_SECRET || '';
    const hasSecret = Boolean(cronSecret && req.headers['x-cron-secret'] === cronSecret);
    if (!hasSecret && req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede ejecutar la evaluación de cumplimiento.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const todayIso = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.todayIso || ''))
        ? String(req.body.todayIso)
        : caracasTodayIso();
      const result = await runComplianceLadderEvaluation(adminDb, todayIso, req.albaAuth.uid);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error evaluando escalera de cumplimiento.' });
    }
  });

  // Client proposes a Payment Agreement ("Acuerdo de pago")
  router.post('/compliance/agreements', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const { promisedDate, proposedAmountUsdCents, note = '' } = req.body || {};
      const customerId = req.albaAuth.role === 'owner' && req.body?.customerId ? String(req.body.customerId) : req.albaAuth.uid;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(promisedDate || ''))) {
        res.status(400).json({ error: 'Indica una fecha válida para el acuerdo de pago (YYYY-MM-DD).' });
        return;
      }
      const userSnap = await adminDb.collection('users').doc(customerId).get();
      const customerName = userSnap.exists ? userSnap.data().fullName || req.albaAuth.email : req.albaAuth.email;
      const now = new Date().toISOString();
      const ref = adminDb.collection('payment_agreements').doc();
      const status = req.albaAuth.role === 'owner' ? 'aprobado' : 'pendiente';
      const docData = {
        id: ref.id,
        customerId,
        customerName,
        promisedDate: String(promisedDate).slice(0, 10),
        proposedAmountUsdCents: Math.max(0, Math.round(Number(proposedAmountUsdCents || 0))),
        note: String(note || '').trim().slice(0, 300),
        status,
        ...(status === 'aprobado' ? { reviewedBy: req.albaAuth.uid, reviewedAt: now } : {}),
        createdBy: req.albaAuth.uid,
        createdAt: now,
      };
      await ref.set(docData);
      await adminDb.collection('compliance_events').doc().set({
        customerId,
        type: status === 'aprobado' ? 'AGREEMENT_APPROVED' : 'AGREEMENT_PROPOSED',
        description:
          status === 'aprobado'
            ? `Acuerdo de pago creado y aprobado hasta ${docData.promisedDate}. Recordatorios pausados.`
            : `Cliente propuso acuerdo de pago para el ${docData.promisedDate}.`,
        actorUid: req.albaAuth.uid,
        createdAt: now,
      });
      res.status(201).json(docData);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error registrando acuerdo de pago.' });
    }
  });

  // Owner approves or rejects a Payment Agreement
  router.post('/compliance/agreements/:agreementId/review', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede aprobar o rechazar acuerdos de pago.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { agreementId } = req.params;
      const { decision, reason = '' } = req.body || {};
      if (decision !== 'aprobado' && decision !== 'rechazado') {
        res.status(400).json({ error: 'Decisión inválida (aprobado o rechazado).' });
        return;
      }
      const ref = adminDb.collection('payment_agreements').doc(agreementId);
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Acuerdo de pago no encontrado.' });
        return;
      }
      const ag = snap.data();
      const now = new Date().toISOString();
      await ref.update({
        status: decision,
        reviewReason: String(reason || '').trim().slice(0, 240),
        reviewedBy: req.albaAuth.uid,
        reviewedAt: now,
      });
      if (decision === 'aprobado') {
        const profRef = adminDb.collection('credit_profiles').doc(ag.customerId);
        const profSnap = await profRef.get();
        if (profSnap.exists) {
          await profRef.update({ gymAccessStatus: 'al_dia', lastReviewedAt: now });
        }
      }
      await adminDb.collection('notifications').doc().set({
        recipientUid: ag.customerId,
        title: decision === 'aprobado' ? 'Acuerdo de pago aprobado' : 'Acuerdo de pago rechazado',
        body:
          decision === 'aprobado'
            ? `Tu acuerdo de pago hasta el ${ag.promisedDate} fue aprobado. Tus recordatorios quedan pausados hasta esa fecha.`
            : `Tu propuesta de acuerdo no fue aprobada.${reason ? ` Motivo: ${String(reason).trim()}` : ''}`,
        category: 'acuerdo_pago',
        read: false,
        createdAt: now,
      });
      await adminDb.collection('compliance_events').doc().set({
        customerId: ag.customerId,
        type: decision === 'aprobado' ? 'AGREEMENT_APPROVED' : 'AGREEMENT_REJECTED',
        description:
          decision === 'aprobado'
            ? `Acuerdo de pago aprobado hasta ${ag.promisedDate}. Recordatorios y escalera pausados.`
            : `Acuerdo de pago rechazado. ${String(reason || '').trim()}`,
        actorUid: req.albaAuth.uid,
        createdAt: now,
      });
      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'REVIEW_PAYMENT_AGREEMENT',
        targetId: agreementId,
        details: `Acuerdo ${decision} (${ag.customerName}, fecha ${ag.promisedDate}).`,
        createdAt: now,
      });
      res.json({ ok: true, id: agreementId, status: decision });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error revisando acuerdo.' });
    }
  });

  // Owner Waive ("Eximir" with mandatory reason)
  router.post('/compliance/waive', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede eximir cargos o reactivar acceso manualmente.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { customerId, reason, restoreCredit = true } = req.body || {};
      if (!customerId || !reason || String(reason).trim().length < 4) {
        res.status(400).json({ error: 'Debes indicar cliente y un motivo claro para eximir.' });
        return;
      }
      const now = new Date().toISOString();
      const trimmedReason = String(reason).trim().slice(0, 260);
      const instSnap = await adminDb.collection('credit_installments').get();
      let waivedFeeCentsTotal = 0;
      let waivedCount = 0;

      for (const d of instSnap.docs) {
        const inst = d.data();
        if (inst.customerId !== customerId || inst.status === 'pagada') continue;
        const fee = Math.round(Number(inst.lateFeeCents || 0));
        if (fee > 0 || inst.fixedLateFeeApplied) {
          const nextRem = Math.max(0, Math.round(Number(inst.remainingUsdCents || 0)) - fee);
          await adminDb.collection('credit_installments').doc(d.id).update({
            lateFeeCents: 0,
            fixedLateFeeApplied: false,
            fixedLateFeeWaived: true,
            fixedLateFeeWaivedReason: trimmedReason,
            remainingUsdCents: nextRem,
            updatedAt: now,
          });
          waivedFeeCentsTotal += fee;
          waivedCount += 1;
        }
      }

      const profRef = adminDb.collection('credit_profiles').doc(customerId);
      const profSnap = await profRef.get();
      if (profSnap.exists) {
        const patch = {
          gymAccessStatus: 'al_dia',
          ownerReviewRequired: false,
          lastReviewedAt: now,
          reviewReason: `Eximido: ${trimmedReason}`,
        };
        if (restoreCredit) {
          patch.status = 'activo';
          patch.cashOnly = false;
        }
        await profRef.update(patch);
      }

      await adminDb.collection('compliance_events').doc().set({
        customerId,
        type: 'OWNER_WAIVE',
        description: `Eximido por el dueño (${waivedCount} cuota(s), -$${(waivedFeeCentsTotal / 100).toFixed(2)} cargos). Motivo: ${trimmedReason}`,
        actorUid: req.albaAuth.uid,
        createdAt: now,
      });
      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'COMPLIANCE_WAIVE',
        targetId: customerId,
        details: `Eximido: $${(waivedFeeCentsTotal / 100).toFixed(2)} en cargos, acceso reactivado. Motivo: ${trimmedReason}`,
        createdAt: now,
      });
      await adminDb.collection('notifications').doc().set({
        recipientUid: customerId,
        title: 'Exención aplicada en tu cuenta',
        body: `Administración aplicó una exención y reactivó tu acceso al gimnasio. Motivo: ${trimmedReason}`,
        category: 'exencion',
        read: false,
        createdAt: now,
      });

      res.json({ ok: true, customerId, waivedFeeCentsTotal, waivedCount, gymAccessStatus: 'al_dia' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error aplicando exención.' });
    }
  });

  // Cashier "Verificar entrada" — privacy-safe: returns ONLY green/red access status, NEVER debt amounts
  router.get('/compliance/access-check', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Solo personal autorizado puede verificar entradas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const q = String(req.query.q || '').trim().toLowerCase();
      const todayIso = caracasTodayIso();
      const cfg = await getComplianceConfig(adminDb);

      const [usersSnap, profSnap, instSnap, repSnap, agSnap] = await Promise.all([
        adminDb.collection('users').get(),
        adminDb.collection('credit_profiles').get(),
        adminDb.collection('credit_installments').get(),
        adminDb.collection('payment_reports').get(),
        adminDb.collection('payment_agreements').get(),
      ]);

      const profByUid = new Map(profSnap.docs.map((d) => [d.id, d.data()]));
      const reviewUids = new Set(
        repSnap.docs
          .map((d) => d.data())
          .filter((r) => (r.status === 'IN_REVIEW' || r.status === 'PENDING') && r.customerId)
          .map((r) => r.customerId)
      );
      const activeAgreementUids = new Set(
        agSnap.docs
          .map((d) => d.data())
          .filter((a) => a.status === 'aprobado' && todayIso <= String(a.promisedDate || '').slice(0, 10))
          .map((a) => a.customerId)
      );

      const oldestOverdueByUid = new Map();
      const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
      for (const d of instSnap.docs) {
        const inst = d.data();
        if (inst.status === 'pagada' || Number(inst.remainingUsdCents || 0) <= 0) continue;
        const due = String(inst.dueDate || '').slice(0, 10);
        if (due < todayIso) {
          const days = Math.round((todayMs - Date.parse(`${due}T00:00:00Z`)) / 86400000);
          const prev = oldestOverdueByUid.get(inst.customerId) || 0;
          if (days > prev) oldestOverdueByUid.set(inst.customerId, days);
        }
      }

      const results = [];
      for (const d of usersSnap.docs) {
        const u = d.data();
        if (u.role && u.role !== 'client') continue;
        const name = String(u.fullName || u.email || 'Cliente');
        const idNum = String(u.idNumber || '');
        if (q && !name.toLowerCase().includes(q) && !idNum.toLowerCase().includes(q)) continue;

        const prof = profByUid.get(d.id);
        const maxOverdue = oldestOverdueByUid.get(d.id) || 0;
        const pausedByFlag = prof?.gymAccessStatus === 'en_pausa';
        const pausedByDays = maxOverdue >= cfg.dayFixedFeeAndGymPause && !reviewUids.has(d.id) && !activeAgreementUids.has(d.id);
        const gymAccessStatus = pausedByFlag || pausedByDays ? 'en_pausa' : 'al_dia';

        // STRICT PRIVACY: NEVER return debt amounts, balances, or financial details here
        results.push({
          uid: d.id,
          fullName: name,
          idNumber: idNum,
          gymAccessStatus,
        });
      }

      results.sort((a, b) => a.fullName.localeCompare(b.fullName));
      res.json({ results: results.slice(0, 40) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error verificando entrada.' });
    }
  });

  // Owner Downloadable Case Dossier ("Expediente descargable")
  router.get('/compliance/dossier/:customerId', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede descargar expedientes.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { customerId } = req.params;
      const [userSnap, profSnap, contractsSnap, instSnap, repSnap, agSnap, evSnap] = await Promise.all([
        adminDb.collection('users').doc(customerId).get(),
        adminDb.collection('credit_profiles').doc(customerId).get(),
        adminDb.collection('credit_contracts').get(),
        adminDb.collection('credit_installments').get(),
        adminDb.collection('payment_reports').get(),
        adminDb.collection('payment_agreements').get(),
        adminDb.collection('compliance_events').get(),
      ]);

      const contracts = contractsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) => c.customerId === customerId);
      const installments = instSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((i) => i.customerId === customerId)
        .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
      const paymentReports = repSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.customerId === customerId)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      const agreements = agSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((a) => a.customerId === customerId)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      const complianceEvents = evSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((e) => e.customerId === customerId)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

      res.json({
        generatedAt: new Date().toISOString(),
        customer: userSnap.exists ? { uid: customerId, ...userSnap.data() } : { uid: customerId },
        profile: profSnap.exists ? profSnap.data() : null,
        contracts,
        installments,
        paymentReports,
        agreements,
        complianceEvents,
        note: 'Documento interno para revisión del dueño. Alba Finance nunca envía avisos legales automáticamente ni publica deudores.',
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error generando expediente.' });
    }
  });

  // =========================================================================
  // 23. MEMBERSHIPS: EXPIRY REMINDERS (5/2/0d), SESSION CHECK-IN & ADMIN PAGINATED LIST (20/page)
  // =========================================================================
  async function runMembershipExpiryReminders(adminDb, todayIso) {
    const profSnap = await adminDb.collection('credit_profiles').get();
    const now = new Date().toISOString();
    let membershipRemindersSent = 0;
    let membershipsExpired = 0;

    for (const d of profSnap.docs) {
      const p = d.data();
      const m = p.membership;
      if (!m || m.plan === 'sesion' || !m.endDate) continue;
      const daysLeft = diffIsoDaysServer(todayIso, m.endDate);
      if (daysLeft < 0 && m.status === 'activa') {
        await adminDb.collection('credit_profiles').doc(d.id).update({
          membership: { ...m, status: 'vencida', updatedAt: now },
        });
        membershipsExpired += 1;
        continue;
      }
      if (daysLeft === 5 || daysLeft === 2 || daysLeft === 0) {
        const remId = `MEM_REM_${d.id}_${daysLeft}_${todayIso}`;
        const remRef = adminDb.collection('notifications').doc(remId);
        const remSnap = await remRef.get();
        if (!remSnap.exists) {
          const title =
            daysLeft === 0
              ? 'Tu membresía vence hoy'
              : `Tu membresía vence en ${daysLeft} días`;
          const body =
            daysLeft === 0
              ? `Tu plan (${m.plan}) vence hoy (${m.endDate}). Renueva ahora para seguir entrenando sin interrupciones.`
              : `Te quedan ${daysLeft} días en tu plan (${m.plan}, vence ${m.endDate}). Si renuevas antes, tus días nuevos se suman desde tu fecha final.`;
          await remRef.set({
            recipientUid: d.id,
            title,
            body,
            category: 'membresia_aviso',
            read: false,
            createdAt: now,
          });
          membershipRemindersSent += 1;
        }
      }
    }
    return { membershipRemindersSent, membershipsExpired };
  }

  // Staff/Owner Check-in: verifies access AND deducts 1 use if client's active plan is 'sesion'
  router.post('/compliance/check-in/:customerId', async (req, res) => {
    if (req.albaAuth.role !== 'owner' && req.albaAuth.role !== 'staff') {
      res.status(403).json({ error: 'Solo personal autorizado puede registrar entradas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { customerId } = req.params;
      const now = new Date().toISOString();
      const todayIso = formatCaracasTodayIso();
      const closedConfig = await getGymClosedConfig(adminDb);

      const out = await adminDb.runTransaction(async (tx) => {
        const profRef = adminDb.collection('credit_profiles').doc(customerId);
        const profSnap = await tx.get(profRef);
        const prof = profSnap.exists ? profSnap.data() : null;
        if (prof?.gymAccessStatus === 'en_pausa') {
          return { allowed: false, gymAccessStatus: 'en_pausa', sessionDeducted: false, usesRemaining: 0 };
        }
        const m = prof?.membership || null;
        if (m && m.plan === 'sesion') {
          const uses = Math.max(0, Number(m.usesRemaining || 0));
          if (uses <= 0 || m.status !== 'activa') {
            return { allowed: false, gymAccessStatus: 'en_pausa', sessionDeducted: false, usesRemaining: 0, reason: 'Sin sesiones disponibles' };
          }
          const nextUses = uses - 1;
          const nextMem = {
            ...m,
            usesRemaining: nextUses,
            status: nextUses > 0 ? 'activa' : 'usada',
            updatedAt: now,
          };
          tx.update(profRef, { membership: nextMem, lastReviewedAt: now });
          tx.set(adminDb.collection('audit_logs').doc(), {
            actorUid: req.albaAuth.uid,
            actorEmail: req.albaAuth.email,
            action: 'SESSION_CHECK_IN',
            targetId: customerId,
            details: `Entrada por sesión descontada (${uses} -> ${nextUses} usos restantes).`,
            createdAt: now,
          });
          return { allowed: true, gymAccessStatus: 'al_dia', sessionDeducted: true, usesRemaining: nextUses, membership: nextMem };
        }
        const snap = recomputeMembershipFromHistory({
          membership: m,
          serverTodayCaracas: todayIso,
          config: closedConfig,
        });
        return {
          allowed: true,
          gymAccessStatus: 'al_dia',
          sessionDeducted: false,
          membershipActive: snap.hasMembership,
          daysLeft: snap.daysLeft,
          endDate: snap.endDate,
          gymClosedToday: snap.gymClosedToday,
          serverTodayCaracas: todayIso,
        };
      });

      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error registrando entrada.' });
    }
  });

  async function buildAdminMembershipRows(adminDb, todayIso) {
    const [usersSnap, profSnap, instSnap, legacySnap, closedConfig] = await Promise.all([
      adminDb.collection('users').get(),
      adminDb.collection('credit_profiles').get(),
      adminDb.collection('credit_installments').get(),
      adminDb.collection('fiado_accounts').get(),
      getGymClosedConfig(adminDb),
    ]);

    const profByUid = new Map(profSnap.docs.map((d) => [d.id, d.data()]));
    const legacyByUid = new Map(legacySnap.docs.map((d) => [d.id, d.data()]));
    const debtByUid = new Map();
    const overdueDaysByUid = new Map();

    for (const d of instSnap.docs) {
      const inst = d.data();
      if (inst.status === 'pagada' || inst.status === 'cancelada' || Number(inst.remainingUsdCents || 0) <= 0) continue;
      const uid = inst.customerId;
      if (!uid) continue;
      debtByUid.set(uid, (debtByUid.get(uid) || 0) + Math.round(Number(inst.remainingUsdCents || 0)));
      const due = String(inst.dueDate || '').slice(0, 10);
      if (due && due < todayIso) {
        const od = Math.max(1, diffIsoDaysServer(due, todayIso));
        if (od > (overdueDaysByUid.get(uid) || 0)) overdueDaysByUid.set(uid, od);
      }
    }

    const rows = [];
    for (const d of usersSnap.docs) {
      const u = d.data();
      if (u.role && u.role !== 'client') continue;
      const uid = d.id;
      const prof = profByUid.get(uid);
      const legacy = legacyByUid.get(uid);
      const legacyDebtCents = legacy ? Math.round(Number(legacy.currentDebt || 0) * 100) : 0;
      const debtUsdCents = (debtByUid.get(uid) || 0) + legacyDebtCents;
      const overdueDays = overdueDaysByUid.get(uid) || 0;
      const m = prof?.membership || null;

      const snap = recomputeMembershipFromHistory({
        membership: m,
        serverTodayCaracas: todayIso,
        config: closedConfig,
      });

      const plan = snap.plan;
      const endDate = snap.endDate;
      const totalDays = snap.totalOpenDays;
      const usesRemaining = snap.usesRemaining;
      const daysLeft = m ? snap.daysLeft : null;
      const membershipStatus =
        snap.status === 'usada' ? 'vencida' : snap.status;

      // Urgency score (higher = more urgent): overdue debt > expired > expiring <= 3d > active
      let urgency = 0;
      if (overdueDays > 0) urgency += 10000 + overdueDays * 10;
      if (debtUsdCents > 0) urgency += 5000 + Math.min(4000, debtUsdCents);
      if (membershipStatus === 'vencida') urgency += 3000;
      else if (membershipStatus === 'activa' && typeof daysLeft === 'number' && daysLeft <= 3) urgency += 2000 + (3 - daysLeft) * 100;
      else if (membershipStatus === 'activa' && typeof daysLeft === 'number') urgency += Math.max(0, 1000 - daysLeft);

      rows.push({
        uid,
        fullName: String(u.fullName || u.email || 'Cliente'),
        phone: String(u.phone || ''),
        idNumber: String(u.idNumber || ''),
        tierId: prof?.tierId || 'bronce',
        plan,
        startDate: snap.startDate,
        endDate,
        totalDays,
        daysLeft,
        usesRemaining,
        membershipStatus,
        gymClosedToday: snap.gymClosedToday,
        closedTodayReason: snap.closedTodayReason,
        debtUsdCents,
        overdueDays,
        gymAccessStatus: prof?.gymAccessStatus || 'al_dia',
        urgency,
      });
    }

    return rows;
  }

  // Client authoritative membership snapshot (server clock America/Caracas ONLY)
  router.get('/memberships/me', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const uid = req.albaAuth.uid;
      const serverTodayCaracas = formatCaracasTodayIso();
      const [profSnap, closedConfig] = await Promise.all([
        adminDb.collection('credit_profiles').doc(uid).get(),
        getGymClosedConfig(adminDb),
      ]);
      const prof = profSnap.exists ? profSnap.data() : null;
      const m = prof?.membership || null;
      const snapshot = recomputeMembershipFromHistory({
        membership: m,
        serverTodayCaracas,
        config: closedConfig,
      });
      res.json({
        snapshot,
        adjustments: Array.isArray(m?.adjustments) ? m.adjustments.slice(-10).reverse() : [],
        serverNowIso: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando membresía.' });
    }
  });

  // Closed days calendar config (owner edits; authenticated reads)
  router.get('/memberships/closed-calendar', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso();
      const year = Number(req.query.year || serverTodayCaracas.slice(0, 4)) || 2027;
      const config = await getGymClosedConfig(adminDb);
      res.json({
        serverTodayCaracas,
        year,
        defaultClosedDates: getDefaultClosedDatesForYear(year),
        config,
        gymClosedToday: getClosedDayReason(serverTodayCaracas, config) !== null,
        closedTodayReason: getClosedDayReason(serverTodayCaracas, config),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando calendario.' });
    }
  });

  router.put('/memberships/closed-calendar', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede editar los días cerrados del gimnasio.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { extraClosedDates, removedDefaultClosedDates, weeklyClosedDays } = req.body || {};
      const cleanDateList = (arr) =>
        Array.from(
          new Set(
            (Array.isArray(arr) ? arr : [])
              .map((s) => String(s || '').trim().slice(0, 10))
              .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
          )
        ).sort();
      const cleanWeekly = Array.from(
        new Set(
          (Array.isArray(weeklyClosedDays) ? weeklyClosedDays : [])
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
        )
      ).sort((a, b) => a - b);

      const now = new Date().toISOString();
      const nextConfig = {
        extraClosedDates: cleanDateList(extraClosedDates),
        removedDefaultClosedDates: cleanDateList(removedDefaultClosedDates),
        weeklyClosedDays: cleanWeekly,
        updatedBy: req.albaAuth.uid,
        updatedAt: now,
      };
      await adminDb.collection('gym_closed_calendar').doc('default').set(nextConfig);
      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'UPDATE_GYM_CLOSED_CALENDAR',
        targetId: 'default',
        details: `Días especiales: ${nextConfig.extraClosedDates.length} · Semanales: [${nextConfig.weeklyClosedDays.join(',')}]`,
        createdAt: now,
      });
      res.json(nextConfig);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error guardando calendario.' });
    }
  });

  // Preview how many active clients will receive +1 day for "Cerré el gym"
  router.get('/memberships/closure-preview', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede previsualizar cierres del gimnasio.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const dateIso = String(req.query.date || formatCaracasTodayIso()).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
        res.status(400).json({ error: 'Fecha inválida (use YYYY-MM-DD).' });
        return;
      }
      const closureId = `CLOSURE_${dateIso}`;
      const [closureSnap, profSnap, closedConfig] = await Promise.all([
        adminDb.collection('gym_closures').doc(closureId).get(),
        adminDb.collection('credit_profiles').get(),
        getGymClosedConfig(adminDb),
      ]);
      const alreadyApplied = Boolean(closureSnap.exists && !closureSnap.data()?.undoneAt);
      const affected = [];
      for (const d of profSnap.docs) {
        const p = d.data();
        const m = p?.membership || null;
        if (!m || m.plan === 'sesion') continue;
        const alreadyHas = Array.isArray(m.adjustments) && m.adjustments.some((a) => a.id === closureId && !a.undoneAt);
        if (alreadyHas) continue;
        if (isMembershipActiveOnDate({ membership: m, targetDateIso: dateIso, config: closedConfig })) {
          affected.push({
            uid: d.id,
            fullName: p.customerName || d.id,
            plan: m.plan,
          });
        }
      }
      res.json({
        date: dateIso,
        closureId,
        alreadyApplied,
        affectedCount: affected.length,
        sample: affected.slice(0, 10),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error calculando vista previa.' });
    }
  });

  // "Cerré el gym": adds +1 open day to all active clients on `date`, idempotent per date!
  router.post('/memberships/close-gym', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede registrar un cierre del gimnasio.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const dateIso = String(req.body?.date || formatCaracasTodayIso()).trim().slice(0, 10);
      const reason = String(req.body?.reason || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
        res.status(400).json({ error: 'Fecha inválida (use YYYY-MM-DD).' });
        return;
      }
      if (reason.length < 3) {
        res.status(400).json({ error: 'Indica el motivo del cierre (mínimo 3 caracteres).' });
        return;
      }

      const closureId = `CLOSURE_${dateIso}`;
      const closureRef = adminDb.collection('gym_closures').doc(closureId);
      const existingClosure = await closureRef.get();
      if (existingClosure.exists && !existingClosure.data()?.undoneAt) {
        res.status(409).json({
          error: `La fecha ${dateIso} ya fue registrada como cierre anteriormente. No se puede sumar dos veces.`,
          closure: existingClosure.data(),
        });
        return;
      }

      const now = new Date().toISOString();
      const serverTodayCaracas = formatCaracasTodayIso();
      const [profSnap, closedConfig] = await Promise.all([
        adminDb.collection('credit_profiles').get(),
        getGymClosedConfig(adminDb),
      ]);

      const affectedUids = [];
      for (const d of profSnap.docs) {
        const p = d.data();
        const m = p?.membership || null;
        if (!m || m.plan === 'sesion') continue;
        if (!isMembershipActiveOnDate({ membership: m, targetDateIso: dateIso, config: closedConfig })) continue;

        const existingAdjs = Array.isArray(m.adjustments) ? [...m.adjustments] : [];
        if (existingAdjs.some((a) => a.id === closureId && !a.undoneAt)) continue;

        const nextAdjs = [
          ...existingAdjs.filter((a) => a.id !== closureId),
          {
            id: closureId,
            kind: 'gym_closure',
            deltaDays: 1,
            referenceDate: dateIso,
            reason,
            actorUid: req.albaAuth.uid,
            actorEmail: req.albaAuth.email || OWNER_EMAIL,
            createdAt: now,
            undoneAt: null,
            undoneBy: null,
          },
        ];

        const draftMem = { ...m, adjustments: nextAdjs, updatedAt: now };
        const nextSnap = recomputeMembershipFromHistory({
          membership: draftMem,
          serverTodayCaracas,
          config: closedConfig,
        });
        draftMem.endDate = nextSnap.endDate || m.endDate;
        draftMem.totalDays = nextSnap.totalOpenDays;
        draftMem.status = nextSnap.status === 'activa' ? 'activa' : 'vencida';

        await adminDb.collection('credit_profiles').doc(d.id).update({
          membership: draftMem,
          lastReviewedAt: now,
        });

        await adminDb.collection('notifications').doc(`NOTIF_${closureId}_${d.id}`).set({
          recipientUid: d.id,
          title: 'Se sumó +1 día a tu membresía',
          body: `Por cierre del gimnasio el ${dateIso} (${reason}), extendimos tu membresía 1 día sin costo. Nueva fecha fin: ${draftMem.endDate}.`,
          category: 'membresia_ajuste',
          read: false,
          createdAt: now,
        });

        affectedUids.push(d.id);
      }

      const closureDoc = {
        id: closureId,
        date: dateIso,
        reason,
        affectedCount: affectedUids.length,
        affectedUids,
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email || OWNER_EMAIL,
        createdAt: now,
        undoneAt: null,
        undoneBy: null,
      };
      await closureRef.set(closureDoc);

      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'GYM_CLOSURE_ADD_DAY',
        targetId: closureId,
        details: `Cierre ${dateIso} (${reason}) · +1 día sumado a ${affectedUids.length} clientes activos`,
        createdAt: now,
      });

      res.status(201).json(closureDoc);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error aplicando cierre del gym.' });
    }
  });

  // Undo "Cerré el gym" for a given date
  router.post('/memberships/close-gym/:date/undo', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede deshacer un cierre.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const dateIso = String(req.params.date || '').trim().slice(0, 10);
      const closureId = `CLOSURE_${dateIso}`;
      const closureRef = adminDb.collection('gym_closures').doc(closureId);
      const closureSnap = await closureRef.get();
      if (!closureSnap.exists) {
        res.status(404).json({ error: 'Cierre no encontrado.' });
        return;
      }
      const closure = closureSnap.data();
      if (closure.undoneAt) {
        res.status(409).json({ error: 'Este cierre ya fue deshecho anteriormente.' });
        return;
      }

      const now = new Date().toISOString();
      const serverTodayCaracas = formatCaracasTodayIso();
      const closedConfig = await getGymClosedConfig(adminDb);
      const uids = Array.isArray(closure.affectedUids) ? closure.affectedUids : [];
      let revertedCount = 0;

      for (const uid of uids) {
        const pRef = adminDb.collection('credit_profiles').doc(uid);
        const pSnap = await pRef.get();
        if (!pSnap.exists) continue;
        const p = pSnap.data();
        const m = p?.membership;
        if (!m || !Array.isArray(m.adjustments)) continue;

        let changed = false;
        const nextAdjs = m.adjustments.map((a) => {
          if (a.id === closureId && !a.undoneAt) {
            changed = true;
            return { ...a, undoneAt: now, undoneBy: req.albaAuth.uid };
          }
          return a;
        });
        if (!changed) continue;

        const draftMem = { ...m, adjustments: nextAdjs, updatedAt: now };
        const nextSnap = recomputeMembershipFromHistory({
          membership: draftMem,
          serverTodayCaracas,
          config: closedConfig,
        });
        draftMem.endDate = nextSnap.endDate || m.endDate;
        draftMem.totalDays = nextSnap.totalOpenDays;
        draftMem.status = nextSnap.status === 'activa' ? 'activa' : 'vencida';

        await pRef.update({ membership: draftMem, lastReviewedAt: now });
        revertedCount += 1;
      }

      await closureRef.update({
        undoneAt: now,
        undoneBy: req.albaAuth.uid,
      });

      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'GYM_CLOSURE_UNDO',
        targetId: closureId,
        details: `Deshecho cierre ${dateIso} · revertido en ${revertedCount} clientes`,
        createdAt: now,
      });

      res.json({ undone: true, date: dateIso, revertedCount });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error deshaciendo cierre.' });
    }
  });

  // List recent gym closures for Admin "Deshacer"
  router.get('/memberships/closures', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede consultar el historial de cierres.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const snap = await adminDb.collection('gym_closures').get();
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, 25);
      res.json({ items: list });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error listando cierres.' });
    }
  });

  // Owner per-client "+1 día" / "-1 día" manual adjustment with mandatory reason
  router.post('/memberships/:customerId/adjust', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede ajustar días manualmente.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { customerId } = req.params;
      const deltaDays = Math.trunc(Number(req.body?.deltaDays || 0));
      const reason = String(req.body?.reason || '').trim();
      if (deltaDays === 0 || Math.abs(deltaDays) > 30) {
        res.status(400).json({ error: 'Indica un ajuste válido (ej. +1 o -1 día).' });
        return;
      }
      if (reason.length < 3) {
        res.status(400).json({ error: 'El motivo es obligatorio (mínimo 3 caracteres).' });
        return;
      }

      const closedConfig = await getGymClosedConfig(adminDb);
      const serverTodayCaracas = formatCaracasTodayIso();
      const now = new Date().toISOString();

      const out = await adminDb.runTransaction(async (tx) => {
        const profRef = adminDb.collection('credit_profiles').doc(customerId);
        const profSnap = await tx.get(profRef);
        if (!profSnap.exists) throw new Error('Perfil de cliente no encontrado.');
        const p = profSnap.data();
        const m = p?.membership;
        if (!m || m.plan === 'sesion') {
          throw new Error('Este cliente no tiene una membresía por días activa o editable.');
        }

        const adjId = `ADJ_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const adjRecord = {
          id: adjId,
          kind: 'manual_owner',
          deltaDays,
          referenceDate: serverTodayCaracas,
          reason,
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email || OWNER_EMAIL,
          createdAt: now,
          undoneAt: null,
          undoneBy: null,
        };
        const nextAdjs = [...(Array.isArray(m.adjustments) ? m.adjustments : []), adjRecord];
        const draftMem = { ...m, adjustments: nextAdjs, updatedAt: now };
        const nextSnap = recomputeMembershipFromHistory({
          membership: draftMem,
          serverTodayCaracas,
          config: closedConfig,
        });
        draftMem.endDate = nextSnap.endDate || m.endDate;
        draftMem.totalDays = nextSnap.totalOpenDays;
        draftMem.status = nextSnap.status === 'activa' ? 'activa' : 'vencida';

        tx.update(profRef, { membership: draftMem, lastReviewedAt: now });
        tx.set(adminDb.collection('audit_logs').doc(), {
          actorUid: req.albaAuth.uid,
          actorEmail: req.albaAuth.email,
          action: 'MANUAL_MEMBERSHIP_ADJUST',
          targetId: customerId,
          details: `${deltaDays > 0 ? `+${deltaDays}` : deltaDays} día(s) · Motivo: ${reason} · Nueva fecha fin: ${draftMem.endDate}`,
          createdAt: now,
        });
        if (deltaDays > 0) {
          tx.set(adminDb.collection('notifications').doc(), {
            recipientUid: customerId,
            title: `Se sumó +${deltaDays} día${deltaDays === 1 ? '' : 's'} a tu membresía`,
            body: `${reason}. Nueva fecha fin: ${draftMem.endDate}.`,
            category: 'membresia_ajuste',
            read: false,
            createdAt: now,
          });
        }
        return { adjustment: adjRecord, snapshot: nextSnap };
      });

      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error ajustando días.' });
    }
  });

  // Owner per-client adjustment & activation history
  router.get('/memberships/:customerId/history', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede ver el historial de ajustes.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { customerId } = req.params;
      const serverTodayCaracas = formatCaracasTodayIso();
      const [profSnap, closedConfig] = await Promise.all([
        adminDb.collection('credit_profiles').doc(customerId).get(),
        getGymClosedConfig(adminDb),
      ]);
      const p = profSnap.exists ? profSnap.data() : null;
      const m = p?.membership || null;
      const snapshot = recomputeMembershipFromHistory({
        membership: m,
        serverTodayCaracas,
        config: closedConfig,
      });
      res.json({
        customerId,
        snapshot,
        adjustments: Array.isArray(m?.adjustments) ? [...m.adjustments].reverse() : [],
        activations: Array.isArray(m?.activations) ? [...m.activations].reverse() : [],
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando historial.' });
    }
  });

  // Dry-run recalculation preview of existing active memberships (NEVER takes days away)
  router.get('/memberships/recalculate-preview', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede ejecutar la vista previa de recálculo.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso();
      const [profSnap, closedConfig] = await Promise.all([
        adminDb.collection('credit_profiles').get(),
        getGymClosedConfig(adminDb),
      ]);

      const items = [];
      for (const d of profSnap.docs) {
        const p = d.data();
        const m = p?.membership || null;
        if (!m || m.plan === 'sesion' || !m.startDate) continue;
        const oldEnd = m.endDate || null;
        const oldDaysLeft = oldEnd ? Math.max(0, diffIsoDaysServer(serverTodayCaracas, oldEnd)) : 0;
        if (oldEnd && oldEnd < serverTodayCaracas) continue; // only active memberships

        // Preserve floor so we NEVER take days away from any existing client
        const draft = {
          ...m,
          preservedFloorEndDate: oldEnd && (!m.preservedFloorEndDate || oldEnd > m.preservedFloorEndDate)
            ? oldEnd
            : m.preservedFloorEndDate || oldEnd,
        };
        const snap = recomputeMembershipFromHistory({
          membership: draft,
          serverTodayCaracas,
          config: closedConfig,
        });
        const newEnd = snap.endDate && oldEnd && snap.endDate < oldEnd ? oldEnd : snap.endDate;
        items.push({
          uid: d.id,
          fullName: p.customerName || d.id,
          plan: m.plan,
          startDate: m.startDate,
          before: { endDate: oldEnd, daysLeft: oldDaysLeft },
          after: { endDate: newEnd, daysLeft: snap.daysLeft },
          gainedDays: newEnd && oldEnd ? Math.max(0, diffIsoDaysServer(oldEnd, newEnd)) : 0,
        });
      }

      res.json({
        serverTodayCaracas,
        totalActive: items.length,
        changedCount: items.filter((i) => i.before.endDate !== i.after.endDate).length,
        items,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error generando vista previa.' });
    }
  });

  // Apply recalculation ONLY after explicit owner approval (never reduces any endDate)
  router.post('/memberships/recalculate-apply', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede aplicar el recálculo.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso();
      const now = new Date().toISOString();
      const [profSnap, closedConfig] = await Promise.all([
        adminDb.collection('credit_profiles').get(),
        getGymClosedConfig(adminDb),
      ]);

      let updated = 0;
      for (const d of profSnap.docs) {
        const p = d.data();
        const m = p?.membership || null;
        if (!m || m.plan === 'sesion' || !m.startDate) continue;
        const oldEnd = m.endDate || null;
        if (oldEnd && oldEnd < serverTodayCaracas) continue;

        const floorEnd = oldEnd && (!m.preservedFloorEndDate || oldEnd > m.preservedFloorEndDate)
          ? oldEnd
          : m.preservedFloorEndDate || oldEnd;
        const draft = { ...m, preservedFloorEndDate: floorEnd, updatedAt: now };
        const snap = recomputeMembershipFromHistory({
          membership: draft,
          serverTodayCaracas,
          config: closedConfig,
        });
        const safeEnd = snap.endDate && floorEnd && snap.endDate < floorEnd ? floorEnd : snap.endDate;
        draft.endDate = safeEnd || oldEnd;
        draft.totalDays = snap.totalOpenDays;
        draft.status = snap.status === 'activa' ? 'activa' : 'vencida';

        await adminDb.collection('credit_profiles').doc(d.id).update({
          membership: draft,
          lastReviewedAt: now,
        });
        updated += 1;
      }

      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'MEMBERSHIPS_RECALCULATE_APPLY',
        targetId: 'bulk',
        details: `Recálculo aprobado por dueño aplicado a ${updated} membresías activas (sin quitar días a nadie)`,
        createdAt: now,
      });

      res.json({ applied: true, updated, serverTodayCaracas });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error aplicando recálculo.' });
    }
  });

  // Admin Summary: 4 counters (Activos, Vencen en 3 días, Vencidos, Con deuda)
  router.get('/memberships/admin-summary', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede consultar el resumen de membresías.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const todayIso = formatCaracasTodayIso();
      const rows = await buildAdminMembershipRows(adminDb, todayIso);
      let active = 0;
      let expiringIn3Days = 0;
      let expired = 0;
      let withDebt = 0;

      for (const r of rows) {
        if (r.membershipStatus === 'activa') {
          active += 1;
          if (r.plan !== 'sesion' && typeof r.daysLeft === 'number' && r.daysLeft >= 0 && r.daysLeft <= 3) {
            expiringIn3Days += 1;
          }
        } else if (r.membershipStatus === 'vencida') {
          expired += 1;
        }
        if (r.debtUsdCents > 0) withDebt += 1;
      }

      res.json({ date: todayIso, totalClients: rows.length, active, expiringIn3Days, expired, withDebt });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error calculando contadores.' });
    }
  });

  // Admin Paginated Client List (20 per page, sorted by urgency, search + filter)
  router.get('/memberships/admin-list', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede consultar la lista paginada.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const todayIso = formatCaracasTodayIso();
      const filter = String(req.query.filter || 'all');
      const q = String(req.query.q || '').trim().toLowerCase();
      const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
      const pageSize = Math.min(50, Math.max(1, parseInt(String(req.query.pageSize || '20'), 10) || 20));

      let rows = await buildAdminMembershipRows(adminDb, todayIso);

      if (filter === 'active') {
        rows = rows.filter((r) => r.membershipStatus === 'activa');
      } else if (filter === 'expiring_3d') {
        rows = rows.filter(
          (r) => r.membershipStatus === 'activa' && r.plan !== 'sesion' && typeof r.daysLeft === 'number' && r.daysLeft >= 0 && r.daysLeft <= 3
        );
      } else if (filter === 'expired') {
        rows = rows.filter((r) => r.membershipStatus === 'vencida');
      } else if (filter === 'with_debt') {
        rows = rows.filter((r) => r.debtUsdCents > 0);
      }

      if (q) {
        rows = rows.filter(
          (r) =>
            r.fullName.toLowerCase().includes(q) ||
            r.idNumber.toLowerCase().includes(q) ||
            r.phone.toLowerCase().includes(q)
        );
      }

      rows.sort((a, b) => b.urgency - a.urgency || a.fullName.localeCompare(b.fullName));

      const total = rows.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const startIdx = (safePage - 1) * pageSize;
      const items = rows.slice(startIdx, startIdx + pageSize);

      res.json({
        serverTodayCaracas: todayIso,
        page: safePage,
        pageSize,
        total,
        totalPages,
        items,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error listando clientes.' });
    }
  });

  // =========================================================================
  // CLIENT ACTIVITY (READ-ONLY VIEW — NEVER DELETES OR MODIFIES RECORDS)
  // - Current month computed strictly from server America/Caracas clock
  // - Open pending items (payment in review, pending/overdue installment, active agreement)
  //   always stay on top in "Pendientes", regardless of month
  // - History grouped by year & month + paginated 20/page date-range & search
  // - Strict per-client isolation: always scoped to req.albaAuth.uid
  // =========================================================================
  function toCaracasDateFromValue(rawValue, fallbackIso) {
    const s = String(rawValue || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) return formatCaracasTodayIso(parsed);
    return fallbackIso;
  }

  async function buildClientActivityDataset(adminDb, uid, serverTodayCaracas) {
    const [reportsSnap, contractsSnap, instSnap, agrSnap, profSnap] = await Promise.all([
      adminDb.collection('payment_reports').where('customerId', '==', uid).get(),
      adminDb.collection('credit_contracts').where('customerId', '==', uid).get(),
      adminDb.collection('credit_installments').where('customerId', '==', uid).get(),
      adminDb.collection('payment_agreements').where('customerId', '==', uid).get(),
      adminDb.collection('credit_profiles').doc(uid).get(),
    ]);

    const modLabel = (m) => (m === 'mensualidad' ? 'Mensualidad' : m === 'semana' ? 'Semana' : m === 'sesion' ? 'Sesión' : 'Servicio');
    const pendingItems = [];
    const allItems = [];

    // 1. Payment reports
    for (const d of reportsSnap.docs) {
      const r = { id: d.id, ...d.data() };
      const caracasDate = toCaracasDateFromValue(r.createdAt || r.paymentDate, serverTodayCaracas);
      const monthKey = caracasDate.slice(0, 7);
      const isReverso = String(r.rejectionReason || '').startsWith('REVERSADO');
      const isContado = r.paymentKind === 'contado';
      const isInicial = r.paymentKind === 'inicial';
      const kind = isReverso ? 'ajuste' : isContado ? 'contado' : 'cuota';
      const usdCents = Math.round(Number(r.confirmedUsdCents ?? r.expectedAmountUsdCents ?? 0));
      const serviceText = isContado
        ? `Pago de contado · ${modLabel(r.serviceModality)}`
        : isInicial
          ? `Pago de inicial · ${modLabel(r.serviceModality)}`
          : `Pago de cuota`;
      const statusLabel =
        r.status === 'CONFIRMED'
          ? 'Aprobado'
          : r.status === 'PARTIAL'
            ? 'Aprobado parcial'
            : r.status === 'REJECTED'
              ? isReverso
                ? 'Reversado'
                : 'Rechazado'
              : 'En revisión';

      const item = {
        id: r.id,
        sourceType: 'payment_report',
        kind,
        title: serviceText,
        subtitle: `Ref. ${r.referenceNumber || '—'} · ${r.originBank || 'Banco'}`,
        service: modLabel(r.serviceModality),
        serviceModality: r.serviceModality || null,
        servicePeriodKey: r.servicePeriodKey || null,
        referenceNumber: String(r.referenceNumber || ''),
        originBank: String(r.originBank || ''),
        paymentKind: r.paymentKind || 'cuota',
        installmentId: r.installmentId || null,
        amountUsdCents: usdCents,
        amountVesCents: Math.round(Number(r.reportedAmountVesCents || 0)),
        appliedBcvRate: Number(r.appliedBcvRate || 0) || null,
        appliedBcvEffectiveDate: r.appliedBcvEffectiveDate || null,
        status: r.status || 'PENDING',
        statusLabel,
        isConfirmedPayment: r.status === 'CONFIRMED' || r.status === 'PARTIAL',
        rejectionReason: r.rejectionReason || null,
        caracasDate,
        monthKey,
        createdAt: r.createdAt || `${caracasDate}T12:00:00.000Z`,
      };
      allItems.push(item);

      if (r.status === 'PENDING') {
        pendingItems.push({
          id: `PEND_PAY_${r.id}`,
          pendingType: 'pago_en_revision',
          title: `${serviceText} (en revisión)`,
          subtitle: `Ref. ${r.referenceNumber || '—'} · ${r.originBank || 'Banco'}`,
          amountUsdCents: usdCents,
          caracasDate,
          monthKey,
          statusLabel: 'En revisión',
          tone: 'warning',
          sourceId: r.id,
          item,
        });
      }
    }

    // 2. Credit contracts
    for (const d of contractsSnap.docs) {
      const c = { id: d.id, ...d.data() };
      const caracasDate = toCaracasDateFromValue(c.createdAt, serverTodayCaracas);
      const monthKey = caracasDate.slice(0, 7);
      allItems.push({
        id: c.id,
        sourceType: 'credit_contract',
        kind: 'credito',
        title: `Plan ${modLabel(c.serviceModality)} (${c.installmentCount || 1} cuota${(c.installmentCount || 1) === 1 ? '' : 's'})`,
        subtitle: `Período ${c.servicePeriodKey || '—'}`,
        service: modLabel(c.serviceModality),
        serviceModality: c.serviceModality || null,
        servicePeriodKey: c.servicePeriodKey || null,
        referenceNumber: c.id,
        originBank: 'Alba Credit',
        paymentKind: 'credito',
        installmentId: null,
        amountUsdCents: Math.round(Number(c.totalFinancedCents || 0)),
        amountVesCents: 0,
        appliedBcvRate: null,
        appliedBcvEffectiveDate: null,
        status: c.status || 'activo',
        statusLabel: c.status === 'pagado' ? 'Pagado' : c.status === 'cancelado' ? 'Cancelado' : 'Activo',
        isConfirmedPayment: false,
        rejectionReason: null,
        caracasDate,
        monthKey,
        createdAt: c.createdAt || `${caracasDate}T12:00:00.000Z`,
      });
    }

    // 3. Open installments (pending or overdue -> ALWAYS in Pendientes even from earlier months)
    for (const d of instSnap.docs) {
      const inst = { id: d.id, ...d.data() };
      const rem = Math.round(Number(inst.remainingUsdCents || 0));
      if (inst.status === 'pagada' || inst.status === 'cancelada' || rem <= 0) continue;
      const dueIso = toCaracasDateFromValue(inst.dueDate, serverTodayCaracas);
      const isOverdue = inst.status === 'vencida' || dueIso < serverTodayCaracas;
      pendingItems.push({
        id: `PEND_INST_${inst.id}`,
        pendingType: isOverdue ? 'cuota_vencida' : 'cuota_pendiente',
        title: `Cuota ${inst.installmentNumber || 1}/${inst.totalInstallments || 1} ${isOverdue ? 'vencida' : 'pendiente'}`,
        subtitle: `Vence ${dueIso}`,
        amountUsdCents: rem,
        caracasDate: dueIso,
        monthKey: dueIso.slice(0, 7),
        statusLabel: isOverdue ? 'Vencida' : inst.status === 'en_revision' ? 'En revisión' : 'Pendiente',
        tone: isOverdue ? 'danger' : 'warning',
        sourceId: inst.id,
        installmentId: inst.id,
      });
    }

    // 4. Active payment agreements -> ALWAYS in Pendientes
    for (const d of agrSnap.docs) {
      const agr = { id: d.id, ...d.data() };
      if (!['pendiente', 'aprobado', 'activo'].includes(String(agr.status || ''))) continue;
      const agrDate = toCaracasDateFromValue(agr.promisedDate || agr.createdAt, serverTodayCaracas);
      pendingItems.push({
        id: `PEND_AGR_${agr.id}`,
        pendingType: 'acuerdo_activo',
        title: 'Acuerdo de pago activo',
        subtitle: `Fecha acordada: ${agrDate}`,
        amountUsdCents: Math.round(Number(agr.overdueAmountUsdCents || 0)),
        caracasDate: agrDate,
        monthKey: agrDate.slice(0, 7),
        statusLabel: agr.status === 'pendiente' ? 'Por aprobar' : 'Activo',
        tone: 'info',
        sourceId: agr.id,
      });
    }

    // 5. Membership day adjustments (owner +1/-1 day or Cerré el gym) -> kind: 'ajuste'
    const prof = profSnap.exists ? profSnap.data() : null;
    const adjs = Array.isArray(prof?.membership?.adjustments) ? prof.membership.adjustments : [];
    for (const adj of adjs) {
      const caracasDate = toCaracasDateFromValue(adj.createdAt || adj.referenceDate, serverTodayCaracas);
      const monthKey = caracasDate.slice(0, 7);
      const delta = Math.trunc(Number(adj.deltaDays || 0));
      allItems.push({
        id: adj.id || `ADJ_${caracasDate}`,
        sourceType: 'membership_adjustment',
        kind: 'ajuste',
        title: `Ajuste de membresía (${delta > 0 ? `+${delta}` : delta} día${Math.abs(delta) === 1 ? '' : 's'})`,
        subtitle: adj.reason || (adj.kind === 'gym_closure' ? 'Cierre del gimnasio' : 'Ajuste manual'),
        service: 'Membresía',
        serviceModality: prof?.membership?.plan || null,
        servicePeriodKey: null,
        referenceNumber: adj.id || '',
        originBank: 'Alba Fitness',
        paymentKind: 'ajuste',
        installmentId: null,
        amountUsdCents: 0,
        amountVesCents: 0,
        appliedBcvRate: null,
        appliedBcvEffectiveDate: null,
        status: adj.undoneAt ? 'DESHECHO' : 'APLICADO',
        statusLabel: adj.undoneAt ? 'Deshecho' : 'Aplicado',
        isConfirmedPayment: false,
        rejectionReason: null,
        caracasDate,
        monthKey,
        createdAt: adj.createdAt || `${caracasDate}T12:00:00.000Z`,
      });
    }

    allItems.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    pendingItems.sort((a, b) => {
      const prio = (t) => (t === 'cuota_vencida' ? 0 : t === 'pago_en_revision' ? 1 : t === 'acuerdo_activo' ? 2 : 3);
      return prio(a.pendingType) - prio(b.pendingType) || String(a.caracasDate).localeCompare(String(b.caracasDate));
    });

    return { pendingItems, allItems };
  }

  function filterActivityItems(items, { month, from, to, category, q }) {
    let list = items;
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      list = list.filter((it) => it.monthKey === month);
    }
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
      list = list.filter((it) => it.caracasDate >= from);
    }
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
      list = list.filter((it) => it.caracasDate <= to);
    }
    if (category && category !== 'all' && category !== 'todo') {
      list = list.filter((it) => it.kind === category);
    }
    if (q) {
      const needle = q.toLowerCase();
      list = list.filter((it) => {
        const usdStr = (it.amountUsdCents / 100).toFixed(2);
        const vesStr = (it.amountVesCents / 100).toFixed(2);
        return (
          String(it.referenceNumber || '').toLowerCase().includes(needle) ||
          String(it.title || '').toLowerCase().includes(needle) ||
          String(it.subtitle || '').toLowerCase().includes(needle) ||
          String(it.service || '').toLowerCase().includes(needle) ||
          usdStr.includes(needle) ||
          vesStr.includes(needle)
        );
      });
    }
    return list;
  }

  // 1. Main view: current Caracas month (20/page) + cross-month Pendientes
  router.get('/activity/summary', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const uid = req.albaAuth.uid;
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const currentMonth = serverTodayCaracas.slice(0, 7);
      const category = String(req.query.category || 'all');
      const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
      const pageSize = Math.min(50, Math.max(1, parseInt(String(req.query.pageSize || '20'), 10) || 20));

      const { pendingItems, allItems } = await buildClientActivityDataset(adminDb, uid, serverTodayCaracas);
      const currentMonthAll = allItems.filter((it) => it.monthKey === currentMonth);
      const filtered = filterActivityItems(currentMonthAll, { category });
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const items = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

      const monthTotalPaidUsdCents = currentMonthAll
        .filter((it) => it.isConfirmedPayment)
        .reduce((acc, it) => acc + it.amountUsdCents, 0);
      const hasHistory = allItems.some((it) => it.monthKey !== currentMonth);

      res.json({
        serverTodayCaracas,
        currentMonth,
        pendingItems,
        monthTotalPaidUsdCents,
        monthTotalCount: currentMonthAll.length,
        hasHistory,
        page: safePage,
        pageSize,
        total,
        totalPages,
        items,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando actividad.' });
    }
  });

  // 2. History index: list of years and months with total paid & movement count
  router.get('/activity/months', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const uid = req.albaAuth.uid;
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const { allItems } = await buildClientActivityDataset(adminDb, uid, serverTodayCaracas);

      const byMonth = new Map();
      for (const it of allItems) {
        const mk = it.monthKey;
        if (!byMonth.has(mk)) {
          const [yStr, mStr] = mk.split('-');
          byMonth.set(mk, {
            monthKey: mk,
            year: Number(yStr),
            month: Number(mStr),
            count: 0,
            totalPaidUsdCents: 0,
          });
        }
        const entry = byMonth.get(mk);
        entry.count += 1;
        if (it.isConfirmedPayment) {
          entry.totalPaidUsdCents += it.amountUsdCents;
        }
      }

      const months = Array.from(byMonth.values()).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
      const yearsMap = new Map();
      for (const m of months) {
        if (!yearsMap.has(m.year)) yearsMap.set(m.year, []);
        yearsMap.get(m.year).push(m);
      }
      const years = Array.from(yearsMap.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([year, list]) => ({
          year,
          totalCount: list.reduce((s, x) => s + x.count, 0),
          totalPaidUsdCents: list.reduce((s, x) => s + x.totalPaidUsdCents, 0),
          months: list,
        }));

      res.json({
        serverTodayCaracas,
        currentMonth: serverTodayCaracas.slice(0, 7),
        years,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando historial por meses.' });
    }
  });

  // 3. Paginated (20/page) query across a month, date range, category, or global search
  router.get('/activity/items', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const uid = req.albaAuth.uid;
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const month = String(req.query.month || '').trim();
      const from = String(req.query.from || '').trim();
      const to = String(req.query.to || '').trim();
      const category = String(req.query.category || 'all').trim();
      const q = String(req.query.q || '').trim();
      const exportAll = String(req.query.exportAll || '') === '1';
      const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
      const pageSize = exportAll
        ? 500
        : Math.min(50, Math.max(1, parseInt(String(req.query.pageSize || '20'), 10) || 20));

      const { allItems } = await buildClientActivityDataset(adminDb, uid, serverTodayCaracas);
      const filtered = filterActivityItems(allItems, { month, from, to, category, q });
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = exportAll ? 1 : Math.min(page, totalPages);
      const items = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
      const totalPaidUsdCents = filtered
        .filter((it) => it.isConfirmedPayment)
        .reduce((acc, it) => acc + it.amountUsdCents, 0);

      res.json({
        serverTodayCaracas,
        page: safePage,
        pageSize,
        total,
        totalPages,
        totalPaidUsdCents,
        items,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando movimientos.' });
    }
  });

  // =========================================================================
  // SPECIAL OFFERS & PROMOTIONAL PRICING (CONTADO ONLY, OWNER MANAGED)
  // =========================================================================
  const OFFER_REGULAR_PRICES_CENTS = { sesion: 150, semana: 500, mensualidad: 1800 };

  function sanitizeOfferPayload(body, actorUid, now) {
    const name = String(body?.name || '').trim();
    if (name.length < 2 || name.length > 100) {
      throw new Error('El nombre de la oferta es obligatorio (2 a 100 caracteres).');
    }
    const serviceModality = String(body?.serviceModality || 'mensualidad').trim();
    if (!Object.prototype.hasOwnProperty.call(OFFER_REGULAR_PRICES_CENTS, serviceModality)) {
      throw new Error('Servicio inválido (use mensualidad, semana o sesion).');
    }
    const regularPriceUsdCents = OFFER_REGULAR_PRICES_CENTS[serviceModality];
    const specialPriceUsdCents = Math.round(Number(body?.specialPriceUsdCents || 0));
    if (!Number.isFinite(specialPriceUsdCents) || specialPriceUsdCents <= 0 || specialPriceUsdCents >= 500000) {
      throw new Error('Precio especial en USD inválido.');
    }
    const defaultDays = serviceModality === 'mensualidad' ? 30 : serviceModality === 'semana' ? 7 : 1;
    const durationDays = Math.max(1, Math.min(365, Math.trunc(Number(body?.durationDays || defaultDays))));
    const startDate = String(body?.startDate || '').trim().slice(0, 10);
    const endDate = String(body?.endDate || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || endDate < startDate) {
      throw new Error('Fechas de inicio y fin inválidas (YYYY-MM-DD, fin >= inicio).');
    }
    const audienceType = ['all', 'tier', 'clients'].includes(String(body?.audienceType || 'all'))
      ? String(body?.audienceType || 'all')
      : 'all';
    const targetTierId =
      audienceType === 'tier' && ['bronce', 'plata', 'oro', 'platino'].includes(String(body?.targetTierId || ''))
        ? String(body.targetTierId)
        : null;
    if (audienceType === 'tier' && !targetTierId) {
      throw new Error('Selecciona el nivel destinatario de la oferta.');
    }
    const targetClientIds =
      audienceType === 'clients'
        ? Array.from(new Set((Array.isArray(body?.targetClientIds) ? body.targetClientIds : []).map((s) => String(s).trim()).filter(Boolean)))
        : [];
    if (audienceType === 'clients' && targetClientIds.length === 0) {
      throw new Error('Selecciona al menos un cliente para esta oferta.');
    }
    const maxUsesPerClient = Math.max(1, Math.min(50, Math.trunc(Number(body?.maxUsesPerClient || 1))));
    const note = String(body?.note || '').trim().slice(0, 300);

    return {
      name,
      serviceModality,
      regularPriceUsdCents,
      specialPriceUsdCents,
      durationDays,
      startDate,
      endDate,
      audienceType,
      targetTierId,
      targetClientIds,
      maxUsesPerClient,
      note,
      updatedBy: actorUid,
      updatedAt: now,
    };
  }

  // Client or Staff/Owner: list currently active & eligible offers for a customer
  router.get('/offers/available', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const targetUid =
        (req.albaAuth.role === 'owner' || req.albaAuth.role === 'staff') && req.query.customerId
          ? String(req.query.customerId).trim()
          : req.albaAuth.uid;
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());

      const [offersSnap, profSnap, usagesSnap] = await Promise.all([
        adminDb.collection('special_offers').get(),
        adminDb.collection('credit_profiles').doc(targetUid).get(),
        adminDb.collection('offer_usages').where('customerId', '==', targetUid).get(),
      ]);

      const tierId = profSnap.exists ? profSnap.data()?.tierId || 'bronce' : 'bronce';
      const usageByOfferId = new Map(usagesSnap.docs.map((d) => [d.data()?.offerId, d.data()]));

      const available = [];
      for (const d of offersSnap.docs) {
        const offer = { id: d.id, ...d.data() };
        const usageDoc = usageByOfferId.get(offer.id) || { usedCount: 0, reservedCount: 0 };
        try {
          const { remainingUses } = validateSpecialOfferForCustomer({
            offer,
            usageDoc,
            customerId: targetUid,
            tierId,
            serverTodayCaracas,
          });
          available.push({
            id: offer.id,
            name: offer.name,
            serviceModality: offer.serviceModality,
            regularPriceUsdCents: offer.regularPriceUsdCents || OFFER_REGULAR_PRICES_CENTS[offer.serviceModality] || 1800,
            specialPriceUsdCents: offer.specialPriceUsdCents,
            savingsUsdCents: Math.max(0, (offer.regularPriceUsdCents || 0) - offer.specialPriceUsdCents),
            durationDays: offer.durationDays,
            startDate: offer.startDate,
            endDate: offer.endDate,
            note: offer.note || '',
            remainingUses,
            maxUsesPerClient: offer.maxUsesPerClient || 1,
          });
        } catch {
          // Not eligible or expired/exhausted -> do not expose
        }
      }

      available.sort((a, b) => a.endDate.localeCompare(b.endDate) || a.specialPriceUsdCents - b.specialPriceUsdCents);
      res.json({ serverTodayCaracas, items: available });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando ofertas.' });
    }
  });

  // Owner: list all offers with status (activa | programada | vencida | pausada) and usage count
  router.get('/offers/admin', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede administrar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const snap = await adminDb.collection('special_offers').get();
      const items = snap.docs
        .map((d) => {
          const o = { id: d.id, ...d.data() };
          return {
            ...o,
            computedStatus: computeOfferStatus(o, serverTodayCaracas),
            totalUsesCount: Math.max(0, Number(o.totalUsesCount || 0)),
          };
        })
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ serverTodayCaracas, items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error listando ofertas.' });
    }
  });

  // Owner: create new offer
  router.post('/offers', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede crear ofertas especiales.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const now = new Date().toISOString();
      const clean = sanitizeOfferPayload(req.body, req.albaAuth.uid, now);
      const offerId = `OFR_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const docData = {
        id: offerId,
        ...clean,
        paused: false,
        totalUsesCount: 0,
        createdBy: req.albaAuth.uid,
        createdAt: now,
      };
      await adminDb.collection('special_offers').doc(offerId).set(docData);
      await adminDb.collection('audit_logs').doc().set({
        actorUid: req.albaAuth.uid,
        actorEmail: req.albaAuth.email,
        action: 'CREATE_SPECIAL_OFFER',
        targetId: offerId,
        details: `Oferta "${clean.name}" ($${(clean.specialPriceUsdCents / 100).toFixed(2)}, ${clean.durationDays}d, ${clean.startDate}..${clean.endDate})`,
        createdAt: now,
      });
      res.status(201).json(docData);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error creando oferta.' });
    }
  });

  // Owner: edit offer
  router.put('/offers/:offerId', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede editar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { offerId } = req.params;
      const ref = adminDb.collection('special_offers').doc(offerId);
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Oferta no encontrada.' });
        return;
      }
      const now = new Date().toISOString();
      const clean = sanitizeOfferPayload(req.body, req.albaAuth.uid, now);
      const updated = { ...snap.data(), ...clean, id: offerId };
      await ref.set(updated);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error editando oferta.' });
    }
  });

  // Owner: pause/resume offer
  router.post('/offers/:offerId/toggle-pause', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede pausar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { offerId } = req.params;
      const ref = adminDb.collection('special_offers').doc(offerId);
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Oferta no encontrada.' });
        return;
      }
      const prev = snap.data();
      const nextPaused = !prev.paused;
      const now = new Date().toISOString();
      await ref.update({ paused: nextPaused, updatedBy: req.albaAuth.uid, updatedAt: now });
      res.json({ id: offerId, paused: nextPaused });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error actualizando estado.' });
    }
  });

  // Owner: duplicate offer
  router.post('/offers/:offerId/duplicate', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede duplicar ofertas.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const { offerId } = req.params;
      const snap = await adminDb.collection('special_offers').doc(offerId).get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Oferta no encontrada.' });
        return;
      }
      const prev = snap.data();
      const now = new Date().toISOString();
      const newId = `OFR_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const copy = {
        ...prev,
        id: newId,
        name: `${prev.name} (Copia)`.slice(0, 100),
        paused: false,
        totalUsesCount: 0,
        createdBy: req.albaAuth.uid,
        createdAt: now,
        updatedBy: req.albaAuth.uid,
        updatedAt: now,
      };
      await adminDb.collection('special_offers').doc(newId).set(copy);
      res.status(201).json(copy);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error duplicando oferta.' });
    }
  });

  return router;
}

/**
 * Rule 1B-F: Automatic Caracas-time BCV polling scheduler.
 * - On business days: runs at 06:00, 10:00, and every 10 minutes from 15:30 to 20:00 (America/Caracas)
 *   until tomorrow's official BCV rate is captured.
 * - Never crashes the server if bcv.org.ve is unreachable.
 */
export function startBcvAutoScheduler(options = {}) {
  const intervalMs = Number(options.intervalMs || 10 * 60 * 1000); // every 10 min
  let lastSyncedKey = '';
  let lastAlertedDay = '';

  const tick = async () => {
    try {
      const now = new Date();
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Caracas',
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(now);
      const getPart = (t) => parts.find((p) => p.type === t)?.value || '';
      const weekday = getPart('weekday');
      if (weekday === 'Sat' || weekday === 'Sun') return;

      const hour = Number(getPart('hour'));
      const minute = Number(getPart('minute'));
      const mins = hour * 60 + minute;
      const inMorningSlot = (mins >= 360 && mins < 370) || (mins >= 600 && mins < 610); // 6:00, 10:00
      const inAfternoonWindow = mins >= 930 && mins <= 1200; // 15:30 - 20:00
      if (!inMorningSlot && !inAfternoonWindow) return;

      const todayCaracas = `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
      const slotKey = `${todayCaracas}_${Math.floor(mins / 10)}`;
      if (slotKey === lastSyncedKey) return;
      lastSyncedKey = slotKey;

      const { adminDb } = getFirebaseAdmin();
      let capturedNextDay = false;
      try {
        const fetched = await fetchBcvWithFallback(todayCaracas);
        const { rate, effectiveDate } = fetched;
        if (effectiveDate > todayCaracas) capturedNextDay = true;
        const payloadHash = crypto.createHash('sha256').update(`bcv:${rate}:${effectiveDate}`).digest('hex').slice(0, 24);
        const docId = `BCV_${effectiveDate}_${payloadHash.slice(0, 8)}`;

        await adminDb.collection('bcv_rates').doc(docId).set({
          id: docId,
          source: fetched.source || 'BCV Oficial (Automático)',
          sourceUrl: fetched.sourceUrl || 'https://www.bcv.org.ve/',
          rate,
          currencyPair: 'USD/VES',
          effectiveDate,
          publishedAt: now.toISOString(),
          fetchedAt: now.toISOString(),
          verificationStatus: 'VERIFICADO',
          payloadHash,
          metadata: 'Captura automática programada (hora Caracas)',
        });
      } catch {
        // Non-fatal: handled by owner alert below if afternoon window closes without new rate
      }

      // Rule 1B-F: If afternoon window closes (19:50-20:00 Caracas) without a new next-day rate, alert the owner once
      if (!capturedNextDay && mins >= 1190 && mins <= 1200 && lastAlertedDay !== todayCaracas) {
        lastAlertedDay = todayCaracas;
        const ownerSnap = await adminDb.collection('users').where('email', '==', OWNER_EMAIL).limit(1).get();
        const ownerUid = !ownerSnap.empty ? ownerSnap.docs[0].id : null;
        if (ownerUid) {
          await adminDb.collection('notifications').doc(`BCV_ALERT_${todayCaracas}`).set({
            recipientUid: ownerUid,
            title: 'Tasa BCV nueva no recibida hoy',
            body: `Al cierre de las 8:00 p. m. (${todayCaracas}) no se detectó nueva tasa oficial en bcv.org.ve. La tasa vigente sigue activa y puedes usar carga manual como respaldo.`,
            category: 'bcv_alerta',
            read: false,
            createdAt: now.toISOString(),
          });
        }
      }
    } catch {
      // Non-fatal: never disturb serving requests if bcv.org.ve times out
    }
  };

  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}
