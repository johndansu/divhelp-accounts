/**
 * The two cookies. Both are httpOnly, so page scripts never see them, and SameSite=Strict,
 * so another site cannot make the browser send them. Secure outside development.
 */
export const SESSION_COOKIE = 'divhelp_session';
export const DEVICE_COOKIE = 'divhelp_device';

/** Long enough that a registered PC stays registered; clearing the browser undoes it. */
export const DEVICE_COOKIE_DAYS = 400;

export interface CookieOptions {
  httpOnly: true;
  sameSite: 'strict';
  secure: boolean;
  path: '/';
  maxAge?: number;
}

export function cookieOptions(maxAgeMs?: number): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    ...(maxAgeMs === undefined ? {} : { maxAge: maxAgeMs }),
  };
}

/** Reads one cookie from a Cookie header. Values here are base64url, so nothing to unescape. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return undefined;
}

/** The parts of Express's request and response the auth code uses. */
export interface HttpRequest {
  headers: Record<string, string | string[] | undefined>;
  method: string;
  ip?: string;
  actor?: import('./actor.js').Actor;
}

export interface HttpResponse {
  cookie(name: string, value: string, options: CookieOptions): unknown;
  clearCookie(name: string, options: CookieOptions): unknown;
}

export function cookieHeader(request: HttpRequest): string | undefined {
  const header = request.headers.cookie;
  return Array.isArray(header) ? header.join('; ') : header;
}
