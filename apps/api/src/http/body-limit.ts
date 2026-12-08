import type { NestExpressApplication } from '@nestjs/platform-express';

/**
 * An office PC sends a whole term's start in one entry when it syncs (docs/06 §3): about
 * 170 KB for 300 students. Express's default of 100 KB would turn it away, so JSON bodies may
 * be up to 2 MB. Nginx in front must allow the same (docs/13).
 */
export const JSON_BODY_LIMIT = '2mb';

export function allowLargeUploads(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
}
