// Browser tests for the catalogue of batch H, named by AC ID.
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

async function contextAsync({ width = 1440, height = 1000 } = {}) {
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

const stamp = () => String(Date.now()).slice(-7) + Math.floor(Math.random() * 90 + 10);

/* ====================================================== CAT-026 in the browser ======= */

describe('PRD-CAT-026 the service listings, in the browser', { skip }, () => {
  test('AC-CAT-026-01-01', async () => {
    // "service listings are enabled for the store, when a seller creates a listing from the service
    //  template, then the product is saved with IsShipEnabled false, NotReturnable true and a CAT
    //  service record"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const templates = await call('GET', '/api/catalogue/services/templates');
    assert.equal(templates.serviceTemplateOffered, true, 'the service template is offered');

    const created = await call('POST', '/api/catalogue/services', {
      name: `Browser service ${mark}`,
      price: 2500,
      serviceType: 'Installation',
      deliveryMethod: 'At the customer',
      coverageAreas: ['Nairobi'],
      qualifications: ['Certified fitter'],
    });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.isShipEnabled, false);
    assert.equal(created.notReturnable, true);

    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Service and booking', { exact: true }).first().click();
    await page.waitForTimeout(1000);
    const body = await page.locator('main').innerText();
    assert.match(body, /The service/);
    assert.match(body, /Installation/, 'the service record is shown');
    assert.match(body, /At the customer/);
    assert.match(body, /Nairobi/);
    assert.match(body, /No times yet/, 'and it has no times to book yet');
    await page.screenshot({ path: `${SHOTS}/cat-026-service.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== CAT-027 in the browser ======= */

describe('PRD-CAT-027 the booking, in the browser', { skip }, () => {
  test('AC-CAT-027-01-01', async () => {
    // "a service listing has slots with capacity, when the shopper opens the listing, then the free
    //  slots of the coming period are shown by day with remaining places; full slots are not
    //  selectable"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/services', {
      name: `Browser booked service ${mark}`,
      price: 1800,
      serviceType: 'Repair',
      deliveryMethod: 'At the customer',
      coverageAreas: ['Nairobi'],
    });
    assert.equal(created.ok, true, created.message);

    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Service and booking', { exact: true }).first().click();
    await page.waitForTimeout(1000);
    const start = new Date(Date.now() + 3 * 86400000);
    const local = `${start.toISOString().slice(0, 10)}T09:00`;
    await page.getByLabel('Starts').fill(local);
    await page.getByLabel('How many places').fill('2');
    await page.getByRole('button', { name: 'Add the time' }).click();
    await page.waitForTimeout(1300);
    let body = await page.locator('main').innerText();
    assert.match(body, /Shoppers can book it now/);
    assert.match(body, /free/, 'the time is free');
    await page.screenshot({ path: `${SHOTS}/cat-027-slots.png`, fullPage: true });

    // a time cannot hold fewer places than the bookings already in it
    const slots = await call('GET', `/api/catalogue/products/${created.product.id}/slots?days=60`);
    const slot = slots.slots[0];
    assert.equal(slot.placesLeft, 2, 'the places left are shown');
    await call('POST', `/api/catalogue/slots/${slot.slotId}/book`, {});
    await call('POST', `/api/catalogue/slots/${slot.slotId}/book`, {});
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Service and booking', { exact: true }).first().click();
    await page.waitForTimeout(1100);
    body = await page.locator('main').innerText();
    assert.match(body, /full/, 'a time with no places left says so');
    assert.match(body, /Confirmed/, 'and the bookings are listed');
    await page.screenshot({ path: `${SHOTS}/cat-027-bookings.png`, fullPage: true });

    const refused = await call('POST', `/api/catalogue/products/${created.product.id}/slots`, {
      slots: [{
        id: slot.slotId, start: slot.start, end: slot.end, capacity: 1,
      }],
    });
    assert.equal(refused.written, 0, 'the capacity cannot go below the bookings');
    assert.equal(refused.listedForStaff.length, 1);
    await context.close();
  });

  test('AC-CAT-027-01-03', async () => {
    // "a shopper selects a slot and adds the service to the cart, when the hold is created, then a
    //  booking hold is stored for the cart item and counts against capacity until the hold expires"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const adminCall = await callerAsync(admin.page);
    const created = await adminCall('POST', '/api/catalogue/services', {
      name: `Browser held service ${mark}`,
      price: 900,
      serviceType: 'Visit',
      deliveryMethod: 'At the customer',
    });
    const start = new Date(Date.now() + 4 * 86400000);
    await adminCall('POST', `/api/catalogue/products/${created.product.id}/slots`, {
      slots: [{
        start: start.toISOString(),
        end: new Date(start.getTime() + 3600000).toISOString(),
        capacity: 1,
      }],
    });
    // the listing goes on sale, so a shopper can see it
    await adminCall('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
      fileName: 'service.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
    });
    const author = await contextAsync();
    await signInAsync(author.page, 'catalogue@example.com');
    const authorCall = await callerAsync(author.page);
    const queues = await adminCall('GET', '/api/catalogue/moderation/queues');
    if (!(queues.queues ?? []).some((q) => q.isDefault === true && (q.steps ?? []).length > 0)) {
      await adminCall('POST', '/api/catalogue/moderation/queues', {
        name: `Service queue ${mark}`, isDefault: true, steps: [{ order: 1, role: 'Administrators' }],
      });
    }
    await authorCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
    await adminCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/decide`, { decision: 'approve' });
    const published = await adminCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/publish`, {});
    assert.equal(published.ok, true, published.message);
    await author.context.close();

    const shopper = await contextAsync({ width: 1200 });
    await shopper.page.goto(`${BASE}/product/${created.product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1200);
    const body = await shopper.page.locator('main').innerText();
    assert.match(body, /Choose a time/, 'the shopper is offered the times');
    assert.match(body, /1 left/, 'with the places left');
    assert.match(body, /held while you check out/);
    await shopper.page.screenshot({ path: `${SHOTS}/cat-027-storefront.png`, fullPage: true });

    const shopperCall = await callerAsync(shopper.page);
    const slots = await shopperCall('GET', `/api/catalogue/products/${created.product.id}/slots`);
    const held = await shopperCall('POST', `/api/catalogue/slots/${slots.free[0].slotId}/hold`, { cartItemId: 4242 });
    assert.equal(held.ok, true, held.message);
    assert.equal(held.state, 'Held');
    assert.equal(held.placesLeft, 0, 'the hold counts against the capacity');
    await shopper.context.close();
    await admin.context.close();
  });
});

/* ====================================================== CAT-028 in the browser ======= */

describe('PRD-CAT-028 where a listing is, in the browser', { skip }, () => {
  test('AC-CAT-028-01-01', async () => {
    // "geo-location is enabled, when staff save latitude and longitude on a listing, then values
    //  outside -90..90 or -180..180 are refused with message Cat.CoordinatesInvalid; valid values
    //  are stored"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    const call = await callerAsync(page);
    const created = await call('POST', '/api/catalogue/services', {
      name: `Browser located service ${mark}`,
      price: 700,
      serviceType: 'Visit',
      deliveryMethod: 'At the customer',
    });
    await page.goto(`${BASE}/admin/catalog/products/${created.product.id}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByText('Service and booking', { exact: true }).first().click();
    await page.waitForTimeout(1000);

    await page.getByLabel('Latitude').fill('91');
    await page.getByLabel('Longitude').fill('36.8219');
    await page.getByRole('button', { name: 'Save the place' }).click();
    await page.waitForTimeout(1200);
    let body = await page.locator('main').innerText();
    assert.match(body, /not valid/, 'a latitude outside the world is refused');

    await page.getByLabel('Latitude').fill('-1.2921');
    await page.getByRole('button', { name: 'Save the place' }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, /Saved/);
    assert.match(body, /the point/, 'and a good one is kept');
    await page.screenshot({ path: `${SHOTS}/cat-028-location.png`, fullPage: true });

    const stored = await call('GET', `/api/catalogue/products/${created.product.id}/location`);
    assert.equal(stored.location.latitude, -1.2921);
    assert.equal(stored.mapShown, false, 'with no map provider set no map is drawn');
    await context.close();
  });
});

/* ====================================================== CAT-031 in the browser ======= */

describe('PRD-CAT-031 what the product page promises, in the browser', { skip }, () => {
  test('AC-CAT-031-02-02', async () => {
    // "pickup in store is active and the product ships, when a shopper opens the page, then label
    //  Cat.PickupAvailable is shown"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    const call = await callerAsync(admin.page);
    const created = await call('POST', '/api/catalogue/products', {
      name: `Browser collected ${mark}`,
      price: 150,
      fullDescription: 'Collect it from an outlet.',
      stockQuantity: 6,
    });
    await call('POST', `/api/catalogue/products/${created.product.id}/media/pictures`, {
      fileName: 'collect.jpg', contentType: 'image/jpeg', fileContent: 'ÿØÿà a picture',
    });
    const author = await contextAsync();
    await signInAsync(author.page, 'catalogue@example.com');
    const authorCall = await callerAsync(author.page);
    const queues = await call('GET', '/api/catalogue/moderation/queues');
    if (!(queues.queues ?? []).some((q) => q.isDefault === true && (q.steps ?? []).length > 0)) {
      await call('POST', '/api/catalogue/moderation/queues', {
        name: `Promise queue ${mark}`, isDefault: true, steps: [{ order: 1, role: 'Administrators' }],
      });
    }
    await authorCall('POST', `/api/catalogue/products/${created.product.id}/lifecycle/submit`, {});
    await call('POST', `/api/catalogue/products/${created.product.id}/lifecycle/decide`, { decision: 'approve' });
    const published = await call('POST', `/api/catalogue/products/${created.product.id}/lifecycle/publish`, {});
    assert.equal(published.ok, true, published.message);
    await author.context.close();

    const promise = await call('GET', `/api/catalogue/products/${created.product.id}/delivery-promise`);
    assert.equal(promise.ok, true);
    const shopper = await contextAsync({ width: 1200 });
    await shopper.page.goto(`${BASE}/product/${created.product.id}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(1200);
    const body = await shopper.page.locator('main').innerText();
    if (promise.pickup) {
      assert.match(body, /Pickup available/, 'the collection label is shown');
    } else {
      assert.equal(body.includes('Pickup available'), false,
        'and is not shown where the shop does not allow collection');
    }
    await shopper.page.screenshot({ path: `${SHOTS}/cat-031-promise.png`, fullPage: true });
    await shopper.context.close();
    await admin.context.close();
  });
});
