import crypto from 'node:crypto';
import { formatCaracasTodayIso } from '../../shared/albaCredit/membershipEngineCore.js';

export const BACKUP_COLLECTIONS = [
  'users',
  'roles',
  'fiado_accounts',
  'fiado_transactions',
  'fiado_payments',
  'credit_profiles',
  'credit_contracts',
  'credit_installments',
  'credit_requests',
  'payment_reports',
  'bank_accounts',
  'bcv_rates',
  'alba_finance_ledger',
  'finance_summaries',
  'gym_closed_calendar',
  'special_offers',
  'offer_usages',
  'payment_agreements',
  'bonus_monthly_budgets',
  'bonus_events',
  'gym_credit_config',
  'credit_rule_versions',
  'service_catalog',
];

/**
 * Exports all operational collections from sourceDb into a deterministic
 * snapshot object with SHA-256 integrity hash.
 */
export async function exportDatabaseSnapshot(sourceDb, { collections = BACKUP_COLLECTIONS, nowMs = Date.now() } = {}) {
  const caracasDate = formatCaracasTodayIso(nowMs);
  const createdAt = new Date(nowMs).toISOString();
  const data = {};
  const collectionCounts = {};
  let totalDocs = 0;

  for (const colName of collections) {
    const snap = await sourceDb.collection(colName).get();
    const docs = snap.docs
      .map((d) => ({ id: d.id, data: d.data() }))
      .sort((a, b) => a.id.localeCompare(b.id));
    data[colName] = docs;
    collectionCounts[colName] = docs.length;
    totalDocs += docs.length;
  }

  const serialized = JSON.stringify({ caracasDate, collectionCounts, data });
  const sha256 = crypto.createHash('sha256').update(serialized).digest('hex');

  return {
    backupId: `BKP_${caracasDate.replace(/-/g, '')}_${sha256.slice(0, 8)}`,
    caracasDate,
    createdAt,
    totalDocs,
    collectionCounts,
    sha256,
    data,
  };
}

/**
 * Restores a snapshot into a SEPARATE targetDb (never the live production DB)
 * and verifies 100% document count + SHA-256 parity.
 */
export async function restoreSnapshotAndVerify(snapshot, targetDb) {
  if (!snapshot || !snapshot.data || typeof snapshot.data !== 'object') {
    throw new Error('Snapshot de respaldo inválido.');
  }

  let restoredDocs = 0;
  for (const [colName, docs] of Object.entries(snapshot.data)) {
    if (!Array.isArray(docs)) continue;
    for (const item of docs) {
      await targetDb.collection(colName).doc(item.id).set(item.data);
      restoredDocs += 1;
    }
  }

  // Re-read from targetDb and verify SHA-256 matches the original snapshot
  const collections = Object.keys(snapshot.data);
  const verified = await exportDatabaseSnapshot(targetDb, {
    collections,
    nowMs: Date.parse(snapshot.createdAt) || Date.now(),
  });

  const countsMatch = JSON.stringify(verified.collectionCounts) === JSON.stringify(snapshot.collectionCounts);
  const hashMatches = verified.sha256 === snapshot.sha256;

  return {
    ok: countsMatch && hashMatches,
    backupId: snapshot.backupId,
    expectedDocs: snapshot.totalDocs,
    restoredDocs,
    verifiedDocs: verified.totalDocs,
    countsMatch,
    hashMatches,
    expectedSha256: snapshot.sha256,
    verifiedSha256: verified.sha256,
  };
}

export function mountBackupRoutes(router, { resolveServices, getNowMs }) {
  router.get('/backups/status', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede consultar respaldos.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const snap = await adminDb.collection('system_backups').get();
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, 30);
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error consultando respaldos.' });
    }
  });

  router.post('/backups/run', async (req, res) => {
    if (req.albaAuth.role !== 'owner') {
      res.status(403).json({ error: 'Solo el dueño puede ejecutar un respaldo manual.' });
      return;
    }
    try {
      const { adminDb } = resolveServices();
      const snapshot = await exportDatabaseSnapshot(adminDb, { nowMs: getNowMs() });
      const meta = {
        id: snapshot.backupId,
        caracasDate: snapshot.caracasDate,
        createdAt: snapshot.createdAt,
        totalDocs: snapshot.totalDocs,
        collectionCounts: snapshot.collectionCounts,
        sha256: snapshot.sha256,
        triggeredBy: req.albaAuth.email,
      };
      await adminDb.collection('system_backups').doc(snapshot.backupId).set(meta);
      res.status(201).json({ ok: true, backup: meta });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Error ejecutando respaldo.' });
    }
  });
}
