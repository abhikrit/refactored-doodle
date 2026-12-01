// PRD-ORD-001 the order management console.
//
// The console is the native order list and order page, extended: the filters the criterion names,
// the export that holds exactly the filtered orders, the current carts and wish lists, and one
// view of an order with its stages, notes, interventions, audit, payments, shipments, holds and
// documents. Each edit on the order page needs a reason code, which PRD-ORD-003 holds.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { providers } from '../../../core/providers.js';

const orderRepo = () => repository('Order');

const VIEW_PERMISSION = 'Orders.OrdersView';
const EDIT_PERMISSION = 'Orders.OrdersCreateEditDelete';
const EXPORT_PERMISSION = 'Orders.OrdersImportExport';
const CARTS_PERMISSION = 'Orders.CurrentCartsManage';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const sameDay = (value, day) => (value ? String(value).slice(0, 10) === String(day).slice(0, 10) : false);

/**
 * AC-ORD-001-01-01 and 01-04: the order list with every filter the criterion names, and the stage
 * and service-level due time on each row so overdue orders sort first.
 */
export async function orderListAsync({
  createdFrom = null, createdTo = null, orderStatus = null, stage = null, paymentStatus = null,
  shippingStatus = null, storeId = null, vendorId = null, paymentMethod = null, productId = null,
  billingEmail = null, phone = null, country = null, orderNumber = null, customer = null,
  overdueFirst = true,
}) {
  if (!await authorizeAsync(VIEW_PERMISSION, customer)) return denied(VIEW_PERMISSION);
  let rows = await orderRepo().getAllAsync(() => true);
  const filters = {};
  const keep = (name, value, fn) => {
    if (value === null || value === undefined || value === '') return;
    filters[name] = value;
    rows = rows.filter(fn);
  };
  keep('createdFrom', createdFrom, (o) => String(o.createdOnUtc ?? '') >= String(createdFrom));
  keep('createdTo', createdTo, (o) => String(o.createdOnUtc ?? '').slice(0, 10) <= String(createdTo).slice(0, 10));
  keep('orderStatus', orderStatus, (o) => o.orderStatus === orderStatus);
  keep('stage', stage, (o) => o.stage === stage);
  keep('paymentStatus', paymentStatus, (o) => o.paymentStatus === paymentStatus);
  keep('shippingStatus', shippingStatus, (o) => o.shippingStatus === shippingStatus);
  keep('storeId', storeId, (o) => Number(o.storeId ?? 1) === Number(storeId));
  keep('vendorId', vendorId, (o) => Number(o.vendorId ?? -1) === Number(vendorId));
  keep('paymentMethod', paymentMethod, (o) => o.paymentMethodSystemName === paymentMethod);
  keep('billingEmail', billingEmail, (o) => String(o.customerEmail ?? '').toLowerCase()
    .includes(String(billingEmail).toLowerCase()));
  keep('phone', phone, (o) => String(o.customerPhone ?? o.billingAddress?.phone ?? '').includes(String(phone)));
  keep('country', country, (o) => String(o.shippingAddress?.country ?? o.billingAddress?.country ?? '')
    .toLowerCase() === String(country).toLowerCase());
  keep('orderNumber', orderNumber, (o) => String(o.orderNumber ?? '').includes(String(orderNumber)));
  if (productId !== null && productId !== undefined && productId !== '') {
    filters.productId = productId;
    const items = await repository('OrderItem')
      .getAllAsync((i) => Number(i.productId) === Number(productId));
    const ids = new Set(items.map((i) => Number(i.orderId)));
    rows = rows.filter((o) => ids.has(Number(o.id)));
  }

  const { stageModelAsync } = await import('./stages.js');
  const model = await stageModelAsync({ storeId: storeId ?? 1 });
  const { dueTimeForOrderAsync } = await import('./service-levels.js');
  const out = [];
  for (const order of rows) {
    // eslint-disable-next-line no-await-in-loop
    const due = await dueTimeForOrderAsync({ order, storeId: storeId ?? 1 }).catch(() => null);
    const definition = model.stageOf(order.stage);
    out.push({
      id: order.id,
      orderNumber: order.orderNumber,
      createdOnUtc: order.createdOnUtc ?? null,
      customerEmail: order.customerEmail ?? null,
      customerName: order.customerName ?? null,
      customerPhone: order.customerPhone ?? null,
      checkoutReference: order.checkoutReference ?? null,
      fulfilment: order.fulfilment ?? null,
      vendorId: order.vendorId ?? null,
      vendorName: order.vendorName ?? null,
      storeId: order.storeId ?? 1,
      orderStatus: order.orderStatus ?? null,
      paymentStatus: order.paymentStatus ?? null,
      shippingStatus: order.shippingStatus ?? null,
      paymentMethodSystemName: order.paymentMethodSystemName ?? null,
      total: order.total ?? order.orderTotal ?? null,
      currency: order.currency ?? null,
      stage: order.stage ?? null,
      stageName: definition?.name ?? order.stage ?? null,
      dueOnUtc: due?.dueOnUtc ?? null,
      overdue: due?.overdue === true,
      dueFrom: due?.from ?? null,
      openUrl: `/admin/sales/orders/${order.orderNumber}`,
    });
  }
  out.sort((a, b) => {
    if (overdueFirst && a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (overdueFirst && a.dueOnUtc && b.dueOnUtc) return String(a.dueOnUtc).localeCompare(String(b.dueOnUtc));
    return Number(b.id) - Number(a.id);
  });
  return {
    ok: true,
    orders: out,
    count: out.length,
    filters,
    filterable: [
      'createdFrom', 'createdTo', 'orderStatus', 'stage', 'paymentStatus', 'shippingStatus',
      'storeId', 'vendorId', 'paymentMethod', 'productId', 'billingEmail', 'phone', 'country',
      'orderNumber',
    ],
    sortedOverdueFirst: overdueFirst === true,
  };
}

/** AC-ORD-001-02-01 and 02-02: the export holds exactly the filtered orders, for a holder of the
 * import-and-export permission only. */
export async function exportOrdersAsync({ format = 'excel', customer = null, ...filter }) {
  if (!await authorizeAsync(EXPORT_PERMISSION, customer)) {
    return { ...denied(EXPORT_PERMISSION), fileProduced: false };
  }
  if (!['excel', 'xml'].includes(format)) {
    return { ok: false, message: 'the export is an Excel or an XML file', fileProduced: false };
  }
  const list = await orderListAsync({ ...filter, customer, overdueFirst: false });
  if (list.ok !== true) return { ...list, fileProduced: false };
  const rows = list.orders;
  const body = format === 'xml'
    ? `<Orders>${rows.map((o) => `<Order><Number>${o.orderNumber}</Number><Stage>${o.stage ?? ''}</Stage><Total>${o.total ?? ''}</Total></Order>`).join('')}</Orders>`
    : [
      'Order number,Created,Stage,Order status,Payment status,Seller,Total',
      ...rows.map((o) => [
        o.orderNumber, o.createdOnUtc ?? '', o.stage ?? '', o.orderStatus ?? '',
        o.paymentStatus ?? '', o.vendorName ?? '', o.total ?? '',
      ].join(',')),
    ].join('\n');
  return {
    ok: true,
    fileProduced: true,
    format,
    fileName: `orders-${new Date().toISOString().slice(0, 10)}.${format === 'xml' ? 'xml' : 'csv'}`,
    rows: rows.length,
    orderNumbers: rows.map((o) => o.orderNumber),
    filters: list.filters,
    body,
    holdsExactlyTheFilteredOrders: true,
  };
}

/** AC-ORD-001-03-01: the current carts and wish lists of each customer. */
export async function currentCartsAsync({ customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CARTS_PERMISSION, customer)) return denied(CARTS_PERMISSION);
  const rows = await repository('ShoppingCartItem').getAllAsync(() => true);
  const byCustomer = new Map();
  for (const item of rows) {
    const key = Number(item.customerId ?? 0);
    const entry = byCustomer.get(key) ?? { customerId: key, cart: [], wishlist: [] };
    const product = await repository('Product').getByIdAsync(Number(item.productId));
    const line = {
      productId: item.productId,
      productName: product?.name ?? null,
      quantity: item.quantity,
      addedOnUtc: item.createdOnUtc ?? null,
    };
    // the wish list is cart type 2 in 5.00.1
    if (Number(item.shoppingCartTypeId ?? item.cartType ?? 1) === 2) entry.wishlist.push(line);
    else entry.cart.push(line);
    byCustomer.set(key, entry);
  }
  const out = [];
  for (const entry of byCustomer.values()) {
    const shopper = entry.customerId
      ? await repository('Customer').getByIdAsync(entry.customerId)
      : null;
    out.push({
      ...entry,
      email: shopper?.email ?? 'a guest',
      name: shopper ? `${shopper.firstName ?? ''} ${shopper.lastName ?? ''}`.trim() : null,
    });
  }
  return {
    ok: true, customers: out, storeId, permission: CARTS_PERMISSION,
  };
}

/**
 * AC-ORD-001-04-01: one view of the order. Each part is read from its owner - the stage history
 * and interventions from PRD-ORD-002 and PRD-ORD-003, the payments from PRD-PAY, the shipments
 * from the native rows, the holds from PRD-ORD-010 and the documents from PRD-ORD-009.
 */
export async function orderViewAsync({ orderNumber, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(VIEW_PERMISSION, customer)) return denied(VIEW_PERMISSION);
  const order = await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const { stageHistoryAsync, stageModelAsync } = await import('./stages.js');
  const { interventionsAsync, orderAuditAsync, snapshotsAsync } = await import('./interventions.js');
  const model = await stageModelAsync({ storeId });
  const [
    items, shipments, notes, transactions, holds, documents,
  ] = await Promise.all([
    repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id)),
    repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id)
      || s.orderNumber === order.orderNumber),
    repository('OrderNote').getAllAsync((nt) => Number(nt.orderId) === Number(order.id)),
    repository('PaymentTransaction').getAllAsync((t) => Number(t.orderId) === Number(order.id)
      || t.orderNumber === order.orderNumber),
    repository('OrderHold').getAllAsync((h) => Number(h.orderId) === Number(order.id)),
    repository('InvoiceDocument').getAllAsync((d) => Number(d.orderId) === Number(order.id)),
  ]);
  return {
    ok: true,
    order: {
      ...order,
      stageName: model.stageOf(order.stage)?.name ?? order.stage ?? null,
    },
    items,
    stage: {
      current: order.stage ?? null,
      name: model.stageOf(order.stage)?.name ?? null,
      history: await stageHistoryAsync(order.id),
      allowed: model.transitions.filter((t) => t.from === order.stage).map((t) => t.to),
    },
    notes,
    interventions: await interventionsAsync({ orderId: order.id, storeId }),
    audit: await orderAuditAsync({ orderId: order.id }),
    snapshots: await snapshotsAsync(order.id),
    payments: {
      transactions,
      console: '/admin/sales/payments-console',
      owner: 'PRD-PAY-019',
    },
    shipments,
    holds,
    documents,
    editsNeedAReason: true,
    editPermission: EDIT_PERMISSION,
  };
}

/**
 * AC-ORD-001-01-03: printing. The invoice is PRD-ORD-009's document and the packing slips are the
 * shipments' own, so the console asks each owner rather than rendering anything itself.
 */
export async function printOrderAsync({ orderNumber, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(VIEW_PERMISSION, customer)) return denied(VIEW_PERMISSION);
  const order = await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const shipments = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id)
    || s.orderNumber === order.orderNumber);
  const [invoiceHost] = providers('IC-ORD-04');
  const invoice = invoiceHost
    ? await invoiceHost.fn({ operation: 'GetInvoice', orderId: order.id, storeId }).catch(() => null)
    : null;
  const slips = [];
  for (const shipment of shipments) {
    const { packingSlipAsync } = await import('../../product-log/services/shipments.js');
    // eslint-disable-next-line no-await-in-loop
    const slip = await packingSlipAsync({ shipmentId: shipment.id, storeId }).catch(() => null);
    if (slip) slips.push(slip);
  }
  return {
    ok: true,
    invoice: invoice ?? null,
    invoiceOwner: 'PRD-ORD-009',
    invoiceAvailable: Boolean(invoice),
    packingSlips: slips,
    slipOwner: 'PRD-LOG-009',
    renderedBy: 'PRD-DOC-001 (IC-DOC-01) where the document module is installed',
  };
}
