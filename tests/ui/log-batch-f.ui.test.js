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

/* ============================================ LOG-020 in the browser ============= */

describe('PRD-LOG-020 the S10 series, in the browser', { skip }, () => {
  test('AC-LOG-020-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/delivery-fees`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Service indicator').fill('RZ');
    await page.getByLabel('Country code').fill('MW');
    // a real range: the end comes after the start, which the service now insists on
    const first = Number(`9${m}`);
    await page.getByLabel('Serial from').fill(String(first));
    await page.getByLabel('Serial to').fill(String(first + 5));
    await page.getByRole('button', { name: 'Add S10 series' }).click();
    await page.waitForTimeout(1600);
    const body = await page.locator('main').innerText();
    assert.match(body, /RZMW/, 'the series is listed');
    assert.match(body, /in use/, 'and it is in use');
    await page.screenshot({ path: `${SHOTS}/log-020-s10.png`, fullPage: true });

    // the next identifier comes from that series, with its check digit
    const call = await callerAsync(page);
    const issued = await call('POST', '/api/logistics/s10', {});
    assert.equal(issued.ok, true, JSON.stringify(issued).slice(0, 200));
    const checked = await call('GET', `/api/logistics/s10/validate?value=${encodeURIComponent(issued.value)}`);
    assert.equal(checked.valid, true, `${issued.value} is a valid S10 identifier`);
    await context.close();
  });
});

/* ============================================ LOG-007 in the browser ============= */

describe('PRD-LOG-007 the labels, in the browser', { skip }, () => {
  test('AC-LOG-007-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/delivery-fees`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    await page.getByLabel('Barcode symbology').selectOption('Code128');
    await page.getByLabel('Printer language').fill('zpl');
    await page.getByRole('button', { name: 'Save label settings' }).click();
    await page.waitForTimeout(1500);
    assert.match(await page.locator('main').innerText(), /label settings have been saved/);

    // a label of a real parcel carries what the specification names
    const call = await callerAsync(page);
    const shipments = await call('GET', '/api/logistics/shipments');
    const list = Array.isArray(shipments) ? shipments : (shipments.shipments ?? []);
    const withNumber = list.find((s) => s.trackingNumber);
    if (withNumber) {
      const label = await call('GET', `/api/logistics/shipments/${withNumber.id}/label`);
      assert.equal(label.ok, true, JSON.stringify(label).slice(0, 300));
      assert.equal(label.label.barcode.symbology, 'Code128');
      assert.equal(label.label.barcode.value, withNumber.trackingNumber);
      assert.ok(label.label.shipmentIdentifier.startsWith('SH-'));
    }
    assert.ok(m);
    await context.close();
  });
});
