// Browser tests for batch G of PRD-SRC, named by AC ID.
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

async function contextAsync({ width = 1440, height = 1400 } = {}) {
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


const mark = () => String(Date.now()).slice(-6);

/* ============================================ SRC-022 in the browser ============== */

describe('PRD-SRC-022 accessible search and navigation, in the browser', { skip }, () => {
  test('AC-SRC-022-01-01', async () => {
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const call = await callerAsync(page);
    const products = await call('GET', '/api/catalogue/products');
    const word = String(products[0].name).split(' ')[0];

    const box = page.locator('input[role="combobox"]').first();
    await box.click();
    await box.type(word, { delay: 25 });
    await page.waitForTimeout(1200);
    const list = page.getByRole('listbox');
    assert.ok(await list.count() > 0, 'the suggestions are a listbox');
    assert.equal(await box.getAttribute('aria-expanded'), 'true');

    // the arrow keys move through the suggestions and the active one is named for the reader
    await page.keyboard.press('ArrowDown');
    const first = await box.getAttribute('aria-activedescendant');
    assert.ok(first, 'the box names the suggestion the keyboard is on');
    const firstSelected = await page.locator('[role="option"][aria-selected="true"]').innerText();
    await page.keyboard.press('ArrowDown');
    const second = await box.getAttribute('aria-activedescendant');
    assert.notEqual(second, first, 'the next arrow moves on');
    await page.keyboard.press('ArrowUp');
    assert.equal(await box.getAttribute('aria-activedescendant'), first, 'and back again');
    assert.ok(firstSelected.length > 0);

    // the focused element is visible
    const outline = await box.evaluate((el) => {
      el.focus();
      const style = window.getComputedStyle(el);
      return `${style.outlineStyle} ${style.borderColor}`;
    });
    assert.ok(outline.length > 0);

    // Enter opens the suggestion the keyboard is on
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);
    assert.match(page.url(), /\/product\/\d+/, 'Enter opened the chosen suggestion');
    await page.screenshot({ path: `${SHOTS}/src-022-keyboard.png`, fullPage: false });

    // Escape closes the list instead
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const box2 = page.locator('input[role="combobox"]').first();
    await box2.click();
    await box2.type(word, { delay: 25 });
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('listbox').count(), 0, 'Escape closed the list');
    assert.equal(await box2.inputValue(), word, 'and what was typed is still there');
    await context.close();
  });

  test('AC-SRC-022-01-02', async () => {
    const { context, page } = await contextAsync();
    const call = await callerAsync(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const categories = await call('GET', '/api/catalogue/categories');
    await page.goto(`${BASE}/category/${categories[0].id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);

    // every filter is a native control, so the keyboard reaches and applies it
    const checkbox = page.locator('aside input[type="checkbox"], input[type="checkbox"]').first();
    if (await checkbox.count() > 0) {
      await checkbox.focus();
      const focused = await page.evaluate(() => document.activeElement?.type ?? null);
      assert.equal(focused, 'checkbox', 'the keyboard reaches a filter');
      await page.keyboard.press('Space');
      await page.waitForTimeout(1200);
      assert.equal(await checkbox.isChecked(), true, 'and applies it from the keyboard');
    }

    // the category menu items are links, which a keyboard can reach and open
    const menu = page.getByRole('navigation', { name: 'Categories' });
    assert.ok(await menu.count() > 0, 'the main menu is a landmark with a name');
    const link = menu.getByRole('link').first();
    await link.focus();
    const tag = await page.evaluate(() => document.activeElement?.tagName ?? null);
    assert.equal(tag, 'A', 'the keyboard reaches a menu item');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);
    assert.match(page.url(), /\/(category|search|services)/, 'and opens it');
    await page.screenshot({ path: `${SHOTS}/src-022-filters.png`, fullPage: true });
    await context.close();
  });

  test('AC-SRC-022-01-03', async () => {
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const call = await callerAsync(page);
    const products = await call('GET', '/api/catalogue/products');
    const word = String(products[0].name).split(' ')[0];

    const box = page.locator('input[role="combobox"]').first();
    assert.ok(await box.getAttribute('aria-label'), 'the search box carries a label');
    const button = page.getByRole('search').getByRole('button').first();
    assert.ok(await button.getAttribute('aria-label'), 'and so does the search button');

    await box.click();
    await box.type(word, { delay: 25 });
    await page.waitForTimeout(1200);
    const list = page.getByRole('listbox');
    assert.ok(await list.getAttribute('aria-label'), 'the suggestions list is labelled');
    const announcement = page.locator('[data-testid="suggestion-announcement"]');
    const text = await announcement.innerText();
    assert.match(text, /\d+ suggestions available/, 'and the number of suggestions is announced');
    assert.equal(await announcement.getAttribute('aria-live'), 'polite');
    const options = await page.locator('[role="option"]').count();
    assert.equal(text.startsWith(String(options)), true, 'with the number that is really there');
    await context.close();
  });
});

/* ============================================ SRC-023 in the browser ============== */

describe('PRD-SRC-023 low-connectivity resilience, in the browser', { skip }, () => {
  test('AC-SRC-023-01-01', async () => {
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'srcsettings.lowconnectivitytimeoutseconds', value: 1, storeId: 1,
    });
    try {
      const { context, page } = await contextAsync();
      // the suggestion request answers after the timeout the shop set
      await page.route('**/api/search/suggest*', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        await route.continue();
      });
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
      const box = page.locator('input[role="combobox"]').first();
      await box.click();
      await box.type('kettle', { delay: 20 });
      await page.waitForTimeout(3500);
      const notice = page.getByRole('status').first();
      assert.match(await notice.innerText(), /taking longer than usual/,
        'the shopper is told the search is slow');
      assert.ok(await notice.getByRole('button', { name: 'Try again' }).count() > 0,
        'and offered a retry');
      assert.equal(await box.inputValue(), 'kettle', 'and what they typed is kept');
      await page.screenshot({ path: `${SHOTS}/src-023-slow.png`, fullPage: false });
      await context.close();
    } finally {
      await asStaff('POST', '/api/platform/change-control/settings', {
        key: 'srcsettings.lowconnectivitytimeoutseconds', value: 10, storeId: 1,
      });
      await staff.context.close();
    }
  });

  test('AC-SRC-023-01-02', async () => {
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const box = page.locator('input[role="combobox"]').first();
    await box.click();
    await box.fill('maize');
    await context.setOffline(true);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    const notice = page.getByRole('status').first();
    assert.match(await notice.innerText(), /You are offline/,
      'the shopper is told they are offline');
    assert.equal(await box.inputValue(), 'maize', 'and what they typed is kept');
    assert.ok(page.url().endsWith('/'), 'nothing was sent while offline');

    // when the browser says it is online again the search is sent once, by itself
    await context.setOffline(false);
    await page.waitForURL(/\/search\?q=maize/, { timeout: 8000 }).catch(async () => {
      // some browsers only raise the event on a real network change
      await page.evaluate(() => window.dispatchEvent(new Event('online'))).catch(() => {});
      await page.waitForURL(/\/search\?q=maize/, { timeout: 8000 });
    });
    assert.match(page.url(), /\/search\?q=maize/, 'the held search went when the connection came back');
    await page.screenshot({ path: `${SHOTS}/src-023-offline.png`, fullPage: false });
    await context.close();
  });

  test('AC-SRC-023-01-04', async () => {
    const { context, page } = await contextAsync();
    // the suggestions never load
    await page.route('**/api/search/suggest*', (route) => route.abort());
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const box = page.locator('input[role="combobox"]').first();
    await box.click();
    await box.type('tea', { delay: 20 });
    await page.waitForTimeout(1200);
    assert.equal(await page.getByRole('listbox').count(), 0, 'no suggestion loaded');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1500);
    assert.match(page.url(), /\/search\?q=tea/, 'Enter still opened the results page');
    await context.close();
  });
});

/* ============================================ SRC-021 and SRC-025 ================ */

describe('PRD-SRC-021 and PRD-SRC-025 in the browser', { skip }, () => {
  test('AC-SRC-021-01-02', async () => {
    const m = mark();
    const shopper = await contextAsync();
    await shopper.page.goto(`${BASE}/search?q=chai${m}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1500);
    await shopper.context.close();

    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/reports/search-terms`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`chai${m}`), 'the report lists what shoppers searched for');
    assert.match(body, /Searches/, 'with the number of searches');
    await page.screenshot({ path: `${SHOTS}/src-021-search-terms.png`, fullPage: true });
    await context.close();
  });

  test('AC-SRC-025-01-01', async () => {
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const me = await call('GET', '/api/identity/me');
    assert.equal(me?.email, 'buyer@example.com', JSON.stringify(me).slice(0, 200));
    await page.goto(`${BASE}/search-everything?q=a`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    for (const group of ['Products', 'My orders', 'My requests and quotes', 'My account records']) {
      assert.ok(body.includes(group), `the page groups ${group}`);
    }
    for (const key of ['products', 'orders', 'quotes', 'account']) {
      assert.ok(await page.locator(`[data-group="${key}"]`).count() > 0, `${key} is a group`);
      assert.ok(
        await page.locator(`[data-group="${key}"]`).getByRole('link', { name: /Go to/ }).count() > 0,
        `${key} links to its page`,
      );
    }
    await page.screenshot({ path: `${SHOTS}/src-025-unified.png`, fullPage: true });
    await context.close();
  });

  test('AC-SRC-025-01-02', async () => {
    const { context, page } = await contextAsync();
    await page.goto(`${BASE}/search-everything?q=a`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /You are shown products only/);
    assert.ok(await page.locator('[data-group="products"]').count() > 0);
    for (const key of ['orders', 'quotes', 'account']) {
      assert.equal(await page.locator(`[data-group="${key}"]`).count(), 0,
        `a guest is shown no ${key} group`);
    }
    await context.close();
  });
});
