export function requiresCheckRevoked(path: string, method?: string): boolean;
export function verifyFirebaseBearerToken(params: {
  adminAuth: unknown;
  token: string;
  checkRevoked?: boolean;
}): Promise<{ ok: boolean; decoded?: Record<string, unknown>; status?: number; code?: string; error?: string; checkRevokedUsed?: boolean }>;
export function createAppCheckMiddleware(options?: { resolveServices?: () => unknown; mode?: 'monitor' | 'enforce' }): unknown;
