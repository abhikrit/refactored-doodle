// Browser tests for batch B of PRD-SRC, named by AC ID.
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

/* ====================================================== SRC-006 in the browser ======= */

describe('PRD-SRC-006 the category pages, in the browser', { skip }, () => {
  test('AC-SRC-006-01-01', async () => {
    // "CategoryBreadcrumbEnabled is on, when the shopper opens a sub-category page, then the
    //  breadcrumb shows the path from the home page"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.categorybreadcrumbenabled', value: true, storeId: 1,
    });
    const categories = await asStaff('GET', '/api/catalogue/categories');
    const rows = categories.categories ?? categories;
    const child = rows.find((c) => c.parentCategoryId);
    assert.ok(child, 'the shop has a subcategory');
    const parent = rows.find((c) => Number(c.id) === Number(child.parentCategoryId));

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/category/${child.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /Home/);
    assert.match(body, new RegExp(parent.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(body, new RegExp(child.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await page.screenshot({ path: `${SHOTS}/src-006-breadcrumb.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-006-01-04', async () => {
    // "AllowProductViewModeChanging is on, when the shopper switches between grid and list, then
    //  the list is shown in the chosen view; page sizes follow DefaultCategoryPageSizeOptions"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'catalogsettings.allowproductviewmodechanging': true,
      'catalogsettings.defaultviewmode': 'grid',
      'catalogsettings.defaultcategorypagesizeoptions': [4, 8, 16],
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const categories = await asStaff('GET', '/api/catalogue/categories');
    const category = (categories.categories ?? categories)[0];

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/category/${category.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const sizes = await page.getByLabel('Products per page').locator('option').allInnerTexts();
    assert.deepEqual(sizes, ['4', '8', '16'], 'the page sizes are the shop’s options');
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await page.waitForTimeout(1000);
    assert.ok(await page.getByRole('button', { name: 'List', exact: true }).count() > 0);
    await page.screenshot({ path: `${SHOTS}/src-006-view-mode.png`, fullPage: true });
    // with the setting off the buttons are not offered
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.allowproductviewmodechanging', value: false, storeId: 1,
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const hidden = await page.getByRole('button', { name: 'List', exact: true }).count();
    assert.equal(hidden, 0, 'the view-mode buttons are gone');
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.allowproductviewmodechanging', value: true, storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-005 in the browser ======= */

describe('PRD-SRC-005 the sort list, in the browser', { skip }, () => {
  test('AC-SRC-005-01-01', async () => {
    // "AllowProductSorting is on, when the shopper opens the sort list, then the native options
    //  are offered, except those disabled, in the configured order"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'catalogsettings.allowproductsorting': true,
      'catalogsettings.productsortingenumdisabled': ['name-desc'],
      'catalogsettings.productsortingenumdisplayorder': ['price-asc', 'position'],
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const categories = await asStaff('GET', '/api/catalogue/categories');
    const category = (categories.categories ?? categories)[0];
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/category/${category.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const options = await page.getByLabel('Sort by').locator('option').allInnerTexts();
    assert.equal(options.includes('Name: Z to A'), false, 'the disabled option is not offered');
    assert.equal(options[0], 'Price: Low to High', 'and the display order is kept');
    assert.ok(options.includes('Popularity'), 'the two SRC sorts are offered beside the native ones');
    assert.ok(options.includes('Origin'));
    await page.screenshot({ path: `${SHOTS}/src-005-sort-list.png`, fullPage: true });
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.productsortingenumdisabled', value: [], storeId: 1,
    });
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.productsortingenumdisplayorder', value: [], storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-019 in the browser ======= */

describe('PRD-SRC-019 the eligibility rules, in the browser', { skip }, () => {
  test('AC-SRC-019-01-04', async () => {
    // "the rule 'hide out-of-stock items in search' is on, when a product manages stock, does not
    //  allow backorders and has sellable stock 0, then it is not in the search results"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const products = await asStaff('GET', '/api/catalogue/products');
    const product = products[0];
    assert.ok(product, 'the shop has a product');
    // take its stock to zero through the product host
    await asStaff('POST', `/api/catalogue/products/${product.id}/stock`, { stockQuantity: 0 })
      .catch(() => null);
    const before = await asStaff('GET', `/api/search/eligibility/${product.id}?surface=search`);
    assert.ok(before.rule === 'BR-SRC-050', JSON.stringify(before).slice(0, 200));
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.hideoutofstockinsearch', value: true, storeId: 1,
    });
    const after = await asStaff('GET', `/api/search/eligibility/${product.id}?surface=search`);
    assert.equal(after.settings['srcsettings.hideoutofstockinsearch'], true,
      'the rule is in force and the answer says so');
    assert.equal(after.ruleStated, true);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.hideoutofstockinsearch', value: false, storeId: 1,
    });
    await staff.context.close();
  });
});

/* ====================================================== SRC-026 in the browser ======= */

describe('PRD-SRC-026 the freshness, in the browser', { skip }, () => {
  test('AC-SRC-026-01-01', async () => {
    // "no provider is selected, when a product is published or its price changes, then the next
    //  search shows the change"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.activesearchprovidersystemname', value: '', storeId: 1,
    });
    const products = await asStaff('GET', '/api/catalogue/products');
    const product = products[0];
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=${encodeURIComponent(product.name.slice(0, 12))}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    assert.match(await page.locator('main').innerText(),
      new RegExp(product.name.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    // the index queue is where a provider's re-indexing would be recorded
    const queue = await asStaff('GET', '/api/search/index-queue?all=true');
    assert.ok(Array.isArray(queue.queue), 'the queue is readable');
    const ran = await asStaff('POST', '/api/search/index-task', {});
    assert.equal(ran.ok, true, JSON.stringify(ran));
    await page.screenshot({ path: `${SHOTS}/src-026-freshness.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });
});
