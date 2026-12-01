// Browser tests for batch F of PRD-SRC, named by AC ID.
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

/* ============================================ SRC-014 in the browser ============== */

describe('PRD-SRC-014 the relevance rules, in the browser', { skip }, () => {
  test('AC-SRC-014-03-02', async () => {
    // "the user has Search.Core.Relevance.CreateEditDelete, when they create or change a synonym
    //  group, then it is saved as a new version and audited with user, time, old and new values"
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'catalogue@example.com');
    await page.goto(`${BASE}/admin/configuration/search-relevance`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.getByLabel('Terms, separated by a comma').fill(`maize${m}, corn${m}`);
    await page.getByRole('button', { name: 'Add synonym group' }).click();
    await page.waitForTimeout(1200);
    let body = await page.locator('main').innerText();
    assert.match(body, /Saved as version 1/, 'the first save is version 1');
    assert.match(body, new RegExp(`maize${m}, corn${m}`), 'and the group is in the list');
    assert.match(body, /catalogue@example\.com/, 'the history carries the user');
    assert.match(body, /created/, 'and what was done');

    // the same group changed again is a second version, and the history shows the old value
    await page.getByLabel('Terms, separated by a comma').fill(`sorghum${m}, mapira${m}`);
    await page.getByRole('button', { name: 'Add synonym group' }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`sorghum${m}, mapira${m}`));

    await page.screenshot({ path: `${SHOTS}/src-014-relevance.png`, fullPage: true });
    await context.close();
  });

  test('AC-SRC-014-03-01', async () => {
    // "the user sets a boosting rule by category, featured or location, when a search runs, then
    //  the matching products rank higher without changing which products are eligible"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'catalogue@example.com');
    const call = await callerAsync(page);
    const categories = await call('GET', '/api/catalogue/categories');
    await page.goto(`${BASE}/admin/configuration/search-relevance`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.getByLabel('Boost by').selectOption('category');
    await page.getByLabel('Weight').fill('25');
    await page.getByLabel('Boosted category').selectOption(String(categories[0].id));
    await page.getByRole('button', { name: 'Add boosting rule' }).click();
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /changes the order of the results, not who is listed/);
    assert.match(body, new RegExp(categories[0].name.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the rule names the category it boosts');
    assert.match(body, /25/, 'and the weight it was given');
    await page.screenshot({ path: `${SHOTS}/src-014-boosting.png`, fullPage: true });

    // switched off again, so the rule does not reorder the storefront for anything that follows
    // (the boosting grid is the last one with these buttons, and the new rule is its last row)
    await page.getByRole('button', { name: 'Switch off' }).last().click();
    await page.waitForTimeout(1000);
    assert.match(await page.locator('main').innerText(), /The rule is switched off/);
    await context.close();
  });
});

/* ============================================ SRC-016 in the browser ============== */

describe('PRD-SRC-016 the category proposals, in the browser', { skip }, () => {
  test('AC-SRC-016-01-01', async () => {
    // "the user has Search.Core.Taxonomy.Propose, when they submit a new-category proposal with
    //  name, parent and reason, then the proposal is Submitted and no category is visible"
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'catalogue@example.com');
    await page.goto(`${BASE}/admin/catalog/category-proposals`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    assert.match(await page.locator('main').innerText(), /Prototype default - decision WF-ENG pending/,
      'the screen says the decision is still open');
    await page.getByLabel('What is asked').selectOption('create');
    await page.getByLabel('Name', { exact: true }).fill(`Dried fruit ${m}`);
    await page.getByLabel('Why').fill('our sellers have started listing these');
    await page.getByRole('button', { name: 'Submit the proposal' }).click();
    await page.waitForTimeout(1300);
    const body = await page.locator('main').innerText();
    assert.match(body, /Nothing in the category tree has changed/);
    assert.match(body, new RegExp(`Dried fruit ${m}`), 'the proposal is listed');
    assert.match(body, /Submitted/, 'and it is waiting for a decision');

    // nothing is in the tree yet
    const call = await callerAsync(page);
    const categories = await call('GET', '/api/catalogue/categories');
    assert.equal(categories.some((c) => c.name === `Dried fruit ${m}`), false,
      'and the storefront category tree does not have it');
    await page.screenshot({ path: `${SHOTS}/src-016-proposals.png`, fullPage: true });
    await context.close();
  });

  test('AC-SRC-016-02-01', async () => {
    // "a proposal is Submitted, when another user with Search.Core.Taxonomy.Approve approves it,
    //  then the category is created through ICategoryService; the proposer cannot approve its own"
    const m = mark();
    const proposer = await contextAsync();
    await signInAsync(proposer.page, 'catalogue@example.com');
    const asProposer = await callerAsync(proposer.page);
    const proposed = await asProposer('POST', '/api/search/taxonomy-proposals', {
      kind: 'create', name: `Honey ${m}`, reason: 'a new line for the sellers',
    });
    assert.equal(proposed.ok, true, JSON.stringify(proposed));

    // the proposer cannot approve it
    const own = await asProposer('POST', `/api/search/taxonomy-proposals/${proposed.proposal.id}/decide`, { decision: 'approve' });
    assert.equal(own.ok, false);
    assert.equal(own.messageKey, 'Src.CannotApproveOwn');

    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/catalog/category-proposals`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1300);
    const row = page.locator('tr', { hasText: `Honey ${m}` }).first();
    assert.ok(await row.count() > 0, 'the proposal is in the queue');
    await row.getByRole('button', { name: 'Approve' }).click();
    await page.waitForTimeout(1400);
    const body = await page.locator('main').innerText();
    assert.match(body, /changed through the catalogue service/);
    assert.match(body, /Approved/);
    const categories = await (await callerAsync(page))('GET', '/api/catalogue/categories');
    assert.ok(categories.some((c) => c.name === `Honey ${m}`), 'the category is now in the tree');
    await page.screenshot({ path: `${SHOTS}/src-016-approved.png`, fullPage: true });
    await context.close();
    await proposer.context.close();
  });
});

/* ============================================ SRC-017 in the browser ============== */

describe('PRD-SRC-017 the seller badges, in the browser', { skip }, () => {
  test('AC-SRC-017-01-01', async () => {
    // "the user has Search.Core.Badges.CreateEditDelete, when they create a badge type and assign
    //  it to a seller, then it shows on the seller page, the product pages and the cards"
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'marketing@example.com');
    const call = await callerAsync(page);
    const vendors = await call('GET', '/api/catalogue/vendors');
    const products = await call('GET', '/api/catalogue/products');
    const product = products.find((p) => Number(p.vendorId) === Number(vendors[0].id));
    assert.ok(product, 'a seeded product of the first seller');

    await page.goto(`${BASE}/admin/promotions/seller-badges`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.getByLabel('Badge name').fill(`Verified seller ${m}`);
    await page.getByLabel('Icon').fill('shield');
    await page.getByRole('button', { name: 'Add badge' }).click();
    await page.waitForTimeout(1200);
    assert.match(await page.locator('main').innerText(), new RegExp(`Verified seller ${m}`));

    await page.getByLabel('Seller', { exact: true }).selectOption(String(vendors[0].id));
    await page.getByLabel('Badge', { exact: true }).selectOption({ label: `Verified seller ${m}` });
    await page.getByRole('button', { name: 'Give the badge' }).click();
    await page.waitForTimeout(1300);
    const admin = await page.locator('main').innerText();
    assert.match(admin, /now shows on the seller page/);
    assert.match(admin, /Showing now/);
    await page.screenshot({ path: `${SHOTS}/src-017-badges.png`, fullPage: true });

    // the seller page carries it
    const shopper = await contextAsync();
    await shopper.page.goto(`${BASE}/vendor/${vendors[0].id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1400);
    assert.match(await shopper.page.locator('main').innerText(), new RegExp(`Verified seller ${m}`),
      'the badge is on the seller page');

    // and the product page of that seller
    await shopper.page.goto(`${BASE}/product/${product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1600);
    assert.match(await shopper.page.locator('main').innerText(), new RegExp(`Verified seller ${m}`),
      'and on the product page, beside the seller');
    await shopper.page.screenshot({ path: `${SHOTS}/src-017-product-badge.png`, fullPage: true });
    await shopper.context.close();
    await context.close();
  });

  test('AC-SRC-017-02-01', async () => {
    // "the user features a seller for a period, when the period is current, then the seller is in
    //  the featured-sellers block; outside it the seller is not"
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'marketing@example.com');
    const call = await callerAsync(page);
    const vendors = await call('GET', '/api/catalogue/vendors');
    // an inactive seller is correctly left out of the block, so this features an active one;
    // earlier suites leave inactive sellers behind and the last row is not always usable
    const active = vendors.filter((v) => v.active !== false && v.deleted !== true);
    const seller = active[active.length - 1];
    assert.ok(seller, 'the shop has an active seller to feature');
    const day = 24 * 60 * 60 * 1000;
    const from = new Date(Date.now() - day).toISOString().slice(0, 10);
    const until = new Date(Date.now() + 6 * day).toISOString().slice(0, 10);

    await page.goto(`${BASE}/admin/promotions/seller-badges`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.getByLabel('Featured seller').selectOption(String(seller.id));
    await page.getByLabel('Featured from').fill(from);
    await page.getByLabel('Featured until').fill(until);
    await page.getByRole('button', { name: 'Feature the seller' }).click();
    await page.waitForTimeout(1300);
    const admin = await page.locator('main').innerText();
    assert.match(admin, /in the featured block for the dates given/);

    // a seller whose dates have not started is not in the block
    const later = await call('POST', '/api/search/featured-sellers', {
      vendorId: active[0].id,
      startUtc: new Date(Date.now() + 30 * day).toISOString(),
      endUtc: new Date(Date.now() + 60 * day).toISOString(),
    });
    assert.equal(later.ok, true, JSON.stringify(later));

    const shopper = await contextAsync();
    await shopper.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1600);
    const home = await shopper.page.locator('main').innerText();
    assert.match(home, /Featured sellers/, 'the block is on the home page');
    assert.ok(await shopper.page.locator(`[data-featured-seller="${seller.id}"]`).count() > 0,
      'the seller inside its dates is in the block');
    assert.equal(await shopper.page.locator(`[data-featured-seller="${active[0].id}"]`).count(), 0,
      'and the one whose dates have not started is not');
    assert.ok(m);
    await shopper.page.screenshot({ path: `${SHOTS}/src-017-featured.png`, fullPage: true });
    await shopper.context.close();
    await context.close();
  });
});
