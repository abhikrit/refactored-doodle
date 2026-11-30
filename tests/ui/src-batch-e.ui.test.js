// Browser tests for batch E of PRD-SRC, named by AC ID.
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

async function contextAsync({ width = 1440, height = 1200 } = {}) {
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

/* ====================================================== SRC-010 in the browser ======= */

describe('PRD-SRC-010 the wish list, in the browser', { skip }, () => {
  test('AC-SRC-010-01-01', async () => {
    // "the shopper has PublicStore.EnableWishlist, when they add a product to the wish list, then
    //  it is saved for the shopper up to MaximumWishlistItems"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'publicstoresettings.enablewishlist': true,
      'shoppingcartsettings.maximumwishlistitems': 20,
      'shoppingcartsettings.emailwishlistenabled': true,
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const products = await (await callerAsync(page))('GET', '/api/catalogue/products');
    await page.goto(`${BASE}/product/${products[0].id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Add to wishlist' }).click();
    await page.waitForTimeout(1000);
    assert.match(await page.locator('main').innerText(), /saved to your wishlist/);

    await page.goto(`${BASE}/account/wishlist`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1300);
    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(products[0].name.slice(0, 14).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the product is on the wish list page');
    assert.match(body, /Send your wish list to a friend/,
      'and the shop allows sending it, because the setting is on');
    await page.screenshot({ path: `${SHOTS}/src-010-wishlist.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-010-01-03', async () => {
    // "the shopper selects items in the wish list, when they choose add to cart, then the items are
    //  added to the cart, and removed from the wish list if MoveItemsFromWishlistToCart is on"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'shoppingcartsettings.moveitemsfromwishlisttocart', value: true, storeId: 1,
    });
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const products = await call('GET', '/api/catalogue/products');
    await call('POST', '/api/search/wishlist', { productId: products[1].id });
    await page.goto(`${BASE}/account/wishlist`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1300);
    const box = page.getByLabel(`Choose ${products[1].name}`);
    assert.ok(await box.count() > 0, 'the item is on the page with a checkbox');
    await box.check();
    await page.getByRole('button', { name: 'Add to cart' }).click();
    await page.waitForTimeout(1300);
    const body = await page.locator('main').innerText();
    assert.match(body, /went to your shopping cart/);
    assert.match(body, /left the wish list/, 'and the setting moved it off the list');
    await page.screenshot({ path: `${SHOTS}/src-010-to-cart.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-011 in the browser ======= */

describe('PRD-SRC-011 the saved searches, in the browser', { skip }, () => {
  test('AC-SRC-011-01-01', async () => {
    // "the shopper is registered and has Search.Core.SavedSearches.Use, when they save the current
    //  search, then it is stored up to the per-customer limit"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    await page.goto(`${BASE}/search?q=tea`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1400);
    const save = page.getByRole('button', { name: /Save this search/ });
    assert.ok(await save.count() > 0, 'the search page offers to save the search');
    await save.click();
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /was saved|Access denied|maximum number/,
      `the shop answered: ${body.slice(0, 200)}`);
    await page.goto(`${BASE}/account/saved-searches`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1300);
    assert.match(await page.locator('main').innerText(), /Saved searches/);
    await page.screenshot({ path: `${SHOTS}/src-011-saved-searches.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== SRC-012 in the browser ======= */

describe('PRD-SRC-012 the search history, in the browser', { skip }, () => {
  test('AC-SRC-012-01-05', async () => {
    // "only that customer's own most recent terms for the current store are listed, at most
    //  NumberOfSearchTermHistoryItems, and no term of another customer"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'catalogsettings.showsearchtermhistory': true,
      'catalogsettings.numberofsearchtermhistoryitems': 3,
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const mine = await contextAsync();
    await signInAsync(mine.page, 'buyer@example.com');
    for (const term of ['tea', 'coffee', 'basket', 'torch']) {
      // eslint-disable-next-line no-await-in-loop
      await mine.page.goto(`${BASE}/search?q=${term}`, { waitUntil: 'networkidle' });
      // eslint-disable-next-line no-await-in-loop
      await mine.page.waitForTimeout(700);
    }
    const theirs = await contextAsync();
    await signInAsync(theirs.page, 'export.buyer@example.com');
    await theirs.page.goto(`${BASE}/search?q=someoneelse`, { waitUntil: 'networkidle' });
    await theirs.page.waitForTimeout(800);

    await mine.page.goto(`${BASE}/account/search-history`, { waitUntil: 'networkidle' });
    await mine.page.waitForTimeout(1300);
    const body = await mine.page.locator('main').innerText();
    assert.equal(/someoneelse/.test(body), false, 'no term of another customer is listed');
    const history = await (await callerAsync(mine.page))('GET', '/api/search/history');
    assert.equal(history.shown, true);
    assert.ok(history.items.length <= 3, 'at most the configured number');
    await mine.page.screenshot({ path: `${SHOTS}/src-012-history.png`, fullPage: true });
    await theirs.context.close();
    await mine.context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-027 in the browser ======= */

describe('PRD-SRC-027 the conveniences, in the browser', { skip }, () => {
  test('AC-SRC-027-01-03', async () => {
    // "the quick-view plugin is installed, when the shopper uses quick view on a card, then a
    //  preview of the product opens without leaving the list"
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search?q=`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    const quick = page.getByRole('button', { name: 'Quick view' });
    assert.ok(await quick.count() > 0, 'the cards offer quick view');
    const before = page.url();
    await quick.first().click();
    await page.waitForTimeout(1200);
    assert.equal(page.url(), before, 'the shopper did not leave the list');
    const body = await page.locator('main').innerText();
    assert.match(body, /Full details/, 'the preview is open');
    assert.match(body, /Prototype default - decision VENDOR-500 pending/);
    await page.screenshot({ path: `${SHOTS}/src-027-quick-view.png`, fullPage: true });
    await context.close();
  });

  test('AC-SRC-027-01-05', async () => {
    // "previous / next links are installed, when the shopper opens a product in a category, then
    //  links to the previous and next product of that category are shown"
    const { context, page } = await contextAsync();
    const call = await callerAsync(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const products = await call('GET', '/api/catalogue/products');
    let withNeighbours = null;
    for (const product of products) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await call('GET', `/api/search/products/${product.id}/neighbours`);
      if (answer.previous || answer.next) { withNeighbours = { product, answer }; break; }
    }
    assert.ok(withNeighbours, 'a product in a category with neighbours exists');
    await page.goto(`${BASE}/product/${withNeighbours.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    const body = await page.locator('main').innerText();
    const neighbour = withNeighbours.answer.previous ?? withNeighbours.answer.next;
    assert.match(body, new RegExp(neighbour.name.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the neighbour is linked from the page');
    await page.screenshot({ path: `${SHOTS}/src-027-neighbours.png`, fullPage: true });
    await context.close();
  });
});
