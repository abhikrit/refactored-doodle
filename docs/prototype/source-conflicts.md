# Source conflicts and reconciliations

CLAUDE.md: "If sources conflict, stop and report both citations." This file is that report. Every
row names both citations, what the prototype does, and whether a decision is still needed.

The three stack conflicts (C-1 no .NET, C-2 no database, C-3 replicate the nopCommerce screens)
are recorded in the CLAUDE.md addendum and are not repeated here.

## 1. Open — a decision is needed

| # | Where | Citation A | Citation B | What the prototype does |
|---|---|---|---|---|
| X-INT-FEATOFF | PRD-INT AC-INT-003-01-04, switching a feature off for one store | AC-INT-003-01-04: "**given** feature PRD-INT-003 is off for store S (setting `productfeature.PRD-INT-003` read through IC-PLT-02, store value else shared value), **when** an order of store S is placed, **then** the INT consumer writes no IntegrationMessage for it" | `docs/PRD_Product_Backlog_v10.xlsx` Appendix A puts PRD-INT-003 in the **Core (always on)** pack, and PRD-PLT BR-PLT-030 (AC-PLT-022-*) makes a Core feature enabled whatever a store or client states | The gate the criterion describes is built and is consulted before any message is written (`raiseAsync` asks IC-PLT-02 `IsEnabled` and returns rule BR-INT-005 with nothing enqueued when the answer is false), and the test proves it on a switchable INT feature. For PRD-INT-003 itself BR-PLT-030 keeps the feature on, so the state the criterion describes cannot be reached: either the workbook should move INT-003 out of the Core tier, or the criterion should name a feature that can be switched off. |
| X-RET-QTY | PRD-RET chapter, return quantity above what was bought | AC-RET-001-01-04: "**when** a shopper asks to return more than they bought, **then** the quantity is capped at the quantity bought" | AC-RET-001-02-02 (same chapter): the submission "is refused with message Ret.QuantityAboveOrdered" and nothing is stored | Both paths are built: the form caps the figure it offers (AC-RET-001-01-04) and a submission that still carries more than was bought is refused (AC-RET-001-02-02). The two ACs are each demonstrable, but one of them is redundant; the PRD should keep one. |

## 2. Reconciled — both texts hold as written, no decision needed

| # | Where | Citation A | Citation B | How they are reconciled |
|---|---|---|---|---|
| R-INV-PAY-REMIND | The native 5.00 pending-order reminder and automatic cancellation | PRD-INV §8.1 BR-INV-023 and AC-INV-004-02-02 / 03-07: while INV-004 owns the unpaid-order timeout and reminders the native functions stay off, "and a pack that switches it on fails validation" | PRD-PAY AC-PAY-011-01-02 (BR-PAY-170): `remindersettings.pendingordersenabled` and `ordersettings.autocancelenabled` are "set off unless the client pack states otherwise" | Both INV ACs begin "Given the INV-004 unpaid-order watch / reminder **is configured for a client**". The INV pack rule therefore refuses the native keys only where a payment window exists for a payment method (BR-INV-020) — that is, where INV-004 really sends and cancels. Where no window is configured INV-004 sends nothing, nobody can receive two reminders, and PAY's "unless the client pack states otherwise" stands. Both ACs pass with their own text. |
| R-INV-CRM-ANALYTICS | Who may open the INV-013 inventory reports | PRD-INV §4: `Inventory.Core.Analytics.View` default roles are "Administrators, Stock" | PRD-INV AC-INV-013-01-03: "Given a **seller** opens the INV-013 reports … only the seller's own products are shown" | The same table gives `Inventory.Core.Stock.View` to "Vendors (own products only)", so the reports accept a seller holding Stock.View and scope every line to that seller's products. No permission was invented. |

## 3. Prototype decisions recorded elsewhere

- Held features build the PRD's Proposed option and carry the label
  "Prototype default — decision `<ID>` pending" (P-1); `trace/trace.md` lists them.
- Values a chapter calls "not stated" are pack values with no hidden default, each listed in
  `packs/global/global.json` under `_notStatedInSource`.
