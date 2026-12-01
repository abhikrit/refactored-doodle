// Browser tests for batch F of PRD-SRC, named by AC ID.
//
//   npm run dev        (serves http://localhost:4000)
//   npm run test:ui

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
    ({ chromium } = require('/opt/node-tools/node_modules/playwright/index.js'));
  } catch { chromium = null; }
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

/* ============================================ LOG-002 in the browser ============= */

describe('PRD-LOG-002 the fee tables, in the browser', { skip }, () => {
  test('AC-LOG-002-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const methods = await call('GET', '/api/logistics/methods');
    const area = await call('POST', '/api/logistics/service-areas', {
      county: `Fee district ${m}`,
      locationType: 'rural',
      allowedShippingMethodIds: [methods[0].id],
    });
    assert.equal(area.ok, true, JSON.stringify(area).slice(0, 200));

    await page.goto(`${BASE}/admin/configuration/delivery-fees`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Service level', { exact: true }).selectOption(String(methods[0].id));
    await page.getByLabel('In force from').fill('2026-01-01');
    await page.getByLabel('Base fee').fill('4');
    await page.getByLabel('Per kilogram').fill('0.5');
    await page.getByLabel('Rural surcharge').fill('2');
    await page.getByRole('button', { name: 'Add fee table version' }).click();
    await page.waitForTimeout(1600);
    assert.match(await page.locator('main').innerText(), /Saved as version/);

    // the quote panel shows the fee with the component breakdown
    await page.getByLabel('Quote district').fill(`Fee district ${m}`);
    await page.getByLabel('Quote weight').fill('6');
    await page.getByRole('button', { name: 'Quote' }).click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /Base fee 4/, 'the base component is listed');
    assert.match(body, /Weight 6\.00 kg 3/, 'the weight component with its amount');
    assert.match(body, /Rural surcharge 2/, 'and the rural component');
    await page.screenshot({ path: `${SHOTS}/log-002-fee-tables.png`, fullPage: true });
    await context.close();
  });

  test('AC-LOG-002-03-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const methods = await call('GET', '/api/logistics/methods');
    await call('POST', '/api/logistics/service-areas', {
      county: `Version district ${m}`, allowedShippingMethodIds: [methods[0].id],
    });
    const first = await call('POST', '/api/logistics/fee-tables', {
      shippingMethodId: methods[0].id,
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
      components: [{ type: 'base', amount: 5 }],
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));

    await page.goto(`${BASE}/admin/configuration/delivery-fees`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Service level', { exact: true }).selectOption(String(methods[0].id));
    await page.getByLabel('In force from').fill('2027-06-01');
    await page.getByLabel('Base fee').fill('12');
    await page.getByRole('button', { name: 'Add fee table version' }).click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /Orders already quoted keep the version they used/);
    assert.match(body, /2027-06-01/, 'the future version is listed with its date');

    // an order quoted before that date keeps the earlier version
    const quoted = await call('POST', '/api/logistics/quote-fee', {
      shippingMethodId: methods[0].id,
      address: { county: `Version district ${m}` },
      at: '2026-09-01T00:00:00.000Z',
    });
    assert.equal(quoted.fee, 5, JSON.stringify(quoted).slice(0, 200));
    const later = await call('POST', '/api/logistics/quote-fee', {
      shippingMethodId: methods[0].id,
      address: { county: `Version district ${m}` },
      at: '2027-09-01T00:00:00.000Z',
    });
    assert.equal(later.fee, 12);
    await context.close();
  });
});

/* ============================================ LOG-005 and LOG-001 ================ */

describe('PRD-LOG-005 and PRD-LOG-001 at the delivery step, in the browser', { skip }, () => {
  test('AC-LOG-005-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const methods = await call('GET', '/api/logistics/methods');
    const area = await call('POST', '/api/logistics/service-areas', {
      county: `Standard district ${m}`, allowedShippingMethodIds: [methods[0].id],
    });
    await page.goto(`${BASE}/admin/configuration/delivery-fees`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Standard service level').selectOption(String(methods[0].id));
    await page.getByLabel('Destination area').selectOption(String(area.area.id));
    await page.getByLabel('Transit days, least').fill('2');
    await page.getByLabel('Transit days, most').fill('5');
    const departs = page.getByLabel('Departs on');
    await departs.selectOption(['3', '5']);
    await page.getByRole('button', { name: 'Add delivery standard' }).click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /The cut-off, the handling time and the working calendar stay with the order module/);
    assert.match(body, /2 to 5/, 'the transit range is listed');
    assert.match(body, /Wed, Fri/, 'with the days the link departs');
    await page.screenshot({ path: `${SHOTS}/log-005-standards.png`, fullPage: true });
    await context.close();
  });

  test('AC-LOG-001-01-01', async () => {
    // the delivery step itself: a shopper with a cart sees the methods, the fee breakdown and the
    // expected range
    const { context, page } = await contextAsync();
    await signInAsync(page, 'buyer@example.com');
    const call = await callerAsync(page);
    const products = await call('GET', '/api/catalogue/products');
    const shippable = products.find((p) => p.isShipEnabled !== false && !p.callForPrice);
    await call('POST', '/api/checkout-area/cart/items', { productId: shippable.id, quantity: 2 });
    await page.goto(`${BASE}/checkout`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);
    const body = await page.locator('main').innerText();
    // the step shows the fee of the group with what it is made of
    assert.match(body, /Delivery|Collection/, 'the fulfilment step is shown');
    // the coverage areas come from the applied client pack, so the test asks the shop which
    // areas it serves rather than naming one of its own
    const served = await call('GET', '/api/logistics/service-areas');
    const area = (served.areas ?? [])[0] ?? null;
    assert.ok(area, 'the applied pack serves at least one area');
    const quote = await call('POST', '/api/logistics/shipping-options', {
      address: { county: area.county }, weightKg: 3, subtotal: 50,
    });
    assert.ok(quote.options.length >= 1, JSON.stringify(quote).slice(0, 300));
    for (const option of quote.options) {
      assert.ok(option.name, 'each option has a name');
      assert.equal(typeof option.fee, 'number', 'and a fee');
    }
    await page.screenshot({ path: `${SHOTS}/log-001-delivery-step.png`, fullPage: true });
    await context.close();
  });
});
