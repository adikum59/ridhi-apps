/* The page lookups the job-work-correction action needs, read through the action's OWN transaction (3 Dec).
 *
 *   qcTook   = qcTookOf (production/quality-control.js:169): the sum of `checked` on pt_qcChecks rows whose baseId is this
 *              entry and which carry no refId (a re-check of another check is not a new take).
 *   recycle  = the copy-before-delete ptPatch makes (core/history.js auditTrash): pt_trash/<id> =
 *              { path, value, at, by, tab, why: 'patch' }, value read FRESH, nothing kept when it is empty.
 *
 * NOT ported (left undefined, so the action refuses in plain words instead of guessing):
 *   skuOf       cutSkuOf = master row OR the Custom SKU list filled in from look-alike SKUs and an 80% prefix vote
 *               (core/look-alike-skus.js) — a rule of its own, not a lookup.
 *   orderCapErr bdGuard (production/job-work-entry.js:181) — ordered cap + printed-back + cut/store-acceptance/press rules
 *               across the whole order book; a stock rule that must not be approximated. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, stableId, valuesOf } from './tx-kit.ts';

export const ptNum = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** qcTookOf over the pt_qcChecks register as stored (object or list). Pure. */
export function qcTookFrom(checks: unknown, baseId: string): number {
  return valuesOf(checks).reduce((a: number, c: any) =>
    a + (c && typeof c === 'object' && !c.refId && String(c.baseId || '') === String(baseId) ? ptNum(c.checked) : 0), 0);
}

/** The recycle-bin line auditTrash writes, or null when there is nothing to keep (or the path is not one it keeps). Pure. */
export function trashLine(path: string, value: unknown, at: string, by: string, tab: string): { path: string; value: unknown; at: string; by: string; tab: string; why: string } | null {
  if (/^pt_(audit|trash)(\/|$)/.test(path) || !/^pt_/.test(path)) return null;
  if (value === null || value === undefined || (typeof value === 'object' && !Object.keys(value as object).length)) return null;
  return { path, value, at, by, tab, why: 'patch' };
}

/** The bin id, auditId's shape (time in base 36 + '_' + 6 letters), but from the path and time so a retry aims at one place. */
export const trashId = (path: string, nowMs: number) => nowMs.toString(36) + '_' + stableId(path + '|' + nowMs).slice(0, 6);

/** The deps for jobWorkCorrection, for one signed-in person. */
export function jobWorkDeps(email: string, now: () => number, tab = 'server · job-work-correction') {
  return {
    qcTook: async (sql: Sql, rowId: string) => qcTookFrom(await txKit(sql).get('pt_qcChecks'), rowId),
    recycle: async (sql: Sql, path: string, _row: unknown) => {
      const t = txKit(sql), ms = now();
      const raw = await t.get(path);
      const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (({ _key, ...rest }: any) => rest)(raw) : raw;
      const line = trashLine(path, value, new Date(ms).toISOString(), email, tab);   // fresh, as auditTrash reads it
      if (!line) return;
      const id = 'pt_trash/' + trashId(path, ms);
      if (await t.cas(id, null, line) === 'changed') throw new Error('The recycle bin copy could not be kept — nothing was deleted. Try again.');
    },
  };
}
