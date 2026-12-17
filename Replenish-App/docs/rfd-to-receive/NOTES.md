# RFD to receive (17 Dec 2026)

Cloth the dyeing and bleaching houses already held when counting began, entered once as real ledger rows on the Greige Desk,
so it flows on as usual: Receive RFD puts it on the RFD shelf, then Send to printer, cutting and so on.

## What it does (code: `src/app/flow/greige-desk.js`, search `RFD TO RECEIVE`)
- Each amount is one "Greige sent for RFD" row flagged `openingOut`. No "Greige received" row exists for it, so the supplier list,
  PO progress and challan list are untouched, and greige in the store is not taken down.
- While the cloth is at the processor it is in no value, no total and no analysis (alerts, processor figures, pipeline). It shows in
  its own Inventory column, **RFD to receive** (hover = the processor; the figure opens the lots with a Receive RFD button).
  The "At RFD processor" column shows only cloth we sent ourselves.
- Receive RFD works from the lot (no PO needed). What comes back is counted against the opening cloth first; a part receipt counts
  for the part; a final receipt closes the lot.
- Switch, off until switched on: `localStorage.rfdToReceive = '1'` on a computer. Off, the flagged rows count nowhere.
  Way back: set it to '0' (or remove it); the rows stay in the data, unseen.

## Loading the list (admin)
The two functions exist and are tested (`GD.rfdToReceivePlan(lines)` dry run, `GD.rfdToReceiveSave(lines)` save), but **nothing in the
page calls them yet**: `GD` lives inside the app's single module, so it cannot be typed into the browser console. How to call it
is an open decision (see the end of the session's report): an admin-only one-line hook, or writing the rows to the database
directly with the same ids. Not through `fabEntryCheck` (it refuses a send for a lot with no greige, which is what opening cloth
is); `rtrPlan` makes the checks that apply. Ids are `OPEN-RTR-<processor>-<greige>`, so a second load adds nothing.
Line shape: `{ vendor: 'Siddharth Dyeing', greige: '20\'s Sheeting 67" Greige 60x56', metres: 4261 }`.

Lines checked on 17 Dec against the desk's masters (pt_gdTest mirror of 16 Dec):

| Ravi's list | Processor in vendor list | Greige in Masters (becomes) | Status |
|---|---|---|---|
| Siddharth: Sheeting 67" 4261 | Siddharth Dyeing | 20's Sheeting 67" Greige 60x56 (Sheeting 62) | ready |
| Siddharth: Sheeting 120" 294 | Siddharth Dyeing | 20's Sheeting 120" Greige 60x56 (Sheeting 112) | ready |
| Siddharth: Voil 105" 8407 | Siddharth Dyeing | none (Masters has Voile 98" and Voile 120") | **ask Ravi** |
| RK: Cambric 5233 | R.K. Bleaching | 60's Cambric 48" Greige 92x80 (Cambric) | ready (width not given: assumed) |
| RK: Voil 105" 1801 | R.K. Bleaching | none | **ask Ravi** |
| RK: Canvas 50" 9207 | R.K. Bleaching | Canvas 50" Greige, but Masters gives it no RFD fabric | **ask Ravi** |
| RK: Poplin 48" 396 | R.K. Bleaching | 40's Poplin 48" Greige 92x88 (40's Poplin 44" RFD 92x88) | ready |
| Monika: Sheeting 120" 1801 | **not in the vendor list** | 20's Sheeting 120" Greige 60x56 (Sheeting 112) | **ask Ravi** |

Sheeting 112 already exists in Masters, paired with the greige Sheeting 120", so nothing needs adding for that.

## Duplicates
The Greige Desk store held no "Greige sent for RFD" rows at all in the last mirror copy (16 Dec 11:41 UTC), so nothing is already
in it. Check again on the day of loading, and take a backup of `pt_gdTest/fab` first.

## Tests
`node tests/rfd-to-receive-test.js` (also in `npm run check`). `GD_FILE=<a broken greige-desk.js>` shows the teeth.
