import React, { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../firebase';
import { OWNER_EMAIL, type UserProfile, type UserRole } from '../types';

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  loading: boolean;
  authError: string | null;
  needsExternalBrowser: boolean;
  standaloneUrl: string;
  effectiveRole: UserRole;
  signInWithGoogle: () => Promise<User | null>;
  switchAccount: () => Promise<User | null>;
  logout: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [needsExternalBrowser, setNeedsExternalBrowser] = useState(false);

  const standaloneUrl = (() => {
    const url = new URL(window.location.href);
    if (url.hostname === '127.0.0.1') {
      url.hostname = 'localhost';
    }
    return url.toString();
  })();

  useEffect(() => {
    if (window.location.hostname === '127.0.0.1') {
      const next = new URL(window.location.href);
      next.hostname = 'localhost';
      window.location.replace(next.toString());
    }
  }, []);

  useEffect(() => {
    let unsubProfile: (() => void) | null = null;

    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      unsubProfile?.();
      unsubProfile = null;
      setFirebaseUser(user);

      if (!user) {
        setProfile(null);
        setLoading(false);
        return;
      }

      const userRef = doc(db, 'users', user.uid);
      const isBootstrapOwner =
        Boolean(user.email) &&
        user.email?.toLowerCase() === OWNER_EMAIL.toLowerCase() &&
        user.emailVerified;

      unsubProfile = onSnapshot(
        userRef,
        async (snap) => {
          if (snap.exists()) {
            setProfile(snap.data() as UserProfile);
            setLoading(false);
          } else if (isBootstrapOwner) {
            const now = new Date().toISOString();
            const ownerProfile: UserProfile = {
              uid: user.uid,
              email: user.email || OWNER_EMAIL,
              fullName: user.displayName || 'Administrador Alba Fitness',
              phone: '',
              idNumber: 'OWNER',
              role: 'owner',
              verificationStatus: 'aprobado',
              termsAccepted: true,
              createdAt: now,
              updatedAt: now,
            };
            try {
              await setDoc(userRef, ownerProfile);
              setProfile(ownerProfile);
            } catch (err) {
              handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
            } finally {
              setLoading(false);
            }
          } else {
            setProfile(null);
            setLoading(false);
          }
        },
        (err) => {
          setLoading(false);
          try {
            handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
          } catch (formatted) {
            setAuthError(formatted instanceof Error ? formatted.message : String(formatted));
          }
        }
      );
    });

    return () => {
      unsubProfile?.();
      unsubAuth();
    };
  }, []);

  const signInWithGoogle = async (): Promise<User | null> => {
    setAuthError(null);
    setNeedsExternalBrowser(false);

    if (window.location.hostname === '127.0.0.1') {
      const next = new URL(window.location.href);
      next.hostname = 'localhost';
      window.location.replace(next.toString());
      return null;
    }

    try {
      const res = await signInWithPopup(auth, googleProvider);
      return res.user;
    } catch (err: unknown) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: string }).code) : '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain' ||
        window.self !== window.top
      ) {
        setNeedsExternalBrowser(true);
      }
      setAuthError(
        code === 'auth/unauthorized-domain'
          ? 'Dominio en proceso de autorización. Espera unos segundos y recarga, o abre la app en una pestaña nueva.'
          : err instanceof Error
            ? err.message
            : 'No se pudo iniciar sesión con Google.'
      );
      return null;
    }
  };

  const logout = async () => {
    await signOut(auth);
    setProfile(null);
    setAuthError(null);
  };

  const switchAccount = async (): Promise<User | null> => {
    await signOut(auth);
    setProfile(null);
    setAuthError(null);
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    return signInWithGoogle();
  };

  const isBootstrapOwner =
    Boolean(firebaseUser?.email) &&
    firebaseUser?.email?.toLowerCase() === OWNER_EMAIL.toLowerCase() &&
    Boolean(firebaseUser?.emailVerified);

  const effectiveRole: UserRole = isBootstrapOwner ? 'owner' : profile?.role || 'client';

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        loading,
        authError,
        needsExternalBrowser,
        standaloneUrl,
        effectiveRole,
        signInWithGoogle,
        switchAccount,
        logout,
        clearAuthError: () => setAuthError(null),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
}
