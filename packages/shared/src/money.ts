/**
 * Money is a whole number of kobo (CLAUDE.md rule 1). The brand stops a plain bigint,
 * such as a count or a sequence number, being passed where money is expected.
 */
export type Kobo = bigint & { readonly __brand: 'Kobo' };

export function kobo(value: bigint): Kobo {
  return value as Kobo;
}

// The docs show negative line amounts with a true minus sign (−₦12,000), not a hyphen.
const MINUS = '−';

/**
 * Formats kobo as naira: "₦1,250,000" with no kobo, "₦1,250.50" with kobo.
 * Balances are shown in words ("Credit ₦5,000") by the caller; this only formats the amount.
 */
export function formatNaira(amount: Kobo): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const naira = groupThousands((abs / 100n).toString());
  const remainder = abs % 100n;
  const koboPart = remainder === 0n ? '' : '.' + remainder.toString().padStart(2, '0');
  return `${negative ? MINUS : ''}₦${naira}${koboPart}`;
}

/**
 * A student's balance in words (rules §1, §2): "Owes ₦78,000", "Paid" or "Credit ₦5,000".
 * Positive means the student owes; negative means the school holds credit for them.
 */
export function formatBalance(balance: Kobo): string {
  if (balance > 0n) return `Owes ${formatNaira(balance)}`;
  if (balance < 0n) return `Credit ${formatNaira(kobo(-balance))}`;
  return 'Paid';
}

/**
 * Naira as a spreadsheet number, for the Excel export only (docs/04 A5: numbers as numbers).
 * A spreadsheet stores every number as a double, so this is the one place money leaves
 * bigint. It is exact to the kobo up to about ₦90 trillion; the file shows it with two
 * decimals.
 */
export function nairaForSpreadsheet(amount: Kobo): number {
  // eslint-disable-next-line no-restricted-syntax -- the export's edge, explained above
  return Number(amount) / 100;
}

/**
 * Naira as plain text for a bank's upload file: "173773.33", always two decimals, no sign
 * or commas. Exact, from the kobo (bank schedule, John 6 Dec 2026).
 */
export function nairaPlain(amount: Kobo): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export class NairaParseError extends Error {
  override name = 'NairaParseError';
}

const PLAIN = /^\d+(?:\.\d{1,2})?$/;
const GROUPED = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/;
const TOO_MANY_DECIMALS = /^[\d,]*\.\d{3,}$/;

/**
 * Reads an amount typed in naira ("45,000", "₦1,250.50", "1250.5") into kobo.
 * Amounts are entered as positive numbers: the sign of a ledger entry comes from its type.
 * Anything it cannot read exactly is refused, never rounded, so a typing slip cannot
 * quietly change an amount.
 */
export function parseNaira(input: string): Kobo {
  const text = input.trim().replace(/^₦\s*/, '');

  if (text === '') {
    throw new NairaParseError('Enter an amount.');
  }
  if (text.startsWith('-') || text.startsWith(MINUS)) {
    throw new NairaParseError('Enter the amount without a minus sign.');
  }
  if (TOO_MANY_DECIMALS.test(text)) {
    throw new NairaParseError('Use at most 2 digits after the point, for the kobo.');
  }
  if (!PLAIN.test(text) && !GROUPED.test(text)) {
    throw new NairaParseError('Enter an amount in naira, for example 45,000 or 1250.50.');
  }

  const [whole = '0', fraction = ''] = text.replace(/,/g, '').split('.');
  return kobo(BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')));
}

const ONES = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion'];

/** 1 to 999 in words, from its three digits: "251" is "two hundred and fifty-one". */
function hundredsInWords(digits: string): string {
  const [hundreds = 0, tens = 0, ones = 0] = [...digits.padStart(3, '0')].map((digit) =>
    '0123456789'.indexOf(digit),
  );
  const rest = tens * 10 + ones;
  const restWords = rest < 20 ? ONES[rest] : `${TENS[tens]}${ones === 0 ? '' : `-${ONES[ones]}`}`;
  if (hundreds === 0) return restWords as string;
  return rest === 0 ? `${ONES[hundreds]} hundred` : `${ONES[hundreds]} hundred and ${restWords}`;
}

/**
 * A whole number in words, cheque style: "one million, two hundred thousand and five". It
 * reads the decimal digits in threes, so the amount never leaves bigint (CLAUDE.md rule 1).
 */
function wholeInWords(value: bigint): string {
  const digits = value.toString();
  const groups: string[] = [];
  for (let end = digits.length; end > 0; end -= 3)
    groups.push(digits.slice(Math.max(0, end - 3), end));
  const isZero = (group: string) => /^0+$/.test(group);
  const parts = groups
    .map((group, scale) => ({ group, scale }))
    .filter(({ group }) => !isZero(group))
    .reverse()
    .map(
      ({ group, scale }) => `${hundredsInWords(group)}${scale === 0 ? '' : ` ${SCALES[scale]}`}`,
    );
  const last = (groups[0] ?? '0').padStart(3, '0');
  // A last group under a hundred after a bigger one reads "and five", as on a cheque.
  if (parts.length > 1 && !isZero(last) && last.startsWith('0')) {
    return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) as string}`;
  }
  return parts.join(', ');
}

/**
 * An amount in words for receipts and payslips (docs/10, John 8 Dec 2026): cheque style,
 * with "and", the kobo after the naira. "One thousand, two hundred and fifty naira, fifty
 * kobo only". Formatting at the edge, like formatNaira (CLAUDE.md rule 3).
 */
export function amountInWords(amount: Kobo): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const naira = abs / 100n;
  const koboPart = abs % 100n;
  const said =
    naira === 0n && koboPart === 0n
      ? 'zero naira'
      : [
          naira > 0n ? `${wholeInWords(naira)} naira` : '',
          koboPart > 0n ? `${wholeInWords(koboPart)} kobo` : '',
        ]
          .filter(Boolean)
          .join(', ');
  const sentence = `${negative ? 'minus ' : ''}${said} only`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
