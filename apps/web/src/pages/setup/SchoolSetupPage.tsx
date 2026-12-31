import { SCHOOL_MAX_ADDRESSES, SCHOOL_MAX_BANK_ACCOUNTS } from '@divhelp/shared';
import { Fragment, useCallback, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
import { Button, Dialog, ErrorState, Input, Skeleton, useMessages } from '../../ui/index.js';
import { FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "School details and letterhead" (docs/02, docs/10). Each school's own details
// print on its students' bills, receipts and breakdowns: motto, sites, phone, email, and the
// bank accounts parents pay into. The letterhead prints on school-wide papers such as reports.
// The school names and crests come with the app (the sign-in screen shows them).

interface BankDetail {
  readonly bank: string;
  readonly accountName: string;
  readonly accountNumber: string;
}

interface School {
  readonly id: string;
  readonly name: string;
  readonly motto: string | null;
  readonly addresses: readonly string[];
  readonly phone: string | null;
  readonly email: string | null;
  readonly bankDetails: readonly BankDetail[];
}

interface Letterhead {
  readonly schoolName: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly billFooterText: string | null;
}

interface Setup {
  readonly letterhead: Letterhead;
  readonly schools: readonly School[];
}

const NOT_SET = <span className="muted">Not set</span>;
const orNotSet = (value: string | null) => (value === null || value === '' ? NOT_SET : value);

export function SchoolSetupPage() {
  const load = useCallback(() => api<Setup>('/school/setup'), []);
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<School | 'letterhead' | null>(null);
  const { notify } = useMessages();
  const saved = (message: string) => {
    setEditing(null);
    notify(message);
    reload();
  };

  return (
    <div className="page">
      <SetupHead
        title="School details and letterhead"
        intro="What prints at the top and foot of bills, receipts, breakdowns and reports. The school names and crests come with the app."
      />
      {problem !== null ? (
        <ErrorState title="School details could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading school details" lines={8} />
      ) : (
        <>
          {data.schools.map((school) => (
            <section
              key={school.id}
              className="panel stack"
              aria-labelledby={`school-${school.id}`}
            >
              <div className="page-head">
                <h2 id={`school-${school.id}`}>{school.name}</h2>
                <Button variant="secondary" onClick={() => setEditing(school)}>
                  Change details<span className="visually-hidden"> for {school.name}</span>
                </Button>
              </div>
              <p className="muted">On the bills, receipts and breakdowns of its students.</p>
              <dl className="facts facts--details">
                <dt>Motto</dt>
                <dd>{orNotSet(school.motto)}</dd>
                <dt>Addresses</dt>
                <dd>
                  {school.addresses.length === 0
                    ? NOT_SET
                    : school.addresses.map((line) => <div key={line}>{line}</div>)}
                </dd>
                <dt>Phone</dt>
                <dd>{orNotSet(school.phone)}</dd>
                <dt>Email</dt>
                <dd>{orNotSet(school.email)}</dd>
                <dt>Pay into</dt>
                <dd>
                  {school.bankDetails.length === 0 ? (
                    <span className="muted">None yet. Bills leave this line off.</span>
                  ) : (
                    school.bankDetails.map((bank) => (
                      <div key={bank.accountNumber}>
                        {bank.bank}, {bank.accountName}, {bank.accountNumber}
                      </div>
                    ))
                  )}
                </dd>
              </dl>
            </section>
          ))}
          <section className="panel stack" aria-labelledby="letterhead-heading">
            <div className="page-head">
              <h2 id="letterhead-heading">Letterhead</h2>
              <Button variant="secondary" onClick={() => setEditing('letterhead')}>
                Change letterhead
              </Button>
            </div>
            <p className="muted">
              On papers for the whole school, such as reports and the audit log.
            </p>
            <dl className="facts facts--details">
              <dt>Name</dt>
              <dd>{orNotSet(data.letterhead.schoolName)}</dd>
              <dt>Address</dt>
              <dd>{orNotSet(data.letterhead.address)}</dd>
              <dt>Phone</dt>
              <dd>{orNotSet(data.letterhead.phone)}</dd>
              <dt>Email</dt>
              <dd>{orNotSet(data.letterhead.email)}</dd>
              <dt>Note on bills</dt>
              <dd>{orNotSet(data.letterhead.billFooterText)}</dd>
            </dl>
          </section>
        </>
      )}
      {editing === 'letterhead' && data !== null && (
        <LetterheadDialog
          letterhead={data.letterhead}
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      )}
      {editing !== null && editing !== 'letterhead' && (
        <SchoolDialog school={editing} onClose={() => setEditing(null)} onSaved={saved} />
      )}
    </div>
  );
}

function LetterheadDialog({
  letterhead,
  onClose,
  onSaved,
}: {
  letterhead: Letterhead;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [schoolName, setSchoolName] = useState(letterhead.schoolName);
  const [address, setAddress] = useState(letterhead.address ?? '');
  const [phone, setPhone] = useState(letterhead.phone ?? '');
  const [email, setEmail] = useState(letterhead.email ?? '');
  const [footer, setFooter] = useState(letterhead.billFooterText ?? '');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (schoolName.trim() === '') {
      setProblems({ schoolName: 'Enter the name printed at the top of reports.' });
      return;
    }
    setBusy(true);
    try {
      await apiPut('/school/letterhead', {
        schoolName: schoolName.trim(),
        address,
        phone,
        email,
        billFooterText: footer,
      });
      onSaved('Letterhead saved. The office PCs get it at their next sync.');
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Change letterhead" onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <Input
          label="Name"
          value={schoolName}
          error={problems.schoolName}
          onChange={(event) => setSchoolName(event.target.value)}
          autoComplete="off"
          maxLength={100}
          autoFocus
        />
        <Input
          label="Address (optional)"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          autoComplete="off"
          maxLength={200}
        />
        <Input
          label="Phone (optional)"
          type="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          autoComplete="off"
          maxLength={40}
        />
        <Input
          label="Email (optional)"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="off"
          maxLength={120}
        />
        <Input
          label="Note at the foot of every bill (optional)"
          help="For example: Fees paid are not refundable."
          value={footer}
          onChange={(event) => setFooter(event.target.value)}
          autoComplete="off"
          maxLength={300}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save letterhead
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const NO_BANK: BankDetail = { bank: '', accountName: '', accountNumber: '' };

function SchoolDialog({
  school,
  onClose,
  onSaved,
}: {
  school: School;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [motto, setMotto] = useState(school.motto ?? '');
  const [addresses, setAddresses] = useState<string[]>(
    school.addresses.length === 0 ? [''] : [...school.addresses],
  );
  const [phone, setPhone] = useState(school.phone ?? '');
  const [email, setEmail] = useState(school.email ?? '');
  const [banks, setBanks] = useState<BankDetail[]>([...school.bankDetails]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const setAddress = (index: number, value: string) =>
    setAddresses((all) => all.map((line, at) => (at === index ? value : line)));
  const setBank = (index: number, change: Partial<BankDetail>) =>
    setBanks((all) => all.map((bank, at) => (at === index ? { ...bank, ...change } : bank)));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    banks.forEach((bank, index) => {
      if (bank.bank.trim() === '') found[`bank${index}`] = 'Enter the bank, like GTBank.';
      if (bank.accountName.trim() === '') {
        found[`name${index}`] = 'Enter the account name, as the bank shows it.';
      }
      if (!/^\d{10}$/.test(bank.accountNumber.trim())) {
        found[`number${index}`] = 'Enter the 10-digit account number.';
      }
    });
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await apiPut(`/school/${school.id}`, {
        motto,
        // An empty line is a site box left blank: it is not printed.
        addresses: addresses.map((line) => line.trim()).filter((line) => line !== ''),
        phone,
        email,
        bankDetails: banks.map((bank) => ({
          bank: bank.bank.trim(),
          accountName: bank.accountName.trim(),
          accountNumber: bank.accountNumber.trim(),
        })),
      });
      onSaved(`${school.name} saved. The office PCs get it at their next sync.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={`Change ${school.name} details`} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <Input
          label="Motto (optional)"
          value={motto}
          onChange={(event) => setMotto(event.target.value)}
          autoComplete="off"
          maxLength={100}
          autoFocus
        />
        <fieldset className="choices">
          <legend>Addresses, one for each site</legend>
          {addresses.map((line, index) => (
            <div key={index} className="row">
              <Input
                label={`Site ${index + 1}`}
                value={line}
                onChange={(event) => setAddress(index, event.target.value)}
                autoComplete="off"
                maxLength={200}
              />
              {addresses.length > 1 && (
                <Button
                  variant="quiet"
                  onClick={() => setAddresses((all) => all.filter((_, at) => at !== index))}
                >
                  Remove<span className="visually-hidden"> site {index + 1}</span>
                </Button>
              )}
            </div>
          ))}
          {addresses.length < SCHOOL_MAX_ADDRESSES && (
            <div>
              <Button variant="quiet" onClick={() => setAddresses((all) => [...all, ''])}>
                Add another site
              </Button>
            </div>
          )}
        </fieldset>
        <Input
          label="Phone (optional)"
          type="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          autoComplete="off"
          maxLength={40}
        />
        <Input
          label="Email (optional)"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="off"
          maxLength={120}
        />
        <fieldset className="choices">
          <legend>Bank accounts parents pay into</legend>
          <p className="muted">Printed at the foot of this school&apos;s bills and breakdowns.</p>
          {banks.map((bank, index) => (
            <Fragment key={index}>
              <h3>Account {index + 1}</h3>
              <Input
                label="Bank"
                value={bank.bank}
                error={problems[`bank${index}`]}
                onChange={(event) => setBank(index, { bank: event.target.value })}
                autoComplete="off"
                maxLength={60}
              />
              <Input
                label="Account name"
                value={bank.accountName}
                error={problems[`name${index}`]}
                onChange={(event) => setBank(index, { accountName: event.target.value })}
                autoComplete="off"
                maxLength={100}
              />
              <Input
                label="Account number"
                inputMode="numeric"
                value={bank.accountNumber}
                error={problems[`number${index}`]}
                onChange={(event) => setBank(index, { accountNumber: event.target.value })}
                autoComplete="off"
                maxLength={10}
              />
              <div>
                <Button
                  variant="quiet"
                  onClick={() => setBanks((all) => all.filter((_, at) => at !== index))}
                >
                  Remove account {index + 1}
                </Button>
              </div>
            </Fragment>
          ))}
          {banks.length < SCHOOL_MAX_BANK_ACCOUNTS && (
            <div>
              <Button variant="quiet" onClick={() => setBanks((all) => [...all, NO_BANK])}>
                Add bank account
              </Button>
            </div>
          )}
        </fieldset>
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save details
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
