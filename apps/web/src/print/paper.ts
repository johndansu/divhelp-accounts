import type { School } from '../local/receipts.js';

/**
 * One paper, described once (docs/10 §1, John 8 Dec 2026): the printer draws it as a web page
 * (PaperSheet) and the PDF draws the same parts with the same words (paper-pdf), so a printed
 * bill and its PDF never differ. Every figure is already in words here ("₦125,000"): the
 * paper is formatting at the edge (CLAUDE.md rule 3).
 */
export interface PaperColumn {
  readonly label: string;
  /** Money and counts line up on the right. */
  readonly right?: boolean;
  /** An empty box to write in (the stock count sheet). */
  readonly box?: boolean;
}

/** A row of cells, or a heading that spans the table (a term on the breakdown). */
export type PaperRow = readonly string[] | { readonly heading: string };

export type PaperPart =
  | {
      readonly kind: 'facts';
      readonly pairs: readonly (readonly [label: string, value: string])[];
    }
  | {
      readonly kind: 'table';
      readonly caption?: string;
      readonly columns: readonly PaperColumn[];
      readonly rows: readonly PaperRow[];
      /** Under a single rule: subtotals. */
      readonly subtotals?: readonly (readonly string[])[];
      /** Under a double rule: the total. */
      readonly totals?: readonly (readonly string[])[];
      /** Said instead of an empty table. */
      readonly empty?: string;
      /** A long list in smaller type, so six columns fit across A4 portrait (Debtors). */
      readonly small?: boolean;
    }
  | {
      readonly kind: 'amount';
      readonly label: string;
      readonly amount: string;
      /** The amount in words, under it (receipts and payslips). */
      readonly words?: string;
      readonly grey?: boolean;
    }
  | { readonly kind: 'text'; readonly text: string; readonly grey?: boolean };

export interface Paper {
  /** What a screen reader calls it: "Receipt A-000123". */
  readonly label: string;
  readonly school: School;
  readonly title: string;
  /** Beside the title: the term, the date or the receipt number. */
  readonly right: string;
  /** The right-hand text is a number to read out: set in the monospaced face. */
  readonly rightIsCode?: boolean;
  readonly parts: readonly PaperPart[];
  /** Rules §8: a reversed payment's receipt is stamped VOID, with these words under it. */
  readonly voided?: string | null;
  readonly landscape?: boolean;
  /** "Printed on 8 Dec 2026, 14:05 by Ada Obi", worked out when the paper is made. */
  readonly printed: string;
}
