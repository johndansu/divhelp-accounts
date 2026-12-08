/**
 * John, 4 Dec 2026: authenticator codes are off for now, and he will switch them on later
 * with AUTHENTICATOR_REQUIRED=true, once the code screen (docs/04 S2) is built. Read each time
 * so the tests can switch it on. Used by sign-in and by the create-admin command's message.
 */
export function authenticatorRequired(): boolean {
  return process.env.AUTHENTICATOR_REQUIRED === 'true';
}
