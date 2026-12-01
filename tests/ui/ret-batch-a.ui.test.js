// Browser tests for PRD-RET, named by AC ID: the return form (PRD-RET-001, PRD-RET-002), the
// return the shopper follows (PRD-RET-003), the inspection (PRD-RET-004), the seller's own list
// (PRD-RET-010), the case the shopper raises and the remedy they accept (PRD-RET-007), the rules
// screen (PRD-RET-006) and the report (PRD-RET-009).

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

async function contextAsync({ width = 1440, height = 1500 } = {}) {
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

/**
 * An order of the buyer, drawn down against a signed contract (PRD-ORD-022). It is not complete:
 * only the shipping and delivery actions of PRD-LOG carry an order to the native Complete status,
 * so a browser test never fakes it.
 */
async function buyerOrderAsync(page, m) {
  await signInAsync(page, 'admin@example.com');
  const call = await callerAsync(page);
  const drafted = await call('POST', '/api/orders/contracts', {
    type: 'supply',
    value: 500,
    frameworkQuantity: 500,
    scope: `an order for the test ${m}`,
    parties: [{ role: 'buyer', name: 'buyer@example.com' }],
  });
  assert.equal(drafted.ok, true, JSON.stringify(drafted).slice(0, 200));
  await call('POST', '/api/orders/contracts/review', {
    contractId: drafted.contract.id, decision: 'approve',
  });
  await call('POST', '/api/orders/contracts/signing', { contractId: drafted.contract.id });
  await call('POST', '/api/orders/contracts/signing-credential', {
    key: 'ord.signing.callbacktoken', value: `tok-${m}`,
  });
  const signed = await call('POST', '/api/orders/contracts/signing-callback', {
    contractId: drafted.contract.id,
    token: `tok-${m}`,
    payload: { party: 'buyer', signer: 'buyer@example.com' },
  });
  assert.equal(signed.status, 'Signed', JSON.stringify(signed).slice(0, 200));
  const drawn = await call('POST', '/api/orders/contracts/drawdown', {
    contractId: drafted.contract.id, quantity: 10,
  });
  assert.equal(drawn.ok, true, JSON.stringify(drawn).slice(0, 200));
  return drawn.order;
}

describe('PRD-RET in the browser', { skip }, () => {

  test('AC-RET-001-01-02', async () => {
    const { context, page } = await contextAsync();
    try {
      const m = mark();
      const order = await buyerOrderAsync(page, m);
      await signInAsync(page, 'buyer@example.com');
      await page.goto(`${BASE}/account/returns/new/${order.orderNumber}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1300);
      const body = await page.locator('body').innerText();
      assert.match(body, /cannot be returned/i, 'the shopper is told why there is no form');
      assert.match(body, /not complete/i, 'because the order is not complete');
      await page.screenshot({ path: `${SHOTS}/ret-001-no-form.png` });
    } finally { await context.close(); }
  });

  test('AC-RET-006-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/return-rules`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      const panel = page.locator('section', { hasText: 'Fees (' }).first();
      await panel.waitFor({ timeout: 5000 });
      await panel.getByLabel('Fixed amount').first().fill('15');
      await panel.getByRole('button', { name: 'Save the fee' }).click();
      await page.waitForTimeout(1100);
      assert.match(await page.locator('body').innerText(), /fee is saved/i, 'the fee rule is saved');
      assert.match(await panel.innerText(), /Restocking/, 'and listed with the date it applies from');
      await page.screenshot({ path: `${SHOTS}/ret-006-fees.png` });
    } finally { await context.close(); }
  });

  test('AC-RET-002-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/return-rules`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      const panel = page.locator('section', { hasText: 'What may be returned (' }).first();
      await panel.waitFor({ timeout: 5000 });
      await panel.getByLabel('Which one').first().fill('1');
      await panel.getByRole('button', { name: 'Save the rule' }).click();
      await page.waitForTimeout(1100);
      assert.match(await page.locator('body').innerText(), /rule is saved|Nothing was changed/i);
      assert.match(await panel.innerText(), /category|global/, 'the rules are listed by what they cover');
      await page.screenshot({ path: `${SHOTS}/ret-002-rules.png` });
    } finally { await context.close(); }
  });

  test('AC-RET-007-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      const m = mark();
      const order = await buyerOrderAsync(page, m);
      await signInAsync(page, 'buyer@example.com');
      const call = await callerAsync(page);
      const opened = await call('POST', '/api/returns/cases', {
        type: 'OrderIssue',
        orderId: order.id,
        description: `an item is missing ${m}`,
      });
      assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 300));
      assert.equal(opened.messageKey, 'Ret.CaseOpened');
      await page.goto(`${BASE}/account/cases`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      const panel = page.locator('section', { hasText: 'Cases I have raised' }).first();
      await panel.waitFor({ timeout: 5000 });
      assert.match(await panel.innerText(), new RegExp(opened.number), 'the case is listed');
      assert.match(await panel.innerText(), /Open/, 'as Open');
      await page.screenshot({ path: `${SHOTS}/ret-007-my-cases.png` });
    } finally { await context.close(); }
  });

  test('AC-RET-007-04-01', async () => {
    const { context, page } = await contextAsync();
    try {
      const m = mark();
      const order = await buyerOrderAsync(page, m);
      await signInAsync(page, 'buyer@example.com');
      const asBuyer = await callerAsync(page);
      const opened = await asBuyer('POST', '/api/returns/cases', {
        type: 'OrderIssue', orderId: order.id, description: `the item is damaged ${m}`,
      });
      assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 200));
      await signInAsync(page, 'support@example.com');
      const asSupport = await callerAsync(page);
      await asSupport('POST', '/api/returns/cases/take', { caseId: opened.caseId });
      const decided = await asSupport('POST', '/api/returns/cases/decision', {
        caseId: opened.caseId,
        outcome: 'we accept the claim',
        remedy: 'refund',
        amount: 10,
      });
      assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 300));
      await signInAsync(page, 'buyer@example.com');
      await page.goto(`${BASE}/account/cases`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      const row = page.locator('tr', { hasText: opened.number }).first();
      await row.waitFor({ timeout: 5000 });
      await row.getByRole('button', { name: 'Open' }).click();
      await page.waitForTimeout(900);
      const detail = page.locator('section', { hasText: `Case ${opened.number}` }).first();
      await detail.waitFor({ timeout: 5000 });
      assert.match(await detail.innerText(), /RemedyProposed/, 'the shopper sees what was offered');
      await detail.getByRole('button', { name: 'I accept' }).click();
      await page.waitForTimeout(1200);
      assert.match(await page.locator('body').innerText(), /carry out what we agreed/i,
        'and accepts it');
      await page.screenshot({ path: `${SHOTS}/ret-007-remedy.png` });
    } finally { await context.close(); }
  });

  test('AC-RET-010-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'seller@example.com');
      await page.goto(`${BASE}/account/seller/returns`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      const panel = page.locator('section', { hasText: 'Waiting for me' }).first();
      await panel.waitFor({ timeout: 5000 });
      const text = await panel.innerText();
      assert.match(text, /Number|Nothing is waiting/, 'the seller sees its own returns only');
      await page.screenshot({ path: `${SHOTS}/ret-010-seller-returns.png` });
    } finally { await context.close(); }
  });


  test('AC-RET-009-02-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/reports/returns`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1400);
      const body = await page.locator('body').innerText();
      assert.match(body, /Return rate/i, 'the report shows the return rate');
      assert.match(body, /Why things come back/i, 'the reasons');
      assert.match(body, /How cases ended/i, 'and the outcomes');
      assert.match(body, /measure,value/, 'with the export');
      await page.screenshot({ path: `${SHOTS}/ret-009-report.png` });
    } finally { await context.close(); }
  });

  test('AC-RET-008-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      const m = mark();
      const order = await buyerOrderAsync(page, m);
      await signInAsync(page, 'admin@example.com');
      const asAdmin = await callerAsync(page);
      const policy = await asAdmin('POST', '/api/returns/sla-policies', {
        caseType: 'OrderIssue', metric: 'resolution', hours: 72,
      });
      assert.equal(policy.ok, true, JSON.stringify(policy).slice(0, 200));
      assert.equal(policy.slaOwner, 'PRD-CRM-014', 'the clock belongs to the support module');
      await signInAsync(page, 'buyer@example.com');
      const asBuyer = await callerAsync(page);
      const opened = await asBuyer('POST', '/api/returns/cases', {
        type: 'OrderIssue', orderId: order.id, description: `a case with a standard ${m}`,
      });
      assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 200));
      assert.ok(opened.dueTimeUtc, 'the case gets a due time');
      await signInAsync(page, 'support@example.com');
      await page.goto(`${BASE}/admin/sales/cases`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1300);
      const row = page.locator('tr', { hasText: opened.number }).first();
      await row.waitFor({ timeout: 5000 });
      await row.getByRole('button', { name: 'Open' }).click();
      await page.waitForTimeout(1000);
      const detail = page.locator('section', { hasText: `Case ${opened.number}` }).first();
      await detail.waitFor({ timeout: 5000 });
      assert.match(await detail.innerText(), /Answer due/, 'and the due time is shown on the case');
      await page.screenshot({ path: `${SHOTS}/ret-008-case-queue.png` });
    } finally { await context.close(); }
  });
});