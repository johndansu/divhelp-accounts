import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayInWords,
  daysEmployedInMonth,
  daysInMonth,
  isOnOrBetween,
  monthIndex,
  monthOf,
  parseIsoDate,
  parseYearMonth,
  weekStart,
} from './dates.js';

describe('parseIsoDate', () => {
  it('reads a calendar date', () => {
    expect(parseIsoDate('2026-09-08')).toEqual({ year: 2026, month: 9, day: 8 });
    expect(parseIsoDate('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 });
  });

  it.each(['2026-9-8', '2026-13-01', '2026-00-10', '2026-02-29', '2026-04-31', '2026-01-00', ''])(
    'refuses "%s"',
    (text) => {
      expect(() => parseIsoDate(text)).toThrow(RangeError);
    },
  );
});

describe('parseYearMonth', () => {
  it('reads a month', () => {
    expect(parseYearMonth('2026-10')).toEqual({ year: 2026, month: 10 });
  });

  it.each(['2026-1', '2026-13', '2026-00', '2026-10-01'])('refuses "%s"', (text) => {
    expect(() => parseYearMonth(text)).toThrow(RangeError);
  });
});

describe('daysInMonth', () => {
  it.each([
    [2026, 1, 31],
    [2026, 2, 28],
    [2028, 2, 29],
    [2100, 2, 28],
    [2000, 2, 29],
    [2026, 4, 30],
  ])('%s-%s has %s days', (year, month, days) => {
    expect(daysInMonth(year, month)).toBe(days);
  });
});

describe('monthIndex and monthOf', () => {
  it('counts months so that the gap between two dates is a subtraction', () => {
    expect(monthIndex('2027-06-10') - monthIndex('2026-03-15')).toBe(15);
    expect(monthOf('2026-03-15')).toBe('2026-03');
  });
});

describe('isOnOrBetween', () => {
  it('includes both ends', () => {
    expect(isOnOrBetween('2026-09-01', '2026-09-01', '2026-09-07')).toBe(true);
    expect(isOnOrBetween('2026-09-07', '2026-09-01', '2026-09-07')).toBe(true);
    expect(isOnOrBetween('2026-09-08', '2026-09-01', '2026-09-07')).toBe(false);
    expect(isOnOrBetween('2026-08-31', '2026-09-01', '2026-09-07')).toBe(false);
  });
});

describe('daysEmployedInMonth', () => {
  it('counts the calendar days a staff member was employed in the month', () => {
    expect(daysEmployedInMonth('2026-10', '2026-10-10', null)).toBe(22);
    expect(daysEmployedInMonth('2026-10', '2020-01-01', null)).toBe(31);
    expect(daysEmployedInMonth('2026-10', '2020-01-01', '2026-10-15')).toBe(15);
    expect(daysEmployedInMonth('2026-10', '2026-10-10', '2026-10-10')).toBe(1);
  });

  it('is zero when they joined after, or left before, the month', () => {
    expect(daysEmployedInMonth('2026-10', '2026-11-01', null)).toBe(0);
    expect(daysEmployedInMonth('2026-10', '2020-01-01', '2026-09-30')).toBe(0);
  });
});

describe('addDays and weekStart', () => {
  it('moves across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-09-08', 0)).toBe('2026-09-08');
  });

  it('finds the Monday on or before a date', () => {
    expect(weekStart('2026-12-07')).toBe('2026-12-07'); // a Monday
    expect(weekStart('2026-12-06')).toBe('2026-11-30'); // a Sunday counts in the week before
    expect(weekStart('2026-12-09')).toBe('2026-12-07'); // a Wednesday
    expect(weekStart('2027-01-02')).toBe('2026-12-28'); // a Saturday, across the year
  });
});

describe('dayInWords', () => {
  it('writes a date as the school does', () => {
    expect(dayInWords('2026-09-01')).toBe('1 Sep 2026');
    expect(dayInWords('2026-12-31')).toBe('31 Dec 2026');
    expect(dayInWords('2027-01-04')).toBe('4 Jan 2027');
  });
});
