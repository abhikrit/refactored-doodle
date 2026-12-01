// Browser tests for PRD-INT, named by AC ID: the API clients and versions page (PRD-INT-001),
// the notification addresses and their history (PRD-INT-003), the outbound-message log with its
// dead-letter list (PRD-INT-004), the connections page (PRD-INT-005), posting and reconciliation
// (PRD-INT-006), the submissions approval queue (PRD-INT-009) and the integration console
// (PRD-INT-002).

import {
  test, describe, before, after,
} from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const require = createRequire(import.meta.url);
const BASE = process.env.PROTOTYPE_URL ?? 'http://localhost:4000';
const SHOTS = 'trace/screens';

let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch {
  try {
    ({ chromium } = require('/opt/pw-browsers/../node-tools/node_modules/playwright/index.js'));
  } catch {
    try {
      ({ chromium } = require('/opt/node-tools/node_modules/playwright/index.js'));
    } catch { chromium = null; }
  }
}

let reachable = false;
try {
  const res = await fetch(`${BASE}/api/meta`);
  reachable = res.ok;
} catch { reachable = false; }

const skip = !chromium
  ? 'playwright is not installed'
  : !reachable
    ? `nothing is serving ${BASE} - run npm run dev first`
    : false;

let browser;
before(async () => {
  if (skip) return;
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); });

async function contextAsync({ width = 1440, height = 1600 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  return { context, page };
}

/** Signs in and makes sure the session really belongs to that user before the test goes on. */
async function signInAsync(page, email, password = 'demo') {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    // eslint-disable-next-line no-await-in-loop
    if ((await page.locator('#login-email').count()) === 0) return;
    // eslint-disable-next-line no-await-in-loop
    await page.fill('#login-email', email);
    // eslint-disable-next-line no-await-in-loop
    await page.fill('#login-password', password);
    // eslint-disable-next-line no-await-in-loop
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(900);
    // eslint-disable-next-line no-await-in-loop
    const who = await page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const res = await fetch('/api/identity/me', { headers: { 'x-session': session } });
      const text = await res.text();
      try { return text ? JSON.parse(text)?.email ?? null : null; } catch { return null; }
    });
    if (who === email) return;
  }
  throw new Error(`the browser session did not become ${email}`);
}

function callerAsync(page) {
  return async (verb, path, body) => page.evaluate(async (args) => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    const res = await fetch(args.path, {
      method: args.verb,
      headers: { 'content-type': 'application/json', 'x-session': session },
      body: args.body === null ? undefined : JSON.stringify(args.body),
    });
    try { return await res.json(); } catch { return { ok: false, status: res.status }; }
  }, { verb, path, body: body ?? null });
}

const mark = () => String(Date.now()).slice(-6);

describe('PRD-INT in the browser', { skip }, () => {
  test('AC-INT-001-01-08', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/api-clients`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      // the page offers exactly the scope catalogue of BR-INT-006
      for (const scope of ['products.read', 'products.write', 'orders.read', 'webhooks.manage']) {
        assert.equal(await page.getByLabel(scope, { exact: true }).count(), 1, scope);
      }
      await page.getByLabel('System name').fill(`A browser partner ${m}`);
      await page.getByLabel('products.read', { exact: true }).check();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("A browser partner ${m}")`).first();
      assert.equal(await row.count(), 1, 'the client is registered');
      const text = await row.textContent();
      assert.match(text, /products\.read/, 'with the scope it was given');
      assert.equal(/products\.write/.test(text), false, 'and no other');
      await page.screenshot({ path: `${SHOTS}/int-001-api-clients.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-001-04-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/api-clients`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Versions', exact: true }).click();
      await page.waitForTimeout(500);
      const v1 = page.locator('tr:has-text("v1")').first();
      assert.equal(await v1.count(), 1, 'v1 is published');
      await v1.getByRole('button', { name: 'Give notice', exact: true }).click();
      await page.waitForTimeout(900);
      const after = await page.locator('tr:has-text("v1")').first().textContent();
      assert.match(after, /Deprecated/, 'the version carries its notice');
      assert.ok(/20\d\d/.test(after), 'and the date it stops working');
      await page.screenshot({ path: `${SHOTS}/int-001-versions.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-003-02-03', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/notifications-out`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      await page.getByLabel('Address').fill(`http://insecure-${m}.example/hook`);
      await page.getByLabel('order.placed', { exact: true }).check();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const body = await page.locator('body').textContent();
      assert.match(body, /must start with https/, 'the address is refused with its message');
      assert.equal(
        await page.locator(`tr:has-text("insecure-${m}")`).count(),
        0,
        'and nothing is saved',
      );
      await page.screenshot({ path: `${SHOTS}/int-003-https-only.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-003-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/notifications-out`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      await page.getByLabel('Address').fill(`https://partner-${m}.example/hook`);
      await page.getByLabel('order.paid', { exact: true }).check();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("partner-${m}")`).first();
      assert.equal(await row.count(), 1, 'the address is saved');
      assert.match(await row.textContent(), /PendingVerification/, 'waiting for our check');
      await row.getByRole('button', { name: 'Confirm', exact: true }).click();
      await page.waitForTimeout(900);
      const after = await page.locator(`tr:has-text("partner-${m}")`).first().textContent();
      assert.match(after, /Active/, 'and it receives once the address answers');
      await page.screenshot({ path: `${SHOTS}/int-003-subscriptions.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-004-01-03', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/system/outbound-messages`, { waitUntil: 'networkidle' });
      const call = callerAsync(page);
      // one exchange that worked and one that did not, so the view has something to show
      await call('POST', '/api/integrations/messages', {
        channel: `browser-health-${m}`, messageType: 'probe', payload: { m },
      });
      await call('POST', '/api/integrations/delivery-task', { channel: `browser-health-${m}` });
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'How they are going', exact: true }).click();
      await page.waitForTimeout(700);
      const row = page.locator(`tr:has-text("browser-health-${m}")`).first();
      assert.equal(await row.count(), 1, 'the connection is listed');
      const text = await row.textContent();
      assert.match(text, /\d/, 'with its counts');
      assert.match(text, /ms|-/, 'its wait');
      await page.screenshot({ path: `${SHOTS}/int-004-health.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-004-02-04', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/system/outbound-messages`, { waitUntil: 'networkidle' });
      const call = callerAsync(page);
      await call('POST', '/api/integrations/messages', {
        channel: `browser-dead-${m}`, messageType: 'probe', payload: { m },
      });
      await call('POST', '/api/integrations/delivery-task', {
        permanentFailChannel: `browser-dead-${m}`, channel: `browser-dead-${m}`,
      });
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Not delivered', exact: true }).click();
      await page.waitForTimeout(700);
      const row = page.locator(`tr:has-text("browser-dead-${m}")`).first();
      assert.equal(await row.count(), 1, 'it is kept for investigation');
      await row.getByRole('button', { name: 'Send again', exact: true }).click();
      await page.waitForTimeout(800);
      assert.match(await page.locator('body').textContent(), /Enter a reason/, 'a reason is needed');
      await page.getByLabel('Reason', { exact: true }).fill('the receiver is back');
      await page.locator(`tr:has-text("browser-dead-${m}")`).first()
        .getByRole('button', { name: 'Send again', exact: true })
        .click();
      await page.waitForTimeout(900);
      assert.match(await page.locator('body').textContent(), /queued again/, 'then it is queued again');
      await page.screenshot({ path: `${SHOTS}/int-004-dead-letter.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-005-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/connections`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      await page.getByLabel('System').first().fill(`Browser.Erp.${m}`);
      await page.getByLabel('Kind').selectOption('ERP');
      await page.getByLabel('Address').fill('https://erp.example/api');
      await page.getByLabel('Sign-in secret').fill(`secret-${m}`);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("Browser.Erp.${m}")`).first();
      assert.equal(await row.count(), 1, 'the connection is set up');
      const text = await row.textContent();
      assert.match(text, /ERP/);
      assert.match(text, /kept/, 'the secret is kept, not shown');
      assert.equal(text.includes(`secret-${m}`), false, 'and never displayed');
      await page.screenshot({ path: `${SHOTS}/int-005-connections.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-006-02-02', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      // the connection belongs to an administrator; closing a period and resolving a difference
      // are Finance permissions, so the page itself is opened as finance staff
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/connections`, { waitUntil: 'networkidle' });
      const call = callerAsync(page);
      // the adapter the SAGE 200 connector uses is installed under this system name
      const systemName = 'SAGE200';
      await call('POST', '/api/integrations/connectors', {
        systemName,
        adapterType: 'SAGE200',
        environment: 'Test',
        endpointUrl: 'https://sage.example/api',
        isActive: true,
        postingMode: 'per order',
      });
      // the generic ERP adapter answers for this connector, so the batch can be posted
      await call('POST', '/api/integrations/erp/postings', {
        order: {
          id: 99000 + Number(m), orderNumber: `BRW-${m}`, total: 1234, taxTotal: 123,
        },
        postingType: 'Sales',
        systemName,
      });
      await signInAsync(page, 'finance@example.com');
      await page.goto(`${BASE}/admin/sales/accounts-posting`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      await page.getByLabel('System').first().fill(systemName);
      await page.getByRole('button', { name: 'Close the period', exact: true }).click();
      await page.waitForTimeout(800);
      await page.getByRole('button', { name: 'Send now', exact: true }).click();
      await page.waitForTimeout(900);
      const posted = page.locator(`tr:has-text("${systemName}"):has-text("1234")`).first();
      assert.equal(await posted.count(), 1, 'the batch is listed');
      assert.match(await posted.textContent(), /Posted/, 'and was accepted');

      // a difference the accounts system reports is listed and closed with a note
      const reconciled = await call('POST', '/api/integrations/posting/reconcile', {
        systemName,
        totalsFromExternal: [{
          postingType: 'Sales',
          periodStart: (await call('GET', `/api/integrations/posting/batches?systemName=${encodeURIComponent(systemName)}`))
            .batches.find((b) => Number(b.amount) === 1234).periodStart,
          amount: 1200,
        }],
      });
      assert.equal(reconciled.ok, true, JSON.stringify(reconciled).slice(0, 200));
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const difference = page.locator('tr:has-text("total differs")').first();
      assert.equal(await difference.count(), 1, 'the difference is listed');
      await difference.getByRole('button', { name: 'Close', exact: true }).click();
      await page.waitForTimeout(800);
      assert.match(await page.locator('body').textContent(), /Enter a reason/, 'a note is needed');
      await page.getByLabel('Note', { exact: true }).fill('a timing difference the next period carries');
      await page.locator('tr:has-text("total differs")').first()
        .getByRole('button', { name: 'Close', exact: true })
        .click();
      await page.waitForTimeout(900);
      assert.match(await page.locator('body').textContent(), /difference is closed/, 'then it is closed');
      await page.screenshot({ path: `${SHOTS}/int-006-posting.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-009-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = callerAsync(page);
      const systemName = `Browser.Regulator.${m}`;
      await call('POST', '/api/integrations/connectors', {
        systemName,
        adapterType: 'Government',
        environment: 'Test',
        endpointUrl: 'https://regulator.example/api',
        isActive: true,
      });
      await page.goto(`${BASE}/admin/reports/government-submissions`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      await page.getByLabel('System').first().fill(systemName);
      await page.getByLabel('What is being sent').fill(`a quarterly report ${m}`);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const body = await page.locator('body').textContent();
      assert.match(body, /waits for a second person/, 'it waits for approval');
      assert.match(body, /Nothing has been sent/, 'and nothing has been sent');
      const row = page.locator(`tr:has-text("${systemName}")`).first();
      assert.match(await row.textContent(), /PendingApproval/);
      await page.screenshot({ path: `${SHOTS}/int-009-submissions.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-009-01-03', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = callerAsync(page);
      const systemName = `Browser.Own.${m}`;
      await call('POST', '/api/integrations/connectors', {
        systemName,
        adapterType: 'Government',
        environment: 'Test',
        endpointUrl: 'https://regulator.example/api',
        isActive: true,
      });
      await page.goto(`${BASE}/admin/reports/government-submissions`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      await page.getByLabel('System').first().fill(systemName);
      await page.getByLabel('What is being sent').fill(`my own report ${m}`);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("${systemName}")`).first();
      await row.getByRole('button', { name: 'Approve', exact: true }).click();
      await page.waitForTimeout(900);
      const body = await page.locator('body').textContent();
      assert.match(body, /cannot approve a submission you prepared/, 'the preparer cannot approve it');
      const after = await page.locator(`tr:has-text("${systemName}")`).first().textContent();
      assert.match(after, /PendingApproval/, 'and nothing changed');
      await page.screenshot({ path: `${SHOTS}/int-009-own-approval.png` });
    } finally { await context.close(); }
  });

  test('AC-INT-002-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = callerAsync(page);
      await call('POST', '/api/integrations/gateway/endpoints', {
        route: `/api/v1/browser-${m}`,
        method: 'GET',
        credential: `gateway-secret-${m}`,
      });
      await page.goto(`${BASE}/admin/configuration/integration-console`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const row = page.locator(`tr:has-text("/api/v1/browser-${m}")`).first();
      assert.equal(await row.count(), 1, 'the endpoint is listed with its route');
      const text = await row.textContent();
      assert.match(text, /kept secret/, 'its credential masked');
      assert.match(text, /up/, 'and its health');
      assert.equal(text.includes(`gateway-secret-${m}`), false, 'the secret is never shown');
      await page.screenshot({ path: `${SHOTS}/int-002-console.png` });
    } finally { await context.close(); }
  });
});
