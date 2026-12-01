// Browser tests for the search core of batch A, named by AC ID.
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

/** A product on sale, created and published through the API as staff. */
async function onSaleAsync(call, name, extra = {}) {
  const created = await call('POST', '/api/catalogue/products', {
    name, fullDescription: 'Sold here.', price: 120, stockQuantity: 8, ...extra,
  });
  assert.equal(created.ok, true, created.message);
  const published = await call('POST', `/api/catalogue/listings/products/${created.product.id}/published`, {
    published: true,
  });
  // the lifecycle may refuse a direct publish; the browser tests of CAT cover that path, so here
  // the product is taken on sale through the moderation queue when the direct way is refused
  if (published?.ok !== true) {
    await call('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
      fileName: 'search.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
    });
    const queues = await call('GET', '/api/catalogue/moderation/queues');
    if (!(queues.queues ?? []).some((q) => q.isDefault === true && (q.steps ?? []).length > 0)) {
      await call('POST', '/api/catalogue/moderation/queues', {
        name: `Search queue ${stamp()}`, isDefault: true, steps: [{ order: 1, role: 'Administrators' }],
      });
    }
    await call('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
    const approver = await contextAsync();
    await signInAsync(approver.page, 'config.approver@example.com');
    const asApprover = await callerAsync(approver.page);
    await asApprover('POST', `/api/catalogue/products/${created.product.id}/lifecycle/decide`, { decision: 'approve' });
    const live = await asApprover('POST', `/api/catalogue/products/${created.product.id}/lifecycle/publish`, {});
    assert.equal(live.ok, true, JSON.stringify(live));
    await approver.context.close();
  }
  return created.product;
}

/* ====================================================== SRC-001 in the browser ======= */

describe('PRD-SRC-001 the keyword search, in the browser', { skip }, () => {
  test('AC-SRC-001-01-01', async () => {
    // "no search provider is selected and a published product is named 'Green Tea', when the
    //  shopper searches 'tea', then the product is found: the name is matched as a substring"
    const mark = stamp();
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.activesearchprovidersystemname', value: '', storeId: 1,
    });
    const product = await onSaleAsync(asStaff, `Green Tea ${mark}`, { sku: `GT-${mark}` });

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=${encodeURIComponent(`Green Tea ${mark}`)}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Green Tea ${mark}`));
    await page.screenshot({ path: `${SHOTS}/src-001-search.png`, fullPage: true });
    // the product code finds it only in full
    await page.goto(`${BASE}/search?q=${encodeURIComponent(`GT-${mark}`)}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    assert.match(await page.locator('main').innerText(), new RegExp(`Green Tea ${mark}`));
    assert.ok(product.id);
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-001-01-05', async () => {
    // "the term is shorter than CatalogSettings.ProductSearchTermMinimumLength, when the shopper
    //  searches, then no search runs and the native message is shown"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.productsearchtermminimumlength', value: 4, storeId: 1,
    });
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=tea`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const body = await page.locator('main').innerText();
    assert.match(body, /at least 4 characters/i);
    assert.equal(/product\(s\)/i.test(body), false, 'and no result list is shown');
    await page.screenshot({ path: `${SHOTS}/src-001-minimum-length.png`, fullPage: true });
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.productsearchtermminimumlength', value: 3, storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-001-03-01', async () => {
    // "a product has tags, when the shopper opens a tag page, then products with that tag are
    //  listed with paging"
    const { context, page } = await contextAsync();
    const call = await callerAsync(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const tags = await call('GET', '/api/search/tags');
    const tag = (tags.tags ?? []).find((t) => t.products > 0);
    assert.ok(tag, JSON.stringify(tags).slice(0, 200));
    await page.goto(`${BASE}/tag/${tag.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Products tagged with "${tag.name}"`));
    assert.match(body, new RegExp(`${tag.products} product`));
    await page.screenshot({ path: `${SHOTS}/src-001-tag-page.png`, fullPage: true });
    await context.close();
  });

  test('AC-SRC-001-04-01', async () => {
    // "a search box is on every page; the search page offers an advanced form"
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    assert.ok(await page.getByRole('searchbox', { name: 'Search store' }).count() > 0
      || await page.getByLabel('Search store').count() > 0, 'the home page carries the box');
    await page.goto(`${BASE}/search?q=tea`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    assert.ok(await page.getByLabel('Search store').count() > 0, 'and so does the search page');
    await page.getByRole('button', { name: 'Advanced search' }).click();
    await page.waitForTimeout(500);
    const body = await page.locator('main').innerText();
    assert.match(body, /Category/);
    assert.match(body, /Include subcategories/);
    assert.match(body, /Search in product descriptions/);
    assert.match(body, /Search in product tags/);
    await page.screenshot({ path: `${SHOTS}/src-001-advanced-form.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== SRC-002 in the browser ======= */

describe('PRD-SRC-002 the suggestions, in the browser', { skip }, () => {
  test('AC-SRC-002-01-01', async () => {
    // "ProductSearchAutoCompleteEnabled is on and the minimum length is reached, when the shopper
    //  types in the search box, then up to the configured number of suggestions appear"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'catalogsettings.productsearchautocompleteenabled': true,
      'catalogsettings.productsearchautocompletenumberofproducts': 3,
      'catalogsettings.showproductimagesinsearchautocomplete': true,
      'catalogsettings.showlinktoallresultinsearchautocomplete': true,
      'catalogsettings.productsearchtermminimumlength': 3,
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    await page.getByLabel('Search store').fill('tea');
    await page.waitForTimeout(1200);
    const suggestions = page.getByRole('listbox', { name: 'Search suggestions' }).locator('li a');
    const count = await suggestions.count();
    assert.ok(count >= 1, 'the suggestions appear while the shopper types');
    assert.ok(count <= 4, `at most the configured three plus the link to all results, got ${count}`);
    await page.screenshot({ path: `${SHOTS}/src-002-suggestions.png`, fullPage: false });
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-002-01-03', async () => {
    // "fewer characters than the minimum are typed, when the shopper types, then no suggestions"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.productsearchtermminimumlength', value: 5, storeId: 1,
    });
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    await page.getByLabel('Search store').fill('tea');
    await page.waitForTimeout(1200);
    const answer = await (await callerAsync(page))('GET', '/api/search/suggest?q=tea');
    assert.equal(answer.tooShort, true);
    assert.equal(answer.items.length, 0, 'nothing is suggested');
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.productsearchtermminimumlength', value: 3, storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-003 in the browser ======= */

describe('PRD-SRC-003 the filters, in the browser', { skip }, () => {
  test('AC-SRC-003-01-01', async () => {
    // "EnablePriceRangeFiltering is on, when the shopper sets a price range on a category page,
    //  then only products within the range are listed"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.enablepricerangefiltering', value: true, storeId: 1,
    });
    const categories = await asStaff('GET', '/api/catalogue/categories');
    const category = (categories.categories ?? categories).find((c) => c.published !== false);
    assert.ok(category, 'the shop has a category');

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/category/${category.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    const before = await page.locator('main').innerText();
    assert.match(before, /Price/, 'the price filter is offered');
    // a range above every price in the shop, so nothing can fall into it. A low range does not do:
    // other suites create products priced at zero, which belong in a 0 to 1 range quite correctly.
    const inCategory = await asStaff('GET', `/api/search?categoryId=${category.id}&pageSize=200`);
    const highest = Math.max(0, ...(inCategory.items ?? []).map((i) => Number(i.price ?? 0)));
    const emptyFrom = Math.round(highest) + 1000;
    await page.goto(`${BASE}/category/${category.id}?minPrice=${emptyFrom}&maxPrice=${emptyFrom + 1000}`, { waitUntil: 'networkidle' });
    // wait for the result itself rather than a fixed pause: under load the list arrives later
    await page.waitForFunction(
      () => /No products were found|\d+ products?/.test(document.querySelector('main')?.innerText ?? ''),
      null,
      { timeout: 15000 },
    );
    const after = await page.locator('main').innerText();
    assert.match(after, /No products were found|0 product/,
      'a range nothing falls into lists nothing');
    await page.screenshot({ path: `${SHOTS}/src-003-price-filter.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-003-02-01', async () => {
    // "the seller facet is on, when a category or search page is shown, then a seller filter lists
    //  the active sellers that have products in the result; picking one restricts the list"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.sellerfacetenabled', value: true, storeId: 1,
    });
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    const sellers = page.getByLabel('Seller', { exact: true });
    assert.ok(await sellers.count() > 0, 'the seller filter is offered');
    const answer = await (await callerAsync(page))('GET', '/api/search?pageSize=50');
    assert.equal(answer.facets.sellerFacetEnabled, true);
    assert.ok((answer.facets.vendors ?? []).length > 0, 'and it lists the sellers of the result');
    const seller = answer.facets.vendors[0];
    const narrowed = await (await callerAsync(page))('GET', `/api/search?pageSize=50&vendorId=${seller.id}`);
    assert.ok(narrowed.total <= answer.total);
    assert.ok(narrowed.items.every((p) => Number(p.vendorId) === Number(seller.id)),
      'picking one restricts the list to that seller');
    assert.ok(narrowed.contributors.some((c) => c.feature === 'PRD-SRC-003'),
      'through the contributor of the one product host');
    await page.screenshot({ path: `${SHOTS}/src-003-seller-facet.png`, fullPage: true });
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.sellerfacetenabled', value: false, storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });
});
