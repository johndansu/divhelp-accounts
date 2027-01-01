import type { ApprovalKind } from './permissions.js';

/** One request on the Approvals screen (docs/04 A10 and B2), as GET /approvals sends it. */
export interface ApprovalItem {
  readonly id: string;
  readonly kind: ApprovalKind;
  readonly entityType: string;
  readonly entityId: string;
  readonly status: 'pending' | 'approved' | 'rejected';
  readonly payload: Readonly<Record<string, unknown>>;
  readonly requestedById: string;
  readonly requestedBy: string | null;
  readonly requestedAt: string;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly note: string | null;
}

/** What the Approvals screen says about a request: what, how much and why. */
export interface ApprovalWords {
  readonly what: string;
  /** Kobo as text, as money travels in JSON; null when the request has no amount. */
  readonly amountKobo: string | null;
  readonly reason: string | null;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Kobo sent as a string or a number of kobo; a negative amount reads as its size. */
function amount(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (!/^-?\d+$/.test(String(value))) return null;
  const kobo = BigInt(value);
  return (kobo < 0n ? -kobo : kobo).toString();
}

function month(value: unknown): string {
  const match = /^(\d{4})-(\d{2})/.exec(String(value));
  if (match === null) return 'The month';
  return `${MONTHS[Number.parseInt(match[2] as string, 10) - 1] ?? ''} ${match[1] as string}`;
}

const ENTRY_WORDS: Record<string, string> = {
  payment: 'a payment',
  charge: 'a charge',
  discount: 'a discount',
  refund: 'a refund',
  write_off: 'a write-off',
  credit_transfer_in: 'credit moved in',
  credit_transfer_out: 'credit moved out',
};

const DISPOSAL_WORDS: Record<string, string> = {
  sold: 'sold',
  scrapped: 'scrapped',
  stolen: 'stolen',
  donated: 'given away',
};

/**
 * Plain words for a request (docs/04 A10): built from what the requester sent with it, so
 * the office and the Proprietor's phone read the same. A detail the payload lacks is left
 * out rather than guessed.
 */
export function describeApproval(
  kind: ApprovalKind,
  payload: Readonly<Record<string, unknown>>,
): ApprovalWords {
  const reason = text(payload.reason);
  const student = text(payload.studentName);
  const forStudent = student === null ? '' : ` for ${student}`;
  switch (kind) {
    case 'reversal':
      return {
        what: `Reverse ${ENTRY_WORDS[String(payload.entryType)] ?? 'an entry'}${forStudent}`,
        amountKobo: amount(payload.amountKobo),
        reason,
      };
    case 'discount':
      return {
        what: `${text(payload.discountName) ?? 'Discount'}${forStudent}`,
        amountKobo: amount(payload.amountKobo),
        reason,
      };
    case 'write_off':
      return {
        what: `Write off debt${forStudent}`,
        amountKobo: amount(payload.amountKobo),
        reason,
      };
    case 'student_withdrawal':
      return { what: `${student ?? 'A student'} leaves the school`, amountKobo: null, reason };
    case 'payroll': {
      const count = payload.staffCount;
      const staff = Number.isInteger(count) ? `, ${count as number} staff` : '';
      return {
        what: `${month(payload.month)} salaries${staff}`,
        amountKobo: amount(payload.totalGrossKobo),
        reason,
      };
    }
    case 'staff_loan': {
      const name = text(payload.staffName);
      return {
        what: `${payload.kind === 'advance' ? 'Salary advance' : 'Loan'}${name === null ? '' : ` for ${name}`}`,
        amountKobo: amount(payload.principalKobo),
        reason,
      };
    }
    case 'stock_adjustment': {
      const qty = payload.qtyChange;
      const change = Number.isInteger(qty)
        ? `, ${(qty as number) > 0 ? `${qty as number} more` : `${-(qty as number)} fewer`}`
        : '';
      return {
        what: `Adjust stock: ${text(payload.itemName) ?? 'an item'}${change}`,
        amountKobo: amount(payload.valueKobo),
        reason,
      };
    }
    case 'asset_disposal': {
      const tag = text(payload.tagCode);
      const how = DISPOSAL_WORDS[String(payload.kind)];
      return {
        what: `Dispose of ${text(payload.assetName) ?? 'an asset'}${tag === null ? '' : ` (${tag})`}${how === undefined ? '' : `: ${how}`}`,
        amountKobo: payload.kind === 'sold' ? amount(payload.proceedsKobo) : null,
        reason,
      };
    }
    case 'credit_transfer':
      return { what: `Move credit${forStudent}`, amountKobo: amount(payload.amountKobo), reason };
    case 'refund':
      return { what: `Refund${forStudent}`, amountKobo: amount(payload.amountKobo), reason };
    case 'optional_item_removal':
      return {
        what: `Remove ${text(payload.itemName) ?? 'an optional item'}${forStudent}`,
        // What comes off the bill, when it had been billed.
        amountKobo: amount(payload.amountKobo),
        reason,
      };
  }
}
