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
import { LOGIN_FOR } from './lib/login-for.mjs';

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
