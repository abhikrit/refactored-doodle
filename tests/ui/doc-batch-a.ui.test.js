// Browser tests for PRD-DOC, named by AC ID: the template library and its preview (PRD-DOC-001),
// the repository with its versions and legal holds (PRD-DOC-002), the verification page a QR code
// opens (PRD-DOC-003), the compliance export (PRD-DOC-004), the requirements (PRD-DOC-005) and
// the export document set (PRD-DOC-006), on the screens of section 11.1.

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

describe('PRD-DOC in the browser', { skip }, () => {
  test('AC-DOC-001-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/content/document-templates`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
      const add = page.locator('section', { hasText: 'Add a template' }).first();
      await add.waitFor({ timeout: 5000 });
      const m = mark();
      await add.getByLabel('Code').first().fill(`ui-${m}`);
      await add.getByLabel('For which document').first().fill(`UiDocument${m}`);
      await add.getByLabel('What the document says').first().fill('Hello %Nobody.Knows.This%');
      await add.getByRole('button', { name: 'Save the template' }).click();
      await page.waitForTimeout(900);
      assert.match(await page.locator('body').innerText(), /unknown field/i,
        'a template using a field nobody supplies is refused');
      await add.getByLabel('What the document says').first().fill('Hello %Customer.FullName%');
      await add.getByRole('button', { name: 'Save the template' }).click();
      await page.waitForTimeout(1000);
      const list = page.locator('section', { hasText: 'Templates (' }).first();
      assert.match(await list.innerText(), new RegExp(`ui-${m}`), 'a template of known fields is saved');
      await page.screenshot({ path: `${SHOTS}/doc-001-templates.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-001-02-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      const m = mark();
      const saved = await call('POST', '/api/documents/templates', {
        code: `preview-${m}`,
        documentType: `Preview${m}`,
        body: 'A preview for %Customer.FullName%.',
        formats: ['PDF', 'HTML'],
      });
      assert.equal(saved.ok, true);
      await call('POST', '/api/documents/templates/activate', { templateId: saved.template.id });
      await page.goto(`${BASE}/admin/content/document-templates`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
      const row = page.locator('tr', { hasText: `preview-${m}` }).first();
      await row.waitFor({ timeout: 5000 });
      await row.getByRole('button', { name: 'Preview' }).click();
      await page.waitForTimeout(900);
      const preview = page.locator('section', { hasText: 'Preview with a sample record' }).first();
      await preview.waitFor({ timeout: 5000 });
      assert.match(await preview.innerText(), /A preview for/, 'the document is laid out from the template');
      assert.ok((await row.innerText()).includes('PDF'), 'and PDF is always offered');
      await page.screenshot({ path: `${SHOTS}/doc-001-preview.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-002-02-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      const m = mark();
      const stored = await call('POST', '/api/documents/documents', {
        documentType: `UiStored${m}`,
        number: `UI-${m}`,
        content: '%PDF-1.7 a stored document',
        fileName: `ui-${m}.pdf`,
      });
      assert.equal(stored.ok, true, JSON.stringify(stored).slice(0, 200));
      await page.goto(`${BASE}/admin/sales/documents`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
      await page.getByLabel('Kind of document').fill(`UiStored${m}`);
      await page.waitForTimeout(1400);
      const list = page.locator('section', { hasText: 'Documents (' }).first();
      assert.match(await list.innerText(), new RegExp(`UI-${m}`), 'the search finds it');
      await page.screenshot({ path: `${SHOTS}/doc-002-repository.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-002-04-01', async () => {
    const { context, page } = await contextAsync();
    try {
      // storing a document needs the document permission and holding it the hold permission:
      // two different people, as the chapter's permission table has it
      await signInAsync(page, 'admin@example.com');
      const asAdmin = await callerAsync(page);
      const m = mark();
      const stored = await asAdmin('POST', '/api/documents/documents', {
        documentType: `UiHeld${m}`,
        number: `UIH-${m}`,
        content: '%PDF-1.7 a held document',
        fileName: `held-${m}.pdf`,
      });
      assert.equal(stored.ok, true, JSON.stringify(stored).slice(0, 200));
      await signInAsync(page, 'compliance@example.com');
      const call = await callerAsync(page);
      const held = await call('POST', '/api/documents/legal-holds', {
        scope: 'document', documentRecordId: stored.record.id, reason: 'a court order',
      });
      assert.equal(held.ok, true, JSON.stringify(held).slice(0, 200));
      await page.goto(`${BASE}/admin/sales/documents`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      const holds = page.locator('section', { hasText: 'Holds (' }).first();
      await holds.waitFor({ timeout: 5000 });
      assert.match(await holds.innerText(), /a court order/, 'the hold and its reason are listed');
      await signInAsync(page, 'admin@example.com');
      const refused = await (await callerAsync(page))('POST', '/api/documents/documents/delete', {
        documentRecordId: stored.record.id,
      });
      assert.equal(refused.ok, false, 'the document cannot be deleted while it is held');
      assert.equal(refused.messageKey, 'Doc.LegalHoldActive');
      await page.screenshot({ path: `${SHOTS}/doc-002-legal-holds.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-003-01-03', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      const m = mark();
      const saved = await call('POST', '/api/documents/templates', {
        code: `qr-${m}`,
        documentType: `Qr${m}`,
        body: 'a document with a code to check it',
        qrEnabled: true,
      });
      await call('POST', '/api/documents/templates/activate', { templateId: saved.template.id });
      const generated = await call('POST', '/api/documents/generate', {
        documentType: `Qr${m}`, number: `QR-${m}`,
      });
      assert.equal(generated.ok, true, JSON.stringify(generated).slice(0, 200));
      assert.ok(generated.qr, 'the document carries a QR code');
      await page.goto(`${BASE}${generated.qr.url}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
      const body = await page.locator('body').innerText();
      assert.match(body, new RegExp(`Qr${m}`), 'the page shows the document type');
      assert.match(body, new RegExp(`QR-${m}`), 'and its number');
      assert.match(body, /exactly as we issued it/i, 'and whether it is unchanged');
      assert.equal(/buyer@example.com/.test(body), false, 'with no personal data');
      await page.screenshot({ path: `${SHOTS}/doc-003-verification.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-004-02-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'compliance@example.com');
      const call = await callerAsync(page);
      const m = mark();
      await call('POST', '/api/documents/documents', {
        documentType: `UiExport${m}`,
        number: `UIE-${m}`,
        content: '%PDF-1.7 a document to export',
        fileName: `export-${m}.pdf`,
      });
      await page.goto(`${BASE}/admin/system/document-review`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
      const panel = page.locator('section', { hasText: 'Compliance exports (' }).first();
      await panel.waitFor({ timeout: 5000 });
      await panel.getByLabel('Kind of document').fill(`UiExport${m}`);
      await panel.getByRole('button', { name: 'Run an export' }).click();
      await page.waitForTimeout(1200);
      const body = await page.locator('body').innerText();
      assert.match(body, /package is being built|fingerprint/i, 'the package is built');
      assert.match(await panel.innerText(), /Ready/, 'and it is ready to take');
      await page.screenshot({ path: `${SHOTS}/doc-004-exports.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-005-01-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      await page.goto(`${BASE}/admin/configuration/document-requirements`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
      const panel = page.locator('section', { hasText: 'Requirements (' }).first();
      await panel.waitFor({ timeout: 5000 });
      const m = mark();
      await panel.getByLabel('Process').fill(`ui-process-${m}`);
      await panel.getByLabel('Document', { exact: true }).fill(`UiLicence${m}`);
      await panel.getByRole('button', { name: 'Save the requirement' }).click();
      await page.waitForTimeout(1100);
      assert.match(await panel.innerText(), new RegExp(`ui-process-${m}`),
        'the requirement is listed for its process');
      assert.match(await panel.innerText(), /must have/, 'with whether it is needed');
      const call = await callerAsync(page);
      const refused = await call('POST', '/api/documents/requirements/check', {
        processCode: `ui-process-${m}`, attached: [],
      });
      assert.equal(refused.ok, false, 'a submission without it is refused');
      assert.equal(refused.messageKey, 'Doc.DocumentMissing');
      await page.screenshot({ path: `${SHOTS}/doc-005-requirements.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-006-01-05', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'admin@example.com');
      const call = await callerAsync(page);
      // an order to produce the papers for: a drawdown against a signed contract (ORD-022)
      const m = mark();
      const drafted = await call('POST', '/api/orders/contracts', {
        type: 'supply',
        value: 100,
        frameworkQuantity: 100,
        scope: `the export order ${m}`,
        parties: [{ role: 'buyer', name: 'buyer@example.com' }],
      });
      await call('POST', '/api/orders/contracts/review', {
        contractId: drafted.contract.id, decision: 'approve',
      });
      await call('POST', '/api/orders/contracts/signing', { contractId: drafted.contract.id });
      // the signing service verifies its callback, so its token is configured first
      await call('POST', '/api/orders/contracts/signing-credential', {
        key: 'ord.signing.callbacktoken', value: `tok-${m}`,
      });
      const signed = await call('POST', '/api/orders/contracts/signing-callback', {
        contractId: drafted.contract.id,
        token: `tok-${m}`,
        payload: { party: 'buyer', signer: 'buyer@example.com' },
      });
      assert.equal(signed.status, 'Signed', JSON.stringify(signed).slice(0, 200));
      await call('POST', '/api/orders/contracts/schedule', {
        contractId: drafted.contract.id,
        date: new Date(Date.now() - 86400000).toISOString(),
        quantity: 5,
        amount: 50,
      });
      const ran = await call('POST', '/api/orders/contracts/call-off-task', {});
      const made = (ran.orders ?? []).find((o) => Number(o.contractId) === Number(drafted.contract.id));
      assert.ok(made, 'there is an order to produce papers for');
      const all = await call('GET', `/api/orders/${made.orderNumber}`);
      const order = all?.id ? all : null;
      assert.ok(order, 'and it can be opened');
      await page.goto(`${BASE}/admin/sales/export-papers`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(900);
      await page.getByLabel('Order').fill(String(order.id));
      await page.waitForTimeout(1300);
      const set = page.locator('section', { hasText: 'The set' }).first();
      await set.waitFor({ timeout: 5000 });
      const text = await set.innerText();
      assert.match(text, /CommercialInvoice/, 'the four papers are listed');
      assert.match(text, /PackingList/);
      assert.match(text, /CertificateOfOrigin/);
      assert.match(text, /PhytosanitaryCertificate/);
      assert.match(await page.locator('body').innerText(), /missing/i, 'with what is still missing');
      await page.screenshot({ path: `${SHOTS}/doc-006-export-set.png` });
    } finally { await context.close(); }
  });

  test('AC-DOC-002-05-01', async () => {
    const { context, page } = await contextAsync();
    try {
      await signInAsync(page, 'buyer@example.com');
      await page.goto(`${BASE}/account/documents`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
      const panel = page.locator('section', { hasText: 'My papers (' }).first();
      await panel.waitFor({ timeout: 5000 });
      const m = mark();
      await panel.getByLabel('What it is').fill(`UiTax${m}`);
      await panel.getByLabel('File name').fill(`tax-${m}.pdf`);
      await panel.getByRole('button', { name: 'Add a paper' }).click();
      await page.waitForTimeout(1200);
      assert.match(await page.locator('body').innerText(), /paper has been added/i,
        'the buyer keeps a paper in their own file');
      assert.match(await panel.innerText(), new RegExp(`UiTax${m}`));
      await page.screenshot({ path: `${SHOTS}/doc-002-my-documents.png` });
    } finally { await context.close(); }
  });
});
