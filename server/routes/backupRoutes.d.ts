export const BACKUP_COLLECTIONS: string[];

export interface DatabaseSnapshot {
  backupId: string;
  caracasDate: string;
  createdAt: string;
  totalDocs: number;
  collectionCounts: Record<string, number>;
  sha256: string;
  data: Record<string, Array<{ id: string; data: Record<string, unknown> }>>;
}

export interface RestoreVerificationReport {
  ok: boolean;
  backupId: string;
  expectedDocs: number;
  restoredDocs: number;
  verifiedDocs: number;
  countsMatch: boolean;
  hashMatches: boolean;
  expectedSha256: string;
  verifiedSha256: string;
}

export function exportDatabaseSnapshot(
  sourceDb: unknown,
  options?: { collections?: string[]; nowMs?: number }
): Promise<DatabaseSnapshot>;

export function restoreSnapshotAndVerify(
  snapshot: DatabaseSnapshot,
  targetDb: unknown
): Promise<RestoreVerificationReport>;
