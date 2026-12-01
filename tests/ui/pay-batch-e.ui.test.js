// Browser tests for the trade-finance, wallet, receivables and seller-payment screens, named by
// AC ID.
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

async function contextAsync({ width = 1440, height = 950 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  return { context, page };
}

async function applyPackAsync(page, clientId) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.evaluate(async (client) => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    await fetch('/api/platform/packs/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': session },
      body: JSON.stringify({ clientId: client, storeId: 1 }),
    });
  }, clientId);
}

/** A client switching a setting on, the way an administrator does (PLT-004 change control). */
async function setSettingsAsync(page, values) {
  return page.evaluate(async (pairs) => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    const results = [];
    for (const [key, value] of pairs) {
      const res = await fetch('/api/platform/change-control/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: JSON.stringify({ key, value, storeId: 1 }),
      });
      results.push(await res.json());
    }
    return results;
  }, values);
}

async function signInAsync(page, email, password = 'demo') {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForTimeout(900);
}

/** A KTDA order placed by the seeded bulk buyer against a letter of credit. */
async function lcOrderAsync(page) {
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
    const products = await call('GET', '/api/catalogue/products');
    const item = products.find((p) => p.isShipEnabled !== false && p.vendorId) ?? products[0];
    await call('POST', '/api/checkout-area/cart/items', { productId: item.id, quantity: 1 });
    return call('POST', '/api/checkout-area/checkout/confirm', {
      paymentMethodSystemName: 'Payments.LetterOfCredit',
      termsAccepted: true,
      paymentData: { instrument: { issuingBank: 'Emirates NBD', lcNumber: 'LC-UI-7781', expiryDate: '2027-06-30' } },
    });
  });
}

describe('PRD-PAY-006 the letter of credit in the browser', { skip }, () => {
  test('AC-PAY-006-02-01', async () => {
    // "when finance staff record verification as Verified, then the shipment hold is released"
    const buyer = await contextAsync();
    await applyPackAsync(buyer.page, 'KTDA');
    await signInAsync(buyer.page, 'export.buyer@example.com');
    const placed = await lcOrderAsync(buyer.page);
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the LC order was placed');
    const orderNumber = placed.orders[0].orderNumber;
    await buyer.context.close();

    const { context, page } = await contextAsync();
    await signInAsync(page, 'finance@example.com');
    await page.goto(`${BASE}/admin/sales/trade-finance`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    let body = await page.locator('main').innerText();
    assert.match(body, new RegExp(orderNumber), 'the instrument is listed against the order');
    assert.match(body, /LC-UI-7781/);
    assert.match(body, /Received/, 'and it is not verified yet');
    await page.screenshot({ path: `${SHOTS}/pay-006-trade-finance.png`, fullPage: true });

    const row = page.locator('table tbody tr', { hasText: orderNumber }).first();
    await row.getByLabel(`Note for ${orderNumber}`).fill('documents checked against the contract');
    await row.getByRole('button', { name: 'Verify' }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /may now be shipped/, 'the shipment hold is released');
    assert.match(body, /Verified/);
    assert.match(body, /finance@example\.com/, 'and who verified it is recorded');
    await context.close();
  });
});

describe('PRD-PAY-009 the wallet in the browser', { skip }, () => {
  test('AC-PAY-009-02-01', async () => {
    // "the wallet is enabled ... when the shopper opens My account, then the balance and ledger
    //  entries are shown"
    // the client switches the wallet on and chooses a spend model (decision WAL-01)
    const admin = await contextAsync();
    await applyPackAsync(admin.page, 'MPC');
    await signInAsync(admin.page, 'admin@example.com');
    const saved = await setSettingsAsync(admin.page, [['pay.wallet.enabled', true], ['pay.wallet.spendmodel', 'a']]);
    assert.ok(saved.every((r) => r.ok !== false), `the settings were saved: ${JSON.stringify(saved)}`);
    await admin.context.close();

    const { context, page } = await contextAsync({ width: 1200 });
    await signInAsync(page, 'buyer@example.com');
    await page.goto(`${BASE}/account/wallet`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    let body = await page.locator('main').innerText();
    assert.match(body, /My balance/, 'the wallet page is there');
    assert.match(body, /Available to spend/);
    await page.screenshot({ path: `${SHOTS}/pay-009-wallet.png`, fullPage: true });

    // a top-up is paid through an active method, and the balance moves only when it goes through
    await page.getByLabel('Amount', { exact: false }).first().fill('4000');
    await page.getByLabel('Pay with', { exact: false }).first().selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Top up' }).click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /balance goes up once that payment goes through|top-up is with/i,
      'the shopper is told the balance waits for the payment');
    await context.close();
  });
});

describe('PRD-PAY-033 the statement in the browser', { skip }, () => {
  test('AC-PAY-033-02-01', async () => {
    // "the buyer opens My account ... the statement, open invoices and overdue amounts are shown"
    const admin = await contextAsync();
    await applyPackAsync(admin.page, 'MPC');
    await signInAsync(admin.page, 'finance@example.com');
    const posted = await admin.page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const call = async (verb, path, body) => {
        const res = await fetch(path, {
          method: verb,
          headers: { 'content-type': 'application/json', 'x-session': session },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return res.json();
      };
      const me = await call('GET', '/api/identity/customers?query=company.buyer@example.com');
      const buyer = (Array.isArray(me) ? me : me.customers ?? []).find((c) => c.email === 'company.buyer@example.com');
      const overdue = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
      return call('POST', '/api/payments/admin/receivables', {
        invoiceId: `INV-UI-${Date.now()}`,
        amount: 45000,
        debtorType: 'Customer',
        customerId: buyer?.id ?? null,
        dueDate: overdue,
      });
    });
    assert.equal(posted.ok, true, posted.message ?? 'the receivable was raised');

    await admin.page.goto(`${BASE}/admin/sales/receivables`, { waitUntil: 'networkidle' });
    await admin.page.waitForTimeout(700);
    const adminBody = await admin.page.locator('main').innerText();
    assert.match(adminBody, /Accounts receivable/);
    assert.match(adminBody, new RegExp(posted.receivable.invoiceId));
    await admin.page.screenshot({ path: `${SHOTS}/pay-033-receivables.png`, fullPage: true });
    await admin.context.close();

    const { context, page } = await contextAsync({ width: 1200 });
    await signInAsync(page, 'company.buyer@example.com');
    await page.goto(`${BASE}/account/statement`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    const body = await page.locator('main').innerText();
    assert.match(body, /What is outstanding/, 'the buyer sees their statement');
    assert.match(body, new RegExp(posted.receivable.invoiceId), 'with the open invoice');
    assert.match(body, /overdue/, 'and what is overdue');
    await page.screenshot({ path: `${SHOTS}/pay-033-statement.png`, fullPage: true });
    await context.close();
  });
});

describe('PRD-PAY-035 the seller payment screen in the browser', { skip }, () => {
  test('AC-PAY-035-01-01', async () => {
    // "direct payment is enabled for the seller and the seller has connected an account through
    //  the connection kit"
    const admin = await contextAsync();
    await applyPackAsync(admin.page, 'MPC');
    await signInAsync(admin.page, 'admin@example.com');
    const saved = await setSettingsAsync(admin.page, [['pay.directpayment.enabled', true]]);
    assert.ok(saved.every((r) => r.ok !== false), `the setting was saved: ${JSON.stringify(saved)}`);
    await admin.context.close();

    const { context, page } = await contextAsync();
    await signInAsync(page, 'seller@example.com');
    await page.goto(`${BASE}/admin/sales/my-payments`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    let body = await page.locator('main').innerText();
    assert.match(body, /My payment account/);
    assert.match(body, /Buyers can pay you directly/);

    await page.getByLabel('Account', { exact: true }).first().fill('265880001234');
    await page.getByLabel('Credential', { exact: false }).first().fill('till-secret');
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /Your payment account is connected/);
    assert.match(body, /265880001234/);
    assert.match(body, /never exported|commission is invoiced|no split/i,
      'and what follows from paying the seller directly is said on the page');
    await page.screenshot({ path: `${SHOTS}/pay-035-seller-payments.png`, fullPage: true });
    await context.close();
  });
});
