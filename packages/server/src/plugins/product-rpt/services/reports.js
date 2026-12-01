// PRD-RPT-001 Standard reports and dashboard, and the fast and slow movers report.
//
// BR-RPT-001: the native reports are used as delivered and are NOT modified; a new in-platform
// panel is added through an admin widget zone. Everything in this file either reports what the
// native action does (so a test can check the native rule) or is the one new report the PRD asks
// for, whose data comes from INV-013 through IC-INV-06 and which changes no stock (ANL-002-OWN).

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { denied } from './extracts.js';

const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const productRepo = () => repository('Product');
const customerRepo = () => repository('Customer');

export const STOCK_REPORTS_VIEW = 'Analytics.Core.StockReports.View';

/**
 * The native report pages, each with the permissions its action carries. A native action declares
 * two CheckPermission attributes, so a role needs BOTH (AC-RPT-001-04-01).
 */
export const NATIVE_REPORTS = {
  SalesSummary: { permissions: ['Reports.SalesSummary', 'Orders.OrdersView'], groupBy: ['Day', 'Week', 'Month'] },
  Bestsellers: { permissions: ['Reports.Bestsellers', 'Orders.OrdersView'], sortBy: ['Quantity', 'Amount'] },
  NeverSold: { permissions: ['Reports.ProductsNeverPurchased', 'Catalog.ProductsView'] },
  LowStock: { permissions: ['Reports.LowStock', 'Catalog.ProductsView'] },
  CountrySales: { permissions: ['Reports.CountrySales', 'Orders.OrdersView'] },
  RegisteredCustomers: { permissions: ['Reports.RegisteredCustomers', 'Customers.CustomersView'] },
  CustomersByOrderTotal: { permissions: ['Reports.CustomersByOrderTotal', 'Customers.CustomersView'] },
  CustomersByNumberOfOrders: { permissions: ['Reports.CustomersByNumberOfOrders', 'Customers.CustomersView'] },
};

/** The admin widget zones a product plugin may put a dashboard panel in (AC-RPT-001-01-02). */
export const DASHBOARD_WIDGET_ZONES = [
  'admin_dashboard_top', 'admin_dashboard_bottom', 'admin_dashboard_statistics',
];

const dashboardPanels = [];

/**
 * AC-RPT-001-01-02: a plugin registers a widget for a dashboard widget zone and its panel appears
 * without any native view being changed.
 */
export function registerDashboardPanel({
  feature, zone, title, widgetSystemName,
}) {
  if (!DASHBOARD_WIDGET_ZONES.includes(zone)) {
    throw new Error(`${zone} is not an admin dashboard widget zone`);
  }
  dashboardPanels.push({
    feature, zone, title, widgetSystemName, nativeViewChanged: false,
  });
  return {
    registered: true, zone, nativeViewChanged: false, rule: 'BR-RPT-001',
  };
}

export const dashboardPanelsRegistered = () => dashboardPanels.slice();

/**
 * AC-RPT-001-01-01: the native admin dashboard. Each card is shown only where the user holds the
 * native permission its data needs, and the native cards are the ones the native HomeController
 * renders - RPT adds none of its own.
 */
export async function adminDashboardAsync({ customer = null, storeId = 1 }) {
  const cards = [
    { card: 'common statistics', permission: 'Orders.OrdersView' },
    { card: 'order statistics chart', permission: 'Orders.OrdersView' },
    { card: 'customer statistics chart', permission: 'Customers.CustomersView' },
    { card: 'latest orders', permission: 'Orders.OrdersView' },
    { card: 'popular search terms', permission: 'Reports.SalesSummary' },
    { card: 'bestsellers by quantity', permission: 'Reports.Bestsellers' },
    { card: 'bestsellers by amount', permission: 'Reports.Bestsellers' },
    { card: 'incomplete orders', permission: 'Orders.OrdersView' },
    { card: 'order averages', permission: 'Orders.OrdersView' },
  ];
  const shown = [];
  for (const entry of cards) {
    // eslint-disable-next-line no-await-in-loop
    const allowed = await authorizeAsync(entry.permission, customer);
    shown.push({ ...entry, shown: allowed });
  }
  return {
    ok: true,
    native: 'Admin HomeController',
    cards: shown,
    hidden: shown.filter((c) => !c.shown).map((c) => c.card),
    panels: dashboardPanels.filter((p) => p.zone.startsWith('admin_dashboard')),
    widgetZones: DASHBOARD_WIDGET_ZONES,
    nativeViewsChanged: false,
    rule: 'BR-RPT-001',
  };
}

/** Whether a user may open a native report: both of its permissions are needed. */
export async function nativeReportAccessAsync({ report, customer = null }) {
  const definition = NATIVE_REPORTS[report];
  if (!definition) return { ok: false, message: `${report} is not a native report page` };
  const held = [];
  const missing = [];
  for (const permission of definition.permissions) {
    // eslint-disable-next-line no-await-in-loop
    if (await authorizeAsync(permission, customer)) held.push(permission);
    else missing.push(permission);
  }
  return {
    ok: missing.length === 0,
    allowed: missing.length === 0,
    denied: missing.length > 0,
    report,
    required: definition.permissions,
    held,
    missing,
    why: missing.length > 0 ? 'the native action carries a CheckPermission attribute for each of its permissions, so a role needs both' : null,
    native: true,
  };
}

const inPeriod = (value, from, to) => {
  if (!value) return false;
  const at = String(value);
  return (from === null || at >= String(from)) && (to === null || at <= `${String(to)}T23:59:59.999Z`);
};

async function paidOrdersAsync({
  from, to, orderStatus = null, paymentStatus = null, storeId = 1,
}) {
  return orderRepo().getAllAsync((o) => Number(o.storeId ?? 1) === Number(storeId)
    && inPeriod(o.createdOnUtc, from, to)
    && (orderStatus === null || o.orderStatus === orderStatus)
    && (paymentStatus === null || o.paymentStatus === paymentStatus));
}

/** AC-RPT-001-02-01: the native Sales summary, grouped by day, week or month. */
export async function salesSummaryAsync({
  from = null, to = null, groupBy = 'Day', orderStatus = null, paymentStatus = null,
  customer = null, storeId = 1,
}) {
  const access = await nativeReportAccessAsync({ report: 'SalesSummary', customer });
  if (access.allowed !== true) return { ...access, ok: false };
  if (!NATIVE_REPORTS.SalesSummary.groupBy.includes(groupBy)) {
    return { ok: false, message: 'the native group-by options are Day, Week and Month' };
  }
  const orders = await paidOrdersAsync({
    from, to, orderStatus, paymentStatus, storeId,
  });
  const keyOf = (date) => {
    const d = new Date(date);
    if (groupBy === 'Month') return d.toISOString().slice(0, 7);
    if (groupBy === 'Week') {
      const monday = new Date(d);
      monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      return monday.toISOString().slice(0, 10);
    }
    return d.toISOString().slice(0, 10);
  };
  const groups = {};
  for (const order of orders) {
    const key = keyOf(order.createdOnUtc);
    groups[key] = groups[key] ?? { group: key, orders: 0, total: 0 };
    groups[key].orders += 1;
    groups[key].total += Number(order.total ?? order.orderTotal ?? 0);
  }
  const rows = Object.values(groups)
    .map((g) => ({ ...g, total: Number(g.total.toFixed(2)) }))
    .sort((a, b) => String(a.group).localeCompare(String(b.group)));
  return {
    ok: true,
    report: 'Sales summary',
    groupBy,
    rows,
    actualSales: true,
    filters: { orderStatus, paymentStatus },
    native: 'ReportController.SalesSummary',
    exports: ['xlsx', 'xml'],
  };
}

/** AC-RPT-001-02-02: the native Bestsellers, by quantity or by amount. */
export async function bestsellersAsync({
  from = null, to = null, sortBy = 'Quantity', customer = null, storeId = 1,
}) {
  const access = await nativeReportAccessAsync({ report: 'Bestsellers', customer });
  if (access.allowed !== true) return { ...access, ok: false };
  const orders = await paidOrdersAsync({ from, to, storeId });
  const rows = {};
  for (const order of orders) {
    if (order.orderStatus === 'Cancelled') continue;
    // eslint-disable-next-line no-await-in-loop
    const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      rows[item.productId] = rows[item.productId] ?? { productId: item.productId, quantity: 0, amount: 0 };
      rows[item.productId].quantity += Number(item.quantity ?? 1);
      rows[item.productId].amount += Number(item.subtotal ?? (Number(item.unitPrice ?? 0) * Number(item.quantity ?? 1)));
    }
  }
  const list = [];
  for (const row of Object.values(rows)) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(row.productId));
    list.push({ ...row, amount: Number(row.amount.toFixed(2)), product: product?.name ?? null });
  }
  list.sort((a, b) => (sortBy === 'Amount' ? b.amount - a.amount : b.quantity - a.quantity));
  return {
    ok: true,
    report: 'Bestsellers',
    sortBy,
    rows: list,
    fastMovers: list.slice(0, 5).map((r) => r.product),
    native: 'ReportController.Bestsellers',
    nativeSortsDescendingOnly: true,
    exports: ['xlsx', 'xml'],
  };
}

/** AC-RPT-001-02-03: the native Products never purchased, for a period. */
export async function neverPurchasedAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  const access = await nativeReportAccessAsync({ report: 'NeverSold', customer });
  if (access.allowed !== true) return { ...access, ok: false };
  const orders = await paidOrdersAsync({ from, to, storeId });
  const sold = new Set();
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order.id));
    items.forEach((i) => sold.add(Number(i.productId)));
  }
  const products = await productRepo().getAllAsync((p) => p.published === true
    && Number(p.storeId ?? 1) === Number(storeId));
  const rows = products
    .filter((p) => !sold.has(Number(p.id)))
    .map((p) => ({ productId: p.id, product: p.name, sku: p.sku }));
  return {
    ok: true,
    report: 'Products never purchased',
    rows,
    native: 'ReportController.NeverSold',
    exports: ['xlsx', 'xml'],
  };
}

/** AC-RPT-001-02-04: the native Low stock report, against Product.MinStockQuantity. */
export async function lowStockAsync({ customer = null, storeId = 1 }) {
  const access = await nativeReportAccessAsync({ report: 'LowStock', customer });
  if (access.allowed !== true) return { ...access, ok: false };
  const products = await productRepo().getAllAsync((p) => p.manageInventoryMethod === 'ManageStock'
    && Number(p.storeId ?? 1) === Number(storeId));
  const rows = products
    .filter((p) => Number(p.stockQuantity ?? 0) <= Number(p.minStockQuantity ?? 0))
    .map((p) => ({
      productId: p.id,
      product: p.name,
      stockQuantity: Number(p.stockQuantity ?? 0),
      minStockQuantity: Number(p.minStockQuantity ?? 0),
    }));
  return {
    ok: true,
    report: 'Low stock',
    rows,
    native: 'ProductService.GetLowStockProductsAsync; Product.MinStockQuantity',
    exports: ['xlsx', 'xml'],
  };
}

/** AC-RPT-001-03-01: the other native reports, for the period chosen. */
export async function customerAndCountryReportsAsync({
  report, from = null, to = null, customer = null, storeId = 1,
}) {
  const access = await nativeReportAccessAsync({ report, customer });
  if (access.allowed !== true) return { ...access, ok: false };
  const orders = await paidOrdersAsync({ from, to, storeId });
  if (report === 'CountrySales') {
    const rows = {};
    for (const order of orders) {
      // eslint-disable-next-line no-await-in-loop
      const address = order.billingAddressId
        ? await repository('Address').getByIdAsync(Number(order.billingAddressId)) : null;
      const key = address?.country ?? order.billingCountry ?? 'not stated';
      rows[key] = rows[key] ?? { country: key, orders: 0, total: 0 };
      rows[key].orders += 1;
      rows[key].total += Number(order.total ?? order.orderTotal ?? 0);
    }
    return {
      ok: true,
      report: 'Country sales',
      rows: Object.values(rows).map((r) => ({ ...r, total: Number(r.total.toFixed(2)) })),
      native: 'ReportController.CountrySales',
      exports: ['xlsx', 'xml'],
    };
  }
  if (report === 'RegisteredCustomers') {
    const customers = await customerRepo().getAllAsync((c) => inPeriod(c.createdOnUtc, from, to));
    return {
      ok: true,
      report: 'Registered customers',
      rows: [{ period: `${from ?? 'the beginning'} to ${to ?? 'now'}`, registrations: customers.length }],
      native: 'ReportController.RegisteredCustomers',
      exports: ['xlsx', 'xml'],
    };
  }
  const byCustomer = {};
  for (const order of orders) {
    const key = Number(order.customerId);
    byCustomer[key] = byCustomer[key] ?? { customerId: key, orders: 0, total: 0 };
    byCustomer[key].orders += 1;
    byCustomer[key].total += Number(order.total ?? order.orderTotal ?? 0);
  }
  const rows = [];
  for (const row of Object.values(byCustomer)) {
    // eslint-disable-next-line no-await-in-loop
    const who = await customerRepo().getByIdAsync(row.customerId);
    rows.push({ ...row, total: Number(row.total.toFixed(2)), customer: who?.email ?? null });
  }
  rows.sort((a, b) => (report === 'CustomersByNumberOfOrders' ? b.orders - a.orders : b.total - a.total));
  return {
    ok: true,
    report: report === 'CustomersByNumberOfOrders' ? 'Best customers by number of orders' : 'Best customers by order total',
    rows,
    native: 'ReportController',
    exports: ['xlsx', 'xml'],
  };
}

/**
 * AC-RPT-001-03-02: the native "export all" of a report page writes every row for the filters set,
 * through IExportManager, with the SEC-014 masking where SEC-014 is delivered; a user without the
 * permission is refused.
 */
export async function exportReportAsync({
  report, format = 'xlsx', from = null, to = null, customer = null, storeId = 1,
}) {
  const access = await nativeReportAccessAsync({ report, customer });
  if (access.allowed !== true) return { ...access, ok: false };
  if (!['xlsx', 'xml'].includes(format)) {
    return { ok: false, message: 'the native report export offers Excel and XML' };
  }
  const run = {
    SalesSummary: () => salesSummaryAsync({
      from, to, customer, storeId,
    }),
    Bestsellers: () => bestsellersAsync({
      from, to, customer, storeId,
    }),
    NeverSold: () => neverPurchasedAsync({ from, to, customer, storeId }),
    LowStock: () => lowStockAsync({ customer, storeId }),
    CountrySales: () => customerAndCountryReportsAsync({
      report, from, to, customer, storeId,
    }),
    RegisteredCustomers: () => customerAndCountryReportsAsync({
      report, from, to, customer, storeId,
    }),
    CustomersByOrderTotal: () => customerAndCountryReportsAsync({
      report, from, to, customer, storeId,
    }),
    CustomersByNumberOfOrders: () => customerAndCountryReportsAsync({
      report, from, to, customer, storeId,
    }),
  }[report];
  const data = await run();
  // AC-RPT-001-03-02: "the SEC-014 masking where SEC-014 is delivered". SEC-014 owns the
  // classification and the masking, so RPT asks that service rather than masking anything itself;
  // where SEC-014 is not delivered the answer says so instead of implying a masking.
  const { isFeatureBuilt } = await import('../../../core/plugin-host.js');
  const entityOf = {
    RegisteredCustomers: 'Customer',
    CustomersByOrderTotal: 'Customer',
    CustomersByNumberOfOrders: 'Customer',
  }[report] ?? 'Order';
  const masked = isFeatureBuilt('PRD-SEC-014')
    ? await (await import('../../product-sec/services/classification.js'))
      .maskRowsAsync({
        entity: entityOf, rows: data.rows, user: customer, storeId,
      })
    : null;
  return {
    ok: true,
    report: data.report,
    format,
    rows: masked?.rows ?? data.rows,
    everyRowForTheFilters: true,
    rowCount: (masked?.rows ?? data.rows).length,
    through: 'the native IExportManager report exports',
    masking: masked
      ? {
        applied: true,
        by: 'PRD-SEC-014',
        entity: entityOf,
        fields: masked.maskedFields ?? [],
        filter: masked.filter ?? null,
      }
      : { applied: false, why: 'PRD-SEC-014 is not delivered in this wave' },
    file: { name: `${report}.${format}` },
  };
}

/* ======================================================= the new report =============== */

/**
 * AC-RPT-001-02-05 (decision ANL-002-OWN): the fast and slow movers and stock-level report. It
 * reads INV-013 data through IC-INV-06 and changes no stock. Products with no sales in the period
 * are included with zero, and the list can be sorted either way - the native Bestsellers sorts
 * descending only, which is why this report exists.
 * AC-RPT-001-02-06: without Analytics.Core.StockReports.View, access is denied and no data shown.
 */
export async function movementReportAsync({
  from = null, to = null, sort = 'desc', warehouseId = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(STOCK_REPORTS_VIEW, customer)) {
    return { ...denied(STOCK_REPORTS_VIEW), rows: [], noDataShown: true };
  }
  const [inv] = providers('IC-INV-06');
  if (!inv?.fn) {
    return { ok: false, message: 'PRD-INV-013 is not installed, so there is no stock-movement data' };
  }
  const movement = await inv.fn({
    from, to, warehouseId, storeId,
  });
  if (movement?.ok === false) return { ok: false, ...movement };

  const orders = await paidOrdersAsync({ from, to, storeId });
  const soldByProduct = {};
  for (const order of orders) {
    // BR-INV-100: a cancelled order does not count
    if (order.orderStatus === 'Cancelled') continue;
    // eslint-disable-next-line no-await-in-loop
    const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      soldByProduct[item.productId] = (soldByProduct[item.productId] ?? 0) + Number(item.quantity ?? 1);
    }
  }
  const days = from && to
    ? Math.max(1, Math.round((new Date(to) - new Date(from)) / 86400000) + 1)
    : (movement?.period?.days ?? 1);
  const stockByProduct = movement.currentSellable ?? movement.sellableStock ?? [];
  const products = await productRepo().getAllAsync((p) => p.manageInventoryMethod === 'ManageStock'
    && Number(p.storeId ?? 1) === Number(storeId));
  const rows = [];
  for (const product of products) {
    const unitsSold = Number(soldByProduct[product.id] ?? 0);
    const stockRows = (stockByProduct ?? [])
      .filter((s) => Number(s.productId) === Number(product.id)
        && (warehouseId === null || Number(s.warehouseId ?? -1) === Number(warehouseId)));
    const sellable = stockRows.length > 0
      ? stockRows.reduce((sum, s) => sum + Number(s.sellable ?? s.quantity ?? 0), 0)
      : Number(product.stockQuantity ?? 0);
    const perDay = unitsSold / days;
    rows.push({
      productId: product.id,
      product: product.name,
      unitsSold,
      perWarehouse: stockRows.map((s) => ({ warehouseId: s.warehouseId ?? null, sellable: Number(s.sellable ?? s.quantity ?? 0) })),
      sellableStock: sellable,
      // the INV-013 formula; blank where nothing was sold
      daysOfCover: unitsSold === 0 ? null : Number((sellable / perDay).toFixed(1)),
    });
  }
  rows.sort((a, b) => (sort === 'asc' ? a.unitsSold - b.unitsSold : b.unitsSold - a.unitsSold));
  return {
    ok: true,
    report: sort === 'asc' ? 'Slow movers and stock level' : 'Fast movers and stock level',
    sort,
    rows,
    includesProductsWithNoSales: rows.some((r) => r.unitsSold === 0),
    dataFrom: 'PRD-INV-013 through IC-INV-06',
    changesStock: false,
    decision: 'ANL-002-OWN',
    periodDays: days,
    exports: ['xlsx', 'csv'],
  };
}
