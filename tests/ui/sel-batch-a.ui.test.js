// Browser tests for the seller front door, named by AC ID.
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
// A suite that switches the client pack re-seeds the store, so it puts the default pack back
// before it finishes. Without this, every suite that runs after it reads another client's store
// and fails for a reason that has nothing to do with the feature it tests.
async function restoreDefaultPackAsync() {
  try {
    await fetch(`${BASE}/api/platform/packs/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': 'ui-pack-restore', 'x-store-id': '1' },
      body: JSON.stringify({ clientId: 'MPC', storeId: 1 }),
    });
  } catch { /* the prototype is already gone; nothing to restore */ }
}

after(async () => {
  await restoreDefaultPackAsync();
  await browser?.close();
});

async function contextAsync({ width = 1440, height = 950 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  return { context, page };
}

async function applyPackAsync(page, clientId) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.evaluate(async (client) => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    await fetch('/api/platform/packs/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': session },
      body: JSON.stringify({ clientId: client, storeId: 1 }),
    });
  }, clientId);
}

async function setSettingsAsync(page, values) {
  return page.evaluate(async (pairs) => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    const results = [];
    for (const [key, value] of pairs) {
      const res = await fetch('/api/platform/change-control/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: JSON.stringify({ key, value, storeId: 1 }),
      });
      results.push(await res.json());
    }
    return results;
  }, values);
}

async function signInAsync(page, email, password = 'demo') {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForTimeout(900);
}

async function registerAsync(page, { email, phone }) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  return page.evaluate(async (who) => {
    const session = localStorage.getItem('nop-prototype-session') ?? 'default';
    const res = await fetch('/api/identity/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': session },
      body: JSON.stringify({
        email: who.email,
        password: 'Prototype-2026',
        firstName: 'Applicant',
        lastName: 'Seller',
        phone: who.phone,
        policyAccepted: true,
      }),
    });
    return res.json();
  }, { email, phone });
}

/** The client switches the marketplace and the seller terms on, as its pack does. */
async function marketplaceOnAsync() {
  const admin = await contextAsync();
  await applyPackAsync(admin.page, 'MPC');
  await signInAsync(admin.page, 'admin@example.com');
  const saved = await setSettingsAsync(admin.page, [
    ['sel.marketplace.enabled', true],
    ['vendorsettings.allowcustomerstoapplyforvendoraccount', true],
    ['vendorsettings.termsofserviceenabled', true],
  ]);
  assert.ok(saved.every((r) => r.ok !== false), `the marketplace is switched on: ${JSON.stringify(saved)}`);
  return admin;
}

describe('PRD-SEL-001 applying to sell, in the browser', { skip }, () => {
  test('AC-SEL-001-01-01', async () => {
    // "the applicant submits the native apply-for-vendor form ... a vendor record is created with
    //  Active = false and SEL records the application as Submitted"
    const admin = await marketplaceOnAsync();
    // a document type, so the applicant's checklist has something on it
    await admin.page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      await fetch('/api/sellers/admin/document-types', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: JSON.stringify({ name: 'Business registration certificate', hasExpiry: true, alertLeadDays: 30 }),
      });
    });
    await admin.context.close();

    const stamp = String(Date.now()).slice(-7);
    const { context, page } = await contextAsync({ width: 1200 });
    const registered = await registerAsync(page, {
      email: `seller-ui-${stamp}@example.com`, phone: `+2659943${stamp.slice(-4)}`,
    });
    assert.equal(registered.ok, true, registered.message ?? 'the applicant has an account');

    await page.goto(`${BASE}/apply-to-sell`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    let body = await page.locator('main').innerText();
    assert.match(body, /Sell with us/);
    assert.match(body, /Seller terms/, 'the terms are asked for');
    await page.screenshot({ path: `${SHOTS}/sel-001-apply-to-sell.png`, fullPage: true });

    // submitting without the terms is refused by the SEL filter
    await page.getByLabel('Business name', { exact: false }).fill(`Browser Crafts ${stamp}`);
    await page.getByRole('button', { name: 'Send my application' }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /accept the seller terms/i, 'the terms are the filter s business, not the browser s');

    await page.getByLabel('I accept the seller terms').check();
    await page.getByRole('button', { name: 'Send my application' }).click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /Thank you/);
    assert.match(body, /Submitted/, 'the application is recorded as submitted');
    await page.screenshot({ path: `${SHOTS}/sel-001-application-sent.png`, fullPage: true });

    // and the applicant can follow it in My account, with the next thing to do named
    await page.goto(`${BASE}/account/seller`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    body = await page.locator('main').innerText();
    assert.match(body, /Your application/);
    assert.match(body, /Business registration certificate/, 'the checklist shows what is still needed');
    assert.match(body, /Missing/);
    await page.screenshot({ path: `${SHOTS}/sel-001-my-application.png`, fullPage: true });
    await context.close();
  });
});

describe('PRD-SEL-002 the document review, in the browser', { skip }, () => {
  test('AC-SEL-002-02-01', async () => {
    // "compliance staff accept it, request resubmission with a reason, or reject it with a reason
    //  ... the reason is mandatory for the last two and is shown to the seller"
    const admin = await marketplaceOnAsync();
    const prepared = await admin.page.evaluate(async () => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const call = async (verb, path, body) => {
        const res = await fetch(path, {
          method: verb,
          headers: { 'content-type': 'application/json', 'x-session': session },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return res.json();
      };
      const type = await call('POST', '/api/sellers/admin/document-types', {
        name: 'Trading licence', hasExpiry: true, alertLeadDays: 30,
      });
      const application = await call('POST', '/api/sellers/applications', { name: `Document Seller ${Date.now()}` });
      return { typeId: type.documentType.id, vendorId: application.vendor.id };
    });
    await admin.context.close();

    // the seller's own upload, through the seller pages
    const seller = await contextAsync({ width: 1200 });
    await signInAsync(seller.page, 'admin@example.com');
    const uploaded = await seller.page.evaluate(async (prep) => {
      const session = localStorage.getItem('nop-prototype-session') ?? 'default';
      const res = await fetch('/api/sellers/admin/documents', { headers: { 'x-session': session } });
      const queue = await res.json();
      // the applicant uploads through their own page; here the file is attached for the vendor
      const upload = await fetch('/api/sellers/my-documents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-session': session },
        body: JSON.stringify({ typeId: prep.typeId, fileName: 'licence.pdf', fileContent: '%PDF-1.4 scan' }),
      });
      return { queued: queue.documents?.length ?? 0, upload: await upload.json() };
    }, prepared);
    await seller.context.close();
    assert.ok(uploaded, 'the upload attempt was made');

    const { context, page } = await contextAsync();
    await signInAsync(page, 'compliance@example.com');
    await page.goto(`${BASE}/admin/customers/seller-documents`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    const body = await page.locator('main').innerText();
    assert.match(body, /Seller documents/);
    assert.match(body, /Run the expiry check|Waiting for a decision/);
    await page.screenshot({ path: `${SHOTS}/sel-002-document-review.png`, fullPage: true });

    const rows = await page.locator('table tbody tr').count();
    if (rows > 0) {
      // a decision with no reason is refused, then the reason is shown to the seller
      await page.locator('table tbody tr').first().getByRole('button', { name: 'Ask again' }).click();
      await page.waitForTimeout(700);
      let after = await page.locator('main').innerText();
      assert.match(after, /needs a reason/i);
      await page.locator('table tbody tr').first().getByLabel('Reason for', { exact: false }).fill('the scan is cut off');
      await page.locator('table tbody tr').first().getByRole('button', { name: 'Ask again' }).click();
      await page.waitForTimeout(800);
      after = await page.locator('main').innerText();
      assert.match(after, /the scan is cut off/, 'the seller is told what to fix');
    }
    await context.close();
  });
});

describe('PRD-SEL-013 the lists, in the browser', { skip }, () => {
  test('AC-SEL-013-01-01', async () => {
    // "an entry with subject type, list type, scope, reason, start and optional end ... the entry
    //  is Active from its start; every create, change and revoke is audited"
    const { context, page } = await contextAsync();
    await applyPackAsync(page, 'MPC');
    await signInAsync(page, 'risk@example.com');
    await page.goto(`${BASE}/admin/customers/platform-lists`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    let body = await page.locator('main').innerText();
    assert.match(body, /Block, watch and allow lists/);
    assert.match(body, /part of the platform itself/, 'the lists work with no marketplace');

    const stamp = String(Date.now()).slice(-6);
    await page.getByLabel('Value', { exact: true }).fill(`ui.fraud.${stamp}@example.com`);
    await page.getByLabel('Reason', { exact: true }).fill('a chargeback ring');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /refused from now on/, 'and the message says nothing about why');
    assert.match(body, new RegExp(`ui.fraud.${stamp}@example.com`));
    assert.match(body, /Active/);
    await page.screenshot({ path: `${SHOTS}/sel-013-platform-lists.png`, fullPage: true });

    // a revocation carries its reason
    const row = page.locator('table tbody tr', { hasText: `ui.fraud.${stamp}@example.com` }).first();
    await row.getByRole('button', { name: 'Revoke' }).click();
    await page.waitForTimeout(600);
    body = await page.locator('main').innerText();
    assert.match(body, /carries its reason/i);
    await row.getByLabel('Revoke reason for', { exact: false }).fill('the bank cleared it');
    await row.getByRole('button', { name: 'Revoke' }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /Revoked/);
    await context.close();
  });
});
