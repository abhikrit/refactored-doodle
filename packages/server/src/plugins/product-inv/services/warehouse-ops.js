// PRD-INV-006 Goods receiving, PRD-INV-007 Warehouse transfers and PRD-INV-008 Cycle counts.
//
// BR-INV-040: a receipt adds only accepted quantities; shortages, damage, failed inspection and
// over-receipts are discrepancies, and a receipt above the open quantity plus the tolerance is
// refused.
// BR-INV-050: dispatch lowers the source, in-transit units are available nowhere, receipt raises
// the destination, and a shortfall becomes an adjustment request with reason Lost in transit.
// BR-INV-060: variance = counted - (system quantity at creation + net movements since then);
// variances post as adjustments with reason Count variance under BR-INV-033.
//
// Every stock change here goes through the one movement service (IC-INV-01), so the history
// message and the approval threshold are the same as for any other movement.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { isEnabledAsync } from '../../product-plt/services/registry.js';
import {
  postMovementAsync, saveReasonAsync, INVENTORY_METHOD, ADJUSTMENT_STATE,
} from './stock.js';

const now = () => new Date().toISOString();
const poRepo = () => repository('PurchaseOrder');
const poLineRepo = () => repository('PurchaseOrderLine');
const receiptRepo = () => repository('GoodsReceipt');
const receiptLineRepo = () => repository('GoodsReceiptLine');
const transferRepo = () => repository('StockTransfer');
const transferLineRepo = () => repository('StockTransferLine');
const planRepo = () => repository('CountPlan');
const countRepo = () => repository('CycleCount');
const countLineRepo = () => repository('CycleCountLine');
const productRepo = () => repository('Product');

export const RECEIVING_EDIT = 'Inventory.Core.Receiving.CreateEditDelete';
export const TRANSFERS_EDIT = 'Inventory.Core.Transfers.CreateEditDelete';
export const COUNTS_EDIT = 'Inventory.Core.Counts.CreateEditDelete';
export const LOTS_EDIT = 'Inventory.Core.Lots.CreateEditDelete';

/** SM-INV-04 */
export const PO_STATE = {
  Open: 'Open',
  PartiallyReceived: 'PartiallyReceived',
  Received: 'Received',
  Closed: 'Closed',
};

/** SM-INV-05 */
export const TRANSFER_STATE = {
  Draft: 'Draft',
  InTransit: 'InTransit',
  Received: 'Received',
  ReceivedWithDiscrepancy: 'ReceivedWithDiscrepancy',
  Cancelled: 'Cancelled',
};

/** SM-INV-06 */
export const COUNT_STATE = {
  Open: 'Open', Submitted: 'Submitted', Posted: 'Posted',
};

export const RECEIPT_LINE_STATE = {
  Posted: 'Posted', AwaitingInspection: 'AwaitingInspection', Rejected: 'Rejected',
};

export const DISCREPANCY_REASONS = ['Short', 'Damaged', 'FailedInspection', 'Over'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const featureOffAsync = async (feature, storeId) => {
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

/** The reason codes these documents use; they are created on first use, as the pack would. */
async function ensureReasonAsync(code, storeId = 1) {
  await saveReasonAsync({
    code, name: code, system: true, storeId,
  });
  return code;
}

/* ======================================= PRD-INV-006 goods receiving ================ */

export async function savePurchaseOrderAsync({
  reference = null, warehouseId, supplier = null, lines = [], externalMessageId = null,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(RECEIVING_EDIT, customer)) return denied(RECEIVING_EDIT);
  if (!warehouseId) {
    return { ok: false, message: 'a purchase order names its warehouse', nothingChanged: true };
  }
  if (lines.length === 0) {
    return { ok: false, message: 'a purchase order has lines', nothingChanged: true };
  }
  const count = (await poRepo().getAllAsync(() => true)).length + 1;
  const order = await poRepo().insertAsync({
    reference: reference ?? `PO-${new Date().getFullYear()}-${String(count).padStart(5, '0')}`,
    warehouseId: Number(warehouseId),
    supplier,
    status: PO_STATE.Open,
    externalMessageId,
    createdOnUtc: now(),
    createdBy: customer?.email ?? (system ? 'the ERP' : null),
    storeId: Number(storeId),
  });
  const saved = [];
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    saved.push(await poLineRepo().insertAsync({
      purchaseOrderId: order.id,
      productId: Number(line.productId),
      orderedQuantity: Number(line.quantity),
      receivedQuantity: 0,
      status: PO_STATE.Open,
      unitCost: line.unitCost ?? null,
    }));
  }
  return {
    ok: true,
    purchaseOrder: order,
    lines: saved,
    status: PO_STATE.Open,
    stateMachine: 'SM-INV-04',
  };
}

export const purchaseOrdersAsync = ({ status = null, storeId = 1 } = {}) => poRepo()
  .getAllAsync((p) => (status === null || p.status === status)
    && Number(p.storeId ?? storeId) === Number(storeId));

export const purchaseOrderLinesAsync = (purchaseOrderId) => poLineRepo()
  .getAllAsync((l) => Number(l.purchaseOrderId) === Number(purchaseOrderId));

async function inspectionRequiredAsync({ productId, storeId }) {
  const categories = await getSettingAsync('inv.inspectionrequiredcategories', storeId);
  if (!Array.isArray(categories) || categories.length === 0) {
    return { required: false, stated: Array.isArray(categories) };
  }
  const mappings = await repository('ProductCategory')
    .getAllAsync((m) => Number(m.productId) === Number(productId));
  const required = mappings.some((m) => categories.map(Number).includes(Number(m.categoryId)));
  return { required, stated: true, setting: 'inv.inspectionrequiredcategories' };
}

/**
 * AC-INV-006-01-01 to 01-03, 02-01 to 02-03, 03-01 and 04-01: the receipt. Only accepted units
 * reach stock, and they reach it through the one movement service.
 */
export async function postReceiptAsync({
  purchaseOrderId = null, warehouseId = null, lines = [], reference = null, customer = null,
  storeId = 1, system = false, gateways = null,
}) {
  const off = await featureOffAsync('PRD-INV-006', storeId);
  if (off) return off;
  if (!system && !await authorizeAsync(RECEIVING_EDIT, customer)) return denied(RECEIVING_EDIT);
  const order = purchaseOrderId === null
    ? null
    : await poRepo().getByIdAsync(Number(purchaseOrderId));
  if (purchaseOrderId !== null && !order) {
    return { ok: false, message: 'no such purchase order' };
  }
  if (order === null) {
    // AC-INV-006-01-02: without a purchase order, only where the client allows it
    const allowed = await getSettingAsync('inv.receiptwithoutpoallowed', storeId);
    if (allowed !== true) {
      return {
        ok: false,
        messageKey: 'Inv.ReceiptWithoutPo',
        message: resource('Inv.ReceiptWithoutPo'),
        setting: 'inv.receiptwithoutpoallowed',
        nothingChanged: true,
      };
    }
  }
  const where = Number(order?.warehouseId ?? warehouseId ?? 0);
  if (!where) {
    return { ok: false, message: 'a receipt names its warehouse', nothingChanged: true };
  }
  const tolerance = await getSettingAsync('inv.overreceipttolerance', storeId);
  const toleranceStated = tolerance !== undefined && tolerance !== null;
  const poLines = order === null ? [] : await purchaseOrderLinesAsync(order.id);

  // the checks first: nothing is stored until every line is acceptable
  for (const line of lines) {
    const poLine = order === null
      ? null
      : poLines.find((l) => Number(l.productId) === Number(line.productId)) ?? null;
    if (order !== null && !poLine) {
      return {
        ok: false,
        message: `${line.productId} is not on purchase order ${order.reference}`,
        nothingChanged: true,
      };
    }
    const accepted = Number(line.acceptedQuantity ?? line.quantity ?? 0);
    const damaged = Number(line.damagedQuantity ?? 0);
    const received = accepted + damaged;
    if (poLine) {
      const open = Number(poLine.orderedQuantity) - Number(poLine.receivedQuantity ?? 0);
      const allowance = open + (toleranceStated ? Number(tolerance) : 0);
      if (received > allowance) {
        return {
          ok: false,
          messageKey: 'Inv.OverReceipt',
          message: resource('Inv.OverReceipt'),
          open,
          tolerance: toleranceStated ? Number(tolerance) : null,
          toleranceStated,
          nothingChanged: true,
          rule: 'BR-INV-040',
        };
      }
    }
    // AC-INV-006-01-03: a lot-tracked or serial-tracked product needs its details
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(line.productId));
    if (product?.lotTracked === true
      && (!line.lot || !line.lot.lotNumber || !line.lot.expiryDateUtc
        || !line.lot.manufactureDateUtc)) {
      return {
        ok: false,
        messageKey: 'Inv.LotRequired',
        message: resource('Inv.LotRequired'),
        nothingChanged: true,
      };
    }
    if (product?.serialTracked === true
      && (line.serialNumbers ?? []).length !== accepted) {
      return {
        ok: false,
        messageKey: 'Inv.SerialCountMismatch',
        message: resource('Inv.SerialCountMismatch'),
        expected: accepted,
        given: (line.serialNumbers ?? []).length,
        nothingChanged: true,
      };
    }
  }

  const count = (await receiptRepo().getAllAsync(() => true)).length + 1;
  const receipt = await receiptRepo().insertAsync({
    reference: reference ?? `GRN-${new Date().getFullYear()}-${String(count).padStart(5, '0')}`,
    purchaseOrderId: order?.id ?? null,
    warehouseId: where,
    postedBy: customer?.email ?? (system ? 'the system' : null),
    postedOnUtc: now(),
    storeId: Number(storeId),
  });
  await ensureReasonAsync('Receipt', storeId);
  const discrepancies = [];
  const posted = [];
  for (const line of lines) {
    const poLine = order === null
      ? null
      : poLines.find((l) => Number(l.productId) === Number(line.productId)) ?? null;
    const accepted = Number(line.acceptedQuantity ?? line.quantity ?? 0);
    const damaged = Number(line.damagedQuantity ?? 0);
    // eslint-disable-next-line no-await-in-loop
    const inspection = await inspectionRequiredAsync({ productId: line.productId, storeId });
    const waits = inspection.required === true && line.inspectionResult !== 'Passed';
    const toStock = waits ? 0 : accepted;
    // eslint-disable-next-line no-await-in-loop
    const receiptLine = await receiptLineRepo().insertAsync({
      receiptId: receipt.id,
      purchaseOrderLineId: poLine?.id ?? null,
      productId: Number(line.productId),
      acceptedQuantity: accepted,
      damagedQuantity: damaged,
      postedQuantity: toStock,
      status: waits ? RECEIPT_LINE_STATE.AwaitingInspection : RECEIPT_LINE_STATE.Posted,
      binLocation: line.binLocation ?? null,
      lot: line.lot ?? null,
      serialNumbers: line.serialNumbers ?? [],
    });
    if (toStock > 0) {
      // eslint-disable-next-line no-await-in-loop
      const movement = await postMovementAsync({
        productId: line.productId,
        warehouseId: where,
        quantityChange: toStock,
        reasonCode: 'Receipt',
        documentType: 'Receipt',
        documentReference: receipt.reference,
        lotId: line.lotId ?? null,
        serialNumbers: line.serialNumbers ?? [],
        storeId,
        system: true,
        gateways,
      });
      posted.push({
        productId: line.productId, quantity: toStock, status: movement.status,
      });
    }
    if (damaged > 0) {
      discrepancies.push({
        productId: line.productId, quantity: damaged, reason: 'Damaged', addedToStock: false,
      });
    }
    if (poLine) {
      const received = Number(poLine.receivedQuantity ?? 0) + accepted;
      const short = Number(poLine.orderedQuantity) - received;
      if (short > 0 && line.closeShort !== true) {
        discrepancies.push({
          productId: line.productId, quantity: short, reason: 'Short', lineStaysOpen: true,
        });
      }
      // eslint-disable-next-line no-await-in-loop
      await poLineRepo().updateAsync({
        ...poLine,
        receivedQuantity: received,
        status: received >= Number(poLine.orderedQuantity) ? PO_STATE.Received : PO_STATE.Open,
      });
    }
    if (line.binLocation) {
      // AC-INV-006-03-01: the shelf location is PRD-LOG-009's row, not an INV table
      // eslint-disable-next-line no-await-in-loop
      const existing = await repository('ProductShelfLocation')
        .getOneAsync((l) => Number(l.productId) === Number(line.productId)
          && Number(l.warehouseId) === Number(where));
      const row = {
        productId: Number(line.productId),
        warehouseId: where,
        ...line.binLocation,
        updatedOnUtc: now(),
      };
      // eslint-disable-next-line no-await-in-loop
      if (existing) await repository('ProductShelfLocation').updateAsync({ ...existing, ...row });
      // eslint-disable-next-line no-await-in-loop
      else await repository('ProductShelfLocation').insertAsync(row);
    }
    if (waits) {
      discrepancies.push({
        productId: line.productId,
        quantity: accepted,
        reason: 'AwaitingInspection',
        addedToStock: false,
      });
    }
    if (Number(line.failedInspectionQuantity ?? 0) > 0) {
      discrepancies.push({
        productId: line.productId,
        quantity: Number(line.failedInspectionQuantity),
        reason: 'FailedInspection',
        addedToStock: false,
      });
      // eslint-disable-next-line no-await-in-loop
      await receiptLineRepo().updateAsync({
        ...receiptLine,
        failedInspectionQuantity: Number(line.failedInspectionQuantity),
      });
    }
  }
  // the purchase-order status follows its lines (SM-INV-04)
  let poStatus = null;
  if (order) {
    const after = await purchaseOrderLinesAsync(order.id);
    const allReceived = after.every((l) => Number(l.receivedQuantity ?? 0)
      >= Number(l.orderedQuantity));
    const anyReceived = after.some((l) => Number(l.receivedQuantity ?? 0) > 0);
    poStatus = allReceived
      ? PO_STATE.Received
      : (anyReceived ? PO_STATE.PartiallyReceived : PO_STATE.Open);
    await poRepo().updateAsync({ ...order, status: poStatus });
  }
  if (discrepancies.length > 0) {
    await auditAsync({
      event: 'AUD-INV-006',
      area: 'INV',
      feature: 'PRD-INV-006',
      entity: 'GoodsReceipt',
      entityId: receipt.id,
      actor: customer?.email ?? 'the system',
      storeId,
      after: { reference: receipt.reference, discrepancies },
      note: 'goods receipt posted with discrepancies',
    });
  }
  return {
    ok: true,
    receipt,
    reference: receipt.reference,
    posted,
    discrepancies,
    purchaseOrderStatus: poStatus,
    noApprovalNeeded: true,
    through: 'IC-INV-01 with reason Receipt',
    rule: 'BR-INV-040',
    stateMachine: 'SM-INV-04',
  };
}

/** AC-INV-006-04-01: the quality result that releases or rejects a line awaiting inspection. */
export async function recordInspectionAsync({
  receiptLineId, result, quantity = null, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(LOTS_EDIT, customer)) return denied(LOTS_EDIT);
  const line = await receiptLineRepo().getByIdAsync(Number(receiptLineId));
  if (!line) return { ok: false, message: 'no such receipt line' };
  if (line.status !== RECEIPT_LINE_STATE.AwaitingInspection) {
    return { ok: false, message: `a ${line.status} line is not inspected`, nothingChanged: true };
  }
  const receipt = await receiptRepo().getByIdAsync(Number(line.receiptId));
  if (String(result) === 'Passed') {
    const take = Number(quantity ?? line.acceptedQuantity);
    await ensureReasonAsync('Receipt', storeId);
    const movement = await postMovementAsync({
      productId: line.productId,
      warehouseId: receipt.warehouseId,
      quantityChange: take,
      reasonCode: 'Receipt',
      documentType: 'Receipt',
      documentReference: receipt.reference,
      storeId,
      system: true,
      gateways,
    });
    const saved = await receiptLineRepo().updateAsync({
      ...line, status: RECEIPT_LINE_STATE.Posted, postedQuantity: take, inspectionResult: 'Passed',
    });
    return {
      ok: true, result: 'Passed', posted: take, line: saved, movementStatus: movement.status,
    };
  }
  const failed = Number(quantity ?? line.acceptedQuantity);
  const saved = await receiptLineRepo().updateAsync({
    ...line,
    status: RECEIPT_LINE_STATE.Rejected,
    failedInspectionQuantity: failed,
    inspectionResult: 'Failed',
  });
  await auditAsync({
    event: 'AUD-INV-006',
    area: 'INV',
    feature: 'PRD-INV-006',
    entity: 'GoodsReceiptLine',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    after: { result: 'Failed', quantity: failed },
    note: 'receipt line failed inspection',
  });
  return {
    ok: true,
    result: 'Failed',
    discrepancy: { reason: 'FailedInspection', quantity: failed },
    addedToStock: false,
    line: saved,
  };
}

export const receiptsAsync = ({ storeId = 1 } = {}) => receiptRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
export const receiptLinesAsync = (receiptId) => receiptLineRepo()
  .getAllAsync((l) => Number(l.receiptId) === Number(receiptId));

/* ======================================= PRD-INV-007 transfers ====================== */

/** AC-INV-007-01-05: only a product that uses multiple warehouses can be transferred. */
export async function saveTransferAsync({
  sourceWarehouseId, destinationWarehouseId, lines = [], customer = null, storeId = 1,
  system = false,
}) {
  const off = await featureOffAsync('PRD-INV-007', storeId);
  if (off) return off;
  if (!system && !await authorizeAsync(TRANSFERS_EDIT, customer)) return denied(TRANSFERS_EDIT);
  if (Number(sourceWarehouseId) === Number(destinationWarehouseId)) {
    return { ok: false, message: 'a transfer goes between two warehouses', nothingChanged: true };
  }
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(line.productId));
    if (!product) return { ok: false, message: 'no such product', nothingChanged: true };
    if (product.useMultipleWarehouses !== true) {
      return {
        ok: false,
        message: `${product.name} is held in one warehouse, so it cannot be transferred`,
        singleWarehouse: true,
        nothingChanged: true,
      };
    }
  }
  const count = (await transferRepo().getAllAsync(() => true)).length + 1;
  const transfer = await transferRepo().insertAsync({
    reference: `TRF-${new Date().getFullYear()}-${String(count).padStart(5, '0')}`,
    sourceWarehouseId: Number(sourceWarehouseId),
    destinationWarehouseId: Number(destinationWarehouseId),
    status: TRANSFER_STATE.Draft,
    createdBy: customer?.email ?? (system ? 'the system' : null),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const saved = [];
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    saved.push(await transferLineRepo().insertAsync({
      transferId: transfer.id,
      productId: Number(line.productId),
      quantity: Number(line.quantity),
      receivedQuantity: 0,
    }));
  }
  return {
    ok: true,
    transfer,
    lines: saved,
    status: TRANSFER_STATE.Draft,
    stateMachine: 'SM-INV-05',
  };
}

/** AC-INV-007-01-01, 01-02 and 01-07: the dispatch. */
export async function dispatchTransferAsync({
  transferId, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(TRANSFERS_EDIT, customer)) return denied(TRANSFERS_EDIT);
  const transfer = await transferRepo().getByIdAsync(Number(transferId));
  if (!transfer) return { ok: false, message: 'no such transfer' };
  if (transfer.status !== TRANSFER_STATE.Draft) {
    return {
      ok: false,
      message: `a ${transfer.status} transfer is not dispatched`,
      nothingChanged: true,
      stateMachine: 'SM-INV-05',
    };
  }
  const lines = await transferLineRepo()
    .getAllAsync((l) => Number(l.transferId) === Number(transfer.id));
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const stock = await getTotalStockQuantityAsync({
      productId: line.productId,
      warehouseId: transfer.sourceWarehouseId,
      useReservedQuantity: true,
      storeId,
    });
    if (Number(stock.total) < Number(line.quantity)) {
      return {
        ok: false,
        messageKey: 'Inv.TransferInsufficientStock',
        message: resource('Inv.TransferInsufficientStock'),
        productId: line.productId,
        available: stock.total,
        asked: line.quantity,
        nothingChanged: true,
      };
    }
  }
  await ensureReasonAsync('Transfer out', storeId);
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    await postMovementAsync({
      productId: line.productId,
      warehouseId: transfer.sourceWarehouseId,
      quantityChange: -Number(line.quantity),
      reasonCode: 'Transfer out',
      documentType: 'Transfer',
      documentReference: transfer.reference,
      storeId,
      system: true,
      gateways,
    });
  }
  const saved = await transferRepo().updateAsync({
    ...transfer,
    status: TRANSFER_STATE.InTransit,
    dispatchedBy: customer?.email ?? null,
    dispatchedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INV-005',
    area: 'INV',
    feature: 'PRD-INV-007',
    entity: 'StockTransfer',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: { status: TRANSFER_STATE.Draft },
    after: {
      status: TRANSFER_STATE.InTransit,
      quantities: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
      sourceWarehouseId: transfer.sourceWarehouseId,
      destinationWarehouseId: transfer.destinationWarehouseId,
    },
    note: 'transfer dispatched',
  });
  return {
    ok: true,
    transfer: saved,
    status: TRANSFER_STATE.InTransit,
    inTransit: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
    availableNowhere: true,
    rule: 'BR-INV-050',
    stateMachine: 'SM-INV-05',
  };
}

/** AC-INV-007-01-03, 01-04 and 01-07: the receipt at the destination. */
export async function receiveTransferAsync({
  transferId, lines = [], customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(TRANSFERS_EDIT, customer)) return denied(TRANSFERS_EDIT);
  const transfer = await transferRepo().getByIdAsync(Number(transferId));
  if (!transfer) return { ok: false, message: 'no such transfer' };
  if (transfer.status !== TRANSFER_STATE.InTransit) {
    return {
      ok: false, message: `a ${transfer.status} transfer is not received`, nothingChanged: true,
    };
  }
  const sent = await transferLineRepo()
    .getAllAsync((l) => Number(l.transferId) === Number(transfer.id));
  await ensureReasonAsync('Transfer in', storeId);
  await ensureReasonAsync('Lost in transit', storeId);
  const shortfalls = [];
  for (const line of sent) {
    const given = lines.find((l) => Number(l.productId) === Number(line.productId)) ?? null;
    const received = Number(given?.receivedQuantity ?? line.quantity);
    if (received > 0) {
      // eslint-disable-next-line no-await-in-loop
      await postMovementAsync({
        productId: line.productId,
        warehouseId: transfer.destinationWarehouseId,
        quantityChange: received,
        reasonCode: 'Transfer in',
        documentType: 'Transfer',
        documentReference: transfer.reference,
        storeId,
        system: true,
        gateways,
      });
    }
    // eslint-disable-next-line no-await-in-loop
    await transferLineRepo().updateAsync({ ...line, receivedQuantity: received });
    const missing = Number(line.quantity) - received;
    if (missing > 0) {
      // the missing units become an adjustment request against the source warehouse
      // eslint-disable-next-line no-await-in-loop
      const request = await postMovementAsync({
        productId: line.productId,
        warehouseId: transfer.sourceWarehouseId,
        quantityChange: 0 - missing,
        reasonCode: 'Lost in transit',
        documentType: 'Adjustment',
        documentReference: transfer.reference,
        note: `${missing} units did not arrive on transfer ${transfer.reference}`,
        storeId,
        system: true,
        gateways,
      });
      shortfalls.push({
        productId: line.productId,
        missing,
        adjustmentId: request.adjustmentId ?? null,
        adjustmentStatus: request.status ?? null,
        reasonCode: 'Lost in transit',
      });
    }
  }
  const status = shortfalls.length > 0
    ? TRANSFER_STATE.ReceivedWithDiscrepancy
    : TRANSFER_STATE.Received;
  const saved = await transferRepo().updateAsync({
    ...transfer, status, receivedBy: customer?.email ?? null, receivedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INV-005',
    area: 'INV',
    feature: 'PRD-INV-007',
    entity: 'StockTransfer',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: { status: TRANSFER_STATE.InTransit },
    after: { status, shortfalls },
    note: 'transfer received',
  });
  return {
    ok: true,
    transfer: saved,
    status,
    shortfalls,
    rule: 'BR-INV-050',
    stateMachine: 'SM-INV-05',
  };
}

/** AC-INV-007-01-06: a draft transfer is cancelled and nothing moves. */
export async function cancelTransferAsync({ transferId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(TRANSFERS_EDIT, customer)) return denied(TRANSFERS_EDIT);
  const transfer = await transferRepo().getByIdAsync(Number(transferId));
  if (!transfer) return { ok: false, message: 'no such transfer' };
  if (transfer.status !== TRANSFER_STATE.Draft) {
    return {
      ok: false, message: `a ${transfer.status} transfer is not cancelled`, nothingChanged: true,
    };
  }
  const saved = await transferRepo().updateAsync({
    ...transfer, status: TRANSFER_STATE.Cancelled, cancelledOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INV-005',
    area: 'INV',
    feature: 'PRD-INV-007',
    entity: 'StockTransfer',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: TRANSFER_STATE.Draft },
    after: { status: TRANSFER_STATE.Cancelled },
    note: 'transfer cancelled',
  });
  return {
    ok: true, transfer: saved, status: TRANSFER_STATE.Cancelled, stockChanged: false,
  };
}

export const transfersAsync = ({ status = null, storeId = 1 } = {}) => transferRepo()
  .getAllAsync((t) => (status === null || t.status === status)
    && Number(t.storeId ?? storeId) === Number(storeId));
export const transferLinesAsync = (transferId) => transferLineRepo()
  .getAllAsync((l) => Number(l.transferId) === Number(transferId));

/* ======================================= PRD-INV-008 cycle counts =================== */

export async function saveCountPlanAsync({
  name, type = 'Cycle', warehouseId = null, categoryId = null, abcClass = null, productIds = [],
  frequencyDays = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(COUNTS_EDIT, customer)) return denied(COUNTS_EDIT);
  if (!name) return { ok: false, message: 'a count plan has a name', nothingChanged: true };
  const plan = await planRepo().insertAsync({
    name,
    type,
    warehouseId: warehouseId === null ? null : Number(warehouseId),
    categoryId: categoryId === null ? null : Number(categoryId),
    abcClass,
    productIds: productIds.map(Number),
    frequencyDays: frequencyDays === null ? null : Number(frequencyDays),
    dueOnUtc: now(),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, plan, selection: { warehouseId, categoryId, abcClass, productIds },
  };
}

/** The products a plan selects. */
async function selectedProductsAsync(plan) {
  if ((plan.productIds ?? []).length > 0) {
    const out = [];
    for (const id of plan.productIds) {
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(id));
      if (product) out.push(product);
    }
    return out;
  }
  const all = await productRepo().getAllAsync((p) => p.deleted !== true
    && (p.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock)
      !== INVENTORY_METHOD.DontManageStock);
  const out = [];
  for (const product of all) {
    if (plan.categoryId !== null && plan.categoryId !== undefined) {
      // eslint-disable-next-line no-await-in-loop
      const mapped = await repository('ProductCategory')
        .getOneAsync((m) => Number(m.productId) === Number(product.id)
          && Number(m.categoryId) === Number(plan.categoryId));
      if (!mapped) continue;
    }
    if (plan.abcClass && product.abcClass !== plan.abcClass) continue;
    out.push(product);
  }
  return out;
}

/** AC-INV-008-01-01 and 03-01: the count the task creates when a plan is due. */
export async function runCountPlanTaskAsync({ storeId = 1, planId = null, gateways = null } = {}) {
  const off = await featureOffAsync('PRD-INV-008', storeId);
  if (off) return off;
  const plans = planId === null
    ? await planRepo().getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId))
    : [await planRepo().getByIdAsync(Number(planId))].filter(Boolean);
  const created = [];
  for (const plan of plans) {
    if (plan.dueOnUtc && new Date(plan.dueOnUtc).getTime() > Date.now()) continue;
    // eslint-disable-next-line no-await-in-loop
    const products = await selectedProductsAsync(plan);
    const count = (await countRepo().getAllAsync(() => true)).length + 1;
    // eslint-disable-next-line no-await-in-loop
    const theCount = await countRepo().insertAsync({
      reference: `CNT-${new Date().getFullYear()}-${String(count).padStart(5, '0')}`,
      planId: plan.id,
      type: plan.type,
      status: COUNT_STATE.Open,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    const warehouses = await repository('Warehouse').getAllAsync((w) => w.deleted !== true);
    let lines = 0;
    for (const product of products) {
      const places = plan.warehouseId
        ? warehouses.filter((w) => Number(w.id) === Number(plan.warehouseId))
        : warehouses;
      for (const warehouse of places) {
        // eslint-disable-next-line no-await-in-loop
        const row = await repository('ProductWarehouseInventory')
          .getOneAsync((i) => Number(i.productId) === Number(product.id)
            && Number(i.warehouseId) === Number(warehouse.id));
        if (product.useMultipleWarehouses === true && !row) continue;
        const systemQuantity = product.useMultipleWarehouses === true
          ? Number(row?.stockQuantity ?? 0)
          : Number(product.stockQuantity ?? 0);
        // eslint-disable-next-line no-await-in-loop
        await countLineRepo().insertAsync({
          countId: theCount.id,
          productId: product.id,
          warehouseId: warehouse.id,
          systemQuantityAtCreation: systemQuantity,
          countedQuantity: null,
          createdOnUtc: now(),
        });
        lines += 1;
        if (product.useMultipleWarehouses !== true) break;
      }
    }
    created.push({ countId: theCount.id, reference: theCount.reference, lines });
    // eslint-disable-next-line no-await-in-loop
    await planRepo().updateAsync({
      ...plan,
      lastRunOnUtc: now(),
      dueOnUtc: plan.frequencyDays
        ? new Date(Date.now() + Number(plan.frequencyDays) * 86400000).toISOString()
        : null,
    });
  }
  return {
    ok: true, created: created.length, counts: created, stateMachine: 'SM-INV-06', gateways: null,
  };
}

/** AC-INV-008-01-02: the count sheet, with or without the system quantity. */
export async function countSheetAsync({ countId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(COUNTS_EDIT, customer)
    && !await authorizeAsync('Inventory.Core.Stock.View', customer)) {
    return denied(COUNTS_EDIT);
  }
  const theCount = await countRepo().getByIdAsync(Number(countId));
  if (!theCount) return { ok: false, message: 'no such count' };
  const blind = await getSettingAsync('inv.blindcounting', storeId);
  const lines = await countLineRepo()
    .getAllAsync((l) => Number(l.countId) === Number(theCount.id));
  const out = [];
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(line.productId));
    out.push({
      lineId: line.id,
      productId: line.productId,
      product: product?.name ?? null,
      warehouseId: line.warehouseId,
      systemQuantity: blind === true ? null : line.systemQuantityAtCreation,
      countedQuantity: line.countedQuantity ?? null,
      variance: line.variance ?? null,
      recount: line.recount === true,
    });
  }
  return {
    ok: true,
    count: theCount,
    lines: out,
    blindCounting: blind === true,
    blindCountingStated: blind !== undefined && blind !== null,
    setting: 'inv.blindcounting',
  };
}

/** AC-INV-008-02-01 and 02-02: the counts entered, the variance and the recount. */
export async function submitCountAsync({
  countId, lines = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(COUNTS_EDIT, customer)) return denied(COUNTS_EDIT);
  const theCount = await countRepo().getByIdAsync(Number(countId));
  if (!theCount) return { ok: false, message: 'no such count' };
  if (theCount.status !== COUNT_STATE.Open) {
    return { ok: false, message: `a ${theCount.status} count is not submitted`, nothingChanged: true };
  }
  const existing = await countLineRepo()
    .getAllAsync((l) => Number(l.countId) === Number(theCount.id));
  const threshold = await getSettingAsync('inv.recountthreshold', storeId);
  const recountStated = threshold !== undefined && threshold !== null;
  const results = [];
  let recounts = 0;
  for (const line of existing) {
    const given = lines.find((l) => Number(l.lineId ?? l.id) === Number(line.id))
      ?? lines.find((l) => Number(l.productId) === Number(line.productId)
        && Number(l.warehouseId ?? line.warehouseId) === Number(line.warehouseId));
    if (!given || given.countedQuantity === undefined || given.countedQuantity === null) {
      return {
        ok: false,
        message: 'every line is counted before the count is submitted',
        uncounted: line.id,
        nothingChanged: true,
      };
    }
    // BR-INV-060: the net movements since the count was created count too
    // eslint-disable-next-line no-await-in-loop
    const history = await repository('StockQuantityHistory')
      .getAllAsync((h) => Number(h.productId) === Number(line.productId)
        && (line.warehouseId === null || line.warehouseId === undefined
          || Number(h.warehouseId ?? -1) === Number(line.warehouseId))
        && new Date(h.createdOnUtc).getTime() >= new Date(line.createdOnUtc).getTime());
    const movements = history.reduce((sum, h) => sum + Number(h.quantityAdjustment ?? 0), 0);
    const variance = Number(given.countedQuantity)
      - (Number(line.systemQuantityAtCreation) + movements);
    const needsRecount = recountStated && Math.abs(variance) > Number(threshold);
    if (needsRecount) recounts += 1;
    // eslint-disable-next-line no-await-in-loop
    await countLineRepo().updateAsync({
      ...line,
      countedQuantity: Number(given.countedQuantity),
      netMovementsSinceCreation: movements,
      variance,
      recount: needsRecount,
      countedBy: customer?.email ?? null,
      countedOnUtc: now(),
    });
    results.push({
      lineId: line.id,
      productId: line.productId,
      warehouseId: line.warehouseId,
      systemQuantityAtCreation: line.systemQuantityAtCreation,
      netMovementsSinceCreation: movements,
      countedQuantity: Number(given.countedQuantity),
      variance,
      recount: needsRecount,
    });
  }
  const status = recounts > 0 ? COUNT_STATE.Open : COUNT_STATE.Submitted;
  const saved = await countRepo().updateAsync({
    ...theCount,
    status,
    submittedBy: customer?.email ?? null,
    submittedOnUtc: now(),
    recountLines: recounts,
  });
  return {
    ok: true,
    count: saved,
    status,
    lines: results,
    recountLines: recounts,
    recountThreshold: recountStated ? Number(threshold) : null,
    recountThresholdStated: recountStated,
    formula: 'counted - (system quantity at creation + net movements since then)',
    rule: 'BR-INV-060',
    stateMachine: 'SM-INV-06',
  };
}

/** AC-INV-008-02-03: posting the count, which turns each variance into an adjustment. */
export async function postCountAsync({
  countId, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(COUNTS_EDIT, customer)) return denied(COUNTS_EDIT);
  const theCount = await countRepo().getByIdAsync(Number(countId));
  if (!theCount) return { ok: false, message: 'no such count' };
  if (theCount.status !== COUNT_STATE.Submitted) {
    return {
      ok: false, message: `a ${theCount.status} count is not posted`, nothingChanged: true,
    };
  }
  await ensureReasonAsync('Count variance', storeId);
  const lines = await countLineRepo()
    .getAllAsync((l) => Number(l.countId) === Number(theCount.id));
  const adjustments = [];
  let closed = 0;
  for (const line of lines) {
    const variance = Number(line.variance ?? 0);
    if (variance === 0) {
      // eslint-disable-next-line no-await-in-loop
      await countLineRepo().updateAsync({ ...line, status: 'Closed', closedOnUtc: now() });
      closed += 1;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const movement = await postMovementAsync({
      productId: line.productId,
      warehouseId: line.warehouseId,
      quantityChange: variance,
      reasonCode: 'Count variance',
      documentType: 'Count',
      documentReference: theCount.reference,
      note: `count ${theCount.reference}`,
      storeId,
      system: true,
      gateways,
    });
    adjustments.push({
      lineId: line.id,
      productId: line.productId,
      variance,
      adjustmentId: movement.adjustmentId ?? null,
      status: movement.status ?? null,
    });
    // eslint-disable-next-line no-await-in-loop
    await countLineRepo().updateAsync({
      ...line, status: 'Posted', adjustmentId: movement.adjustmentId ?? null,
    });
  }
  const saved = await countRepo().updateAsync({
    ...theCount, status: COUNT_STATE.Posted, postedBy: customer?.email ?? null, postedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INV-007',
    area: 'INV',
    feature: 'PRD-INV-008',
    entity: 'CycleCount',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: COUNT_STATE.Submitted },
    after: {
      status: COUNT_STATE.Posted,
      variances: adjustments.length,
      adjustments: adjustments.map((a) => a.adjustmentId),
    },
    note: 'count posted',
  });
  return {
    ok: true,
    count: saved,
    status: COUNT_STATE.Posted,
    adjustments,
    linesClosed: closed,
    followsApprovalThreshold: true,
    reasonCode: 'Count variance',
    rule: 'BR-INV-060',
    stateMachine: 'SM-INV-06',
  };
}

export const countsAsync = ({ status = null, storeId = 1 } = {}) => countRepo()
  .getAllAsync((c) => (status === null || c.status === status)
    && Number(c.storeId ?? storeId) === Number(storeId));
export const countPlansAsync = ({ storeId = 1 } = {}) => planRepo()
  .getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId));
export { ADJUSTMENT_STATE };
