import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAppCheck } from 'firebase-admin/app-check';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.join(__dirname, '..', '..', 'firebase-applet-config.json');
export const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

export function getDefaultAdminServices() {
  const adminApp =
    getApps()[0] ||
    initializeApp({
      projectId: firebaseConfig.projectId,
    });
  return {
    adminApp,
    adminAuth: getAuth(adminApp),
    adminDb: getFirestore(adminApp, firebaseConfig.firestoreDatabaseId),
    adminAppCheck: getAppCheck(adminApp),
  };
}
