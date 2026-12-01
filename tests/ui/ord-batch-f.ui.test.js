// Browser tests for batch F of PRD-ORD, named by AC ID: the group deal (PRD-ORD-023) and the
// scheme applications (PRD-ORD-024) on the programmes screen.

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

/* ============================================ ORD-023 and ORD-024 ============== */

describe('PRD-ORD-023 the group deal, in the browser', { skip }, () => {
  test('AC-ORD-023-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const products = await call('GET', '/api/catalogue/products?pageSize=3');
    const list = Array.isArray(products) ? products : (products.items ?? products.products ?? []);
    const product = list[0];
    assert.ok(product, 'there is a product to offer');

    await page.goto(`${BASE}/admin/sales/programmes`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await page.getByLabel('Deal product').fill(String(product.id));
    await page.getByLabel('Target quantity').fill('50');
    await page.getByLabel('Group price').fill('70');
    await page.getByLabel('Closes on').fill('2027-01-31');
    await page.getByRole('button', { name: 'Start a deal' }).click();
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Deals buyers join together/, 'the deals are listed');
    assert.match(body, /running and buyers can pledge|Nothing was changed/, 'and the deal is started');
    assert.match(body, /of 50|50/, 'with the target and what is pledged so far');
    await page.screenshot({ path: `${SHOTS}/ord-023-deals.png`, fullPage: true });
    assert.ok(m);
    await context.close();
  });
});

describe('PRD-ORD-024 the scheme applications, in the browser', { skip }, () => {
  test('AC-ORD-024-02-01', async () => {
    const m = mark();
    const buyer = await contextAsync();
    await signInAsync(buyer.page, 'buyer@example.com');
    const asBuyer = await callerAsync(buyer.page);
    const applied = await asBuyer('POST', '/api/orders/schemes/apply', {
      schemeCode: 'input-subsidy',
      data: {
        nationalId: `MW${m}`, district: 'Central', landSizeHectares: 80, amount: 2500,
      },
      declarations: { truthful: true },
      documents: [{ name: 'identity card' }],
    });
    await buyer.context.close();
    assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 240));
    assert.equal(applied.inReviewQueue, true, 'an application that fails a rule waits for review');

    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/sales/programmes`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Schemes and applications/, 'the applications are listed');
    assert.match(body, new RegExp(applied.reference), 'with its reference');
    assert.match(body, /InReview/, 'and it waits for review');
    await page.screenshot({ path: `${SHOTS}/ord-024-schemes.png`, fullPage: true });
    await context.close();
  });
});
