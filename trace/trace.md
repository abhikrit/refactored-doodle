# Trace report

Generated 2026-12-02T06:48:43.083Z by `scripts/build-trace.mjs`. Source of every ID: `/docs`.

## 1. Reconciliation

Every one of the 434 product features is in exactly one state. Nothing is reported
done because it looks finished: a feature counts as built only when EVERY one of its acceptance
criteria has a passing test named by that AC ID (prototype decision P-6). A feature with some of
its criteria tested and the rest not is partial, and is never counted as built.

| State | Features | Meaning |
|---|---|---|
| Built and passing | 434 | Every AC of the feature has a passing test named by the AC ID |
| Partly covered | 0 | Some ACs have passing tests, the rest have none yet |
| Not built | 0 | No test named by any of its ACs ran in this report |
| **Total** | **434** | reconciles: yes |

Held, mocked and licensed are **properties** of a feature, not states: a feature held by an open
decision is built as the PRD's Proposed option, and an external-system feature is built against a
mock adapter. Both are counted as built above when all their criteria pass, and counted again here,
so these figures deliberately do not add into the total.

| Property | Features | Of which built and passing | Meaning |
|---|---|---|---|
| Held by an open decision | 100 | 100 | Built as the PRD's Proposed option and labelled "Prototype default - decision <ID> pending" (P-1) |
| Standing behind a mock | 45 | 45 | External system mocked under `packages/mocks/` behind the interface the PRD defines (P-3) |

Acceptance criteria in the product: 2850. Criteria with a test in this repository:
2850 (2850 passing, 0 failing).
Per-suite figures are recorded from the next full run; §4 lists each criterion once.
Both test runs finished, so every figure above is a result and not an artefact of a run that stopped early.

## 2. Coverage by area and wave

| Wave | Area | Name | Features | Built | Partial | Held | Mocked | Not built |
|---|---|---|---|---|---|---|---|---|
| 1 Foundation | ADM | Administration, workflow and operations console | 12 | 12 | 0 | 2 | 0 | 0 |
| 1 Foundation | IAM | Identity, access and accounts | 27 | 27 | 0 | 3 | 1 | 0 |
| 1 Foundation | PLT | Platform foundation and multi-client configuration | 27 | 27 | 0 | 3 | 5 | 0 |
| 1 Foundation | SEC | Security, audit and compliance | 15 | 15 | 0 | 2 | 6 | 0 |
| 2 Catalogue | CAT | Catalogue and listings | 43 | 43 | 0 | 9 | 0 | 0 |
| 2 Catalogue | INV | Inventory and warehouses | 13 | 13 | 0 | 1 | 0 | 0 |
| 2 Catalogue | SEL | Sellers and marketplace onboarding | 25 | 25 | 0 | 4 | 1 | 0 |
| 2 Catalogue | SRC | Search, discovery and merchandising | 27 | 27 | 0 | 4 | 1 | 0 |
| 3 Buy | CHK | Cart and checkout | 19 | 19 | 0 | 5 | 0 | 0 |
| 3 Buy | ORD | Orders and B2B transactions (RFQ, contracts, requisitions, offers, group buying) | 28 | 28 | 0 | 11 | 1 | 0 |
| 3 Buy | PAY | Payments, tax, settlement and reconciliation | 36 | 36 | 0 | 14 | 3 | 0 |
| 4 Fulfil | DOC | Documents and records | 6 | 6 | 0 | 2 | 1 | 0 |
| 4 Fulfil | LOG | Shipping, logistics and fulfilment | 32 | 32 | 0 | 6 | 4 | 0 |
| 4 Fulfil | RET | Returns, refunds and disputes | 11 | 11 | 0 | 4 | 0 | 0 |
| 4 Fulfil | TRK | Tracking and notifications | 12 | 12 | 0 | 1 | 1 | 0 |
| 5 Engage and run | CRM | Customer service, help desk and chat | 15 | 15 | 0 | 1 | 0 | 0 |
| 5 Engage and run | MKT | Marketing, promotions, loyalty, content and SEO | 14 | 14 | 0 | 1 | 0 | 0 |
| 5 Engage and run | RPT | Reporting and analytics | 12 | 12 | 0 | 5 | 8 | 0 |
| 6 Reach | AI | AI capabilities | 10 | 10 | 0 | 0 | 5 | 0 |
| 6 Reach | CHN | Channels: mobile app, PWA, USSD, SMS, WhatsApp, assisted/agent | 13 | 13 | 0 | 2 | 3 | 0 |
| 6 Reach | INT | Integrations and APIs | 13 | 13 | 0 | 4 | 2 | 0 |
| 7 Verticals | EGV | e-Government and service catalogue (optional pack) | 7 | 7 | 0 | 7 | 0 | 0 |
| 7 Verticals | FIN | Financial products | 5 | 5 | 0 | 1 | 3 | 0 |
| 7 Verticals | SVC | Services commerce (booking, delivery and completion of services; SVC-007 covers electronically delivered goods) | 12 | 12 | 0 | 8 | 0 | 0 |

## 3. Client requirement coverage

| Client | Requirements | Mapped to a feature | Demonstrated in the prototype | Project service |
|---|---|---|---|---|
| KTDA | 95 | 80 | 80 | 17 |
| Malawi Post | 411 | 374 | 374 | 38 |

"Demonstrated in the prototype" means at least one feature that delivers the requirement has a
passing AC-named test here. It is not a compliance statement: the compliance status of each
requirement is in `docs/compliance/Compliance-Traceability.md`.

## 4. Tests, by acceptance criterion

| AC ID | Feature | Suite | Result |
|---|---|---|---|
| AC-ADM-001-01-01 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-01-02 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-02-01 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-02-02 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-03-01 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-03-02 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-04-01 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-04-02 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-04-03 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-04-04 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-04-05 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-001-04-06 | PRD-ADM-001 | node (API and rules) | pass |
| AC-ADM-002-01-01 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-01-02 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-01-03 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-01-04 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-01-05 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-02-01 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-02-02 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-02-03 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-02-04 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-02-05 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-02-06 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-03-01 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-04-01 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-05-01 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-06-01 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-06-02 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-06-03 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-07-01 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-07-02 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-002-07-03 | PRD-ADM-002 | node (API and rules) | pass |
| AC-ADM-003-01-01 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-01-02 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-01-03 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-02-01 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-03-01 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-04-01 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-04-02 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-05-01 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-003-06-01 | PRD-ADM-003 | node (API and rules) | pass |
| AC-ADM-004-01-01 | PRD-ADM-004 | node (API and rules) | pass |
| AC-ADM-004-01-02 | PRD-ADM-004 | node (API and rules) | pass |
| AC-ADM-004-01-03 | PRD-ADM-004 | node (API and rules) | pass |
| AC-ADM-004-02-01 | PRD-ADM-004 | node (API and rules) | pass |
| AC-ADM-004-02-02 | PRD-ADM-004 | node (API and rules) | pass |
| AC-ADM-004-03-01 | PRD-ADM-004 | node (API and rules) | pass |
| AC-ADM-005-01-01 | PRD-ADM-005 | node (API and rules) | pass |
| AC-ADM-005-01-02 | PRD-ADM-005 | node (API and rules) | pass |
| AC-ADM-005-02-01 | PRD-ADM-005 | node (API and rules) | pass |
| AC-ADM-005-02-02 | PRD-ADM-005 | node (API and rules) | pass |
| AC-ADM-005-03-01 | PRD-ADM-005 | node (API and rules) | pass |
| AC-ADM-005-03-02 | PRD-ADM-005 | node (API and rules) | pass |
| AC-ADM-006-01-01 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-01-02 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-01-03 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-01-04 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-02-01 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-02-02 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-02-03 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-03-01 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-04-01 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-04-02 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-04-03 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-05-01 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-05-02 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-006-06-01 | PRD-ADM-006 | node (API and rules) | pass |
| AC-ADM-007-01-01 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-01-02 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-02-01 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-03-01 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-04-01 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-05-01 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-06-01 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-07-01 | PRD-ADM-007 | node (API and rules) | pass |
| AC-ADM-007-08-01 | PRD-ADM-007 | playwright (browser) | pass |
| AC-ADM-008-01-01 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-01-02 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-01-03 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-01-04 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-01-05 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-01-06 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-01-07 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-01-08 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-02-01 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-008-02-02 | PRD-ADM-008 | node (API and rules) | pass |
| AC-ADM-009-01-01 | PRD-ADM-009 | node (API and rules) | pass |
| AC-ADM-009-02-01 | PRD-ADM-009 | node (API and rules) | pass |
| AC-ADM-009-03-01 | PRD-ADM-009 | node (API and rules) | pass |
| AC-ADM-009-03-02 | PRD-ADM-009 | node (API and rules) | pass |
| AC-ADM-009-04-01 | PRD-ADM-009 | node (API and rules) | pass |
| AC-ADM-010-01-01 | PRD-ADM-010 | node (API and rules) | pass |
| AC-ADM-010-01-02 | PRD-ADM-010 | node (API and rules) | pass |
| AC-ADM-010-01-03 | PRD-ADM-010 | node (API and rules) | pass |
| AC-ADM-011-01-01 | PRD-ADM-011 | node (API and rules) | pass |
| AC-ADM-011-02-01 | PRD-ADM-011 | node (API and rules) | pass |
| AC-ADM-011-03-01 | PRD-ADM-011 | node (API and rules) | pass |
| AC-ADM-011-03-02 | PRD-ADM-011 | node (API and rules) | pass |
| AC-ADM-011-04-01 | PRD-ADM-011 | node (API and rules) | pass |
| AC-ADM-011-05-01 | PRD-ADM-011 | node (API and rules) | pass |
| AC-ADM-012-01-01 | PRD-ADM-012 | node (API and rules) | pass |
| AC-ADM-012-02-01 | PRD-ADM-012 | node (API and rules) | pass |
| AC-ADM-012-02-02 | PRD-ADM-012 | node (API and rules) | pass |
| AC-AI-001-01-01 | PRD-AI-001 | node (API and rules) | pass |
| AC-AI-001-01-02 | PRD-AI-001 | node (API and rules) | pass |
| AC-AI-001-01-03 | PRD-AI-001 | node (API and rules) | pass |
| AC-AI-001-02-01 | PRD-AI-001 | node (API and rules) | pass |
| AC-AI-001-02-02 | PRD-AI-001 | node (API and rules) | pass |
| AC-AI-001-03-01 | PRD-AI-001 | node (API and rules) | pass |
| AC-AI-001-03-02 | PRD-AI-001 | node (API and rules) | pass |
| AC-AI-002-01-01 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-002-01-02 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-002-02-01 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-002-02-02 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-002-03-01 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-002-03-02 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-002-04-01 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-002-05-01 | PRD-AI-002 | node (API and rules) | pass |
| AC-AI-003-01-01 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-01-02 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-01-03 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-01-04 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-02-01 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-02-02 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-03-01 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-03-02 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-04-01 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-04-02 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-003-05-01 | PRD-AI-003 | node (API and rules) | pass |
| AC-AI-004-01-01 | PRD-AI-004 | node (API and rules) | pass |
| AC-AI-004-02-01 | PRD-AI-004 | node (API and rules) | pass |
| AC-AI-005-01-01 | PRD-AI-005 | node (API and rules) | pass |
| AC-AI-005-01-02 | PRD-AI-005 | node (API and rules) | pass |
| AC-AI-005-02-01 | PRD-AI-005 | node (API and rules) | pass |
| AC-AI-006-01-01 | PRD-AI-006 | node (API and rules) | pass |
| AC-AI-006-01-02 | PRD-AI-006 | node (API and rules) | pass |
| AC-AI-007-01-01 | PRD-AI-007 | node (API and rules) | pass |
| AC-AI-007-01-02 | PRD-AI-007 | node (API and rules) | pass |
| AC-AI-007-01-03 | PRD-AI-007 | node (API and rules) | pass |
| AC-AI-007-01-04 | PRD-AI-007 | node (API and rules) | pass |
| AC-AI-008-01-01 | PRD-AI-008 | node (API and rules) | pass |
| AC-AI-008-02-01 | PRD-AI-008 | node (API and rules) | pass |
| AC-AI-009-01-01 | PRD-AI-009 | node (API and rules) | pass |
| AC-AI-010-01-01 | PRD-AI-010 | node (API and rules) | pass |
| AC-AI-010-01-02 | PRD-AI-010 | node (API and rules) | pass |
| AC-AI-010-02-01 | PRD-AI-010 | node (API and rules) | pass |
| AC-AI-010-02-02 | PRD-AI-010 | node (API and rules) | pass |
| AC-AI-010-03-01 | PRD-AI-010 | node (API and rules) | pass |
| AC-AI-010-04-01 | PRD-AI-010 | node (API and rules) | pass |
| AC-AI-010-04-02 | PRD-AI-010 | node (API and rules) | pass |
| AC-CAT-001-01-01 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-001-01-02 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-001-01-03 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-001-01-04 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-001-02-01 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-001-02-02 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-001-02-03 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-001-03-01 | PRD-CAT-001 | node (API and rules) | pass |
| AC-CAT-002-01-01 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-01-02 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-02-01 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-02-02 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-02-03 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-03-01 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-04-01 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-04-02 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-04-03 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-05-01 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-05-02 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-05-03 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-05-04 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-002-05-05 | PRD-CAT-002 | node (API and rules) | pass |
| AC-CAT-003-01-01 | PRD-CAT-003 | node (API and rules) | pass |
| AC-CAT-003-01-02 | PRD-CAT-003 | node (API and rules) | pass |
| AC-CAT-003-01-03 | PRD-CAT-003 | node (API and rules) | pass |
| AC-CAT-003-01-04 | PRD-CAT-003 | node (API and rules) | pass |
| AC-CAT-003-01-05 | PRD-CAT-003 | node (API and rules) | pass |
| AC-CAT-004-01-01 | PRD-CAT-004 | node (API and rules) | pass |
| AC-CAT-004-01-02 | PRD-CAT-004 | node (API and rules) | pass |
| AC-CAT-004-01-03 | PRD-CAT-004 | node (API and rules) | pass |
| AC-CAT-004-02-01 | PRD-CAT-004 | node (API and rules) | pass |
| AC-CAT-005-01-01 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-005-01-02 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-005-01-03 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-005-02-01 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-005-02-02 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-005-03-01 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-005-03-02 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-005-03-03 | PRD-CAT-005 | node (API and rules) | pass |
| AC-CAT-006-01-01 | PRD-CAT-006 | node (API and rules) | pass |
| AC-CAT-006-01-02 | PRD-CAT-006 | node (API and rules) | pass |
| AC-CAT-006-01-03 | PRD-CAT-006 | node (API and rules) | pass |
| AC-CAT-006-01-04 | PRD-CAT-006 | node (API and rules) | pass |
| AC-CAT-007-01-01 | PRD-CAT-007 | node (API and rules) | pass |
| AC-CAT-007-01-02 | PRD-CAT-007 | node (API and rules) | pass |
| AC-CAT-007-01-03 | PRD-CAT-007 | node (API and rules) | pass |
| AC-CAT-007-01-04 | PRD-CAT-007 | node (API and rules) | pass |
| AC-CAT-007-02-01 | PRD-CAT-007 | node (API and rules) | pass |
| AC-CAT-008-01-01 | PRD-CAT-008 | node (API and rules) | pass |
| AC-CAT-008-01-02 | PRD-CAT-008 | node (API and rules) | pass |
| AC-CAT-008-02-01 | PRD-CAT-008 | node (API and rules) | pass |
| AC-CAT-008-02-02 | PRD-CAT-008 | node (API and rules) | pass |
| AC-CAT-009-01-01 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-009-01-02 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-009-01-03 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-009-01-04 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-009-02-01 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-009-02-02 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-009-03-01 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-009-03-02 | PRD-CAT-009 | node (API and rules) | pass |
| AC-CAT-010-01-01 | PRD-CAT-010 | node (API and rules) | pass |
| AC-CAT-010-01-02 | PRD-CAT-010 | node (API and rules) | pass |
| AC-CAT-010-01-03 | PRD-CAT-010 | node (API and rules) | pass |
| AC-CAT-010-02-01 | PRD-CAT-010 | node (API and rules) | pass |
| AC-CAT-011-01-01 | PRD-CAT-011 | node (API and rules) | pass |
| AC-CAT-011-01-02 | PRD-CAT-011 | node (API and rules) | pass |
| AC-CAT-011-01-03 | PRD-CAT-011 | node (API and rules) | pass |
| AC-CAT-011-01-04 | PRD-CAT-011 | node (API and rules) | pass |
| AC-CAT-011-02-01 | PRD-CAT-011 | node (API and rules) | pass |
| AC-CAT-012-01-01 | PRD-CAT-012 | node (API and rules) | pass |
| AC-CAT-012-01-02 | PRD-CAT-012 | node (API and rules) | pass |
| AC-CAT-012-01-03 | PRD-CAT-012 | node (API and rules) | pass |
| AC-CAT-012-02-01 | PRD-CAT-012 | node (API and rules) | pass |
| AC-CAT-012-02-02 | PRD-CAT-012 | node (API and rules) | pass |
| AC-CAT-013-01-01 | PRD-CAT-013 | node (API and rules) | pass |
| AC-CAT-013-01-02 | PRD-CAT-013 | node (API and rules) | pass |
| AC-CAT-013-02-01 | PRD-CAT-013 | node (API and rules) | pass |
| AC-CAT-013-02-02 | PRD-CAT-013 | node (API and rules) | pass |
| AC-CAT-013-02-03 | PRD-CAT-013 | node (API and rules) | pass |
| AC-CAT-013-02-04 | PRD-CAT-013 | node (API and rules) | pass |
| AC-CAT-014-01-01 | PRD-CAT-014 | node (API and rules) | pass |
| AC-CAT-014-01-02 | PRD-CAT-014 | node (API and rules) | pass |
| AC-CAT-014-01-03 | PRD-CAT-014 | node (API and rules) | pass |
| AC-CAT-015-01-01 | PRD-CAT-015 | node (API and rules) | pass |
| AC-CAT-015-01-02 | PRD-CAT-015 | node (API and rules) | pass |
| AC-CAT-015-01-03 | PRD-CAT-015 | node (API and rules) | pass |
| AC-CAT-015-01-04 | PRD-CAT-015 | node (API and rules) | pass |
| AC-CAT-015-02-01 | PRD-CAT-015 | node (API and rules) | pass |
| AC-CAT-016-01-01 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-016-01-02 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-016-01-03 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-016-01-04 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-016-01-05 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-016-02-01 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-016-02-02 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-016-02-03 | PRD-CAT-016 | node (API and rules) | pass |
| AC-CAT-017-01-01 | PRD-CAT-017 | node (API and rules) | pass |
| AC-CAT-017-01-02 | PRD-CAT-017 | node (API and rules) | pass |
| AC-CAT-017-02-01 | PRD-CAT-017 | node (API and rules) | pass |
| AC-CAT-017-02-02 | PRD-CAT-017 | node (API and rules) | pass |
| AC-CAT-018-01-01 | PRD-CAT-018 | node (API and rules) | pass |
| AC-CAT-018-01-02 | PRD-CAT-018 | node (API and rules) | pass |
| AC-CAT-018-01-03 | PRD-CAT-018 | node (API and rules) | pass |
| AC-CAT-018-02-01 | PRD-CAT-018 | node (API and rules) | pass |
| AC-CAT-018-03-01 | PRD-CAT-018 | node (API and rules) | pass |
| AC-CAT-019-01-01 | PRD-CAT-019 | node (API and rules) | pass |
| AC-CAT-019-01-02 | PRD-CAT-019 | node (API and rules) | pass |
| AC-CAT-019-02-01 | PRD-CAT-019 | node (API and rules) | pass |
| AC-CAT-019-02-02 | PRD-CAT-019 | node (API and rules) | pass |
| AC-CAT-019-03-01 | PRD-CAT-019 | node (API and rules) | pass |
| AC-CAT-020-01-01 | PRD-CAT-020 | node (API and rules) | pass |
| AC-CAT-020-01-02 | PRD-CAT-020 | node (API and rules) | pass |
| AC-CAT-020-02-01 | PRD-CAT-020 | node (API and rules) | pass |
| AC-CAT-020-02-02 | PRD-CAT-020 | node (API and rules) | pass |
| AC-CAT-021-01-01 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-01-02 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-01-03 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-01-04 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-02-01 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-02-02 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-03-01 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-03-02 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-021-03-03 | PRD-CAT-021 | node (API and rules) | pass |
| AC-CAT-022-01-01 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-01-02 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-01-03 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-01-04 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-01-05 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-01-06 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-01-07 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-01-08 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-02-01 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-02-02 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-02-03 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-02-04 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-03-01 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-03-02 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-03-03 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-04-01 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-04-02 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-04-03 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-04-04 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-022-04-05 | PRD-CAT-022 | node (API and rules) | pass |
| AC-CAT-023-01-01 | PRD-CAT-023 | node (API and rules) | pass |
| AC-CAT-023-01-02 | PRD-CAT-023 | node (API and rules) | pass |
| AC-CAT-023-01-03 | PRD-CAT-023 | node (API and rules) | pass |
| AC-CAT-023-02-01 | PRD-CAT-023 | node (API and rules) | pass |
| AC-CAT-023-02-02 | PRD-CAT-023 | node (API and rules) | pass |
| AC-CAT-023-02-03 | PRD-CAT-023 | node (API and rules) | pass |
| AC-CAT-024-01-01 | PRD-CAT-024 | node (API and rules) | pass |
| AC-CAT-024-01-02 | PRD-CAT-024 | node (API and rules) | pass |
| AC-CAT-024-02-01 | PRD-CAT-024 | node (API and rules) | pass |
| AC-CAT-024-02-02 | PRD-CAT-024 | node (API and rules) | pass |
| AC-CAT-024-02-03 | PRD-CAT-024 | node (API and rules) | pass |
| AC-CAT-024-02-04 | PRD-CAT-024 | node (API and rules) | pass |
| AC-CAT-025-01-01 | PRD-CAT-025 | node (API and rules) | pass |
| AC-CAT-025-01-02 | PRD-CAT-025 | node (API and rules) | pass |
| AC-CAT-025-01-03 | PRD-CAT-025 | node (API and rules) | pass |
| AC-CAT-026-01-01 | PRD-CAT-026 | node (API and rules) | pass |
| AC-CAT-026-01-02 | PRD-CAT-026 | node (API and rules) | pass |
| AC-CAT-026-01-03 | PRD-CAT-026 | node (API and rules) | pass |
| AC-CAT-026-01-04 | PRD-CAT-026 | node (API and rules) | pass |
| AC-CAT-026-01-05 | PRD-CAT-026 | node (API and rules) | pass |
| AC-CAT-026-02-01 | PRD-CAT-026 | node (API and rules) | pass |
| AC-CAT-027-01-01 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-01-02 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-01-03 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-01-04 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-01-05 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-02-01 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-02-02 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-02-03 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-02-04 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-03-01 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-03-02 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-04-01 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-04-02 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-04-03 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-027-04-04 | PRD-CAT-027 | node (API and rules) | pass |
| AC-CAT-028-01-01 | PRD-CAT-028 | node (API and rules) | pass |
| AC-CAT-028-01-02 | PRD-CAT-028 | node (API and rules) | pass |
| AC-CAT-028-01-03 | PRD-CAT-028 | node (API and rules) | pass |
| AC-CAT-029-01-01 | PRD-CAT-029 | node (API and rules) | pass |
| AC-CAT-029-01-02 | PRD-CAT-029 | node (API and rules) | pass |
| AC-CAT-029-01-03 | PRD-CAT-029 | node (API and rules) | pass |
| AC-CAT-029-01-04 | PRD-CAT-029 | node (API and rules) | pass |
| AC-CAT-029-01-05 | PRD-CAT-029 | node (API and rules) | pass |
| AC-CAT-029-02-01 | PRD-CAT-029 | node (API and rules) | pass |
| AC-CAT-029-02-02 | PRD-CAT-029 | node (API and rules) | pass |
| AC-CAT-030-01-01 | PRD-CAT-030 | node (API and rules) | pass |
| AC-CAT-030-01-02 | PRD-CAT-030 | node (API and rules) | pass |
| AC-CAT-030-01-03 | PRD-CAT-030 | node (API and rules) | pass |
| AC-CAT-031-01-01 | PRD-CAT-031 | node (API and rules) | pass |
| AC-CAT-031-01-02 | PRD-CAT-031 | node (API and rules) | pass |
| AC-CAT-031-02-01 | PRD-CAT-031 | node (API and rules) | pass |
| AC-CAT-031-02-02 | PRD-CAT-031 | node (API and rules) | pass |
| AC-CAT-031-03-01 | PRD-CAT-031 | node (API and rules) | pass |
| AC-CAT-031-03-02 | PRD-CAT-031 | node (API and rules) | pass |
| AC-CAT-031-03-03 | PRD-CAT-031 | node (API and rules) | pass |
| AC-CAT-032-01-01 | PRD-CAT-032 | node (API and rules) | pass |
| AC-CAT-032-01-02 | PRD-CAT-032 | node (API and rules) | pass |
| AC-CAT-032-01-03 | PRD-CAT-032 | node (API and rules) | pass |
| AC-CAT-033-01-01 | PRD-CAT-033 | node (API and rules) | pass |
| AC-CAT-033-01-02 | PRD-CAT-033 | node (API and rules) | pass |
| AC-CAT-033-02-01 | PRD-CAT-033 | node (API and rules) | pass |
| AC-CAT-033-02-02 | PRD-CAT-033 | node (API and rules) | pass |
| AC-CAT-033-02-03 | PRD-CAT-033 | node (API and rules) | pass |
| AC-CAT-034-01-01 | PRD-CAT-034 | node (API and rules) | pass |
| AC-CAT-034-02-01 | PRD-CAT-034 | node (API and rules) | pass |
| AC-CAT-034-02-02 | PRD-CAT-034 | node (API and rules) | pass |
| AC-CAT-034-02-03 | PRD-CAT-034 | node (API and rules) | pass |
| AC-CAT-034-02-04 | PRD-CAT-034 | node (API and rules) | pass |
| AC-CAT-034-02-05 | PRD-CAT-034 | node (API and rules) | pass |
| AC-CAT-034-02-06 | PRD-CAT-034 | node (API and rules) | pass |
| AC-CAT-035-01-01 | PRD-CAT-035 | node (API and rules) | pass |
| AC-CAT-035-01-02 | PRD-CAT-035 | node (API and rules) | pass |
| AC-CAT-035-01-03 | PRD-CAT-035 | node (API and rules) | pass |
| AC-CAT-036-01-01 | PRD-CAT-036 | node (API and rules) | pass |
| AC-CAT-036-01-02 | PRD-CAT-036 | node (API and rules) | pass |
| AC-CAT-036-02-01 | PRD-CAT-036 | node (API and rules) | pass |
| AC-CAT-037-01-01 | PRD-CAT-037 | node (API and rules) | pass |
| AC-CAT-037-01-02 | PRD-CAT-037 | node (API and rules) | pass |
| AC-CAT-037-02-01 | PRD-CAT-037 | node (API and rules) | pass |
| AC-CAT-037-02-02 | PRD-CAT-037 | node (API and rules) | pass |
| AC-CAT-038-01-01 | PRD-CAT-038 | node (API and rules) | pass |
| AC-CAT-038-01-02 | PRD-CAT-038 | node (API and rules) | pass |
| AC-CAT-038-01-03 | PRD-CAT-038 | node (API and rules) | pass |
| AC-CAT-038-01-04 | PRD-CAT-038 | node (API and rules) | pass |
| AC-CAT-039-01-01 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-02 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-03 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-04 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-05 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-06 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-07 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-08 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-09 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-10 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-11 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-12 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-039-01-13 | PRD-CAT-039 | node (API and rules) | pass |
| AC-CAT-040-01-01 | PRD-CAT-040 | node (API and rules) | pass |
| AC-CAT-040-01-02 | PRD-CAT-040 | node (API and rules) | pass |
| AC-CAT-040-01-03 | PRD-CAT-040 | node (API and rules) | pass |
| AC-CAT-040-01-04 | PRD-CAT-040 | node (API and rules) | pass |
| AC-CAT-041-01-01 | PRD-CAT-041 | node (API and rules) | pass |
| AC-CAT-041-01-02 | PRD-CAT-041 | node (API and rules) | pass |
| AC-CAT-041-01-03 | PRD-CAT-041 | node (API and rules) | pass |
| AC-CAT-042-01-01 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-01-02 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-01-03 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-01-04 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-01-05 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-01-06 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-01 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-02 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-03 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-04 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-05 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-06 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-07 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-08 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-042-02-09 | PRD-CAT-042 | node (API and rules) | pass |
| AC-CAT-043-01-01 | PRD-CAT-043 | node (API and rules) | pass |
| AC-CAT-043-01-02 | PRD-CAT-043 | node (API and rules) | pass |
| AC-CAT-043-01-03 | PRD-CAT-043 | node (API and rules) | pass |
| AC-CAT-043-02-01 | PRD-CAT-043 | node (API and rules) | pass |
| AC-CAT-043-03-01 | PRD-CAT-043 | node (API and rules) | pass |
| AC-CHK-001-01-01 | PRD-CHK-001 | node (API and rules) | pass |
| AC-CHK-001-01-02 | PRD-CHK-001 | node (API and rules) | pass |
| AC-CHK-001-02-01 | PRD-CHK-001 | node (API and rules) | pass |
| AC-CHK-001-02-02 | PRD-CHK-001 | node (API and rules) | pass |
| AC-CHK-001-03-01 | PRD-CHK-001 | node (API and rules) | pass |
| AC-CHK-001-03-02 | PRD-CHK-001 | node (API and rules) | pass |
| AC-CHK-002-01-01 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-01-02 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-01-03 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-02-01 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-02-02 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-02-03 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-03-01 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-04-01 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-04-02 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-002-05-01 | PRD-CHK-002 | node (API and rules) | pass |
| AC-CHK-003-01-01 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-01-02 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-01-03 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-02-01 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-02-02 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-02-03 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-02-04 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-03-01 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-03-02 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-03-03 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-03-04 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-04-01 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-04-02 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-04-03 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-04-04 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-003-04-05 | PRD-CHK-003 | node (API and rules) | pass |
| AC-CHK-004-01-01 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-02 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-03 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-04 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-05 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-06 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-07 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-08 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-01-09 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-02-01 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-02-02 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-004-03-01 | PRD-CHK-004 | node (API and rules) | pass |
| AC-CHK-005-01-01 | PRD-CHK-005 | node (API and rules) | pass |
| AC-CHK-005-01-02 | PRD-CHK-005 | node (API and rules) | pass |
| AC-CHK-005-01-03 | PRD-CHK-005 | node (API and rules) | pass |
| AC-CHK-005-01-04 | PRD-CHK-005 | node (API and rules) | pass |
| AC-CHK-005-01-05 | PRD-CHK-005 | node (API and rules) | pass |
| AC-CHK-005-01-06 | PRD-CHK-005 | node (API and rules) | pass |
| AC-CHK-006-01-01 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-01-02 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-01-03 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-01-04 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-01-05 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-01-06 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-01-07 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-02-01 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-03-01 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-006-03-02 | PRD-CHK-006 | node (API and rules) | pass |
| AC-CHK-007-01-01 | PRD-CHK-007 | node (API and rules) | pass |
| AC-CHK-007-01-02 | PRD-CHK-007 | node (API and rules) | pass |
| AC-CHK-007-01-03 | PRD-CHK-007 | node (API and rules) | pass |
| AC-CHK-007-01-04 | PRD-CHK-007 | node (API and rules) | pass |
| AC-CHK-007-02-01 | PRD-CHK-007 | node (API and rules) | pass |
| AC-CHK-007-03-01 | PRD-CHK-007 | node (API and rules) | pass |
| AC-CHK-008-01-01 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-01-02 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-01-03 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-02-01 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-02-02 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-03-01 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-03-02 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-03-03 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-008-03-04 | PRD-CHK-008 | node (API and rules) | pass |
| AC-CHK-009-01-01 | PRD-CHK-009 | node (API and rules) | pass |
| AC-CHK-009-02-01 | PRD-CHK-009 | node (API and rules) | pass |
| AC-CHK-009-02-02 | PRD-CHK-009 | node (API and rules) | pass |
| AC-CHK-009-02-03 | PRD-CHK-009 | node (API and rules) | pass |
| AC-CHK-009-03-01 | PRD-CHK-009 | node (API and rules) | pass |
| AC-CHK-009-04-01 | PRD-CHK-009 | node (API and rules) | pass |
| AC-CHK-010-01-01 | PRD-CHK-010 | node (API and rules) | pass |
| AC-CHK-010-01-02 | PRD-CHK-010 | node (API and rules) | pass |
| AC-CHK-010-02-01 | PRD-CHK-010 | node (API and rules) | pass |
| AC-CHK-011-01-01 | PRD-CHK-011 | node (API and rules) | pass |
| AC-CHK-011-01-02 | PRD-CHK-011 | node (API and rules) | pass |
| AC-CHK-011-01-03 | PRD-CHK-011 | node (API and rules) | pass |
| AC-CHK-011-02-01 | PRD-CHK-011 | node (API and rules) | pass |
| AC-CHK-011-02-02 | PRD-CHK-011 | node (API and rules) | pass |
| AC-CHK-011-03-01 | PRD-CHK-011 | node (API and rules) | pass |
| AC-CHK-012-01-01 | PRD-CHK-012 | node (API and rules) | pass |
| AC-CHK-012-01-02 | PRD-CHK-012 | node (API and rules) | pass |
| AC-CHK-012-01-03 | PRD-CHK-012 | node (API and rules) | pass |
| AC-CHK-012-02-01 | PRD-CHK-012 | node (API and rules) | pass |
| AC-CHK-012-02-02 | PRD-CHK-012 | node (API and rules) | pass |
| AC-CHK-012-02-03 | PRD-CHK-012 | node (API and rules) | pass |
| AC-CHK-012-02-04 | PRD-CHK-012 | node (API and rules) | pass |
| AC-CHK-013-01-01 | PRD-CHK-013 | node (API and rules) | pass |
| AC-CHK-013-01-02 | PRD-CHK-013 | node (API and rules) | pass |
| AC-CHK-013-01-03 | PRD-CHK-013 | node (API and rules) | pass |
| AC-CHK-013-02-01 | PRD-CHK-013 | node (API and rules) | pass |
| AC-CHK-013-03-01 | PRD-CHK-013 | node (API and rules) | pass |
| AC-CHK-013-03-02 | PRD-CHK-013 | node (API and rules) | pass |
| AC-CHK-014-01-01 | PRD-CHK-014 | node (API and rules) | pass |
| AC-CHK-014-01-02 | PRD-CHK-014 | node (API and rules) | pass |
| AC-CHK-014-01-03 | PRD-CHK-014 | node (API and rules) | pass |
| AC-CHK-014-01-04 | PRD-CHK-014 | node (API and rules) | pass |
| AC-CHK-014-01-05 | PRD-CHK-014 | node (API and rules) | pass |
| AC-CHK-015-01-01 | PRD-CHK-015 | node (API and rules) | pass |
| AC-CHK-015-02-01 | PRD-CHK-015 | node (API and rules) | pass |
| AC-CHK-015-02-02 | PRD-CHK-015 | node (API and rules) | pass |
| AC-CHK-016-01-01 | PRD-CHK-016 | node (API and rules) | pass |
| AC-CHK-016-02-01 | PRD-CHK-016 | node (API and rules) | pass |
| AC-CHK-016-02-02 | PRD-CHK-016 | node (API and rules) | pass |
| AC-CHK-016-03-01 | PRD-CHK-016 | node (API and rules) | pass |
| AC-CHK-016-03-02 | PRD-CHK-016 | node (API and rules) | pass |
| AC-CHK-016-03-03 | PRD-CHK-016 | node (API and rules) | pass |
| AC-CHK-017-01-01 | PRD-CHK-017 | node (API and rules) | pass |
| AC-CHK-017-02-01 | PRD-CHK-017 | node (API and rules) | pass |
| AC-CHK-017-03-01 | PRD-CHK-017 | node (API and rules) | pass |
| AC-CHK-018-01-01 | PRD-CHK-018 | node (API and rules) | pass |
| AC-CHK-018-01-02 | PRD-CHK-018 | node (API and rules) | pass |
| AC-CHK-018-01-03 | PRD-CHK-018 | node (API and rules) | pass |
| AC-CHK-018-02-01 | PRD-CHK-018 | node (API and rules) | pass |
| AC-CHK-018-02-02 | PRD-CHK-018 | node (API and rules) | pass |
| AC-CHK-018-03-01 | PRD-CHK-018 | node (API and rules) | pass |
| AC-CHK-019-01-01 | PRD-CHK-019 | node (API and rules) | pass |
| AC-CHK-019-01-02 | PRD-CHK-019 | node (API and rules) | pass |
| AC-CHK-019-01-03 | PRD-CHK-019 | node (API and rules) | pass |
| AC-CHK-019-01-04 | PRD-CHK-019 | node (API and rules) | pass |
| AC-CHN-001-01-01 | PRD-CHN-001 | node (API and rules) | pass |
| AC-CHN-001-01-02 | PRD-CHN-001 | node (API and rules) | pass |
| AC-CHN-001-01-03 | PRD-CHN-001 | node (API and rules) | pass |
| AC-CHN-001-02-01 | PRD-CHN-001 | node (API and rules) | pass |
| AC-CHN-001-03-01 | PRD-CHN-001 | node (API and rules) | pass |
| AC-CHN-002-01-01 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-01-02 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-01-03 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-02-01 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-02-02 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-02-03 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-03-01 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-03-02 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-002-03-03 | PRD-CHN-002 | node (API and rules) | pass |
| AC-CHN-003-01-01 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-003-01-02 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-003-01-03 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-003-01-04 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-003-02-01 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-003-02-02 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-003-03-01 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-003-04-01 | PRD-CHN-003 | node (API and rules) | pass |
| AC-CHN-004-01-01 | PRD-CHN-004 | node (API and rules) | pass |
| AC-CHN-004-02-01 | PRD-CHN-004 | node (API and rules) | pass |
| AC-CHN-004-02-02 | PRD-CHN-004 | node (API and rules) | pass |
| AC-CHN-005-01-01 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-01-02 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-01-03 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-01-04 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-02-01 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-02-02 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-02-03 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-02-04 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-03-01 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-03-02 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-005-03-03 | PRD-CHN-005 | node (API and rules) | pass |
| AC-CHN-006-01-01 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-006-01-02 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-006-02-01 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-006-02-02 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-006-02-03 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-006-02-04 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-006-02-05 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-006-03-01 | PRD-CHN-006 | node (API and rules) | pass |
| AC-CHN-007-01-01 | PRD-CHN-007 | node (API and rules) | pass |
| AC-CHN-007-01-02 | PRD-CHN-007 | node (API and rules) | pass |
| AC-CHN-007-02-01 | PRD-CHN-007 | node (API and rules) | pass |
| AC-CHN-008-01-01 | PRD-CHN-008 | node (API and rules) | pass |
| AC-CHN-008-01-02 | PRD-CHN-008 | node (API and rules) | pass |
| AC-CHN-009-01-01 | PRD-CHN-009 | node (API and rules) | pass |
| AC-CHN-009-02-01 | PRD-CHN-009 | node (API and rules) | pass |
| AC-CHN-009-02-02 | PRD-CHN-009 | node (API and rules) | pass |
| AC-CHN-009-02-03 | PRD-CHN-009 | node (API and rules) | pass |
| AC-CHN-009-03-01 | PRD-CHN-009 | node (API and rules) | pass |
| AC-CHN-009-03-02 | PRD-CHN-009 | node (API and rules) | pass |
| AC-CHN-010-01-01 | PRD-CHN-010 | node (API and rules) | pass |
| AC-CHN-010-02-01 | PRD-CHN-010 | node (API and rules) | pass |
| AC-CHN-010-02-02 | PRD-CHN-010 | node (API and rules) | pass |
| AC-CHN-010-03-01 | PRD-CHN-010 | node (API and rules) | pass |
| AC-CHN-010-03-02 | PRD-CHN-010 | node (API and rules) | pass |
| AC-CHN-011-02-01 | PRD-CHN-011 | node (API and rules) | pass |
| AC-CHN-011-02-02 | PRD-CHN-011 | node (API and rules) | pass |
| AC-CHN-012-01-01 | PRD-CHN-012 | node (API and rules) | pass |
| AC-CHN-012-02-01 | PRD-CHN-012 | node (API and rules) | pass |
| AC-CHN-012-02-02 | PRD-CHN-012 | node (API and rules) | pass |
| AC-CHN-012-02-03 | PRD-CHN-012 | node (API and rules) | pass |
| AC-CHN-012-03-01 | PRD-CHN-012 | node (API and rules) | pass |
| AC-CHN-012-03-02 | PRD-CHN-012 | node (API and rules) | pass |
| AC-CHN-013-01-01 | PRD-CHN-013 | node (API and rules) | pass |
| AC-CHN-013-01-02 | PRD-CHN-013 | node (API and rules) | pass |
| AC-CHN-013-01-03 | PRD-CHN-013 | node (API and rules) | pass |
| AC-CHN-013-02-01 | PRD-CHN-013 | node (API and rules) | pass |
| AC-CRM-001-01-01 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-01-02 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-02-01 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-02-02 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-02-03 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-02-04 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-03-01 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-03-02 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-03-03 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-04-01 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-04-02 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-04-03 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-05-01 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-06-01 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-06-02 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-001-06-03 | PRD-CRM-001 | node (API and rules) | pass |
| AC-CRM-002-01-01 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-01-02 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-01-03 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-02-01 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-03-01 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-03-02 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-04-01 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-05-01 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-05-02 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-06-01 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-07-01 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-002-07-02 | PRD-CRM-002 | node (API and rules) | pass |
| AC-CRM-003-01-01 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-003-01-02 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-003-01-03 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-003-02-01 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-003-02-02 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-003-02-03 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-003-03-01 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-003-04-01 | PRD-CRM-003 | node (API and rules) | pass |
| AC-CRM-004-01-01 | PRD-CRM-004 | node (API and rules) | pass |
| AC-CRM-004-01-02 | PRD-CRM-004 | node (API and rules) | pass |
| AC-CRM-004-01-03 | PRD-CRM-004 | node (API and rules) | pass |
| AC-CRM-004-02-01 | PRD-CRM-004 | node (API and rules) | pass |
| AC-CRM-004-02-02 | PRD-CRM-004 | node (API and rules) | pass |
| AC-CRM-004-02-03 | PRD-CRM-004 | node (API and rules) | pass |
| AC-CRM-004-03-01 | PRD-CRM-004 | node (API and rules) | pass |
| AC-CRM-005-01-01 | PRD-CRM-005 | node (API and rules) | pass |
| AC-CRM-005-01-02 | PRD-CRM-005 | node (API and rules) | pass |
| AC-CRM-005-01-03 | PRD-CRM-005 | node (API and rules) | pass |
| AC-CRM-005-02-01 | PRD-CRM-005 | node (API and rules) | pass |
| AC-CRM-005-03-01 | PRD-CRM-005 | node (API and rules) | pass |
| AC-CRM-005-03-02 | PRD-CRM-005 | node (API and rules) | pass |
| AC-CRM-006-01-01 | PRD-CRM-006 | node (API and rules) | pass |
| AC-CRM-006-01-02 | PRD-CRM-006 | node (API and rules) | pass |
| AC-CRM-006-02-01 | PRD-CRM-006 | node (API and rules) | pass |
| AC-CRM-006-02-02 | PRD-CRM-006 | node (API and rules) | pass |
| AC-CRM-006-03-01 | PRD-CRM-006 | node (API and rules) | pass |
| AC-CRM-006-03-02 | PRD-CRM-006 | node (API and rules) | pass |
| AC-CRM-007-01-01 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-02-01 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-02-02 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-03-01 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-03-02 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-03-03 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-03-04 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-03-05 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-007-04-01 | PRD-CRM-007 | node (API and rules) | pass |
| AC-CRM-008-01-01 | PRD-CRM-008 | node (API and rules) | pass |
| AC-CRM-008-01-02 | PRD-CRM-008 | node (API and rules) | pass |
| AC-CRM-008-01-03 | PRD-CRM-008 | node (API and rules) | pass |
| AC-CRM-008-02-01 | PRD-CRM-008 | node (API and rules) | pass |
| AC-CRM-008-02-02 | PRD-CRM-008 | node (API and rules) | pass |
| AC-CRM-008-03-01 | PRD-CRM-008 | node (API and rules) | pass |
| AC-CRM-008-03-02 | PRD-CRM-008 | node (API and rules) | pass |
| AC-CRM-009-01-01 | PRD-CRM-009 | node (API and rules) | pass |
| AC-CRM-009-01-02 | PRD-CRM-009 | node (API and rules) | pass |
| AC-CRM-009-01-03 | PRD-CRM-009 | node (API and rules) | pass |
| AC-CRM-009-02-01 | PRD-CRM-009 | node (API and rules) | pass |
| AC-CRM-009-02-02 | PRD-CRM-009 | node (API and rules) | pass |
| AC-CRM-009-03-01 | PRD-CRM-009 | node (API and rules) | pass |
| AC-CRM-009-04-01 | PRD-CRM-009 | node (API and rules) | pass |
| AC-CRM-010-01-01 | PRD-CRM-010 | node (API and rules) | pass |
| AC-CRM-010-01-02 | PRD-CRM-010 | node (API and rules) | pass |
| AC-CRM-010-02-01 | PRD-CRM-010 | node (API and rules) | pass |
| AC-CRM-010-03-01 | PRD-CRM-010 | node (API and rules) | pass |
| AC-CRM-010-03-02 | PRD-CRM-010 | node (API and rules) | pass |
| AC-CRM-011-01-01 | PRD-CRM-011 | node (API and rules) | pass |
| AC-CRM-011-01-02 | PRD-CRM-011 | node (API and rules) | pass |
| AC-CRM-011-01-03 | PRD-CRM-011 | node (API and rules) | pass |
| AC-CRM-011-01-04 | PRD-CRM-011 | node (API and rules) | pass |
| AC-CRM-011-02-01 | PRD-CRM-011 | node (API and rules) | pass |
| AC-CRM-011-03-01 | PRD-CRM-011 | node (API and rules) | pass |
| AC-CRM-012-01-01 | PRD-CRM-012 | node (API and rules) | pass |
| AC-CRM-012-01-02 | PRD-CRM-012 | node (API and rules) | pass |
| AC-CRM-012-01-03 | PRD-CRM-012 | node (API and rules) | pass |
| AC-CRM-013-01-01 | PRD-CRM-013 | node (API and rules) | pass |
| AC-CRM-013-02-01 | PRD-CRM-013 | node (API and rules) | pass |
| AC-CRM-013-02-02 | PRD-CRM-013 | node (API and rules) | pass |
| AC-CRM-014-01-01 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-01-02 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-01-03 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-01-04 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-01-05 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-02-01 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-02-02 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-02-03 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-03-01 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-03-02 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-04-01 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-014-04-02 | PRD-CRM-014 | node (API and rules) | pass |
| AC-CRM-015-01-01 | PRD-CRM-015 | node (API and rules) | pass |
| AC-CRM-015-02-01 | PRD-CRM-015 | node (API and rules) | pass |
| AC-CRM-015-03-01 | PRD-CRM-015 | node (API and rules) | pass |
| AC-CRM-015-03-02 | PRD-CRM-015 | node (API and rules) | pass |
| AC-CRM-015-03-03 | PRD-CRM-015 | node (API and rules) | pass |
| AC-DOC-001-01-01 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-01-02 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-01-03 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-01-04 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-02-01 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-03-01 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-04-01 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-04-02 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-04-03 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-04-04 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-05-01 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-05-02 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-05-03 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-05-04 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-001-05-05 | PRD-DOC-001 | node (API and rules) | pass |
| AC-DOC-002-01-01 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-01-02 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-02-01 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-02-02 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-03-01 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-04-01 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-04-02 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-05-01 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-002-05-02 | PRD-DOC-002 | node (API and rules) | pass |
| AC-DOC-003-01-01 | PRD-DOC-003 | node (API and rules) | pass |
| AC-DOC-003-01-02 | PRD-DOC-003 | node (API and rules) | pass |
| AC-DOC-003-01-03 | PRD-DOC-003 | node (API and rules) | pass |
| AC-DOC-003-02-01 | PRD-DOC-003 | node (API and rules) | pass |
| AC-DOC-003-02-02 | PRD-DOC-003 | node (API and rules) | pass |
| AC-DOC-003-03-01 | PRD-DOC-003 | node (API and rules) | pass |
| AC-DOC-004-01-01 | PRD-DOC-004 | node (API and rules) | pass |
| AC-DOC-004-01-02 | PRD-DOC-004 | node (API and rules) | pass |
| AC-DOC-004-02-01 | PRD-DOC-004 | node (API and rules) | pass |
| AC-DOC-004-02-02 | PRD-DOC-004 | node (API and rules) | pass |
| AC-DOC-005-01-01 | PRD-DOC-005 | node (API and rules) | pass |
| AC-DOC-005-01-02 | PRD-DOC-005 | node (API and rules) | pass |
| AC-DOC-005-02-01 | PRD-DOC-005 | node (API and rules) | pass |
| AC-DOC-005-02-02 | PRD-DOC-005 | node (API and rules) | pass |
| AC-DOC-005-03-01 | PRD-DOC-005 | node (API and rules) | pass |
| AC-DOC-005-03-02 | PRD-DOC-005 | node (API and rules) | pass |
| AC-DOC-006-01-01 | PRD-DOC-006 | node (API and rules) | pass |
| AC-DOC-006-01-02 | PRD-DOC-006 | node (API and rules) | pass |
| AC-DOC-006-01-03 | PRD-DOC-006 | node (API and rules) | pass |
| AC-DOC-006-01-04 | PRD-DOC-006 | node (API and rules) | pass |
| AC-DOC-006-01-05 | PRD-DOC-006 | node (API and rules) | pass |
| AC-EGV-001-01-01 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-01-02 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-02-01 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-02-02 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-02-03 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-02-04 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-02-05 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-03-01 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-001-03-02 | PRD-EGV-001 | node (API and rules) | pass |
| AC-EGV-002-01-01 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-01-02 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-01-03 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-01-04 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-01-05 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-02-01 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-02-02 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-02-03 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-03-01 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-03-02 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-03-03 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-03-04 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-03-05 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-03-06 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-04-01 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-04-02 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-04-03 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-002-05-01 | PRD-EGV-002 | node (API and rules) | pass |
| AC-EGV-003-01-01 | PRD-EGV-003 | node (API and rules) | pass |
| AC-EGV-003-01-02 | PRD-EGV-003 | node (API and rules) | pass |
| AC-EGV-003-02-01 | PRD-EGV-003 | node (API and rules) | pass |
| AC-EGV-003-02-02 | PRD-EGV-003 | node (API and rules) | pass |
| AC-EGV-003-02-03 | PRD-EGV-003 | node (API and rules) | pass |
| AC-EGV-003-03-01 | PRD-EGV-003 | node (API and rules) | pass |
| AC-EGV-004-01-01 | PRD-EGV-004 | node (API and rules) | pass |
| AC-EGV-004-02-01 | PRD-EGV-004 | node (API and rules) | pass |
| AC-EGV-004-02-02 | PRD-EGV-004 | node (API and rules) | pass |
| AC-EGV-004-03-01 | PRD-EGV-004 | node (API and rules) | pass |
| AC-EGV-004-03-02 | PRD-EGV-004 | node (API and rules) | pass |
| AC-EGV-004-03-03 | PRD-EGV-004 | node (API and rules) | pass |
| AC-EGV-005-01-01 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-005-01-02 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-005-01-03 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-005-02-01 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-005-03-01 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-005-03-02 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-005-04-01 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-005-04-02 | PRD-EGV-005 | node (API and rules) | pass |
| AC-EGV-006-01-01 | PRD-EGV-006 | node (API and rules) | pass |
| AC-EGV-006-02-01 | PRD-EGV-006 | node (API and rules) | pass |
| AC-EGV-006-02-02 | PRD-EGV-006 | node (API and rules) | pass |
| AC-EGV-006-02-03 | PRD-EGV-006 | node (API and rules) | pass |
| AC-EGV-006-02-04 | PRD-EGV-006 | node (API and rules) | pass |
| AC-EGV-006-03-01 | PRD-EGV-006 | node (API and rules) | pass |
| AC-EGV-007-01-01 | PRD-EGV-007 | node (API and rules) | pass |
| AC-EGV-007-01-02 | PRD-EGV-007 | node (API and rules) | pass |
| AC-EGV-007-02-01 | PRD-EGV-007 | node (API and rules) | pass |
| AC-EGV-007-03-01 | PRD-EGV-007 | node (API and rules) | pass |
| AC-FIN-001-01-01 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-01-02 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-02-01 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-03-01 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-03-02 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-03-03 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-03-04 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-03-05 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-04-01 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-05-01 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-05-02 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-05-03 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-06-01 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-001-06-02 | PRD-FIN-001 | node (API and rules) | pass |
| AC-FIN-002-01-01 | PRD-FIN-002 | node (API and rules) | pass |
| AC-FIN-002-01-02 | PRD-FIN-002 | node (API and rules) | pass |
| AC-FIN-002-02-01 | PRD-FIN-002 | node (API and rules) | pass |
| AC-FIN-002-02-02 | PRD-FIN-002 | node (API and rules) | pass |
| AC-FIN-002-02-03 | PRD-FIN-002 | node (API and rules) | pass |
| AC-FIN-002-02-04 | PRD-FIN-002 | node (API and rules) | pass |
| AC-FIN-002-03-01 | PRD-FIN-002 | node (API and rules) | pass |
| AC-FIN-003-01-01 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-01-02 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-02-01 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-03-01 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-03-02 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-03-03 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-04-01 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-04-02 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-003-04-03 | PRD-FIN-003 | node (API and rules) | pass |
| AC-FIN-004-01-01 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-004-02-01 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-004-02-02 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-004-02-03 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-004-03-01 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-004-03-02 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-004-04-01 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-004-04-02 | PRD-FIN-004 | node (API and rules) | pass |
| AC-FIN-005-01-01 | PRD-FIN-005 | node (API and rules) | pass |
| AC-FIN-005-01-02 | PRD-FIN-005 | node (API and rules) | pass |
| AC-FIN-005-02-01 | PRD-FIN-005 | node (API and rules) | pass |
| AC-FIN-005-02-02 | PRD-FIN-005 | node (API and rules) | pass |
| AC-FIN-005-03-01 | PRD-FIN-005 | node (API and rules) | pass |
| AC-FIN-005-03-02 | PRD-FIN-005 | node (API and rules) | pass |
| AC-FIN-005-03-03 | PRD-FIN-005 | node (API and rules) | pass |
| AC-FIN-005-04-01 | PRD-FIN-005 | node (API and rules) | pass |
| AC-IAM-001-01-01 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-01-02 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-01-03 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-01-04 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-02-01 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-02-02 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-03-01 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-04-01 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-04-02 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-04-03 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-001-05-01 | PRD-IAM-001 | node (API and rules) | pass |
| AC-IAM-002-01-01 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-02 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-03 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-04 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-05 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-06 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-07 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-08 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-09 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-01-10 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-02-01 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-02-02 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-02-03 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-02-04 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-02-05 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-02-06 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-02-07 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-03-01 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-03-02 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-002-04-01 | PRD-IAM-002 | node (API and rules) | pass |
| AC-IAM-003-01-01 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-01-02 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-01-03 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-02-01 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-02-02 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-03-01 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-03-02 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-04-01 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-04-02 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-003-04-03 | PRD-IAM-003 | node (API and rules) | pass |
| AC-IAM-004-01-01 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-01-02 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-01-03 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-01-04 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-02-01 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-02-02 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-02-03 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-02-04 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-03-01 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-004-03-02 | PRD-IAM-004 | node (API and rules) | pass |
| AC-IAM-005-01-01 | PRD-IAM-005 | node (API and rules) | pass |
| AC-IAM-005-01-02 | PRD-IAM-005 | node (API and rules) | pass |
| AC-IAM-005-01-03 | PRD-IAM-005 | node (API and rules) | pass |
| AC-IAM-005-02-01 | PRD-IAM-005 | node (API and rules) | pass |
| AC-IAM-005-02-02 | PRD-IAM-005 | node (API and rules) | pass |
| AC-IAM-005-03-01 | PRD-IAM-005 | node (API and rules) | pass |
| AC-IAM-006-01-01 | PRD-IAM-006 | node (API and rules) | pass |
| AC-IAM-006-01-02 | PRD-IAM-006 | node (API and rules) | pass |
| AC-IAM-006-01-03 | PRD-IAM-006 | node (API and rules) | pass |
| AC-IAM-006-02-01 | PRD-IAM-006 | node (API and rules) | pass |
| AC-IAM-006-03-01 | PRD-IAM-006 | node (API and rules) | pass |
| AC-IAM-006-03-02 | PRD-IAM-006 | node (API and rules) | pass |
| AC-IAM-006-04-01 | PRD-IAM-006 | node (API and rules) | pass |
| AC-IAM-007-01-01 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-01-02 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-02-01 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-02-02 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-03-01 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-04-01 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-04-02 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-04-03 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-04-04 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-04-05 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-04-06 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-05-01 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-007-05-02 | PRD-IAM-007 | node (API and rules) | pass |
| AC-IAM-008-01-01 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-008-01-02 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-008-01-03 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-008-01-04 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-008-01-05 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-008-01-06 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-008-01-07 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-008-02-01 | PRD-IAM-008 | node (API and rules) | pass |
| AC-IAM-009-01-01 | PRD-IAM-009 | node (API and rules) | pass |
| AC-IAM-009-01-02 | PRD-IAM-009 | node (API and rules) | pass |
| AC-IAM-009-01-03 | PRD-IAM-009 | node (API and rules) | pass |
| AC-IAM-009-01-04 | PRD-IAM-009 | node (API and rules) | pass |
| AC-IAM-009-01-05 | PRD-IAM-009 | node (API and rules) | pass |
| AC-IAM-009-02-01 | PRD-IAM-009 | node (API and rules) | pass |
| AC-IAM-009-02-02 | PRD-IAM-009 | node (API and rules) | pass |
| AC-IAM-010-01-01 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-02-01 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-02-02 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-03-01 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-03-02 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-03-03 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-04-01 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-04-02 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-04-03 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-05-01 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-010-05-02 | PRD-IAM-010 | node (API and rules) | pass |
| AC-IAM-011-01-01 | PRD-IAM-011 | node (API and rules) | pass |
| AC-IAM-011-01-02 | PRD-IAM-011 | node (API and rules) | pass |
| AC-IAM-011-01-03 | PRD-IAM-011 | node (API and rules) | pass |
| AC-IAM-011-02-01 | PRD-IAM-011 | node (API and rules) | pass |
| AC-IAM-011-02-02 | PRD-IAM-011 | node (API and rules) | pass |
| AC-IAM-011-03-01 | PRD-IAM-011 | node (API and rules) | pass |
| AC-IAM-011-03-02 | PRD-IAM-011 | node (API and rules) | pass |
| AC-IAM-012-01-01 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-012-01-02 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-012-01-03 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-012-02-01 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-012-02-02 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-012-02-03 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-012-03-01 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-012-03-02 | PRD-IAM-012 | node (API and rules) | pass |
| AC-IAM-013-01-01 | PRD-IAM-013 | node (API and rules) | pass |
| AC-IAM-013-01-02 | PRD-IAM-013 | node (API and rules) | pass |
| AC-IAM-013-01-03 | PRD-IAM-013 | node (API and rules) | pass |
| AC-IAM-013-01-04 | PRD-IAM-013 | node (API and rules) | pass |
| AC-IAM-014-01-01 | PRD-IAM-014 | node (API and rules) | pass |
| AC-IAM-014-01-02 | PRD-IAM-014 | node (API and rules) | pass |
| AC-IAM-014-02-01 | PRD-IAM-014 | node (API and rules) | pass |
| AC-IAM-014-02-02 | PRD-IAM-014 | node (API and rules) | pass |
| AC-IAM-014-02-03 | PRD-IAM-014 | node (API and rules) | pass |
| AC-IAM-015-01-01 | PRD-IAM-015 | node (API and rules) | pass |
| AC-IAM-015-01-02 | PRD-IAM-015 | node (API and rules) | pass |
| AC-IAM-015-02-01 | PRD-IAM-015 | node (API and rules) | pass |
| AC-IAM-015-02-02 | PRD-IAM-015 | node (API and rules) | pass |
| AC-IAM-016-01-01 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-01-02 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-01-03 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-02-01 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-02-02 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-02-03 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-02-04 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-03-01 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-016-03-02 | PRD-IAM-016 | node (API and rules) | pass |
| AC-IAM-017-01-01 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-01-02 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-01-03 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-02-01 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-03-01 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-03-02 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-03-03 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-04-01 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-04-02 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-04-03 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-05-01 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-05-02 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-017-06-01 | PRD-IAM-017 | node (API and rules) | pass |
| AC-IAM-018-01-01 | PRD-IAM-018 | node (API and rules) | pass |
| AC-IAM-018-01-02 | PRD-IAM-018 | node (API and rules) | pass |
| AC-IAM-018-02-01 | PRD-IAM-018 | node (API and rules) | pass |
| AC-IAM-018-03-01 | PRD-IAM-018 | node (API and rules) | pass |
| AC-IAM-019-01-01 | PRD-IAM-019 | node (API and rules) | pass |
| AC-IAM-019-01-02 | PRD-IAM-019 | node (API and rules) | pass |
| AC-IAM-019-01-03 | PRD-IAM-019 | node (API and rules) | pass |
| AC-IAM-019-01-04 | PRD-IAM-019 | node (API and rules) | pass |
| AC-IAM-020-01-01 | PRD-IAM-020 | node (API and rules) | pass |
| AC-IAM-020-01-02 | PRD-IAM-020 | node (API and rules) | pass |
| AC-IAM-020-01-03 | PRD-IAM-020 | node (API and rules) | pass |
| AC-IAM-020-01-04 | PRD-IAM-020 | node (API and rules) | pass |
| AC-IAM-020-01-05 | PRD-IAM-020 | node (API and rules) | pass |
| AC-IAM-020-02-01 | PRD-IAM-020 | node (API and rules) | pass |
| AC-IAM-021-01-01 | PRD-IAM-021 | node (API and rules) | pass |
| AC-IAM-021-02-01 | PRD-IAM-021 | node (API and rules) | pass |
| AC-IAM-021-03-01 | PRD-IAM-021 | node (API and rules) | pass |
| AC-IAM-021-03-02 | PRD-IAM-021 | node (API and rules) | pass |
| AC-IAM-021-03-03 | PRD-IAM-021 | node (API and rules) | pass |
| AC-IAM-021-04-01 | PRD-IAM-021 | node (API and rules) | pass |
| AC-IAM-022-01-01 | PRD-IAM-022 | node (API and rules) | pass |
| AC-IAM-022-01-02 | PRD-IAM-022 | node (API and rules) | pass |
| AC-IAM-022-01-03 | PRD-IAM-022 | node (API and rules) | pass |
| AC-IAM-022-02-01 | PRD-IAM-022 | node (API and rules) | pass |
| AC-IAM-022-02-02 | PRD-IAM-022 | node (API and rules) | pass |
| AC-IAM-022-02-03 | PRD-IAM-022 | node (API and rules) | pass |
| AC-IAM-022-02-04 | PRD-IAM-022 | node (API and rules) | pass |
| AC-IAM-023-01-01 | PRD-IAM-023 | node (API and rules) | pass |
| AC-IAM-023-01-02 | PRD-IAM-023 | node (API and rules) | pass |
| AC-IAM-023-02-01 | PRD-IAM-023 | node (API and rules) | pass |
| AC-IAM-023-02-02 | PRD-IAM-023 | node (API and rules) | pass |
| AC-IAM-023-02-03 | PRD-IAM-023 | node (API and rules) | pass |
| AC-IAM-024-01-01 | PRD-IAM-024 | node (API and rules) | pass |
| AC-IAM-024-01-02 | PRD-IAM-024 | node (API and rules) | pass |
| AC-IAM-024-02-01 | PRD-IAM-024 | node (API and rules) | pass |
| AC-IAM-024-02-02 | PRD-IAM-024 | node (API and rules) | pass |
| AC-IAM-025-01-01 | PRD-IAM-025 | node (API and rules) | pass |
| AC-IAM-025-02-01 | PRD-IAM-025 | node (API and rules) | pass |
| AC-IAM-025-03-01 | PRD-IAM-025 | node (API and rules) | pass |
| AC-IAM-026-01-01 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-02-01 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-02-02 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-03-01 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-03-02 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-03-03 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-03-04 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-04-01 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-04-02 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-026-04-03 | PRD-IAM-026 | node (API and rules) | pass |
| AC-IAM-027-01-01 | PRD-IAM-027 | node (API and rules) | pass |
| AC-IAM-027-01-02 | PRD-IAM-027 | node (API and rules) | pass |
| AC-IAM-027-01-03 | PRD-IAM-027 | node (API and rules) | pass |
| AC-INT-001-01-01 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-01-02 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-01-03 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-01-04 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-01-05 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-01-06 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-01-07 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-01-08 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-02-01 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-02-02 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-02-03 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-03-01 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-03-02 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-04-01 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-04-02 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-04-03 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-04-04 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-05-01 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-06-01 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-001-07-01 | PRD-INT-001 | node (API and rules) | pass |
| AC-INT-002-01-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-01-02 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-01-03 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-02-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-02-02 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-03-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-03-02 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-03-03 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-04-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-05-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-06-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-06-02 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-07-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-002-08-01 | PRD-INT-002 | node (API and rules) | pass |
| AC-INT-003-01-01 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-01-02 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-01-03 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-01-04 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-02-01 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-02-02 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-02-03 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-03-01 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-03-02 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-03-03 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-04-01 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-04-02 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-04-03 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-003-04-04 | PRD-INT-003 | node (API and rules) | pass |
| AC-INT-004-01-01 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-01-02 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-01-03 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-01-04 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-02-01 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-02-02 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-02-03 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-02-04 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-004-02-05 | PRD-INT-004 | node (API and rules) | pass |
| AC-INT-005-01-01 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-01-02 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-01-03 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-01-04 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-02-01 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-02-02 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-02-03 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-02-04 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-03-01 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-04-01 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-05-01 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-005-05-02 | PRD-INT-005 | node (API and rules) | pass |
| AC-INT-006-01-01 | PRD-INT-006 | node (API and rules) | pass |
| AC-INT-006-01-02 | PRD-INT-006 | node (API and rules) | pass |
| AC-INT-006-02-01 | PRD-INT-006 | node (API and rules) | pass |
| AC-INT-006-02-02 | PRD-INT-006 | node (API and rules) | pass |
| AC-INT-007-01-01 | PRD-INT-007 | node (API and rules) | pass |
| AC-INT-007-01-02 | PRD-INT-007 | node (API and rules) | pass |
| AC-INT-007-02-01 | PRD-INT-007 | node (API and rules) | pass |
| AC-INT-007-03-01 | PRD-INT-007 | node (API and rules) | pass |
| AC-INT-007-03-02 | PRD-INT-007 | node (API and rules) | pass |
| AC-INT-007-04-01 | PRD-INT-007 | node (API and rules) | pass |
| AC-INT-008-01-01 | PRD-INT-008 | node (API and rules) | pass |
| AC-INT-008-01-02 | PRD-INT-008 | node (API and rules) | pass |
| AC-INT-008-01-03 | PRD-INT-008 | node (API and rules) | pass |
| AC-INT-008-01-04 | PRD-INT-008 | node (API and rules) | pass |
| AC-INT-009-01-01 | PRD-INT-009 | node (API and rules) | pass |
| AC-INT-009-01-02 | PRD-INT-009 | node (API and rules) | pass |
| AC-INT-009-01-03 | PRD-INT-009 | node (API and rules) | pass |
| AC-INT-009-01-04 | PRD-INT-009 | node (API and rules) | pass |
| AC-INT-009-02-01 | PRD-INT-009 | node (API and rules) | pass |
| AC-INT-010-01-01 | PRD-INT-010 | node (API and rules) | pass |
| AC-INT-010-01-02 | PRD-INT-010 | node (API and rules) | pass |
| AC-INT-010-01-03 | PRD-INT-010 | node (API and rules) | pass |
| AC-INT-010-01-04 | PRD-INT-010 | node (API and rules) | pass |
| AC-INT-010-01-05 | PRD-INT-010 | node (API and rules) | pass |
| AC-INT-010-01-06 | PRD-INT-010 | node (API and rules) | pass |
| AC-INT-011-01-01 | PRD-INT-011 | node (API and rules) | pass |
| AC-INT-011-01-02 | PRD-INT-011 | node (API and rules) | pass |
| AC-INT-011-01-03 | PRD-INT-011 | node (API and rules) | pass |
| AC-INT-011-02-01 | PRD-INT-011 | node (API and rules) | pass |
| AC-INT-011-02-02 | PRD-INT-011 | node (API and rules) | pass |
| AC-INT-011-03-01 | PRD-INT-011 | node (API and rules) | pass |
| AC-INT-012-01-01 | PRD-INT-012 | node (API and rules) | pass |
| AC-INT-012-01-02 | PRD-INT-012 | node (API and rules) | pass |
| AC-INT-012-01-03 | PRD-INT-012 | node (API and rules) | pass |
| AC-INT-012-01-04 | PRD-INT-012 | node (API and rules) | pass |
| AC-INT-012-01-05 | PRD-INT-012 | node (API and rules) | pass |
| AC-INT-012-01-06 | PRD-INT-012 | node (API and rules) | pass |
| AC-INT-012-01-07 | PRD-INT-012 | node (API and rules) | pass |
| AC-INT-013-01-01 | PRD-INT-013 | node (API and rules) | pass |
| AC-INT-013-01-02 | PRD-INT-013 | node (API and rules) | pass |
| AC-INV-001-01-01 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-01-02 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-01-03 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-01-04 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-02-01 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-02-02 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-02-03 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-02-04 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-03-01 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-001-04-01 | PRD-INV-001 | node (API and rules) | pass |
| AC-INV-002-01-01 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-002-01-02 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-002-01-03 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-002-01-04 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-002-02-01 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-002-02-02 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-002-02-03 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-002-02-04 | PRD-INV-002 | node (API and rules) | pass |
| AC-INV-003-01-01 | PRD-INV-003 | node (API and rules) | pass |
| AC-INV-003-01-02 | PRD-INV-003 | node (API and rules) | pass |
| AC-INV-003-01-03 | PRD-INV-003 | node (API and rules) | pass |
| AC-INV-003-02-01 | PRD-INV-003 | node (API and rules) | pass |
| AC-INV-003-03-01 | PRD-INV-003 | node (API and rules) | pass |
| AC-INV-003-03-02 | PRD-INV-003 | node (API and rules) | pass |
| AC-INV-004-01-01 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-02 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-03 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-04 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-05 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-06 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-07 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-08 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-01-09 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-02-01 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-02-02 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-03-01 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-03-02 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-03-03 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-03-04 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-03-05 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-03-06 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-03-07 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-04-01 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-004-05-01 | PRD-INV-004 | node (API and rules) | pass |
| AC-INV-005-01-01 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-01-02 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-01-03 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-01-04 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-01-05 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-01-06 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-01-07 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-02-01 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-02-02 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-02-03 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-02-04 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-03-01 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-005-03-02 | PRD-INV-005 | node (API and rules) | pass |
| AC-INV-006-01-01 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-006-01-02 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-006-01-03 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-006-02-01 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-006-02-02 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-006-02-03 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-006-03-01 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-006-04-01 | PRD-INV-006 | node (API and rules) | pass |
| AC-INV-007-01-01 | PRD-INV-007 | node (API and rules) | pass |
| AC-INV-007-01-02 | PRD-INV-007 | node (API and rules) | pass |
| AC-INV-007-01-03 | PRD-INV-007 | node (API and rules) | pass |
| AC-INV-007-01-04 | PRD-INV-007 | node (API and rules) | pass |
| AC-INV-007-01-05 | PRD-INV-007 | node (API and rules) | pass |
| AC-INV-007-01-06 | PRD-INV-007 | node (API and rules) | pass |
| AC-INV-007-01-07 | PRD-INV-007 | node (API and rules) | pass |
| AC-INV-008-01-01 | PRD-INV-008 | node (API and rules) | pass |
| AC-INV-008-01-02 | PRD-INV-008 | node (API and rules) | pass |
| AC-INV-008-02-01 | PRD-INV-008 | node (API and rules) | pass |
| AC-INV-008-02-02 | PRD-INV-008 | node (API and rules) | pass |
| AC-INV-008-02-03 | PRD-INV-008 | node (API and rules) | pass |
| AC-INV-008-03-01 | PRD-INV-008 | node (API and rules) | pass |
| AC-INV-009-01-01 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-01-02 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-01-03 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-02-01 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-02-02 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-03-01 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-03-02 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-03-03 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-009-03-04 | PRD-INV-009 | node (API and rules) | pass |
| AC-INV-010-01-01 | PRD-INV-010 | node (API and rules) | pass |
| AC-INV-010-01-02 | PRD-INV-010 | node (API and rules) | pass |
| AC-INV-010-01-03 | PRD-INV-010 | node (API and rules) | pass |
| AC-INV-010-01-04 | PRD-INV-010 | node (API and rules) | pass |
| AC-INV-010-01-05 | PRD-INV-010 | node (API and rules) | pass |
| AC-INV-010-02-01 | PRD-INV-010 | node (API and rules) | pass |
| AC-INV-011-01-01 | PRD-INV-011 | node (API and rules) | pass |
| AC-INV-011-02-01 | PRD-INV-011 | node (API and rules) | pass |
| AC-INV-011-02-02 | PRD-INV-011 | node (API and rules) | pass |
| AC-INV-011-03-01 | PRD-INV-011 | node (API and rules) | pass |
| AC-INV-012-01-01 | PRD-INV-012 | node (API and rules) | pass |
| AC-INV-012-01-02 | PRD-INV-012 | node (API and rules) | pass |
| AC-INV-012-01-03 | PRD-INV-012 | node (API and rules) | pass |
| AC-INV-012-01-04 | PRD-INV-012 | node (API and rules) | pass |
| AC-INV-012-02-01 | PRD-INV-012 | node (API and rules) | pass |
| AC-INV-012-02-02 | PRD-INV-012 | node (API and rules) | pass |
| AC-INV-012-03-01 | PRD-INV-012 | node (API and rules) | pass |
| AC-INV-013-01-01 | PRD-INV-013 | node (API and rules) | pass |
| AC-INV-013-01-02 | PRD-INV-013 | node (API and rules) | pass |
| AC-INV-013-01-03 | PRD-INV-013 | node (API and rules) | pass |
| AC-INV-013-02-01 | PRD-INV-013 | node (API and rules) | pass |
| AC-INV-013-02-02 | PRD-INV-013 | node (API and rules) | pass |
| AC-INV-013-03-01 | PRD-INV-013 | node (API and rules) | pass |
| AC-LOG-001-01-01 | PRD-LOG-001 | node (API and rules) | pass |
| AC-LOG-001-01-02 | PRD-LOG-001 | node (API and rules) | pass |
| AC-LOG-001-01-03 | PRD-LOG-001 | node (API and rules) | pass |
| AC-LOG-001-01-04 | PRD-LOG-001 | node (API and rules) | pass |
| AC-LOG-001-02-01 | PRD-LOG-001 | node (API and rules) | pass |
| AC-LOG-001-02-02 | PRD-LOG-001 | node (API and rules) | pass |
| AC-LOG-001-03-01 | PRD-LOG-001 | node (API and rules) | pass |
| AC-LOG-002-01-01 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-01-02 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-01-03 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-01-04 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-01-05 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-01-06 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-02-01 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-02-02 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-03-01 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-03-02 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-03-03 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-04-01 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-002-04-02 | PRD-LOG-002 | node (API and rules) | pass |
| AC-LOG-003-01-01 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-01-02 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-02-01 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-02-02 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-02-03 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-03-01 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-03-02 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-03-03 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-003-03-04 | PRD-LOG-003 | node (API and rules) | pass |
| AC-LOG-004-01-01 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-004-02-01 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-004-02-02 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-004-03-01 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-004-03-02 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-004-03-03 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-004-03-04 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-004-03-05 | PRD-LOG-004 | node (API and rules) | pass |
| AC-LOG-005-01-01 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-005-01-02 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-005-01-03 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-005-01-04 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-005-01-05 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-005-01-06 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-005-01-07 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-005-02-01 | PRD-LOG-005 | node (API and rules) | pass |
| AC-LOG-006-01-01 | PRD-LOG-006 | node (API and rules) | pass |
| AC-LOG-006-01-02 | PRD-LOG-006 | node (API and rules) | pass |
| AC-LOG-006-01-03 | PRD-LOG-006 | node (API and rules) | pass |
| AC-LOG-006-01-04 | PRD-LOG-006 | node (API and rules) | pass |
| AC-LOG-007-01-01 | PRD-LOG-007 | node (API and rules) | pass |
| AC-LOG-007-01-02 | PRD-LOG-007 | node (API and rules) | pass |
| AC-LOG-007-01-03 | PRD-LOG-007 | node (API and rules) | pass |
| AC-LOG-007-01-04 | PRD-LOG-007 | node (API and rules) | pass |
| AC-LOG-007-01-05 | PRD-LOG-007 | node (API and rules) | pass |
| AC-LOG-007-02-01 | PRD-LOG-007 | node (API and rules) | pass |
| AC-LOG-007-03-01 | PRD-LOG-007 | node (API and rules) | pass |
| AC-LOG-008-01-01 | PRD-LOG-008 | node (API and rules) | pass |
| AC-LOG-008-01-02 | PRD-LOG-008 | node (API and rules) | pass |
| AC-LOG-008-01-03 | PRD-LOG-008 | node (API and rules) | pass |
| AC-LOG-008-02-01 | PRD-LOG-008 | node (API and rules) | pass |
| AC-LOG-008-02-02 | PRD-LOG-008 | node (API and rules) | pass |
| AC-LOG-008-03-01 | PRD-LOG-008 | node (API and rules) | pass |
| AC-LOG-009-01-01 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-01-02 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-02-01 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-03-01 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-03-02 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-03-03 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-03-04 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-03-05 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-04-01 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-05-01 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-06-01 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-009-06-02 | PRD-LOG-009 | node (API and rules) | pass |
| AC-LOG-010-01-01 | PRD-LOG-010 | node (API and rules) | pass |
| AC-LOG-010-01-02 | PRD-LOG-010 | node (API and rules) | pass |
| AC-LOG-010-01-03 | PRD-LOG-010 | node (API and rules) | pass |
| AC-LOG-010-02-01 | PRD-LOG-010 | node (API and rules) | pass |
| AC-LOG-010-03-01 | PRD-LOG-010 | node (API and rules) | pass |
| AC-LOG-011-01-01 | PRD-LOG-011 | node (API and rules) | pass |
| AC-LOG-011-01-02 | PRD-LOG-011 | node (API and rules) | pass |
| AC-LOG-011-01-03 | PRD-LOG-011 | node (API and rules) | pass |
| AC-LOG-011-01-04 | PRD-LOG-011 | node (API and rules) | pass |
| AC-LOG-011-02-01 | PRD-LOG-011 | node (API and rules) | pass |
| AC-LOG-011-02-02 | PRD-LOG-011 | node (API and rules) | pass |
| AC-LOG-011-02-03 | PRD-LOG-011 | node (API and rules) | pass |
| AC-LOG-012-01-01 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-01-02 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-01-03 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-01-04 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-02-01 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-02-02 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-02-03 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-02-04 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-03-01 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-012-03-02 | PRD-LOG-012 | node (API and rules) | pass |
| AC-LOG-013-01-01 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-013-01-02 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-013-01-03 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-013-02-01 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-013-02-02 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-013-03-01 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-013-03-02 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-013-03-03 | PRD-LOG-013 | node (API and rules) | pass |
| AC-LOG-014-01-01 | PRD-LOG-014 | node (API and rules) | pass |
| AC-LOG-014-01-02 | PRD-LOG-014 | node (API and rules) | pass |
| AC-LOG-014-01-03 | PRD-LOG-014 | node (API and rules) | pass |
| AC-LOG-014-01-04 | PRD-LOG-014 | node (API and rules) | pass |
| AC-LOG-014-01-05 | PRD-LOG-014 | node (API and rules) | pass |
| AC-LOG-015-01-01 | PRD-LOG-015 | node (API and rules) | pass |
| AC-LOG-015-01-02 | PRD-LOG-015 | node (API and rules) | pass |
| AC-LOG-015-02-01 | PRD-LOG-015 | node (API and rules) | pass |
| AC-LOG-015-02-02 | PRD-LOG-015 | node (API and rules) | pass |
| AC-LOG-015-03-01 | PRD-LOG-015 | node (API and rules) | pass |
| AC-LOG-016-01-01 | PRD-LOG-016 | node (API and rules) | pass |
| AC-LOG-016-01-02 | PRD-LOG-016 | node (API and rules) | pass |
| AC-LOG-016-01-03 | PRD-LOG-016 | node (API and rules) | pass |
| AC-LOG-016-02-01 | PRD-LOG-016 | node (API and rules) | pass |
| AC-LOG-016-03-01 | PRD-LOG-016 | node (API and rules) | pass |
| AC-LOG-016-04-01 | PRD-LOG-016 | node (API and rules) | pass |
| AC-LOG-016-05-01 | PRD-LOG-016 | node (API and rules) | pass |
| AC-LOG-017-01-01 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-017-01-02 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-017-01-03 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-017-01-04 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-017-02-01 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-017-02-02 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-017-02-03 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-017-03-01 | PRD-LOG-017 | node (API and rules) | pass |
| AC-LOG-018-01-01 | PRD-LOG-018 | node (API and rules) | pass |
| AC-LOG-018-01-02 | PRD-LOG-018 | node (API and rules) | pass |
| AC-LOG-018-01-03 | PRD-LOG-018 | node (API and rules) | pass |
| AC-LOG-018-01-04 | PRD-LOG-018 | node (API and rules) | pass |
| AC-LOG-018-01-05 | PRD-LOG-018 | node (API and rules) | pass |
| AC-LOG-019-01-01 | PRD-LOG-019 | node (API and rules) | pass |
| AC-LOG-019-01-02 | PRD-LOG-019 | node (API and rules) | pass |
| AC-LOG-019-02-01 | PRD-LOG-019 | node (API and rules) | pass |
| AC-LOG-020-01-01 | PRD-LOG-020 | node (API and rules) | pass |
| AC-LOG-020-01-02 | PRD-LOG-020 | node (API and rules) | pass |
| AC-LOG-020-02-01 | PRD-LOG-020 | node (API and rules) | pass |
| AC-LOG-020-03-01 | PRD-LOG-020 | node (API and rules) | pass |
| AC-LOG-021-01-01 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-01-02 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-01-03 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-01-04 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-01-05 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-02-01 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-02-02 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-03-01 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-04-01 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-021-04-02 | PRD-LOG-021 | node (API and rules) | pass |
| AC-LOG-022-01-01 | PRD-LOG-022 | node (API and rules) | pass |
| AC-LOG-022-02-01 | PRD-LOG-022 | node (API and rules) | pass |
| AC-LOG-022-02-02 | PRD-LOG-022 | node (API and rules) | pass |
| AC-LOG-022-02-03 | PRD-LOG-022 | node (API and rules) | pass |
| AC-LOG-023-01-01 | PRD-LOG-023 | node (API and rules) | pass |
| AC-LOG-023-01-02 | PRD-LOG-023 | node (API and rules) | pass |
| AC-LOG-023-01-03 | PRD-LOG-023 | node (API and rules) | pass |
| AC-LOG-024-01-01 | PRD-LOG-024 | node (API and rules) | pass |
| AC-LOG-024-01-02 | PRD-LOG-024 | node (API and rules) | pass |
| AC-LOG-024-02-01 | PRD-LOG-024 | node (API and rules) | pass |
| AC-LOG-024-02-02 | PRD-LOG-024 | node (API and rules) | pass |
| AC-LOG-024-02-03 | PRD-LOG-024 | node (API and rules) | pass |
| AC-LOG-025-01-01 | PRD-LOG-025 | node (API and rules) | pass |
| AC-LOG-025-01-02 | PRD-LOG-025 | node (API and rules) | pass |
| AC-LOG-025-01-03 | PRD-LOG-025 | node (API and rules) | pass |
| AC-LOG-026-01-01 | PRD-LOG-026 | node (API and rules) | pass |
| AC-LOG-026-01-02 | PRD-LOG-026 | node (API and rules) | pass |
| AC-LOG-026-01-03 | PRD-LOG-026 | node (API and rules) | pass |
| AC-LOG-027-01-01 | PRD-LOG-027 | node (API and rules) | pass |
| AC-LOG-027-01-02 | PRD-LOG-027 | node (API and rules) | pass |
| AC-LOG-027-01-03 | PRD-LOG-027 | node (API and rules) | pass |
| AC-LOG-028-01-01 | PRD-LOG-028 | node (API and rules) | pass |
| AC-LOG-028-01-02 | PRD-LOG-028 | node (API and rules) | pass |
| AC-LOG-028-01-03 | PRD-LOG-028 | node (API and rules) | pass |
| AC-LOG-029-01-01 | PRD-LOG-029 | node (API and rules) | pass |
| AC-LOG-029-01-02 | PRD-LOG-029 | node (API and rules) | pass |
| AC-LOG-029-01-03 | PRD-LOG-029 | node (API and rules) | pass |
| AC-LOG-030-01-01 | PRD-LOG-030 | node (API and rules) | pass |
| AC-LOG-030-01-02 | PRD-LOG-030 | node (API and rules) | pass |
| AC-LOG-030-01-03 | PRD-LOG-030 | node (API and rules) | pass |
| AC-LOG-031-01-01 | PRD-LOG-031 | node (API and rules) | pass |
| AC-LOG-031-01-02 | PRD-LOG-031 | node (API and rules) | pass |
| AC-LOG-032-01-01 | PRD-LOG-032 | node (API and rules) | pass |
| AC-LOG-032-01-02 | PRD-LOG-032 | node (API and rules) | pass |
| AC-LOG-032-01-03 | PRD-LOG-032 | node (API and rules) | pass |
| AC-LOG-032-01-04 | PRD-LOG-032 | node (API and rules) | pass |
| AC-MKT-001-01-01 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-01-02 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-01-03 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-01-04 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-01-05 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-02-01 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-02-02 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-03-01 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-03-02 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-03-03 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-001-03-04 | PRD-MKT-001 | node (API and rules) | pass |
| AC-MKT-002-01-01 | PRD-MKT-002 | node (API and rules) | pass |
| AC-MKT-002-01-02 | PRD-MKT-002 | node (API and rules) | pass |
| AC-MKT-002-01-03 | PRD-MKT-002 | node (API and rules) | pass |
| AC-MKT-002-01-04 | PRD-MKT-002 | node (API and rules) | pass |
| AC-MKT-002-02-01 | PRD-MKT-002 | node (API and rules) | pass |
| AC-MKT-002-02-02 | PRD-MKT-002 | node (API and rules) | pass |
| AC-MKT-002-03-01 | PRD-MKT-002 | node (API and rules) | pass |
| AC-MKT-003-01-01 | PRD-MKT-003 | node (API and rules) | pass |
| AC-MKT-003-01-02 | PRD-MKT-003 | node (API and rules) | pass |
| AC-MKT-003-01-03 | PRD-MKT-003 | node (API and rules) | pass |
| AC-MKT-003-01-04 | PRD-MKT-003 | node (API and rules) | pass |
| AC-MKT-003-01-05 | PRD-MKT-003 | node (API and rules) | pass |
| AC-MKT-003-02-01 | PRD-MKT-003 | node (API and rules) | pass |
| AC-MKT-004-01-01 | PRD-MKT-004 | node (API and rules) | pass |
| AC-MKT-004-01-02 | PRD-MKT-004 | node (API and rules) | pass |
| AC-MKT-004-02-01 | PRD-MKT-004 | node (API and rules) | pass |
| AC-MKT-004-02-02 | PRD-MKT-004 | node (API and rules) | pass |
| AC-MKT-004-02-03 | PRD-MKT-004 | node (API and rules) | pass |
| AC-MKT-004-03-01 | PRD-MKT-004 | node (API and rules) | pass |
| AC-MKT-005-01-01 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-01-02 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-01-03 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-02-01 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-02-02 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-03-01 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-03-02 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-03-03 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-005-03-04 | PRD-MKT-005 | node (API and rules) | pass |
| AC-MKT-006-01-01 | PRD-MKT-006 | node (API and rules) | pass |
| AC-MKT-006-01-02 | PRD-MKT-006 | node (API and rules) | pass |
| AC-MKT-006-01-03 | PRD-MKT-006 | node (API and rules) | pass |
| AC-MKT-006-01-04 | PRD-MKT-006 | node (API and rules) | pass |
| AC-MKT-006-01-05 | PRD-MKT-006 | node (API and rules) | pass |
| AC-MKT-006-01-06 | PRD-MKT-006 | node (API and rules) | pass |
| AC-MKT-006-02-01 | PRD-MKT-006 | node (API and rules) | pass |
| AC-MKT-007-01-01 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-01-02 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-01-03 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-01-04 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-01-05 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-01-06 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-02-01 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-03-01 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-04-01 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-007-05-01 | PRD-MKT-007 | node (API and rules) | pass |
| AC-MKT-008-01-01 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-01-02 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-01-03 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-01-04 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-01-05 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-01-06 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-02-01 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-02-02 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-02-03 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-02-04 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-008-02-05 | PRD-MKT-008 | node (API and rules) | pass |
| AC-MKT-009-01-01 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-009-01-02 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-009-01-03 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-009-02-01 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-009-02-02 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-009-02-03 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-009-02-04 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-009-03-01 | PRD-MKT-009 | node (API and rules) | pass |
| AC-MKT-010-01-01 | PRD-MKT-010 | node (API and rules) | pass |
| AC-MKT-010-01-02 | PRD-MKT-010 | node (API and rules) | pass |
| AC-MKT-010-01-03 | PRD-MKT-010 | node (API and rules) | pass |
| AC-MKT-010-01-04 | PRD-MKT-010 | node (API and rules) | pass |
| AC-MKT-010-02-01 | PRD-MKT-010 | node (API and rules) | pass |
| AC-MKT-010-02-02 | PRD-MKT-010 | node (API and rules) | pass |
| AC-MKT-010-03-01 | PRD-MKT-010 | node (API and rules) | pass |
| AC-MKT-011-01-01 | PRD-MKT-011 | node (API and rules) | pass |
| AC-MKT-011-01-02 | PRD-MKT-011 | node (API and rules) | pass |
| AC-MKT-011-01-03 | PRD-MKT-011 | node (API and rules) | pass |
| AC-MKT-011-02-01 | PRD-MKT-011 | node (API and rules) | pass |
| AC-MKT-011-02-02 | PRD-MKT-011 | node (API and rules) | pass |
| AC-MKT-012-01-01 | PRD-MKT-012 | node (API and rules) | pass |
| AC-MKT-012-01-02 | PRD-MKT-012 | node (API and rules) | pass |
| AC-MKT-012-01-03 | PRD-MKT-012 | node (API and rules) | pass |
| AC-MKT-012-01-04 | PRD-MKT-012 | node (API and rules) | pass |
| AC-MKT-012-01-05 | PRD-MKT-012 | node (API and rules) | pass |
| AC-MKT-012-01-06 | PRD-MKT-012 | node (API and rules) | pass |
| AC-MKT-013-01-01 | PRD-MKT-013 | node (API and rules) | pass |
| AC-MKT-013-02-01 | PRD-MKT-013 | node (API and rules) | pass |
| AC-MKT-013-02-02 | PRD-MKT-013 | node (API and rules) | pass |
| AC-MKT-013-02-03 | PRD-MKT-013 | node (API and rules) | pass |
| AC-MKT-013-03-01 | PRD-MKT-013 | node (API and rules) | pass |
| AC-MKT-013-03-02 | PRD-MKT-013 | node (API and rules) | pass |
| AC-MKT-014-01-01 | PRD-MKT-014 | node (API and rules) | pass |
| AC-MKT-014-01-02 | PRD-MKT-014 | node (API and rules) | pass |
| AC-MKT-014-01-03 | PRD-MKT-014 | node (API and rules) | pass |
| AC-MKT-014-02-01 | PRD-MKT-014 | node (API and rules) | pass |
| AC-MKT-014-02-02 | PRD-MKT-014 | node (API and rules) | pass |
| AC-MKT-014-02-03 | PRD-MKT-014 | node (API and rules) | pass |
| AC-MKT-014-02-04 | PRD-MKT-014 | node (API and rules) | pass |
| AC-ORD-001-01-01 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-001-01-02 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-001-01-03 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-001-01-04 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-001-02-01 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-001-02-02 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-001-03-01 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-001-04-01 | PRD-ORD-001 | node (API and rules) | pass |
| AC-ORD-002-01-01 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-01-02 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-01-03 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-01-04 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-01-05 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-01-06 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-02-01 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-02-02 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-02-03 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-03-01 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-03-02 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-04-01 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-04-02 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-04-03 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-002-05-01 | PRD-ORD-002 | node (API and rules) | pass |
| AC-ORD-003-01-01 | PRD-ORD-003 | node (API and rules) | pass |
| AC-ORD-003-01-02 | PRD-ORD-003 | node (API and rules) | pass |
| AC-ORD-003-02-01 | PRD-ORD-003 | node (API and rules) | pass |
| AC-ORD-003-02-02 | PRD-ORD-003 | node (API and rules) | pass |
| AC-ORD-003-03-01 | PRD-ORD-003 | node (API and rules) | pass |
| AC-ORD-003-04-01 | PRD-ORD-003 | node (API and rules) | pass |
| AC-ORD-003-05-01 | PRD-ORD-003 | node (API and rules) | pass |
| AC-ORD-004-01-01 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-004-01-02 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-004-02-01 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-004-02-02 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-004-02-03 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-004-03-01 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-004-03-02 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-004-03-03 | PRD-ORD-004 | node (API and rules) | pass |
| AC-ORD-005-01-01 | PRD-ORD-005 | node (API and rules) | pass |
| AC-ORD-005-01-02 | PRD-ORD-005 | node (API and rules) | pass |
| AC-ORD-005-01-03 | PRD-ORD-005 | node (API and rules) | pass |
| AC-ORD-005-01-04 | PRD-ORD-005 | node (API and rules) | pass |
| AC-ORD-005-01-05 | PRD-ORD-005 | node (API and rules) | pass |
| AC-ORD-005-02-01 | PRD-ORD-005 | node (API and rules) | pass |
| AC-ORD-005-03-01 | PRD-ORD-005 | node (API and rules) | pass |
| AC-ORD-006-01-01 | PRD-ORD-006 | node (API and rules) | pass |
| AC-ORD-006-01-02 | PRD-ORD-006 | node (API and rules) | pass |
| AC-ORD-006-01-03 | PRD-ORD-006 | node (API and rules) | pass |
| AC-ORD-006-02-01 | PRD-ORD-006 | node (API and rules) | pass |
| AC-ORD-006-02-02 | PRD-ORD-006 | node (API and rules) | pass |
| AC-ORD-007-01-01 | PRD-ORD-007 | node (API and rules) | pass |
| AC-ORD-007-01-02 | PRD-ORD-007 | node (API and rules) | pass |
| AC-ORD-007-01-03 | PRD-ORD-007 | node (API and rules) | pass |
| AC-ORD-007-01-04 | PRD-ORD-007 | node (API and rules) | pass |
| AC-ORD-007-01-05 | PRD-ORD-007 | node (API and rules) | pass |
| AC-ORD-008-01-01 | PRD-ORD-008 | node (API and rules) | pass |
| AC-ORD-008-01-02 | PRD-ORD-008 | node (API and rules) | pass |
| AC-ORD-009-01-01 | PRD-ORD-009 | node (API and rules) | pass |
| AC-ORD-009-01-02 | PRD-ORD-009 | node (API and rules) | pass |
| AC-ORD-009-02-01 | PRD-ORD-009 | node (API and rules) | pass |
| AC-ORD-009-02-02 | PRD-ORD-009 | node (API and rules) | pass |
| AC-ORD-009-02-03 | PRD-ORD-009 | node (API and rules) | pass |
| AC-ORD-009-03-01 | PRD-ORD-009 | node (API and rules) | pass |
| AC-ORD-010-01-01 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-010-01-02 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-010-01-03 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-010-02-01 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-010-03-01 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-010-04-01 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-010-04-02 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-010-04-03 | PRD-ORD-010 | node (API and rules) | pass |
| AC-ORD-011-01-01 | PRD-ORD-011 | node (API and rules) | pass |
| AC-ORD-011-02-01 | PRD-ORD-011 | node (API and rules) | pass |
| AC-ORD-011-03-01 | PRD-ORD-011 | node (API and rules) | pass |
| AC-ORD-011-03-02 | PRD-ORD-011 | node (API and rules) | pass |
| AC-ORD-011-04-01 | PRD-ORD-011 | node (API and rules) | pass |
| AC-ORD-012-01-01 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-01-02 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-01-03 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-02-01 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-02-02 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-03-01 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-04-01 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-05-01 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-012-06-01 | PRD-ORD-012 | node (API and rules) | pass |
| AC-ORD-013-01-01 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-013-02-01 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-013-02-02 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-013-02-03 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-013-03-01 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-013-03-02 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-013-04-01 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-013-04-02 | PRD-ORD-013 | node (API and rules) | pass |
| AC-ORD-014-01-01 | PRD-ORD-014 | node (API and rules) | pass |
| AC-ORD-014-01-02 | PRD-ORD-014 | node (API and rules) | pass |
| AC-ORD-014-02-01 | PRD-ORD-014 | node (API and rules) | pass |
| AC-ORD-014-03-01 | PRD-ORD-014 | node (API and rules) | pass |
| AC-ORD-014-04-01 | PRD-ORD-014 | node (API and rules) | pass |
| AC-ORD-015-01-01 | PRD-ORD-015 | node (API and rules) | pass |
| AC-ORD-015-02-01 | PRD-ORD-015 | node (API and rules) | pass |
| AC-ORD-015-03-01 | PRD-ORD-015 | node (API and rules) | pass |
| AC-ORD-015-04-01 | PRD-ORD-015 | node (API and rules) | pass |
| AC-ORD-015-05-01 | PRD-ORD-015 | node (API and rules) | pass |
| AC-ORD-016-01-01 | PRD-ORD-016 | node (API and rules) | pass |
| AC-ORD-016-02-01 | PRD-ORD-016 | node (API and rules) | pass |
| AC-ORD-016-03-01 | PRD-ORD-016 | node (API and rules) | pass |
| AC-ORD-016-04-01 | PRD-ORD-016 | node (API and rules) | pass |
| AC-ORD-016-05-01 | PRD-ORD-016 | node (API and rules) | pass |
| AC-ORD-017-01-01 | PRD-ORD-017 | node (API and rules) | pass |
| AC-ORD-017-02-01 | PRD-ORD-017 | node (API and rules) | pass |
| AC-ORD-017-03-01 | PRD-ORD-017 | node (API and rules) | pass |
| AC-ORD-018-01-01 | PRD-ORD-018 | node (API and rules) | pass |
| AC-ORD-018-02-01 | PRD-ORD-018 | node (API and rules) | pass |
| AC-ORD-018-03-01 | PRD-ORD-018 | node (API and rules) | pass |
| AC-ORD-018-04-01 | PRD-ORD-018 | node (API and rules) | pass |
| AC-ORD-019-01-01 | PRD-ORD-019 | node (API and rules) | pass |
| AC-ORD-019-02-01 | PRD-ORD-019 | node (API and rules) | pass |
| AC-ORD-020-01-01 | PRD-ORD-020 | node (API and rules) | pass |
| AC-ORD-020-02-01 | PRD-ORD-020 | node (API and rules) | pass |
| AC-ORD-020-03-01 | PRD-ORD-020 | node (API and rules) | pass |
| AC-ORD-021-01-01 | PRD-ORD-021 | node (API and rules) | pass |
| AC-ORD-021-01-02 | PRD-ORD-021 | node (API and rules) | pass |
| AC-ORD-021-02-01 | PRD-ORD-021 | node (API and rules) | pass |
| AC-ORD-021-02-02 | PRD-ORD-021 | node (API and rules) | pass |
| AC-ORD-022-01-01 | PRD-ORD-022 | node (API and rules) | pass |
| AC-ORD-022-01-02 | PRD-ORD-022 | node (API and rules) | pass |
| AC-ORD-022-02-01 | PRD-ORD-022 | node (API and rules) | pass |
| AC-ORD-022-03-01 | PRD-ORD-022 | node (API and rules) | pass |
| AC-ORD-022-04-01 | PRD-ORD-022 | node (API and rules) | pass |
| AC-ORD-023-01-01 | PRD-ORD-023 | node (API and rules) | pass |
| AC-ORD-023-01-02 | PRD-ORD-023 | node (API and rules) | pass |
| AC-ORD-023-01-03 | PRD-ORD-023 | node (API and rules) | pass |
| AC-ORD-023-02-01 | PRD-ORD-023 | node (API and rules) | pass |
| AC-ORD-024-01-01 | PRD-ORD-024 | node (API and rules) | pass |
| AC-ORD-024-02-01 | PRD-ORD-024 | node (API and rules) | pass |
| AC-ORD-024-02-02 | PRD-ORD-024 | node (API and rules) | pass |
| AC-ORD-024-03-01 | PRD-ORD-024 | node (API and rules) | pass |
| AC-ORD-024-03-02 | PRD-ORD-024 | node (API and rules) | pass |
| AC-ORD-025-01-01 | PRD-ORD-025 | node (API and rules) | pass |
| AC-ORD-025-01-02 | PRD-ORD-025 | node (API and rules) | pass |
| AC-ORD-025-01-03 | PRD-ORD-025 | node (API and rules) | pass |
| AC-ORD-025-02-01 | PRD-ORD-025 | node (API and rules) | pass |
| AC-ORD-026-01-01 | PRD-ORD-026 | node (API and rules) | pass |
| AC-ORD-026-02-01 | PRD-ORD-026 | node (API and rules) | pass |
| AC-ORD-027-01-01 | PRD-ORD-027 | node (API and rules) | pass |
| AC-ORD-027-02-01 | PRD-ORD-027 | node (API and rules) | pass |
| AC-ORD-028-01-01 | PRD-ORD-028 | node (API and rules) | pass |
| AC-ORD-028-01-02 | PRD-ORD-028 | node (API and rules) | pass |
| AC-ORD-028-01-03 | PRD-ORD-028 | node (API and rules) | pass |
| AC-ORD-028-02-01 | PRD-ORD-028 | node (API and rules) | pass |
| AC-ORD-028-02-02 | PRD-ORD-028 | node (API and rules) | pass |
| AC-ORD-028-02-03 | PRD-ORD-028 | node (API and rules) | pass |
| AC-PAY-001-01-01 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-01-02 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-02-01 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-02-02 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-02-03 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-02-04 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-02-05 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-03-01 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-03-02 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-001-03-03 | PRD-PAY-001 | node (API and rules) | pass |
| AC-PAY-002-01-01 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-01-02 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-01-03 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-01-04 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-01-05 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-01-06 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-01-07 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-02-01 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-002-03-01 | PRD-PAY-002 | node (API and rules) | pass |
| AC-PAY-003-01-01 | PRD-PAY-003 | node (API and rules) | pass |
| AC-PAY-003-01-02 | PRD-PAY-003 | node (API and rules) | pass |
| AC-PAY-004-01-01 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-01-02 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-01-03 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-01-04 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-01-05 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-02-01 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-03-01 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-04-01 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-004-05-01 | PRD-PAY-004 | node (API and rules) | pass |
| AC-PAY-005-01-01 | PRD-PAY-005 | node (API and rules) | pass |
| AC-PAY-005-01-02 | PRD-PAY-005 | node (API and rules) | pass |
| AC-PAY-005-01-03 | PRD-PAY-005 | node (API and rules) | pass |
| AC-PAY-005-01-04 | PRD-PAY-005 | node (API and rules) | pass |
| AC-PAY-005-02-01 | PRD-PAY-005 | node (API and rules) | pass |
| AC-PAY-005-02-02 | PRD-PAY-005 | node (API and rules) | pass |
| AC-PAY-005-02-03 | PRD-PAY-005 | node (API and rules) | pass |
| AC-PAY-006-01-01 | PRD-PAY-006 | node (API and rules) | pass |
| AC-PAY-006-02-01 | PRD-PAY-006 | node (API and rules) | pass |
| AC-PAY-006-02-02 | PRD-PAY-006 | node (API and rules) | pass |
| AC-PAY-006-02-03 | PRD-PAY-006 | node (API and rules) | pass |
| AC-PAY-006-03-01 | PRD-PAY-006 | node (API and rules) | pass |
| AC-PAY-007-01-01 | PRD-PAY-007 | node (API and rules) | pass |
| AC-PAY-007-02-01 | PRD-PAY-007 | node (API and rules) | pass |
| AC-PAY-007-02-02 | PRD-PAY-007 | node (API and rules) | pass |
| AC-PAY-007-02-03 | PRD-PAY-007 | node (API and rules) | pass |
| AC-PAY-007-02-04 | PRD-PAY-007 | node (API and rules) | pass |
| AC-PAY-007-02-05 | PRD-PAY-007 | node (API and rules) | pass |
| AC-PAY-007-02-06 | PRD-PAY-007 | node (API and rules) | pass |
| AC-PAY-008-01-01 | PRD-PAY-008 | node (API and rules) | pass |
| AC-PAY-008-01-02 | PRD-PAY-008 | node (API and rules) | pass |
| AC-PAY-008-02-01 | PRD-PAY-008 | node (API and rules) | pass |
| AC-PAY-008-02-02 | PRD-PAY-008 | node (API and rules) | pass |
| AC-PAY-008-02-03 | PRD-PAY-008 | node (API and rules) | pass |
| AC-PAY-008-03-01 | PRD-PAY-008 | node (API and rules) | pass |
| AC-PAY-008-04-01 | PRD-PAY-008 | node (API and rules) | pass |
| AC-PAY-009-01-01 | PRD-PAY-009 | node (API and rules) | pass |
| AC-PAY-009-01-02 | PRD-PAY-009 | node (API and rules) | pass |
| AC-PAY-009-01-03 | PRD-PAY-009 | node (API and rules) | pass |
| AC-PAY-009-01-04 | PRD-PAY-009 | node (API and rules) | pass |
| AC-PAY-009-01-05 | PRD-PAY-009 | node (API and rules) | pass |
| AC-PAY-009-02-01 | PRD-PAY-009 | node (API and rules) | pass |
| AC-PAY-009-03-01 | PRD-PAY-009 | node (API and rules) | pass |
| AC-PAY-010-01-01 | PRD-PAY-010 | node (API and rules) | pass |
| AC-PAY-010-01-02 | PRD-PAY-010 | node (API and rules) | pass |
| AC-PAY-010-01-03 | PRD-PAY-010 | node (API and rules) | pass |
| AC-PAY-010-01-04 | PRD-PAY-010 | node (API and rules) | pass |
| AC-PAY-010-01-05 | PRD-PAY-010 | node (API and rules) | pass |
| AC-PAY-010-01-06 | PRD-PAY-010 | node (API and rules) | pass |
| AC-PAY-011-01-01 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-01-02 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-02-01 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-02-02 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-03-01 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-03-02 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-03-03 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-01 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-02 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-03 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-04 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-05 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-06 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-07 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-011-04-08 | PRD-PAY-011 | node (API and rules) | pass |
| AC-PAY-012-01-01 | PRD-PAY-012 | node (API and rules) | pass |
| AC-PAY-012-01-02 | PRD-PAY-012 | node (API and rules) | pass |
| AC-PAY-012-01-03 | PRD-PAY-012 | node (API and rules) | pass |
| AC-PAY-012-01-04 | PRD-PAY-012 | node (API and rules) | pass |
| AC-PAY-013-01-01 | PRD-PAY-013 | node (API and rules) | pass |
| AC-PAY-013-01-02 | PRD-PAY-013 | node (API and rules) | pass |
| AC-PAY-013-01-03 | PRD-PAY-013 | node (API and rules) | pass |
| AC-PAY-013-01-04 | PRD-PAY-013 | node (API and rules) | pass |
| AC-PAY-014-01-01 | PRD-PAY-014 | node (API and rules) | pass |
| AC-PAY-014-01-02 | PRD-PAY-014 | node (API and rules) | pass |
| AC-PAY-014-01-03 | PRD-PAY-014 | node (API and rules) | pass |
| AC-PAY-014-01-04 | PRD-PAY-014 | node (API and rules) | pass |
| AC-PAY-014-02-01 | PRD-PAY-014 | node (API and rules) | pass |
| AC-PAY-015-01-01 | PRD-PAY-015 | node (API and rules) | pass |
| AC-PAY-015-02-01 | PRD-PAY-015 | node (API and rules) | pass |
| AC-PAY-015-02-02 | PRD-PAY-015 | node (API and rules) | pass |
| AC-PAY-015-03-01 | PRD-PAY-015 | node (API and rules) | pass |
| AC-PAY-015-03-02 | PRD-PAY-015 | node (API and rules) | pass |
| AC-PAY-015-04-01 | PRD-PAY-015 | node (API and rules) | pass |
| AC-PAY-016-01-01 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-01-02 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-01-03 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-01-04 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-01-05 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-01-06 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-01-07 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-01-08 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-02-01 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-03-01 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-03-02 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-016-04-01 | PRD-PAY-016 | node (API and rules) | pass |
| AC-PAY-017-01-01 | PRD-PAY-017 | node (API and rules) | pass |
| AC-PAY-017-01-02 | PRD-PAY-017 | node (API and rules) | pass |
| AC-PAY-017-01-03 | PRD-PAY-017 | node (API and rules) | pass |
| AC-PAY-017-01-04 | PRD-PAY-017 | node (API and rules) | pass |
| AC-PAY-018-01-01 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-01-02 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-01-03 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-01-04 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-01-05 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-01-06 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-01-07 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-02-01 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-02-02 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-03-01 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-018-03-02 | PRD-PAY-018 | node (API and rules) | pass |
| AC-PAY-019-01-01 | PRD-PAY-019 | node (API and rules) | pass |
| AC-PAY-019-01-02 | PRD-PAY-019 | node (API and rules) | pass |
| AC-PAY-019-01-03 | PRD-PAY-019 | node (API and rules) | pass |
| AC-PAY-020-01-01 | PRD-PAY-020 | node (API and rules) | pass |
| AC-PAY-020-02-01 | PRD-PAY-020 | node (API and rules) | pass |
| AC-PAY-021-01-01 | PRD-PAY-021 | node (API and rules) | pass |
| AC-PAY-021-02-01 | PRD-PAY-021 | node (API and rules) | pass |
| AC-PAY-021-03-01 | PRD-PAY-021 | node (API and rules) | pass |
| AC-PAY-022-01-01 | PRD-PAY-022 | node (API and rules) | pass |
| AC-PAY-022-01-02 | PRD-PAY-022 | node (API and rules) | pass |
| AC-PAY-022-01-03 | PRD-PAY-022 | node (API and rules) | pass |
| AC-PAY-022-02-01 | PRD-PAY-022 | node (API and rules) | pass |
| AC-PAY-023-01-01 | PRD-PAY-023 | node (API and rules) | pass |
| AC-PAY-023-01-02 | PRD-PAY-023 | node (API and rules) | pass |
| AC-PAY-023-02-01 | PRD-PAY-023 | node (API and rules) | pass |
| AC-PAY-024-01-01 | PRD-PAY-024 | node (API and rules) | pass |
| AC-PAY-024-01-02 | PRD-PAY-024 | node (API and rules) | pass |
| AC-PAY-024-01-03 | PRD-PAY-024 | node (API and rules) | pass |
| AC-PAY-024-01-04 | PRD-PAY-024 | node (API and rules) | pass |
| AC-PAY-024-01-05 | PRD-PAY-024 | node (API and rules) | pass |
| AC-PAY-024-02-01 | PRD-PAY-024 | node (API and rules) | pass |
| AC-PAY-024-02-02 | PRD-PAY-024 | node (API and rules) | pass |
| AC-PAY-025-01-01 | PRD-PAY-025 | node (API and rules) | pass |
| AC-PAY-025-01-02 | PRD-PAY-025 | node (API and rules) | pass |
| AC-PAY-025-01-03 | PRD-PAY-025 | node (API and rules) | pass |
| AC-PAY-025-02-01 | PRD-PAY-025 | node (API and rules) | pass |
| AC-PAY-025-03-01 | PRD-PAY-025 | node (API and rules) | pass |
| AC-PAY-025-04-01 | PRD-PAY-025 | node (API and rules) | pass |
| AC-PAY-026-01-01 | PRD-PAY-026 | node (API and rules) | pass |
| AC-PAY-027-01-01 | PRD-PAY-027 | node (API and rules) | pass |
| AC-PAY-028-01-01 | PRD-PAY-028 | node (API and rules) | pass |
| AC-PAY-028-01-02 | PRD-PAY-028 | node (API and rules) | pass |
| AC-PAY-029-01-01 | PRD-PAY-029 | node (API and rules) | pass |
| AC-PAY-030-01-01 | PRD-PAY-030 | node (API and rules) | pass |
| AC-PAY-031-01-01 | PRD-PAY-031 | node (API and rules) | pass |
| AC-PAY-031-01-02 | PRD-PAY-031 | node (API and rules) | pass |
| AC-PAY-032-01-01 | PRD-PAY-032 | node (API and rules) | pass |
| AC-PAY-033-01-01 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-01-02 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-01-03 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-01-04 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-01-05 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-01-06 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-01-07 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-01-08 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-02-01 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-033-02-02 | PRD-PAY-033 | node (API and rules) | pass |
| AC-PAY-034-01-01 | PRD-PAY-034 | node (API and rules) | pass |
| AC-PAY-034-02-01 | PRD-PAY-034 | node (API and rules) | pass |
| AC-PAY-034-02-02 | PRD-PAY-034 | node (API and rules) | pass |
| AC-PAY-034-02-03 | PRD-PAY-034 | node (API and rules) | pass |
| AC-PAY-035-01-01 | PRD-PAY-035 | node (API and rules) | pass |
| AC-PAY-035-01-02 | PRD-PAY-035 | node (API and rules) | pass |
| AC-PAY-035-01-03 | PRD-PAY-035 | node (API and rules) | pass |
| AC-PAY-035-02-01 | PRD-PAY-035 | node (API and rules) | pass |
| AC-PAY-035-03-01 | PRD-PAY-035 | node (API and rules) | pass |
| AC-PAY-036-01-01 | PRD-PAY-036 | node (API and rules) | pass |
| AC-PAY-036-01-02 | PRD-PAY-036 | node (API and rules) | pass |
| AC-PAY-036-02-01 | PRD-PAY-036 | node (API and rules) | pass |
| AC-PAY-036-02-02 | PRD-PAY-036 | node (API and rules) | pass |
| AC-PLT-001-01-01 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-01-02 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-01-03 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-01-04 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-01-05 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-01-06 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-02-01 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-02-02 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-02-03 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-001-02-04 | PRD-PLT-001 | node (API and rules) | pass |
| AC-PLT-002-01-01 | PRD-PLT-002 | node (API and rules) | pass |
| AC-PLT-002-01-02 | PRD-PLT-002 | node (API and rules) | pass |
| AC-PLT-002-01-03 | PRD-PLT-002 | node (API and rules) | pass |
| AC-PLT-002-01-04 | PRD-PLT-002 | node (API and rules) | pass |
| AC-PLT-002-01-05 | PRD-PLT-002 | node (API and rules) | pass |
| AC-PLT-003-01-01 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-02 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-03 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-04 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-05 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-06 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-07 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-08 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-09 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-10 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-01-11 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-02-01 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-02-02 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-02-03 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-02-04 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-02-05 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-03-01 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-03-02 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-003-03-03 | PRD-PLT-003 | node (API and rules) | pass |
| AC-PLT-004-01-01 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-01-02 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-01-03 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-01-04 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-02-01 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-03-01 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-03-02 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-03-03 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-03-04 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-03-05 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-04-01 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-04-02 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-04-03 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-05-01 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-05-02 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-05-03 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-004-06-01 | PRD-PLT-004 | node (API and rules) | pass |
| AC-PLT-005-01-01 | PRD-PLT-005 | node (API and rules) | pass |
| AC-PLT-005-01-02 | PRD-PLT-005 | node (API and rules) | pass |
| AC-PLT-005-02-01 | PRD-PLT-005 | node (API and rules) | pass |
| AC-PLT-005-02-02 | PRD-PLT-005 | node (API and rules) | pass |
| AC-PLT-005-03-01 | PRD-PLT-005 | node (API and rules) | pass |
| AC-PLT-005-04-01 | PRD-PLT-005 | node (API and rules) | pass |
| AC-PLT-005-04-02 | PRD-PLT-005 | node (API and rules) | pass |
| AC-PLT-006-01-01 | PRD-PLT-006 | node (API and rules) | pass |
| AC-PLT-006-01-02 | PRD-PLT-006 | node (API and rules) | pass |
| AC-PLT-006-01-03 | PRD-PLT-006 | node (API and rules) | pass |
| AC-PLT-006-02-01 | PRD-PLT-006 | node (API and rules) | pass |
| AC-PLT-007-01-01 | PRD-PLT-007 | node (API and rules) | pass |
| AC-PLT-007-01-02 | PRD-PLT-007 | node (API and rules) | pass |
| AC-PLT-007-01-03 | PRD-PLT-007 | node (API and rules) | pass |
| AC-PLT-008-01-01 | PRD-PLT-008 | node (API and rules) | pass |
| AC-PLT-008-01-02 | PRD-PLT-008 | node (API and rules) | pass |
| AC-PLT-008-01-03 | PRD-PLT-008 | node (API and rules) | pass |
| AC-PLT-009-01-01 | PRD-PLT-009 | node (API and rules) | pass |
| AC-PLT-009-01-02 | PRD-PLT-009 | node (API and rules) | pass |
| AC-PLT-009-01-03 | PRD-PLT-009 | node (API and rules) | pass |
| AC-PLT-009-02-01 | PRD-PLT-009 | node (API and rules) | pass |
| AC-PLT-009-03-01 | PRD-PLT-009 | node (API and rules) | pass |
| AC-PLT-010-01-01 | PRD-PLT-010 | node (API and rules) | pass |
| AC-PLT-010-01-02 | PRD-PLT-010 | node (API and rules) | pass |
| AC-PLT-010-02-01 | PRD-PLT-010 | node (API and rules) | pass |
| AC-PLT-010-02-02 | PRD-PLT-010 | node (API and rules) | pass |
| AC-PLT-011-01-01 | PRD-PLT-011 | node (API and rules) | pass |
| AC-PLT-011-01-02 | PRD-PLT-011 | node (API and rules) | pass |
| AC-PLT-012-01-01 | PRD-PLT-012 | node (API and rules) | pass |
| AC-PLT-012-01-02 | PRD-PLT-012 | node (API and rules) | pass |
| AC-PLT-013-01-01 | PRD-PLT-013 | node (API and rules) | pass |
| AC-PLT-013-01-02 | PRD-PLT-013 | node (API and rules) | pass |
| AC-PLT-013-01-03 | PRD-PLT-013 | node (API and rules) | pass |
| AC-PLT-013-01-04 | PRD-PLT-013 | node (API and rules) | pass |
| AC-PLT-013-01-05 | PRD-PLT-013 | node (API and rules) | pass |
| AC-PLT-014-01-01 | PRD-PLT-014 | node (API and rules) | pass |
| AC-PLT-014-01-02 | PRD-PLT-014 | node (API and rules) | pass |
| AC-PLT-014-01-03 | PRD-PLT-014 | node (API and rules) | pass |
| AC-PLT-014-01-04 | PRD-PLT-014 | node (API and rules) | pass |
| AC-PLT-014-02-01 | PRD-PLT-014 | node (API and rules) | pass |
| AC-PLT-015-01-01 | PRD-PLT-015 | node (API and rules) | pass |
| AC-PLT-015-01-02 | PRD-PLT-015 | node (API and rules) | pass |
| AC-PLT-015-01-03 | PRD-PLT-015 | node (API and rules) | pass |
| AC-PLT-015-01-04 | PRD-PLT-015 | node (API and rules) | pass |
| AC-PLT-015-01-05 | PRD-PLT-015 | node (API and rules) | pass |
| AC-PLT-015-01-06 | PRD-PLT-015 | node (API and rules) | pass |
| AC-PLT-016-01-01 | PRD-PLT-016 | node (API and rules) | pass |
| AC-PLT-016-01-02 | PRD-PLT-016 | node (API and rules) | pass |
| AC-PLT-016-02-01 | PRD-PLT-016 | node (API and rules) | pass |
| AC-PLT-016-03-01 | PRD-PLT-016 | node (API and rules) | pass |
| AC-PLT-017-01-01 | PRD-PLT-017 | playwright (browser) | pass |
| AC-PLT-017-01-02 | PRD-PLT-017 | playwright (browser) | pass |
| AC-PLT-017-01-03 | PRD-PLT-017 | playwright (browser) | pass |
| AC-PLT-018-01-01 | PRD-PLT-018 | playwright (browser) | pass |
| AC-PLT-018-01-02 | PRD-PLT-018 | node (API and rules) | pass |
| AC-PLT-018-02-01 | PRD-PLT-018 | playwright (browser) | pass |
| AC-PLT-019-01-01 | PRD-PLT-019 | node (API and rules) | pass |
| AC-PLT-019-01-02 | PRD-PLT-019 | node (API and rules) | pass |
| AC-PLT-019-01-03 | PRD-PLT-019 | node (API and rules) | pass |
| AC-PLT-019-02-01 | PRD-PLT-019 | node (API and rules) | pass |
| AC-PLT-020-01-01 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-02 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-03 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-04 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-05 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-06 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-07 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-08 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-01-09 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-02-01 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-020-02-02 | PRD-PLT-020 | node (API and rules) | pass |
| AC-PLT-021-01-01 | PRD-PLT-021 | node (API and rules) | pass |
| AC-PLT-021-01-02 | PRD-PLT-021 | node (API and rules) | pass |
| AC-PLT-021-01-03 | PRD-PLT-021 | node (API and rules) | pass |
| AC-PLT-021-01-04 | PRD-PLT-021 | node (API and rules) | pass |
| AC-PLT-021-01-05 | PRD-PLT-021 | node (API and rules) | pass |
| AC-PLT-021-01-06 | PRD-PLT-021 | node (API and rules) | pass |
| AC-PLT-021-01-07 | PRD-PLT-021 | node (API and rules) | pass |
| AC-PLT-022-01-01 | PRD-PLT-022 | node (API and rules) | pass |
| AC-PLT-022-01-02 | PRD-PLT-022 | node (API and rules) | pass |
| AC-PLT-022-01-03 | PRD-PLT-022 | node (API and rules) | pass |
| AC-PLT-022-01-04 | PRD-PLT-022 | node (API and rules) | pass |
| AC-PLT-022-01-05 | PRD-PLT-022 | node (API and rules) | pass |
| AC-PLT-022-02-01 | PRD-PLT-022 | node (API and rules) | pass |
| AC-PLT-023-01-01 | PRD-PLT-023 | node (API and rules) | pass |
| AC-PLT-023-01-02 | PRD-PLT-023 | node (API and rules) | pass |
| AC-PLT-023-01-03 | PRD-PLT-023 | node (API and rules) | pass |
| AC-PLT-023-01-04 | PRD-PLT-023 | node (API and rules) | pass |
| AC-PLT-023-01-05 | PRD-PLT-023 | node (API and rules) | pass |
| AC-PLT-023-02-01 | PRD-PLT-023 | node (API and rules) | pass |
| AC-PLT-024-01-01 | PRD-PLT-024 | node (API and rules) | pass |
| AC-PLT-024-01-02 | PRD-PLT-024 | node (API and rules) | pass |
| AC-PLT-024-01-03 | PRD-PLT-024 | node (API and rules) | pass |
| AC-PLT-025-01-01 | PRD-PLT-025 | node (API and rules) | pass |
| AC-PLT-025-01-02 | PRD-PLT-025 | node (API and rules) | pass |
| AC-PLT-025-01-03 | PRD-PLT-025 | node (API and rules) | pass |
| AC-PLT-025-01-04 | PRD-PLT-025 | node (API and rules) | pass |
| AC-PLT-025-02-01 | PRD-PLT-025 | node (API and rules) | pass |
| AC-PLT-025-02-02 | PRD-PLT-025 | node (API and rules) | pass |
| AC-PLT-025-02-03 | PRD-PLT-025 | node (API and rules) | pass |
| AC-PLT-026-01-01 | PRD-PLT-026 | node (API and rules) | pass |
| AC-PLT-026-01-02 | PRD-PLT-026 | node (API and rules) | pass |
| AC-PLT-027-01-01 | PRD-PLT-027 | node (API and rules) | pass |
| AC-PLT-027-02-01 | PRD-PLT-027 | node (API and rules) | pass |
| AC-PLT-027-02-02 | PRD-PLT-027 | node (API and rules) | pass |
| AC-PLT-027-02-03 | PRD-PLT-027 | node (API and rules) | pass |
| AC-PLT-027-02-04 | PRD-PLT-027 | node (API and rules) | pass |
| AC-RET-001-01-01 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-01-02 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-01-03 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-01-04 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-02-01 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-02-02 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-02-03 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-03-01 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-04-01 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-05-01 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-05-02 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-001-05-03 | PRD-RET-001 | node (API and rules) | pass |
| AC-RET-002-01-01 | PRD-RET-002 | node (API and rules) | pass |
| AC-RET-002-01-02 | PRD-RET-002 | node (API and rules) | pass |
| AC-RET-002-01-03 | PRD-RET-002 | node (API and rules) | pass |
| AC-RET-002-01-04 | PRD-RET-002 | node (API and rules) | pass |
| AC-RET-002-01-05 | PRD-RET-002 | node (API and rules) | pass |
| AC-RET-002-01-06 | PRD-RET-002 | node (API and rules) | pass |
| AC-RET-002-02-01 | PRD-RET-002 | node (API and rules) | pass |
| AC-RET-003-01-01 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-003-01-02 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-003-01-03 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-003-02-01 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-003-02-02 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-003-03-01 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-003-03-02 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-003-04-01 | PRD-RET-003 | node (API and rules) | pass |
| AC-RET-004-01-01 | PRD-RET-004 | node (API and rules) | pass |
| AC-RET-004-01-02 | PRD-RET-004 | node (API and rules) | pass |
| AC-RET-004-01-03 | PRD-RET-004 | node (API and rules) | pass |
| AC-RET-004-01-04 | PRD-RET-004 | node (API and rules) | pass |
| AC-RET-004-01-05 | PRD-RET-004 | node (API and rules) | pass |
| AC-RET-004-01-06 | PRD-RET-004 | node (API and rules) | pass |
| AC-RET-004-02-01 | PRD-RET-004 | node (API and rules) | pass |
| AC-RET-005-01-01 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-01-02 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-01-03 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-02-01 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-02-02 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-02-03 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-03-01 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-04-01 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-05-01 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-05-02 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-05-03 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-005-05-04 | PRD-RET-005 | node (API and rules) | pass |
| AC-RET-006-01-01 | PRD-RET-006 | node (API and rules) | pass |
| AC-RET-006-01-02 | PRD-RET-006 | node (API and rules) | pass |
| AC-RET-006-01-03 | PRD-RET-006 | node (API and rules) | pass |
| AC-RET-006-01-04 | PRD-RET-006 | node (API and rules) | pass |
| AC-RET-006-02-01 | PRD-RET-006 | node (API and rules) | pass |
| AC-RET-006-02-02 | PRD-RET-006 | node (API and rules) | pass |
| AC-RET-007-01-01 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-01-02 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-01-03 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-02-01 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-02-02 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-02-03 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-02-04 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-03-01 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-04-01 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-04-02 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-04-03 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-05-01 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-06-01 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-07-01 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-007-07-02 | PRD-RET-007 | node (API and rules) | pass |
| AC-RET-008-01-01 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-008-01-02 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-008-01-03 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-008-02-01 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-008-03-01 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-008-03-02 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-008-04-01 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-008-05-01 | PRD-RET-008 | node (API and rules) | pass |
| AC-RET-009-01-01 | PRD-RET-009 | node (API and rules) | pass |
| AC-RET-009-02-01 | PRD-RET-009 | node (API and rules) | pass |
| AC-RET-009-02-02 | PRD-RET-009 | node (API and rules) | pass |
| AC-RET-010-01-01 | PRD-RET-010 | node (API and rules) | pass |
| AC-RET-010-01-02 | PRD-RET-010 | node (API and rules) | pass |
| AC-RET-010-01-03 | PRD-RET-010 | node (API and rules) | pass |
| AC-RET-010-01-04 | PRD-RET-010 | node (API and rules) | pass |
| AC-RET-010-02-01 | PRD-RET-010 | node (API and rules) | pass |
| AC-RET-010-02-02 | PRD-RET-010 | node (API and rules) | pass |
| AC-RET-011-01-01 | PRD-RET-011 | node (API and rules) | pass |
| AC-RET-011-02-01 | PRD-RET-011 | node (API and rules) | pass |
| AC-RET-011-03-01 | PRD-RET-011 | node (API and rules) | pass |
| AC-RET-011-03-02 | PRD-RET-011 | node (API and rules) | pass |
| AC-RET-011-03-03 | PRD-RET-011 | node (API and rules) | pass |
| AC-RET-011-03-04 | PRD-RET-011 | node (API and rules) | pass |
| AC-RPT-001-01-01 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-01-02 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-02-01 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-02-02 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-02-03 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-02-04 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-02-05 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-02-06 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-03-01 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-03-02 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-001-04-01 | PRD-RPT-001 | node (API and rules) | pass |
| AC-RPT-002-01-01 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-01-02 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-01-03 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-01-04 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-02-01 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-02-02 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-02-03 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-03-01 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-04-01 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-002-05-01 | PRD-RPT-002 | node (API and rules) | pass |
| AC-RPT-003-01-01 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-01-02 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-01-03 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-01-04 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-02-01 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-03-01 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-04-01 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-05-01 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-003-06-01 | PRD-RPT-003 | node (API and rules) | pass |
| AC-RPT-004-01-01 | PRD-RPT-004 | node (API and rules) | pass |
| AC-RPT-004-01-02 | PRD-RPT-004 | node (API and rules) | pass |
| AC-RPT-004-02-01 | PRD-RPT-004 | node (API and rules) | pass |
| AC-RPT-004-02-02 | PRD-RPT-004 | node (API and rules) | pass |
| AC-RPT-004-03-01 | PRD-RPT-004 | node (API and rules) | pass |
| AC-RPT-004-04-01 | PRD-RPT-004 | node (API and rules) | pass |
| AC-RPT-004-05-01 | PRD-RPT-004 | node (API and rules) | pass |
| AC-RPT-005-01-01 | PRD-RPT-005 | node (API and rules) | pass |
| AC-RPT-005-01-02 | PRD-RPT-005 | node (API and rules) | pass |
| AC-RPT-005-01-03 | PRD-RPT-005 | node (API and rules) | pass |
| AC-RPT-005-01-04 | PRD-RPT-005 | node (API and rules) | pass |
| AC-RPT-005-01-05 | PRD-RPT-005 | node (API and rules) | pass |
| AC-RPT-006-01-01 | PRD-RPT-006 | node (API and rules) | pass |
| AC-RPT-006-01-02 | PRD-RPT-006 | node (API and rules) | pass |
| AC-RPT-006-02-01 | PRD-RPT-006 | node (API and rules) | pass |
| AC-RPT-006-02-02 | PRD-RPT-006 | node (API and rules) | pass |
| AC-RPT-006-03-01 | PRD-RPT-006 | node (API and rules) | pass |
| AC-RPT-007-01-01 | PRD-RPT-007 | node (API and rules) | pass |
| AC-RPT-007-01-02 | PRD-RPT-007 | node (API and rules) | pass |
| AC-RPT-007-01-03 | PRD-RPT-007 | node (API and rules) | pass |
| AC-RPT-008-01-01 | PRD-RPT-008 | node (API and rules) | pass |
| AC-RPT-008-01-02 | PRD-RPT-008 | node (API and rules) | pass |
| AC-RPT-008-01-03 | PRD-RPT-008 | node (API and rules) | pass |
| AC-RPT-008-01-04 | PRD-RPT-008 | node (API and rules) | pass |
| AC-RPT-009-01-01 | PRD-RPT-009 | node (API and rules) | pass |
| AC-RPT-009-01-02 | PRD-RPT-009 | node (API and rules) | pass |
| AC-RPT-009-01-03 | PRD-RPT-009 | node (API and rules) | pass |
| AC-RPT-009-01-04 | PRD-RPT-009 | node (API and rules) | pass |
| AC-RPT-010-01-01 | PRD-RPT-010 | node (API and rules) | pass |
| AC-RPT-010-02-01 | PRD-RPT-010 | node (API and rules) | pass |
| AC-RPT-010-03-01 | PRD-RPT-010 | node (API and rules) | pass |
| AC-RPT-010-04-01 | PRD-RPT-010 | node (API and rules) | pass |
| AC-RPT-010-05-01 | PRD-RPT-010 | node (API and rules) | pass |
| AC-RPT-011-01-01 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-01-02 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-02-01 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-02-02 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-03-01 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-04-01 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-05-01 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-06-01 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-011-07-01 | PRD-RPT-011 | node (API and rules) | pass |
| AC-RPT-012-01-01 | PRD-RPT-012 | node (API and rules) | pass |
| AC-RPT-012-02-01 | PRD-RPT-012 | node (API and rules) | pass |
| AC-SEC-001-01-01 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-01-02 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-01-03 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-01-04 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-02-01 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-02-02 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-03-01 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-03-02 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-04-01 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-001-04-02 | PRD-SEC-001 | node (API and rules) | pass |
| AC-SEC-002-01-01 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-01-02 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-01-03 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-02-01 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-03-01 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-03-02 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-04-01 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-04-02 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-04-03 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-04-04 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-04-05 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-002-04-06 | PRD-SEC-002 | node (API and rules) | pass |
| AC-SEC-003-01-01 | PRD-SEC-003 | node (API and rules) | pass |
| AC-SEC-003-01-02 | PRD-SEC-003 | node (API and rules) | pass |
| AC-SEC-003-01-03 | PRD-SEC-003 | node (API and rules) | pass |
| AC-SEC-003-02-01 | PRD-SEC-003 | node (API and rules) | pass |
| AC-SEC-004-01-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-01-02 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-01-03 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-01-04 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-01-05 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-01-06 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-02-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-02-02 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-02-03 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-03-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-03-02 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-04-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-04-02 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-05-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-05-02 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-05-03 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-06-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-06-02 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-07-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-004-08-01 | PRD-SEC-004 | node (API and rules) | pass |
| AC-SEC-005-01-01 | PRD-SEC-005 | node (API and rules) | pass |
| AC-SEC-005-01-02 | PRD-SEC-005 | node (API and rules) | pass |
| AC-SEC-005-02-01 | PRD-SEC-005 | node (API and rules) | pass |
| AC-SEC-006-01-01 | PRD-SEC-006 | node (API and rules) | pass |
| AC-SEC-006-01-02 | PRD-SEC-006 | node (API and rules) | pass |
| AC-SEC-006-01-03 | PRD-SEC-006 | node (API and rules) | pass |
| AC-SEC-007-01-01 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-01-02 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-01-03 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-01-04 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-02-01 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-03-01 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-04-01 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-04-02 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-04-03 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-007-05-01 | PRD-SEC-007 | node (API and rules) | pass |
| AC-SEC-008-01-01 | PRD-SEC-008 | node (API and rules) | pass |
| AC-SEC-008-01-02 | PRD-SEC-008 | node (API and rules) | pass |
| AC-SEC-008-01-03 | PRD-SEC-008 | node (API and rules) | pass |
| AC-SEC-008-02-01 | PRD-SEC-008 | node (API and rules) | pass |
| AC-SEC-008-02-02 | PRD-SEC-008 | node (API and rules) | pass |
| AC-SEC-008-02-03 | PRD-SEC-008 | node (API and rules) | pass |
| AC-SEC-008-02-04 | PRD-SEC-008 | node (API and rules) | pass |
| AC-SEC-009-01-01 | PRD-SEC-009 | node (API and rules) | pass |
| AC-SEC-009-01-02 | PRD-SEC-009 | node (API and rules) | pass |
| AC-SEC-009-02-01 | PRD-SEC-009 | node (API and rules) | pass |
| AC-SEC-010-01-01 | PRD-SEC-010 | node (API and rules) | pass |
| AC-SEC-010-01-02 | PRD-SEC-010 | node (API and rules) | pass |
| AC-SEC-010-01-03 | PRD-SEC-010 | node (API and rules) | pass |
| AC-SEC-010-02-01 | PRD-SEC-010 | node (API and rules) | pass |
| AC-SEC-010-02-02 | PRD-SEC-010 | node (API and rules) | pass |
| AC-SEC-011-01-01 | PRD-SEC-011 | node (API and rules) | pass |
| AC-SEC-011-02-01 | PRD-SEC-011 | node (API and rules) | pass |
| AC-SEC-011-03-01 | PRD-SEC-011 | node (API and rules) | pass |
| AC-SEC-011-03-02 | PRD-SEC-011 | node (API and rules) | pass |
| AC-SEC-012-01-01 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-01-02 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-01-03 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-02-01 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-03-01 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-03-02 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-04-01 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-05-01 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-012-06-01 | PRD-SEC-012 | node (API and rules) | pass |
| AC-SEC-013-01-01 | PRD-SEC-013 | node (API and rules) | pass |
| AC-SEC-013-01-02 | PRD-SEC-013 | node (API and rules) | pass |
| AC-SEC-013-01-03 | PRD-SEC-013 | node (API and rules) | pass |
| AC-SEC-013-01-04 | PRD-SEC-013 | node (API and rules) | pass |
| AC-SEC-013-01-05 | PRD-SEC-013 | node (API and rules) | pass |
| AC-SEC-014-01-01 | PRD-SEC-014 | node (API and rules) | pass |
| AC-SEC-014-02-01 | PRD-SEC-014 | node (API and rules) | pass |
| AC-SEC-014-02-02 | PRD-SEC-014 | node (API and rules) | pass |
| AC-SEC-014-02-03 | PRD-SEC-014 | node (API and rules) | pass |
| AC-SEC-014-02-04 | PRD-SEC-014 | node (API and rules) | pass |
| AC-SEC-014-02-05 | PRD-SEC-014 | node (API and rules) | pass |
| AC-SEC-015-01-01 | PRD-SEC-015 | node (API and rules) | pass |
| AC-SEC-015-01-02 | PRD-SEC-015 | node (API and rules) | pass |
| AC-SEL-001-01-01 | PRD-SEL-001 | node (API and rules) | pass |
| AC-SEL-001-01-02 | PRD-SEL-001 | node (API and rules) | pass |
| AC-SEL-001-01-03 | PRD-SEL-001 | node (API and rules) | pass |
| AC-SEL-001-01-04 | PRD-SEL-001 | node (API and rules) | pass |
| AC-SEL-001-01-05 | PRD-SEL-001 | node (API and rules) | pass |
| AC-SEL-001-02-01 | PRD-SEL-001 | node (API and rules) | pass |
| AC-SEL-002-01-01 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-01-02 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-01-03 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-01-04 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-01-05 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-02-01 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-02-02 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-03-01 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-04-01 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-002-04-02 | PRD-SEL-002 | node (API and rules) | pass |
| AC-SEL-003-01-01 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-01-02 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-01-03 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-01-04 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-01-05 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-01-06 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-01-07 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-01-08 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-02-01 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-02-02 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-02-03 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-03-01 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-03-02 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-03-03 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-003-04-01 | PRD-SEL-003 | node (API and rules) | pass |
| AC-SEL-004-01-01 | PRD-SEL-004 | node (API and rules) | pass |
| AC-SEL-004-01-02 | PRD-SEL-004 | node (API and rules) | pass |
| AC-SEL-004-01-03 | PRD-SEL-004 | node (API and rules) | pass |
| AC-SEL-004-01-04 | PRD-SEL-004 | node (API and rules) | pass |
| AC-SEL-004-02-01 | PRD-SEL-004 | node (API and rules) | pass |
| AC-SEL-004-02-02 | PRD-SEL-004 | node (API and rules) | pass |
| AC-SEL-005-01-01 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-005-01-02 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-005-02-01 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-005-02-02 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-005-03-01 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-005-03-02 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-005-03-03 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-005-03-04 | PRD-SEL-005 | node (API and rules) | pass |
| AC-SEL-006-01-01 | PRD-SEL-006 | node (API and rules) | pass |
| AC-SEL-006-01-02 | PRD-SEL-006 | node (API and rules) | pass |
| AC-SEL-006-01-03 | PRD-SEL-006 | node (API and rules) | pass |
| AC-SEL-006-01-04 | PRD-SEL-006 | node (API and rules) | pass |
| AC-SEL-006-01-05 | PRD-SEL-006 | node (API and rules) | pass |
| AC-SEL-007-01-01 | PRD-SEL-007 | node (API and rules) | pass |
| AC-SEL-007-01-02 | PRD-SEL-007 | node (API and rules) | pass |
| AC-SEL-007-02-01 | PRD-SEL-007 | node (API and rules) | pass |
| AC-SEL-007-02-02 | PRD-SEL-007 | node (API and rules) | pass |
| AC-SEL-007-02-03 | PRD-SEL-007 | node (API and rules) | pass |
| AC-SEL-007-02-04 | PRD-SEL-007 | node (API and rules) | pass |
| AC-SEL-007-02-05 | PRD-SEL-007 | node (API and rules) | pass |
| AC-SEL-008-01-01 | PRD-SEL-008 | node (API and rules) | pass |
| AC-SEL-008-01-02 | PRD-SEL-008 | node (API and rules) | pass |
| AC-SEL-008-01-03 | PRD-SEL-008 | node (API and rules) | pass |
| AC-SEL-009-01-01 | PRD-SEL-009 | node (API and rules) | pass |
| AC-SEL-009-01-02 | PRD-SEL-009 | node (API and rules) | pass |
| AC-SEL-009-01-03 | PRD-SEL-009 | node (API and rules) | pass |
| AC-SEL-009-01-04 | PRD-SEL-009 | node (API and rules) | pass |
| AC-SEL-009-01-05 | PRD-SEL-009 | node (API and rules) | pass |
| AC-SEL-010-01-01 | PRD-SEL-010 | node (API and rules) | pass |
| AC-SEL-010-01-02 | PRD-SEL-010 | node (API and rules) | pass |
| AC-SEL-011-01-01 | PRD-SEL-011 | node (API and rules) | pass |
| AC-SEL-011-01-02 | PRD-SEL-011 | node (API and rules) | pass |
| AC-SEL-011-02-01 | PRD-SEL-011 | node (API and rules) | pass |
| AC-SEL-011-02-02 | PRD-SEL-011 | node (API and rules) | pass |
| AC-SEL-011-02-03 | PRD-SEL-011 | node (API and rules) | pass |
| AC-SEL-011-02-04 | PRD-SEL-011 | node (API and rules) | pass |
| AC-SEL-012-01-01 | PRD-SEL-012 | node (API and rules) | pass |
| AC-SEL-012-01-02 | PRD-SEL-012 | node (API and rules) | pass |
| AC-SEL-012-01-03 | PRD-SEL-012 | node (API and rules) | pass |
| AC-SEL-012-02-01 | PRD-SEL-012 | node (API and rules) | pass |
| AC-SEL-012-02-02 | PRD-SEL-012 | node (API and rules) | pass |
| AC-SEL-013-01-01 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-01-02 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-01-03 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-02-01 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-02-02 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-02-03 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-02-04 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-02-05 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-013-02-06 | PRD-SEL-013 | node (API and rules) | pass |
| AC-SEL-014-01-01 | PRD-SEL-014 | node (API and rules) | pass |
| AC-SEL-014-01-02 | PRD-SEL-014 | node (API and rules) | pass |
| AC-SEL-014-02-01 | PRD-SEL-014 | node (API and rules) | pass |
| AC-SEL-014-02-02 | PRD-SEL-014 | node (API and rules) | pass |
| AC-SEL-015-01-01 | PRD-SEL-015 | node (API and rules) | pass |
| AC-SEL-015-01-02 | PRD-SEL-015 | node (API and rules) | pass |
| AC-SEL-015-01-03 | PRD-SEL-015 | node (API and rules) | pass |
| AC-SEL-015-02-01 | PRD-SEL-015 | node (API and rules) | pass |
| AC-SEL-015-02-02 | PRD-SEL-015 | node (API and rules) | pass |
| AC-SEL-016-01-01 | PRD-SEL-016 | node (API and rules) | pass |
| AC-SEL-016-01-02 | PRD-SEL-016 | node (API and rules) | pass |
| AC-SEL-016-01-03 | PRD-SEL-016 | node (API and rules) | pass |
| AC-SEL-016-01-04 | PRD-SEL-016 | node (API and rules) | pass |
| AC-SEL-016-02-01 | PRD-SEL-016 | node (API and rules) | pass |
| AC-SEL-016-02-02 | PRD-SEL-016 | node (API and rules) | pass |
| AC-SEL-017-01-01 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-01-02 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-01-03 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-01-04 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-01-05 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-01-06 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-01-07 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-01-08 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-02-01 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-02-02 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-02-03 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-02-04 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-02-05 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-03-01 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-017-03-02 | PRD-SEL-017 | node (API and rules) | pass |
| AC-SEL-018-01-01 | PRD-SEL-018 | node (API and rules) | pass |
| AC-SEL-018-01-02 | PRD-SEL-018 | node (API and rules) | pass |
| AC-SEL-018-02-01 | PRD-SEL-018 | node (API and rules) | pass |
| AC-SEL-018-02-02 | PRD-SEL-018 | node (API and rules) | pass |
| AC-SEL-019-01-01 | PRD-SEL-019 | node (API and rules) | pass |
| AC-SEL-019-01-02 | PRD-SEL-019 | node (API and rules) | pass |
| AC-SEL-019-01-03 | PRD-SEL-019 | node (API and rules) | pass |
| AC-SEL-019-01-04 | PRD-SEL-019 | node (API and rules) | pass |
| AC-SEL-019-01-05 | PRD-SEL-019 | node (API and rules) | pass |
| AC-SEL-020-01-01 | PRD-SEL-020 | node (API and rules) | pass |
| AC-SEL-020-01-02 | PRD-SEL-020 | node (API and rules) | pass |
| AC-SEL-020-01-03 | PRD-SEL-020 | node (API and rules) | pass |
| AC-SEL-020-01-04 | PRD-SEL-020 | node (API and rules) | pass |
| AC-SEL-021-01-01 | PRD-SEL-021 | node (API and rules) | pass |
| AC-SEL-021-01-02 | PRD-SEL-021 | node (API and rules) | pass |
| AC-SEL-022-01-01 | PRD-SEL-022 | node (API and rules) | pass |
| AC-SEL-022-01-02 | PRD-SEL-022 | node (API and rules) | pass |
| AC-SEL-023-01-01 | PRD-SEL-023 | node (API and rules) | pass |
| AC-SEL-023-02-01 | PRD-SEL-023 | node (API and rules) | pass |
| AC-SEL-023-02-02 | PRD-SEL-023 | node (API and rules) | pass |
| AC-SEL-024-01-01 | PRD-SEL-024 | node (API and rules) | pass |
| AC-SEL-024-01-02 | PRD-SEL-024 | node (API and rules) | pass |
| AC-SEL-024-01-03 | PRD-SEL-024 | node (API and rules) | pass |
| AC-SEL-024-01-04 | PRD-SEL-024 | node (API and rules) | pass |
| AC-SEL-024-02-01 | PRD-SEL-024 | node (API and rules) | pass |
| AC-SEL-025-01-01 | PRD-SEL-025 | node (API and rules) | pass |
| AC-SEL-025-01-02 | PRD-SEL-025 | node (API and rules) | pass |
| AC-SEL-025-01-03 | PRD-SEL-025 | node (API and rules) | pass |
| AC-SEL-025-01-04 | PRD-SEL-025 | node (API and rules) | pass |
| AC-SEL-025-02-01 | PRD-SEL-025 | node (API and rules) | pass |
| AC-SEL-025-02-02 | PRD-SEL-025 | node (API and rules) | pass |
| AC-SRC-001-01-01 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-01-02 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-01-03 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-01-04 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-01-05 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-01-06 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-01 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-02 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-03 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-04 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-05 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-06 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-07 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-02-08 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-03-01 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-001-04-01 | PRD-SRC-001 | node (API and rules) | pass |
| AC-SRC-002-01-01 | PRD-SRC-002 | node (API and rules) | pass |
| AC-SRC-002-01-02 | PRD-SRC-002 | node (API and rules) | pass |
| AC-SRC-002-01-03 | PRD-SRC-002 | node (API and rules) | pass |
| AC-SRC-002-01-04 | PRD-SRC-002 | node (API and rules) | pass |
| AC-SRC-002-01-05 | PRD-SRC-002 | node (API and rules) | pass |
| AC-SRC-003-01-01 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-003-01-02 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-003-01-03 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-003-01-04 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-003-02-01 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-003-03-01 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-003-04-01 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-003-04-02 | PRD-SRC-003 | node (API and rules) | pass |
| AC-SRC-004-01-01 | PRD-SRC-004 | node (API and rules) | pass |
| AC-SRC-004-02-01 | PRD-SRC-004 | node (API and rules) | pass |
| AC-SRC-004-02-02 | PRD-SRC-004 | node (API and rules) | pass |
| AC-SRC-004-03-01 | PRD-SRC-004 | node (API and rules) | pass |
| AC-SRC-004-04-01 | PRD-SRC-004 | node (API and rules) | pass |
| AC-SRC-004-04-02 | PRD-SRC-004 | node (API and rules) | pass |
| AC-SRC-005-01-01 | PRD-SRC-005 | node (API and rules) | pass |
| AC-SRC-005-01-02 | PRD-SRC-005 | node (API and rules) | pass |
| AC-SRC-005-01-03 | PRD-SRC-005 | node (API and rules) | pass |
| AC-SRC-005-01-04 | PRD-SRC-005 | node (API and rules) | pass |
| AC-SRC-005-01-05 | PRD-SRC-005 | node (API and rules) | pass |
| AC-SRC-006-01-01 | PRD-SRC-006 | node (API and rules) | pass |
| AC-SRC-006-01-02 | PRD-SRC-006 | node (API and rules) | pass |
| AC-SRC-006-01-03 | PRD-SRC-006 | node (API and rules) | pass |
| AC-SRC-006-01-04 | PRD-SRC-006 | node (API and rules) | pass |
| AC-SRC-006-02-01 | PRD-SRC-006 | node (API and rules) | pass |
| AC-SRC-007-01-01 | PRD-SRC-007 | node (API and rules) | pass |
| AC-SRC-007-01-02 | PRD-SRC-007 | node (API and rules) | pass |
| AC-SRC-007-01-03 | PRD-SRC-007 | node (API and rules) | pass |
| AC-SRC-007-02-01 | PRD-SRC-007 | node (API and rules) | pass |
| AC-SRC-007-03-01 | PRD-SRC-007 | node (API and rules) | pass |
| AC-SRC-007-04-01 | PRD-SRC-007 | node (API and rules) | pass |
| AC-SRC-008-01-01 | PRD-SRC-008 | node (API and rules) | pass |
| AC-SRC-008-01-02 | PRD-SRC-008 | node (API and rules) | pass |
| AC-SRC-008-01-03 | PRD-SRC-008 | node (API and rules) | pass |
| AC-SRC-008-01-04 | PRD-SRC-008 | node (API and rules) | pass |
| AC-SRC-008-01-05 | PRD-SRC-008 | node (API and rules) | pass |
| AC-SRC-008-01-06 | PRD-SRC-008 | node (API and rules) | pass |
| AC-SRC-009-01-01 | PRD-SRC-009 | node (API and rules) | pass |
| AC-SRC-009-01-02 | PRD-SRC-009 | node (API and rules) | pass |
| AC-SRC-009-01-03 | PRD-SRC-009 | node (API and rules) | pass |
| AC-SRC-009-01-04 | PRD-SRC-009 | node (API and rules) | pass |
| AC-SRC-009-02-01 | PRD-SRC-009 | node (API and rules) | pass |
| AC-SRC-009-02-02 | PRD-SRC-009 | node (API and rules) | pass |
| AC-SRC-010-01-01 | PRD-SRC-010 | node (API and rules) | pass |
| AC-SRC-010-01-02 | PRD-SRC-010 | node (API and rules) | pass |
| AC-SRC-010-01-03 | PRD-SRC-010 | node (API and rules) | pass |
| AC-SRC-010-01-04 | PRD-SRC-010 | node (API and rules) | pass |
| AC-SRC-011-01-01 | PRD-SRC-011 | node (API and rules) | pass |
| AC-SRC-011-01-02 | PRD-SRC-011 | node (API and rules) | pass |
| AC-SRC-011-01-03 | PRD-SRC-011 | node (API and rules) | pass |
| AC-SRC-011-02-01 | PRD-SRC-011 | node (API and rules) | pass |
| AC-SRC-011-02-02 | PRD-SRC-011 | node (API and rules) | pass |
| AC-SRC-012-01-01 | PRD-SRC-012 | node (API and rules) | pass |
| AC-SRC-012-01-02 | PRD-SRC-012 | node (API and rules) | pass |
| AC-SRC-012-01-03 | PRD-SRC-012 | node (API and rules) | pass |
| AC-SRC-012-01-04 | PRD-SRC-012 | node (API and rules) | pass |
| AC-SRC-012-01-05 | PRD-SRC-012 | node (API and rules) | pass |
| AC-SRC-012-01-06 | PRD-SRC-012 | node (API and rules) | pass |
| AC-SRC-013-01-01 | PRD-SRC-013 | node (API and rules) | pass |
| AC-SRC-013-01-02 | PRD-SRC-013 | node (API and rules) | pass |
| AC-SRC-014-01-01 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-02 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-03 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-04 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-05 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-06 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-07 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-08 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-01-09 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-02-01 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-03-01 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-014-03-02 | PRD-SRC-014 | node (API and rules) | pass |
| AC-SRC-015-01-01 | PRD-SRC-015 | node (API and rules) | pass |
| AC-SRC-015-01-02 | PRD-SRC-015 | node (API and rules) | pass |
| AC-SRC-015-01-03 | PRD-SRC-015 | node (API and rules) | pass |
| AC-SRC-015-02-01 | PRD-SRC-015 | node (API and rules) | pass |
| AC-SRC-016-01-01 | PRD-SRC-016 | node (API and rules) | pass |
| AC-SRC-016-01-02 | PRD-SRC-016 | node (API and rules) | pass |
| AC-SRC-016-01-03 | PRD-SRC-016 | node (API and rules) | pass |
| AC-SRC-016-02-01 | PRD-SRC-016 | node (API and rules) | pass |
| AC-SRC-016-02-02 | PRD-SRC-016 | node (API and rules) | pass |
| AC-SRC-016-02-03 | PRD-SRC-016 | node (API and rules) | pass |
| AC-SRC-017-01-01 | PRD-SRC-017 | node (API and rules) | pass |
| AC-SRC-017-01-02 | PRD-SRC-017 | node (API and rules) | pass |
| AC-SRC-017-01-03 | PRD-SRC-017 | node (API and rules) | pass |
| AC-SRC-017-02-01 | PRD-SRC-017 | node (API and rules) | pass |
| AC-SRC-018-01-01 | PRD-SRC-018 | node (API and rules) | pass |
| AC-SRC-018-01-02 | PRD-SRC-018 | node (API and rules) | pass |
| AC-SRC-018-01-03 | PRD-SRC-018 | node (API and rules) | pass |
| AC-SRC-018-01-04 | PRD-SRC-018 | node (API and rules) | pass |
| AC-SRC-018-01-05 | PRD-SRC-018 | node (API and rules) | pass |
| AC-SRC-019-01-01 | PRD-SRC-019 | node (API and rules) | pass |
| AC-SRC-019-01-02 | PRD-SRC-019 | node (API and rules) | pass |
| AC-SRC-019-01-03 | PRD-SRC-019 | node (API and rules) | pass |
| AC-SRC-019-01-04 | PRD-SRC-019 | node (API and rules) | pass |
| AC-SRC-019-01-05 | PRD-SRC-019 | node (API and rules) | pass |
| AC-SRC-019-01-06 | PRD-SRC-019 | node (API and rules) | pass |
| AC-SRC-019-01-07 | PRD-SRC-019 | node (API and rules) | pass |
| AC-SRC-020-01-01 | PRD-SRC-020 | node (API and rules) | pass |
| AC-SRC-020-01-02 | PRD-SRC-020 | node (API and rules) | pass |
| AC-SRC-020-01-03 | PRD-SRC-020 | node (API and rules) | pass |
| AC-SRC-021-01-01 | PRD-SRC-021 | node (API and rules) | pass |
| AC-SRC-021-01-02 | PRD-SRC-021 | node (API and rules) | pass |
| AC-SRC-021-01-03 | PRD-SRC-021 | node (API and rules) | pass |
| AC-SRC-021-01-04 | PRD-SRC-021 | node (API and rules) | pass |
| AC-SRC-022-01-01 | PRD-SRC-022 | node (API and rules) | pass |
| AC-SRC-022-01-02 | PRD-SRC-022 | node (API and rules) | pass |
| AC-SRC-022-01-03 | PRD-SRC-022 | node (API and rules) | pass |
| AC-SRC-022-01-04 | PRD-SRC-022 | node (API and rules) | pass |
| AC-SRC-023-01-01 | PRD-SRC-023 | node (API and rules) | pass |
| AC-SRC-023-01-02 | PRD-SRC-023 | node (API and rules) | pass |
| AC-SRC-023-01-03 | PRD-SRC-023 | node (API and rules) | pass |
| AC-SRC-023-01-04 | PRD-SRC-023 | node (API and rules) | pass |
| AC-SRC-024-01-01 | PRD-SRC-024 | node (API and rules) | pass |
| AC-SRC-024-01-02 | PRD-SRC-024 | node (API and rules) | pass |
| AC-SRC-024-01-03 | PRD-SRC-024 | node (API and rules) | pass |
| AC-SRC-024-01-04 | PRD-SRC-024 | node (API and rules) | pass |
| AC-SRC-025-01-01 | PRD-SRC-025 | node (API and rules) | pass |
| AC-SRC-025-01-02 | PRD-SRC-025 | node (API and rules) | pass |
| AC-SRC-025-01-03 | PRD-SRC-025 | node (API and rules) | pass |
| AC-SRC-026-01-01 | PRD-SRC-026 | node (API and rules) | pass |
| AC-SRC-026-01-02 | PRD-SRC-026 | node (API and rules) | pass |
| AC-SRC-026-01-03 | PRD-SRC-026 | node (API and rules) | pass |
| AC-SRC-026-01-04 | PRD-SRC-026 | node (API and rules) | pass |
| AC-SRC-027-01-01 | PRD-SRC-027 | node (API and rules) | pass |
| AC-SRC-027-01-02 | PRD-SRC-027 | node (API and rules) | pass |
| AC-SRC-027-01-03 | PRD-SRC-027 | node (API and rules) | pass |
| AC-SRC-027-01-04 | PRD-SRC-027 | node (API and rules) | pass |
| AC-SRC-027-01-05 | PRD-SRC-027 | node (API and rules) | pass |
| AC-SVC-001-01-01 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-001-02-01 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-001-03-01 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-001-03-02 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-001-04-01 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-001-05-01 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-001-05-02 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-001-05-03 | PRD-SVC-001 | node (API and rules) | pass |
| AC-SVC-002-01-01 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-002-02-01 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-002-02-02 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-002-03-01 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-002-03-02 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-002-04-01 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-002-04-02 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-002-05-01 | PRD-SVC-002 | node (API and rules) | pass |
| AC-SVC-003-01-01 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-01-02 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-02-01 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-02-02 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-02-03 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-03-01 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-03-02 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-04-01 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-003-05-01 | PRD-SVC-003 | node (API and rules) | pass |
| AC-SVC-004-01-01 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-004-02-01 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-004-02-02 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-004-02-03 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-004-03-01 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-004-03-02 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-004-03-03 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-004-04-01 | PRD-SVC-004 | node (API and rules) | pass |
| AC-SVC-005-01-01 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-01-02 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-01-03 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-01-04 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-02-01 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-02-02 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-03-01 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-03-02 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-04-01 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-04-02 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-04-03 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-04-04 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-005-05-01 | PRD-SVC-005 | node (API and rules) | pass |
| AC-SVC-006-01-01 | PRD-SVC-006 | node (API and rules) | pass |
| AC-SVC-006-01-02 | PRD-SVC-006 | node (API and rules) | pass |
| AC-SVC-006-02-01 | PRD-SVC-006 | node (API and rules) | pass |
| AC-SVC-006-03-01 | PRD-SVC-006 | node (API and rules) | pass |
| AC-SVC-006-03-02 | PRD-SVC-006 | node (API and rules) | pass |
| AC-SVC-007-01-01 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-007-01-02 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-007-02-01 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-007-02-02 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-007-02-03 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-007-02-04 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-007-03-01 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-007-04-01 | PRD-SVC-007 | node (API and rules) | pass |
| AC-SVC-008-01-01 | PRD-SVC-008 | node (API and rules) | pass |
| AC-SVC-008-01-02 | PRD-SVC-008 | node (API and rules) | pass |
| AC-SVC-008-02-01 | PRD-SVC-008 | node (API and rules) | pass |
| AC-SVC-008-02-02 | PRD-SVC-008 | node (API and rules) | pass |
| AC-SVC-008-03-01 | PRD-SVC-008 | node (API and rules) | pass |
| AC-SVC-009-01-01 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-009-01-02 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-009-01-03 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-009-01-04 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-009-02-01 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-009-02-02 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-009-02-03 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-009-03-01 | PRD-SVC-009 | node (API and rules) | pass |
| AC-SVC-010-01-01 | PRD-SVC-010 | node (API and rules) | pass |
| AC-SVC-010-01-02 | PRD-SVC-010 | node (API and rules) | pass |
| AC-SVC-010-01-03 | PRD-SVC-010 | node (API and rules) | pass |
| AC-SVC-010-02-01 | PRD-SVC-010 | node (API and rules) | pass |
| AC-SVC-010-02-02 | PRD-SVC-010 | node (API and rules) | pass |
| AC-SVC-011-01-01 | PRD-SVC-011 | node (API and rules) | pass |
| AC-SVC-011-01-02 | PRD-SVC-011 | node (API and rules) | pass |
| AC-SVC-011-02-01 | PRD-SVC-011 | node (API and rules) | pass |
| AC-SVC-011-02-02 | PRD-SVC-011 | node (API and rules) | pass |
| AC-SVC-011-02-03 | PRD-SVC-011 | node (API and rules) | pass |
| AC-SVC-011-02-04 | PRD-SVC-011 | node (API and rules) | pass |
| AC-SVC-011-03-01 | PRD-SVC-011 | node (API and rules) | pass |
| AC-SVC-012-01-01 | PRD-SVC-012 | node (API and rules) | pass |
| AC-SVC-012-01-02 | PRD-SVC-012 | node (API and rules) | pass |
| AC-SVC-012-01-03 | PRD-SVC-012 | node (API and rules) | pass |
| AC-SVC-012-01-04 | PRD-SVC-012 | node (API and rules) | pass |
| AC-SVC-012-01-05 | PRD-SVC-012 | node (API and rules) | pass |
| AC-TRK-001-01-01 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-01-02 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-01-03 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-01-04 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-01-05 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-02-01 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-02-02 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-03-01 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-03-02 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-04-01 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-001-04-02 | PRD-TRK-001 | node (API and rules) | pass |
| AC-TRK-002-01-01 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-01-02 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-01-03 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-01-04 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-01-05 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-01-06 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-01-07 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-01-08 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-02-01 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-02-02 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-03-01 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-03-02 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-03-03 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-04-01 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-002-05-01 | PRD-TRK-002 | node (API and rules) | pass |
| AC-TRK-003-01-01 | PRD-TRK-003 | node (API and rules) | pass |
| AC-TRK-003-01-02 | PRD-TRK-003 | node (API and rules) | pass |
| AC-TRK-003-02-01 | PRD-TRK-003 | node (API and rules) | pass |
| AC-TRK-003-03-01 | PRD-TRK-003 | node (API and rules) | pass |
| AC-TRK-003-03-02 | PRD-TRK-003 | node (API and rules) | pass |
| AC-TRK-003-03-03 | PRD-TRK-003 | node (API and rules) | pass |
| AC-TRK-004-01-01 | PRD-TRK-004 | node (API and rules) | pass |
| AC-TRK-004-01-02 | PRD-TRK-004 | node (API and rules) | pass |
| AC-TRK-004-01-03 | PRD-TRK-004 | node (API and rules) | pass |
| AC-TRK-004-02-01 | PRD-TRK-004 | node (API and rules) | pass |
| AC-TRK-004-02-02 | PRD-TRK-004 | node (API and rules) | pass |
| AC-TRK-004-03-01 | PRD-TRK-004 | node (API and rules) | pass |
| AC-TRK-005-01-01 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-01-02 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-01-03 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-01-04 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-01-05 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-01-06 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-01-07 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-01-08 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-02-01 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-02-02 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-03-01 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-04-01 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-04-02 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-04-03 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-04-04 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-05-01 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-005-05-02 | PRD-TRK-005 | node (API and rules) | pass |
| AC-TRK-006-01-01 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-02 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-03 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-04 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-05 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-06 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-07 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-08 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-09 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-01-10 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-02-01 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-03-01 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-03-02 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-03-03 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-04-01 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-006-04-02 | PRD-TRK-006 | node (API and rules) | pass |
| AC-TRK-007-01-01 | PRD-TRK-007 | node (API and rules) | pass |
| AC-TRK-007-01-02 | PRD-TRK-007 | node (API and rules) | pass |
| AC-TRK-007-01-03 | PRD-TRK-007 | node (API and rules) | pass |
| AC-TRK-007-01-04 | PRD-TRK-007 | node (API and rules) | pass |
| AC-TRK-007-01-05 | PRD-TRK-007 | node (API and rules) | pass |
| AC-TRK-007-01-06 | PRD-TRK-007 | node (API and rules) | pass |
| AC-TRK-007-02-01 | PRD-TRK-007 | node (API and rules) | pass |
| AC-TRK-008-01-01 | PRD-TRK-008 | node (API and rules) | pass |
| AC-TRK-008-01-02 | PRD-TRK-008 | node (API and rules) | pass |
| AC-TRK-008-01-03 | PRD-TRK-008 | node (API and rules) | pass |
| AC-TRK-009-01-01 | PRD-TRK-009 | node (API and rules) | pass |
| AC-TRK-009-01-02 | PRD-TRK-009 | node (API and rules) | pass |
| AC-TRK-009-01-03 | PRD-TRK-009 | node (API and rules) | pass |
| AC-TRK-009-02-01 | PRD-TRK-009 | node (API and rules) | pass |
| AC-TRK-009-02-02 | PRD-TRK-009 | node (API and rules) | pass |
| AC-TRK-010-01-01 | PRD-TRK-010 | node (API and rules) | pass |
| AC-TRK-010-01-02 | PRD-TRK-010 | node (API and rules) | pass |
| AC-TRK-010-02-01 | PRD-TRK-010 | node (API and rules) | pass |
| AC-TRK-011-01-01 | PRD-TRK-011 | node (API and rules) | pass |
| AC-TRK-011-01-02 | PRD-TRK-011 | node (API and rules) | pass |
| AC-TRK-011-01-03 | PRD-TRK-011 | node (API and rules) | pass |
| AC-TRK-012-01-01 | PRD-TRK-012 | node (API and rules) | pass |
| AC-TRK-012-01-02 | PRD-TRK-012 | node (API and rules) | pass |
| AC-TRK-012-01-03 | PRD-TRK-012 | node (API and rules) | pass |
| AC-TRK-012-01-04 | PRD-TRK-012 | node (API and rules) | pass |
| AC-TRK-012-02-01 | PRD-TRK-012 | node (API and rules) | pass |
| AC-TRK-012-03-01 | PRD-TRK-012 | node (API and rules) | pass |
| AC-TRK-012-04-01 | PRD-TRK-012 | node (API and rules) | pass |
| AC-TRK-012-04-02 | PRD-TRK-012 | node (API and rules) | pass |

## 5. Features held by an open decision (100 features, 24 decisions)

Each is built as the PRD's Proposed option (P-1). The label "Prototype default - decision <ID>
pending" is on the feature's registry entry and in `trace/trace.json`, and the page shell renders
it from the registries on every route paired with a §11.1 screen row in
`packages/web/src/ui/nop/screen-map.js`. A route that is not paired does not show the label:
`npm run check` prints how many of the 274 rows are paired, and
`docs/prototype/comparative-analysis.md` lists the rows that are not.

| Decision | Features held | Type | Owner |
|---|---|---|---|
| FG-06 | 22 | a — scope | Malawi Post |
| PH-INF | 18 | a — scope | Product Owner / KTDA / Malawi Post |
| M-19 | 1 | a — scope | Malawi Post |
| K-01 | 1 | a — scope | User / KTDA |
| WF-ENG | 22 | b — build approach | Architecture |
| PO-REC-v8 | 11 | a — scope | Product Owner |
| PAY-DIRECT / LIC-01 | 8 | a — scope | Product Owner / legal |
| E-INV | 4 | a — scope | KTDA / Malawi Post |
| K-08 | 1 | c — counterpart | KTDA |
| C-FX | 1 | c — counterpart | KTDA |
| T-MISS | 10 | d — client content | Malawi Post (content) |
| F-CAT-B | 1 | b — build approach | Architecture |
| API-01 | 2 | b — build approach | Tech lead |
| UOM-01 | 1 | b — build approach | KTDA / Product Owner |
| WAL-01 | 1 | b — build approach | Malawi Post / Product Owner |
| PAID-STUB | 18 | b — build approach | Tech lead / Product Owner |
| DP-01 | 2 | c — counterpart | KTDA / Malawi Post |
| C-SIZE | 1 | c — counterpart | Malawi Post |
| CALLOFF-PLACE | 1 | b — build approach | Tech lead |
| API-GW | 3 | b — build approach | Tech lead |
| DOC-LIB | 12 | b — build approach | Tech lead |
| KG-04 | 1 | c — counterpart | KTDA |
| MG-03 | 1 | c — counterpart | Malawi Post |
| MG-09 | 1 | c — counterpart | Malawi Post |

## 6. Every feature

| Feature | Name | Area | Phase | Wave | State | ACs | Tested | Decision |
|---|---|---|---|---|---|---|---|---|
| PRD-PLT-001 | Client instance provisioning | PLT | P1 | 1 | built | 10 | 10 | - |
| PRD-PLT-002 | Client data isolation | PLT | P1 | 1 | built | 5 | 5 | F-CAT-B |
| PRD-PLT-003 | Configuration packs | PLT | P1 | 1 | built | 19 | 19 | - |
| PRD-PLT-004 | Settings change control | PLT | P1 | 1 | built | 17 | 17 | WF-ENG |
| PRD-PLT-005 | Configuration export, import and promotion | PLT | P1 | 1 | built | 7 | 7 | - |
| PRD-PLT-006 | Branding and theme | PLT | P1 | 1 | built | 4 | 4 | - |
| PRD-PLT-007 | Custom domain and SSL | PLT | P1 | 1 | built | 3 | 3 | - |
| PRD-PLT-008 | Email sender identity | PLT | P1 | 1 | built | 3 | 3 | - |
| PRD-PLT-009 | Languages and language packs | PLT | P1 | 1 | built | 5 | 5 | - |
| PRD-PLT-010 | Currencies and exchange rates | PLT | P1 | 1 | built | 4 | 4 | - |
| PRD-PLT-011 | Time zone and formats | PLT | P1 | 1 | built | 2 | 2 | - |
| PRD-PLT-012 | Fiscal calendar for reporting | PLT | P2 | 1 | built | 2 | 2 | - |
| PRD-PLT-013 | Multi-store (B2B and B2C storefronts) | PLT | P1 | 1 | built | 5 | 5 | - |
| PRD-PLT-014 | Instance health and SLA monitoring | PLT | P1 | 1 | built | 5 | 5 | - |
| PRD-PLT-015 | Scalable, open architecture | PLT | P1 | 1 | built | 6 | 6 | - |
| PRD-PLT-016 | Backup and disaster recovery | PLT | P1 | 1 | built | 4 | 4 | - |
| PRD-PLT-017 | Responsive storefront | PLT | P1 | 1 | built | 3 | 3 | - |
| PRD-PLT-018 | Accessibility | PLT | P1 | 1 | built | 3 | 3 | - |
| PRD-PLT-019 | Contextual help and guided tours | PLT | P1 | 1 | built | 4 | 4 | - |
| PRD-PLT-020 | Data retention and archival | PLT | P1 | 1 | built | 11 | 11 | - |
| PRD-PLT-021 | Product release and upgrade management | PLT | P1 | 1 | built | 7 | 7 | - |
| PRD-PLT-022 | Feature and module registry | PLT | P1 | 1 | built | 6 | 6 | - |
| PRD-PLT-023 | Client data migration toolkit | PLT | P1 | 1 | built | 6 | 6 | - |
| PRD-PLT-024 | Exchange-rate provider framework | PLT | P1 | 1 | built | 3 | 3 | - |
| PRD-PLT-025 | Translation management | PLT | P1 | 1 | built | 7 | 7 | - |
| PRD-PLT-026 | Hosting profile and sizing NFR | PLT | P1 | 1 | built | 2 | 2 | C-SIZE |
| PRD-PLT-027 | Data consistency safeguards | PLT | P2 | 1 | built | 5 | 5 | - |
| PRD-IAM-001 | Customer registration and login | IAM | P1 | 1 | built | 11 | 11 | - |
| PRD-IAM-002 | Mobile-number identity with OTP | IAM | P1 | 1 | built | 20 | 20 | - |
| PRD-IAM-003 | Password policy, lockout and recovery | IAM | P1 | 1 | built | 10 | 10 | - |
| PRD-IAM-004 | Multi-factor authentication by role | IAM | P1 | 1 | built | 10 | 10 | - |
| PRD-IAM-005 | Single sign-on for staff and B2B buyers | IAM | P2 | 1 | built | 6 | 6 | - |
| PRD-IAM-006 | Session management | IAM | P1 | 1 | built | 7 | 7 | - |
| PRD-IAM-007 | Roles and permissions | IAM | P1 | 1 | built | 13 | 13 | - |
| PRD-IAM-008 | Scoped permissions | IAM | P1 | 1 | built | 8 | 8 | - |
| PRD-IAM-009 | Permission delegation | IAM | P2 | 1 | built | 7 | 7 | - |
| PRD-IAM-010 | User administration console | IAM | P1 | 1 | built | 11 | 11 | - |
| PRD-IAM-011 | Staff invitation and access reviews | IAM | P1 | 1 | built | 7 | 7 | - |
| PRD-IAM-012 | Authentication audit and suspicious-login detection | IAM | P1 | 1 | built | 8 | 8 | - |
| PRD-IAM-013 | Passwordless and biometric login | IAM | P2 | 1 | built | 4 | 4 | - |
| PRD-IAM-014 | Customer profile and address book | IAM | P1 | 1 | built | 5 | 5 | - |
| PRD-IAM-015 | Pickup preference and preferred channel | IAM | P1 | 1 | built | 4 | 4 | - |
| PRD-IAM-016 | Terms acceptance with versioning | IAM | P1 | 1 | built | 9 | 9 | - |
| PRD-IAM-017 | Privacy rights | IAM | P1 | 1 | built | 13 | 13 | - |
| PRD-IAM-018 | Account activity history | IAM | P1 | 1 | built | 4 | 4 | - |
| PRD-IAM-019 | Account synchronisation with core systems | IAM | P1 | 1 | built | 4 | 4 | - |
| PRD-IAM-020 | Identity verification adapter framework | IAM | P1 | 1 | built | 6 | 6 | - |
| PRD-IAM-021 | Customer transaction history | IAM | P1 | 1 | built | 6 | 6 | - |
| PRD-IAM-022 | B2B company accounts | IAM | P1 | 1 | built | 7 | 7 | PH-INF |
| PRD-IAM-023 | B2B buyer registration and approval | IAM | P1 | 1 | built | 5 | 5 | PH-INF |
| PRD-IAM-024 | Tax-exempt and VAT-registered buyers | IAM | P1 | 1 | built | 4 | 4 | - |
| PRD-IAM-025 | Customer home dashboard | IAM | P2 | 1 | built | 3 | 3 | - |
| PRD-IAM-026 | Assisted service by agents | IAM | P1 | 1 | built | 10 | 10 | - |
| PRD-IAM-027 | Company cost centres and budgets | IAM | P2 | 1 | built | 3 | 3 | PH-INF |
| PRD-SEL-001 | Seller application and profile | SEL | P1 | 2 | built | 6 | 6 | - |
| PRD-SEL-002 | Seller KYC documents | SEL | P1 | 2 | built | 10 | 10 | - |
| PRD-SEL-003 | Seller verification workflow and tiers | SEL | P1 | 2 | built | 15 | 15 | WF-ENG |
| PRD-SEL-004 | Identity and registry verification adapters | SEL | P1 | 2 | built | 6 | 6 | - |
| PRD-SEL-005 | Payout accounts and verification | SEL | P1 | 2 | built | 8 | 8 | WF-ENG |
| PRD-SEL-006 | Seller terms acceptance | SEL | P1 | 2 | built | 5 | 5 | - |
| PRD-SEL-007 | Marketplace rules and listing eligibility | SEL | P1 | 2 | built | 7 | 7 | - |
| PRD-SEL-008 | Seller dashboard and onboarding checklist | SEL | P1 | 2 | built | 3 | 3 | - |
| PRD-SEL-009 | Seller staff accounts | SEL | P1 | 2 | built | 5 | 5 | - |
| PRD-SEL-010 | Seller categorisation | SEL | P2 | 2 | built | 2 | 2 | - |
| PRD-SEL-011 | Seller performance monitoring | SEL | P1 | 2 | built | 6 | 6 | - |
| PRD-SEL-012 | Seller ratings | SEL | P1 | 2 | built | 5 | 5 | - |
| PRD-SEL-013 | Block and watch lists | SEL | P1 | 2 | built | 9 | 9 | - |
| PRD-SEL-014 | Approved supplier panels | SEL | P2 | 2 | built | 4 | 4 | - |
| PRD-SEL-015 | Bulk participant import and invitation | SEL | P2 | 2 | built | 5 | 5 | - |
| PRD-SEL-016 | Commission and fee rules | SEL | P1 | 2 | built | 6 | 6 | - |
| PRD-SEL-017 | Seller settlements and payouts | SEL | P1 | 2 | built | 15 | 15 | WF-ENG / PAY-DIRECT / LIC-01 |
| PRD-SEL-018 | Seller locations and fulfilment opt-in | SEL | P1 | 2 | built | 4 | 4 | - |
| PRD-SEL-019 | Seller vacation mode | SEL | P1 | 2 | built | 5 | 5 | - |
| PRD-SEL-020 | Seller notifications | SEL | P1 | 2 | built | 4 | 4 | - |
| PRD-SEL-021 | Seller onboarding funnel report | SEL | P1 | 2 | built | 2 | 2 | - |
| PRD-SEL-022 | Seller diversity tracking | SEL | P3 | 2 | built | 2 | 2 | - |
| PRD-SEL-023 | Seller training content | SEL | P1 | 2 | built | 3 | 3 | - |
| PRD-SEL-024 | Seller blacklisting | SEL | P1 | 2 | built | 5 | 5 | - |
| PRD-SEL-025 | Commission invoicing to sellers | SEL | P2 | 2 | built | 6 | 6 | PH-INF / PO-REC-v8 / PAY-DIRECT / LIC-01 / E-INV / PAID-STUB / DOC-LIB |
| PRD-CAT-001 | Category taxonomy | CAT | P1 | 2 | built | 8 | 8 | - |
| PRD-CAT-002 | Product master record | CAT | P1 | 2 | built | 14 | 14 | - |
| PRD-CAT-003 | Identifier patterns | CAT | P1 | 2 | built | 5 | 5 | - |
| PRD-CAT-004 | Product and specification attributes | CAT | P1 | 2 | built | 4 | 4 | - |
| PRD-CAT-005 | Category attribute schema and listing quality rules | CAT | P1 | 2 | built | 8 | 8 | - |
| PRD-CAT-006 | Variants and attribute combinations | CAT | P1 | 2 | built | 4 | 4 | - |
| PRD-CAT-007 | Bundles and kits | CAT | P1 | 2 | built | 5 | 5 | - |
| PRD-CAT-008 | Product cloning and listing templates | CAT | P2 | 2 | built | 4 | 4 | - |
| PRD-CAT-009 | Bulk import/export and PDF catalogue | CAT | P1 | 2 | built | 8 | 8 | - |
| PRD-CAT-010 | Import validation report | CAT | P1 | 2 | built | 4 | 4 | - |
| PRD-CAT-011 | Catalogue API | CAT | P1 | 2 | built | 5 | 5 | API-01 / PAID-STUB / API-GW |
| PRD-CAT-012 | Price tiers by customer group and quantity | CAT | P1 | 2 | built | 5 | 5 | - |
| PRD-CAT-013 | Call-for-price / negotiable flag | CAT | P1 | 2 | built | 6 | 6 | - |
| PRD-CAT-014 | Product tax category | CAT | P1 | 2 | built | 3 | 3 | - |
| PRD-CAT-015 | Cross-border trade fields | CAT | P1 | 2 | built | 5 | 5 | - |
| PRD-CAT-016 | Product media | CAT | P1 | 2 | built | 8 | 8 | - |
| PRD-CAT-017 | Localised product content | CAT | P1 | 2 | built | 4 | 4 | - |
| PRD-CAT-018 | Product questions and answers | CAT | P2 | 2 | built | 5 | 5 | - |
| PRD-CAT-019 | Regulatory metadata and certificates | CAT | P2 | 2 | built | 5 | 5 | - |
| PRD-CAT-020 | Origin and provenance content | CAT | P1 | 2 | built | 4 | 4 | - |
| PRD-CAT-021 | Listing policy enforcement | CAT | P1 | 2 | built | 9 | 9 | - |
| PRD-CAT-022 | Listing lifecycle and operator approval | CAT | P1 | 2 | built | 20 | 20 | WF-ENG |
| PRD-CAT-023 | Listing version history and autosave | CAT | P1 | 2 | built | 6 | 6 | - |
| PRD-CAT-024 | Listing availability and withdrawal | CAT | P1 | 2 | built | 6 | 6 | - |
| PRD-CAT-025 | Stale listing detection | CAT | P2 | 2 | built | 3 | 3 | - |
| PRD-CAT-026 | Service listings | CAT | P1 | 2 | built | 6 | 6 | - |
| PRD-CAT-027 | Service booking | CAT | P1 | 2 | built | 15 | 15 | FG-06 |
| PRD-CAT-028 | Listing geo-location | CAT | P2 | 2 | built | 3 | 3 | - |
| PRD-CAT-029 | Product reviews and ratings | CAT | P1 | 2 | built | 7 | 7 | - |
| PRD-CAT-030 | Product returnability flag | CAT | P1 | 2 | built | 3 | 3 | - |
| PRD-CAT-031 | Product page delivery promise | CAT | P1 | 2 | built | 7 | 7 | - |
| PRD-CAT-032 | Catalogue audit log | CAT | P2 | 2 | built | 3 | 3 | - |
| PRD-CAT-033 | Promoted listings with fees | CAT | P1 | 2 | built | 5 | 5 | - |
| PRD-CAT-034 | Catalogue analytics | CAT | P1 | 2 | built | 7 | 7 | PAID-STUB |
| PRD-CAT-035 | Listing syndication and product feeds | CAT | P2 | 2 | built | 3 | 3 | - |
| PRD-CAT-036 | Catalogue segmentation by buyer channel | CAT | P1 | 2 | built | 3 | 3 | - |
| PRD-CAT-037 | Order quantity rules | CAT | P2 | 2 | built | 4 | 4 | - |
| PRD-CAT-038 | Guided seller listing wizard | CAT | P1 | 2 | built | 4 | 4 | - |
| PRD-CAT-039 | Customer and company price lists | CAT | P1 | 2 | built | 13 | 13 | PH-INF |
| PRD-CAT-040 | Company-specific assortment | CAT | P2 | 2 | built | 4 | 4 | PH-INF |
| PRD-CAT-041 | Units of measure and pack selling | CAT | P1 | 2 | built | 3 | 3 | PH-INF / UOM-01 |
| PRD-CAT-042 | Fixed prices per currency | CAT | P1 | 2 | built | 15 | 15 | PH-INF |
| PRD-CAT-043 | Seller listing moderation | CAT | P1 | 2 | built | 5 | 5 | WF-ENG |
| PRD-INV-001 | Stock tracking | INV | P1 | 2 | built | 10 | 10 | - |
| PRD-INV-002 | Multi-warehouse stock | INV | P1 | 2 | built | 8 | 8 | - |
| PRD-INV-003 | Low-stock thresholds and alerts | INV | P1 | 2 | built | 6 | 6 | - |
| PRD-INV-004 | Stock reservation and hold | INV | P1 | 2 | built | 20 | 20 | - |
| PRD-INV-005 | Stock adjustments with reason codes | INV | P1 | 2 | built | 13 | 13 | - |
| PRD-INV-006 | Goods receiving | INV | P1 | 2 | built | 8 | 8 | - |
| PRD-INV-007 | Warehouse transfers | INV | P2 | 2 | built | 7 | 7 | - |
| PRD-INV-008 | Cycle counts | INV | P2 | 2 | built | 6 | 6 | - |
| PRD-INV-009 | Batch and lot tracking | INV | P2 | 2 | built | 9 | 9 | - |
| PRD-INV-010 | Serial number tracking | INV | P2 | 2 | built | 6 | 6 | - |
| PRD-INV-011 | Expiry management | INV | P2 | 2 | built | 4 | 4 | - |
| PRD-INV-012 | WMS/ERP stock synchronisation | INV | P1 | 2 | built | 7 | 7 | PAID-STUB |
| PRD-INV-013 | Inventory analytics | INV | P1 | 2 | built | 6 | 6 | - |
| PRD-SRC-001 | Keyword search | SRC | P1 | 2 | built | 16 | 16 | - |
| PRD-SRC-002 | Search-as-you-type | SRC | P1 | 2 | built | 5 | 5 | - |
| PRD-SRC-003 | Faceted filters | SRC | P1 | 2 | built | 8 | 8 | - |
| PRD-SRC-004 | Location and delivery-option discovery | SRC | P1 | 2 | built | 6 | 6 | - |
| PRD-SRC-005 | Sorting options | SRC | P1 | 2 | built | 5 | 5 | - |
| PRD-SRC-006 | Category browse | SRC | P1 | 2 | built | 5 | 5 | - |
| PRD-SRC-007 | Merchandising widgets and landing pages | SRC | P1 | 2 | built | 6 | 6 | - |
| PRD-SRC-008 | Rules-based recommendations | SRC | P1 | 2 | built | 6 | 6 | - |
| PRD-SRC-009 | Personalised recommendations and ranking | SRC | P1 | 2 | built | 6 | 6 | - |
| PRD-SRC-010 | Wishlist | SRC | P1 | 2 | built | 4 | 4 | - |
| PRD-SRC-011 | Saved searches and watch alerts | SRC | P2 | 2 | built | 5 | 5 | - |
| PRD-SRC-012 | Search history | SRC | P2 | 2 | built | 6 | 6 | - |
| PRD-SRC-013 | Product comparison | SRC | P1 | 2 | built | 2 | 2 | - |
| PRD-SRC-014 | Search engine: relevance, synonyms, multilingual | SRC | P1 | 2 | built | 12 | 12 | PAID-STUB |
| PRD-SRC-015 | Trending and bestsellers | SRC | P2 | 2 | built | 4 | 4 | - |
| PRD-SRC-016 | Taxonomy governance | SRC | P1 | 2 | built | 6 | 6 | WF-ENG |
| PRD-SRC-017 | Seller badges and featured sellers | SRC | P1 | 2 | built | 4 | 4 | - |
| PRD-SRC-018 | Delivery promise on listing cards | SRC | P1 | 2 | built | 5 | 5 | - |
| PRD-SRC-019 | Search result eligibility | SRC | P1 | 2 | built | 7 | 7 | - |
| PRD-SRC-020 | Services browsing area | SRC | P1 | 2 | built | 3 | 3 | FG-06 |
| PRD-SRC-021 | Web analytics | SRC | P1 | 2 | built | 4 | 4 | - |
| PRD-SRC-022 | Accessible search and navigation | SRC | P1 | 2 | built | 4 | 4 | - |
| PRD-SRC-023 | Low-connectivity resilience | SRC | P1 | 2 | built | 4 | 4 | - |
| PRD-SRC-024 | Search API for channels | SRC | P1 | 2 | built | 4 | 4 | PAID-STUB |
| PRD-SRC-025 | Unified search | SRC | P2 | 2 | built | 3 | 3 | - |
| PRD-SRC-026 | Search performance and freshness | SRC | P2 | 2 | built | 4 | 4 | - |
| PRD-SRC-027 | Storefront conveniences | SRC | P2 | 2 | built | 5 | 5 | - |
| PRD-CHK-001 | Shopping cart | CHK | P1 | 3 | built | 6 | 6 | - |
| PRD-CHK-002 | Checkout | CHK | P1 | 3 | built | 10 | 10 | - |
| PRD-CHK-003 | Checkout validation | CHK | P1 | 3 | built | 16 | 16 | - |
| PRD-CHK-004 | Multi-seller split checkout | CHK | P1 | 3 | built | 12 | 12 | WF-ENG / PAY-DIRECT / LIC-01 |
| PRD-CHK-005 | Fulfilment method per line | CHK | P1 | 3 | built | 6 | 6 | - |
| PRD-CHK-006 | Delivery slot and instructions | CHK | P1 | 3 | built | 10 | 10 | - |
| PRD-CHK-007 | Structured address capture | CHK | P1 | 3 | built | 6 | 6 | - |
| PRD-CHK-008 | Checkout resilience and idempotency | CHK | P1 | 3 | built | 9 | 9 | - |
| PRD-CHK-009 | E-transactions consumer controls | CHK | P1 | 3 | built | 6 | 6 | - |
| PRD-CHK-010 | Minimum order and fee thresholds | CHK | P1 | 3 | built | 3 | 3 | - |
| PRD-CHK-011 | Cart restriction rules | CHK | P1 | 3 | built | 6 | 6 | - |
| PRD-CHK-012 | Pickup code / QR | CHK | P1 | 3 | built | 7 | 7 | - |
| PRD-CHK-013 | Assisted checkout | CHK | P1 | 3 | built | 6 | 6 | - |
| PRD-CHK-014 | Estimated delivery at checkout | CHK | P1 | 3 | built | 5 | 5 | - |
| PRD-CHK-015 | Checkout attributes | CHK | P1 | 3 | built | 3 | 3 | PH-INF |
| PRD-CHK-016 | B2B on-account payment and credit limits | CHK | P1 | 3 | built | 6 | 6 | PH-INF / PAID-STUB |
| PRD-CHK-017 | B2B quick order and bulk add | CHK | P1 | 3 | built | 3 | 3 | PH-INF |
| PRD-CHK-018 | B2B purchase approval | CHK | P1 | 3 | built | 6 | 6 | PH-INF / WF-ENG |
| PRD-CHK-019 | Order confirmation | CHK | P1 | 3 | built | 4 | 4 | - |
| PRD-PAY-001 | Payment method framework and routing | PAY | P1 | 3 | built | 10 | 10 | - |
| PRD-PAY-002 | Card payments (framework) | PAY | P1 | 3 | built | 9 | 9 | - |
| PRD-PAY-003 | PayPal | PAY | P1 | 3 | built | 2 | 2 | K-08 |
| PRD-PAY-004 | Mobile money (framework) | PAY | P1 | 3 | built | 9 | 9 | - |
| PRD-PAY-005 | Bank transfer | PAY | P1 | 3 | built | 7 | 7 | - |
| PRD-PAY-006 | Letters of credit | PAY | P1 | 3 | built | 5 | 5 | - |
| PRD-PAY-007 | Escrow and staged release | PAY | P1 | 3 | built | 7 | 7 | PAY-DIRECT / LIC-01 |
| PRD-PAY-008 | Cash on delivery and cash at outlet | PAY | P1 | 3 | built | 7 | 7 | - |
| PRD-PAY-009 | Wallet and store credit | PAY | P1 | 3 | built | 7 | 7 | FG-06 / PAY-DIRECT / LIC-01 / WAL-01 |
| PRD-PAY-010 | Split payments | PAY | P1 | 3 | built | 6 | 6 | PAY-DIRECT / LIC-01 |
| PRD-PAY-011 | Payment status lifecycle | PAY | P1 | 3 | built | 15 | 15 | - |
| PRD-PAY-012 | Payment idempotency | PAY | P1 | 3 | built | 4 | 4 | - |
| PRD-PAY-013 | Payment receipts | PAY | P1 | 3 | built | 4 | 4 | - |
| PRD-PAY-014 | Payment reconciliation | PAY | P1 | 3 | built | 5 | 5 | - |
| PRD-PAY-015 | Payment fees | PAY | P1 | 3 | built | 6 | 6 | - |
| PRD-PAY-016 | Refunds | PAY | P1 | 3 | built | 12 | 12 | - |
| PRD-PAY-017 | Chargebacks | PAY | P1 | 3 | built | 4 | 4 | - |
| PRD-PAY-018 | Payment and order risk controls | PAY | P1 | 3 | built | 11 | 11 | - |
| PRD-PAY-019 | Payments operations console | PAY | P1 | 3 | built | 3 | 3 | - |
| PRD-PAY-020 | Tax calculation | PAY | P1 | 3 | built | 2 | 2 | - |
| PRD-PAY-021 | Tax on fees and tax reporting | PAY | P1 | 3 | built | 3 | 3 | - |
| PRD-PAY-022 | Bulk disbursements | PAY | P3 | 3 | built | 4 | 4 | - |
| PRD-PAY-023 | Multi-currency settlement | PAY | P1 | 3 | built | 3 | 3 | C-FX |
| PRD-PAY-024 | Payment connector SDK | PAY | P1 | 3 | built | 7 | 7 | - |
| PRD-PAY-025 | Fiscal e-invoicing framework | PAY | P1 | 3 | built | 6 | 6 | PH-INF / E-INV / DOC-LIB |
| PRD-PAY-026 | KRA eTIMS adapter | PAY | P1 | 3 | built | 1 | 1 | PH-INF / E-INV / DOC-LIB |
| PRD-PAY-027 | MRA EIS adapter | PAY | P1 | 3 | built | 1 | 1 | PH-INF / E-INV / DOC-LIB |
| PRD-PAY-028 | M-Pesa (Kenya) adapter | PAY | P1 | 3 | built | 2 | 2 | - |
| PRD-PAY-029 | TNM Mpamba adapter | PAY | P1 | 3 | built | 1 | 1 | - |
| PRD-PAY-030 | Airtel Money adapter | PAY | P1 | 3 | built | 1 | 1 | - |
| PRD-PAY-031 | KTDA bank card gateway adapter | PAY | P1 | 3 | built | 2 | 2 | KG-04 |
| PRD-PAY-032 | MPC card gateway adapter | PAY | P1 | 3 | built | 1 | 1 | MG-03 |
| PRD-PAY-033 | Accounts receivable | PAY | P1 | 3 | built | 10 | 10 | PAID-STUB |
| PRD-PAY-034 | Outlet receipt printing and cash-up | PAY | P1 | 3 | built | 4 | 4 | PH-INF |
| PRD-PAY-035 | Direct payment to the seller | PAY | P2 | 3 | built | 5 | 5 | PO-REC-v8 / PAY-DIRECT / LIC-01 |
| PRD-PAY-036 | Offline direct payment confirmation | PAY | P2 | 3 | built | 4 | 4 | WF-ENG / PO-REC-v8 / PAY-DIRECT / LIC-01 |
| PRD-ORD-001 | Order management console | ORD | P1 | 3 | built | 8 | 8 | - |
| PRD-ORD-002 | Configurable order status model | ORD | P1 | 3 | built | 15 | 15 | - |
| PRD-ORD-003 | Order interventions with reason codes and audit | ORD | P1 | 3 | built | 7 | 7 | - |
| PRD-ORD-004 | Cancellation rules | ORD | P1 | 3 | built | 8 | 8 | - |
| PRD-ORD-005 | Seller order processing | ORD | P1 | 3 | built | 7 | 7 | - |
| PRD-ORD-006 | Partial fulfilment approval | ORD | P1 | 3 | built | 5 | 5 | - |
| PRD-ORD-007 | Order numbering | ORD | P1 | 3 | built | 5 | 5 | - |
| PRD-ORD-008 | Reorder | ORD | P1 | 3 | built | 2 | 2 | - |
| PRD-ORD-009 | Invoices | ORD | P1 | 3 | built | 6 | 6 | DOC-LIB |
| PRD-ORD-010 | Order holds | ORD | P1 | 3 | built | 8 | 8 | - |
| PRD-ORD-011 | Cut-offs and service levels | ORD | P1 | 3 | built | 5 | 5 | - |
| PRD-ORD-012 | Request for quotation | ORD | P1 | 3 | built | 9 | 9 | - |
| PRD-ORD-013 | Quote negotiation and conversion | ORD | P1 | 3 | built | 8 | 8 | - |
| PRD-ORD-014 | Seller offers | ORD | P1 | 3 | built | 5 | 5 | K-01 |
| PRD-ORD-015 | Configurable requisition workflows | ORD | P1 | 3 | built | 5 | 5 | WF-ENG |
| PRD-ORD-016 | Contract drafting | ORD | P1 | 3 | built | 5 | 5 | DOC-LIB |
| PRD-ORD-017 | Contract e-signature | ORD | P2 | 3 | built | 3 | 3 | DOC-LIB |
| PRD-ORD-018 | Contract amendments | ORD | P2 | 3 | built | 4 | 4 | WF-ENG |
| PRD-ORD-019 | Contract repository | ORD | P2 | 3 | built | 2 | 2 | - |
| PRD-ORD-020 | Award and acceptance letters | ORD | P2 | 3 | built | 3 | 3 | DOC-LIB |
| PRD-ORD-021 | Performance securities | ORD | P3 | 3 | built | 4 | 4 | - |
| PRD-ORD-022 | Contract-to-order execution | ORD | P1 | 3 | built | 5 | 5 | CALLOFF-PLACE / DOC-LIB |
| PRD-ORD-023 | Group buying | ORD | P2 | 3 | built | 4 | 4 | - |
| PRD-ORD-024 | Scheme applications | ORD | P3 | 3 | built | 5 | 5 | WF-ENG |
| PRD-ORD-025 | Proforma invoice | ORD | P1 | 3 | built | 4 | 4 | PH-INF / DOC-LIB |
| PRD-ORD-026 | Incoterms | ORD | P1 | 3 | built | 2 | 2 | PH-INF |
| PRD-ORD-027 | Sample orders | ORD | P2 | 3 | built | 2 | 2 | - |
| PRD-ORD-028 | Recurring and subscription orders | ORD | P2 | 3 | built | 6 | 6 | - |
| PRD-LOG-001 | Shipping methods and rates | LOG | P1 | 4 | built | 7 | 7 | - |
| PRD-LOG-002 | Delivery fee rule engine | LOG | P1 | 4 | built | 13 | 13 | - |
| PRD-LOG-003 | Pickup points and outlets | LOG | P1 | 4 | built | 9 | 9 | - |
| PRD-LOG-004 | Serviceability rules | LOG | P1 | 4 | built | 8 | 8 | - |
| PRD-LOG-005 | Estimated delivery time engine | LOG | P1 | 4 | built | 8 | 8 | - |
| PRD-LOG-006 | DHL adapter | LOG | P1 | 4 | built | 4 | 4 | - |
| PRD-LOG-007 | Shipping labels and barcodes | LOG | P1 | 4 | built | 7 | 7 | - |
| PRD-LOG-008 | Fulfilment allocation and routing | LOG | P1 | 4 | built | 6 | 6 | - |
| PRD-LOG-009 | Warehouse pick, pack, dispatch | LOG | P1 | 4 | built | 12 | 12 | - |
| PRD-LOG-010 | Shipments | LOG | P1 | 4 | built | 5 | 5 | - |
| PRD-LOG-011 | Logistics task creation and seller pickup | LOG | P1 | 4 | built | 7 | 7 | FG-06 |
| PRD-LOG-012 | Proof of delivery record | LOG | P1 | 4 | built | 10 | 10 | - |
| PRD-LOG-013 | Delivery exceptions | LOG | P1 | 4 | built | 8 | 8 | - |
| PRD-LOG-014 | COD cash reconciliation | LOG | P1 | 4 | built | 5 | 5 | - |
| PRD-LOG-015 | Address validation and geocoding | LOG | P1 | 4 | built | 5 | 5 | - |
| PRD-LOG-016 | Cross-border shipping | LOG | P1 | 4 | built | 7 | 7 | - |
| PRD-LOG-017 | Holding charges and pre-dispatch changes | LOG | P1 | 4 | built | 8 | 8 | - |
| PRD-LOG-018 | Logistics KPIs | LOG | P1 | 4 | built | 5 | 5 | PAID-STUB |
| PRD-LOG-019 | Specialised logistics | LOG | P3 | 4 | built | 3 | 3 | - |
| PRD-LOG-020 | S10 identifiers | LOG | P1 | 4 | built | 4 | 4 | - |
| PRD-LOG-021 | Carrier connector framework | LOG | P1 | 4 | built | 10 | 10 | - |
| PRD-LOG-022 | Post-office drop-off acceptance | LOG | P1 | 4 | built | 4 | 4 | FG-06 |
| PRD-LOG-023 | Hub-and-spoke sorting | LOG | P1 | 4 | built | 3 | 3 | FG-06 |
| PRD-LOG-024 | Last-mile route lists and attempts | LOG | P1 | 4 | built | 5 | 5 | FG-06 |
| PRD-LOG-025 | FedEx adapter | LOG | P1 | 4 | built | 3 | 3 | - |
| PRD-LOG-026 | G4S adapter | LOG | P1 | 4 | built | 3 | 3 | - |
| PRD-LOG-027 | Skynet adapter | LOG | P1 | 4 | built | 3 | 3 | - |
| PRD-LOG-028 | Wells Fargo (Kenya) courier adapter | LOG | P1 | 4 | built | 3 | 3 | - |
| PRD-LOG-029 | Aramex adapter | LOG | P1 | 4 | built | 3 | 3 | - |
| PRD-LOG-030 | Shipping lines and agents adapter | LOG | P1 | 4 | built | 3 | 3 | - |
| PRD-LOG-031 | MPC delivery partner adapters | LOG | P1 | 4 | built | 2 | 2 | - |
| PRD-LOG-032 | Own-fleet POD capture | LOG | P1 | 4 | built | 4 | 4 | FG-06 / PAID-STUB |
| PRD-TRK-001 | Buyer shipment tracking | TRK | P1 | 4 | built | 11 | 11 | - |
| PRD-TRK-002 | Tracking event hub | TRK | P1 | 4 | built | 15 | 15 | - |
| PRD-TRK-003 | Scanning and field operations app | TRK | P1 | 4 | built | 6 | 6 | FG-06 |
| PRD-TRK-004 | Email notifications and templates | TRK | P1 | 4 | built | 6 | 6 | - |
| PRD-TRK-005 | Notification engine (multi-channel) | TRK | P1 | 4 | built | 17 | 17 | - |
| PRD-TRK-006 | Notification preferences | TRK | P1 | 4 | built | 16 | 16 | - |
| PRD-TRK-007 | Notification delivery tracking and audit | TRK | P1 | 4 | built | 7 | 7 | - |
| PRD-TRK-008 | In-app notification feed | TRK | P2 | 4 | built | 3 | 3 | - |
| PRD-TRK-009 | Proactive outreach and outage notices | TRK | P1 | 4 | built | 5 | 5 | - |
| PRD-TRK-010 | Seller shipment visibility | TRK | P1 | 4 | built | 3 | 3 | - |
| PRD-TRK-011 | Guest order-status lookup | TRK | P1 | 4 | built | 3 | 3 | - |
| PRD-TRK-012 | Shipment and pickup event notifications | TRK | P1 | 4 | built | 8 | 8 | - |
| PRD-RET-001 | Return requests | RET | P1 | 4 | built | 12 | 12 | - |
| PRD-RET-002 | Return eligibility rules | RET | P1 | 4 | built | 7 | 7 | - |
| PRD-RET-003 | Return logistics | RET | P1 | 4 | built | 8 | 8 | T-MISS |
| PRD-RET-004 | Return inspection | RET | P1 | 4 | built | 7 | 7 | - |
| PRD-RET-005 | Automatic refund trigger | RET | P1 | 4 | built | 12 | 12 | - |
| PRD-RET-006 | Return fees | RET | P1 | 4 | built | 6 | 6 | - |
| PRD-RET-007 | Dispute and issue cases | RET | P1 | 4 | built | 15 | 15 | WF-ENG |
| PRD-RET-008 | Dispute SLAs and escalation | RET | P1 | 4 | built | 8 | 8 | WF-ENG |
| PRD-RET-009 | Case retention and reports | RET | P1 | 4 | built | 3 | 3 | - |
| PRD-RET-010 | Seller return review | RET | P1 | 4 | built | 6 | 6 | - |
| PRD-RET-011 | Buyer–seller mediation | RET | P1 | 4 | built | 6 | 6 | WF-ENG |
| PRD-CRM-001 | Help desk ticketing | CRM | P1 | 5 | built | 16 | 16 | - |
| PRD-CRM-002 | Multi-channel case intake | CRM | P1 | 5 | built | 12 | 12 | - |
| PRD-CRM-003 | Agent 360° view | CRM | P1 | 5 | built | 8 | 8 | - |
| PRD-CRM-004 | Complaints process | CRM | P1 | 5 | built | 7 | 7 | WF-ENG / T-MISS |
| PRD-CRM-005 | Support quality analytics | CRM | P1 | 5 | built | 6 | 6 | - |
| PRD-CRM-006 | Ticket collaboration and audit | CRM | P1 | 5 | built | 6 | 6 | - |
| PRD-CRM-007 | Knowledge base | CRM | P1 | 5 | built | 9 | 9 | - |
| PRD-CRM-008 | Live web chat | CRM | P1 | 5 | built | 7 | 7 | - |
| PRD-CRM-009 | Contact and messaging | CRM | P1 | 5 | built | 7 | 7 | - |
| PRD-CRM-010 | Fraud reporting and referral | CRM | P1 | 5 | built | 5 | 5 | - |
| PRD-CRM-011 | Experience feedback | CRM | P1 | 5 | built | 6 | 6 | - |
| PRD-CRM-012 | Support channel directory | CRM | P2 | 5 | built | 3 | 3 | - |
| PRD-CRM-013 | Community forums | CRM | P3 | 5 | built | 3 | 3 | - |
| PRD-CRM-014 | Issue routing and escalation | CRM | P1 | 5 | built | 12 | 12 | - |
| PRD-CRM-015 | B2B account management | CRM | P2 | 5 | built | 5 | 5 | - |
| PRD-MKT-001 | Discounts and coupons | MKT | P1 | 5 | built | 11 | 11 | - |
| PRD-MKT-002 | Advanced promotions | MKT | P1 | 5 | built | 7 | 7 | - |
| PRD-MKT-003 | Reward points | MKT | P1 | 5 | built | 6 | 6 | - |
| PRD-MKT-004 | Gift cards and vouchers | MKT | P1 | 5 | built | 6 | 6 | - |
| PRD-MKT-005 | Newsletter and email campaigns | MKT | P1 | 5 | built | 9 | 9 | - |
| PRD-MKT-006 | On-site pop-ups | MKT | P1 | 5 | built | 7 | 7 | - |
| PRD-MKT-007 | Content management | MKT | P1 | 5 | built | 10 | 10 | - |
| PRD-MKT-008 | Content approval and policy versioning | MKT | P1 | 5 | built | 11 | 11 | WF-ENG |
| PRD-MKT-009 | SEO | MKT | P1 | 5 | built | 8 | 8 | - |
| PRD-MKT-010 | Marketing tags and social | MKT | P1 | 5 | built | 7 | 7 | - |
| PRD-MKT-011 | Customer segmentation attributes | MKT | P1 | 5 | built | 5 | 5 | - |
| PRD-MKT-012 | Abandoned-cart recovery | MKT | P2 | 5 | built | 6 | 6 | - |
| PRD-MKT-013 | Affiliates and referrals | MKT | P2 | 5 | built | 6 | 6 | - |
| PRD-MKT-014 | Seller-managed pricing and promotions | MKT | P1 | 5 | built | 7 | 7 | - |
| PRD-RPT-001 | Standard reports and dashboard | RPT | P1 | 5 | built | 11 | 11 | - |
| PRD-RPT-002 | KPI framework and executive dashboards | RPT | P1 | 5 | built | 10 | 10 | PAID-STUB |
| PRD-RPT-003 | Data warehouse and ETL | RPT | P1 | 5 | built | 9 | 9 | - |
| PRD-RPT-004 | Report delivery and self-service | RPT | P1 | 5 | built | 7 | 7 | - |
| PRD-RPT-005 | Report access control | RPT | P1 | 5 | built | 5 | 5 | - |
| PRD-RPT-006 | Compliance and audit reports | RPT | P1 | 5 | built | 5 | 5 | - |
| PRD-RPT-007 | Public transparency dashboard | RPT | P3 | 5 | built | 3 | 3 | - |
| PRD-RPT-008 | External BI connectivity | RPT | P2 | 5 | built | 4 | 4 | PAID-STUB |
| PRD-RPT-009 | Operator performance metrics | RPT | P2 | 5 | built | 4 | 4 | - |
| PRD-RPT-010 | Operational dashboards | RPT | P1 | 5 | built | 5 | 5 | PAID-STUB |
| PRD-RPT-011 | Commerce and marketing analytics | RPT | P1 | 5 | built | 9 | 9 | PAID-STUB |
| PRD-RPT-012 | e-Government and engagement reports | RPT | P1 | 5 | built | 2 | 2 | FG-06 / PAID-STUB |
| PRD-ADM-001 | Administration console | ADM | P1 | 1 | built | 12 | 12 | - |
| PRD-ADM-002 | Workflow engine | ADM | P1 | 1 | built | 20 | 20 | WF-ENG |
| PRD-ADM-003 | Business rules engine | ADM | P1 | 1 | built | 9 | 9 | - |
| PRD-ADM-004 | Transaction types and parameter schema | ADM | P2 | 1 | built | 6 | 6 | - |
| PRD-ADM-005 | Eligibility and quota rules | ADM | P2 | 1 | built | 6 | 6 | - |
| PRD-ADM-006 | Approval queues | ADM | P1 | 1 | built | 14 | 14 | WF-ENG |
| PRD-ADM-007 | Operations console and work queues | ADM | P1 | 1 | built | 9 | 9 | - |
| PRD-ADM-008 | Upload and content scanning controls | ADM | P1 | 1 | built | 10 | 10 | - |
| PRD-ADM-009 | Exception management | ADM | P2 | 1 | built | 5 | 5 | - |
| PRD-ADM-010 | Operational alerts | ADM | P2 | 1 | built | 3 | 3 | - |
| PRD-ADM-011 | Template library | ADM | P2 | 1 | built | 6 | 6 | - |
| PRD-ADM-012 | Template analytics and shared marketplace | ADM | P3 | 1 | built | 3 | 3 | - |
| PRD-DOC-001 | Document generation | DOC | P1 | 4 | built | 15 | 15 | DOC-LIB |
| PRD-DOC-002 | Document storage | DOC | P1 | 4 | built | 9 | 9 | - |
| PRD-DOC-003 | Document integrity | DOC | P2 | 4 | built | 6 | 6 | - |
| PRD-DOC-004 | Document review and compliance export | DOC | P2 | 4 | built | 4 | 4 | - |
| PRD-DOC-005 | Document requirements and validation | DOC | P2 | 4 | built | 6 | 6 | - |
| PRD-DOC-006 | Export document set | DOC | P1 | 4 | built | 5 | 5 | DOC-LIB |
| PRD-SEC-001 | Encryption and transport security | SEC | P1 | 1 | built | 10 | 10 | - |
| PRD-SEC-002 | Edge protection | SEC | P1 | 1 | built | 12 | 12 | - |
| PRD-SEC-003 | PCI-DSS scope control | SEC | P1 | 1 | built | 4 | 4 | - |
| PRD-SEC-004 | Platform audit trail | SEC | P1 | 1 | built | 20 | 20 | - |
| PRD-SEC-005 | Anomaly and correlation detection | SEC | P2 | 1 | built | 3 | 3 | - |
| PRD-SEC-006 | Data residency | SEC | P1 | 1 | built | 3 | 3 | DP-01 |
| PRD-SEC-007 | Consent and privacy tools | SEC | P1 | 1 | built | 10 | 10 | - |
| PRD-SEC-008 | Breach notification workflow | SEC | P1 | 1 | built | 7 | 7 | - |
| PRD-SEC-009 | Compliance reports and certificates | SEC | P2 | 1 | built | 3 | 3 | - |
| PRD-SEC-010 | Auditor read-only access | SEC | P2 | 1 | built | 5 | 5 | - |
| PRD-SEC-011 | Vulnerability management | SEC | P1 | 1 | built | 4 | 4 | - |
| PRD-SEC-012 | Country data-protection pack | SEC | P1 | 1 | built | 9 | 9 | - |
| PRD-SEC-013 | Bot protection | SEC | P1 | 1 | built | 5 | 5 | - |
| PRD-SEC-014 | Data classification and masking | SEC | P2 | 1 | built | 6 | 6 | DP-01 |
| PRD-SEC-015 | Security incident management | SEC | P2 | 1 | built | 2 | 2 | - |
| PRD-INT-001 | Public REST API | INT | P1 | 6 | built | 20 | 20 | API-01 / PAID-STUB / API-GW |
| PRD-INT-002 | Integration layer (API gateway) | INT | P1 | 6 | built | 14 | 14 | API-GW |
| PRD-INT-003 | Webhooks and events | INT | P1 | 6 | built | 14 | 14 | - |
| PRD-INT-004 | Integration health and retries | INT | P1 | 6 | built | 9 | 9 | - |
| PRD-INT-005 | ERP and finance connector framework | INT | P1 | 6 | built | 12 | 12 | PAID-STUB |
| PRD-INT-006 | SAGE 200 adapter | INT | P1 | 6 | built | 4 | 4 | - |
| PRD-INT-007 | PostGlobal adapter | INT | P1 | 6 | built | 6 | 6 | - |
| PRD-INT-008 | Banking integrations | INT | P1 | 6 | built | 4 | 4 | - |
| PRD-INT-009 | Government system connector framework | INT | P1 | 6 | built | 5 | 5 | - |
| PRD-INT-010 | Master data synchronisation | INT | P1 | 6 | built | 6 | 6 | - |
| PRD-INT-011 | Plugin extensibility | INT | P1 | 6 | built | 6 | 6 | - |
| PRD-INT-012 | Punch-out | INT | P3 | 6 | built | 7 | 7 | - |
| PRD-INT-013 | MANEPS adapter | INT | P1 | 6 | built | 2 | 2 | MG-09 |
| PRD-CHN-001 | Native mobile apps | CHN | P1 | 6 | built | 5 | 5 | M-19 / PAID-STUB |
| PRD-CHN-002 | PWA and low-bandwidth mode | CHN | P1 | 6 | built | 9 | 9 | - |
| PRD-CHN-003 | USSD channel | CHN | P1 | 6 | built | 8 | 8 | - |
| PRD-CHN-004 | IVR channel | CHN | P2 | 6 | built | 3 | 3 | - |
| PRD-CHN-005 | SMS gateway and SMS commands | CHN | P1 | 6 | built | 11 | 11 | - |
| PRD-CHN-006 | WhatsApp Business | CHN | P1 | 6 | built | 8 | 8 | - |
| PRD-CHN-007 | WeChat | CHN | P1 | 6 | built | 3 | 3 | - |
| PRD-CHN-008 | Telegram bot | CHN | P3 | 6 | built | 2 | 2 | - |
| PRD-CHN-009 | Agent and correspondent networks | CHN | P2 | 6 | built | 6 | 6 | - |
| PRD-CHN-010 | Field agent app | CHN | P2 | 6 | built | 5 | 5 | FG-06 |
| PRD-CHN-011 | Social media integration | CHN | P1 | 6 | built | 2 | 2 | - |
| PRD-CHN-012 | SMS sender ID and opt-out | CHN | P2 | 6 | built | 6 | 6 | - |
| PRD-CHN-013 | Push notifications | CHN | P2 | 6 | built | 4 | 4 | - |
| PRD-AI-001 | AI translation | AI | P3 | 6 | built | 7 | 7 | - |
| PRD-AI-002 | AI listing assistance | AI | P3 | 6 | built | 8 | 8 | - |
| PRD-AI-003 | AI chatbot | AI | P1 | 6 | built | 11 | 11 | - |
| PRD-AI-004 | AI drafting and summarisation | AI | P3 | 6 | built | 2 | 2 | - |
| PRD-AI-005 | OCR and ID document checks | AI | P2 | 6 | built | 3 | 3 | - |
| PRD-AI-006 | ML fraud detection | AI | P3 | 6 | built | 2 | 2 | - |
| PRD-AI-007 | ML recommendation engine | AI | P3 | 6 | built | 4 | 4 | - |
| PRD-AI-008 | Forecasting and image inspection | AI | P3 | 6 | built | 2 | 2 | - |
| PRD-AI-009 | AI contract and letter drafting | AI | P3 | 6 | built | 1 | 1 | - |
| PRD-AI-010 | AI governance | AI | P1 | 6 | built | 7 | 7 | - |
| PRD-FIN-001 | Credit marketplace | FIN | P3 | 7 | built | 14 | 14 | - |
| PRD-FIN-002 | Invoice discounting | FIN | P3 | 7 | built | 7 | 7 | - |
| PRD-FIN-003 | Insurance | FIN | P3 | 7 | built | 9 | 9 | - |
| PRD-FIN-004 | Subsidies and incentives | FIN | P3 | 7 | built | 8 | 8 | - |
| PRD-FIN-005 | Financial and partner services catalogue | FIN | P1 | 7 | built | 8 | 8 | FG-06 / T-MISS |
| PRD-EGV-001 | e-Government service catalogue | EGV | P1 | 7 | built | 9 | 9 | FG-06 / T-MISS |
| PRD-EGV-002 | Service applications | EGV | P1 | 7 | built | 18 | 18 | FG-06 / WF-ENG / T-MISS |
| PRD-EGV-003 | Appointments | EGV | P1 | 7 | built | 6 | 6 | FG-06 / T-MISS |
| PRD-EGV-004 | Document delivery | EGV | P1 | 7 | built | 6 | 6 | FG-06 / T-MISS |
| PRD-EGV-005 | Government fee collection | EGV | P1 | 7 | built | 8 | 8 | FG-06 / T-MISS |
| PRD-EGV-006 | Agency administration | EGV | P1 | 7 | built | 6 | 6 | FG-06 / T-MISS |
| PRD-EGV-007 | Digital ID service workflows | EGV | P1 | 7 | built | 4 | 4 | FG-06 / WF-ENG / T-MISS |
| PRD-SVC-001 | Service pricing models | SVC | P2 | 7 | built | 8 | 8 | PO-REC-v8 |
| PRD-SVC-002 | Service providers and resources | SVC | P2 | 7 | built | 8 | 8 | - |
| PRD-SVC-003 | Booking changes, cancellations and no-shows | SVC | P2 | 7 | built | 9 | 9 | FG-06 / PO-REC-v8 |
| PRD-SVC-004 | Deposits and advance payment for bookings | SVC | P2 | 7 | built | 8 | 8 | FG-06 / PO-REC-v8 |
| PRD-SVC-005 | Service order lifecycle and completion sign-off | SVC | P1 | 7 | built | 13 | 13 | - |
| PRD-SVC-006 | Service location at booking | SVC | P2 | 7 | built | 5 | 5 | PO-REC-v8 |
| PRD-SVC-007 | Digital products and downloads | SVC | P2 | 7 | built | 8 | 8 | PO-REC-v8 |
| PRD-SVC-008 | Rental and hire | SVC | P2 | 7 | built | 5 | 5 | - |
| PRD-SVC-009 | Service vouchers and e-tickets | SVC | P2 | 7 | built | 8 | 8 | PO-REC-v8 |
| PRD-SVC-010 | Service reminders and follow-up | SVC | P2 | 7 | built | 5 | 5 | PO-REC-v8 |
| PRD-SVC-011 | Service-level targets for service orders | SVC | P1 | 7 | built | 7 | 7 | - |
| PRD-SVC-012 | Service reports | SVC | P2 | 7 | built | 5 | 5 | FG-06 / PO-REC-v8 |
