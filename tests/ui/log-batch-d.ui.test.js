// Browser tests for batch D of PRD-LOG, named by AC ID.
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

/** A real order, placed by a buyer through the storefront, so there is something to fulfil. */
async function placeOrderAsync() {
  const { context, page } = await contextAsync();
  await signInAsync(page, 'buyer@example.com');
  await page.goto(`${BASE}/search?pageSize=24`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Add to cart' }).first().click();
  await page.waitForTimeout(500);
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
  if (await confirm.count()) {
    await confirm.click();
    await page.waitForTimeout(1200);
  }
  const call = await callerAsync(page);
  const mine = await call('GET', '/api/orders/mine');
  await context.close();
  return mine;
}

/* ============================================ LOG-008 and LOG-009 ================ */

describe('PRD-LOG-008 and PRD-LOG-009 on the fulfilment screen', { skip }, () => {
  test('AC-LOG-008-01-01', async () => {
    const placed = await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'logistics@example.com');
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    assert.ok(list.length > 0, `an order to fulfil: ${JSON.stringify(placed).slice(0, 200)}`);
    const order = list[0];
    const allocated = await call('POST', '/api/logistics/allocate', {
      orderId: order.id, trigger: 'paid',
    });
    assert.equal(allocated.ok, true, JSON.stringify(allocated).slice(0, 300));
    assert.ok(allocated.tasks.length >= 1, 'a task per fulfilling party');

    await page.goto(`${BASE}/admin/fulfilment`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /Allocation queue/, 'the queue is on the screen');
    assert.match(body, new RegExp(order.orderNumber), 'with the order waiting');
    assert.ok(await page.getByRole('button', { name: 'Start picking' }).count() > 0,
      'and the step to take next');
    await page.screenshot({ path: `${SHOTS}/log-008-queue.png`, fullPage: true });
    await context.close();
  });

  test('AC-LOG-009-02-01', async () => {
    await placeOrderAsync();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'logistics@example.com');
    const call = await callerAsync(page);
    const orders = await call('GET', '/api/orders');
    const list = Array.isArray(orders) ? orders : (orders.orders ?? []);
    const order = list[0];
    const allocated = await call('POST', '/api/logistics/allocate', {
      orderId: order.id, trigger: 'paid',
    });
    const task = allocated.tasks[0];

    await page.goto(`${BASE}/admin/fulfilment`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const row = () => page.locator('tr', { hasText: order.orderNumber }).first();
    await row().getByRole('button', { name: 'Start picking' }).click();
    await page.waitForTimeout(1400);
    assert.match(await page.locator('main').innerText(), /Picking has started/);
    await row().getByRole('button', { name: 'Picked' }).click();
    await page.waitForTimeout(1400);

    // the wrong quantities are refused with the message the specification names
    const wrong = await call('POST', `/api/logistics/tasks/${task.id}/confirm-pack`, {
      items: [{ orderItemId: 0, quantity: 99 }],
    });
    assert.equal(wrong.ok, false, JSON.stringify(wrong).slice(0, 200));
    assert.equal(wrong.messageKey, 'Log.PackMismatch');

    // and the screen's own confirm, which packs exactly what the pick list holds, is accepted
    await row().getByRole('button', { name: 'Confirm pack' }).click();
    await page.waitForTimeout(1600);
    assert.match(await page.locator('main').innerText(), /confirmed packed/);
    await page.screenshot({ path: `${SHOTS}/log-009-pack.png`, fullPage: true });
    await context.close();
  });
});
