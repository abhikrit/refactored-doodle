// Browser tests for batch G of PRD-ORD, named by AC ID: the contract review and signature
// (PRD-ORD-016, PRD-ORD-017), the repository search (PRD-ORD-019), the letters and guarantees
// (PRD-ORD-020, PRD-ORD-021) and the buyer's proforma (PRD-ORD-025) on the screens of §11.1.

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

describe('PRD-ORD batch G in the browser', { skip }, () => {
  test('AC-ORD-016-02-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      const m = mark();
      const drafted = await call('POST', '/api/orders/contracts', {
        type: 'supply',
        value: 7700,
        scope: `the browser contract ${m}`,
        parties: [{ role: 'buyer', name: 'buyer@example.com' }, { role: 'seller', name: 'seller@example.com' }],
      });
      assert.equal(drafted.ok, true, 'the draft is made');
      await call('POST', '/api/orders/contracts/review', {
        contractId: drafted.contract.id, send: true, reviewerEmail: 'admin@example.com',
      });
      await page.goto(`${BASE}/admin/sales/contracts`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      const queue = page.locator('section', { hasText: 'Waiting for review' }).first();
      await queue.waitFor({ timeout: 5000 });
      assert.match(await queue.innerText(), /Approve/, 'the reviewer can approve it');
      await page.getByLabel('Comments to send back with it').fill('the penalty clause is missing');
      await queue.getByRole('button', { name: 'Send back' }).first().click();
      await page.waitForTimeout(800);
      const body = await page.locator('body').innerText();
      assert.match(body, /goes back to the drafter/i, 'or send it back with comments');
      await page.screenshot({ path: `${SHOTS}/ord-016-contract-review.png` });
      const refused = await call('POST', '/api/orders/contracts/signing', {
        contractId: drafted.contract.id,
      });
      assert.equal(refused.ok, false, 'only an approved contract is sent for signature');
    } finally { await context.close(); }
  });

  test('AC-ORD-017-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      const m = mark();
      const drafted = await call('POST', '/api/orders/contracts', {
        type: 'supply',
        value: 8800,
        scope: `the signing contract ${m}`,
        parties: [{ role: 'buyer', name: 'buyer@example.com' }, { role: 'seller', name: 'seller@example.com' }],
      });
      await call('POST', '/api/orders/contracts/review', {
        contractId: drafted.contract.id, decision: 'approve',
      });
      await page.goto(`${BASE}/admin/sales/contracts`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      const row = page.locator('tr', { hasText: `the signing contract ${m}` }).first();
      await row.waitFor({ timeout: 5000 });
      await row.getByRole('button', { name: 'Open' }).click();
      await page.waitForTimeout(700);
      const detail = page.locator('section', { hasText: `Contract ${drafted.contract.id}` }).first();
      await detail.getByLabel('Signing order').selectOption('sequential');
      await detail.getByRole('button', { name: 'Send for signature' }).click();
      await page.waitForTimeout(900);
      const body = await page.locator('body').innerText();
      assert.match(body, /asked to sign/i, 'each signer is asked to sign');
      const after = await call('GET', `/api/orders/contracts?status=AwaitingSignatures`);
      assert.ok((after.contracts ?? []).some((c) => Number(c.id) === Number(drafted.contract.id)),
        'and the contract is waiting for signatures');
      await page.screenshot({ path: `${SHOTS}/ord-017-send-for-signing.png` });
    } finally { await context.close(); }
  });

  test('AC-ORD-019-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      const m = mark();
      await call('POST', '/api/orders/contracts', {
        type: 'bulk',
        value: 123456,
        scope: `the searchable contract ${m}`,
        parties: [{ role: 'buyer', name: `searchable-${m}@example.com` }],
      });
      await page.goto(`${BASE}/admin/sales/contracts`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      await page.getByLabel('Party').fill(`searchable-${m}`);
      await page.waitForTimeout(1200);
      const list = page.locator('section', { hasText: 'Contracts (' }).first();
      assert.match(await list.innerText(), new RegExp(`the searchable contract ${m}`),
        'the search by party finds it');
      await page.getByLabel('Party').fill('nobody-at-all');
      await page.waitForTimeout(1200);
      assert.match(await list.innerText(), /No contract matches/i, 'and a search with no match says so');
      await page.screenshot({ path: `${SHOTS}/ord-019-repository.png` });
    } finally { await context.close(); }
  });

  test('AC-ORD-020-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/sales/letters-and-guarantees`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      const letters = page.locator('section', { hasText: 'Letters (' }).first();
      await letters.waitFor({ timeout: 5000 });
      await letters.getByLabel('To').fill('buyer@example.com');
      await letters.getByRole('button', { name: 'Send a letter' }).click();
      await page.waitForTimeout(1000);
      const body = await page.locator('body').innerText();
      assert.match(body, /letter has been sent/i, 'the letter is sent and its deadline kept');
      assert.match(await letters.innerText(), /Sent/, 'and it is listed as Sent');
      await page.screenshot({ path: `${SHOTS}/ord-020-letters.png` });
    } finally { await context.close(); }
  });

  test('AC-ORD-021-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      const m = mark();
      const drafted = await call('POST', '/api/orders/contracts', {
        type: 'supply', value: 5500, scope: `the guaranteed contract ${m}`,
      });
      await page.goto(`${BASE}/admin/sales/letters-and-guarantees`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      const panel = page.locator('section', { hasText: 'Guarantees (' }).first();
      await panel.waitFor({ timeout: 5000 });
      await panel.getByLabel('Contract').fill(String(drafted.contract.id));
      await panel.getByLabel('Bank').fill('Bank of the prototype');
      await panel.getByLabel('Number').fill(`G-UI-${m}`);
      await panel.getByLabel('Amount').fill('2500');
      await panel.getByLabel('Currency').fill('MWK');
      await panel.getByLabel('Expires').fill('2027-06-30');
      await panel.getByRole('button', { name: 'Record a guarantee' }).click();
      await page.waitForTimeout(1000);
      assert.match(await panel.innerText(), new RegExp(`G-UI-${m}`), 'the guarantee is listed');
      assert.match(await panel.innerText(), /Active/, 'as Active against its contract');
      await page.screenshot({ path: `${SHOTS}/ord-021-guarantees.png` });
    } finally { await context.close(); }
  });

  test('AC-ORD-025-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'buyer@example.com');
      // a proforma is made from what is in the basket, so the buyer puts something in it
      await page.goto(`${BASE}/search?pageSize=24`, { waitUntil: 'networkidle' });
      const call = await callerAsync(page);
      for (const button of await page.getByRole('button', { name: 'Add to cart' }).all()) {
        // eslint-disable-next-line no-await-in-loop
        await button.click();
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(400);
        // eslint-disable-next-line no-await-in-loop
        const cart = await call('GET', '/api/checkout-area/cart');
        if ((cart.items ?? []).length > 0) break;
      }
      await page.goto(`${BASE}/account/proformas`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      const ask = page.locator('section', { hasText: 'Ask for a proforma' }).first();
      await ask.waitFor({ timeout: 5000 });
      assert.match(await ask.innerText(), /not an order/i, 'the page says no order is created');
      await ask.getByLabel('Delivery term').fill('CIF');
      await ask.getByLabel('Place').fill('Blantyre');
      await ask.getByRole('button', { name: 'Ask for a proforma' }).click();
      await page.waitForTimeout(1100);
      const body = await page.locator('body').innerText();
      assert.match(body, /proforma has been prepared/i, 'the proforma is prepared');
      const panel = page.locator('section', { hasText: 'Your proformas (' }).first();
      assert.match(await panel.innerText(), /CIF/, 'with the delivery term the buyer chose');
      await page.screenshot({ path: `${SHOTS}/ord-025-proforma.png` });
    } finally { await context.close(); }
  });

  test('AC-ORD-009-02-02', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/invoices`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      const panel = page.locator('section', { hasText: 'Company details on an invoice' }).first();
      await panel.waitFor({ timeout: 5000 });
      const text = await panel.innerText();
      assert.match(text, /Legal name/, 'the company fields an invoice needs are listed');
      assert.match(text, /Tax registration number/);
      assert.match(text, /filled in|needed/, 'each one says whether it is filled in');
      await page.screenshot({ path: `${SHOTS}/ord-009-invoice-fields.png` });
    } finally { await context.close(); }
  });
});
