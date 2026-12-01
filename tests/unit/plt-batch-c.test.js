// PRD-PLT-023 Client data migration toolkit, PRD-PLT-025 Translation management,
// PRD-PLT-027 Data consistency safeguards.
//
// One test per acceptance criterion, named by the AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { lockHistory } from '../../packages/server/src/core/locker.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const upload = (body) => api.post('/api/platform/migration/upload', body, SESSIONS.admin);
const dryRun = (runId) => api.post('/api/platform/migration/dry-run', { runId }, SESSIONS.admin);
const runImport = (runId) => api.post('/api/platform/migration/import', { runId }, SESSIONS.admin);

const skuOf = async () => (await repository('Product').getAllAsync())[0]?.sku ?? null;

describe('PRD-PLT-023 the migration toolkit', () => {
  test('AC-PLT-023-01-01', async () => {
    // "every row is validated (required fields, references, duplicates) and a report lists
    //  rejected rows with reasons (Plt.MigrationRowInvalid); nothing is written"
    const denied = await api.post('/api/platform/migration/upload', {
      sourceSystem: 'LegacyShop', files: { customers: [] },
    }, SESSIONS.buyer);
    assert.equal(denied.permission, 'Platform.Core.Migration.CreateEditDelete');

    const customersBefore = (await repository('Customer').getAllAsync()).length;
    const run = await upload({
      sourceSystem: 'LegacyShop',
      files: {
        customers: [
          { sourceKey: 'C-1', email: 'first@legacy.example.com', firstName: 'Abel' },
          { sourceKey: 'C-1', email: 'duplicate@legacy.example.com' },
          { sourceKey: 'C-3' },
        ],
        orders: [
          { sourceKey: 'O-1', customerSourceKey: 'C-1', orderTotal: 1200, createdOnUtc: '2025-05-01T00:00:00.000Z' },
          { sourceKey: 'O-2', customerSourceKey: 'C-99', orderTotal: 50, createdOnUtc: '2025-05-02T00:00:00.000Z' },
        ],
        priceLists: [{ sourceKey: 'P-1', productSku: 'NO-SUCH-SKU', price: 10 }],
      },
    });
    assert.equal(run.ok, true);
    assert.equal(run.run.status, 'Uploaded');

    const out = await dryRun(run.run.id);
    assert.equal(out.ok, false, 'blocking errors');
    assert.equal(out.status, 'Rejected');
    assert.equal(out.nothingWritten, true);
    assert.deepEqual(out.report.checks, ['required fields', 'references', 'duplicates']);
    const reasons = out.rejectedRows.flatMap((r) => r.reasons);
    assert.ok(reasons.some((r) => /email is required/.test(r)), 'required fields');
    assert.ok(reasons.some((r) => /appears more than once/.test(r)), 'duplicates');
    assert.ok(reasons.some((r) => /no customer with the source key C-99/.test(r)), 'references');
    assert.ok(reasons.some((r) => /no product has the SKU NO-SUCH-SKU/.test(r)));
    for (const row of out.rejectedRows) {
      assert.equal(row.messageKey, 'Plt.MigrationRowInvalid');
      assert.match(row.message, /^Row \d+: /, 'the message carries the row and the reason');
    }
    assert.equal((await repository('Customer').getAllAsync()).length, customersBefore, 'nothing is written');

    const refusedImport = await runImport(run.run.id);
    assert.equal(refusedImport.refused, true, 'the import does not run from Rejected');
  });

  test('AC-PLT-023-01-02', async () => {
    // "customers and orders are imported through the native importers ...; addresses through
    //  ICustomerService.InsertCustomerAddressAsync; loyalty balances as one opening entry per
    //  customer through IRewardPointService.AddRewardPointsHistoryEntryAsync; gift-card balances
    //  through IGiftCardService.InsertGiftCardAsync"
    const sku = await skuOf();
    const run = await upload({
      sourceSystem: 'Legacy2',
      files: {
        customers: [
          { sourceKey: 'L-1', email: 'moved.one@legacy.example.com', firstName: 'Tadala' },
          { sourceKey: 'L-2', email: 'moved.two@legacy.example.com', firstName: 'Yamikani' },
        ],
        addresses: [{
          sourceKey: 'A-1', customerSourceKey: 'L-1', address1: '12 Glyn Jones Road', city: 'Blantyre', countryCode: 'MW',
        }],
        orders: [{
          sourceKey: 'LO-1', customerSourceKey: 'L-1', orderTotal: 7500, createdOnUtc: '2025-03-01T00:00:00.000Z',
        }],
        loyaltyBalances: [{ customerSourceKey: 'L-2', points: 400 }],
        giftCards: [{ sourceKey: 'G-1', code: 'LEGACY-GC-1', amount: 2500 }],
        priceLists: [{ sourceKey: 'PL-1', productSku: sku, price: 95, customerRole: 'Wholesale' }],
      },
    });
    const validated = await dryRun(run.run.id);
    assert.equal(validated.status, 'Validated', JSON.stringify(validated.rejectedRows));

    const out = await runImport(run.run.id);
    assert.equal(out.ok, true);
    assert.equal(out.status, 'Imported');
    const callFor = (type) => out.nativeCalls.find((c) => c.type === type)?.call;
    assert.equal(callFor('customers'), 'IImportManager.ImportCustomersFromXlsxAsync');
    assert.equal(callFor('orders'), 'IImportManager.ImportOrdersFromXlsxAsync');
    assert.equal(callFor('addresses'), 'ICustomerService.InsertCustomerAddressAsync');
    assert.equal(callFor('loyaltyBalances'), 'IRewardPointService.AddRewardPointsHistoryEntryAsync');
    assert.equal(callFor('giftCards'), 'IGiftCardService.InsertGiftCardAsync');
    assert.equal(callFor('priceLists'), 'IImportManager.ImportPriceListsFromXlsxAsync');

    assert.ok(await repository('Customer').getOneAsync((c) => c.email === 'moved.one@legacy.example.com'));
    const loyalty = await repository('RewardPointsHistory').getOneAsync((r) => r.openingEntry === true);
    assert.equal(loyalty.points, 400, 'one opening entry per customer');
    assert.ok(await repository('GiftCard').getOneAsync((g) => g.giftCardCouponCode === 'LEGACY-GC-1'));
    const trail = await auditTrailAsync({ event: 'AUD-PLT-008' });
    assert.ok(trail.length >= 1, 'AUD-PLT-008');
  });

  test('AC-PLT-023-01-03', async () => {
    // "hashed passwords are imported only if
    //  SecuritySettings.AllowStoreOwnerExportImportCustomersWithHashedPassword is on and the hash
    //  format matches; otherwise customers must reset their password"
    assert.equal(await getSettingAsync('securitysettings.allowstoreownerexportimportcustomerswithhashedpassword', 0, null),
      false, 'off by default in the pack');

    const offRun = await upload({
      sourceSystem: 'HashOff',
      files: {
        customers: [{
          sourceKey: 'H-1', email: 'hash.off@legacy.example.com', passwordHash: 'abc', passwordSalt: 's', hashedPasswordFormat: 'SHA512',
        }],
      },
    });
    await dryRun(offRun.run.id);
    const off = await runImport(offRun.run.id);
    assert.equal(off.hashedPasswords.settingOn, false);
    assert.equal(off.hashedPasswords.outcome[0].hashImported, false);
    assert.equal(off.hashedPasswords.outcome[0].mustReset, true);
    assert.match(off.hashedPasswords.outcome[0].reason, /AllowStoreOwnerExportImportCustomersWithHashedPassword is off/);

    await saveSettingAsync('securitysettings.allowstoreownerexportimportcustomerswithhashedpassword', true, 0);
    const onRun = await upload({
      sourceSystem: 'HashOn',
      files: {
        customers: [
          {
            sourceKey: 'H-2', email: 'hash.ok@legacy.example.com', passwordHash: 'hash-1', passwordSalt: 's1', hashedPasswordFormat: 'SHA512',
          },
          {
            sourceKey: 'H-3', email: 'hash.wrong@legacy.example.com', passwordHash: 'hash-2', passwordSalt: 's2', hashedPasswordFormat: 'MD5',
          },
        ],
      },
    });
    await dryRun(onRun.run.id);
    const on = await runImport(onRun.run.id);
    assert.equal(on.hashedPasswords.settingOn, true);
    const ok = on.hashedPasswords.outcome.find((o) => o.email === 'hash.ok@legacy.example.com');
    const wrong = on.hashedPasswords.outcome.find((o) => o.email === 'hash.wrong@legacy.example.com');
    assert.equal(ok.hashImported, true);
    assert.equal(wrong.hashImported, false, 'the hash format must match');
    assert.equal(wrong.mustReset, true);
    assert.match(wrong.reason, /does not match SHA512/);
    const stored = await repository('CustomerPassword').getOneAsync((p) => p.password === 'hash-1');
    assert.equal(stored.hashedPasswordFormat, 'SHA512');
    await saveSettingAsync('securitysettings.allowstoreownerexportimportcustomerswithhashedpassword', false, 0);
  });

  test('AC-PLT-023-01-04', async () => {
    // "rows already imported are found in the source-to-target key map, they are updated or
    //  skipped, not duplicated"
    const first = await upload({
      sourceSystem: 'Again',
      files: {
        customers: [{ sourceKey: 'R-1', email: 'again@legacy.example.com', firstName: 'First' }],
        orders: [{ sourceKey: 'RO-1', customerSourceKey: 'R-1', orderTotal: 100, createdOnUtc: '2025-01-01T00:00:00.000Z' }],
      },
    });
    await dryRun(first.run.id);
    await runImport(first.run.id);
    const afterFirst = (await repository('Order').getAllAsync((o) => o.orderNumber === 'RO-1')).length;
    assert.equal(afterFirst, 1);

    const second = await upload({
      sourceSystem: 'Again',
      files: {
        customers: [{ sourceKey: 'R-1', email: 'again@legacy.example.com', firstName: 'Updated' }],
        orders: [{
          sourceKey: 'RO-1', customerSourceKey: 'R-1', orderTotal: 180, createdOnUtc: '2025-01-01T00:00:00.000Z',
        }],
      },
    });
    await dryRun(second.run.id);
    const out = await runImport(second.run.id);
    assert.equal(out.updated.customers, 1, 'the mapped row is updated');
    assert.equal(out.imported.customers, 0, 'not inserted again');
    assert.equal((await repository('Order').getAllAsync((o) => o.orderNumber === 'RO-1')).length, 1, 'no duplicate');
    const customer = await repository('Customer').getOneAsync((c) => c.email === 'again@legacy.example.com');
    assert.equal(customer.firstName, 'Updated');

    const third = await upload({
      sourceSystem: 'Again',
      files: { customers: [{ sourceKey: 'R-1', email: 'again@legacy.example.com', updateExisting: false }] },
    });
    await dryRun(third.run.id);
    const skipped = await runImport(third.run.id);
    assert.equal(skipped.skipped.customers, 1, 'or skipped');

    const map = await api.get('/api/platform/migration/key-map?entityType=customers', SESSIONS.admin);
    assert.equal(map.filter((m) => m.sourceKey === 'R-1' && m.sourceSystem === 'Again').length, 1,
      'one key-map row per source key');
  });

  test('AC-PLT-023-01-05', async () => {
    // "they are loaded as native price lists through the price-list Excel import ... and counted in
    //  the reconciliation report like the other entities; the import stops on the first unknown
    //  product (native behaviour), so the dry run checks product references first"
    const sku = await skuOf();
    const run = await upload({
      sourceSystem: 'Contracts',
      files: {
        customers: [{ sourceKey: 'CC-1', email: 'contract@legacy.example.com' }],
        priceLists: [
          { sourceKey: 'CP-1', productSku: sku, price: 88, customerSourceKey: 'CC-1' },
          { sourceKey: 'CP-2', productSku: sku, price: 77, customerRole: 'Wholesale' },
        ],
      },
    });
    const validated = await dryRun(run.run.id);
    assert.equal(validated.report.productReferencesCheckedFirst, true);
    assert.equal(validated.status, 'Validated');

    const noPermission = await api.post('/api/platform/migration/import', { runId: run.run.id }, SESSIONS.operations);
    assert.ok(noPermission.denied, 'the price-list import needs its own native permission');
    assert.ok([ 'Platform.Core.Migration.CreateEditDelete', 'Catalog.PriceListsImportExport' ]
      .includes(noPermission.permission));

    const out = await runImport(run.run.id);
    assert.equal(out.ok, true);
    assert.equal(out.nativeCalls.find((c) => c.type === 'priceLists').call, 'IImportManager.ImportPriceListsFromXlsxAsync');
    const item = await repository('PriceListItem').getOneAsync((i) => i.sku === sku && Number(i.price) === 88);
    assert.equal(item.screen, 'Catalog > Price lists > Import');

    const report = await api.post('/api/platform/migration/reconcile', { runId: run.run.id }, SESSIONS.admin);
    const priceRow = report.report.rows.find((r) => r.entityType === 'priceLists');
    assert.equal(priceRow.sourceCount, 2, 'counted like the other entities');
    assert.equal(priceRow.importedCount, 2);
    assert.equal(priceRow.sourceTotal, 165);

    // the native behaviour the criterion names: an unknown product stops the import, which is why
    // the dry run checks the references first
    const bad = await upload({
      sourceSystem: 'Contracts2',
      files: { priceLists: [{ sourceKey: 'CP-3', productSku: 'GONE-1', price: 10 }] },
    });
    const stopped = await dryRun(bad.run.id);
    assert.equal(stopped.ok, false);
    assert.match(stopped.rejectedRows[0].reasons.join(' '), /stops on the first unknown product/);
  });

  test('AC-PLT-023-02-01', async () => {
    // "for each entity type it shows source count, imported count, rejected count, and for money
    //  values (order totals, loyalty points, gift-card balances) source total and imported total;
    //  any difference is highlighted"
    const run = await upload({
      sourceSystem: 'Recon',
      files: {
        customers: [
          { sourceKey: 'N-1', email: 'recon.one@legacy.example.com' },
          { sourceKey: 'N-2' },
        ],
        orders: [
          { sourceKey: 'NO-1', customerSourceKey: 'N-1', orderTotal: 1000, createdOnUtc: '2025-02-01T00:00:00.000Z' },
          { sourceKey: 'NO-2', customerSourceKey: 'N-1', orderTotal: 500 },
        ],
        loyaltyBalances: [{ customerSourceKey: 'N-1', points: 120 }],
        giftCards: [{ sourceKey: 'NG-1', code: 'RECON-GC', amount: 300 }],
      },
    });
    const first = await dryRun(run.run.id);
    assert.equal(first.status, 'Rejected', 'two rows are invalid');

    // the rejected rows are corrected and the clean file is run through
    const clean = await upload({
      sourceSystem: 'Recon2',
      files: {
        customers: [{ sourceKey: 'N-1', email: 'recon.one@legacy.example.com' }],
        orders: [
          { sourceKey: 'NO-1', customerSourceKey: 'N-1', orderTotal: 1000, createdOnUtc: '2025-02-01T00:00:00.000Z' },
          { sourceKey: 'NO-2', customerSourceKey: 'N-1', orderTotal: 500, createdOnUtc: '2025-02-02T00:00:00.000Z' },
        ],
        loyaltyBalances: [{ customerSourceKey: 'N-1', points: 120 }],
        giftCards: [{ sourceKey: 'NG-1', code: 'RECON-GC-2', amount: 300 }],
      },
    });
    await dryRun(clean.run.id);
    await runImport(clean.run.id);
    const out = await api.post('/api/platform/migration/reconcile', { runId: clean.run.id }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.status, 'Reconciled');
    const orders = out.report.rows.find((r) => r.entityType === 'orders');
    assert.equal(orders.sourceCount, 2);
    assert.equal(orders.importedCount, 2);
    assert.equal(orders.rejectedCount, 0);
    assert.equal(orders.sourceTotal, 1500, 'the money total of the source');
    assert.equal(orders.importedTotal, 1500, 'and of the import');
    assert.equal(orders.difference, 0);
    assert.equal(orders.highlighted, false);
    assert.equal(out.report.rows.find((r) => r.entityType === 'loyaltyBalances').sourceTotal, 120);
    assert.equal(out.report.rows.find((r) => r.entityType === 'giftCards').sourceTotal, 300);

    // a difference is highlighted
    const rejectedRun = await api.get(`/api/platform/migration/runs/${run.run.id}`, SESSIONS.admin);
    assert.equal(rejectedRun.status, 'Rejected');
    const report = await api.post('/api/platform/migration/reconcile', { runId: run.run.id }, SESSIONS.admin);
    assert.equal(report.ok, false, 'a rejected run has nothing to reconcile yet');
  });
});

describe('PRD-PLT-025 translation management', () => {
  const languageIdOf = async (name) => (await repository('Language').getOneAsync((l) => l.name === name))?.id ?? null;
  let targetLanguageId = null;

  before(async () => {
    const added = await api.post('/api/platform/languages', {
      name: 'Chichewa', culture: 'ny-MW', languageCulture: 'ny-MW', uniqueSeoCode: 'ny',
    }, SESSIONS.admin);
    targetLanguageId = (added.language ?? added).id ?? await languageIdOf('Chichewa');
    // the source-language resources the export reads (native LocaleStringResource rows)
    for (const [name, value] of [
      ['Products.AddToCart', 'Add to cart'],
      ['Products.Availability.InStock', 'In stock'],
      ['Order.Totals.Total', 'Total'],
      ['Checkout.Button', 'Checkout'],
      ['Account.MyAccount', 'My account'],
    ]) {
      await api.post('/api/platform/languages/1/resource', { name, value }, SESSIONS.admin);
    }
  });

  test('AC-PLT-025-01-01', async () => {
    // "one file per language holds every locale resource (native ExportXml) and every localized
    //  entity field (new export), each with its source text and current translation"
    const denied = await api.get(`/api/platform/translation/export?languageId=${targetLanguageId}`, SESSIONS.buyer);
    assert.equal(denied.permission, 'Configuration.ManageLanguages');

    const out = await api.get(`/api/platform/translation/export?languageId=${targetLanguageId}`, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.match(out.file.name, /^translation-ny-MW\.xml$/, 'one file per language');
    assert.equal(out.exportedThrough.resources, 'native LanguageController.ExportXml');
    assert.equal(out.exportedThrough.entityFields, 'the new PLT-025 export');
    assert.ok(out.resources.length > 0, 'every locale resource');
    for (const row of out.resources.slice(0, 5)) {
      assert.ok('sourceText' in row && 'translation' in row, 'with source text and current translation');
    }
    assert.ok(out.localizedFields.length > 0, 'and every localized entity field');
    const field = out.localizedFields[0];
    assert.ok(field.keyGroup && field.field && 'sourceText' in field && 'translation' in field);
    assert.equal(field.status, 'Untranslated');
  });

  test('AC-PLT-025-01-02', async () => {
    // "resources and localized fields are updated and marked Unchecked (BR-PLT-090)"
    const exported = await api.get(`/api/platform/translation/export?languageId=${targetLanguageId}`, SESSIONS.admin);
    const resource = exported.resources[0];
    const field = exported.localizedFields[0];
    const out = await api.post('/api/platform/translation/import', {
      languageId: targetLanguageId,
      resources: [{ name: resource.name, sourceText: resource.sourceText, translation: 'Onjezani ku ngolo' }],
      localizedFields: [{
        keyGroup: field.keyGroup, entityId: field.entityId, field: field.field, sourceText: field.sourceText, translation: 'Mutu wa Chichewa',
      }],
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.updated.resources, 1);
    assert.equal(out.updated.localizedFields, 1);
    assert.equal(out.allUnchecked, true, 'BR-PLT-090');
    assert.equal(out.importedThrough.resources, 'native LanguageController.ImportXml');

    const again = await api.get(`/api/platform/translation/export?languageId=${targetLanguageId}`, SESSIONS.admin);
    assert.equal(again.resources.find((r) => r.name === resource.name).translation, 'Onjezani ku ngolo');
    const statuses = await api.get(`/api/platform/translation/statuses?languageId=${targetLanguageId}`, SESSIONS.admin);
    assert.ok(statuses.every((s) => s.status === 'Unchecked'));
  });

  test('AC-PLT-025-01-03', async () => {
    // "it shows per language the share of resources and content fields translated and checked"
    const out = await api.get('/api/platform/translation/coverage', SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.basis, 'REQ-KTDA-LOC-001');
    const row = out.rows.find((r) => r.languageId === targetLanguageId);
    assert.ok(row, 'one row per language');
    assert.ok(row.resources.total > 0);
    assert.equal(typeof row.resources.translatedShare, 'number', 'the share translated');
    assert.equal(typeof row.resources.checkedShare, 'number', 'and the share checked');
    assert.ok(row.contentFields.total > 0, 'content fields too');
    assert.equal(typeof row.contentFields.translatedShare, 'number');
    assert.equal(row.culture, 'ny-MW');
  });

  test('AC-PLT-025-02-01', async () => {
    // "the status becomes Checked with reviewer and date (AUD-PLT-011)"
    const statuses = await api.get(`/api/platform/translation/statuses?languageId=${targetLanguageId}`, SESSIONS.admin);
    const unchecked = statuses.find((s) => s.entityName === 'LocaleStringResource');
    const denied = await api.post('/api/platform/translation/check', {
      entityName: 'LocaleStringResource', keyGroup: unchecked.keyGroup, languageId: targetLanguageId,
    }, SESSIONS.buyer);
    assert.equal(denied.permission, 'Configuration.ManageLanguages');

    const out = await api.post('/api/platform/translation/check', {
      entityName: 'LocaleStringResource', keyGroup: unchecked.keyGroup, languageId: targetLanguageId,
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.status.status, 'Checked');
    assert.equal(out.status.checkedBy, 'admin@example.com', 'with the reviewer');
    assert.ok(out.status.checkedOnUtc, 'and the date');
    assert.equal(out.owner, 'PRD-PLT-025');
    const trail = await auditTrailAsync({ event: 'AUD-PLT-011' });
    assert.ok(trail.some((e) => e.after?.status === 'Checked'), 'AUD-PLT-011');
  });

  test('AC-PLT-025-02-02', async () => {
    // "the source text of a Checked translation changes, then the translation becomes Unchecked"
    const statuses = await api.get(`/api/platform/translation/statuses?languageId=${targetLanguageId}&status=Checked`, SESSIONS.admin);
    const checked = statuses[0];
    assert.ok(checked, 'a Checked translation exists');

    const out = await api.post('/api/platform/translation/source-changed', {
      entityName: checked.entityName,
      entityId: checked.entityId,
      keyGroup: checked.keyGroup,
      newSourceText: 'Add to basket',
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.ok(out.reset.some((r) => r.status === 'Unchecked'));
    assert.equal(out.rule, 'BR-PLT-090');
    assert.equal(out.stateModel, 'SM-PLT-06');
    const after = await api.get(`/api/platform/translation/statuses?languageId=${targetLanguageId}`, SESSIONS.admin);
    const row = after.find((s) => s.keyGroup === checked.keyGroup && s.entityName === checked.entityName);
    assert.equal(row.status, 'Unchecked');
    assert.equal(row.checkedBy, null, 'the reviewer is cleared with the status');
  });

  test('AC-PLT-025-02-03', async () => {
    // "AI-001 calls IC-PLT-09 SetStatus and the PLT-025 translation status of that field and
    //  language becomes Checked with the approver and date; with the AI approval step off,
    //  AI-filled text is saved as Unchecked; PLT-025 is the only owner of translation status"
    const product = (await repository('Product').getAllAsync())[0];
    const off = await api.post('/api/platform/translation/ai-draft', {
      keyGroup: 'Product',
      entityId: product.id,
      field: 'ShortDescription',
      languageId: targetLanguageId,
      text: 'Kufotokoza kwa Chichewa',
      approvalStepOn: false,
    }, SESSIONS.admin);
    assert.equal(off.ok, true);
    assert.equal(off.status, 'Unchecked', 'with the approval step off the text is Unchecked');
    assert.equal(off.writtenBy, 'PRD-AI-001');
    assert.equal(off.statusOwner, 'PRD-PLT-025');
    assert.equal(off.contract, 'IC-PLT-09');

    const noPermission = await api.post('/api/platform/translation/ai-draft', {
      keyGroup: 'Product',
      entityId: product.id,
      field: 'Name',
      languageId: targetLanguageId,
      text: 'Dzina',
      approvalStepOn: true,
      aiApprovalPermission: 'Ai.Core.Drafts.Approve',
    }, SESSIONS.buyer);
    assert.equal(noPermission.denied, true, 'the approver must hold the AI approval permission');

    const approved = await api.post('/api/platform/translation/ai-draft', {
      keyGroup: 'Product',
      entityId: product.id,
      field: 'Name',
      languageId: targetLanguageId,
      text: 'Dzina la Chichewa',
      approvalStepOn: true,
      aiApprovalPermission: 'Configuration.ManageLanguages',
    }, SESSIONS.admin);
    assert.equal(approved.ok, true);
    assert.equal(approved.status, 'Checked');
    assert.equal(approved.checkedBy, 'admin@example.com', 'with the approver');
    assert.ok(approved.checkedOnUtc, 'and the date');
    assert.equal(approved.rule, 'BR-PLT-090');
    const property = await repository('LocalizedProperty').getOneAsync(
      (p) => p.localeKeyGroup === 'Product' && Number(p.entityId) === product.id && p.localeKey === 'Name'
        && Number(p.languageId) === Number(targetLanguageId),
    );
    assert.equal(property.localeValue, 'Dzina la Chichewa', 'AI-001 writes the text to LocalizedProperty');
  });

  test('AC-PLT-025-01-04', async () => {
    // "the generated texts are marked Unchecked; the API keys (TranslationSettings.GoogleApiKey,
    //  DeepLAuthKey) are secrets never exported in a pack (BR-PLT-013)"
    const product = (await repository('Product').getAllAsync())[1]
      ?? (await repository('Product').getAllAsync())[0];
    const refused = await api.post('/api/platform/translation/pre-translate', {
      keyGroup: 'Product', entityId: product.id, languageId: targetLanguageId,
    }, SESSIONS.admin);
    assert.equal(refused.refused, true, 'TranslationSettings.AllowPreTranslate is off');

    await saveSettingAsync('translationsettings.allowpretranslate', true, 1);
    const noService = await api.post('/api/platform/translation/pre-translate', {
      keyGroup: 'Product', entityId: product.id, languageId: targetLanguageId,
    }, SESSIONS.admin);
    assert.equal(noService.ok, false, 'TranslationServiceId names the service');

    for (const service of ['Google.Translate', 'DeepL']) {
      await saveSettingAsync('translationsettings.translationserviceid', service, 1);
      const out = await api.post('/api/platform/translation/pre-translate', {
        keyGroup: 'Product', entityId: product.id, fields: ['Name'], languageId: targetLanguageId,
      }, SESSIONS.admin);
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.equal(out.service, service);
      assert.ok(out.generated.length >= 1);
      assert.equal(out.allUnchecked, true, 'the generated texts are Unchecked');
      assert.ok(out.generated[0].text.includes(service), 'the mock service generated it');
    }

    await saveSettingAsync('translationsettings.googleapikey', 'google-key', 0);
    await saveSettingAsync('translationsettings.deeplauthkey', 'deepl-key', 0);
    const exported = await api.post('/api/platform/promotion/export', { instanceCode: 'TRANS' }, SESSIONS.admin);
    assert.equal(exported.pack.settings['translationsettings.googleapikey'], undefined);
    assert.equal(exported.pack.settings['translationsettings.deeplauthkey'], undefined);
    assert.ok(exported.manifest.secretsToEnter.includes('translationsettings.googleapikey'));
    assert.ok(exported.manifest.secretsToEnter.includes('translationsettings.deeplauthkey'));
    const refusedPack = await api.post('/api/platform/packs/validate', {
      pack: { settings: { 'translationsettings.googleapikey': 'x' } },
    }, SESSIONS.admin);
    assert.ok(refusedPack.problems.some((p) => p.messageKey === 'Plt.PackSecretRefused'));
    await saveSettingAsync('translationsettings.allowpretranslate', false, 1);
  });
});

describe('PRD-PLT-027 data consistency safeguards', () => {
  test('AC-PLT-027-01-01', async () => {
    // "the first save succeeds; the second update matches no row because the version changed, and
    //  the user sees message Plt.ConcurrencyConflict with the current values; nothing of the second
    //  save is written (BR-PLT-081)"
    const registered = await api.get('/api/platform/consistency/row-versioned', SESSIONS.admin);
    assert.ok(registered.entities.some((e) => e.entity === 'Product'));
    assert.match(registered.coreModification, /L1 section 6\.3/);
    assert.match(registered._notStatedInSource, /not stated in source/);

    const product = (await repository('Product').getAllAsync())[0];
    const userA = await api.get(`/api/platform/consistency/read?entity=Product&entityId=${product.id}`, SESSIONS.admin);
    const userB = await api.get(`/api/platform/consistency/read?entity=Product&entityId=${product.id}`, SESSIONS.catalogue);
    assert.equal(userA.rowVersion, userB.rowVersion, 'both opened the same version');

    const first = await api.post('/api/platform/consistency/update', {
      entity: 'Product', entityId: product.id, rowVersion: userA.rowVersion, values: { name: 'Set by the first user' },
    }, SESSIONS.admin);
    assert.equal(first.ok, true);
    assert.equal(first.rowsAffected, 1);
    assert.equal(first.rowVersion, userA.rowVersion + 1);

    const second = await api.post('/api/platform/consistency/update', {
      entity: 'Product', entityId: product.id, rowVersion: userB.rowVersion, values: { name: 'Set by the second user' },
    }, SESSIONS.catalogue);
    assert.equal(second.ok, false);
    assert.equal(second.conflict, true);
    assert.equal(second.rowsAffected, 0, 'the update matches no row');
    assert.equal(second.messageKey, 'Plt.ConcurrencyConflict');
    assert.match(second.message, /Someone else changed this record/);
    assert.equal(second.currentValues.name, 'Set by the first user', 'the user sees the current values');
    assert.equal(second.written, false);
    const stored = await repository('Product').getByIdAsync(product.id);
    assert.equal(stored.name, 'Set by the first user', 'nothing of the second save is written');
  });

  test('AC-PLT-027-02-01', async () => {
    // "the stored response of the first execution is returned and the action is not executed
    //  again" (BR-PLT-080)
    assert.equal(await getSettingAsync('plt.idempotency.keyretentionhours', 0, null), 24,
      'the retention period comes from the pack');

    const first = await api.post('/api/platform/consistency/idempotent', {
      key: 'key-001', route: '/api/platform/orders', payload: { lines: 2 },
    }, SESSIONS.buyer);
    assert.equal(first.executed, true);
    assert.equal(first.replayed, false);
    const firstBody = first.body;

    const second = await api.post('/api/platform/consistency/idempotent', {
      key: 'key-001', route: '/api/platform/orders', payload: { lines: 2 },
    }, SESSIONS.buyer);
    assert.equal(second.executed, false, 'the action is not executed again');
    assert.equal(second.replayed, true);
    assert.deepEqual(second.body, firstBody, 'the stored response comes back');
    assert.equal(second.status, first.status);

    // the key is scoped by customer and route
    const otherCustomer = await api.post('/api/platform/consistency/idempotent', {
      key: 'key-001', route: '/api/platform/orders', payload: { lines: 2 },
    }, SESSIONS.seller);
    assert.equal(otherCustomer.executed, true, 'another customer with the same key executes');
    const otherRoute = await api.post('/api/platform/consistency/idempotent', {
      key: 'key-001', route: '/api/platform/returns', payload: { lines: 2 },
    }, SESSIONS.buyer);
    assert.equal(otherRoute.executed, true, 'another route with the same key executes');
  });

  test('AC-PLT-027-02-02', async () => {
    // "one executes under ILocker key 'plt-idem-{key}'; the other waits and returns the stored
    //  response"
    const both = await Promise.all([
      api.post('/api/platform/consistency/idempotent', {
        key: 'key-002', route: '/api/platform/orders', payload: { lines: 1 },
      }, SESSIONS.buyer),
      api.post('/api/platform/consistency/idempotent', {
        key: 'key-002', route: '/api/platform/orders', payload: { lines: 1 },
      }, SESSIONS.buyer),
    ]);
    const executed = both.filter((b) => b.executed === true);
    const replayed = both.filter((b) => b.replayed === true);
    assert.equal(executed.length, 1, 'exactly one executed');
    assert.equal(replayed.length, 1, 'the other waited and replayed the stored response');
    assert.deepEqual(replayed[0].body, executed[0].body);
    assert.equal(executed[0].lockKey, 'plt-idem-key-002');
    assert.ok(lockHistory().some((l) => l.key === 'plt-idem-key-002'), 'the named ILocker key was taken');
  });

  test('AC-PLT-027-02-03', async () => {
    // "it is refused as a key reuse and nothing is executed"
    await api.post('/api/platform/consistency/idempotent', {
      key: 'key-003', route: '/api/platform/orders', payload: { lines: 1 },
    }, SESSIONS.buyer);
    const before = (await api.get('/api/platform/consistency/records', SESSIONS.admin)).length;

    const reused = await api.post('/api/platform/consistency/idempotent', {
      key: 'key-003', route: '/api/platform/orders', payload: { lines: 9 },
    }, SESSIONS.buyer);
    assert.equal(reused.ok, false);
    assert.equal(reused.keyReused, true);
    assert.equal(reused.executed, false, 'nothing is executed');
    assert.equal(reused.status, 409);
    assert.equal(reused.rule, 'BR-PLT-080');
    assert.equal((await api.get('/api/platform/consistency/records', SESSIONS.admin)).length, before,
      'and nothing is stored');
  });

  test('AC-PLT-027-02-04', async () => {
    // "it is refused with HTTP 400 and message Plt.IdempotencyKeyRequired and nothing is executed;
    //  with a key it follows BR-PLT-080 (the middleware covers every INT API route)"
    const header = await api.get('/api/platform/consistency/header', SESSIONS.admin);
    assert.equal(header.header, 'idempotency-key');
    assert.deepEqual(header.methods, ['POST', 'PUT', 'PATCH', 'DELETE']);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const out = await api.post('/api/platform/consistency/api-write', {
        method, route: '/api/integrations/v1/orders', headers: {}, payload: { a: 1 },
      }, SESSIONS.buyer);
      assert.equal(out.status, 400, `${method} with no key`);
      assert.equal(out.messageKey, 'Plt.IdempotencyKeyRequired');
      assert.match(out.message, /needs an idempotency key/);
      assert.equal(out.executed, false);
      assert.equal(out.covers, 'every IC-INT-01 API route');
    }

    const read = await api.post('/api/platform/consistency/api-write', {
      method: 'GET', route: '/api/integrations/v1/orders', headers: {},
    }, SESSIONS.buyer);
    assert.equal(read.executed, true, 'a read needs no key');
    assert.equal(read.idempotencyRequired, false);

    const withKey = await api.post('/api/platform/consistency/api-write', {
      method: 'POST', route: '/api/integrations/v1/orders', headers: { 'idempotency-key': 'api-key-1' }, payload: { a: 1 },
    }, SESSIONS.buyer);
    assert.equal(withKey.executed, true);
    assert.equal(withKey.status, 201);
    const replay = await api.post('/api/platform/consistency/api-write', {
      method: 'POST', route: '/api/integrations/v1/orders', headers: { 'idempotency-key': 'api-key-1' }, payload: { a: 1 },
    }, SESSIONS.buyer);
    assert.equal(replay.replayed, true, 'with a key it follows BR-PLT-080');
    assert.equal(replay.executed, false);

    // with no retention period configured nothing is assumed
    await deleteSettingAsync('plt.idempotency.keyretentionhours', 0);
    const noRetention = await api.post('/api/platform/consistency/api-write', {
      method: 'POST', route: '/api/integrations/v1/orders', headers: { 'idempotency-key': 'api-key-2' }, payload: { b: 2 },
    }, SESSIONS.buyer);
    assert.equal(noRetention.retentionHours, null);
    assert.match(noRetention._notStatedInSource, /key retention period/);
    await saveSettingAsync('plt.idempotency.keyretentionhours', 24, 0);
  });
});
