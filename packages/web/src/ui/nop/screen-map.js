/*
 * Which §11.1 row of the specification each route replicates.
 *
 * Section 11.1 of every module chapter lists the screens of its area. A route of this prototype
 * stands for one or more of those rows, and the shell uses the pairing to tell the reader what the
 * registries know about the screen - above all the "Prototype default - decision <ID> pending"
 * label that decision P-1 requires wherever a held feature is served.
 *
 * THIS MAP IS DELIBERATELY PARTIAL. An entry is written only where the row and the route have both
 * been read and plainly match. Guessing a pairing from a word in common would put a label on the
 * wrong screen and would make a screen-coverage figure that is not true, so an unverified row has
 * no entry and is reported as unmapped rather than as served. `npm run check` counts both.
 *
 * The key is the route path exactly as the router declares it, `:parameters` included.
 */
export const SCREEN_ROWS = {
  // ---- EGV: e-Government and service catalogue -----------------------------------------------
  '/account/applications': ['SCR-EGV-02'],
  '/admin/sales/egov-applications': ['SCR-EGV-03'],
  '/admin/customers/egov-agency': ['SCR-EGV-04'],
  '/admin/reports/egov-remittance': ['SCR-EGV-05'],

  // ---- FIN: financial products ---------------------------------------------------------------
  '/account/seller/finance': ['SCR-FIN-01'],
  '/account/seller/repayments': ['SCR-FIN-01'],
  '/account/seller/invoice-finance': ['SCR-FIN-01'],
  '/account/finance-consents': ['SCR-FIN-03'],
  '/account/finance-referrals': ['SCR-FIN-03'],
  '/account/insurance': ['SCR-FIN-03'],
  '/admin/configuration/finance-partners': ['SCR-FIN-05'],
  '/admin/promotions/subsidy-schemes': ['SCR-FIN-06'],

  // ---- SVC: services commerce ----------------------------------------------------------------
  '/account/bookings': ['SCR-SVC-02'],
  '/account/service-orders': ['SCR-SVC-02'],
  '/account/vouchers': ['SCR-SVC-02'],
  '/account/downloads': ['SCR-SVC-02'],
  '/account/seller/resources': ['SCR-SVC-03'],
  '/account/seller/service-orders': ['SCR-SVC-03'],
  '/admin/configuration/service-policies': ['SCR-SVC-04'],
  '/admin/sales/service-orders': ['SCR-SVC-04'],
  '/admin/reports/service-reports': ['SCR-SVC-04'],
  '/outlet/vouchers': ['SCR-SVC-05'],
  '/account/seller/vouchers': ['SCR-SVC-05'],

  // ---- RET: returns, refunds and disputes ----------------------------------------------------
  '/account/returns': ['SCR-RET-03'],
  '/account/returns/new/:orderNumber': ['SCR-RET-03'],
  '/account/cases': ['SCR-RET-04'],
  '/account/seller/returns': ['SCR-RET-05'],
  '/admin/sales/returns': ['SCR-RET-08'],
  '/admin/sales/cases': ['SCR-RET-08'],
  '/admin/configuration/return-rules': ['SCR-RET-09'],

  // ---- DOC: documents and records ------------------------------------------------------------
  '/admin/content/document-templates': ['SCR-DOC-01'],
  '/admin/sales/export-papers': ['SCR-DOC-06'],
  '/account/documents': ['SCR-DOC-07'],

  // ---- SEC: security, audit and compliance ---------------------------------------------------
  '/admin/system/audit-trail': ['SCR-SEC-02'],
  '/admin/system/breaches': ['SCR-SEC-05'],
  '/admin/system/data-protection': ['SCR-SEC-06'],
  // ---- CAT: catalogue and listings -----------------------------------------------------------
  '/product/:id': ['SCR-CAT-02'],
  '/admin/catalog/products/:id': ['SCR-CAT-05', 'SCR-INT-08'],
  '/admin/catalog/listings-to-review': ['SCR-CAT-07'],
  '/admin/catalog/review-queues': ['SCR-CAT-08'],
  '/admin/reports/catalogue-analytics': ['SCR-CAT-17'],
  '/admin/catalog/price-lists': ['SCR-CAT-19'],

  // ---- SEL: sellers and marketplace onboarding -----------------------------------------------
  '/account/seller': ['SCR-SEL-02'],
  '/account/seller/verification': ['SCR-SEL-02'],
  '/account/seller/appeal': ['SCR-SEL-02'],
  '/account/seller/documents': ['SCR-SEL-06'],
  '/account/seller/payout-accounts': ['SCR-SEL-06'],
  '/account/seller/terms': ['SCR-SEL-06'],
  '/account/seller/staff': ['SCR-SEL-06'],
  '/account/seller/locations': ['SCR-SEL-06'],
  '/account/seller/vacation': ['SCR-SEL-06'],
  '/account/seller/statements': ['SCR-SEL-06'],
  '/admin/customers/seller-applications': ['SCR-SEL-07'],
  '/admin/configuration/seller-tiers': ['SCR-SEL-09'],
  '/admin/configuration/seller-requirements': ['SCR-SEL-09'],
  '/admin/configuration/seller-staff': ['SCR-SEL-09'],
  '/admin/customers/payout-account-approvals': ['SCR-SEL-10'],
  '/admin/sales/settlements': ['SCR-SEL-12'],
  '/admin/sales/commission-invoices': ['SCR-SEL-13'],

  // ---- PAY: payments, tax, settlement and reconciliation -------------------------------------
  '/account/wallet': ['SCR-PAY-05'],
  '/admin/sales/my-payments': ['SCR-PAY-07'],
  '/admin/sales/trade-finance': ['SCR-PAY-16'],
  '/admin/sales/tax': ['SCR-PAY-17'],
  '/admin/sales/e-invoicing': ['SCR-PAY-17'],
  '/admin/outlet/payments': ['SCR-PAY-19'],

  // ---- ORD: orders and B2B transactions ------------------------------------------------------
  '/admin/configuration/order-stages': ['SCR-ORD-02'],
  '/admin/configuration/order-numbers': ['SCR-ORD-02'],
  '/admin/configuration/invoices': ['SCR-ORD-02'],
  '/account/seller/orders': ['SCR-ORD-04'],
  '/account/orders/:orderNumber': ['SCR-ORD-05', 'SCR-RET-01'],
  '/account/quote-requests': ['SCR-ORD-06'],
  '/account/seller/quotes': ['SCR-ORD-06'],
  '/admin/sales/contracts': ['SCR-ORD-07'],
  '/admin/sales/letters-and-guarantees': ['SCR-ORD-07'],
  '/admin/sales/programmes': ['SCR-ORD-07'],
  // ---- ADM: administration, workflow and operations console ----------------------------------
  '/admin/configuration/workflows': ['SCR-ADM-03'],
  '/admin/operations/approvals': ['SCR-ADM-07'],

  // ---- CHK: cart and checkout ----------------------------------------------------------------
  '/account/quick-order': ['SCR-CHK-06'],
  '/account/saved-lists': ['SCR-CHK-06'],
  '/account/approvals': ['SCR-CHK-06'],
  '/admin/customers/credit-accounts': ['SCR-CHK-08'],

  // ---- CHN: channels -------------------------------------------------------------------------
  '/use-on-your-phone': ['SCR-CHN-11'],

  // ---- CRM: customer service, help desk and chat ---------------------------------------------
  '/admin/customers/complaints': ['SCR-CRM-07'],

  // ---- IAM: identity, access and accounts ----------------------------------------------------
  '/account/trade-application': ['SCR-IAM-09'],
  '/admin/customers/business': ['SCR-IAM-16'],

  // ---- INT: integrations and APIs ------------------------------------------------------------
  '/admin/configuration/api-clients': ['SCR-INT-01'],
  '/admin/configuration/connections': ['SCR-INT-04'],
  '/admin/sales/accounts-posting': ['SCR-INT-05'],
  '/admin/configuration/integration-console': ['SCR-INT-10'],

  // ---- INV: inventory and warehouses ---------------------------------------------------------
  '/admin/system/stock-sync': ['SCR-INV-14'],

  // ---- LOG: shipping, logistics and fulfilment -----------------------------------------------
  '/account/seller/delivery-coverage': ['SCR-LOG-03'],
  '/admin/delivery-operations': ['SCR-LOG-07'],
  '/admin/logistics-tasks': ['SCR-LOG-07'],
  '/admin/reports/delivery-performance': ['SCR-LOG-08'],
  '/field/round': ['SCR-CHN-12', 'SCR-LOG-10'],

  // ---- MKT: marketing, promotions, loyalty, content and SEO ----------------------------------
  '/admin/content/approval': ['SCR-MKT-10'],

  // ---- PLT: platform foundation and multi-client configuration -------------------------------
  '/admin/configuration/change-sets': ['SCR-PLT-02'],

  // ---- RPT: reporting and analytics ----------------------------------------------------------
  '/admin/reports/kpi-catalogue': ['SCR-RPT-04'],
  '/admin/reports/ad-spend': ['SCR-RPT-05'],
  '/admin/configuration/reporting-connections': ['SCR-RPT-06'],

  // ---- SRC: search, discovery and merchandising ----------------------------------------------
  '/admin/configuration/search-relevance': ['SCR-SRC-10'],
  '/admin/catalog/category-proposals': ['SCR-SRC-11'],

  // ---- TRK: tracking and notifications -------------------------------------------------------
  '/admin/configuration/tracking': ['SCR-TRK-06'],
  // ---- rows that share a route with another area's screen, or sit on a native page -----------
  '/admin/sales/checkout-exceptions': ['SCR-CHK-09'],
  '/admin/sales/orders/:orderNumber': ['SCR-DOC-02'],
  '/account/company': ['SCR-IAM-08'],
  '/admin/sales/egov-counter': ['SCR-EGV-06', 'SCR-LOG-09'],
  '/admin/configuration/settings': ['SCR-PLT-03'],
  '/admin/system/security-operations': ['SCR-SEC-07'],
  '/admin/customers/vendors': ['SCR-SEL-19'],
  '/category/:categoryId': ['SCR-SRC-02'],
  '/tag/:id': ['SCR-SRC-02'],
  '/services': ['SCR-SRC-02'],
};

/** The §11.1 rows a path replicates. Parameterised paths are matched by their pattern. */
export function screenRowsFor(pathname) {
  const exact = SCREEN_ROWS[pathname];
  if (exact) return exact;
  for (const [pattern, ids] of Object.entries(SCREEN_ROWS)) {
    if (!pattern.includes(':')) continue;
    const rx = new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, '[^/]+')}$`);
    if (rx.test(pathname)) return ids;
  }
  return [];
}
