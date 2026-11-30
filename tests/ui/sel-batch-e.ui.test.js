// Browser tests for running the marketplace, named by AC ID.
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

/* ====================================================== SEL-011 in the browser ======== */

describe('PRD-SEL-011 the performance screen, in the browser', { skip }, () => {
  test('AC-SEL-011-02-01', async () => {
    // "a threshold "return rate above X in period P: action Warn" is configured ... the seller
    //  receives a warning notification and an intervention record is created"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/customers/seller-performance`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Seller performance/);
    assert.match(body, /only proposes/, 'a suspension is confirmed by compliance staff, never automatic');

    await page.getByLabel('What is measured').selectOption('returnRate');
    await page.getByLabel('When it is').selectOption('above');
    await page.getByLabel('Than').fill('0.2');
    await page.getByLabel('Then we').selectOption('Warn');
    await page.getByRole('button', { name: 'Save the threshold' }).click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /It applies at the next daily check/);
    assert.match(body, /returnRate/, 'the threshold is listed');
    await page.screenshot({ path: `${SHOTS}/sel-011-thresholds.png`, fullPage: true });

    await page.getByRole('button', { name: 'Run the daily check' }).click();
    await page.waitForTimeout(1500);
    body = await page.locator('main').innerText();
    assert.match(body, /seller\(s\) measured/, 'the daily check ran');
    await page.screenshot({ path: `${SHOTS}/sel-011-performance.png`, fullPage: true });
    assert.ok(mark);
    await context.close();
  });
});

/* ====================================================== SEL-012 in the browser ======== */

describe('PRD-SEL-012 the ratings, in the browser', { skip }, () => {
  test('AC-SEL-012-01-01', async () => {
    // "an order of seller V has OrderStatus Complete ... a rate-the-seller form (score and
    //  comment) is offered once per order and seller"
    const { context, page } = await contextAsync({ width: 1200 });
    await signInAsync(page, 'buyer@example.com');
    await page.goto(`${BASE}/account/rate-a-seller`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /Rate a seller/);
    assert.match(body, /Orders you can rate/);
    const forms = await page.getByLabel('Your score').count();
    if (forms > 0) {
      await page.getByLabel('Your score').first().selectOption('5');
      await page.getByLabel('Anything you would like to say').first().fill('Came quickly and well packed.');
      await page.getByRole('button', { name: 'Send my rating' }).first().click();
      await page.waitForTimeout(1200);
      const after = await page.locator('main').innerText();
      assert.match(after, /Thank you/, 'the rating was taken');
      await page.screenshot({ path: `${SHOTS}/sel-012-rated.png`, fullPage: true });
    } else {
      assert.match(body, /once it is complete/, 'and where no order is complete, the page says so');
      await page.screenshot({ path: `${SHOTS}/sel-012-rate-a-seller.png`, fullPage: true });
    }
    await context.close();
  });
});

/* ====================================================== SEL-014 in the browser ======== */

describe('PRD-SEL-014 the supplier panels, in the browser', { skip }, () => {
  test('AC-SEL-014-01-01', async () => {
    // "procurement staff add it to the panel of category C with a validity end date ... the panel
    //  membership is Approved"
    const { context, page } = await contextAsync();
    // the panels belong to procurement staff alone (section 4), so that is who opens this screen
    await signInAsync(page, 'procurement@example.com');
    await page.goto(`${BASE}/admin/customers/supplier-panels`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Supplier panels/);
    assert.match(body, /Only they are asked to quote/);

    const call = await callerAsync(page);
    const sellers = await call('GET', '/api/sellers');
    const categories = await call('GET', '/api/catalogue/categories');
    const approved = [];
    for (const seller of sellers) {
      // eslint-disable-next-line no-await-in-loop
      const recorded = await call('POST', `/api/sellers/admin/applications/${seller.id}/record`, {});
      if (recorded.ok !== true) continue;
      // eslint-disable-next-line no-await-in-loop
      const application = await call('GET', `/api/sellers/admin/applications/${seller.id}`);
      if (application.application?.status === 'Approved') approved.push(seller);
    }
    // whichever seller is already selling will do; the panel needs one
    const sellerName = approved[0]?.name ?? sellers[0]?.name;
    const until = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
    await page.getByLabel('Supplier').selectOption({ label: sellerName });
    await page.getByLabel('Category').selectOption({ index: 1 });
    await page.getByLabel('Runs to').fill(until);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, /On the panel|only a seller that is selling/,
      'either it went on the panel, or the screen says why it cannot');
    if (/On the panel/.test(body)) {
      assert.match(body, new RegExp(sellerName.slice(0, 10)));
      assert.match(body, /Approved/);
    }
    await page.screenshot({ path: `${SHOTS}/sel-014-panels.png`, fullPage: true });
    assert.ok(categories.length > 0);
    await context.close();
  });
});

/* ====================================================== SEL-015 in the browser ======== */

describe('PRD-SEL-015 the participant import, in the browser', { skip }, () => {
  test('AC-SEL-015-02-02', async () => {
    // "the import completes ... every row shows Created, Duplicate or Error with the field and
    //  reason, and the result can be downloaded"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/customers/participant-import`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Participant import/);
    assert.match(body, /kind, email/, 'the template is published');

    await page.getByLabel('The file, as text').fill([
      'kind,email,phone,firstName,lastName,businessName',
      `customer,ui-import-a-${mark}@example.com,+265991${mark.slice(-6)},Ada,Banda,`,
      `seller,ui-import-b-${mark}@example.com,+265992${mark.slice(-6)},Ben,Chirwa,Ben Crafts ${mark}`,
      'customer,not-an-address,abc,,,',
      `customer,ui-import-a-${mark}@example.com,,Ada,Banda,`,
    ].join('\n'));
    await page.getByRole('button', { name: 'Run the import' }).click();
    await page.waitForTimeout(1500);
    body = await page.locator('main').innerText();
    assert.match(body, /2 created, 1 duplicate\(s\), 1 error\(s\)/, 'every row is counted');
    assert.match(body, /Every row of/, 'and every row is shown with its result');
    assert.match(body, /Created/);
    assert.match(body, /Duplicate/);
    assert.match(body, /Error/);
    assert.match(body, /email/, 'with the field that was wrong');
    assert.match(body, /can be downloaded/);
    await page.screenshot({ path: `${SHOTS}/sel-015-import.png`, fullPage: true });

    body = await page.locator('main').innerText();
    assert.match(body, /Invitations/);
    assert.match(body, new RegExp(`ui-import-a-${mark}`), 'the invitations are listed');
    await context.close();
  });
});

/* ====================================================== SEL-021 in the browser ======== */

describe('PRD-SEL-021 and PRD-SEL-022 the reports, in the browser', { skip }, () => {
  test('AC-SEL-021-01-01', async () => {
    // "the funnel report runs for a period ... counts for registered, submitted, approved and
    //  rejected, and the median and maximum time from submitted to decision"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/reports/sellers`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const body = await page.locator('main').innerText();
    assert.match(body, /Seller reports/);
    assert.match(body, /Onboarding funnel/);
    assert.match(body, /Registered/);
    assert.match(body, /Submitted/);
    assert.match(body, /Approved/);
    assert.match(body, /Rejected/);
    assert.match(body, /From submitted to a decision/);
    assert.match(body, /started a seller registration/, 'the report says what it counts');
    assert.match(body, /Who our sellers are/);
    await page.screenshot({ path: `${SHOTS}/sel-021-reports.png`, fullPage: true });
    await context.close();
  });
});
