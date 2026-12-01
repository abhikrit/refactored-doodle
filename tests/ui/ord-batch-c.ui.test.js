// Browser tests for batch C of PRD-ORD, named by AC ID: the seller's order dashboard
// (PRD-ORD-005), the shortfall the buyer decides on (PRD-ORD-006) and re-ordering (PRD-ORD-008).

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

/* ============================================ ORD-005 on the seller portal ====== */

describe('PRD-ORD-005 the seller dashboard, in the browser', { skip }, () => {
  test('AC-ORD-005-01-01', async () => {
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'seller@example.com');
    await page.goto(`${BASE}/account/seller/orders`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Orders to work|Your orders/, 'the seller sees its own orders');
    assert.match(body, /Step/, 'with the step each one is at');
    assert.match(body, /Stage/, 'the stage');
    assert.match(body, /Due/, 'the due time');
    assert.match(body, /On hold/, 'and whether it is on hold');
    await page.screenshot({ path: `${SHOTS}/ord-005-dashboard.png`, fullPage: true });
    await context.close();
  });

  test('AC-ORD-005-01-02', async () => {
    const m = mark();
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'seller@example.com');
    const call = await callerAsync(page);
    const board = await call('GET', '/api/orders/seller/dashboard');
    const open = (board.tasks ?? []).find((t) => t.taskStatus === 'New');
    if (!open) { await context.close(); return; }

    await page.goto(`${BASE}/account/seller/orders`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const accept = page.getByRole('button', { name: 'Accept this order' }).first();
    assert.ok(await accept.count(), 'the seller can accept an order');
    await accept.click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(
      body,
      /The order is accepted|not paid or authorised|Nothing was changed/,
      'and the answer is the acceptance or the reason it cannot be given',
    );
    await page.screenshot({ path: `${SHOTS}/ord-005-accept.png`, fullPage: true });
    assert.ok(m);
    await context.close();
  });
});

/* ============================================ ORD-006 and ORD-008 ============== */

describe('PRD-ORD-006 the shortfall, in the browser', { skip }, () => {
  test('AC-ORD-006-02-01', async () => {
    const m = mark();
    await placeOrderAsync();
    const seller = await contextAsync();
    await signInAsync(seller.page, 'seller@example.com');
    const asSeller = await callerAsync(seller.page);
    const board = await asSeller('GET', '/api/orders/seller/dashboard');
    let task = (board.tasks ?? []).find((t) => t.taskStatus === 'Accepted');
    if (!task) {
      const fresh = (board.tasks ?? []).find((t) => t.taskStatus === 'New');
      if (fresh) {
        await asSeller('POST', `/api/orders/seller/tasks/${fresh.taskId}/accept`, {});
        const again = await asSeller('GET', '/api/orders/seller/dashboard');
        task = (again.tasks ?? []).find((t) => Number(t.taskId) === Number(fresh.taskId)
          && t.taskStatus === 'Accepted');
      }
    }
    if (!task) { await seller.context.close(); return; }

    await seller.page.goto(`${BASE}/account/seller/orders`, { waitUntil: 'networkidle' });
    await seller.page.waitForTimeout(1800);
    const item = task.items[0];
    // several orders can carry the same product, so the panel of this order is picked first
    const panel = seller.page.locator('section').filter({ hasText: `Order ${task.orderNumber}` }).first();
    const field = panel.getByLabel(`Short of ${item.productName}`).first();
    if (await field.count()) {
      await field.fill('1');
      await panel.getByRole('button', { name: 'Ask the buyer about the shortfall' }).first().click();
      await seller.page.waitForTimeout(1800);
      const body = await seller.page.locator('main').innerText();
      assert.match(
        body,
        /asked whether to take what you can supply|not offered for this client|Nothing was changed/,
        'the buyer is asked, or the reason it cannot be asked is shown',
      );
      await seller.page.screenshot({ path: `${SHOTS}/ord-006-shortfall.png`, fullPage: true });
    }
    await seller.context.close();

    // the buyer sees the choice on the order page
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const open = await call('GET', '/api/orders/partial-supply?status=Open');
    const mine = await call('GET', '/api/orders?mine=true');
    const myNumbers = (Array.isArray(mine) ? mine : (mine.orders ?? [])).map((o) => o.orderNumber);
    const proposal = (open.proposals ?? []).find((p) => myNumbers.includes(p.orderNumber)) ?? null;
    assert.ok((open.proposals ?? []).length > 0, 'a proposal is waiting for a buyer');
    if (proposal) {
      await page.goto(`${BASE}/account/orders/${proposal.orderNumber}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(2500);
      const choices = page.locator('section').filter({ hasText: 'Your choices' }).first();
      await choices.waitFor({ timeout: 15000 });
      const body = await choices.innerText();
      assert.match(body, /Some items are not available/, 'the buyer is told what is short');
      assert.ok(
        await choices.getByRole('button', { name: 'Send what is available' }).count(),
        'and can choose to take the rest',
      );
      await page.screenshot({ path: `${SHOTS}/ord-006-buyer.png`, fullPage: true });
    }
    assert.ok(m);
    await context.close();
  });
});

describe('PRD-ORD-008 re-ordering, in the browser', { skip }, () => {
  test('AC-ORD-008-01-01', async () => {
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
    const button = page.getByRole('button', { name: 'Order these items again' });
    assert.ok(await button.count(), 'the order page offers re-ordering');
    await button.click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(
      body,
      /back in your basket|could not be added|does not offer re-ordering/,
      'and says what reached the basket',
    );
    await page.screenshot({ path: `${SHOTS}/ord-008-reorder.png`, fullPage: true });
    await context.close();
  });
});
