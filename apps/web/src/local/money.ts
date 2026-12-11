import {
  accountBalance,
  buildTransfer,
  canEditReconciliation,
  checkReconciliation,
  checkStatementMatch,
  linesToImport,
  monthBounds,
  normalizeReference,
  reconciliationDifference,
  statementLineKey,
  suggestMatch,
  sumKobo,
  type CashMovement,
  type CategoryHint,
  type MatchCandidate,
  type MatchSource,
  type StudentCandidate,
  type Suggestion,
} from '@divhelp/accounting';
import {
  importStatementPayload,
  matchStatementLinePayload,
  newId,
  recordExpensePayload,
  recordIncomePayload,
  recordTransferPayload,
  saveReconciliationPayload,
  skipStatementLinePayload,
  type ColumnRole,
  type ReadLine,
} from '@divhelp/shared';
import { wholeNumber, type LocalDb, type Row, type SqlValue, type Statement } from './db.js';
import { checkAccountOpened, queueEntry, SaveRefused, type Saver } from './payments.js';
import { insertRow, readMeta, utcText, writeMeta } from './schema.js';
import { assetRow, nextTag } from './stock.js';
import { className, fullName } from './students.js';

// The Money screens (docs/04 A6) from this PC's copy, and every money save, offline (John,
// 5 Dec 2026). Figures come from packages/accounting; nothing here adds money up its own way.

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));
const kobo = (value: SqlValue | undefined): bigint => wholeNumber(value ?? 0);

async function ready(db: LocalDb): Promise<void> {
  if ((await readMeta(db, 'ready')) !== '1') {
    throw new SaveRefused(
      'not_ready',
      'This PC is still getting its first copy of the records. Connect to the internet.',
    );
  }
}

const stamp = (saver: Saver, madeAt: Date) => ({
  created_at: utcText(madeAt),
  updated_at: utcText(madeAt),
  created_by: saver.userId,
  device_id: saver.deviceId,
  version: 1,
});

// --- Accounts and their balances ----------------------------------------------------------

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'bank' | 'cash';
  readonly bankName: string;
  readonly last4: string;
  readonly openingKobo: bigint;
  readonly openingOn: string;
}

export async function accounts(db: LocalDb): Promise<AccountRow[]> {
  const rows = await db.all(
    `SELECT id, name, kind, bank_name, account_number_last4, opening_balance_kobo, opening_on
       FROM money_accounts WHERE is_active = 1 ORDER BY kind, name`,
  );
  return rows.map((row) => ({
    id: text(row.id),
    name: text(row.name),
    kind: text(row.kind) === 'cash' ? 'cash' : 'bank',
    bankName: text(row.bank_name),
    last4: text(row.account_number_last4),
    openingKobo: kobo(row.opening_balance_kobo),
    openingOn: text(row.opening_on),
  }));
}

async function movements(db: LocalDb, accountId?: string): Promise<CashMovement[]> {
  const rows = await db.all(
    `SELECT money_account_id, direction, amount_kobo, posted_on, source_type FROM cash_movements
      ${accountId === undefined ? '' : 'WHERE money_account_id = ?'}`,
    accountId === undefined ? [] : [accountId],
  );
  return rows.map((row) => ({
    moneyAccountId: text(row.money_account_id),
    direction: text(row.direction) === 'out' ? 'out' : 'in',
    amountKobo: kobo(row.amount_kobo),
    postedOn: text(row.posted_on),
    sourceType: text(row.source_type) as CashMovement['sourceType'],
  }));
}

const dayBefore = (iso: string): string => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
};

export interface CashPositionRow {
  readonly account: AccountRow;
  readonly startKobo: bigint;
  readonly inKobo: bigint;
  readonly outKobo: bigint;
  readonly nowKobo: bigint;
}

export interface CashPosition {
  readonly rows: readonly CashPositionRow[];
  readonly totals: { startKobo: bigint; inKobo: bigint; outKobo: bigint; nowKobo: bigint };
}

/**
 * docs/04 A6 Cash position: each account's balance at the start of the month, what came in and
 * went out since (transfers too: they move this account), and its balance now (rules §10).
 */
export async function cashPosition(db: LocalDb, today: string): Promise<CashPosition> {
  const all = await movements(db);
  const { first } = monthBounds(today.slice(0, 7));
  const rows = (await accounts(db)).map((account) => {
    const own = all.filter((movement) => movement.moneyAccountId === account.id);
    const balance = (asOf?: string) =>
      accountBalance({
        openingKobo: account.openingKobo,
        openingOn: account.openingOn,
        movements: own,
        asOf,
      });
    const thisMonth = own.filter((m) => m.postedOn >= first && m.postedOn >= account.openingOn);
    const total = (direction: 'in' | 'out') =>
      sumKobo(thisMonth.filter((m) => m.direction === direction).map((m) => m.amountKobo));
    const startKobo = first <= account.openingOn ? account.openingKobo : balance(dayBefore(first));
    return { account, startKobo, inKobo: total('in'), outKobo: total('out'), nowKobo: balance() };
  });
  const sum = (pick: (row: CashPositionRow) => bigint) => sumKobo(rows.map(pick));
  return {
    rows,
    totals: {
      startKobo: sum((row) => row.startKobo),
      inKobo: sum((row) => row.inKobo),
      outKobo: sum((row) => row.outKobo),
      nowKobo: sum((row) => row.nowKobo),
    },
  };
}

/** An account's balance at the end of a day, by the rules (§10). */
export async function balanceOn(db: LocalDb, accountId: string, asOf: string): Promise<bigint> {
  const account = (await accounts(db)).find((candidate) => candidate.id === accountId);
  if (account === undefined) throw new SaveRefused('no_account', 'This account is not on this PC.');
  return accountBalance({
    openingKobo: account.openingKobo,
    openingOn: account.openingOn,
    movements: await movements(db, accountId),
    asOf,
  });
}

// --- The cash book --------------------------------------------------------------------------

export interface CashBookRow {
  readonly id: string;
  readonly postedOn: string;
  /** A receipt number or a bank reference, shown in mono. */
  readonly reference: string;
  readonly description: string;
  /** The expense or income category, for the Expenses and Other income tabs. */
  readonly category: string;
  /** Who was paid, or who paid. */
  readonly party: string;
  readonly details: string;
  readonly accountId: string;
  readonly account: string;
  readonly enteredBy: string;
  readonly direction: 'in' | 'out';
  readonly amountKobo: bigint;
  readonly reversed: boolean;
  readonly sourceType: string;
  readonly sourceId: string;
}

export interface CashBookFilter {
  readonly direction?: 'in' | 'out' | null;
  readonly accountId?: string | null;
  readonly sourceType?: string | null;
  readonly categoryId?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly limit?: number;
}

/**
 * docs/04 A6 Recent transactions: every movement, newest first. A reversed record is shown
 * struck through; the reversing movement itself is not listed again.
 */
export async function cashBook(db: LocalDb, filter: CashBookFilter = {}): Promise<CashBookRow[]> {
  const where = ['m.reverses_movement_id IS NULL'];
  const params: SqlValue[] = [];
  if (filter.direction) {
    where.push('m.direction = ?');
    params.push(filter.direction);
  }
  if (filter.accountId) {
    where.push('m.money_account_id = ?');
    params.push(filter.accountId);
  }
  if (filter.sourceType) {
    where.push('m.source_type = ?');
    params.push(filter.sourceType);
  }
  if (filter.categoryId) {
    where.push('(e.category_id = ? OR i.category_id = ?)');
    params.push(filter.categoryId, filter.categoryId);
  }
  if (filter.from) {
    where.push('m.posted_on >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    where.push('m.posted_on <= ?');
    params.push(filter.to);
  }
  params.push(filter.limit ?? 100);
  const rows = await db.all(
    `SELECT m.id, m.posted_on, m.direction, m.amount_kobo, m.source_type, m.source_id, m.transfer_id,
            m.money_account_id, a.name AS account, u.full_name AS entered_by,
            EXISTS (SELECT 1 FROM cash_movements r WHERE r.reverses_movement_id = m.id) AS reversed,
            p.receipt_no, p.reference AS payment_reference, p.payer_name,
            s.first_name, s.middle_name, s.last_name, c.name AS class_name, c.arm,
            ec.name AS expense_category, e.payee, e.description AS expense_description,
            ic.name AS income_category, i.payer, i.description AS income_description,
            si.name AS stock_item, sm.qty AS stock_qty, sm.supplier AS stock_supplier,
            da.name AS disposed_asset,
            (SELECT oa.name FROM cash_movements o JOIN money_accounts oa ON oa.id = o.money_account_id
              WHERE o.transfer_id = m.transfer_id AND o.id <> m.id LIMIT 1) AS other_account
       FROM cash_movements m
       LEFT JOIN money_accounts a ON a.id = m.money_account_id
       LEFT JOIN users u ON u.id = m.created_by
       LEFT JOIN payments p ON m.source_type = 'payment' AND p.id = m.source_id
       LEFT JOIN students s ON s.id = p.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN expenses e ON m.source_type IN ('expense', 'asset_purchase') AND e.id = m.source_id
       LEFT JOIN expense_categories ec ON ec.id = e.category_id
       LEFT JOIN other_income i ON m.source_type = 'other_income' AND i.id = m.source_id
       LEFT JOIN income_categories ic ON ic.id = i.category_id
       LEFT JOIN stock_movements sm ON m.source_type = 'stock_purchase' AND sm.id = m.source_id
       LEFT JOIN inventory_items si ON si.id = sm.item_id
       LEFT JOIN asset_disposals d ON m.source_type = 'asset_disposal' AND d.id = m.source_id
       LEFT JOIN assets da ON da.id = d.asset_id
      WHERE ${where.join(' AND ')}
      ORDER BY m.posted_on DESC, m.created_at DESC, m.id DESC
      LIMIT ?`,
    params,
  );
  return rows.map((row) => ({
    id: text(row.id),
    postedOn: text(row.posted_on),
    reference: text(row.receipt_no) || text(row.payment_reference),
    description: describe(row),
    category: text(row.expense_category) || text(row.income_category),
    party:
      text(row.source_type) === 'payment'
        ? fullName(row)
        : text(row.payee) || text(row.payer) || text(row.payer_name),
    details: text(row.expense_description) || text(row.income_description),
    accountId: text(row.money_account_id),
    account: text(row.account),
    enteredBy: text(row.entered_by),
    direction: text(row.direction) === 'out' ? 'out' : 'in',
    amountKobo: kobo(row.amount_kobo),
    reversed: Number(row.reversed ?? 0) === 1,
    sourceType: text(row.source_type),
    sourceId: text(row.source_type) === 'transfer' ? text(row.id) : text(row.source_id),
  }));
}

function describe(row: Row): string {
  const join = (...parts: (SqlValue | undefined)[]) => parts.map(text).filter(Boolean).join(', ');
  switch (text(row.source_type)) {
    case 'payment': {
      const name = fullName(row);
      const klass = className(row.class_name, row.arm);
      return name === '' ? 'Fee payment' : `Fees: ${name}${klass === '' ? '' : ` (${klass})`}`;
    }
    case 'expense':
      return join(row.expense_category, row.payee, row.expense_description) || 'Expense';
    case 'other_income':
      return join(row.income_category, row.payer, row.income_description) || 'Other income';
    case 'transfer':
      return text(row.direction) === 'out'
        ? `Transfer to ${text(row.other_account) || 'another account'}`
        : `Transfer from ${text(row.other_account) || 'another account'}`;
    case 'payroll':
      return 'Salaries';
    case 'refund':
      return 'Refund';
    case 'stock_purchase': {
      const what = row.stock_item == null ? '' : `${text(row.stock_item)} × ${text(row.stock_qty)}`;
      return `Stock bought${what === '' ? '' : `: ${join(what, row.stock_supplier)}`}`;
    }
    case 'asset_disposal':
      return `Asset sold${row.disposed_asset == null ? '' : `: ${text(row.disposed_asset)}`}`;
    default: {
      const what = join(row.payee, row.expense_description);
      return `Asset bought${what === '' ? '' : `: ${what}`}`;
    }
  }
}

// --- Categories -----------------------------------------------------------------------------

export interface Category {
  readonly id: string;
  readonly name: string;
}

export async function expenseCategories(db: LocalDb): Promise<Category[]> {
  const rows = await db.all(
    `SELECT id, name FROM expense_categories WHERE is_active = 1 AND is_capital = 0 ORDER BY name`,
  );
  return rows.map((row) => ({ id: text(row.id), name: text(row.name) }));
}

export async function incomeCategories(db: LocalDb): Promise<Category[]> {
  const rows = await db.all(
    `SELECT id, name FROM income_categories WHERE is_active = 1 ORDER BY name`,
  );
  return rows.map((row) => ({ id: text(row.id), name: text(row.name) }));
}

// --- Saving expenses, income and transfers ---------------------------------------------------

export interface ExpenseInput {
  /** A running-cost category. Ignored for an asset, which goes under its own (rules §12). */
  readonly categoryId: string;
  readonly moneyAccountId: string;
  readonly amountKobo: bigint;
  readonly postedOn: string;
  readonly payee: string;
  readonly description: string;
  /** "This is an asset" (docs/04 A6): the asset it puts on the register. */
  readonly asset?: ExpenseAssetInput | null;
}

export interface ExpenseAssetInput {
  /** The asset category, such as Generators. */
  readonly categoryId: string;
  readonly name: string;
  readonly residualKobo: bigint;
  readonly usefulLifeYears: number;
  readonly location: string;
  readonly responsiblePerson: string;
}

/** The capital category an asset category's purchases are filed under (rules §12). */
async function capitalCategoryFor(db: LocalDb, assetCategoryId: string): Promise<string> {
  const [row] = await db.all(
    `SELECT id FROM expense_categories
      WHERE is_capital = 1 AND is_active = 1 AND asset_category_id = ? LIMIT 1`,
    [assetCategoryId],
  );
  if (row === undefined) {
    throw new SaveRefused(
      'no_capital_category',
      'This asset category is not ready for expenses yet. Ask an Admin to save it again in Setup.',
    );
  }
  return text(row.id);
}

/** Rules §10: an expense and its money out, saved here and queued (docs/06 §3). */
export async function recordExpense(
  db: LocalDb,
  input: ExpenseInput,
  saver: Saver,
  now: Date,
): Promise<{ expenseId: string; queueId: string; tagCode: string | null }> {
  await ready(db);
  await checkAccountOpened(db, input.moneyAccountId, input.postedOn);
  const asset = input.asset ?? null;
  if (asset !== null && asset.residualKobo > input.amountKobo) {
    throw new SaveRefused('residual', 'The value at the end cannot be more than the amount paid.');
  }
  const payload = recordExpensePayload.parse({
    expenseId: newId(),
    cashMovementId: newId(),
    categoryId: asset === null ? input.categoryId : await capitalCategoryFor(db, asset.categoryId),
    moneyAccountId: input.moneyAccountId,
    amountKobo: positive(input.amountKobo),
    postedOn: input.postedOn,
    payee: input.payee,
    description: input.description,
    asset:
      asset === null
        ? null
        : {
            assetId: newId(),
            tagCode: await nextTag(db, asset.categoryId),
            categoryId: asset.categoryId,
            residualKobo: asset.residualKobo.toString(),
            usefulLifeYears: asset.usefulLifeYears,
            name: asset.name,
            location: asset.location,
            responsiblePerson: asset.responsiblePerson,
          },
  });
  const queued = queueEntry({
    action: 'expense.record',
    payload,
    saver,
    madeAt: now,
    creates: [
      payload.expenseId,
      payload.cashMovementId,
      ...(payload.asset === null ? [] : [payload.asset.assetId]),
    ],
    uses: [],
  });
  const who = stamp(saver, now);
  const assetRows: Statement[] =
    payload.asset === null
      ? []
      : [
          assetRow(
            {
              ...payload.asset,
              purchasedOn: payload.postedOn,
              costKobo: payload.amountKobo,
              supplier: payload.payee,
              notes: payload.description,
            },
            who,
            payload.expenseId,
          ),
        ];
  await db.batch([
    insertRow('expenses', {
      id: payload.expenseId,
      ...who,
      category_id: payload.categoryId,
      amount_kobo: BigInt(payload.amountKobo),
      posted_on: payload.postedOn,
      money_account_id: payload.moneyAccountId,
      payee: payload.payee,
      description: payload.description,
      asset_id: payload.asset?.assetId ?? null,
    }),
    ...assetRows,
    insertRow('cash_movements', {
      id: payload.cashMovementId,
      ...who,
      money_account_id: payload.moneyAccountId,
      direction: 'out',
      amount_kobo: BigInt(payload.amountKobo),
      posted_on: payload.postedOn,
      source_type: payload.asset === null ? 'expense' : 'asset_purchase',
      source_id: payload.expenseId,
    }),
    queued.statement,
  ]);
  return {
    expenseId: payload.expenseId,
    queueId: queued.id,
    tagCode: payload.asset?.tagCode ?? null,
  };
}

export interface IncomeInput {
  readonly categoryId: string;
  readonly moneyAccountId: string;
  readonly amountKobo: bigint;
  readonly postedOn: string;
  readonly payer: string;
  readonly description: string;
}

/** Rules §10: other income and its money in. */
export async function recordIncome(
  db: LocalDb,
  input: IncomeInput,
  saver: Saver,
  now: Date,
): Promise<{ incomeId: string; queueId: string }> {
  await ready(db);
  await checkAccountOpened(db, input.moneyAccountId, input.postedOn);
  const payload = recordIncomePayload.parse({
    incomeId: newId(),
    cashMovementId: newId(),
    categoryId: input.categoryId,
    moneyAccountId: input.moneyAccountId,
    amountKobo: positive(input.amountKobo),
    postedOn: input.postedOn,
    payer: input.payer,
    description: input.description,
  });
  const queued = queueEntry({
    action: 'income.record',
    payload,
    saver,
    madeAt: now,
    creates: [payload.incomeId, payload.cashMovementId],
    uses: [],
  });
  const who = stamp(saver, now);
  await db.batch([
    insertRow('other_income', {
      id: payload.incomeId,
      ...who,
      category_id: payload.categoryId,
      amount_kobo: BigInt(payload.amountKobo),
      posted_on: payload.postedOn,
      money_account_id: payload.moneyAccountId,
      payer: payload.payer,
      description: payload.description,
    }),
    insertRow('cash_movements', {
      id: payload.cashMovementId,
      ...who,
      money_account_id: payload.moneyAccountId,
      direction: 'in',
      amount_kobo: BigInt(payload.amountKobo),
      posted_on: payload.postedOn,
      source_type: 'other_income',
      source_id: payload.incomeId,
    }),
    queued.statement,
  ]);
  return { incomeId: payload.incomeId, queueId: queued.id };
}

export interface TransferInput {
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amountKobo: bigint;
  readonly postedOn: string;
}

/** Rules §10: one movement out, one in, linked; neither income nor expense. */
export async function recordTransfer(
  db: LocalDb,
  input: TransferInput,
  saver: Saver,
  now: Date,
): Promise<{ transferId: string; inMovementId: string; outMovementId: string; queueId: string }> {
  await ready(db);
  const transferId = newId();
  const built = buildTransfer({ ...input, transferId });
  if (!built.ok) throw new SaveRefused(built.refusal.code, built.refusal.message);
  await checkAccountOpened(db, input.fromAccountId, input.postedOn);
  await checkAccountOpened(db, input.toAccountId, input.postedOn);
  const payload = recordTransferPayload.parse({
    transferId,
    outMovementId: newId(),
    inMovementId: newId(),
    fromAccountId: input.fromAccountId,
    toAccountId: input.toAccountId,
    amountKobo: input.amountKobo.toString(),
    postedOn: input.postedOn,
  });
  const queued = queueEntry({
    action: 'transfer.record',
    payload,
    saver,
    madeAt: now,
    creates: [payload.outMovementId, payload.inMovementId],
    uses: [],
  });
  const who = stamp(saver, now);
  const [out, into] = built.value;
  await db.batch([
    ...[
      [out, payload.outMovementId],
      [into, payload.inMovementId],
    ].map(([side, id]) => {
      const movement = side as CashMovement;
      return insertRow('cash_movements', {
        id: id as string,
        ...who,
        money_account_id: movement.moneyAccountId,
        direction: movement.direction,
        amount_kobo: movement.amountKobo,
        posted_on: movement.postedOn,
        source_type: 'transfer',
        transfer_id: transferId,
      });
    }),
    queued.statement,
  ]);
  return {
    transferId,
    outMovementId: payload.outMovementId,
    inMovementId: payload.inMovementId,
    queueId: queued.id,
  };
}

function positive(amount: bigint): string {
  if (amount <= 0n) throw new SaveRefused('amount_not_positive', 'Enter an amount above ₦0.');
  return amount.toString();
}

// --- Bank statements ------------------------------------------------------------------------

/** The columns chosen for an account's statements, remembered on this PC by header name. */
export async function rememberedColumns(
  db: LocalDb,
  accountId: string,
): Promise<Partial<Record<ColumnRole, string>> | null> {
  const stored = await readMeta(db, `statement_columns_${accountId}`);
  return stored === null ? null : (JSON.parse(stored) as Partial<Record<ColumnRole, string>>);
}

export async function rememberColumns(
  db: LocalDb,
  accountId: string,
  names: Partial<Record<ColumnRole, string>>,
): Promise<void> {
  await db.batch([writeMeta(`statement_columns_${accountId}`, JSON.stringify(names))]);
}

/**
 * Rules §10: lines this PC already holds for the account (an overlapping statement) are left
 * out; the rest are saved as a checklist and queued. They change no balance.
 */
export async function importStatement(
  db: LocalDb,
  input: { moneyAccountId: string; fileName: string; lines: readonly ReadLine[] },
  saver: Saver,
  now: Date,
): Promise<{ imported: number; alreadyHeld: number; queueId: string | null }> {
  await ready(db);
  const [account] = await db.all(`SELECT kind FROM money_accounts WHERE id = ?`, [
    input.moneyAccountId,
  ]);
  if (text(account?.kind) !== 'bank') {
    throw new SaveRefused('not_bank', 'Statements are imported for bank accounts only.');
  }
  if (input.lines.length === 0) {
    throw new SaveRefused('no_lines', 'The file has no transaction lines to import.');
  }
  const held = await db.all(
    `SELECT posted_on, direction, amount_kobo, reference, narration FROM bank_statement_lines
      WHERE money_account_id = ?`,
    [input.moneyAccountId],
  );
  const heldKeys = held.map((row) =>
    statementLineKey({
      moneyAccountId: input.moneyAccountId,
      postedOn: text(row.posted_on),
      direction: text(row.direction) === 'out' ? 'out' : 'in',
      amountKobo: kobo(row.amount_kobo),
      reference: text(row.reference),
      narration: text(row.narration),
    }),
  );
  const fresh = linesToImport(
    heldKeys,
    input.lines.map((line) => ({ ...line, moneyAccountId: input.moneyAccountId })),
  );
  const alreadyHeld = input.lines.length - fresh.length;
  if (fresh.length === 0) return { imported: 0, alreadyHeld, queueId: null };

  const payload = importStatementPayload.parse({
    importId: newId(),
    moneyAccountId: input.moneyAccountId,
    fileName: input.fileName,
    lines: fresh.map((line) => ({
      lineId: newId(),
      postedOn: line.postedOn,
      narration: line.narration.slice(0, 500),
      reference: line.reference.slice(0, 100),
      direction: line.direction,
      amountKobo: line.amountKobo.toString(),
    })),
  });
  const dates = payload.lines.map((line) => line.postedOn).sort();
  const queued = queueEntry({
    action: 'statement.import',
    payload,
    saver,
    madeAt: now,
    creates: [payload.importId, ...payload.lines.map((line) => line.lineId)],
    uses: [],
  });
  const who = stamp(saver, now);
  await db.batch([
    insertRow('bank_statement_imports', {
      id: payload.importId,
      ...who,
      money_account_id: payload.moneyAccountId,
      file_name: payload.fileName,
      statement_from: dates[0] as string,
      statement_to: dates.at(-1) as string,
      line_count: payload.lines.length,
      imported_at: utcText(now),
      imported_by: saver.userId,
    }),
    ...payload.lines.map((line) =>
      insertRow('bank_statement_lines', {
        id: line.lineId,
        ...who,
        import_id: payload.importId,
        money_account_id: payload.moneyAccountId,
        posted_on: line.postedOn,
        narration: line.narration === '' ? null : line.narration,
        reference: line.reference === '' ? null : line.reference,
        reference_normalized: line.reference === '' ? null : normalizeReference(line.reference),
        direction: line.direction,
        amount_kobo: BigInt(line.amountKobo),
        // The server stores its own hash; this PC compares whole keys instead.
        line_fingerprint: '',
        status: 'unmatched',
      }),
    ),
    queued.statement,
  ]);
  return { imported: payload.lines.length, alreadyHeld, queueId: queued.id };
}

export interface StatementLineRow {
  readonly id: string;
  readonly accountId: string;
  readonly account: string;
  readonly postedOn: string;
  readonly narration: string;
  readonly reference: string;
  readonly direction: 'in' | 'out';
  readonly amountKobo: bigint;
}

export interface SuggestedMatch {
  readonly suggestion: Suggestion;
  /** In words, for the table: "Receipt A-000123, Chidera Okafor". */
  readonly label: string;
  /** For a new payment: the student, and what they owe now (the brief asks to show it). */
  readonly student?: { readonly name: string; readonly balanceKobo: bigint };
}

export interface LineToMatch extends StatementLineRow {
  readonly suggested: SuggestedMatch | null;
}

const lineRow = (row: Row): StatementLineRow => ({
  id: text(row.id),
  accountId: text(row.money_account_id),
  account: text(row.account),
  postedOn: text(row.posted_on),
  narration: text(row.narration),
  reference: text(row.reference),
  direction: text(row.direction) === 'out' ? 'out' : 'in',
  amountKobo: kobo(row.amount_kobo),
});

/** A record that could be matched: on the account, not matched yet, not reversed. */
export interface Candidate extends MatchCandidate {
  readonly label: string;
}

/** Every record not yet matched to a line and not reversed, with its words for the screen. */
async function candidates(db: LocalDb, accountId?: string): Promise<Candidate[]> {
  const rows = await db.all(
    `SELECT m.id, m.money_account_id, m.direction, m.amount_kobo, m.posted_on, m.source_type,
            m.source_id, p.reference, p.receipt_no, s.first_name, s.middle_name, s.last_name,
            ec.name AS expense_category, e.payee, ic.name AS income_category, i.payer,
            (SELECT oa.name FROM cash_movements o JOIN money_accounts oa ON oa.id = o.money_account_id
              WHERE o.transfer_id = m.transfer_id AND o.id <> m.id LIMIT 1) AS other_account
       FROM cash_movements m
       LEFT JOIN payments p ON m.source_type = 'payment' AND p.id = m.source_id
       LEFT JOIN students s ON s.id = p.student_id
       LEFT JOIN expenses e ON m.source_type = 'expense' AND e.id = m.source_id
       LEFT JOIN expense_categories ec ON ec.id = e.category_id
       LEFT JOIN other_income i ON m.source_type = 'other_income' AND i.id = m.source_id
       LEFT JOIN income_categories ic ON ic.id = i.category_id
      WHERE m.reverses_movement_id IS NULL
        AND m.source_type IN ('payment', 'other_income', 'expense', 'transfer', 'payroll', 'refund')
        AND NOT EXISTS (SELECT 1 FROM cash_movements r WHERE r.reverses_movement_id = m.id)
        AND NOT EXISTS (
          SELECT 1 FROM bank_statement_matches x JOIN bank_statement_lines l ON l.id = x.statement_line_id
           WHERE l.status = 'matched' AND x.source_type = m.source_type
             AND x.source_id = CASE WHEN m.source_type = 'transfer' THEN m.id ELSE m.source_id END)
        ${accountId === undefined ? '' : 'AND m.money_account_id = ?'}`,
    accountId === undefined ? [] : [accountId],
  );
  return rows.map((row) => {
    const sourceType = text(row.source_type) as MatchSource;
    const amount = kobo(row.amount_kobo);
    let label: string;
    if (sourceType === 'payment') {
      label = `Receipt ${text(row.receipt_no)}, ${fullName(row) || 'a student'}`;
    } else if (sourceType === 'expense') {
      label = ['Expense', text(row.expense_category), text(row.payee)].filter(Boolean).join(': ');
    } else if (sourceType === 'other_income') {
      label = ['Income', text(row.income_category), text(row.payer)].filter(Boolean).join(': ');
    } else if (sourceType === 'transfer') {
      label =
        text(row.direction) === 'in'
          ? `Transfer from ${text(row.other_account)}`
          : `Transfer to ${text(row.other_account)}`;
    } else {
      label = sourceType === 'payroll' ? 'Salaries' : 'Refund';
    }
    return {
      sourceType,
      // A transfer is matched side by side: the movement on this account (rules §10).
      sourceId: sourceType === 'transfer' ? text(row.id) : text(row.source_id),
      moneyAccountId: text(row.money_account_id),
      direction: text(row.direction) === 'out' ? 'out' : 'in',
      amountKobo: amount,
      postedOn: text(row.posted_on),
      reference: row.reference == null ? null : text(row.reference),
      label,
    };
  });
}

async function studentCandidates(
  db: LocalDb,
): Promise<(StudentCandidate & { label: string; name: string; balanceKobo: bigint })[]> {
  const rows = await db.all(
    `SELECT s.id, s.admission_no, s.first_name, s.middle_name, s.last_name, s.balance_kobo,
            (SELECT group_concat(g.full_name, '|') FROM student_guardians sg
               JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = s.id) AS guardians
       FROM students s WHERE s.status = 'active'`,
  );
  return rows.map((row) => ({
    studentId: text(row.id),
    admissionNo: text(row.admission_no),
    names: [row.first_name, row.middle_name, row.last_name].map(text).filter(Boolean),
    guardianNames: text(row.guardians).split('|').filter(Boolean),
    label: `${fullName(row)} (${text(row.admission_no)})`,
    name: fullName(row),
    balanceKobo: kobo(row.balance_kobo),
  }));
}

/** Words from past spending in each category, so a new line can be guessed (rules §10). */
async function categoryHints(db: LocalDb): Promise<CategoryHint[]> {
  const rows = await db.all(
    `SELECT category_id, payee, description FROM expenses ORDER BY posted_on DESC LIMIT 500`,
  );
  const words = new Map<string, string[]>();
  for (const row of rows) {
    const list = words.get(text(row.category_id)) ?? [];
    list.push(text(row.payee), text(row.description));
    words.set(text(row.category_id), list);
  }
  return [...words].map(([categoryId, list]) => ({ categoryId, words: list.filter(Boolean) }));
}

/**
 * docs/04 A6 Bank lines to match: every line waiting, oldest first, each with the likeliest
 * match (rules §10). Lines matched on this PC but not sent yet are already off the list.
 */
export async function linesToMatch(db: LocalDb): Promise<LineToMatch[]> {
  const rows = await db.all(
    `SELECT l.*, a.name AS account FROM bank_statement_lines l
       LEFT JOIN money_accounts a ON a.id = l.money_account_id
      WHERE l.status = 'unmatched' ORDER BY l.posted_on, l.id`,
  );
  if (rows.length === 0) return [];
  const records = await candidates(db);
  const students = await studentCandidates(db);
  const hints = await categoryHints(db);
  const categories = new Map((await expenseCategories(db)).map((c) => [c.id, c.name]));
  // One record suggested for one line only: the first line in date order gets it.
  const taken = new Set<string>();
  return rows.map((row) => {
    const line = lineRow(row);
    const suggestion = suggestMatch({
      line: { ...line, moneyAccountId: line.accountId },
      candidates: records.filter((record) => !taken.has(`${record.sourceType}:${record.sourceId}`)),
      students,
      categoryHints: hints,
    });
    let suggested: SuggestedMatch | null = null;
    if (suggestion?.kind === 'existing') {
      taken.add(`${suggestion.sourceType}:${suggestion.sourceId}`);
      const record = records.find(
        (r) => r.sourceType === suggestion.sourceType && r.sourceId === suggestion.sourceId,
      );
      suggested = { suggestion, label: record?.label ?? 'A record in the app' };
    } else if (suggestion?.kind === 'new_payment') {
      const student = students.find((s) => s.studentId === suggestion.studentId);
      suggested = {
        suggestion,
        label: `New payment for ${student?.label ?? 'a student'}`,
        ...(student === undefined
          ? {}
          : { student: { name: student.name, balanceKobo: student.balanceKobo } }),
      };
    } else if (suggestion?.kind === 'new_expense') {
      suggested = {
        suggestion,
        label: `New expense: ${categories.get(suggestion.categoryId) ?? 'a category'}`,
      };
    }
    return { ...line, suggested };
  });
}

/** For Choose another match: records on the line's account, the same way, nearest first. */
export async function recordsForLine(
  db: LocalDb,
  lineId: string,
): Promise<{
  line: StatementLineRow;
  records: Candidate[];
}> {
  const [row] = await db.all(
    `SELECT l.*, a.name AS account FROM bank_statement_lines l
       LEFT JOIN money_accounts a ON a.id = l.money_account_id WHERE l.id = ?`,
    [lineId],
  );
  if (row === undefined) throw new SaveRefused('no_line', 'This line is not on this PC.');
  const line = lineRow(row);
  const records = (await candidates(db, line.accountId))
    .filter((record) => record.direction === line.direction)
    .map((record) => ({
      record,
      gap: Math.abs(
        new Date(`${record.postedOn}T00:00:00Z`).getTime() -
          new Date(`${line.postedOn}T00:00:00Z`).getTime(),
      ),
      sameAmount: record.amountKobo === line.amountKobo,
    }))
    .sort((a, b) => Number(b.sameAmount) - Number(a.sameAmount) || a.gap - b.gap)
    .map((item) => item.record);
  return { line, records };
}

async function openLine(db: LocalDb, lineId: string) {
  const [row] = await db.all(`SELECT * FROM bank_statement_lines WHERE id = ?`, [lineId]);
  if (row === undefined) throw new SaveRefused('no_line', 'This line is not on this PC.');
  if (text(row.status) !== 'unmatched') {
    throw new SaveRefused('not_waiting', 'This line has already been matched or skipped.');
  }
  return row;
}

/** Rules §10: the records add up to the line exactly; each record matches one line only. */
export async function matchLine(
  db: LocalDb,
  lineId: string,
  records: readonly { sourceType: MatchSource; sourceId: string }[],
  saver: Saver,
  now: Date,
): Promise<{ queueId: string }> {
  await ready(db);
  const row = await openLine(db, lineId);
  const line = lineRow(row);
  const available = await candidates(db, line.accountId);
  const chosen = records.map((wanted) => {
    const found = available.find(
      (record) => record.sourceType === wanted.sourceType && record.sourceId === wanted.sourceId,
    );
    if (found === undefined) {
      throw new SaveRefused(
        'not_available',
        'A record chosen is on another account, already matched or reversed.',
      );
    }
    if (found.direction !== line.direction) {
      throw new SaveRefused(
        'wrong_direction',
        line.direction === 'in'
          ? 'Money in can only be matched to money into the account.'
          : 'Money out can only be matched to money out of the account.',
      );
    }
    return found;
  });
  const check = checkStatementMatch({
    line: { ...line, moneyAccountId: line.accountId },
    records: chosen,
    alreadyMatched: [],
  });
  if (!check.ok) throw new SaveRefused(check.refusal.code, check.refusal.message);

  const payload = matchStatementLinePayload.parse({
    lineId,
    matches: chosen.map((record) => ({
      matchId: newId(),
      sourceType: record.sourceType,
      sourceId: record.sourceId,
    })),
  });
  const queued = queueEntry({
    action: 'statement.match',
    payload,
    saver,
    madeAt: now,
    creates: payload.matches.map((match) => match.matchId),
    uses: [lineId, ...chosen.map((record) => record.sourceId)],
  });
  const who = stamp(saver, now);
  await db.batch([
    ...payload.matches.map((match, at) =>
      insertRow('bank_statement_matches', {
        id: match.matchId,
        ...who,
        statement_line_id: lineId,
        source_type: match.sourceType,
        source_id: match.sourceId,
        amount_kobo: (chosen[at] as Candidate).amountKobo,
      }),
    ),
    ...markLine(lineId, 'matched', null, saver.userId, now),
    queued.statement,
  ]);
  return { queueId: queued.id };
}

/** A line that needs no record, with the reason (rules §10). It stays on file as skipped. */
export async function skipLine(
  db: LocalDb,
  lineId: string,
  reason: string,
  saver: Saver,
  now: Date,
): Promise<{ queueId: string }> {
  await ready(db);
  await openLine(db, lineId);
  const parsed = skipStatementLinePayload.safeParse({ lineId, reason });
  if (!parsed.success) {
    throw new SaveRefused('reason_required', parsed.error.issues[0]?.message ?? 'Give a reason.');
  }
  const queued = queueEntry({
    action: 'statement.skip',
    payload: parsed.data,
    saver,
    madeAt: now,
    creates: [],
    uses: [lineId],
  });
  await db.batch([
    ...markLine(lineId, 'skipped', parsed.data.reason, saver.userId, now),
    queued.statement,
  ]);
  return { queueId: queued.id };
}

function markLine(
  lineId: string,
  status: 'matched' | 'skipped' | 'unmatched',
  reason: string | null,
  userId: string | null,
  at: Date | null,
): Statement[] {
  return [
    {
      sql: `UPDATE bank_statement_lines SET status = ?, skip_reason = ?, matched_by = ?, matched_at = ? WHERE id = ?`,
      params: [status, reason, userId, at === null ? null : utcText(at), lineId],
    },
  ];
}

// --- Reconciliation -------------------------------------------------------------------------

export interface ReconciliationRow {
  readonly account: AccountRow;
  readonly month: string;
  readonly saved: {
    readonly id: string;
    readonly statementKobo: bigint;
    readonly appKobo: bigint;
    readonly differenceKobo: bigint;
    readonly note: string;
    readonly lockedAt: string;
  } | null;
  /** The app's balance at the end of the month, for a month not reconciled yet. */
  readonly appKobo: bigint;
}

/** docs/04 A6 Reconciliation: each bank account for a month (the first, yyyy-mm-01). */
export async function reconciliations(db: LocalDb, month: string): Promise<ReconciliationRow[]> {
  const banks = (await accounts(db)).filter((account) => account.kind === 'bank');
  const { last } = monthBounds(month.slice(0, 7));
  const saved = await db.all(`SELECT * FROM reconciliations WHERE month = ?`, [month]);
  const all = await movements(db);
  return banks.map((account) => {
    const row = saved.find((candidate) => text(candidate.money_account_id) === account.id);
    const appKobo = accountBalance({
      openingKobo: account.openingKobo,
      openingOn: account.openingOn,
      movements: all.filter((movement) => movement.moneyAccountId === account.id),
      asOf: last,
    });
    return {
      account,
      month,
      appKobo,
      saved:
        row === undefined
          ? null
          : {
              id: text(row.id),
              statementKobo: kobo(row.statement_balance_kobo),
              appKobo: kobo(row.app_balance_kobo),
              differenceKobo: kobo(row.difference_kobo),
              note: text(row.note),
              lockedAt: text(row.locked_at),
            },
    };
  });
}

/** Every month reconciled for one account, newest first. */
export async function reconciledMonths(db: LocalDb, accountId: string): Promise<string[]> {
  const rows = await db.all(
    `SELECT month FROM reconciliations WHERE money_account_id = ? ORDER BY month DESC`,
    [accountId],
  );
  return rows.map((row) => text(row.month));
}

/**
 * Rules §10: the statement balance is entered; a difference needs a note; once saved the
 * month is locked. The app balance saved is the one shown, and the server checks it.
 */
export async function saveReconciliation(
  db: LocalDb,
  input: { moneyAccountId: string; month: string; statementKobo: bigint; note: string },
  saver: Saver,
  now: Date,
  today: string,
): Promise<{ differenceKobo: bigint; queueId: string }> {
  await ready(db);
  const { last } = monthBounds(input.month.slice(0, 7));
  if (last >= today) {
    throw new SaveRefused('month_open', 'A month can be reconciled once it has ended.');
  }
  const [saved] = await db.all(
    `SELECT locked_at FROM reconciliations WHERE money_account_id = ? AND month = ?`,
    [input.moneyAccountId, input.month],
  );
  if (saved !== undefined) {
    const editable = canEditReconciliation({ lockedAt: text(saved.locked_at) || 'locked' });
    if (!editable.ok) throw new SaveRefused(editable.refusal.code, editable.refusal.message);
  }
  const appKobo = await balanceOn(db, input.moneyAccountId, last);
  const differenceKobo = reconciliationDifference(input.statementKobo, appKobo);
  const check = checkReconciliation({ differenceKobo, note: input.note });
  if (!check.ok) throw new SaveRefused(check.refusal.code, check.refusal.message);
  const payload = saveReconciliationPayload.parse({
    reconciliationId: newId(),
    moneyAccountId: input.moneyAccountId,
    month: input.month,
    statementBalanceKobo: input.statementKobo.toString(),
    appBalanceKobo: appKobo.toString(),
    note: input.note,
  });
  const queued = queueEntry({
    action: 'reconciliation.save',
    payload,
    saver,
    madeAt: now,
    creates: [payload.reconciliationId],
    uses: [],
  });
  await db.batch([
    insertRow('reconciliations', {
      id: payload.reconciliationId,
      ...stamp(saver, now),
      money_account_id: payload.moneyAccountId,
      month: payload.month,
      statement_balance_kobo: input.statementKobo,
      app_balance_kobo: appKobo,
      difference_kobo: differenceKobo,
      note: payload.note,
      locked_at: utcText(now),
      locked_by: saver.userId,
    }),
    queued.statement,
  ]);
  return { differenceKobo, queueId: queued.id };
}

// --- Sync: undo a refusal, keep waiting work on top of a download ---------------------------

export { MONEY_ACTIONS } from './actions.js';

/**
 * docs/06 §4: a money record the server refused (or held back because a record it uses was
 * refused) is taken off this PC's copy, so balances and lists show only what will stand.
 */
export function undoRefusedMoney(action: string, payloadText: string): Statement[] {
  const payload = JSON.parse(payloadText) as Record<string, unknown>;
  const remove = (table: string, id: unknown): Statement => ({
    sql: `DELETE FROM ${table} WHERE id = ?`,
    params: [String(id)],
  });
  switch (action) {
    case 'expense.record': {
      const asset = payload.asset as { assetId?: string } | null | undefined;
      return [
        remove('cash_movements', payload.cashMovementId),
        remove('expenses', payload.expenseId),
        ...(asset?.assetId == null ? [] : [remove('assets', asset.assetId)]),
      ];
    }
    case 'income.record':
      return [
        remove('cash_movements', payload.cashMovementId),
        remove('other_income', payload.incomeId),
      ];
    case 'transfer.record':
      return [
        remove('cash_movements', payload.outMovementId),
        remove('cash_movements', payload.inMovementId),
      ];
    case 'statement.import':
      return [
        {
          sql: 'DELETE FROM bank_statement_lines WHERE import_id = ?',
          params: [String(payload.importId)],
        },
        remove('bank_statement_imports', payload.importId),
      ];
    case 'statement.match': {
      const matches = (payload.matches as { matchId: string }[] | undefined) ?? [];
      return [
        ...matches.map((match) => remove('bank_statement_matches', match.matchId)),
        ...markLine(String(payload.lineId), 'unmatched', null, null, null),
      ];
    }
    case 'statement.skip':
      return markLine(String(payload.lineId), 'unmatched', null, null, null);
    case 'reconciliation.save':
      return [remove('reconciliations', payload.reconciliationId)];
    default:
      return [];
  }
}

/**
 * docs/06 §8: a line matched or skipped here but not sent yet comes down from the server as
 * unmatched; it is marked again, so the list does not show it twice.
 */
export function reapplyWaitingLine(
  action: string,
  payloadText: string,
  authorId: string,
  madeAt: Date,
): Statement[] {
  const payload = JSON.parse(payloadText) as { lineId: string; reason?: string };
  return [
    {
      sql: `UPDATE bank_statement_lines SET status = ?, skip_reason = ?, matched_by = ?, matched_at = ?
             WHERE id = ? AND status = 'unmatched'`,
      params: [
        action === 'statement.skip' ? 'skipped' : 'matched',
        action === 'statement.skip' ? (payload.reason ?? null) : null,
        authorId,
        utcText(madeAt),
        payload.lineId,
      ],
    },
  ];
}

export interface AccountMonth {
  readonly account: AccountRow;
  readonly startKobo: bigint;
  readonly inKobo: bigint;
  readonly outKobo: bigint;
  readonly endKobo: bigint;
}

/** One account's month: start, money in and out (reversals included), end (rules §10). */
export async function accountMonth(
  db: LocalDb,
  accountId: string,
  month: string,
): Promise<AccountMonth | null> {
  const account = (await accounts(db)).find((candidate) => candidate.id === accountId);
  if (account === undefined) return null;
  const own = await movements(db, accountId);
  const { first, last } = monthBounds(month.slice(0, 7));
  const balance = (asOf: string) =>
    accountBalance({
      openingKobo: account.openingKobo,
      openingOn: account.openingOn,
      movements: own,
      asOf,
    });
  const inMonth = own.filter(
    (m) => m.postedOn >= first && m.postedOn <= last && m.postedOn >= account.openingOn,
  );
  const total = (direction: 'in' | 'out') =>
    sumKobo(inMonth.filter((m) => m.direction === direction).map((m) => m.amountKobo));
  return {
    account,
    startKobo: first <= account.openingOn ? account.openingKobo : balance(dayBefore(first)),
    inKobo: total('in'),
    outKobo: total('out'),
    endKobo: balance(last),
  };
}
