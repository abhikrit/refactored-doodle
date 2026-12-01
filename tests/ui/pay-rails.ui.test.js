// Browser tests for the payment rails' screens, named by AC ID.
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

async function applyAsync(page, client) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.evaluate(async (c) => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    await fetch('/api/platform/packs/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': session },
      body: JSON.stringify({ clientId: c, storeId: 1 }),
    });
  }, client);
  await page.reload({ waitUntil: 'networkidle' });
}

/** A shopper of this run places an order with the method given. */
async function placeOrderAsync(page, systemName) {
  return page.evaluate(async (method) => {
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
      email: `rails-ui-${stamp}@example.com`,
      password: 'Prototype-2026',
      firstName: 'Rails',
      lastName: 'Shopper',
      phone: `+2659${stamp}`,
      policyAccepted: true,
    });
    if (registered.ok !== true) return { ok: false, message: registered.message ?? 'not registered' };
    const products = await call('GET', '/api/catalogue/products');
    const item = products.find((p) => p.isShipEnabled !== false && p.vendorId) ?? products[0];
    await call('POST', '/api/checkout-area/cart/items', { productId: item.id, quantity: 1 });
    return call('POST', '/api/checkout-area/checkout/confirm', {
      paymentMethodSystemName: method,
      termsAccepted: true,
      paymentData: { phone: '265880000001' },
    });
  }, systemName);
}

describe('PRD-PAY-004 the mobile-money wait in the browser', { skip }, () => {
  test('AC-PAY-004-02-01', async () => {
    // "a QR code with the payment reference is shown and the result is handled as in story 01"
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await applyAsync(page, 'MPC');
    const placed = await placeOrderAsync(page, 'Payments.TnmMpamba');
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');

    await page.goto(`${BASE}/payment/mobile/${placed.payment.providerRef}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    const body = await page.locator('main').innerText();
    assert.match(body, /Check your phone/, 'the page says the push was sent');
    assert.match(body, /Confirm the payment request/, 'and what the shopper must do');
    assert.match(body, /TNM Mpamba/);

    await page.getByRole('button', { name: 'Show the QR code' }).click();
    await page.waitForTimeout(500);
    const withQr = await page.locator('main').innerText();
    assert.match(withQr, /qr\?ref=/, 'the QR payload carries the payment reference');
    assert.match(withQr, /Payment reference/);
    await page.screenshot({ path: `${SHOTS}/pay-004-mobile-waiting.png`, fullPage: true });

    // the result is handled as in story 01: the callback marks the order paid and the page follows it
    await page.evaluate(async (providerRef) => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      await fetch('/api/payments/callback', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: JSON.stringify({ providerRef, accept: true }),
      });
    }, placed.payment.providerRef);
    await page.waitForTimeout(4500);
    const done = await page.locator('main').innerText();
    assert.match(done, /Payment received/, 'the page shows the payment arrived');
    await context.close();
  });
});

describe('PRD-PAY-005 the bank transfer reference in the browser', { skip }, () => {
  test('AC-PAY-005-01-01', async () => {
    // "a unique payment reference is generated (BR-PAY-020) and shown with the client's bank
    //  details on the confirmation page and email"
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await applyAsync(page, 'MPC');
    const placed = await placeOrderAsync(page, 'Payments.BankTransfer');
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
    const orderNumber = placed.orders[0].orderNumber;

    await page.goto(`${BASE}/payment/instructions/${orderNumber}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    const body = await page.locator('main').innerText();
    assert.match(body, /Pay by bank transfer/);
    assert.match(body, /BT-[0-9A-Z]{11}/, 'the reference is shown');
    assert.match(body, new RegExp(orderNumber), 'for that order');
    await page.screenshot({ path: `${SHOTS}/pay-005-bank-instructions.png`, fullPage: true });
    await context.close();
  });
});

describe('PRD-PAY-008 the counter in the browser', { skip }, () => {
  test('AC-PAY-008-02-02', async () => {
    // "outlet staff take the cash and confirm, then the transaction is Successful,
    //  MarkOrderAsPaidAsync is called, a receipt is printed and the amount is added to the staff
    //  member's open shift"
    const shopper = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const shopperPage = await shopper.newPage();
    await applyAsync(shopperPage, 'MPC');
    const placed = await placeOrderAsync(shopperPage, 'Payments.CashAtOutlet');
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
    const orderNumber = placed.orders[0].orderNumber;
    const instructions = await shopperPage.evaluate(async (order) => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const res = await fetch(`/api/payments/cash/instructions/${order}`, { headers: { 'x-session': session } });
      return res.json();
    }, orderNumber);
    assert.match(instructions.reference, /^OC-/, 'the shopper has a reference to present');
    await shopper.close();

    const agent = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 2 });
    const page = await agent.newPage();
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.fill('#login-email', 'agent.lilongwe@example.com');
    await page.fill('#login-password', 'demo');
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForTimeout(900);

    await page.goto(`${BASE}/admin/outlet/payments`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    assert.match(await page.locator('main').innerText(), new RegExp(instructions.reference), 'the reference is waiting at the counter');

    const outlet = page.getByLabel('Outlet', { exact: false }).first();
    const options = await outlet.locator('option').all();
    await outlet.selectOption(await options[1].getAttribute('value'));
    await page.getByRole('button', { name: 'Open a shift' }).click();
    await page.waitForTimeout(500);

    await page.getByLabel('Payment reference', { exact: false }).first().fill(instructions.reference);
    await page.getByRole('button', { name: 'Take the cash' }).click();
    await page.waitForTimeout(800);
    const after = await page.locator('main').innerText();
    assert.match(after, new RegExp(`Order ${orderNumber} is paid`), 'the order is paid');
    assert.match(after, /receipt is printed/);
    assert.match(after, /on the open shift/, 'and the cash is on the shift');
    await page.screenshot({ path: `${SHOTS}/pay-008-outlet-payments.png`, fullPage: true });
    await agent.close();
  });
});
