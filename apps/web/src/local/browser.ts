import {
  addOptionalItem,
  applyDiscount,
  requestOptionalItemRemoval,
  signUpMany,
  withdrawStudent,
  type DiscountInputForm,
} from './bills.js';
import { requestWriteOff } from './debtors.js';
import { recordExport } from './exports.js';
import { startTermOnPc } from './terms.js';
import type { MatchSource } from '@divhelp/accounting';
import type {
  ReadLine,
  RecordExportInput,
  Role,
  SheetParent,
  StudentDetails,
  StudentDetailsInput,
  StudentField,
} from '@divhelp/shared';
import type { LocalDb, Row, SqlValue, Statement } from './db.js';
import { importStatement, matchLine, saveReconciliation, skipLine } from './bank.js';
import { Offline, SyncEngine, type Transport } from './engine.js';
import { noteServerTime } from '../session/clock.js';
import {
  recordExpense,
  recordIncome,
  recordTransfer,
  type ExpenseInput,
  type IncomeInput,
  type TransferInput,
} from './money.js';
import {
  cancelRefused,
  localBalance,
  recordPayment,
  sendRefusedAgain,
  type PaymentInput,
  type Saver,
} from './payments.js';
import {
  addStaffLoan,
  adjustPayslip,
  markPayrollPaid,
  removeAdjustment,
  startPayroll,
  submitPayroll,
} from './payroll.js';
import { prepareSchema, readMeta, writeMeta } from './schema.js';
import {
  addAsset,
  adjustStock,
  disposeAsset,
  editAsset,
  issueStock,
  postStockCount,
  purchaseStock,
  saveStockCount,
  sellStock,
  startStockCount,
} from './stock.js';
import {
  acknowledgeRefusedEdit,
  addStudent,
  addParents,
  addStudents,
  editStudent,
  sendStudentAgain,
} from './students.js';
import type { WorkerReply, WorkerRequest } from './worker.js';

/** LocalDb for the browser: every call goes to the SQLite worker. */
class WorkerDb implements LocalDb {
  private next = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  constructor(private readonly worker: Worker) {
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data;
      const call = this.waiting.get(reply.id);
      this.waiting.delete(reply.id);
      if (reply.ok) call?.resolve(reply.result);
      else call?.reject(new Error(reply.message));
    };
  }

  private send(
    request: WorkerRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never,
  ): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ ...request, id });
    });
  }

  all(sql: string, params: readonly SqlValue[] = []): Promise<Row[]> {
    return this.send({ kind: 'all', sql, params }) as Promise<Row[]>;
  }

  async batch(statements: readonly Statement[]): Promise<void> {
    await this.send({ kind: 'batch', statements });
  }
}

/** The API through the same origin (/api), as Nginx serves it. No answer at all means offline. */
export function fetchTransport(base = '/api'): Transport {
  const call = async (path: string, init: RequestInit) => {
    if (!navigator.onLine) throw new Offline('The browser is offline.');
    let response: Response;
    try {
      response = await fetch(base + path, { credentials: 'same-origin', ...init });
    } catch {
      throw new Offline('The server could not be reached.');
    }
    noteServerTime(response.headers.get('date'));
    // A proxy with no API behind it answers 502-504: treat that as offline too.
    if (response.status >= 502 && response.status <= 504)
      throw new Offline('The server is not answering.');
    const text = await response.text();
    return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  };
  return {
    get: (path) => call(path, { method: 'GET' }),
    post: (path, body) =>
      call(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}

export interface LocalData {
  readonly db: LocalDb;
  readonly engine: SyncEngine;
  /** The person signed in on this PC, or the last one, for work saved offline. */
  saver(): Promise<Saver>;
  recordPayment(input: PaymentInput): Promise<{ paymentId: string; receiptNo: string }>;
  sendRefusedAgain(queueId: string): Promise<string>;
  cancelRefused(queueId: string, reason: string): Promise<string>;
  balance(studentId: string): Promise<bigint>;
  addStudent(form: StudentDetailsInput): Promise<{ studentId: string }>;
  /** Add from a sheet: every checked row, all or none. */
  addStudents(students: readonly StudentDetails[]): Promise<number>;
  editStudent(studentId: string, form: StudentDetailsInput): Promise<{ changed: StudentField[] }>;
  /** Parent details from a sheet: every checked parent, all or none. */
  addParents(parents: readonly SheetParent[]): Promise<number>;
  /** A new student the server refused: sent again, with another admission number if given. */
  sendStudentAgain(queueId: string, admissionNo: string | null): Promise<string>;
  /** An edit the server refused, already undone here: marked as seen by an Admin. */
  acknowledgeRefusedEdit(queueId: string): Promise<void>;
  recordExpense(input: ExpenseInput): Promise<{ expenseId: string; tagCode: string | null }>;
  recordIncome(input: IncomeInput): Promise<{ incomeId: string }>;
  recordTransfer(
    input: TransferInput,
  ): Promise<{ transferId: string; inMovementId: string; outMovementId: string }>;
  importStatement(input: {
    moneyAccountId: string;
    fileName: string;
    lines: readonly ReadLine[];
  }): Promise<{ imported: number; alreadyHeld: number }>;
  matchLine(
    lineId: string,
    records: readonly { sourceType: MatchSource; sourceId: string }[],
  ): Promise<void>;
  skipLine(lineId: string, reason: string): Promise<void>;
  saveReconciliation(input: {
    moneyAccountId: string;
    month: string;
    statementKobo: bigint;
    /** The app balance the screen showed; the server checks it. */
    appKobo: bigint;
    note: string;
  }): Promise<{ differenceKobo: bigint }>;
  applyDiscount(input: DiscountInputForm): Promise<{ waiting: boolean; amountKobo: bigint }>;
  addOptionalItem(input: {
    studentId: string;
    feeItemId: string;
  }): Promise<{ netKobo: bigint | null }>;
  /** Rules §4 (John, 1 Jan 2027): one optional item for many students, each on its own. */
  signUpMany(input: {
    feeItemId: string;
    studentIds: readonly string[];
  }): Promise<{ saved: number }>;
  /** Rules §4: always a request; the bill changes when it is approved. */
  requestOptionalItemRemoval(input: { signUpId: string; reason: string }): Promise<{
    approvalId: string;
  }>;
  withdrawStudent(
    input: { studentId: string; leftOn: string; reason: string },
    role: Role,
  ): Promise<{ waiting: boolean }>;
  /** docs/04 A5: a write-off request for a debtor who left school (rules §9). */
  requestWriteOff(input: {
    studentId: string;
    amountKobo: bigint;
    reason: string;
  }): Promise<{ approvalId: string }>;
  /** Rule 13: an export made on this PC, logged on the server when it syncs. */
  recordExport(input: Omit<RecordExportInput, 'exportId'>): Promise<void>;
  /** Start new term with no internet (John, 7 Dec 2026): opens the term on this PC at once. */
  startTerm(
    termId: string,
    reviewed: { expectedTotalKobo: string; billCount: number },
  ): Promise<void>;
  /** docs/04 A7 Salaries, offline (John, 6 Dec 2026). */
  startPayroll(): Promise<{ runId: string; month: string; copied: number }>;
  adjustPayslip(input: Parameters<typeof adjustPayslip>[1]): Promise<void>;
  removeAdjustment(adjustmentId: string): Promise<void>;
  submitPayroll(runId: string): Promise<{ approvalId: string }>;
  markPayrollPaid(input: Parameters<typeof markPayrollPaid>[1]): Promise<void>;
  addStaffLoan(
    input: Parameters<typeof addStaffLoan>[1],
    role: Role,
  ): Promise<{ loanId: string; waitsForApproval: boolean }>;
  /** docs/04 A8 Stock & assets, offline (John, 6 Dec 2026). */
  purchaseStock(input: Parameters<typeof purchaseStock>[1]): Promise<{ movementId: string }>;
  issueStock(
    input: Parameters<typeof issueStock>[1],
  ): Promise<{ movementId: string; costKobo: bigint }>;
  sellStock(
    input: Parameters<typeof sellStock>[1],
  ): Promise<{ movementId: string; chargeKobo: bigint; itemName: string }>;
  adjustStock(
    input: Parameters<typeof adjustStock>[1],
  ): Promise<{ movementId: string; waitsForApproval: boolean; valueKobo: bigint }>;
  startStockCount(countedOn: string): Promise<{ countId: string }>;
  saveStockCount(countId: string, lines: Parameters<typeof saveStockCount>[2]): Promise<void>;
  postStockCount(countId: string, postedOn: string): Promise<{ adjusted: number; waiting: number }>;
  addAsset(input: Parameters<typeof addAsset>[1]): Promise<{ assetId: string; tagCode: string }>;
  editAsset(
    assetId: string,
    changes: Parameters<typeof editAsset>[2],
  ): Promise<{ changed: number }>;
  disposeAsset(input: Parameters<typeof disposeAsset>[1]): Promise<{ approvalId: string }>;
  /** Who saves work from now on: set when someone unlocks this PC with their PIN. */
  workAs(userId: string): Promise<void>;
  close(): void;
}

/** docs/06 §2: one tab owns the PC's database; a second tab is told so. */
export class OpenInAnotherTab extends Error {
  constructor() {
    super('Divhelp is open in another tab.');
  }
}

function holdTheTab(): Promise<() => void> {
  return new Promise((resolve, reject) => {
    void navigator.locks.request('divhelp-local-database', { ifAvailable: true }, (lock) => {
      if (lock === null) {
        reject(new OpenInAnotherTab());
        return undefined;
      }
      // Held until the tab closes, or close() lets go.
      return new Promise<void>((release) => resolve(release));
    });
  });
}

/** Who this PC is, from the server when it answers. Kept for when it does not. */
async function refreshIdentity(db: LocalDb, transport: Transport): Promise<void> {
  try {
    const me = await transport.get('/auth/me');
    if (me.status !== 200) return;
    const body = me.body as {
      user: { id: string };
      device: { id: string; receiptPrefix: string | null };
    };
    await db.batch([
      writeMeta('device_id', body.device.id),
      writeMeta('receipt_prefix', body.device.receiptPrefix),
      writeMeta('user_id', body.user.id),
    ]);
  } catch (error) {
    if (!(error instanceof Offline)) throw error;
  }
}

let opened: Promise<LocalData> | null = null;

/**
 * Opens the PC's copy and starts syncing in the background (docs/06 §10). Within one tab it
 * is opened once: a second call gets the same copy.
 */
export function openLocalData(): Promise<LocalData> {
  opened ??= open().catch((error: unknown) => {
    opened = null;
    throw error;
  });
  return opened;
}

async function open(): Promise<LocalData> {
  const release = await holdTheTab();
  // Ask the browser not to clear this storage to free space (docs/06 §2).
  await navigator.storage?.persist?.();
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const db = new WorkerDb(worker);
  await prepareSchema(db);
  const transport = fetchTransport();
  await refreshIdentity(db, transport);
  const engine = new SyncEngine(db, transport);

  const kick = () => void engine.syncNow();
  const timer = setInterval(() => {
    if (engine.due()) kick();
  }, 5_000);
  window.addEventListener('online', kick);
  kick();

  const saver = async (): Promise<Saver> => {
    const userId = await readMeta(db, 'user_id');
    const deviceId = await readMeta(db, 'device_id');
    if (userId === null || deviceId === null) throw new Error('Sign in on this PC first.');
    return { userId, deviceId };
  };
  const afterSave = <T>(result: T): T => {
    // Online, every save goes up at once (docs/06 §10).
    kick();
    return result;
  };

  return {
    db,
    engine,
    saver,
    recordPayment: async (input) =>
      afterSave(await recordPayment(db, input, await saver(), new Date())),
    sendRefusedAgain: async (queueId) =>
      afterSave(await sendRefusedAgain(db, queueId, await saver(), new Date())),
    cancelRefused: async (queueId, reason) =>
      afterSave(await cancelRefused(db, queueId, reason, await saver(), new Date())),
    balance: (studentId) => localBalance(db, studentId),
    addStudent: async (form) => afterSave(await addStudent(db, form, await saver(), new Date())),
    addStudents: async (students) =>
      afterSave(await addStudents(db, students, await saver(), new Date())),
    editStudent: async (studentId, form) =>
      afterSave(await editStudent(db, studentId, form, await saver(), new Date())),
    addParents: async (parents) =>
      afterSave(await addParents(db, parents, await saver(), new Date())),
    sendStudentAgain: async (queueId, admissionNo) =>
      afterSave(await sendStudentAgain(db, queueId, admissionNo, await saver(), new Date())),
    acknowledgeRefusedEdit: (queueId) => acknowledgeRefusedEdit(db, queueId),
    recordExpense: async (input) =>
      afterSave(await recordExpense(db, input, await saver(), new Date())),
    recordIncome: async (input) =>
      afterSave(await recordIncome(db, input, await saver(), new Date())),
    recordTransfer: async (input) =>
      afterSave(await recordTransfer(db, input, await saver(), new Date())),
    // Bank statements are saved online, straight to the server (security review S5).
    importStatement: (input) => importStatement(input),
    matchLine: (lineId, records) => matchLine({ db, engine }, lineId, records),
    skipLine: (lineId, reason) => skipLine(lineId, reason),
    saveReconciliation: (input) => saveReconciliation({ db, engine }, input),
    applyDiscount: async (input) =>
      afterSave(await applyDiscount(db, input, await saver(), new Date())),
    addOptionalItem: async (input) =>
      afterSave(await addOptionalItem(db, input, await saver(), new Date())),
    signUpMany: async (input) => afterSave(await signUpMany(db, input, await saver(), new Date())),
    requestOptionalItemRemoval: async (input) =>
      afterSave(await requestOptionalItemRemoval(db, input, await saver(), new Date())),
    withdrawStudent: async (input, role) =>
      afterSave(await withdrawStudent(db, input, { ...(await saver()), role }, new Date())),
    requestWriteOff: async (input) =>
      afterSave(await requestWriteOff(db, input, await saver(), new Date())),
    startTerm: async (termId, reviewed) => {
      afterSave(await startTermOnPc(db, termId, reviewed, await saver(), new Date()));
    },
    recordExport: async (input) => {
      afterSave(await recordExport(db, input, await saver(), new Date()));
    },
    startPayroll: async () => afterSave(await startPayroll(db, await saver(), new Date())),
    adjustPayslip: async (input) => {
      afterSave(await adjustPayslip(db, input, await saver(), new Date()));
    },
    removeAdjustment: async (adjustmentId) => {
      afterSave(await removeAdjustment(db, adjustmentId, await saver(), new Date()));
    },
    submitPayroll: async (runId) =>
      afterSave(await submitPayroll(db, runId, await saver(), new Date())),
    markPayrollPaid: async (input) => {
      afterSave(await markPayrollPaid(db, input, await saver(), new Date()));
    },
    addStaffLoan: async (input, role) =>
      afterSave(await addStaffLoan(db, input, { ...(await saver()), role }, new Date())),
    purchaseStock: async (input) =>
      afterSave(await purchaseStock(db, input, await saver(), new Date())),
    issueStock: async (input) => afterSave(await issueStock(db, input, await saver(), new Date())),
    sellStock: async (input) => afterSave(await sellStock(db, input, await saver(), new Date())),
    adjustStock: async (input) =>
      afterSave(await adjustStock(db, input, await saver(), new Date())),
    startStockCount: async (countedOn) =>
      afterSave(await startStockCount(db, countedOn, await saver(), new Date())),
    saveStockCount: async (countId, lines) => {
      afterSave(await saveStockCount(db, countId, lines, await saver(), new Date()));
    },
    postStockCount: async (countId, postedOn) =>
      afterSave(await postStockCount(db, countId, postedOn, await saver(), new Date())),
    addAsset: async (input) => afterSave(await addAsset(db, input, await saver(), new Date())),
    editAsset: async (assetId, changes) =>
      afterSave(await editAsset(db, assetId, changes, await saver(), new Date())),
    disposeAsset: async (input) =>
      afterSave(await disposeAsset(db, input, await saver(), new Date())),
    workAs: (userId) => db.batch([writeMeta('user_id', userId)]),
    close() {
      opened = null;
      clearInterval(timer);
      window.removeEventListener('online', kick);
      worker.terminate();
      release();
    },
  };
}
