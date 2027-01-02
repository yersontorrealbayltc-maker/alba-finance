import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server.js';
import { createAlbaCreditRouter } from '../server/albaCreditApi.js';
import { requiresCheckRevoked } from '../server/middleware/authAndAppCheck.js';
import {
  exportDatabaseSnapshot,
  restoreSnapshotAndVerify,
} from '../server/routes/backupRoutes.js';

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

describe('Hardening: Security Headers, App Check (monitor & enforce), checkRevoked y Backup/Restore', () => {
  let appServer: ReturnType<express.Express['listen']>;
  let appUrl = '';

  beforeAll(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      appServer = app.listen(0, () => {
        const addr = appServer.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        appUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
  });

  it('envía cabeceras HSTS, CSP, anti-iframe, COOP, nosniff y Permissions-Policy en respuestas', async () => {
    const res = await fetch(`${appUrl}/api/health`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.appCheckMode).toBe('monitor');

    expect(res.headers.get('strict-transport-security')).toContain('max-age=31536000');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
    expect(res.headers.get('permissions-policy')).toContain('camera=(self)');
    const csp = res.headers.get('content-security-policy') || '';
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain('accounts.google.com');
    expect(csp).toContain('firebaseappcheck.googleapis.com');
  });

  it('exige checkRevoked=true en rutas de dinero y admin, y rechaza tokens revocados con 401 TOKEN_REVOKED', async () => {
    expect(requiresCheckRevoked('/payments/report-cash', 'POST')).toBe(true);
    expect(requiresCheckRevoked('/admin/security-status', 'GET')).toBe(true);
    expect(requiresCheckRevoked('/offers', 'POST')).toBe(true);
    expect(requiresCheckRevoked('/backups/run', 'POST')).toBe(true);
    expect(requiresCheckRevoked('/bcv/latest', 'GET')).toBe(false);

    const db = createMemDb();
    const calls: Array<{ token: string; checkRevoked: unknown }> = [];
    const app = express();
    app.use(
      '/api/alba-credit',
      createAlbaCreditRouter({
        appCheckMode: 'monitor',
        getAdminServices: () => ({
          adminDb: db,
          adminAuth: {
            async verifyIdToken(token: string, checkRevoked?: boolean) {
              calls.push({ token, checkRevoked });
              if (token === 'revoked-tok') {
                const err = new Error('ID token has been revoked') as Error & { code: string };
                err.code = 'auth/id-token-revoked';
                throw err;
              }
              return { uid: 'owner-1', email: 'yersontorrealbayltc@gmail.com', email_verified: true };
            },
          },
          adminAppCheck: {
            async verifyToken(tok: string) {
              if (tok === 'valid-ac') return { appId: 'app-1' };
              throw new Error('Invalid App Check');
            },
          },
        }),
      })
    );

    const srv = await new Promise<ReturnType<express.Express['listen']>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const port = (srv.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api/alba-credit`;

    try {
      // 1. Revoked token on admin route -> 401 TOKEN_REVOKED with checkRevoked=true
      const revRes = await fetch(`${base}/admin/security-status`, {
        headers: { Authorization: 'Bearer revoked-tok' },
      });
      expect(revRes.status).toBe(401);
      const revJson = await revRes.json();
      expect(revJson.code).toBe('TOKEN_REVOKED');
      expect(calls[0].checkRevoked).toBe(true);

      // 2. Monitor mode allows missing App Check token and records telemetry, and accepts valid token
      const okMonitor = await fetch(`${base}/admin/security-status`, {
        headers: {
          Authorization: 'Bearer good-tok',
          'X-Firebase-AppCheck': 'valid-ac',
        },
      });
      expect(okMonitor.status).toBe(200);
      const secJson = await okMonitor.json();
      expect(secJson.appCheck.mode).toBe('monitor');
      expect(secJson.appCheck.missing).toBe(1);
      expect(secJson.appCheck.verified).toBe(1);
      expect(secJson.checkRevokedOnMoneyAndAdmin).toBe(true);
      expect(secJson.selfieAccessPolicy).toBe('owner_and_titular_only');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('App Check en modo enforce bloquea solicitudes sin token o con token inválido', async () => {
    const db = createMemDb();
    const app = express();
    app.use(
      '/api/alba-credit',
      createAlbaCreditRouter({
        appCheckMode: 'enforce',
        getAdminServices: () => ({
          adminDb: db,
          adminAuth: {
            async verifyIdToken() {
              return { uid: 'owner-1', email: 'yersontorrealbayltc@gmail.com', email_verified: true };
            },
          },
          adminAppCheck: {
            async verifyToken(tok: string) {
              if (tok === 'valid-ac') return { appId: 'app-1' };
              throw new Error('Bad token');
            },
          },
        }),
      })
    );

    const srv = await new Promise<ReturnType<express.Express['listen']>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const port = (srv.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api/alba-credit`;

    try {
      const missing = await fetch(`${base}/admin/security-status`, {
        headers: { Authorization: 'Bearer tok' },
      });
      expect(missing.status).toBe(401);

      const bad = await fetch(`${base}/admin/security-status`, {
        headers: { Authorization: 'Bearer tok', 'X-Firebase-AppCheck': 'bad-ac' },
      });
      expect(bad.status).toBe(401);

      const good = await fetch(`${base}/admin/security-status`, {
        headers: { Authorization: 'Bearer tok', 'X-Firebase-AppCheck': 'valid-ac' },
      });
      expect(good.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('exporta respaldo de alba-finance-db y verifica restauración íntegra (SHA-256) en base aparte', async () => {
    const prodDb = createMemDb();
    const separateRestoreDb = createMemDb();

    await prodDb.collection('users').doc('cli-1').set({ uid: 'cli-1', fullName: 'Ana Pérez', role: 'client' });
    await prodDb.collection('credit_profiles').doc('cli-1').set({ customerId: 'cli-1', tierId: 'plata', points: 45 });
    await prodDb.collection('alba_finance_ledger').doc('MOV_1').set({ id: 'MOV_1', amountUsdCents: 1800, status: 'pagado' });
    await prodDb.collection('special_offers').doc('OFR_1').set({ id: 'OFR_1', name: 'Promo Enero', specialPriceUsdCents: 1200 });

    const snapshot = await exportDatabaseSnapshot(prodDb, { nowMs: Date.parse('2027-01-15T14:00:00Z') });
    expect(snapshot.totalDocs).toBe(4);
    expect(snapshot.collectionCounts.users).toBe(1);
    expect(snapshot.collectionCounts.alba_finance_ledger).toBe(1);
    expect(snapshot.sha256).toHaveLength(64);

    const restoreReport = await restoreSnapshotAndVerify(snapshot, separateRestoreDb);
    expect(restoreReport.ok).toBe(true);
    expect(restoreReport.countsMatch).toBe(true);
    expect(restoreReport.hashMatches).toBe(true);
    expect(restoreReport.restoredDocs).toBe(4);
    expect(restoreReport.verifiedDocs).toBe(4);

    // Verify separate DB actually holds the restored data
    const restoredUser = await separateRestoreDb.collection('users').doc('cli-1').get();
    expect(restoredUser.data()?.fullName).toBe('Ana Pérez');
  });
});
