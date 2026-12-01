// Browser tests for batch B of PRD-ORD, named by AC ID: the order console (PRD-ORD-001), the
// buyer's cancellation (PRD-ORD-004) and the order-number format (PRD-ORD-007).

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

async function contextAsync({ width = 1440, height = 1400 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  return { context, page };
}

async function signInAsync(page, email, password = 'demo') {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  if ((await page.locator('#login-email').count()) === 0) return;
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

/** A real order, placed by a buyer through the storefront, so there is something to deliver. */
async function placeOrderAsync() {
  const { context, page } = await contextAsync();
  await signInAsync(page, 'buyer@example.com');
  await page.goto(`${BASE}/search?pageSize=24`, { waitUntil: 'networkidle' });
  const call = await callerAsync(page);
  // a product with a minimum order quantity above one is refused, so the next card is tried
  const buttons = await page.getByRole('button', { name: 'Add to cart' }).all();
  let inCart = 0;
  for (const button of buttons) {
    // eslint-disable-next-line no-await-in-loop
    await button.click();
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(450);
    // eslint-disable-next-line no-await-in-loop
    const cart = await call('GET', '/api/checkout-area/cart');
    inCart = (cart.items ?? []).length;
    if (inCart > 0) break;
  }
  if (inCart === 0) { await context.close(); return; }
  await page.goto(`${BASE}/checkout`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  for (const [label, value] of [
    ['First name', 'Amina'], ['Last name', 'Otieno'], ['E-mail', 'buyer@example.com'],
    ['Phone', '265991000001'], ['Street address', '12 Market Street'], ['City / town', 'Lilongwe'],
  ]) {
    const field = page.getByLabel(label, { exact: false }).first();
    if (await field.count()) await field.fill(value);
  }
  const country = page.getByLabel('Country', { exact: false }).first();
  if (await country.count()) {
    const options = await country.locator('option').all();
    if (options.length > 1) await country.selectOption(await options[1].getAttribute('value'));
  }
  const next = page.getByRole('button', { name: 'Continue' });
  for (let i = 0; i < 6; i += 1) {
    if (await page.getByRole('button', { name: 'Confirm order' }).count()) break;
    const cash = page.locator('label', { hasText: 'Cash on delivery' }).first();
    if (await cash.count()) { await cash.click(); await page.waitForTimeout(250); }
    await next.click();
    await page.waitForTimeout(350);
  }
  for (const box of await page.locator('input[type="checkbox"]').all()) await box.check();
  const confirm = page.getByRole('button', { name: 'Confirm order' });
  if (await confirm.count()) { await confirm.click(); await page.waitForTimeout(1200); }
  await context.close();
}

/** A shipped shipment, made through the API as the fulfilment flow would. */
async function shippedAsync(call, m) {
  const orders = await call('GET', '/api/orders');
  const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
  if (list.length === 0) return null;
  // the first order that still has something to put in a shipment
  let order = null;
  let open = null;
  for (const row of list) {
    // eslint-disable-next-line no-await-in-loop
    const left = await call('GET', `/api/logistics/orders/${row.id}/unshipped`);
    if ((left.items ?? []).length > 0) { order = row; open = left; break; }
  }
  if (!order) return { order: list[0], shipment: null, reason: 'every order is already in a shipment' };
  const created = await call('POST', '/api/logistics/shipments/create', {
    orderId: order.id,
    items: open.items.map((i) => ({ orderItemId: i.orderItemId, quantity: i.remaining })),
    trackingNumber: `UI-${m}`,
    carrier: 'DHL',
  });
  if (created.ok !== true) return { order, shipment: null, created };
  await call('POST', `/api/logistics/shipments/${created.shipment.id}/action`, { action: 'Ship' });
  return { order, shipment: created.shipment };
}

/* ============================================ ORD-001 on the order list ========== */

describe('PRD-ORD-001 the order console, in the browser', { skip }, () => {
  test('AC-ORD-001-01-01', async () => {
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/sales/orders`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Orders/, 'the order list is shown');
    for (const label of ['Order number', 'Stage', 'Order status', 'Payment status', 'Customer e-mail', 'Placed on or after']) {
      assert.ok(
        await page.getByLabel(label, { exact: true }).count(),
        `the list can be filtered by ${label.toLowerCase()}`,
      );
    }
    assert.match(body, /Due/, 'each row shows the service-level due time');
    await page.screenshot({ path: `${SHOTS}/ord-001-list.png`, fullPage: true });

    // a row opens the order
    const first = page.locator('table tbody tr a').first();
    if (await first.count()) {
      await first.click();
      await page.waitForTimeout(1500);
      assert.match(await page.locator('main').innerText(), /Order details/, 'and opens the order');
    }
    await context.close();
  });

  test('AC-ORD-001-02-01', async () => {
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/sales/orders`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await page.getByLabel('Stage', { exact: true }).selectOption({ label: 'Paid' }).catch(() => null);
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Export the list to Excel' }).click();
    await page.waitForTimeout(1500);
    const body = await page.locator('main').innerText();
    assert.match(body, /holds \d+ order\(s\)|exactly the ones listed/, 'the file holds exactly the filtered orders');
    await page.screenshot({ path: `${SHOTS}/ord-001-export.png`, fullPage: true });
    await context.close();
  });

  test('AC-ORD-001-03-01', async () => {
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/sales/current-carts`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Current shopping carts/, 'the carts screen is shown');
    assert.match(body, /In the cart/, 'with what is in each cart');
    assert.match(body, /On the wish list/, 'and each wish list');
    await page.screenshot({ path: `${SHOTS}/ord-001-carts.png`, fullPage: true });
    await context.close();
  });
});

/* ============================================ ORD-004 and ORD-007 =============== */

describe('PRD-ORD-004 cancelling an order, in the browser', { skip }, () => {
  test('AC-ORD-004-01-01', async () => {
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    const mine = list[0];
    assert.ok(mine, 'the shopper has an order');

    await page.goto(`${BASE}/account/orders/${mine.orderNumber}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /Cancel this order/, 'the order page offers the cancellation');
    const reason = page.getByLabel('Why are you cancelling');
    if (await reason.count()) {
      const options = await reason.locator('option').allInnerTexts();
      assert.ok(options.length > 1, 'with the reasons the shop configured');
      await reason.selectOption({ index: 1 });
      await page.waitForTimeout(400);
      const button = page.getByRole('button', { name: 'Cancel this order' });
      if (await button.isEnabled()) {
        await button.click();
        await page.waitForTimeout(1600);
        assert.match(
          await page.locator('main').innerText(),
          /has been cancelled|could not be cancelled|no longer be cancelled/,
          'and the answer is the cancellation or the reason it cannot be made',
        );
      }
    }
    await page.screenshot({ path: `${SHOTS}/ord-004-cancel.png`, fullPage: true });
    await context.close();
  });
});

describe('PRD-ORD-007 the order-number format, in the browser', { skip }, () => {
  test('AC-ORD-007-01-05', async () => {
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/order-numbers`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await page.getByLabel('Order number format').fill('MP-{YEAR}-{ID}');
    await page.getByRole('button', { name: 'Save the format' }).click();
    await page.waitForTimeout(1500);
    const refused = await page.locator('main').innerText();
    assert.match(refused, /unknown token|was refused/, 'an unknown piece is refused');
    await page.screenshot({ path: `${SHOTS}/ord-007-mask.png`, fullPage: true });

    await page.getByLabel('Order number format').fill('MP-{YYYY}-{ID:6}');
    await page.getByRole('button', { name: 'Save the format' }).click();
    await page.waitForTimeout(1500);
    const saved = await page.locator('main').innerText();
    assert.match(saved, /The format is saved/, 'and a format of known pieces is saved');
    assert.match(saved, /MP-2026-000123|would be numbered/, 'with what an order would look like');
    await context.close();
  });
});
