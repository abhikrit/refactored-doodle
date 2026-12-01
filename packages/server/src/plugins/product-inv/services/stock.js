// PRD-INV-001 Stock tracking, PRD-INV-003 Low-stock thresholds and alerts and PRD-INV-005 Stock
// adjustments with reason codes.
//
// BR-INV-001: stock quantities change only through the native IProductService inventory methods
// (AdjustInventory, BookReservedInventory, ReverseBookedInventory, UpdateProductWarehouseInventory
// with AddStockQuantityHistoryEntry), so this module keeps one set of functions that stand for
// them and nothing else writes a quantity.
// BR-INV-031: every movement writes a history message "<document type> <document reference>
// <reason code>" and an INV record holding the user, time, reason, note and document.
// BR-INV-032: after a movement the same native rules run as after AdjustInventoryAsync: the
// low-stock activity, the store-owner and vendor QuantityBelow e-mails and the back-in-stock
// notifications.
// BR-INV-033: an adjustment above the approval threshold needs a second person; a document-backed
// movement never does.
// BR-INV-034: for a product that uses multiple warehouses the movement changes that warehouse's
// ProductWarehouseInventory row and leaves ReservedQuantity alone.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, registerActionFilter, providers } from '../../../core/providers.js';
import { isEnabledAsync } from '../../product-plt/services/registry.js';

const now = () => new Date().toISOString();
const productRepo = () => repository('Product');
const historyRepo = () => repository('StockQuantityHistory');
const adjustmentRepo = () => repository('StockAdjustment');
const reasonRepo = () => repository('StockAdjustmentReason');
const warehouseInventoryRepo = () => repository('ProductWarehouseInventory');

export const STOCK_VIEW = 'Inventory.Core.Stock.View';
export const ADJUSTMENT_REQUEST = 'Inventory.Core.Adjustments.Request';
export const ADJUSTMENT_APPROVE = 'Inventory.Core.Adjustments.Approve';

/** SM-INV-03 */
export const ADJUSTMENT_STATE = {
  Requested: 'Requested', Applied: 'Applied', Rejected: 'Rejected',
};

/** The native ManageInventoryMethod values of 5.00.1. */
export const INVENTORY_METHOD = {
  DontManageStock: 'DontManageStock',
  ManageStock: 'ManageStock',
  ManageStockByAttributes: 'ManageStockByAttributes',
};

/** The native BackorderMode values. */
export const BACKORDER_MODE = {
  NoBackorders: 'NoBackorders',
  AllowQtyBelow0: 'AllowQtyBelow0',
  AllowQtyBelow0AndNotifyCustomer: 'AllowQtyBelow0AndNotifyCustomer',
};

/** The native LowStockActivity values. */
export const LOW_STOCK_ACTIVITY = {
  Nothing: 'Nothing', DisableBuyButton: 'DisableBuyButton', Unpublish: 'Unpublish',
};

/** The native stock-history messages of 5.00.1 that INV reuses as they are. */
export const NATIVE_HISTORY_MESSAGE = {
  PlaceOrder: 'Admin.StockQuantityHistory.Messages.PlaceOrder',
  CancelOrder: 'Admin.StockQuantityHistory.Messages.CancelOrder',
  Ship: 'Admin.StockQuantityHistory.Messages.Ship',
  DeleteOrder: 'Admin.StockQuantityHistory.Messages.DeleteOrder',
  Edit: 'Admin.StockQuantityHistory.Messages.Edit',
  ImportProduct: 'Admin.StockQuantityHistory.Messages.ImportProduct.Edit',
  MultipleWarehouses: 'Admin.StockQuantityHistory.Messages.MultipleWarehouses',
};

/** The documents a movement can be backed by (BR-INV-033: these need no approval). */
export const DOCUMENT_TYPES = [
  'Adjustment', 'Receipt', 'Transfer', 'Count', 'Sync', 'Return', 'Disposal', 'Order', 'Shipment',
];
// BR-INV-033: a receipt, a transfer, an ERP sync and a RET-004 restock are applied without
// approval; a count posting is applied without approval only below the threshold, so Count is
// not on this list and follows the threshold like any other adjustment.
const DOCUMENT_BACKED = ['Receipt', 'Transfer', 'Sync', 'Return', 'Disposal'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const featureOffAsync = async (feature, storeId) => {
  // BR-INV-002: every page, provider and task checks the feature state through IC-PLT-02 first
  const enabled = await isEnabledAsync(feature, storeId).catch(() => true);
  if (enabled === false) {
    return {
      ok: false,
      featureOff: true,
      feature,
      contract: 'IC-PLT-02',
      message: `${feature} is not switched on for this store`,
      nothingChanged: true,
    };
  }
  return null;
};

/* ======================================= the reason codes ============================= */

export async function saveReasonAsync({
  code, name = null, direction = 'both', requiresNote = false, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(ADJUSTMENT_APPROVE, customer)) {
    return denied(ADJUSTMENT_APPROVE);
  }
  if (!code) return { ok: false, message: 'a reason has a code', nothingChanged: true };
  const existing = await reasonRepo().getOneAsync((r) => r.code === code
    && Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    name: name ?? code,
    direction,
    requiresNote: requiresNote === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await reasonRepo().updateAsync({ ...existing, ...row })
    : await reasonRepo().insertAsync(row);
  return { ok: true, reason: saved };
}

export const reasonsAsync = ({ storeId = 1 } = {}) => reasonRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/* ======================================= the native stock figures ===================== */

/**
 * AC-INV-001-01-01, 01-02 and 01-03 and AC-INV-002-01-01: what the product page says about
 * availability, in the native words of 5.00.1 FormatStockMessageAsync.
 */
export async function stockMessageAsync({ productId, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const stock = await getTotalStockQuantityAsync({
    productId, useReservedQuantity: product.useMultipleWarehouses === true, storeId,
  });
  const method = product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock;
  const displayAvailability = product.displayStockAvailability !== false;
  const displayQuantity = product.displayStockQuantity === true;
  const minimum = Number(product.minStockQuantity ?? 0);
  const backorders = product.backorderMode ?? BACKORDER_MODE.NoBackorders;
  if (method === INVENTORY_METHOD.DontManageStock || !displayAvailability) {
    return {
      ok: true, resource: null, shown: false, quantity: stock.total, method,
    };
  }
  let key;
  if (stock.total > minimum) {
    key = displayQuantity
      ? 'Products.Availability.InStockWithQuantity'
      : 'Products.Availability.InStock';
  } else if (stock.total > 0) {
    key = displayQuantity
      ? 'Products.Availability.LowStockWithQuantity'
      : 'Products.Availability.LowStock';
  } else if (backorders === BACKORDER_MODE.NoBackorders) {
    key = 'Products.Availability.OutOfStock';
  } else {
    key = 'Products.Availability.Backordering';
  }
  return {
    ok: true,
    resource: key,
    shown: true,
    quantity: stock.total,
    quantityShown: displayQuantity,
    nativeTotal: stock.nativeTotal,
    adjusters: stock.adjusters,
    minStockQuantity: minimum,
    lowStockActivity: product.lowStockActivity ?? LOW_STOCK_ACTIVITY.Nothing,
    backorderMode: backorders,
    computedOnThisRequest: true,
    through: 'IProductService.FormatStockMessageAsync',
  };
}

/**
 * AC-INV-001-01-03: the native cart warnings. The cart itself is PRD-CHK's; this is the stock
 * half of GetStandardWarningsAsync, which INV registers as an IC-CHK-01 cart check.
 */
export async function cartStockWarningAsync({
  productId, quantity = 1, combinationId = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const method = product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock;
  if (method === INVENTORY_METHOD.DontManageStock) return { ok: true, warnings: [] };
  if (method === INVENTORY_METHOD.ManageStockByAttributes) {
    const combination = combinationId === null
      ? null
      : await repository('ProductAttributeCombination').getByIdAsync(Number(combinationId));
    const available = Number(combination?.stockQuantity ?? 0);
    if ((combination?.allowOutOfStockOrders ?? false) !== true && available < Number(quantity)) {
      return {
        ok: true,
        warnings: [available <= 0
          ? 'ShoppingCart.OutOfStock'
          : 'ShoppingCart.QuantityExceedsStock'],
        available,
      };
    }
    return { ok: true, warnings: [], available };
  }
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const stock = await getTotalStockQuantityAsync({
    productId, useReservedQuantity: product.useMultipleWarehouses === true, storeId,
  });
  if ((product.backorderMode ?? BACKORDER_MODE.NoBackorders) !== BACKORDER_MODE.NoBackorders) {
    return { ok: true, warnings: [], available: stock.total, backorders: product.backorderMode };
  }
  if (stock.total < Number(quantity)) {
    return {
      ok: true,
      warnings: [stock.total <= 0 ? 'ShoppingCart.OutOfStock' : 'ShoppingCart.QuantityExceedsStock'],
      available: stock.total,
    };
  }
  return { ok: true, warnings: [], available: stock.total };
}

/* ======================================= the history ================================== */

/** AddStockQuantityHistoryEntryAsync. */
export async function addHistoryAsync({
  productId, combinationId = null, warehouseId = null, quantityAdjustment, stockQuantity,
  message, actor = null, storeId = 1,
}) {
  return historyRepo().insertAsync({
    productId: Number(productId),
    combinationId: combinationId === null ? null : Number(combinationId),
    warehouseId: warehouseId === null ? null : Number(warehouseId),
    quantityAdjustment: Number(quantityAdjustment),
    stockQuantity: Number(stockQuantity),
    message,
    actor,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

/** AC-INV-001-04-01: the stock history of a product, newest last, with the reasons. */
export async function stockHistoryAsync({
  productId, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(STOCK_VIEW, customer)) return denied(STOCK_VIEW);
  const rows = (await historyRepo()
    .getAllAsync((h) => Number(h.productId) === Number(productId)
      && Number(h.storeId ?? storeId) === Number(storeId)))
    .sort((a, b) => String(a.createdOnUtc).localeCompare(String(b.createdOnUtc)));
  const warehouses = await repository('Warehouse').getAllAsync(() => true);
  return {
    ok: true,
    history: rows.map((h) => ({
      at: h.createdOnUtc,
      quantityAdjustment: h.quantityAdjustment,
      stockQuantity: h.stockQuantity,
      warehouse: h.warehouseId
        ? (warehouses.find((w) => Number(w.id) === Number(h.warehouseId))?.name ?? h.warehouseId)
        : null,
      combinationId: h.combinationId ?? null,
      message: h.message,
      actor: h.actor ?? null,
    })),
    messageForm: '<document type> <document reference> <reason code>',
    rule: 'BR-INV-031',
  };
}

/* ======================================= the native inventory methods ================= */

/**
 * The stand-in for IProductService.AdjustInventoryAsync: it changes the quantity, writes the
 * history entry and applies the rules of BR-INV-032. Every movement in INV goes through it.
 */
export async function adjustInventoryAsync({
  productId, combinationId = null, warehouseId = null, quantityToChange, message,
  actor = null, storeId = 1, gateways = null,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const change = Number(quantityToChange);
  const before = {
    stockQuantity: Number(product.stockQuantity ?? 0),
    published: product.published,
    disableBuyButton: product.disableBuyButton === true,
  };
  let newQuantity = before.stockQuantity;
  let warehouseRow = null;

  if ((product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
    === INVENTORY_METHOD.ManageStockByAttributes && combinationId !== null) {
    // the combination carries its own quantity (AC-INV-001-02-02)
    const combination = await repository('ProductAttributeCombination')
      .getByIdAsync(Number(combinationId));
    if (!combination) return { ok: false, message: 'no such attribute combination' };
    const after = Number(combination.stockQuantity ?? 0) + change;
    await repository('ProductAttributeCombination')
      .updateAsync({ ...combination, stockQuantity: after });
    await addHistoryAsync({
      productId,
      combinationId,
      warehouseId,
      quantityAdjustment: change,
      stockQuantity: after,
      message,
      actor,
      storeId,
    });
    return {
      ok: true,
      combinationId: Number(combinationId),
      stockQuantity: after,
      quantityAdjustment: change,
      historyWritten: true,
      through: 'IProductService.AdjustInventoryAsync',
    };
  }

  if (product.useMultipleWarehouses === true && warehouseId !== null) {
    // BR-INV-034: the named warehouse's row changes; ReservedQuantity is left alone
    warehouseRow = await warehouseInventoryRepo()
      .getOneAsync((i) => Number(i.productId) === Number(productId)
        && Number(i.warehouseId) === Number(warehouseId));
    if (!warehouseRow) {
      warehouseRow = await warehouseInventoryRepo().insertAsync({
        productId: Number(productId),
        warehouseId: Number(warehouseId),
        stockQuantity: 0,
        reservedQuantity: 0,
      });
    }
    const after = Number(warehouseRow.stockQuantity ?? 0) + change;
    await warehouseInventoryRepo().updateAsync({ ...warehouseRow, stockQuantity: after });
    await addHistoryAsync({
      productId,
      warehouseId,
      quantityAdjustment: change,
      stockQuantity: after,
      message,
      actor,
      storeId,
    });
    newQuantity = after;
  } else {
    newQuantity = before.stockQuantity + change;
    await productRepo().updateAsync({ ...product, stockQuantity: newQuantity });
    await addHistoryAsync({
      productId,
      warehouseId,
      quantityAdjustment: change,
      stockQuantity: newQuantity,
      message,
      actor,
      storeId,
    });
  }

  // BR-INV-032: the same native rules as AdjustInventoryAsync
  const rules = await applyNativeRulesAsync({
    productId, before, change, actor, storeId, gateways,
  });
  return {
    ok: true,
    stockQuantity: newQuantity,
    quantityAdjustment: change,
    warehouseId: warehouseId === null ? null : Number(warehouseId),
    reservedQuantityUnchanged: warehouseRow !== null,
    historyWritten: true,
    ...rules,
    through: 'IProductService.AdjustInventoryAsync',
    rule: 'BR-INV-032',
  };
}

/**
 * ApplyLowStockActivityAsync, the QuantityBelow e-mails and the back-in-stock notifications: the
 * three things 5.00.1 does after a quantity changes (BR-INV-032).
 */
export async function applyNativeRulesAsync({
  productId, before, change, actor = null, storeId = 1, gateways = null,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const stock = await getTotalStockQuantityAsync({ productId, storeId });
  const total = Number(stock.total);
  const minimum = Number(product.minStockQuantity ?? 0);
  const notifyBelow = Number(product.notifyAdminForQuantityBelow ?? 0);
  const activity = product.lowStockActivity ?? LOW_STOCK_ACTIVITY.Nothing;
  const out = {
    lowStockActivityApplied: null, quantityBelowEmails: [], backInStockSent: false,
  };

  // the low-stock activity, and the way back when the native setting allows it
  if (activity === LOW_STOCK_ACTIVITY.DisableBuyButton) {
    if (total <= minimum) {
      await productRepo().updateAsync({
        ...(await productRepo().getByIdAsync(Number(productId))), disableBuyButton: true,
      });
      out.lowStockActivityApplied = 'DisableBuyButton';
    } else {
      const publishBack = await getSettingAsync('catalogsettings.publishbackproductwhencancellingorders', storeId);
      if (publishBack === true) {
        await productRepo().updateAsync({
          ...(await productRepo().getByIdAsync(Number(productId))), disableBuyButton: false,
        });
        out.lowStockActivityApplied = 'BuyButtonEnabledAgain';
      } else {
        out.lowStockActivityApplied = 'BuyButtonLeftDisabled';
        out.setting = 'catalogsettings.publishbackproductwhencancellingorders';
      }
    }
  } else if (activity === LOW_STOCK_ACTIVITY.Unpublish) {
    if (total <= minimum) {
      await productRepo().updateAsync({
        ...(await productRepo().getByIdAsync(Number(productId))), published: false,
      });
      out.lowStockActivityApplied = 'Unpublish';
    } else {
      const publishBack = await getSettingAsync('catalogsettings.publishbackproductwhencancellingorders', storeId);
      if (publishBack === true) {
        await productRepo().updateAsync({
          ...(await productRepo().getByIdAsync(Number(productId))), published: true,
        });
        out.lowStockActivityApplied = 'PublishedAgain';
      }
    }
  }

  // the QuantityBelow e-mails: as native AdjustInventoryAsync sends them, when the change lowers
  // stock and the new total ends strictly below the level
  const { sendAsync } = await import('../../../core/messages.js');
  if (notifyBelow > 0 && Number(change) < 0 && total < notifyBelow) {
    const owner = await getSettingAsync('storeinformationsettings.storeowneremail', storeId);
    await sendAsync({
      event: 'QuantityBelow.StoreOwnerNotification',
      to: owner ?? null,
      tokens: { 'Product.Name': product.name, 'Product.StockQuantity': String(total) },
      storeId,
      feature: 'PRD-INV-003',
      gateways,
    }).catch(() => null);
    out.quantityBelowEmails.push('QuantityBelow.StoreOwnerNotification');
    if (product.vendorId) {
      const vendor = await repository('Vendor').getByIdAsync(Number(product.vendorId));
      await sendAsync({
        event: 'QuantityBelow.VendorNotification',
        to: vendor?.email ?? null,
        tokens: { 'Product.Name': product.name, 'Product.StockQuantity': String(total) },
        storeId,
        feature: 'PRD-INV-003',
        gateways,
      }).catch(() => null);
      out.quantityBelowEmails.push('QuantityBelow.VendorNotification');
    }
  }

  // AC-INV-005-01-05: the back-in-stock notifications, as the native product edit sends them
  if (Number(before.stockQuantity) <= 0 && total > 0) {
    const subscriptions = await repository('BackInStockSubscription')
      .getAllAsync((s) => Number(s.productId) === Number(productId));
    for (const subscription of subscriptions) {
      const person = await repository('Customer').getByIdAsync(Number(subscription.customerId));
      // eslint-disable-next-line no-await-in-loop
      await sendAsync({
        event: 'Customer.BackInStock',
        to: person?.email ?? null,
        tokens: { 'Product.Name': product.name },
        storeId,
        feature: 'PRD-INV-003',
        gateways,
      }).catch(() => null);
      // eslint-disable-next-line no-await-in-loop
      await repository('BackInStockSubscription').deleteAsync(subscription.id);
    }
    out.backInStockSent = subscriptions.length > 0;
    out.backInStockSubscriptions = subscriptions.length;
  }
  out.actor = actor;
  return out;
}

/**
 * AC-INV-001-02-01, 02-02 and 03-01: the stock an order takes, with the native message. The
 * order path of PRD-CHK and PRD-ORD calls this, as OrderProcessingService does.
 */
export async function orderPlacedAsync({
  orderId, storeId = 1, gateways = null,
}) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const moved = [];
  for (const item of items) {
    const product = await productRepo().getByIdAsync(Number(item.productId));
    if (!product) continue;
    const method = product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock;
    if (method === INVENTORY_METHOD.DontManageStock) continue;
    if (product.useMultipleWarehouses === true) {
      // AC-INV-002-01-02: ReserveInventoryAsync fills the warehouse with the most free stock first
      // eslint-disable-next-line no-await-in-loop
      const reserved = await reserveInventoryAsync({
        productId: product.id, quantity: item.quantity, storeId,
      });
      moved.push({ productId: product.id, reserved: reserved.reserved, historyWritten: false });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const out = await adjustInventoryAsync({
      productId: product.id,
      combinationId: method === INVENTORY_METHOD.ManageStockByAttributes
        ? (item.combinationId ?? null)
        : null,
      quantityToChange: -Number(item.quantity),
      message: `${NATIVE_HISTORY_MESSAGE.PlaceOrder} ${order.orderNumber}`,
      actor: 'the order',
      storeId,
      gateways,
    });
    moved.push({ productId: product.id, stockQuantity: out.stockQuantity, historyWritten: true });
  }
  return {
    ok: true, moved, nativeMessage: NATIVE_HISTORY_MESSAGE.PlaceOrder,
  };
}

/** AC-INV-001-02-03: the stock a cancellation returns, with the native message. */
export async function orderCancelledAsync({ orderId, storeId = 1, gateways = null }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const returned = [];
  for (const item of items) {
    const product = await productRepo().getByIdAsync(Number(item.productId));
    if (!product) continue;
    const method = product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock;
    if (method === INVENTORY_METHOD.DontManageStock) continue;
    // eslint-disable-next-line no-await-in-loop
    const out = await adjustInventoryAsync({
      productId: product.id,
      combinationId: method === INVENTORY_METHOD.ManageStockByAttributes
        ? (item.combinationId ?? null)
        : null,
      quantityToChange: Number(item.quantity),
      message: `${NATIVE_HISTORY_MESSAGE.CancelOrder} ${order.orderNumber}`,
      actor: 'the cancellation',
      storeId,
      gateways,
    });
    returned.push({ productId: product.id, stockQuantity: out.stockQuantity });
  }
  return {
    ok: true,
    returned,
    nativeMessage: NATIVE_HISTORY_MESSAGE.CancelOrder,
    through: 'IOrderProcessingService.CancelOrderAsync ReturnOrderStockAsync',
  };
}

/**
 * AC-INV-002-01-02: ReserveInventoryAsync. The warehouse with the most free stock is used first,
 * StockQuantity is untouched and no history entry is written at this point.
 */
export async function reserveInventoryAsync({ productId, quantity, storeId = 1 }) {
  const rows = (await warehouseInventoryRepo()
    .getAllAsync((i) => Number(i.productId) === Number(productId)))
    .sort((a, b) => (Number(b.stockQuantity ?? 0) - Number(b.reservedQuantity ?? 0))
      - (Number(a.stockQuantity ?? 0) - Number(a.reservedQuantity ?? 0)));
  let left = Number(quantity);
  const reserved = [];
  for (const row of rows) {
    if (left <= 0) break;
    const free = Number(row.stockQuantity ?? 0) - Number(row.reservedQuantity ?? 0);
    if (free <= 0) continue;
    const take = Math.min(free, left);
    // eslint-disable-next-line no-await-in-loop
    await warehouseInventoryRepo().updateAsync({
      ...row, reservedQuantity: Number(row.reservedQuantity ?? 0) + take,
    });
    reserved.push({ warehouseId: row.warehouseId, quantity: take });
    left -= take;
  }
  return {
    ok: left === 0,
    reserved,
    shortfall: left,
    stockQuantityUnchanged: true,
    historyWritten: false,
    through: 'IProductService.ReserveInventoryAsync',
    storeId: Number(storeId),
  };
}

/**
 * AC-INV-002-01-03: BookReservedInventoryAsync. At shipment the warehouse's StockQuantity and
 * ReservedQuantity both fall and a history entry is written with the native Ship message.
 */
export async function bookReservedInventoryAsync({
  productId, warehouseId, quantity, reference = null, storeId = 1, gateways = null,
}) {
  const row = await warehouseInventoryRepo()
    .getOneAsync((i) => Number(i.productId) === Number(productId)
      && Number(i.warehouseId) === Number(warehouseId));
  if (!row) return { ok: false, message: 'that product is not held in that warehouse' };
  const take = Number(quantity);
  const product = await productRepo().getByIdAsync(Number(productId));
  const before = { stockQuantity: Number(product.stockQuantity ?? 0) };
  const saved = await warehouseInventoryRepo().updateAsync({
    ...row,
    stockQuantity: Number(row.stockQuantity ?? 0) - take,
    reservedQuantity: Math.max(0, Number(row.reservedQuantity ?? 0) - take),
  });
  await addHistoryAsync({
    productId,
    warehouseId,
    quantityAdjustment: -take,
    stockQuantity: saved.stockQuantity,
    message: `${NATIVE_HISTORY_MESSAGE.Ship}${reference ? ` ${reference}` : ''}`,
    actor: 'the shipment',
    storeId,
  });
  const rules = await applyNativeRulesAsync({
    productId, before, change: -take, storeId, gateways,
  });
  return {
    ok: true,
    stockQuantity: saved.stockQuantity,
    reservedQuantity: saved.reservedQuantity,
    nativeMessage: NATIVE_HISTORY_MESSAGE.Ship,
    historyWritten: true,
    ...rules,
    through: 'IProductService.BookReservedInventoryAsync',
  };
}

/* ======================================= stock by warehouse ========================== */

/**
 * AC-INV-002-01-04: stock, reserved, available, in transit and the total, per warehouse. In
 * transit comes from the PRD-INV-007 transfers, and is zero before they exist.
 */
export async function stockByWarehouseAsync({
  productId, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(STOCK_VIEW, customer)) return denied(STOCK_VIEW);
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const warehouses = await repository('Warehouse').getAllAsync((w) => w.deleted !== true);
  const rows = [];
  for (const warehouse of warehouses) {
    // eslint-disable-next-line no-await-in-loop
    const row = await warehouseInventoryRepo()
      .getOneAsync((i) => Number(i.productId) === Number(productId)
        && Number(i.warehouseId) === Number(warehouse.id));
    if (!row && product.useMultipleWarehouses === true) continue;
    const stock = Number(row?.stockQuantity ?? (product.useMultipleWarehouses === true
      ? 0
      : product.stockQuantity ?? 0));
    const reserved = Number(row?.reservedQuantity ?? 0);
    // eslint-disable-next-line no-await-in-loop
    const inTransit = await inTransitQuantityAsync({ productId, warehouseId: warehouse.id });
    rows.push({
      warehouseId: warehouse.id,
      warehouse: warehouse.name,
      code: warehouse.code ?? null,
      stockQuantity: stock,
      reservedQuantity: reserved,
      available: stock - reserved,
      inTransit,
    });
  }
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const total = await getTotalStockQuantityAsync({
    productId, useReservedQuantity: product.useMultipleWarehouses === true, storeId,
  });
  return {
    ok: true,
    warehouses: rows,
    total: total.total,
    nativeTotal: total.nativeTotal,
    inTransitFrom: 'PRD-INV-007 transfers',
  };
}

/** The in-transit quantity of PRD-INV-007, which is nowhere available while it travels. */
export async function inTransitQuantityAsync({ productId, warehouseId }) {
  const transfers = await repository('StockTransfer')
    .getAllAsync((t) => t.status === 'InTransit');
  let total = 0;
  for (const transfer of transfers) {
    if (Number(transfer.destinationWarehouseId ?? -1) !== Number(warehouseId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const lines = await repository('StockTransferLine')
      .getAllAsync((l) => Number(l.transferId) === Number(transfer.id)
        && Number(l.productId) === Number(productId));
    total += lines.reduce((sum, l) => sum + Number(l.quantity ?? 0), 0);
  }
  return total;
}

/* ======================================= the adjustments (PRD-INV-005) =============== */

async function approvalThresholdAsync(storeId) {
  const value = await getSettingAsync('inv.adjustmentapprovalthreshold', storeId);
  return {
    threshold: value === undefined || value === null ? null : Number(value),
    stated: value !== undefined && value !== null,
    setting: 'inv.adjustmentapprovalthreshold',
  };
}

const referenceFor = async () => {
  const count = (await adjustmentRepo().getAllAsync(() => true)).length + 1;
  return `ADJ-${new Date().getFullYear()}-${String(count).padStart(5, '0')}`;
};

/**
 * AC-INV-005-01-01 to 01-07 and 02-01: the adjustment. Below the threshold, or backed by a
 * document, it is applied at once; above it, it waits for a second person (BR-INV-033).
 */
export async function postMovementAsync({
  productId, combinationId = null, warehouseId = null, quantityChange, reasonCode = null,
  documentType = 'Adjustment', documentReference = null, note = null, externalMessageId = null,
  lotId = null, serialNumbers = [], customer = null, storeId = 1, system = false, gateways = null,
}) {
  const off = await featureOffAsync('PRD-INV-005', storeId);
  if (off) return off;
  if (!system && !await authorizeAsync(ADJUSTMENT_REQUEST, customer)
    && !await authorizeAsync(ADJUSTMENT_APPROVE, customer)) {
    return denied(ADJUSTMENT_REQUEST);
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  // a seller may post only against their own products
  if (!system && customer?.vendorId
    && Number(product.vendorId ?? -1) !== Number(customer.vendorId)) {
    return {
      ok: false,
      denied: true,
      message: 'that product belongs to another seller',
      nothingChanged: true,
    };
  }
  if (!reasonCode) {
    return {
      ok: false,
      messageKey: 'Inv.AdjustmentReasonRequired',
      message: resource('Inv.AdjustmentReasonRequired'),
      nothingChanged: true,
    };
  }
  const reason = await reasonRepo().getOneAsync((r) => r.code === reasonCode
    && Number(r.storeId ?? storeId) === Number(storeId));
  if (!reason) {
    return {
      ok: false,
      messageKey: 'Inv.AdjustmentReasonRequired',
      message: `${reasonCode} is not a reason code`,
      nothingChanged: true,
    };
  }
  if (reason.requiresNote === true && !note) {
    return { ok: false, message: `the reason ${reasonCode} carries a note`, nothingChanged: true };
  }
  // BR-INT-021: an inbound sync message is applied once
  if (externalMessageId) {
    const seen = await adjustmentRepo()
      .getOneAsync((a) => a.externalMessageId === externalMessageId);
    if (seen) {
      return {
        ok: true,
        duplicate: true,
        createdNothing: true,
        adjustmentId: seen.id,
        rule: 'BR-INT-021',
      };
    }
  }
  const change = Number(quantityChange);
  if (change === 0) {
    return { ok: false, message: 'an adjustment changes the quantity', nothingChanged: true };
  }
  // AC-INV-005-01-04: not below zero where the product takes no backorders
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const stock = await getTotalStockQuantityAsync({ productId, warehouseId, storeId });
  // the physical quantity is what a movement changes, so the check is against the native total:
  // a lot that is not sellable (BR-INV-071) still exists and can be disposed of
  if (change < 0
    && (product.backorderMode ?? BACKORDER_MODE.NoBackorders) === BACKORDER_MODE.NoBackorders
    && Number(stock.nativeTotal) + change < 0) {
    return {
      ok: false,
      messageKey: 'Inv.AdjustmentBelowZero',
      message: resource('Inv.AdjustmentBelowZero'),
      available: stock.nativeTotal,
      sellable: stock.total,
      nothingChanged: true,
    };
  }

  const reference = documentReference ?? await referenceFor();
  const { threshold, stated, setting } = await approvalThresholdAsync(storeId);
  const documentBacked = DOCUMENT_BACKED.includes(documentType);
  const needsApproval = !documentBacked && stated && Math.abs(change) > Number(threshold);
  const row = await adjustmentRepo().insertAsync({
    reference,
    productId: Number(productId),
    combinationId: combinationId === null ? null : Number(combinationId),
    warehouseId: warehouseId === null ? null : Number(warehouseId),
    quantityChange: change,
    reasonCode,
    documentType,
    documentReference: documentReference ?? reference,
    note,
    lotId: lotId === null ? null : Number(lotId),
    serialNumbers,
    externalMessageId,
    status: needsApproval ? ADJUSTMENT_STATE.Requested : ADJUSTMENT_STATE.Applied,
    requestedBy: customer?.email ?? (system ? 'the system' : null),
    requestedOnUtc: now(),
    storeId: Number(storeId),
  });

  if (needsApproval) {
    let told = false;
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: 'Inventory.AdjustmentRequested',
        to: null,
        tokens: {
          'Adjustment.Reference': reference,
          'Product.Name': product.name,
          'Adjustment.Quantity': String(change),
        },
        storeId,
        gateways,
      });
      told = true;
    } catch { /* the engine decides */ }
    await auditAsync({
      event: 'AUD-INV-001',
      area: 'INV',
      feature: 'PRD-INV-005',
      entity: 'StockAdjustment',
      entityId: row.id,
      actor: customer?.email ?? 'the system',
      storeId,
      after: {
        reference, quantityChange: change, reasonCode, status: ADJUSTMENT_STATE.Requested,
      },
      note: 'adjustment requested',
    });
    return {
      ok: true,
      status: ADJUSTMENT_STATE.Requested,
      adjustmentId: row.id,
      reference,
      threshold: Number(threshold),
      thresholdStated: stated,
      setting,
      approversNotified: told,
      stockChanged: false,
      messageKey: 'Inv.AdjustmentNeedsApproval',
      message: resource('Inv.AdjustmentNeedsApproval'),
      stateMachine: 'SM-INV-03',
      rule: 'BR-INV-033',
    };
  }

  const applied = await applyAdjustmentAsync({
    adjustment: row, actor: customer?.email ?? 'the system', storeId, gateways,
  });
  return {
    ...applied,
    thresholdStated: stated,
    threshold: threshold === null ? null : Number(threshold),
    documentBacked,
    setting,
  };
}

/** The stock change itself, shared by the direct path and the approval path. */
export async function applyAdjustmentAsync({
  adjustment, actor = null, approver = null, storeId = 1, gateways = null,
}) {
  const product = await productRepo().getByIdAsync(Number(adjustment.productId));
  // BR-INV-031: the message is "<document type> <document reference> <reason code>"
  const message = `${adjustment.documentType} ${adjustment.documentReference} ${adjustment.reasonCode}`;
  const out = await adjustInventoryAsync({
    productId: adjustment.productId,
    combinationId: adjustment.combinationId,
    warehouseId: adjustment.warehouseId,
    quantityToChange: adjustment.quantityChange,
    message,
    actor: approver ?? actor,
    storeId,
    gateways,
  });
  const saved = await adjustmentRepo().updateAsync({
    ...adjustment,
    status: ADJUSTMENT_STATE.Applied,
    appliedOnUtc: now(),
    approvedBy: approver,
    stockQuantityAfter: out.stockQuantity,
  });
  await auditAsync({
    event: 'AUD-INV-001',
    area: 'INV',
    feature: 'PRD-INV-005',
    entity: 'StockAdjustment',
    entityId: saved.id,
    actor: approver ?? actor ?? 'the system',
    storeId,
    before: { status: adjustment.status },
    after: {
      reference: saved.reference,
      quantityChange: saved.quantityChange,
      reasonCode: saved.reasonCode,
      status: ADJUSTMENT_STATE.Applied,
      approvedBy: approver,
    },
    note: 'adjustment applied',
  });
  return {
    ok: true,
    status: ADJUSTMENT_STATE.Applied,
    adjustmentId: saved.id,
    reference: saved.reference,
    adjustment: saved,
    stockChanged: true,
    stockQuantity: out.stockQuantity,
    historyMessage: message,
    quantityBelowEmails: out.quantityBelowEmails,
    lowStockActivityApplied: out.lowStockActivityApplied,
    backInStockSent: out.backInStockSent,
    productName: product?.name ?? null,
    stateMachine: 'SM-INV-03',
    rule: 'BR-INV-031',
  };
}

/** AC-INV-005-02-02, 02-03 and 02-04: the decision of the second person. */
export async function decideAdjustmentAsync({
  adjustmentId, decision, reason = null, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(ADJUSTMENT_APPROVE, customer)) return denied(ADJUSTMENT_APPROVE);
  const adjustment = await adjustmentRepo().getByIdAsync(Number(adjustmentId));
  if (!adjustment) return { ok: false, message: 'no such adjustment' };
  if (adjustment.status !== ADJUSTMENT_STATE.Requested) {
    return {
      ok: false,
      message: `a ${adjustment.status} adjustment is not decided`,
      nothingChanged: true,
      stateMachine: 'SM-INV-03',
    };
  }
  if (adjustment.requestedBy && adjustment.requestedBy === (customer?.email ?? null)) {
    return {
      ok: false,
      messageKey: 'Inv.CannotApproveOwn',
      message: resource('Inv.CannotApproveOwn'),
      nothingChanged: true,
      rule: 'BR-INV-033',
    };
  }
  if (String(decision).toLowerCase() === 'reject') {
    if (!reason) {
      return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
    }
    const saved = await adjustmentRepo().updateAsync({
      ...adjustment,
      status: ADJUSTMENT_STATE.Rejected,
      rejectionReason: reason,
      decidedBy: customer?.email ?? null,
      decidedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-INV-001',
      area: 'INV',
      feature: 'PRD-INV-005',
      entity: 'StockAdjustment',
      entityId: saved.id,
      actor: customer?.email ?? null,
      storeId,
      before: { status: ADJUSTMENT_STATE.Requested },
      after: { status: ADJUSTMENT_STATE.Rejected, reason },
      note: 'adjustment rejected',
    });
    return {
      ok: true,
      status: ADJUSTMENT_STATE.Rejected,
      adjustment: saved,
      stockChanged: false,
      stateMachine: 'SM-INV-03',
    };
  }
  return applyAdjustmentAsync({
    adjustment,
    actor: adjustment.requestedBy,
    approver: customer?.email ?? null,
    storeId,
    gateways,
  });
}

/** A requester withdraws their own request (SM-INV-03). */
export async function withdrawAdjustmentAsync({ adjustmentId, customer = null, storeId = 1 }) {
  const adjustment = await adjustmentRepo().getByIdAsync(Number(adjustmentId));
  if (!adjustment) return { ok: false, message: 'no such adjustment' };
  if (adjustment.requestedBy !== (customer?.email ?? null)) {
    return { ok: false, denied: true, message: 'only the requester withdraws a request' };
  }
  if (adjustment.status !== ADJUSTMENT_STATE.Requested) {
    return { ok: false, message: `a ${adjustment.status} adjustment is not withdrawn` };
  }
  const saved = await adjustmentRepo().updateAsync({
    ...adjustment,
    status: ADJUSTMENT_STATE.Rejected,
    rejectionReason: 'withdrawn by the requester',
    decidedOnUtc: now(),
  });
  return {
    ok: true, status: ADJUSTMENT_STATE.Rejected, adjustment: saved, storeId: Number(storeId),
  };
}

export const adjustmentsAsync = ({ status = null, storeId = 1 } = {}) => adjustmentRepo()
  .getAllAsync((a) => (status === null || a.status === status)
    && Number(a.storeId ?? storeId) === Number(storeId));

/* ======================================= the low-stock report ======================== */

/**
 * AC-INV-003-02-01: the native low-stock report. A product is listed when its available stock is
 * at or below MinStockQuantity; a seller sees only their own products.
 */
export async function lowStockReportAsync({ customer = null, storeId = 1, system = false }) {
  if (!system && !await authorizeAsync('Reports.LowStock', customer)
    && !await authorizeAsync(STOCK_VIEW, customer)) {
    return denied('Reports.LowStock');
  }
  const products = await productRepo().getAllAsync((p) => p.deleted !== true);
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const lines = [];
  for (const product of products) {
    if ((product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
      === INVENTORY_METHOD.DontManageStock) continue;
    if (customer?.vendorId && Number(product.vendorId ?? -1) !== Number(customer.vendorId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId });
    const minimum = Number(product.minStockQuantity ?? 0);
    if (Number(stock.total) <= minimum && minimum > 0) {
      lines.push({
        productId: product.id,
        name: product.name,
        sku: product.sku ?? null,
        vendorId: product.vendorId ?? null,
        available: stock.total,
        minStockQuantity: minimum,
        attributes: null,
      });
    }
  }
  return {
    ok: true,
    lines,
    count: lines.length,
    entity: 'LowStockProductReportLine',
    exports: ['ExportLowStockExcelAll', 'ExportLowStockXmlAll'],
    vendorScoped: Boolean(customer?.vendorId),
  };
}

/** AC-INV-003-03-02: the thresholds a seller sets on one of their own products. */
export async function saveThresholdsAsync({
  productId, notifyAdminForQuantityBelow = null, minStockQuantity = null, lowStockActivity = null,
  customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return denied('Catalog.ProductsCreateEditDelete');
  }
  if (customer?.vendorId && Number(product.vendorId ?? -1) !== Number(customer.vendorId)) {
    return {
      ok: false,
      denied: true,
      message: 'that product belongs to another seller',
      nothingChanged: true,
    };
  }
  if (lowStockActivity !== null && !Object.values(LOW_STOCK_ACTIVITY).includes(lowStockActivity)) {
    return { ok: false, message: 'that is not a low-stock activity', nothingChanged: true };
  }
  const saved = await productRepo().updateAsync({
    ...product,
    notifyAdminForQuantityBelow: notifyAdminForQuantityBelow === null
      ? product.notifyAdminForQuantityBelow ?? 0
      : Number(notifyAdminForQuantityBelow),
    minStockQuantity: minStockQuantity === null
      ? product.minStockQuantity ?? 0
      : Number(minStockQuantity),
    lowStockActivity: lowStockActivity ?? product.lowStockActivity ?? LOW_STOCK_ACTIVITY.Nothing,
  });
  return {
    ok: true,
    product: {
      id: saved.id,
      notifyAdminForQuantityBelow: saved.notifyAdminForQuantityBelow,
      minStockQuantity: saved.minStockQuantity,
      lowStockActivity: saved.lowStockActivity,
    },
    thisProductOnly: true,
    storeId: Number(storeId),
  };
}

/* ======================================= the seams =================================== */

/** IC-INV-01 PostMovement: the one way another module changes stock. */
export function registerMovementContract() {
  return registerProvider('IC-INV-01', {
    area: 'INV',
    feature: 'PRD-INV-005',
    name: 'PostMovement, the one way a movement reaches stock',
    fn: async (request) => {
      switch (request.operation ?? 'PostMovement') {
        case 'PostMovement': return postMovementAsync({ ...request, system: true });
        case 'GetAdjustment':
          return { ok: true, adjustment: await adjustmentRepo().getByIdAsync(Number(request.adjustmentId)) };
        default: return { ok: false, message: `IC-INV-01 has no operation ${request.operation}` };
      }
    },
  });
}

/**
 * BR-INV-030 and AC-INV-005-03-01 and 03-02: the native admin pages that change a quantity are
 * intercepted, so every change goes through an adjustment instead.
 */
export function registerStockPostFilters() {
  const filters = [];
  for (const action of [
    'ProductController.Edit',
    'ProductController.BulkEditSave',
    'ProductController.ProductAttributeCombinationEditPopup',
    'ProductController.ProductAttributeCombinationCreatePopup',
    'ProductController.ImportExcel',
  ]) {
    filters.push(registerActionFilter(action, {
      area: 'INV',
      feature: 'PRD-INV-005',
      name: `stock changes on ${action} go through an adjustment`,
      rule: 'BR-INV-030',
      fn: async ({
        model = {}, before = {}, customer = null, storeId = 1, changesStock = null,
      }) => {
        const on = await isEnabledAsync('PRD-INV-005', storeId).catch(() => true);
        if (on === false) {
          return { handled: false, reason: 'PRD-INV-005 is not switched on for this store' };
        }
        const isImport = action === 'ProductController.ImportExcel';
        const changed = changesStock ?? (model.stockQuantity !== undefined
          && Number(model.stockQuantity) !== Number(before.stockQuantity ?? model.stockQuantity));
        if (!isImport && !changed) {
          return { handled: false, reason: 'the post does not change a stock quantity' };
        }
        if (await authorizeAsync(ADJUSTMENT_APPROVE, customer)) {
          return {
            handled: false,
            reason: 'the user may approve adjustments, so the native save goes through',
            nativeHistoryMessage: isImport ? NATIVE_HISTORY_MESSAGE.ImportProduct : null,
          };
        }
        await auditAsync({
          event: 'AUD-INV-002',
          area: 'INV',
          feature: 'PRD-INV-005',
          entity: 'Product',
          entityId: model.id ?? null,
          actor: customer?.email ?? null,
          storeId,
          after: { action, refused: true },
          note: 'a stock change on a native page was refused',
        });
        return {
          handled: true,
          refused: true,
          savedNothing: true,
          messageKey: 'Inv.UseStockAdjustment',
          message: resource('Inv.UseStockAdjustment'),
          rule: 'BR-INV-030',
        };
      },
    }));
  }
  return filters;
}

/** The IC-CHK-01 cart check: the stock half of the native warnings. */
export function registerCartCheck() {
  return registerProvider('IC-CHK-01', {
    area: 'INV',
    feature: 'PRD-INV-001',
    name: 'the stock warnings of the native cart',
    fn: async ({
      productId, quantity = 1, combinationId = null, storeId = 1,
    }) => cartStockWarningAsync({
      productId, quantity, combinationId, storeId,
    }),
  });
}

export const movementProviders = () => providers('IC-INV-01').map((p) => p.feature);
