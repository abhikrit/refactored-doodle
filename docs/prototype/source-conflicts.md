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

## 3. Gaps in the source the prototype had to work around

These are not two texts that disagree; they are places where the specification names an interface,
a permission or a value that nothing in `/docs` defines. The prototype builds the behaviour the
criterion describes, calls the owning module's service directly instead of inventing a contract
id, and says so in the code and here.

| # | Where | What the source does not state | What the prototype does |
|---|---|---|---|
| G-CHN-LIVECHAT | AC-CHN-006-02-01, BR-CHN-014, and AC-AI-003-03-01: the hand-over of a conversation to the CRM-008 live chat console | The CHN and AI contract tables give this hand-over no interface id; the CHN table calls it "to confirm with the licensed plugin, V-01" | CHN-006 and AI-003 call the CRM-008 service directly and report `noContractIdInSource: true` with `interfaceConfirmedUnder: 'V-01'`. A contract id should be assigned, or the licensed plugin's own interface named, before the .NET build. |
| G-CHN-IAM-OUTLET | AC-CHN-009-02-01: CHN-009 reads the outlets IAM-026 assigned to an agent | No contract id is given for that read | CHN-009 calls IAM-026's agent-profile service directly and reports `outletsFrom: 'PRD-IAM-026'`; it keeps no outlet list of its own. |
| G-CHN-USSD-PAY | AC-CHN-003-03-01: a USSD caller confirms a mobile-money payment | The criterion names PRD-PAY-004 and no contract; PRD-PAY §12.2 **withdraws** IC-PAY-04, which was the only PAY contract that could have carried it | CHN-003 calls PAY-004's mobile-money service directly and lets PAY's own routing (BR-PAY-001) choose the method; it reports `contractStatedInSource: false`. |
| G-SVC-STAGE-READ | AC-SEL-017: a seller reads the stage a service order has reached | No contract id is given for that read | SVC-003 serves it through its own IC-SVC-01 provider with a `GetServiceStage` operation and flags that the source names no id for it. |
| G-AI-META-PERM | AC-AI-002-02-01: meta-tag generation for a manufacturer and a blog post is guarded by "the native create-edit-delete permission of that entity type" (BR-AI-004) | No source states the native permission name for a manufacturer or a blog post; in 5.00 the blog and news permissions moved to the bundled plugins | AI-002 maps only the names the source states (`Catalog.ProductsCreateEditDelete`, `Catalog.CategoriesCreateEditDelete`, `ContentManagement.TopicsCreateEditDelete`, `News.Manage`, `Customers.VendorsCreateEditDelete`) and refuses generation for a manufacturer or a blog post with `permissionNotStatedInSource: true`, rather than guess a name. |
| G-AI-VALUE-RULES | AC-AI-002-04-01: the quality check reads "value rules for the category (CAT-005 attribute schemas)" | PRD-CAT-005's own criteria describe required attributes, required fields and a minimum picture size, but no value range or cross-attribute rule | The CAT-005 schema carries a `valueRules` list, which CAT owns and AI-002 only reads; with none configured the check reports `valueRulesConfigured: false` and lists nothing. The schema's rule shape should be stated in PRD-CAT-005. |

## 4. Prototype decisions recorded elsewhere

- Held features build the PRD's Proposed option and carry the label
  "Prototype default — decision `<ID>` pending" (P-1); `trace/trace.md` lists them.
- Values a chapter calls "not stated" are pack values with no hidden default, each listed in
  `packs/global/global.json` under `_notStatedInSource`.
