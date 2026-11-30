// Browser tests for being on the marketplace, named by AC ID.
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

async function marketplaceOnAsync(page) {
  const call = await callerAsync(page);
  for (const [key, value] of [
    ['sel.marketplace.enabled', true],
    ['vendorsettings.allowcustomerstoapplyforvendoraccount', true],
    ['vendorsettings.termsofserviceenabled', true],
  ]) {
    const saved = await call('POST', '/api/platform/change-control/settings', { key, value, storeId: 1 });
    assert.ok(saved.ok !== false, `the marketplace is switched on: ${JSON.stringify(saved)}`);
  }
}

/** An applicant with an account of its own, which has applied and accepted the terms. */
async function applicantAsync() {
  const mark = stamp();
  const seller = await contextAsync({ width: 1200 });
  const call = await callerAsync(seller.page);
  await seller.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const registered = await call('POST', '/api/identity/register', {
    email: `selcui-${mark}@example.com`,
    password: 'Prototype-2026',
    firstName: 'Portal',
    lastName: 'Seller',
    phone: `+26588${mark.slice(-6)}`,
    policyAccepted: true,
  });
  assert.equal(registered.ok, true, registered.message ?? 'the applicant has an account');
  const applied = await call('POST', '/api/sellers/apply', {
    name: `Portal Crafts ${mark}`, termsAccepted: true,
  });
  assert.equal(applied.ok, true, applied.message ?? JSON.stringify(applied.warnings ?? {}));

  // whatever documents this shop asks for, the applicant sends them in - otherwise the approval
  // below is blocked, which is the point of AC-SEL-003-01-03 and not what these tests are about
  const checklist = await call('GET', '/api/sellers/my-documents');
  const uploaded = [];
  for (const requirement of checklist.requirements ?? []) {
    if (requirement.status === 'Accepted') continue;
    // eslint-disable-next-line no-await-in-loop
    const res = await call('POST', '/api/sellers/my-documents', {
      typeId: requirement.typeId,
      fileName: 'document.pdf',
      contentType: 'application/pdf',
      fileContent: '%PDF-1.4 a scan of the document',
      expiresOn: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
    });
    if (res.ok === true) uploaded.push(res.document.id);
  }
  return {
    ...seller,
    mark,
    email: `selcui-${mark}@example.com`,
    vendorId: applied.vendor.id,
    name: applied.vendor.name,
    documentIds: uploaded,
  };
}

/** Approved the way the screens do it: an administrator queues it, the reviewer decides. */
async function approveAsync(reviewerPage, vendorId, documentIds = []) {
  const review = await callerAsync(reviewerPage);
  for (const documentId of documentIds) {
    // eslint-disable-next-line no-await-in-loop
    await review('POST', `/api/sellers/admin/documents/${documentId}/review`, { decision: 'accept' });
  }
  const admin = await contextAsync();
  await signInAsync(admin.page, 'admin@example.com');
  const asAdmin = await callerAsync(admin.page);
  const queued = await asAdmin('POST', `/api/sellers/admin/applications/${vendorId}/submit-to-queue`, {});
  await admin.context.close();
  const call = await callerAsync(reviewerPage);
  await call('POST', `/api/sellers/admin/applications/${vendorId}/take`, {});
  const decided = await call('POST', `/api/admin-console/approvals/items/${queued.approvalItemId}/decide`, {
    decision: 'approve', note: 'the papers are in order',
  });
  assert.equal(decided.ok, true, decided.message ?? 'the seller is approved');
  return decided;
}

/* ====================================================== SEL-007 in the browser ======== */

describe('PRD-SEL-007 the marketplace rules, in the browser', { skip }, () => {
  test('AC-SEL-007-01-01', async () => {
    // "the rules are saved and published ... the SEL rules are versioned and the rule summary page
    //  shows the published SEL version together with the CAT-021 prohibited list and the CAT-002
    //  mandatory fields"
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/marketplace-rules`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Marketplace rules/);
    assert.match(body, /PRD-CAT-021 owns/, 'the prohibited list belongs to the catalogue module');
    assert.match(body, /Name/, 'and the mandatory fields come from the product record');
    assert.match(body, /PRD-ORD-011 defines the delivery service levels/);
    await page.screenshot({ path: `${SHOTS}/sel-007-rules.png`, fullPage: true });

    await page.getByLabel('Pictures at least').fill('2');
    await page.getByRole('button', { name: 'Save the rule' }).click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /how many pictures a listing must have/, 'the rule is listed');
    assert.match(body, /minimum: 2/);

    await page.getByRole('button', { name: 'Publish the rules' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /Published as version \d+/, 'each publish is a version');
    await page.screenshot({ path: `${SHOTS}/sel-007-published.png`, fullPage: true });

    // and the sellers' own page shows that version
    const call = await callerAsync(page);
    const summary = await call('GET', '/api/sellers/rules');
    assert.ok(summary.publishedVersion >= 1);
    assert.equal(summary.visibleTo, 'Vendors (topic)');

    // a marketplace rule is shop-wide: this test switches its own rule off again and publishes,
    // so the shop is as it was for everything that runs after it
    const rules = await call('GET', '/api/sellers/admin/rules');
    for (const rule of rules.rules ?? rules ?? []) {
      if (rule.isActive !== true) continue;
      // eslint-disable-next-line no-await-in-loop
      await call('POST', '/api/sellers/admin/rules', { ...rule, isActive: false });
    }
    await call('POST', '/api/sellers/admin/rules/publish', {});
    await context.close();
  });
});

/* ====================================================== SEL-008 in the browser ======== */

describe('PRD-SEL-008 the checklist, in the browser', { skip }, () => {
  test('AC-SEL-008-01-01', async () => {
    // "the checklist shows each item with done or open ... open items link to the page that
    //  completes them"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    const call = await callerAsync(admin.page);
    await call('POST', '/api/sellers/admin/document-types', {
      name: `Checklist certificate ${stamp()}`, hasExpiry: true, alertLeadDays: 30,
    });
    await admin.context.close();

    const applicant = await applicantAsync();
    await signInAsync(applicant.page, applicant.email, 'Prototype-2026');
    await applicant.page.goto(`${BASE}/account/seller`, { waitUntil: 'networkidle' });
    await applicant.page.waitForTimeout(900);
    const body = await applicant.page.locator('main').innerText();
    assert.match(body, /What is left to do/);
    assert.match(body, /your documents/);
    assert.match(body, /where we pay you/);
    assert.match(body, /to do/);
    assert.match(body, /Go there/, 'and each open item has a way to finish it');
    await applicant.page.screenshot({ path: `${SHOTS}/sel-008-checklist.png`, fullPage: true });
    await applicant.context.close();
  });
});

/* ====================================================== SEL-009 in the browser ======== */

describe('PRD-SEL-009 the seller\'s own staff, in the browser', { skip }, () => {
  test('AC-SEL-009-01-02', async () => {
    // "a staff user with profile Orders only ... the product page is refused with
    //  Sel.StaffActionDenied; order pages work"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    await admin.page.goto(`${BASE}/admin/configuration/seller-staff`, { waitUntil: 'networkidle' });
    await admin.page.waitForTimeout(900);
    let adminBody = await admin.page.locator('main').innerText();
    assert.match(adminBody, /Seller staff and fulfilment/);
    await admin.page.getByLabel('Name', { exact: false }).first().fill(`Orders only ${mark}`);
    await admin.page.getByLabel('What it allows').selectOption(['Orders.OrdersView', 'Orders.OrdersCreateEditDelete']);
    await admin.page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await admin.page.waitForTimeout(900);
    adminBody = await admin.page.locator('main').innerText();
    assert.match(adminBody, new RegExp(`Orders only ${mark}`), 'the profile is listed');
    assert.match(adminBody, /Orders.OrdersView/);
    await admin.page.screenshot({ path: `${SHOTS}/sel-009-profiles.png`, fullPage: true });

    const applicant = await applicantAsync();
    const compliance = await contextAsync();
    await signInAsync(compliance.page, 'compliance@example.com');
    await approveAsync(compliance.page, applicant.vendorId, applicant.documentIds);
    await compliance.context.close();

    // the seller invites someone from its own page
    await signInAsync(applicant.page, applicant.email, 'Prototype-2026');
    await applicant.page.goto(`${BASE}/account/seller/staff`, { waitUntil: 'networkidle' });
    await applicant.page.waitForTimeout(900);
    let body = await applicant.page.locator('main').innerText();
    assert.match(body, /Who works on your account/);
    await applicant.page.getByLabel('Their e-mail address').fill(`selcui-staff-${mark}@example.com`);
    await applicant.page.getByLabel('What they may do').selectOption({ label: `Orders only ${mark}` });
    await applicant.page.getByRole('button', { name: 'Send the invitation' }).click();
    await applicant.page.waitForTimeout(900);
    body = await applicant.page.locator('main').innerText();
    assert.match(body, /Invitation sent/);
    assert.match(body, /Invited/);
    await applicant.page.screenshot({ path: `${SHOTS}/sel-009-staff.png`, fullPage: true });

    // the staff user accepts, and then the limits apply
    const staff = await contextAsync({ width: 1200 });
    const staffCall = await callerAsync(staff.page);
    await staff.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await staffCall('POST', '/api/identity/register', {
      email: `selcui-staff-${mark}@example.com`,
      password: 'Prototype-2026',
      firstName: 'Staff',
      lastName: 'Member',
      phone: `+26587${mark.slice(-6)}`,
      policyAccepted: true,
    });
    const invitations = await staffCall('GET', '/api/sellers/staff-invitations');
    assert.equal(invitations.invitations.length, 1, 'the invitation is waiting for them');
    const accepted = await staffCall('POST', `/api/sellers/staff-invitations/${invitations.invitations[0].id}/accept`, {});
    assert.equal(accepted.ok, true, accepted.message);
    const access = await staffCall('GET', '/api/sellers/my-staff-access?target=Admin%20ProductController.Edit');
    assert.equal(access.gate.allowed, false, 'the product pages are not in this profile');
    assert.equal(access.gate.messageKey, 'Sel.StaffActionDenied');
    const orders = await staffCall('GET', '/api/sellers/my-staff-access?target=Admin%20OrderController.Edit');
    assert.equal(orders.gate.allowed, true, 'the order pages are');
    await staff.context.close();
    await applicant.context.close();
    await admin.context.close();
  });
});

/* ====================================================== SEL-018 in the browser ======== */

describe('PRD-SEL-018 locations and fulfilment, in the browser', { skip }, () => {
  test('AC-SEL-018-02-01', async () => {
    // "the client has marked a fulfilment service available for the seller's location area ... the
    //  opt-in is recorded with date and service"
    const mark = stamp();
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    await admin.page.goto(`${BASE}/admin/configuration/seller-staff`, { waitUntil: 'networkidle' });
    await admin.page.waitForTimeout(900);
    await admin.page.getByLabel('Code').fill(`MP-${mark}`);
    await admin.page.getByLabel('Service name').fill('Malawi Post collection');
    await admin.page.getByLabel('Areas').fill(`Zomba ${mark}`);
    await admin.page.getByRole('button', { name: 'Add', exact: true }).last().click();
    await admin.page.waitForTimeout(900);
    const adminBody = await admin.page.locator('main').innerText();
    assert.match(adminBody, /Malawi Post collection/, 'the service is marked available');
    await admin.page.screenshot({ path: `${SHOTS}/sel-018-services.png`, fullPage: true });
    await admin.context.close();

    const applicant = await applicantAsync();
    const compliance = await contextAsync();
    await signInAsync(compliance.page, 'compliance@example.com');
    await approveAsync(compliance.page, applicant.vendorId, applicant.documentIds);
    await compliance.context.close();

    await signInAsync(applicant.page, applicant.email, 'Prototype-2026');
    const page = applicant.page;
    await page.goto(`${BASE}/account/seller/locations`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Where you work from/);
    assert.match(body, /No fulfilment service is available/, 'nothing is offered before a location is given');

    await page.getByLabel('City').fill(`Zomba ${mark}`);
    await page.getByLabel('Country').fill('Malawi');
    await page.getByLabel('Collection').selectOption('pickup');
    await page.getByRole('button', { name: 'Add it' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Zomba ${mark}`), 'the location is listed');
    assert.match(body, /Malawi Post collection/, 'and now the service covering it is offered');
    await page.screenshot({ path: `${SHOTS}/sel-018-locations.png`, fullPage: true });

    await page.getByRole('button', { name: 'Opt in' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /you have opted in/);
    await page.screenshot({ path: `${SHOTS}/sel-018-opted-in.png`, fullPage: true });
    await applicant.context.close();
  });
});

/* ====================================================== SEL-019 in the browser ======== */

describe('PRD-SEL-019 the seller is away, in the browser', { skip }, () => {
  test('AC-SEL-019-01-02', async () => {
    // "vacation is Active ... a customer opening the seller's vendor page sees a notice with the
    //  seller's message and the end date"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    await admin.context.close();

    const applicant = await applicantAsync();
    const compliance = await contextAsync();
    await signInAsync(compliance.page, 'compliance@example.com');
    await approveAsync(compliance.page, applicant.vendorId, applicant.documentIds);
    await compliance.context.close();

    await signInAsync(applicant.page, applicant.email, 'Prototype-2026');
    const page = applicant.page;
    await page.goto(`${BASE}/account/seller/vacation`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Book time away/);
    assert.match(body, /listings are paused while you are away/);

    const from = new Date(Date.now() - 3600000).toISOString().slice(0, 16);
    const until = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);
    await page.getByLabel('From').fill(from);
    await page.getByLabel('Until').fill(until);
    await page.getByLabel('What shoppers are told').fill('We are at a wedding and will post on Monday.');
    await page.getByRole('button', { name: 'Book it' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /Scheduled|You are away/);
    await page.screenshot({ path: `${SHOTS}/sel-019-vacation-booked.png`, fullPage: true });

    // the task is what starts it
    const compliance2 = await contextAsync();
    await signInAsync(compliance2.page, 'compliance@example.com');
    const call = await callerAsync(compliance2.page);
    const task = await call('POST', '/api/sellers/admin/vacations/run-task', {});
    assert.equal(task.ok, true);
    await compliance2.context.close();

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /You are away/);
    assert.match(body, /What shoppers see on your page/);
    await page.screenshot({ path: `${SHOTS}/sel-019-away.png`, fullPage: true });

    // and a shopper who opens the seller's page is told
    const shopper = await contextAsync({ width: 1200 });
    await shopper.page.goto(`${BASE}/vendor/${applicant.vendorId}`, { waitUntil: 'networkidle' });
    await shopper.page.waitForTimeout(900);
    const shopBody = await shopper.page.locator('main').innerText();
    assert.match(shopBody, /This seller is away/);
    assert.match(shopBody, /away until/);
    assert.match(shopBody, /wedding/, 'in the seller s own words');
    await shopper.page.screenshot({ path: `${SHOTS}/sel-019-vendor-page.png`, fullPage: true });
    await shopper.context.close();

    await page.getByRole('button', { name: 'I am back' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /Welcome back|still paused/);
    await applicant.context.close();
  });
});

/* ====================================================== SEL-024 in the browser ======== */

describe('PRD-SEL-024 keeping a seller off, in the browser', { skip }, () => {
  test('AC-SEL-024-01-01', async () => {
    // "compliance staff blacklist seller V with reason and period ... V is Suspended, listings are
    //  paused with reason SellerBlacklisted, and the identifiers of V are added as linked Block
    //  entries"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    await admin.context.close();

    const applicant = await applicantAsync();
    const compliance = await contextAsync();
    await signInAsync(compliance.page, 'compliance@example.com');
    await approveAsync(compliance.page, applicant.vendorId, applicant.documentIds);
    await compliance.context.close();
    await applicant.context.close();

    const { context, page } = await contextAsync();
    await signInAsync(page, 'risk@example.com');
    await page.goto(`${BASE}/admin/customers/seller-blacklist`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Seller blacklist/);
    assert.match(body, /follows its identifiers/);

    await page.getByLabel('Which seller').selectOption({ label: applicant.name });
    await page.getByLabel('Reason').fill('counterfeit goods, twice');
    await page.getByRole('button', { name: 'Blacklist this seller' }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, /the seller is suspended/, 'what it did is said plainly');
    assert.match(body, /identifier\(s\) followed/);
    assert.match(body, /Suspended/);
    await page.screenshot({ path: `${SHOTS}/sel-024-blacklisted.png`, fullPage: true });

    const rows = await page.getByRole('row', { name: new RegExp(applicant.name) }).count();
    assert.ok(rows >= 1, 'and the seller is on the list');

    // the same person cannot apply again
    const again = await contextAsync({ width: 1200 });
    await signInAsync(again.page, applicant.email, 'Prototype-2026');
    await again.page.goto(`${BASE}/apply-to-sell`, { waitUntil: 'networkidle' });
    await again.page.waitForTimeout(900);
    const applyBody = await again.page.locator('main').innerText();
    if (/Business name/i.test(applyBody)) {
      await again.page.getByLabel('Business name', { exact: false }).fill('A new name');
      const terms = again.page.getByLabel('I accept the seller terms');
      if (await terms.count() > 0) await terms.check();
      await again.page.getByRole('button', { name: 'Send my application' }).click();
      await again.page.waitForTimeout(1000);
      const after = await again.page.locator('main').innerText();
      assert.match(after, /cannot complete this request/i, 'and the message never says why');
      assert.equal(/counterfeit/.test(after), false);
      await again.page.screenshot({ path: `${SHOTS}/sel-024-blocked-application.png`, fullPage: true });
    }
    await again.context.close();
    await context.close();
  });
});
