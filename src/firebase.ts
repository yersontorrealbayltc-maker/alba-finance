import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider, getToken as getAppCheckToken, type AppCheck } from 'firebase/app-check';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const OWN_PROXY_HOSTS = new Set([
  'alba-finance-fn762rz5nq-wl.a.run.app',
  'alba-finance-667989252181.us-west2.run.app',
]);

const runtimeAuthDomain =
  typeof window !== 'undefined' &&
  window.location.protocol === 'https:' &&
  OWN_PROXY_HOSTS.has(window.location.host)
    ? window.location.host
    : firebaseConfig.authDomain;

const app = initializeApp({
  ...firebaseConfig,
  authDomain: runtimeAuthDomain,
});

// Firebase App Check (reCAPTCHA v3) — active in monitor mode when VITE_RECAPTCHA_SITE_KEY is set.
// Never throws or blocks login while in monitor mode.
const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
const recaptchaSiteKey = String(metaEnv?.VITE_RECAPTCHA_SITE_KEY || metaEnv?.VITE_APP_CHECK_SITE_KEY || '').trim();

let appCheckInstance: AppCheck | null = null;
if (typeof window !== 'undefined' && recaptchaSiteKey) {
  try {
    appCheckInstance = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(recaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn('[AppCheck] No se pudo inicializar en el cliente (modo monitor):', err);
  }
}

export async function getAppCheckTokenSafe(): Promise<string | null> {
  if (!appCheckInstance) return null;
  try {
    const res = await getAppCheckToken(appCheckInstance, false);
    return res?.token || null;
  } catch {
    return null;
  }
}

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
