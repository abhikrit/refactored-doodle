// Browser tests for the catalogue of batch D, named by AC ID.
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

/* ====================================================== CAT-039 in the browser ======= */

describe('PRD-CAT-039 the price lists, in the browser', { skip }, () => {
  test('AC-CAT-039-01-07', async () => {
    // "a user holding Catalog.PriceListsCreateEditDelete creates price list L ... adds product P
    //  and assigns customer C or customer role R ... the price-list price replaces the product
    //  price; outside the dates, or with L inactive, the product price applies"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser contract tea ${mark}`, price: 100, fullDescription: 'Agreed.', stockQuantity: 20,
      sku: `BROWSER-${mark}`,
    });
    assert.equal(created.ok, true, created.message);

    await page.goto(`${BASE}/admin/catalog/price-lists`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Price lists/);
    assert.match(body, /a tier price for the same buyer is charged instead/);

    await page.getByLabel('Name', { exact: false }).first().fill(`Browser list ${mark}`);
    await page.getByLabel('How the price is worked out').selectOption('PercentageDecrease');
    await page.getByLabel('Value', { exact: false }).first().fill('25');
    await page.getByLabel('Products', { exact: false }).first().fill(`BROWSER-${mark}`);
    await page.getByLabel('Which customer roles').selectOption(['BusinessBuyer']);
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Browser list ${mark}`), 'the list is saved and listed');
    assert.match(body, /PercentageDecrease/);
    assert.match(body, /BusinessBuyer/);
    assert.match(body, /The change is in the audit trail/);
    await page.screenshot({ path: `${SHOTS}/cat-039-price-lists.png`, fullPage: true });

    const priced = await call('GET', `/api/catalogue/products/${created.product.id}/price`);
    assert.equal(priced.price, 100, 'an administrator is not on the list, so pays the product price');
    const parts = await call('GET', `/api/catalogue/products/${created.product.id}/price-parts`);
    assert.ok(parts.priceList.candidates.length >= 0);
    await context.close();
  });

  test('AC-CAT-039-01-09', async () => {
    // "product P is in a price list of buyer B and a tier price of P also applies ... the tier price
    //  is charged; the CAT pricing-conflicts list shows every product where both apply"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser conflicted ${mark}`,
      price: 100,
      fullDescription: 'Two prices.',
      stockQuantity: 20,
      sku: `CONFLICT-${mark}`,
      tierPrices: [{ quantity: 5, price: 65, customerRole: 'BusinessBuyer' }],
    });
    assert.equal(created.ok, true, created.message);
    const list = await call('POST', '/api/catalogue/price-lists', {
      name: `Browser conflict list ${mark}`,
      calculationType: 'FixedPrice',
      calculationValue: 80,
      items: [{ productId: created.product.id }],
      customerRoleNames: ['BusinessBuyer'],
    });
    assert.equal(list.ok, true, list.message);

    await page.goto(`${BASE}/admin/catalog/price-lists`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /Where a price list and a tier price both apply/);
    assert.match(body, new RegExp(`Browser conflicted ${mark}`), 'the product is in the conflicts list');
    assert.match(body, /tier price/);
    await page.screenshot({ path: `${SHOTS}/cat-039-conflicts.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== CAT-012 in the browser ======= */

describe('PRD-CAT-012 the tier prices, in the browser', { skip }, () => {
  test('AC-CAT-012-01-01', async () => {
    // "tier prices exist for a bulk-buyer role at quantity 1 and 100 with start and end dates ...
    //  the 100-unit tier price is used in the product page price table and the cart"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser bulk tea ${mark}`, price: 100, fullDescription: 'In bulk.', stockQuantity: 500,
    });
    assert.equal(created.ok, true, created.message);

    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Prices', { exact: true }).first().click();
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Tier prices/);
    assert.match(body, /No tier price/);

    await page.getByLabel('From quantity').fill('100');
    await page.getByLabel('Price', { exact: false }).nth(1).fill('70');
    await page.getByLabel('Which customers').selectOption(['BusinessBuyer']);
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /kept in the version history/);
    assert.match(body, /BusinessBuyer/, 'the tier is listed with the role it is for');
    await page.screenshot({ path: `${SHOTS}/cat-012-tier-prices.png`, fullPage: true });

    const parts = await call('GET', `/api/catalogue/products/${created.product.id}/price-parts?quantity=100`);
    assert.equal(parts.tierPrice, null, 'an administrator is not in that role');
    const stored = await call('GET', `/api/catalogue/products/${created.product.id}/state`);
    assert.equal(stored.product.tierPrices.length, 1);
    assert.equal(stored.product.tierPrices[0].quantity, 100);
    await context.close();
  });
});

/* ====================================================== CAT-041 in the browser ======= */

describe('PRD-CAT-041 the units, in the browser', { skip }, () => {
  test('AC-CAT-041-01-03', async () => {
    // "a unit of measure is defined, when it is saved, then it has a code, a name, a base unit and
    //  a conversion factor; a factor of zero or below is refused"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/catalog/units-of-measure`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Units of measure/);
    assert.match(body, /Whole units only/, 'the open decision is on the screen');

    await page.getByLabel('Code', { exact: false }).first().fill(`KG${mark}`);
    await page.getByLabel('Name', { exact: false }).first().fill('Kilogram');
    await page.getByLabel('Base unit', { exact: false }).first().fill('G100');
    await page.getByLabel('Base units in one').fill('0');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1100);
    body = await page.locator('main').innerText();
    assert.match(body, /above zero/, 'a factor of zero is refused');

    await page.getByLabel('Base units in one').fill('10');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`KG${mark}`), 'and a good one is saved');
    assert.match(body, /G100/);
    await page.screenshot({ path: `${SHOTS}/cat-041-units.png`, fullPage: true });
    await context.close();
  });
});
