/**
 * Sign-in request bodies. The address is trimmed and length-checked here;
 * Postgres compares it case-insensitively (`citext`). Passwords are never
 * trimmed: every character counts.
 */

import { z } from "zod";
import { passwordLimits } from "../limits";
import { charCount, emailSchema } from "./common";

/** `POST /api/auth/register` and `POST /api/auth/forgot` */
export const emailOnlySchema = z.object({ email: emailSchema });
export type EmailOnlyInput = z.output<typeof emailOnlySchema>;

export const PASSWORD_TOO_SHORT = `Use at least ${passwordLimits.min} characters`;
export const PASSWORD_TOO_LONG = `Use at most ${passwordLimits.max} characters`;
export const PASSWORD_IS_EMAIL = "Choose a password that is not your email address";

/** A new password: 10 to 200 characters, no composition rules. */
export const newPasswordSchema = z.string().superRefine((s, ctx) => {
  const n = charCount(s);
  if (n < passwordLimits.min) {
    ctx.addIssue({ code: z.ZodIssueCode.too_small, type: "string", minimum: passwordLimits.min, inclusive: true, message: PASSWORD_TOO_SHORT });
  } else if (n > passwordLimits.max) {
    ctx.addIssue({ code: z.ZodIssueCode.too_big, type: "string", maximum: passwordLimits.max, inclusive: true, message: PASSWORD_TOO_LONG });
  }
});

/**
 * True when a password is the account's own address (ignoring case and
 * surrounding spaces), which the rule forbids. The set-password form does
 * not know the address, so the server checks this once the link names it.
 */
export function passwordIsEmail(password: string, email: string): boolean {
  return password.trim().toLowerCase() === email.trim().toLowerCase();
}

/** `POST /api/auth/password`: the emailed token and the new password. */
export const setPasswordSchema = z.object({
  token: z.string().min(1).max(200),
  password: newPasswordSchema,
});
export type SetPasswordInput = z.output<typeof setPasswordSchema>;

/** `POST /api/auth/login`. Any non-empty password is checked; the length rule applies when one is chosen. */
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password").max(passwordLimits.max, PASSWORD_TOO_LONG),
});
export type LoginInput = z.output<typeof loginSchema>;

/** `POST /api/auth/dev-login` (registered only when `NODE_ENV = 'test'`). */
export const devLoginSchema = z.object({ email: emailSchema });
export type DevLoginInput = z.output<typeof devLoginSchema>;

/**
 * `POST /api/auth/email-change`: the new sign-in address, and the account's
 * current password. An account that signs in only with Google has none, so
 * the password may be empty; the server asks for it when the account has one.
 */
export const emailChangeSchema = z.object({
  email: emailSchema,
  password: z.string().max(passwordLimits.max, PASSWORD_TOO_LONG).default(""),
});
export type EmailChangeInput = z.input<typeof emailChangeSchema>;

/** `POST /api/auth/email-change/confirm`: the token from the emailed link. */
export const confirmEmailChangeSchema = z.object({ token: z.string().min(1).max(200) });

export const EMAIL_CHANGE_SAME = "That is already your sign-in address";
export const EMAIL_CHANGE_PASSWORD_NEEDED = "Enter your current password";
export const EMAIL_CHANGE_PASSWORD_WRONG = "That is not your current password";
