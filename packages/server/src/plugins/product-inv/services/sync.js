// PRD-INV-012 WMS/ERP stock synchronisation and PRD-INV-013 Inventory analytics.
//
// BR-INV-090: INV-012 runs on the INT-005 framework (IC-INT-03). An inbound message is applied
// once per external message ID (BR-INT-021), the master of record is set per data type
// (BR-INT-020), and an outbound message goes to the single INT-004 outbox (IC-INT-09 Enqueue);
// the INV consumer only enqueues.
// BR-INV-100: units sold are the order lines of orders placed in the period, cancelled orders
// excluded; sellable stock is GetTotalStockQuantityAsync including BR-INV-071; a daily snapshot
// of sellable stock per product and warehouse is taken by a scheduled task.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { subscribe } from '../../../core/events.js';
import { isEnabledAsync } from '../../product-plt/services/registry.js';
import {
  postMovementAsync, saveReasonAsync, INVENTORY_METHOD, STOCK_VIEW,
} from './stock.js';

const now = () => new Date().toISOString();
const DAY = 86400000;
const inboundRepo = () => repository('SyncInboundRecord');
const conflictRepo = () => repository('SyncConflict');
const triggerRepo = () => repository('PurchaseTrigger');
const snapshotRepo = () => repository('StockSnapshot');
const productRepo = () => repository('Product');

export const SYNC_EDIT = 'Inventory.Core.Sync.CreateEditDelete';
export const ANALYTICS_VIEW = 'Inventory.Core.Analytics.View';

/** The data types the connector carries, each with its own master of record (BR-INT-020). */
export const DATA_TYPES = ['stock level', 'movement', 'purchase order', 'valuation'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/**
 * AC-INV-013-01-03: a seller opens the reports too. The chapter gives Analytics.View to the
 * platform roles and Stock.View to "Vendors (own products only)", so a seller holding Stock.View
 * reaches the reports and every one of them is scoped to that seller's products.
 */
async function mayReadAnalyticsAsync(customer) {
  if (await authorizeAsync(ANALYTICS_VIEW, customer)) return true;
  if (customer?.vendorId && await authorizeAsync(STOCK_VIEW, customer)) return true;
  return false;
}

export async function syncConfigAsync({ storeId = 1 } = {}) {
  const direction = await getSettingAsync('inv.sync.direction', storeId);
  const masters = await getSettingAsync('inv.sync.masterofrecord', storeId);
  const valuationMethod = await getSettingAsync('inv.sync.valuationmethod', storeId);
  const purchaseTriggers = await getSettingAsync('inv.sync.purchasetriggersenabled', storeId);
  const valuation = await getSettingAsync('inv.sync.valuationenabled', storeId);
  return {
    direction: direction ?? null,
    masterOfRecord: masters && typeof masters === 'object' ? masters : {},
    valuationEnabled: valuation === true,
    valuationMethod: valuationMethod ?? 'quantity x Product.ProductCost',
    purchaseTriggersEnabled: purchaseTriggers === true,
    dataTypes: DATA_TYPES,
    framework: 'PRD-INT-005 (IC-INT-03)',
    settings: [
      'inv.sync.direction', 'inv.sync.masterofrecord', 'inv.sync.valuationenabled',
      'inv.sync.valuationmethod', 'inv.sync.purchasetriggersenabled',
    ],
  };
}

/**
 * AC-INV-012-01-01, 01-03 and 01-04: an inbound stock level. The difference from platform stock
 * is posted through IC-INV-01 with reason ERP sync, once per external message ID.
 */
export async function applyInboundStockLevelAsync({
  externalMessageId, sku, warehouseCode, quantity, dataType = 'stock level', storeId = 1,
  gateways = null,
}) {
  const on = await isEnabledAsync('PRD-INV-012', storeId).catch(() => true);
  if (on === false) {
    return {
      ok: false, featureOff: true, contract: 'IC-PLT-02', nothingChanged: true,
    };
  }
  if (!externalMessageId) {
    return { ok: false, message: 'an inbound message carries its id', nothingChanged: true };
  }
  const seen = await inboundRepo()
    .getOneAsync((r) => r.externalMessageId === externalMessageId);
  if (seen) {
    return {
      ok: true,
      duplicate: true,
      appliedOnce: true,
      createdNothing: true,
      recordId: seen.id,
      rule: 'BR-INT-021',
    };
  }
  const product = await productRepo().getOneAsync((p) => p.sku === sku && p.deleted !== true);
  if (!product) {
    return {
      ok: false,
      mapping: 'unknown SKU',
      sku,
      nothingChanged: true,
      message: `no product has the code ${sku}`,
    };
  }
  const extension = warehouseCode
    ? await repository('WarehouseExtension').getOneAsync((e) => e.code === warehouseCode)
    : null;
  if (warehouseCode && !extension) {
    return {
      ok: false,
      mapping: 'unknown warehouse code',
      warehouseCode,
      nothingChanged: true,
      message: `no warehouse has the code ${warehouseCode}`,
    };
  }
  const warehouseId = extension?.warehouseId ?? null;
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const stock = await getTotalStockQuantityAsync({
    productId: product.id, warehouseId, storeId,
  });
  const config = await syncConfigAsync({ storeId });
  const master = config.masterOfRecord[dataType] ?? null;
  const record = await inboundRepo().insertAsync({
    externalMessageId,
    sku,
    warehouseCode,
    warehouseId,
    dataType,
    externalQuantity: Number(quantity),
    platformQuantity: Number(stock.nativeTotal),
    status: 'Applied',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });

  // AC-INV-012-01-04: where both sides changed since the last sync, the master wins and the
  // conflict is listed with both values. "Both changed" means: the platform wrote stock history
  // for this product after the last applied inbound message, and the external value differs.
  const lastSync = (await inboundRepo()
    .getAllAsync((r) => r.sku === sku && Number(r.id) !== Number(record.id)))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)))[0] ?? null;
  const changedHere = lastSync === null
    ? []
    : (await repository('StockQuantityHistory')
      .getAllAsync((h) => Number(h.productId) === Number(product.id)
        && (warehouseId === null || Number(h.warehouseId ?? -1) === Number(warehouseId))
        && new Date(h.createdOnUtc).getTime() >= new Date(lastSync.createdOnUtc).getTime()
        && !String(h.message ?? '').includes(lastSync.externalMessageId)));
  const bothChanged = changedHere.length > 0
    && Number(quantity) !== Number(stock.nativeTotal);
  let conflict = null;
  if (bothChanged) {
    conflict = await conflictRepo().insertAsync({
      sku,
      warehouseCode,
      dataType,
      externalValue: Number(quantity),
      platformValue: Number(stock.nativeTotal),
      masterOfRecord: master,
      status: 'Open',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    await auditAsync({
      event: 'AUD-INV-010',
      area: 'INV',
      feature: 'PRD-INV-012',
      entity: 'SyncConflict',
      entityId: conflict.id,
      actor: 'the stock sync',
      storeId,
      after: {
        sku, externalValue: Number(quantity), platformValue: Number(stock.nativeTotal), master,
      },
      note: 'both sides changed since the last sync',
    });
  }
  // the master decides whether the external value is written at all
  const externalWins = master === null || master === 'external' || master === 'ERP';
  let movement = null;
  const difference = Number(quantity) - Number(stock.nativeTotal);
  if (externalWins && difference !== 0) {
    await saveReasonAsync({
      code: 'ERP sync', name: 'ERP sync', system: true, storeId,
    });
    movement = await postMovementAsync({
      productId: product.id,
      warehouseId,
      quantityChange: difference,
      reasonCode: 'ERP sync',
      documentType: 'Sync',
      documentReference: externalMessageId,
      externalMessageId,
      storeId,
      system: true,
      gateways,
    });
  }
  await auditAsync({
    event: 'AUD-INV-010',
    area: 'INV',
    feature: 'PRD-INV-012',
    entity: 'SyncInboundRecord',
    entityId: record.id,
    actor: 'the stock sync',
    storeId,
    after: {
      sku, externalMessageId, difference, applied: movement !== null, master,
    },
    note: 'inbound sync message applied',
  });
  return {
    ok: true,
    record,
    difference,
    applied: movement !== null,
    adjustmentStatus: movement?.status ?? null,
    historyMessageCarriesTheMessageId: movement !== null,
    masterOfRecord: master,
    externalWins,
    conflict,
    framework: 'PRD-INT-005 (IC-INT-03 PullChanges)',
    rule: 'BR-INV-090',
  };
}

/** AC-INV-012-01-02: the outbound message the consumer only enqueues. */
export async function enqueueOutboundMovementAsync({
  movement, storeId = 1,
}) {
  const [outbox] = providers('IC-INT-09');
  const payload = {
    channel: 'stock sync',
    productId: movement.productId ?? null,
    sku: movement.sku ?? null,
    warehouseId: movement.warehouseId ?? null,
    quantityChange: movement.quantityChange ?? null,
    reasonCode: movement.reasonCode ?? null,
    documentType: movement.documentType ?? null,
    documentReference: movement.documentReference ?? null,
    at: now(),
  };
  if (!outbox) {
    // the one outbox is PRD-INT-004's; without it the message waits in the INV queue
    const queued = await repository('StockSyncQueue').insertAsync({
      ...payload, status: 'Queued', createdOnUtc: now(), storeId: Number(storeId),
    });
    return {
      ok: true,
      enqueued: true,
      consumersOnlyEnqueue: true,
      hostInstalled: false,
      owner: 'PRD-INT-004',
      queued,
      channel: 'stock sync',
    };
  }
  const out = await outbox.fn({
    operation: 'Enqueue', channel: 'stock sync', payload, storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: true,
    enqueued: out?.ok !== false,
    consumersOnlyEnqueue: true,
    outbox: 'the single PRD-INT-004 outbox',
    contract: 'IC-INT-09 Enqueue',
    message: out?.message ?? null,
    channel: 'stock sync',
  };
}

/** AC-INV-012-02-01: the valuation run. */
export async function runValuationAsync({ storeId = 1, customer = null, system = false } = {}) {
  if (!system && !await authorizeAsync(SYNC_EDIT, customer)) return denied(SYNC_EDIT);
  const config = await syncConfigAsync({ storeId });
  if (config.valuationEnabled !== true) {
    return {
      ok: true,
      sent: false,
      valuationEnabled: false,
      setting: 'inv.sync.valuationenabled',
      note: 'valuation is not switched on',
    };
  }
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const warehouses = await repository('Warehouse').getAllAsync((w) => w.deleted !== true);
  const lines = [];
  for (const product of await productRepo().getAllAsync((p) => p.deleted !== true
    && (p.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
      !== INVENTORY_METHOD.DontManageStock)) {
    const cost = Number(product.productCost ?? 0);
    if (product.useMultipleWarehouses === true) {
      for (const warehouse of warehouses) {
        // eslint-disable-next-line no-await-in-loop
        const row = await repository('ProductWarehouseInventory')
          .getOneAsync((i) => Number(i.productId) === Number(product.id)
            && Number(i.warehouseId) === Number(warehouse.id));
        if (!row) continue;
        // eslint-disable-next-line no-await-in-loop
        const stock = await getTotalStockQuantityAsync({
          productId: product.id, warehouseId: warehouse.id, storeId,
        });
        lines.push({
          sku: product.sku,
          warehouseCode: warehouse.code ?? null,
          quantity: stock.total,
          value: Math.round(stock.total * cost * 100) / 100,
        });
      }
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId });
    lines.push({
      sku: product.sku,
      warehouseCode: null,
      quantity: stock.total,
      value: Math.round(stock.total * cost * 100) / 100,
    });
  }
  const enqueued = await enqueueOutboundMovementAsync({
    movement: { documentType: 'Valuation', documentReference: `VAL-${Date.now().toString(36)}` },
    storeId,
  });
  return {
    ok: true,
    sent: true,
    lines,
    method: config.valuationMethod,
    methodStated: config.valuationMethod !== null,
    enqueued: enqueued.enqueued,
  };
}

/** AC-INV-012-02-02: the purchase trigger, sent once until stock rises again. */
export async function runPurchaseTriggerTaskAsync({ storeId = 1, gateways = null } = {}) {
  const config = await syncConfigAsync({ storeId });
  if (config.purchaseTriggersEnabled !== true) {
    return {
      ok: true,
      sent: 0,
      triggersEnabled: false,
      setting: 'inv.sync.purchasetriggersenabled',
      triggers: [],
    };
  }
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const sent = [];
  for (const product of await productRepo().getAllAsync((p) => p.deleted !== true
    && Number(p.minStockQuantity ?? 0) > 0)) {
    // eslint-disable-next-line no-await-in-loop
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId });
    const minimum = Number(product.minStockQuantity);
    // eslint-disable-next-line no-await-in-loop
    const open = await triggerRepo().getOneAsync((t) => Number(t.productId) === Number(product.id)
      && t.status === 'Sent');
    if (Number(stock.total) > minimum) {
      if (open) {
        // eslint-disable-next-line no-await-in-loop
        await triggerRepo().updateAsync({ ...open, status: 'Closed', closedOnUtc: now() });
      }
      continue;
    }
    if (open) continue;
    // eslint-disable-next-line no-await-in-loop
    const trigger = await triggerRepo().insertAsync({
      productId: product.id,
      sku: product.sku,
      warehouseId: product.warehouseId ?? null,
      quantityOnHand: Number(stock.total),
      minStockQuantity: minimum,
      status: 'Sent',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    // eslint-disable-next-line no-await-in-loop
    await enqueueOutboundMovementAsync({
      movement: {
        productId: product.id,
        sku: product.sku,
        documentType: 'PurchaseTrigger',
        documentReference: String(trigger.id),
        quantityChange: Number(stock.total),
      },
      storeId,
    });
    sent.push({
      sku: product.sku,
      warehouseId: product.warehouseId ?? null,
      quantityOnHand: Number(stock.total),
      triggerId: trigger.id,
    });
  }
  return {
    ok: true,
    sent: sent.length,
    triggers: sent,
    onceUntilStockRises: true,
    gateways: gateways === null ? null : 'given',
  };
}

/** AC-INV-012-03-01: a failed outbound message follows the INT-004 retry policy. */
export async function outboundDeliveryStateAsync({ reference, storeId = 1 }) {
  const [outbox] = providers('IC-INT-09');
  if (!outbox) {
    return {
      ok: true,
      hostInstalled: false,
      owner: 'PRD-INT-004',
      note: 'the retry policy, the dead-letter state and the replay are PRD-INT-004 and its message log',
      retryPolicy: 'SM-INT-01 RetryWaiting then DeadLettered',
      deadLetterEvent: 'Int.Core.MessageDeadLettered',
      permissionToReplay: 'Integrations.Core.Messages.Replay',
      reference,
      storeId: Number(storeId),
    };
  }
  const out = await outbox.fn({ operation: 'GetMessage', reference, storeId })
    .catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: true,
    hostInstalled: true,
    message: out,
    retryPolicy: 'SM-INT-01 RetryWaiting then DeadLettered',
    deadLetterEvent: 'Int.Core.MessageDeadLettered',
  };
}

export const inboundRecordsAsync = ({ storeId = 1 } = {}) => inboundRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
export const conflictsAsync = ({ status = null, storeId = 1 } = {}) => conflictRepo()
  .getAllAsync((c) => (status === null || c.status === status)
    && Number(c.storeId ?? storeId) === Number(storeId));

/** A conflict a user with the sync permission resolves. */
export async function resolveConflictAsync({
  conflictId, keep = 'external', customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(SYNC_EDIT, customer)) return denied(SYNC_EDIT);
  const conflict = await conflictRepo().getByIdAsync(Number(conflictId));
  if (!conflict) return { ok: false, message: 'no such conflict' };
  const saved = await conflictRepo().updateAsync({
    ...conflict,
    status: 'Resolved',
    kept: keep,
    resolvedBy: customer?.email ?? null,
    resolvedOnUtc: now(),
  });
  if (keep === 'external') {
    const product = await productRepo().getOneAsync((p) => p.sku === conflict.sku);
    const difference = Number(conflict.externalValue) - Number(conflict.platformValue);
    if (product && difference !== 0) {
      await saveReasonAsync({
        code: 'ERP sync', name: 'ERP sync', system: true, storeId,
      });
      await postMovementAsync({
        productId: product.id,
        quantityChange: difference,
        reasonCode: 'ERP sync',
        documentType: 'Sync',
        documentReference: `conflict ${conflict.id}`,
        storeId,
        system: true,
        gateways,
      });
    }
  }
  await auditAsync({
    event: 'AUD-INV-010',
    area: 'INV',
    feature: 'PRD-INV-012',
    entity: 'SyncConflict',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: 'Open' },
    after: { status: 'Resolved', kept: keep },
    note: 'sync conflict resolved',
  });
  return { ok: true, conflict: saved, kept: keep };
}

/* ======================================= PRD-INV-013 analytics ===================== */

/** BR-INV-100: the daily snapshot task. */
export async function runSnapshotTaskAsync({ storeId = 1, at = null } = {}) {
  const day = (at ? new Date(at) : new Date()).toISOString().slice(0, 10);
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const warehouses = await repository('Warehouse').getAllAsync((w) => w.deleted !== true);
  let taken = 0;
  for (const product of await productRepo().getAllAsync((p) => p.deleted !== true
    && (p.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
      !== INVENTORY_METHOD.DontManageStock)) {
    const places = product.useMultipleWarehouses === true
      ? warehouses
      : [{ id: null }];
    for (const warehouse of places) {
      // eslint-disable-next-line no-await-in-loop
      const stock = await getTotalStockQuantityAsync({
        productId: product.id, warehouseId: warehouse.id, storeId,
      });
      // eslint-disable-next-line no-await-in-loop
      const existing = await snapshotRepo()
        .getOneAsync((s) => Number(s.productId) === Number(product.id)
          && Number(s.warehouseId ?? -1) === Number(warehouse.id ?? -1)
          && s.day === day);
      const row = {
        productId: product.id,
        warehouseId: warehouse.id,
        day,
        sellableStock: Number(stock.total),
        storeId: Number(storeId),
      };
      // eslint-disable-next-line no-await-in-loop
      if (existing) await snapshotRepo().updateAsync({ ...existing, ...row });
      // eslint-disable-next-line no-await-in-loop
      else await snapshotRepo().insertAsync({ ...row, createdOnUtc: now() });
      taken += 1;
    }
  }
  return {
    ok: true, day, snapshots: taken, rule: 'BR-INV-100',
  };
}

/** The units sold in a period: order lines of orders placed then, cancelled orders excluded. */
async function unitsSoldAsync({
  productId, from, to, storeId = 1,
}) {
  const orders = await repository('Order')
    .getAllAsync((o) => Number(o.storeId ?? storeId) === Number(storeId)
      && o.orderStatus !== 'Cancelled'
      && String(o.createdOnUtc) >= String(from)
      && String(o.createdOnUtc) <= String(to));
  let units = 0;
  let value = 0;
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await repository('OrderItem')
      .getAllAsync((i) => Number(i.orderId) === Number(order.id)
        && Number(i.productId) === Number(productId));
    for (const item of items) {
      units += Number(item.quantity ?? 0);
      value += Number(item.subtotal ?? (Number(item.unitPrice ?? 0) * Number(item.quantity ?? 0)));
    }
  }
  return { units, value };
}

const periodOf = async (from, to, storeId) => {
  const days = await getSettingAsync('inv.analyticsperioddays', storeId);
  const end = to ?? new Date().toISOString();
  const start = from
    ?? new Date(new Date(end).getTime() - Number(days ?? 30) * DAY).toISOString();
  return {
    from: start,
    to: end,
    days: Math.max(1, Math.round((new Date(end).getTime() - new Date(start).getTime()) / DAY)),
    periodStated: days !== undefined && days !== null,
  };
};

/** AC-INV-013-01-01 and 01-03: the sell-rate report. */
export async function sellRateReportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await mayReadAnalyticsAsync(customer)) return denied(ANALYTICS_VIEW);
  const period = await periodOf(from, to, storeId);
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const lines = [];
  for (const product of await productRepo().getAllAsync((p) => p.deleted !== true
    && (p.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
      !== INVENTORY_METHOD.DontManageStock)) {
    if (customer?.vendorId && Number(product.vendorId ?? -1) !== Number(customer.vendorId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const sold = await unitsSoldAsync({
      productId: product.id, from: period.from, to: period.to, storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId });
    const perDay = sold.units === 0 ? 0 : Math.round((sold.units / period.days) * 100) / 100;
    lines.push({
      productId: product.id,
      name: product.name,
      sku: product.sku ?? null,
      unitsSold: sold.units,
      averagePerDay: perDay,
      sellableStock: stock.total,
      daysOfCover: sold.units === 0 ? null : Math.round((stock.total / perDay) * 10) / 10,
    });
  }
  return {
    ok: true,
    period,
    lines,
    formula: 'days of cover = sellable stock / average units per day; blank when nothing was sold',
    vendorScoped: Boolean(customer?.vendorId),
  };
}

/** AC-INV-013-01-02: the stock-out report, from the daily snapshots. */
export async function stockOutReportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await mayReadAnalyticsAsync(customer)) return denied(ANALYTICS_VIEW);
  const period = await periodOf(from, to, storeId);
  const snapshots = await snapshotRepo()
    .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId)
      && s.day >= String(period.from).slice(0, 10)
      && s.day <= String(period.to).slice(0, 10));
  const byProduct = {};
  for (const snapshot of snapshots) {
    if (customer?.vendorId) {
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(snapshot.productId));
      if (Number(product?.vendorId ?? -1) !== Number(customer.vendorId)) continue;
    }
    byProduct[snapshot.productId] = byProduct[snapshot.productId] ?? { days: 0, outDays: 0 };
    byProduct[snapshot.productId].days += 1;
    if (Number(snapshot.sellableStock) <= 0) byProduct[snapshot.productId].outDays += 1;
  }
  const lines = [];
  for (const [productId, counts] of Object.entries(byProduct)) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(productId));
    lines.push({
      productId: Number(productId),
      name: product?.name ?? null,
      daysWithoutStock: counts.outDays,
      daysMeasured: counts.days,
    });
  }
  return {
    ok: true, period, lines, snapshotsUsed: snapshots.length,
  };
}

/** AC-INV-013-02-01: the dead-stock report. */
export async function deadStockReportAsync({ customer = null, storeId = 1 }) {
  if (!await mayReadAnalyticsAsync(customer)) return denied(ANALYTICS_VIEW);
  const window = await getSettingAsync('inv.deadstockwindowdays', storeId);
  if (window === undefined || window === null) {
    return {
      ok: true,
      windowStated: false,
      setting: 'inv.deadstockwindowdays',
      lines: [],
      note: 'no dead-stock window is configured, so nothing is listed',
    };
  }
  const from = new Date(Date.now() - Number(window) * DAY).toISOString();
  const to = new Date().toISOString();
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const lines = [];
  for (const product of await productRepo().getAllAsync((p) => p.deleted !== true
    && (p.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
      !== INVENTORY_METHOD.DontManageStock)) {
    if (customer?.vendorId && Number(product.vendorId ?? -1) !== Number(customer.vendorId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId });
    if (Number(stock.total) <= 0) continue;
    // eslint-disable-next-line no-await-in-loop
    const sold = await unitsSoldAsync({
      productId: product.id, from, to, storeId,
    });
    if (sold.units > 0) continue;
    const cost = Number(product.productCost ?? 0);
    lines.push({
      productId: product.id,
      name: product.name,
      sku: product.sku ?? null,
      stock: stock.total,
      stockValue: Math.round(stock.total * cost * 100) / 100,
    });
  }
  return {
    ok: true,
    windowStated: true,
    windowDays: Number(window),
    lines,
    valueFormula: 'stock x Product.ProductCost',
  };
}

/** AC-INV-013-02-02: the ABC report. */
export async function abcReportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await mayReadAnalyticsAsync(customer)) return denied(ANALYTICS_VIEW);
  const cutOffs = await getSettingAsync('inv.abccutoffs', storeId);
  if (!cutOffs || typeof cutOffs !== 'object') {
    return {
      ok: true,
      cutOffsStated: false,
      setting: 'inv.abccutoffs',
      lines: [],
      note: 'no ABC cut-offs are configured, so no class is given',
    };
  }
  const period = await periodOf(from, to, storeId);
  const rows = [];
  for (const product of await productRepo().getAllAsync((p) => p.deleted !== true)) {
    if (customer?.vendorId && Number(product.vendorId ?? -1) !== Number(customer.vendorId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const sold = await unitsSoldAsync({
      productId: product.id, from: period.from, to: period.to, storeId,
    });
    if (sold.value <= 0) continue;
    rows.push({ productId: product.id, name: product.name, salesValue: sold.value });
  }
  rows.sort((a, b) => b.salesValue - a.salesValue);
  const total = rows.reduce((sum, r) => sum + r.salesValue, 0);
  let cumulative = 0;
  const lines = rows.map((row) => {
    // the class is read from the cumulative share the row starts at, so the biggest seller is
    // always in A and the cut-offs divide the rest
    const shareBefore = total === 0 ? 0 : (cumulative / total) * 100;
    cumulative += row.salesValue;
    const shareAfter = total === 0 ? 0 : (cumulative / total) * 100;
    const abcClass = shareBefore < Number(cutOffs.a ?? 80)
      ? 'A'
      : (shareBefore < Number(cutOffs.b ?? 95) ? 'B' : 'C');
    return {
      ...row,
      cumulativeShare: Math.round(shareAfter * 10) / 10,
      abcClass,
    };
  });
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(line.productId));
    // eslint-disable-next-line no-await-in-loop
    await productRepo().updateAsync({ ...product, abcClass: line.abcClass });
  }
  return {
    ok: true,
    cutOffsStated: true,
    cutOffs,
    period,
    lines,
    highestFirst: true,
  };
}

/** IC-INV-06 GetStockMovementData, which PRD-RPT-001 reads. */
export function registerMovementDataContract() {
  return registerProvider('IC-INV-06', {
    area: 'INV',
    feature: 'PRD-INV-013',
    name: 'GetStockMovementData for PRD-RPT-001',
    fn: async ({
      from = null, to = null, vendorId = null, productId = null, warehouseId = null, storeId = 1,
    }) => {
      const limitDays = await getSettingAsync('inv.analyticsmaxperioddays', storeId);
      const period = await periodOf(from, to, storeId);
      if (limitDays !== undefined && limitDays !== null && period.days > Number(limitDays)) {
        return {
          ok: false,
          message: `the period is longer than the ${limitDays} days this report allows`,
          limitDays: Number(limitDays),
          setting: 'inv.analyticsmaxperioddays',
        };
      }
      const snapshots = (await snapshotRepo()
        .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId)
          && (productId === null || Number(s.productId) === Number(productId))
          && (warehouseId === null || Number(s.warehouseId ?? -1) === Number(warehouseId))
          && s.day >= String(period.from).slice(0, 10)
          && s.day <= String(period.to).slice(0, 10)));
      const history = await repository('StockQuantityHistory')
        .getAllAsync((h) => (productId === null || Number(h.productId) === Number(productId))
          && (warehouseId === null || Number(h.warehouseId ?? -1) === Number(warehouseId))
          && String(h.createdOnUtc) >= String(period.from)
          && String(h.createdOnUtc) <= String(period.to));
      const adjustments = await repository('StockAdjustment')
        .getAllAsync((a) => (productId === null || Number(a.productId) === Number(productId))
          && String(a.requestedOnUtc ?? a.appliedOnUtc ?? '') >= String(period.from));
      const byReason = {};
      for (const adjustment of adjustments) {
        const key = `${adjustment.documentType}:${adjustment.reasonCode}`;
        byReason[key] = (byReason[key] ?? 0) + Number(adjustment.quantityChange ?? 0);
      }
      const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
      const current = [];
      for (const product of await productRepo().getAllAsync((p) => p.deleted !== true
        && (productId === null || Number(p.id) === Number(productId))
        && (vendorId === null || Number(p.vendorId ?? -1) === Number(vendorId))
        && (p.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
          !== INVENTORY_METHOD.DontManageStock)) {
        // eslint-disable-next-line no-await-in-loop
        const stock = await getTotalStockQuantityAsync({
          productId: product.id, warehouseId, storeId,
        });
        current.push({
          productId: product.id, warehouseId, sellableStock: stock.total,
        });
      }
      return {
        ok: true,
        period,
        snapshots: snapshots.map((s) => ({
          productId: s.productId,
          warehouseId: s.warehouseId,
          day: s.day,
          sellableStock: s.sellableStock,
        })),
        movements: history.map((h) => ({
          productId: h.productId,
          warehouseId: h.warehouseId,
          quantityAdjustment: h.quantityAdjustment,
          message: h.message,
          at: h.createdOnUtc,
        })),
        movementsByReason: byReason,
        currentSellableStock: current,
        dashboardOwner: 'PRD-RPT-001',
        rule: 'BR-INV-100',
        contract: 'IC-INV-06',
      };
    },
  });
}

/** The consumer that turns a committed movement into an outbound message (it only enqueues). */
export function registerSyncSeams() {
  registerProvider('IC-INT-03', {
    area: 'INV',
    feature: 'PRD-INV-012',
    name: 'the INV data types the ERP connector carries',
    fn: async (request) => {
      switch (request.operation) {
        case 'PullStockLevels': return applyInboundStockLevelAsync({ ...request, system: true });
        case 'PushMovements':
          return enqueueOutboundMovementAsync({ movement: request.movement ?? request, storeId: request.storeId ?? 1 });
        case 'PushValuation': return runValuationAsync({ ...request, system: true });
        case 'PushPurchaseTrigger': return runPurchaseTriggerTaskAsync(request);
        case 'GetDataTypes': return { ok: true, dataTypes: DATA_TYPES };
        default: return { ok: false, message: `IC-INT-03 has no INV operation ${request.operation}` };
      }
    },
  });
  subscribe('Inventory.MovementCommitted', {
    area: 'INV',
    feature: 'PRD-INV-012',
    name: 'a committed movement is enqueued for the ERP',
    fn: async (payload) => {
      await enqueueOutboundMovementAsync({
        movement: payload, storeId: payload.storeId ?? 1,
      });
    },
  });
  return true;
}
