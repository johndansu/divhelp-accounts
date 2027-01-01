import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkWithoutEval } from './zod-settings.js';

describe('checkWithoutEval', () => {
  afterEach(() => {
    z.config({ jitless: false });
  });

  it('tells Zod not to try eval, and checks still work', () => {
    checkWithoutEval();
    expect(z.config().jitless).toBe(true);
    // Objects are what Zod would have compiled with eval.
    const term = z.object({ name: z.string().min(1), weeks: z.number().int() });
    expect(term.parse({ name: 'First Term', weeks: 13 })).toEqual({
      name: 'First Term',
      weeks: 13,
    });
    expect(term.safeParse({ name: '', weeks: 13 }).success).toBe(false);
  });
});
