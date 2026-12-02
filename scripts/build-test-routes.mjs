// Every page the router declares, by surface and area, for the test workbook's "All pages" sheet.
// The area of a page is the module file its component is imported from, which is how the app is
// wired; nothing is guessed.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const app = readFileSync('packages/web/src/app.jsx', 'utf8');
const areas = new Set(JSON.parse(readFileSync('packages/shared/data/areas.json', 'utf8')).map((a) => a.code));
const component = new Map();
for (const m of app.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)) {
  for (const name of m[1].split(',').map((s) => s.trim().split(' as ').pop()).filter(Boolean)) {
    component.set(name, m[2]);
  }
}
const seen = new Set();
const rows = [];
for (const m of app.matchAll(/<Route\s+path="([^"]+)"\s+element=\{\s*(?:store\(\s*)?<\s*([A-Za-z0-9_]+)/g)) {
  const [, route, comp] = m;
  if (seen.has(route)) continue;
  seen.add(route);
  const file = (component.get(comp) ?? '').split('/').pop().replace('.jsx', '');
  const head = file.split('-')[0].toUpperCase();
  const surface = route.startsWith('/outlet') || route.startsWith('/field') ? 'Outlet / agent'
    : route.startsWith('/account/seller') ? 'Seller portal'
      : route.startsWith('/account') ? 'My account'
        : route.startsWith('/admin') ? 'Admin' : 'Storefront';
  rows.push({ route, surface, page: comp, file, area: areas.has(head) ? head : '' });
}
mkdirSync('trace', { recursive: true });
writeFileSync('trace/test-routes.json', JSON.stringify(rows, null, 1));
console.log(`pages: ${rows.length}`);
