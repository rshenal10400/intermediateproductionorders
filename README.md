# Intermediate production orders

A daily planning page where each group (moulding, painting, socket and so on) enters production orders for its work centres and saves them. Anyone can export the saved plans as one production-order CSV. It runs on GitHub Pages and needs no accounts.

## How it works
- **Plan**: pick a plant, a group, a start date and 7, 14 or 31 days. The grid has item codes down the side and dates across the top. Add rows one at a time (a blank row also appears whenever the last row gets an item). Type an item code and the work centre is picked automatically from the routing; a dropdown appears only when the item is routed on more than one of the group's work centres. Enter quantities, or paste a block from Excel into any cell. Hover over a cell to see its order number and planned end. **Save & download CSV** saves the plan, lets you untick lines, and downloads that group's orders for those dates. **Suggest from FG plans** explodes the other groups' saved plans for the same dates through the BOM and fills in the components made on this group's work centres. What the group has already saved for those dates is taken off; stock is not.
- **Saved entries**: the grid always starts empty. Each save adds a new entry, listed as a dropdown below the grid, where it can be opened, edited, downloaded or deleted. The list shows every group's entries in the plant (or one group, or all plants). Order numbers are fixed when an entry is saved. They start at 100 for each work centre and date, because Control Tower uses the same format from 001. Each work centre has one running number per date (`ipo_config/seq_<date>`), shared by all groups and updated in the same transaction as the plan, so a number is never given twice, even after a delete.
- **Name**: a name is needed to save. A pop-up asks for it on every save, filled in with the name this browser remembers.
- **Work centres**: moulding and every other work centre come from the routing. CKD items go to the 11543V machine that makes them, from the list in Setup → CKD machines (defaults read from the machine names). Anyone can change a row's work centre on the plan.
- **Planned end** = shift start + quantity × minutes per piece, counting working hours only (default 07:30 + 16 h, Sundays off). Leftover seconds are dropped.
- **30-day rule**: if the calculated time from start to end is more than 30 days, the planned end is set to 7 calendar days after the start (next working day if that is an off day). Rates typed in Setup are not capped.
- **Minutes per piece**: a Setup override comes first. Next comes the floor rate learned from the 17-Dec orders CSV (`data/extra_rates.json`, which covers cable coiling and a few others). Otherwise it is the routing SMV (operation 1) ÷ efficiency (default 85%).
- **Export CSV**: choose a date range and groups, then untick any order lines to leave out (all start ticked; order numbers stay the same). The columns are the same as the SAP upload file, with order numbers `WORKCENTRE-YYMMDD-001`.

## Shared saving
Plans are saved to the Firebase project `intermediate-production-orders` (Firestore, Mumbai, free Spark plan) and appear on every computer straight away. The connection is in `config.js` and the published rules are in `firestore.rules`.
- There are no accounts, so anyone with the page's address can read and change plans.
- Two people can save to the same group and day: each save is a separate entry. If two people edit the same entry, the last save wins.
- Plans saved earlier in one browser can be moved over with Setup → **Copy local plans to Firebase**. It never replaces a plan that is already shared.

## Master data (`data/`)
Generated from `Routing_2026-12-29.xlsx` (its "Used: min per unit" column), `BOM_and_Master_SMV_MRP.xlsx` and `Workcenter_Description_Master.xlsx`, with the groups from the group column of `stock_cont_Workcenter_Master.xlsx`:
`routings.json` (item → work centre → SMV), `bom.json` (alternative 1, pruned to routed paths), `materials.json` (descriptions), `workcentres.json`, `extra_rates.json`.
