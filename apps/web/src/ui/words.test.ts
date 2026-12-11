import { describe, expect, it } from 'vitest';
import { count } from './words.js';

describe('count', () => {
  it('uses the single word only for exactly one', () => {
    expect(count(1, 'discount', 'discounts')).toBe('1 discount');
    expect(count(0, 'discount', 'discounts')).toBe('0 discounts');
    expect(count(2, 'student', 'students')).toBe('2 students');
  });

  it('groups thousands as the school writes them', () => {
    expect(count(1250, 'student', 'students')).toBe('1,250 students');
  });
});
