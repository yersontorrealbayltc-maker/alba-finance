import type { Router } from 'express';

export interface AlbaCreditRouterOptions {
  getAdminServices?: () => {
    adminAuth: {
      verifyIdToken: (token: string) => Promise<{
        uid: string;
        email?: string;
        email_verified?: boolean;
      }>;
    };
    adminDb: unknown;
  };
}

export function createAlbaCreditRouter(options?: AlbaCreditRouterOptions): Router;
