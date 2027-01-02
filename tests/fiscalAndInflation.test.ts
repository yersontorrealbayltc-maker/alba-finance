import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  computeFiscalLedger,
  computeInflationMetrics,
  resolveInpcForDate,
} from '../shared/albaCredit/fiscalInflationEngine.js';
import { createAlbaCreditRouter } from '../server/albaCreditApi.js';

function createMemDb() {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  const getCol = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };
  const makeRef = (col: string, id: string) => ({
    id,
    async get() {
      const d = getCol(col).get(id);
      return { id, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined) };
    },
    async set(data: Record<string, unknown>) {
      getCol(col).set(id, structuredClone(data));
    },
    async update(patch: Record<string, unknown>) {
      getCol(col).set(id, { ...(getCol(col).get(id) || {}), ...structuredClone(patch) });
    },
  });
  return {
    store,
    collection(col: string) {
      return {
        doc(id?: string) {
          return makeRef(col, id || `DOC_${Math.random().toString(36).slice(2, 8)}`);
        },
        where(field: string, _op: string, val: unknown) {
          return {
            async get() {
              const docs = Array.from(getCol(col).entries())
                .filter(([, d]) => d[field] === val)
                .map(([id, data]) => ({ id, data: () => structuredClone(data) }));
              return { empty: docs.length === 0, docs };
            },
          };
        },
        async get() {
          const docs = Array.from(getCol(col).entries()).map(([id, data]) => ({
            id,
            data: () => structuredClone(data),
          }));
          return { empty: docs.length === 0, docs };
        },
      };
    },
  };
}

describe('A. Motor Fiscal (Impuestos) — Libro VES/EUR, ISLR, IVA/Alcaldía opcionales', () => {
  const bcvRates = [
    { effectiveDate: '2027-01-10', rate: 50.0, eurRate: 54.0 },
    { effectiveDate: '2027-01-20', rate: 60.0, eurRate: 65.0 },
  ];

  const entries = [
    {
      id: 'INC_1',
      kind: 'ingreso',
      origin: 'contado_app',
      status: 'pagado',
      date: '2027-01-10',
      method: 'Pago móvil',
      amountUsdCents: 18000,
      amountVesCents: 900000, // Bs. 9,000.00 -> €166.67 a tasa EUR 54.00
      bcvRate: 50.0,
    },
    {
      id: 'EXP_INV',
      kind: 'gasto',
      origin: 'gasto',
      status: 'pagado',
      date: '2027-01-10',
      category: 'Alquiler',
      hasInvoice: true,
      invoiceNumber: 'FAC-001',
      amountUsdCents: 5400,
      amountVesCents: 270000, // Bs. 2,700.00 -> €50.00 a tasa EUR 54.00
    },
    {
      id: 'INC_2',
      kind: 'ingreso',
      origin: 'cuota',
      status: 'pagado',
      date: '2027-01-20',
      method: 'Transferencia',
      amountUsdCents: 6500,
      amountVesCents: 390000, // Bs. 3,900.00 -> €60.00 a tasa EUR 65.00
      bcvRate: 60.0,
    },
    {
      id: 'EXP_NOINV',
      kind: 'gasto',
      origin: 'gasto',
      status: 'pagado',
      date: '2027-01-20',
      category: 'Limpieza',
      hasInvoice: false,
      amountUsdCents: 2600,
      amountVesCents: 156000, // Bs. 1,560.00 -> €24.00 a tasa EUR 65.00
    },
  ];

  it('calcula libro mensual en Bs y EUR con tasa BCV del día, separa gastos con/sin factura, y NO calcula IVA ni Alcaldía sin configurar', () => {
    const res = computeFiscalLedger({
      entries,
      bcvRates,
      mode: 'mensual',
      year: '2027',
      month: '01',
    });

    expect(res.totalIncomeVesCents).toBe(1290000); // Bs. 12,900.00
    expect(res.totalIncomeEurCents).toBe(22667); // €226.67
    expect(res.expensesWithInvoice.count).toBe(1);
    expect(res.expensesWithInvoice.eurCents).toBe(5000); // €50.00
    expect(res.expensesWithoutInvoice.count).toBe(1);
    expect(res.expensesWithoutInvoice.eurCents).toBe(2400); // €24.00
    expect(res.netProfitVesCents).toBe(864000); // Bs. 8,640.00
    expect(res.netProfitEurCents).toBe(15267); // €152.67

    // ISLR default 8,400 EUR marked "Por confirmar con contador"
    expect(res.islr.annualLimitEur).toBe(8400);
    expect(res.islr.statusLabel).toBe('Por confirmar con contador');
    expect(res.islr.progressPercent).toBe(2.7);

    // IVA & Municipal strictly NOT calculated until configured
    expect(res.iva.enabled).toBe(false);
    expect(res.iva.estimatedVesCents).toBeNull();
    expect(res.municipal.enabled).toBe(false);
    expect(res.municipal.estimatedVesCents).toBeNull();

    // Disclaimer that receipts are NOT invoices
    expect(res.receiptDisclaimer.toLowerCase()).toContain('no constituyen facturas fiscales');
  });

  it('activa cálculo de IVA y Alcaldía solo cuando el dueño carga su condición y tasas', () => {
    const res = computeFiscalLedger({
      entries,
      bcvRates,
      fiscalConfig: {
        islrAnnualLimitEur: 8400,
        islrLimitConfirmedByAccountant: true,
        taxCondition: 'contribuyente_ordinario',
        ivaRatePercent: 16,
        municipalRatePercent: 1.5,
      },
      mode: 'anual',
      year: '2027',
    });

    expect(res.islr.statusLabel).toBe('Confirmado con contador');
    expect(res.iva.enabled).toBe(true);
    expect(res.iva.estimatedVesCents).toBe(206400); // 16% de Bs. 12,900 = Bs. 2,064.00
    expect(res.municipal.enabled).toBe(true);
    expect(res.municipal.estimatedVesCents).toBe(19350); // 1.5% de Bs. 12,900 = Bs. 193.50
  });
});

describe('B. Motor de Inflación — INPC sin inventar meses, pérdida cambiaria, poder de compra, congelación y sin doble conteo', () => {
  const bcvRates = [
    { effectiveDate: '2027-01-05', rate: 50.0 },
    { effectiveDate: '2027-01-10', rate: 50.0 },
    { effectiveDate: '2027-02-15', rate: 62.5 },
  ];

  const entries = [
    {
      id: 'VES_1',
      kind: 'ingreso',
      origin: 'contado_app',
      status: 'pagado',
      date: '2027-01-05',
      customerName: 'Ana Pérez',
      method: 'Pago móvil',
      amountUsdCents: 2000, // $20.00
      amountVesCents: 100000, // Bs. 1,000.00 a tasa 50.00
      bcvRate: 50.0,
    },
  ];

  it('nunca inventa un mes de INPC sin publicar: marca estimado con último mes publicado', () => {
    const inpcOnlyJan = [{ month: '2027-01', value: 100, source: 'bcv.org.ve', published: true }];
    const feb = resolveInpcForDate(inpcOnlyJan, '2027-02-15');
    expect(feb.available).toBe(true);
    expect(feb.isEstimated).toBe(true);
    expect(feb.estimatedFromMonth).toBe('2027-01');
    expect(feb.value).toBe(100);
  });

  it('calcula pérdida cambiaria ($4.00), poder de compra (Bs. 909.09), ganancia real SIN doble conteo ($16.00) y protección USD (+$20.00)', () => {
    const inpcSeries = [
      { month: '2027-01', value: 100, source: 'bcv.org.ve', published: true },
      { month: '2027-02', value: 110, source: 'bcv.org.ve', published: true },
    ];

    const res = computeInflationMetrics({
      entries,
      vesUsages: [],
      inpcSeries,
      bcvRates,
      openUsdDebts: [
        { id: 'D1', customerName: 'Carlos', remainingUsdCents: 10000, originatedDate: '2027-01-05', originatedBcvRate: 50.0 },
      ],
      todayIso: '2027-02-15',
    });

    // Nominal profit: $20.00
    expect(res.nominalProfitUsdCents).toBe(2000);
    // FX loss: $20.00 - (Bs. 1,000 / 62.50) = $20 - $16 = $4.00
    expect(res.totalFxLossUsdCents).toBe(400);
    // Purchasing power: Bs. 1,000 / (110 / 100) = Bs. 909.09 (90909c) -> loss Bs. 90.91 -> $1.45 at 62.50
    expect(res.vesItems[0].purchasingPowerVesCents).toBe(90909);
    expect(res.totalInflationLossVesCents).toBe(9091);
    expect(res.totalInflationLossUsdCents).toBe(145);
    // Real profit WITHOUT double counting: $20.00 - max($4.00, $1.45) = $16.00 (NOT $14.55!)
    expect(res.nonDuplicatedLossUsdCents).toBe(400);
    expect(res.realProfitUsdCents).toBe(1600);

    // USD debt protection: $100 * (62.50 - 50.00) = Bs. 1,250.00 = $20.00 protected
    expect(res.usdDebtProtection.protectedVesCents).toBe(125000);
    expect(res.usdDebtProtection.protectedUsdCents).toBe(2000);
  });

  it('congela el cálculo al usar "Usé estos bolívares" de forma parcial (500 Bs usados el 10 ene a tasa 50)', () => {
    const inpcSeries = [
      { month: '2027-01', value: 100, source: 'bcv.org.ve', published: true },
      { month: '2027-02', value: 110, source: 'bcv.org.ve', published: true },
    ];

    const res = computeInflationMetrics({
      entries,
      vesUsages: [
        {
          id: 'VUSE_1',
          ledgerId: 'VES_1',
          usedVesCents: 50000, // Bs. 500.00 frozen on 2027-01-10 at rate 50, INPC 100
          usedDate: '2027-01-10',
          destination: 'cambio_divisas',
          frozenBcvRate: 50.0,
          frozenInpc: 100,
        },
      ],
      inpcSeries,
      bcvRates,
      todayIso: '2027-02-15',
    });

    // Only remaining Bs. 500 suffers FX loss ($10 - 500/62.5 = $2.00)
    expect(res.vesItems[0].remainingVesCents).toBe(50000);
    expect(res.vesItems[0].frozen).toBe(false);
    expect(res.totalFxLossUsdCents).toBe(200);
    expect(res.realProfitUsdCents).toBe(1800);
  });
});

describe('C. HTTP Integration: /fiscal/* y /inflation/* (solo dueño)', () => {
  const db = createMemDb();
  let server: ReturnType<express.Express['listen']>;
  let baseUrl = '';

  beforeAll(async () => {
    await db.collection('bcv_rates').doc('2027-01-10').set({
      effectiveDate: '2027-01-10',
      rate: 50.0,
      eurRate: 54.0,
      status: 'VALIDA',
    });
    await db.collection('alba_finance_ledger').doc('MOV_VES_1').set({
      id: 'MOV_VES_1',
      kind: 'ingreso',
      origin: 'contado_app',
      status: 'pagado',
      date: '2027-01-10',
      method: 'Pago móvil',
      amountUsdCents: 2000,
      amountVesCents: 100000,
      bcvRate: 50.0,
    });

    const app = express();
    app.use(
      '/api/alba-credit',
      createAlbaCreditRouter({
        nowProvider: () => Date.parse('2027-01-15T14:00:00Z'),
        getAdminServices: () => ({
          adminDb: db,
          adminAuth: {
            async verifyIdToken(token: string) {
              if (token === 'owner') {
                return { uid: 'owner-1', email: 'yersontorrealbayltc@gmail.com', email_verified: true };
              }
              return { uid: 'cli-1', email: 'cli@test.com', email_verified: true };
            },
          },
        }),
      })
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const port = (server.address() as { port: number }).port;
        baseUrl = `http://127.0.0.1:${port}/api/alba-credit`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('bloquea clientes con 403 y permite al dueño guardar INPC manual y congelar bolívares vía HTTP', async () => {
    const cliRes = await fetch(`${baseUrl}/fiscal/summary`, {
      headers: { Authorization: 'Bearer client' },
    });
    expect(cliRes.status).toBe(403);

    const inpcRes = await fetch(`${baseUrl}/inflation/inpc/manual`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ month: '2027-01', value: 100 }),
    });
    expect(inpcRes.status).toBe(201);

    const freezeRes = await fetch(`${baseUrl}/inflation/ves-usage`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ledgerId: 'MOV_VES_1',
        usedVesCents: 100000,
        usedDate: '2027-01-12',
        destination: 'cambio_divisas',
      }),
    });
    expect(freezeRes.status).toBe(201);
    const freezeJson = await freezeRes.json();
    expect(freezeJson.remainingVesCents).toBe(0);

    const infRes = await fetch(`${baseUrl}/inflation/summary`, {
      headers: { Authorization: 'Bearer owner' },
    });
    expect(infRes.status).toBe(200);
    const infJson = await infRes.json();
    expect(infJson.metrics.vesItems[0].frozen).toBe(true);
  });
});
