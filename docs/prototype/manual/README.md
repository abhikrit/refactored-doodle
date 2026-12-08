# Demonstration manual — Malawi Post

A run through **every page of the prototype**, grouped by the person who signs in to use it and
ordered the way a demonstration goes: the shopper's own journey first, then the seller, the counter
agent, then the back office module by module. Each step carries the screenshot taken from the
running prototype, what the page is for, the features on it and the Malawi Post requirements those
features answer.

Published manual (screenshots included): <https://claude.ai/artifact/PczjKzuv8tJ4Wyvk5hcAKZ>

## What it contains

| Item | Figure |
|---|---|
| Pages in the manual | 312 |
| Pages with a screenshot | 306 |
| People who sign in | 14 |
| Modules reached | 24 of 24 |
| Pages paired to a verified specification screen row | 113 |
| Malawi Post requirements in the register | 411 (350 numbered FR-001…FR-350) |
| Requirements answered on a **paired page** | 192 (183 of the 350 numbered) |
| Requirements reached **only through a module** | 182 |
| Requirements not reached at all | 37 |
| Must-have requirements on a paired page | 74 of 148 |
| Configuration pack | Malawi Post (MPC) |
| Demonstration order placed during capture | `MP-2026-000002`, tracking `MW79622693MW` |

## How the manual was built, and what each claim rests on

| Part | Where it comes from |
|---|---|
| The list of pages | `trace/test-routes.json` — the routes the router actually declares |
| Who demonstrates a page | storefront → shopper, seller portal → seller, outlet → counter agent; an admin page goes to the member of staff the specification's own "who uses it" wording names most often across that module's features. The platform administrator is left out of that ranking because the specification names it on nearly every feature, which makes it an uninformative signal; it keeps the native nopCommerce admin screens, which the screen register places in no module. A login that cannot open the administration area is passed over: which logins hold `Security.AccessAdminPanel` is measured by `scripts/probe-admin-access.mjs`, not assumed. |
| The order of the steps | the shopper's chapter follows the journey (find → look → cart → pay → follow the parcel → account); every other chapter follows the specification's own seven delivery stages, then module, then route |
| What a page is for | the §11.1 screen row where the pairing in `packages/web/src/ui/nop/screen-map.js` has been verified by hand; otherwise the module, stated as unpaired |
| What the features do | `whatItDoes`, `summary`, `whoUsesIt` from `packages/shared/data/features.json` |
| The requirements | `packages/shared/data/requirements.json`, client `MPC`, joined through the features on the verified row |
| The screenshots | captured from the running prototype at `http://127.0.0.1:4000` on the Malawi Post pack |

Nothing in the manual is hand-written prose about a feature. Every sentence is assembled from the
registries, so re-running the generators after a specification change regenerates the manual.

## A correction worth recording

The first run gave five modules (PLT, IAM, ORD, DOC, SEC) to the External Auditor, because the
specification's "who uses it" wording names an auditor more often than any other specialist for
them. The Auditor role does not hold `Security.AccessAdminPanel`, so all 36 of those pages captured
the same "Access denied" screen — the permission system working correctly, and a useless
demonstration. Admin access is now measured per login (`trace/admin-access.json`: 27 of the 35
logins hold it; `buyer`, `export.buyer`, `company.buyer`, `approver`, `courier.one`, `courier.two`,
`auditor` and `programme` do not) and a login without it is passed over when choosing who
demonstrates a module. Those 36 pages moved to the Compliance Officer, Finance Officer, Support
Agent and Logistics Officer and were captured again. All 306 screenshots are now distinct images.

## What it does not claim

- A requirement is attributed to a page **only** where the page↔screen-row pairing has been verified
  by hand (113 of 312 pages). Where it has not, the manual points at the module that owns the
  requirement's features and says so: that tells a presenter where to go, and claims nothing about
  the page proving it.
- The six pages without a screenshot are listed in `capture-log.json` with the reason. Five need a
  sample record the prototype has none of (a document verification code, a payment provider
  reference, a product tag, a shared tracking token, a ticket rating token); the sixth is the
  router's catch-all, not a page.
- A page can answer correctly with nothing in it. An empty list is a working page with no records
  behind it, not a broken one, and the manual says which of the two it saw.
- Data is synthetic and every external system (mobile money, carriers, tax, banks, messaging) is a
  mock behind the interface the specification defines (P-3).

## Regenerating it

```bash
npm run dev                                   # serves http://localhost:4000
node scripts/build-manual-plan.mjs            # assigns every route to its demonstrator, in order
OUT=./manual-shots node scripts/capture-manual-shots.mjs   # places one order, then captures every page
CAPTURE=./manual-shots/capture-log.json node scripts/build-manual-data.mjs
```

The capture takes about 25 minutes and writes roughly 37 MB of JPEGs. Those images are **not** in
this repository — the repo's history is 36 MB and doubling it for generated screenshots is not worth
it. They live in the published manual above, and the script reproduces them.

`index.html` here is the manual's page. Opened straight from the repository it shows every step but
no screenshots, because the images sit beside the published copy rather than in `docs/`.
