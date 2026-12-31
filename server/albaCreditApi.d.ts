import type { Router } from 'express';

export function createAlbaCreditRouter(options?: {
  getAdminServices?: () => {
    adminAuth: { verifyIdToken: (token: string) => Promise<Record<string, unknown>> };
    adminDb: unknown;
  };
}): Router;
