import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Action, Role } from '@divhelp/shared';
import type { HttpRequest } from './cookies.js';

/** The signed-in person making a request, as the guard found them. */
export interface Actor {
  readonly userId: string;
  readonly role: Role;
  readonly fullName: string;
  readonly sessionId: string;
  readonly deviceId: string;
  /** A registered office PC: it has a receipt prefix. */
  readonly officePc: boolean;
}

export const ACCESS_KEY = 'divhelp:access';

export type Access =
  | { readonly kind: 'public' }
  | { readonly kind: 'signed_in' }
  /** Waiting for the authenticator code: only the code and setup routes. */
  | { readonly kind: 'awaiting_code' }
  /** At least one of these actions must be allowed (docs/03). */
  | { readonly kind: 'can'; readonly actions: readonly Action[] };

/** No sign-in needed: the health check and signing in itself. */
export const Public = () => SetMetadata(ACCESS_KEY, { kind: 'public' } satisfies Access);

/** Anyone signed in, whatever their role. */
export const SignedIn = () => SetMetadata(ACCESS_KEY, { kind: 'signed_in' } satisfies Access);

export const AwaitingCode = () =>
  SetMetadata(ACCESS_KEY, { kind: 'awaiting_code' } satisfies Access);

/**
 * The role must be able to start at least one of these actions, directly or as a request.
 * A route with none of these decorators is refused: the guard never guesses.
 */
export const Can = (...actions: [Action, ...Action[]]) =>
  SetMetadata(ACCESS_KEY, { kind: 'can', actions } satisfies Access);

/** The signed-in person, for a route behind @SignedIn or @Can. */
export const CurrentActor = createParamDecorator((_: unknown, context: ExecutionContext): Actor => {
  const actor = context.switchToHttp().getRequest<HttpRequest>().actor;
  if (actor === undefined)
    throw new Error('CurrentActor used on a route with no signed-in person.');
  return actor;
});
