# Opening cut stock: notes for Ravi

What it does: Greige Desk, Inventory, "Load opening cut stock" (admin only). It reads the stock sheet (Sheet1), shows what it would add, and saves nothing until you press "Load N rows". The pieces appear in the Cut to size column. RFD on the shelf does not change. All lines go in one lot, OPENING-2026-12-03.

Check BEFORE loading
- The sheet's Stock must not already include pieces cut through the desk since 23 Nov. If it does, those pieces are counted twice.
- Master data must hold the fabrics as Sheeting 62", Sheeting 72" and so on (with their RFD width). The dry run lists any it cannot find.
- Round sizes (60-R and the like) are not loaded; the dry run says how many rows and pieces were left out.

If a load stops half way
The message says how many lines were saved. Press Load again: lines already saved are skipped.

Undo
Only while no "Cut pieces to printer" row has lot OPENING-2026-12-03. In Firebase, under pt_gdTest/fab, remove the children whose key starts OPEN-CUT-, then reload the desk. The in-app Remove button cannot do it: cut-to-size rows are locked.
