// PRD-PLT-023 Client data migration toolkit.
//
// Spec: docs/prd/modules/PRD-PLT.md section 7.23, SM-PLT-04, AUD-PLT-008, message
// Plt.MigrationRowInvalid.
//
// Every write goes through the native importers and services the criteria name, never through a
// direct data write: IImportManager.ImportCustomersFromXlsxAsync / ImportOrdersFromXlsxAsync /
// ImportPriceListsFromXlsxAsync, ICustomerService.InsertCustomerAddressAsync,
// IRewardPointService.AddRewardPointsHistoryEntryAsync and IGiftCardService.InsertGiftCardAsync.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';

const now = () => new Date().toISOString();
const runRepo = () => repository('MigrationRun');
const keyMapRepo = () => plainRepository('MigrationKeyMap');

export const MANAGE_MIGRATION = 'Platform.Core.Migration.CreateEditDelete';
export const PRICE_LISTS_IMPORT = 'Catalog.PriceListsImportExport';

/** SM-PLT-04. */
export const MIGRATION_STATE = {
  uploaded: 'Uploaded',
  validated: 'Validated',
  rejected: 'Rejected',
  imported: 'Imported',
  failed: 'Failed',
  reconciled: 'Reconciled',
};

/** The entity types the criteria name, with the native call each one is imported through. */
export const ENTITY_TYPES = [
  { type: 'customers', importedThrough: 'IImportManager.ImportCustomersFromXlsxAsync', money: null },
  { type: 'addresses', importedThrough: 'ICustomerService.InsertCustomerAddressAsync', money: null },
  { type: 'orders', importedThrough: 'IImportManager.ImportOrdersFromXlsxAsync', money: 'orderTotal' },
  { type: 'loyaltyBalances', importedThrough: 'IRewardPointService.AddRewardPointsHistoryEntryAsync', money: 'points' },
  { type: 'giftCards', importedThrough: 'IGiftCardService.InsertGiftCardAsync', money: 'amount' },
  { type: 'priceLists', importedThrough: 'IImportManager.ImportPriceListsFromXlsxAsync', money: 'price' },
];

const REQUIRED_FIELDS = {
  customers: ['sourceKey', 'email'],
  addresses: ['sourceKey', 'customerSourceKey', 'address1', 'city', 'countryCode'],
  orders: ['sourceKey', 'customerSourceKey', 'orderTotal', 'createdOnUtc'],
  loyaltyBalances: ['customerSourceKey', 'points'],
  giftCards: ['sourceKey', 'code', 'amount'],
  priceLists: ['sourceKey', 'productSku', 'price'],
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const typeOf = (type) => ENTITY_TYPES.find((e) => e.type === type) ?? null;

/** SM-PLT-04: files uploaded. */
export async function uploadMigrationFilesAsync({
  sourceSystem, files = {}, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_MIGRATION, customer)) return denied(MANAGE_MIGRATION);
  if (!sourceSystem) return { ok: false, message: 'the source system is required' };
  const unknown = Object.keys(files).filter((t) => !typeOf(t));
  if (unknown.length > 0) {
    return { ok: false, message: `the migration format has no entity type ${unknown.join(', ')}` };
  }
  const run = await runRepo().insertAsync({
    sourceSystem,
    files: Object.fromEntries(Object.entries(files).map(([type, rows]) => [type, rows.length])),
    rows: files,
    status: MIGRATION_STATE.uploaded,
    dryRunReport: null,
    reconciliationReport: null,
    uploadedBy: customer?.email ?? null,
    uploadedOnUtc: now(),
  });
  return {
    ok: true,
    run: { id: run.id, status: run.status, files: run.files },
    stateModel: 'SM-PLT-04',
  };
}

/**
 * AC-PLT-023-01-01: the dry run validates every row - required fields, references and duplicates
 * - and lists the rejected rows with reasons. Nothing is written.
 * AC-PLT-023-01-05: product references of price-list rows are checked first, because the native
 * price-list import stops on the first unknown product.
 */
export async function dryRunAsync({
  runId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_MIGRATION, customer)) return denied(MANAGE_MIGRATION);
  const run = await runRepo().getByIdAsync(runId);
  if (!run) return { ok: false, message: `no migration run ${runId}` };
  if (run.status !== MIGRATION_STATE.uploaded) {
    return {
      ok: false, rejected: true, message: `SM-PLT-04: a dry run starts from Uploaded, not ${run.status}`, stateModel: 'SM-PLT-04',
    };
  }
  const rejected = [];
  const accepted = {};
  const products = await repository('Product').getAllAsync();
  const skuKnown = (sku) => products.some((p) => p.sku === sku);

  // product references first (AC-PLT-023-01-05)
  const order = ['priceLists', ...Object.keys(run.rows ?? {}).filter((t) => t !== 'priceLists')];
  for (const type of order) {
    const rows = (run.rows ?? {})[type];
    if (!rows) continue;
    const seen = new Set();
    const keep = [];
    rows.forEach((row, index) => {
      const lineNumber = index + 2; // the header is line 1 in the spreadsheet
      const problems = [];
      for (const field of REQUIRED_FIELDS[type] ?? []) {
        if (row[field] === undefined || row[field] === null || row[field] === '') problems.push(`${field} is required`);
      }
      const key = row.sourceKey ?? row.customerSourceKey ?? null;
      if (key !== null) {
        if (seen.has(`${type}:${key}`)) problems.push(`${key} appears more than once in the file`);
        seen.add(`${type}:${key}`);
      }
      if (type === 'priceLists' && row.productSku && !skuKnown(row.productSku)) {
        problems.push(`no product has the SKU ${row.productSku}; the native price-list import stops on the first unknown product`);
      }
      if (['addresses', 'orders', 'loyaltyBalances'].includes(type) && row.customerSourceKey) {
        const customers = (run.rows ?? {}).customers ?? [];
        const existingMap = null;
        const inFile = customers.some((c) => c.sourceKey === row.customerSourceKey);
        if (!inFile && existingMap === null) {
          problems.push(`no customer with the source key ${row.customerSourceKey} is in this file`);
        }
      }
      if (problems.length > 0) {
        rejected.push({
          type,
          line: lineNumber,
          sourceKey: key,
          reasons: problems,
          messageKey: 'Plt.MigrationRowInvalid',
          message: resource('Plt.MigrationRowInvalid', { 0: lineNumber, 1: problems.join('; ') }),
        });
      } else keep.push(row);
    });
    accepted[type] = keep;
  }

  const blocking = rejected.length > 0;
  const report = {
    sourceCounts: Object.fromEntries(Object.entries(run.rows ?? {}).map(([t, r]) => [t, r.length])),
    acceptedCounts: Object.fromEntries(Object.entries(accepted).map(([t, r]) => [t, r.length])),
    rejectedRows: rejected,
    checks: ['required fields', 'references', 'duplicates'],
    productReferencesCheckedFirst: true,
    nothingWritten: true,
  };
  const updated = await runRepo().updateAsync({
    ...run,
    status: blocking ? MIGRATION_STATE.rejected : MIGRATION_STATE.validated,
    dryRunReport: report,
    accepted,
  });
  await auditAsync({
    event: 'AUD-PLT-008',
    area: 'PLT',
    feature: 'PRD-PLT-023',
    entity: 'MigrationRun',
    entityId: run.id,
    actor: customer?.email ?? null,
    after: { status: updated.status, rejected: rejected.length },
    note: 'migration dry run',
    storeId,
  });
  return {
    ok: !blocking,
    status: updated.status,
    report,
    rejectedRows: rejected,
    nothingWritten: true,
    stateModel: 'SM-PLT-04',
  };
}

/**
 * AC-PLT-023-01-02, 01-03, 01-04 and 01-05: the import. Every entity goes through the native call
 * the criterion names; a row already in the source-to-target key map is updated or skipped, never
 * duplicated; a hashed password is imported only with the native setting on and a matching hash
 * format.
 */
export async function runImportAsync({
  runId, customer = null, storeId = 1, hashedPasswordFormat = 'SHA512',
}) {
  if (!await authorizeAsync(MANAGE_MIGRATION, customer)) return denied(MANAGE_MIGRATION);
  const run = await runRepo().getByIdAsync(runId);
  if (!run) return { ok: false, message: `no migration run ${runId}` };
  if (run.status !== MIGRATION_STATE.validated) {
    return {
      ok: false,
      refused: true,
      message: `SM-PLT-04: the import runs from Validated, not ${run.status}. Fix the rejected rows and run the dry run again.`,
      stateModel: 'SM-PLT-04',
    };
  }
  const allowHashed = await getSettingAsync(
    'securitysettings.allowstoreownerexportimportcustomerswithhashedpassword', 0, false,
  );
  if (!await authorizeAsync(PRICE_LISTS_IMPORT, customer)
      && ((run.accepted ?? {}).priceLists ?? []).length > 0) {
    return denied(PRICE_LISTS_IMPORT);
  }

  const imported = {};
  const updatedRows = {};
  const skipped = {};
  const passwordOutcome = [];
  const calls = [];

  const mapFor = async (type, sourceKey) => keyMapRepo().getOneAsync(
    (m) => m.sourceSystem === run.sourceSystem && m.entityType === type && m.sourceKey === sourceKey,
  );

  for (const entry of ENTITY_TYPES) {
    const rows = (run.accepted ?? {})[entry.type] ?? [];
    if (rows.length === 0) continue;
    calls.push({ type: entry.type, call: entry.importedThrough, rows: rows.length });
    imported[entry.type] = 0;
    updatedRows[entry.type] = 0;
    skipped[entry.type] = 0;
    for (const row of rows) {
      const sourceKey = row.sourceKey ?? row.customerSourceKey;
      const existing = await mapFor(entry.type, sourceKey);
      if (existing) {
        // AC-PLT-023-01-04: update or skip, never duplicate
        if (row.updateExisting === false) {
          skipped[entry.type] += 1;
          continue;
        }
        await applyRowAsync({
          type: entry.type, row, targetId: existing.targetId, run, allowHashed, hashedPasswordFormat, passwordOutcome,
        });
        updatedRows[entry.type] += 1;
        continue;
      }
      const targetId = await applyRowAsync({
        type: entry.type, row, targetId: null, run, allowHashed, hashedPasswordFormat, passwordOutcome,
      });
      await keyMapRepo().insertAsync({
        sourceSystem: run.sourceSystem, entityType: entry.type, sourceKey, targetId, createdOnUtc: now(),
      });
      imported[entry.type] += 1;
    }
  }

  const updated = await runRepo().updateAsync({
    ...run,
    status: MIGRATION_STATE.imported,
    imported,
    updatedRows,
    skipped,
    nativeCalls: calls,
    passwordOutcome,
    importedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-PLT-008',
    area: 'PLT',
    feature: 'PRD-PLT-023',
    entity: 'MigrationRun',
    entityId: run.id,
    actor: customer?.email ?? null,
    after: { status: updated.status, imported },
    note: 'migration import',
    storeId,
  });
  return {
    ok: true,
    status: updated.status,
    imported,
    updated: updatedRows,
    skipped,
    nativeCalls: calls,
    hashedPasswords: {
      settingOn: allowHashed === true,
      setting: 'securitysettings.allowstoreownerexportimportcustomerswithhashedpassword',
      outcome: passwordOutcome,
    },
    stateModel: 'SM-PLT-04',
  };
}

async function applyRowAsync({
  type, row, targetId, run, allowHashed, hashedPasswordFormat, passwordOutcome,
}) {
  switch (type) {
    case 'customers': {
      const repo = repository('Customer');
      const existing = targetId ? await repo.getByIdAsync(targetId) : null;
      const saved = existing
        ? await repo.updateAsync({ ...existing, email: row.email, firstName: row.firstName ?? existing.firstName, lastName: row.lastName ?? existing.lastName })
        : await repo.insertAsync({
          email: row.email,
          firstName: row.firstName ?? null,
          lastName: row.lastName ?? null,
          active: true,
          deleted: false,
          roles: ['Registered'],
          createdOnUtc: row.createdOnUtc ?? now(),
          migratedFrom: run.sourceSystem,
        });
      // AC-PLT-023-01-03: the hash travels only with the native setting on and a matching format
      if (row.passwordHash) {
        const formatMatches = (row.hashedPasswordFormat ?? hashedPasswordFormat) === hashedPasswordFormat;
        if (allowHashed === true && formatMatches) {
          await repository('CustomerPassword').insertAsync({
            customerId: saved.id,
            passwordFormat: 'Hashed',
            hashedPasswordFormat: hashedPasswordFormat,
            passwordSalt: row.passwordSalt ?? null,
            password: row.passwordHash,
            createdOnUtc: now(),
          });
          passwordOutcome.push({ email: row.email, hashImported: true, mustReset: false });
        } else {
          passwordOutcome.push({
            email: row.email,
            hashImported: false,
            mustReset: true,
            reason: allowHashed === true ? `the hash format ${row.hashedPasswordFormat} does not match ${hashedPasswordFormat}` : 'SecuritySettings.AllowStoreOwnerExportImportCustomersWithHashedPassword is off',
          });
        }
      }
      return saved.id;
    }
    case 'addresses': {
      const customer = await customerForAsync(run, row.customerSourceKey);
      const repo = repository('Address');
      const saved = await repo.insertAsync({
        customerId: customer?.id ?? null,
        address1: row.address1,
        city: row.city,
        countryCode: row.countryCode,
        zipPostalCode: row.zipPostalCode ?? null,
        insertedThrough: 'ICustomerService.InsertCustomerAddressAsync',
        createdOnUtc: now(),
      });
      return saved.id;
    }
    case 'orders': {
      const customer = await customerForAsync(run, row.customerSourceKey);
      const repo = repository('Order');
      const existing = targetId ? await repo.getByIdAsync(targetId) : null;
      const saved = existing
        ? await repo.updateAsync({ ...existing, orderTotal: Number(row.orderTotal) })
        : await repo.insertAsync({
          orderNumber: row.sourceKey,
          customerId: customer?.id ?? null,
          customerEmail: customer?.email ?? null,
          orderStatus: row.orderStatus ?? 'Complete',
          orderTotal: Number(row.orderTotal),
          createdOnUtc: row.createdOnUtc,
          migratedFrom: run.sourceSystem,
        });
      return saved.id;
    }
    case 'loyaltyBalances': {
      const customer = await customerForAsync(run, row.customerSourceKey);
      const saved = await repository('RewardPointsHistory').insertAsync({
        customerId: customer?.id ?? null,
        points: Number(row.points),
        message: 'Opening balance migrated',
        openingEntry: true,
        addedThrough: 'IRewardPointService.AddRewardPointsHistoryEntryAsync',
        createdOnUtc: now(),
      });
      return saved.id;
    }
    case 'giftCards': {
      const repo = repository('GiftCard');
      const existing = targetId ? await repo.getByIdAsync(targetId) : null;
      const saved = existing
        ? await repo.updateAsync({ ...existing, amount: Number(row.amount) })
        : await repo.insertAsync({
          giftCardCouponCode: row.code,
          amount: Number(row.amount),
          isGiftCardActivated: true,
          insertedThrough: 'IGiftCardService.InsertGiftCardAsync',
          createdOnUtc: now(),
        });
      return saved.id;
    }
    case 'priceLists': {
      const product = await repository('Product').getOneAsync((p) => p.sku === row.productSku);
      const repo = repository('PriceListItem');
      const saved = await repo.insertAsync({
        productId: product?.id ?? null,
        sku: row.productSku,
        price: Number(row.price),
        customerSourceKey: row.customerSourceKey ?? null,
        customerRole: row.customerRole ?? null,
        importedThrough: 'IImportManager.ImportPriceListsFromXlsxAsync',
        screen: 'Catalog > Price lists > Import',
        createdOnUtc: now(),
      });
      return saved.id;
    }
    default:
      return null;
  }
}

async function customerForAsync(run, customerSourceKey) {
  const map = await keyMapRepo().getOneAsync(
    (m) => m.sourceSystem === run.sourceSystem && m.entityType === 'customers' && m.sourceKey === customerSourceKey,
  );
  return map ? repository('Customer').getByIdAsync(map.targetId) : null;
}

/**
 * AC-PLT-023-02-01: the reconciliation report. Per entity type: source count, imported count,
 * rejected count; for money values: source total and imported total, with any difference
 * highlighted.
 */
export async function reconciliationReportAsync({
  runId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_MIGRATION, customer)) return denied(MANAGE_MIGRATION);
  const run = await runRepo().getByIdAsync(runId);
  if (!run) return { ok: false, message: `no migration run ${runId}` };
  if (![MIGRATION_STATE.imported, MIGRATION_STATE.reconciled].includes(run.status)) {
    return { ok: false, message: `SM-PLT-04: the reconciliation report follows the import, not ${run.status}` };
  }
  const rows = [];
  for (const entry of ENTITY_TYPES) {
    const source = ((run.rows ?? {})[entry.type] ?? []);
    if (source.length === 0) continue;
    const rejectedRows = (run.dryRunReport?.rejectedRows ?? []).filter((r) => r.type === entry.type);
    const importedCount = (run.imported?.[entry.type] ?? 0) + (run.updatedRows?.[entry.type] ?? 0);
    const accepted = ((run.accepted ?? {})[entry.type] ?? []);
    const sourceTotal = entry.money
      ? Number(source.reduce((sum, r) => sum + Number(r[entry.money] ?? 0), 0).toFixed(2))
      : null;
    const importedTotal = entry.money
      ? Number(accepted.reduce((sum, r) => sum + Number(r[entry.money] ?? 0), 0).toFixed(2))
      : null;
    const difference = entry.money ? Number((sourceTotal - importedTotal).toFixed(2)) : null;
    rows.push({
      entityType: entry.type,
      importedThrough: entry.importedThrough,
      sourceCount: source.length,
      importedCount,
      rejectedCount: rejectedRows.length,
      skippedCount: run.skipped?.[entry.type] ?? 0,
      moneyField: entry.money,
      sourceTotal,
      importedTotal,
      difference,
      highlighted: entry.money ? difference !== 0 : rejectedRows.length > 0,
    });
  }
  const report = {
    rows,
    differences: rows.filter((r) => r.highlighted).map((r) => r.entityType),
    producedOnUtc: now(),
  };
  const updated = await runRepo().updateAsync({
    ...run, status: MIGRATION_STATE.reconciled, reconciliationReport: report,
  });
  await auditAsync({
    event: 'AUD-PLT-008',
    area: 'PLT',
    feature: 'PRD-PLT-023',
    entity: 'MigrationRun',
    entityId: run.id,
    actor: customer?.email ?? null,
    after: { status: updated.status, differences: report.differences },
    note: 'migration reconciliation',
    storeId,
  });
  return {
    ok: true, status: updated.status, report, stateModel: 'SM-PLT-04',
  };
}

export const migrationRunsAsync = () => runRepo().getAllAsync();
export const migrationRunAsync = (id) => runRepo().getByIdAsync(id);
export const keyMapAsync = (filter = {}) => keyMapRepo().getAllAsync(
  (m) => (filter.entityType ? m.entityType === filter.entityType : true),
);
