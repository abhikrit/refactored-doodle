// Browser tests for letting a seller in, named by AC ID.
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

/** Calls the prototype's own API from the browser, as whoever is signed in there. */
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

/** The client switches the marketplace and the seller terms on, as its pack does. */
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

const stamp = () => String(Date.now()).slice(-7) + Math.floor(Math.random() * 90 + 10);

/**
 * An applicant with an account of their own, who has applied and accepted the terms - which is
 * what the native vendor record and the application both hang on.
 */
async function applicantAsync({ tierId = null } = {}) {
  const mark = stamp();
  const seller = await contextAsync({ width: 1200 });
  const call = await callerAsync(seller.page);
  await seller.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const registered = await call('POST', '/api/identity/register', {
    email: `selb-ui-${mark}@example.com`,
    password: 'Prototype-2026',
    firstName: 'Applicant',
    lastName: 'Seller',
    phone: `+26599${mark.slice(-6)}`,
    policyAccepted: true,
  });
  assert.equal(registered.ok, true, registered.message ?? 'the applicant has an account');
  const applied = await call('POST', '/api/sellers/apply', {
    name: `Verified Crafts ${mark}`, termsAccepted: true,
  });
  assert.equal(applied.ok, true, applied.message ?? JSON.stringify(applied.warnings ?? {}));
  return {
    ...seller,
    mark,
    email: `selb-ui-${mark}@example.com`,
    vendorId: applied.vendor.id,
    name: applied.vendor.name,
    tierId,
  };
}

/** The tier a seller is let in at, with what it allows. */
async function tierAsync(page, { name, rank, limits = {}, requiredChecks = [] }) {
  const call = await callerAsync(page);
  const saved = await call('POST', '/api/sellers/admin/tiers', {
    name, rank, limits, requiredChecks,
  });
  assert.equal(saved.ok, true, saved.message ?? 'the tier is configured');
  return saved.tier;
}

/**
 * Takes an application all the way through, as the screens do: an administrator sends it to the
 * queue, and the reviewer - who is not the person who sent it there - takes it and decides.
 */
async function approveAsync(reviewerPage, vendorId, tierId = null) {
  const call = await callerAsync(reviewerPage);
  if (tierId) {
    const assigned = await call('POST', `/api/sellers/admin/applications/${vendorId}/type-and-tier`, { tierId });
    assert.equal(assigned.ok, true, assigned.message ?? 'the tier is assigned by the reviewer');
  }
  const admin = await contextAsync();
  await signInAsync(admin.page, 'admin@example.com');
  const asAdmin = await callerAsync(admin.page);
  const queued = await asAdmin('POST', `/api/sellers/admin/applications/${vendorId}/submit-to-queue`, {});
  await admin.context.close();

  await call('POST', `/api/sellers/admin/applications/${vendorId}/take`, {});
  const decided = await call('POST', `/api/admin-console/approvals/items/${queued.approvalItemId}/decide`, {
    decision: 'approve', note: 'the papers are in order',
  });
  return { queued, decided };
}

/* ====================================================== SEL-003 in the browser ========= */

describe('PRD-SEL-003 the verification queue, in the browser', { skip }, () => {
  test('AC-SEL-003-01-01', async () => {
    // "a reviewer takes it from that queue ... it becomes Under Review and the assigned reviewer
    //  is recorded on the application"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    const tier = await tierAsync(admin.page, {
      name: `Screen tier ${stamp()}`, rank: 11, limits: { maxActiveListings: 25 },
    });
    await admin.context.close();

    const applicant = await applicantAsync();
    await applicant.context.close();

    const { context, page } = await contextAsync();
    await signInAsync(page, 'compliance@example.com');
    await page.goto(`${BASE}/admin/customers/seller-verification`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Seller verification/);
    assert.match(body, new RegExp(applicant.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the application is in the queue');
    await page.screenshot({ path: `${SHOTS}/sel-003-verification-queue.png`, fullPage: true });

    await page.getByRole('row', { name: new RegExp(applicant.mark) }).getByRole('button', { name: 'Open' }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /nobody has taken it yet/, 'no reviewer yet');

    await page.getByLabel('Tier', { exact: false }).first().selectOption(String(tier.id));
    await page.getByRole('button', { name: 'Save type and tier' }).click();
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Send to the queue' }).click();
    await page.waitForTimeout(800);
    body = await page.locator('main').innerText();
    assert.match(body, /queue/, 'the item went to a queue');

    await page.getByRole('button', { name: 'Take for review' }).click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /compliance@example.com/, 'the reviewer is recorded on the application');
    assert.match(body, /Under Review/);
    await page.screenshot({ path: `${SHOTS}/sel-003-application-detail.png`, fullPage: true });
    await context.close();
  });

  test('AC-SEL-003-01-02', async () => {
    // "every required document is Accepted, the terms are accepted and the block-list check passes
    //  ... the application becomes Approved; SEL sets Vendor.Active = true"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    const tier = await tierAsync(admin.page, { name: `Let in ${stamp()}`, rank: 12 });
    await admin.context.close();

    const applicant = await applicantAsync();
    await applicant.context.close();

    const { context, page } = await contextAsync();
    await signInAsync(page, 'compliance@example.com');
    const taken = await approveAsync(page, applicant.vendorId, tier.id);
    assert.ok(taken.queued.approvalItemId, 'the application reached the approvals queue');
    assert.equal(taken.decided.ok, true, taken.decided.message ?? 'the decision was recorded');

    await page.goto(`${BASE}/admin/customers/seller-verification`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const row = page.getByRole('row', { name: new RegExp(applicant.mark) });
    const text = await row.innerText();
    assert.match(text, /Approved/, 'the application is approved');
    assert.match(text, /yes/, 'and the seller is selling');
    await page.screenshot({ path: `${SHOTS}/sel-003-approved.png`, fullPage: true });

    await row.getByRole('button', { name: 'Open' }).click();
    await page.waitForTimeout(700);
    const body = await page.locator('main').innerText();
    assert.match(body, /Suspend/, 'and from here it leaves only by suspension');
    await context.close();
  });

  test('AC-SEL-003-02-01', async () => {
    // "tiers T1 and T2 exist with different required document types, checks and limits"
    const mark = stamp();
    const { context, page } = await contextAsync();
    await signInAsync(page, 'admin@example.com');
    await page.goto(`${BASE}/admin/configuration/seller-tiers`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Seller tiers and types/);
    assert.match(body, /applies to the decisions taken from then on/i,
      'a change applies from then on, not to sellers already approved');

    await page.getByLabel('Name', { exact: false }).first().fill(`Browser tier ${mark}`);
    await page.getByLabel('Rank', { exact: false }).first().fill('21');
    await page.getByLabel('Checks it requires').selectOption(['national-id']);
    await page.getByLabel('Most active listings').fill('7');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, new RegExp(`Browser tier ${mark}`), 'the tier is listed');
    assert.match(body, /national-id/, 'with the check it requires');
    assert.match(body, /maxActiveListings: 7/, 'and what it allows');
    await page.screenshot({ path: `${SHOTS}/sel-003-tiers.png`, fullPage: true });
    await context.close();
  });

  test('AC-SEL-003-03-01', async () => {
    // "the verification page shows the current tier, what it allows, what the next tier needs and
    //  a button to request an upgrade"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    const t1 = await tierAsync(admin.page, {
      name: `Starter ${stamp()}`, rank: 31, limits: { maxActiveListings: 10 },
    });
    await tierAsync(admin.page, {
      name: `Trusted ${stamp()}`,
      rank: 32,
      limits: { maxActiveListings: 500 },
      requiredChecks: ['tax-number'],
    });
    await admin.context.close();

    const applicant = await applicantAsync();
    const compliance = await contextAsync();
    await signInAsync(compliance.page, 'compliance@example.com');
    const decided = await approveAsync(compliance.page, applicant.vendorId, t1.id);
    assert.equal(decided.decided.ok, true, 'the seller is approved');
    await compliance.context.close();

    const page = applicant.page;
    await signInAsync(page, applicant.email, 'Prototype-2026');
    await page.goto(`${BASE}/account/seller/verification`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Verification and tier/);
    assert.match(body, /maxActiveListings: 10/, 'what this tier allows');
    assert.match(body, /The next tier/, 'and what the next one is');
    assert.match(body, /tax-number/, 'with what it would need');
    await page.screenshot({ path: `${SHOTS}/sel-003-my-verification.png`, fullPage: true });

    await page.getByLabel('Anything you would like them to know').fill('we have the tax certificate now');
    await page.getByRole('button', { name: 'Send it' }).click();
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /compliance will look at it/i);
    assert.match(body, /Upgrade/, 'the request is listed');
    assert.match(body, /Open/, 'and it is open');
    await page.screenshot({ path: `${SHOTS}/sel-003-upgrade-asked.png`, fullPage: true });
    await applicant.context.close();

    const reviewer = await contextAsync();
    await signInAsync(reviewer.page, 'compliance@example.com');
    await reviewer.page.goto(`${BASE}/admin/customers/seller-verification`, { waitUntil: 'networkidle' });
    await reviewer.page.waitForTimeout(900);
    const queue = await reviewer.page.locator('main').innerText();
    assert.match(queue, /Upgrades and appeals/);
    assert.match(queue, /Upgrade/, 'the seller s request is in the compliance queue');
    await reviewer.page.screenshot({ path: `${SHOTS}/sel-003-requests-queue.png`, fullPage: true });
    await reviewer.context.close();
  });
});

/* ====================================================== SEL-004 in the browser ========= */

describe('PRD-SEL-004 the checks against official sources, in the browser', { skip }, () => {
  test('AC-SEL-004-01-01', async () => {
    // "SEL calls IC-IAM-02 Verify and stores the result with the adapter reference, matched fields
    //  and time"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    await admin.context.close();

    const applicant = await applicantAsync();
    await applicant.context.close();

    const { context, page } = await contextAsync();
    await signInAsync(page, 'compliance@example.com');
    await page.goto(`${BASE}/admin/customers/seller-verification`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.getByRole('row', { name: new RegExp(applicant.mark) }).getByRole('button', { name: 'Open' }).click();
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Checks against official sources/);
    assert.match(body, /owns the adapters/, 'the adapters belong to the identity module, not to this one');

    await page.getByLabel('Country').selectOption('MW');
    await page.getByLabel('Which check').selectOption('national-id');
    await page.getByLabel('Identifier').fill('MW-5512-9087');
    await page.getByLabel('Name to compare').fill(applicant.name);
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.waitForTimeout(1200);
    body = await page.locator('main').innerText();
    assert.match(body, /The source answered/, 'the answer came back');
    assert.match(body, /national-id/, 'and is stored against the seller');
    assert.match(body, /\d{2}\/\d{2}\/\d{4}/, 'with the time it was asked');
    await page.screenshot({ path: `${SHOTS}/sel-004-checks.png`, fullPage: true });
    await context.close();
  });
});

/* ====================================================== SEL-005 in the browser ========= */

describe('PRD-SEL-005 the payout accounts, in the browser', { skip }, () => {
  test('AC-SEL-005-03-01', async () => {
    // "when the seller changes its details, then a change record is created, the account becomes
    //  ChangePending and SEL submits an approval item to ADM-006; payouts continue to the current
    //  details"
    const admin = await contextAsync();
    await signInAsync(admin.page, 'admin@example.com');
    await marketplaceOnAsync(admin.page);
    const tier = await tierAsync(admin.page, { name: `Paid ${stamp()}`, rank: 41 });
    await admin.context.close();

    const applicant = await applicantAsync();
    const compliance = await contextAsync();
    await signInAsync(compliance.page, 'compliance@example.com');
    await approveAsync(compliance.page, applicant.vendorId, tier.id);
    await compliance.context.close();

    const page = applicant.page;
    await signInAsync(page, applicant.email, 'Prototype-2026');
    await page.goto(`${BASE}/account/seller/payout-accounts`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    let body = await page.locator('main').innerText();
    assert.match(body, /Payout accounts/);
    assert.match(body, /You have not given us an account yet/);

    await page.getByLabel('Provider', { exact: false }).fill('TNM Mpamba');
    await page.getByLabel('Account number').fill('265991234567');
    await page.getByLabel('The name on the account').fill('Applicant Seller');
    await page.getByRole('button', { name: 'Add it' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /\*+4567/, 'only the last digits are shown');
    assert.equal(/265991234567/.test(body), false, 'the number itself never reaches the page');
    assert.match(body, /PendingVerification/, 'a new account is checked before anything is paid to it');
    await page.screenshot({ path: `${SHOTS}/sel-005-my-payout-accounts.png`, fullPage: true });

    // finance checks it, and then the seller asks to change it
    const finance = await contextAsync();
    await signInAsync(finance.page, 'finance@example.com');
    await finance.page.goto(`${BASE}/admin/customers/payout-account-approvals`, { waitUntil: 'networkidle' });
    await finance.page.waitForTimeout(900);
    let adminBody = await finance.page.locator('main').innerText();
    assert.match(adminBody, /Payout account approvals/);
    await finance.page.getByLabel('Seller').selectOption({ label: applicant.name });
    await finance.page.waitForTimeout(900);
    adminBody = await finance.page.locator('main').innerText();
    // the people who approve payout changes are the ones allowed to see the number itself
    assert.match(adminBody, /265991234567/, 'the approver may compare the number');
    assert.match(adminBody, /PendingVerification/);
    const accountRow = finance.page.getByRole('row', { name: /4567/ });
    // the way an account is checked is a setting with no default in the source, so it is chosen here
    await accountRow.locator('select').selectOption('FinanceConfirmation');
    await accountRow.getByPlaceholder('evidence').fill('the seller showed the handset');
    await accountRow.getByRole('button', { name: 'Check it' }).click();
    await finance.page.waitForTimeout(1200);
    adminBody = await finance.page.locator('main').innerText();
    assert.match(adminBody, /The account is Verified/, 'the account is checked');
    await finance.page.screenshot({ path: `${SHOTS}/sel-005-admin-payout-accounts.png`, fullPage: true });

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    body = await page.locator('main').innerText();
    assert.match(body, /Verified/, 'the seller sees it is checked');
    await page.getByRole('row', { name: /4567/ }).getByPlaceholder('new account number').fill('265990000111');
    await page.getByRole('row', { name: /4567/ }).getByRole('button', { name: 'Change it' }).click();
    await page.waitForTimeout(1000);
    body = await page.locator('main').innerText();
    assert.match(body, /waiting for approval/i, 'the change waits for someone else');
    assert.match(body, /ChangePending/);
    await page.screenshot({ path: `${SHOTS}/sel-005-change-asked.png`, fullPage: true });
    await applicant.context.close();

    await finance.page.reload({ waitUntil: 'networkidle' });
    await finance.page.waitForTimeout(900);
    adminBody = await finance.page.locator('main').innerText();
    assert.match(adminBody, /Changes waiting/);
    assert.match(adminBody, /\*+0111/, 'the admin sees what was asked for, masked');
    assert.match(adminBody, /approvals queue/, 'and the decision is taken there, by someone else');
    await finance.page.screenshot({ path: `${SHOTS}/sel-005-change-waiting.png`, fullPage: true });
    await finance.context.close();
  });
});
