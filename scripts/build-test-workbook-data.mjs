// Builds the data behind docs/prototype/Prototype-Test-Credentials-and-Feature-Coverage.xlsx.
//
//   node scripts/verify-test-logins.mjs      (needs the prototype running: npm run dev)
//   node scripts/build-test-workbook-data.mjs
//   python3 scripts/build-test-workbook.py
//
// Nothing here is typed in by hand except the login-for-role pairing below, which is labelled in
// the workbook as a prototype convenience: the specification says who uses a feature, it does not
// name a demo account.
import fs from 'node:fs';
import { SCREEN_ROWS } from '../packages/web/src/ui/nop/screen-map.js';

const R = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const features = R('packages/shared/data/features.json');
const screens = R('packages/shared/data/screens.json');
// the roles registry in packages/shared/data carries the group and a count; the running
// prototype's /api/roles adds the feature ids, which is what this workbook needs
const prdRoles = R('trace/test-roles.json');
const trace = R('trace/trace.json');
const areas = R('packages/shared/data/areas.json');
// written by scripts/verify-test-logins.mjs, which signs each seeded account in against the
// running prototype: a credential is listed only when it has actually worked
const accounts = R('trace/test-logins.json').filter((a) => a.signsIn);

const routeOf = {};
for (const [path, ids] of Object.entries(SCREEN_ROWS)) for (const id of ids) (routeOf[id] ??= []).push(path);
const screenById = new Map(screens.map((s) => [s.id, s]));
const traceById = new Map(trace.features.map((f) => [f.id, f]));
const areaName = new Map(areas.map((a) => [a.code, a.name]));

// Which demo login stands for each role name the PRD uses in "who uses it". The PRD states who
// uses a feature; it does not state a login, so this pairing is a prototype convenience and is
// labelled as one in the workbook. Where no seeded account matches, the cell says so.
const LOGIN_FOR = {
  shoppers: 'buyer@example.com', customers: 'buyer@example.com', 'guest-shoppers': '(no sign-in - browse as a guest)',
  'kenyan-shoppers': 'buyer@example.com', 'malawian-shoppers': 'buyer@example.com',
  'malawi-post-customers': 'buyer@example.com', 'malawi-post-shoppers': 'buyer@example.com',
  'ktda-shoppers': 'buyer@example.com', 'international-shoppers': 'export.buyer@example.com',
  'international-buyers': 'export.buyer@example.com', 'the-public': '(no sign-in)', 'new-users': '(register a new account)',
  "clients-customers": 'buyer@example.com', 'small-buyers': 'buyer@example.com', beneficiaries: 'buyer@example.com',
  applicants: 'buyer@example.com', citizens: 'buyer@example.com', farmers: 'buyer@example.com',
  'shoppers-with-disabilities': 'buyer@example.com', 'shoppers-and-staff-with-disabilities': 'buyer@example.com',
  'shoppers-in-low-connectivity-areas': 'buyer@example.com', 'shoppers-on-basic-phones': 'buyer@example.com',
  'walk-in-customers': 'agent.lilongwe@example.com', 'business-buyers': 'company.buyer@example.com',
  'small-businesses': 'company.buyer@example.com', suppliers: 'seller@example.com',
  'procurement-staff': 'procurement@example.com', approvers: 'approver@example.com',
  sellers: 'seller@example.com', 'service-providers': 'seller@example.com', partners: 'seller@example.com',
  affiliates: 'seller@example.com', 'finance-staff': 'finance@example.com', 'malawi-post-finance': 'finance@example.com',
  'ktda-finance': 'finance@example.com', 'finance-and-fraud-staff': 'finance@example.com',
  'finance-and-legal-staff': 'finance@example.com', 'marketing-staff': 'marketing@example.com',
  'catalogue-and-marketing-staff': 'marketing@example.com', 'catalogue-staff': 'catalogue@example.com',
  'catalogue-managers': 'catalogue@example.com', 'logistics-staff': 'logistics@example.com',
  'logistics-managers': 'logistics@example.com', 'ktda-logistics': 'logistics@example.com',
  'sales-and-logistics-staff': 'logistics@example.com', 'warehouse-and-outlet-staff': 'warehouse@example.com',
  couriers: 'courier.one@example.com', 'malawi-post-couriers': 'courier.one@example.com',
  'support-staff': 'support@example.com', 'support-managers': 'support.manager@example.com',
  'support-and-client-staff': 'support@example.com', auditors: 'auditor@example.com',
  regulators: 'auditor@example.com', 'tax-authorities': 'auditor@example.com',
  'compliance-staff': 'compliance@example.com', 'fraud-and-compliance-staff': 'compliance@example.com',
  'programme-and-compliance-staff': 'compliance@example.com', 'security-team': 'security@example.com',
  'security-and-fraud-staff': 'security@example.com', 'fraud-and-security-staff': 'security@example.com',
  'fraud-staff': 'risk@example.com', 'platform-team': 'admin@example.com', 'it-teams': 'admin@example.com',
  it: 'admin@example.com', 'client-administrators': 'admin@example.com', 'client-staff': 'admin@example.com',
  clients: 'admin@example.com', 'all-clients': 'admin@example.com', 'new-clients': 'admin@example.com',
  'client-management': 'admin@example.com', 'client-managers': 'admin@example.com',
  'client-operations-staff': 'operations@example.com', 'client-sales-staff': 'admin@example.com',
  operations: 'operations@example.com', 'operations-staff': 'operations@example.com',
  'operations-managers': 'operations@example.com', 'stock-staff': 'stock@example.com',
  'stock-planners': 'stock@example.com', 'warehouse-staff': 'warehouse@example.com',
  'quality-staff': 'quality@example.com', 'content-staff': 'content@example.com',
  'content-and-legal-staff': 'content.approver@example.com', translators: 'content@example.com',
  'government-agencies': 'agency.officer@example.com', 'outlet-staff': 'agent.lilongwe@example.com',
  'outlet-agents': 'agent.lilongwe@example.com', 'post-office-staff': 'agent.lilongwe@example.com',
  agents: 'agent.lilongwe@example.com', 'field-agents': 'agent.lilongwe@example.com',
  'malawi-post-field-staff': 'agent.lilongwe@example.com', 'programme-staff': 'programme@example.com',
  'programme-funders': 'programme@example.com', funders: 'programme@example.com',
  analysts: 'admin@example.com', 'legal-staff': 'admin@example.com', 'legal-and-sales-staff': 'admin@example.com',
  management: 'admin@example.com', 'malawi-post': 'admin@example.com', 'malawi-post-operations': 'operations@example.com',
  ktda: 'admin@example.com', 'ktda-staff': 'admin@example.com', 'ktda-export-staff': 'export.buyer@example.com',
  'export-staff': 'logistics@example.com', staff: 'admin@example.com', 'all-users': 'buyer@example.com',
  'sales-staff': 'admin@example.com',
};
const slug = (s) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const loginsForFeature = (f) => {
  const names = String(f.whoUsesIt ?? '').split(/;|,| and /).map((x) => slug(x)).filter(Boolean);
  const out = [];
  for (const n of names) { const l = LOGIN_FOR[n]; if (l && !out.includes(l)) out.push(l); }
  return out;
};

const featureRows = features.map((f) => {
  const t = traceById.get(f.id) ?? {};
  const scr = f.screens ?? [];
  const routes = [...new Set(scr.flatMap((id) => routeOf[id] ?? []))];
  const logins = loginsForFeature(f);
  return {
    id: f.id, area: f.area, areaName: areaName.get(f.area) ?? '', name: f.clientName || f.name,
    whoUsesIt: f.whoUsesIt ?? '', phase: f.phase, pack: f.pack ?? '',
    built: t.state === 'built' ? 'Yes' : 'No',
    acs: t.criteria ?? 0, acsPassing: t.criteriaPassing ?? 0,
    held: f.held ? (f.heldBy ?? []).join(', ') : '',
    mock: f.external ? 'Yes' : '',
    licensed: f.licensed ? 'Yes' : '',
    screens: scr.join(' '),
    routes: routes.join('  '),
    testableOnScreen: routes.length > 0 ? 'Yes' : (scr.length === 0 ? 'No screen in the specification' : 'Screen row not yet paired to a page'),
    signInAs: logins.join('  ') || '(not derivable from "who uses it" - use admin@example.com)',
  };
});

const roleRows = prdRoles.map((r) => ({
  role: r.name, id: r.id, features: r.features.length,
  login: LOGIN_FOR[r.id] ?? '(no seeded account - use admin@example.com)',
  featureIds: r.features.join(' '),
}));

const screenRows = screens.map((s) => ({
  id: s.id, area: s.area, surface: s.surfaceLabel, screen: s.screen,
  features: (s.features ?? []).join(' '), nativeOrNew: s.nativeOrNew,
  route: (routeOf[s.id] ?? []).join('  '),
  status: (routeOf[s.id] ?? []).length > 0 ? 'Paired to a page' : 'Not paired - not reported as served',
}));

const accountRows = accounts.map((a) => ({
  email: a.email, password: 'demo', name: a.name,
  roles: a.roles.join(', '),
  pack: a.email === 'agent.lilongwe@example.com' ? 'Malawi Post pack only'
    : a.email === 'depot.nairobi@example.com' ? 'KTDA pack only' : 'Both packs',
  vendor: a.vendor ?? '',
}));

fs.writeFileSync('trace/test-workbook-data.json', JSON.stringify({
  featureRows, roleRows, screenRows, accountRows,
}, null, 1));
console.log('features', featureRows.length, '| roles', roleRows.length, '| screens', screenRows.length, '| logins', accountRows.length);
console.log('features testable on a paired page:', featureRows.filter((f) => f.testableOnScreen === 'Yes').length);
console.log('features whose §11.1 row is not yet paired:', featureRows.filter((f) => f.testableOnScreen.startsWith('Screen row')).length);
console.log('features with no screen in the specification:', featureRows.filter((f) => f.testableOnScreen.startsWith('No screen')).length);
console.log('features with a login derived from "who uses it":', featureRows.filter((f) => !f.signInAs.startsWith('(not')).length);
