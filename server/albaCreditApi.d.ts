import type { Router } from 'express';

export interface AlbaCreditRouterOptions {
  getAdminServices?: () => {
    adminAuth: unknown;
    adminDb: unknown;
    adminAppCheck?: unknown;
  };
  nowProvider?: () => number;
  appCheckMode?: 'monitor' | 'enforce';
}

export function createAlbaCreditRouter(options?: AlbaCreditRouterOptions): Router;
export function startBcvAutoScheduler(options?: { intervalMs?: number }): () => void;
