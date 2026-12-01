# Validation report — all 434 features

Generated for the morning validation session. Every figure below comes from a command in this
repository, named next to it, not from a hand-written list.

## 1. The headline

| Gate | Command | Result |
|---|---|---|
| Consistency | `npm run check` | **84 checks pass**; every ID count and cross-reference resolves against `/docs` |
| Acceptance tests | `npm test` | **2 924 pass, 0 fail** — every test is named by the acceptance criterion it proves |
| Browser tests | `npm run test:ui` | 51 suites in a real Chromium against the running app |
| Build | `npm run build` | the bundle builds clean |
| Trace | `npm run trace` | `trace/trace.md`, `trace/trace.json`, `trace/coverage.html` regenerated from the test run |

**Coverage: 2 850 of 2 850 acceptance criteria have a test named by their AC ID, across all 434
features of all 24 areas.** No feature is scaffolded, stubbed out or silently green: a feature is
reported built only when its own criteria pass as tests named by those criteria (decision P-6).

## 2. What "built" includes

| Property | Features | What it means |
|---|---|---|
| Built | 434 | Every acceptance criterion has a passing test named by its AC ID |
| Held by an open decision | 100 | Built as the PRD's *Proposed* option and labelled "Prototype default — decision `<ID>` pending" on screen and in `trace/` (P-1) |
| Behind a mock | 45 | An external system no source names, behind the adapter interface the PRD defines (P-3) |
| Licensed or paid-stub | 17 | A minimal in-house equivalent behind the same extension point; nothing purchased (P-2) |

Held, mocked and licensed are properties of a built feature, not separate states, so they do not
add up to 434 and are not meant to.

## 3. Per area

| Area | Name | Features | ACs | Held | External | Licensed |
|---|---|---|---|---|---|---|
| ADM | Administration, workflow and operations console | 12 | 103 | 2 | 0 | 0 |
| AI | AI capabilities | 10 | 47 | 0 | 5 | 0 |
| CAT | Catalogue and listings | 43 | 268 | 9 | 0 | 1 |
| CHK | Cart and checkout | 19 | 130 | 5 | 0 | 1 |
| CHN | Channels: mobile app, PWA, USSD, SMS, WhatsApp, assisted/agent | 13 | 72 | 2 | 3 | 1 |
| CRM | Customer service, help desk and chat | 15 | 112 | 1 | 0 | 2 |
| DOC | Documents and records | 6 | 45 | 2 | 1 | 0 |
| EGV | e-Government and service catalogue (optional pack) | 7 | 57 | 7 | 0 | 0 |
| FIN | Financial products | 5 | 46 | 1 | 3 | 0 |
| IAM | Identity, access and accounts | 27 | 205 | 3 | 1 | 0 |
| INT | Integrations and APIs | 13 | 109 | 4 | 2 | 0 |
| INV | Inventory and warehouses | 13 | 110 | 1 | 0 | 0 |
| LOG | Shipping, logistics and fulfilment | 32 | 187 | 6 | 4 | 1 |
| MKT | Marketing, promotions, loyalty, content and SEO | 14 | 106 | 1 | 0 | 0 |
| ORD | Orders and B2B transactions (RFQ, contracts, requisitions, offers, group buying) | 28 | 152 | 11 | 1 | 0 |
| PAY | Payments, tax, settlement and reconciliation | 36 | 190 | 14 | 3 | 0 |
| PLT | Platform foundation and multi-client configuration | 27 | 158 | 3 | 5 | 1 |
| RET | Returns, refunds and disputes | 11 | 90 | 4 | 0 | 0 |
| RPT | Reporting and analytics | 12 | 74 | 5 | 8 | 1 |
| SEC | Security, audit and compliance | 15 | 103 | 2 | 6 | 0 |
| SEL | Sellers and marketplace onboarding | 25 | 148 | 4 | 1 | 0 |
| SRC | Search, discovery and merchandising | 27 | 149 | 4 | 1 | 2 |
| SVC | Services commerce (booking, delivery and completion of services; SVC-007 covers electronically delivered goods) | 12 | 89 | 8 | 0 | 0 |
| TRK | Tracking and notifications | 12 | 100 | 1 | 1 | 1 |
| **Total** | | **434** | **2 850** | **100** | **45** | **11** |

## 4. How to see it running

```bash
npm install
```

```bash
npm run dev
```

Then **http://localhost:4000**. One port; the API is mounted into the same dev server under
`/api`. Every seeded sign-in uses the password **`demo`**:

| Sign-in | What it shows |
|---|---|
| `buyer@example.com` | the shopper journey, My account, the assistant, phone and chat |
| `company.buyer@example.com` | the B2B buyer: approvals, quotes, credit, saved lists |
| `admin@example.com` | everything in administration |
| `seller@example.com` | the seller portal, including the seller's own finance and service pages |
| `operations@example.com` | the operations console, the exception queues and the dashboards |
| `finance@example.com` and `finance.approver@example.com` | payments, payouts, reconciliation, the second approver a disbursement needs |
| `risk@example.com` | the fraud queue, the risk rules and the model scores |
| `logistics@example.com` | shipments, routes, drivers, the depot screens |
| `support@example.com` and `support.manager@example.com` | the help desk, the ready-made answers and who approves them |
| `compliance@example.com` | the document checks, the vault and the approval queues |
| `auditor@example.com` | the read-only audit trail |
| `agent.lilongwe@example.com` | the Malawi Post counter: assisted orders, handover, agent commissions |

Switch the client pack in the black bar at the top of the storefront (Malawi Posts Corporation ⇄
Kenya Tea Development Agency) and the whole prototype re-skins, re-prices and re-routes with no
code change.

## 5. What a reader should weigh

- **Every external system is a mock.** No payment, tax filing, postal label, SMS, WhatsApp call,
  bank statement, ERP posting, language model or machine-learning score is real. Each sits behind
  the adapter interface the PRD defines, with a healthy / slow / failing switch in
  Administration → System → Mocks console.
- **State is in memory.** A restart starts from the seed again (conflict C-2: the handoff asks for
  MySQL or SQL Server; the instruction for this prototype was no database).
- **The layouts are the native nopCommerce ones.** The module chapters state that no screen
  layout is specified (conflict C-3), so the prototype replicates the DefaultClean storefront and
  the admin area rather than inventing a design.
- **100 features depend on a decision that is still open.** Each is built as the PRD's Proposed
  option and says so where it is used. `trace/trace.md` lists them with the decision id.
- **Six places in the source are incomplete**, and the prototype works around them rather than
  inventing an id, a permission name or a value. They are listed with both citations in
  `docs/prototype/source-conflicts.md` §3 (G-CHN-LIVECHAT, G-CHN-IAM-OUTLET, G-CHN-USSD-PAY,
  G-SVC-STAGE-READ, G-AI-META-PERM, G-AI-VALUE-RULES).
- **Two criteria contradict each other** and need a decision: X-INT-FEATOFF and X-RET-QTY, in the
  same file, §1.

## 6. Where to look next

| File | What it holds |
|---|---|
| `trace/trace.md` | every feature, its criteria, the test that proves each and whether it passed |
| `trace/coverage.html` | the same, as a page you can click through |
| `docs/prototype/source-conflicts.md` | every conflict and gap in the source, with both citations |
| `packs/` | the configuration packs, and `_notStatedInSource` notes wherever a value is a prototype value with no stated source |
| `platform/settings-catalogue.json` | every setting key the product declares, by area |
| `CLAUDE.md` | the three stack conflicts (C-1 no .NET, C-2 no database, C-3 the screens) with both citations |
