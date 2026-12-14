/* ACTION · JOB WORK, CUSTOM-ORDER ISSUE — a one-off item with no SKU yet (9 Dec, stock phase part 8).
 *
 * Page: Replenish-App/src/app/production/job-work-entry.js (bwSave with the "Custom order" box ticked, ptGenCustomSku, bdCustomMaster).
 * The page mints the code in the browser from ITS copy of the registers, writes the issue, then writes the Custom SKUs record in a second,
 * separate write that can fail. Here, as the signed-in person, in ONE transaction:
 *   - the right: admin or the Job Work screen (pbase); never a vendor; the employee must be on the list for the type
 *   - the item: article / subtype taken in the master's own spelling; colour and size typed. An existing product with exactly these four is
 *     REUSED (master first, then the Custom SKUs list, then an earlier custom issue); only if there is none is a code minted:
 *     <prefix>-CUST-<yymmdd India>-<nn>, the next free number read from the master, the Custom SKUs list and the registers UNDER A LOCK, so
 *     two people issuing at once cannot get the same code
 *   - the Order ID is typed or ETSY / SHOPIFY / B2B / ONLINE and kept as custOrder (never orderNo); the channel is worked out as on the page
 *   - the same number rule (whole pieces), date window (today to 60 days back), a count above 1,500 asked about (bigOk), and a twin issue within
 *     two minutes asked about (again) as an ordinary issue
 *   - the issue and, for a NEW code, its Custom SKUs record are written together; a repeat of the same request makes one entry
 * LOOKUPS (deps, refused in words when not given): reusing a MASTER SKU needs skuOf (zip / ruffle flags) and printerSku (the page refuses a
 * printer's SKU without an order, and a custom issue has none); a zip or ruffle item needs materials, as in an ordinary issue.
 * Said plainly: the next number reads the master, the Custom SKUs list and the Job Work registers (open and completed); the page also reads the
 * cutting and press registers, which are not read here. */

import type { Sql } from '../../lib/pg.ts';
import { requestKey } from './tx-kit.ts';
import { ptStampFrom, ptNum, obUC } from './job-work-correction.ts';
import { rw, mayUse, reqErr, NO_SCREEN, PT_DATE_BACK_DAYS } from './job-work.ts';
import type { JwDeps } from './job-work.ts';

export const BIG_PCS = 1500;
const CHANNELS = ['ETSY', 'SHOPIFY', 'B2B', 'ONLINE'];
const PREFIX: Record<string, string> = {
  'tablecloth': 'TC', 'table runner': 'TR', 'runner': 'RN', 'pillow cover': 'PC', 'cushion cover': 'CC', 'quilt': 'QT', 'napkin': 'NP', 'placemat': 'PM',
  'bedsheet': 'BS', 'bed sheet': 'BS', 'curtain': 'CT', 'apron': 'AP', 'coaster': 'CO', 'towel': 'TW', 'duvet cover': 'DC', 'throw': 'TH', 'bag': 'BG',
};
export interface CustomDeps extends JwDeps {
  printerSku?: (sql: Sql, sku: string) => Promise<boolean>;
}
export interface CustomInput {
  requestId: string; empType: string; empName: string; custOrder: string; articleType: string; subtype: string; color: string; size: string;
  pieces: number | string; date?: string; remarks?: string; zipsIssued?: number | string; ruffleMetres?: number | string; ruffleFabricUsed?: string;
  bigOk?: boolean; again?: boolean;
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const norm = (v: unknown) => s(v).toLowerCase();
const nf = (n: number) => Number(n).toLocaleString('en-IN');
const ist = (ms: number) => new Date(ms + 5.5 * 3600_000);

export const custChannel = (t: unknown) => { const u = s(t).toUpperCase();
  return CHANNELS.find(c => u === c || u.startsWith(c + ' ') || u.startsWith(c + '-') || u.startsWith(c + '#')) || (/^SHP-/.test(u) ? 'SHOPIFY' : /^ONL-/.test(u) ? 'ONLINE' : /^B2B-/.test(u) ? 'B2B' : ''); };
export const custPrefix = (articleType: unknown) => {
  const key = norm(articleType);
  return PREFIX[key] || key.split(/\s+/).filter(Boolean).map(w => w[0]).join('').toUpperCase().slice(0, 3) || 'CU';
};
const sameItem = (r: any, at: string, sub: string, col: string, sz: string) =>
  [r.articleType, r.articleSubtype ?? r.subtype, r.color, r.size].map(norm).join('|') === [at, sub, col, sz].map(norm).join('|');

export function checkCustomInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!s(x.custOrder)) return 'Type the Order ID, or pick ETSY / SHOPIFY / B2B / ONLINE.';
  if (!s(x.empType)) return 'Select the employment type.';
  if (!s(x.empName)) return 'Enter the employee.';
  if (!s(x.articleType)) return 'Select the article type.';
  if (!s(x.subtype)) return 'Select the article subtype.';
  if (!s(x.color)) return 'Type the colour.';
  if (!s(x.size)) return 'Type the size.';
  for (const k of ['custOrder', 'articleType', 'subtype', 'color', 'size', 'empName'] as const) if (s(x[k]).length > 80) return 'One of the boxes is too long.';
  const t = s(x.pieces), n = Number(t);
  if (!t) return 'Pieces issued: type a number.';
  if (!Number.isFinite(n)) return `Pieces issued: "${t}" is not a number.`;
  if (n < 0) return `Pieces issued cannot be below 0 — you typed ${t}.`;
  if (!Number.isInteger(n)) return `Pieces issued must be whole pieces — you typed ${t}.`;
  if (n === 0) return 'Pieces issued must be more than 0.';
  if (n > 1_000_000) return 'That is too many pieces.';
  if (x.date != null && x.date !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(s(x.date))) return `Issue date: "${x.date}" is not a date.`;
  if (s(x.remarks).length > 500) return 'Remarks are too long.';
  for (const k of ['zipsIssued', 'ruffleMetres'] as const) if (x[k] != null && x[k] !== '' && !(Number(x[k]) >= 0)) return `${k === 'zipsIssued' ? 'Zippers' : 'Ruffle metres'} cannot be below 0.`;
  return '';
}

export async function issueCustomJobWork(email: string, x: CustomInput, d: CustomDeps): Promise<any> {
  const bad = checkCustomInput(x);
  if (bad) throw new Error(bad);
  if (!mayUse(await d.perms(email))) throw new Error(NO_SCREEN);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = ist(nowMs).toISOString().slice(0, 10);
  const day = s(x.date) || today, id = 'bd_' + requestKey(email, 'issue-custom-job-work', x.requestId);
  const dd = new Date(day + 'T00:00:00Z');
  if (isNaN(dd.getTime()) || dd.toISOString().slice(0, 10) !== day) throw new Error(`Issue date: "${day}" is not a date.`);
  if (day > today) throw new Error(`Issue date ${day.split('-').reverse().join('-')} is in the future — pick today or an earlier day.`);
  if ((Date.parse(today) - Date.parse(day)) / 86_400_000 > PT_DATE_BACK_DAYS) throw new Error(`Issue date ${day.split('-').reverse().join('-')} is more than ${PT_DATE_BACK_DAYS} days back — ask an admin to enter it.`);
  const pcs = Number(x.pieces);
  if (pcs > BIG_PCS && x.bigOk !== true) throw new Error(`Pieces issued: ${nf(pcs)} is a lot for one custom order (more than ${nf(BIG_PCS)}). If it is right, send it again with "bigOk".`);
  const custOrder = s(x.custOrder);

  return d.tx(async sql => {
    const t = rw(sql);
    const have: any = await t.get('pt_baseData/' + id);
    if (have && typeof have === 'object') return { ok: true as const, id, repeat: true, row: have };
    await t.lock('jw-custom-sku');   // one person at a time reads the numbers and takes the next
    const type = s(x.empType), name = s(x.empName);
    const emp = (await t.list('pt_empList')).find((e: any) => Array.isArray(e) && norm(e[1]) === norm(name) && s(e[0]) === type);
    if (!emp) throw new Error(`"${name}" is not on the ${type} list.`);
    const master = (await t.list('pt_masterDB')).filter((r: any) => r && r.sku);
    const customs = (await t.list('pt_customSkus')).filter((r: any) => r && r.sku);
    const base = [...(await t.list('pt_baseData')), ...(await t.list('pt_baseDone'))].filter((r: any) => r && r.sku);
    // article and subtype in the master's own spelling
    const spell = (list: string[], v: string) => list.find(a => norm(a) === norm(v)) || v;
    const at = spell([...new Set(master.map((r: any) => s(r.articleType)).filter(Boolean))], s(x.articleType));
    const sub = spell([...new Set(master.filter((r: any) => norm(r.articleType) === norm(at)).map((r: any) => s(r.subtype)).filter(Boolean))], s(x.subtype));
    const col = s(x.color), sz = s(x.size);

    // reuse before minting: master, then the Custom SKUs list, then an earlier custom issue
    const inMaster = master.find((r: any) => sameItem(r, at, sub, col, sz));
    const inList = customs.find((r: any) => sameItem(r, at, sub, col, sz));
    const inBase = base.find((r: any) => /-CUST-/i.test(s(r.sku)) && sameItem(r, at, sub, col, sz));
    let sku = '', isNew = false, m: any = null;
    if (inMaster) {
      sku = obUC(inMaster.sku);
      if (!d.skuOf) throw new Error('The master database cannot be read on this server yet, so this item cannot be issued here — nothing was saved.');
      if (!d.printerSku) throw new Error(`${sku} is in the master; the printer check for it is not on this server yet, so it cannot be issued as a custom order here — nothing was saved.`);
      if (await d.printerSku(sql, sku)) throw new Error(`${sku} comes from a printer — issue it against its Order ID, not as a custom order.`);
      m = await d.skuOf(sql, sku);
      if (!m) throw new Error(`SKU ${sku} is not in the master database, nor on the Custom SKUs list.`);
    } else if (inList || inBase) {
      sku = obUC((inList || inBase).sku);
      m = { articleType: at, subtype: sub, color: col, size: sz, _custom: true };
    } else {
      const dateStr = day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10);
      const p = custPrefix(at), re = new RegExp('^' + p + '-CUST-' + dateStr + '-(\\d+)$', 'i');
      let max = 0;
      for (const r of [...master, ...customs, ...base]) { const k = re.exec(s(r.sku)); if (k) max = Math.max(max, parseInt(k[1], 10)); }
      sku = `${p}-CUST-${dateStr}-${String(max + 1).padStart(2, '0')}`;
      isNew = true;
      m = { articleType: at, subtype: sub, color: col, size: sz, _custom: true };
    }

    if (!x.again) {
      const twin = base.find((r: any) => r.empName === emp[1] && obUC(r.sku) === sku && s(r.custOrder) === custOrder && ptNum(r.issuePieces) === pcs && nowMs - (Date.parse(r.addedAt || '') || 0) < 120_000);
      if (twin) throw new Error(`${nf(pcs)} piece(s) of ${sku} were issued to ${emp[1]} (custom order ${custOrder}) a moment ago. This would be a SECOND, identical issue — and a second payment. Send it again with "again" if it is real.`);
    }
    const entry: any = {
      id, empType: type, empName: s(emp[1]), sku, articleType: at, articleSubtype: sub, color: col, size: sz,
      orderNo: '', issuePieces: pcs, issueDate: ptStampFrom(undefined, day, nowMs),
      receivedPieces: 0, rejectionPieces: 0, receivingDate: '', pendingPieces: pcs, remarks: s(x.remarks),
      ...(x.zipsIssued != null && x.zipsIssued !== '' ? { zipsIssued: Number(x.zipsIssued) } : {}),
      ...(x.ruffleMetres != null && x.ruffleMetres !== '' ? { ruffleMetres: Number(x.ruffleMetres) } : {}),
      ...(s(x.ruffleFabricUsed) ? { ruffleFabricUsed: s(x.ruffleFabricUsed) } : {}),
      frozen: false, isCustom: true, custOrder, custChannel: custChannel(custOrder), addedBy: email, addedAt: nowIso,
    };
    const writes: { p: string; v: unknown }[] = [{ p: 'pt_baseData/' + id, v: entry }];
    if (isNew) {
      writes.push({ p: 'pt_customSkus/' + sku, v: { sku, articleType: at, subtype: sub, color: col, size: sz, brand: '', packOf: '',
        cuttingRequired: true, isCustom: true, customOrder: custOrder, source: 'Custom Order (Job Work)', addedBy: email, addedAt: nowIso } });
    }
    let note = '';
    if (m.isZip === true || m.isRuffle === true || /ruffle/i.test(sub)) {
      if (!d.materials) throw new Error('The zipper and ruffle stock cannot be checked on this server yet, so this item cannot be issued here — nothing was saved.');
      const mat = await d.materials(sql, entry, m);
      if (mat.error) throw new Error(mat.error);
      writes.push(...mat.writes);
      note = mat.note || '';
    }
    await sql.query('select core.rt_save($1::jsonb, $2)', [JSON.stringify(writes.map(w => ({ k: 'put', p: w.p, v: w.v, t: nowIso }))), 'server · issue-custom-job-work']);
    return { ok: true as const, id, repeat: false, sku, newSku: isNew, row: entry, ...(note ? { note } : {}) };
  }, email);
}
