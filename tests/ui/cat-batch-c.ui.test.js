// Browser tests for the catalogue of batch C, named by AC ID.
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

/* ====================================================== CAT-022 in the browser ======= */

/** A listing with everything BR-CAT-002 asks for, made through the API as the fixtures do. */
async function readyListingAsync(call, label) {
  const created = await call('POST', '/api/catalogue/products', {
    name: label, price: 120, fullDescription: 'Complete in every way.', stockQuantity: 10,
  });
  assert.equal(created.ok, true, created.message);
  const picture = await call('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
    fileName: 'ready.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
  });
  assert.equal(picture.ok, true, picture.message);
  return created.product;
}

/** One default queue with the given steps, and every other rule switched off. */
async function onlyQueueAsync(call, name, steps) {
  const queues = await call('GET', '/api/catalogue/moderation/queues');
  for (const rule of queues.rules ?? []) {
    if (rule.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await call('POST', '/api/catalogue/moderation/rules', { ...rule, isActive: false });
  }
  const saved = await call('POST', '/api/catalogue/moderation/queues', {
    name, isDefault: true, steps,
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.queue;
}

describe('PRD-CAT-022 the lifecycle, in the browser', { skip }, () => {
  test('AC-CAT-022-01-01', async () => {
    // "a listing is Draft, when its owner submits it and the checks pass, then it moves to InReview
    //  and is placed in the queue chosen by the assignment rules"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    await onlyQueueAsync(call, `Browser review ${mark}`, [{ order: 1, role: 'Administrators' }]);
    const product = await readyListingAsync(call, `Browser submit ${mark}`);

    await page.goto(`${BASE}/admin/catalog/products/${product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Review and sale', { exact: true }).first().click();
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Where this listing stands/);
    assert.match(body, /Draft/);
    assert.match(body, new RegExp(`Browser review ${mark}`), 'the screen says which queue would take it');

    await page.getByRole('button', { name: 'Send for review' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /Sent for review/);
    assert.match(body, /waiting for Administrators/);
    assert.match(body, /InReview/);
    await page.screenshot({ path: `${SHOTS}/cat-022-submit.png`, fullPage: true });
    await context.close();
  });

  test('AC-CAT-022-02-02', async () => {
    // "a step rejects or requests changes ... a reason is mandatory (message Cat.ReasonRequired if
    //  empty); reject -> Rejected, request changes -> Draft; the owner is notified with the reason"
    const mark = stamp();
    const author = await contextAsync();
    await signInAsync(author.page, 'catalogue@example.com');
    const authorCall = await callerAsync(author.page);
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const adminCall = await callerAsync(admin.page);
    await onlyQueueAsync(adminCall, `Browser reason ${mark}`, [{ order: 1, role: 'Administrators' }]);
    const product = await readyListingAsync(authorCall, `Browser reason listing ${mark}`);
    const submitted = await authorCall('POST', `/api/catalogue/products/${product.id}/lifecycle/submit`, {});
    assert.equal(submitted.ok, true, submitted.message);

    await admin.page.goto(`${BASE}/admin/catalog/listings-to-review`, { waitUntil: 'networkidle' });
    await admin.page.waitForTimeout(1000);
    let body = await admin.page.locator('main').innerText();
    assert.match(body, /Listings to review/);
    assert.match(body, new RegExp(`Browser reason listing ${mark}`));
    assert.match(body, /Quality check/);

    const row = admin.page.getByRole('row', { name: new RegExp(`Browser reason listing ${mark}`) });
    await row.first().getByRole('button', { name: 'Open' }).click();
    await admin.page.waitForTimeout(700);
    await admin.page.getByLabel('Decision').selectOption('reject');
    await admin.page.getByRole('button', { name: 'Record the decision' }).click();
    await admin.page.waitForTimeout(1200);
    body = await admin.page.locator('main').innerText();
    assert.match(body, /A reason is required/, 'a rejection without a reason is refused');

    await admin.page.locator('textarea').first().fill('The pictures show another product.');
    await admin.page.getByRole('button', { name: 'Record the decision' }).click();
    await admin.page.waitForTimeout(1300);
    body = await admin.page.locator('main').innerText();
    assert.match(body, /The listing is Rejected/);
    await admin.page.screenshot({ path: `${SHOTS}/cat-022-decision.png`, fullPage: true });

    const decision = await adminCall('GET', `/api/catalogue/products/${product.id}/decision`);
    assert.equal(decision.reason, 'The pictures show another product.', 'the seller sees the reason');
    await admin.context.close();
    await author.context.close();
  });

  test('AC-CAT-022-03-01', async () => {
    // "assignment rules exist by category, seller, seller tier and store, each with a priority and
    //  a target queue ... the first active rule that matches, in priority order; with no match the
    //  default queue"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const fallback = await onlyQueueAsync(call, `Browser default ${mark}`, [{ order: 1, role: 'Administrators' }]);
    const category = await call('POST', '/api/catalogue/taxonomy', { name: `Browser ruled category ${mark}` });

    await page.goto(`${BASE}/admin/catalog/review-queues`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Review queues/);
    assert.match(body, new RegExp(`Browser default ${mark}`));
    assert.match(body, /Steps, in order/);

    await page.getByLabel('Name', { exact: false }).first().fill(`Browser tea queue ${mark}`);
    await page.getByLabel('Steps, in order').fill('Catalogue, Administrators');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Browser tea queue ${mark}`));
    assert.match(body, /1\. Catalogue/, 'the steps are shown in order');
    assert.match(body, /keep the queue they were given/);

    await page.getByLabel('Order', { exact: false }).first().fill('5');
    await page.getByLabel('Goes to which queue').selectOption({ label: `Browser tea queue ${mark}` });
    await page.getByLabel('Only this category').selectOption({ label: `Browser ruled category ${mark}` });
    await page.getByRole('button', { name: 'Add the rule' }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Browser ruled category ${mark}`), 'the rule is listed');
    await page.screenshot({ path: `${SHOTS}/cat-022-queues.png`, fullPage: true });

    const inCategory = await call('POST', '/api/catalogue/products', {
      name: `Browser ruled listing ${mark}`, price: 10, fullDescription: 'x', categoryIds: [category.category.id],
    });
    const chosen = await call('GET', `/api/catalogue/products/${inCategory.product.id}/queue`);
    assert.equal(chosen.queue.name, `Browser tea queue ${mark}`, 'the matching rule chose the queue');
    const elsewhere = await call('POST', '/api/catalogue/products', {
      name: `Browser unruled listing ${mark}`, price: 10, fullDescription: 'x',
    });
    const byDefault = await call('GET', `/api/catalogue/products/${elsewhere.product.id}/queue`);
    assert.equal(byDefault.queue.name, fallback.name, 'and with no match the default queue takes it');
    await context.close();
  });

  test('AC-CAT-022-01-08', async () => {
    // "a listing is Published, when a user with Misc.Catalogue.Listings.Manage pauses it, resumes
    //  it or archives it, then the state changes per SM-CAT-01; Published is true only in Published"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    await onlyQueueAsync(call, `Browser pause queue ${mark}`, [{ order: 1, role: 'Administrators' }]);
    const author = await contextAsync();
    await signInAsync(author.page, 'catalogue@example.com');
    const authorCall = await callerAsync(author.page);
    const product = await readyListingAsync(authorCall, `Browser pause listing ${mark}`);
    await authorCall('POST', `/api/catalogue/products/${product.id}/lifecycle/submit`, {});
    const approved = await call('POST', `/api/catalogue/products/${product.id}/lifecycle/decide`, { decision: 'approve' });
    assert.equal(approved.state, 'Approved', approved.message);

    await page.goto(`${BASE}/admin/catalog/products/${product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Review and sale', { exact: true }).first().click();
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Put on sale' }).click();
    await page.waitForTimeout(1300);
    let body = await page.locator('main').innerText();
    assert.match(body, /The listing is Published/);
    assert.match(body, /On sale\s*\n?\s*yes/, 'and it is on sale');

    await page.getByRole('button', { name: 'Pause' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /The listing is Paused/);
    await page.screenshot({ path: `${SHOTS}/cat-022-pause.png`, fullPage: true });

    await page.getByRole('button', { name: 'Resume' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /The listing is Published/, 'and it comes back on sale');
    await author.context.close();
    await context.close();
  });
});

/* ====================================================== CAT-023 in the browser ======= */

describe('PRD-CAT-023 the versions, in the browser', { skip }, () => {
  test('AC-CAT-023-01-02', async () => {
    // "two versions exist, when staff choose compare, then the changed fields are listed with old
    //  and new values"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const product = await readyListingAsync(call, `Browser versioned ${mark}`);
    const changed = await call('PATCH', `/api/catalogue/products/${product.id}`, { price: 275 });
    assert.equal(changed.ok, true, changed.message);

    await page.goto(`${BASE}/admin/catalog/products/${product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Versions', { exact: true }).first().click();
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Every save keeps one/);
    assert.match(body, /form/, 'the source of each version is shown');

    await page.getByLabel('From version').selectOption('1');
    await page.getByLabel('To version').selectOption('2');
    await page.getByRole('button', { name: 'Compare' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /price/);
    assert.match(body, /120/, 'the old value');
    assert.match(body, /275/, 'and the new one');
    await page.screenshot({ path: `${SHOTS}/cat-023-compare.png`, fullPage: true });
    await context.close();
  });

  test('AC-CAT-023-01-03', async () => {
    // "staff restore version N ... a new version is created with the values of N; the lifecycle
    //  rules apply; the restore is audited"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const product = await readyListingAsync(call, `Browser restored ${mark}`);
    await call('PATCH', `/api/catalogue/products/${product.id}`, { price: 500, shortDescription: 'A mistake' });

    await page.goto(`${BASE}/admin/catalog/products/${product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Versions', { exact: true }).first().click();
    await page.waitForTimeout(900);
    const row = page.getByRole('row', { name: /^1 / });
    await row.first().getByRole('button', { name: 'Restore' }).click();
    await page.waitForTimeout(1300);
    const body = await page.locator('main').innerText();
    assert.match(body, /Version 1 is back/);
    assert.match(body, /kept as version 3/, 'a restore writes a new version');
    assert.match(body, /not put on sale by a restore/);
    await page.screenshot({ path: `${SHOTS}/cat-023-restore.png`, fullPage: true });

    const stored = await call('GET', `/api/catalogue/products/${product.id}/state`);
    assert.equal(stored.product.price, 120, 'the values of version 1 are back');
    assert.equal(stored.product.published, false);
    await context.close();
  });

  test('AC-CAT-023-02-02', async () => {
    // "a draft buffer exists, when the user reopens the product, then they are offered to restore
    //  or discard the draft"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const product = await readyListingAsync(call, `Browser drafted ${mark}`);
    const saved = await call('POST', `/api/catalogue/products/${product.id}/autosave`, {
      values: { shortDescription: 'Half a sentence' },
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.productChanged, false);

    await page.goto(`${BASE}/admin/catalog/products/${product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Versions', { exact: true }).first().click();
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /You have unsaved work on this listing/);
    assert.match(body, /shortDescription/);
    await page.screenshot({ path: `${SHOTS}/cat-023-draft.png`, fullPage: true });

    await page.getByRole('button', { name: 'Put it back' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /Your unsaved work is back on the form/);
    const state = await call('GET', `/api/catalogue/products/${product.id}/state`);
    assert.equal(state.product.shortDescription, 'Half a sentence');
    await context.close();
  });
});

/* ====================================================== CAT-043 in the browser ======= */

describe('PRD-CAT-043 the seller listings, in the browser', { skip }, () => {
  test('AC-CAT-043-01-01', async () => {
    // "a seller listing is InReview in a queue the approver is assigned to ... the listing is shown
    //  with seller, category, submission time, quality-check result and policy flags"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const adminCall = await callerAsync(admin.page);
    await onlyQueueAsync(adminCall, `Browser seller queue ${mark}`, [{ order: 1, role: 'Administrators' }]);
    const category = await adminCall('POST', '/api/catalogue/taxonomy', { name: `Browser seller category ${mark}` });

    const seller = await contextAsync();
    await signInAsync(seller.page, 'seller@example.com');
    const sellerCall = await callerAsync(seller.page);
    const created = await sellerCall('POST', '/api/catalogue/products', {
      name: `Browser seller listing ${mark}`,
      price: 90,
      fullDescription: 'From the seller.',
      stockQuantity: 4,
      categoryIds: [category.category.id],
    });
    assert.equal(created.ok, true, created.message);
    await sellerCall('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
      fileName: 'seller.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
    });
    const submitted = await sellerCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
    assert.equal(submitted.ok, true, submitted.message);

    await admin.page.goto(`${BASE}/admin/catalog/listings-to-review`, { waitUntil: 'networkidle' });
    await admin.page.waitForTimeout(1100);
    const body = await admin.page.locator('main').innerText();
    assert.match(body, new RegExp(`Browser seller listing ${mark}`));
    assert.match(body, new RegExp(`Browser seller category ${mark}`), 'with its category');
    assert.match(body, /nothing missing/, 'and what the quality check says');
    assert.match(body, /not checked in this wave/, 'and that the shop rules are not installed yet');
    await admin.page.screenshot({ path: `${SHOTS}/cat-043-worklist.png`, fullPage: true });
    await seller.context.close();
    await admin.context.close();
  });
});
