/**
 * Payout rate matcher: which piece rate applies to a job-work / payout line.
 *
 * Exact port of rateFor() in Replenish-App/src/app/people-pay/finance-hr.js (lines 124-131).
 * Rate list rows are positional: [0 articleType, 1 subtype, 2 size, 3 applicableFor, 4 rate, 5 commission].
 * Steps (first row in list order wins):
 *   1. articleType + subtype + size + applicableFor
 *   2. subtype + size + applicableFor
 *   3. subtype + applicableFor
 * Rate = parseFloat(row[4]) || 0; no row -> 0. No rounding. Commission is never used.
 * The employment type (applicableFor) is never dropped.
 */

export type RateRow = readonly unknown[];

/** Same as the page's hrN: null/undefined -> '', trimmed, lower case. */
export function hrN(s: unknown): string {
  return String(s ?? '').trim().toLowerCase();
}

/** Same as the page: parseFloat(value) || 0. Text that is not a number gives 0. */
export function rateValue(v: unknown): number {
  let n: number;
  try { n = parseFloat(String(v)); } catch { return 0; }
  return Number.isFinite(n) ? n : (n || 0);
}

export type MatchStep = 1 | 2 | 3 | 0;

export interface RateMatch {
  rate: number;
  step: MatchStep;     // 0 = nothing found
  index: number;       // row index in the list, -1 when nothing found
}

/** Finds the row and the step that matched. Bad list or bad rows are handled safely (skipped). */
export function matchRate(
  list: unknown,
  at: unknown,
  sub: unknown,
  size: unknown,
  applicableFor: unknown,
): RateMatch {
  const L: unknown[] = Array.isArray(list) ? list : [];
  const nAt = hrN(at), nSub = hrN(sub), nSize = hrN(size), nFor = hrN(applicableFor);
  const tests: Array<(x: RateRow) => boolean> = [
    x => hrN(x[0]) === nAt && hrN(x[1]) === nSub && hrN(x[2]) === nSize && hrN(x[3]) === nFor,
    x => hrN(x[1]) === nSub && hrN(x[2]) === nSize && hrN(x[3]) === nFor,
    x => hrN(x[1]) === nSub && hrN(x[3]) === nFor,
  ];
  for (let s = 0; s < tests.length; s++) {
    const test = tests[s]!;
    for (let i = 0; i < L.length; i++) {
      const row = L[i];
      // not a row, empty, or no subtype: never matches (the page drops these on load, finance-hr.js line 87)
      if (!Array.isArray(row) || !row.length || !row[1]) continue;
      if (test(row)) return { rate: rateValue(row[4]), step: (s + 1) as MatchStep, index: i };
    }
  }
  return { rate: 0, step: 0, index: -1 };
}

/** The rate only, exactly as the page's rateFor(at, sub, size, applicableFor). */
export function rateFor(list: unknown, at: unknown, sub: unknown, size: unknown, applicableFor: unknown): number {
  return matchRate(list, at, sub, size, applicableFor).rate;
}

/** Line amount as the payout computes it: recvPcs * rate, no rounding. Bad numbers count as 0. */
export function payoutAmount(recvPcs: unknown, rate: unknown): number {
  const p = Number(recvPcs) || 0;
  const r = Number(rate) || 0;
  return p * r;
}
