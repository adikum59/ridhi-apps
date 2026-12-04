# Printer Ledger — Firebase rule lines for Ravi to review

Staff pages cannot read a new data area until the rules name it (the catch-all
`$other` read is admin only, `Pricing-App\database.rules.json:318`). Nothing in
`Pricing-App` has been edited. These are the lines to add, then build the rules
and deploy them with the rules tool (Ravi only).

In `Pricing-App\rules\read-model.js`, just after the `FLOW_NODES.forEach(...)` line
(`FLOW_RIGHTS` and `GD_RIGHTS` are declared below the `BY_HAND` list, so they cannot
be written inside it):

```js
BY_HAND.pt_printerLedger = { tabs: ['pled', 'pledadd', 'pledfix'].concat(FLOW_RIGHTS, GD_RIGHTS) };
BY_HAND.pt_vendorChallans.tabs = BY_HAND.pt_vendorChallans.tabs.concat(['pled', 'pledadd', 'pledfix'], FLOW_RIGHTS, GD_RIGHTS);
```

The printer's portal never reads the ledger, so `vpview` is not on `pt_printerLedger`.
`pt_vendorChallans` is read by the ledger (the printer's copy of a challan tells what
has gone or was cancelled) and by Send to printers (to see what is already set aside).
So people who hold only `fldem` (Send to printers), or only a ledger right, need it too;
without it their read fails and no held challan can be made.

Writing stays on `$other` (staff yes, printer logins no): a printer can only press
Received on its own challan copy under `pt_vendorChallans/<code>`, and the ledger
reads that copy to count the held fabric as used up.

**What this does NOT lock (be clear about it):** because writes stay on `$other`, the
rules do **not** enforce `pledadd` (add an entry) or `pledfix` (return, adjust, void).
Any staff sign-in could write `pt_printerLedger` straight to the database. Those two
rights are kept by the Printer Ledger page alone (buttons hidden, each action refuses
in words). That stops a stale page and an honest user, not a determined one. If it
must be locked, `pt_printerLedger` needs its own write rule naming `pledadd` / `pledfix`
(Pricing-App, Ravi's decision); nothing there has been edited.

## New ERP rights (ERP side only, added the way `gdcut` was)

| Key | Allows | Holders |
|---|---|---|
| `pled` | View the ledger, download Excel | Greige store, RFD store, PPC head, Production manager, Accounts |
| `pledadd` | Add a receipt (what store sent by hand) | Greige store, RFD store |
| `pledfix` | Return to store, adjust, void | Accounts head, Ravi |

Setting cloth aside is not a right of its own: the Send to printers window does it,
under `fldem`. Nothing releases or voids a set-aside line while its challan stands:
the store cancels the challan first.

The "Use fabric at printer" tick in Send to printers stays under `fldem`.

## Undo

The Printer Ledger page is on by default (3 Dec). To switch it off: set `printerLedger` to `false` in
config/flags (everybody, from the next sign-in), or set localStorage `printerLedger` to `0` on one device:
no link, no pane, no reads. The "At printer" column and the "Use fabric at printer" tick in Send to printers are also on by
default (3 Dec): set `printerLedgerCard` to `false` in config/flags (everybody, from the next sign-in), or localStorage
`printerLedgerCard` to `0` on one device, and Send to printers behaves as before. A failed flags read leaves the last answer alone.
