// Browser tests for the catalogue of batch F, named by AC ID.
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

/* ====================================================== CAT-010 in the browser ======= */

describe('PRD-CAT-010 the import report, in the browser', { skip }, () => {
  test('AC-CAT-010-01-02', async () => {
    // "the report has at least one error, when the user tries to commit, then nothing is imported
    //  and message Cat.ImportHasErrors is shown with a link to download the report"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/catalog/import-export`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    let body = await page.locator('main').innerText();
    assert.match(body, /Import and export/);
    assert.match(body, /Nothing is imported until the whole file is clean/);

    await page.getByLabel('File name').fill(`browser-${mark}.xlsx`);
    await page.getByLabel('Rows', { exact: false }).first().fill(
      `Name,SKU,Price\n,BAD-${mark},not a number\nBrowser good row ${mark},GOOD-${mark},25`,
    );
    await page.getByRole('button', { name: 'Upload' }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, /Check it before importing anything/);

    await page.getByRole('button', { name: 'Check the file' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /problems in 2 rows/, 'the report says how many rows are wrong');
    assert.match(body, /What is wrong/);
    assert.match(body, /a product carries a name/);
    assert.match(body, /the price is a number/);
    assert.equal(await page.getByRole('button', { name: 'Import it' }).count(), 0,
      'and the import button is not offered while the file has errors');
    await page.screenshot({ path: `${SHOTS}/cat-010-report.png`, fullPage: true });

    const call = await callerAsync(page);
    const jobs = await call('GET', '/api/catalogue/imports');
    const job = (jobs.jobs ?? []).find((j) => j.fileName === `browser-${mark}.xlsx`);
    assert.ok(job, 'the file is in the list');
    const refused = await call('POST', `/api/catalogue/imports/${job.id}/commit`, {});
    assert.equal(refused.ok, false, 'committing it is refused');
    assert.equal(refused.messageKey, 'Cat.ImportHasErrors');
    assert.equal(refused.imported, 0);
    await context.close();
  });

  test('AC-CAT-010-01-03', async () => {
    // "the report has no errors, when the user commits, then the import runs and the result
    //  (created, updated, unchanged counts) is stored with the job and audited"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/catalog/import-export`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    await page.getByLabel('File name').fill(`clean-${mark}.xlsx`);
    await page.getByLabel('Rows', { exact: false }).first().fill(
      `Name,SKU,Price,StockQuantity\nBrowser imported ${mark},IMP-${mark},30,8`,
    );
    await page.getByRole('button', { name: 'Upload' }).click();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Check the file' }).click();
    await page.waitForTimeout(1300);
    let body = await page.locator('main').innerText();
    assert.match(body, /nothing wrong/i);

    await page.getByRole('button', { name: 'Import it' }).click();
    await page.waitForTimeout(1400);
    body = await page.locator('main').innerText();
    assert.match(body, /1 new/, 'the counts are reported');
    assert.match(body, /Committed/, 'and the file is marked as imported');
    await page.screenshot({ path: `${SHOTS}/cat-010-committed.png`, fullPage: true });

    const call = await callerAsync(page);
    const products = await call('GET', '/api/catalogue/products/all?q=Browser imported');
    assert.ok((products.products ?? []).some((p) => p.sku === `IMP-${mark}`), 'the product is there');
    await context.close();
  });
});

/* ====================================================== CAT-007 in the browser ======= */

describe('PRD-CAT-007 the bundles, in the browser', { skip }, () => {
  test('AC-CAT-007-01-01', async () => {
    // "a seller creates a bundle with components and quantities, when it is saved, then a bundle
    //  product is created whose price is the bundle price, and each component is stored as a
    //  required product attribute with one preselected value"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const tea = await call('POST', '/api/catalogue/products', {
      name: `Browser bundle tea ${mark}`, price: 200, fullDescription: 'Tea.', stockQuantity: 20, sku: `BT-${mark}`,
    });
    const pot = await call('POST', '/api/catalogue/products', {
      name: `Browser bundle pot ${mark}`, price: 300, fullDescription: 'Pot.', stockQuantity: 10, sku: `BP-${mark}`,
    });
    assert.equal(tea.ok, true, tea.message);
    assert.equal(pot.ok, true, pot.message);

    await page.goto(`${BASE}/admin/catalog/bundles`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    const body = await page.locator('main').innerText();
    assert.match(body, /Bundles and templates/);
    assert.match(body, /takes its items out of stock together/);

    await page.getByLabel('Name', { exact: false }).first().fill(`Browser bundle ${mark}`);
    await page.getByLabel('Bundle price').fill('450');
    await page.getByLabel('What is in it').fill(`BT-${mark} | 2\nBP-${mark} | 1`);
    await page.getByRole('button', { name: 'Create the bundle' }).click();
    await page.waitForTimeout(1500);
    const afterUrl = page.url();
    assert.match(afterUrl, /\/admin\/catalog\/products\/\d+$/, 'the bundle opens for the next step');
    const editor = await page.locator('main').innerText();
    assert.match(editor, new RegExp(`Browser bundle ${mark}`));
    assert.match(editor, /Draft/);
    await page.screenshot({ path: `${SHOTS}/cat-007-bundle.png`, fullPage: true });

    const bundleId = Number(afterUrl.split('/').pop());
    const view = await call('GET', `/api/catalogue/bundles/${bundleId}`);
    assert.equal(view.price, 450, 'the bundle price is the bundle product s price');
    assert.equal(view.components.length, 2);
    assert.equal(view.attributePickersShown, false);
    await context.close();
  });
});

/* ====================================================== CAT-038 in the browser ======= */

describe('PRD-CAT-038 the guided wizard, in the browser', { skip }, () => {
  test('AC-CAT-038-01-02', async () => {
    // "a step has a missing required field, when the seller presses next, then the step is not left
    //  and message Cat.MandatoryFieldMissing names the field"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'seller@example.com');
    await page.goto(`${BASE}/admin/catalog/new-listing`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1100);
    let body = await page.locator('main').innerText();
    assert.match(body, /New listing/);
    assert.match(body, /only for what this kind of product needs/);
    assert.match(body, /What it is/, 'the steps are listed');

    const category = page.getByLabel('Category', { exact: false }).first();
    const options = await category.locator('option').allInnerTexts();
    const chosen = options.find((o) => o !== 'choose one');
    await category.selectOption({ label: chosen });
    await page.getByRole('button', { name: 'Save and continue' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /Name and description/, 'the next step is open');

    // pressing on with the name empty does not leave the step
    await page.getByRole('button', { name: 'Save and continue' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /Complete these fields/, 'and says what is missing');
    assert.match(body, /name/);
    await page.screenshot({ path: `${SHOTS}/cat-038-wizard.png`, fullPage: true });

    await page.getByLabel('Product name').fill(`Wizard listing ${mark}`);
    await page.getByLabel('Full description').fill('Enough to go on.');
    await page.getByRole('button', { name: 'Save and continue' }).click();
    await page.waitForTimeout(1300);
    body = await page.locator('main').innerText();
    assert.match(body, /saved as a draft/, 'and the listing is kept as a draft');
    await context.close();
  });
});
