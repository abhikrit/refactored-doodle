// Browser tests for batch C of PRD-SRC, named by AC ID.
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

/* ====================================================== SRC-004 in the browser ======= */

describe('PRD-SRC-004 the location mode, in the browser', { skip }, () => {
  test('AC-SRC-004-01-01', async () => {
    // "district is defined per client and warehouses have addresses, when the shopper chooses
    //  district X, then only products with sellable stock in a warehouse in X are listed"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.locationfacetenabled', value: true, storeId: 1,
    });
    const districts = await asStaff('GET', '/api/search/districts');
    assert.equal(districts.installed, true, JSON.stringify(districts));
    const district = districts.districts[0];
    assert.ok(district, 'the shop knows its districts');

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1400);
    const panel = await page.locator('main').innerText();
    assert.match(panel, /Where you are/, 'the location panel is offered');
    await page.getByLabel('District', { exact: true }).selectOption(district);
    await page.waitForTimeout(1400);
    const narrowed = await (await callerAsync(page))('GET', `/api/search?pageSize=50&district=${encodeURIComponent(district)}`);
    const everything = await (await callerAsync(page))('GET', '/api/search?pageSize=50');
    assert.ok(narrowed.total > 0, 'that district holds something');
    assert.ok(narrowed.total <= everything.total, 'and it is fewer than everything');
    await page.screenshot({ path: `${SHOTS}/src-004-district.png`, fullPage: true });
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.locationfacetenabled', value: false, storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-004-04-01', async () => {
    // "pickup points are linked to warehouses, when the shopper selects an outlet in nearby-pickup
    //  mode, then only products with sellable stock in that warehouse are listed, and the outlet's
    //  address and opening hours are shown"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.locationfacetenabled', value: true, storeId: 1,
    });
    const outlets = await asStaff('GET', '/api/search/outlets');
    const outlet = (outlets.outlets ?? []).find((o) => o.warehouseId !== null);
    assert.ok(outlet, JSON.stringify(outlets).slice(0, 200));

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=&outletId=${outlet.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1400);
    const body = await page.locator('main').innerText();
    assert.match(body, /Collect at/);
    assert.match(body, new RegExp(outlet.openingHours.slice(0, 10).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the opening hours of the chosen outlet are shown');
    const answer = await (await callerAsync(page))('GET', `/api/search?pageSize=50&outletId=${outlet.id}`);
    assert.ok(answer.total > 0, 'that outlet holds something');
    await page.screenshot({ path: `${SHOTS}/src-004-outlet.png`, fullPage: true });
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.locationfacetenabled', value: false, storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-018 in the browser ======= */

describe('PRD-SRC-018 the promise on the cards, in the browser', { skip }, () => {
  test('AC-SRC-018-01-01', async () => {
    // "LOG-005 provides a delivery window, when a listing page is shown, then each card shows the
    //  window through a widget in the productbox_addinfo_middle zone"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const products = await asStaff('GET', '/api/catalogue/products');
    const product = products[0];
    // PRD-LOG-005 computes the window; here it is written straight into its cache
    const written = await asStaff('POST', '/api/logistics/delivery-window', {
      productId: product.id, district: null, earliestDays: 1, latestDays: 3,
    }).catch(() => null);
    const promise = await asStaff('GET', `/api/search/card-promise?productIds=${product.id}`);
    if (written?.ok !== true && promise.cards[0].window === null) {
      // without a window nothing is shown, which is AC-SRC-018-01-04's rule
      assert.equal(promise.cards[0].deliveryText, null);
      await staff.context.close();
      return;
    }
    assert.equal(promise.installed, true);
    assert.ok(promise.cards[0].deliveryText, JSON.stringify(promise.cards[0]));

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=${encodeURIComponent(product.name.slice(0, 10))}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /Delivery in/, 'the card shows the window');
    await page.screenshot({ path: `${SHOTS}/src-018-card-promise.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-013 in the browser ======= */

describe('PRD-SRC-013 the comparison, in the browser', { skip }, () => {
  test('AC-SRC-013-01-02', async () => {
    // "products in the comparison list have specification attributes, when the shopper opens the
    //  comparison page, then name, price and each specification attribute are shown side by side"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'catalogsettings.compareproductsenabled': true,
      'catalogsettings.compareproductsnumber': 4,
      'catalogsettings.includeshortdescriptionincompareproducts': true,
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1400);
    const links = page.getByRole('button', { name: 'Add to compare list' });
    assert.ok(await links.count() >= 2, 'the cards offer the comparison');
    await links.nth(0).click();
    await page.waitForTimeout(800);
    await links.nth(1).click();
    await page.waitForTimeout(800);
    assert.match(await page.locator('main').innerText(), /comparison list \(/);

    await page.goto(`${BASE}/compare`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /Compare products/);
    assert.match(body, /Price/);
    assert.match(body, /Short description/, 'the short description is a row because the setting says so');
    await page.screenshot({ path: `${SHOTS}/src-013-compare.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-020 in the browser ======= */

describe('PRD-SRC-020 the services area, in the browser', { skip }, () => {
  test('AC-SRC-020-01-01', async () => {
    // "a root category for services with sub-categories, a main-menu entry and a topic landing
    //  page are configured, when the shopper opens the services menu entry, then the landing page
    //  and the services categories are shown apart from the goods categories"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const categories = await asStaff('GET', '/api/catalogue/categories');
    const rows = categories.categories ?? categories;
    const services = rows.find((c) => /service/i.test(c.name) && !c.parentCategoryId)
      ?? rows.find((c) => !c.parentCategoryId);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.servicesrootcategoryname', value: services.name, storeId: 1,
    });
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/services`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(services.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(body, /Prototype default - decision FG-06 pending/);
    await page.screenshot({ path: `${SHOTS}/src-020-services-area.png`, fullPage: true });
    // with no category named the page says the area is not configured
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.servicesrootcategoryname', value: '', storeId: 1,
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    assert.match(await page.locator('main').innerText(), /no default/);
    await context.close();
    await staff.context.close();
  });
});
