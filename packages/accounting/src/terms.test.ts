import { describe, expect, it } from 'vitest';
import { canChangeBill, openTerm, studentsToBill } from './terms.js';

const terms = [
  { id: 'first', status: 'closed' as const },
  { id: 'second', status: 'open' as const },
  { id: 'third', status: 'planned' as const },
];

describe('openTerm', () => {
  it('T1: refuses to open a second term while one is open', () => {
    expect(openTerm(terms, 'third', { closeOpenTerm: false })).toMatchObject({
      ok: false,
      refusal: { code: 'term_already_open' },
    });
  });

  it('rules §9 step 5: opening the new term closes the previous one', () => {
    expect(openTerm(terms, 'third', { closeOpenTerm: true })).toEqual({
      ok: true,
      value: { open: 'third', close: 'second' },
    });
    expect(openTerm([{ id: 'a', status: 'planned' }], 'a', { closeOpenTerm: false })).toEqual({
      ok: true,
      value: { open: 'a', close: null },
    });
  });

  it('only opens a planned term', () => {
    expect(openTerm(terms, 'first', { closeOpenTerm: true })).toMatchObject({
      ok: false,
      refusal: { code: 'term_not_planned' },
    });
    expect(openTerm(terms, 'missing', { closeOpenTerm: true })).toMatchObject({
      ok: false,
      refusal: { code: 'term_not_planned' },
    });
  });
});

describe('canChangeBill', () => {
  it('T3: refuses changes to a bill in a closed term', () => {
    expect(canChangeBill('closed')).toMatchObject({ ok: false, refusal: { code: 'term_closed' } });
    expect(canChangeBill('open')).toEqual({ ok: true, value: true });
    expect(canChangeBill('planned')).toEqual({ ok: true, value: true });
  });
});

describe('studentsToBill', () => {
  it('T2: active students only', () => {
    const students = [
      { id: 'a', status: 'active' as const },
      { id: 'w', status: 'withdrawn' as const },
      { id: 'g', status: 'graduated' as const },
      { id: 'b', status: 'active' as const },
    ];
    expect(studentsToBill(students).map((s) => s.id)).toEqual(['a', 'b']);
  });
});
