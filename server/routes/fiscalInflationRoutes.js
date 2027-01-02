import https from 'node:https';
import { formatCaracasTodayIso } from '../../shared/albaCredit/membershipEngineCore.js';
import {
  DEFAULT_FISCAL_CONFIG,
  DEFAULT_FISCAL_OBLIGATIONS,
  computeFiscalLedger,
  computeInflationMetrics,
  resolveBcvRatesForDate,
  resolveInpcForDate,
} from '../../shared/albaCredit/fiscalInflationEngine.js';

/**
 * Attempts to read official INPC data from https://www.bcv.org.ve/estadisticas/consumidor
 * using an HTTPS agent with rejectUnauthorized: false scoped strictly to bcv.org.ve.
 * Never invents an unpublished month; returns { ok: false } if unavailable so owner can use manual entry.
 */
async function fetchOfficialInpcFromBcv(timeoutMs = 12000) {
  return new Promise((resolve) => {
    try {
      const req = https.get(
        'https://www.bcv.org.ve/estadisticas/consumidor',
        {
          agent: new https.Agent({ rejectUnauthorized: false }),
          timeout: timeoutMs,
          headers: { 'User-Agent': 'AlbaFinance/1.0 (+https://alba-finance.app)' },
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 400) {
            res.resume();
            resolve({ ok: false, error: `BCV INPC devolvió HTTP ${res.statusCode}` });
            return;
          }
          let html = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (html.length < 400000) html += chunk;
          });
          res.on('end', () => {
            // Look for explicit "INPC" table row with YYYY-MM or Spanish month + numeric index
            const match = html.match(/INPC[^0-9]{0,60}(\d{4}-\d{2})[^0-9]{0,40}(\d{2,9}[.,]\d{1,4})/i);
            if (match) {
              const month = match[1];
              const value = Number(match[2].replace(',', '.'));
              if (/^\d{4}-\d{2}$/.test(month) && Number.isFinite(value) && value > 0) {
                resolve({ ok: true, month, value, source: 'bcv.org.ve' });
                return;
              }
            }
            resolve({
              ok: false,
              error: 'No se encontró un valor mensual de INPC parseable en bcv.org.ve (usa carga manual identificada).',
            });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, error: 'Tiempo de espera agotado consultando INPC en bcv.org.ve.' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, error: `Error de red consultando bcv.org.ve: ${err.message}` });
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : 'Error consultando BCV INPC.' });
    }
  });
}

export function mountFiscalInflationRoutes(router, { resolveServices, getNowMs }) {
  // =========================================================================
  // A. FISCAL (Finanzas -> Impuestos)
  // =========================================================================

  router.get('/fiscal/summary', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede consultar el módulo fiscal.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const mode = req.query.mode === 'anual' ? 'anual' : 'mensual';
      const year = /^\d{4}$/.test(String(req.query.year || ''))
        ? String(req.query.year)
        : serverTodayCaracas.slice(0, 4);
      const month = /^\d{1,2}$/.test(String(req.query.month || ''))
        ? String(req.query.month).padStart(2, '0')
        : serverTodayCaracas.slice(5, 7);

      const [ledgerSnap, ratesSnap, cfgSnap, oblSnap] = await Promise.all([
        adminDb.collection('alba_finance_ledger').get(),
        adminDb.collection('bcv_rates').get(),
        adminDb.collection('fiscal_config').doc('default').get(),
        adminDb.collection('fiscal_obligations').get(),
      ]);

      const entries = ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const bcvRates = ratesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const config = cfgSnap.exists
        ? { ...DEFAULT_FISCAL_CONFIG, ...cfgSnap.data() }
        : { ...DEFAULT_FISCAL_CONFIG };
      const obligations = oblSnap.empty
        ? DEFAULT_FISCAL_OBLIGATIONS
        : oblSnap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));

      const ledger = computeFiscalLedger({
        entries,
        bcvRates,
        fiscalConfig: config,
        mode,
        year,
        month,
      });

      res.json({
        serverTodayCaracas,
        config,
        obligations,
        ledger,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error generando libro fiscal.' });
    }
  });

  router.put('/fiscal/config', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede editar la configuración fiscal.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const body = req.body || {};
      const islrAnnualLimitEur = Number(body.islrAnnualLimitEur ?? DEFAULT_FISCAL_CONFIG.islrAnnualLimitEur);
      if (!Number.isFinite(islrAnnualLimitEur) || islrAnnualLimitEur <= 0 || islrAnnualLimitEur > 1000000) {
        res.status(400).json({ error: 'El límite anual de ISLR en EUR debe ser mayor a 0.' });
        return;
      }
      const taxCondition = ['no_configurado', 'contribuyente_ordinario', 'exento'].includes(
        String(body.taxCondition || '')
      )
        ? String(body.taxCondition)
        : 'no_configurado';

      const parseOptionalRate = (v) => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
      };

      const now = new Date(getNowMs()).toISOString();
      const nextConfig = {
        islrAnnualLimitEur,
        islrLimitConfirmedByAccountant: Boolean(body.islrLimitConfirmedByAccountant),
        taxCondition,
        ivaRatePercent: taxCondition === 'contribuyente_ordinario' ? parseOptionalRate(body.ivaRatePercent) : null,
        municipalRatePercent: taxCondition !== 'no_configurado' ? parseOptionalRate(body.municipalRatePercent) : null,
        municipalityName: String(body.municipalityName || DEFAULT_FISCAL_CONFIG.municipalityName).trim().slice(0, 80),
        updatedBy: req.albaAuth.email,
        updatedAt: now,
      };

      await adminDb.collection('fiscal_config').doc('default').set(nextConfig);
      res.json({ ok: true, config: nextConfig });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error guardando configuración fiscal.' });
    }
  });

  router.put('/fiscal/obligations', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede editar el calendario fiscal.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const items = Array.isArray(req.body?.obligations) ? req.body.obligations : null;
      if (!items || items.length === 0) {
        res.status(400).json({ error: 'Envía al menos una obligación fiscal.' });
        return;
      }
      const now = new Date(getNowMs()).toISOString();
      const saved = [];
      for (const raw of items.slice(0, 30)) {
        const id = String(raw.id || `OBL_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`).trim();
        const dueDate = String(raw.dueDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) continue;
        const doc = {
          id,
          type: String(raw.type || 'Otro').trim().slice(0, 40),
          title: String(raw.title || 'Obligación fiscal').trim().slice(0, 120),
          dueDate,
          remindDaysBefore: Math.max(0, Math.min(90, Math.trunc(Number(raw.remindDaysBefore ?? 7)))),
          status: ['pendiente', 'en_curso', 'cumplida'].includes(String(raw.status))
            ? String(raw.status)
            : 'pendiente',
          note: String(raw.note || '').trim().slice(0, 240),
          updatedBy: req.albaAuth.email,
          updatedAt: now,
        };
        await adminDb.collection('fiscal_obligations').doc(id).set(doc);
        saved.push(doc);
      }
      res.json({ ok: true, obligations: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error guardando calendario fiscal.' });
    }
  });

  // =========================================================================
  // B. INFLACIÓN Y PODER ADQUISITIVO (Finanzas -> Inflación)
  // =========================================================================

  router.get('/inflation/summary', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede consultar el módulo de inflación.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());

      const [ledgerSnap, usagesSnap, inpcSnap, ratesSnap, instSnap, contractsSnap] = await Promise.all([
        adminDb.collection('alba_finance_ledger').get(),
        adminDb.collection('ves_usages').get(),
        adminDb.collection('inpc_series').get(),
        adminDb.collection('bcv_rates').get(),
        adminDb.collection('credit_installments').get(),
        adminDb.collection('credit_contracts').get(),
      ]);

      const entries = ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const vesUsages = usagesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const inpcSeries = inpcSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(a.month || '').localeCompare(String(b.month || '')));
      const bcvRates = ratesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

      const contractById = new Map(contractsSnap.docs.map((d) => [d.id, d.data()]));
      const openUsdDebts = instSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((i) => i.status !== 'pagada' && i.status !== 'cancelada' && Number(i.remainingUsdCents || i.amountUsdCents || 0) > 0)
        .map((i) => {
          const c = contractById.get(i.contractId) || {};
          return {
            id: i.id,
            customerName: i.customerName || c.customerName || 'Cliente',
            remainingUsdCents: Number(i.remainingUsdCents ?? i.amountUsdCents ?? 0),
            originatedDate: String(c.createdAt || i.createdAt || serverTodayCaracas).slice(0, 10),
            originatedBcvRate: Number(c.originatedBcvRate || 0),
          };
        });

      const metrics = computeInflationMetrics({
        entries,
        vesUsages,
        inpcSeries,
        bcvRates,
        openUsdDebts,
        todayIso: serverTodayCaracas,
      });

      res.json({
        serverTodayCaracas,
        inpcSeries,
        metrics,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error calculando métricas de inflación.' });
    }
  });

  router.post('/inflation/inpc/sync', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede sincronizar el INPC.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const result = await fetchOfficialInpcFromBcv();
      if (!result.ok) {
        res.status(200).json({
          synced: false,
          fallbackRequired: true,
          message: result.error,
        });
        return;
      }
      const now = new Date(getNowMs()).toISOString();
      const doc = {
        month: result.month,
        value: result.value,
        source: 'bcv.org.ve',
        published: true,
        updatedBy: req.albaAuth.email,
        updatedAt: now,
      };
      await adminDb.collection('inpc_series').doc(result.month).set(doc);
      res.json({ synced: true, record: doc });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error sincronizando INPC.' });
    }
  });

  router.post('/inflation/inpc/manual', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede registrar INPC manual.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const currentMonth = serverTodayCaracas.slice(0, 7);
      const month = String(req.body?.month || '').trim();
      const value = Number(req.body?.value || 0);

      if (!/^\d{4}-\d{2}$/.test(month)) {
        res.status(400).json({ error: 'Mes inválido (usa formato YYYY-MM).' });
        return;
      }
      if (month > currentMonth) {
        res.status(400).json({ error: 'No se puede registrar un INPC de un mes futuro sin publicar.' });
        return;
      }
      if (!Number.isFinite(value) || value <= 0) {
        res.status(400).json({ error: 'El valor del INPC debe ser un número positivo.' });
        return;
      }

      const now = new Date(getNowMs()).toISOString();
      const doc = {
        month,
        value,
        source: 'manual_owner',
        published: true,
        note: String(req.body?.note || 'Carga manual identificada').trim().slice(0, 200),
        updatedBy: req.albaAuth.email,
        updatedAt: now,
      };
      await adminDb.collection('inpc_series').doc(month).set(doc);
      res.status(201).json({ ok: true, record: doc });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error guardando INPC manual.' });
    }
  });

  // "Usé estos bolívares" — freezes FX and INPC calculations for full or partial Bs amount on usedDate
  router.post('/inflation/ves-usage', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede registrar uso de bolívares.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const serverTodayCaracas = formatCaracasTodayIso(getNowMs());
      const ledgerId = String(req.body?.ledgerId || '').trim();
      const usedVesCents = Math.round(Number(req.body?.usedVesCents || 0));
      const usedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.usedDate || ''))
        ? String(req.body.usedDate)
        : serverTodayCaracas;
      const destination = ['gasto', 'cambio_divisas', 'otro'].includes(String(req.body?.destination || ''))
        ? String(req.body.destination)
        : 'gasto';
      const note = String(req.body?.note || '').trim().slice(0, 200);

      if (!ledgerId || usedVesCents <= 0) {
        res.status(400).json({ error: 'Indica el movimiento y un monto en Bs mayor a 0.' });
        return;
      }

      const [entrySnap, existingUsagesSnap, ratesSnap, inpcSnap] = await Promise.all([
        adminDb.collection('alba_finance_ledger').doc(ledgerId).get(),
        adminDb.collection('ves_usages').where('ledgerId', '==', ledgerId).get(),
        adminDb.collection('bcv_rates').get(),
        adminDb.collection('inpc_series').get(),
      ]);

      if (!entrySnap.exists) {
        res.status(404).json({ error: 'Movimiento no encontrado en el libro financiero.' });
        return;
      }

      const entry = entrySnap.data();
      const bcvRates = ratesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const inpcSeries = inpcSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

      const rateAtCollection =
        Number(entry.bcvRate) > 0
          ? Number(entry.bcvRate)
          : resolveBcvRatesForDate(bcvRates, String(entry.date || serverTodayCaracas).slice(0, 10)).usdRate;
      const totalVesCents =
        typeof entry.amountVesCents === 'number' && entry.amountVesCents > 0
          ? Math.round(entry.amountVesCents)
          : Math.round(Number(entry.amountUsdCents || 0) * rateAtCollection);

      const alreadyUsed = existingUsagesSnap.docs.reduce(
        (acc, d) => acc + Math.max(0, Math.round(Number(d.data()?.usedVesCents || 0))),
        0
      );
      const remaining = Math.max(0, totalVesCents - alreadyUsed);
      if (usedVesCents > remaining) {
        res.status(400).json({
          error: `El monto supera los bolívares disponibles de este cobro (restan Bs. ${(remaining / 100).toFixed(2)}).`,
        });
        return;
      }

      const frozenRateInfo = resolveBcvRatesForDate(bcvRates, usedDate, rateAtCollection);
      const frozenInpcInfo = resolveInpcForDate(inpcSeries, usedDate);
      const usageId = `VUSE_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const now = new Date(getNowMs()).toISOString();

      const usageDoc = {
        id: usageId,
        ledgerId,
        usedVesCents,
        usedDate,
        destination,
        note,
        frozenBcvRate: frozenRateInfo.usdRate,
        frozenInpc: frozenInpcInfo.value,
        frozenInpcEstimated: frozenInpcInfo.isEstimated,
        createdBy: req.albaAuth.email,
        createdAt: now,
      };

      await adminDb.collection('ves_usages').doc(usageId).set(usageDoc);
      res.status(201).json({ ok: true, usage: usageDoc, remainingVesCents: remaining - usedVesCents });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error congelando bolívares.' });
    }
  });
}
