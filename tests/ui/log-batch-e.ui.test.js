// Browser tests for batch E of PRD-LOG, named by AC ID.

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

/* ============================================ LOG-013 and LOG-014 =============== */

describe('PRD-LOG-013 and PRD-LOG-014 on the operations screen', { skip }, () => {
  test('AC-LOG-013-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'logistics@example.com');
    await placeOrderAsync();
    const call = await callerAsync(page);
    const made = await shippedAsync(call, m);
    assert.ok(made?.shipment, `a shipment to fail: ${JSON.stringify(made).slice(0, 200)}`);

    await page.goto(`${BASE}/admin/delivery-operations`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Failed shipment').fill(String(made.shipment.id));
    await page.getByLabel('Reason', { exact: true }).selectOption('not at home');
    await page.getByRole('button', { name: 'Record a failed attempt' }).click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /The attempt is recorded/, 'the attempt is recorded');
    assert.match(body, /not at home/, 'with its reason');
    assert.match(body, /Open/, 'and the exception is open');
    await page.screenshot({ path: `${SHOTS}/log-013-exceptions.png`, fullPage: true });
    await context.close();
  });

  test('AC-LOG-014-01-02', async () => {
    const m = mark();
    // the shipment is made by logistics staff, who hold the shipment permission; any parcel on
    // the road will do for the cash the courier collected
    const staff = await contextAsync();
    await signInAsync(staff.page, 'logistics@example.com');
    const asStaff = await callerAsync(staff.page);
    let made = await shippedAsync(asStaff, m);
    if (!made?.shipment) {
      await placeOrderAsync();
      made = await shippedAsync(asStaff, m);
    }
    let shipmentId = made?.shipment?.id ?? null;
    if (shipmentId === null) {
      const existing = await asStaff('GET', '/api/logistics/shipments');
      shipmentId = (Array.isArray(existing) ? existing : (existing.shipments ?? []))[0]?.id ?? null;
    }
    assert.ok(shipmentId, `a parcel to collect cash for: ${JSON.stringify(made).slice(0, 200)}`);
    const collected = await asStaff('POST', '/api/logistics/collected-cash', {
      shipmentId, courierId: 1, amount: 40, runId: `UI-RUN-${m}`,
    });
    assert.equal(collected.ok, true, JSON.stringify(collected).slice(0, 200));
    await staff.context.close();

    // the cash itself is recorded by finance, who hold the cash-reconciliation permission
    const { context, page } = await contextAsync();
    await signInAsync(page, 'finance@example.com');

    await page.goto(`${BASE}/admin/delivery-operations`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Run', { exact: true }).fill(`UI-RUN-${m}`);
    await page.getByLabel('Cash handed over').fill('35');
    await page.getByRole('button', { name: 'Record the cash' }).click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /does not match/, 'the difference is shown');
    assert.match(body, /Discrepancy/, 'and the run is a discrepancy');
    await page.screenshot({ path: `${SHOTS}/log-014-cash.png`, fullPage: true });

    // resolved with a note, and then locked
    await page.getByLabel('Note for a difference').fill('the courier paid the difference the next day');
    await page.getByRole('button', { name: 'Resolve and lock' }).click();
    await page.waitForTimeout(1600);
    assert.match(await page.locator('main').innerText(), /resolved and locked|Resolved/);
    await context.close();
  });
});
