// Browser tests for the control-and-reporting screens, named by AC ID.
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

async function signedInAsync(email, applyPack = true) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 2 });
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

/** A shopper of this run with a mobile-money payment still pending. */
async function pendingOrderAsync(page) {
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
      email: `control-ui-${stamp}@example.com`,
      password: 'Prototype-2026',
      firstName: 'Control',
      lastName: 'Shopper',
      phone: `+2659${stamp}`,
      policyAccepted: true,
    });
    if (registered.ok !== true) return { ok: false, message: registered.message };
    const products = await call('GET', '/api/catalogue/products');
    const item = products.find((p) => p.isShipEnabled !== false && p.vendorId) ?? products[0];
    await call('POST', '/api/checkout-area/cart/items', { productId: item.id, quantity: 1 });
    return call('POST', '/api/checkout-area/checkout/confirm', {
      paymentMethodSystemName: 'Payments.TnmMpamba',
      termsAccepted: true,
      paymentData: { phone: '265880000001' },
    });
  });
}

describe('PRD-PAY-019 the payments console in the browser', { skip }, () => {
  test('AC-PAY-019-01-02', async () => {
    // "when they take a manual action ... a reason is mandatory, the action calls
    //  IOrderProcessingService and is written to the audit trail"
    const shopper = await signedInAsync('buyer@example.com');
    const placed = await pendingOrderAsync(shopper.page);
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
    const orderNumber = placed.orders[0].orderNumber;
    await shopper.context.close();

    const { context, page } = await signedInAsync('finance@example.com', false);
    await page.goto(`${BASE}/admin/sales/payments-console`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    let body = await page.locator('main').innerText();
    assert.match(body, new RegExp(orderNumber), 'the payment is in the log');
    await page.screenshot({ path: `${SHOTS}/pay-019-payments-console.png`, fullPage: true });

    await page.locator('table tbody tr', { hasText: orderNumber }).first().getByRole('button', { name: 'Step in' }).click();
    await page.waitForTimeout(400);
    await page.getByLabel('Action', { exact: false }).first().selectOption('mark-paid');
    await page.getByLabel('Reason', { exact: false }).first().fill('the shopper paid at the bank counter');
    await page.getByRole('button', { name: 'Take the action' }).click();
    await page.waitForTimeout(700);
    body = await page.locator('main').innerText();
    assert.match(body, /Record what the payment was evidenced by/, 'the evidence is required to mark paid');

    await page.getByLabel('Evidence', { exact: false }).first().fill('bank slip 99114');
    await page.getByRole('button', { name: 'Take the action' }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /IOrderProcessingService\.MarkOrderAsPaidAsync/, 'through the order-processing service');
    assert.match(body, /on the audit trail/);
    assert.match(body, /bank slip 99114/, 'and the intervention is listed with its evidence');
    await context.close();
  });
});

describe('PRD-PAY-022 the disbursement batch in the browser', { skip }, () => {
  test('AC-PAY-022-01-02', async () => {
    // "a second authorised person approves it, then payouts are sent through the Payout operation
    //  of the connector SDK"
    const { context, page } = await signedInAsync('finance@example.com');
    await page.goto(`${BASE}/admin/sales/disbursements`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);

    await page.getByLabel('Batch name', { exact: false }).first().fill('farmer payout, week 48');
    await page.getByLabel('Recipient', { exact: false }).first().fill('Alinafe Phiri');
    await page.getByLabel('Account', { exact: false }).first().fill('0001');
    await page.getByLabel('Amount', { exact: false }).first().fill('12000');
    await page.getByRole('button', { name: 'Upload' }).click();
    await page.waitForTimeout(800);
    let body = await page.locator('main').innerText();
    assert.match(body, /the batch can be approved/);
    await page.screenshot({ path: `${SHOTS}/pay-022-disbursements.png`, fullPage: true });

    // the person who created it cannot approve it
    await page.getByRole('button', { name: 'Approve' }).first().click();
    await page.waitForTimeout(700);
    body = await page.locator('main').innerText();
    assert.match(body, /cannot approve it/, 'the creator is refused');
    await context.close();

    const second = await signedInAsync('finance.approver@example.com', false);
    await second.page.goto(`${BASE}/admin/sales/disbursements`, { waitUntil: 'networkidle' });
    await second.page.waitForTimeout(600);
    await second.page.getByRole('button', { name: 'Approve' }).first().click();
    await second.page.waitForTimeout(700);
    body = await second.page.locator('main').innerText();
    assert.match(body, /payout\(s\) are approved/);
    await second.page.getByRole('button', { name: 'Send the payouts' }).first().click();
    await second.page.waitForTimeout(900);
    body = await second.page.locator('main').innerText();
    assert.match(body, /payout\(s\) went through/, 'and the payouts go out through the payout adapter');
    assert.match(body, /Succeeded/);
    await second.context.close();
  });
});

describe('PRD-PAY-036 the offline payment in the browser', { skip }, () => {
  test('AC-PAY-036-02-01', async () => {
    // "the transaction is AwaitingConfirmation ... the buyer confirms, then the platform calls
    //  MarkOrderAsPaidAsync and the transaction becomes Successful"
    const shopper = await signedInAsync('buyer@example.com');
    const placed = await pendingOrderAsync(shopper.page);
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
    const orderNumber = placed.orders[0].orderNumber;
    const buyerEmail = await shopper.page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const res = await fetch('/api/identity/me', { headers: { 'x-session': session } });
      const me = await res.json();
      return me.customer?.email ?? me.email ?? null;
    });
    await shopper.context.close();

    // the seller records the payment on the order page, with its proof
    const seller = await signedInAsync('admin@example.com', false);
    await seller.page.goto(`${BASE}/admin/sales/orders/${orderNumber}`, { waitUntil: 'networkidle' });
    await seller.page.waitForTimeout(700);
    await seller.page.getByLabel('Reference', { exact: false }).first().fill('TRF-55001');
    await seller.page.getByLabel('Proof', { exact: false }).first().fill('bank-transfer.pdf');
    await seller.page.getByRole('button', { name: 'Record the payment' }).click();
    await seller.page.waitForTimeout(800);
    const sellerBody = await seller.page.locator('main').innerText();
    assert.match(sellerBody, /stays unpaid until the buyer confirms/, 'the seller s word alone does not pay the order');
    await seller.page.screenshot({ path: `${SHOTS}/pay-036-seller-records-payment.png`, fullPage: true });
    await seller.context.close();

    // the buyer confirms it on their own order
    const buyer = await browser.newContext({ viewport: { width: 1100, height: 950 }, deviceScaleFactor: 2 });
    const page = await buyer.newPage();
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.fill('#login-email', buyerEmail);
    await page.fill('#login-password', 'Prototype-2026');
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForTimeout(900);
    await page.goto(`${BASE}/account/orders/${orderNumber}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    let body = await page.locator('main').innerText();
    assert.match(body, /Did you pay the seller directly\?/, 'the buyer is asked');
    assert.match(body, /TRF-55001/, 'and sees what the seller recorded');
    await page.screenshot({ path: `${SHOTS}/pay-036-buyer-confirms.png`, fullPage: true });

    await page.getByRole('button', { name: 'Yes, I paid' }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /now marked as paid/);
    assert.match(body, /Paid/, 'and the order says so');
    await buyer.close();
  });
});
