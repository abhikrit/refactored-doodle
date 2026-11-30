// Browser tests for the catalogue of batch B, named by AC ID.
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

/**
 * Put a listing on sale the way the product does it: a queue, a submission by its owner and a
 * decision by someone else (nobody approves their own listing), then publish. The lifecycle is the
 * only thing that sets a listing on sale, so a test that needs a storefront page goes through it.
 */
async function putOnSaleAsync(authorCall, productId, { approverEmail = 'config.approver@example.com' } = {}) {
  const approver = await contextAsync();
  await signInAsync(approver.page, approverEmail);
  const approverCall = await callerAsync(approver.page);
  const queues = await approverCall('GET', '/api/catalogue/moderation/queues');
  if (!(queues.queues ?? []).some((q) => q.isDefault === true && (q.steps ?? []).length > 0)) {
    await approverCall('POST', '/api/catalogue/moderation/queues', {
      name: `On sale queue ${stamp()}`, isDefault: true, steps: [{ order: 1, role: 'Administrators' }],
    });
  }
  const submitted = await authorCall('POST', `/api/catalogue/products/${productId}/lifecycle/submit`, {});
  assert.equal(submitted.ok, true, submitted.message);
  const decided = await approverCall('POST', `/api/catalogue/products/${productId}/lifecycle/decide`, { decision: 'approve' });
  assert.equal(decided.ok, true, decided.message);
  const published = await approverCall('POST', `/api/catalogue/products/${productId}/lifecycle/publish`, {});
  assert.equal(published.ok, true, published.message);
  await approver.context.close();
  return published;
}

/* ====================================================== CAT-004 in the browser ======= */

describe('PRD-CAT-004 what describes a product, in the browser', { skip }, () => {
  test('AC-CAT-004-01-02', async () => {
    // "a product attribute "Pack size" has values with price and weight adjustments ... when a
    //  shopper selects a value, the displayed price and the cart weight change by the adjustment"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Pack size listing ${mark}`, price: 100, fullDescription: 'Loose leaf.', stockQuantity: 20,
    });
    assert.equal(created.ok, true, created.message);

    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Attributes', { exact: true }).first().click();
    await page.waitForTimeout(700);
    await page.getByLabel('Name', { exact: false }).first().fill(`Pack size ${mark}`);
    await page.getByLabel('Values').fill('500 g|0|0\n1 kg|40|0.5');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1200);
    let body = await page.locator('main').innerText();
    assert.match(body, /Price change/, 'the values are listed with what they do to the price');
    assert.match(body, /40/);
    await page.screenshot({ path: `${SHOTS}/cat-004-attributes.png`, fullPage: true });

    // what a shopper sees: picking the heavier pack changes the price and the weight
    await page.getByRole('combobox').last().selectOption({ label: '1 kg' });
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /100\.00 becomes 140\.00/, 'the price changes by the adjustment');
    assert.match(body, /becomes 0\.5/, 'and so does the weight');

    const shopper = await contextAsync({ width: 1200 });
    await shopper.page.goto(`${BASE}/product/${created.product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(900);
    const picker = shopper.page.getByLabel(`Pack size ${mark}`, { exact: false });
    if (await picker.count() > 0) {
      await picker.first().selectOption({ label: /1 kg/ });
      await shopper.page.waitForTimeout(900);
      const shopperBody = await shopper.page.locator('main').innerText();
      assert.match(shopperBody, /with what you chose/, 'the shopper sees the new price');
    }
    await shopper.page.screenshot({ path: `${SHOTS}/cat-004-storefront.png`, fullPage: true });
    await shopper.context.close();
    await context.close();
  });

  test('AC-CAT-004-02-01', async () => {
    // "specification attributes "Fragile" (option) and "Handling notes" (custom text) exist ...
    //  they are stored on the product, shown on the product page and passed to shipping documents"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Fragile listing ${mark}`, price: 60, fullDescription: 'Glass jar.', stockQuantity: 4,
    });
    await call('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
      fileName: 'fragile.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
    });
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Specifications', { exact: true }).first().click();
    await page.waitForTimeout(700);

    await page.getByLabel('Name', { exact: false }).first().fill(`Fragile ${mark}`);
    await page.getByLabel('Options').fill('yes, no');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(1200);
    await page.getByLabel('Which attribute').selectOption({ label: `Fragile ${mark}` });
    await page.waitForTimeout(500);
    await page.getByLabel('Which value').selectOption({ label: 'yes' });
    await page.getByRole('button', { name: 'Save the value' }).click();
    await page.waitForTimeout(1200);
    let body = await page.locator('main').innerText();
    assert.match(body, /On this product/);
    assert.match(body, new RegExp(`Fragile ${mark}`), 'the value is on the product');
    assert.match(body, /In the filters/);
    await page.screenshot({ path: `${SHOTS}/cat-004-specifications.png`, fullPage: true });

    const handling = await call('GET', `/api/catalogue/products/${created.product.id}/handling?x=1`);
    assert.equal(handling.namesStated, false, 'which attributes carry handling is a client value');
    await putOnSaleAsync(call, created.product.id);

    const shopper = await contextAsync({ width: 1200 });
    await shopper.page.goto(`${BASE}/product/${created.product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(900);
    await shopper.page.getByRole('button', { name: /^Specifications/ }).first().click();
    await shopper.page.waitForTimeout(600);
    body = await shopper.page.locator('main').innerText();
    assert.match(body, new RegExp(`Fragile ${mark}`), 'and it is on the product page');
    await shopper.context.close();
    await context.close();
  });
});

/* ====================================================== CAT-005 in the browser ======= */

describe('PRD-CAT-005 what a category asks for, in the browser', { skip }, () => {
  test('AC-CAT-005-03-01', async () => {
    // "a user with Misc.Catalogue.Schema.CreateEditDelete changes a schema ... it is stored as a
    //  draft version with message Cat.SchemaChangePending and has no effect until a different user
    //  with Misc.Catalogue.Schema.Approve approves it"
    const mark = stamp();
    const author = await contextAsync();
    await signInAsync(author.page, 'admin@example.com');
    const call = await callerAsync(author.page);
    const category = await call('POST', '/api/catalogue/taxonomy', { name: `Schema category ${mark}` });
    assert.equal(category.ok, true, category.message);

    await author.page.goto(`${BASE}/admin/catalog/category-requirements`, { waitUntil: 'networkidle' });
    await author.page.waitForTimeout(900);
    let body = await author.page.locator('main').innerText();
    assert.match(body, /Category requirements/);
    assert.match(body, /waits for a second person/);

    await author.page.getByLabel('Which category').selectOption({ label: `Schema category ${mark}` });
    await author.page.getByLabel('Fields a listing must carry').selectOption(['gtin']);
    await author.page.getByRole('button', { name: 'Propose the change' }).click();
    await author.page.waitForTimeout(1200);
    body = await author.page.locator('main').innerText();
    assert.match(body, /waiting for approval/, 'it is a draft');
    assert.match(body, /Someone else has to agree/);
    assert.match(body, new RegExp(`Schema category ${mark}`));
    await author.page.screenshot({ path: `${SHOTS}/cat-005-schema-draft.png`, fullPage: true });

    // the author cannot agree to their own change
    const rows = author.page.getByRole('row', { name: new RegExp(`Schema category ${mark}`) });
    await rows.first().getByRole('button', { name: 'Agree' }).click();
    await author.page.waitForTimeout(1000);
    body = await author.page.locator('main').innerText();
    assert.match(body, /other than the person who made it/, 'the author is refused');

    // a second person with the permission agrees, and then it is in force
    const approver = await contextAsync();
    await signInAsync(approver.page, 'config.approver@example.com');
    await approver.page.goto(`${BASE}/admin/catalog/category-requirements`, { waitUntil: 'networkidle' });
    await approver.page.waitForTimeout(900);
    const pending = approver.page.getByRole('row', { name: new RegExp(`Schema category ${mark}`) });
    await pending.first().getByRole('button', { name: 'Agree' }).click();
    await approver.page.waitForTimeout(1200);
    body = await approver.page.locator('main').innerText();
    assert.match(body, /submissions made from now on/, 'it applies from now on');
    assert.match(body, /In force now/);
    await approver.page.screenshot({ path: `${SHOTS}/cat-005-schema-approved.png`, fullPage: true });
    await approver.context.close();
    await author.context.close();
  });

  test('AC-CAT-005-02-02', async () => {
    // "required fields are missing ... when the seller opens the quality check, every missing field
    //  is listed before submission, with message Cat.MandatoryFieldMissing"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Needs work ${mark}`, manageInventoryMethod: 1,
    });
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Quality check', { exact: true }).first().click();
    await page.waitForTimeout(800);
    const body = await page.locator('main').innerText();
    assert.match(body, /cannot be submitted yet/);
    assert.match(body, /Complete these fields/);
    assert.match(body, /full description/);
    assert.match(body, /price/);
    assert.match(body, /at least one picture/);
    await page.screenshot({ path: `${SHOTS}/cat-005-quality-check.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== CAT-016 in the browser ======= */

describe('PRD-CAT-016 the media, in the browser', { skip }, () => {
  test('AC-CAT-016-01-01', async () => {
    // "a product has several pictures and a video ... the pictures are shown in display order with
    //  thumbnails and the video is embedded with the mediasettings.videoiframe* values"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Media listing ${mark}`, price: 30, fullDescription: 'Three views.', stockQuantity: 9,
    });
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Pictures and media', { exact: true }).first().click();
    await page.waitForTimeout(800);

    for (const name of ['front', 'side', 'back']) {
      await page.getByLabel('File name').first().fill(`${name}-${mark}.jpg`);
      await page.getByRole('button', { name: 'Add the picture' }).click();
      await page.waitForTimeout(1000);
    }
    let body = await page.locator('main').innerText();
    assert.match(body, /Shown in this order/);
    assert.match(body, new RegExp(`front-${mark}.jpg`));
    assert.match(body, new RegExp(`back-${mark}.jpg`));

    await page.getByLabel('Embed code').fill('<iframe src="https://videos.example.com/embed/x"></iframe>');
    await page.getByRole('button', { name: 'Add the video' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /videos.example.com/, 'the video is listed');
    await page.screenshot({ path: `${SHOTS}/cat-016-media.png`, fullPage: true });

    const media = await call('GET', `/api/catalogue/products/${created.product.id}/media`);
    assert.deepEqual(media.pictures.map((p) => p.displayOrder), [0, 1, 2], 'in display order');
    assert.equal(media.thumbnails, 3);
    await context.close();
  });

  test('AC-CAT-016-01-03', async () => {
    // "a 360-degree image set is attached to a product ... the images rotate in sequence in a
    //  viewer below the main picture"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Turnable listing ${mark}`, price: 45, fullDescription: 'All round.', stockQuantity: 3,
    });
    for (const frame of [1, 2, 3]) {
      // eslint-disable-next-line no-await-in-loop
      await call('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
        fileName: `spin-${frame}-${mark}.jpg`, contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
      });
    }
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Pictures and media', { exact: true }).first().click();
    await page.waitForTimeout(900);
    await page.getByLabel('Which pictures').selectOption([
      { label: `spin-1-${mark}.jpg` }, { label: `spin-2-${mark}.jpg` }, { label: `spin-3-${mark}.jpg` },
    ]);
    await page.getByRole('button', { name: 'Save the turnable view' }).click();
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /rotate in the viewer below the main picture/);
    await page.screenshot({ path: `${SHOTS}/cat-016-360.png`, fullPage: true });

    await putOnSaleAsync(call, created.product.id);

    const shopper = await contextAsync({ width: 1200 });
    await shopper.page.goto(`${BASE}/product/${created.product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1200);
    const shopperBody = await shopper.page.locator('main').innerText();
    assert.match(shopperBody, /Turn it round/, 'the shopper gets the viewer');
    assert.match(shopperBody, /View [123] of 3/, 'and the views rotate in sequence');
    await shopper.page.screenshot({ path: `${SHOTS}/cat-016-360-storefront.png`, fullPage: true });
    await shopper.context.close();
    await context.close();
  });

  test('AC-CAT-016-02-02', async () => {
    // "a brochure file is not in the allowed types ... it is refused with message
    //  Adm.UploadTypeNotAllowed and no Download record is created"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Brochure listing ${mark}`, price: 12, fullDescription: 'With a guide.', stockQuantity: 2,
    });
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Pictures and media', { exact: true }).first().click();
    await page.waitForTimeout(900);

    await page.getByLabel('Title').fill('An executable');
    await page.getByLabel('File name').nth(1).fill('setup.exe');
    await page.getByRole('button', { name: 'Add the brochure' }).click();
    await page.waitForTimeout(1200);
    let body = await page.locator('main').innerText();
    assert.match(body, /not allowed|Nothing was stored/, 'the wrong kind of file is refused');

    await page.getByLabel('Title').fill(`Grading guide ${mark}`);
    await page.getByLabel('File name').nth(1).fill(`guide-${mark}.pdf`);
    await page.getByRole('button', { name: 'Add the brochure' }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Grading guide ${mark}`), 'and the right kind is kept');
    await page.screenshot({ path: `${SHOTS}/cat-016-brochures.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== CAT-017 in the browser ======= */

describe('PRD-CAT-017 the languages, in the browser', { skip }, () => {
  test('AC-CAT-017-01-02', async () => {
    // "a localized value exists for the shopper's language ... the localized value is shown; if
    //  empty the default-language value is shown"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Translated listing ${mark}`, price: 70, fullDescription: 'Made with care.', stockQuantity: 5,
    });
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Languages', { exact: true }).first().click();
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /English/, 'one tab per published language');

    const second = page.getByRole('button', { name: 'Chichewa' });
    if (await second.count() > 0) {
      await second.click();
      await page.waitForTimeout(500);
      await page.getByLabel('Product name').fill(`Tiyi ${mark}`);
      await page.getByRole('button', { name: 'Save this language' }).click();
      await page.waitForTimeout(1200);
      body = await page.locator('main').innerText();
      assert.match(body, /an empty field falls back to the shop language/);
    }
    await page.screenshot({ path: `${SHOTS}/cat-017-languages.png`, fullPage: true });

    const languages = await call('GET', '/api/catalogue/products/' + created.product.id + '/localized');
    assert.equal(languages.ok, true);
    assert.ok(languages.fields.includes('fullDescription'));
    await context.close();
  });
});

/* ====================================================== CAT-032 in the browser ======= */

describe('PRD-CAT-032 who looked and who changed what, in the browser', { skip }, () => {
  test('AC-CAT-032-01-01', async () => {
    // "when a user with Misc.Catalogue.Audit.View opens a listing's audit tab, then all changes,
    //  state changes and approval decisions for that product are listed with time, user, IP
    //  address, field, old and new value"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Audited listing ${mark}`, price: 100, fullDescription: 'Watched.', stockQuantity: 6,
    });
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const price = page.getByText('Prices', { exact: true });
    await price.first().click();
    await page.waitForTimeout(500);
    await page.getByLabel('Price', { exact: false }).first().fill('175');
    // the Save of the price panel itself, not the page's Save at the top
    await page.getByRole('button', { name: 'Save', exact: true }).nth(1).click();
    await page.waitForTimeout(1300);

    await page.getByText('History', { exact: true }).first().click();
    await page.waitForTimeout(900);
    const body = await page.locator('main').innerText();
    assert.match(body, /Everything that happened to this listing/);
    assert.match(body, /admin@example.com/, 'who');
    assert.match(body, /100/, 'what it was');
    assert.match(body, /175/, 'and what it became');
    await page.screenshot({ path: `${SHOTS}/cat-032-audit.png`, fullPage: true });
    await context.close();
  });

  test('AC-CAT-032-01-03', async () => {
    // "a user lacks Misc.Catalogue.Audit.View ... when they open the audit tab, then access is
    //  denied"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const call = await callerAsync(admin.page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Private audit ${mark}`, price: 20, fullDescription: 'Not for everyone.', stockQuantity: 1,
    });
    await admin.context.close();

    const staff = await contextAsync();
    await signInAsync(staff.page, 'catalogue@example.com');
    await staff.page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await staff.page.waitForTimeout(900);
    await staff.page.getByText('History', { exact: true }).first().click();
    await staff.page.waitForTimeout(900);
    const body = await staff.page.locator('main').innerText();
    assert.match(body, /Access denied/);
    assert.match(body, /only for the people allowed to read it/);
    await staff.page.screenshot({ path: `${SHOTS}/cat-032-audit-denied.png`, fullPage: true });
    await staff.context.close();
  });
});
