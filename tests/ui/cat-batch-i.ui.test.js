// Browser tests for the catalogue of batch I, named by AC ID.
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

/** A listing on sale, taken through the lifecycle as the shop does it (as batch G does). */
async function onSaleAsync(authorCall, label, extra = {}) {
  const created = await authorCall('POST', '/api/catalogue/products', {
    name: label, price: 240, fullDescription: 'Sold here.', stockQuantity: 14, ...extra,
  });
  assert.equal(created.ok, true, created.message);
  await authorCall('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
    fileName: 'onsale.jpg', contentType: 'image/jpeg', fileContent: '\u00FF\u00D8\u00FF\u00E0 a picture',
  });
  const approver = await contextAsync();
  await signInAsync(approver.page, 'config.approver@example.com');
  const approverCall = await callerAsync(approver.page);
  const queues = await approverCall('GET', '/api/catalogue/moderation/queues');
  if (!(queues.queues ?? []).some((q) => q.isDefault === true && (q.steps ?? []).length > 0)) {
    await approverCall('POST', '/api/catalogue/moderation/queues', {
      name: `Content queue ${stamp()}`, isDefault: true, steps: [{ order: 1, role: 'Administrators' }],
    });
  }
  const submitted = await authorCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
  assert.equal(submitted.ok, true, JSON.stringify(submitted.missing ?? submitted.message));
  await approverCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/decide`, { decision: 'approve' });
  const published = await approverCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/publish`, {});
  assert.equal(published.ok, true, published.message);
  await approver.context.close();
  return created.product;
}

/* ====================================================== CAT-018 in the browser ======= */

describe('PRD-CAT-018 the questions, in the browser', { skip }, () => {
  test('AC-CAT-018-01-01', async () => {
    // "Q&A is enabled and the shopper is registered, when the shopper submits a question, then it
    //  is stored as Submitted and message Cat.QuestionSubmitted is shown; it is not public yet"
    const mark = stamp();
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const product = await onSaleAsync(asStaff, `Browser question product ${mark}`);
    const productId = product.id;
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'cat.questions.enabled', value: true, storeId: 1,
    });

    const shopper = await contextAsync();
    await signInAsync(shopper.page, 'buyer@example.com');
    await shopper.page.goto(`${BASE}/product/${productId}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(800);
    await shopper.page.getByRole('button', { name: /^Questions/ }).click();
    await shopper.page.waitForTimeout(400);
    await shopper.page.getByPlaceholder('What would you like to know?').fill('Does it come with a lid?');
    await shopper.page.getByRole('button', { name: 'Send question' }).click();
    await shopper.page.waitForTimeout(900);
    const body = await shopper.page.locator('main').innerText();
    assert.match(body, /It will appear after review/, 'the shopper is told it is waiting');
    assert.equal(/Does it come with a lid\?/.test(body), false, 'and it is not public yet');
    await shopper.page.screenshot({ path: `${SHOTS}/cat-018-asked.png`, fullPage: true });

    const queue = await asStaff('GET', '/api/catalogue/questions/submitted');
    assert.ok(queue.questions.some((q) => Number(q.productId) === Number(productId)),
      'the moderator sees it waiting');
    await shopper.context.close();
    await staff.context.close();
  });

  test('AC-CAT-018-03-01', async () => {
    // "a question or answer is Submitted, when a user with Misc.Catalogue.Questions.CreateEditDelete
    //  approves or rejects it, then approved items become Published and visible to all shoppers"
    const mark = stamp();
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const product = await onSaleAsync(asStaff, `Browser moderated question ${mark}`);
    const productId = product.id;

    const shopper = await contextAsync();
    await signInAsync(shopper.page, 'buyer@example.com');
    const asShopper = await callerAsync(shopper.page);
    const asked = await asShopper('POST', `/api/catalogue/products/${productId}/questions`, {
      text: `Is it made of stainless steel ${mark}?`,
    });
    assert.equal(asked.ok, true, asked.message);

    await staff.page.goto(`${BASE}/admin/catalog/questions`, { waitUntil: 'networkidle' });
    await staff.page.waitForTimeout(900);
    const queue = await staff.page.locator('main').innerText();
    assert.match(queue, new RegExp(`Is it made of stainless steel ${mark}`), 'the question is in the queue');
    await staff.page.screenshot({ path: `${SHOTS}/cat-018-queue.png`, fullPage: true });
    const row = staff.page.locator('tr', { hasText: `Is it made of stainless steel ${mark}?` });
    await row.getByRole('button', { name: 'Approve' }).click();
    await staff.page.waitForTimeout(900);
    assert.match(await staff.page.locator('main').innerText(), /published under the product/);

    await shopper.page.goto(`${BASE}/product/${productId}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(800);
    await shopper.page.getByRole('button', { name: /^Questions/ }).click();
    await shopper.page.waitForTimeout(400);
    const body = await shopper.page.locator('main').innerText();
    assert.match(body, new RegExp(`Is it made of stainless steel ${mark}`), 'and every shopper now sees it');
    assert.match(body, /Not answered yet/);
    await shopper.context.close();
    await staff.context.close();
  });
});

/* ====================================================== CAT-019 in the browser ======= */

describe('PRD-CAT-019 the certificates, in the browser', { skip }, () => {
  test('AC-CAT-019-01-02', async () => {
    // "a certificate is attached, when it is saved, then type, number, issuer, valid-from, valid-to
    //  and the file are stored; valid-to before valid-from is refused"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser regulated product ${mark}`, fullDescription: 'Sold here.', price: 900, stockQuantity: 3,
    });
    assert.equal(created.ok, true, created.message);
    const productId = created.product.id;

    await page.goto(`${BASE}/admin/catalog/compliance`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByPlaceholder('Part of a name or a code').fill(`Browser regulated product ${mark}`);
    await page.waitForTimeout(700);
    await page.getByLabel('Product', { exact: true }).selectOption(String(productId));
    await page.waitForTimeout(800);

    await page.getByLabel('Type', { exact: true }).fill('Standards mark');
    await page.getByLabel('Number', { exact: true }).fill(`SM-${mark}`);
    await page.getByLabel('Issuer', { exact: true }).fill('Kenya Bureau of Standards');
    await page.getByLabel('Valid from', { exact: true }).fill('2026-01-01');
    await page.getByLabel('Valid to', { exact: true }).fill('2027-01-01');
    await page.getByLabel('File name', { exact: false }).fill('standards-mark.pdf');
    await page.getByRole('button', { name: 'Save certificate' }).click();
    await page.waitForTimeout(1000);
    const body = await page.locator('main').innerText();
    assert.match(body, /The certificate is on file/);
    assert.match(body, /Standards mark/);
    assert.match(body, new RegExp(`SM-${mark}`));
    assert.match(body, /Kenya Bureau of Standards/);
    assert.match(body, /2027-01-01/);
    assert.match(body, /Download #/, 'the file is kept as a download');
    await page.screenshot({ path: `${SHOTS}/cat-019-certificate.png`, fullPage: true });

    const refused = await call('POST', `/api/catalogue/products/${productId}/certificates`, {
      type: 'Standards mark',
      number: `SM-BAD-${mark}`,
      issuer: 'Kenya Bureau of Standards',
      validFromUtc: '2027-06-01',
      validToUtc: '2027-01-01',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.nothingSaved, true);
    await context.close();
  });

  test('AC-CAT-019-03-01', async () => {
    // "a listing is regulated, when compliance staff set status Pending, Validated, Flagged,
    //  Escalated or Barred, then the status follows SM-CAT-03"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser compliance product ${mark}`, fullDescription: 'Sold here.', price: 700, stockQuantity: 2,
    });
    assert.equal(created.ok, true, created.message);
    const productId = created.product.id;

    await page.goto(`${BASE}/admin/catalog/compliance`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByPlaceholder('Part of a name or a code').fill(`Browser compliance product ${mark}`);
    await page.waitForTimeout(700);
    await page.getByLabel('Product', { exact: true }).selectOption(String(productId));
    await page.waitForTimeout(800);

    // Flagged without a reason is refused
    await page.getByLabel('Set the status to', { exact: true }).selectOption('Flagged');
    await page.getByRole('button', { name: 'Save status' }).click();
    await page.waitForTimeout(800);
    assert.match(await page.locator('main').innerText(), /A reason is required/);

    await page.getByLabel('Reason', { exact: false }).fill('The registration number does not match the register.');
    await page.getByRole('button', { name: 'Save status' }).click();
    await page.waitForTimeout(900);
    const body = await page.locator('main').innerText();
    assert.match(body, /flagged/i);
    assert.match(body, /does not match the register/);
    await page.screenshot({ path: `${SHOTS}/cat-019-compliance.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== CAT-020 in the browser ======= */

describe('PRD-CAT-020 where it comes from, in the browser', { skip }, () => {
  test('AC-CAT-020-01-01', async () => {
    // "a producer record with description and picture exists and is mapped to a product, when a
    //  shopper opens the product, then the producer name links to the producer page"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const producers = await call('GET', '/api/catalogue/manufacturers');
    const producer = (producers.manufacturers ?? producers.items ?? [])[0];
    assert.ok(producer, 'the shop has a producer record to map');
    const product = await onSaleAsync(call, `Browser origin product ${mark}`, {
      manufacturerId: producer.id, origin: 'Kirinyaga, Kenya',
    });
    const productId = product.id;
    await call('POST', '/api/catalogue/provenance-documents', {
      productId, title: 'Certificate of origin', kind: 'proof of origin',
    });

    await page.goto(`${BASE}/product/${productId}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByRole('button', { name: /Where it comes from/ }).click();
    await page.waitForTimeout(500);
    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(producer.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(body, /Kirinyaga, Kenya/);
    assert.match(body, /Certificate of origin/);
    await page.screenshot({ path: `${SHOTS}/cat-020-origin.png`, fullPage: true });
    const link = page.getByRole('link', { name: producer.name });
    assert.equal(await link.first().getAttribute('href'), `/manufacturer/${producer.id}`);
    await context.close();
  });
});

/* ====================================================== CAT-029 in the browser ======= */

describe('PRD-CAT-029 the reviews, in the browser', { skip }, () => {
  test('AC-CAT-029-01-02', async () => {
    // "a customer with a completed order writes a review with title, text and rating, when it is
    //  submitted, then it is stored with the rating and text and shown after approval"
    const mark = stamp();
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const product = await onSaleAsync(asStaff, `Browser reviewed product ${mark}`);
    const productId = product.id;
    for (const [key, value] of Object.entries({
      'catalogsettings.productreviewsmustbeapproved': true,
      'catalogsettings.productreviewpossibleonlyafterpurchasing': false,
      'catalogsettings.onereviewperproductfromcustomer': false,
      'captchasettings.showonproductreviewpage': false,
    })) {
      // eslint-disable-next-line no-await-in-loop
      await asStaff('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    }

    const shopper = await contextAsync();
    await signInAsync(shopper.page, 'buyer@example.com');
    await shopper.page.goto(`${BASE}/product/${productId}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(800);
    await shopper.page.getByRole('button', { name: /^Reviews/ }).click();
    await shopper.page.waitForTimeout(400);
    await shopper.page.getByLabel('Rating', { exact: true }).selectOption('4');
    await shopper.page.getByPlaceholder('Review title').fill('Good value');
    await shopper.page.getByPlaceholder('What did you think of it?').fill('It does the job and the finish is neat.');
    await shopper.page.getByRole('button', { name: 'Submit review' }).click();
    await shopper.page.waitForTimeout(900);
    let body = await shopper.page.locator('main').innerText();
    assert.match(body, /once it has been read/, 'the review waits for approval');
    assert.equal(/It does the job and the finish is neat\./.test(body), false, 'and is not shown yet');
    await shopper.page.screenshot({ path: `${SHOTS}/cat-029-review-written.png`, fullPage: true });

    await staff.page.goto(`${BASE}/admin/catalog/product-reviews`, { waitUntil: 'networkidle' });
    await staff.page.waitForTimeout(900);
    await staff.page.getByPlaceholder('Part of a name or a code').fill(`Browser reviewed product ${mark}`);
    await staff.page.waitForTimeout(700);
    await staff.page.getByLabel('Product', { exact: true }).selectOption(String(productId));
    await staff.page.waitForTimeout(900);
    const queue = await staff.page.locator('main').innerText();
    assert.match(queue, /Good value/);
    assert.match(queue, /Waiting/);
    await staff.page.getByRole('button', { name: 'Approve' }).first().click();
    await staff.page.waitForTimeout(900);
    assert.match(await staff.page.locator('main').innerText(), /shown on the product page/);
    await staff.page.screenshot({ path: `${SHOTS}/cat-029-review-approved.png`, fullPage: true });

    await shopper.page.goto(`${BASE}/product/${productId}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(800);
    await shopper.page.getByRole('button', { name: /^Reviews/ }).click();
    await shopper.page.waitForTimeout(400);
    body = await shopper.page.locator('main').innerText();
    assert.match(body, /Good value/);
    assert.match(body, /It does the job and the finish is neat\./);
    assert.match(body, /Was this helpful\?/);
    await shopper.context.close();
    await staff.context.close();
  });
});

/* ====================================================== CAT-033 in the browser ======= */

describe('PRD-CAT-033 the promoted placements, in the browser', { skip }, () => {
  test('AC-CAT-033-02-02', async () => {
    // "a placement type has a maximum number of slots, when approving a request would exceed it for
    //  any day of the period, then approval is refused with message Cat.PlacementFull"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const first = (await onSaleAsync(call, `Browser promoted one ${mark}`, { vendorId: 201 })).id;
    const second = (await onSaleAsync(call, `Browser promoted two ${mark}`, { vendorId: 201 })).id;

    await page.goto(`${BASE}/admin/promotions/placements`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByLabel('Name', { exact: true }).fill(`Home page ${mark}`);
    await page.getByLabel('Fee per period').fill('5000');
    await page.getByLabel('Days in a period').fill('7');
    await page.getByLabel('Places at a time', { exact: false }).fill('1');
    await page.getByRole('button', { name: 'Save placement type' }).click();
    await page.waitForTimeout(1800);
    let body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Home page ${mark}`));
    await page.screenshot({ path: `${SHOTS}/cat-033-types.png`, fullPage: true });

    const types = await call('GET', '/api/catalogue/placements');
    const type = types.placementTypes.find((t) => t.name === `Home page ${mark}`);
    assert.ok(type, 'the placement type was saved');
    const from = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    for (const productId of [first, second]) {
      // eslint-disable-next-line no-await-in-loop
      const asked = await call('POST', '/api/catalogue/placements', {
        productId, placementTypeId: type.id, fromUtc: from, toUtc: to,
      });
      assert.equal(asked.ok, true, asked.message);
    }

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    // the two listings of this run, by their own rows
    await page.locator('tr', { hasText: `#${first}` }).getByRole('button', { name: 'Approve' }).click();
    await page.waitForTimeout(1000);
    assert.match(await page.locator('main').innerText(), /Approved\. The fee of 5000/);
    await page.locator('tr', { hasText: `#${second}` }).getByRole('button', { name: 'Approve' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /No placement slot is free for these dates/);
    await page.screenshot({ path: `${SHOTS}/cat-033-full.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== CAT-035 in the browser ======= */

describe('PRD-CAT-035 the product feeds, in the browser', { skip }, () => {
  test('AC-CAT-035-01-03', async () => {
    // "a run fails, when the adapter reports an error, then the run is marked Failed with the error
    //  and staff are notified" - with no adapter installed the run completes, so the browser test
    //  covers the screen and the run record, and the unit test covers the failure path
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/feeds`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByLabel('Name', { exact: true }).fill(`Comparison site ${mark}`);
    await page.getByLabel('Format', { exact: true }).selectOption('csv');
    await page.getByLabel('Adapter', { exact: false }).fill('comparison-site');
    await page.getByLabel('Schedule', { exact: false }).fill('0 2 * * *');
    await page.getByRole('button', { name: 'Save feed target' }).click();
    await page.waitForTimeout(1800);
    let body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Comparison site ${mark}`));
    assert.match(body, /never travel with one/, 'the screen says the sign-in details stay out of a pack');

    await page.locator('tr', { hasText: `Comparison site ${mark}` }).getByRole('button', { name: 'Run now' }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, /went into the file/);
    assert.match(body, /no feed adapter is installed/, 'and says the file was not sent anywhere');
    assert.match(body, /Completed/);
    await page.screenshot({ path: `${SHOTS}/cat-035-feeds.png`, fullPage: true });
    await context.close();
  });
});
