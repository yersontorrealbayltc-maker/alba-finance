/**
 * Modular Authentication (with checkRevoked on money & admin routes) and
 * Firebase App Check verification middleware (default: monitor mode).
 */

const SENSITIVE_PATH_PREFIXES = [
  '/payments',
  '/contracts',
  '/credit-requests',
  '/sales',
  '/finance',
  '/admin',
  '/offers',
  '/compliance',
  '/memberships',
  '/bank-accounts',
  '/bcv/manual',
  '/bcv/sync',
  '/backups',
  '/audit',
  '/fiscal',
  '/inflation',
];

/**
 * Returns true if the route touches money, credit, payments, admin controls, or
 * mutates state — requiring Firebase ID token revocation verification (checkRevoked: true).
 */
export function requiresCheckRevoked(path, method) {
  const upperMethod = String(method || 'GET').toUpperCase();
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD' && upperMethod !== 'OPTIONS') {
    return true;
  }
  const cleanPath = String(path || '');
  return SENSITIVE_PATH_PREFIXES.some((prefix) => cleanPath.startsWith(prefix));
}

/**
 * Verifies a Firebase Bearer ID token, enabling checkRevoked when required.
 */
export async function verifyFirebaseBearerToken({ adminAuth, token, checkRevoked }) {
  try {
    const decoded = checkRevoked
      ? await adminAuth.verifyIdToken(token, true)
      : await adminAuth.verifyIdToken(token);
    return { ok: true, decoded, checkRevokedUsed: Boolean(checkRevoked) };
  } catch (err) {
    const code = err && typeof err === 'object' ? String(err.code || '') : '';
    const msg = err instanceof Error ? err.message : String(err || '');
    if (code === 'auth/id-token-revoked' || msg.toLowerCase().includes('revoked')) {
      return {
        ok: false,
        status: 401,
        code: 'TOKEN_REVOKED',
        error: 'Tu sesión fue revocada por seguridad. Inicia sesión nuevamente.',
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TOKEN',
      error: 'Token de sesión inválido o expirado.',
    };
  }
}

/**
 * Creates Express middleware for Firebase App Check.
 * - Default mode is 'monitor' (logs telemetry and sets req.appCheck, never blocks).
 * - Set APP_CHECK_ENFORCE=true in environment variables to switch to 'enforce' mode
 *   once reCAPTCHA v3 / App Check is verified in Firebase Console.
 */
export function createAppCheckMiddleware({ resolveServices, mode } = {}) {
  const effectiveMode =
    mode || (process.env.APP_CHECK_ENFORCE === 'true' ? 'enforce' : 'monitor');

  const stats = {
    mode: effectiveMode,
    verified: 0,
    missing: 0,
    invalid: 0,
    skippedNoAdmin: 0,
  };

  async function middleware(req, res, next) {
    // Cron endpoints authenticate via shared secret / Cloud Scheduler header, not browser App Check
    if (req.path.includes('/cron/')) {
      req.appCheck = { mode: effectiveMode, verified: false, skipped: 'cron' };
      next();
      return;
    }

    const token = req.headers['x-firebase-appcheck'];
    if (!token || typeof token !== 'string' || !token.trim()) {
      stats.missing += 1;
      req.appCheck = { mode: effectiveMode, verified: false, reason: 'missing' };
      if (effectiveMode === 'enforce') {
        res.status(401).json({
          error: 'Verificación de aplicación (App Check) requerida.',
          code: 'APP_CHECK_MISSING',
        });
        return;
      }
      if (stats.missing <= 5 || stats.missing % 50 === 0) {
        console.warn(`[AppCheck][monitor] Token ausente en ${req.method} ${req.path} (total=${stats.missing})`);
      }
      next();
      return;
    }

    try {
      const services = typeof resolveServices === 'function' ? resolveServices() : null;
      const adminAppCheck = services?.adminAppCheck;
      if (!adminAppCheck || typeof adminAppCheck.verifyToken !== 'function') {
        stats.skippedNoAdmin += 1;
        req.appCheck = { mode: effectiveMode, verified: false, reason: 'verifier_unavailable' };
        next();
        return;
      }

      const verifiedClaims = await adminAppCheck.verifyToken(token.trim());
      stats.verified += 1;
      req.appCheck = {
        mode: effectiveMode,
        verified: true,
        appId: verifiedClaims?.appId || null,
      };
      next();
    } catch (err) {
      stats.invalid += 1;
      req.appCheck = { mode: effectiveMode, verified: false, reason: 'invalid' };
      if (effectiveMode === 'enforce') {
        res.status(401).json({
          error: 'Token de App Check inválido o expirado.',
          code: 'APP_CHECK_INVALID',
        });
        return;
      }
      console.warn(
        `[AppCheck][monitor] Token inválido en ${req.method} ${req.path}:`,
        err instanceof Error ? err.message : String(err)
      );
      next();
    }
  }

  middleware.getStats = () => ({ ...stats });
  return middleware;
}
