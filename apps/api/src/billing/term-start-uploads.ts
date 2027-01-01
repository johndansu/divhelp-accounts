import { planFingerprint, planTermStart, PlanRefused } from '@divhelp/reports';
import { formatNaira, kobo, startTermPayload } from '@divhelp/shared';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/database.js';
import { txReportSource } from '../reports/tx-source.js';
import { parsePayload, Refusal, type Saved, type UploadContext } from '../sync/context.js';
import { lockTermBills } from './bill-store.js';
import { writeTermStart, type StartIds } from './term-start.js';

const money = (amount: bigint) => formatNaira(kobo(amount));

/**
 * term.start: Start new term made on an Admin's office PC with no internet (John, 7 Dec 2026;
 * docs/06 §3). The server works the plan out again from its own data:
 * - the same plan (the same fingerprint): saved, keeping the ids the PC chose, so the PC's
 *   bills stand. If another PC used the College numbers meanwhile, the server gives the next
 *   free ones and the PC picks them up when it syncs;
 * - a different plan (other PCs changed students, fees or discounts): the server's figures
 *   win. It starts the term with its own plan, and the PC takes its start back and shows the
 *   server's after it syncs. The Admin is told why;
 * - the term already started (on another PC, or online): refused, nothing changes here, and
 *   the PC takes its start back.
 */
export async function startTermFromPc(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(startTermPayload, payload);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('terms'))`);
  await lockTermBills(tx, input.termId);
  let plan;
  try {
    plan = await planTermStart(txReportSource(tx), input.termId);
  } catch (error) {
    if (!(error instanceof PlanRefused)) throw error;
    throw new Refusal(
      error.message === 'This term has already started.'
        ? 'This term was already started, on another PC or online. This PC was put back, and shows the term as the server has it after it syncs.'
        : error.message,
    );
  }
  if (plan.classesWithoutFees.length > 0) {
    throw new Refusal(`Set fee amounts for ${plan.classesWithoutFees.join(', ')} first.`);
  }
  const who = {
    userId: context.author.userId,
    deviceId: context.device.id,
    role: context.author.role,
  };

  if (planFingerprint(plan) !== input.fingerprint) {
    await writeTermStart(tx, who, plan);
    return {
      takeBack: true,
      flag:
        `The bills on the server came to ${money(plan.expectedTotalKobo)} for ${plan.billCount} ` +
        `${plan.billCount === 1 ? 'bill' : 'bills'}, not ${money(BigInt(input.expectedTotalKobo))} ` +
        `for ${input.billCount} as on this PC, because other PCs had changed students, fees or ` +
        `discounts. The server started ${plan.term.label} with its own figures; this PC was put ` +
        'back and shows them after it syncs.',
    };
  }

  const ids: StartIds = {
    bills: new Map(
      input.bills.map((bill) => [
        bill.studentId,
        { billId: bill.billId, classHistoryId: bill.classHistoryId, lines: bill.lines },
      ]),
    ),
    previous: new Map(input.newNumbers.map((item) => [item.studentId, item.previousId])),
    carried: input.carried,
  };
  await writeTermStart(tx, who, plan, ids);
  // The numbers are the one thing the fingerprint leaves out: another PC may have given one
  // away meanwhile. The server's stand, and reach this PC when it syncs.
  const sent = new Map(input.newNumbers.map((item) => [item.studentId, item.to]));
  const changed = plan.newNumbers.filter((item) => sent.get(item.studentId) !== item.to);
  if (changed.length === 0) return { flag: null };
  const first = changed[0]!;
  return {
    flag:
      `${changed.length === 1 ? 'One College number was' : `${changed.length} College numbers were`} ` +
      `already taken on the server, so the next free ones were given (from ${first.to}). This PC ` +
      'shows them after it syncs.',
  };
}
