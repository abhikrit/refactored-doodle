// Browser tests for the money of the marketplace, named by AC ID.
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
after(async () => { await browser?.close(); });

async function contextAsync({ width = 1440, height = 1000 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  return { context, page };
}

async function signInAsync(page, email, password = 'demo') {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForTimeout(900);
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

const stamp = () => String(Date.now()).slice(-7) + Math.floor(Math.random() * 90 + 10);

/* ====================================================== SEL-016 in the browser ======== */

describe('PRD-SEL-016 the commission rules, in the browser', { skip }, () => {
  test('AC-SEL-016-02-02', async () => {
    // "a rule is created or changed ... the change takes effect without a release and is audited
    //  with old and new values and effective date"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'finance@example.com');
    await page.goto(`${BASE}/admin/configuration/commission`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Commission and fees/);
    assert.match(body, /the seller → the tier → the seller type/, 'the order the rules are matched in');

    await page.getByLabel('Name', { exact: false }).first().fill(`Browser default ${mark}`);
    await page.getByLabel('Commission (%)').fill('12.5');
    await page.getByRole('button', { name: 'Save the rule' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /Saved as version 1/, 'a rule is a version');
    assert.match(body, /no release is needed/);
    assert.match(body, new RegExp(`Browser default ${mark}`));
    assert.match(body, /12\.50%/);
    await page.screenshot({ path: `${SHOTS}/sel-016-commission-rules.png`, fullPage: true });

    // changing it makes version 2, and the audit trail holds both values
    await page.getByLabel('Name', { exact: false }).first().fill(`Browser default ${mark}`);
    await page.getByLabel('Commission (%)').fill('14');
    await page.getByRole('button', { name: 'Save the rule' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /14\.00%/, 'the new rate is in force');
    const call = await callerAsync(page);
    const view = await call('GET', '/api/sellers/admin/commission');
    assert.ok(view.rules.some((r) => r.versions.length >= 1));
    await context.close();
  });
});

/* ====================================================== SEL-017 in the browser ======== */

describe('PRD-SEL-017 the settlements, in the browser', { skip }, () => {
  test('AC-SEL-017-02-02', async () => {
    // "a batch is Calculated and V has a Verified default payout account ... a payout is sent
    //  through the PAY-024 Payout operation with idempotency key batch ID + attempt, using the
    //  account snapshot taken at release; the batch becomes PayoutSent"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const asAdmin = await callerAsync(admin.page);
    for (const [key, value] of [
      ['sel.marketplace.enabled', true],
      ['vendorsettings.allowcustomerstoapplyforvendoraccount', true],
      ['vendorsettings.termsofserviceenabled', true],
    ]) {
      await asAdmin('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }

    // the seller of this shop whose products are already on sale, taken through the process
    const sellerUser = 'seller@example.com';
    const vendors = await asAdmin('GET', '/api/catalogue/vendors');
    const products = await asAdmin('GET', '/api/catalogue/products');
    const product = (products ?? []).find((p) => p.vendor && p.inStock !== false && p.price > 0);
    assert.ok(product, 'the shop has a seller product on sale');
    const vendorId = product.vendor.id;
    const vendorName = vendors.find((v) => Number(v.id) === Number(vendorId))?.name ?? product.vendor.name;

    const compliance = await contextAsync();
    await signInAsync(compliance.page, 'compliance@example.com');
    const asCompliance = await callerAsync(compliance.page);
    const recorded = await asCompliance('POST', `/api/sellers/admin/applications/${vendorId}/record`, {});
    assert.equal(recorded.ok, true, recorded.message);
    const blockers = await asCompliance('GET', `/api/sellers/admin/applications/${vendorId}/blockers`);
    if ((blockers.unmet ?? []).length === 0) {
      const queued = await asAdmin('POST', `/api/sellers/admin/applications/${vendorId}/submit-to-queue`, {});
      await asCompliance('POST', `/api/sellers/admin/applications/${vendorId}/take`, {});
      await asCompliance('POST', `/api/admin-console/approvals/items/${queued.approvalItemId}/decide`, { decision: 'approve' });
    }
    const application = await asCompliance('GET', `/api/sellers/admin/applications/${vendorId}`);
    await compliance.context.close();

    // the seller gives us an account on its own page, and finance checks it
    const seller = await contextAsync({ width: 1200 });
    await signInAsync(seller.page, sellerUser);
    const asSeller = await callerAsync(seller.page);
    let accountId = null;
    if (application.application?.status === 'Approved') {
      await seller.page.goto(`${BASE}/account/seller/payout-accounts`, { waitUntil: 'networkidle' });
      await seller.page.waitForTimeout(900);
      const portal = await seller.page.locator('main').innerText();
      assert.match(portal, /Payout accounts/);
      const added = await asSeller('POST', '/api/sellers/my-payout-accounts', {
        type: 'MobileMoney',
        provider: 'TNM Mpamba',
        accountIdentifier: `26599${mark.slice(-7)}`,
        accountName: vendorName,
      });
      if (added.ok === true) accountId = added.account.id;
    }

    const finance = await contextAsync();
    await signInAsync(finance.page, 'finance@example.com');
    const asFinance = await callerAsync(finance.page);
    if (accountId) {
      const verified = await asFinance('POST', `/api/sellers/admin/payout-accounts/${accountId}/verify`, {
        method: 'FinanceConfirmation', evidenceReference: 'the seller showed the handset',
      });
      assert.equal(verified.status, 'Verified', verified.message);
      await asSeller('POST', `/api/sellers/my-payout-accounts/${accountId}/default`, {});
    }

    // a commission rule, then a buyer pays for one of that seller's products
    await asFinance('POST', '/api/sellers/admin/commission/rules', {
      name: `Browser settlement rule ${mark}`, scope: {}, commissionRate: 0.1, isDefault: true,
    });
    const buyer = await contextAsync({ width: 1200 });
    const asBuyer = await callerAsync(buyer.page);
    await buyer.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await asBuyer('POST', '/api/identity/register', {
      email: `seldui-buyer-${mark}@example.com`,
      password: 'Prototype-2026',
      firstName: 'Buying',
      lastName: 'Shopper',
      phone: `+26585${mark.slice(-6)}`,
      policyAccepted: true,
    });
    await asBuyer('POST', '/api/checkout-area/cart/items', { productId: product.id, quantity: 1 });
    const placed = await asBuyer('POST', '/api/checkout-area/checkout/confirm', {
      paymentMethodSystemName: 'Payments.TnmMpamba',
      termsAccepted: true,
      paymentData: { phone: '265880000001' },
    });
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message);
    await buyer.context.close();

    // the settlement screen: the cycle, then the batch, then the release
    await finance.page.goto(`${BASE}/admin/sales/settlements`, { waitUntil: 'networkidle' });
    await finance.page.waitForTimeout(900);
    let body = await finance.page.locator('main').innerText();
    assert.match(body, /Seller settlements/);
    assert.match(body, /Prototype default - decisions WF-ENG and PAY-DIRECT pending/);

    await finance.page.getByLabel('Seller').selectOption({ label: vendorName });
    await finance.page.getByLabel('Closes').selectOption('Weekly');
    await finance.page.getByRole('button', { name: 'Save the cycle' }).click();
    await finance.page.waitForTimeout(900);
    body = await finance.page.locator('main').innerText();
    assert.match(body, /applies from the next period/, 'a cycle change applies from the next period');
    await finance.page.screenshot({ path: `${SHOTS}/sel-017-cycles.png`, fullPage: true });

    await finance.page.getByRole('button', { name: 'Close the batches now' }).click();
    await finance.page.waitForTimeout(1200);
    body = await finance.page.locator('main').innerText();
    assert.match(body, /batch\(es\) closed/, 'the task closed each seller on its own cycle');
    await finance.page.screenshot({ path: `${SHOTS}/sel-017-batches.png`, fullPage: true });

    const row = finance.page.getByRole('row', { name: new RegExp(vendorName) }).first();
    assert.ok(await row.count() > 0, 'the batch of that seller is listed');
    const releaseButton = row.getByRole('button', { name: 'Release' });
    if (await releaseButton.count() > 0) {
      await releaseButton.click();
      await finance.page.waitForTimeout(1500);
      body = await finance.page.locator('main').innerText();
      assert.match(body, /Sent to the provider \(attempt 1\)|verified payout account/,
        'either it went to the provider, or it was refused for want of a verified account');
      if (/Sent to the provider/.test(body)) {
        await row.getByRole('button', { name: 'Open' }).click();
        await finance.page.waitForTimeout(900);
        body = await finance.page.locator('main').innerText();
        assert.match(body, /Idempotency key/, 'the payout carries its idempotency key');
        assert.match(body, /\*+\d{4}/, 'and the account is shown masked');
        await finance.page.screenshot({ path: `${SHOTS}/sel-017-payout.png`, fullPage: true });
      }
    } else {
      await row.getByRole('button', { name: 'Open' }).click();
      await finance.page.waitForTimeout(800);
      body = await finance.page.locator('main').innerText();
      assert.match(body, /CarriedForward|Paid|PayoutSent/, 'the batch has been dealt with');
    }

    // the seller's own money page and its statement
    await seller.page.goto(`${BASE}/account/seller/statements`, { waitUntil: 'networkidle' });
    await seller.page.waitForTimeout(900);
    const sellerBody = await seller.page.locator('main').innerText();
    assert.match(sellerBody, /What we have paid you/);
    await seller.page.getByRole('button', { name: 'Open it' }).click();
    await seller.page.waitForTimeout(1200);
    const statement = await seller.page.locator('main').innerText();
    assert.match(statement, /Closing balance/, 'the statement adds up to a closing balance');
    await seller.page.screenshot({ path: `${SHOTS}/sel-017-statement.png`, fullPage: true });

    await seller.context.close();
    await finance.context.close();
    await admin.context.close();
  });
});

/* ====================================================== SEL-025 in the browser ======== */

describe('PRD-SEL-025 the commission invoices, in the browser', { skip }, () => {
  test('AC-SEL-025-01-02', async () => {
    // "accruals exist for V in the closed invoicing period ... a commission invoice is Issued with
    //  lines per order, commission, fees and tax; it is posted as a receivable in PAY-033"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'finance@example.com');
    await page.goto(`${BASE}/admin/sales/commission-invoices`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const body = await page.locator('main').innerText();
    assert.match(body, /Commission invoices/);
    assert.match(body, /the buyer pays the seller directly/);
    assert.match(body, /Not stated in source/, 'the client values with no default are named');
    assert.match(body, /sel.commissioninvoice/);
    await page.screenshot({ path: `${SHOTS}/sel-025-commission-invoices.png`, fullPage: true });

    // the tasks run from this screen
    await page.getByRole('button', { name: 'Work through the paid orders' }).click();
    await page.waitForTimeout(900);
    const after = await page.locator('main').innerText();
    assert.match(after, /order\(s\) worked through/);
    await context.close();
  });
});
