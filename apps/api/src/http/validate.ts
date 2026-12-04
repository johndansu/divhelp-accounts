import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

/** Checks a request body against its shared schema; the first problem goes back in words. */
export function validate<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new BadRequestException(issue?.message ?? 'Check the details and try again.');
  }
  return result.data;
}
