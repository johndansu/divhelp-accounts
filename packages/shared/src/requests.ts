import { z } from 'zod';

// What the API accepts, shared so the screens check forms the same way. Messages are the
// words a person sees, so they are plain and say what to do.

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter an email address, for example name@example.com.' }));

/**
 * Long enough to resist guessing; no other rules, so people can use a phrase. At least 8
 * characters (John, 2 Jan 2027: 10 was too long for the office).
 */
export const PASSWORD_MIN_LENGTH = 8;
const newPassword = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(200, 'Use at most 200 characters.');

const code = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.');

/** Kobo travel as text in JSON, so no amount ever passes through a float. */
const koboText = z.string().regex(/^\d+$/, 'Enter a whole number of kobo.');

const requiredText = (what: string, max = 500) =>
  z.string().trim().min(1, `Enter ${what}.`).max(max, `Keep ${what} under ${max} characters.`);

export const signInRequest = z.object({
  email,
  password: z.string().min(1, 'Enter your password.').max(200),
  /**
   * Sent with a temporary password, after the server answered `new_password`: it replaces the
   * temporary one in the same step, so no session ever runs on a temporary password.
   */
  newPassword: newPassword.optional(),
});

export const codeRequest = z.object({ code });

export const changePasswordRequest = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.').max(200),
  newPassword,
});

export const createUserRequest = z.object({
  fullName: requiredText('the full name', 120),
  email,
  phone: z.string().trim().max(30).optional(),
  role: z.enum(['accountant', 'admin', 'proprietor']),
});

export const registerDeviceRequest = z.object({
  name: requiredText('a name for this PC', 60),
  receiptPrefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{1,3}$/, 'Use one to three letters, for example A.'),
});

export const reversalRequest = z.object({ reason: requiredText('the reason') });

export const decisionRequest = z.object({ note: z.string().trim().max(500).optional() });

export const approvalThresholdsRequest = z.object({
  discountKobo: koboText,
  stockAdjustmentKobo: koboText,
});

/** The longest screen lock an Admin can choose, in minutes (4 hours). */
export const SESSION_LOCK_MAX_MINUTES = 240;

/**
 * Screen lock times until an Admin changes them (docs/03): 1 hour on office PCs, because the
 * office can be busy for long stretches, and 30 minutes on phones and other browsers, where a
 * lost device is the bigger risk (John, 1 Jan 2027). The database default matches.
 */
export const SESSION_LOCK_DEFAULTS = { officePcMinutes: 60, otherMinutes: 30 } as const;

export const sessionLockRequest = z.object({
  officePcMinutes: z.number().int().min(1).max(SESSION_LOCK_MAX_MINUTES),
  otherMinutes: z.number().int().min(1).max(SESSION_LOCK_MAX_MINUTES),
});

export type SignInRequest = z.infer<typeof signInRequest>;
export type CreateUserRequest = z.infer<typeof createUserRequest>;
export type RegisterDeviceRequest = z.infer<typeof registerDeviceRequest>;
export type ApprovalThresholdsRequest = z.infer<typeof approvalThresholdsRequest>;
export type SessionLockRequest = z.infer<typeof sessionLockRequest>;
