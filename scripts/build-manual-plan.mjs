// Plans the demonstration manual: assigns every page of the prototype to the person who would be
// signed in while demonstrating it, and puts those pages in the order a demonstration follows.
// The order is the specification's own seven stages; the person is derived from the specification's
// "who uses it" wording, never invented.
import { readFileSync, writeFileSync } from 'node:fs';
import { LOGIN_FOR } from './lib/login-for.mjs';

const slug = (x) => String(x).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const list = (x, k) => (Array.isArray(x) ? x : (x?.[k] ?? []));
const routes = list(read('trace/test-routes.json'), 'routes');
const walk = read('/tmp/claude-0/walkthrough.json');
const logins = read('trace/test-logins.json').filter((l) => l.signsIn !== false);
const nameOf = Object.fromEntries(logins.map((l) => [l.email, l.name || l.email.split('@')[0]]));

const areaById = Object.fromEntries(walk.areas.map((a) => [a.code, a]));
const f0 = read('packages/shared/data/features.json');
const features = Array.isArray(f0) ? f0 : (f0.features ?? []);

// A storefront page is shown as a shopper, a seller page as the seller, an outlet page as the
// counter agent. An admin page is shown as the member of staff that area belongs to.
const SHOPPER = 'buyer@example.com';
const SELLER = 'seller@example.com';
const AGENT = 'agent.lilongwe@example.com';
const FALLBACK = 'admin@example.com';
const NOT_STAFF = new Set([SHOPPER, SELLER, 'export.buyer@example.com', 'company.buyer@example.com',
  'approver@example.com', AGENT]);

// Who demonstrates a module's admin pages: the member of staff the specification's own
// "who uses it" wording names most often across that module's features. The platform
// administrator is excluded from that ranking because the specification names it on nearly
// every feature (an administrator can reach every page), which makes it an uninformative
// signal; it is used only where the module names no specialist at all, and for the native
// nopCommerce admin screens that the screen register does not place in any area.
const NAMED = {};
const MODULE_FEATURES = {};
for (const f of features) {
  MODULE_FEATURES[f.area] = (MODULE_FEATURES[f.area] ?? 0) + 1;
  for (const part of String(f.whoUsesIt ?? '').split(/;|,| and /)) {
    const e = LOGIN_FOR[slug(part)];
    if (!e || !e.includes('@') || NOT_STAFF.has(e)) continue;
    ((NAMED[f.area] ??= {})[e] ??= 0);
    NAMED[f.area][e] += 1;
  }
}

// A specialist who cannot open the administration area cannot demonstrate it. Which logins hold
// Security.AccessAdminPanel is measured by scripts/probe-admin-access.mjs rather than assumed, and
// a login without it is passed over in the ranking below. (The refusal itself is the permission
// system working; it is shown once, on its own page, not on 36 pages of a chapter.)
const adminAccess = read('trace/admin-access.json');
const canOpenAdmin = (e) => adminAccess[e]?.admin === true;

const OWNER = {};
for (const code of Object.keys(areaById)) {
  const t = NAMED[code] ?? {};
  const ranked = Object.entries(t).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const specialist = ranked.find(([e]) => e !== FALLBACK && canOpenAdmin(e));
  OWNER[code] = specialist
    ? { email: specialist[0], named: specialist[1], admin: t[FALLBACK] ?? 0,
        basis: `named by ${specialist[1]} of this module's ${MODULE_FEATURES[code] ?? 0} features` }
    : { email: FALLBACK, named: t[FALLBACK] ?? 0, admin: t[FALLBACK] ?? 0,
        basis: 'this module names no specialist, so the platform administrator demonstrates it' };
}

function staffFor(areaCode) {
  if (!areaCode || !areaById[areaCode]) {
    return { email: FALLBACK, basis: 'a native nopCommerce admin screen; the screen register does not place it in a module' };
  }
  return OWNER[areaCode];
}

function personFor(r) {
  if (r.surface === 'Storefront' || r.surface === 'My account') {
    return { email: SHOPPER, basis: 'a storefront page, demonstrated as a shopper' };
  }
  if (r.surface === 'Seller portal') return { email: SELLER, basis: 'a seller portal page, demonstrated as a seller' };
  if (r.surface === 'Outlet / agent') return { email: AGENT, basis: 'an outlet page, demonstrated as a counter agent' };
  return staffFor(r.area);
}

const stageOf = (code) => areaById[code]?.wave ?? 99;
const stageName = (code) => areaById[code]?.waveName ?? '';

// Within the shopper's chapter the pages follow the journey itself rather than the module they
// belong to, because that is the order a demonstration walks: find something, look at it, put it
// in the cart, pay, follow the parcel, then the account. The list is the demonstration script's
// own running order; it makes no claim about the specification.
const JOURNEY = ['/', '/search', '/search-everything', '/category/:categoryId', '/product/:id',
  '/manufacturer/:id', '/vendor/:id', '/t/:systemName', '/tag/:id', '/compare', '/services',
  '/cart', '/checkout', '/order-completed', '/payment/mobile/:providerRef',
  '/payment-status/:orderNumber', '/payment/instructions/:orderNumber', '/order-status',
  '/track/:trackingNumber', '/track/share/:token', '/login', '/register', '/apply-to-sell',
  '/account', '/account/dashboard', '/account/orders', '/account/orders/:orderNumber',
  '/account/addresses', '/account/wallet', '/account/statement', '/account/wishlist'];
const JOURNEY_RANK = Object.fromEntries(JOURNEY.map((r, i) => [r, i]));
const journeyRank = (r) => JOURNEY_RANK[r] ?? 999;

// the order people appear in the manual: the customer's story first, then the people who serve it
const SURFACE_RANK = { 'Storefront': 0, 'My account': 1, 'Seller portal': 2, 'Outlet / agent': 3, 'Admin': 4 };
const PERSON_RANK = { [SHOPPER]: 0, [SELLER]: 1, [AGENT]: 2 };

const planned = routes.map((r) => {
  const who = personFor(r);
  const email = who.email;
  return {
    whoBasis: who.basis,
    route: r.route,
    page: r.page,
    surface: r.surface,
    area: r.area || '',
    areaName: areaById[r.area]?.name ?? '',
    stage: stageOf(r.area),
    stageName: stageName(r.area),
    email,
    person: nameOf[email] ?? email,
  };
});

// sort: person first (customer story, then staff by the stage their area sits in), then stage, then surface
const personStage = {};
for (const p of planned) {
  const s = personStage[p.email];
  if (s === undefined || p.stage < s) personStage[p.email] = p.stage;
}
planned.sort((a, b) => {
  const pa = PERSON_RANK[a.email] ?? (10 + (personStage[a.email] ?? 99));
  const pb = PERSON_RANK[b.email] ?? (10 + (personStage[b.email] ?? 99));
  if (pa !== pb) return pa - pb;
  if (a.email !== b.email) return a.email.localeCompare(b.email);
  if ((SURFACE_RANK[a.surface] ?? 9) !== (SURFACE_RANK[b.surface] ?? 9)) return (SURFACE_RANK[a.surface] ?? 9) - (SURFACE_RANK[b.surface] ?? 9);
  if (journeyRank(a.route) !== journeyRank(b.route)) return journeyRank(a.route) - journeyRank(b.route);
  if (a.stage !== b.stage) return a.stage - b.stage;
  if (a.area !== b.area) return a.area.localeCompare(b.area);
  return a.route.localeCompare(b.route);
});

planned.forEach((p, i) => {
  p.order = i + 1;
  p.shot = `shots/${String(i + 1).padStart(3, '0')}-${p.route.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'home'}.jpg`;
});

writeFileSync('/tmp/claude-0/manual-plan.json', JSON.stringify(planned));
const byPerson = {};
for (const p of planned) (byPerson[p.person] ??= []).push(p);
console.log(`pages planned: ${planned.length}, across ${Object.keys(byPerson).length} people`);
for (const [person, ps] of Object.entries(byPerson)) {
  console.log(`  ${String(ps.length).padStart(3)}  ${person.padEnd(24)} ${ps[0].email.padEnd(30)} ${[...new Set(ps.map((x) => x.surface))].join(', ')}`);
}
