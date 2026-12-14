/* THE "VERIFIED EMAIL" CHECK on an already-decoded Firebase ID token.
 *
 * Pure: it takes what firebase-admin's verifyIdToken (or lib/firebase-token.ts) decoded and says who is signed in, or nobody.
 * It never reads a network, a clock or an environment variable, so it can be tested with plain objects and used by either door.
 *
 *   checkVerifiedEmail(decoded)            -> the email, or null
 *   checkVerifiedEmail(decoded, { allowDomains })  -> same, but an email on one of these domains passes without being verified
 *
 * Refused (null), never thrown:
 *   - anything that is not a plain object (null, a string, an array, a number ...)
 *   - email missing, not a string, empty / blank, no "@", spaces inside, or longer than 254 characters
 *   - email_verified anything other than the boolean true ("true", 1, missing and false are all NOT verified)
 *     unless the email's domain is on allowDomains (the made-up PIN-login addresses, which have no mailbox to confirm).
 *
 * The answer is the trimmed email exactly as the token holds it (no lower-casing: the callers do their own keys). */

import { emailDomainAllowed } from './firebase-token.ts';

export type EmailCheckReason = 'ok' | 'not-a-token' | 'no-email' | 'unverified';
export interface EmailCheck { email: string | null; reason: EmailCheckReason }
export interface EmailCheckOpts {
  /** Domains whose emails pass even when email_verified is not true (exact domain, no sub-domains). See parseAllowDomains. */
  allowDomains?: string[];
}

const MAX_EMAIL_LENGTH = 254;
const isPlainObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The email as a usable address, or null: one "@" with something on both sides, no white space, not absurdly long. */
function cleanEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim();
  if (!e || e.length > MAX_EMAIL_LENGTH || /\s/.test(e)) return null;
  const at = e.indexOf('@');
  if (at < 1 || at !== e.lastIndexOf('@') || at === e.length - 1) return null;
  return e;
}

/** Same check, with the reason, so the caller can log why somebody was turned away. */
export function explainEmailCheck(decoded: unknown, o: EmailCheckOpts = {}): EmailCheck {
  if (!isPlainObject(decoded)) return { email: null, reason: 'not-a-token' };
  const email = cleanEmail(decoded['email']);
  if (!email) return { email: null, reason: 'no-email' };
  if (decoded['email_verified'] === true) return { email, reason: 'ok' };
  if (emailDomainAllowed(email, Array.isArray(o.allowDomains) ? o.allowDomains : undefined)) return { email, reason: 'ok' };
  return { email: null, reason: 'unverified' };
}

/** The signed-in person's email when it is present and verified (or on the allowed list), else null. */
export function checkVerifiedEmail(decoded: unknown, o: EmailCheckOpts = {}): string | null {
  return explainEmailCheck(decoded, o).email;
}
