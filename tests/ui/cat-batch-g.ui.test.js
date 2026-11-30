// Browser tests for the catalogue of batch G, named by AC ID.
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

/* ====================================================== CAT-021 in the browser ======= */

/** A listing on sale, taken through the lifecycle as the shop does it. */
async function onSaleAsync(authorCall, label) {
  const created = await authorCall('POST', '/api/catalogue/products', {
    name: label, price: 120, fullDescription: 'Complete.', stockQuantity: 10,
  });
  assert.equal(created.ok, true, created.message);
  await authorCall('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
    fileName: 'onsale.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
  });
  const approver = await contextAsync();
  await signInAsync(approver.page, 'config.approver@example.com');
  const approverCall = await callerAsync(approver.page);
  const queues = await approverCall('GET', '/api/catalogue/moderation/queues');
  if (!(queues.queues ?? []).some((q) => q.isDefault === true && (q.steps ?? []).length > 0)) {
    await approverCall('POST', '/api/catalogue/moderation/queues', {
      name: `Policy queue ${stamp()}`, isDefault: true, steps: [{ order: 1, role: 'Administrators' }],
    });
  }
  const submitted = await authorCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
  assert.equal(submitted.ok, true, submitted.message);
  await approverCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/decide`, { decision: 'approve' });
  const published = await approverCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/publish`, {});
  assert.equal(published.ok, true, published.message);
  await approver.context.close();
  return created.product;
}

describe('PRD-CAT-021 the listing policy, in the browser', { skip }, () => {
  test('AC-CAT-021-01-01', async () => {
    // "a prohibited-term rule with action Block exists, when a listing whose name or descriptions
    //  contain the term is submitted, then the submission is refused with message
    //  Cat.ProhibitedContent naming the term"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    // every rule a previous test left behind is switched off first
    const existing = await call('GET', '/api/catalogue/policy/rules');
    for (const rule of (existing.rules ?? []).filter((r) => r.isActive === true)) {
      // eslint-disable-next-line no-await-in-loop
      await call('POST', '/api/catalogue/policy/rules', { ...rule, isActive: false });
    }

    await page.goto(`${BASE}/admin/catalog/listing-policy`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Listing policy/);
    assert.match(body, /What may not be listed/);

    await page.getByLabel('What is not allowed', { exact: false }).first().fill(`banned${mark}`);
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`banned${mark}`), 'the rule is listed');
    assert.match(body, /cannot be sent for review/);
    await page.screenshot({ path: `${SHOTS}/cat-021-rules.png`, fullPage: true });

    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser policy listing ${mark}`,
      price: 50,
      fullDescription: `This one is banned${mark}.`,
      stockQuantity: 5,
    });
    await call('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
      fileName: 'policy.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
    });
    const refused = await call('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
    assert.equal(refused.ok, false, 'the submission is refused');
    assert.equal(refused.messageKey, 'Cat.ProhibitedContent');
    assert.match(refused.message, new RegExp(`banned${mark}`));

    // and the rule is switched off again, so the shop is as it was for the tests that follow
    const after = await call('GET', '/api/catalogue/policy/rules');
    for (const rule of (after.rules ?? []).filter((r) => r.isActive === true)) {
      // eslint-disable-next-line no-await-in-loop
      await call('POST', '/api/catalogue/policy/rules', { ...rule, isActive: false });
    }
    await context.close();
  });

  test('AC-CAT-021-02-01', async () => {
    // "a shopper is on a product page, when they choose "report this listing", pick a reason and
    //  add text, then a listing report is created as Open, message Cat.ReportReceived is shown and
    //  compliance staff are notified"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const adminCall = await callerAsync(admin.page);
    const product = await onSaleAsync(adminCall, `Browser reported ${mark}`);

    const shopper = await contextAsync({ width: 1200 });
    await signInAsync(shopper.page, 'buyer@example.com');
    await shopper.page.goto(`${BASE}/product/${product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1100);
    let body = await shopper.page.locator('main').innerText();
    assert.match(body, /Report this listing/, 'the shopper is offered the report');

    await shopper.page.getByRole('button', { name: 'Report this listing' }).click();
    await shopper.page.waitForTimeout(500);
    await shopper.page.getByLabel('Anything else we should know').fill('The pictures look like another shop.');
    await shopper.page.getByRole('button', { name: 'Send it' }).click();
    await shopper.page.waitForTimeout(1200);
    body = await shopper.page.locator('main').innerText();
    assert.match(body, /Your report has been received/);
    await shopper.page.screenshot({ path: `${SHOTS}/cat-021-report.png`, fullPage: true });
    await shopper.context.close();

    await admin.page.goto(`${BASE}/admin/catalog/listing-policy`, { waitUntil: 'networkidle' });
    await admin.page.waitForTimeout(1100);
    body = await admin.page.locator('main').innerText();
    assert.match(body, /What shoppers have reported/);
    assert.match(body, new RegExp(`listing ${product.id}`), 'the report is in the list');
    assert.match(body, /Open/);
    await admin.page.screenshot({ path: `${SHOTS}/cat-021-reports.png`, fullPage: true });
    await admin.context.close();
  });
});

/* ====================================================== CAT-024 in the browser ======= */

describe('PRD-CAT-024 taking a listing down, in the browser', { skip }, () => {
  test('AC-CAT-024-02-01', async () => {
    // "a listing is Published or Paused, when a user with Misc.Catalogue.Listings.Manage withdraws
    //  it, then a reason is mandatory, the state becomes Withdrawn and Published becomes false"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const product = await onSaleAsync(call, `Browser withdrawn ${mark}`);

    await page.goto(`${BASE}/admin/catalog/products/${product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Availability and rules', { exact: true }).first().click();
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /When it may be bought/);
    assert.match(body, /Take it down/);
    assert.match(body, /shoppers may buy it/);

    const takeDown = page.getByRole('button', { name: 'Take it down' });
    assert.equal(await takeDown.isDisabled(), true, 'a reason is needed first');
    await page.getByLabel('Reason', { exact: false }).first().fill('The seller asked us to.');
    await takeDown.click();
    await page.waitForTimeout(1400);
    body = await page.locator('main').innerText();
    assert.match(body, /Taken down/);
    await page.screenshot({ path: `${SHOTS}/cat-024-withdrawn.png`, fullPage: true });

    const state = await call('GET', `/api/catalogue/products/${product.id}/state`);
    assert.equal(state.state, 'Withdrawn');
    assert.equal(state.product.published, false);
    await context.close();
  });
});

/* ====================================================== CAT-037 in the browser ======= */

describe('PRD-CAT-037 the quantity rules, in the browser', { skip }, () => {
  test('AC-CAT-037-01-02', async () => {
    // "a multiple of 12 is set, when a shopper enters 30, then the item is refused with message
    //  Cat.QuantityNotMultiple; 24 or 36 are accepted"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser dozens ${mark}`, price: 60, fullDescription: 'By the dozen.', stockQuantity: 100,
    });
    assert.equal(created.ok, true, created.message);

    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Availability and rules', { exact: true }).first().click();
    await page.waitForTimeout(1000);
    await page.getByLabel('Sold in multiples of').fill('12');
    await page.getByLabel('Most').fill('120');
    await page.getByRole('button', { name: 'Save', exact: true }).last().click();
    await page.waitForTimeout(1300);
    const body = await page.locator('main').innerText();
    assert.match(body, /Saved/);
    await page.screenshot({ path: `${SHOTS}/cat-037-quantity.png`, fullPage: true });

    const thirty = await call('GET', `/api/catalogue/products/${created.product.id}/quantity-rules?quantity=30`);
    assert.equal(thirty.added, false, '30 is refused');
    assert.ok(thirty.warnings.some((w) => w.messageKey === 'Cat.QuantityNotMultiple'));
    for (const quantity of [24, 36]) {
      // eslint-disable-next-line no-await-in-loop
      const accepted = await call('GET', `/api/catalogue/products/${created.product.id}/quantity-rules?quantity=${quantity}`);
      assert.equal(accepted.added, true, `${quantity} is accepted`);
    }
    await context.close();
  });
});
