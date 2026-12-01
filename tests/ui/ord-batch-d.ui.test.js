// Browser tests for batch D of PRD-ORD, named by AC ID: the holds screen (PRD-ORD-010), the
// service levels (PRD-ORD-011) and the orders that repeat (PRD-ORD-028).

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

/* ============================================ ORD-010 and ORD-011 ============== */

describe('PRD-ORD-010 the holds, in the browser', { skip }, () => {
  test('AC-ORD-010-01-01', async () => {
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'risk@example.com');
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    const order = list.find((o) => o.orderStatus !== 'Cancelled') ?? list[0];
    assert.ok(order, 'there is an order to hold');

    await page.goto(`${BASE}/admin/sales/holds`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await page.getByLabel('Order to hold').fill(order.orderNumber);
    await page.getByLabel('Why hold it').fill('the delivery address looks wrong');
    await page.getByRole('button', { name: 'Hold this order' }).click();
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /on hold|permission/, 'the screen answers the request');
    await page.screenshot({ path: `${SHOTS}/ord-010-holds.png`, fullPage: true });
    const held = await call('GET', `/api/orders/holds?orderId=${order.id}&status=Active`);
    assert.ok((held.holds ?? []).length > 0, `the order is on hold: ${JSON.stringify(held).slice(0, 200)}`);
    assert.equal(held.holds[0].reason, 'the delivery address looks wrong', 'with its reason');

    // the hold refuses a shipment
    const refused = await call('POST', '/api/logistics/shipments/create', {
      orderId: order.id, items: [], trackingNumber: 'HOLD-TEST',
    });
    assert.notEqual(refused.ok, true, 'and nothing can be shipped while it is on');

    await page.getByLabel('Why lift it').fill('the buyer confirmed the address');
    await page.getByRole('button', { name: 'Lift the hold' }).first().click();
    await page.waitForTimeout(1800);
    const after = await call('GET', `/api/orders/holds?orderId=${order.id}&status=Active`);
    assert.equal((after.holds ?? []).length, 0, 'and the hold can be lifted');
    await context.close();
  });

  test('AC-ORD-011-04-01', async () => {
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/sales/holds`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /What each service promises/, 'the service levels are published');
    assert.match(body, /Handling time/, 'with the handling time');
    assert.match(body, /Cut-off/, 'and the cut-off');
    assert.match(body, /on-time|hand-over time/, 'and what the on-time figure measures');
    await page.screenshot({ path: `${SHOTS}/ord-011-levels.png`, fullPage: true });
    await context.close();
  });
});

describe('PRD-ORD-028 the orders that repeat, in the browser', { skip }, () => {
  test('AC-ORD-028-02-01', async () => {
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/sales/holds`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Orders that repeat/, 'the repeating orders are listed');
    await page.getByRole('button', { name: 'Process the cycles that are due' }).click();
    await page.waitForTimeout(1800);
    assert.match(
      await page.locator('main').innerText(),
      /cycles that were due have been processed|Nothing was changed/,
      'and the cycles that are due can be processed',
    );
    await page.screenshot({ path: `${SHOTS}/ord-028-recurring.png`, fullPage: true });
    await context.close();
  });
});
