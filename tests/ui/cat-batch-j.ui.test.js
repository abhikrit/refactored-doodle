// Browser tests for the catalogue of batch J, named by AC ID.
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
after(async () => { await browser?.close(); });

async function contextAsync({ width = 1440, height = 1100 } = {}) {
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

/* ====================================================== CAT-015 in the browser ======= */

describe('PRD-CAT-015 the trade fields, in the browser', { skip }, () => {
  test('AC-CAT-015-01-01', async () => {
    // "the cross-border fields are enabled for the store, when staff save an HS code, a country of
    //  origin and a duty note on a product, then the values are stored in the CAT trade-fields
    //  table and printed on the export documents"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser export product ${mark}`,
      fullDescription: 'Sold abroad.',
      price: 640,
      stockQuantity: 9,
    });
    assert.equal(created.ok, true, created.message);
    const productId = created.product.id;

    await page.goto(`${BASE}/admin/catalog/products/${productId}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Customs and trade', { exact: true }).first().click();
    await page.waitForTimeout(900);
    await page.getByLabel('Customs (HS) code').fill('0902.30');
    await page.getByLabel('Country of origin', { exact: true }).selectOption({ label: 'Kenya' });
    await page.getByLabel('Duty information', { exact: false }).fill('Duty free under the EAC tariff.');
    // the page has its own Save in the button bar; this is the tab's
    await page.getByRole('button', { name: 'Save', exact: true }).nth(1).click();
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /printed on the export papers|No shape has been set/);
    await page.screenshot({ path: `${SHOTS}/cat-015-trade-fields.png`, fullPage: true });

    const stored = await call('GET', `/api/catalogue/products/${productId}/trade-fields`);
    assert.equal(stored.tradeFields.hsCode, '0902.30');
    assert.equal(stored.tradeFields.countryOfOrigin, 'Kenya');
    assert.equal(stored.tradeFields.dutyNote, 'Duty free under the EAC tariff.');
    await context.close();
  });
});

/* ====================================================== CAT-034 in the browser ======= */

describe('PRD-CAT-034 the catalogue analytics, in the browser', { skip }, () => {
  test('AC-CAT-034-01-01', async () => {
    // "a user holds Misc.Catalogue.Analytics.View, when they open catalogue analytics for a
    //  period, then they see counts of listings by state and category, the out-of-stock rate and
    //  rejection counts by reason"
    const shopper = await contextAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');

    // a shopper looks at a product, so the engagement side has something to show
    await shopper.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(600);
    await shopper.page.goto(`${BASE}/search?q=coffee`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(700);
    const firstProduct = shopper.page.getByRole('link', { name: /coffee/i }).first();
    if (await firstProduct.count() > 0) {
      await firstProduct.click();
      await shopper.page.waitForTimeout(900);
    }

    await page.goto(`${BASE}/admin/reports/catalogue-analytics`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    const body = await page.locator('main').innerText();
    assert.match(body, /Listings on sale/);
    assert.match(body, /Out-of-stock rate/);
    assert.match(body, /Listings by state/);
    assert.match(body, /Listings by category/);
    assert.match(body, /Why listings were turned down/);
    assert.match(body, /Prototype default - decision PAID-STUB pending/);
    await page.screenshot({ path: `${SHOTS}/cat-034-analytics.png`, fullPage: true });
    await shopper.context.close();
    await context.close();
  });

  test('AC-CAT-034-02-02', async () => {
    // "counters and orders exist for a period, when the report runs, then views, cart additions,
    //  wishlist additions, orders and conversion are shown per product and per category"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const products = await call('GET', '/api/catalogue/products');
    const product = products[0];
    assert.ok(product, 'the shop has a product to look at');
    // three page views and one cart addition, through the storefront itself
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await page.goto(`${BASE}/product/${product.id}`, { waitUntil: 'networkidle' });
      // eslint-disable-next-line no-await-in-loop
      await page.waitForTimeout(700);
    }
    const added = await call('POST', '/api/checkout-area/cart/items', {
      productId: product.id, quantity: 1,
    });
    assert.equal(added.ok, true, JSON.stringify(added.warnings ?? added));

    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const today = new Date().toISOString().slice(0, 10);
    const report = await asStaff('GET', `/api/catalogue/analytics/engagement?from=${today}&to=${today}`);
    assert.equal(report.ok, true, report.message);
    const row = report.products.find((p) => Number(p.productId) === Number(product.id));
    assert.ok(row, JSON.stringify(report.products.slice(0, 3)));
    assert.ok(row.views >= 3, `three page views were counted, got ${row.views}`);
    assert.ok(row.cartAdds >= 1, 'and the cart addition');

    await staff.page.goto(`${BASE}/admin/reports/catalogue-analytics`, { waitUntil: 'networkidle' });
    await staff.page.waitForTimeout(1500);
    const body = await staff.page.locator('main').innerText();
    assert.match(body, /Added to a cart/);
    assert.match(body, /Conversion/);
    assert.match(body, new RegExp(product.name.slice(0, 18).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await staff.page.screenshot({ path: `${SHOTS}/cat-034-engagement.png`, fullPage: true });
    await staff.context.close();
    await context.close();
  });
});

/* ====================================================== CAT-011 in the browser ======= */

describe('PRD-CAT-011 the catalogue API, in the browser', { skip }, () => {
  test('AC-CAT-011-01-02', async () => {
    // "a request has no valid token, or the client lacks the scope or the store, when it is
    //  received, then it is refused with 401 or 403 and the refusal is logged; no data is returned"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/catalogue-api`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.getByLabel('Name', { exact: true }).fill(`Browser partner ${mark}`);
    await page.getByLabel('Token', { exact: false }).fill(`browser-token-${mark}`);
    await page.getByLabel('Shops', { exact: false }).fill('1');
    await page.getByRole('button', { name: 'Register client' }).click();
    await page.waitForTimeout(1500);
    let body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Browser partner ${mark}`));
    assert.match(body, /products\.read/);
    assert.match(body, /Prototype default - decisions API-01, API-GW and PAID-STUB pending/);
    await page.screenshot({ path: `${SHOTS}/cat-011-clients.png`, fullPage: true });

    // the API itself, as a partner would call it
    const answers = await page.evaluate(async (args) => {
      const out = {};
      const good = await fetch(`/api/catalogue/v1/products`, {
        headers: { authorization: `Bearer ${args.token}` },
      });
      out.good = { status: good.status, body: await good.json() };
      const bad = await fetch(`/api/catalogue/v1/products`, {
        headers: { authorization: 'Bearer not-a-token' },
      });
      out.bad = { status: bad.status, body: await bad.json() };
      const none = await fetch(`/api/catalogue/v1/products`);
      out.none = { status: none.status, body: await none.json() };
      const write = await fetch(`/api/catalogue/v1/products`, {
        method: 'POST',
        headers: { authorization: `Bearer ${args.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ product: { name: 'Not allowed', price: 1 } }),
      });
      out.write = { status: write.status, body: await write.json() };
      return out;
    }, { token: `browser-token-${mark}` });

    assert.equal(answers.good.status, 200, JSON.stringify(answers.good.body).slice(0, 200));
    assert.ok(Array.isArray(answers.good.body.data.products));
    assert.equal(answers.bad.status, 401);
    assert.equal(answers.bad.body.data, null);
    assert.equal(answers.none.status, 401);
    assert.equal(answers.write.status, 403, 'a read-only client may not write');
    assert.equal(answers.write.body.rule, 'BR-INT-002');

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    body = await page.locator('main').innerText();
    assert.match(body, /401/, 'the refusals are listed with their answer');
    assert.match(body, /403/);
    await page.screenshot({ path: `${SHOTS}/cat-011-calls.png`, fullPage: true });
    await context.close();
  });
});
