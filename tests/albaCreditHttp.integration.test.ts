import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAlbaCreditRouter } from '../server/albaCreditApi.js';

// In-memory transactional Firestore test double for HTTP integration testing
function createInMemoryFirestore() {
  const store = new Map<string, Map<string, Record<string, unknown>>>();

  function getCol(name: string) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  }

  function makeDocRef(colName: string, docId: string) {
    return {
      id: docId,
      colName,
      async get() {
        const data = getCol(colName).get(docId);
        return {
          id: docId,
          exists: Boolean(data),
          data: () => (data ? structuredClone(data) : undefined),
        };
      },
      async set(data: Record<string, unknown>) {
        getCol(colName).set(docId, structuredClone(data));
      },
      async update(patch: Record<string, unknown>) {
        const cur = getCol(colName).get(docId) || {};
        getCol(colName).set(docId, { ...cur, ...structuredClone(patch) });
      },
    };
  }

  function makeQuery(
    colName: string,
    filters: { field: string; val: unknown }[] = [],
    orderField?: string,
    orderDir?: string,
    lim?: number
  ) {
    return {
      where(field: string, _op: string, val: unknown) {
        return makeQuery(colName, [...filters, { field, val }], orderField, orderDir, lim);
      },
      orderBy(field: string, dir = 'asc') {
        return makeQuery(colName, filters, field, dir, lim);
      },
      limit(n: number) {
        return makeQuery(colName, filters, orderField, orderDir, n);
      },
      async get() {
        let items = Array.from(getCol(colName).entries()).map(([id, data]) => ({
          id,
          data: () => structuredClone(data),
          raw: data,
        }));
        for (const f of filters) {
          items = items.filter((item) => item.raw[f.field] === f.val);
        }
        if (orderField) {
          items.sort((a, b) => {
            const av = String(a.raw[orderField] || '');
            const bv = String(b.raw[orderField] || '');
            return orderDir === 'desc' ? bv.localeCompare(av) : av.localeCompare(bv);
          });
        }
        if (lim !== undefined) items = items.slice(0, lim);
        return {
          empty: items.length === 0,
          docs: items,
          forEach: (cb: (doc: { id: string; data: () => Record<string, unknown> }) => void) =>
            items.forEach(cb),
        };
      },
    };
  }

  let txQueue: Promise<unknown> = Promise.resolve();

  const adminDb = {
    collection(name: string) {
      return {
        doc(id?: string) {
          const docId = id || `${name}_${Math.random().toString(36).slice(2, 10)}`;
          return makeDocRef(name, docId);
        },
        async add(data: Record<string, unknown>) {
          const docId = `${name}_${Math.random().toString(36).slice(2, 10)}`;
          getCol(name).set(docId, structuredClone(data));
          return { id: docId };
        },
        where(field: string, op: string, val: unknown) {
          return makeQuery(name, [{ field, val }]);
        },
        orderBy(field: string, dir?: string) {
          return makeQuery(name, [], field, dir);
        },
        async get() {
          return makeQuery(name).get();
        },
      };
    },
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => {
        const tx = {
          get: (target: { get: () => Promise<unknown> }) => target.get(),
          set: (ref: { set: (d: Record<string, unknown>) => Promise<void> }, data: Record<string, unknown>) =>
            ref.set(data),
          update: (ref: { update: (d: Record<string, unknown>) => Promise<void> }, patch: Record<string, unknown>) =>
            ref.update(patch),
        };
        return fn(tx);
      });
      txQueue = run.catch(() => {});
      return run;
    },
    _store: store,
  };

  return adminDb;
}

describe('Alba Credit HTTP Integration Tests (server/albaCreditApi.js)', () => {
  const adminDb = createInMemoryFirestore();
  let server: ReturnType<express.Express['listen']>;
  let baseUrl = '';

  const TOKENS: Record<string, { uid: string; email: string; email_verified: boolean }> = {
    'owner-token': { uid: 'owner-1', email: 'yersontorrealbayltc@gmail.com', email_verified: true },
    'client-token': { uid: 'client-1', email: 'cliente@example.com', email_verified: true },
  };

  beforeAll(async () => {
    // Seed active bank account and client profile with Plata limit ($25)
    await adminDb.collection('bank_accounts').doc('bank-1').set({
      bankName: 'BDV',
      accountHolder: 'Alba Fitness',
      taxOrPersonalId: 'J-50123456-7',
      accountNumberOrPhone: '04121234567',
      accountType: 'pago_movil',
      currency: 'VES',
      instructions: 'Pago Móvil',
      active: true,
      updatedBy: 'owner-1',
      updatedAt: '2026-12-31T00:00:00.000Z',
    });
    await adminDb.collection('users').doc('client-1').set({
      uid: 'client-1',
      email: 'cliente@example.com',
      fullName: 'Cliente Prueba',
      phone: '04121234567',
      idNumber: 'V-20000000',
      role: 'client',
      verificationStatus: 'aprobado',
      termsAccepted: true,
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    });
    await adminDb.collection('credit_profiles').doc('client-1').set({
      customerId: 'client-1',
      customerName: 'Cliente Prueba',
      customerEmail: 'cliente@example.com',
      tierId: 'plata',
      points: 20,
      creditLimitCents: 3000,
      usedCreditCents: 0,
      availableCreditCents: 3000,
      status: 'activo',
      punctualPayments: 2,
      latePayments: 0,
      completedCredits: 0,
      lastReviewedAt: '2026-12-31T00:00:00.000Z',
    });

    const app = express();
    app.use(
      '/api/alba-credit',
      createAlbaCreditRouter({
        getAdminServices: () => ({
          adminAuth: {
            async verifyIdToken(token: string) {
              const decoded = TOKENS[token];
              if (!decoded) throw new Error('Invalid token');
              return decoded;
            },
          },
          adminDb,
        }),
      })
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}/api/alba-credit`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rechaza peticiones sin token (401) y bloquea a clientes en POST /bcv/sync y POST /contracts (403)', async () => {
    const r401 = await fetch(`${baseUrl}/bcv/latest`);
    expect(r401.status).toBe(401);

    const r403Bcv = await fetch(`${baseUrl}/bcv/sync`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ manualRate: 52.5 }),
    });
    expect(r403Bcv.status).toBe(403);

    const r403Contract = await fetch(`${baseUrl}/contracts`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: 'client-1',
        serviceModality: 'mensualidad',
        servicePeriodKey: 'MES-2027-01',
        installmentCount: 3,
        dueDates: ['2027-01-10', '2027-01-20', '2027-01-30'],
        idempotencyKey: 'client-self-attempt',
      }),
    });
    expect(r403Contract.status).toBe(403);
  });

  it('owner registra BCV manual (REGISTRO_MANUAL), consulta en feriado VE y ejecuta flujo completo contrato -> reporte -> lock duplicado -> confirmación + ledger cuadrado', async () => {
    // 1. Owner registers manual BCV rate for 2026-12-31 (labeled REGISTRO_MANUAL, never falsely VERIFICADO)
    const bcvRes = await fetch(`${baseUrl}/bcv/sync`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ manualRate: 52.5, effectiveDate: '2026-12-31' }),
    });
    expect(bcvRes.status).toBe(200);
    const bcvBody = await bcvRes.json();
    expect(bcvBody.verificationStatus).toBe('REGISTRO_MANUAL');

    // 2. Holiday fallback check (2027-01-01 is Venezuela holiday)
    const holidayQuote = await fetch(`${baseUrl}/bcv/latest?usdCents=690&date=2027-01-01`, {
      headers: { Authorization: 'Bearer client-token' },
    }).then((r) => r.json());
    expect(holidayQuote.available).toBe(true);
    expect(holidayQuote.usedWeekendHolidayFallback).toBe(true);
    expect(holidayQuote.vesCents).toBe(36225); // 6.90 * 52.50 = 362.25 VES

    // 3. Owner originates 3-installment contract ($18 + 15% = $20.70 -> 3x $6.90)
    const contractRes = await fetch(`${baseUrl}/contracts`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: 'client-1',
        serviceModality: 'mensualidad',
        servicePeriodKey: 'MES-2027-01',
        cashPriceCents: 1800,
        installmentCount: 3,
        dueDates: ['2027-01-10', '2027-01-20', '2027-01-30'],
        acceptedByCustomerAt: '2026-12-31T12:00:00.000Z',
        idempotencyKey: 'http-idem-1',
      }),
    });
    expect(contractRes.status).toBe(201);
    const created = await contractRes.json();
    expect(created.contract.totalFinancedCents).toBe(2268);
    expect(created.contract.recargo_porcentaje).toBe(26);
    expect(created.contract.cuotas).toBe(3);
    expect(created.contract.fecha_vencimiento).toBe('2027-01-30');
    expect(created.contract.fechas_vencimiento).toEqual(['2027-01-10', '2027-01-20', '2027-01-30']);
    expect(created.installments).toHaveLength(3);
    const auditRecargo = adminDb._store.get('audit_logs')?.get(`AUD_RECARGO_${created.contract.id}`);
    expect(auditRecargo).toBeTruthy();
    expect(auditRecargo?.fechas_vencimiento).toEqual(['2027-01-10', '2027-01-20', '2027-01-30']);

    // 4. Attempting a 4th installment in 2027-01 fails with 400
    const fourthRes = await fetch(`${baseUrl}/contracts`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: 'client-1',
        serviceModality: 'sesion',
        servicePeriodKey: 'SES-2027-01-31',
        cashPriceCents: 150,
        installmentCount: 1,
        dueDates: ['2027-01-31'],
        acceptedByCustomerAt: '2026-12-31T12:05:00.000Z',
        idempotencyKey: 'http-idem-2',
      }),
    });
    expect(fourthRes.status).toBe(400);

    // 5. Client reports payment for installment 1
    const inst1Id = created.installments[0].id;
    const repRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: inst1Id,
        bankAccountId: 'bank-1',
        originBank: 'Banesco',
        referenceNumber: 'REF-887766',
        reportedAmountVesCents: 36225,
        paymentDate: '2026-12-31',
        receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        idempotencyKey: 'pay-idem-1',
      }),
    });
    expect(repRes.status).toBe(201);
    const report = await repRes.json();

    // 6. Duplicate reference with DIFFERENT idempotencyKey is blocked by atomic lock!
    const dupRefRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: created.installments[1].id,
        bankAccountId: 'bank-1',
        originBank: 'Banesco',
        referenceNumber: 'REF-887766',
        reportedAmountVesCents: 36225,
        paymentDate: '2026-12-31',
        receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        idempotencyKey: 'pay-idem-DIFFERENT',
      }),
    });
    expect(dupRefRes.status).toBe(400);

    // 7. Client CANNOT confirm own payment (403)
    const clientConfirm = await fetch(`${baseUrl}/payments/${report.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(clientConfirm.status).toBe(403);

    // 8. Owner confirms payment -> 200, and second confirm -> 400
    const ownerConfirm = await fetch(`${baseUrl}/payments/${report.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(ownerConfirm.status).toBe(200);

    const doubleConfirm = await fetch(`${baseUrl}/payments/${report.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(doubleConfirm.status).toBe(400);

    // 9. Verify balanced double-entry ledger: pending nets to 0, cash = 690, AR = 2070 - 690 = 1380
    const ledgerDocs = Array.from(adminDb._store.get('finance_double_ledger')?.values() || []);
    let pendingNet = 0;
    let cash = 0;
    let arNet = 0;
    for (const e of ledgerDocs) {
      const amt = Number(e.amountUsdCents);
      if (e.debitAccount === 'PAGO_REPORTADO_PENDIENTE') pendingNet += amt;
      if (e.creditAccount === 'PAGO_REPORTADO_PENDIENTE') pendingNet -= amt;
      if (e.debitAccount === 'EFECTIVO_RECIBIDO_CONFIRMADO') cash += amt;
      if (e.debitAccount === 'CUENTA_POR_COBRAR') arNet += amt;
      if (e.creditAccount === 'CUENTA_POR_COBRAR') arNet -= amt;
    }
    expect(pendingNet).toBe(0);
    expect(cash).toBe(756);
    expect(arNet).toBe(1512);

    // 10. Client CANNOT reverse a payment (403)
    const clientReverse = await fetch(`${baseUrl}/payments/${report.id}/reverse`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Intento no autorizado' }),
    });
    expect(clientReverse.status).toBe(403);

    // 11. Owner reverses confirmed payment -> compensating ledger restores AR = 2268, cash = 0, notifications written
    const ownerReverse = await fetch(`${baseUrl}/payments/${report.id}/reverse`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Transferencia reversada por el banco emisor' }),
    });
    expect(ownerReverse.status).toBe(200);

    // Reversing again must fail with 400
    const secondReverse = await fetch(`${baseUrl}/payments/${report.id}/reverse`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Intento duplicado de reverso' }),
    });
    expect(secondReverse.status).toBe(400);

    const ledgerAfterReverse = Array.from(adminDb._store.get('finance_double_ledger')?.values() || []);
    let cashAfter = 0;
    let arAfter = 0;
    for (const e of ledgerAfterReverse) {
      const amt = Number(e.amountUsdCents);
      if (e.debitAccount === 'EFECTIVO_RECIBIDO_CONFIRMADO') cashAfter += amt;
      if (e.creditAccount === 'EFECTIVO_RECIBIDO_CONFIRMADO') cashAfter -= amt;
      if (e.debitAccount === 'CUENTA_POR_COBRAR') arAfter += amt;
      if (e.creditAccount === 'CUENTA_POR_COBRAR') arAfter -= amt;
    }
    expect(cashAfter).toBe(0);
    expect(arAfter).toBe(2268);

    const notifs = Array.from(adminDb._store.get('notifications')?.values() || []);
    expect(notifs.length).toBeGreaterThanOrEqual(2);
  });

  it('concurrencia Promise.all: dos reportes con misma referencia y dos confirmaciones simultáneas solo permiten 1 éxito', async () => {
    const instList = Array.from(adminDb._store.get('credit_installments')?.values() || []);
    const targetInst = instList.find((i) => Number(i.remainingUsdCents) > 0);
    expect(targetInst).toBeTruthy();

    // Two concurrent reports with identical referenceNumber
    const [rA, rB] = await Promise.all([
      fetch(`${baseUrl}/payments/report`, {
        method: 'POST',
        headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          installmentId: targetInst!.id,
          bankAccountId: 'bank-1',
          originBank: 'Mercantil',
          referenceNumber: 'CONC-REF-9999',
          reportedAmountVesCents: 36225,
          paymentDate: '2026-12-31',
          receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
          idempotencyKey: 'conc-idem-A',
        }),
      }),
      fetch(`${baseUrl}/payments/report`, {
        method: 'POST',
        headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          installmentId: targetInst!.id,
          bankAccountId: 'bank-1',
          originBank: 'Mercantil',
          referenceNumber: 'CONC-REF-9999',
          reportedAmountVesCents: 36225,
          paymentDate: '2026-12-31',
          receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
          idempotencyKey: 'conc-idem-B',
        }),
      }),
    ]);

    const statuses = [rA.status, rB.status].sort();
    expect(statuses).toEqual([201, 400]);

    const winner = rA.status === 201 ? await rA.json() : await rB.json();

    // Two concurrent confirmations on the same winning report
    const [cA, cB] = await Promise.all([
      fetch(`${baseUrl}/payments/${winner.id}/confirm`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      fetch(`${baseUrl}/payments/${winner.id}/confirm`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    ]);

    const confirmStatuses = [cA.status, cB.status].sort();
    expect(confirmStatuses).toEqual([200, 400]);
  });

  it('soporta pago múltiple / liquidación total (/payments/report-batch), recordatorios programados y carga de extracto CSV sin autoconfirmación', async () => {
    const unpaid = Array.from(adminDb._store.get('credit_installments')?.values() || []).filter(
      (i) => i.status !== 'pagada' && Number(i.remainingUsdCents) > 0
    );
    expect(unpaid.length).toBeGreaterThanOrEqual(2);
    const ids = unpaid.slice(0, 2).map((i) => String(i.id));
    const expectedUsd = unpaid.slice(0, 2).reduce((s, i) => s + Number(i.remainingUsdCents), 0);
    const expectedVes = Math.round(expectedUsd * 52.5);

    const batchRes = await fetch(`${baseUrl}/payments/report-batch`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentIds: ids,
        bankAccountId: 'bank-1',
        originBank: 'BDV',
        referenceNumber: 'BATCH-777000',
        reportedAmountVesCents: expectedVes,
        paymentDate: '2026-12-31',
        receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        idempotencyKey: 'batch-idem-1',
      }),
    });
    expect(batchRes.status).toBe(201);
    const batchRep = await batchRes.json();
    expect(batchRep.installmentIds).toHaveLength(2);

    // Import bank statement CSV line matching BATCH-777000 -> suggests match, NEVER auto-confirms
    const csvRes = await fetch(`${baseUrl}/bank-reconciliation/import`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rows: [{ date: '2026-12-31', reference: 'BATCH-777000', amountVesCents: expectedVes, description: 'PAGO MOVIL CLIENTE' }],
      }),
    });
    expect(csvRes.status).toBe(201);
    const csvBody = await csvRes.json();
    expect(csvBody.importedCount).toBe(1);
    expect(csvBody.suggestedMatches).toBe(1);

    // Confirm batch report -> marks BOTH installments paid atomically
    const confRes = await fetch(`${baseUrl}/payments/${batchRep.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(confRes.status).toBe(200);
    const confBody = await confRes.json();
    expect(confBody.installmentsUpdated).toBe(2);

    // Scheduled reminders endpoint returns cleanly and skips paid installments
    const remRes = await fetch(`${baseUrl}/collections/run-reminders`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(remRes.status).toBe(200);
    const remBody = await remRes.json();
    expect(typeof remBody.sentCount).toBe('number');
    expect(remBody.skippedCount).toBeGreaterThanOrEqual(2);
  });

  it('Regla 1B-F: un intento fallido (INDISPONIBLE) y una tasa futura (próxima) jamás bloquean la tasa BCV vigente de hoy', async () => {
    // Seed a future official rate (2027-01-05) and a failed fetch with newer fetchedAt timestamps
    await adminDb.collection('bcv_rates').doc('bcv-future').set({
      id: 'bcv-future',
      source: 'Banco Central de Venezuela',
      sourceUrl: 'https://www.bcv.org.ve/',
      rate: 54.0,
      currencyPair: 'USD/VES',
      effectiveDate: '2027-01-05',
      publishedAt: '2027-01-01T21:00:00.000Z',
      fetchedAt: '2027-01-01T21:05:00.000Z',
      verificationStatus: 'VERIFICADO',
      payloadHash: 'sha256-future',
    });
    await adminDb.collection('bcv_rates').doc('bcv-failed').set({
      id: 'bcv-failed',
      source: 'Banco Central de Venezuela',
      sourceUrl: 'https://www.bcv.org.ve/',
      rate: null,
      currencyPair: 'USD/VES',
      effectiveDate: null,
      publishedAt: null,
      fetchedAt: '2027-01-01T21:30:00.000Z',
      verificationStatus: 'INDISPONIBLE',
      payloadHash: 'sha256-failed',
    });

    const quote = await fetch(`${baseUrl}/bcv/latest?usdCents=690&date=2027-01-01`, {
      headers: { Authorization: 'Bearer client-token' },
    }).then((r) => r.json());

    expect(quote.available).toBe(true);
    expect(quote.rate).toBe(52.5);
    expect(quote.effectiveDate).toBe('2026-12-31');
    expect(quote.nextRate).toBe(54.0);
    expect(quote.nextEffectiveDate).toBe('2027-01-05');
  });

  it('Regla 1B-A y 1B-D: reserva y devuelve bono en /credit-requests, consulta presupuesto mensual y otorga puntos en /sales/cash', async () => {
    // 1. Monthly gym bonus budget status
    const budget = await fetch(`${baseUrl}/bonus/budget-status`, {
      headers: { Authorization: 'Bearer client-token' },
    }).then((r) => r.json());
    expect(budget.monthlyBudgetCents).toBeGreaterThan(0);
    expect(typeof budget.remainingBudgetCents).toBe('number');

    // 2. Client submits credit request reserving $3.00 (300c) bonus
    const reqRes = await fetch(`${baseUrl}/credit-requests`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'mensualidad',
        servicePeriodKey: 'MES-2027-03',
        installmentCount: 2,
        dueDates: ['2027-03-10', '2027-03-25'],
        estimatedTotalUsdCents: 1800,
        bonusReservedCents: 300,
      }),
    });
    expect(reqRes.status).toBe(201);
    const createdReq = await reqRes.json();
    expect(createdReq.bonusReservedCents).toBe(300);

    const profileAfterReserve = adminDb._store.get('credit_profiles')?.get('client-1');
    expect(profileAfterReserve?.bonusReservedCents).toBe(300);

    // 3. Owner rejects request -> reserved bonus is atomically returned to 0
    const rejRes = await fetch(`${baseUrl}/credit-requests/${createdReq.id}/reject`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Cliente decidió pagar de contado' }),
    });
    expect(rejRes.status).toBe(200);
    const profileAfterReject = adminDb._store.get('credit_profiles')?.get('client-1');
    expect(profileAfterReject?.bonusReservedCents).toBe(0);

    // 4. Cash sale ("venta de contado") awards 0.5 pt per $1 real cash paid ($18 -> 9 pts)
    const cashRes = await fetch(`${baseUrl}/sales/cash`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: 'client-1',
        serviceName: 'Mensualidad',
        amountUsdCents: 1800,
        paymentMethod: 'efectivo',
      }),
    });
    expect(cashRes.status).toBe(201);
    const cashBody = await cashRes.json();
    expect(cashBody.pointsEarned).toBe(9);
  });

  it('BCV en día hábil y feriado: 55 consultas fallidas y la tasa de mañana jamás anulan la tasa vigente', async () => {
    // Seed valid rates for 2026-12-30, 2026-12-31, and a future rate for 2027-01-04
    const bcvMap = new Map<string, Record<string, unknown>>();
    bcvMap.set('bcv-30', {
      rate: 52.4,
      effectiveDate: '2026-12-30',
      fetchedAt: '2026-12-30T14:00:00.000Z',
      verificationStatus: 'VERIFICADO',
      source: 'bcv_oficial',
    });
    bcvMap.set('bcv-31', {
      rate: 53.1,
      effectiveDate: '2026-12-31',
      fetchedAt: '2026-12-31T14:00:00.000Z',
      verificationStatus: 'VERIFICADO',
      source: 'bcv_oficial',
    });
    bcvMap.set('bcv-future', {
      rate: 54.0,
      effectiveDate: '2027-01-04',
      fetchedAt: '2026-12-31T21:00:00.000Z',
      verificationStatus: 'VERIFICADO',
      source: 'bcv_oficial',
    });
    // Add 55 newer failed fetches (INDISPONIBLE) — must NOT push out valid rates!
    for (let i = 0; i < 55; i += 1) {
      bcvMap.set(`bcv-fail-${i}`, {
        rate: null,
        effectiveDate: '2027-01-01',
        fetchedAt: `2027-01-01T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00.000Z`,
        verificationStatus: 'INDISPONIBLE',
        source: 'bcv_error',
      });
    }
    adminDb._store.set('bcv_rates', bcvMap);

    // 1. Business day (2026-12-31): picks 53.10, exposes 54.00 as nextRate
    const bizRes = await fetch(`${baseUrl}/bcv/latest?date=2026-12-31&usdCents=500`, {
      headers: { Authorization: 'Bearer client-token' },
    });
    expect(bizRes.status).toBe(200);
    const biz = await bizRes.json();
    expect(biz.available).toBe(true);
    expect(biz.rate).toBe(53.1);
    expect(biz.effectiveDate).toBe('2026-12-31');
    expect(biz.nextRate).toBe(54.0);
    expect(biz.usedWeekendHolidayFallback).toBe(false);

    // 2. Holiday (2027-01-01, Año Nuevo): falls back to latest valid <= today (53.10 on 2026-12-31)
    const holRes = await fetch(`${baseUrl}/bcv/latest?date=2027-01-01&usdCents=500`, {
      headers: { Authorization: 'Bearer client-token' },
    });
    expect(holRes.status).toBe(200);
    const hol = await holRes.json();
    expect(hol.available).toBe(true);
    expect(hol.rate).toBe(53.1);
    expect(hol.effectiveDate).toBe('2026-12-31');
    expect(hol.usedWeekendHolidayFallback).toBe(true);

    // 3. Brand-new DB with ONLY next-business-day BCV rate (e.g. synced after 4pm or on holiday):
    // must still return available: true using that latest published BCV rate instead of failing!
    const futureOnlyMap = new Map<string, Record<string, unknown>>();
    futureOnlyMap.set('bcv-future-only', {
      rate: 54.0,
      effectiveDate: '2027-01-04',
      fetchedAt: '2027-01-01T14:00:00.000Z',
      verificationStatus: 'VERIFICADO',
      source: 'bcv_oficial',
    });
    adminDb._store.set('bcv_rates', futureOnlyMap);
    const futureOnlyRes = await fetch(`${baseUrl}/bcv/latest?date=2027-01-01&usdCents=500`, {
      headers: { Authorization: 'Bearer client-token' },
    });
    expect(futureOnlyRes.status).toBe(200);
    const futureOnly = await futureOnlyRes.json();
    expect(futureOnly.available).toBe(true);
    expect(futureOnly.rate).toBe(54.0);
    expect(futureOnly.effectiveDate).toBe('2027-01-04');

    // Restore valid rates for subsequent tests
    adminDb._store.set('bcv_rates', bcvMap);
  });

  it('reporte de pago funciona con comprobante, sin comprobante y en Binance Pay (sin banco origen); rechaza <4 dígitos', async () => {
    // Seed active Binance Pay account alongside bank-1
    const banks = adminDb._store.get('bank_accounts') || new Map();
    banks.set('bank-binance', {
      id: 'bank-binance',
      label: 'Binance Pay Alba Fitness',
      bankCode: '',
      bankName: 'Binance Pay',
      accountHolder: 'Alba Fitness C.A.',
      taxOrPersonalId: 'N/A',
      accountNumberOrPhone: 'pagos@albafitness.com',
      accountType: 'binance',
      currency: 'USD',
      order: 2,
      active: true,
    });
    adminDb._store.set('bank_accounts', banks);

    // Ensure at least 3 unpaid installments exist
    const insts = adminDb._store.get('credit_installments') || new Map();
    for (let k = 1; k <= 3; k += 1) {
      insts.set(`inst-pay-test-${k}`, {
        id: `inst-pay-test-${k}`,
        contractId: 'CR-PAY-TEST',
        customerId: 'client-1',
        installmentNumber: k,
        totalInstallments: 3,
        dueDate: `2027-02-0${k}`,
        amountUsdCents: 500,
        paidUsdCents: 0,
        remainingUsdCents: 500,
        status: 'pendiente',
      });
    }
    adminDb._store.set('credit_installments', insts);

    // 1. Bs reference with < 4 digits is rejected with 400
    const badRefRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: 'inst-pay-test-1',
        bankAccountId: 'bank-1',
        originBank: 'Banesco',
        referenceNumber: '123',
        reportedAmountVesCents: 26550,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: '',
        idempotencyKey: 'idem-bad-ref',
      }),
    });
    expect(badRefRes.status).toBe(400);

    // 2. Bs SIN comprobante -> 201
    const noReceiptRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: 'inst-pay-test-1',
        bankAccountId: 'bank-1',
        originBank: 'Banesco',
        referenceNumber: '445566',
        reportedAmountVesCents: 26550,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: '',
        idempotencyKey: 'idem-no-receipt',
      }),
    });
    expect(noReceiptRes.status).toBe(201);
    const noReceiptBody = await noReceiptRes.json();
    expect(noReceiptBody.receiptImageDataUrl).toBe('');

    // 3. Bs CON comprobante -> 201
    const withReceiptRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: 'inst-pay-test-2',
        bankAccountId: 'bank-1',
        originBank: 'Mercantil',
        referenceNumber: '778899',
        reportedAmountVesCents: 26550,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        idempotencyKey: 'idem-with-receipt',
      }),
    });
    expect(withReceiptRes.status).toBe(201);
    const withReceiptBody = await withReceiptRes.json();
    expect(withReceiptBody.receiptImageDataUrl).toBe('data:image/jpeg;base64,/9j/4AAQ');

    // 4. Binance Pay SIN banco de origen y SIN comprobante -> 201
    const binanceRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: 'inst-pay-test-3',
        bankAccountId: 'bank-binance',
        originBank: '',
        referenceNumber: 'ORD-99112233',
        reportedAmountVesCents: 26550,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: '',
        idempotencyKey: 'idem-binance-ok',
      }),
    });
    expect(binanceRes.status).toBe(201);
    const binanceBody = await binanceRes.json();
    expect(binanceBody.originBank).toBe('Binance Pay');
    expect(binanceBody.receiptImageDataUrl).toBe('');

    // 5. Truly NO valid BCV rate -> 503 with clear error message
    adminDb._store.set('bcv_rates', new Map());
    const noBcvRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: 'inst-pay-test-3',
        bankAccountId: 'bank-binance',
        originBank: '',
        referenceNumber: 'ORD-99998888',
        reportedAmountVesCents: 26550,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: '',
        idempotencyKey: 'idem-no-bcv',
      }),
    });
    expect(noBcvRes.status).toBe(503);
    const noBcvBody = await noBcvRes.json();
    expect(noBcvBody.error).toMatch(/tasa oficial BCV/i);
  });

  it('Pago de contado: sin deuda, bloquea período/referencia repetidos, 0.5 pts/$1 con decimales y bono atómico', async () => {
    // Seed valid BCV rate, active bank account, & clean client-1 profile with $6 bonus
    const banks = adminDb._store.get('bank_accounts') || new Map();
    banks.set('bank-bs', {
      label: 'BDV Pago Móvil',
      bankCode: '0102',
      bankName: 'Banco de Venezuela',
      accountType: 'pago_movil',
      accountNumberOrPhone: '04121234567',
      accountHolder: 'Alba Fitness',
      taxOrPersonalId: 'J-123456789',
      active: true,
    });
    adminDb._store.set('bank_accounts', banks);

    const bcvMap = new Map<string, Record<string, unknown>>();
    bcvMap.set('bcv-contado', {
      rate: 53.1,
      effectiveDate: '2026-12-31',
      fetchedAt: '2026-12-31T14:00:00.000Z',
      verificationStatus: 'VERIFICADO',
      source: 'bcv_oficial',
    });
    adminDb._store.set('bcv_rates', bcvMap);

    const profiles = adminDb._store.get('credit_profiles') || new Map();
    const existingProfile = profiles.get('client-1') || {};
    const initialDebt = Number(existingProfile.usedCreditCents || 0);
    profiles.set('client-1', {
      ...existingProfile,
      customerId: 'client-1',
      tierId: 'bronce',
      creditLimitCents: 600,
      bonusBalanceCents: 600,
      bonusReservedCents: 0,
      points: 10,
      usedCreditCents: initialDebt,
    });
    adminDb._store.set('credit_profiles', profiles);

    // 1. Submit Contado "semana" ($5.00) with $1.00 bonus -> net $4.00 real cash -> 2.0 pts on approval
    const submitRes = await fetch(`${baseUrl}/payments/report-cash`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'semana',
        servicePeriodKey: '2027-W05',
        bankAccountId: 'bank-bs',
        originBank: 'Banesco',
        referenceNumber: '55443322',
        reportedAmountVesCents: 21240, // $4 * 53.10
        bonusAppliedCents: 100,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: '',
        idempotencyKey: 'idem-contado-w05-1',
      }),
    });
    expect(submitRes.status).toBe(201);
    const created = await submitRes.json();
    expect(created.paymentKind).toBe('contado');
    expect(created.expectedAmountUsdCents).toBe(400);
    expect(created.bonusAppliedCents).toBe(100);
    // Debt MUST NOT increase
    expect(adminDb._store.get('credit_profiles')?.get('client-1')?.usedCreditCents).toBe(initialDebt);
    // Bonus reserved while in review
    expect(adminDb._store.get('credit_profiles')?.get('client-1')?.bonusReservedCents).toBe(100);

    // 2. Duplicate period while IN_REVIEW -> 409 blocked
    const dupPeriodRes = await fetch(`${baseUrl}/payments/report-cash`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'semana',
        servicePeriodKey: '2027-W05',
        bankAccountId: 'bank-bs',
        originBank: 'Banesco',
        referenceNumber: '55443399',
        reportedAmountVesCents: 26550,
        bonusAppliedCents: 0,
        paymentDate: '2027-01-01',
        idempotencyKey: 'idem-contado-w05-dup-period',
      }),
    });
    expect(dupPeriodRes.status).toBe(409);

    // 3. Reject -> releases period lock & returns reserved bonus
    const rejRes = await fetch(`${baseUrl}/payments/${created.id}/reject`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Referencia no coincide con extracto' }),
    });
    expect(rejRes.status).toBe(200);
    expect(adminDb._store.get('credit_profiles')?.get('client-1')?.bonusReservedCents).toBe(0);

    // 4. Re-report same period with new reference and NO bonus ($5.00 -> 2.5 pts preserving decimals!)
    const submit2Res = await fetch(`${baseUrl}/payments/report-cash`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'semana',
        servicePeriodKey: '2027-W05',
        bankAccountId: 'bank-bs',
        originBank: 'Banesco',
        referenceNumber: '55448877',
        reportedAmountVesCents: 26550, // $5 * 53.10
        bonusAppliedCents: 0,
        paymentDate: '2027-01-01',
        idempotencyKey: 'idem-contado-w05-2',
      }),
    });
    expect(submit2Res.status).toBe(201);
    const created2 = await submit2Res.json();

    // 5. Duplicate reference -> 409 blocked
    const dupRefRes = await fetch(`${baseUrl}/payments/report-cash`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'sesion',
        servicePeriodKey: '2027-01-01',
        bankAccountId: 'bank-bs',
        originBank: 'Banesco',
        referenceNumber: '55448877',
        reportedAmountVesCents: 7965,
        paymentDate: '2027-01-01',
        idempotencyKey: 'idem-contado-dup-ref',
      }),
    });
    expect(dupRefRes.status).toBe(409);

    // 6. Owner confirms -> records income, locks period as PAID, awards 2.5 decimal pts (10 + 2.5 = 12.5)
    const confirmRes = await fetch(`${baseUrl}/payments/${created2.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(confirmRes.status).toBe(200);
    const confirmedBody = await confirmRes.json();
    expect(confirmedBody.paymentKind).toBe('contado');
    expect(confirmedBody.pointsEarned).toBe(2.5);
    expect(adminDb._store.get('credit_profiles')?.get('client-1')?.points).toBe(12.5);
    expect(adminDb._store.get('credit_profiles')?.get('client-1')?.usedCreditCents).toBe(initialDebt);
  });

  it('BCV tasa de terceros requiere aprobación del dueño antes de activarse', async () => {
    const bcvMap = new Map<string, Record<string, unknown>>();
    bcvMap.set('bcv-third-party', {
      rate: 55.25,
      effectiveDate: '2027-01-01',
      fetchedAt: '2027-01-01T15:00:00.000Z',
      verificationStatus: 'PENDIENTE_APROBACION',
      requiresOwnerApproval: true,
      source: 've_dolarapi_oficial_pendiente',
    });
    adminDb._store.set('bcv_rates', bcvMap);

    // Before owner approval, /bcv/latest must NOT use PENDIENTE_APROBACION rate
    const beforeRes = await fetch(`${baseUrl}/bcv/latest?date=2027-01-01`, {
      headers: { Authorization: 'Bearer client-token' },
    });
    const beforeBody = await beforeRes.json();
    expect(beforeBody.available).toBe(false);

    // Client cannot approve -> 403
    const clientApproveRes = await fetch(`${baseUrl}/bcv/bcv-third-party/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token' },
    });
    expect(clientApproveRes.status).toBe(403);

    // Owner approves -> 200 and rate becomes active VERIFICADO
    const ownerApproveRes = await fetch(`${baseUrl}/bcv/bcv-third-party/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token' },
    });
    expect(ownerApproveRes.status).toBe(200);

    const afterRes = await fetch(`${baseUrl}/bcv/latest?date=2027-01-01`, {
      headers: { Authorization: 'Bearer client-token' },
    });
    const afterBody = await afterRes.json();
    expect(afterBody.available).toBe(true);
    expect(afterBody.rate).toBe(55.25);
  });

  it('Motor Financiero E2E: contado $18 + cuota $7.08 - gasto $5 = +$20.08 en caja, reverso cuota -$7.08, reverso contado -$18, cuadre y backfill', async () => {
    // Clean ledger & seed fresh state for deterministic cash delta & reconciliation check
    adminDb._store.set('alba_finance_ledger', new Map());
    adminDb._store.set('payment_reports', new Map());
    adminDb._store.set('payment_reference_locks', new Map());
    adminDb._store.set('cash_period_locks', new Map());
    adminDb._store.set('credit_contracts', new Map());
    adminDb._store.set('credit_installments', new Map());

    const bcvMap = new Map<string, Record<string, unknown>>();
    bcvMap.set('bcv-e2e', {
      rate: 50.0,
      effectiveDate: '2027-01-01',
      fetchedAt: '2027-01-01T14:00:00.000Z',
      verificationStatus: 'VERIFICADO',
      source: 'bcv_oficial',
    });
    adminDb._store.set('bcv_rates', bcvMap);

    // Seed a contract & installment of exact $7.08 (708 cents)
    const contracts = adminDb._store.get('credit_contracts') || new Map();
    contracts.set('CTR-E2E-708', {
      id: 'CTR-E2E-708',
      customerId: 'client-1',
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-06',
      cashPriceCents: 600,
      financingFeeCents: 108,
      totalFinancedCents: 708,
      paidUsdCents: 0,
      remainingUsdCents: 708,
      installmentCount: 1,
      status: 'activo',
      createdAt: '2027-01-01T08:00:00.000Z',
    });
    adminDb._store.set('credit_contracts', contracts);

    const installments = adminDb._store.get('credit_installments') || new Map();
    installments.set('INST-E2E-708', {
      id: 'INST-E2E-708',
      contractId: 'CTR-E2E-708',
      customerId: 'client-1',
      installmentNumber: 1,
      totalInstallments: 1,
      dueDate: '2027-01-15',
      amountUsdCents: 708,
      paidUsdCents: 0,
      remainingUsdCents: 708,
      status: 'pendiente',
    });
    adminDb._store.set('credit_installments', installments);

    // 1. Client reports Contado $18.00 (Mensualidad) -> por_confirmar (Caja still $0)
    const cashRepRes = await fetch(`${baseUrl}/payments/report-cash`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'mensualidad',
        servicePeriodKey: '2027-08',
        bankAccountId: 'bank-bs',
        originBank: 'Banco de Venezuela',
        referenceNumber: '90011800',
        reportedAmountVesCents: 90000, // $18 * 50
        bonusAppliedCents: 0,
        paymentDate: '2027-01-01',
        idempotencyKey: 'e2e-contado-18',
      }),
    });
    expect(cashRepRes.status).toBe(201);
    const cashRep = await cashRepRes.json();

    // Verify it appears immediately as por_confirmar in summary (cashInBoxCents still 0)
    const sumPendingRes = await fetch(`${baseUrl}/finance/summary`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    const sumPending = await sumPendingRes.json();
    expect(sumPending.cashInBoxCents).toBe(0);
    expect(sumPending.pendingConfirmCents).toBe(1800);

    // 2. Owner approves Contado $18.00 -> Caja = $18.00
    const confCashRes = await fetch(`${baseUrl}/payments/${cashRep.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(confCashRes.status).toBe(200);

    // 3. Client reports Cuota $7.08 & Owner approves -> Caja = $25.08
    const cuotaRepRes = await fetch(`${baseUrl}/payments/report`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installmentId: 'INST-E2E-708',
        bankAccountId: 'bank-bs',
        originBank: 'Banesco',
        referenceNumber: '90010708',
        reportedAmountVesCents: 35400, // $7.08 * 50
        bonusAppliedCents: 0,
        paymentDate: '2027-01-01',
        idempotencyKey: 'e2e-cuota-708',
      }),
    });
    expect(cuotaRepRes.status).toBe(201);
    const cuotaRep = await cuotaRepRes.json();

    const confCuotaRes = await fetch(`${baseUrl}/payments/${cuotaRep.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(confCuotaRes.status).toBe(200);

    // 4. Owner records Expense $5.00 -> Caja = $20.08 (2008 cents)!
    const expRes = await fetch(`${baseUrl}/finance/expenses`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amountUsdCents: 500,
        category: 'Limpieza',
        method: 'Efectivo USD',
        date: '2027-01-01',
        description: 'Insumos de limpieza',
        recurringMonthly: true,
        idempotencyKey: 'e2e-exp-500',
      }),
    });
    expect(expRes.status).toBe(201);

    const sumRes = await fetch(`${baseUrl}/finance/summary?from=2027-01-01&to=2027-01-31`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    expect(sumRes.status).toBe(200);
    const sumBody = await sumRes.json();
    expect(sumBody.cashInBoxCents).toBe(2008);
    expect(sumBody.periodIncomeCents).toBe(2508);
    expect(sumBody.periodExpenseCents).toBe(500);
    expect(sumBody.periodNetCents).toBe(2008);

    // 5. Verificar cuadre -> balanced: true
    const recRes = await fetch(`${baseUrl}/finance/reconcile-check`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    const recBody = await recRes.json();
    expect(recBody.differences).toEqual([]);
    expect(recBody.balanced).toBe(true);

    // 6. Reverse Cuota $7.08 -> Caja drops by $7.08 to $13.00 (1300 cents)
    const revCuotaRes = await fetch(`${baseUrl}/payments/${cuotaRep.id}/reverse`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Prueba de reverso de cuota' }),
    });
    expect(revCuotaRes.status).toBe(200);

    const sumAfterRevCuota = await (
      await fetch(`${baseUrl}/finance/summary?from=2027-01-01&to=2027-01-31`, {
        headers: { Authorization: 'Bearer owner-token' },
      })
    ).json();
    expect(sumAfterRevCuota.cashInBoxCents).toBe(1300);

    // 7. Reverse Contado $18.00 -> Caja drops by $18.00 to -$5.00 (-500 cents, only the $5 expense remains)
    const revCashRes = await fetch(`${baseUrl}/payments/${cashRep.id}/reverse`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Prueba de reverso de contado' }),
    });
    expect(revCashRes.status).toBe(200);

    const sumAfterRevCash = await (
      await fetch(`${baseUrl}/finance/summary?from=2027-01-01&to=2027-01-31`, {
        headers: { Authorization: 'Bearer owner-token' },
      })
    ).json();
    expect(sumAfterRevCash.cashInBoxCents).toBe(-500);

    // 8. Cashier expected by method endpoint works for staff/owner
    const expectedRes = await fetch(`${baseUrl}/cashier/expected?date=2027-01-01`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    expect(expectedRes.status).toBe(200);
    const expectedBody = await expectedRes.json();
    expect(expectedBody.date).toBe('2027-01-01');
  });

  it('POST /finance/cron/daily marca vencidas, calcula mora 15d, envía recordatorios idempotentes y actualiza resúmenes', async () => {
    const insts = adminDb._store.get('credit_installments') || new Map();
    insts.set('inst-cron-overdue', {
      id: 'inst-cron-overdue',
      contractId: 'CR-CRON-1',
      customerId: 'client-1',
      dueDate: '2026-12-10',
      amountUsdCents: 1000,
      paidUsdCents: 0,
      remainingUsdCents: 1000,
      status: 'pendiente',
    });
    adminDb._store.set('credit_installments', insts);

    const cronRes = await fetch(`${baseUrl}/finance/cron/daily`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
    });
    expect(cronRes.status).toBe(200);
    const cronBody = await cronRes.json();
    expect(cronBody.ok).toBe(true);
    expect(cronBody.markedOverdue).toBeGreaterThanOrEqual(1);
    expect(cronBody.moraUpdated).toBeGreaterThanOrEqual(1);
    expect(cronBody.summariesUpdated).toBe(true);

    const updatedInst = adminDb._store.get('credit_installments')?.get('inst-cron-overdue');
    expect(updatedInst?.status).toBe('vencida');
    expect(Number(updatedInst?.lateFeeCents || 0)).toBeGreaterThan(0);

    const summaries = adminDb._store.get('finance_summaries');
    expect(summaries?.has(`daily_${cronBody.date}`)).toBe(true);
    expect(summaries?.has(`monthly_${String(cronBody.date).slice(0, 7)}`)).toBe(true);
  });

  it('Cumplimiento y Cobranza HTTP E2E: escalera completa (-3, -1, 0, Día 1, 3, 7, 21, 30, 60), Verificar entrada sin montos, Acuerdo, Eximir y Expediente', async () => {
    // Seed a dedicated clean customer "comp-client" with Oro tier & 100 pts and 1 installment due 2027-05-10
    const users = adminDb._store.get('users') || new Map();
    users.set('comp-client', {
      uid: 'comp-client',
      fullName: 'Carlos Cumplimiento',
      email: 'carlos@test.com',
      idNumber: 'V-20999888',
      role: 'client',
      verificationStatus: 'aprobado',
      termsAccepted: true,
    });
    adminDb._store.set('users', users);

    const profiles = adminDb._store.get('credit_profiles') || new Map();
    profiles.set('comp-client', {
      customerId: 'comp-client',
      customerName: 'Carlos Cumplimiento',
      customerEmail: 'carlos@test.com',
      tierId: 'oro',
      points: 100,
      status: 'activo',
      gymAccessStatus: 'al_dia',
      cashOnly: false,
      punctualPayments: 5,
      onTimeStreak: 5,
      latePayments: 0,
      completedCredits: 2,
      complianceMilestonesApplied: {},
    });
    adminDb._store.set('credit_profiles', profiles);

    const insts = adminDb._store.get('credit_installments') || new Map();
    insts.set('inst-ladder-1', {
      id: 'inst-ladder-1',
      contractId: 'CR-LADDER-1',
      customerId: 'comp-client',
      installmentNumber: 1,
      totalInstallments: 2,
      dueDate: '2027-05-10',
      amountUsdCents: 600,
      paidUsdCents: 0,
      remainingUsdCents: 600,
      status: 'pendiente',
    });
    adminDb._store.set('credit_installments', insts);

    const evalDay = async (todayIso: string) => {
      const r = await fetch(`${baseUrl}/compliance/evaluate`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ todayIso }),
      });
      expect(r.status).toBe(200);
      return r.json();
    };

    // -3 days (May 7), -1 day (May 9), Day 0 (May 10) -> reminders sent, access green
    expect((await evalDay('2027-05-07')).remindersSent).toBeGreaterThanOrEqual(1);
    expect((await evalDay('2027-05-09')).remindersSent).toBeGreaterThanOrEqual(1);
    expect((await evalDay('2027-05-10')).remindersSent).toBeGreaterThanOrEqual(1);

    // Day 1 (May 11): overdue marked, no $1 fee yet, gym still al_dia
    await evalDay('2027-05-11');
    expect(adminDb._store.get('credit_installments')?.get('inst-ladder-1')?.fixedLateFeeApplied).toBeFalsy();
    expect(adminDb._store.get('credit_profiles')?.get('comp-client')?.gymAccessStatus).toBe('al_dia');

    // Day 3 (May 13): fixed unique $1 (100 cents) applied + gymAccessStatus = 'en_pausa'
    await evalDay('2027-05-13');
    const instDay3 = adminDb._store.get('credit_installments')?.get('inst-ladder-1');
    expect(instDay3?.lateFeeCents).toBe(100);
    expect(instDay3?.remainingUsdCents).toBe(700); // 600 + 100 fixed fee (replaces % mora)
    expect(adminDb._store.get('credit_profiles')?.get('comp-client')?.gymAccessStatus).toBe('en_pausa');

    // Cashier "Verificar entrada": returns ONLY red/green status, NEVER debt amounts
    const accessRes = await fetch(`${baseUrl}/compliance/access-check?q=Carlos`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    expect(accessRes.status).toBe(200);
    const accessBody = await accessRes.json();
    const carlosRow = accessBody.results.find((x: { uid: string }) => x.uid === 'comp-client');
    expect(carlosRow.gymAccessStatus).toBe('en_pausa');
    expect(carlosRow.debt).toBeUndefined();
    expect(carlosRow.remainingUsdCents).toBeUndefined();

    // Day 7 (May 17): loses 20% of points (100 -> 80)
    await evalDay('2027-05-17');
    expect(adminDb._store.get('credit_profiles')?.get('comp-client')?.points).toBe(80);

    // Day 21 (May 31): drops 1 tier (oro -> plata)
    await evalDay('2027-05-31');
    expect(adminDb._store.get('credit_profiles')?.get('comp-client')?.tierId).toBe('plata');

    // Day 30 (June 9): formal notice + credit suspended
    await evalDay('2027-06-09');
    expect(adminDb._store.get('credit_profiles')?.get('comp-client')?.status).toBe('suspendido');

    // Day 60 (July 9): cashOnly + ownerReviewRequired, NEVER autoLegalSent
    const day60 = await evalDay('2027-07-09');
    expect(day60.autoLegalSent).toBe(false);
    const prof60 = adminDb._store.get('credit_profiles')?.get('comp-client');
    expect(prof60?.cashOnly).toBe(true);
    expect(prof60?.ownerReviewRequired).toBe(true);

    // Owner Waive ("Eximir" with mandatory reason) -> waives $1 fee & restores access instantly
    const waiveRes = await fetch(`${baseUrl}/compliance/waive`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerId: 'comp-client', reason: 'Emergencia médica verificada' }),
    });
    expect(waiveRes.status).toBe(200);
    const waiveBody = await waiveRes.json();
    expect(waiveBody.waivedFeeCentsTotal).toBe(100);
    expect(waiveBody.gymAccessStatus).toBe('al_dia');
    expect(adminDb._store.get('credit_installments')?.get('inst-ladder-1')?.remainingUsdCents).toBe(600);

    // Downloadable dossier includes compliance events and never sends legal notices automatically
    const dossierRes = await fetch(`${baseUrl}/compliance/dossier/comp-client`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    expect(dossierRes.status).toBe(200);
    const dossier = await dossierRes.json();
    expect(dossier.complianceEvents.length).toBeGreaterThanOrEqual(5);
  });

  it('Inicial obligatoria HTTP E2E: solicitar -> aprobar (24h) -> reportar (detiene reloj) -> rechazar/re-reportar -> confirmar (Finanzas + 0.5 pts/$1 + activa contrato) -> reverso y vencimiento 24h', async () => {
    // Prepare clean Bronce user (client-1) with $6 bonus and 0 overdue installments
    const users = adminDb._store.get('users') || new Map();
    users.set('client-1', {
      ...(users.get('client-1') || {}),
      uid: 'client-1',
      fullName: 'Cliente Inicial',
      email: 'cliente@test.com',
      role: 'client',
      verificationStatus: 'aprobado',
      termsAccepted: true,
    });
    adminDb._store.set('users', users);

    // Clear overdue/active contracts for client-1 so Bronce 1-active-credit rule passes cleanly
    const contracts = adminDb._store.get('credit_contracts') || new Map();
    for (const [k, v] of contracts.entries()) {
      if (v.customerId === 'client-1') contracts.delete(k);
    }
    const insts = adminDb._store.get('credit_installments') || new Map();
    for (const [k, v] of insts.entries()) {
      if (v.customerId === 'client-1') insts.delete(k);
    }

    const profiles = adminDb._store.get('credit_profiles') || new Map();
    profiles.set('client-1', {
      customerId: 'client-1',
      customerName: 'Cliente Inicial',
      customerEmail: 'cliente@test.com',
      tierId: 'bronce',
      points: 0,
      creditLimitCents: 600,
      usedCreditCents: 0,
      availableCreditCents: 600,
      bonusBalanceCents: 600,
      bonusReservedCents: 0,
      status: 'activo',
      gymAccessStatus: 'al_dia',
      cashOnly: false,
      punctualPayments: 0,
      latePayments: 0,
      completedCredits: 0,
    });
    adminDb._store.set('credit_profiles', profiles);

    // 1. Client requests Mensualidad ($18) with $6 bonus -> server computes net $12, Bronce 60% = $7.20 (720c), financed = $4.80 (480c)
    const reqRes = await fetch(`${baseUrl}/credit-requests`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'mensualidad',
        servicePeriodKey: 'mensualidad_2027-08',
        installmentCount: 2,
        dueDates: ['2027-08-15', '2027-08-30'],
        estimatedTotalUsdCents: 99999, // Server MUST ignore client-sent totals!
        bonusReservedCents: 600,
        contractAccepted: true,
      }),
    });
    expect(reqRes.status).toBe(201);
    const reqBody = await reqRes.json();
    expect(reqBody.downPaymentPercent).toBe(60);
    expect(reqBody.downPaymentCents).toBe(720);
    expect(reqBody.financedPrincipalCents).toBe(480);
    expect(reqBody.bonusReservedCents).toBe(600);

    // 2. Owner approves -> status becomes 'pendiente_inicial' with 24h deadline
    const appRes = await fetch(`${baseUrl}/credit-requests/${reqBody.id}/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token' },
    });
    expect(appRes.status).toBe(200);
    const appBody = await appRes.json();
    expect(appBody.status).toBe('pendiente_inicial');
    expect(appBody.downPaymentCents).toBe(720);
    expect(appBody.downPaymentExpiresAt).toBeTruthy();

    // 3. Client reports down payment -> status becomes 'inicial_en_revision' (stops 24h clock!)
    const repRes = await fetch(`${baseUrl}/payments/report-downpayment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creditRequestId: reqBody.id,
        bankAccountId: 'bank-1',
        originBank: 'Banesco',
        referenceNumber: '77889900',
        reportedAmountVesCents: 38232,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: '',
        idempotencyKey: 'init-test-1',
      }),
    });
    expect(repRes.status).toBe(201);
    const repBody = await repRes.json();
    expect(repBody.paymentKind).toBe('inicial');
    expect(adminDb._store.get('credit_requests')?.get(reqBody.id)?.status).toBe('inicial_en_revision');

    // Verify 24h clock is STOPPED while 'inicial_en_revision' (even 48h later it does NOT expire!)
    const future48h = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const expWhileReview = await (
      await fetch(`${baseUrl}/credit-requests/expire-overdue`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ nowIso: future48h }),
      })
    ).json();
    expect(expWhileReview.expiredCount).toBe(0);
    expect(adminDb._store.get('credit_requests')?.get(reqBody.id)?.status).toBe('inicial_en_revision');

    // 4. Owner rejects initial payment -> returns to 'pendiente_inicial' so client can re-report!
    const rejRes = await fetch(`${baseUrl}/payments/${repBody.id}/reject`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Referencia borrosa, reenviar' }),
    });
    expect(rejRes.status).toBe(200);
    expect(adminDb._store.get('credit_requests')?.get(reqBody.id)?.status).toBe('pendiente_inicial');

    // 5. Client re-reports & Owner confirms -> enters Finanzas, awards 0.5 pts/$1 ($7.20 -> 3.6 pts), activates contract & 2 installments!
    const rep2Res = await fetch(`${baseUrl}/payments/report-downpayment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creditRequestId: reqBody.id,
        bankAccountId: 'bank-1',
        originBank: 'Banesco',
        referenceNumber: '77889901',
        reportedAmountVesCents: 38232,
        paymentDate: '2027-01-01',
        receiptImageDataUrl: '',
        idempotencyKey: 'init-test-2',
      }),
    });
    expect(rep2Res.status).toBe(201);
    const rep2Body = await rep2Res.json();

    const confRes = await fetch(`${baseUrl}/payments/${rep2Body.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(confRes.status).toBe(200);
    const confBody = await confRes.json();
    expect(confBody.paymentKind).toBe('inicial');
    expect(confBody.confirmedUsdCents).toBe(720);
    expect(confBody.pointsEarned).toBe(3.6); // $7.20 * 0.5 pts/$1
    expect(confBody.contractId).toBeTruthy();
    expect(adminDb._store.get('alba_finance_ledger')?.get(`MOV_REP_${rep2Body.id}`)?.status).toBe('pagado');
    expect(adminDb._store.get('credit_contracts')?.get(confBody.contractId)?.status).toBe('activo');

    // 6. Reverse down payment -> writes MOV_REV, cancels contract & installments, restores $6 bonus!
    const revRes = await fetch(`${baseUrl}/payments/${rep2Body.id}/reverse`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Banco reversó el pago móvil' }),
    });
    expect(revRes.status).toBe(200);
    const revBody = await revRes.json();
    expect(revBody.paymentKind).toBe('inicial');
    expect(revBody.bonusRestoredCents).toBe(600);
    expect(adminDb._store.get('credit_contracts')?.get(confBody.contractId)?.status).toBe('cancelado');
    expect(adminDb._store.get('alba_finance_ledger')?.has(`MOV_REV_${rep2Body.id}`)).toBe(true);

    // 7. 24h expiry test: new request approved to 'pendiente_inicial' expires after 24h and refunds reserved bonus!
    const reqExpRes = await fetch(`${baseUrl}/credit-requests`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceModality: 'mensualidad',
        servicePeriodKey: 'mensualidad_2027-09',
        installmentCount: 2,
        dueDates: ['2027-09-15', '2027-09-30'],
        estimatedTotalUsdCents: 1800,
        bonusReservedCents: 600,
        contractAccepted: true,
      }),
    });
    expect(reqExpRes.status).toBe(201);
    const reqExp = await reqExpRes.json();
    await fetch(`${baseUrl}/credit-requests/${reqExp.id}/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token' },
    });
    const expRes = await (
      await fetch(`${baseUrl}/credit-requests/expire-overdue`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ nowIso: new Date(Date.now() + 26 * 3600 * 1000).toISOString() }),
      })
    ).json();
    expect(expRes.expiredCount).toBe(1);
    expect(adminDb._store.get('credit_requests')?.get(reqExp.id)?.status).toBe('expirada');
    expect(adminDb._store.get('credit_profiles')?.get('client-1')?.bonusReservedCents).toBe(0);
  });
});
