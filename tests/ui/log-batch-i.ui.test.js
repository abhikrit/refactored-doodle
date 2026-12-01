// Browser tests for batch I of PRD-LOG, named by AC ID: the logistics tasks and the seller
// collections (PRD-LOG-011), the courier round (PRD-LOG-024) and the KPI dashboard (PRD-LOG-018).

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

/* ============================================ LOG-011 on the operations screen == */

describe('PRD-LOG-011 the logistics tasks, in the browser', { skip }, () => {
  test('AC-LOG-011-01-01', async () => {
    const m = mark();
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'logistics@example.com');
    const call = await callerAsync(page);
    const made = await shippedAsync(call, m);
    let shipmentId = made?.shipment?.id ?? null;
    if (shipmentId === null) {
      const existing = await call('GET', '/api/logistics/shipments');
      const list = Array.isArray(existing) ? existing : (existing.shipments ?? []);
      shipmentId = list[0]?.id ?? null;
    }
    assert.ok(shipmentId, `a parcel with legs to travel: ${JSON.stringify(made).slice(0, 180)}`);

    await page.goto(`${BASE}/admin/logistics-tasks`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await page.getByLabel('Leg shipment').fill(String(shipmentId));
    await page.getByLabel('The parcel is at the seller').selectOption('yes');
    await page.getByRole('button', { name: 'Create the legs' }).click();
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Logistics tasks/, 'the panel lists the legs');
    for (const leg of ['collect', 'sort', 'dispatch', 'deliver']) {
      assert.match(body, new RegExp(leg), `the ${leg} leg is shown`);
    }
    assert.match(body, /Created/, 'each leg starts as created');
    await page.screenshot({ path: `${SHOTS}/log-011-tasks.png`, fullPage: true });
    await context.close();
  });

});

/* ============================================ LOG-024 on the courier page ====== */

describe('PRD-LOG-024 the courier round, in the browser', { skip }, () => {
  test('AC-LOG-024-01-01', async () => {
    const m = mark();
    await placeOrderAsync();
    const staff = await contextAsync();
    await signInAsync(staff.page, 'logistics@example.com');
    const asStaff = await callerAsync(staff.page);
    const made = await shippedAsync(asStaff, m);
    let shipmentId = made?.shipment?.id ?? null;
    if (shipmentId === null) {
      const existing = await asStaff('GET', '/api/logistics/shipments');
      const list = Array.isArray(existing) ? existing : (existing.shipments ?? []);
      shipmentId = list[0]?.id ?? null;
    }
    assert.ok(shipmentId, 'a parcel for the round');
    // the courier's own identifier comes from their own session
    const courierContext = await contextAsync();
    await signInAsync(courierContext.page, 'courier.one@example.com');
    const asCourier = await callerAsync(courierContext.page);
    const me = await asCourier('GET', '/api/identity/me');
    const courierId = me?.customer?.id ?? me?.id ?? null;
    await courierContext.context.close();
    assert.ok(courierId, `the courier is signed in: ${JSON.stringify(me).slice(0, 160)}`);

    await staff.page.goto(`${BASE}/admin/logistics-tasks`, { waitUntil: 'networkidle' });
    await staff.page.waitForTimeout(1800);
    await staff.page.getByLabel('Round courier').fill(String(courierId));
    await staff.page.getByLabel('Round date').fill('2026-04-21');
    await staff.page.getByLabel('Round parcels').fill(String(shipmentId));
    await staff.page.getByRole('button', { name: 'Plan the round' }).click();
    await staff.page.waitForTimeout(1800);
    const planned = await staff.page.locator('main').innerText();
    assert.match(planned, /planned and every stop is assigned|Rounds/, 'the round is planned');
    await staff.page.screenshot({ path: `${SHOTS}/log-024-rounds.png`, fullPage: true });

    const lists = await asStaff('GET', '/api/logistics/route-lists');
    const mine = (lists.lists ?? []).filter((l) => Number(l.courierId) === Number(courierId));
    const listId = mine[mine.length - 1]?.id ?? null;
    await staff.context.close();
    assert.ok(listId, 'the round is listed');

    // the courier opens their own round and starts it
    const { context, page } = await contextAsync();
    await signInAsync(page, 'courier.one@example.com');
    await page.goto(`${BASE}/field/round`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.getByLabel('Round', { exact: true }).fill(String(listId));
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForTimeout(1500);
    const round = await page.locator('main').innerText();
    assert.match(round, /stop\(s\)/, 'the courier sees the stops of the round');
    assert.match(round, /Assigned/, 'each stop is assigned');
    await page.screenshot({ path: `${SHOTS}/log-024-field.png`, fullPage: true });
    await context.close();
  });
});

/* ============================================ LOG-018 on the dashboard ========= */

describe('PRD-LOG-018 the delivery performance dashboard, in the browser', { skip }, () => {
  test('AC-LOG-018-01-04', async () => {
    // a shopper is refused
    const shopper = await contextAsync();
    await signInAsync(shopper.page, 'buyer@example.com');
    await shopper.page.goto(`${BASE}/admin/reports/delivery-performance`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1500);
    const refused = await shopper.page.locator('body').innerText();
    assert.doesNotMatch(refused, /Arrived when promised/, 'a shopper does not see the figures');
    await shopper.context.close();

    // logistics staff see the three figures
    const { context, page } = await contextAsync();
    await signInAsync(page, 'logistics@example.com');
    await page.goto(`${BASE}/admin/reports/delivery-performance`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Arrived when promised/, 'the on-time figure is shown');
    assert.match(body, /Arrived at all/, 'the success figure is shown');
    assert.match(body, /Time on the road/, 'and the transit figure');
    assert.match(body, /How each figure is worked out/, 'with the definition of each');
    await page.screenshot({ path: `${SHOTS}/log-018-kpis.png`, fullPage: true });
    await context.close();
  });
});
