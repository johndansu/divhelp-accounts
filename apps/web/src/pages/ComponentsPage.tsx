import { formatNaira, kobo } from '@divhelp/shared';
import { Plus, Printer, Save } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  MessagesProvider,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  Toast,
} from '../ui/index.js';

// Development only (prompt 06, item 7): every shared component in every state, in one place,
// for the design review (prompt 17). Figures are realistic samples, not real records.

interface Line {
  readonly id: string;
  readonly item: string;
  readonly billed: bigint;
  readonly paid: bigint;
  readonly reversed?: boolean;
}

const LINES: readonly Line[] = [
  { id: '1', item: 'Tuition (after 10% sibling discount)', billed: 10_800_000n, paid: 8_000_000n },
  { id: '2', item: 'Development levy', billed: 1_500_000n, paid: 0n },
  { id: '3', item: 'Books', billed: 2_250_050n, paid: 2_250_050n },
  { id: '4', item: 'Payment A-000117 (reversed)', billed: 0n, paid: 500_000n, reversed: true },
];

const naira = (amount: bigint) => formatNaira(kobo(amount));

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="stack" aria-labelledby={`c-${title}`}>
      <h2 id={`c-${title}`}>{title}</h2>
      {children}
    </section>
  );
}

export function ComponentsPage() {
  const [confirm, setConfirm] = useState<'plain' | 'destructive' | null>(null);
  const live = LINES.filter((line) => !line.reversed);
  const total = (pick: (line: Line) => bigint) => live.reduce((sum, line) => sum + pick(line), 0n);

  return (
    <MessagesProvider>
      <main className="page" id="content">
        <div className="page-head">
          <div className="stack">
            <h1>Components</h1>
            <p>Every shared component in every state. Development only.</p>
          </div>
          <Link to="/" className="btn btn--quiet">
            Back to the app
          </Link>
        </div>

        <Section title="Buttons">
          <div className="row">
            <Button variant="primary" icon={Save}>
              Save and print receipt
            </Button>
            <Button variant="secondary" icon={Printer}>
              Print bill
            </Button>
            <Button variant="quiet" icon={Plus}>
              Add student
            </Button>
            <Button variant="destructive">Cancel payment</Button>
          </div>
          <div className="row">
            <Button variant="primary" busy busyLabel="Saving…">
              Save
            </Button>
            <Button variant="secondary" disabled>
              Print bill
            </Button>
            <Button variant="quiet" disabled>
              Add student
            </Button>
          </div>
        </Section>

        <Section title="Fields">
          <div className="stack">
            <Input label="Amount" inputMode="numeric" defaultValue="98,000" help="Owes ₦98,000." />
            <Input label="Reference" placeholder="From the bank alert" />
            <Input
              label="Reference"
              defaultValue="GTB-7781"
              error="Same reference as receipt A-000123 into GTBank Fees. Check before saving."
            />
            <Input label="Admission number" defaultValue="DHC/2023/114" disabled />
            <Select
              label="Paid into"
              options={[
                { value: 'gtb', label: 'GTBank Fees' },
                { value: 'cash', label: 'Cash in hand' },
              ]}
              help="Remembers your last choice."
            />
            <Select
              label="Method"
              options={[{ value: '', label: 'Choose how they paid' }]}
              error="Choose how the payment was made."
            />
          </div>
        </Section>

        <Section title="Status">
          <div className="row">
            <StatusBadge status="paid">Paid</StatusBadge>
            <StatusBadge status="part-paid">Part paid</StatusBadge>
            <StatusBadge status="owing">Owes {naira(9_800_000n)}</StatusBadge>
            <StatusBadge status="credit">Credit {naira(500_000n)}</StatusBadge>
            <StatusBadge status="reversed">Reversed</StatusBadge>
            <StatusBadge status="warning">Low</StatusBadge>
            <StatusBadge status="error">Refused</StatusBadge>
            <StatusBadge status="count">2</StatusBadge>
          </div>
          <p>
            Receipt <span className="code">A-000123</span> · Reference{' '}
            <span className="code">GTB-7781</span> · Admission number{' '}
            <span className="code">DHC/2023/114</span>
          </p>
        </Section>

        <Section title="Table">
          <Table
            caption="First Term 2026/2027 bill"
            rows={LINES}
            rowKey={(line) => line.id}
            isReversed={(line) => line.reversed === true}
            columns={[
              { key: 'item', header: 'Item', cell: (line) => line.item },
              { key: 'billed', header: 'Billed', money: true, cell: (line) => naira(line.billed) },
              { key: 'paid', header: 'Paid so far', money: true, cell: (line) => naira(line.paid) },
              {
                key: 'left',
                header: 'Remaining',
                money: true,
                cell: (line) => naira(line.billed - line.paid),
              },
            ]}
            totals={{
              billed: naira(total((line) => line.billed)),
              paid: naira(total((line) => line.paid)),
              left: naira(total((line) => line.billed - line.paid)),
            }}
          />
          <Table
            caption="Dense table, for office PCs"
            dense
            rows={LINES.slice(0, 2)}
            rowKey={(line) => line.id}
            columns={[
              { key: 'item', header: 'Item', cell: (line) => line.item },
              { key: 'billed', header: 'Billed', money: true, cell: (line) => naira(line.billed) },
            ]}
          />
        </Section>

        <Section title="Messages">
          <Toast tone="success" text="Payment saved. Receipt A-000124." onClose={() => undefined} />
          <Toast tone="warning" text="Offline · saved on this PC." onClose={() => undefined} />
          <Toast tone="error" text="The receipt could not be printed. Check the printer." />
        </Section>

        <Section title="Confirmation">
          <div className="row">
            <Button variant="secondary" onClick={() => setConfirm('plain')}>
              Open a confirmation
            </Button>
            <Button variant="secondary" onClick={() => setConfirm('destructive')}>
              Open a destructive confirmation
            </Button>
          </div>
          <ConfirmDialog
            open={confirm === 'plain'}
            title="Close First Term 2026/2027?"
            confirmLabel="Close the term"
            onClose={() => setConfirm(null)}
            onConfirm={() => setConfirm(null)}
          >
            <p>
              Its bills and payments are locked once it closes. Changes after that are made as
              reversals in Second Term.
            </p>
          </ConfirmDialog>
          <ConfirmDialog
            open={confirm === 'destructive'}
            title="Cancel receipt A-000123?"
            confirmLabel="Cancel payment"
            destructive
            reason={{ label: 'Reason', help: 'For example: entered twice.' }}
            onClose={() => setConfirm(null)}
            onConfirm={() => setConfirm(null)}
          >
            <p>
              Cancel receipt <span className="code">A-000123</span> for{' '}
              <span className="money">{naira(5_000_000n)}</span>? The payment is removed from this
              PC and the receipt number is never used again.
            </p>
          </ConfirmDialog>
        </Section>

        <Section title="Empty, error and loading">
          <EmptyState
            title="No expenses this month"
            action={
              <Button variant="primary" icon={Plus}>
                Record expense
              </Button>
            }
          >
            No expenses this month. Record the first one.
          </EmptyState>
          <ErrorState title="The debtors list could not load" onRetry={() => undefined}>
            The server did not answer. Your work is safe on this PC; try again in a minute.
          </ErrorState>
          <Skeleton label="Loading the debtors list" />
        </Section>
      </main>
    </MessagesProvider>
  );
}
