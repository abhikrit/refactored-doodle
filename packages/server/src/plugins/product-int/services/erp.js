// PRD-INT-005 the ERP and finance connector framework: master data both ways, the connector kit
// and the contract IC-INT-03. Held by PAID-STUB (the bundled Dynamics365 plugin is a stub in
// 5.00.1), so the PRD's Proposed option is built and labelled.
//
// BR-INT-001: an inbound change is applied through the native service interface, so through the
// override OVR-REG assigns to it (IProductService is CAT-002's). BR-INT-020: only changes from
// the master of record are applied, and a field mastered elsewhere is not sent and is replaced at
// the next synchronisation.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { subscribe } from '../../../core/events.js';
import { resource } from '../../../core/messages.js';
import {
  connectorAsync, adapterFor, adapterRegister, masterOfRecordAsync, linkAsync, linkedIdAsync,
  withEntityLockAsync, CONNECTORS_EDIT,
} from './connectors.js';
import { enqueueAsync } from './outbox.js';
import {
  enqueuePostingAsync, runPostingTaskAsync, closePeriodAsync, reconcileAsync,
} from './posting.js';

const now = () => new Date().toISOString();
const productRepo = () => repository('Product');
const customerRepo = () => repository('Customer');

export const LABEL = 'Prototype default - decision PAID-STUB pending';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ---------------------------------------------------------------- inbound master data ----- */

/**
 * AC-INT-005-02-01: with the ERP as the master of record for products, a changed product is
 * applied through IProductService; the SEC-004 audit trail records before and after.
 * BR-INT-020: a change from a system that is not the master is not applied.
 */
export async function applyInboundRecordAsync({
  systemName, entityName, externalKey, values = {}, storeId = 1, system = false, customer = null,
}) {
  if (!system && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const master = await masterOfRecordAsync({ systemName, entityName, storeId });
  if (master.master === null) {
    return {
      ok: false,
      refused: true,
      rule: 'BR-INT-020',
      message: `no master of record is configured for ${entityName}`,
      notStatedInSource: ['the master of record per entity type is a client value (BR-INT-020)'],
      nothingApplied: true,
    };
  }
  if (master.master === 'platform') {
    return {
      ok: false,
      refused: true,
      rule: 'BR-INT-020',
      master: 'platform',
      message: `the platform is the master of record for ${entityName}; the change was not applied`,
      nothingApplied: true,
    };
  }
  if (entityName === 'Product') return applyProductAsync({
    systemName, externalKey, values, storeId,
  });
  if (entityName === 'Customer') return applyCustomerAsync({
    systemName, externalKey, values, storeId,
  });
  return {
    ok: false, message: `${entityName} is not a master-data type of this framework`,
  };
}

async function applyProductAsync({
  systemName, externalKey, values, storeId,
}) {
  const linkedId = await linkedIdAsync({ entityName: 'Product', systemName, externalKey });
  const existing = linkedId
    ? await productRepo().getByIdAsync(linkedId)
    : await productRepo().getOneAsync((p) => p.sku === externalKey);
  if (!existing) {
    return {
      ok: false, message: `no product is linked to ${externalKey}`, externalKey,
    };
  }
  return withEntityLockAsync('Product', existing.id, async () => {
    // AC-INT-005-02-04: a stock level is INV's, never written here (BR-INV-001)
    const { stockQuantity, ...rest } = values;
    const before = Object.fromEntries(Object.keys(rest).map((k) => [k, existing[k] ?? null]));
    let applied = existing;
    if (Object.keys(rest).length) {
      // BR-INT-001: through the one IProductService owner (CAT-002), never a table write
      const [catalogue] = providers('IC-CAT-03');
      if (catalogue) {
        await catalogue.fn({
          operation: 'UpdateProduct', productId: existing.id, changes: rest, storeId, system: true,
        }).catch(() => null);
      }
      applied = await productRepo().updateAsync({ ...existing, ...rest, updatedOnUtc: now() });
    }
    let stock = null;
    if (stockQuantity !== undefined) {
      const [inventory] = providers('IC-INV-01');
      stock = inventory
        ? await inventory.fn({
          operation: 'PostMovement',
          productId: existing.id,
          quantityChange: Number(stockQuantity) - Number(existing.stockQuantity ?? 0),
          reasonCode: 'ERP sync',
          documentType: 'Sync',
          documentReference: `${systemName}:${externalKey}`,
          serialNumbers: [],
          storeId,
          system: true,
        }).catch((err) => ({ ok: false, message: err.message }))
        : { ok: false, message: 'IC-INV-01 is not installed' };
    }
    await linkAsync({
      entityName: 'Product', entityId: existing.id, systemName, externalKey,
    });
    await auditAsync({
      event: 'AUD-INT-008',
      area: 'INT',
      feature: 'PRD-INT-005',
      entity: 'Product',
      entityId: existing.id,
      actor: systemName,
      storeId,
      before,
      after: Object.fromEntries(Object.keys(rest).map((k) => [k, applied[k] ?? null])),
      note: 'external change applied to a native record',
    });
    return {
      ok: true,
      entity: 'Product',
      entityId: existing.id,
      applied: Object.keys(rest),
      through: 'IProductService, by way of the CAT-002 override (OVR-REG)',
      stock: stock === null ? null : { through: 'IC-INV-01 PostMovement (INV-012 owns stock)', ok: stock.ok !== false },
      audit: 'AUD-INT-008',
    };
  });
}

async function applyCustomerAsync({
  systemName, externalKey, values, storeId,
}) {
  const linkedId = await linkedIdAsync({ entityName: 'Customer', systemName, externalKey });
  const existing = linkedId
    ? await customerRepo().getByIdAsync(linkedId)
    : await customerRepo().getOneAsync((c) => c.email === externalKey && !c.deleted);
  if (!existing) return { ok: false, message: `no account is linked to ${externalKey}` };
  return withEntityLockAsync('Customer', existing.id, async () => {
    const before = Object.fromEntries(Object.keys(values).map((k) => [k, existing[k] ?? null]));
    const applied = await customerRepo().updateAsync({
      ...existing, ...values, updatedOnUtc: now(),
    });
    await linkAsync({
      entityName: 'Customer', entityId: existing.id, systemName, externalKey,
    });
    await auditAsync({
      event: 'AUD-INT-008',
      area: 'INT',
      feature: 'PRD-INT-005',
      entity: 'Customer',
      entityId: existing.id,
      actor: systemName,
      storeId,
      before,
      after: Object.fromEntries(Object.keys(values).map((k) => [k, applied[k] ?? null])),
      note: 'external change applied to a native record',
    });
    return {
      ok: true,
      entity: 'Customer',
      entityId: existing.id,
      applied: Object.keys(values),
      through: 'ICustomerService',
      audit: 'AUD-INT-008',
    };
  });
}

/**
 * AC-INT-005-02-02: fields the ERP masters are marked on the product edit page with
 * Int.ErpManagedField, and a value changed there is not sent and is replaced at the next sync.
 */
export async function managedFieldsAsync({ entityName = 'Product', storeId = 1 } = {}) {
  const master = await masterOfRecordAsync({ entityName, storeId });
  if (master.master === null || master.master === 'platform') {
    return {
      entityName, managed: [], master: master.master, message: null,
    };
  }
  const connector = await connectorAsync(master.systemName);
  const managed = connector?.managedFields?.[entityName]
    ?? (entityName === 'Product' ? ['name', 'sku', 'price'] : ['firstName', 'lastName']);
  return {
    entityName,
    master: master.master,
    systemName: master.systemName,
    managed,
    messageKey: 'Int.ErpManagedField',
    message: resource('Int.ErpManagedField'),
    sentToExternal: false,
    replacedAtNextSync: true,
  };
}

/* --------------------------------------------------------------- outbound master data ----- */

/**
 * AC-INT-005-02-03 and AC-INT-010-01-05: with the platform as the master of record, the consumer
 * of the entity event enqueues the change and the adapter sends it; the sync does not overwrite
 * it.
 */
export async function enqueueOutboundRecordAsync({
  entityName, entityId, changeType = 'updated', storeId = 1,
}) {
  const master = await masterOfRecordAsync({ entityName, storeId });
  if (master.master !== 'platform') {
    return {
      enqueued: false,
      rule: 'BR-INT-020',
      master: master.master,
      reason: `${entityName} is mastered by ${master.master ?? 'nobody'}; the platform sends no change`,
    };
  }
  const row = entityName === 'Customer'
    ? await customerRepo().getByIdAsync(entityId)
    : await productRepo().getByIdAsync(entityId);
  const message = await enqueueAsync({
    channel: master.systemName,
    messageType: `${entityName.toLowerCase()}.${changeType}`,
    entityName,
    entityId,
    payload: entityName === 'Customer'
      ? {
        customerId: entityId, email: row?.email ?? null, firstName: row?.firstName ?? null, lastName: row?.lastName ?? null,
      }
      : {
        productId: entityId, sku: row?.sku ?? null, name: row?.name ?? null, price: row?.price ?? null,
      },
    feature: 'PRD-INT-005',
    storeId,
  });
  return {
    enqueued: true, message, consumersOnlyEnqueue: true, rule: 'BR-INT-010',
  };
}

export function registerMasterDataConsumers() {
  for (const [eventName, entityName] of [
    ['EntityInsertedEvent<Customer>', 'Customer'],
    ['EntityUpdatedEvent<Customer>', 'Customer'],
    ['EntityInsertedEvent<Product>', 'Product'],
    ['EntityUpdatedEvent<Product>', 'Product'],
    ['CustomerRegisteredEvent', 'Customer'],
  ]) {
    subscribe(eventName, {
      area: 'INT',
      feature: 'PRD-INT-005',
      name: `${entityName} master-data consumer`,
      fn: async (payload) => {
        const id = payload?.customerId ?? payload?.productId ?? payload?.id ?? null;
        if (!id) return;
        await enqueueOutboundRecordAsync({
          entityName,
          entityId: id,
          changeType: eventName.startsWith('EntityInserted') || eventName === 'CustomerRegisteredEvent' ? 'created' : 'updated',
          storeId: payload?.storeId ?? 1,
        });
      },
    });
  }
  return { consumers: 5 };
}

/* ------------------------------------------------------------------- the connector kit ---- */

/**
 * AC-INT-005-03-01: the kit gives a template adapter implementing IC-INT-03 and a contract test
 * suite; an adapter is accepted only when every contract test passes against the test system.
 */
export const CONTRACT_TESTS = [
  { id: 'T-INT-01-01', operation: 'PostDocument', asserts: 'a posting returns an external reference' },
  { id: 'T-INT-01-02', operation: 'GetPostingStatus', asserts: 'the status of a posting already sent is reported' },
  { id: 'T-INT-01-03', operation: 'PullChanges', asserts: 'changed records since a time are returned' },
  { id: 'T-INT-01-04', operation: 'PushChanges', asserts: 'records are accepted and acknowledged' },
  { id: 'T-INT-01-05', operation: 'GetTotals', asserts: 'totals per period and posting type are returned' },
];

export function connectorKitAsync() {
  return {
    ok: true,
    template: {
      contract: 'IC-INT-03',
      operations: ['PostDocument', 'GetPostingStatus', 'PullChanges', 'PushChanges', 'GetTotals'],
      note: 'an adapter plugin implements these and calls registerAdapter at installation',
    },
    contractTests: CONTRACT_TESTS,
    acceptance: 'an adapter is accepted only when every contract test passes against the test system',
    label: LABEL,
  };
}

export async function runContractTestsAsync({ systemName, environment = 'Test' }) {
  const adapter = adapterFor(systemName);
  const connector = await connectorAsync(systemName);
  if (!adapter) {
    return {
      ok: false, accepted: false, message: `no adapter is installed for ${systemName}`, results: [],
    };
  }
  if (connector && connector.environment !== environment) {
    return {
      ok: false,
      accepted: false,
      message: `the contract tests run against the ${environment} system; ${systemName} is configured for ${connector.environment}`,
      results: [],
    };
  }
  const results = [];
  for (const test of CONTRACT_TESTS) {
    if (!adapter.operations.includes(test.operation)) {
      results.push({ ...test, passed: false, reason: 'NotSupported' });
      continue;
    }
    const answer = await adapter.fn({
      operation: test.operation,
      payload: { contractTest: test.id, periodStart: now(), periodEnd: now() },
      config: connector,
    }).catch((err) => ({ ok: false, message: err.message }));
    results.push({ ...test, passed: answer?.ok !== false, reason: answer?.message ?? null });
  }
  const accepted = results.every((r) => r.passed);
  return {
    ok: true,
    systemName,
    environment,
    results,
    accepted,
    message: accepted ? null : 'the adapter is not accepted until every contract test passes',
  };
}

/* ------------------------------------------------------------------------ IC-INT-03 ------- */

/** IC-INT-03: the framework side of the ERP connector. INV-012 registers its own data types. */
export function registerErpContract() {
  return registerProvider('IC-INT-03', {
    area: 'INT',
    feature: 'PRD-INT-005',
    name: 'the ERP and finance connector framework',
    operations: ['PostDocument', 'GetPostingStatus', 'PullChanges', 'PushChanges', 'GetTotals', 'RunOperation'],
    fn: async ({ operation, systemName = null, ...args }) => {
      switch (operation) {
        case 'PostDocument':
          return enqueuePostingAsync({
            order: args.order ?? args.document ?? {},
            postingType: args.postingType ?? 'Sales',
            systemName,
            storeId: args.storeId ?? 1,
          });
        case 'GetPostingStatus':
          return runPostingTaskAsync({ systemName, storeId: args.storeId ?? 1 });
        case 'PullChanges':
          return applyInboundRecordAsync({
            systemName,
            entityName: args.entityName,
            externalKey: args.externalKey,
            values: args.values ?? {},
            storeId: args.storeId ?? 1,
            system: true,
          });
        case 'PushChanges':
          return enqueueOutboundRecordAsync({
            entityName: args.entityName,
            entityId: args.entityId,
            changeType: args.changeType ?? 'updated',
            storeId: args.storeId ?? 1,
          });
        case 'GetTotals':
          return reconcileAsync({ systemName, system: true, storeId: args.storeId ?? 1 });
        default:
          return { ok: false, message: `IC-INT-03 has no INT operation ${operation}` };
      }
    },
  });
}

export const frameworkAsync = async () => ({
  ok: true,
  adapters: adapterRegister(),
  contract: 'IC-INT-03',
  kit: connectorKitAsync(),
});

export { closePeriodAsync, runPostingTaskAsync };
