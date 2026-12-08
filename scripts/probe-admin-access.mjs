// Which of the demonstration logins hold Security.AccessAdminPanel, measured by opening an admin
// page as each of them. Written to trace/admin-access.json so the manual plan uses a measured fact
// rather than an assumption about what a role can see.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const BASE = 'http://127.0.0.1:4000';
const logins = JSON.parse(readFileSync('trace/test-logins.json', 'utf8')).filter((l) => l.signsIn !== false);
const b = await chromium.launch({ args: ['--no-sandbox'] });
const out = {};
for (const l of logins) {
  const ctx = await b.newContext({ viewport: { width: 1100, height: 700 } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  try {
    await p.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await p.fill('#login-email', l.email);
    await p.fill('#login-password', l.password ?? 'demo');
    await p.getByRole('button', { name: 'Log in', exact: true }).click();
    await p.waitForTimeout(900);
    await p.goto(`${BASE}/admin`, { waitUntil: 'networkidle' });
    await p.waitForTimeout(300);
    const t = (await p.locator('body').innerText()).replace(/\s+/g, ' ');
    out[l.email] = { admin: !/Access denied/i.test(t), chars: t.length };
  } catch (e) { out[l.email] = { admin: false, error: String(e).split('\n')[0].slice(0, 80) }; }
  await ctx.close();
}
await b.close();
writeFileSync('trace/admin-access.json', JSON.stringify(out, null, 1));
const yes = Object.entries(out).filter(([, v]) => v.admin).map(([k]) => k);
const no = Object.entries(out).filter(([, v]) => !v.admin).map(([k]) => k);
console.log(`hold Security.AccessAdminPanel (${yes.length}): ${yes.join(', ')}`);
console.log(`\ndo not (${no.length}): ${no.join(', ')}`);
