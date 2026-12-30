import type { NestExpressApplication } from '@nestjs/platform-express';

/**
 * Headers on every API answer (security review, prompt 19). Answers carry students' balances,
 * salaries and, on a "Show", staff bank details, so no browser, proxy or shared cache may keep
 * a copy. The web app's own files get their headers from Nginx (docs/08, docs/13).
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // The API answers JSON only; nothing of it is ever shown in a frame.
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

export function addSecurityHeaders(app: NestExpressApplication): void {
  // Express names itself in X-Powered-By; there is no reason to tell anyone.
  app.disable('x-powered-by');
  app.use(
    (
      _request: unknown,
      response: { setHeader(name: string, value: string): void },
      next: () => void,
    ) => {
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
      next();
    },
  );
}
