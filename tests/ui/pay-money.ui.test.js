// Browser tests for the money-in-and-out screens, named by AC ID.
//
//   npm run dev        (serves http://localhost:4000)
//   npm run test:ui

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
    ({ chromium } = require('/opt/node-tools/node_modules/playwright/index.js'));
  } catch { chromium = null; }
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
// A suite that switches the client pack re-seeds the store, so it puts the default pack back
// before it finishes. Without this, every suite that runs after it reads another client's store
// and fails for a reason that has nothing to do with the feature it tests.
async function restoreDefaultPackAsync() {
  try {
    await fetch(`${BASE}/api/platform/packs/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': 'ui-pack-restore', 'x-store-id': '1' },
      body: JSON.stringify({ clientId: 'MPC', storeId: 1 }),
    });
  } catch { /* the prototype is already gone; nothing to restore */ }
}

after(async () => {
  await restoreDefaultPackAsync();
  await browser?.close();
});

/**
 * Signs a member of staff in. Applying a client pack re-seeds the store, so a context opened to
 * read what another context just wrote does not apply it again.
 */
async function signedInAsync(email, viewport = { width: 1440, height: 950 }, applyPack = true) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await context.newPage();
  if (applyPack) {
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      await fetch('/api/platform/packs/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: JSON.stringify({ clientId: 'MPC', storeId: 1 }),
      });
    });
  }
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', email);
  await page.fill('#login-password', 'demo');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForTimeout(900);
  return { context, page };
}

/** A shopper of this run, paid by bank transfer, so a statement line can be matched to it. */
async function bankOrderAsync(page) {
  return page.evaluate(async () => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    const call = async (verb, path, body) => {
      const res = await fetch(path, {
        method: verb,
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return res.json();
    };
    const stamp = String(Date.now()).slice(-7);
    const registered = await call('POST', '/api/identity/register', {
      email: `money-ui-${stamp}@example.com`,
      password: 'Prototype-2026',
      firstName: 'Money',
      lastName: 'Shopper',
      phone: `+2659${stamp}`,
      policyAccepted: true,
    });
    if (registered.ok !== true) return { ok: false, message: registered.message };
    const products = await call('GET', '/api/catalogue/products');
    const item = products.find((p) => p.isShipEnabled !== false && p.vendorId) ?? products[0];
    await call('POST', '/api/checkout-area/cart/items', { productId: item.id, quantity: 1 });
    const placed = await call('POST', '/api/checkout-area/checkout/confirm', {
      paymentMethodSystemName: 'Payments.BankTransfer',
      termsAccepted: true,
    });
    if (placed.ok !== true) return placed;
    const instructions = await call('GET', `/api/payments/bank/instructions/${placed.orders[0].orderNumber}`);
    return { ...placed, reference: instructions.reference, amount: instructions.amount };
  });
}

describe('PRD-PAY-014 reconciliation in the browser', { skip }, () => {
  test('AC-PAY-014-01-02', async () => {
    // "finance staff open the reconciliation screen, then they can filter and resolve each
    //  exception with a mandatory note; every resolution is audited"
    const shopper = await signedInAsync('buyer@example.com', { width: 1100, height: 900 });
    const order = await bankOrderAsync(shopper.page);
    assert.equal(order.ok, true, order.failures?.[0]?.message ?? order.message ?? 'the order was placed');
    await shopper.context.close();

    const { context, page } = await signedInAsync('finance@example.com');
    await page.goto(`${BASE}/admin/sales/reconciliation`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    // a line whose amount differs from the order: an exception to work through
    await page.getByLabel('Payment reference', { exact: false }).first().fill(order.reference);
    await page.getByLabel('Amount', { exact: false }).first().fill(String(Number(order.amount) + 7));
    await page.getByRole('button', { name: 'Match these lines' }).click();
    await page.waitForTimeout(800);
    let body = await page.locator('main').innerText();
    assert.match(body, /exception\(s\) to work through/);
    assert.match(body, /Unmatched - provider only/, 'with its BR-PAY-060 class');
    await page.screenshot({ path: `${SHOTS}/pay-014-reconciliation.png`, fullPage: true });

    // resolving without a note is refused
    await page.getByRole('button', { name: 'Resolve' }).first().click();
    await page.waitForTimeout(600);
    body = await page.locator('main').innerText();
    assert.match(body, /A note is needed/, 'the note is mandatory');

    await page.locator('input[placeholder="what you found"]').first().fill('the bank sent the wrong amount; corrected on their side');
    await page.getByRole('button', { name: 'Resolve' }).first().click();
    await page.waitForTimeout(700);
    body = await page.locator('main').innerText();
    assert.match(body, /resolved and the note is on the audit trail/);
    await context.close();
  });
});

describe('PRD-PAY-015 fee schedules in the browser', { skip }, () => {
  test('AC-PAY-015-02-01', async () => {
    // "a new fee schedule version is saved with a future effective date ... the previous version
    //  applies; the order records the version used"
    const { context, page } = await signedInAsync('finance@example.com');
    await page.goto(`${BASE}/admin/configuration/fee-schedules`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    const method = page.getByLabel('Payment method', { exact: false }).first();
    const options = await method.locator('option').all();
    await method.selectOption(await options[1].getAttribute('value'));
    await page.getByLabel('Value', { exact: false }).first().fill('45');
    await page.getByRole('button', { name: 'Save version' }).click();
    await page.waitForTimeout(700);
    let body = await page.locator('main').innerText();
    assert.match(body, /Version 1 saved/);
    assert.match(body, /keeps the version in force when it was placed/);

    // a second version, dated tomorrow: it is listed as not yet in force
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
    await method.selectOption(await options[1].getAttribute('value'));
    await page.getByLabel('Value', { exact: false }).first().fill('95');
    await page.getByLabel('Effective from', { exact: false }).first().fill(tomorrow);
    await page.getByRole('button', { name: 'Save version' }).click();
    await page.waitForTimeout(700);
    body = await page.locator('main').innerText();
    assert.match(body, /Version 2 saved/);
    assert.match(body, /not yet/, 'the future version is marked as not yet in force');
    await page.screenshot({ path: `${SHOTS}/pay-015-fee-schedules.png`, fullPage: true });
    await context.close();
  });
});

describe('PRD-PAY-018 risk rules in the browser', { skip }, () => {
  test('AC-PAY-018-02-01', async () => {
    // "a rule is created, changed, enabled or disabled, then who, when, old and new values are
    //  audited"
    const { context, page } = await signedInAsync('risk@example.com');
    await page.goto(`${BASE}/admin/configuration/risk-rules`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    await page.getByLabel('Name', { exact: false }).first().fill('More than three attempts in ten minutes');
    await page.getByLabel('Threshold', { exact: false }).first().fill('3');
    await page.getByLabel('Window', { exact: false }).first().fill('10');
    assert.equal(await page.getByRole('button', { name: 'Save rule' }).isDisabled(), false, 'the form is filled');
    await page.getByRole('button', { name: 'Save rule' }).click();
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /is version 1/, body.slice(0, 300));
    assert.match(body, /More than three attempts in ten minutes/);
    await page.screenshot({ path: `${SHOTS}/pay-018-risk-rules.png`, fullPage: true });

    await page.getByRole('button', { name: 'Switch off' }).first().click();
    await page.waitForTimeout(700);
    body = await page.locator('main').innerText();
    assert.match(body, /Off/, 'the rule can be switched off');

    await context.close();

    // the audit trail carries both changes, read by the role that may see it
    const auditor = await signedInAsync('admin@example.com', { width: 1280, height: 900 }, false);
    const audited = await auditor.page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const res = await fetch('/api/security/audit?event=AUD-PAY-003', { headers: { 'x-session': session } });
      const payload = await res.json();
      const rows = Array.isArray(payload) ? payload : (payload.entries ?? []);
      return rows.filter((e) => e.entity === 'RiskRule').map((e) => ({ before: e.before, after: e.after, actor: e.actor }));
    });
    assert.ok(audited.length >= 2, 'the rule being created and switched off are both audited');
    assert.ok(audited.some((e) => e.actor === 'risk@example.com'), 'with who did it');
    assert.ok(audited.some((e) => e.before && e.after), 'and the old and the new values');
    await auditor.context.close();
  });
});
