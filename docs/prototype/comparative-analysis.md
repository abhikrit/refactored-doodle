# Comparative analysis: what is accomplished, what is pending

Generated for the validation session. Every figure below is counted from this repository by a
command recorded next to it, not from recollection. Where a figure cannot honestly be counted, the
row says so instead of estimating.

## 0. The two axes, and why one number cannot answer the question

The product is specified on two axes, and they are at different stages:

| Axis | Source | Where it stands |
|---|---|---|
| **Features and their acceptance criteria** | 434 `PRD-<AREA>-nnn` features, 2 850 `AC-` criteria in the 24 module chapters §7.x | **Complete and proven.** Every feature has every one of its ACs covered by a test named by that AC ID, and every one of those tests passes. |
| **Screens** | 274 screens in §11.1 of the 24 module chapters | **Partly served, and now partly measured.** 83 rows are paired with the routes that serve them; 191 are unmapped and are reported as unmapped, not as served. Six rows are confirmed absent (§5, P-B). |

Reporting "434 of 434 features built" without that second row overstates readiness. Both are below.

## 1. Features — accomplished

| What | Count | How it is counted |
|---|---|---|
| Features in the product | 434 | `packages/shared/data/features.json`, parsed from L1 Appendix A |
| Built: every AC has a passing test named by the AC ID | **434** | `trace/trace.json`, decision P-6 |
| Partly covered (some ACs tested, rest not) | 0 | same |
| Not built | 0 | same |
| Acceptance criteria in the product | 2 850 | `packages/shared/data/criteria.json`, module chapters §7.x |
| Criteria with a passing test named by the AC ID | **2 850** | `trace/trace.md` §4 |

### Properties of those 434 built features

These are properties, not states: a held feature is *built* as the PRD's Proposed option, and an
external-system feature is *built* against a mock. They do not add into the 434.

| Property | Count | What it means for the client |
|---|---|---|
| Held by an open decision | **100** (24 decisions) | Built as the PRD's "Proposed" option, labelled "Prototype default — decision `<ID>` pending". The client's answer may change the behaviour. |
| Standing behind a mock external system | **45** | M-Pesa, Airtel, TNM Mpamba, KRA eTIMS, MRA EIS, PostGlobal, DHL/FedEx/G4S/Skynet/Aramex, SMS/WhatsApp, SAGE 200, MANEPS, banks, Google. Real sandboxes are not connected (decision P-3). |
| Licensed plugin replaced by an in-house equivalent | 11 | Behind the same extension point; no purchase made (P-2). |
| Configuration-only | 70 | Delivered by a pack value, no code. |
| Code-level | 308 | |
| By phase | P1 337 · P2 76 · P3 21 | |

## 2. Malawi Post — the 411 requirement points

`docs/compliance/` §4.2, parsed into `packages/shared/data/requirements.json`.

| Band | Rows | Accomplished | Pending |
|---|---|---|---|
| **Product requirements** | **373** | All 373 name at least one of the 434 features, and **every feature named exists and is built** (0 dangling references) | The caveats below |
| Project services — not a product feature | 38 | — | Data migration, hosting, training, rollout: work for the implementation project, not something a feature can satisfy |
| **Total** | **411** | | |

### The 373 product rows, by the status the compliance register gives them

| Status in the source | Rows | What is pending on it |
|---|---|---|
| Compliant | 315 | Nothing on the requirement itself; see the dependency rows below |
| Compliant subject to decision | 34 | A client decision is open; the prototype runs the PRD's Proposed option |
| Compliant subject to client content | 17 | Malawi Post has not supplied the content (T-MISS); the screen shows a placeholder |
| Partially compliant | 7 | The source itself records a shortfall against the requirement |

### What those 373 rows depend on

| Dependency | Rows | Why it matters at validation |
|---|---|---|
| Depend on at least one **held** feature | **97** | The behaviour demonstrated is the prototype default, not an agreed answer |
| Depend on at least one **mocked** external system | **52** | Proven against a mock, never against M-Pesa, eTIMS, MRA EIS or a carrier |
| Plain Compliant with **neither** a hold nor a mock | **234** | The firmest band: 234 of 373 product points (63%) |

So of the roughly 350 FR points you remember, the honest reading is: **373 product points, all mapped
to built and tested features; 234 of them with no open decision and no mock in the path.**

## 3. KTDA — the 95 requirement points

| Status in the source | Rows |
|---|---|
| Compliant | 55 |
| Compliant subject to decision | 9 |
| Compliant subject to client content | 4 |
| Compliant by inference — confirm with client | 5 |
| Partially compliant | 5 |
| Project services — not a product feature | 17 |
| **Total** | **95** |

## 4. Quality gates — accomplished

| Gate | Result | Command |
|---|---|---|
| Unit and API tests | **2 924 pass, 0 fail** (471 suites); 2 800 of them named by an AC ID | `npm test` |
| Consistency of every ID against /docs | **84 checks pass** | `npm run check` |
| Browser tests, named by AC ID | **259 AC-named tests in `tests/ui/`, all passing in the clean run**; 254 of their criteria are also proven by an API test and 5 only in the browser, so §4 of the trace lists each criterion once and a failure in either suite wins | `npm run test:ui` |
| Production build | clean | `npm run build` |
| Trace reconciles | `features 434 = built 434 + partial 0 + not built 0 (reconciles: true)`; `held 100 (100 built), behind a mock 45 (45 built)`; `tests 2850 AC-named (2850 pass, 0 fail)`; exit 0 | `npm run trace` |
| Every route renders as an administrator | 300 routes checked, 11 skipped for want of an id, **0 failing** | route sweep |
| Every route renders for a narrow role | the 12 routes reported blank by review now render, and each says what the reader is short of | narrow-role sweep |

## 5. Pending — itemised, with the evidence

| # | Pending item | Evidence | Effect on the client |
|---|---|---|---|
| **P-A** | **Screen coverage is measured for 83 of the 274 rows, and unmeasured for 191.** §11.1 specifies 274 screens; the app has 312 routes, all rendering. `packages/web/src/ui/nop/screen-map.js` now pairs 113 routes with 83 §11.1 rows - every row that serves a feature held by an open decision, plus the routes they share. A pairing is written only where the row and the page have both been read; the other **191 rows are reported as unmapped, never as served**, and `npm run check` prints both figures so the number can never be mistaken for the whole. | `npm run check` → "113 routes paired with 83 of the 274 screen rows" | Screen completeness is now stated for the part that matters most, and honestly absent for the rest |
| **P-B** | **Confirmed missing screens** behind features whose ACs do pass at service level: SCR-IAM-03 password recovery (the control on the login page says the facility is not switched on), MFA and passkey entry on SCR-IAM-02 / SCR-IAM-05 (`mfa.js` has 11 operations, no screen uses them), SCR-IAM-10 agent portal (no such surface), SCR-EGV-01 the e-Government service page, SCR-FIN-04 the partner-services category page, and the unit-price label, location step and payment-plan summary of SCR-SVC-01. | `packages/web/src/surfaces/` has `admin` and `storefront` only; no match for `passkey` in any `.jsx`; no route for an e-Government or partner-services page | A demonstration cannot show sign-in recovery, MFA, the agent portal, an e-Government service or a partner service |
| **P-C** | **Hold labels: closed, with a stated residue.** The label is now rendered by the page shell from the registries, so it appears on **78 of the 83** §11.1 rows that serve a held feature, naming **18 of the 24** holding decisions. The other 6 decisions each hold one feature that §11.1 itself lists against **no screen** (`PRD-PLT-002`, `PRD-PLT-026`, `PRD-PAY-003`, `PRD-PAY-023`, `PRD-PAY-031`, `PRD-PAY-032`), so there is no screen on which to show them. Of the 5 unlabelled rows, `SCR-RPT-10` is an external BI platform and correctly has no prototype screen, `SCR-PAY-06` has no route, and `SCR-EGV-01`, `SCR-FIN-04` and `SCR-SVC-01` are the missing screens of P-B. | `PrototypeDefaults` in `packages/web/src/ui/nop/screen-row.jsx`, driven by `screen-map.js` | A reviewer on a held screen is told, in words, that the behaviour is a prototype default and which decision is open |
| **P-D** | **No external system is real.** All 45 are mocks; no sandbox credentials have been requested or used. | `packages/mocks/` | 52 Malawi Post points are proven against a mock only |
| **P-E** | **24 client decisions are open**, holding 100 features; 33 readiness conditions stand. | `packages/shared/data/holds.json` | 34 Malawi Post points are "Compliant subject to decision" until answered |
| **P-F** | **Client content not supplied** (T-MISS). | 17 Malawi Post and 4 KTDA points | Those screens show a placeholder, not the client's text |
| **P-G** | **P-4 not applied**: no database, no Docker, no .NET. State is in memory behind an `IRepository`-shaped interface. | `packages/server/src/core/repository.js` | Nothing survives a restart; this is a UI/UX prototype, not the product |

## 6. What these figures do not say

- **"Built" means every acceptance criterion of the feature has a passing test named by that AC ID.**
  It does not mean the feature has the screen §11.1 specifies (P-A, P-B), nor that it has run against
  a real external system (P-D), nor that the behaviour is the one the client will choose (P-E).
- A test named by an AC ID proves the criterion the chapter states. Where the chapter states no
  measurable criterion, the test proves what is stated and the gap is recorded in
  `docs/prototype/source-conflicts.md`, not papered over.
- No figure here is a percentage of "the product being ready for Malawi Post". The firmest sentence
  that the evidence supports is: **373 product requirement points map to built, AC-tested features;
  234 of them with no open decision and no mock in the path; the screens that let a person exercise
  them are built in part and not yet counted.**
