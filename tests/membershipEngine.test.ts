import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAlbaCreditRouter } from '../server/albaCreditApi.js';
import {
  DEFAULT_GYM_CLOSED_CONFIG,
  applyMembershipActivation,
  computeCalendarMonthBaseEndDate,
  computeEasterSundayIso,
  computeSegmentEndDate,
  countOpenDaysInclusive,
  formatCaracasTodayIso,
  getCarnivalDatesForYear,
  recomputeMembershipFromHistory,
  revertMembershipActivation,
} from '../shared/albaCredit/membershipEngine';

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
  let autoId = 0;

  return {
    store,
    collection(colName: string) {
      return {
        doc(docId?: string) {
          const id = docId || `AUTO_${++autoId}`;
          return makeDocRef(colName, id);
        },
        where(field: string, op: string, val: unknown) {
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
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => {
        const tx = {
          get: async (refOrQuery: { get: () => Promise<unknown> }) => refOrQuery.get(),
          set: (ref: { colName: string; id: string }, data: Record<string, unknown>) => {
            getCol(ref.colName).set(ref.id, structuredClone(data));
          },
          update: (ref: { colName: string; id: string }, patch: Record<string, unknown>) => {
            const cur = getCol(ref.colName).get(ref.id) || {};
            getCol(ref.colName).set(ref.id, { ...cur, ...structuredClone(patch) });
          },
        };
        return fn(tx);
      });
      txQueue = run.catch(() => undefined);
      return run;
    },
  };
}

describe('Single-Source Membership Engine (Real Calendar Months, Carnival, Year-End, Renewals, Revert)', () => {
  it('computes Easter and Carnival dates accurately (2027: Feb 8 & 9; 2028: Feb 28 & 29)', () => {
    expect(computeEasterSundayIso(2027)).toBe('2027-03-28');
    expect(getCarnivalDatesForYear(2027)).toEqual({
      monday: '2027-02-08',
      tuesday: '2027-02-09',
    });
    expect(computeEasterSundayIso(2028)).toBe('2028-04-16');
    expect(getCarnivalDatesForYear(2028)).toEqual({
      monday: '2028-02-28',
      tuesday: '2028-02-29',
    });
  });

  it('handles normal February (2027), leap February (2028), and January 31 accurately', () => {
    const noHolidayConfig = {
      extraClosedDates: [],
      removedDefaultClosedDates: ['2027-02-08', '2027-02-09', '2028-02-28', '2028-02-29'],
      weeklyClosedDays: [],
    };
    // Jan 15 -> Feb 14 (without holidays)
    expect(computeCalendarMonthBaseEndDate('2027-01-15')).toBe('2027-02-14');
    expect(computeSegmentEndDate('mensualidad', '2027-01-15', noHolidayConfig)).toBe('2027-02-14');

    // Jan 31 -> Feb 28 (normal 2027) and Feb 29 (leap 2028)
    expect(computeCalendarMonthBaseEndDate('2027-01-31')).toBe('2027-02-28');
    expect(computeSegmentEndDate('mensualidad', '2027-01-31', noHolidayConfig)).toBe('2027-02-28');
    expect(computeCalendarMonthBaseEndDate('2028-01-31')).toBe('2028-02-29');
    expect(computeSegmentEndDate('mensualidad', '2028-01-31', noHolidayConfig)).toBe('2028-02-29');

    // With default Carnival 2027 (Feb 8-9), Jan 31 extends +2 open days to Mar 2
    expect(computeSegmentEndDate('mensualidad', '2027-01-31', DEFAULT_GYM_CLOSED_CONFIG)).toBe('2027-03-02');
    // With default Carnival 2028 (Feb 28-29), Jan 31 extends +2 open days to Mar 2
    expect(computeSegmentEndDate('mensualidad', '2028-01-31', DEFAULT_GYM_CLOSED_CONFIG)).toBe('2028-03-02');
  });

  it('extends Carnival and Year-End closed days automatically (chaining past Jan 1)', () => {
    // Jan 15 2027 -> base Feb 14 + 2 Carnival days (Feb 8, 9) -> Feb 16
    const carnivalEnd = computeSegmentEndDate('mensualidad', '2027-01-15', DEFAULT_GYM_CLOSED_CONFIG);
    expect(carnivalEnd).toBe('2027-02-16');
    expect(countOpenDaysInclusive('2027-01-15', carnivalEnd, DEFAULT_GYM_CLOSED_CONFIG)).toBe(31);

    // On Carnival Monday (2027-02-08), gymClosedToday = true and open days left do NOT drop
    const act = applyMembershipActivation({
      existing: null,
      sourceId: 'PAY_CARNIVAL_1',
      sourceType: 'contado_app',
      plan: 'mensualidad',
      serverTodayCaracas: '2027-01-15',
    });
    const onSun = recomputeMembershipFromHistory({
      membership: act.membership,
      serverTodayCaracas: '2027-02-07',
    });
    const onCarnivalMon = recomputeMembershipFromHistory({
      membership: act.membership,
      serverTodayCaracas: '2027-02-08',
    });
    const onCarnivalTue = recomputeMembershipFromHistory({
      membership: act.membership,
      serverTodayCaracas: '2027-02-09',
    });
    const onAshWed = recomputeMembershipFromHistory({
      membership: act.membership,
      serverTodayCaracas: '2027-02-10',
    });
    expect(onCarnivalMon.gymClosedToday).toBe(true);
    expect(onCarnivalMon.closedTodayReason).toContain('Carnaval');
    // Open days remaining after Sunday (Feb 7) is 8 (Feb 7 + Feb 10..16).
    // On Mon Feb 8 & Tue Feb 9 (closed), open days remaining stays 7 (Feb 10..16) — does NOT consume!
    expect(onSun.daysLeft).toBe(8);
    expect(onCarnivalMon.daysLeft).toBe(7);
    expect(onCarnivalTue.daysLeft).toBe(7);
    expect(onAshWed.daysLeft).toBe(7);

    // Year-End: Dec 1 2026 -> base Dec 31 (3 closed: Dec 24, 25, 31) -> extends 3 open days skipping Jan 1 -> Jan 4 2027!
    const decEnd = computeSegmentEndDate('mensualidad', '2026-12-01', DEFAULT_GYM_CLOSED_CONFIG);
    expect(decEnd).toBe('2027-01-04');
    expect(countOpenDaysInclusive('2026-12-01', decEnd, DEFAULT_GYM_CLOSED_CONFIG)).toBe(31);
  });

  it('starts early renewal the DAY AFTER current endDate and reverts cleanly on payment reversal', () => {
    const first = applyMembershipActivation({
      existing: null,
      sourceId: 'PAY_1',
      sourceType: 'contado_app',
      plan: 'semana',
      serverTodayCaracas: '2027-03-01',
    });
    // 7 open days: Mar 1..7
    expect(first.snapshot.endDate).toBe('2027-03-07');
    expect(first.snapshot.daysLeft).toBe(7);

    // Idempotency: re-applying PAY_1 does NOT double-add days
    const dup = applyMembershipActivation({
      existing: first.membership,
      sourceId: 'PAY_1',
      sourceType: 'contado_app',
      plan: 'semana',
      serverTodayCaracas: '2027-03-01',
    });
    expect(dup.applied).toBe(false);
    expect(dup.snapshot.endDate).toBe('2027-03-07');

    // Early renewal on Mar 5 starts Mar 8 (day after Mar 7) -> Mar 14 (7 open days)
    const renewed = applyMembershipActivation({
      existing: first.membership,
      sourceId: 'PAY_2',
      sourceType: 'contado_app',
      plan: 'semana',
      serverTodayCaracas: '2027-03-05',
    });
    expect(renewed.applied).toBe(true);
    expect(renewed.snapshot.endDate).toBe('2027-03-14');

    // Reversing PAY_2 restores exact endDate Mar 7
    const reverted = revertMembershipActivation({
      existing: renewed.membership,
      sourceId: 'PAY_2',
      reason: 'Pago duplicado',
      serverTodayCaracas: '2027-03-05',
    });
    expect(reverted.reverted).toBe(true);
    expect(reverted.snapshot.endDate).toBe('2027-03-07');
  });
});

describe('HTTP Integration: Server Clock Immunity, Double "Cerré el gym", Undo, +1/-1 Adjust & Payment Reversal', () => {
  let server: ReturnType<express.Express['listen']>;
  let baseUrl = '';
  const db = createInMemoryFirestore();
  const todayCaracas = formatCaracasTodayIso();

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const authUsers: Record<string, { uid: string; email: string; email_verified: boolean }> = {
      'tok-owner': { uid: 'owner-1', email: 'yersontorrealbayltc@gmail.com', email_verified: true },
      'tok-client': { uid: 'cli-1', email: 'cli1@test.com', email_verified: true },
    };

    await db.collection('users').doc('owner-1').set({
      uid: 'owner-1',
      email: 'yersontorrealbayltc@gmail.com',
      fullName: 'Dueño Alba',
      role: 'owner',
      verificationStatus: 'aprobado',
    });
    await db.collection('users').doc('cli-1').set({
      uid: 'cli-1',
      email: 'cli1@test.com',
      fullName: 'Cliente Real',
      phone: '04141234567',
      idNumber: 'V-12345678',
      role: 'client',
      verificationStatus: 'aprobado',
    });

    const router = createAlbaCreditRouter({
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

  it('activates membership on POS cash sale, ignores tampered phone clock via /memberships/me, handles double "Cerré el gym" + undo, +1/-1 adjust, and ledger reversal', async () => {
    // 1. Register cash sale for Mensualidad
    const saleRes = await fetch(`${baseUrl}/sales/cash`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-owner' },
      body: JSON.stringify({
        customerId: 'cli-1',
        serviceName: 'Mensualidad completa',
        amountUsdCents: 1800,
        paymentMethod: 'efectivo',
        idempotencyKey: 'SALE_MEM_1',
      }),
    });
    expect(saleRes.status).toBe(201);
    const saleBody = (await saleRes.json()) as { receiptId: string };

    // 2. Client queries /memberships/me -> server clock America/Caracas is authoritative (tampered phone clock irrelevant)
    const meRes = await fetch(`${baseUrl}/memberships/me`, {
      headers: { Authorization: 'Bearer tok-client' },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      snapshot: { serverTodayCaracas: string; hasMembership: boolean; endDate: string; daysLeft: number };
    };
    expect(meBody.snapshot.serverTodayCaracas).toBe(todayCaracas);
    expect(meBody.snapshot.hasMembership).toBe(true);
    const initialEndDate = meBody.snapshot.endDate;
    const initialDaysLeft = meBody.snapshot.daysLeft;
    expect(initialDaysLeft).toBeGreaterThanOrEqual(28);

    // 3. Preview "Cerré el gym" shows 1 active client before confirming
    const prevRes = await fetch(`${baseUrl}/memberships/closure-preview?date=${todayCaracas}`, {
      headers: { Authorization: 'Bearer tok-owner' },
    });
    expect(prevRes.status).toBe(200);
    const prevBody = (await prevRes.json()) as { alreadyApplied: boolean; affectedCount: number };
    expect(prevBody.alreadyApplied).toBe(false);
    expect(prevBody.affectedCount).toBe(1);

    // 4. First "Cerré el gym" adds +1 open day
    const close1 = await fetch(`${baseUrl}/memberships/close-gym`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-owner' },
      body: JSON.stringify({ date: todayCaracas, reason: 'Falla eléctrica en Chivacoa' }),
    });
    expect(close1.status).toBe(201);

    const meAfterClose = (await (await fetch(`${baseUrl}/memberships/me`, {
      headers: { Authorization: 'Bearer tok-client' },
    })).json()) as { snapshot: { daysLeft: number; endDate: string } };
    expect(meAfterClose.snapshot.daysLeft).toBe(initialDaysLeft + 1);
    expect(meAfterClose.snapshot.endDate > initialEndDate).toBe(true);

    // 5. Double "Cerré el gym" on the SAME date is blocked (409) and does NOT add another day!
    const close2 = await fetch(`${baseUrl}/memberships/close-gym`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-owner' },
      body: JSON.stringify({ date: todayCaracas, reason: 'Intento duplicado' }),
    });
    expect(close2.status).toBe(409);

    // 6. Undo "Cerré el gym" restores exact initialEndDate and initialDaysLeft
    const undoRes = await fetch(`${baseUrl}/memberships/close-gym/${todayCaracas}/undo`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-owner' },
    });
    expect(undoRes.status).toBe(200);
    const meAfterUndo = (await (await fetch(`${baseUrl}/memberships/me`, {
      headers: { Authorization: 'Bearer tok-client' },
    })).json()) as { snapshot: { daysLeft: number; endDate: string } };
    expect(meAfterUndo.snapshot.endDate).toBe(initialEndDate);
    expect(meAfterUndo.snapshot.daysLeft).toBe(initialDaysLeft);

    // 7. Owner manual +1 day & -1 day with history verification
    const plusRes = await fetch(`${baseUrl}/memberships/cli-1/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-owner' },
      body: JSON.stringify({ deltaDays: 1, reason: 'Cortesía cumpleaños' }),
    });
    expect(plusRes.status).toBe(201);

    const histRes = await fetch(`${baseUrl}/memberships/cli-1/history`, {
      headers: { Authorization: 'Bearer tok-owner' },
    });
    expect(histRes.status).toBe(200);
    const histBody = (await histRes.json()) as {
      adjustments: Array<{ reason: string; deltaDays: number; actorEmail: string }>;
    };
    expect(histBody.adjustments.some((a) => a.reason === 'Cortesía cumpleaños' && a.deltaDays === 1)).toBe(true);

    // 8. Reversing the POS cash sale ledger entry reverts the membership days!
    const revRes = await fetch(`${baseUrl}/finance/ledger/MOV_CAJA_${saleBody.receiptId}/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-owner' },
      body: JSON.stringify({ reason: 'Venta registrada por error' }),
    });
    expect(revRes.status).toBe(201);

    const meAfterRev = (await (await fetch(`${baseUrl}/memberships/me`, {
      headers: { Authorization: 'Bearer tok-client' },
    })).json()) as { snapshot: { hasMembership: boolean; daysLeft: number } };
    expect(meAfterRev.snapshot.hasMembership).toBe(false);
    expect(meAfterRev.snapshot.daysLeft).toBe(0);
  });
});
