/* ==== PRINTER LEDGER CORE ==== */
/* PRINTER LEDGER: the cloth and cut pieces that stand with each printer, kept as a list of moves (Ravi, 3 Dec).
 * One job here: the moves, their rules, the balances worked out from them, and the one safe way to save them. The
 * screens and the opening-balance import sit in other files and only call these.
 *
 * Where it lives: one node, pt_printerLedger
 *   byPrinter/<vendor code>/moves/<id>   one Move each (never deleted; a wrong one is voided with a reason)
 *   seq/<yyyy>                           the last hand-entry number of the year (PL-2026-0001)
 *   sizes/<size key>                     { metresPerPc, at, by }  the Average: metres of cloth in one piece of that size
 * Move = { id, no, type, date 'YYYY-MM-DD', vendor {code, name}, fabric, fabKey, sizeKey, unit 'pcs' | 'm', qty, reason,
 *          note, ref {challan, lineKey, orderNo, allocId}, at, by, void? {at, by, why} }
 *   type: receipt (cloth or pieces now with the printer) | allocate (set aside for a challan line) | release (set-aside
 *         undone) | dispatch (taken out by hand) | return_to_store | adjustment (signed: a count correction)
 *   sizeKey: '' (running metres), '60×90' (cut piece) or '60R' (round)
 *
 * What the balances mean, per bucket (printer | fabric | size | unit):
 *   on hand   = receipts + adjustments - dispatched - returned to store
 *   reserved  = allocations - releases - dispatched          (set aside for a challan, not yet gone)
 *   available = on hand - reserved                           (what may still be promised)
 * An allocation counts as DISPATCHED once the printer's own copy of its challan (pt_vendorChallans/<code>/<no>, kind
 * 'held') carries `received`, and as RELEASED when that copy is cancelled. Both are worked out when read; nothing is
 * written in the background. While the challan stands (its copy exists and is not cancelled) its set-aside lines can be neither
 * released nor voided: the store cancels the challan first, so the same fabric is never promised twice.
 *
 * Same change twice gives the same result: ids are stable (opening OPEN-<code>-<fabric>-<size>-<unit>, allocation
 * AL-<challan>-<line>, release RL-<allocation>, a hand entry its own number), and an id already saved is skipped.
 *
 * Saving is check-and-write in one step: plSave reads the printer's branch fresh, checks the rules against it and writes
 * with ONE ptCas on that branch. If somebody else saved in between ('changed') it reads, checks and tries again, at most
 * PL_RETRIES times, then tells the user to press Refresh. The hand-entry number is taken once per save and kept across
 * those tries; a save that gives up leaves a gap in the numbers (a gap is harmless, a repeat would not be).
 *
 * Errors, one strategy:
 *   - SAVES fail loudly, in words: every refusal is an Error whose message names the printer, fabric and size. Callers
 *     show it and keep the button disabled while saving; nothing is written when a rule refuses.
 *   - READS fail quietly: plLoad never throws, leaves a console line saying why, and answers an empty book marked failed: true, so a
 *     screen can say "could not be read" or stay blank instead of treating it as "nothing held".
 * Not reached from here: sign-in, rules, screens. Firebase is only touched through ptGet / ptCas. */
const PL_ROOT = 'pt_printerLedger';
const PL_RETRIES = 3;
const PL_TYPES = ['receipt', 'allocate', 'release', 'dispatch', 'return_to_store', 'adjustment'];
const PL_NEEDS_REASON = ['return_to_store', 'adjustment'];
const PL_DATE_FORM = /^\d{4}-\d{2}-\d{2}$/;
const PL_ROUND_SIZE = /^\s*(?:(\d+(?:\.\d+)?)\s*-?\s*(?:R|Round)|Round\s*-?\s*(\d+(?:\.\d+)?))\s*$/i;   // the store writes 60-R, the Send window writes 90 Round: one size

/* ---------- keys, sizes and stable ids ---------- */
const plR2 = n => Math.round((+n || 0) * 100) / 100;
const plKey = s => String(s == null ? '' : s).replace(/[.#$\[\]\/]/g, '_');   // Firebase keys may not hold . # $ [ ] /
const plBranchPath = code => PL_ROOT + '/byPrinter/' + plKey(code);
/** A fabric as the ledger compares it: any case, no inch mark, one space between words -- Sheeting 62", sheeting  62 and Sheeting 62 are one cloth
 *  (the sheet, Master data and the plan each write it their own way; Ravi, 3 Dec). Used only to compare, never stored. */
const plFabSame = k => String(k == null ? '' : k).toUpperCase().replace(/["″”“]/g, '').replace(/\s+/g, ' ').trim();
const plBucketKey = (code, fabKey, sizeKey, unit) => [code, plFabSame(fabKey), sizeKey, unit].join('|');
const plBucketOf = m => plBucketKey(m.vendor.code, m.fabKey, m.sizeKey, m.unit);
const plOpeningId = (code, fabKey, sizeKey, unit) => plKey(['OPEN', code, fabKey, sizeKey, unit].join('-'));
const plAllocId = (challanNo, lineKey) => plKey('AL-' + challanNo + '-' + lineKey);
const plReleaseId = allocId => plKey('RL-' + allocId);
const plWho = () => (typeof ME !== 'undefined' && ME && ME.email) || '';

/** A page switch (config/flags.<name>) as this device sees it: its own override ('1' / '0') first, else the answer kept from the last
 *  sign-in. Off when the browser keeps nothing. Every Printer Ledger screen reads its switch through here. */
function plFlagOn(name) {
  try {
    const own = localStorage.getItem(name);
    if (own === '0') return false;
    if (own === '1') return true;
    return localStorage.getItem(name + 'Last') === '1';
  } catch (e) { return false; }   // no storage: stays off
}
/** Keeps the switch's answer for the NEXT page load (core/auth.js calls this at sign-in). */
function plFlagSave(name, on) {
  try { if (on) localStorage.setItem(name + 'Last', '1'); else localStorage.removeItem(name + 'Last'); } catch (e) { /* no storage: stays off */ }
}

/** The same switch, ON unless config/flags.<name> is explicitly false (Ravi, 5 Dec: Orders and Lines on for everybody). A device's own '0' / '1' still
 *  wins; the kept answer is the OFF mark <name>Off, so a browser that has kept nothing is on. */
function plFlagOnDefault(name) {
  try {
    const own = localStorage.getItem(name);
    if (own === '0') return false;
    if (own === '1') return true;
    return localStorage.getItem(name + 'Off') !== '1';
  } catch (e) { return true; }   // no storage: the default, on
}
function plFlagSaveDefault(name, on) {
  try { if (on) localStorage.removeItem(name + 'Off'); else localStorage.setItem(name + 'Off', '1'); } catch (e) { console.warn('[printer ledger] switch answer not kept', e); }
}

/** The size as the ledger keeps it: '60*90' or '60 x 90' -> '60×90' (the cutting desk's own key), '60-R' and '90 Round' -> '60R' and '90R', '' -> ''.
 *  The shorter side comes first, so '90x60' and '60×90' are one size (the cutting desk treats them the same). */
function plSizeKey(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return '';
  const round = t.match(PL_ROUND_SIZE);
  if (round) return parseFloat(round[1] || round[2]) + 'R';
  const wl = GD.parseSize(t);
  return wl ? GD.sizeKey({ w: Math.min(wl[0], wl[1]), l: Math.max(wl[0], wl[1]) }) : '';
}
/** The size as OUR ARTICLES write it (the Master Database): the ledger key '60×90' -> '60x90', '90R' -> '90 Round'; '' stays ''.
 *  Display only: the key stays what is saved, so no entry is touched. Anything that is not a key is shown as it is. */
function plSizeLabel(key) {
  const t = String(key == null ? '' : key).trim();
  const round = t.match(/^(\d+(?:\.\d+)?)R$/);
  return round ? round[1] + ' Round' : t.replace(/×/g, 'x');
}

/** The metres of cloth in one piece of a size (its Average), 0 when the size has none. The import saves it under plKey(size key). */
const plAverageOf = (sizes, sizeKey) => +((sizes || {})[plKey(sizeKey)] || {}).metresPerPc || 0;

/** A move with every field present. Metres are rounded here, once, at the edge; pieces are left as given so a half piece is refused, not hidden. */
function plMove(type, f) {
  const unit = f.unit === 'm' ? 'm' : 'pcs';
  const ref = Object.assign({ challan: '', lineKey: '', orderNo: '', allocId: '' }, f.ref);
  return { id: f.id, no: f.no || '', type, date: f.date || dToday(), vendor: { code: (f.vendor || {}).code, name: (f.vendor || {}).name || '' },
    fabric: f.fabric, fabKey: flowFabKey(f.fabric), sizeKey: f.sizeKey || '', unit, qty: unit === 'm' ? plR2(f.qty) : +f.qty,
    reason: f.reason || '', note: f.note || '', ref };
}

/* ---------- balances (pure: moves in, numbers out) ---------- */
const plLive = moves => moves.filter(m => !m.void);
const plSum = list => plR2(list.reduce((s, m) => s + m.qty, 0));

/** A copy carrying both received and cancelled (two presses that crossed): nobody knows whether the cloth was used, so it counts as
 *  neither gone nor free -- it stays set aside until the store and the printer sort it out (the Printer Ledger shows it as a conflict). */
const plCopyConflict = c => !!(c && c.received && c.cancelled);
/** The allocations whose challan copy at the printer has been marked received: the cloth has gone. A cancelled challan never used it. */
function plDispatched(allocs, copies) {
  return allocs.filter(a => { const c = (copies || {})[a.ref.challan]; return !!(c && c.received && !c.cancelled); });
}
/** The allocations set aside no more: released by hand, or sitting on a cancelled challan. One that has gone, or whose copy is in conflict, is never released. */
function plReleased(allocs, releases, copies) {
  const gone = new Set(plDispatched(allocs, copies).map(a => a.id));
  const byHand = new Set(releases.map(r => r.ref.allocId));
  const cancelled = a => { const c = (copies || {})[a.ref.challan]; return !!(c && c.cancelled && !plCopyConflict(c)); };
  return allocs.filter(a => !gone.has(a.id) && (byHand.has(a.id) || cancelled(a)));
}

/** The live moves of one bucket, cut up by what they do to the balances. */
function plSplit(moves, bucket, copies) {
  const mine = plLive(moves).filter(m => plBucketOf(m) === bucket);
  const ofType = t => mine.filter(m => m.type === t);
  const allocs = ofType('allocate');
  return { receipts: ofType('receipt'), adjustments: ofType('adjustment'), handOut: ofType('dispatch'), returned: ofType('return_to_store'),
    allocs, dispatched: plDispatched(allocs, copies), released: plReleased(allocs, ofType('release'), copies) };
}
function plOnHand(moves, bucket, copies) {
  const s = plSplit(moves, bucket, copies);
  return plR2(plSum(s.receipts) + plSum(s.adjustments) - plSum(s.handOut) - plSum(s.returned) - plSum(s.dispatched));
}
function plReserved(moves, bucket, copies) {
  const s = plSplit(moves, bucket, copies);
  return plR2(plSum(s.allocs) - plSum(s.released) - plSum(s.dispatched));
}
const plAvailable = (moves, bucket, copies) => plR2(plOnHand(moves, bucket, copies) - plReserved(moves, bucket, copies));

/** What a printer can still be given in one fabric and size: pieces of that size, plus free metres turned into pieces by the
 *  size's Average -- only when the size has one. Without an Average the metres stay metres: no guessing a conversion.
 *  A running-cloth line (Duck, Wuffle, Voil) has no size Average; its own cloth per piece (`perPc`, the figure its challan uses) turns
 *  the metres into pieces instead, so the metres set aside equal the challan's metres (Ravi, 4 Dec review).
 *  book = { moves, copies, sizes } as plLoad answers it. */
function plFreeFor(book, code, fabric, size, perPc) {
  const fabKey = flowFabKey(fabric), sizeKey = plSizeKey(size);
  const pcs = plAvailable(book.moves, plBucketKey(code, fabKey, sizeKey, 'pcs'), book.copies);
  const metres = plAvailable(book.moves, plBucketKey(code, fabKey, '', 'm'), book.copies);
  const avg = +perPc > 0 ? +perPc : plAverageOf(book.sizes, sizeKey);
  const fromMetres = avg ? Math.floor(metres / avg + 1e-9) : 0;
  return { pcs, metres, avg, total: pcs + fromMetres };
}
/** Pieces still missing for a need, with no conversion beyond what plFreeFor already made. */
const plShortfall = (free, needPcs) => Math.max(0, needPcs - free.total);

/* ---------- rules ---------- */
/** '' when the move is well formed; else the sentence to show. Needs no other moves. */
function plCheckShape(m) {
  const where = `${(m.vendor || {}).name || (m.vendor || {}).code || 'printer'}, ${m.fabric || 'fabric'}${m.sizeKey ? ' ' + m.sizeKey : ''}`;
  if (!PL_TYPES.includes(m.type)) return `Unknown kind of move "${m.type}" (${where}).`;
  if (!m.id || !(m.vendor || {}).code || !m.fabKey) return `A move needs a printer and a fabric (${where}).`;
  if (!PL_DATE_FORM.test(String(m.date))) return `The date ${m.date} is not a day (${where}).`;
  if (!Number.isFinite(m.qty)) return `Enter how many ${m.unit === 'm' ? 'metres' : 'pieces'} (${where}).`;
  if (m.unit === 'pcs' && !Number.isInteger(m.qty)) return `Pieces must be whole numbers (${where}).`;
  if (m.unit === 'm' && plR2(m.qty) !== m.qty) return `Metres go to two decimals (${where}).`;
  if (m.type === 'adjustment' ? m.qty === 0 : m.qty <= 0) return `Enter more than zero (${where}).`;
  if (PL_NEEDS_REASON.includes(m.type) && !String(m.reason || '').trim()) return `Say why (${where}).`;
  if (m.type === 'allocate' && !m.ref.challan) return `An allocation needs its challan (${where}).`;
  if (m.type === 'release' && !m.ref.allocId) return `A release needs the allocation it undoes (${where}).`;
  return '';
}
/** '' when the move fits the printer's balances as they stand; else the sentence to show. */
function plCheckAgainstBook(m, moves, copies) {
  const bucket = plBucketOf(m), where = `${m.vendor.name || m.vendor.code}, ${m.fabric}${m.sizeKey ? ' ' + m.sizeKey : ''}`;
  const free = plAvailable(moves, bucket, copies);
  if (['allocate', 'dispatch', 'return_to_store'].includes(m.type) && m.qty > free)
    return `Only ${free} ${m.unit} free for ${where}; you asked for ${m.qty}.`;
  if (m.type === 'adjustment' && plOnHand(moves, bucket, copies) + m.qty < plReserved(moves, bucket, copies))
    return `That correction would leave less on hand than is set aside for challans (${where}).`;
  if (m.type === 'release') return plCheckRelease(m, moves, copies, where);
  return '';
}
function plCheckRelease(m, moves, copies, where) {
  const alloc = plLive(moves).find(x => x.id === m.ref.allocId && x.type === 'allocate');
  if (!alloc) return `The allocation ${m.ref.allocId} is not there (${where}).`;
  if (plDispatched([alloc], copies).length) return `That cloth has already gone to the printer; it cannot be released (${where}).`;
  return plCheckChallanCancelled(alloc, copies);
}
/** A challan still tells its printer to use the fabric: the printer's copy exists and is not cancelled. A challan that failed to save has no copy. */
const plChallanStands = (copies, challanNo) => { const copy = (copies || {})[challanNo]; return !!copy && (!copy.cancelled || plCopyConflict(copy)); };
/** '' when no challan asks the printer to use this allocation's fabric any more (none was made, or it is cancelled); else why it stays set aside.
 *  Releasing or voiding it while the challan stands would let the same fabric be promised twice. */
function plCheckChallanCancelled(alloc, copies) {
  if (!plChallanStands(copies, alloc.ref.challan)) return '';
  return `Challan ${alloc.ref.challan} still tells ${alloc.vendor.name || alloc.vendor.code} to use this fabric — cancel the challan first.`;
}
/** '' when this move may be voided; else why not. A void takes the move out of every balance, so the balances must still hold. */
function plCheckVoid(target, moves, copies) {
  const bucket = plBucketOf(target), where = `${target.vendor.name || target.vendor.code}, ${target.fabric}${target.sizeKey ? ' ' + target.sizeKey : ''}`;
  const rest = moves.filter(m => m.id !== target.id);
  const s = plSplit(rest, bucket, copies);
  if (target.type === 'allocate') return plDispatched([target], copies).length ? `That cloth has already gone to the printer; release it instead (${where}).` : plCheckChallanCancelled(target, copies);
  if (target.type === 'receipt' && (s.allocs.length - s.released.length || s.handOut.length))
    return `This receipt cannot be voided while challans or dispatches rest on it (${where}).`;
  return plOnHand(rest, bucket, copies) < 0 || plAvailable(rest, bucket, copies) < 0 ? `Voiding this would leave the printer with less than nothing (${where}).` : '';
}

/* ---------- saving ---------- */
/** The printer's own copies of challans (pt_vendorChallans/<code>/<no>) that tell what has gone or was cancelled. */
async function plCopies(code) {
  const all = (await ptGet('pt_vendorChallans/' + plKey(code))) || {};
  return Object.fromEntries(Object.entries(all).filter(([, c]) => c && c.kind === 'held'));
}
/** Marks the printer's copy of a held challan 'received' (the printer pressed Received) or 'cancelled' (the store cancelled the challan).
 *  The two exclude each other, so the check and the write are ONE ptCas on the copy, on a fresh read -- never the cached list a screen
 *  holds: a copy can be received or cancelled, not both (4 Dec review: the two presses crossed and the same fabric was freed and used).
 *  Answers '' when it is marked (or already was), else the sentence to show. A failed read or write throws, for the caller to say. */
async function plCopyMark(code, no, what, stamp) {
  const path = `pt_vendorChallans/${plKey(code)}/${plKey(no)}`, other = what === 'received' ? 'cancelled' : 'received';
  for (let attempt = 0; attempt < PL_RETRIES; attempt++) {
    const copy = await ptGet(path);
    if (!copy) return what === 'cancelled' ? '' : `Challan ${no} is not in your list — press Refresh.`;   // a challan whose copy never saved has nothing at the printer to cancel
    if (copy[what]) return '';
    if (copy[other]) return what === 'received' ? `Challan ${no} was cancelled — it cannot be marked received.` : `${no} cannot be cancelled: the printer has already used the fabric it tells it to use.`;
    if (!(await ptCas(path, copy, Object.assign({}, copy, { [what]: stamp })))) return '';
  }
  return `Challan ${no} was changed at the same moment — press Refresh and try again.`;
}
const plMoveList = branch => Object.values((branch && branch.moves) || {}).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));

/** The branch after the changes ({ add: [moves], void: [{ id, why }] }), with every rule checked on the way, and how many moves
 *  are new: { next, added }; next is null when nothing changes. */
function plApplyChanges(branch, changes, copies) {
  const stamp = { at: new Date().toISOString(), by: plWho() };
  let moves = plMoveList(branch);
  const put = {};
  for (const m of (changes.add || [])) {
    if (moves.some(x => x.id === m.id)) continue;   // the same change again: already there
    const problem = plCheckShape(m) || plCheckAgainstBook(m, moves, copies);
    if (problem) throw new Error(problem);
    put[m.id] = Object.assign({}, m, stamp);
    moves = moves.concat(put[m.id]);
  }
  for (const v of (changes.void || [])) {
    const target = moves.find(x => x.id === v.id);
    if (!target) throw new Error(`Printer ledger: entry ${v.id} is not there to void.`);
    if (target.void) continue;
    if (!String(v.why || '').trim()) throw new Error('Say why this entry is voided.');
    const problem = plCheckVoid(target, moves, copies);
    if (problem) throw new Error(problem);
    put[v.id] = Object.assign({}, target, { void: Object.assign({ why: v.why.trim() }, stamp) });
    moves = moves.map(x => (x.id === v.id ? put[v.id] : x));
  }
  if (!Object.keys(put).length) return { next: null, added: 0 };
  return { next: Object.assign({}, branch, { moves: Object.assign({}, (branch || {}).moves, put) }), added: (changes.add || []).filter(m => put[m.id]).length };
}

/** Saves what build(moves, copies) asks for on one printer's branch; answers how many moves were new. build answers { add, void }. */
async function plSave(code, build) {
  const path = plBranchPath(code);
  for (let attempt = 0; attempt < PL_RETRIES; attempt++) {
    const branch = await ptGet(path);
    const copies = await plCopies(code);
    const changes = build(plMoveList(branch), copies);
    const { next, added } = plApplyChanges(branch, changes, copies);
    if (!next) return 0;
    if (!(await ptCas(path, branch, next))) return added;
  }
  throw new Error('Somebody else saved this printer\'s ledger at the same moment. Nothing was lost; press Refresh and try again.');
}

/** The next hand-entry number, PL-<year>-NNNN, counted up in one compare-and-set so two stations never get the same one. */
async function plNextNo() {
  const year = dToday().slice(0, 4), path = PL_ROOT + '/seq/' + year;
  for (let attempt = 0; attempt < PL_RETRIES; attempt++) {
    const last = await ptGet(path);
    const n = (+last || 0) + 1;
    if (!(await ptCas(path, last == null ? null : last, n))) return `PL-${year}-${String(n).padStart(4, '0')}`;
  }
  throw new Error('Could not take the next entry number; press Refresh and try again.');
}
/** A hand entry: takes its number first, once, and keeps it if the save has to try again. build(moves, copies, no) answers { add, void }. */
async function plSaveEntry(code, build) {
  const no = await plNextNo();
  return plSave(code, (moves, copies) => build(moves, copies, no));
}
const plVoid = (code, id, why) => plSave(code, () => ({ void: [{ id, why }] }));

/** Everything a screen needs for one printer. Never throws: on a failed read the console says why and the book is empty with failed: true. */
async function plLoad(code) {
  try {
    const [branch, copies, sizes] = await Promise.all([ptGet(plBranchPath(code)), plCopies(code), ptGet(PL_ROOT + '/sizes')]);
    return { moves: plMoveList(branch), copies, sizes: sizes || {}, failed: false };
  } catch (e) {
    console.warn(`[Printer ledger] could not read ${code}; showing it empty:`, e && e.message || e);
    return { moves: [], copies: {}, sizes: {}, failed: true };   // callers must not read an empty failed book as "nothing held"
  }
}
