import { z } from 'zod';

/**
 * For the web app, through `@divhelp/shared/without-eval`. Zod tries `Function('')` to see
 * whether it may build faster checks with eval, when each schema is made. The live server's Content-Security-Policy refuses eval
 * (deploy/nginx/divhelp/headers.conf), so every page load logged a refused eval, and Zod used
 * its ordinary checks anyway. This skips the try; the results are the same.
 */
export function checkWithoutEval(): void {
  z.config({ jitless: true });
}
