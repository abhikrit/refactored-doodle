# Compliance review findings — deployed prototype

Two independent reviews were run against the deployed prototype
(`https://csm-commerce-orcin.vercel.app/`): a product-owner assessment of whether each business
area can be demonstrated, and a business-analyst audit of the 411 Malawi Post answers for
overstatement. This file records what was **verified first-hand**, separately from what is
relayed, and names what nobody checked.

Companion artefact: `docs/prototype/Compliance-Matrix.xlsx` (four sheets, plain language).

## 1. Verified independently, at source or by repeated probe

| # | Finding | How it was verified | Severity |
|---|---|---|---|
| F-1 | **No transactional data is seeded.** The seed creates no `Order`, `OrderItem`, `Shipment`, `Payment`, `Ticket`, `Discount` or `ReturnRequest` row anywhere. | `packages/server/src/data/seed/` holds four files; no `repository('Order')`-style insert exists in any of them. The seed header names those entity types as its vocabulary but creates none. | High — not a code defect, but it is why every screen listing transactions is empty on any fresh instance |
| F-2 | **Compliance statuses are not labelled even-handedly.** Where an open decision belongs to the client it is disclosed; where it belongs to the supplier it is usually hidden behind a plain "Compliant". | Counted from `requirements.json` + `holds.json`: WF-ENG 24 plain / 11 disclosed, PAID-STUB 20 / 5, API-GW 13 / 1, API-01 5 / 1, DOC-LIB 2 / 0 — against FG-06 **0** / 23, T-MISS **0** / 17, M-19 0 / 2. Every client-owned decision is disclosed; every supplier-owned one is mostly not. Owners are the ones stated in L1 §3.3 Table 1. | High — this is the finding least defensible in front of the client |
| F-3 | Of the 315 requirements claiming plain "Compliant": **43** have every mapped feature held by an open decision (13 Must), **36** rest entirely on a stand-in for an outside service (6 Must), and **69** have no clean feature behind them at all (19 Must). | Deterministic count over the registries. | High |
| F-4 | **Six endpoints return HTTP 500** instead of refusing cleanly when called without their required query parameters: `/api/analytics/periods`, `/dashboards/executive`, `/dashboards/trends`, `/reports/monthly`, `/api/platform/packs/parameter`, `/api/platform/change-control/controlled`. | Reproduced in a 1,050-route sweep and again in a fresh-session sequential re-probe. No screen in `packages/web` calls any of the six, so no user meets them. | Medium — invisible to users, visible to anyone probing the API |
| F-5 | **Checkout can quote the wrong currency.** `packages/server/src/plugins/product-log/services/logistics.js:42` reads `cart.items[0]?.product?.currency ?? 'USD'`, so an empty cart quotes USD whatever the store sells in. | Read in source. Also breaches the repository rule that a value not stated in source becomes a setting with **no hidden default** — `'USD'` is a hidden default. | Medium — wrong on a Malawi Post (MWK) store; a client would notice |
| F-6 | **FR-318 is mapped to a held feature when a clean one exists.** "Audit logs for all administrative configuration changes, with actor, timestamp and old/new values" maps only to PRD-PLT-004, which is held by WF-ENG. PRD-SEC-004 (Platform audit trail) is clean, built, and already mapped to FR-039, FR-287 and FR-320. | Checked in `requirements.json` and `features.json`. | Low effort, real gain — adding PRD-SEC-004 turns a weak Must claim into a strong one |
| F-7 | **The two resilience requirements should not claim "Compliant".** REQ-MPC-NFR-001 (disaster recovery / high availability) and NFR-002 (online backup without interrupting operations) both rest solely on PRD-PLT-016, whose implementation is "External system" — in a prototype with no database at all (deviation P-4). | Checked in the registries. | High — indefensible as written |
| F-8 | **The deployment cannot hold state across instances.** 20 sequential requests on one session held it; 10 parallel requests lost it 4 times. | Measured directly. Vercel fans out across lambda instances and the store is in memory (P-4). | High for demos — a page issuing parallel requests can appear signed out |

## 2. Relayed from the reviews, not verified here

Recorded so it is not mistaken for confirmed fact.

- The product owner judged roughly **one quarter** of 271 feature-backing reads to be demonstrable
  to a client. A mechanical measure over all 1,050 pages — does the answer carry any record or
  populated setting? — gives **645 (61%)**. Both are honest; they ask different questions, and the
  mechanical one is the more generous. For demonstration planning, the stricter figure is the one
  to use.
- Areas the product owner called demo-ready: SEC, ADM, the configuration half of PLT, SRC, the
  staff half of IAM, and agency scoping in EGV. Areas called embarrassing: RPT, SEL, CRM, MKT, FIN
  and SVC.
- The business analyst listed nine requirements whose "Compliant" claim it would withdraw outright
  (FR-026, FR-171, FR-276, FR-278, FR-282, FR-314, FR-326, FR-337, REQ-MPC-INT-002) and a set it
  considers *understated* and safe to strengthen (FR-323, FR-348, FR-327, FR-199, FR-181, FR-194,
  FR-021, FR-189, UX-003 against UX-002, REQ-MPC-CHT-001, REQ-MPC-SUP-003).
- Both reviews independently reported that `trace/trace.json` is not evidence about the
  deployment. That is correct and already the documented position: it records automated checks that
  run in process, against data each test creates for itself.

## 3. What nobody checked

- **Every write path.** Both reviews were read-only: no order placed, no return submitted, no
  ticket raised, no listing approved. Several Must claims rest on behaviour neither review observed.
- **Parameterised reads** (a single order, a product's reviews, one document). The sweep covered the
  1,050 reads that take no path parameter.
- **The rendered screens.** The APIs behind the screens were read, not the screens; layout, §11.1
  fidelity, accessibility and responsiveness are untested by either review.
- **KTDA as a client.** The deployment is seeded as Malawi Post. KTDA exists as a pack but no KTDA
  store is served there.

## 4. Positions deliberately not changed

The statuses in `requirements.json` are parsed from `docs/compliance/` §4.2 — they are the
client-facing claims the compliance document itself makes. They have **not** been rewritten here:
doing so would edit a client document on the strength of a review. Instead
`Compliance-Matrix.xlsx` reproduces each claim verbatim and adds, beside it, a derived column
stating whether anything behind that claim is outstanding and **who it waits on**, using the owner
named in the specification. Both readings sit side by side, per the repository rule that a conflict
between sources is reported with both citations rather than resolved silently.

Deciding the actual restatement — the business analyst proposes 251 Compliant, 64 subject to a
decision or via a stand-in, with each decision's owner named — is a client-facing commercial
judgement and belongs to the product owner, not to this build.
