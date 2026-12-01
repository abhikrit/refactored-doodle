// PRD-SRC-025 Unified search (P2): one search box that finds products, the signed-in buyer's own
// orders, their own RFQ requests and quotes, and their own account records.
//
// Nothing here widens what a user may see: the products come from the same searchAsync the
// storefront uses, and every other group is read for this customer only, so a term that matches
// another customer's order number finds nothing (AC-SRC-025-01-03). A guest gets products only
// (AC-SRC-025-01-02).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { searchAsync } from './engine.js';

const lower = (value) => String(value ?? '').trim().toLowerCase();
const hit = (value, term) => lower(value).includes(term);

/**
 * AC-SRC-025-01-01 to 01-03: the groups of a unified search. Each group carries the link to the
 * page that lists it, which is where the shopper goes for the full list.
 */
export async function unifiedSearchAsync({
  q = '', customer = null, storeId = 1, pageSize = 6,
}) {
  const term = lower(q);
  const products = await searchAsync({
    q, customer, storeId, pageSize: Number(pageSize), page: 1, searchPage: true,
  });
  const groups = [{
    key: 'products',
    title: 'Products',
    page: `/search?q=${encodeURIComponent(q)}`,
    total: products.total ?? 0,
    items: (products.items ?? []).map((p) => ({
      id: p.id,
      title: p.name,
      detail: p.stockAvailability ?? null,
      url: `/product/${p.id}`,
    })),
  }];

  if (!customer?.id) {
    return {
      ok: true,
      searched: term !== '',
      signedIn: false,
      groups,
      note: 'a guest is shown products only; the other groups are the shopper’s own records',
      searchedProductsThrough: products.through,
    };
  }

  // the buyer's own orders, by order number (the prototype keeps one number per order, which is
  // what the native CustomOrderNumber shows the customer) or by the checkout reference
  const orders = (await repository('Order').getAllAsync((o) => Number(o.customerId) === Number(customer.id)
    && Number(o.storeId ?? storeId) === Number(storeId)))
    .filter((o) => term === ''
      || hit(o.orderNumber, term)
      || hit(o.customOrderNumber ?? '', term)
      || hit(o.checkoutReference, term)
      || hit(o.vendorName ?? '', term));
  groups.push({
    key: 'orders',
    title: 'My orders',
    page: '/account/orders',
    total: orders.length,
    items: orders.slice(0, Number(pageSize)).map((o) => ({
      id: o.id,
      title: `Order ${o.orderNumber}`,
      detail: [o.vendorName, o.stage].filter(Boolean).join(' - ') || null,
      url: `/account/orders/${o.orderNumber}`,
    })),
  });

  // the bundled Misc.RFQ plugin: the buyer's own requests and quotes
  const rfqActive = await getSettingAsync('misc.rfq.active', storeId, true);
  if (rfqActive === true) {
    const requests = (await repository('RequestQuote').getAllAsync((r) => Number(r.customerId) === Number(customer.id)))
      .filter((r) => term === '' || hit(r.requestNumber ?? r.id, term) || hit(r.productName ?? '', term));
    const quotes = (await repository('Quote').getAllAsync((qt) => Number(qt.customerId) === Number(customer.id)))
      .filter((qt) => term === '' || hit(qt.quoteNumber, term) || hit(qt.productName ?? '', term));
    groups.push({
      key: 'quotes',
      title: 'My requests and quotes',
      page: '/customer/quotes',
      total: requests.length + quotes.length,
      items: [
        ...requests.slice(0, Number(pageSize)).map((r) => ({
          id: r.id,
          title: `Request ${r.requestNumber ?? r.id}`,
          detail: r.status ?? null,
          url: '/customer/quotes',
        })),
        ...quotes.slice(0, Number(pageSize)).map((qt) => ({
          id: qt.id,
          title: `Quote ${qt.quoteNumber}`,
          detail: qt.status ?? null,
          url: `/customer/quotes/${qt.quoteNumber}`,
        })),
      ],
    });
  } else {
    groups.push({
      key: 'quotes',
      title: 'My requests and quotes',
      page: '/customer/quotes',
      total: 0,
      items: [],
      notOffered: 'the bundled Misc.RFQ plugin is not active on this store',
    });
  }

  // the buyer's own account records: their addresses and their return requests
  const addresses = (await repository('Address').getAllAsync((a) => Number(a.customerId) === Number(customer.id)))
    .filter((a) => term === ''
      || hit(a.address1 ?? '', term) || hit(a.city ?? '', term) || hit(a.company ?? '', term)
      || hit(`${a.firstName ?? ''} ${a.lastName ?? ''}`, term));
  const returns = (await repository('ReturnRequest').getAllAsync((r) => Number(r.customerId) === Number(customer.id)))
    .filter((r) => term === '' || hit(r.orderNumber ?? '', term) || hit(r.reasonForReturn ?? '', term));
  groups.push({
    key: 'account',
    title: 'My account records',
    page: '/account',
    total: addresses.length + returns.length,
    items: [
      ...addresses.slice(0, Number(pageSize)).map((a) => ({
        id: a.id,
        title: [a.address1, a.city].filter(Boolean).join(', ') || 'Address',
        detail: 'Address',
        url: '/account/addresses',
      })),
      ...returns.slice(0, Number(pageSize)).map((r) => ({
        id: r.id,
        title: `Return for order ${r.orderNumber}`,
        detail: r.status ?? null,
        url: '/account/return-requests',
      })),
    ],
  });

  return {
    ok: true,
    searched: term !== '',
    signedIn: true,
    groups,
    ownRecordsOnly: true,
    searchedProductsThrough: products.through,
  };
}
