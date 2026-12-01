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

/* ============================================ LOG-004 in the browser ============= */

describe('PRD-LOG-004 the coverage areas, in the browser', { skip }, () => {
  test('AC-LOG-004-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/coverage-and-outlets`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);

    await page.getByLabel('District', { exact: true }).fill(`Browser district ${m}`);
    await page.getByLabel('Postal-code pattern').fill(`${m}*`);
    await page.getByLabel('Location type').selectOption('rural');
    const methods = page.getByLabel('Service levels allowed');
    const first = await methods.locator('option').first().getAttribute('value');
    await methods.selectOption(first);
    await page.getByRole('button', { name: 'Add coverage area' }).click();
    await page.waitForTimeout(1500);

    const body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Browser district ${m}`), 'the area is listed');
    assert.match(body, /rural/, 'with its location type');
    assert.match(body, new RegExp(`${m}\\*`), 'and its postal-code pattern');
    await page.screenshot({ path: `${SHOTS}/log-004-coverage.png`, fullPage: true });

    // the check panel answers with what a shopper in that district is offered
    await page.getByLabel('Check district').fill(`Browser district ${m}`);
    await page.getByRole('button', { name: 'Check' }).click();
    await page.waitForTimeout(1500);
    const after = await page.locator('main').innerText();
    assert.match(after, /service level\(s\) and/, 'the check says what is offered');
    await context.close();
  });

  test('AC-LOG-004-02-01', async () => {
    const m = mark();
    // the shop covers the buyer's district
    const staff = await contextAsync();
    await signInAsync(staff.page, 'admin@example.com');
    const asStaff = await callerAsync(staff.page);
    const methods = await asStaff('GET', '/api/logistics/methods');
    const area = await asStaff('POST', '/api/logistics/service-areas', {
      county: `Buyer district ${m}`,
      allowedShippingMethodIds: [methods[0].id],
    });
    assert.equal(area.ok, true, JSON.stringify(area));
    await asStaff('POST', '/api/platform/change-control/settings', {
      key: 'log.marketplacepackactive', value: true, storeId: 1,
    });

    // the seller says which districts it delivers to, on its own page
    const { context, page } = await contextAsync();
    await signInAsync(page, 'seller@example.com');
    await page.goto(`${BASE}/account/seller/delivery-coverage`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Districts, separated by a comma').fill(`Other district ${m}`);
    await page.getByRole('button', { name: 'Save' }).first().click();
    await page.waitForTimeout(1500);
    assert.match(await page.locator('main').innerText(), /will not be offered delivery/);
    await page.screenshot({ path: `${SHOTS}/log-004-seller-coverage.png`, fullPage: true });

    // a buyer in the district the seller does not cover is told, and delivery is not offered
    const call = await callerAsync(page);
    const me = await call('GET', '/api/identity/me');
    const answer = await asStaff('POST', '/api/logistics/service-levels', {
      address: { county: `Buyer district ${m}` },
      vendorIds: [me.vendorId],
    });
    assert.equal(answer.offered.length, 0, JSON.stringify(answer).slice(0, 300));
    assert.equal(answer.sellerMessage.key, 'Log.SellerAreaNotCovered');
    await context.close();
    await staff.context.close();
  });
});

/* ============================================ LOG-003 in the browser ============= */

describe('PRD-LOG-003 the outlets, in the browser', { skip }, () => {
  test('AC-LOG-003-02-02', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const outlet = await call('POST', '/api/logistics/outlets', {
      name: `Browser outlet ${m}`,
      city: 'Lilongwe',
      county: `Outlet district ${m}`,
      openingHours: 'Mon-Fri 08:00-17:00',
      pickupFee: 1,
    });
    assert.equal(outlet.ok, true, JSON.stringify(outlet).slice(0, 200));
    await call('POST', '/api/logistics/service-areas', {
      county: `Outlet district ${m}`,
      servingStorePickupPointIds: [outlet.outlet.id],
    });

    await page.goto(`${BASE}/admin/configuration/coverage-and-outlets`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    // the outlet row of the outlets panel: the coverage table names the outlet too
    const row = page.locator('tr', { hasText: `Browser outlet ${m}` })
      .filter({ has: page.getByRole('button', { name: 'Mark full' }) })
      .first();
    assert.ok(await row.count() > 0, 'the outlet is on the screen');
    await row.getByRole('button', { name: 'Mark full' }).click();
    await page.waitForTimeout(1500);
    const body = await page.locator('main').innerText();
    assert.match(body, /will not be offered while it is full|need operations to follow up/);
    const afterRow = page.locator('tr', { hasText: `Browser outlet ${m}` })
      .filter({ has: page.getByRole('button', { name: 'Can take parcels' }) })
      .first();
    assert.match(await afterRow.innerText(), /full/, 'the row shows it is full');
    await page.screenshot({ path: `${SHOTS}/log-003-outlet-full.png`, fullPage: true });

    // and a shopper in its district is not sent there
    const offered = await call('POST', '/api/logistics/outlets/for', {
      address: { county: `Outlet district ${m}` },
    });
    assert.equal(offered.outlets.some((o) => Number(o.id) === Number(outlet.outlet.id)), false);
    const why = offered.refused.find((o) => Number(o.id) === Number(outlet.outlet.id));
    assert.equal(why.messageKey, 'Log.OutletFull');
    await context.close();
  });

  test('AC-LOG-003-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const outlet = await call('POST', '/api/logistics/outlets', {
      name: `Closing outlet ${m}`, city: 'Mzuzu', county: `Closing district ${m}`, pickupFee: 0,
    });
    await call('POST', '/api/logistics/service-areas', {
      county: `Closing district ${m}`, servingStorePickupPointIds: [outlet.outlet.id],
    });
    await page.goto(`${BASE}/admin/configuration/coverage-and-outlets`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Outlet', { exact: true }).selectOption(String(outlet.outlet.id));
    const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    await page.getByLabel('Closed from').fill(day(2));
    await page.getByLabel('Closed until').fill(day(9));
    await page.getByLabel('Reason', { exact: true }).fill('stocktaking');
    await page.getByRole('button', { name: 'Add closure' }).click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /will not be offered for parcels arriving in that period|need operations/);
    assert.match(body, /stocktaking/, 'the closure is listed with its reason');
    await page.screenshot({ path: `${SHOTS}/log-003-closure.png`, fullPage: true });

    const during = await call('POST', '/api/logistics/outlets/for', {
      address: { county: `Closing district ${m}` },
      arrivalDate: new Date(Date.now() + 4 * 86400000).toISOString(),
    });
    assert.equal(during.outlets.some((o) => Number(o.id) === Number(outlet.outlet.id)), false,
      'a parcel arriving during the closure is not sent there');
    const why = during.refused.find((o) => Number(o.id) === Number(outlet.outlet.id));
    assert.equal(why.messageKey, 'Log.OutletClosed');
    await context.close();
  });
});
