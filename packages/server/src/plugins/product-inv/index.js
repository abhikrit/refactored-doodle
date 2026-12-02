// Product.INV - Inventory and warehouses
// Spec: docs/prd/modules/PRD-INV.md (wave 2 Catalogue)
// 13 features, 110 acceptance criteria.
//
// BR-INV-001: stock changes only through the native IProductService inventory methods, which
// services/stock.js stands for; nothing else in the prototype writes a quantity.
// BR-INV-002: every page, provider and task asks IC-PLT-02 whether its feature is on for the
// store before it acts.
// BR-INV-030: the native admin pages that change a quantity are intercepted, so a change always
// becomes an INV-005 adjustment.

import { Router } from 'express';
import { answerFor, statusFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';
import {
  registerWarehouseContract, warehousesAsync, saveWarehouseAsync,
} from './services/warehouses.js';
import {
  setLotTrackedAsync, recordLotAsync, setLotStatusAsync, recordCustodyAsync, custodyChainAsync,
  editCustodyAsync, lotsAsync, recallRecipientsAsync, recordSerialsAsync, findSerialAsync,
  restockSerialAsync, serialsAsync, fefoLotsAsync, captureAsync, confirmCaptureAsync,
  cancelCaptureAsync, runCaptureExpiryTaskAsync, runCaptureCheckTaskAsync,
  resolveCaptureExceptionAsync, captureExceptionsAsync, runExpiryTaskAsync,
  runNearExpiryTaskAsync, nearExpiryLotsAsync, disposeLotAsync, runReconciliationTaskAsync,
  registerSellableStockAdjuster, registerCaptureSeams, LOT_STATE, SERIAL_STATE, CAPTURE_STATE,
  UNSELLABLE_LOT_STATES,
} from './services/lots.js';
import {
  syncConfigAsync, applyInboundStockLevelAsync, enqueueOutboundMovementAsync, runValuationAsync,
  runPurchaseTriggerTaskAsync, outboundDeliveryStateAsync, inboundRecordsAsync, conflictsAsync,
  resolveConflictAsync, runSnapshotTaskAsync, sellRateReportAsync, stockOutReportAsync,
  deadStockReportAsync, abcReportAsync, registerMovementDataContract, registerSyncSeams,
  DATA_TYPES,
} from './services/sync.js';
import {
  holdSettingsAsync, placeHoldAsync, cartHoldCheckAsync, runHoldReleaseTaskAsync,
  convertHoldsAsync, enqueueReleaseAsync, holdsAsync, startWatchAsync, runUnpaidOrderTaskAsync,
  unpaidOrdersAsync, decideUnpaidOrderAsync, watchesAsync, paymentWindowAsync,
  registerHoldSeams, registerPackValidation, HOLD_STATE, WATCH_STATE, EXPIRY_ACTIONS,
} from './services/holds.js';
import {
  savePurchaseOrderAsync, purchaseOrdersAsync, purchaseOrderLinesAsync, postReceiptAsync,
  recordInspectionAsync, receiptsAsync, receiptLinesAsync, saveTransferAsync,
  dispatchTransferAsync, receiveTransferAsync, cancelTransferAsync, transfersAsync,
  transferLinesAsync, saveCountPlanAsync, runCountPlanTaskAsync, countSheetAsync,
  submitCountAsync, postCountAsync, countsAsync, countPlansAsync,
  PO_STATE, TRANSFER_STATE, COUNT_STATE,
} from './services/warehouse-ops.js';
import {
  stockMessageAsync, cartStockWarningAsync, stockHistoryAsync, stockByWarehouseAsync,
  orderPlacedAsync, orderCancelledAsync, reserveInventoryAsync, bookReservedInventoryAsync,
  postMovementAsync, decideAdjustmentAsync, withdrawAdjustmentAsync, adjustmentsAsync,
  lowStockReportAsync, saveThresholdsAsync, saveReasonAsync, reasonsAsync,
  registerMovementContract, registerStockPostFilters, registerCartCheck,
  ADJUSTMENT_STATE, INVENTORY_METHOD, LOW_STOCK_ACTIVITY, DOCUMENT_TYPES,
} from './services/stock.js';

export default definePlugin({
  area: 'INV',
  startupOrder: 3100,
  async install(ctx) {
    // IC-INV-05 (PRD-INV-002): the read-only warehouse register PRD-SRC-004 and PRD-LOG ask for
    registerWarehouseContract();
    // IC-INV-01 PostMovement (PRD-INV-005): the one way a movement reaches stock
    registerMovementContract();
    // BR-INV-030: the native stock-edit pages
    registerStockPostFilters();
    // the stock half of the native cart warnings (IC-CHK-01)
    registerCartCheck();
    // PRD-INV-004: the hold checks, the checkout filter, the consumers and the pack rule of
    // BR-INV-023 that keeps the native unpaid-order functions off
    registerHoldSeams();
    registerPackValidation();
    // IC-INV-04 the sellable-stock adjuster of the CAT-002 override (decision OVR-REG),
    // IC-INV-07 the lot and serial capture, IC-INV-06 the movement data PRD-RPT-001 reads, and
    // the INV data types the PRD-INT-005 connector carries (IC-INT-03)
    registerSellableStockAdjuster();
    registerCaptureSeams();
    registerMovementDataContract();
    registerSyncSeams();

    declareSettingKeys({
      owner: 'Product.INV',
      prefixes: ['inv.'],
      keys: [
        'catalogsettings.publishbackproductwhencancellingorders',
        'ordersettings.autocancelenabled',
        'remindersettings.pendingordersenabled',
      ],
    });

    for (const [code, feature, content] of [
      ['Inventory.AdjustmentRequested', 'PRD-INV-005', 'Stock adjustment %Adjustment.Reference% for %Product.Name% (%Adjustment.Quantity%) is waiting for approval.'],
      ['Inventory.LowStock', 'PRD-INV-003', '%Product.Name% is down to %Product.StockQuantity%.'],
      // AC-INV-004-02-01: the unpaid-order reminder INV-004 owns (BR-INV-023)
      ['Inv.UnpaidOrderReminder', 'PRD-INV-004', 'Your order %Order.OrderNumber% is waiting for payment. Please complete your payment by %Order.PaymentDueDate%.'],
      ['Inventory.LotRecalled', 'PRD-INV-009', 'Lot %Lot.Number% has been recalled; %Lot.Recipients% orders are affected.'],
      ['Inventory.LotNearExpiry', 'PRD-INV-011', '%Lot.Count% lots are inside the near-expiry window.'],
    ]) {
      registerEventCode({
        code,
        owner: 'Product.INV',
        feature,
        category: 'Inventory',
        defaultChannels: ['email'],
        content: { email: content },
      });
    }

    const send = (fn) => async (req, res, next) => {
      try {
        const out = answerFor(await fn(req));
        res.status(statusFor(out)).json(out);
      } catch (err) { next(err); }
    };
    const who = (req) => currentCustomerAsync(req.sessionId);

    const r = Router();
    /* ------------------------------------- PRD-INV-002 the warehouses ---------------- */
    r.get('/warehouses', send(async (req) => ({
      ok: true, warehouses: await warehousesAsync({ storeId: req.storeId }),
    })));
    r.post('/warehouses', send(async (req) => saveWarehouseAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------- PRD-INV-001 the stock figures ------------- */
    r.get('/stock/:productId', send(async (req) => stockMessageAsync({
      productId: req.params.productId, storeId: req.storeId,
    })));
    r.get('/stock/:productId/history', send(async (req) => stockHistoryAsync({
      productId: req.params.productId, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/stock/:productId/warehouses', send(async (req) => stockByWarehouseAsync({
      productId: req.params.productId, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/cart-check', send((req) => cartStockWarningAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/orders/placed', send((req) => orderPlacedAsync({
      orderId: req.body.orderId, storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/orders/cancelled', send((req) => orderCancelledAsync({
      orderId: req.body.orderId, storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/reserve', send((req) => reserveInventoryAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/book-reserved', send((req) => bookReservedInventoryAsync({
      ...req.body, storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));

    /* ------------------------------------- PRD-INV-003 the thresholds ---------------- */
    r.get('/low-stock', send(async (req) => lowStockReportAsync({
      customer: await who(req), storeId: req.storeId,
    })));
    r.post('/thresholds', send(async (req) => saveThresholdsAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------- PRD-INV-005 the adjustments -------------- */
    r.get('/reasons', send(async (req) => ({
      ok: true, reasons: await reasonsAsync({ storeId: req.storeId }),
    })));
    r.post('/reasons', send(async (req) => saveReasonAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/adjustments', send(async (req) => ({
      ok: true,
      adjustments: await adjustmentsAsync({
        status: req.query.status ?? null, storeId: req.storeId,
      }),
      states: Object.values(ADJUSTMENT_STATE),
      documentTypes: DOCUMENT_TYPES,
    })));
    r.post('/adjustments', send(async (req) => postMovementAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/adjustments/decide', send(async (req) => decideAdjustmentAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/adjustments/withdraw', send(async (req) => withdrawAdjustmentAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/meta', send(async () => ({
      ok: true,
      inventoryMethods: Object.values(INVENTORY_METHOD),
      lowStockActivities: Object.values(LOW_STOCK_ACTIVITY),
      documentTypes: DOCUMENT_TYPES,
    })));

    /* ------------------------------------- PRD-INV-004 the holds -------------------- */
    r.get('/hold-settings', send((req) => holdSettingsAsync(req.storeId)));
    r.get('/holds', send(async (req) => holdsAsync({
      productId: req.query.productId ?? null, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/holds', send(async (req) => placeHoldAsync({
      ...req.body,
      customerId: req.body.customerId ?? (await who(req))?.id,
      storeId: req.storeId,
    })));
    r.post('/holds/check', send(async (req) => cartHoldCheckAsync({
      ...req.body,
      customerId: req.body.customerId ?? (await who(req))?.id ?? null,
      storeId: req.storeId,
    })));
    r.post('/holds/release-task', send((req) => runHoldReleaseTaskAsync({ storeId: req.storeId })));
    r.post('/holds/convert', send((req) => convertHoldsAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.post('/holds/enqueue-release', send((req) => enqueueReleaseAsync({
      ...req.body, storeId: req.storeId,
    })));

    /* ------------------------------------- PRD-INV-004 the unpaid orders ------------ */
    r.get('/payment-window', send((req) => paymentWindowAsync({
      paymentMethodSystemName: req.query.paymentMethodSystemName, storeId: req.storeId,
    })));
    r.post('/unpaid-orders/watch', send((req) => startWatchAsync({
      orderId: req.body.orderId, storeId: req.storeId,
    })));
    r.post('/unpaid-orders/task', send((req) => runUnpaidOrderTaskAsync({
      storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.get('/unpaid-orders', send(async (req) => unpaidOrdersAsync({
      customer: await who(req), storeId: req.storeId,
    })));
    r.get('/unpaid-orders/watches', send(async (req) => ({
      ok: true,
      watches: await watchesAsync({ status: req.query.status ?? null, storeId: req.storeId }),
      states: Object.values(WATCH_STATE),
      actions: EXPIRY_ACTIONS,
      holdStates: Object.values(HOLD_STATE),
    })));
    r.post('/unpaid-orders/decide', send(async (req) => decideUnpaidOrderAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));

    /* ------------------------------------- PRD-INV-006 goods receiving -------------- */
    r.get('/purchase-orders', send(async (req) => ({
      ok: true,
      purchaseOrders: await purchaseOrdersAsync({
        status: req.query.status ?? null, storeId: req.storeId,
      }),
      states: Object.values(PO_STATE),
    })));
    r.get('/purchase-orders/:id/lines', send(async (req) => ({
      ok: true, lines: await purchaseOrderLinesAsync(req.params.id),
    })));
    r.post('/purchase-orders', send(async (req) => savePurchaseOrderAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/receipts', send(async (req) => ({
      ok: true, receipts: await receiptsAsync({ storeId: req.storeId }),
    })));
    r.get('/receipts/:id/lines', send(async (req) => ({
      ok: true, lines: await receiptLinesAsync(req.params.id),
    })));
    r.post('/receipts', send(async (req) => postReceiptAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/receipts/inspection', send(async (req) => recordInspectionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));

    /* ------------------------------------- PRD-INV-007 transfers ------------------- */
    r.get('/transfers', send(async (req) => ({
      ok: true,
      transfers: await transfersAsync({ status: req.query.status ?? null, storeId: req.storeId }),
      states: Object.values(TRANSFER_STATE),
    })));
    r.get('/transfers/:id/lines', send(async (req) => ({
      ok: true, lines: await transferLinesAsync(req.params.id),
    })));
    r.post('/transfers', send(async (req) => saveTransferAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/transfers/dispatch', send(async (req) => dispatchTransferAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/transfers/receive', send(async (req) => receiveTransferAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/transfers/cancel', send(async (req) => cancelTransferAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------- PRD-INV-008 cycle counts ---------------- */
    r.get('/count-plans', send(async (req) => ({
      ok: true, plans: await countPlansAsync({ storeId: req.storeId }),
    })));
    r.post('/count-plans', send(async (req) => saveCountPlanAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/count-plans/task', send((req) => runCountPlanTaskAsync({
      planId: req.body.planId ?? null, storeId: req.storeId,
    })));
    r.get('/counts', send(async (req) => ({
      ok: true,
      counts: await countsAsync({ status: req.query.status ?? null, storeId: req.storeId }),
      states: Object.values(COUNT_STATE),
    })));
    r.get('/counts/:id', send(async (req) => countSheetAsync({
      countId: req.params.id, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/counts/submit', send(async (req) => submitCountAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/counts/post', send(async (req) => postCountAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));

    /* ------------------------------------- PRD-INV-009 the lots -------------------- */
    r.get('/lots', send(async (req) => ({
      ok: true,
      lots: await lotsAsync({
        productId: req.query.productId ?? null,
        warehouseId: req.query.warehouseId ?? null,
        status: req.query.status ?? null,
        storeId: req.storeId,
      }),
      states: Object.values(LOT_STATE),
      unsellable: UNSELLABLE_LOT_STATES,
    })));
    r.post('/lots', send(async (req) => recordLotAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/lots/tracking', send(async (req) => setLotTrackedAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/lots/status', send(async (req) => setLotStatusAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.get('/lots/:id/custody', send(async (req) => ({
      ok: true, chain: await custodyChainAsync(req.params.id),
    })));
    r.post('/lots/custody', send(async (req) => recordCustodyAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/lots/custody/edit', send((req) => editCustodyAsync({ eventId: req.body.eventId })));
    r.get('/lots/:id/recipients', send(async (req) => ({
      ok: true, recipients: await recallRecipientsAsync({ lotId: req.params.id, storeId: req.storeId }),
    })));
    r.get('/lots/fefo', send((req) => fefoLotsAsync({
      productId: req.query.productId,
      warehouseId: req.query.warehouseId ?? null,
      quantity: req.query.quantity ?? 1,
      storeId: req.storeId,
    })));
    r.post('/lots/dispose', send(async (req) => disposeLotAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));

    /* ------------------------------------- PRD-INV-010 the serial numbers ---------- */
    r.get('/serials', send(async (req) => ({
      ok: true,
      serials: await serialsAsync({
        productId: req.query.productId ?? null,
        status: req.query.status ?? null,
        storeId: req.storeId,
      }),
      states: Object.values(SERIAL_STATE),
    })));
    r.get('/serials/find', send(async (req) => findSerialAsync({
      serialNumber: req.query.serialNumber, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/serials', send(async (req) => recordSerialsAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/serials/restock', send(async (req) => restockSerialAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------- IC-INV-07 the capture ------------------- */
    r.post('/captures', send((req) => captureAsync({ ...req.body, storeId: req.storeId })));
    r.post('/captures/confirm', send((req) => confirmCaptureAsync({
      ...req.body, storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/captures/cancel', send((req) => cancelCaptureAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/captures/expiry-task', send((req) => runCaptureExpiryTaskAsync({
      storeId: req.storeId,
    })));
    r.post('/captures/check-task', send((req) => runCaptureCheckTaskAsync({
      storeId: req.storeId,
    })));
    r.get('/captures/exceptions', send(async (req) => ({
      ok: true,
      exceptions: await captureExceptionsAsync({
        status: req.query.status ?? null, storeId: req.storeId,
      }),
      states: Object.values(CAPTURE_STATE),
    })));
    r.post('/captures/exceptions/resolve', send(async (req) => resolveCaptureExceptionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------- PRD-INV-011 expiry --------------------- */
    r.post('/expiry-task', send((req) => runExpiryTaskAsync({
      storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/near-expiry-task', send((req) => runNearExpiryTaskAsync({
      storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.get('/near-expiry', send(async (req) => ({
      ok: true, lots: await nearExpiryLotsAsync({ storeId: req.storeId }),
    })));
    r.post('/reconciliation-task', send((req) => runReconciliationTaskAsync({
      storeId: req.storeId,
    })));

    /* ------------------------------------- PRD-INV-012 the ERP sync -------------- */
    r.get('/sync', send((req) => syncConfigAsync({ storeId: req.storeId })));
    r.post('/sync/inbound', send((req) => applyInboundStockLevelAsync({
      ...req.body, storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.post('/sync/outbound', send((req) => enqueueOutboundMovementAsync({
      movement: req.body, storeId: req.storeId,
    })));
    r.post('/sync/valuation', send(async (req) => runValuationAsync({
      customer: await who(req), storeId: req.storeId,
    })));
    r.post('/sync/purchase-triggers', send((req) => runPurchaseTriggerTaskAsync({
      storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.get('/sync/records', send(async (req) => ({
      ok: true,
      records: await inboundRecordsAsync({ storeId: req.storeId }),
      dataTypes: DATA_TYPES,
    })));
    r.get('/sync/conflicts', send(async (req) => ({
      ok: true,
      conflicts: await conflictsAsync({ status: req.query.status ?? null, storeId: req.storeId }),
    })));
    r.post('/sync/conflicts/resolve', send(async (req) => resolveConflictAsync({
      ...req.body, customer: await who(req), storeId: req.storeId, gateways: ctx.mocks ?? null,
    })));
    r.get('/sync/delivery', send((req) => outboundDeliveryStateAsync({
      reference: req.query.reference, storeId: req.storeId,
    })));

    /* ------------------------------------- PRD-INV-013 the analytics ------------- */
    r.post('/analytics/snapshot-task', send((req) => runSnapshotTaskAsync({
      storeId: req.storeId,
    })));
    r.get('/analytics/sell-rate', send(async (req) => sellRateReportAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      customer: await who(req),
      storeId: req.storeId,
    })));
    r.get('/analytics/stock-out', send(async (req) => stockOutReportAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      customer: await who(req),
      storeId: req.storeId,
    })));
    r.get('/analytics/dead-stock', send(async (req) => deadStockReportAsync({
      customer: await who(req), storeId: req.storeId,
    })));
    r.get('/analytics/abc', send(async (req) => abcReportAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      customer: await who(req),
      storeId: req.storeId,
    })));

    ctx.addRouter('/api/inventory', r);
    ctx.declare({
      built: ['PRD-INV-001', 'PRD-INV-002', 'PRD-INV-003', 'PRD-INV-004', 'PRD-INV-005',
        'PRD-INV-006', 'PRD-INV-007', 'PRD-INV-008', 'PRD-INV-009', 'PRD-INV-010',
        'PRD-INV-011', 'PRD-INV-012', 'PRD-INV-013'],
      note: 'all thirteen PRD-INV features: stock tracking, the warehouse register, the thresholds, the holds and unpaid orders, the adjustments with their approval, goods receiving, transfers, cycle counts, lots with their custody chain and recalls, serial numbers, expiry with FEFO, the ERP sync on the PRD-INT-005 framework and the analytics behind IC-INV-06',
      features: ctx.features.length,
      screens: ctx.screens.length,
    });
  },
});
