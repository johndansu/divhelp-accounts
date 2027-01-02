import { useCallback, useState, type FormEvent } from 'react';
import { api } from '../../session/api.js';
import { useSession } from '../../session/session.js';
import {
  Button,
  ConfirmDialog,
  Dialog,
  ErrorState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
} from '../../ui/index.js';
import { formatMoment } from '../../ui/dates.js';
import { enterSaves, FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "Users and office PCs", over the step 04 API (docs/03 Sign-in and sessions):
// every login is made by an Admin, and an accountant can only sign in on a registered PC.

type Role = 'accountant' | 'admin' | 'proprietor';

interface UserRow {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string | null;
  readonly role: Role;
  readonly isActive: boolean;
  readonly mfaEnabled: boolean;
  readonly lastLoginAt: string | null;
}

interface DeviceRow {
  readonly id: string;
  readonly name: string;
  readonly receiptPrefix: string | null;
  readonly receiptNextSeq: number;
  readonly isActive: boolean;
  readonly lastSyncedAt: string | null;
}

const ROLE_WORDS: Record<Role, string> = {
  accountant: 'Accountant',
  admin: 'Admin',
  proprietor: 'Proprietor',
};

/** "A-000124": the number the PC's next receipt will carry. */
const nextReceipt = (pc: DeviceRow) =>
  `${pc.receiptPrefix ?? ''}-${String(pc.receiptNextSeq).padStart(6, '0')}`;

/** The first letter no PC has used: a letter is never given out twice, even after removal. */
function freeLetter(devices: readonly DeviceRow[]): string {
  const used = new Set(devices.map((pc) => pc.receiptPrefix));
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    if (!used.has(letter)) return letter;
  }
  return '';
}

type Pending =
  | { kind: 'add' }
  | { kind: 'password'; user: UserRow }
  | { kind: 'authenticator'; user: UserRow }
  | { kind: 'deactivate'; user: UserRow }
  | { kind: 'remove'; pc: DeviceRow }
  | { kind: 'register' }
  | { kind: 'relink'; pc: DeviceRow };

export function PeopleSetupPage() {
  const { me } = useSession();
  const load = useCallback(
    () =>
      Promise.all([api<UserRow[]>('/users'), api<DeviceRow[]>('/devices')]).then(
        ([users, devices]) => ({ users, devices }),
      ),
    [],
  );
  const { data, problem, reload } = useLoad(load);
  const [pending, setPending] = useState<Pending | null>(null);
  const [shown, setShown] = useState<{ name: string; password: string; fresh: boolean } | null>(
    null,
  );
  const { notify } = useMessages();

  const close = () => setPending(null);
  const done = (message: string) => {
    setPending(null);
    notify(message, { tone: 'success' });
    reload();
  };
  // Registering or relinking changes what this browser is: start again as that PC.
  const restartAsPc = (message: string) => {
    setPending(null);
    notify(message, { tone: 'success' });
    window.setTimeout(() => window.location.reload(), 1200);
  };

  const pcs = data?.devices.filter((pc) => pc.receiptPrefix !== null) ?? [];
  const thisPc = me === null ? null : pcs.find((pc) => pc.id === me.device.id);

  return (
    <div className="page">
      <SetupHead
        title="Users and office PCs"
        intro="Everyone who signs in, and the office PCs accountants may use. Each person gets their own login, so every entry shows who made it."
        action={
          <Button variant="primary" onClick={() => setPending({ kind: 'add' })}>
            Add a person
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="Users and office PCs could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading users and office PCs" lines={6} />
      ) : (
        <>
          <section className="stack" aria-labelledby="people-head">
            <h2 id="people-head">People</h2>
            <Table
              caption="People who can sign in"
              hideCaption
              rows={data.users}
              rowKey={(user) => user.id}
              empty="Nobody yet. Add the accountants with Add a person."
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  sortValue: (user) => user.fullName,
                  cell: (user) => (
                    <span className="stack stack--tight">
                      <span>{user.fullName}</span>
                      <span className="muted">{user.email}</span>
                    </span>
                  ),
                },
                {
                  key: 'role',
                  header: 'Role',
                  sortValue: (user) => ROLE_WORDS[user.role],
                  cell: (user) => ROLE_WORDS[user.role],
                },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (user) =>
                    user.isActive ? (
                      <StatusBadge status="paid">Active</StatusBadge>
                    ) : (
                      <StatusBadge status="left">Deactivated</StatusBadge>
                    ),
                },
                {
                  key: 'last',
                  header: 'Last signed in',
                  sortValue: (user) => user.lastLoginAt,
                  sortFirst: 'desc',
                  cell: (user) =>
                    user.lastLoginAt === null ? 'Not yet' : formatMoment(user.lastLoginAt),
                },
                {
                  key: 'actions',
                  header: 'Change',
                  cell: (user) =>
                    !user.isActive ? null : (
                      <span className="row">
                        <Button
                          variant="quiet"
                          onClick={() => setPending({ kind: 'password', user })}
                        >
                          Reset password
                          <span className="visually-hidden"> for {user.fullName}</span>
                        </Button>
                        {user.mfaEnabled && (
                          <Button
                            variant="quiet"
                            onClick={() => setPending({ kind: 'authenticator', user })}
                          >
                            Reset authenticator
                            <span className="visually-hidden"> for {user.fullName}</span>
                          </Button>
                        )}
                        {user.id !== me?.user.id && (
                          <Button
                            variant="quiet"
                            onClick={() => setPending({ kind: 'deactivate', user })}
                          >
                            Deactivate<span className="visually-hidden"> {user.fullName}</span>
                          </Button>
                        )}
                      </span>
                    ),
                },
              ]}
            />
          </section>

          <section className="stack" aria-labelledby="pcs-head">
            <h2 id="pcs-head">Office PCs</h2>
            <p className="muted">
              Accountants can sign in on any of these. Each gives its receipts its own letter, so
              two PCs never make the same receipt number.
            </p>
            {thisPc ? (
              <p>
                You are on <strong>{thisPc.name}</strong>, receipt letter {thisPc.receiptPrefix}.
              </p>
            ) : (
              <div className="row">
                <p>This browser is not an office PC.</p>
                <Button variant="secondary" onClick={() => setPending({ kind: 'register' })}>
                  Register this PC
                </Button>
              </div>
            )}
            <Table
              caption="Registered office PCs"
              hideCaption
              rows={pcs}
              rowKey={(pc) => pc.id}
              empty="No office PC yet. Sign in on each office PC as an Admin and press Register this PC."
              columns={[
                { key: 'name', header: 'PC', sortValue: (pc) => pc.name, cell: (pc) => pc.name },
                {
                  key: 'next',
                  header: 'Next receipt',
                  cell: (pc) => <span className="code">{nextReceipt(pc)}</span>,
                },
                {
                  key: 'sync',
                  header: 'Last sync',
                  cell: (pc) =>
                    pc.lastSyncedAt === null ? 'Not yet' : formatMoment(pc.lastSyncedAt),
                },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (pc) =>
                    pc.isActive ? (
                      <StatusBadge status="paid">In use</StatusBadge>
                    ) : (
                      <StatusBadge status="left">Removed</StatusBadge>
                    ),
                },
                {
                  key: 'actions',
                  header: 'Change',
                  cell: (pc) => {
                    if (!pc.isActive || pc.id === me?.device.id) return null;
                    return (
                      <span className="row">
                        {thisPc === undefined && (
                          <Button
                            variant="quiet"
                            onClick={() => setPending({ kind: 'relink', pc })}
                          >
                            This is {pc.name}
                          </Button>
                        )}
                        <Button variant="quiet" onClick={() => setPending({ kind: 'remove', pc })}>
                          Remove<span className="visually-hidden"> {pc.name}</span>
                        </Button>
                      </span>
                    );
                  },
                },
              ]}
            />
            {thisPc === undefined && pcs.some((pc) => pc.isActive) && (
              <p className="muted">
                Was this PC registered before and its browser data cleared? Choose &ldquo;This is
                …&rdquo; beside its name, so it keeps its letter and receipt numbers.
              </p>
            )}
          </section>
        </>
      )}

      {pending?.kind === 'add' && (
        <AddPersonDialog
          onClose={close}
          onAdded={(name, password) => {
            setPending(null);
            setShown({ name, password, fresh: true });
            reload();
          }}
        />
      )}
      {pending?.kind === 'register' && data !== null && (
        <RegisterDialog
          letter={freeLetter(data.devices)}
          onClose={close}
          onRegistered={(name) =>
            restartAsPc(`${name} is registered. The app restarts to set up this PC’s copy.`)
          }
        />
      )}
      <ConfirmDialog
        open={pending?.kind === 'password'}
        title={pending?.kind === 'password' ? `Reset ${pending.user.fullName}’s password?` : ''}
        confirmLabel="Reset password"
        busyLabel="Resetting…"
        onClose={close}
        onConfirm={async () => {
          if (pending?.kind !== 'password') return;
          const answer = await api<{ temporaryPassword: string }>(
            `/users/${pending.user.id}/reset-password`,
            {},
          );
          setPending(null);
          setShown({
            name: pending.user.fullName,
            password: answer.temporaryPassword,
            fresh: false,
          });
        }}
      >
        Their old password stops working and they are signed out everywhere. You get a temporary
        password to give them in person.
      </ConfirmDialog>
      <ConfirmDialog
        open={pending?.kind === 'authenticator'}
        title={
          pending?.kind === 'authenticator' ? `Reset ${pending.user.fullName}’s authenticator?` : ''
        }
        confirmLabel="Reset authenticator"
        busyLabel="Resetting…"
        onClose={close}
        onConfirm={async () => {
          if (pending?.kind !== 'authenticator') return;
          await api(`/users/${pending.user.id}/reset-authenticator`, {});
          done(`${pending.user.fullName} sets up the authenticator app again at next sign-in.`);
        }}
      >
        For a lost or replaced phone. They are signed out everywhere and set up the authenticator
        app again at their next sign-in.
      </ConfirmDialog>
      <ConfirmDialog
        open={pending?.kind === 'deactivate'}
        destructive
        title={pending?.kind === 'deactivate' ? `Deactivate ${pending.user.fullName}?` : ''}
        confirmLabel="Deactivate"
        busyLabel="Deactivating…"
        onClose={close}
        onConfirm={async () => {
          if (pending?.kind !== 'deactivate') return;
          await api(`/users/${pending.user.id}/deactivate`, {});
          done(`${pending.user.fullName} can no longer sign in.`);
        }}
      >
        They are signed out everywhere and can no longer sign in. Everything they recorded stays,
        with their name on it.
      </ConfirmDialog>
      <ConfirmDialog
        open={pending?.kind === 'remove'}
        destructive
        title={pending?.kind === 'remove' ? `Remove ${pending.pc.name}?` : ''}
        confirmLabel="Remove PC"
        busyLabel="Removing…"
        onClose={close}
        onConfirm={async () => {
          if (pending?.kind !== 'remove') return;
          await api(`/devices/${pending.pc.id}/remove`, {});
          done(`${pending.pc.name} is removed. Nobody can sign in on it now.`);
        }}
      >
        For a PC that is lost, stolen or replaced. Everyone on it is signed out at once and nobody
        can sign in on it again. Its receipts stay, and its letter is never given to another PC.
        Anything it had not sent yet stays on that PC.
      </ConfirmDialog>
      <ConfirmDialog
        open={pending?.kind === 'relink'}
        title={pending?.kind === 'relink' ? `Is this browser ${pending.pc.name}?` : ''}
        confirmLabel={pending?.kind === 'relink' ? `Yes, this is ${pending.pc.name}` : 'Yes'}
        busyLabel="Linking…"
        onClose={close}
        onConfirm={async () => {
          if (pending?.kind !== 'relink') return;
          await api(`/devices/${pending.pc.id}/relink-this-pc`, {});
          restartAsPc(
            `This browser is ${pending.pc.name} again. The app restarts to fetch its copy.`,
          );
        }}
      >
        Only for a PC whose browser data was cleared. It keeps its letter and carries on its receipt
        numbers. Anyone still signed in on the old copy is signed out.
      </ConfirmDialog>
      {shown !== null && (
        <Dialog open title={`Temporary password for ${shown.name}`} onClose={() => setShown(null)}>
          <div className="stack">
            <p>
              {shown.fresh
                ? `${shown.name} can now sign in with this password.`
                : 'The new password:'}
            </p>
            <p className="temp-password code">{shown.password}</p>
            <p className="muted">
              Give it to them in person, not by message. It is shown only this once, and it works
              for one sign-in: they then choose their own password.
            </p>
            <div className="dialog__actions">
              <Button variant="primary" onClick={() => setShown(null)} autoFocus>
                Done
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function AddPersonDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (name: string, temporaryPassword: string) => void;
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<Role>('accountant');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (fullName.trim() === '') found.fullName = 'Enter their full name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      found.email = 'Enter an email address, like name@example.com.';
    }
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      const answer = await api<{ temporaryPassword: string }>('/users', {
        fullName: fullName.trim(),
        email: email.trim(),
        ...(phone.trim() === '' ? {} : { phone: phone.trim() }),
        role,
      });
      onAdded(fullName.trim(), answer.temporaryPassword);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Add a person" onClose={onClose}>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Input
          label="Full name"
          value={fullName}
          error={problems.fullName}
          onChange={(event) => setFullName(event.target.value)}
          autoComplete="off"
          maxLength={120}
          autoFocus
        />
        <Input
          label="Email"
          help="They sign in with this."
          type="email"
          value={email}
          error={problems.email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Phone (optional)"
          inputMode="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          autoComplete="off"
          maxLength={30}
        />
        <Select
          label="Role"
          help={
            role === 'admin'
              ? 'An Admin can also approve reversals, change setup and add people.'
              : 'Records payments, expenses, salaries and stock on an office PC.'
          }
          value={role}
          onChange={(event) => setRole(event.target.value as Role)}
          options={[
            { value: 'accountant', label: 'Accountant' },
            { value: 'admin', label: 'Admin' },
          ]}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Adding…">
            Add person
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RegisterDialog({
  letter,
  onClose,
  onRegistered,
}: {
  letter: string;
  onClose: () => void;
  onRegistered: (name: string) => void;
}) {
  const [name, setName] = useState(letter === '' ? '' : `Office PC ${letter}`);
  const [prefix, setPrefix] = useState(letter);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (name.trim() === '') found.name = 'Give this PC a name, like Bursary PC.';
    if (!/^[A-Z]{1,3}$/.test(prefix.trim()))
      found.prefix = 'Use one to three letters, for example A.';
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api('/devices/this-pc', { name: name.trim(), receiptPrefix: prefix.trim() });
      onRegistered(name.trim());
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Register this PC" onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>
          Accountants will be able to sign in on this PC, and it keeps its own copy of the accounts
          so it works without internet.
        </p>
        <Input
          label="Name"
          help="So everyone knows which PC it is, like Bursary PC."
          value={name}
          error={problems.name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          maxLength={60}
          autoFocus
        />
        <Input
          label="Receipt letter"
          help={`Starts every receipt from this PC: ${prefix.trim() || 'A'}-000001. It cannot change later.`}
          value={prefix}
          error={problems.prefix}
          onChange={(event) => setPrefix(event.target.value.toUpperCase())}
          autoComplete="off"
          maxLength={3}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Registering…">
            Register this PC
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
