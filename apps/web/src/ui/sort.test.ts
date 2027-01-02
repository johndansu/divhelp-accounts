import { describe, expect, it } from 'vitest';
import { nextSort, sortRows } from './sort.js';

describe('sorting a list', () => {
  const rows = [
    { name: 'Tunde', no: 'DHS/2026/0010', owes: 5_000_000n, bill: 12 as number | null },
    { name: 'ada', no: 'DHS/2026/0002', owes: 0n, bill: null },
    { name: 'Bola', no: 'DHS/2026/0100', owes: 17_500_000n, bill: 3 },
  ];

  it('sorts names as people read them, whatever the capitals', () => {
    expect(sortRows(rows, (row) => row.name, 'asc').map((row) => row.name)).toEqual([
      'ada',
      'Bola',
      'Tunde',
    ]);
  });

  it('sorts admission numbers by their number: 2 before 10 before 100', () => {
    expect(sortRows(rows, (row) => row.no, 'asc').map((row) => row.no)).toEqual([
      'DHS/2026/0002',
      'DHS/2026/0010',
      'DHS/2026/0100',
    ]);
  });

  it('sorts money in kobo, largest first when asked', () => {
    expect(sortRows(rows, (row) => row.owes, 'desc').map((row) => row.name)).toEqual([
      'Bola',
      'Tunde',
      'ada',
    ]);
  });

  it('puts blanks last whichever way it sorts', () => {
    expect(sortRows(rows, (row) => row.bill, 'asc').map((row) => row.name)).toEqual([
      'Bola',
      'Tunde',
      'ada',
    ]);
    expect(sortRows(rows, (row) => row.bill, 'desc').map((row) => row.name)).toEqual([
      'Tunde',
      'Bola',
      'ada',
    ]);
  });

  it('keeps the order of rows that tie, and leaves the list it was given alone', () => {
    const tied = [
      { id: 1, v: 'a' },
      { id: 2, v: 'a' },
      { id: 3, v: 'a' },
    ];
    expect(sortRows(tied, (row) => row.v, 'desc').map((row) => row.id)).toEqual([1, 2, 3]);
    const before = rows.map((row) => row.name);
    sortRows(rows, (row) => row.name, 'desc');
    expect(rows.map((row) => row.name)).toEqual(before);
  });

  it('turns the same column round, and starts a new one the way it says', () => {
    expect(nextSort(undefined, 'owes', 'desc')).toEqual({ key: 'owes', direction: 'desc' });
    expect(nextSort({ key: 'owes', direction: 'desc' }, 'owes', 'desc')).toEqual({
      key: 'owes',
      direction: 'asc',
    });
    expect(nextSort({ key: 'owes', direction: 'asc' }, 'name', 'asc')).toEqual({
      key: 'name',
      direction: 'asc',
    });
  });
});
