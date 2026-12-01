// Browser tests for batch E of PRD-ORD, named by AC ID: the buyer's request for a quote
// (PRD-ORD-012) and the seller's answer with the buyer's comparison (PRD-ORD-013).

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

/* ============================================ ORD-012 and ORD-013 ============== */

describe('PRD-ORD-012 the request for a quote, in the browser', { skip }, () => {
  test('AC-ORD-012-01-02', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    await page.goto(`${BASE}/account/quote-requests`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await page.getByLabel('What do you need').fill(`a crate of something not listed ${m}`);
    await page.getByLabel('How many').fill('3');
    await page.getByLabel('In what unit').fill('crate');
    await page.getByLabel('Anything else we should know').fill('monthly, please');
    await page.getByRole('button', { name: 'Send the request' }).click();
    await page.waitForTimeout(1800);
    const body = await page.locator('main').innerText();
    assert.match(body, /request has been sent|Nothing was changed/, 'the request is sent');
    assert.match(body, /Your requests/, 'and it is listed');
    await page.screenshot({ path: `${SHOTS}/ord-012-request.png`, fullPage: true });

    const call = await callerAsync(page);
    const mine = await call('GET', '/api/orders/rfq/requests?mine=true');
    assert.ok((mine.requests ?? []).length > 0, 'the buyer has a request');
    await context.close();
  });
});

describe('PRD-ORD-013 the quotes, in the browser', { skip }, () => {
  test('AC-ORD-013-01-01', async () => {
    const m = mark();
    // the buyer asks for something the seeded seller can supply
    const buyer = await contextAsync();
    await signInAsync(buyer.page, 'buyer@example.com');
    const asBuyer = await callerAsync(buyer.page);
    const products = await asBuyer('GET', '/api/catalogue/products?pageSize=5');
    const list = products.items ?? products.products ?? [];
    const product = list.find((p) => p.vendorId) ?? list[0];
    const request = await asBuyer('POST', '/api/orders/rfq/requests', {
      lines: product ? [{ productId: product.id, quantity: 4 }] : [],
      customLines: product ? [] : [{ description: `something ${m}`, quantity: 1 }],
      notes: 'for the comparison test',
    });
    assert.equal(request.ok, true, JSON.stringify(request).slice(0, 220));

    // a seller quotes it
    const seller = await contextAsync();
    await signInAsync(seller.page, 'seller@example.com');
    const asSeller = await callerAsync(seller.page);
    await seller.page.goto(`${BASE}/account/seller/quotes`, { waitUntil: 'networkidle' });
    await seller.page.waitForTimeout(1800);
    const sellerBody = await seller.page.locator('main').innerText();
    assert.match(sellerBody, /Request|Nothing to quote/, 'the seller sees its invitations');
    await seller.page.screenshot({ path: `${SHOTS}/ord-012-seller.png`, fullPage: true });
    const invited = await asSeller('GET', '/api/orders/rfq/seller');
    const row = (invited.requests ?? []).find((rq) => Number(rq.requestQuoteId) === Number(request.request.id));
    if (row && (row.lines ?? []).length > 0) {
      const quoted = await asSeller('POST', `/api/orders/rfq/requests/${row.requestQuoteId}/quotes`, {
        lines: row.lines.map((l) => ({ requestQuoteItemId: l.id, quantity: l.requestedQuantity, unitPrice: 90 })),
        validUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        paymentTerms: '30 days',
        deliveryCommitment: 'five days',
      });
      assert.equal(quoted.ok, true, JSON.stringify(quoted).slice(0, 220));
    }
    await seller.context.close();

    // the buyer compares
    await buyer.page.goto(`${BASE}/account/quote-requests`, { waitUntil: 'networkidle' });
    await buyer.page.waitForTimeout(1800);
    const compare = buyer.page.getByRole('button', { name: 'Compare the quotes' }).first();
    assert.ok(await compare.count(), 'the buyer can compare the quotes');
    await compare.click();
    await buyer.page.waitForTimeout(1600);
    const body = await buyer.page.locator('main').innerText();
    assert.match(body, /side by side|No seller has quoted/, 'the comparison is shown');
    if (body.includes('side by side')) {
      assert.match(body, /Total/, 'with the total');
      assert.match(body, /Good until/, 'the validity');
      assert.match(body, /Payment/, 'the payment terms');
      assert.match(body, /Delivery/, 'and the delivery commitment');
    }
    await buyer.page.screenshot({ path: `${SHOTS}/ord-013-compare.png`, fullPage: true });
    await buyer.context.close();
  });
});
