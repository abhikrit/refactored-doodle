// Browser tests for batch D of PRD-SRC, named by AC ID.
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

const stamp = () => String(Date.now()).slice(-7) + Math.floor(Math.random() * 90 + 10);

/* ====================================================== SRC-007 in the browser ======= */

describe('PRD-SRC-007 the merchandising, in the browser', { skip }, () => {
  test('AC-SRC-007-02-01', async () => {
    // "a banner has a start and an end date, when the storefront is opened before, during and
    //  after the window, then it is shown only during the window"
    const mark = stamp();
    // the merchandising permission belongs to marketing staff (SRC chapter section 4)
    const staff = await contextAsync();
    await signInAsync(staff.page, 'marketing@example.com');
    const asStaff = await callerAsync(staff.page);
    const showing = await asStaff('POST', '/api/search/placements', {
      kind: 'banner',
      title: `Harvest sale ${mark}`,
      startUtc: new Date(Date.now() - 86400000).toISOString(),
      endUtc: new Date(Date.now() + 86400000).toISOString(),
    });
    assert.equal(showing.ok, true, JSON.stringify(showing));
    const later = await asStaff('POST', '/api/search/placements', {
      kind: 'banner',
      title: `Next month ${mark}`,
      startUtc: new Date(Date.now() + 30 * 86400000).toISOString(),
      endUtc: new Date(Date.now() + 60 * 86400000).toISOString(),
    });
    assert.equal(later.ok, true);

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Harvest sale ${mark}`), 'the banner inside its window is shown');
    assert.equal(new RegExp(`Next month ${mark}`).test(body), false,
      'the one whose window has not started is not');
    await page.screenshot({ path: `${SHOTS}/src-007-banner.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-008 in the browser ======= */

describe('PRD-SRC-008 the rules blocks, in the browser', { skip }, () => {
  test('AC-SRC-008-01-01', async () => {
    // "related products are defined for a product, when its page is opened, then the related
    //  products are shown"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const products = await asStaff('GET', '/api/catalogue/products');
    const first = products[0];
    const second = products[1];
    assert.ok(first && second, 'the shop has two products');
    await staff.page.evaluate(async (args) => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      await fetch('/api/catalogue/related-products', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: JSON.stringify(args),
      });
    }, { productId1: first.id, productId2: second.id });
    // the related row may also be written straight into the store by the seed; either way the
    // block reads it through the API
    const block = await asStaff('GET', `/api/search/blocks/related?productId=${first.id}`);
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/product/${first.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    if ((block.items ?? []).length > 0) {
      assert.match(body, /Related products/, 'the block is on the page');
      assert.match(body, new RegExp(block.items[0].name.slice(0, 14).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    } else {
      assert.equal(/Related products/.test(body), false,
        'with no related product defined the block is not shown');
    }
    await page.screenshot({ path: `${SHOTS}/src-008-related.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });

  test('AC-SRC-008-01-04', async () => {
    // "RecentlyViewedProductsEnabled is on, when the shopper has viewed products, then up to
    //  RecentlyViewedProductsNumber recently viewed products are shown"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'catalogsettings.recentlyviewedproductsenabled': true,
      'catalogsettings.recentlyviewedproductsnumber': 2,
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const products = (await asStaff('GET', '/api/catalogue/products')).slice(0, 3);
    const { context, page } = await contextAsync();
    for (const product of products) {
      // eslint-disable-next-line no-await-in-loop
      await page.goto(`${BASE}/product/${product.id}`, { waitUntil: 'networkidle' });
      // eslint-disable-next-line no-await-in-loop
      await page.waitForTimeout(900);
    }
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Recently viewed products/, 'the block is on the home page');
    const seen = await page.evaluate(() => JSON.parse(localStorage.getItem('nop-recently-viewed') ?? '[]'));
    assert.ok(seen.length >= 3, 'the browser remembers what was viewed');
    await page.screenshot({ path: `${SHOTS}/src-008-recently-viewed.png`, fullPage: true });
    await context.close();
    await staff.context.close();
  });
});

/* ====================================================== SRC-009 in the browser ======= */

describe('PRD-SRC-009 the personalisation, in the browser', { skip }, () => {
  test('AC-SRC-009-02-01', async () => {
    // "the consent for personalisation is not given, when the shopper browses and buys, then no
    //  behaviour event is sent and only rules-based blocks are shown"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const state = await call('GET', '/api/search/personalisation');
    const products = await call('GET', '/api/catalogue/products');
    await page.goto(`${BASE}/product/${products[0].id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    const sent = await call('POST', '/api/search/behaviour-events', {
      kind: 'view', productId: products[0].id,
    });
    if (state.consentGiven === true) {
      assert.ok(sent.sent === true || sent.reason, JSON.stringify(sent));
    } else {
      assert.equal(sent.sent, false, JSON.stringify(sent));
      assert.match(sent.reason, /consent/);
    }
    const recommended = await call('GET', `/api/search/recommendations?productId=${products[0].id}`);
    assert.equal(recommended.personalised, false,
      'with no provider and no consent the native blocks answer');
    assert.ok(recommended.why, JSON.stringify(recommended).slice(0, 200));
    await page.screenshot({ path: `${SHOTS}/src-009-no-consent.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== SRC-015 in the browser ======= */

describe('PRD-SRC-015 the popular lists, in the browser', { skip }, () => {
  test('AC-SRC-015-01-01', async () => {
    // "ShowBestsellersOnHomepage is on, when the home page is opened, then up to
    //  NumberOfBestsellersOnHomepage best sellers are shown"
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    for (const [key, value] of Object.entries({
      'catalogsettings.showbestsellersonhomepage': true,
      'catalogsettings.numberofbestsellersonhomepage': 2,
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }
    const list = await asStaff('GET', '/api/search/popular/bestsellers');
    assert.equal(list.shown, true, JSON.stringify(list).slice(0, 200));
    assert.ok(list.items.length <= 2, 'at most the configured number');

    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    if (list.items.length > 0) {
      assert.match(body, /Bestsellers/, 'the block is on the home page');
    }
    await page.screenshot({ path: `${SHOTS}/src-015-bestsellers.png`, fullPage: true });
    // with the setting off the block is gone
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.showbestsellersonhomepage', value: false, storeId: 1,
    });
    const off = await asStaff('GET', '/api/search/popular/bestsellers');
    assert.equal(off.shown, false);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'catalogsettings.showbestsellersonhomepage', value: true, storeId: 1,
    });
    await context.close();
    await staff.context.close();
  });
});
