import { z } from 'zod';

// What the API accepts, shared so the screens check forms the same way. Messages are the
// words a person sees, so they are plain and say what to do.

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter an email address, for example name@example.com.' }));

/** Long enough to resist guessing; no other rules, so people can use a phrase. */
export const PASSWORD_MIN_LENGTH = 10;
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

export const sessionLockRequest = z.object({
  officePcMinutes: z.number().int().min(1).max(240),
  otherMinutes: z.number().int().min(1).max(240),
});

export type SignInRequest = z.infer<typeof signInRequest>;
export type CreateUserRequest = z.infer<typeof createUserRequest>;
export type RegisterDeviceRequest = z.infer<typeof registerDeviceRequest>;
export type ApprovalThresholdsRequest = z.infer<typeof approvalThresholdsRequest>;
export type SessionLockRequest = z.infer<typeof sessionLockRequest>;
