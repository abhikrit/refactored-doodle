// Browser tests for batch A of PRD-ORD, named by AC ID: the stage model and the reasons on the
// configuration screen (PRD-ORD-002, PRD-ORD-003) and the stage a customer sees (PRD-ORD-002).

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

/* ============================================ ORD-002 on the configuration screen = */

describe('PRD-ORD-002 the stage model, in the browser', { skip }, () => {
  test('AC-ORD-002-01-02', async () => {
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/order-stages`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Stages/, 'the stage model is shown');
    for (const name of ['Created', 'Awaiting Payment', 'Paid', 'Processing', 'Shipped', 'Ready for Pickup', 'Delivered', 'Completed', 'Cancelled', 'Returned', 'Refunded']) {
      assert.ok(body.includes(name), `the stage "${name}" of the client's list is shown`);
    }
    assert.match(body, /Pending|Processing|Complete/, 'with the order status each one sits with');
    assert.match(body, /configuration pack/, 'and it says where the model comes from');
    await page.screenshot({ path: `${SHOTS}/ord-002-stages.png`, fullPage: true });
    await context.close();
  });

  test('AC-ORD-002-03-01', async () => {
    const m = mark();
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    const mine = list[0] ?? null;
    assert.ok(mine, 'the shopper has an order');

    await page.goto(`${BASE}/account/orders/${mine.orderNumber}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /Where your order is/, 'the order page shows the stage');
    assert.match(body, /Stage/, 'with its name');
    assert.match(body, /Since/, 'and the date it changed');
    await page.screenshot({ path: `${SHOTS}/ord-002-customer-stage.png`, fullPage: true });
    assert.ok(m);
    await context.close();
  });
});

/* ============================================ ORD-003 on the order page ========== */

describe('PRD-ORD-003 the reasons, in the browser', { skip }, () => {
  test('AC-ORD-003-01-02', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');

    // the reasons are configuration, so a new one is added on the configuration screen
    await page.goto(`${BASE}/admin/configuration/order-stages`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Reason code').fill(`ui-reason-${m}`);
    await page.getByLabel('Reason text').fill('A reason added from the screen');
    await page.getByRole('button', { name: 'Save the reason' }).click();
    await page.waitForTimeout(1600);
    const saved = await page.locator('main').innerText();
    assert.match(saved, new RegExp(`ui-reason-${m}`), 'the reason is listed');
    assert.match(saved, /The reason is saved/, 'and staff can choose it');

    // the order page asks for a reason before it moves a stage
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    const open = list.find((o) => (o.allowedTransitions ?? []).length > 0) ?? list[0];
    assert.ok(open, 'there is an order to change');
    await page.goto(`${BASE}/admin/sales/orders/${open.orderNumber}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const reason = page.getByLabel('Reason for the change');
    assert.ok(await reason.count(), 'the order page offers the reasons');
    const options = await reason.locator('option').allInnerTexts();
    assert.ok(options.length > 1, 'with the configured list');
    await page.screenshot({ path: `${SHOTS}/ord-003-reasons.png`, fullPage: true });

    // the history tab shows the stages, the changes by hand and the audit
    const historyTab = page.getByRole('button', { name: /History and changes/ });
    if (await historyTab.count()) {
      await historyTab.click();
      await page.waitForTimeout(1200);
      const historyText = await page.locator('main').innerText();
      assert.match(historyText, /Stages/, 'the stage history');
      assert.match(historyText, /Audit/, 'the audit');
      assert.match(historyText, /cannot be changed or removed/, 'which nobody can change');
    }
    await context.close();
  });

  test('AC-ORD-003-03-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    const order = list[0];
    assert.ok(order, 'there is an order');

    // a change that needs approval is held, and the queue shows it
    const held = await call('POST', '/api/orders/native-action', {
      action: 'EditOrderTotals',
      orderId: order.id,
      reasonCode: 'price-correction',
      comment: `the total was keyed wrongly ${m}`,
    });
    assert.equal(held.held, true, `the change is held: ${JSON.stringify(held).slice(0, 220)}`);

    await page.goto(`${BASE}/admin/sales/order-changes`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Waiting for approval/, 'the queue is shown');
    assert.match(body, /EditOrderTotals/, 'with the change');
    assert.match(body, /price-correction/, 'and its reason');
    await page.screenshot({ path: `${SHOTS}/ord-003-approvals.png`, fullPage: true });

    // the person who asked cannot approve it
    await page.getByRole('button', { name: 'Approve' }).first().click();
    await page.waitForTimeout(1600);
    assert.match(
      await page.locator('main').innerText(),
      /other than the person who asked|approved by someone other/,
      'and the one who asked for it cannot approve it',
    );
    await context.close();
  });
});
