/* THE RIGHTS NAMES THE SERVER CHECKS ARE THE PAGE'S OWN NAMES.
 * A save action refuses a person who lacks "their" right. If the server asks for a name that is in nobody's access record
 * (it once read "ppc" and "masterDb" where the page says the section 'flppc' and the right 'mdbEdit'), then either the check
 * never bites or it locks out everyone but an admin. Both are silent. This test reads the page's list (Replenish-App
 * access-design.js: RIGHTS = extra powers, SECTIONS = screens) and the action source files, and fails on a name the page
 * does not know. Add a new action's right here when you add the action. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(join(HERE, '..', '..', 'Replenish-App', 'src', 'app', 'core', 'access-design.js'), 'utf8');

/** the keys of the page's RIGHTS list: ['approve', 'Sellora approvals'], ... */
const rightsBlock = page.slice(page.indexOf('const RIGHTS = ['), page.indexOf('];', page.indexOf('const RIGHTS = [')));
const RIGHTS = new Set([...rightsBlock.matchAll(/\['(\w+)',/g)].map(m => m[1]));
/** every screen box on the page: ['pcut', 'Cutting Data'], ... (all quoted pairs inside the sections' items) */
const SECTIONS = new Set([...page.matchAll(/\['(\w+)', ['"`]/g)].map(m => m[1]));

/** What each action asks of a person: rights (flags in the record) and sections (in replTabs). 'admin' is always allowed. */
const NEEDS: Record<string, { rights: string[]; sections: string[] }> = {
  'approve-sales-order.ts': { rights: ['soApprove'], sections: [] },
  'approve-vendor-order.ts': { rights: ['vreqApprove'], sections: [] },
  'place-vendor-order.ts': { rights: ['vreqApprove'], sections: [] },
  'accept-printer-delivery.ts': { rights: ['vlogAccept'], sections: [] },
  'qc-pass.ts': { rights: ['prodEdit'], sections: ['qc'] },
  'job-work-correction.ts': { rights: ['prodEdit'], sections: ['pbase'] },
  'ppc-plan.ts': { rights: ['mdbEdit'], sections: ['flppc'] },
  'freeze-payout.ts': { rights: [], sections: [] },   // admin only
  'extra-hours.ts': { rights: [], sections: ['hr'] },  // log / edit: admin or the hr screen; authorise: admin only
  'printer-rates.ts': { rights: ['rateApprove'], sections: [] },   // approve, refuse, approve many, delete
  'fg-entry.ts': { rights: ['fgiEdit', 'fgiEntry'], sections: [] },
  'fg-store.ts': { rights: ['fgiEdit'], sections: [] },
  'fg-change.ts': { rights: ['fgiEdit'], sections: [] },
  'fg-fba-repeat.ts': { rights: [], sections: [] },   // perms.fbaRepeatApprove or admin (core/auth.js:123 reads it; the access screen does not list it, as for fba-lists.ts)
  'recipes.ts': { rights: ['mdbEdit'], sections: [] },
  'sku-codes.ts': { rights: ['mdbEdit'], sections: [] },
  'master-import.ts': { rights: ['mdbEdit'], sections: [] },
  'sku-rename.ts': { rights: ['mdbEdit'], sections: [] },
  'asin-consumption.ts': { rights: ['mdbEdit', 'prodEdit'], sections: [] },
  'fabric-master.ts': { rights: ['mdbEdit'], sections: [] },
  'master-lists.ts': { rights: ['prodEdit'], sections: [] },
  'custom-skus.ts': { rights: ['mdbEdit'], sections: ['so'] },
  'vendor-master.ts': { rights: [], sections: [] },
  'printer-rate-edit.ts': { rights: ['rateApprove'], sections: ['hr'] },
  'master-database.ts': { rights: ['mdbEdit', 'prodEdit'], sections: [] },   // add / edit / delete: mdbEdit; custom SKU edit: mdbEdit or prodEdit
  'repl-status.ts': { rights: [], sections: ['repl', 'article', 'top'] },
  'proj-overrides.ts': { rights: ['replProj'], sections: [] },
  'purchase-orders.ts': { rights: [], sections: ['repl'] },
  'packing-lists.ts': { rights: ['fgiEdit', 'fgiEntry'], sections: ['repl', 'pack'] },
  'shopify-marks.ts': { rights: [], sections: ['shop', 'adj', 'shopify', 'shopret'] },
  'creator-orders.ts': { rights: [], sections: ['shop'] },
  'report-saves-a.ts': { rights: ['prodEdit'], sections: [] },   // heads / team-size; ka-targets admin only
  'report-saves-b.ts': { rights: ['prodEdit'], sections: [] },
  'report-reads.ts': { rights: [], sections: ['rep', 'pa', 'ka'] },
  'cutting.ts': { rights: ['prodEdit'], sections: ['pcut'] },
  'press-edit.ts': { rights: ['prodEdit'], sections: [] },
  'qc-alteration.ts': { rights: ['prodEdit'], sections: ['qcalt'] },
  'shopify-production.ts': { rights: ['prodEdit', 'shopAssign', 'b2bAssign'], sections: ['shopify', 'shpacc'] },
  'shopify-bulk.ts': { rights: ['prodEdit'], sections: ['shop', 'adj', 'shopify'] },
  'complete-from-stock.ts': { rights: ['prodEdit', 'fgiEdit', 'fgiEntry'], sections: ['ord', 'fgi'] },
  'fg-custom-issue.ts': { rights: ['fgiEdit', 'fgiEntry'], sections: [] },
  'fg-excel.ts': { rights: ['fgiEdit', 'fgiEntry'], sections: [] },
  'fg-scan.ts': { rights: ['fgiEdit', 'fgiEntry'], sections: [] },
  'fg-release.ts': { rights: [], sections: [] },   // admin only
  'fg-over-order.ts': { rights: ['fgiEdit'], sections: [] },
  'fg-correction.ts': { rights: ['fgiEdit', 'fgiEntry'], sections: [] },
  // the FBA Dispatch screen; a repeat SKU also needs perms.fbaRepeatApprove (core/auth.js:123 reads it; the access screen does not list it, so it is not checked against RIGHTS)
  'fba-lists.ts': { rights: [], sections: ['fba'] },
  'fba-dispatch.ts': { rights: [], sections: ['fba'] },
  // the Greige Desk's own sections (replTabs): gdesk raises / receives, gdpo closes and cancels, gdpoappr decides the store's close request
  'greige-po.ts': { rights: [], sections: ['gdesk', 'gdpo', 'gdpoappr'] },
  'greige-store.ts': { rights: [], sections: ['gdesk', 'gdappr', 'gdpoappr'] },   // issue / RFD back: gdesk; shrinkage: gdappr; changed receive date: gdpoappr
  'greige-ledger.ts': { rights: [], sections: ['gdledit'] },   // write-offs, opening stock, corrections, removal, fulfilled tick
  'greige-cut.ts': { rights: [], sections: ['gdesk', 'gdcut'] },   // send to cutting / ask a cut to size: gdesk; decide a cut to size: gdcut
  'accessories.ts': { rights: ['accEntry', 'accEdit'], sections: [] },
  'job-work-custom.ts': { rights: [], sections: [] },   // custom-order issue: admin or the Job Work screen ('pbase') — the check is mayUse from job-work.ts, listed above
  'job-work.ts': { rights: ['prodEdit'], sections: ['pbase'] },     // receive / issue: Job Work screen; edit: prodEdit; delete: admin
  'mark-attendance.ts': { rights: ['attendMark'], sections: [] },  // admin or "Can mark attendance"
  'hr-lists.ts': { rights: ['empEdit'], sections: ['hr'] },        // employees: hr screen or empEdit; delete: empEdit; rates and advances: admin only
};

test('every right a save action asks for is a right the page can grant', () => {
  assert.ok(RIGHTS.size > 15, 'the page list was not read (' + RIGHTS.size + ' rights)');
  for (const [file, n] of Object.entries(NEEDS)) for (const r of n.rights) assert.ok(RIGHTS.has(r), `${file} asks for the right "${r}", which the page's access list does not have`);
});

test('every section a save action asks for is a screen the page has', () => {
  assert.ok(SECTIONS.size > 30, 'the page sections were not read (' + SECTIONS.size + ')');
  for (const [file, n] of Object.entries(NEEDS)) for (const s of n.sections) assert.ok(SECTIONS.has(s), `${file} asks for the section "${s}", which the page does not have`);
});

test('the action files really ask for the names this test lists', () => {
  for (const [file, n] of Object.entries(NEEDS)) {
    const src = readFileSync(join(HERE, '..', 'src', 'erp', 'actions', file), 'utf8');
    for (const r of n.rights) assert.ok(new RegExp(`\\b${r}\\b`).test(src), `${file} no longer mentions the right "${r}": update NEEDS here`);
    for (const s of n.sections) assert.ok(src.includes(`'${s}'`), `${file} no longer mentions the section "${s}": update NEEDS here`);
  }
  // the two names that were wrong until 5 Dec must not come back
  for (const file of Object.keys(NEEDS)) {
    const src = readFileSync(join(HERE, '..', 'src', 'erp', 'actions', file), 'utf8');
    assert.ok(!/\b(?:p|pr)\.(?:ppc|masterDb)\b/.test(src), `${file} reads a right ("ppc" or "masterDb") that is in nobody's record`);
  }
});
