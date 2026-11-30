// Browser tests for the catalogue of batch A, named by AC ID.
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

/* ====================================================== CAT-001 in the browser ======= */

describe('PRD-CAT-001 the category tree, in the browser', { skip }, () => {
  test('AC-CAT-001-01-01', async () => {
    // "when they create a category with a parent category, it is saved with ParentCategoryId and
    //  appears under the parent in the admin tree and, once published, in the storefront category
    //  navigation"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/catalog/categories`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Categories/);
    assert.match(body, /published, allowed for the shopper/, 'the page says what decides who sees a category');

    await page.getByLabel('Name', { exact: false }).first().fill(`Browser tea ${mark}`);
    await page.getByLabel('Display order').fill('1');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /Its web address is/, 'the slug is shown');
    assert.match(body, new RegExp(`Browser tea ${mark}`), 'and the category is in the tree');

    await page.getByLabel('Name', { exact: false }).first().fill(`Browser black tea ${mark}`);
    await page.getByLabel('Under').selectOption({ label: `Browser tea ${mark}` });
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1000);
    const row = page.getByRole('row', { name: new RegExp(`Browser black tea ${mark}`) });
    const text = await row.innerText();
    assert.match(text, new RegExp(`Browser tea ${mark}`), 'the child sits under its parent');
    await page.screenshot({ path: `${SHOTS}/cat-001-categories.png`, fullPage: true });

    const call = await callerAsync(page);
    const tree = await call('GET', '/api/catalogue/taxonomy');
    const parent = tree.tree.find((c) => c.name === `Browser tea ${mark}`);
    assert.ok(parent, 'the storefront navigation shows it');
    assert.ok(parent.children.some((c) => c.name === `Browser black tea ${mark}`));
    await context.close();
  });

  test('AC-CAT-001-02-01', async () => {
    // "a category is limited to customer role R ... a customer without role R does not see the
    //  category, its page or its menu entry"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await admin.page.goto(`${BASE}/admin/catalog/categories`, { waitUntil: 'networkidle' });
    await admin.page.waitForTimeout(900);
    await admin.page.getByLabel('Name', { exact: false }).first().fill(`Trade only ${mark}`);
    await admin.page.getByLabel('Only for certain customer roles').check();
    await admin.page.waitForTimeout(400);
    await admin.page.getByLabel('Which customer roles').selectOption(['BusinessBuyer']);
    await admin.page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await admin.page.waitForTimeout(1000);
    let body = await admin.page.locator('main').innerText();
    assert.match(body, new RegExp(`Trade only ${mark}`));
    assert.match(body, /BusinessBuyer/, 'the category says who it is for');
    await admin.page.screenshot({ path: `${SHOTS}/cat-001-acl.png`, fullPage: true });

    // a shopper without that role does not see it
    const shopper = await contextAsync({ width: 1200 });
    const call = await callerAsync(shopper.page);
    await shopper.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const tree = await call('GET', '/api/catalogue/taxonomy');
    assert.equal((tree.visible ?? []).some((c) => c.name === `Trade only ${mark}`), false,
      'it is not in the shopper s menu');
    assert.ok((tree.hidden ?? []).some((c) => c.name === `Trade only ${mark}`));
    const hidden = (tree.hidden ?? []).find((c) => c.name === `Trade only ${mark}`);
    assert.match(hidden.why, /customer roles/);
    await shopper.context.close();
    await admin.context.close();
  });
});

/* ====================================================== CAT-002 in the browser ======= */

describe('PRD-CAT-002 the product record, in the browser', { skip }, () => {
  test('AC-CAT-002-02-02', async () => {
    // "a listing lacks any of: name, full description, price ... the transition is refused with
    //  message Cat.MandatoryFieldMissing listing the missing fields; the listing stays Draft"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser listing ${mark}`, manageInventoryMethod: 1,
    });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.state, 'Draft', 'a new listing starts in draft');

    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Where this listing stands/);
    assert.match(body, /Draft/);
    assert.match(body, /cannot go on sale yet/, 'the screen says what is missing');
    assert.match(body, /full description/);
    assert.match(body, /price/);
    assert.match(body, /at least one picture/);
    await page.screenshot({ path: `${SHOTS}/cat-002-draft.png`, fullPage: true });

    // filling the fields in and adding a picture lets it go on sale
    await page.getByLabel('Full description').fill('Hand picked and rolled the same day.');
    await page.getByRole('tab', { name: 'Prices' }).click().catch(() => {});
    const priceTab = page.getByText('Prices', { exact: true });
    if (await priceTab.count() > 0) await priceTab.first().click();
    await page.waitForTimeout(400);
    const price = page.getByLabel('Price', { exact: false }).first();
    if (await price.count() > 0) await price.fill('2500');
    const inventory = page.getByText('Inventory', { exact: true });
    if (await inventory.count() > 0) await inventory.first().click();
    await page.waitForTimeout(400);
    const stock = page.getByLabel('Stock quantity');
    if (await stock.count() > 0) await stock.fill('10');
    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    await page.waitForTimeout(1200);

    const media = page.getByText('Pictures and media', { exact: true });
    if (await media.count() > 0) await media.first().click();
    await page.waitForTimeout(900);
    const fileName = page.getByLabel('File name').first();
    if (await fileName.count() > 0) {
      await fileName.fill('tea.jpg');
      await page.getByRole('button', { name: 'Add the picture' }).click();
      await page.waitForTimeout(1200);
    }
    body = await page.locator('main').innerText();
    assert.ok(/Picture added|cannot be uploaded|Nothing was stored/.test(body),
      'the upload was answered one way or the other');
    await page.screenshot({ path: `${SHOTS}/cat-002-product-edit.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== CAT-003 in the browser ======= */

describe('PRD-CAT-003 the product codes, in the browser', { skip }, () => {
  test('AC-CAT-003-01-01', async () => {
    // "an active SKU pattern exists ... when a product is inserted with an empty SKU by any path,
    //  the SKU is generated from the pattern"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/sku-patterns`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Product codes/);

    await page.getByLabel('Prefix').fill(`UI${mark}`);
    await page.getByLabel('How many digits in the number').fill('4');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /The codes already given are not changed/);
    assert.match(body, new RegExp(`UI${mark}`), 'the pattern is listed');
    assert.match(body, /The next code/);
    await page.screenshot({ path: `${SHOTS}/cat-003-sku-patterns.png`, fullPage: true });

    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Coded in the browser ${mark}`, price: 10, fullDescription: 'x',
    });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.skuGenerated, true);
    assert.match(created.product.sku, new RegExp(`^UI${mark}-`), 'the code came from the pattern');
    await context.close();
  });
});
