import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAlbaCreditRouter } from '../server/albaCreditApi.js';
import {
  TIER_POINTS_THRESHOLDS,
  computeActivatedMembership,
  computeUnifiedPlanQuote,
  evaluateMembershipDisplay,
  evaluatePaymentDateFlag,
  getTierSurchargeBps,
} from '../shared/albaCredit/plansEngine';
import { SIMULATION_DEFAULT_RULE_VERSION, type CreditTierId } from '../shared/albaCredit/types';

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

describe('Unified Plans Engine (Single Source of Truth, no inflation formula)', () => {
  it('enforces unified tier point thresholds: 0, 30, 100, 220', () => {
    expect(TIER_POINTS_THRESHOLDS).toEqual({
      bronce: 0,
      plata: 30,
      oro: 100,
      platino: 220,
    });
    expect(SIMULATION_DEFAULT_RULE_VERSION.tiers.bronce.minPointsRequired).toBe(0);
    expect(SIMULATION_DEFAULT_RULE_VERSION.tiers.plata.minPointsRequired).toBe(30);
    expect(SIMULATION_DEFAULT_RULE_VERSION.tiers.oro.minPointsRequired).toBe(100);
    expect(SIMULATION_DEFAULT_RULE_VERSION.tiers.platino.minPointsRequired).toBe(220);
  });

  it('computes exact surcharge per tier: 2 cuotas = 10/8/6/5%, 1 cuota = exact half (5/4/3/2.5%)', () => {
    const cases: Array<{ tier: CreditTierId; twoBps: number; oneBps: number; dpCents: number; finCents: number }> = [
      { tier: 'bronce', twoBps: 1000, oneBps: 500, dpCents: 1080, finCents: 720 },
      { tier: 'plata', twoBps: 800, oneBps: 400, dpCents: 900, finCents: 900 },
      { tier: 'oro', twoBps: 600, oneBps: 300, dpCents: 720, finCents: 1080 },
      { tier: 'platino', twoBps: 500, oneBps: 250, dpCents: 540, finCents: 1260 },
    ];

    for (const c of cases) {
      expect(getTierSurchargeBps(c.tier, 2, SIMULATION_DEFAULT_RULE_VERSION)).toBe(c.twoBps);
      expect(getTierSurchargeBps(c.tier, 1, SIMULATION_DEFAULT_RULE_VERSION)).toBe(c.oneBps);

      const q2 = computeUnifiedPlanQuote({
        serviceModality: 'mensualidad',
        tierId: c.tier,
        installmentCount: 2,
        startDateIso: '2027-01-02',
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      });
      expect(q2.downPaymentCents).toBe(c.dpCents);
      expect(q2.financedPrincipalCents).toBe(c.finCents);
      expect(q2.surchargeBps).toBe(c.twoBps);
      expect(q2.surchargeCents).toBe(Math.round((c.finCents * c.twoBps) / 10000));
      expect(q2.totalPayableCents - q2.cashPriceCents).toBe(q2.surchargeCents);
      expect(q2.installments.map((i) => i.dueDate)).toEqual(['2027-01-16', '2027-01-30']);

      const q1 = computeUnifiedPlanQuote({
        serviceModality: 'mensualidad',
        tierId: c.tier,
        installmentCount: 1,
        startDateIso: '2027-01-02',
        ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
      });
      expect(q1.surchargeBps).toBe(c.oneBps);
      expect(q1.surchargeCents).toBe(Math.round((c.finCents * c.oneBps) / 10000));
      expect(q1.installments.map((i) => i.dueDate)).toEqual(['2027-01-16']);
    }
  });

  it('handles month-end dates accurately (Jan 31, Feb 28, leap year Feb 29, Apr 30)', () => {
    const jan31 = computeUnifiedPlanQuote({
      serviceModality: 'mensualidad',
      tierId: 'plata',
      installmentCount: 2,
      startDateIso: '2027-01-31',
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
    });
    expect(jan31.installments.map((i) => i.dueDate)).toEqual(['2027-02-14', '2027-02-28']);

    const feb28 = computeUnifiedPlanQuote({
      serviceModality: 'mensualidad',
      tierId: 'oro',
      installmentCount: 2,
      startDateIso: '2027-02-28',
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
    });
    expect(feb28.installments.map((i) => i.dueDate)).toEqual(['2027-03-14', '2027-03-28']);

    const leapFeb29 = computeUnifiedPlanQuote({
      serviceModality: 'semana',
      tierId: 'bronce',
      installmentCount: 1,
      startDateIso: '2028-02-29',
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
    });
    expect(leapFeb29.installments.map((i) => i.dueDate)).toEqual(['2028-03-07']);

    const apr30 = computeUnifiedPlanQuote({
      serviceModality: 'mensualidad',
      tierId: 'platino',
      installmentCount: 1,
      startDateIso: '2027-04-30',
      ruleVersion: SIMULATION_DEFAULT_RULE_VERSION,
    });
    expect(apr30.installments.map((i) => i.dueDate)).toEqual(['2027-05-14']);
  });

  it('stacks early renewals from existing endDate (0 days lost) and computes color thresholds', () => {
    const first = computeActivatedMembership({ plan: 'mensualidad', todayCaracasIso: '2027-01-01', existing: null });
    expect(first.startDate).toBe('2027-01-01');
    expect(first.endDate).toBe('2027-01-31');
    expect(first.totalDays).toBe(30);

    // 5 days before expiry (2027-01-26): green/amber/red check & canRenew = true
    const display5d = evaluateMembershipDisplay(first, '2027-01-26');
    expect(display5d.daysLeft).toBe(5);
    expect(display5d.color).toBe('amber');
    expect(display5d.canRenew).toBe(true);

    // Early renewal on 2027-01-26 adds 30 days from 2027-01-31 -> 2027-03-02
    const renewed = computeActivatedMembership({ plan: 'mensualidad', todayCaracasIso: '2027-01-26', existing: first });
    expect(renewed.endDate).toBe('2027-03-02');
    const displayAfterRenew = evaluateMembershipDisplay(renewed, '2027-01-26');
    expect(displayAfterRenew.daysLeft).toBe(35);
    expect(displayAfterRenew.color).toBe('green');
    expect(displayAfterRenew.canRenew).toBe(false);

    // 2 days left -> red; expired -> gray
    expect(evaluateMembershipDisplay(first, '2027-01-29').color).toBe('red');
    expect(evaluateMembershipDisplay(first, '2027-02-02').color).toBe('gray');
  });

  it('flags future payment dates and payment dates older than 3 days for owner review', () => {
    expect(evaluatePaymentDateFlag('2027-01-02', '2027-01-02').requiresManualReview).toBe(false);
    expect(evaluatePaymentDateFlag('2026-12-30', '2027-01-02').requiresManualReview).toBe(false);
    expect(evaluatePaymentDateFlag('2027-01-03', '2027-01-02').requiresManualReview).toBe(true);
    expect(evaluatePaymentDateFlag('2026-12-29', '2027-01-02').requiresManualReview).toBe(true);
  });
});

describe('HTTP Integration: Session Check-in, Fixed Plans, and 1,000 Paginated Clients', () => {
  let server: ReturnType<express.Express['listen']>;
  let baseUrl = '';
  const db = createInMemoryFirestore();

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const authUsers: Record<string, { uid: string; email: string; email_verified: boolean }> = {
      'token-owner': { uid: 'owner-1', email: 'yersontorrealbayltc@gmail.com', email_verified: true },
      'token-staff': { uid: 'staff-1', email: 'caja@albafitness.com', email_verified: true },
      'token-client': { uid: 'cli-session', email: 'sesion@test.com', email_verified: true },
    };

    await db.collection('users').doc('owner-1').set({
      uid: 'owner-1',
      email: 'yersontorrealbayltc@gmail.com',
      fullName: 'Dueño Alba',
      role: 'owner',
      verificationStatus: 'aprobado',
    });
    await db.collection('users').doc('staff-1').set({
      uid: 'staff-1',
      email: 'caja@albafitness.com',
      fullName: 'Cajero Alba',
      role: 'staff',
      verificationStatus: 'aprobado',
    });

    // Seed 1 client with a 1-use session membership
    await db.collection('users').doc('cli-session').set({
      uid: 'cli-session',
      email: 'sesion@test.com',
      fullName: 'Cliente Sesión Única',
      phone: '04141112233',
      idNumber: 'V-10000001',
      role: 'client',
      verificationStatus: 'aprobado',
    });
    await db.collection('credit_profiles').doc('cli-session').set({
      customerId: 'cli-session',
      customerName: 'Cliente Sesión Única',
      tierId: 'bronce',
      points: 0,
      usedCreditCents: 0,
      status: 'activo',
      gymAccessStatus: 'al_dia',
      membership: {
        plan: 'sesion',
        startDate: '2027-01-02',
        endDate: '2027-01-02',
        totalDays: 1,
        usesRemaining: 1,
        status: 'activa',
        updatedAt: '2027-01-02T12:00:00.000Z',
      },
    });

    // Seed 1,000 clients with varied membership & debt states (using Caracas UTC-4 date)
    // 400 active (>3d left), 150 expiring in 0-3d, 250 expired, 200 with debt
    const caracasNow = new Date(Date.now() - 4 * 3600 * 1000);
    const fmt = (offsetDays: number) => {
      const d = new Date(
        Date.UTC(caracasNow.getUTCFullYear(), caracasNow.getUTCMonth(), caracasNow.getUTCDate() + offsetDays, 12, 0, 0)
      );
      return d.toISOString().slice(0, 10);
    };

    for (let i = 1; i <= 1000; i++) {
      const uid = `bulk_${String(i).padStart(4, '0')}`;
      await db.collection('users').doc(uid).set({
        uid,
        email: `${uid}@alba.test`,
        fullName: `Atleta Bulk ${i}`,
        phone: `0414${String(1000000 + i)}`,
        idNumber: `V-${20000000 + i}`,
        role: 'client',
        verificationStatus: 'aprobado',
      });

      let membership: Record<string, unknown> | null = null;
      let usedCreditCents = 0;

      if (i <= 400) {
        // Active (>3 days left)
        membership = {
          plan: 'mensualidad',
          startDate: fmt(-10),
          endDate: fmt(20),
          totalDays: 30,
          usesRemaining: 0,
          status: 'activa',
          updatedAt: caracasNow.toISOString(),
        };
      } else if (i <= 550) {
        // Expiring in 1..3 open days (semana starting 5..6 days ago, skipping Jan 1)
        membership = {
          plan: 'semana',
          startDate: fmt(-6),
          endDate: fmt(1),
          totalDays: 7,
          usesRemaining: 0,
          status: 'activa',
          updatedAt: caracasNow.toISOString(),
        };
      } else if (i <= 800) {
        // Expired
        membership = {
          plan: 'semana',
          startDate: fmt(-15),
          endDate: fmt(-5),
          totalDays: 7,
          usesRemaining: 0,
          status: 'vencida',
          updatedAt: caracasNow.toISOString(),
        };
      } else {
        // Active with credit debt (200 clients)
        membership = {
          plan: 'mensualidad',
          startDate: fmt(-5),
          endDate: fmt(25),
          totalDays: 30,
          usesRemaining: 0,
          status: 'activa',
          updatedAt: caracasNow.toISOString(),
        };
        usedCreditCents = 720;
        await db.collection('credit_installments').doc(`inst_${uid}`).set({
          id: `inst_${uid}`,
          customerId: uid,
          contractId: `cr_${uid}`,
          installmentNumber: 1,
          dueDate: fmt(-2),
          amountUsdCents: 720,
          remainingUsdCents: 720,
          status: 'vencida',
        });
      }

      await db.collection('credit_profiles').doc(uid).set({
        customerId: uid,
        customerName: `Atleta Bulk ${i}`,
        tierId: i % 4 === 0 ? 'platino' : i % 3 === 0 ? 'oro' : i % 2 === 0 ? 'plata' : 'bronce',
        points: i % 250,
        usedCreditCents,
        status: 'activo',
        gymAccessStatus: 'al_dia',
        membership,
      });
    }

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
      server = app.listen(0, () => {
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

  it('rejects 3 cuotas and sesion credit requests on POST /credit-requests', async () => {
    const res3 = await fetch(`${baseUrl}/credit-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-client' },
      body: JSON.stringify({
        serviceModality: 'mensualidad',
        servicePeriodKey: '2027-01',
        installmentCount: 3,
      }),
    });
    expect(res3.status).toBe(400);

    const resSes = await fetch(`${baseUrl}/credit-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-client' },
      body: JSON.stringify({
        serviceModality: 'sesion',
        servicePeriodKey: '2027-01-02',
        installmentCount: 1,
      }),
    });
    expect(resSes.status).toBe(400);
  });

  it('deducts 1 use on session check-in and marks session usada', async () => {
    const res = await fetch(`${baseUrl}/compliance/check-in/cli-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-staff' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      allowed: boolean;
      sessionDeducted: boolean;
      usesRemaining: number;
      membership: { status: string };
    };
    expect(body.allowed).toBe(true);
    expect(body.sessionDeducted).toBe(true);
    expect(body.usesRemaining).toBe(0);
    expect(body.membership.status).toBe('usada');
  });

  it('summarizes and paginates 1,000+ clients cleanly at 20 per page sorted by urgency', async () => {
    const sumRes = await fetch(`${baseUrl}/memberships/admin-summary`, {
      headers: { Authorization: 'Bearer token-owner' },
    });
    expect(sumRes.status).toBe(200);
    const summary = (await sumRes.json()) as {
      totalClients: number;
      active: number;
      expiringIn3Days: number;
      expired: number;
      withDebt: number;
    };
    // 1000 bulk + 1 cli-session = 1001 total clients
    expect(summary.totalClients).toBe(1001);
    // 400 active(>3d) + 150 expiring(0..3d) + 200 active-with-debt = 750 active
    expect(summary.active).toBe(750);
    expect(summary.expiringIn3Days).toBe(150);
    // 250 bulk expired + 1 cli-session (just deducted above) = 251 expired
    expect(summary.expired).toBe(251);
    expect(summary.withDebt).toBe(200);

    // Page 1 of all clients (20 per page -> 51 pages)
    const p1Res = await fetch(`${baseUrl}/memberships/admin-list?filter=all&page=1&pageSize=20`, {
      headers: { Authorization: 'Bearer token-owner' },
    });
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as {
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      items: Array<{ uid: string; debtUsdCents: number; daysLeft: number | null }>;
    };
    expect(p1.page).toBe(1);
    expect(p1.pageSize).toBe(20);
    expect(p1.total).toBe(1001);
    expect(p1.totalPages).toBe(51);
    expect(p1.items.length).toBe(20);

    // Filter with_debt -> 200 items -> 10 pages of 20
    const debtRes = await fetch(`${baseUrl}/memberships/admin-list?filter=with_debt&page=10&pageSize=20`, {
      headers: { Authorization: 'Bearer token-owner' },
    });
    expect(debtRes.status).toBe(200);
    const debtPage10 = (await debtRes.json()) as {
      total: number;
      totalPages: number;
      items: Array<{ debtUsdCents: number }>;
    };
    expect(debtPage10.total).toBe(200);
    expect(debtPage10.totalPages).toBe(10);
    expect(debtPage10.items.length).toBe(20);
    expect(debtPage10.items.every((i) => i.debtUsdCents > 0)).toBe(true);

    // Search query narrows to exact client
    const searchRes = await fetch(`${baseUrl}/memberships/admin-list?filter=all&q=Atleta%20Bulk%20999&page=1&pageSize=20`, {
      headers: { Authorization: 'Bearer token-owner' },
    });
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { total: number; items: Array<{ uid: string }> };
    expect(searchBody.total).toBe(1);
    expect(searchBody.items[0].uid).toBe('bulk_0999');
  });
});
