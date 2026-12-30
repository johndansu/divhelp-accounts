/**
 * Authenticator codes for the Proprietor and Admins, on with AUTHENTICATOR_REQUIRED=true (John,
 * 4 Dec 2026; switched on for go-live by security review S6, 30 Dec 2026, now that the code
 * screen, docs/04 S2, is built). Read each time so the tests can switch it on. Used by sign-in
 * and by the create-admin command's message.
 */
export function authenticatorRequired(): boolean {
  return process.env.AUTHENTICATOR_REQUIRED === 'true';
}
