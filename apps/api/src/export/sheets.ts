import type { RecordColumnKind } from '@divhelp/shared';

/**
 * docs/14 §2: the sheets of Export all records, one query each, in the school's words. Each
 * query returns its columns in the order given, as text, numbers or true/false:
 * money as whole kobo in text, dates as "2026-09-14", times as Lagos wall-clock time.
 *
 * Left out on purpose: passwords, authenticator secrets, PC tokens, sign-in sessions and the
 * sync and import working tables; staff bank account numbers, pension PINs and tax IDs
 * (rule 14: the Staff sheet has the bank and the last 4 digits only). Internal ids are left
 * out: each record is named the way the school names it.
 */
export interface SheetQuery {
  readonly name: string;
  readonly area: string;
  readonly columns: readonly (readonly [label: string, kind: RecordColumnKind])[];
  readonly sql: string;
}

// Small pieces of SQL used by many sheets.
const words = (value: string) =>
  `(upper(left(${value}::text, 1)) || replace(substr(${value}::text, 2), '_', ' '))`;
const method = (value: string) => `(CASE ${value} WHEN 'pos' THEN 'POS' ELSE ${words(value)} END)`;
const at = (value: string) => `to_char(${value} AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD HH24:MI')`;
const day = (value: string) => `${value}::text`;
const money = (value: string) => `${value}::text`;
const person = (value: string) => `(SELECT full_name FROM users WHERE id = ${value})`;
const pc = (value: string) => `(SELECT name FROM devices WHERE id = ${value})`;
const account = (value: string) => `(SELECT name FROM money_accounts WHERE id = ${value})`;
const feeItem = (value: string) => `(SELECT name FROM fee_items WHERE id = ${value})`;
const payItem = (value: string) => `(SELECT name FROM pay_components WHERE id = ${value})`;
const className = (value: string) =>
  `(SELECT c.name || coalesce(' ' || c.arm, '') FROM classes c WHERE c.id = ${value})`;
const term = (value: string) =>
  `(SELECT initcap(t.name::text) || ' Term ' || se.name
      FROM terms t JOIN academic_sessions se ON se.id = t.session_id WHERE t.id = ${value})`;
const admissionNo = (value: string) => `(SELECT admission_no FROM students WHERE id = ${value})`;
const studentName = (value: string) =>
  `(SELECT concat_ws(' ', first_name, middle_name, last_name) FROM students WHERE id = ${value})`;
const staffNo = (value: string) => `(SELECT staff_no FROM staff WHERE id = ${value})`;
const staffName = (value: string) => `(SELECT full_name FROM staff WHERE id = ${value})`;
const month = (value: string) => `to_char(${value}, 'FMMonth YYYY')`;
/** A record whose cash movement has been reversed (rules §10: reversals, never edits). */
const cashReversed = (source: string, id: string) =>
  `EXISTS (SELECT 1 FROM cash_movements m JOIN cash_movements r ON r.reverses_movement_id = m.id
            WHERE m.source_type = '${source}' AND m.source_id = ${id})`;

const RECORDED: readonly (readonly [string, RecordColumnKind])[] = [
  ['Recorded by', 'text'],
  ['Recorded at', 'time'],
  ['PC', 'text'],
];
const recorded = (alias: string) =>
  `${person(`${alias}.created_by`)}, ${at(`${alias}.created_at`)}, ${pc(`${alias}.device_id`)}`;

export const SHEETS: readonly SheetQuery[] = [
  // Setup
  {
    name: 'Schools',
    area: 'Setup',
    columns: [
      ['School', 'text'],
      ['Motto', 'text'],
      ['Addresses', 'text'],
      ['Phone', 'text'],
      ['Email', 'text'],
      ['Bank accounts for parents', 'text'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT name, motto,
                 (SELECT string_agg(a, '; ') FROM jsonb_array_elements_text(addresses) a),
                 phone, email,
                 (SELECT string_agg(concat_ws(', ', b->>'bank', b->>'accountName', b->>'accountNumber'), '; ')
                    FROM jsonb_array_elements(bank_details) b),
                 is_active
            FROM schools ORDER BY name`,
  },
  {
    name: 'Letterhead',
    area: 'Setup',
    columns: [
      ['Name', 'text'],
      ['Address', 'text'],
      ['Phone', 'text'],
      ['Email', 'text'],
      ['Note at the foot of every bill', 'text'],
      ['Open term', 'text'],
      ['Office PCs lock after (minutes)', 'count'],
      ['Other devices lock after (minutes)', 'count'],
    ],
    sql: `SELECT school_name, address, phone, email, bill_footer_text, ${term('current_term_id')},
                 lock_office_pc_minutes, lock_other_minutes
            FROM school_settings ORDER BY created_at`,
  },
  {
    name: 'Sessions and terms',
    area: 'Setup',
    columns: [
      ['Session', 'text'],
      ['Session starts', 'date'],
      ['Session ends', 'date'],
      ['Term', 'text'],
      ['Term starts', 'date'],
      ['Term ends', 'date'],
      ['Status', 'text'],
      ['Closed at', 'time'],
      ['Closed by', 'text'],
    ],
    sql: `SELECT se.name, ${day('se.starts_on')}, ${day('se.ends_on')},
                 CASE WHEN t.id IS NULL THEN NULL ELSE initcap(t.name::text) || ' Term' END,
                 ${day('t.starts_on')}, ${day('t.ends_on')}, ${words('t.status')},
                 ${at('t.closed_at')}, ${person('t.closed_by')}
            FROM academic_sessions se LEFT JOIN terms t ON t.session_id = se.id
           ORDER BY se.starts_on, t.starts_on`,
  },
  {
    name: 'Classes',
    area: 'Setup',
    columns: [
      ['Class', 'text'],
      ['School', 'text'],
      ['Level', 'count'],
      ['Moves up to', 'text'],
      ['In use', 'yes_no'],
      ['Students now', 'count'],
    ],
    sql: `SELECT c.name || coalesce(' ' || c.arm, ''), (SELECT name FROM schools WHERE id = c.school_id),
                 c.level_order, coalesce(${className('c.next_class_id')}, 'Leaves the school'),
                 c.is_active,
                 (SELECT count(*)::int FROM students s WHERE s.class_id = c.id AND s.status = 'active')
            FROM classes c ORDER BY c.level_order, c.arm NULLS FIRST`,
  },
  {
    name: 'Fee items',
    area: 'Setup',
    columns: [
      ['Fee item', 'text'],
      ['Kind', 'text'],
      ['Paid in order', 'count'],
      ['Discountable', 'yes_no'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT name, ${words('kind')}, priority, discountable, is_active
            FROM fee_items ORDER BY priority, name`,
  },
  {
    name: 'Fee amounts',
    area: 'Setup',
    columns: [
      ['Term', 'text'],
      ['Class', 'text'],
      ['Fee item', 'text'],
      ['Amount', 'money'],
    ],
    sql: `SELECT ${term('f.term_id')}, ${className('f.class_id')}, ${feeItem('f.fee_item_id')},
                 ${money('f.amount_kobo')}
            FROM fee_schedules f
            JOIN terms t ON t.id = f.term_id
            JOIN classes c ON c.id = f.class_id
            JOIN fee_items i ON i.id = f.fee_item_id
           ORDER BY t.starts_on, c.level_order, c.arm NULLS FIRST, i.priority`,
  },
  {
    name: 'Discount types',
    area: 'Setup',
    columns: [
      ['Discount', 'text'],
      ['Percent', 'percent'],
      ['Fixed amount', 'money'],
      ['Applies to', 'text'],
      ['Needs approval above', 'money'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT name,
                 CASE WHEN value_kind = 'percent' THEN default_value::int END,
                 CASE WHEN value_kind = 'fixed' THEN ${money('default_value')} END,
                 CASE scope WHEN 'bill' THEN 'Whole bill' ELSE 'One fee item' END,
                 ${money('needs_approval_above_kobo')}, is_active
            FROM discount_types ORDER BY name`,
  },
  {
    name: 'Money accounts',
    area: 'Setup',
    columns: [
      ['Account', 'text'],
      ['Kind', 'text'],
      ['Bank', 'text'],
      ['Last 4 digits', 'text'],
      ['Opening balance', 'money'],
      ['Starts in the app', 'date'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT name, CASE kind WHEN 'bank' THEN 'Bank account' ELSE 'Cash in hand' END, bank_name,
                 account_number_last4, ${money('opening_balance_kobo')}, ${day('opening_on')}, is_active
            FROM money_accounts ORDER BY is_active DESC, name`,
  },
  {
    name: 'Expense categories',
    area: 'Setup',
    columns: [
      ['Category', 'text'],
      ['For assets', 'yes_no'],
      ['Asset category', 'text'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT e.name, e.is_capital,
                 (SELECT a.name FROM asset_categories a WHERE a.id = e.asset_category_id), e.is_active
            FROM expense_categories e ORDER BY e.name`,
  },
  {
    name: 'Income categories',
    area: 'Setup',
    columns: [
      ['Category', 'text'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT name, is_active FROM income_categories ORDER BY name`,
  },
  {
    name: 'Pay items',
    area: 'Setup',
    columns: [
      ['Pay item', 'text'],
      ['Kind', 'text'],
      ['Worked out as', 'text'],
      ['Percent', 'percent'],
      ['Tax band table', 'text'],
      ['Required by law', 'yes_no'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT p.name,
                 CASE kind WHEN 'earning' THEN 'Earning' WHEN 'deduction' THEN 'Deduction'
                           ELSE 'School''s contribution' END,
                 CASE calc WHEN 'fixed' THEN 'Fixed amount' WHEN 'percent_of' THEN 'Percent of other items'
                           WHEN 'band_table' THEN 'Tax bands' ELSE 'Loan repayment' END,
                 percent_bp, (SELECT t.name FROM tax_band_tables t WHERE t.id = p.band_table_id),
                 is_statutory, is_active
            FROM pay_components p ORDER BY p.kind, p.name`,
  },
  {
    name: 'Tax bands',
    area: 'Setup',
    columns: [
      ['Table', 'text'],
      ['Starts', 'date'],
      ['Band', 'count'],
      ['Up to a year (blank: no limit)', 'money'],
      ['Rate', 'percent'],
    ],
    // docs/02 stores each band as { up_to_kobo, rate_bp }.
    sql: `SELECT t.name, ${day('t.effective_from')}, b.n::int, b.band->>'up_to_kobo', (b.band->>'rate_bp')::int
            FROM tax_band_tables t
            CROSS JOIN LATERAL jsonb_array_elements(t.bands) WITH ORDINALITY AS b(band, n)
           ORDER BY t.effective_from, b.n`,
  },
  {
    name: 'Tax reliefs',
    area: 'Setup',
    columns: [
      ['Table', 'text'],
      ['Starts', 'date'],
      ['Relief', 'text'],
      ['Rate', 'percent'],
      ['Amount a year', 'money'],
      ['At most a year', 'money'],
      ['Deduction taken off', 'text'],
    ],
    sql: `SELECT t.name, ${day('t.effective_from')},
                 CASE r.relief->>'kind' WHEN 'fixed_yearly' THEN 'Fixed amount'
                   WHEN 'percent_of_yearly_gross' THEN 'Share of gross pay'
                   WHEN 'rent_paid' THEN 'Share of rent paid'
                   WHEN 'deduction' THEN 'A deduction' ELSE r.relief->>'kind' END,
                 (r.relief->>'rate_bp')::int, r.relief->>'amount_kobo', r.relief->>'cap_kobo',
                 ${payItem("(r.relief->>'component_id')::uuid")}
            FROM tax_band_tables t
            CROSS JOIN LATERAL jsonb_array_elements(coalesce(t.reliefs, '[]'::jsonb))
              WITH ORDINALITY AS r(relief, n)
           ORDER BY t.effective_from, r.n`,
  },
  {
    name: 'Stock items',
    area: 'Setup',
    columns: [
      ['Code', 'text'],
      ['Item', 'text'],
      ['Category', 'text'],
      ['Unit', 'text'],
      ['Selling price', 'money'],
      ['Reorder at', 'count'],
      ['In stock', 'count'],
      ['Average cost', 'money'],
      ['Billed as fee item', 'text'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT sku, name, category, unit, ${money('selling_price_kobo')}, reorder_level, qty_on_hand,
                 -- Kept to a fraction of a kobo (rules §13); rounded half up once, for the file.
                 round(avg_cost_kobo)::bigint::text, ${feeItem('fee_item_id')}, is_active
            FROM inventory_items ORDER BY sku`,
  },
  {
    name: 'Asset categories',
    area: 'Setup',
    columns: [
      ['Category', 'text'],
      ['Tag code', 'text'],
      ['Useful life (years)', 'count'],
      ['Loses value', 'yes_no'],
    ],
    sql: `SELECT name, tag_code, useful_life_years, depreciates FROM asset_categories ORDER BY name`,
  },

  // Students
  {
    name: 'Students',
    area: 'Students',
    columns: [
      ['Admission number', 'text'],
      ['Surname', 'text'],
      ['First name', 'text'],
      ['Middle name', 'text'],
      ['Gender', 'text'],
      ['Date of birth', 'date'],
      ['Class', 'text'],
      ['School', 'text'],
      ['Status', 'text'],
      ['Date joined', 'date'],
      ['Date left', 'date'],
      ['Main guardian', 'text'],
      ['Guardian phone', 'text'],
      ['Brothers and sisters', 'text'],
      ['Owes (minus: in credit)', 'money'],
      ['Notes', 'text'],
    ],
    sql: `SELECT s.admission_no, s.last_name, s.first_name, s.middle_name, ${words('s.gender')},
                 ${day('s.date_of_birth')}, c.name || coalesce(' ' || c.arm, ''),
                 (SELECT name FROM schools WHERE id = c.school_id), ${words('s.status')},
                 ${day('s.admitted_on')}, ${day('s.left_on')}, g.full_name, g.phone,
                 (SELECT label FROM sibling_groups WHERE id = s.sibling_group_id),
                 ${money('s.balance_kobo')}, s.notes
            FROM students s
            JOIN classes c ON c.id = s.class_id
            LEFT JOIN student_guardians sg ON sg.student_id = s.id AND sg.is_primary
            LEFT JOIN guardians g ON g.id = sg.guardian_id
           ORDER BY s.admission_no`,
  },
  {
    name: 'Guardians',
    area: 'Students',
    columns: [
      ['Guardian', 'text'],
      ['Relationship', 'text'],
      ['Phone', 'text'],
      ['Other phone', 'text'],
      ['Email', 'text'],
      ['Address', 'text'],
      ['Students (main guardian of *)', 'text'],
    ],
    sql: `SELECT g.full_name, g.relationship, g.phone, g.alt_phone, g.email, g.address,
                 (SELECT string_agg(s.admission_no || CASE WHEN sg.is_primary THEN ' *' ELSE '' END,
                                    ', ' ORDER BY s.admission_no)
                    FROM student_guardians sg JOIN students s ON s.id = sg.student_id
                   WHERE sg.guardian_id = g.id)
            FROM guardians g ORDER BY g.full_name, g.id`,
  },
  {
    name: 'Old admission numbers',
    area: 'Students',
    columns: [
      ['Old number', 'text'],
      ['Number now', 'text'],
      ['Student', 'text'],
      ['Changed on', 'date'],
      ['Term', 'text'],
    ],
    sql: `SELECT p.admission_no, ${admissionNo('p.student_id')}, ${studentName('p.student_id')},
                 ${day('p.replaced_on')}, ${term('p.term_id')}
            FROM previous_admission_numbers p ORDER BY p.replaced_on, p.admission_no`,
  },
  {
    name: 'Class history',
    area: 'Students',
    columns: [
      ['Admission number', 'text'],
      ['Student', 'text'],
      ['Term', 'text'],
      ['Class', 'text'],
    ],
    sql: `SELECT ${admissionNo('h.student_id')}, ${studentName('h.student_id')}, ${term('h.term_id')},
                 ${className('h.class_id')}
            FROM student_class_history h JOIN terms t ON t.id = h.term_id
           ORDER BY 1, t.starts_on`,
  },

  // Fees
  {
    name: 'Bills',
    area: 'Fees',
    columns: [
      ['Term', 'text'],
      ['Bill number', 'text'],
      ['Admission number', 'text'],
      ['Student', 'text'],
      ['Class', 'text'],
      ['Brought forward', 'money'],
      ['This term after discounts', 'money'],
      ['Made at', 'time'],
    ],
    sql: `SELECT ${term('b.term_id')}, b.bill_no, ${admissionNo('b.student_id')},
                 ${studentName('b.student_id')}, ${className('b.class_id')},
                 ${money('b.brought_forward_kobo')}, ${money('b.net_kobo')}, ${at('b.generated_at')}
            FROM bills b JOIN terms t ON t.id = b.term_id
           ORDER BY t.starts_on, 3`,
  },
  {
    name: 'Bill lines',
    area: 'Fees',
    columns: [
      ['Term', 'text'],
      ['Bill number', 'text'],
      ['Admission number', 'text'],
      ['Fee item', 'text'],
      ['Line', 'text'],
      ['Charge or discount', 'text'],
      ['Amount', 'money'],
      ['Discount type', 'text'],
      // Rules §4 (John, 1 Jan 2027): a line reversed in its own term, when an item was removed.
      ['Taken off the bill', 'text'],
    ],
    sql: `SELECT ${term('b.term_id')}, b.bill_no, ${admissionNo('b.student_id')},
                 ${feeItem('l.fee_item_id')},
                 l.description, ${words('l.line_kind')}, ${money('l.amount_kobo')},
                 (SELECT name FROM discount_types WHERE id = l.discount_type_id),
                 CASE WHEN EXISTS (SELECT 1 FROM ledger_entries r
                                    WHERE r.reverses_entry_id = l.ledger_entry_id
                                      AND r.term_id = b.term_id)
                      THEN 'Yes' ELSE '' END
            FROM bill_lines l JOIN bills b ON b.id = l.bill_id JOIN terms t ON t.id = b.term_id
           ORDER BY t.starts_on, 3, l.id`,
  },
  {
    name: 'Account entries',
    area: 'Fees',
    columns: [
      ['Date', 'date'],
      ['Admission number', 'text'],
      ['Student', 'text'],
      ['Term', 'text'],
      ['Entry', 'text'],
      ['Fee item', 'text'],
      ['Amount (plus: owes more)', 'money'],
      ['Receipt', 'text'],
      ['Reverses', 'text'],
      ['Reason', 'text'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('l.posted_on')}, ${admissionNo('l.student_id')}, ${studentName('l.student_id')},
                 ${term('l.term_id')}, ${words('l.entry_type')}, ${feeItem('l.fee_item_id')},
                 ${money('l.amount_kobo')},
                 (SELECT receipt_no FROM payments p WHERE p.ledger_entry_id = l.id),
                 (SELECT ${words('r.entry_type')} || ' of ' || to_char(r.posted_on, 'FMDD Mon YYYY')
                         || coalesce(', receipt ' || p.receipt_no, '')
                    FROM ledger_entries r LEFT JOIN payments p ON p.ledger_entry_id = r.id
                   WHERE r.id = l.reverses_entry_id),
                 l.reason, ${recorded('l')}
            FROM ledger_entries l ORDER BY l.posted_on, l.id`,
  },
  {
    name: 'Payments',
    area: 'Fees',
    columns: [
      ['Receipt', 'text'],
      ['Date paid', 'date'],
      ['Admission number', 'text'],
      ['Student', 'text'],
      ['Amount', 'money'],
      ['How paid', 'text'],
      ['Into', 'text'],
      ['Reference', 'text'],
      ['Paid by', 'text'],
      ['Why taken though it looked paid twice', 'text'],
      ['Reversed', 'yes_no'],
      ...RECORDED,
    ],
    sql: `SELECT p.receipt_no, ${day('p.posted_on')}, ${admissionNo('p.student_id')},
                 ${studentName('p.student_id')}, ${money('p.amount_kobo')}, ${method('p.method')},
                 ${account('p.money_account_id')}, p.reference, p.payer_name, p.duplicate_override_reason,
                 EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = p.ledger_entry_id),
                 ${recorded('p')}
            FROM payments p ORDER BY p.posted_on, p.receipt_no`,
  },
  {
    name: 'What payments paid',
    area: 'Fees',
    columns: [
      ['Receipt', 'text'],
      ['Admission number', 'text'],
      ['Fee item', 'text'],
      ['Term of the charge', 'text'],
      ['Amount', 'money'],
    ],
    sql: `SELECT p.receipt_no, ${admissionNo('p.student_id')},
                 coalesce(${feeItem('c.fee_item_id')}, ${words('c.entry_type')}), ${term('c.term_id')},
                 ${money('a.amount_kobo')}
            FROM payment_allocations a
            JOIN payments p ON p.id = a.payment_id
            JOIN ledger_entries c ON c.id = a.charge_entry_id
           ORDER BY p.posted_on, p.receipt_no, a.id`,
  },
  {
    name: 'Discounts given',
    area: 'Fees',
    columns: [
      ['Admission number', 'text'],
      ['Student', 'text'],
      ['Discount', 'text'],
      ['Term (blank: every term)', 'text'],
      ['Fee item (blank: whole bill)', 'text'],
      ['Shared out', 'text'],
      ['Percent', 'percent'],
      ['Fixed amount', 'money'],
      ['Approved by', 'text'],
      ['Ends after', 'text'],
      ...RECORDED,
    ],
    sql: `SELECT ${admissionNo('d.student_id')}, ${studentName('d.student_id')}, dt.name, ${term('d.term_id')},
                 ${feeItem('d.fee_item_id')},
                 CASE d.split_method WHEN 'by_size' THEN 'By size of each item'
                                     WHEN 'priority_first' THEN 'Items paid first' END,
                 CASE WHEN dt.value_kind = 'percent' THEN coalesce(d.value, dt.default_value)::int END,
                 CASE WHEN dt.value_kind = 'fixed' THEN coalesce(d.value, dt.default_value)::text END,
                 ${person('d.approved_by')}, ${term('d.ends_on_term_id')}, ${recorded('d')}
            FROM student_discounts d JOIN discount_types dt ON dt.id = d.discount_type_id
           ORDER BY 1, d.created_at`,
  },
  {
    name: 'Optional items',
    area: 'Fees',
    columns: [
      ['Admission number', 'text'],
      ['Student', 'text'],
      ['Fee item', 'text'],
      ['Term', 'text'],
      ['Removed on', 'date'],
      ['Why removed', 'text'],
    ],
    sql: `SELECT ${admissionNo('o.student_id')}, ${studentName('o.student_id')}, ${feeItem('o.fee_item_id')},
                 ${term('o.term_id')}, (o.removed_at AT TIME ZONE 'Africa/Lagos')::date, o.removed_reason
            FROM student_optional_items o JOIN terms t ON t.id = o.term_id
           ORDER BY t.starts_on, 1`,
  },
  {
    name: 'Credit moves',
    area: 'Fees',
    columns: [
      ['Date', 'date'],
      ['From admission number', 'text'],
      ['From', 'text'],
      ['To admission number', 'text'],
      ['To', 'text'],
      ['Amount', 'money'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('e.posted_on')}, ${admissionNo('x.from_student_id')}, ${studentName('x.from_student_id')},
                 ${admissionNo('x.to_student_id')}, ${studentName('x.to_student_id')},
                 ${money('x.amount_kobo')}, ${recorded('x')}
            FROM credit_transfers x JOIN ledger_entries e ON e.id = x.out_entry_id
           ORDER BY e.posted_on, x.id`,
  },
  {
    name: 'Refunds',
    area: 'Fees',
    columns: [
      ['Date', 'date'],
      ['Admission number', 'text'],
      ['Student', 'text'],
      ['Amount', 'money'],
      ['How paid', 'text'],
      ['From', 'text'],
      ['Reference', 'text'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('e.posted_on')}, ${admissionNo('r.student_id')}, ${studentName('r.student_id')},
                 ${money('r.amount_kobo')}, ${method('r.method')}, ${account('r.money_account_id')},
                 r.reference, ${recorded('r')}
            FROM refunds r JOIN ledger_entries e ON e.id = r.ledger_entry_id
           ORDER BY e.posted_on, r.id`,
  },
  {
    name: 'Cancelled receipts',
    area: 'Fees',
    columns: [
      ['Receipt', 'text'],
      ['Issued on PC', 'text'],
      ['Why', 'text'],
      ['Cancelled at', 'time'],
    ],
    sql: `SELECT receipt_no, ${pc('issued_on_device_id')}, reason, ${at('created_at')}
            FROM cancelled_receipts ORDER BY receipt_no`,
  },

  // Money
  {
    name: 'Cash book',
    area: 'Money',
    columns: [
      ['Date', 'date'],
      ['Account', 'text'],
      ['In or out', 'text'],
      ['Amount', 'money'],
      ['For', 'text'],
      ['Details', 'text'],
      ['Reverses an earlier line', 'yes_no'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('m.posted_on')}, ${account('m.money_account_id')}, ${words('m.direction')},
                 ${money('m.amount_kobo')},
                 CASE m.source_type WHEN 'other_income' THEN 'Other income'
                                    WHEN 'payroll' THEN 'Salaries'
                                    ELSE ${words('m.source_type')} END,
                 CASE m.source_type
                   WHEN 'payment' THEN (SELECT 'Receipt ' || p.receipt_no || ', ' || s.admission_no
                                          FROM payments p JOIN students s ON s.id = p.student_id
                                         WHERE p.id = m.source_id)
                   WHEN 'expense' THEN (SELECT concat_ws(': ', c.name, e.payee)
                                          FROM expenses e JOIN expense_categories c ON c.id = e.category_id
                                         WHERE e.id = m.source_id)
                   WHEN 'other_income' THEN (SELECT concat_ws(': ', c.name, i.payer)
                                               FROM other_income i JOIN income_categories c ON c.id = i.category_id
                                              WHERE i.id = m.source_id)
                   WHEN 'transfer' THEN (SELECT CASE m.direction WHEN 'in' THEN 'From ' ELSE 'To ' END || a.name
                                           FROM cash_movements o JOIN money_accounts a ON a.id = o.money_account_id
                                          WHERE o.transfer_id = m.transfer_id AND o.id <> m.id LIMIT 1)
                 END,
                 m.reverses_movement_id IS NOT NULL, ${recorded('m')}
            FROM cash_movements m ORDER BY m.posted_on, m.id`,
  },
  {
    name: 'Expenses',
    area: 'Money',
    columns: [
      ['Date', 'date'],
      ['Category', 'text'],
      ['Amount', 'money'],
      ['Paid from', 'text'],
      ['Paid to', 'text'],
      ['Description', 'text'],
      ['Asset tag', 'text'],
      ['Reversed', 'yes_no'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('e.posted_on')}, (SELECT name FROM expense_categories WHERE id = e.category_id),
                 ${money('e.amount_kobo')}, ${account('e.money_account_id')}, e.payee, e.description,
                 (SELECT tag_code FROM assets WHERE id = e.asset_id),
                 ${cashReversed('expense', 'e.id')} OR ${cashReversed('asset_purchase', 'e.id')},
                 ${recorded('e')}
            FROM expenses e ORDER BY e.posted_on, e.id`,
  },
  {
    name: 'Other income',
    area: 'Money',
    columns: [
      ['Date', 'date'],
      ['Category', 'text'],
      ['Amount', 'money'],
      ['Paid into', 'text'],
      ['Paid by', 'text'],
      ['Description', 'text'],
      ['Reversed', 'yes_no'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('i.posted_on')}, (SELECT name FROM income_categories WHERE id = i.category_id),
                 ${money('i.amount_kobo')}, ${account('i.money_account_id')}, i.payer, i.description,
                 ${cashReversed('other_income', 'i.id')}, ${recorded('i')}
            FROM other_income i ORDER BY i.posted_on, i.id`,
  },
  {
    name: 'Transfers',
    area: 'Money',
    columns: [
      ['Date', 'date'],
      ['From', 'text'],
      ['To', 'text'],
      ['Amount', 'money'],
      ['Reversal', 'yes_no'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('o.posted_on')}, ${account('o.money_account_id')}, ${account('i.money_account_id')},
                 ${money('o.amount_kobo')}, o.reverses_movement_id IS NOT NULL, ${recorded('o')}
            FROM cash_movements o
            JOIN cash_movements i ON i.transfer_id = o.transfer_id AND i.direction = 'in'
           WHERE o.source_type = 'transfer' AND o.direction = 'out'
           ORDER BY o.posted_on, o.id`,
  },
  {
    name: 'Reconciliations',
    area: 'Money',
    columns: [
      ['Month', 'text'],
      ['Account', 'text'],
      ['Bank statement says', 'money'],
      ['App says', 'money'],
      ['Difference', 'money'],
      ['Note', 'text'],
      ['Locked at', 'time'],
      ['Locked by', 'text'],
    ],
    sql: `SELECT ${month('r.month')}, ${account('r.money_account_id')}, ${money('r.statement_balance_kobo')},
                 ${money('r.app_balance_kobo')}, ${money('r.difference_kobo')}, r.note, ${at('r.locked_at')},
                 ${person('r.locked_by')}
            FROM reconciliations r ORDER BY r.month, 2`,
  },
  {
    name: 'Bank statements',
    area: 'Money',
    columns: [
      ['File', 'text'],
      ['Account', 'text'],
      ['From', 'date'],
      ['To', 'date'],
      ['Lines', 'count'],
      ['Added at', 'time'],
      ['Added by', 'text'],
    ],
    sql: `SELECT file_name, ${account('money_account_id')}, ${day('statement_from')}, ${day('statement_to')},
                 line_count, ${at('imported_at')}, ${person('imported_by')}
            FROM bank_statement_imports ORDER BY imported_at`,
  },
  {
    name: 'Bank statement lines',
    area: 'Money',
    columns: [
      ['Date', 'date'],
      ['Account', 'text'],
      ['In or out', 'text'],
      ['Amount', 'money'],
      ['Narration', 'text'],
      ['Reference', 'text'],
      ['Status', 'text'],
      ['Matched to', 'text'],
      ['Why skipped', 'text'],
      ['Matched or skipped by', 'text'],
      ['At', 'time'],
    ],
    sql: `SELECT ${day('l.posted_on')}, ${account('l.money_account_id')}, ${words('l.direction')},
                 ${money('l.amount_kobo')}, l.narration, l.reference, ${words('l.status')},
                 (SELECT string_agg(CASE x.source_type WHEN 'other_income' THEN 'Other income'
                                                       WHEN 'payroll' THEN 'Salaries'
                                                       ELSE ${words('x.source_type')} END
                                    || ' ' || to_char(x.amount_kobo / 100.0, 'FM999,999,999,990.00'), '; ')
                    FROM bank_statement_matches x WHERE x.statement_line_id = l.id),
                 l.skip_reason, ${person('l.matched_by')}, ${at('l.matched_at')}
            FROM bank_statement_lines l ORDER BY l.posted_on, l.id`,
  },

  // Salaries
  {
    name: 'Staff',
    area: 'Salaries',
    columns: [
      ['Staff number', 'text'],
      ['Name', 'text'],
      ['Job', 'text'],
      ['Staff type', 'text'],
      ['Phone', 'text'],
      ['Email', 'text'],
      ['Employed on', 'date'],
      ['Left on', 'date'],
      ['Status', 'text'],
      ['Bank', 'text'],
      ['Account ends in', 'text'],
      ['Account name', 'text'],
    ],
    sql: `SELECT staff_no, full_name, role_title,
                 CASE staff_type WHEN 'teaching' THEN 'Teaching' ELSE 'Non-teaching' END,
                 phone, email, ${day('employed_on')}, ${day('left_on')}, ${words('status')},
                 bank_name, bank_account_last4, bank_account_name
            FROM staff ORDER BY staff_no`,
  },
  {
    name: 'Staff pay items',
    area: 'Salaries',
    columns: [
      ['Staff number', 'text'],
      ['Name', 'text'],
      ['Pay item', 'text'],
      ['Amount a month', 'money'],
      ['On', 'yes_no'],
      ['From', 'text'],
    ],
    sql: `SELECT ${staffNo('x.staff_id')}, ${staffName('x.staff_id')}, ${payItem('x.pay_component_id')},
                 ${money('x.amount_kobo')}, x.enabled, ${month('x.effective_from_month')}
            FROM staff_pay_components x ORDER BY 1, x.effective_from_month, 3`,
  },
  {
    name: 'Staff rent',
    area: 'Salaries',
    columns: [
      ['Staff number', 'text'],
      ['Name', 'text'],
      ['Rent paid a year', 'money'],
      ['From', 'text'],
      ...RECORDED,
    ],
    sql: `SELECT ${staffNo('x.staff_id')}, ${staffName('x.staff_id')}, ${money('x.yearly_rent_kobo')},
                 ${month('x.effective_from_month')}, ${recorded('x')}
            FROM staff_rents x ORDER BY 1, x.effective_from_month, x.created_at`,
  },
  {
    name: 'Loans and advances',
    area: 'Salaries',
    columns: [
      ['Staff number', 'text'],
      ['Name', 'text'],
      ['Kind', 'text'],
      ['Reason', 'text'],
      ['Amount given', 'money'],
      ['Paid back a month', 'money'],
      ['From', 'text'],
      ['Still owed', 'money'],
      ['Status', 'text'],
      ...RECORDED,
    ],
    sql: `SELECT ${staffNo('l.staff_id')}, ${staffName('l.staff_id')}, ${words('l.kind')}, l.reason,
                 ${money('l.principal_kobo')}, ${money('l.monthly_repayment_kobo')}, ${month('l.start_month')},
                 ${money('l.balance_kobo')}, ${words('l.status')}, ${recorded('l')}
            FROM staff_loans l ORDER BY l.start_month, 1`,
  },
  {
    name: 'Payrolls',
    area: 'Salaries',
    columns: [
      ['Month', 'text'],
      ['Status', 'text'],
      ['Gross pay', 'money'],
      ['Net pay', 'money'],
      ['Paid from', 'text'],
      ['Paid on', 'date'],
      ['Submitted by', 'text'],
      ['Approved by', 'text'],
    ],
    sql: `SELECT ${month('month')}, ${words('status')}, ${money('total_gross_kobo')}, ${money('total_net_kobo')},
                 ${account('money_account_id')}, ${day('paid_on')}, ${person('submitted_by')},
                 ${person('approved_by')}
            FROM payroll_runs ORDER BY month`,
  },
  {
    name: 'Payslips',
    area: 'Salaries',
    columns: [
      ['Month', 'text'],
      ['Staff number', 'text'],
      ['Name', 'text'],
      ['Days employed', 'count'],
      ['Days in month', 'count'],
      ['Gross pay', 'money'],
      ['Deductions', 'money'],
      ['Net pay', 'money'],
    ],
    sql: `SELECT ${month('r.month')}, ${staffNo('p.staff_id')}, ${staffName('p.staff_id')}, p.days_employed,
                 p.days_in_month, ${money('p.gross_kobo')}, ${money('p.total_deductions_kobo')},
                 ${money('p.net_kobo')}
            FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id
           ORDER BY r.month, 2`,
  },
  {
    name: 'Payslip lines',
    area: 'Salaries',
    columns: [
      ['Month', 'text'],
      ['Staff number', 'text'],
      ['Line', 'text'],
      ['Kind', 'text'],
      ['Amount', 'money'],
    ],
    sql: `SELECT ${month('r.month')}, ${staffNo('p.staff_id')}, l.description,
                 CASE WHEN l.loan_id IS NOT NULL THEN 'Loan repayment'
                      ELSE (SELECT CASE kind WHEN 'earning' THEN 'Earning' WHEN 'deduction' THEN 'Deduction'
                                             ELSE 'School''s contribution' END
                              FROM pay_components WHERE id = l.pay_component_id) END,
                 ${money('l.amount_kobo')}
            FROM payslip_lines l
            JOIN payslips p ON p.id = l.payslip_id
            JOIN payroll_runs r ON r.id = p.payroll_run_id
           ORDER BY r.month, 2, l.id`,
  },
  {
    name: 'Payslip changes',
    area: 'Salaries',
    columns: [
      ['Month', 'text'],
      ['Staff number', 'text'],
      ['Pay item', 'text'],
      ['Amount this month', 'money'],
      ['Note', 'text'],
    ],
    sql: `SELECT ${month('r.month')}, ${staffNo('a.staff_id')}, ${payItem('a.pay_component_id')},
                 ${money('a.amount_kobo')}, a.note
            FROM payslip_adjustments a JOIN payroll_runs r ON r.id = a.payroll_run_id
           ORDER BY r.month, 2, 3`,
  },
  {
    name: 'Remittances',
    area: 'Salaries',
    columns: [
      ['Month', 'text'],
      ['Pay item', 'text'],
      ['Amount to pay over', 'money'],
    ],
    sql: `SELECT ${month('r.month')}, ${payItem('x.pay_component_id')}, ${money('x.amount_kobo')}
            FROM payroll_remittances x JOIN payroll_runs r ON r.id = x.payroll_run_id
           ORDER BY r.month, 2`,
  },

  // Stock and assets
  {
    name: 'Stock movements',
    area: 'Stock and assets',
    columns: [
      ['Date', 'date'],
      ['Code', 'text'],
      ['Item', 'text'],
      ['Movement', 'text'],
      ['Quantity', 'count'],
      ['Cost each', 'money'],
      ['Total cost', 'money'],
      ['Supplier', 'text'],
      ['Sold to (admission number)', 'text'],
      ['Given to', 'text'],
      ['Reason', 'text'],
      ['Paid from', 'text'],
      ['In stock after', 'count'],
      ...RECORDED,
    ],
    sql: `SELECT ${day('m.posted_on')}, i.sku, i.name, ${words('m.movement_type')}, m.qty,
                 ${money('m.unit_cost_kobo')}, ${money('m.total_cost_kobo')}, m.supplier,
                 ${admissionNo('m.student_id')}, m.issued_to, m.reason, ${account('m.money_account_id')},
                 m.qty_after, ${recorded('m')}
            FROM stock_movements m JOIN inventory_items i ON i.id = m.item_id
           ORDER BY m.posted_on, m.id`,
  },
  {
    name: 'Stock counts',
    area: 'Stock and assets',
    columns: [
      ['Counted on', 'date'],
      ['Status', 'text'],
      ['Counted by', 'text'],
      ['Code', 'text'],
      ['Item', 'text'],
      ['In the app', 'count'],
      ['Counted', 'count'],
    ],
    sql: `SELECT ${day('c.counted_on')}, ${words('c.status')}, ${person('c.counted_by')}, i.sku, i.name,
                 l.system_qty, l.counted_qty
            FROM stock_count_lines l
            JOIN stock_counts c ON c.id = l.stock_count_id
            JOIN inventory_items i ON i.id = l.item_id
           ORDER BY c.counted_on, c.id, i.sku`,
  },
  {
    name: 'Assets',
    area: 'Stock and assets',
    columns: [
      ['Tag', 'text'],
      ['Asset', 'text'],
      ['Category', 'text'],
      ['Bought on', 'date'],
      ['Cost', 'money'],
      ['Worth at the end', 'money'],
      ['Useful life (years)', 'count'],
      ['Where', 'text'],
      ['Looked after by', 'text'],
      ['Supplier', 'text'],
      ['Status', 'text'],
      ['Notes', 'text'],
    ],
    sql: `SELECT tag_code, name, (SELECT name FROM asset_categories WHERE id = category_id),
                 ${day('purchased_on')}, ${money('cost_kobo')}, ${money('residual_kobo')}, useful_life_years,
                 location, responsible_person, supplier, ${words('status')}, notes
            FROM assets ORDER BY tag_code`,
  },
  {
    name: 'Asset disposals',
    area: 'Stock and assets',
    columns: [
      ['Tag', 'text'],
      ['Asset', 'text'],
      ['Disposed on', 'date'],
      ['How', 'text'],
      ['Money received', 'money'],
      ['Book value then', 'money'],
      ['Gain (minus: loss)', 'money'],
      ['Paid into', 'text'],
    ],
    sql: `SELECT a.tag_code, a.name, ${day('d.disposed_on')}, ${words('d.kind')}, ${money('d.proceeds_kobo')},
                 ${money('d.nbv_at_disposal_kobo')}, ${money('d.gain_loss_kobo')},
                 ${account('d.money_account_id')}
            FROM asset_disposals d JOIN assets a ON a.id = d.asset_id
           ORDER BY d.disposed_on, a.tag_code`,
  },

  // Records
  {
    name: 'Approvals',
    area: 'Records',
    columns: [
      ['Asked at', 'time'],
      ['For', 'text'],
      ['Asked by', 'text'],
      ['Status', 'text'],
      ['Decided by', 'text'],
      ['Decided at', 'time'],
      ['Note', 'text'],
    ],
    sql: `SELECT ${at('requested_at')}, ${words('kind')}, ${person('requested_by')}, ${words('status')},
                 ${person('decided_by')}, ${at('decided_at')}, note
            FROM approvals ORDER BY requested_at, id`,
  },
  {
    name: 'People',
    area: 'Records',
    columns: [
      ['Name', 'text'],
      ['Email', 'text'],
      ['Phone', 'text'],
      ['Role', 'text'],
      ['Active', 'yes_no'],
      ['Last signed in', 'time'],
    ],
    sql: `SELECT full_name, email, phone, ${words('role')}, is_active, ${at('last_login_at')}
            FROM users ORDER BY full_name`,
  },
  {
    name: 'Office PCs',
    area: 'Records',
    columns: [
      ['PC', 'text'],
      ['Registered by', 'text'],
      ['Receipt letter', 'text'],
      ['Next receipt number', 'count'],
      ['Last sync', 'time'],
      ['In use', 'yes_no'],
    ],
    sql: `SELECT name, ${person('user_id')}, receipt_prefix, receipt_next_seq, ${at('last_synced_at')},
                 is_active
            FROM devices WHERE receipt_prefix IS NOT NULL ORDER BY receipt_prefix`,
  },
  {
    name: 'Nightly balance checks',
    area: 'Records',
    columns: [
      ['Checked at', 'time'],
      ['Students checked', 'count'],
      ['Differences found', 'count'],
    ],
    sql: `SELECT ${at('checked_at')}, students_checked, differences_found
            FROM balance_checks ORDER BY checked_at`,
  },
  {
    name: 'Audit log',
    area: 'Records',
    columns: [
      ['At', 'time'],
      ['Who', 'text'],
      ['Did', 'text'],
      ['Record', 'text'],
      ['Before', 'text'],
      ['After', 'text'],
      ['Reason', 'text'],
      ['PC', 'text'],
    ],
    sql: `SELECT ${at('created_at')}, ${person('user_id')}, ${words('action')}, ${words('entity_type')},
                 before::text, after::text, reason, ${pc('device_id')}
            FROM audit_log ORDER BY created_at, id`,
  },
];
