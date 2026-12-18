# Intermediate production orders

A daily planning page where each department enters production orders for its work centres and saves them. Anyone can export the saved plans as one production-order CSV. It runs on GitHub Pages and needs no accounts.

## How it works
- **Plan**: pick a department, a start date and 7, 14 or 31 days. The grid has item codes down the side and dates across the top. Add rows one at a time (a blank row also appears whenever the last row gets an item). Type an item code and the work centre is picked automatically from the routing; a dropdown appears only when the item is routed on more than one of the department's work centres. Enter quantities, or paste a block from Excel into any cell. Hover over a cell to see its order number and planned end. **Save & download CSV** saves the plan and downloads that department's orders for those dates. **Suggest from FG plans** explodes the other departments' saved plans for the same dates through the BOM and fills in the components made on this department's work centres. Quantities are gross, with no stock netting.
- **Work centres**: moulding and every other work centre come from the routing. CKD items go to the 11543V machine that makes them, from the list in Setup → CKD machines (defaults read from the machine names). Anyone can change a row's work centre on the plan.
- **Planned end** = shift start + quantity × minutes per piece, counting working hours only (default 07:30 + 16 h, Sundays off). Leftover seconds are dropped.
- **Minutes per piece**: a Setup override comes first. Next comes the floor rate learned from the 17-Dec orders CSV (`data/extra_rates.json`, which covers cable coiling and a few others). Otherwise it is the routing SMV (operation 1) ÷ efficiency (default 85%).
- **Export CSV**: choose a date range and departments. The columns are the same as the SAP upload file, with order numbers `WORKCENTRE-YYMMDD-001`.

## Shared saving
With no Firebase project connected, plans are saved in each browser only. To share them across departments:
1. Create a Firebase project and add a Firestore database.
2. Publish the rules in `firestore.rules`. They allow open read and write on the `ipo_*` collections, because there are no accounts.
3. Put the web-app config in `config.js`, or paste it in the page's Setup tab.

## Master data (`data/`)
Generated from `2_Routings_all_10112026.xlsx`, `BOM_and_Master_SMV_MRP.xlsx` and `Workcenter_Description_Master.xlsx`:
`routings.json` (item → work centre → SMV), `bom.json` (alternative 1, pruned to routed paths), `materials.json` (descriptions), `workcentres.json`, `extra_rates.json`.
