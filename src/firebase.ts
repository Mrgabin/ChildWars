import { initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { DEFAULT_AUDIO_VOLUMES } from './game/audio';
import { normalizeSkinId } from './game/playerModel';
import {
  DEFAULT_KEY_BINDINGS,
  type AudioVolumes,
  type KeyAction,
  type KeyBindings,
} from './game/types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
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
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

export interface UserProfileData {
  uid: string;
  pseudo: string;
  skin: string;
  audioVolumes: AudioVolumes;
  keyBindings: KeyBindings;
}

const KEY_ACTION_LIST: KeyAction[] = [
  'forward',
  'backward',
  'left',
  'right',
  'jump',
  'sprint',
  'crouch',
  'pickup',
  'drop',
  'reload',
  'slot1',
  'slot2',
  'calibrate',
  'noclip',
];

export function sanitizePseudo(raw: string | null | undefined, fallback = 'Joueur'): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  const sliced = Array.from(cleaned).slice(0, 16).join('').trim();
  if (sliced.length >= 1) return sliced;
  const safeFallback = Array.from(fallback.trim()).slice(0, 16).join('').trim();
  return safeFallback.length >= 1 ? safeFallback : 'Joueur';
}

export function sanitizeSkinId(raw: string | null | undefined): string {
  const normalized = normalizeSkinId(raw);
  const safe = normalized.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return safe.length >= 1 ? safe : normalizeSkinId(null);
}

function clampUnit(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(1, Math.round(val * 1000) / 1000));
}

export function sanitizeAudioVolumes(raw?: Partial<AudioVolumes> | null): AudioVolumes {
  return {
    ambiance: clampUnit(raw?.ambiance, DEFAULT_AUDIO_VOLUMES.ambiance),
    musique: clampUnit(raw?.musique, DEFAULT_AUDIO_VOLUMES.musique),
    armes: clampUnit(raw?.armes, DEFAULT_AUDIO_VOLUMES.armes),
    objets: clampUnit(raw?.objets, DEFAULT_AUDIO_VOLUMES.objets),
    mouvements: clampUnit(raw?.mouvements, DEFAULT_AUDIO_VOLUMES.mouvements),
  };
}

export function sanitizeKeyBindings(raw?: Partial<KeyBindings> | null): KeyBindings {
  const next: KeyBindings = { ...DEFAULT_KEY_BINDINGS };
  for (const action of KEY_ACTION_LIST) {
    const candidate = raw?.[action];
    if (
      candidate &&
      typeof candidate.code === 'string' &&
      typeof candidate.label === 'string'
    ) {
      const code = candidate.code.trim().slice(0, 32);
      const label = candidate.label.trim().slice(0, 32);
      if (code.length >= 1 && label.length >= 1) {
        next[action] = { code, label };
      }
    }
  }
  return next;
}

function isPermissionDeniedError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = String((error as { code: unknown }).code);
    if (code.includes('permission-denied')) return true;
  }
  if (error instanceof Error && /permission|insufficient/i.test(error.message)) {
    return true;
  }
  return false;
}

async function waitMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function loadOrCreateUserProfile(
  user: User,
  localSeed: {
    pseudo: string;
    skin: string;
    audioVolumes: AudioVolumes;
    keyBindings: KeyBindings;
  },
  preferredPseudo?: string,
): Promise<{ profile: UserProfileData; isNew: boolean }> {
  const uid = user.uid;
  const docPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  try {
    await user.getIdToken();
  } catch {
    // Non-blocking: proceed with current auth state
  }

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      try {
        await user.getIdToken(true);
        await waitMs(250);
        snap = await getDoc(ref);
      } catch (retryError) {
        handleFirestoreError(retryError, OperationType.GET, docPath);
      }
    } else {
      handleFirestoreError(error, OperationType.GET, docPath);
    }
  }

  if (snap.exists()) {
    const data = snap.data() as Partial<UserProfileData>;
    return {
      isNew: false,
      profile: {
        uid,
        pseudo: sanitizePseudo(data.pseudo, localSeed.pseudo),
        skin: sanitizeSkinId(data.skin ?? localSeed.skin),
        audioVolumes: sanitizeAudioVolumes(data.audioVolumes ?? localSeed.audioVolumes),
        keyBindings: sanitizeKeyBindings(data.keyBindings ?? localSeed.keyBindings),
      },
    };
  }

  const initialPseudo = sanitizePseudo(
    preferredPseudo || user.displayName || localSeed.pseudo,
    'Joueur',
  );
  const initialProfile: UserProfileData = {
    uid,
    pseudo: initialPseudo,
    skin: sanitizeSkinId(localSeed.skin),
    audioVolumes: sanitizeAudioVolumes(localSeed.audioVolumes),
    keyBindings: sanitizeKeyBindings(localSeed.keyBindings),
  };

  const payload = {
    ...initialProfile,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      try {
        await user.getIdToken(true);
        await waitMs(250);
        await setDoc(ref, payload);
      } catch (retryError) {
        handleFirestoreError(retryError, OperationType.CREATE, docPath);
      }
    } else {
      handleFirestoreError(error, OperationType.CREATE, docPath);
    }
  }

  return { profile: initialProfile, isNew: true };
}

export async function saveUserProfileUpdate(
  uid: string,
  payload: {
    pseudo: string;
    skin: string;
    audioVolumes: AudioVolumes;
    keyBindings: KeyBindings;
  },
): Promise<void> {
  const docPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const sanitized = {
    pseudo: sanitizePseudo(payload.pseudo, 'Joueur'),
    skin: sanitizeSkinId(payload.skin),
    audioVolumes: sanitizeAudioVolumes(payload.audioVolumes),
    keyBindings: sanitizeKeyBindings(payload.keyBindings),
  };

  try {
    await updateDoc(ref, {
      ...sanitized,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function signInWithGooglePopup(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function registerWithEmail(
  email: string,
  password: string,
  pseudo: string,
): Promise<User> {
  const cleanPseudo = sanitizePseudo(pseudo, 'Joueur');
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  try {
    await updateProfile(cred.user, { displayName: cleanPseudo });
  } catch {
    // Non-blocking: Firestore profile also stores pseudo
  }
  return cred.user;
}

export async function resendVerificationEmail(user: User): Promise<void> {
  await sendEmailVerification(user);
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}

export function subscribeToAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export function formatFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';

  switch (code) {
    case 'auth/operation-not-allowed':
      return "La connexion par e-mail/mot de passe n'est pas encore activée dans la console Firebase du projet. Activez « E-mail/Mot de passe » dans Authentication > Sign-in method, ou connectez-vous avec Google.";
    case 'auth/email-already-in-use':
      return 'Un compte existe déjà avec cette adresse e-mail.';
    case 'auth/invalid-email':
      return 'Adresse e-mail invalide.';
    case 'auth/weak-password':
      return 'Le mot de passe doit contenir au moins 6 caractères.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'E-mail ou mot de passe incorrect.';
    case 'auth/popup-closed-by-user':
      return 'Fenêtre de connexion Google fermée avant la fin.';
    case 'auth/popup-blocked':
      return 'La fenêtre Google a été bloquée par le navigateur. Autorisez les popups pour ce site.';
    case 'auth/too-many-requests':
      return 'Trop de tentatives. Patientez quelques instants avant de réessayer.';
    case 'auth/network-request-failed':
      return 'Erreur réseau. Vérifiez votre connexion Internet.';
    default:
      return error instanceof Error
        ? error.message
        : 'Impossible de finaliser la connexion.';
  }
}

export function isQuotaExceededMessage(message: string): boolean {
  return /quota exceeded/i.test(message);
}
