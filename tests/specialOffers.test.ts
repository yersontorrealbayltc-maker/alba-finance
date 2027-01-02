import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAlbaCreditRouter } from '../server/albaCreditApi.js';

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
      path: `${colName}/${docId}`,
      async get() {
        const data = getCol(colName).get(docId);
        return {
          id: docId,
          exists: Boolean(data),
          data: () => (data ? structuredClone(data) : undefined),
        };
      },
      async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
        if (opts?.merge) {
          const cur = getCol(colName).get(docId) || {};
          getCol(colName).set(docId, { ...cur, ...structuredClone(data) });
        } else {
          getCol(colName).set(docId, structuredClone(data));
        }
      },
      async update(patch: Record<string, unknown>) {
        const cur = getCol(colName).get(docId) || {};
        getCol(colName).set(docId, { ...cur, ...structuredClone(patch) });
      },
      async delete() {
        getCol(colName).delete(docId);
      },
    };
  }

  function makeQuery(
    colName: string,
    filters: { field: string; op: string; val: unknown }[] = [],
    orderField?: string,
    orderDir?: string,
    lim?: number
  ) {
    return {
      where(field: string, op: string, val: unknown) {
        return makeQuery(colName, [...filters, { field, op, val }], orderField, orderDir, lim);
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
          ref: makeDocRef(colName, id),
          data: () => structuredClone(data),
          raw: data,
        }));
        for (const f of filters) {
          items = items.filter((item) => {
            const v = item.raw[f.field];
            if (f.op === '==') return v === f.val;
            if (f.op === 'in' && Array.isArray(f.val)) return f.val.includes(v);
            if (f.op === '>=') return String(v ?? '') >= String(f.val ?? '');
            if (f.op === '<=') return String(v ?? '') <= String(f.val ?? '');
            return v === f.val;
          });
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
          size: items.length,
          docs: items,
          forEach: (cb: (doc: { id: string; data: () => Record<string, unknown> }) => void) =>
            items.forEach(cb),
        };
      },
    };
  }

  return {
    store,
    collection(colName: string) {
      return {
        doc(docId?: string) {
          return makeDocRef(colName, docId || `AUTO_${Math.random().toString(36).slice(2, 10)}`);
        },
        where(field: string, op: string, val: unknown) {
          return makeQuery(colName, [{ field, op, val }]);
        },
        orderBy(field: string, dir = 'asc') {
          return makeQuery(colName, [], field, dir);
        },
        limit(n: number) {
          return makeQuery(colName, [], undefined, undefined, n);
        },
        async get() {
          return makeQuery(colName).get();
        },
      };
    },
    async runTransaction<T>(fn: (tx: {
      get: (refOrQuery: { get: () => Promise<unknown> }) => Promise<unknown>;
      set: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>, opts?: { merge?: boolean }) => void;
      update: (ref: ReturnType<typeof makeDocRef>, patch: Record<string, unknown>) => void;
      delete: (ref: ReturnType<typeof makeDocRef>) => void;
    }) => Promise<T>): Promise<T> {
      const ops: (() => Promise<void>)[] = [];
      const tx = {
        async get(refOrQuery: { get: () => Promise<unknown> }) {
          return refOrQuery.get();
        },
        set(ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>, opts?: { merge?: boolean }) {
          ops.push(() => ref.set(data, opts));
        },
        update(ref: ReturnType<typeof makeDocRef>, patch: Record<string, unknown>) {
          ops.push(() => ref.update(patch));
        },
        delete(ref: ReturnType<typeof makeDocRef>) {
          ops.push(() => ref.delete());
        },
      };
      const result = await fn(tx);
      for (const op of ops) {
        await op();
      }
      return result;
    },
  };
}

describe('Ofertas y precios especiales — Reglas de negocio, seguridad y Caja', () => {
  let server: ReturnType<express.Express['listen']>;
  let baseUrl = '';
  const db = createInMemoryFirestore();

  // Fixed server Caracas date: 2027-01-15 10:00 America/Caracas = 2027-01-15T14:00:00Z
  const mockServerNowMs = Date.parse('2027-01-15T14:00:00Z');

  beforeAll(async () => {
    const app = express();
    app.use(express.json());

    const authUsers: Record<string, { uid: string; email: string; email_verified: boolean }> = {
      'tok-owner': { uid: 'owner-1', email: 'yersontorrealbayltc@gmail.com', email_verified: true },
      'tok-staff': { uid: 'staff-1', email: 'staff@alba.fit', email_verified: true },
      'tok-cli-a': { uid: 'cli-a', email: 'clia@test.com', email_verified: true },
      'tok-cli-b': { uid: 'cli-b', email: 'clib@test.com', email_verified: true },
    };

    await db.collection('users').doc('owner-1').set({
      uid: 'owner-1',
      email: 'yersontorrealbayltc@gmail.com',
      fullName: 'Dueño Alba',
      role: 'owner',
      verificationStatus: 'aprobado',
    });
    await db.collection('roles').doc('owner-1').set({
      uid: 'owner-1',
      role: 'owner',
      active: true,
    });
    await db.collection('users').doc('staff-1').set({
      uid: 'staff-1',
      email: 'staff@alba.fit',
      fullName: 'Cajero Alba',
      role: 'staff',
      verificationStatus: 'aprobado',
    });
    await db.collection('roles').doc('staff-1').set({
      uid: 'staff-1',
      role: 'staff',
      active: true,
    });
    await db.collection('users').doc('cli-a').set({
      uid: 'cli-a',
      email: 'clia@test.com',
      fullName: 'Ana Bronce',
      role: 'client',
      verificationStatus: 'aprobado',
    });
    await db.collection('users').doc('cli-b').set({
      uid: 'cli-b',
      email: 'clib@test.com',
      fullName: 'Bruno Oro',
      role: 'client',
      verificationStatus: 'aprobado',
    });

    await db.collection('credit_profiles').doc('cli-a').set({
      customerId: 'cli-a',
      tierId: 'bronce',
      points: 10,
      bonusBalanceCents: 600,
      bonusReservedCents: 0,
      grantedTiers: ['bronce'],
      contractAcceptedAt: '2027-01-01T12:00:00Z',
    });
    await db.collection('credit_profiles').doc('cli-b').set({
      customerId: 'cli-b',
      tierId: 'oro',
      points: 120,
      bonusBalanceCents: 1800,
      bonusReservedCents: 0,
      grantedTiers: ['bronce', 'plata', 'oro'],
      contractAcceptedAt: '2027-01-01T12:00:00Z',
    });

    await db.collection('bank_accounts').doc('bank-1').set({
      id: 'bank-1',
      label: 'BDV Chivacoa',
      type: 'pago_movil',
      bankCode: '0102',
      bankName: 'Banco de Venezuela',
      currency: 'VES',
      active: true,
    });

    await db.collection('bcv_rates').doc('2027-01-15').set({
      id: '2027-01-15',
      effectiveDate: '2027-01-15',
      rate: 50.0,
      currencyPair: 'USD/VES',
      source: 'Banco Central de Venezuela',
      sourceUrl: 'https://www.bcv.org.ve/',
      publishedAt: '2027-01-15T12:00:00.000Z',
      fetchedAt: '2027-01-15T12:05:00.000Z',
      status: 'VALIDA',
      verified: true,
    });

    const router = createAlbaCreditRouter({
      nowProvider: () => mockServerNowMs,
      getAdminServices: () => ({
        adminDb: db,
        adminAuth: {
          async verifyIdToken(token: string) {
            const u = authUsers[token];
            if (!u) throw new Error('Invalid token');
            return u;
          },
        },
      }),
    });

    app.use('/api/alba-credit', router);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}/api/alba-credit`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function api(path: string, token: string, method = 'GET', body?: unknown) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  it('solo el dueño puede crear ofertas; cliente y staff reciben 403', async () => {
    const payload = {
      name: 'Promo Intento',
      serviceModality: 'mensualidad',
      specialPriceUsdCents: 1200,
      durationDays: 30,
      startDate: '2027-01-10',
      endDate: '2027-01-31',
      audienceType: 'all',
      maxUsesPerClient: 1,
    };
    const rCli = await api('/offers', 'tok-cli-a', 'POST', payload);
    expect(rCli.status).toBe(403);
    const rStaff = await api('/offers', 'tok-staff', 'POST', payload);
    expect(rStaff.status).toBe(403);
  });

  it('bloquea oferta vencida tanto en listado como al reportar pago', async () => {
    const created = await api('/offers', 'tok-owner', 'POST', {
      name: 'Promo Año Nuevo Vencida',
      serviceModality: 'mensualidad',
      specialPriceUsdCents: 1000,
      durationDays: 30,
      startDate: '2027-01-01',
      endDate: '2027-01-10',
      audienceType: 'all',
      maxUsesPerClient: 1,
    });
    expect(created.status).toBe(201);
    const expiredId = created.json.id;

    // Not visible in available offers
    const avail = await api('/offers/available', 'tok-cli-a');
    expect(avail.status).toBe(200);
    expect(avail.json.items.some((o: { id: string }) => o.id === expiredId)).toBe(false);

    // Rejected on submit
    const rep = await api('/payments/report-cash', 'tok-cli-a', 'POST', {
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-01',
      bankAccountId: 'bank-1',
      originBank: 'Banesco',
      referenceNumber: '11112222',
      reportedAmountVesCents: 50000,
      paymentDate: '2027-01-15',
      idempotencyKey: 'IDEM_EXPIRED_1',
      offerId: expiredId,
    });
    expect(rep.status).toBe(400);
    expect(String(rep.json.error).toLowerCase()).toContain('venció');
  });

  it('bloquea oferta ajena (por cliente específico y por nivel)', async () => {
    const personalOffer = await api('/offers', 'tok-owner', 'POST', {
      name: 'Precio especial Ana',
      serviceModality: 'mensualidad',
      specialPriceUsdCents: 1100,
      durationDays: 30,
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      audienceType: 'clients',
      targetClientIds: ['cli-a'],
      maxUsesPerClient: 1,
    });
    expect(personalOffer.status).toBe(201);
    const personalId = personalOffer.json.id;

    const oroOffer = await api('/offers', 'tok-owner', 'POST', {
      name: 'Promo Exclusiva Oro',
      serviceModality: 'mensualidad',
      specialPriceUsdCents: 1300,
      durationDays: 30,
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      audienceType: 'tier',
      targetTierId: 'oro',
      maxUsesPerClient: 1,
    });
    expect(oroOffer.status).toBe(201);
    const oroId = oroOffer.json.id;

    // cli-b cannot use Ana's personal offer
    const repForeignClient = await api('/payments/report-cash', 'tok-cli-b', 'POST', {
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-01',
      bankAccountId: 'bank-1',
      originBank: 'Mercantil',
      referenceNumber: '22223333',
      reportedAmountVesCents: 55000,
      paymentDate: '2027-01-15',
      idempotencyKey: 'IDEM_FOREIGN_CLI',
      offerId: personalId,
    });
    expect(repForeignClient.status).toBe(400);
    expect(String(repForeignClient.json.error).toLowerCase()).toContain('asignada');

    // cli-a (bronce) cannot use Oro tier offer
    const repForeignTier = await api('/payments/report-cash', 'tok-cli-a', 'POST', {
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-01',
      bankAccountId: 'bank-1',
      originBank: 'Mercantil',
      referenceNumber: '22224444',
      reportedAmountVesCents: 65000,
      paymentDate: '2027-01-15',
      idempotencyKey: 'IDEM_FOREIGN_TIER',
      offerId: oroId,
    });
    expect(repForeignTier.status).toBe(400);
    expect(String(repForeignTier.json.error).toLowerCase()).toContain('nivel');
  });

  it('bloquea combinar oferta con bono, bloquea doble uso, devuelve uso en rechazo, activa días/puntos/finanzas al aprobar y devuelve uso al reversar', async () => {
    const created = await api('/offers', 'tok-owner', 'POST', {
      name: 'Quincena Flash 15d',
      serviceModality: 'mensualidad',
      specialPriceUsdCents: 1200,
      durationDays: 15,
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      audienceType: 'all',
      maxUsesPerClient: 1,
      note: 'Solo clientes en enero',
    });
    expect(created.status).toBe(201);
    const offerId = created.json.id;

    // 1. Bonus combo rejected
    const bonusTry = await api('/payments/report-cash', 'tok-cli-a', 'POST', {
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-02',
      bankAccountId: 'bank-1',
      originBank: 'BDV',
      referenceNumber: '33330001',
      reportedAmountVesCents: 30000,
      bonusAppliedCents: 600,
      paymentDate: '2027-01-15',
      idempotencyKey: 'IDEM_BONUS_COMBO',
      offerId,
    });
    expect(bonusTry.status).toBe(400);
    expect(String(bonusTry.json.error).toLowerCase()).toContain('bono');

    // 2. First valid report succeeds and server computes $12.00
    const firstRep = await api('/payments/report-cash', 'tok-cli-a', 'POST', {
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-02',
      bankAccountId: 'bank-1',
      originBank: 'BDV',
      referenceNumber: '33331111',
      reportedAmountVesCents: 60000, // 12 * 50 Bs
      paymentDate: '2027-01-15',
      idempotencyKey: 'IDEM_OFFER_FIRST',
      offerId,
    });
    expect(firstRep.status).toBe(201);
    expect(firstRep.json.cashPriceUsdCents).toBe(1200);
    expect(firstRep.json.offerName).toBe('Quincena Flash 15d');
    const firstReportId = firstRep.json.id;

    // 3. Second attempt (double use) is blocked
    const secondTry = await api('/payments/report-cash', 'tok-cli-a', 'POST', {
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-03',
      bankAccountId: 'bank-1',
      originBank: 'BDV',
      referenceNumber: '33332222',
      reportedAmountVesCents: 60000,
      paymentDate: '2027-01-15',
      idempotencyKey: 'IDEM_OFFER_SECOND',
      offerId,
    });
    expect(secondTry.status).toBe(400);
    expect(String(secondTry.json.error).toLowerCase()).toContain('máximo de usos');

    // 4. Reject returns the reserved use so client can submit again
    const rej = await api(`/payments/${firstReportId}/reject`, 'tok-owner', 'POST', {
      reason: 'Referencia borrosa',
    });
    expect(rej.status).toBe(200);

    const retryRep = await api('/payments/report-cash', 'tok-cli-a', 'POST', {
      serviceModality: 'mensualidad',
      servicePeriodKey: '2027-02',
      bankAccountId: 'bank-1',
      originBank: 'BDV',
      referenceNumber: '33334444',
      reportedAmountVesCents: 60000,
      paymentDate: '2027-01-15',
      idempotencyKey: 'IDEM_OFFER_RETRY',
      offerId,
    });
    expect(retryRep.status).toBe(201);
    const approvedReportId = retryRep.json.id;

    // 5. Owner confirms: activates 15 days, awards 0.5 pts/$1 (6 pts), records offerName in Finanzas
    const conf = await api(`/payments/${approvedReportId}/confirm`, 'tok-owner', 'POST', {});
    expect(conf.status).toBe(200);
    expect(conf.json.pointsEarned).toBe(6);

    const offerSnap = await db.collection('special_offers').doc(offerId).get();
    expect(offerSnap.data()?.totalUsesCount).toBe(1);

    const profSnap = await db.collection('credit_profiles').doc('cli-a').get();
    const mem = profSnap.data()?.membership as Record<string, unknown> | undefined;
    expect(mem).toBeTruthy();
    expect(mem?.endDate).toBe('2027-01-29'); // 15 open days from 2027-01-15 inclusive

    const ledgerDoc = await db.collection('alba_finance_ledger').doc(`MOV_REP_${approvedReportId}`).get();
    expect(ledgerDoc.exists).toBe(true);
    expect(ledgerDoc.data()?.status).toBe('pagado');
    expect(ledgerDoc.data()?.amountUsdCents).toBe(1200);
    expect(ledgerDoc.data()?.offerName).toBe('Quincena Flash 15d');

    // 6. Reverse returns the usage and reverts membership days
    const rev = await api(`/payments/${approvedReportId}/reverse`, 'tok-owner', 'POST', {
      reason: 'Devolución solicitada',
    });
    expect(rev.status).toBe(200);

    const offerAfterRev = await db.collection('special_offers').doc(offerId).get();
    expect(offerAfterRev.data()?.totalUsesCount).toBe(0);

    const usageAfterRev = await db.collection('offer_usages').doc(`${offerId}_cli-a`).get();
    expect(usageAfterRev.data()?.usedCount).toBe(0);

    const profAfterRev = await db.collection('credit_profiles').doc('cli-a').get();
    const memAfterRev = profAfterRev.data()?.membership as Record<string, unknown> | undefined;
    expect(memAfterRev?.status).toBe('vencida');
    const actsAfterRev = (memAfterRev?.activations as Array<Record<string, unknown>>) || [];
    expect(actsAfterRev.length).toBe(1);
    expect(Boolean(actsAfterRev[0]?.revertedAt)).toBe(true);
  });

  it('Caja "Otro monto" exige motivo obligatorio y queda pendiente del dueño sin activar días hasta aprobación', async () => {
    // Missing reason -> 400
    const badCustom = await api('/sales/cash', 'tok-staff', 'POST', {
      customerId: 'cli-b',
      serviceName: 'Mensualidad',
      serviceModality: 'mensualidad',
      amountUsdCents: 1000,
      paymentMethod: 'efectivo',
      customAmountMode: true,
      customReason: 'ok',
    });
    expect(badCustom.status).toBe(400);

    // Valid custom amount -> 202 pendingOwnerApproval, 0 active days
    const pendingCustom = await api('/sales/cash', 'tok-staff', 'POST', {
      customerId: 'cli-b',
      serviceName: 'Mensualidad',
      serviceModality: 'mensualidad',
      amountUsdCents: 1000,
      paymentMethod: 'efectivo',
      customAmountMode: true,
      customReason: 'Descuento aprobado verbalmente por referido',
    });
    expect(pendingCustom.status).toBe(202);
    expect(pendingCustom.json.pendingOwnerApproval).toBe(true);
    const customReportId = pendingCustom.json.reportId;

    const profBefore = await db.collection('credit_profiles').doc('cli-b').get();
    expect(profBefore.data()?.membership || null).toBeNull();

    // Owner approves -> now membership activates and 5 pts (0.5 * $10) are awarded
    const conf = await api(`/payments/${customReportId}/confirm`, 'tok-owner', 'POST', {});
    expect(conf.status).toBe(200);
    expect(conf.json.pointsEarned).toBe(5);

    const profAfter = await db.collection('credit_profiles').doc('cli-b').get();
    const memAfter = profAfter.data()?.membership as Record<string, unknown> | undefined;
    expect(memAfter).toBeTruthy();
    expect(memAfter?.endDate).toBeTruthy();
  });
});
