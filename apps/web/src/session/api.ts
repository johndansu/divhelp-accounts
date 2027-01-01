import type { Role } from '@divhelp/shared';
import { noteServerTime } from './clock.js';

/** The server could not be reached at all: not an error on an office PC (docs/04). */
export class NoConnection extends Error {
  constructor() {
    super('No internet connection.');
  }
}

/** The server answered with a refusal; the message is in plain words, for the screen. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Calls the API on the same origin (/api, as Nginx serves it), with the session cookie. */
export function api<T>(path: string, body?: unknown): Promise<T> {
  return send<T>(body === undefined ? 'GET' : 'POST', path, body);
}

/** A change to a record that already exists (setup pages). */
export function apiPut<T>(path: string, body: unknown): Promise<T> {
  return send<T>('PUT', path, body);
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!navigator.onLine) throw new NoConnection();
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new NoConnection();
  }
  noteServerTime(response.headers.get('date'));
  // A proxy with no API behind it answers 502 to 504: the same as no connection.
  if (response.status >= 502 && response.status <= 504) throw new NoConnection();
  const text = await response.text();
  const parsed: unknown = text === '' ? null : JSON.parse(text);
  if (!response.ok) throw new ApiError(response.status, messageOf(response.status, parsed));
  return parsed as T;
}

const SERVER_FAULT = 'Something went wrong on the server. Try again.';

function messageOf(status: number, body: unknown): string {
  // A fault on the server says "Internal server error": jargon on the screen, so plain words.
  if (status >= 500) return SERVER_FAULT;
  const message = (body as { message?: unknown } | null)?.message;
  if (typeof message === 'string') return message;
  if (Array.isArray(message) && typeof message[0] === 'string') return message[0];
  return SERVER_FAULT;
}

/** GET /auth/me (apps/api auth.service me()). */
export interface Me {
  readonly user: { readonly id: string; readonly fullName: string; readonly role: Role };
  readonly device: {
    readonly id: string;
    readonly name: string;
    readonly receiptPrefix: string | null;
    readonly officePc: boolean;
  };
  readonly lockAfterMinutes: number;
}

export type SignInAnswer =
  /** A temporary password: no session yet, until a new password is sent with it. */
  | { readonly stage: 'new_password' }
  | { readonly stage: 'awaiting_code' | 'active'; readonly needsAuthenticatorSetup: boolean };

/** POST /auth/authenticator/start: shown once, at the first sign-in with codes on. */
export interface AuthenticatorSetup {
  /** The link the authenticator app reads, as a PNG data URL. */
  readonly qrDataUrl: string;
  /** The same secret written out, for typing into the app by hand. */
  readonly secret: string;
  /** otpauth:// link: opens the authenticator app when set up on the phone itself. */
  readonly uri: string;
}
