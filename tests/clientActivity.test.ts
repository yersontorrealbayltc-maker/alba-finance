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

  return {
    store,
    collection(colName: string) {
      return {
        doc(docId?: string) {
          return makeDocRef(colName, docId || `AUTO_${Math.random().toString(36).slice(2, 8)}`);
        },
        where(field: string, _op: string, val: unknown) {
          return makeQuery(colName, [{ field, val }]);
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
  };
}

describe('Client Activity View: Caracas Midnight Rollover, Cross-Month Pendientes, History Search & 20/Page Pagination', () => {
  let server: ReturnType<express.Express['listen']>;
  let baseUrl = '';
  const db = createInMemoryFirestore();

  // Controllable server clock (starts at 2026-12-31 23:59:59 America/Caracas = 2027-01-01T03:59:59Z)
  let mockServerNowMs = Date.parse('2027-01-01T03:59:59Z');

  beforeAll(async () => {
    const app = express();
    app.use(express.json());

    const authUsers: Record<string, { uid: string; email: string; email_verified: boolean }> = {
      'tok-cli-a': { uid: 'cli-a', email: 'clia@test.com', email_verified: true },
      'tok-cli-b': { uid: 'cli-b', email: 'clib@test.com', email_verified: true },
    };

    await db.collection('users').doc('cli-a').set({
      uid: 'cli-a',
      email: 'clia@test.com',
      fullName: 'Atleta A',
      role: 'client',
      verificationStatus: 'aprobado',
    });
    await db.collection('users').doc('cli-b').set({
      uid: 'cli-b',
      email: 'clib@test.com',
      fullName: 'Atleta B',
      role: 'client',
      verificationStatus: 'aprobado',
    });

    // Old confirmed payment from August 2025 (for historical search)
    await db.collection('payment_reports').doc('PAY_OLD_2025').set({
      customerId: 'cli-a',
      paymentKind: 'contado',
      serviceModality: 'mensualidad',
      servicePeriodKey: 'MES-2025-08',
      referenceNumber: 'REF-2025-OLD',
      originBank: 'Banco de Venezuela',
      expectedAmountUsdCents: 1800,
      confirmedUsdCents: 1800,
      reportedAmountVesCents: 1800000,
      appliedBcvRate: 100,
      status: 'CONFIRMED',
      createdAt: '2025-08-15T15:00:00.000Z',
    });

    // Pending payment in review from November 2026 (must stay in Pendientes in Jan 2027!)
    await db.collection('payment_reports').doc('PAY_PEND_NOV').set({
      customerId: 'cli-a',
      paymentKind: 'cuota',
      serviceModality: 'mensualidad',
      referenceNumber: 'REF-NOV-PEND',
      originBank: 'Banesco',
      expectedAmountUsdCents: 450,
      reportedAmountVesCents: 450000,
      appliedBcvRate: 100,
      status: 'PENDING',
      createdAt: '2026-11-28T16:00:00.000Z',
    });

    // 25 confirmed payments in December 2026 (to test 20/page pagination + Caracas midnight rollover)
    for (let i = 1; i <= 25; i++) {
      const day = String(Math.min(28, i)).padStart(2, '0');
      await db.collection('payment_reports').doc(`PAY_DEC_${i}`).set({
        customerId: 'cli-a',
        paymentKind: i % 2 === 0 ? 'contado' : 'cuota',
        serviceModality: i % 2 === 0 ? 'semana' : 'mensualidad',
        referenceNumber: `DEC-REF-${String(i).padStart(3, '0')}`,
        originBank: 'Mercantil',
        expectedAmountUsdCents: 500,
        confirmedUsdCents: 500,
        reportedAmountVesCents: 500000,
        appliedBcvRate: 100,
        status: 'CONFIRMED',
        createdAt: `2026-12-${day}T15:00:00.000Z`,
      });
    }

    // Overdue installment from December 2026 (must stay in Pendientes in Jan 2027!)
    await db.collection('credit_installments').doc('INST_DEC_OVERDUE').set({
      customerId: 'cli-a',
      contractId: 'CR_1',
      installmentNumber: 1,
      totalInstallments: 2,
      dueDate: '2026-12-20',
      amountUsdCents: 450,
      remainingUsdCents: 450,
      status: 'vencida',
    });

    // Active agreement from December 2026 (must stay in Pendientes in Jan 2027!)
    await db.collection('payment_agreements').doc('AGR_DEC_1').set({
      customerId: 'cli-a',
      promisedDate: '2027-01-05',
      overdueAmountUsdCents: 450,
      status: 'aprobado',
      createdAt: '2026-12-29T18:00:00.000Z',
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
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('handles Caracas midnight year/month rollover cleanly (23:59:59 -> 00:00:01) and keeps prior-month Pendientes on top', async () => {
    // 1. At 2026-12-31 23:59:59 Caracas (already 2027-01-01 03:59:59 UTC!), server month is STILL 2026-12
    mockServerNowMs = Date.parse('2027-01-01T03:59:59Z');
    const decRes = await fetch(`${baseUrl}/activity/summary?page=1&pageSize=20`, {
      headers: { Authorization: 'Bearer tok-cli-a' },
    });
    expect(decRes.status).toBe(200);
    const decBody = (await decRes.json()) as {
      serverTodayCaracas: string;
      currentMonth: string;
      total: number;
      totalPages: number;
      items: Array<{ id: string }>;
      pendingItems: Array<{ pendingType: string; monthKey: string }>;
    };
    expect(decBody.serverTodayCaracas).toBe('2026-12-31');
    expect(decBody.currentMonth).toBe('2026-12');
    expect(decBody.total).toBe(25);
    expect(decBody.totalPages).toBe(2);
    expect(decBody.items.length).toBe(20);

    // 2. Two seconds later: 2027-01-01 00:00:01 Caracas (2027-01-01T04:00:01Z) -> clean slate for 2027-01!
    mockServerNowMs = Date.parse('2027-01-01T04:00:01Z');
    const janRes = await fetch(`${baseUrl}/activity/summary?page=1&pageSize=20`, {
      headers: { Authorization: 'Bearer tok-cli-a' },
    });
    expect(janRes.status).toBe(200);
    const janBody = (await janRes.json()) as {
      serverTodayCaracas: string;
      currentMonth: string;
      total: number;
      hasHistory: boolean;
      items: Array<{ id: string }>;
      pendingItems: Array<{ pendingType: string; monthKey: string }>;
    };
    expect(janBody.serverTodayCaracas).toBe('2027-01-01');
    expect(janBody.currentMonth).toBe('2027-01');
    expect(janBody.total).toBe(0);
    expect(janBody.items.length).toBe(0);
    expect(janBody.hasHistory).toBe(true);

    // Open items from Nov/Dec 2026 MUST remain on top in Pendientes!
    const types = janBody.pendingItems.map((p) => p.pendingType);
    expect(types).toContain('pago_en_revision');
    expect(types).toContain('cuota_vencida');
    expect(types).toContain('acuerdo_activo');
    expect(janBody.pendingItems.length).toBe(3);
  });

  it('groups history by years & months, searches an old 2025 payment, paginates 20/page, and isolates clients', async () => {
    // 1. Years & months index
    const monthsRes = await fetch(`${baseUrl}/activity/months`, {
      headers: { Authorization: 'Bearer tok-cli-a' },
    });
    expect(monthsRes.status).toBe(200);
    const monthsBody = (await monthsRes.json()) as {
      years: Array<{ year: number; totalCount: number; totalPaidUsdCents: number; months: Array<{ monthKey: string; count: number; totalPaidUsdCents: number }> }>;
    };
    expect(monthsBody.years.map((y) => y.year)).toEqual([2026, 2025]);
    const y2026 = monthsBody.years.find((y) => y.year === 2026)!;
    const dec = y2026.months.find((m) => m.monthKey === '2026-12')!;
    expect(dec.count).toBe(25);
    expect(dec.totalPaidUsdCents).toBe(25 * 500);

    // 2. Search old payment from 2025 by reference & by amount across entire history
    const refRes = await fetch(`${baseUrl}/activity/items?q=REF-2025-OLD`, {
      headers: { Authorization: 'Bearer tok-cli-a' },
    });
    expect(refRes.status).toBe(200);
    const refBody = (await refRes.json()) as { total: number; items: Array<{ id: string; caracasDate: string }> };
    expect(refBody.total).toBe(1);
    expect(refBody.items[0].id).toBe('PAY_OLD_2025');
    expect(refBody.items[0].caracasDate).toBe('2025-08-15');

    const amtRes = await fetch(`${baseUrl}/activity/items?q=18.00`, {
      headers: { Authorization: 'Bearer tok-cli-a' },
    });
    const amtBody = (await amtRes.json()) as { total: number; items: Array<{ id: string }> };
    expect(amtBody.total).toBe(1);
    expect(amtBody.items[0].id).toBe('PAY_OLD_2025');

    // 3. Page 2 of December 2026 (20 per page -> 5 remaining items)
    const p2Res = await fetch(`${baseUrl}/activity/items?month=2026-12&page=2&pageSize=20`, {
      headers: { Authorization: 'Bearer tok-cli-a' },
    });
    const p2Body = (await p2Res.json()) as { page: number; totalPages: number; items: Array<{ id: string }> };
    expect(p2Body.page).toBe(2);
    expect(p2Body.totalPages).toBe(2);
    expect(p2Body.items.length).toBe(5);

    // 4. Client isolation: Client B sees 0 items and 0 pending items
    const bRes = await fetch(`${baseUrl}/activity/items?q=REF-2025-OLD`, {
      headers: { Authorization: 'Bearer tok-cli-b' },
    });
    const bBody = (await bRes.json()) as { total: number; items: unknown[] };
    expect(bBody.total).toBe(0);
    expect(bBody.items.length).toBe(0);
  });
});
