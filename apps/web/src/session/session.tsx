import { SESSION_LOCK_DEFAULTS, type Role } from '@divhelp/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  forgetPin,
  rememberOnlineSignIn,
  setPin as savePin,
  unlockWithPin,
  type PinUser,
  type UnlockResult,
} from '../auth/offline-pin.js';
import type { LocalData } from '../local/browser.js';
import { localPinStore, peopleWithPins } from '../local/pins.js';
import { OFFICE_PC_KEY, registerOfflineWorker } from '../offline-worker.js';
import { setPrinter } from '../print/printer.js';
import { SIGN_OUT_WAIT_MS, waitAtMost } from './sign-out.js';
import {
  api,
  ApiError,
  NoConnection,
  type AuthenticatorSetup,
  type Me,
  type SignInAnswer,
} from './api.js';

// docs/03 Sign-in and sessions, docs/04 S1 to S4. The server decides who is signed in; this
// decides what the screen shows, and keeps one rule: whoever uses the app is the person the
// server's session belongs to, or the session is ended (so nobody works under another
// person's name, least of all an Admin's).

export interface Person {
  readonly userId: string;
  readonly fullName: string;
  readonly role: Role;
}

export type Gate =
  | { readonly kind: 'starting' }
  | { readonly kind: 'sign_in'; readonly note?: string }
  | { readonly kind: 'no_connection'; readonly officePc: boolean }
  | { readonly kind: 'other_tab' }
  | { readonly kind: 'broken'; readonly message: string }
  | { readonly kind: 'set_pin'; readonly person: Person }
  /** S1a: signed in with a temporary password, which is replaced before anything else. */
  | { readonly kind: 'new_password' }
  /** S2: the password was right; the authenticator code is still to come (or to set up). */
  | { readonly kind: 'code'; readonly setup: boolean }
  | { readonly kind: 'unlock'; readonly people: readonly PinUser[] }
  | { readonly kind: 'ready' };

export type LockKind = 'pin' | 'password';

export interface Session {
  readonly gate: Gate;
  /** Who is using the app. */
  readonly person: Person | null;
  /** The server's session, when there is one and it is this person's. */
  readonly me: Me | null;
  /** This PC's own copy, on registered office PCs only (docs/06 §1). */
  readonly local: LocalData | null;
  readonly locked: LockKind | null;
  /** The email typed at sign-in, kept in memory only, to fill in at the lock screen. */
  readonly email: string;
  signIn(email: string, password: string): Promise<void>;
  /** S1a: the person's own password, sent with the temporary one to replace it. */
  choosePassword(newPassword: string): Promise<void>;
  /** S2, first time: a new authenticator secret, as a QR code and the key written out. */
  startAuthenticator(): Promise<AuthenticatorSetup>;
  /** S2: the 6-digit code from the authenticator app. */
  enterCode(code: string): Promise<void>;
  setPin(pin: string): Promise<void>;
  unlock(userId: string, pin: string): Promise<UnlockResult>;
  peopleWithPins(): Promise<PinUser[]>;
  lock(): void;
  signOut(): Promise<void>;
  /** S1 from S4 ("Sign in with password instead") or from Sync status ("Sign in to sync"). */
  goToSignIn(): void;
  /** S4 from S1, on an office PC where someone has a PIN. */
  goToUnlock(): Promise<void>;
}

const KEY = {
  officePc: OFFICE_PC_KEY,
  lastActivity: 'divhelp.last_activity',
  lockMinutes: 'divhelp.lock_minutes',
  endSession: 'divhelp.end_session',
} as const;

function lockMinutes(): number {
  const stored = Number.parseInt(localStorage.getItem(KEY.lockMinutes) ?? '', 10);
  return Number.isFinite(stored) && stored > 0 ? stored : SESSION_LOCK_DEFAULTS.officePcMinutes;
}

export function markActivity(now = Date.now()): void {
  localStorage.setItem(KEY.lastActivity, String(now));
}

/** True when nobody has touched the app for longer than the lock time, open or not. */
export function idleTooLong(now = Date.now()): boolean {
  const last = Number.parseInt(localStorage.getItem(KEY.lastActivity) ?? '', 10);
  return !Number.isFinite(last) || now - last >= lockMinutes() * 60_000;
}

async function openLocal(): Promise<LocalData> {
  const { openLocalData } = await import('../local/browser.js');
  return openLocalData();
}

async function isOtherTab(error: unknown): Promise<boolean> {
  const { OpenInAnotherTab } = await import('../local/browser.js');
  return error instanceof OpenInAnotherTab;
}

/** Ends the server session. With no connection it is ended at the next chance instead. */
async function endServerSession(): Promise<void> {
  try {
    await api('/auth/sign-out', {});
    localStorage.removeItem(KEY.endSession);
  } catch (error) {
    if (error instanceof NoConnection) localStorage.setItem(KEY.endSession, '1');
    else if (error instanceof ApiError && error.status === 401)
      localStorage.removeItem(KEY.endSession);
    else throw error;
  }
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [gate, setGate] = useState<Gate>({ kind: 'starting' });
  const [person, setPerson] = useState<Person | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [local, setLocal] = useState<LocalData | null>(null);
  const [locked, setLocked] = useState<LockKind | null>(null);
  const [email, setEmail] = useState('');
  // The temporary password, in memory only and only until S1a replaces it.
  const temporary = useRef<{ email: string; password: string } | null>(null);
  // The latest values, for the callbacks below without re-creating them.
  const state = useRef({ person, local });
  state.current = { person, local };

  // Every paper says who printed it (docs/10 §1): the person using the app now.
  useEffect(() => setPrinter(person?.fullName ?? ''), [person]);

  /** Opens this PC's copy, or shows the "other tab" screen. Null when it cannot. */
  const openOfficeCopy = useCallback(async (): Promise<LocalData | null> => {
    try {
      const opened = await openLocal();
      setLocal(opened);
      return opened;
    } catch (error) {
      if (await isOtherTab(error)) {
        setGate({ kind: 'other_tab' });
        return null;
      }
      throw error;
    }
  }, []);

  /** After the server says who this is: open the PC's copy, then the PIN or the shell. */
  const enter = useCallback(
    async (who: Me, fresh: boolean) => {
      localStorage.setItem(KEY.lockMinutes, String(who.lockAfterMinutes));
      let copy: LocalData | null = null;
      if (who.device.officePc) {
        localStorage.setItem(KEY.officePc, who.device.id);
        registerOfflineWorker();
        copy = await openOfficeCopy();
        if (copy === null) return;
      }
      const user: Person = {
        userId: who.user.id,
        fullName: who.user.fullName,
        role: who.user.role,
      };
      const accountantHere = user.role === 'accountant' && copy !== null;
      const store = copy && localPinStore(copy.db);
      const pin = store && accountantHere ? await store.get(user.userId) : null;

      if (!fresh && idleTooLong()) {
        // Away longer than the lock time, even with the browser closed (docs/04 Screen lock).
        if (pin === null) {
          await endServerSession();
          setGate({ kind: 'sign_in' });
          return;
        }
        setMe(who);
        setPerson(user);
        await copy?.workAs(user.userId);
        setLocked('pin');
        setGate({ kind: 'ready' });
        return;
      }

      setMe(who);
      setPerson(user);
      if (accountantHere && store) {
        if (fresh) await rememberOnlineSignIn(store, user.userId, new Date());
        if (pin === null) {
          setGate({ kind: 'set_pin', person: user });
          return;
        }
        await copy?.workAs(user.userId);
      }
      markActivity();
      setLocked(null);
      setGate({ kind: 'ready' });
    },
    [openOfficeCopy],
  );

  /** Keeps the one rule: the server session is this person's, or it is ended. */
  const reconcile = useCallback(async (userId: string) => {
    try {
      const who = await api<Me>('/auth/me');
      if (who.user.id === userId) setMe(who);
      else {
        await endServerSession();
        setMe(null);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setMe(null);
      else if (!(error instanceof NoConnection)) throw error;
    }
  }, []);

  const start = useCallback(async () => {
    if (localStorage.getItem(KEY.endSession) !== null) await endServerSession().catch(() => {});
    let who: Me;
    try {
      who = await api<Me>('/auth/me');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setGate({ kind: 'sign_in' });
        return;
      }
      if (!(error instanceof NoConnection)) {
        setGate({ kind: 'sign_in', note: 'The server had a problem. Try again in a minute.' });
        return;
      }
      // No connection: an office PC opens its own copy for a PIN unlock (docs/04 S4).
      if (localStorage.getItem(KEY.officePc) === null) {
        setGate({ kind: 'no_connection', officePc: false });
        return;
      }
      const copy = await openOfficeCopy();
      if (copy === null) return;
      const people = await peopleWithPins(copy.db);
      setGate(
        people.length > 0 ? { kind: 'unlock', people } : { kind: 'no_connection', officePc: true },
      );
      return;
    }
    await enter(who, false);
  }, [enter, openOfficeCopy]);

  useEffect(() => {
    start().catch((error: unknown) => {
      // Never leave the screen loading for ever: say what happened and what to do.
      console.error(error);
      setGate({
        kind: 'broken',
        message:
          'This PC could not open its copy of the school data. Close any other Divhelp tabs, then reload. Nothing saved on this PC has been lost.',
      });
    });
  }, [start]);

  // When the connection comes back after a PIN unlock, check whose session the server has.
  useEffect(() => {
    const onOnline = () => {
      const current = state.current.person;
      if (current) void reconcile(current.userId);
      else if (localStorage.getItem(KEY.endSession) !== null) void endServerSession();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [reconcile]);

  /** Where a sign-in goes once the server has answered. */
  const carryOn = useCallback(
    async (answer: SignInAnswer) => {
      if (answer.stage === 'active') {
        await enter(await api<Me>('/auth/me'), true);
        return;
      }
      setLocked(null);
      if (answer.stage === 'new_password') setGate({ kind: 'new_password' });
      // The Proprietor or an Admin on a new device, or after 30 days (docs/03).
      else setGate({ kind: 'code', setup: answer.needsAuthenticatorSetup });
    },
    [enter],
  );

  const signIn = useCallback(
    async (address: string, password: string) => {
      const answer = await api<SignInAnswer>('/auth/sign-in', { email: address, password });
      localStorage.removeItem(KEY.endSession);
      setEmail(address);
      temporary.current = answer.stage === 'new_password' ? { email: address, password } : null;
      await carryOn(answer);
    },
    [carryOn],
  );

  const choosePassword = useCallback(
    async (newPassword: string) => {
      const signedIn = temporary.current;
      if (signedIn === null) {
        setGate({ kind: 'sign_in' });
        return;
      }
      let answer: SignInAnswer;
      try {
        answer = await api<SignInAnswer>('/auth/sign-in', { ...signedIn, newPassword });
      } catch (error) {
        // Someone replaced it first (it works once): the person must hear about that.
        if (error instanceof ApiError && error.status === 401) {
          temporary.current = null;
          setGate({
            kind: 'sign_in',
            note: 'Your temporary password no longer works. If you did not choose a new one, tell an Admin now.',
          });
          return;
        }
        throw error;
      }
      temporary.current = null;
      await carryOn(answer);
    },
    [carryOn],
  );

  const startAuthenticator = useCallback(
    () => api<AuthenticatorSetup>('/auth/authenticator/start', {}),
    [],
  );

  const enterCode = useCallback(
    async (code: string) => {
      if (gate.kind !== 'code') throw new Error('Sign in first.');
      try {
        await api<SignInAnswer>(gate.setup ? '/auth/authenticator/confirm' : '/auth/code', {
          code,
        });
      } catch (error) {
        // The code step lasts 10 minutes (docs/04 S2): then the person starts again at S1.
        if (error instanceof ApiError && error.message === 'Sign in to continue.') {
          setGate({
            kind: 'sign_in',
            note: 'The code step lasts 10 minutes. Sign in again.',
          });
          return;
        }
        throw error;
      }
      await enter(await api<Me>('/auth/me'), true);
    },
    [enter, gate],
  );

  const setPin = useCallback(
    async (pin: string) => {
      const { local: copy } = state.current;
      if (gate.kind !== 'set_pin' || copy === null) throw new Error('Sign in on this PC first.');
      await savePin(localPinStore(copy.db), gate.person, pin, new Date());
      await copy.workAs(gate.person.userId);
      markActivity();
      setLocked(null);
      setGate({ kind: 'ready' });
    },
    [gate],
  );

  const unlock = useCallback(
    async (userId: string, pin: string) => {
      const { local: copy } = state.current;
      if (copy === null) throw new Error('This PC has no PINs.');
      const result = await unlockWithPin(localPinStore(copy.db), userId, pin, new Date());
      if (!result.ok) return result;
      await copy.workAs(userId);
      setPerson(result.user);
      markActivity();
      setLocked(null);
      setGate({ kind: 'ready' });
      void reconcile(userId);
      return result;
    },
    [reconcile],
  );

  const listPins = useCallback(async () => {
    const { local: copy } = state.current;
    return copy === null ? [] : peopleWithPins(copy.db);
  }, []);

  const lock = useCallback(() => {
    const { person: current, local: copy } = state.current;
    if (current === null) return;
    if (current.role === 'accountant' && copy !== null) {
      setLocked('pin');
      return;
    }
    // The Proprietor and Admins type their password again: their session ends now.
    setLocked('password');
    setMe(null);
    void endServerSession();
  }, []);

  const signOut = useCallback(async () => {
    const { person: current, local: copy } = state.current;
    // Records are only taken from their author's own sign-in (security review S1), so send
    // this person's work while they are still signed in. Offline, or after 15 seconds on a slow
    // line (decision 19), what has not gone waits for their next sign-in on this PC.
    if (copy && navigator.onLine) await waitAtMost(copy.engine.syncNow(), SIGN_OUT_WAIT_MS);
    if (current && copy && current.role === 'accountant') {
      await forgetPin(localPinStore(copy.db), current.userId);
    }
    await endServerSession();
    setMe(null);
    setPerson(null);
    setLocked(null);
    if (copy && !navigator.onLine) {
      const people = await peopleWithPins(copy.db);
      setGate(
        people.length > 0 ? { kind: 'unlock', people } : { kind: 'no_connection', officePc: true },
      );
    } else setGate({ kind: 'sign_in' });
  }, []);

  const goToSignIn = useCallback(() => {
    temporary.current = null;
    setLocked(null);
    setGate({ kind: 'sign_in' });
  }, []);

  const goToUnlock = useCallback(async () => {
    const copy = state.current.local ?? (await openOfficeCopy());
    if (copy === null) return;
    const people = await peopleWithPins(copy.db);
    if (people.length > 0) setGate({ kind: 'unlock', people });
  }, [openOfficeCopy]);

  const value = useMemo<Session>(
    () => ({
      gate,
      person,
      me,
      local,
      locked,
      email,
      signIn,
      choosePassword,
      startAuthenticator,
      enterCode,
      setPin,
      unlock,
      peopleWithPins: listPins,
      lock,
      signOut,
      goToSignIn,
      goToUnlock,
    }),
    [
      gate,
      person,
      me,
      local,
      locked,
      email,
      signIn,
      choosePassword,
      startAuthenticator,
      enterCode,
      setPin,
      unlock,
      listPins,
      lock,
      signOut,
      goToSignIn,
      goToUnlock,
    ],
  );

  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) throw new Error('useSession needs a SessionProvider.');
  return session;
}

/** Locks the screen after the set minutes with no key press, click or touch (docs/04). */
export function useIdleLock(active: boolean, onIdle: () => void): void {
  useEffect(() => {
    if (!active) return undefined;
    let last = 0;
    const touched = () => {
      const now = Date.now();
      // Writing on every key press is wasteful; once every few seconds is plenty.
      if (now - last > 5_000) {
        last = now;
        markActivity(now);
      }
    };
    const events = ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const;
    for (const name of events) window.addEventListener(name, touched, { passive: true });
    const timer = window.setInterval(() => {
      if (idleTooLong()) onIdle();
    }, 15_000);
    return () => {
      for (const name of events) window.removeEventListener(name, touched);
      window.clearInterval(timer);
    };
  }, [active, onIdle]);
}
