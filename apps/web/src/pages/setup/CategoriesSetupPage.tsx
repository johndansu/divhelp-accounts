import type { CategoryList } from '@divhelp/shared';
import { useCallback, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
import { Button, Dialog, ErrorState, Input, Skeleton, Table, useMessages } from '../../ui/index.js';
import { Check, FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "Expense and income categories" (John, 10 Dec 2026). What Record expense and
// Record other income offer. Miscellaneous is in both lists from the start. Categories for
// assets come from Asset categories and are not listed here.

interface Category {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly uses: number;
  readonly miscellaneous: boolean;
}

type Lists = Readonly<Record<CategoryList, readonly Category[]>>;

const LISTS: readonly { list: CategoryList; heading: string; uses: string; example: string }[] = [
  { list: 'expense', heading: 'Expense categories', uses: 'Expenses', example: 'Generator fuel' },
  { list: 'income', heading: 'Income categories', uses: 'Entries', example: 'Hall hire' },
];

type Editing = { list: CategoryList; category: Category | null };

export function CategoriesSetupPage() {
  const load = useCallback(() => api<Lists>('/categories/setup'), []);
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<Editing | null>(null);
  const { notify } = useMessages();

  return (
    <div className="page">
      <SetupHead
        title="Expense and income categories"
        intro="What Record expense and Record other income offer. A category no longer wanted is taken out of use; what was filed under it keeps it."
        action={
          <Button variant="primary" onClick={() => setEditing({ list: 'expense', category: null })}>
            Add category
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="Categories could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading categories" lines={6} />
      ) : (
        LISTS.map(({ list, heading, uses }) => (
          // The table names the list for screen readers; a named section too would say it twice.
          <section key={list} className="stack">
            <h2>{heading}</h2>
            <Table
              caption={heading}
              hideCaption
              rows={data[list]}
              rowKey={(category) => category.id}
              empty="None yet. Add the first one."
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  sortValue: (category) => category.name,
                  cell: (category) =>
                    category.miscellaneous ? (
                      <>
                        {category.name} <span className="muted">Always there</span>
                      </>
                    ) : (
                      category.name
                    ),
                },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (category) => (category.isActive ? 'In use' : 'Not in use'),
                },
                {
                  key: 'uses',
                  header: uses,
                  sortValue: (category) => category.uses,
                  money: true,
                  cell: (category) => category.uses.toLocaleString('en-NG'),
                },
                {
                  key: 'change',
                  header: 'Change',
                  cell: (category) => (
                    <Button variant="quiet" onClick={() => setEditing({ list, category })}>
                      Change<span className="visually-hidden"> {category.name}</span>
                    </Button>
                  ),
                },
              ]}
            />
          </section>
        ))
      )}
      {editing !== null && (
        <CategoryDialog
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            notify(message);
            reload();
          }}
        />
      )}
    </div>
  );
}

function CategoryDialog({
  editing,
  onClose,
  onSaved,
}: {
  editing: Editing;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { category } = editing;
  const [list, setList] = useState<CategoryList>(editing.list);
  const [name, setName] = useState(category?.name ?? '');
  const [inUse, setInUse] = useState(category?.isActive ?? true);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const example = LISTS.find((item) => item.list === list)?.example ?? '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (name.trim() === '') {
      setProblems({ name: `Enter the category name, like ${example}.` });
      return;
    }
    const body = { name: name.trim(), isActive: inUse };
    setBusy(true);
    try {
      if (category === null) await api('/categories', { list, ...body });
      else await apiPut(`/categories/${list}/${category.id}`, body);
      onSaved(`${body.name} saved. The office PCs get it at their next sync.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog
      open
      title={category === null ? 'Add category' : `Change ${category.name}`}
      onClose={onClose}
    >
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {category === null && (
          <fieldset className="choices">
            <legend>List</legend>
            {LISTS.map((item) => (
              <label key={item.list} className="choice">
                <input
                  type="radio"
                  name="category-list"
                  checked={list === item.list}
                  onChange={() => setList(item.list)}
                />
                {item.list === 'expense' ? 'Expense (money out)' : 'Income (money in)'}
              </label>
            ))}
          </fieldset>
        )}
        <Input
          label="Name"
          value={name}
          error={problems.name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          maxLength={60}
          autoFocus
        />
        <Check
          label="In use"
          help={
            category === null
              ? 'Untick to add it without offering it yet.'
              : 'Untick to stop offering it. What was filed under it keeps it.'
          }
          checked={inUse}
          onChange={setInUse}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            {category === null ? 'Add category' : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
