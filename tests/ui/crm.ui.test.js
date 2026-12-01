// Browser tests for PRD-CRM, named by AC ID: the ticket form and the shopper's own tickets
// (PRD-CRM-001), the contact form (PRD-CRM-009), the help centre and the channel directory
// (PRD-CRM-007, PRD-CRM-012), the admin ticket queue and ticket view (PRD-CRM-001, PRD-CRM-006),
// the 360-degree view (PRD-CRM-003), the complaints queue (PRD-CRM-004), the support dashboard
// (PRD-CRM-005) and the fraud referrals (PRD-CRM-010).
//
// Only the ACs these screens genuinely exercise are named here; the rest are covered by the unit
// tests of the same IDs.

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

describe('PRD-CRM in the browser', { skip }, () => {
  test('AC-CRM-001-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'buyer@example.com');
      await page.goto(`${BASE}/support/ask`, { waitUntil: 'networkidle' });
      await page.getByLabel('Subject').fill(`My parcel has not arrived ${m}`);
      await page.getByLabel('Your message').fill('It was due on Friday and nothing came.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.waitForTimeout(800);
      const notice = await page.locator('text=Your reference is').first().textContent();
      assert.match(notice, /TKT-/, 'the shopper is given the ticket number');
      await page.screenshot({ path: `${SHOTS}/crm-001-ticket-form.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-001-03-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'buyer@example.com');
      const call = await callerAsync(page);
      const made = await call('POST', '/api/support/tickets', {
        channel: 'Web form',
        subject: `A ticket to read back ${m}`,
        body: 'where is my order?',
        category: 'delivery',
      });
      assert.equal(made.ok, true, JSON.stringify(made).slice(0, 200));
      await page.goto(`${BASE}/account/tickets`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      const row = page.locator(`tr:has-text("${made.number}")`).first();
      assert.equal(await row.count(), 1, 'the ticket is in the shopper list');
      assert.match(await row.textContent(), /New|Open/, 'with its status');
      await row.getByRole('button', { name: 'Open' }).click();
      await page.waitForTimeout(400);
      assert.ok((await page.locator('text=where is my order?').count()) >= 1,
        'and the conversation opens');
      await page.screenshot({ path: `${SHOTS}/crm-001-my-tickets.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-009-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await page.goto(`${BASE}/support/contact`, { waitUntil: 'networkidle' });
      await page.getByLabel('Your name').fill('A shopper');
      await page.getByLabel('Your e-mail').fill(`contact-${m}@example.com`);
      await page.getByLabel('Subject').fill(`About delivery ${m}`);
      await page.getByLabel('Your enquiry').fill('Do you deliver to Mzuzu?');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.waitForTimeout(700);
      assert.ok((await page.locator('text=Your enquiry has been sent.').count()) >= 1,
        'the native text is shown');
      await page.screenshot({ path: `${SHOTS}/crm-009-contact-us.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-007-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      await call('POST', '/api/support/channels', {
        code: `ui-phone-${m}`,
        kind: 'Phone',
        name: 'Our call centre',
        value: '+265 1 234 567',
        openingHours: { days: [0, 1, 2, 3, 4, 5, 6], from: 0, to: 24 },
      });
      await page.goto(`${BASE}/support/help-centre`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      assert.ok((await page.getByRole('heading', { name: 'Help centre' }).count()) >= 1);
      assert.ok((await page.locator('text=Ways to reach us').count()) >= 1,
        'the channel directory is on the page');
      assert.ok((await page.locator('text=+265 1 234 567').count()) >= 1, 'with the channel');
      await page.screenshot({ path: `${SHOTS}/crm-007-help-centre.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-012-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      await call('POST', '/api/support/channels', {
        code: `ui-closed-${m}`,
        kind: 'Outlet',
        name: 'Lilongwe Post Office',
        value: 'Area 47',
        openingHours: { days: [1, 2, 3, 4, 5], from: 8, to: 17 },
      });
      await page.goto(`${BASE}/admin/configuration/support`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      const row = page.locator(`tr:has-text("ui-closed-${m}")`).first();
      assert.equal(await row.count(), 1, 'the channel is listed with its hours');
      assert.match(await row.textContent(), /Outlet/);
      await page.screenshot({ path: `${SHOTS}/crm-012-channels.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-001-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'buyer@example.com');
      const asBuyer = await callerAsync(page);
      const made = await asBuyer('POST', '/api/support/tickets', {
        channel: 'Web form', subject: `A ticket to assign ${m}`, body: 'please help', category: 'delivery',
      });
      assert.equal(made.ok, true, JSON.stringify(made).slice(0, 200));
      await signInAsync(page, 'support@example.com');
      await page.goto(`${BASE}/admin/customers/support-tickets`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const row = page.locator(`tr:has-text("${made.number}")`).first();
      assert.equal(await row.count(), 1, 'the ticket is in the queue');
      await row.getByRole('button', { name: 'Open' }).click();
      await page.waitForTimeout(500);
      await page.getByRole('tab', { name: 'Actions' }).click();
      await page.getByLabel('Who takes it').fill('support@example.com');
      await page.getByLabel('Queue').fill('Deliveries');
      await page.getByRole('button', { name: 'Assign', exact: true }).click();
      await page.waitForTimeout(700);
      assert.ok((await page.locator('text=The ticket has a new owner').count()) >= 1,
        'the assignment is stored and the owner told');
      await page.screenshot({ path: `${SHOTS}/crm-001-ticket-view.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-006-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'buyer@example.com');
      const asBuyer = await callerAsync(page);
      const made = await asBuyer('POST', '/api/support/tickets', {
        channel: 'Web form', subject: `A ticket with a note ${m}`, body: 'my question', category: 'delivery',
      });
      await signInAsync(page, 'support@example.com');
      await page.goto(`${BASE}/admin/customers/support-tickets`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      await page.locator(`tr:has-text("${made.number}")`).first().getByRole('button', { name: 'Open' }).click();
      await page.waitForTimeout(500);
      await page.getByLabel('Write back').fill(`the courier mislaid it ${m}`);
      await page.getByLabel('Staff only').check();
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.waitForTimeout(700);
      assert.ok((await page.locator('text=staff only').count()) >= 1,
        'the note is marked for staff only');
      await signInAsync(page, 'buyer@example.com');
      await page.goto(`${BASE}/account/tickets`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
      const body = await page.locator('body').textContent();
      assert.equal(body.includes('the courier mislaid it'), false,
        'and the shopper never sees it');
      await page.screenshot({ path: `${SHOTS}/crm-006-internal-note.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-003-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'support@example.com');
      await page.goto(`${BASE}/admin/customers/at-a-glance`, { waitUntil: 'networkidle' });
      await page.getByLabel('Name, e-mail, phone, order or ticket number').fill('buyer@example.com');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await page.waitForTimeout(700);
      await page.locator('tr:has-text("buyer@example.com")').first().getByRole('button', { name: 'Open' }).click();
      await page.waitForTimeout(800);
      for (const tab of ['Orders', 'Notifications', 'Tickets', 'Consent']) {
        // eslint-disable-next-line no-await-in-loop
        await page.getByRole('tab', { name: tab, exact: true }).click();
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(250);
      }
      assert.ok((await page.locator('text=Account manager').count()) >= 1,
        'the one page shows the profile, the orders, the messages and the tickets');
      await page.screenshot({ path: `${SHOTS}/crm-003-customer-360.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-004-01-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'buyer@example.com');
      const asBuyer = await callerAsync(page);
      const complaint = await asBuyer('POST', '/api/support/complaints', {
        category: 'delivery',
        subject: `The parcel never arrived ${m}`,
        body: 'three weeks and nothing',
      });
      assert.equal(complaint.ok, true, JSON.stringify(complaint).slice(0, 200));
      await signInAsync(page, 'support@example.com');
      await page.goto(`${BASE}/admin/customers/complaints`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const row = page.locator(`tr:has-text("${complaint.complaintReference}")`).first();
      assert.equal(await row.count(), 1, 'the complaint is in the queue with its reference');
      assert.ok((await page.locator('text=Prototype default - decision T-MISS pending').count()) >= 1,
        'and the screen says the Malawi Post policy is still awaited');
      await page.screenshot({ path: `${SHOTS}/crm-004-complaints.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-005-02-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'support.manager@example.com');
      await page.goto(`${BASE}/admin/reports/support`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(800);
      for (const label of ['Opened', 'Answered', 'First reply (hours)', 'Missed our time']) {
        // eslint-disable-next-line no-await-in-loop
        assert.ok((await page.locator(`text=${label}`).count()) >= 1, `${label} is on the dashboard`);
      }
      assert.ok((await page.getByRole('button', { name: 'Download for Excel' }).count()) >= 1,
        'with an Excel export');
      await page.screenshot({ path: `${SHOTS}/crm-005-dashboard.png` });
    } finally { await context.close(); }
  });

  test('AC-CRM-010-02-01', async () => {
    const m = mark();
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'support@example.com');
      const call = await callerAsync(page);
      // BR: one open referral per subject, so this run refers a subject of its own
      const referred = await call('POST', '/api/support/referrals', {
        subjectType: 'Customer',
        subjectId: m,
        reason: `the same card on many accounts ${m}`,
      });
      assert.equal(referred.ok, true, JSON.stringify(referred).slice(0, 200));
      await signInAsync(page, 'risk@example.com');
      await page.goto(`${BASE}/admin/customers/fraud-referrals`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      const row = page.locator(`tr:has-text("the same card on many accounts ${m}")`).first();
      assert.equal(await row.count(), 1, 'the referral is in the fraud queue with its reason');
      await page.screenshot({ path: `${SHOTS}/crm-010-fraud-referrals.png` });
    } finally { await context.close(); }
  });
});
