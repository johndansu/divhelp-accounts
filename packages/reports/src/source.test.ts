import { describe, expect, it } from 'vitest';
import { big } from './source.js';

describe('big(): a whole number of kobo from a query', () => {
  it('reads bigint, whole numbers and whole-number text', () => {
    expect(big(12n)).toBe(12n);
    expect(big(4500)).toBe(4500n);
    expect(big(-300)).toBe(-300n);
    expect(big('9007199254740993')).toBe(9007199254740993n);
    expect(big('-25')).toBe(-25n);
  });

  it('reads nothing as zero', () => {
    expect(big(null)).toBe(0n);
    expect(big(undefined)).toBe(0n);
    expect(big('')).toBe(0n);
  });

  it('stops on a fraction instead of dropping it', () => {
    expect(() => big(12.5)).toThrow(TypeError);
    expect(() => big('12.5')).toThrow('got 12.5');
    expect(() => big(Number.MAX_SAFE_INTEGER + 2)).toThrow(TypeError);
    expect(() => big('1e3')).toThrow(TypeError);
    expect(() => big(true)).toThrow(TypeError);
  });
});
