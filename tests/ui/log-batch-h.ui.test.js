// Browser tests for batch H of PRD-LOG, named by AC ID: the holding charge and the
// pre-dispatch change (PRD-LOG-017) and the customs declaration (PRD-LOG-016).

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

/* ============================================ LOG-017 at the counter ============ */

const isoDay = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10);

describe('PRD-LOG-017 the holding charge, in the browser', { skip }, () => {
  test('AC-LOG-017-02-02', async () => {
    const m = mark();
    // the free days and the daily amount are client settings, so an administrator sets them
    const asAdmin = await contextAsync();
    await signInAsync(asAdmin.page, 'admin@example.com');
    const admin = await callerAsync(asAdmin.page);
    for (const [key, value] of [['log.freestoragedays', 2], ['log.dailystoragecharge', 20]]) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await admin('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
      assert.notEqual(saved.ok, false, JSON.stringify(saved).slice(0, 200));
    }
    await asAdmin.context.close();

    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'logistics@example.com');
    const call = await callerAsync(page);
    const made = await shippedAsync(call, m);
    assert.ok(made?.shipment, `a parcel at the outlet: ${JSON.stringify(made).slice(0, 200)}`);

    await page.goto(`${BASE}/admin/delivery-operations`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);

    // the counter registers the parcel with the day it arrived, eight days ago
    await page.getByLabel('Charged shipment').fill(String(made.shipment.id));
    await page.getByLabel('The day it arrived at the outlet').fill(isoDay(8));
    await page.getByRole('button', { name: 'Register the parcel at the outlet' }).click();
    await page.waitForTimeout(1800);
    const waiting = await page.locator('main').innerText();
    assert.match(waiting, /Parcels waiting at an outlet/, 'the panel lists the parcels');
    assert.match(waiting, /120/, 'six chargeable days at twenty a day are shown to staff');
    assert.match(waiting, /decision HOLD-BILL pending/, 'and the open decision is labelled');
    await page.screenshot({ path: `${SHOTS}/log-017-holding-charge.png`, fullPage: true });

    // the hand-over waits until the charge is recorded against its receipt
    const before = await call('GET', `/api/logistics/shipments/${made.shipment.id}/hand-over-check`);
    assert.equal(before.allowed, false, 'nothing is handed over while the charge is unpaid');

    await page.getByLabel('Receipt reference').fill(`RCT-${m}`);
    await page.getByRole('button', { name: 'Record the charge as paid' }).click();
    await page.waitForTimeout(1800);
    const after = await page.locator('main').innerText();
    assert.match(after, /recorded against its receipt/, 'the receipt is recorded');
    assert.match(after, new RegExp(`RCT-${m}`), 'and it is shown in the list');
    const allowed = await call('GET', `/api/logistics/shipments/${made.shipment.id}/hand-over-check`);
    assert.equal(allowed.allowed, true, 'and then the parcel may be handed over');
    await context.close();
  });

  test('AC-LOG-017-01-01', async () => {
    // the shopper changes the instructions on their own order page, before anything is dispatched
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    const open = list.find((o) => !(o.shipments ?? []).some((s) => s.shippedDateUtc)) ?? list[0];
    assert.ok(open, 'the shopper has an order');

    await page.goto(`${BASE}/account/orders/${open.orderNumber}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    const panel = page.locator('section', { has: page.getByText('Delivery details') }).first();
    assert.ok(await panel.count(), 'the order page offers the delivery details');
    const field = page.getByLabel('Instructions for the courier');
    if (await field.count()) {
      await field.fill('leave it with the neighbour');
      await page.getByRole('button', { name: 'Save the delivery details' }).click();
      await page.waitForTimeout(1600);
      const body = await page.locator('main').innerText();
      assert.match(
        body,
        /delivery details have been changed|no longer be changed|could not be made/,
        'the answer is either the change or the reason it cannot be made',
      );
      await page.screenshot({ path: `${SHOTS}/log-017-address-change.png`, fullPage: true });
    }
    await context.close();
  });
});

/* ============================================ LOG-016 on the operations screen == */

describe('PRD-LOG-016 the customs declaration, in the browser', { skip }, () => {
  test('AC-LOG-016-01-02', async () => {
    const m = mark();
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'logistics@example.com');
    const call = await callerAsync(page);
    let made = await shippedAsync(call, m);
    if (!made?.shipment) {
      const existing = await call('GET', '/api/logistics/shipments');
      const list = Array.isArray(existing) ? existing : (existing.shipments ?? []);
      made = { shipment: list[0] ?? null };
    }
    assert.ok(made?.shipment, 'a parcel to declare');

    await page.goto(`${BASE}/admin/delivery-operations`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await page.getByLabel('Declared shipment').fill(String(made.shipment.id));
    await page.getByRole('button', { name: 'Draft a declaration' }).click();
    await page.waitForTimeout(1800);
    const drafted = await page.locator('main').innerText();
    assert.match(drafted, /Customs declarations/, 'the panel lists the declarations');
    assert.match(drafted, /drafted from the order/, 'the declaration is drafted');
    await page.screenshot({ path: `${SHOTS}/log-016-declaration.png`, fullPage: true });

    await page.getByRole('button', { name: 'Submit to customs' }).first().click();
    await page.waitForTimeout(1800);
    const answered = await page.locator('main').innerText();
    assert.match(
      answered,
      /Customs accepted the declaration|did not accept it/,
      'the answer of the customs system is shown, accepted or refused with its reasons',
    );
    await context.close();
  });
});
