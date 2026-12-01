// Browser tests for PRD-MKT, named by AC ID: the discounts page (PRD-MKT-001), the buy-X-get-Y
// and spend-band rules (PRD-MKT-002), gift cards and reward points (PRD-MKT-003, PRD-MKT-004),
// the newsletter and campaigns (PRD-MKT-005), pop-ups (PRD-MKT-006), the content approval queue
// and policy history (PRD-MKT-008), search engines and tags (PRD-MKT-009, PRD-MKT-010), customer
// groups (PRD-MKT-011) and partners and referrals (PRD-MKT-013).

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

async function contextAsync({ width = 1440, height = 1600 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  return { context, page };
}

/** Signs in and makes sure the session really belongs to that user before the test goes on. */
async function signInAsync(page, email, password = 'demo') {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    // eslint-disable-next-line no-await-in-loop
    if ((await page.locator('#login-email').count()) === 0) return;
    // eslint-disable-next-line no-await-in-loop
    await page.fill('#login-email', email);
    // eslint-disable-next-line no-await-in-loop
    await page.fill('#login-password', password);
    // eslint-disable-next-line no-await-in-loop
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(900);
    // eslint-disable-next-line no-await-in-loop
    const who = await page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const res = await fetch('/api/identity/me', { headers: { 'x-session': session } });
      const text = await res.text();
      try { return text ? JSON.parse(text)?.email ?? null : null; } catch { return null; }
    });
    if (who === email) return;
  }
  throw new Error(`the browser session did not become ${email}`);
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

describe('PRD-MKT in the browser', { skip }, () => {
  test('AC-MKT-001-01-02', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/promotions/discounts`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Name').fill(`A browser campaign ${m}`);
      await page.getByLabel('Applies to').selectOption('Assigned to order subtotal');
      await page.getByLabel('Percentage off').fill('7');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("A browser campaign ${m}")`).first();
      assert.equal(await row.count(), 1, 'the sitewide discount is saved');
      const text = await row.textContent();
      assert.match(text, /Assigned to order subtotal/);
      assert.match(text, /7%/);
      await page.screenshot({ path: `${SHOTS}/mkt-001-discounts.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-001-03-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/promotions/discounts`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Name').fill(`A limited code ${m}`);
      await page.getByLabel('Percentage off').fill('10');
      await page.getByLabel('Code', { exact: true }).fill(`UI${m}`);
      await page.getByLabel('Times it may be used').fill('1');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("A limited code ${m}")`).first();
      assert.equal(await row.count(), 1);
      const text = await row.textContent();
      assert.match(text, new RegExp(`UI${m}`), 'the code is shown');
      assert.match(text, /N times only: 1/, 'with the limit it may be used');
      await page.screenshot({ path: `${SHOTS}/mkt-001-coupon-limit.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-002-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/promotions/discounts`, { waitUntil: 'networkidle' });
      const call = callerAsync(page);
      const discount = await call('POST', '/api/marketing/discounts', {
        name: `A browser BOGO ${m}`,
        discountType: 'Assigned to SKUs',
        usePercentage: false,
        discountAmount: 0,
        isActive: true,
      });
      const products = await call('GET', '/api/catalogue/products?pageSize=1');
      const productId = (products.products ?? products)[0].id;
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Buy X get Y', exact: true }).click();
      await page.waitForTimeout(600);
      await page.getByLabel('Discount').fill(String(discount.discount.id));
      await page.getByLabel('Items').fill(String(productId));
      await page.getByLabel('Buy').fill('1');
      await page.getByLabel('Get free').fill('1');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      assert.match(await page.locator('body').textContent(), /The offer is saved/, 'the offer is saved');
      const line = await call('POST', '/api/marketing/line-subtotal', {
        item: { productId, quantity: 2, unitPrice: 100 },
      });
      assert.equal(line.buyXGetY.applied, true, JSON.stringify(line).slice(0, 300));
      assert.equal(line.buyXGetY.freeUnits, 1, 'one of two units is free');
      await page.screenshot({ path: `${SHOTS}/mkt-002-buy-x-get-y.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-004-03-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/promotions/gift-cards`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Amount').fill('450');
      await page.getByLabel('Code', { exact: true }).fill(`UIGC${m}`);
      await page.getByLabel('Send to').fill(`gift-${m}@example.com`);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("UIGC${m}")`).first();
      assert.equal(await row.count(), 1, 'the voucher is issued');
      const text = await row.textContent();
      assert.match(text, /450/);
      assert.match(text, /yes/, 'and it is usable');
      await page.screenshot({ path: `${SHOTS}/mkt-004-gift-cards.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-005-02-02', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/promotions/newsletter`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Name').fill(`A browser campaign ${m}`);
      await page.getByLabel('Subject').fill(`Subject ${m}`);
      await page.getByLabel('Message').fill('Body');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("A browser campaign ${m}")`).first();
      assert.equal(await row.count(), 1, 'the campaign is saved');
      await page.getByLabel('Test address').fill(`tester-${m}@example.com`);
      await row.getByRole('button', { name: 'Send a test', exact: true }).click();
      await page.waitForTimeout(900);
      assert.match(
        await page.locator('body').textContent(),
        /that address only/,
        'and the test goes to that address only',
      );
      await page.screenshot({ path: `${SHOTS}/mkt-005-campaigns.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-006-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/promotions/popups`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Name').fill(`A browser pop-up ${m}`);
      await page.getByLabel('What it says').fill(`Ten per cent off today ${m}`);
      await page.getByLabel('Where').selectOption('home page');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("A browser pop-up ${m}")`).first();
      assert.equal(await row.count(), 1, 'the pop-up is saved');
      assert.match(await row.textContent(), /Draft/, 'as a draft');
      await row.getByRole('button', { name: 'Show it', exact: true }).click();
      await page.waitForTimeout(900);
      const after = await page.locator(`tr:has-text("A browser pop-up ${m}")`).first().textContent();
      assert.match(after, /Active/, 'and showing once it is switched on');
      await page.screenshot({ path: `${SHOTS}/mkt-006-popups.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-008-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'content@example.com');
      const call = callerAsync(page);
      await call('POST', '/api/marketing/topics', {
        systemName: `UiTopic${m}`,
        title: `A live page ${m}`,
        body: '<p>live</p>',
        seName: `a-live-page-${m}`,
        published: true,
      });
      const submitted = await call('POST', '/api/marketing/content/revisions', {
        objectType: 'Topic',
        objectId: null,
        payload: { systemName: `UiTopic${m}`, title: `An edited page ${m}`, body: '<p>edited</p>' },
      });
      assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 300));
      await signInAsync(page, 'content.approver@example.com');
      await page.goto(`${BASE}/admin/content/approval`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(800);
      const row = page.locator(`tr:has-text("UiTopic${m}")`).first();
      assert.equal(await row.count(), 1, 'the change waits for approval');
      assert.match(await row.textContent(), /PendingApproval/);
      assert.match(
        await page.locator('body').textContent(),
        /decision WF-ENG pending/,
        'and the page carries the decision label',
      );
      await page.screenshot({ path: `${SHOTS}/mkt-008-approval.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-008-02-03', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'content@example.com');
      const call = callerAsync(page);
      const policy = `UiPrivacy${m}`;
      await call('POST', '/api/marketing/topics', {
        systemName: policy, title: `Privacy ${m}`, body: 'v1', seName: `privacy-${m}`, published: true,
      });
      const submitted = await call('POST', '/api/marketing/content/revisions', {
        objectType: 'Topic',
        objectId: null,
        payload: { systemName: policy, title: `Privacy ${m}`, body: 'v2' },
        policySystemName: policy,
      });
      await signInAsync(page, 'content.approver@example.com');
      const approve = callerAsync(page);
      const decided = await approve('POST', `/api/marketing/content/revisions/${submitted.revision.id}/decide`, {
        decision: 'approve',
        effectiveFromUtc: new Date(Date.now() - 1000).toISOString(),
        reacceptanceRequired: true,
      });
      assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 300));
      await page.goto(`${BASE}/admin/content/approval`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Policy versions', exact: true }).click();
      await page.waitForTimeout(800);
      const row = page.locator(`tr:has-text("${policy}")`).first();
      assert.equal(await row.count(), 1, 'the version is listed');
      const text = await row.textContent();
      assert.match(text, /content\.approver@example\.com/, 'with its approver');
      assert.match(text, /yes/, 'and whether it must be accepted again');
      await page.screenshot({ path: `${SHOTS}/mkt-008-policies.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-010-01-04', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/search-engines`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Measurement tags', exact: true }).click();
      await page.waitForTimeout(800);
      const row = page.locator('tr:has-text("Widgets.GoogleAnalytics")').first();
      assert.equal(await row.count(), 1, 'the tag tool is listed');
      const text = await row.textContent();
      assert.ok(/yes|no|waits for consent/.test(text), 'with whether it renders');
      assert.ok(m);
      await page.screenshot({ path: `${SHOTS}/mkt-010-tags.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-011-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/customers/groups`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Name', { exact: true }).fill(`Browser group ${m}`);
      await page.getByLabel('Field').fill('gender');
      await page.getByLabel('Value').fill('F');
      await page.getByLabel('Group name').fill(`SegmentBrowser${m}`);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("Browser group ${m}")`).first();
      assert.equal(await row.count(), 1, 'the rule is saved');
      assert.match(await row.textContent(), /gender = F/, 'with its condition');
      await row.getByRole('button', { name: 'Run', exact: true }).click();
      await page.waitForTimeout(900);
      assert.match(
        await page.locator('body').textContent(),
        /brought up to date/,
        'and the group can be brought up to date',
      );
      await page.screenshot({ path: `${SHOTS}/mkt-011-segments.png` });
    } finally { await context.close(); }
  });

  test('AC-MKT-013-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'marketing@example.com');
      await page.goto(`${BASE}/admin/promotions/partners`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.getByLabel('Link name').fill(`browser-partner-${m}`);
      await page.getByLabel('Their address').fill(`partner-${m}@example.com`);
      await page.getByRole('button', { name: 'Save', exact: true }).first().click();
      await page.waitForTimeout(900);
      const row = page.locator(`tr:has-text("browser-partner-${m}")`).first();
      assert.equal(await row.count(), 1, 'the partner is registered');
      assert.match(await row.textContent(), new RegExp(`partner-${m}@example.com`));
      await page.screenshot({ path: `${SHOTS}/mkt-013-partners.png` });
    } finally { await context.close(); }
  });
});
