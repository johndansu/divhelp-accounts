import { logoPath, PASSWORD_MIN_LENGTH, SCHOOLS } from '@divhelp/shared';
import {
  KeyRound,
  LockKeyhole,
  LogIn,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { MAX_WRONG_PINS, OFFLINE_DAYS, type PinUser } from '../auth/offline-pin.js';
import { SchoolMark } from '../shell/SchoolMark.js';
import { Button, Input, Skeleton } from '../ui/index.js';
import { ApiError, NoConnection, type AuthenticatorSetup } from './api.js';
import { useSession } from './session.js';

// docs/04 S1 to S4 and the screens with no shell around them.

function Brand() {
  return (
    <div className="gate__brand">
      <SchoolMark />
      Divhelp Accounts
    </div>
  );
}

/** "4 sites in Lagos", and each address without the city it shares with the others. */
function sitesOf(addresses: readonly string[]): { label: string; lines: string[] } {
  const count = `${addresses.length} ${addresses.length === 1 ? 'site' : 'sites'}`;
  const city = /, ([^,]+)$/.exec(addresses[0] ?? '')?.[1];
  const shared = city !== undefined && addresses.every((line) => line.endsWith(`, ${city}`));
  return shared
    ? {
        label: `${count} in ${city}`,
        lines: addresses.map((line) => line.slice(0, -`, ${city}`.length)),
      }
    : { label: count, lines: [...addresses] };
}

/**
 * The College's shield fills 79% of its picture; the Schools' crest, with its wide banner,
 * 65%. Drawn at 91% of the same box, the College's looks the same size (John, 1 Jan 2027).
 */
const SMALLER_CREST = new Set(['div-help-college']);

/**
 * Both schools the office serves (John, 7 Dec 2026), the main thing beside the form (John,
 * 1 Jan 2027): side by side as equals, each crest large with its name and motto under it,
 * then how to reach it. The phone and email open the dialler or mail app on a phone.
 */
function SchoolCrests() {
  return (
    <ul className="gate__schools" aria-label="Our schools">
      {SCHOOLS.map((school) => {
        const sites = sitesOf(school.addresses);
        return (
          <li key={school.id} className="gate__school">
            <div className="gate__school-head">
              <span
                className={
                  SMALLER_CREST.has(school.logoKey)
                    ? 'gate__crest gate__crest--smaller'
                    : 'gate__crest'
                }
              >
                {/* The name is right under it, so the crest needs no words of its own. */}
                <img src={logoPath(school.logoKey)} alt="" />
              </span>
              <div className="gate__school-name">
                <h2>{school.name}</h2>
                <p className="gate__classes">{school.classes}</p>
                <p className="gate__motto">“{school.motto.replace(/\.$/, '')}”</p>
              </div>
            </div>
            <ul className="gate__contact">
              <li className="gate__contact-link">
                <Phone className="icon" strokeWidth={1.5} aria-hidden />
                <a href={`tel:${school.phone.replace(/\s/g, '')}`}>
                  <span className="visually-hidden">Phone </span>
                  {school.phone}
                </a>
              </li>
              <li className="gate__contact-link">
                <Mail className="icon" strokeWidth={1.5} aria-hidden />
                <a href={`mailto:${school.email}`}>
                  <span className="visually-hidden">Email </span>
                  {school.email}
                </a>
              </li>
              <li className="gate__contact-sites">
                <MapPin className="icon" strokeWidth={1.5} aria-hidden />
                <div>
                  <span className="gate__sites-label">{sites.label}</span>
                  <ul className="gate__sites">
                    {sites.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              </li>
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The screens before the shell: a white page with the form set to the left, like a page of
 * a ledger, and on wide screens an optional paper column beside it with help.
 */
export function GatePanel({
  title,
  intro,
  aside,
  children,
}: {
  title: string;
  intro?: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main className={aside ? 'gate gate--with-aside' : 'gate'}>
      <div className="gate__sheet">
        <Brand />
        <section className="gate__panel" aria-labelledby="gate-title">
          <div className="gate__intro">
            <h1 id="gate-title">{title}</h1>
            {intro && <p>{intro}</p>}
          </div>
          {children}
        </section>
      </div>
      {aside && (
        <aside className="gate__aside">
          <SchoolCrests />
          {aside}
        </aside>
      )}
    </main>
  );
}

/**
 * What people ask at that screen, answered before they have to ask. Kept below the schools
 * and closed until opened, so it never competes with them (John, 1 Jan 2027).
 */
function GateHelp({
  title = 'If something stops you',
  items,
  open = false,
}: {
  title?: string;
  items: readonly (readonly [string, ReactNode])[];
  /** Starts open when its first line is a warning the person must see at once. */
  open?: boolean;
}) {
  return (
    <details className="gate__trouble" open={open}>
      <summary>{title}</summary>
      <dl className="gate__help">
        {items.map(([term, answer]) => (
          <Fragment key={term}>
            <dt>{term}</dt>
            <dd>{answer}</dd>
          </Fragment>
        ))}
      </dl>
    </details>
  );
}

const FORGOTTEN_PASSWORD = [
  'Forgotten your password',
  'Ask an Admin to set a new one. They give it to you in person.',
] as const;

const TOO_MANY_PASSWORDS = [
  'Too many wrong tries',
  'After 5 wrong passwords in a row, sign-in pauses. The screen says until when.',
] as const;

function SignInHelp() {
  return (
    <GateHelp
      items={[
        FORGOTTEN_PASSWORD,
        [
          'No internet',
          'On an office PC, an accountant who has signed in there before unlocks it with their PIN. Everything still saves, and sends when the internet is back.',
        ],
        TOO_MANY_PASSWORDS,
        [
          'A new PC',
          'An Admin registers each office PC once. Until then, accountants cannot sign in on it.',
        ],
      ]}
    />
  );
}

/** S4 and the PIN lock: what to do when the PIN does not get you in. */
function UnlockHelp() {
  return (
    <GateHelp
      items={[
        [
          'Forgotten your PIN',
          'Choose Sign in with password instead. It needs the internet. You then set a new PIN.',
        ],
        [
          'Your name is not listed',
          'Only people who have set a PIN on this PC are listed. Sign in with your password instead.',
        ],
        [
          'Wrong PIN',
          `After ${MAX_WRONG_PINS} wrong tries the PIN is cleared, and you sign in with your password.`,
        ],
        [
          'No internet for a long time',
          `The PIN works for ${OFFLINE_DAYS} days after you last signed in online on this PC. After that, connect and sign in with your password.`,
        ],
      ]}
    />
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
    <GatePanel
      title="Sign in"
      intro="The accounts office: fees, payments, salaries and school money."
      aside={<SignInHelp />}
    >
      <SignInForm />
      {canUsePin && (
        <Button variant="quiet" onClick={() => void session.goToUnlock()}>
          Unlock with your PIN instead
        </Button>
      )}
    </GatePanel>
  );
}

function NewPasswordHelp() {
  return (
    <GateHelp
      items={[
        [
          'Why now',
          'The Admin who made your temporary password has seen it. A password you choose is known only to you.',
        ],
        [
          'A good password',
          `At least ${PASSWORD_MIN_LENGTH} characters. A short phrase you will remember works well, such as three words that mean something to you.`,
        ],
        [
          'It worked only once',
          'A temporary password signs you in once. If yours stopped working and you did not choose a new one, tell an Admin now: someone else may have used it.',
        ],
      ]}
    />
  );
}

/**
 * S1a: straight after signing in with a temporary password, before anything else, so the
 * temporary one works only once (John, 1 Jan 2027). Nothing is open until this is done.
 */
export function NewPasswordScreen() {
  const session = useSession();
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<{ next?: string; again?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: typeof errors = {};
    if (next.length < PASSWORD_MIN_LENGTH)
      found.next = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
    else if (again !== next) found.again = 'The two passwords are different. Type it again.';
    setErrors(found);
    if (found.next !== undefined || found.again !== undefined) return;
    setBusy(true);
    setFailure(null);
    try {
      await session.choosePassword(next);
    } catch (error) {
      // The server's words for a password it will not take, such as the temporary one.
      if (error instanceof ApiError && error.status === 400) setErrors({ next: error.message });
      else setFailure(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <GatePanel
      title="Choose your own password"
      intro="You signed in with a temporary password from an Admin. Choose your own now. The temporary one then stops working."
      aside={<NewPasswordHelp />}
    >
      <form onSubmit={(event) => void submit(event)} noValidate>
        <Input
          label="New password"
          type="password"
          autoComplete="new-password"
          help={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          value={next}
          error={errors.next}
          onChange={(event) => setNext(event.target.value)}
          autoFocus
        />
        <Input
          label="New password again"
          type="password"
          autoComplete="new-password"
          value={again}
          error={errors.again}
          onChange={(event) => setAgain(event.target.value)}
        />
        {failure && (
          <p className="field__error" role="alert">
            {failure}
          </p>
        )}
        <div className="gate__actions">
          <Button type="submit" variant="primary" icon={KeyRound} busy={busy} busyLabel="Saving…">
            Save and continue
          </Button>
        </div>
      </form>
      <Button variant="quiet" onClick={session.goToSignIn}>
        Start again
      </Button>
    </GatePanel>
  );
}

/** The secret written out in groups of four, as authenticator apps show it. */
function grouped(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

/**
 * S2: the code from the authenticator app (Proprietor and Admins, John, 4 Dec 2026). The first
 * time, the QR code to scan comes first; the first code then proves the app was set up.
 */
export function CodeScreen({ setup }: { setup: boolean }) {
  const session = useSession();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<AuthenticatorSetup | null>(null);
  const [setupFailed, setSetupFailed] = useState<string | null>(null);
  // A second start would give a new secret and make the QR code on screen wrong.
  const started = useRef(false);

  const start = () => {
    setSetupFailed(null);
    session.startAuthenticator().then(setSecret, (failure: unknown) => {
      setSetupFailed(messageOf(failure));
    });
  };

  useEffect(() => {
    if (!setup || started.current) return;
    started.current = true;
    start();
    // Once, when the screen opens: start is left out of the dependencies on purpose.
  }, [setup]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6 digits your authenticator app shows.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.enterCode(code);
    } catch (failure) {
      setError(messageOf(failure));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  const ready = !setup || secret !== null;
  return (
    <GatePanel
      title={setup ? 'Set up your authenticator app' : 'Enter your code'}
      intro={
        setup
          ? 'Scan this with an authenticator app such as Google Authenticator or Microsoft Authenticator.'
          : 'Enter the 6-digit code from your authenticator app.'
      }
      aside={
        <GateHelp
          // Someone who never set one up must learn at once that another person may have.
          open={!setup}
          items={[
            setup
              ? [
                  'No authenticator app yet',
                  'Install Google Authenticator or Microsoft Authenticator from your phone’s app store, then scan the code.',
                ]
              : [
                  'Never set up an authenticator app for Divhelp',
                  'Tell an Admin now. Someone else may have used your temporary password.',
                ],
            [
              'The code is not accepted',
              'Check that your phone sets its time automatically, then enter the next code it shows. Each code works once.',
            ],
            [
              'Lost your phone',
              'Ask an Admin to reset your authenticator app. You set it up again when you next sign in.',
            ],
            [
              'Asked for a code again',
              'Each phone or PC asks for a code the first time, then once every 30 days.',
            ],
          ]}
        />
      }
    >
      {setup && secret === null && setupFailed === null && (
        <Skeleton lines={4} label="Getting your QR code" />
      )}
      {setup && setupFailed !== null && (
        <div className="gate__actions">
          <p className="field__error" role="alert">
            {setupFailed}
          </p>
          <Button onClick={start}>Try again</Button>
        </div>
      )}
      {setup && secret !== null && (
        <div className="gate__qr">
          <img src={secret.qrDataUrl} alt="QR code for your authenticator app" />
          <p>
            Cannot scan it? Type this key into the app instead:
            <br />
            <span className="code">{grouped(secret.secret)}</span>
          </p>
          <p>
            Setting up on this phone? <a href={secret.uri}>Open it in your authenticator app</a>
          </p>
        </div>
      )}
      {ready && (
        <form onSubmit={(event) => void submit(event)} noValidate>
          <Input
            label={setup ? 'Code shown in the app' : 'Code'}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            error={error}
            autoFocus
            onChange={(event) => {
              // A pasted code may come with a space in the middle.
              setCode(event.target.value.replace(/\D/g, '').slice(0, 6));
              setError(null);
            }}
          />
          <div className="gate__actions">
            <Button
              type="submit"
              variant="primary"
              icon={ShieldCheck}
              busy={busy}
              busyLabel="Checking…"
            >
              Continue
            </Button>
          </div>
        </form>
      )}
      <Button variant="quiet" onClick={session.goToSignIn}>
        Start again
      </Button>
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
      aside={
        <GateHelp
          title="About your PIN"
          items={[
            [
              'Only for this PC',
              'Each office PC has its own PIN. On another PC, you set one there after you first sign in.',
            ],
            [
              'Without internet',
              `It unlocks this PC for ${OFFLINE_DAYS} days after you last signed in online here. After that, sign in with your password again.`,
            ],
            [
              'Wrong tries',
              `After ${MAX_WRONG_PINS} wrong PINs it is cleared, and you sign in with your password.`,
            ],
            [
              'Keep it to yourself',
              'Everything you record carries your name, so do not share your PIN.',
            ],
          ]}
        />
      }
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
      aside={<UnlockHelp />}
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
          aside={<UnlockHelp />}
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
          aside={
            <GateHelp
              items={[
                [
                  'Why it locked',
                  'Nobody used it for a while, so it locked to keep the accounts private. Your page is kept as you left it.',
                ],
                FORGOTTEN_PASSWORD,
                TOO_MANY_PASSWORDS,
              ]}
            />
          }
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
      aside={
        <GateHelp
          title="Why only one tab"
          items={[
            [
              'One copy of the records',
              'Divhelp keeps this PC’s records in the browser, and only one tab can use them at a time.',
            ],
            [
              'Cannot find the other tab',
              'Look along the top of each browser window. Closing every Divhelp tab, then opening it again, also works.',
            ],
          ]}
        />
      }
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
    <GatePanel
      title="Divhelp could not start"
      intro={message}
      aside={
        <GateHelp
          items={[
            ['Reload once', 'Reloading deletes nothing. It often clears the problem.'],
            [
              'If it comes back',
              'Tell an Admin, and give them the words on this screen, or a photo of it.',
            ],
          ]}
        />
      }
    >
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
      aside={
        <GateHelp
          items={[
            [
              'Check the connection',
              'Check the cable or the Wi-Fi, or that mobile data is on. Then press Try again.',
            ],
            ...(officePc
              ? ([
                  [
                    'Working without internet',
                    'Once an accountant has signed in here and set a PIN, this PC opens without internet.',
                  ],
                ] as const)
              : []),
          ]}
        />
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
      <div className="gate__sheet">
        <Brand />
        <section className="gate__panel">
          <Skeleton label="Opening Divhelp" lines={2} />
        </section>
      </div>
    </main>
  );
}
