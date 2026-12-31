import { canStart, DISPOSAL_KINDS, DISPOSAL_WORDS } from '@divhelp/shared';
import { ChevronLeft } from 'lucide-react';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import type { LocalData } from '../../local/browser.js';
import { accounts as loadAccounts } from '../../local/money.js';
import {
  assetDetail,
  disposalPreview,
  type AssetEditField,
  type AssetRow,
} from '../../local/stock.js';
import { useSession } from '../../session/session.js';
import { formatDay, todayIso } from '../../ui/dates.js';
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  useMessages,
} from '../../ui/index.js';
import { naira, readAmount, useLocalRead } from '../money/common.js';
import { enterSaves, focusFirstProblem, type Problems } from '../salaries/common.js';
import { FormProblem, problemText } from '../setup/common.js';
import { OnOfficePc } from './common.js';
import { ValueChart } from './ValueChart.js';

// docs/04 A8: one asset, its value over time up to an "as of" date, and Dispose, which the
// Proprietor approves (docs/03). The gain or loss shows before it is sent (rules §14).

export function AssetPage() {
  return <OnOfficePc>{(local) => <Asset local={local} />}</OnOfficePc>;
}

function Asset({ local }: { local: LocalData }) {
  const { id = '' } = useParams();
  const { person } = useSession();
  const role = person?.role ?? 'accountant';
  const { notify } = useMessages();
  const today = todayIso();
  const [asOf, setAsOf] = useState(today);
  const [opened, setOpened] = useState<'edit' | 'dispose' | null>(null);
  const read = useCallback(async () => {
    const [detail, accounts] = await Promise.all([
      assetDetail(local.db, id, asOf || today),
      loadAccounts(local.db),
    ]);
    return { detail, accounts };
  }, [local, id, asOf, today]);
  const { loaded, reload } = useLocalRead(local, read);
  const saved = (message: string) => {
    setOpened(null);
    notify(message);
    reload();
  };

  const back = (
    <Link to="/stock/assets" className="row muted back-link">
      <ChevronLeft className="icon" strokeWidth={1.5} aria-hidden />
      Assets
    </Link>
  );

  if (loaded.state === 'loading') {
    return (
      <div className="page">
        <Skeleton label="Loading the asset" lines={6} />
      </div>
    );
  }
  if (loaded.state === 'failed') {
    return (
      <div className="page">
        <ErrorState title="This asset could not be shown">
          This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
          Admin.
        </ErrorState>
      </div>
    );
  }
  const { detail, accounts } = loaded.data;
  if (detail === null) {
    return (
      <div className="page">
        <div className="page-head">
          <div className="stack">{back}</div>
        </div>
        <EmptyState title="Asset not found">
          This asset is not on this PC. It may have been added on another PC that has not synced
          yet.
        </EmptyState>
      </div>
    );
  }

  const { asset, series, disposal } = detail;
  const inUse = asset.status === 'in_use';
  const canDispose = inUse && !asset.disposalWaiting && canStart(role, 'asset.dispose');
  const canEdit = canStart(role, 'asset.edit');

  return (
    <div className="page money-page">
      <div className="page-head">
        <div className="stack money__title">
          {back}
          <h1>{asset.name}</h1>
          <p className="row">
            <span className="code">{asset.tagCode}</span>
            <span>{asset.category}</span>
            {!inUse && <StatusBadge status="reversed">Disposed</StatusBadge>}
            {asset.disposalWaiting && (
              <StatusBadge status="warning">Disposal waiting for the Proprietor</StatusBadge>
            )}
          </p>
        </div>
        <div className="row money__actions">
          {canEdit && (
            <Button variant="secondary" onClick={() => setOpened('edit')}>
              Edit details
            </Button>
          )}
          {canDispose && (
            <Button variant="primary" onClick={() => setOpened('dispose')}>
              Dispose
            </Button>
          )}
        </div>
      </div>

      <section className="money__part" aria-labelledby="value-heading">
        <div className="money__part-head money__part-head--action">
          <h2 id="value-heading">Value over time</h2>
          <Input
            label="As of"
            type="date"
            className="money__filter"
            min={asset.purchasedOn}
            value={asOf}
            onChange={(event) => setAsOf(event.target.value)}
          />
        </div>
        <p className="money__total">
          <span className="money">{naira(asset.valueKobo)}</span>
          <span className="money__total-label">on {formatDay(asOf || today)}</span>
        </p>
        {series.length === 0 ? (
          <p className="muted">It was bought after this date, so it has no value yet.</p>
        ) : (
          <ValueChart series={series} label={`Value of ${asset.name}`} />
        )}
      </section>

      <section className="money__part" aria-labelledby="details-heading">
        <h2 id="details-heading">Details</h2>
        <dl className="facts asset__facts">
          <dt>Bought</dt>
          <dd>{formatDay(asset.purchasedOn)}</dd>
          <dt>Cost</dt>
          <dd className="money">{naira(asset.costKobo)}</dd>
          {asset.depreciates ? (
            <>
              <dt>Value at the end of its life</dt>
              <dd className="money">{naira(asset.residualKobo)}</dd>
              <dt>Useful life</dt>
              <dd>{asset.usefulLifeYears} years</dd>
            </>
          ) : (
            <>
              <dt>Depreciation</dt>
              <dd>None: {asset.category.toLowerCase()} never loses value</dd>
            </>
          )}
          <dt>Location</dt>
          <dd>{asset.location ?? 'Not given'}</dd>
          <dt>Person responsible</dt>
          <dd>{asset.responsiblePerson ?? 'Not given'}</dd>
          <dt>Supplier</dt>
          <dd>{asset.supplier ?? 'Not given'}</dd>
          {asset.notes && (
            <>
              <dt>Notes</dt>
              <dd>{asset.notes}</dd>
            </>
          )}
        </dl>
      </section>

      {disposal !== null && (
        <section className="money__part" aria-labelledby="disposal-heading">
          <h2 id="disposal-heading">Disposed of</h2>
          <dl className="facts asset__facts">
            <dt>How</dt>
            <dd>{DISPOSAL_WORDS[disposal.kind as keyof typeof DISPOSAL_WORDS] ?? disposal.kind}</dd>
            <dt>On</dt>
            <dd>{formatDay(asset.disposedOn ?? '')}</dd>
            <dt>Value then</dt>
            <dd className="money">{naira(disposal.nbvKobo)}</dd>
            <dt>Money received</dt>
            <dd className="money">{naira(disposal.proceedsKobo)}</dd>
            <dt>{disposal.gainLossKobo < 0n ? 'Loss' : 'Gain'}</dt>
            <dd className="money">
              {naira(disposal.gainLossKobo < 0n ? -disposal.gainLossKobo : disposal.gainLossKobo)}
            </dd>
          </dl>
        </section>
      )}

      {opened === 'edit' && (
        <EditAssetDialog
          local={local}
          asset={asset}
          onClose={() => setOpened(null)}
          onSaved={saved}
        />
      )}
      {opened === 'dispose' && (
        <DisposeDialog
          local={local}
          asset={asset}
          accounts={accounts}
          onClose={() => setOpened(null)}
          onSaved={saved}
        />
      )}
    </div>
  );
}

/** The details that do not change its value (docs/06: only what changed is sent). */
function EditAssetDialog({
  local,
  asset,
  onClose,
  onSaved,
}: {
  local: LocalData;
  asset: AssetRow;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [values, setValues] = useState<Record<AssetEditField, string>>({
    name: asset.name,
    location: asset.location ?? '',
    responsiblePerson: asset.responsiblePerson ?? '',
    supplier: asset.supplier ?? '',
    notes: asset.notes ?? '',
  });
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const field = (key: AssetEditField, label: string, max: number) => (
    <Input
      label={label}
      value={values[key]}
      error={problems[key]}
      onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
      autoComplete="off"
      maxLength={max}
      autoFocus={key === 'name'}
    />
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (values.name.trim() === '') {
      setProblems({ name: 'Enter the asset name.' });
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const { changed } = await local.editAsset(asset.id, values);
      onSaved(changed === 0 ? 'Nothing was changed.' : `${values.name.trim()} saved.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Edit details" onClose={onClose}>
      <form ref={form} className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">
          The cost, date and useful life set its value, so they do not change here. If one is wrong,
          ask an Admin.
        </p>
        {field('name', 'Name', 120)}
        {field('location', 'Location', 80)}
        {field('responsiblePerson', 'Person responsible', 80)}
        {field('supplier', 'Supplier', 120)}
        {field('notes', 'Notes', 500)}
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

type Kind = (typeof DISPOSAL_KINDS)[number];

/** Rules §14: always a request; the gain or loss shows before it is sent. */
function DisposeDialog({
  local,
  asset,
  accounts,
  onClose,
  onSaved,
}: {
  local: LocalData;
  asset: AssetRow;
  accounts: readonly { id: string; name: string }[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const [kind, setKind] = useState<Kind>('sold');
  const [disposedOn, setDisposedOn] = useState(today);
  const [proceeds, setProceeds] = useState('');
  const [accountId, setAccountId] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const sold = kind === 'sold';
  const typed = sold ? readAmount(proceeds, { allowZero: true }) : { kobo: 0n };
  const proceedsKobo = 'kobo' in typed ? typed.kobo : null;
  const dateOk = disposedOn !== '' && disposedOn >= asset.purchasedOn && disposedOn <= today;
  const preview =
    dateOk && proceedsKobo !== null ? disposalPreview(asset, disposedOn, proceedsKobo) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (disposedOn === '') found.disposedOn = 'Enter the date.';
    else if (disposedOn > today) found.disposedOn = 'The date cannot be after today.';
    else if (disposedOn < asset.purchasedOn) {
      found.disposedOn = `It was bought on ${formatDay(asset.purchasedOn)}. Enter a later date.`;
    }
    if (sold && 'problem' in typed) found.proceeds = typed.problem;
    if (sold && proceedsKobo !== null && proceedsKobo > 0n && accountId === '') {
      found.account = 'Choose the account the money went into.';
    }
    if (reason.trim() === '') found.reason = 'Say why, for the Proprietor.';
    setProblems(found);
    if (Object.keys(found).length > 0 || proceedsKobo === null) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      await local.disposeAsset({
        assetId: asset.id,
        disposedOn,
        kind,
        proceedsKobo,
        moneyAccountId: sold && proceedsKobo > 0n ? accountId : null,
        reason: reason.trim(),
      });
      onSaved(`Disposing of ${asset.name} sent to the Proprietor for approval.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={`Dispose of ${asset.name}`} onClose={onClose}>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <p>
          The Proprietor approves every disposal. Until then {asset.tagCode} stays on the register.
        </p>
        <Select
          label="What happened"
          value={kind}
          options={DISPOSAL_KINDS.map((value) => ({ value, label: DISPOSAL_WORDS[value] }))}
          onChange={(event) => setKind(event.target.value as Kind)}
          autoFocus
        />
        <Input
          label="Date"
          type="date"
          min={asset.purchasedOn}
          max={today}
          value={disposedOn}
          error={problems.disposedOn}
          onChange={(event) => setDisposedOn(event.target.value)}
        />
        {sold && (
          <>
            <Input
              label="Sold for (₦)"
              inputMode="decimal"
              value={proceeds}
              error={problems.proceeds}
              onChange={(event) => setProceeds(event.target.value)}
              autoComplete="off"
            />
            <Select
              label="Received into"
              value={accountId}
              error={problems.account}
              help="The money is recorded there once the Proprietor approves."
              options={[
                { value: '', label: 'Choose the account' },
                ...accounts.map((account) => ({ value: account.id, label: account.name })),
              ]}
              onChange={(event) => setAccountId(event.target.value)}
            />
          </>
        )}
        <Input
          label="Reason"
          value={reason}
          error={problems.reason}
          onChange={(event) => setReason(event.target.value)}
          autoComplete="off"
          maxLength={300}
        />
        {preview !== null && (
          <dl className="facts money__summary" aria-live="polite">
            <dt>Value on {formatDay(disposedOn)}</dt>
            <dd className="money">{naira(preview.nbvKobo)}</dd>
            <dt>{sold ? 'Sold for' : 'Money received'}</dt>
            <dd className="money">{naira(proceedsKobo ?? 0n)}</dd>
            <dt className="money__summary-total">
              {preview.gainLossKobo < 0n ? 'Loss on disposal' : 'Gain on disposal'}
            </dt>
            <dd className="money money__summary-total">
              {naira(preview.gainLossKobo < 0n ? -preview.gainLossKobo : preview.gainLossKobo)}
            </dd>
          </dl>
        )}
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Sending…">
            Send for approval
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
