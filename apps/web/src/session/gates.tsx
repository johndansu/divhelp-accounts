import { KeyRound, LockKeyhole, LogIn, WifiOff } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MAX_WRONG_PINS, type PinUser } from '../auth/offline-pin.js';
import { Button, Input, Skeleton } from '../ui/index.js';
import { ApiError, NoConnection } from './api.js';
import { useSession } from './session.js';

// docs/04 S1, S3, S4 and the screens with no shell around them.

function Brand() {
  return (
    <div className="gate__brand">
      <span className="sidebar__mark" aria-hidden>
        D
      </span>
      Divhelp Accounts
    </div>
  );
}

export function GatePanel({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main className="gate">
      <section className="gate__panel" aria-labelledby="gate-title">
        <Brand />
        <div className="gate__intro">
          <h1 id="gate-title">{title}</h1>
          {intro && <p>{intro}</p>}
        </div>
        {children}
      </section>
    </main>
  );
}

function messageOf(error: unknown): string {
  if (error instanceof NoConnection)
    return 'No internet connection. Divhelp needs the internet on this device to sign in.';
  if (error instanceof ApiError || error instanceof Error) return error.message;
  return 'That did not work. Try again.';
}

/** S1. With `email`, the lock screen for the Proprietor and Admins: password only. */
export function SignInForm({ email: knownEmail = '' }: { email?: string }) {
  const session = useSession();
  const [email, setEmail] = useState(knownEmail);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(
    session.gate.kind === 'sign_in' ? (session.gate.note ?? null) : null,
  );
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (email.trim() === '' || password === '') {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.signIn(email.trim(), password);
    } catch (failure) {
      setError(messageOf(failure));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <Input
        label="Email"
        type="email"
        autoComplete="username"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        autoFocus={knownEmail === ''}
        required
      />
      <Input
        label="Password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        autoFocus={knownEmail !== ''}
        required
      />
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <div className="gate__actions">
        <Button type="submit" variant="primary" icon={LogIn} busy={busy} busyLabel="Signing in…">
          Sign in
        </Button>
      </div>
    </form>
  );
}

export function SignInScreen() {
  const session = useSession();
  const [canUsePin, setCanUsePin] = useState(false);
  useEffect(() => {
    void session.peopleWithPins().then((people) => setCanUsePin(people.length > 0));
  }, [session]);
  return (
    <GatePanel title="Sign in" intro="Sign in to the school accounts.">
      <SignInForm />
      {canUsePin && (
        <Button variant="quiet" onClick={() => void session.goToUnlock()}>
          Unlock with your PIN instead
        </Button>
      )}
    </GatePanel>
  );
}

/** S3: once on each office PC, after an accountant's first online sign-in there. */
export function SetPinScreen() {
  const session = useSession();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [againError, setAgainError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  // Enter is pressed in the last field; an error on the first must take the cursor there.
  useEffect(() => {
    if (error === null && againError === null) return;
    form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
  }, [error, againError]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(pin)) {
      setError('The PIN must be six digits.');
      return;
    }
    if (pin !== again) {
      setAgainError('The two PINs are different. Type the same six digits twice.');
      return;
    }
    setBusy(true);
    try {
      await session.setPin(pin);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <GatePanel
      title="Set a PIN for this PC"
      intro="Set a 6-digit PIN. You will use it to unlock this PC, even without internet."
    >
      <form ref={form} onSubmit={(event) => void submit(event)} noValidate>
        <PinInput
          label="PIN"
          value={pin}
          error={error}
          help="Not all the same digit, and not a run like 123456."
          autoComplete="new-password"
          onChange={(value) => {
            setPin(value);
            setError(null);
          }}
          autoFocus
        />
        <PinInput
          label="Confirm PIN"
          value={again}
          error={againError}
          autoComplete="new-password"
          onChange={(value) => {
            setAgain(value);
            setAgainError(null);
          }}
        />
        <div className="gate__actions">
          <Button
            type="submit"
            variant="primary"
            icon={KeyRound}
            busy={busy}
            busyLabel="Saving PIN…"
          >
            Save PIN
          </Button>
        </div>
      </form>
    </GatePanel>
  );
}

function PinInput({
  label,
  value,
  error,
  help,
  autoFocus,
  autoComplete,
  onChange,
}: {
  label: string;
  value: string;
  error: string | null;
  help?: string;
  autoFocus?: boolean;
  autoComplete: string;
  onChange: (value: string) => void;
}) {
  return (
    <Input
      label={label}
      type="password"
      inputMode="numeric"
      autoComplete={autoComplete}
      maxLength={6}
      value={value}
      error={error}
      help={help}
      autoFocus={autoFocus}
      onChange={(event) => onChange(event.target.value.replace(/\D/g, '').slice(0, 6))}
    />
  );
}

/** S4: who are you, then the PIN. Used at start without a connection, and on the lock screen. */
export function UnlockForm({
  people,
  preferred,
  onUnlocked,
}: {
  people: readonly PinUser[];
  preferred?: string;
  onUnlocked?: (userId: string) => void;
}) {
  const session = useSession();
  const choiceName = useId();
  const [userId, setUserId] = useState(
    people.find((person) => person.userId === preferred)?.userId ?? people[0]?.userId ?? '',
  );
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(pin)) {
      setError('Enter your 6-digit PIN.');
      return;
    }
    setBusy(true);
    try {
      const result = await session.unlock(userId, pin);
      if (result.ok) onUnlocked?.(userId);
      else if (result.reason === 'wrong_pin') {
        setError(
          result.triesLeft === 1
            ? 'Wrong PIN. 1 try left.'
            : `Wrong PIN. ${result.triesLeft} tries left.`,
        );
        setPin('');
      } else {
        setError('Sign in online to use this PC again. Your PIN has been cleared.');
        setPin('');
      }
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      {people.length > 1 && (
        <fieldset className="choices">
          <legend>Who are you?</legend>
          {people.map((person) => (
            <label className="choice" key={person.userId}>
              <input
                type="radio"
                name={choiceName}
                value={person.userId}
                checked={userId === person.userId}
                onChange={() => {
                  setUserId(person.userId);
                  setError(null);
                }}
              />
              {person.fullName}
            </label>
          ))}
        </fieldset>
      )}
      {people.length === 1 && <p>{people[0]?.fullName}</p>}
      <PinInput
        label="PIN"
        value={pin}
        error={error}
        autoComplete="current-password"
        onChange={(value) => {
          setPin(value);
          setError(null);
        }}
        autoFocus
      />
      <div className="gate__actions">
        <Button
          type="submit"
          variant="primary"
          icon={LockKeyhole}
          busy={busy}
          busyLabel="Checking PIN…"
        >
          Unlock
        </Button>
        {navigator.onLine && (
          <Button variant="quiet" onClick={session.goToSignIn}>
            Sign in with password instead
          </Button>
        )}
      </div>
    </form>
  );
}

export function UnlockScreen({ people }: { people: readonly PinUser[] }) {
  return (
    <GatePanel
      title="Unlock this PC"
      intro={`Unlock with your PIN. Everything you do is saved on this PC, with or without internet. After ${MAX_WRONG_PINS} wrong tries the PIN is cleared.`}
    >
      <UnlockForm people={people} />
    </GatePanel>
  );
}

/** The screen lock: covers the page, which stays underneath unchanged (docs/04). */
export function LockScreen({ onOtherPerson }: { onOtherPerson: () => void }) {
  const session = useSession();
  const [people, setPeople] = useState<readonly PinUser[] | null>(null);
  const before = session.person?.userId;
  useEffect(() => {
    if (session.locked === 'pin') void session.peopleWithPins().then(setPeople);
  }, [session]);

  return (
    <div className="lock" role="dialog" aria-modal="true" aria-labelledby="gate-title">
      {session.locked === 'pin' ? (
        <GatePanel
          title="This PC is locked"
          intro="Unlock with your PIN. Your work is as you left it."
        >
          {people === null ? (
            <Skeleton label="Loading" lines={1} />
          ) : (
            <UnlockForm
              people={people}
              preferred={before}
              onUnlocked={(userId) => {
                if (userId !== before) onOtherPerson();
              }}
            />
          )}
        </GatePanel>
      ) : (
        <GatePanel
          title="Divhelp is locked"
          intro="Type your password to carry on where you left off."
        >
          <SignInForm email={session.email} />
        </GatePanel>
      )}
    </div>
  );
}

export function OtherTabScreen() {
  return (
    <GatePanel
      title="Divhelp is open in another tab"
      intro="Divhelp is already open in another tab on this PC. Use that tab, or close it and reload this one."
    >
      <div className="gate__actions">
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Reload this tab
        </Button>
      </div>
    </GatePanel>
  );
}

export function BrokenScreen({ message }: { message: string }) {
  return (
    <GatePanel title="Divhelp could not start" intro={message}>
      <div className="gate__actions">
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    </GatePanel>
  );
}

export function NoConnectionScreen({ officePc }: { officePc: boolean }) {
  return (
    <GatePanel
      title="No internet connection"
      intro={
        officePc
          ? 'Nobody has set a PIN on this PC yet, so it cannot be unlocked without internet. Connect to the internet and sign in.'
          : 'Divhelp needs the internet on this device to sign in. Connect, then try again.'
      }
    >
      <div className="gate__actions">
        <Button variant="primary" icon={WifiOff} onClick={() => window.location.reload()}>
          Try again
        </Button>
      </div>
    </GatePanel>
  );
}

export function StartingScreen() {
  return (
    <main className="gate">
      <section className="gate__panel">
        <Brand />
        <Skeleton label="Opening Divhelp" lines={2} />
      </section>
    </main>
  );
}
