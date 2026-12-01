// Browser tests for PRD-INV, named by AC ID: stock by warehouse and the history (PRD-INV-001,
// PRD-INV-002), the warehouse code and coordinates (PRD-INV-002), the adjustment and its
// approval queue (PRD-INV-005), the unpaid-order list (PRD-INV-004), goods in (PRD-INV-006),
// moves and counts (PRD-INV-007, PRD-INV-008), the batch statuses (PRD-INV-009) and the
// inventory reports (PRD-INV-013).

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
    ({ chromium } = require('/opt/pw-browsers/../node-tools/node_modules/playwright/index.js'));
  } catch {
    try {
      ({ chromium } = require('/opt/node-tools/node_modules/playwright/index.js'));
    } catch { chromium = null; }
  }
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

async function contextAsync({ width = 1440, height = 1600 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  return { context, page };
}

/** Signs in and makes sure the session really belongs to that user before the test goes on. */
async function signInAsync(page, email, password = 'demo') {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    // eslint-disable-next-line no-await-in-loop
    if ((await page.locator('#login-email').count()) === 0) return;
    // eslint-disable-next-line no-await-in-loop
    await page.fill('#login-email', email);
    // eslint-disable-next-line no-await-in-loop
    await page.fill('#login-password', password);
    // eslint-disable-next-line no-await-in-loop
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(900);
    // eslint-disable-next-line no-await-in-loop
    const who = await page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const res = await fetch('/api/identity/me', { headers: { 'x-session': session } });
      const text = await res.text();
      try { return text ? JSON.parse(text)?.email ?? null : null; } catch { return null; }
    });
    if (who === email) return;
  }
  throw new Error(`the browser session did not become ${email}`);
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

describe('PRD-INV in the browser', { skip }, () => {
  test('AC-INV-002-02-03', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/warehouses`, { waitUntil: 'networkidle' });
      await page.getByLabel('Name').fill(`A browser warehouse ${m}`);
      await page.getByLabel('Code').fill(`UIW-${m}`);
      await page.getByLabel('Latitude').fill('-13.9626');
      await page.getByLabel('Longitude').fill('33.7741');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(800);
      const row = page.locator(`tr:has-text("UIW-${m}")`).first();
      assert.equal(await row.count(), 1, 'the warehouse is listed with its code');
      assert.match(await row.textContent(), /-13\.9626/, 'and its position');
      await page.screenshot({ path: `${SHOTS}/inv-002-warehouses.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-002-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/warehouses`, { waitUntil: 'networkidle' });
      await page.getByLabel('Name').fill(`A first warehouse ${m}`);
      await page.getByLabel('Code').fill(`DUPUI-${m}`);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(700);
      await page.getByLabel('Name').fill(`A second warehouse ${m}`);
      await page.getByLabel('Code').fill(`DUPUI-${m}`);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(700);
      assert.ok((await page.locator('text=The warehouse code is empty or already used.').count()) >= 1,
        'the second save is refused with the message');
      await page.screenshot({ path: `${SHOTS}/inv-002-duplicate-code.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-005-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'stock@example.com');
      await page.goto(`${BASE}/admin/catalog/stock-adjustments`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      const items = page.getByLabel('Item').first();
      await items.selectOption({ index: 1 });
      await page.getByLabel('Change').fill('-1');
      await page.getByLabel('Why').first().selectOption({ label: 'Damage' });
      await page.getByRole('button', { name: 'Post', exact: true }).click();
      await page.waitForTimeout(1200);
      const body = await page.locator('body').textContent();
      assert.match(body, /The stock is corrected\.|waiting for someone else/,
        'the adjustment is posted');
      const rows = await page.locator('tr:has-text("Damage")').count();
      assert.ok(rows >= 1, 'and appears in the list with its reason');
      await page.screenshot({ path: `${SHOTS}/inv-005-adjustments.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-005-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'stock@example.com');
      const call = await callerAsync(page);
      const products = await call('GET', '/api/catalogue/products?pageSize=5');
      const product = (products.products ?? products)[0];
      const out = await call('POST', '/api/inventory/adjustments', {
        productId: product.id,
        quantityChange: 500,
        reasonCode: 'Found',
        note: `a large correction ${m}`,
      });
      assert.equal(out.status, 'Requested', JSON.stringify(out).slice(0, 200));
      await page.goto(`${BASE}/admin/catalog/stock-adjustments`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const row = page.locator(`tr:has-text("${out.reference}")`).first();
      assert.equal(await row.count(), 1, 'the adjustment is in the approval queue');
      assert.match(await row.textContent(), /Requested/, 'waiting for a second person');
      assert.ok((await page.locator('text=Waiting for approval').count()) >= 1);
      await page.screenshot({ path: `${SHOTS}/inv-005-approval-queue.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-001-04-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'stock@example.com');
      const call = await callerAsync(page);
      const products = await call('GET', '/api/catalogue/products?pageSize=5');
      const product = (products.products ?? products)[0];
      await call('POST', '/api/inventory/adjustments', {
        productId: product.id, quantityChange: 1, reasonCode: 'Found', note: `a browser find ${m}`,
      });
      await page.goto(`${BASE}/admin/catalog/stock`, { waitUntil: 'networkidle' });
      await page.getByLabel('Item').selectOption(String(product.id));
      await page.waitForTimeout(800);
      await page.getByRole('button', { name: 'History', exact: true }).click();
      await page.waitForTimeout(400);
      const body = await page.locator('body').textContent();
      assert.match(body, /Adjustment ADJ-/, 'the history shows the document reference');
      assert.match(body, /Found/, 'and the reason code');
      await page.screenshot({ path: `${SHOTS}/inv-001-stock-history.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-002-01-04', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'stock@example.com');
      const call = await callerAsync(page);
      const products = await call('GET', '/api/catalogue/products?pageSize=5');
      const product = (products.products ?? products)[0];
      await page.goto(`${BASE}/admin/catalog/stock`, { waitUntil: 'networkidle' });
      await page.getByLabel('Item').selectOption(String(product.id));
      await page.waitForTimeout(800);
      for (const header of ['On hand', 'Set aside', 'Free', 'On its way']) {
        // eslint-disable-next-line no-await-in-loop
        assert.ok((await page.locator(`th:has-text("${header}")`).count()) >= 1,
          `${header} is a column of the stock-by-warehouse view`);
      }
      assert.ok((await page.locator('text=Sellable in total').count()) >= 1, 'with the total');
      await page.screenshot({ path: `${SHOTS}/inv-002-stock-by-warehouse.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-004-04-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'finance@example.com');
      await page.goto(`${BASE}/admin/sales/unpaid-orders`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      assert.ok((await page.getByRole('heading', { name: 'Orders waiting for payment' }).count()) >= 1);
      for (const header of ['Order', 'Paid how', 'Amount', 'Waiting (hours)', 'Reminders sent']) {
        // eslint-disable-next-line no-await-in-loop
        assert.ok((await page.locator(`th:has-text("${header}")`).count()) >= 1,
          `${header} is on the unpaid-order list`);
      }
      assert.ok((await page.locator('text=Everything we are watching').count()) >= 1,
        'and the watches are shown with their window and action');
      await page.screenshot({ path: `${SHOTS}/inv-004-unpaid-orders.png` });
      assert.ok(m.length > 0);
    } finally { await context.close(); }
  });

  test('AC-INV-006-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'warehouse@example.com');
      await page.goto(`${BASE}/admin/catalog/goods-in`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const order = page.locator('section', { has: page.getByText('Order from a supplier') }).last();
      await order.getByLabel('Warehouse').selectOption({ index: 1 });
      await order.getByLabel('Supplier').fill(`A browser supplier ${m}`);
      await order.getByLabel('Item').selectOption({ index: 1 });
      await order.getByLabel('How many').fill('10');
      await order.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("A browser supplier ${m}")`).first();
      assert.equal(await row.count(), 1, 'the supplier order is open');
      assert.match(await row.textContent(), /Open/);
      await page.screenshot({ path: `${SHOTS}/inv-006-goods-in.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-008-01-02', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'stock@example.com');
      await page.goto(`${BASE}/admin/catalog/moves-and-counts`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Name').fill(`A browser plan ${m}`);
      await page.getByLabel('Item').first().selectOption({ index: 1 });
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(700);
      await page.getByRole('button', { name: 'Open the counts due' }).click();
      await page.waitForTimeout(900);
      await page.locator('tr:has-text("CNT-")').first().getByRole('button', { name: 'Open the sheet' }).click();
      await page.waitForTimeout(600);
      const body = await page.locator('body').textContent();
      assert.match(body, /not shown|hidden on this sheet/,
        'with blind counting on, the figure we hold is not shown');
      await page.screenshot({ path: `${SHOTS}/inv-008-count-sheet.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-009-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      // the catalogue setting is an administrator's, the batch is created by warehouse staff at
      // receipt, and the quality officer records the result on the page (INV section 4)
      await signInAsync(page, 'admin@example.com');
      const asAdmin = await callerAsync(page);
      const products = await asAdmin('GET', '/api/catalogue/products?pageSize=5');
      const product = (products.products ?? products)[0];
      await asAdmin('POST', '/api/inventory/lots/tracking', {
        productId: product.id, lotTracked: true,
      });
      const warehouses = await asAdmin('GET', '/api/inventory/warehouses');
      await signInAsync(page, 'warehouse@example.com');
      const asWarehouse = await callerAsync(page);
      const lot = await asWarehouse('POST', '/api/inventory/lots', {
        productId: product.id,
        warehouseId: warehouses.warehouses[0].id,
        lotNumber: `UILOT-${m}`,
        manufactureDateUtc: new Date().toISOString(),
        expiryDateUtc: new Date(Date.now() + 90 * 86400000).toISOString(),
        quantity: 5,
        inspectionRequired: false,
      });
      assert.equal(lot.ok, true, JSON.stringify(lot).slice(0, 200));
      await signInAsync(page, 'quality@example.com');
      await page.goto(`${BASE}/admin/catalog/batches`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(800);
      const row = page.locator(`tr:has-text("UILOT-${m}")`).first();
      assert.equal(await row.count(), 1, 'the batch is listed');
      await row.getByRole('button', { name: 'Failed' }).click();
      await page.waitForTimeout(900);
      const after = page.locator(`tr:has-text("UILOT-${m}")`).first();
      assert.match(await after.textContent(), /Blocked/, 'a failed result blocks it');
      assert.match(await after.textContent(), /cannot be sold/, 'and it may not be sold');
      await page.screenshot({ path: `${SHOTS}/inv-009-batches.png` });
    } finally { await context.close(); }
  });

  test('AC-INV-013-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'stock@example.com');
      await page.goto(`${BASE}/admin/reports/inventory`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      for (const header of ['Sold', 'A day', 'Sellable now', 'Days of cover']) {
        // eslint-disable-next-line no-await-in-loop
        assert.ok((await page.locator(`th:has-text("${header}")`).count()) >= 1,
          `${header} is a column of the sell-rate report`);
      }
      await page.getByRole('button', { name: 'ABC', exact: true }).click();
      await page.waitForTimeout(500);
      assert.ok((await page.locator('th:has-text("Class")').count()) >= 1,
        'and the ABC report puts each item in a class');
      await page.screenshot({ path: `${SHOTS}/inv-013-reports.png` });
    } finally { await context.close(); }
  });
});
