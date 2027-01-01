import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OWNER_EMAIL = 'yersontorrealbayltc@gmail.com';
const TIER_ORDER = ['bronce', 'plata', 'oro', 'platino'];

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

function computeFeeCents(principalCents, feeBps) {
  return Math.floor((principalCents * feeBps + 5000) / 10000);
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
    bronce: { tierId: 'bronce', label: 'Bronce', creditLimitCents: 600, financingFeeBps: 1800, minPointsRequired: 0, minCompletedCredits: 0, maxAllowedLatePayments: 0 },
    plata: { tierId: 'plata', label: 'Plata', creditLimitCents: 900, financingFeeBps: 1500, minPointsRequired: 30, minCompletedCredits: 1, maxAllowedLatePayments: 0 },
    oro: { tierId: 'oro', label: 'Oro', creditLimitCents: 1800, financingFeeBps: 1200, minPointsRequired: 70, minCompletedCredits: 2, maxAllowedLatePayments: 0 },
    platino: { tierId: 'platino', label: 'Platino', creditLimitCents: 2700, financingFeeBps: 1000, minPointsRequired: 120, minCompletedCredits: 4, maxAllowedLatePayments: 0 },
  },
  updatedBy: 'system-simulation',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const rateBuckets = new Map();
function checkRateLimit(key, maxRequests = 40, windowMs = 60_000) {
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

  async function getLatestOfficialBcvRate(adminDb) {
    const snap = await adminDb.collection('bcv_rates').orderBy('fetchedAt', 'desc').limit(1).get();
    if (snap.empty) return null;
    return { id: snap.docs[0].id, ...snap.docs[0].data() };
  }

  // 1. Get latest official BCV rate + authoritative VES quote (supports weekends & VE holidays)
  router.get('/bcv/latest', async (req, res) => {
    try {
      const { adminDb } = resolveServices();
      const [latest, rules] = await Promise.all([
        getLatestOfficialBcvRate(adminDb),
        getActiveRuleVersion(adminDb),
      ]);
      const usdCents = req.query.usdCents !== undefined ? Number(req.query.usdCents) : null;
      const today = String(req.query.date || todayIsoDate()).slice(0, 10);

      if (!latest || latest.verificationStatus === 'INDISPONIBLE' || !Number.isFinite(latest.rate) || latest.rate <= 0) {
        res.json({
          available: false,
          verificationStatus: 'INDISPONIBLE',
          rate: null,
          effectiveDate: null,
          vesCents: null,
          warning: 'Tasa oficial BCV no disponible o no verificable.',
        });
        return;
      }

      const exact = latest.effectiveDate === today;
      const nonBiz = isNonBusinessDay(today, rules.venezuelaHolidays || DEFAULT_VENEZUELA_HOLIDAYS);
      if (!exact && (!nonBiz || !rules.allowWeekendHolidayLastOfficialBcv)) {
        res.json({
          available: false,
          verificationStatus: 'DESACTUALIZADO',
          rate: latest.rate,
          effectiveDate: latest.effectiveDate,
          fetchedAt: latest.fetchedAt,
          source: latest.source,
          vesCents: null,
          warning: `Tasa BCV desactualizada (${latest.effectiveDate}).`,
        });
        return;
      }

      res.json({
        available: true,
        verificationStatus: latest.verificationStatus,
        rate: latest.rate,
        effectiveDate: latest.effectiveDate,
        fetchedAt: latest.fetchedAt,
        source: latest.source,
        usedWeekendHolidayFallback: !exact && nonBiz,
        vesCents: Number.isInteger(usdCents) && usdCents >= 0 ? convertUsdCentsToVesCents(usdCents, latest.rate) : null,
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
          const resp = await fetch('https://www.bcv.org.ve/', {
            signal: AbortSignal.timeout(8000),
            headers: { 'User-Agent': 'AlbaFinance-BCV-Verifier/1.0' },
          });
          if (!resp.ok) throw new Error(`HTTP ${resp.status} desde bcv.org.ve`);
          const html = await resp.text();
          rawEvidence = html.slice(0, 8000);
          const usdMatch = html.match(/id="dolar"[\s\S]*?<strong>\s*([0-9]+,[0-9]+)\s*<\/strong>/i);
          if (!usdMatch) throw new Error('Estructura HTML de bcv.org.ve no reconocida.');
          rate = Number(usdMatch[1].replace(',', '.'));
          if (!Number.isFinite(rate) || rate <= 0) throw new Error('Valor numérico BCV inválido.');
          rate = Math.round(rate * 10000) / 10000;

          const dateMatch = html.match(/date-display-single[^>]*content="(\d{4}-\d{2}-\d{2})/i);
          if (dateMatch && dateMatch[1]) {
            effDate = dateMatch[1];
          } else {
            verificationStatus = 'DESACTUALIZADO';
          }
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
        dueDates,
        acceptedByCustomerAt,
        idempotencyKey,
      } = req.body || {};

      const AUTHORIZED_TARIFFS_CENTS = {
        sesion: 150,
        semana: 500,
        mensualidad: 1800,
      };
      const targetCustomerId = String(customerId || '').trim();
      if (!targetCustomerId || !servicePeriodKey || !Array.isArray(dueDates) || !idempotencyKey) {
        res.status(400).json({ error: 'Datos incompletos para originar crédito.' });
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(AUTHORIZED_TARIFFS_CENTS, serviceModality)) {
        res.status(400).json({ error: 'Modalidad de servicio no autorizada (use sesion, semana o mensualidad).' });
        return;
      }

      const rules = await getActiveRuleVersion(adminDb);
      if (!rules.albaCreditEnabled) {
        res.status(403).json({ error: 'Alba Credit está deshabilitado por feature flag.' });
        return;
      }

      const count = Number(installmentCount);
      const principalCents = AUTHORIZED_TARIFFS_CENTS[serviceModality];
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

        const feeBps =
          rules.environmentMode === 'produccion' && !rules.financingFeesLegalApproved
            ? 0
            : rules.tiers[profile.tierId]?.financingFeeBps ?? 0;
        const feeCents = computeFeeCents(principalCents, feeBps);
        const totalFinancedCents = principalCents + feeCents;

        if (totalFinancedCents > profile.availableCreditCents) {
          throw new Error('Cupo individual insuficiente para este financiamiento.');
        }

        // Atomic single-document exposure counter ensures real write-conflict protection on concurrent originations
        const gymExposure = exposureSnap.exists ? Number(exposureSnap.data().totalUsedCreditCents || 0) : 0;
        if (gymExposure + totalFinancedCents > rules.globalExposureLimitCents) {
          throw new Error('Límite global de exposición crediticia del gimnasio alcanzado.');
        }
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
          const dueMonth = dueDate.slice(0, 7);
          monthCounts[dueMonth] = (monthCounts[dueMonth] || 0) + 1;
          if (monthCounts[dueMonth] > Math.min(3, rules.maxInstallmentsPerCalendarMonth)) {
            throw new Error(`Límite mensual excedido: ya existen 3 cuotas venciendo en ${dueMonth}.`);
          }
          return { installmentNumber: idx + 1, dueDate, dueMonth, amountUsdCents: amt };
        });

        const contract = {
          id: contractId,
          customerId: targetCustomerId,
          customerName: profile.customerName,
          serviceModality,
          servicePeriodKey,
          cashPriceCents: principalCents,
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
          createdBy: req.albaAuth.uid,
          createdAt: now,
        };

        tx.set(contractRef, contract);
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
        const updatedProfile = {
          ...profile,
          usedCreditCents: nextUsed,
          availableCreditCents: Math.max(0, profile.creditLimitCents - nextUsed),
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

      if (!installmentId || !bankAccountId || !originBank || !referenceNumber || !receiptImageDataUrl || !idempotencyKey) {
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
      if (!bankSnap.docs.some((d) => d.id === bankAccountId)) {
        res.status(400).json({ error: 'Cuenta bancaria receptora inválida o inactiva.' });
        return;
      }
      if (!latestBcv || latestBcv.verificationStatus === 'INDISPONIBLE' || !latestBcv.rate) {
        res.status(503).json({ error: 'Tasa oficial BCV no disponible. No se puede calcular el monto en VES.' });
        return;
      }

      const fp = refFingerprint(originBank, referenceNumber);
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
          throw new Error(`La referencia ${referenceNumber} del banco ${originBank} ya fue reportada o confirmada.`);
        }

        const expectedVesCents = convertUsdCentsToVesCents(inst.remainingUsdCents, latestBcv.rate);
        const docData = {
          id: reportId,
          customerId: inst.customerId,
          customerName: req.albaAuth.email,
          contractId: inst.contractId,
          installmentId,
          bankAccountId,
          originBank: String(originBank).trim(),
          referenceNumber: String(referenceNumber).trim(),
          referenceFingerprint: fp,
          reportedAmountVesCents: Number(reportedAmountVesCents),
          expectedAmountVesCents: expectedVesCents,
          expectedAmountUsdCents: inst.remainingUsdCents,
          appliedBcvRate: latestBcv.rate,
          appliedBcvEffectiveDate: latestBcv.effectiveDate,
          paymentDate: paymentDate || todayIsoDate(),
          receiptImageDataUrl: String(receiptImageDataUrl).slice(0, 350000),
          status: 'PENDING',
          rejectionReason: null,
          reviewedBy: null,
          reviewedAt: null,
          confirmedUsdCents: null,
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
      const rules = await getActiveRuleVersion(adminDb);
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

        const pointsDelta =
          punctualCount * rules.pointsPerPunctualPayment +
          earlyCount * rules.bonusPointsEarlyPayment -
          lateCount * rules.penaltyPointsLatePayment;
        const nextUsed = Math.max(0, profile.usedCreditCents - usdToApply);
        const draftProfile = {
          ...profile,
          points: Math.max(0, profile.points + pointsDelta),
          usedCreditCents: nextUsed,
          punctualPayments: profile.punctualPayments + punctualCount,
          latePayments: profile.latePayments + lateCount,
          completedCredits: profile.completedCredits + completedCreditsDelta,
          lastReviewedAt: now,
        };
        const nextTier = evaluateTierProgression(draftProfile, rules);
        const nextLimit = Math.max(profile.creditLimitCents, rules.tiers[nextTier]?.creditLimitCents || profile.creditLimitCents);

        tx.update(profileRef, {
          ...draftProfile,
          tierId: nextTier,
          creditLimitCents: nextLimit,
          availableCreditCents: Math.max(0, nextLimit - nextUsed),
        });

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

        return { status: nextStatus, confirmedUsdCents: usdToApply, tierId: nextTier, installmentsUpdated: instList.length };
      });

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
        tx.update(adminDb.collection('credit_installments').doc(rep.installmentId), {
          status: 'pendiente',
        });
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
          title: 'Reporte de pago rechazado',
          body: `Tu reporte ref. ${rep.referenceNumber} fue rechazado. Motivo: ${String(reason).trim()}`,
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

        const amountToReverse = Number(rep.confirmedUsdCents || rep.expectedAmountUsdCents);
        const instRef = adminDb.collection('credit_installments').doc(rep.installmentId);
        const contractRef = adminDb.collection('credit_contracts').doc(rep.contractId);
        const profileRef = adminDb.collection('credit_profiles').doc(rep.customerId);
        const exposureRef = adminDb.collection('gym_exposure').doc('summary');

        const [instSnap, contractSnap, profileSnap, exposureSnap] = await Promise.all([
          tx.get(instRef),
          tx.get(contractRef),
          tx.get(profileRef),
          tx.get(exposureRef),
        ]);

        const inst = instSnap.data();
        const contract = contractSnap.data();
        const profile = profileSnap.data();
        const curExposure = exposureSnap.exists ? Number(exposureSnap.data().totalUsedCreditCents || 0) : 0;

        tx.update(reportRef, {
          status: 'REJECTED',
          rejectionReason: `REVERSADO: ${String(reason).trim()}`,
          reversedAt: now,
          reversedBy: req.albaAuth.uid,
        });

        tx.update(instRef, {
          paidUsdCents: Math.max(0, inst.paidUsdCents - amountToReverse),
          remainingUsdCents: inst.remainingUsdCents + amountToReverse,
          status: 'pendiente',
          paidAt: null,
        });

        tx.update(contractRef, {
          paidUsdCents: Math.max(0, contract.paidUsdCents - amountToReverse),
          remainingUsdCents: contract.remainingUsdCents + amountToReverse,
          status: 'activo',
        });

        const nextUsed = profile.usedCreditCents + amountToReverse;
        tx.update(profileRef, {
          usedCreditCents: nextUsed,
          availableCreditCents: Math.max(0, profile.creditLimitCents - nextUsed),
          lastReviewedAt: now,
        });

        tx.set(exposureRef, {
          totalUsedCreditCents: curExposure + amountToReverse,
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
          amountUsdCents: amountToReverse,
          amountVesCents: rep.reportedAmountVesCents,
          bcvRateSnapshot: rep.appliedBcvRate,
          description: `Asiento compensatorio / Reverso ref. ${rep.referenceNumber}: ${String(reason).trim()}`,
          actorUid: req.albaAuth.uid,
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
      if (!bankAccountId || !originBank || !referenceNumber || !receiptImageDataUrl || !idempotencyKey) {
        res.status(400).json({ error: 'Faltan datos obligatorios del reporte de pago.' });
        return;
      }
      if (!Number.isInteger(Number(reportedAmountVesCents)) || Number(reportedAmountVesCents) <= 0) {
        res.status(400).json({ error: 'El monto reportado en VES debe ser un entero positivo en centavos.' });
        return;
      }

      const bankSnap = await adminDb.collection('bank_accounts').doc(String(bankAccountId)).get();
      if (!bankSnap.exists || bankSnap.data()?.active !== true) {
        res.status(400).json({ error: 'La cuenta bancaria receptora no está activa.' });
        return;
      }

      const latestBcv = await getLatestOfficialBcvRate(adminDb);
      const todayIso = new Date().toISOString().slice(0, 10);
      if (!latestBcv || latestBcv.verificationStatus === 'INDISPONIBLE' || !latestBcv.rate) {
        res.status(503).json({ error: 'Tasa oficial BCV no disponible.' });
        return;
      }

      const cleanIds = Array.from(new Set(installmentIds.map(String)));
      const reportId = `REP_${String(idempotencyKey).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)}`;
      const fingerprint = refFingerprint(originBank, referenceNumber);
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
        const expectedAmountVesCents = convertUsdCentsToVesCents(expectedAmountUsdCents, latestBcv.rate);

        const reportDoc = {
          id: reportId,
          installmentId: insts[0].id,
          installmentIds: insts.map((i) => i.id),
          contractId: insts[0].contractId,
          customerId: ownerUid,
          customerName,
          bankAccountId: String(bankAccountId),
          originBank: String(originBank).trim(),
          referenceNumber: String(referenceNumber).trim(),
          referenceFingerprint: fingerprint,
          reportedAmountVesCents: Number(reportedAmountVesCents),
          expectedAmountVesCents,
          expectedAmountUsdCents,
          appliedBcvRate: latestBcv.rate,
          appliedBcvEffectiveDate: latestBcv.effectiveDate,
          paymentDate: String(paymentDate || todayIso),
          receiptImageDataUrl: String(receiptImageDataUrl),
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

  return router;
}
