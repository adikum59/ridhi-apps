/* SMALL SHARED PARTS OF THE VENDOR READS (vendor-orders, vendor-order-requests, vendor-deliveries, vendor-portal). Read only.
 *
 *  - FreshRegs      keeps what a read works out of the registers (RegistersCache) for 30 s; two callers at once share one refresh;
 *                   a failed or incomplete refresh THROWS (never half old, half new, never an older copy served).
 *  - staffOnly      the staff screens (Vendor Orders, Requests, History) show EVERY vendor's orders. A signed-in vendor must never
 *                   get them: the person is refused when no one is known, or when the email belongs to a vendor.
 *  - number / text checks for the questions, a deadline for the work. */

import type { RegistersCache } from '../registers-cache.ts';
import { vendorOfEmail, isObj } from '../rules-biz/vendor-orders.ts';

export interface KitDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
  /** Optional extra right check (standalone can hand in a canRead-based one). false / { ok: false } refuses the person. */
  access?: (who: string) => Promise<boolean | { ok: boolean; why?: string }>;
}

export class FreshRegs<T> {
  private d: KitDeps;
  private build: (data: Record<string, any>) => T;
  private value: T | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: KitDeps, build: (data: Record<string, any>) => T) { this.d = d; this.build = build; }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.value = this.build({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  async current(): Promise<{ value: T; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.value || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) { this.value = null; throw new Error('The registers could not be read just now (' + this.lastError + '). Try again in a minute.'); }
    }
    if (!this.value) throw new Error('Not ready yet: still reading the registers.');
    return { value: this.value, at: this.at };
  }
}

/** '' when this person may see the whole staff screen; else the plain reason. */
export async function staffOnly(d: KitDeps, who: string | undefined, data: Record<string, any>): Promise<string> {
  const w = typeof who === 'string' ? who.trim() : '';
  if (!w) return 'Sign in again — the server could not confirm who you are.';
  if (vendorOfEmail(w, data.pt_vendorByEmail, data.pt_vendorMap)) return 'This screen is for the office. A vendor sees only their own orders, in the Vendor Portal.';
  if (d.access) {
    let a: boolean | { ok: boolean; why?: string };
    try { a = await d.access(w); } catch { return 'Your access could not be checked just now.'; }
    const ok = typeof a === 'boolean' ? a : !!(a && a.ok);
    if (!ok) return (typeof a === 'object' && a && a.why) || 'This screen is not open to you.';
  }
  return '';
}

/** A whole number in [min, max]; `def` when absent. A string is an error text. */
export function whole(x: unknown, def: number, min: number, max: number, name: string): number | string {
  if (x == null || x === '') return def;
  const n = Number(x);
  if (!Number.isInteger(n) || n < min || n > max) return `${name} must be a whole number from ${min} to ${max}.`;
  return n;
}
/** A short search / pick text, trimmed. A string starting with "!" is an error text (the caller checks with isErr). */
export function textIn(x: unknown, name: string, max = 200): { v: string } | { err: string } {
  if (x == null) return { v: '' };
  if (typeof x !== 'string' && typeof x !== 'number') return { err: `${name} must be text.` };
  const s = String(x).trim();
  if (s.length > max) return { err: `${name} is too long.` };
  return { v: s };
}
export const isoDay = (s: string): boolean => s === '' || /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Throws when the work has run past its time. Call inside loops. */
export function deadline(ms: number, now: () => number = Date.now): () => void {
  const end = now() + ms;
  return () => { if (now() > end) throw new Error('The answer took too long to work out, so nothing is shown. Narrow the question and try again.'); };
}

export { isObj };
