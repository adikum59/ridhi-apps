# Switch-on rule — before a screen is turned on for staff

A screen moves from the old browser path to the server only when **every** line below is true.
If one fails, it stays off. Umesh gives the final yes.

| # | Check | How it is measured | Pass |
|---|---|---|---|
| 1 | Small answer | Size of the server answer, office PC (F12 → Network) | under 500 KB |
| 2 | Fast answer | Time until the screen shows data, office PC | under 1 s |
| 3 | Same answer | Compare mode (e.g. `odServer=compare`) running on real use | 0 unexplained differences for 2 working weeks |
| 4 | No server errors | Server logs for that screen's route | 0 errors in the same 2 weeks |
| 5 | Roll-back drill | Switch it off, check the old path works, switch on again | done once, on the test site |
| 6 | Owner | One named person who watches it for the first 2 weeks | named |
| 7 | Date | Day it was switched on | written |

## Checklist per screen

Order Console goes first.

| Screen | 1 < 500 KB | 2 < 1 s | 3 compare 2 wks | 4 0 errors | 5 roll-back drill | Owner | Date on |
|---|---|---|---|---|---|---|---|
| Order Console | ~41 KB (test site) | | | | | | |
| | | | | | | | |
| | | | | | | | |
| | | | | | | | |
