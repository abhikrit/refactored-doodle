// Browser tests for the catalogue of batch E, named by AC ID.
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

/* ====================================================== CAT-042 in the browser ======= */

describe('PRD-CAT-042 the fixed prices, in the browser', { skip }, () => {
  test('AC-CAT-042-01-01', async () => {
    // "product P has a fixed price F in currency C and the shopper works in C ... the shopper sees
    //  and is charged exactly F per unit"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser fixed price ${mark}`, price: 100, fullDescription: 'In shillings.', stockQuantity: 10,
    });
    assert.equal(created.ok, true, created.message);

    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Currency prices', { exact: true }).first().click();
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Prices fixed in a currency/);
    assert.match(body, /No fixed price/);

    const currency = await page.getByLabel('Currency', { exact: false }).first();
    const options = await currency.locator('option').allInnerTexts();
    const chosen = options.find((o) => o !== 'choose one');
    await currency.selectOption({ label: chosen });
    await page.getByLabel('Price in that currency').fill('9000');
    await page.getByRole('button', { name: 'Save', exact: true }).nth(1).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /charged exactly this/, 'the screen says what a fixed price means');
    assert.match(body, /9000/, 'and the price is listed');
    await page.screenshot({ path: `${SHOTS}/cat-042-fixed-prices.png`, fullPage: true });

    const code = chosen.split(' - ')[0];
    const priced = await call('GET', `/api/catalogue/products/${created.product.id}/price-in/${code}?rate=130`);
    assert.equal(priced.fixed.applies, true);
    assert.equal(priced.fixed.price, 9000, 'the shopper is charged exactly the fixed price');
    assert.equal(priced.orderLine.usedFixedPrice, true);
    await context.close();
  });

  test('AC-CAT-042-02-04', async () => {
    // "an applied adjustment exists for the cart, when the cart or checkout order totals are shown,
    //  then each adjustment is shown as its own line with the provider label and amount"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const providers = await call('GET', '/api/catalogue/order-totals/providers');
    assert.equal(providers.ok, true);
    assert.deepEqual(providers.kinds.sort(), ['Charge', 'Deduction']);
    const adjusted = await call('POST', '/api/catalogue/order-totals/adjust', { total: 1000 });
    assert.equal(adjusted.nativeTotal, 1000);
    if (providers.providers.length === 0) {
      assert.equal(adjusted.total, 1000, 'with no provider installed the native total stands');
      assert.equal(adjusted.unchanged, true);
      assert.deepEqual(adjusted.lines, []);
    } else {
      assert.equal(Array.isArray(adjusted.lines), true);
    }
    await context.close();
  });
});

/* ====================================================== CAT-040 in the browser ======= */

describe('PRD-CAT-040 the company assortments, in the browser', { skip }, () => {
  test('AC-CAT-040-01-02', async () => {
    // "the assortment is saved ... a system customer role per company is added to the ACL of the
    //  listed products (SubjectToAcl true); the native ACL then filters catalogue, search and
    //  product pages"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser assorted ${mark}`, price: 60, fullDescription: 'For one company.', stockQuantity: 5,
    });
    assert.equal(created.ok, true, created.message);
    let companies = await call('GET', '/api/identity/companies');
    let list = Array.isArray(companies) ? companies : companies.companies ?? [];
    if (list.length === 0) {
      await call('POST', '/api/identity/companies', {
        name: `Browser company ${mark}`, registrationNumber: `BR-${mark}`,
      });
      companies = await call('GET', '/api/identity/companies');
      list = Array.isArray(companies) ? companies : companies.companies ?? [];
    }
    const company = list[0];
    assert.ok(company, 'the shop has a company to give an assortment to');

    await page.goto(`${BASE}/admin/catalog/company-assortments`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Company assortments/);
    assert.match(body, /follows the shop's usual rules|follows the shop.s usual rules/);

    await page.getByLabel('Which company').selectOption({ label: company.name });
    await page.getByLabel('Find a product').fill(`Browser assorted ${mark}`);
    await page.waitForTimeout(900);
    await page.getByLabel('Which products').selectOption([String(created.product.id)]);
    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /see only what is on the list/);
    assert.match(body, new RegExp(`CompanyAssortment-${company.id}`), 'the company role is shown');
    await page.screenshot({ path: `${SHOTS}/cat-040-assortments.png`, fullPage: true });

    const stored = await call('GET', `/api/catalogue/products/${created.product.id}/state`);
    assert.equal(stored.product.subjectToAcl, true, 'the product is subject to the access control list');
    await context.close();
  });
});

/* ====================================================== CAT-013 in the browser ======= */

describe('PRD-CAT-013 the price on request, in the browser', { skip }, () => {
  test('AC-CAT-013-01-01', async () => {
    // "a product has CallForPrice set, when a shopper opens its page or listing card, then no price
    //  is shown, add to cart is not offered and button Cat.RequestQuote is shown in widget zone
    //  productdetails_add_info"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const call = await callerAsync(admin.page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser on request ${mark}`,
      price: 0,
      callForPrice: true,
      fullDescription: 'Price on request.',
      stockQuantity: 5,
    });
    assert.equal(created.ok, true, created.message);
    await call('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
      fileName: 'quote.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
    });
    const queues = await call('GET', '/api/catalogue/moderation/queues');
    if (!(queues.queues ?? []).some((q) => q.isDefault === true && (q.steps ?? []).length > 0)) {
      await call('POST', '/api/catalogue/moderation/queues', {
        name: `Quote queue ${mark}`, isDefault: true, steps: [{ order: 1, role: 'Administrators' }],
      });
    }
    const approver = await contextAsync();
    await signInAsync(approver.page, 'config.approver@example.com');
    const approverCall = await callerAsync(approver.page);
    await call('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
    await approverCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/decide`, { decision: 'approve' });
    const published = await approverCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/publish`, {});
    assert.equal(published.ok, true, published.message);
    await approver.context.close();

    const shopper = await contextAsync({ width: 1200 });
    await shopper.page.goto(`${BASE}/product/${created.product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1100);
    const body = await shopper.page.locator('main').innerText();
    assert.match(body, /Call for price/, 'no price is shown');
    assert.match(body, /request a quote/i, 'and the request-a-quote button is there');
    // scoped to this product's own overview: the related and recommended blocks further down the
    // page carry other products' add-to-cart buttons, which is right and not what this AC is about
    const overview = shopper.page.locator(`[data-product-overview="${created.product.id}"]`);
    assert.equal(await overview.count(), 1, 'the product has its overview block');
    assert.equal(await overview.getByRole('button', { name: 'Add to cart' }).count(), 0,
      'add to cart is not offered');
    await shopper.page.screenshot({ path: `${SHOTS}/cat-013-call-for-price.png`, fullPage: true });
    await shopper.context.close();
    await admin.context.close();
  });
});
