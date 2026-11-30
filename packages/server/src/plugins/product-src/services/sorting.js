// PRD-SRC-005 sorting options.
//
// BR-SRC-030: popularity = units sold in the configured period (order lines of orders that were
// not cancelled); origin = the value of the specification attribute the client names as origin.
// Both are applied by the SRC ordering provider (IC-SRC-02) of the CAT-002 override, so the
// native ProductSortingEnum is untouched (AC-SRC-005-01-05).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';

/** The two sort values SRC owns; every other value stays the host's. */
export const OWNED_SORTS = ['popularity', 'origin'];

export async function unitsSoldAsync({ productId, days = null }) {
  const since = days === null ? null : new Date(Date.now() - Number(days) * 86400000).toISOString();
  const orders = (await repository('Order').getAllAsync((o) => String(o.orderStatus ?? '') !== 'Cancelled'))
    .filter((o) => since === null || String(o.createdOnUtc ?? '') >= since);
  let units = 0;
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id)
      && Number(i.productId) === Number(productId));
    for (const item of items) units += Number(item.quantity ?? 0);
  }
  return units;
}

export async function orderRowsAsync({ rows, sort, storeId = 1 }) {
  if (sort === 'popularity') {
    const days = await getSettingAsync('srcsettings.popularityperioddays', storeId);
    const counted = [];
    for (const product of rows) {
      // eslint-disable-next-line no-await-in-loop
      const units = await unitsSoldAsync({ productId: product.id, days: days ?? null });
      counted.push({ product, units });
    }
    // products with no sales follow in position order
    return counted
      .sort((a, b) => (b.units - a.units)
        || (Number(a.product.displayOrder ?? 0) - Number(b.product.displayOrder ?? 0))
        || Number(a.product.id) - Number(b.product.id))
      .map((row) => row.product);
  }
  if (sort === 'origin') {
    const attributeName = await getSettingAsync('srcsettings.originattributename', storeId);
    const valued = [];
    for (const product of rows) {
      // eslint-disable-next-line no-await-in-loop
      const value = await originOfAsync({ product, attributeName });
      valued.push({ product, value });
    }
    // products without an origin come last
    return valued
      .sort((a, b) => {
        if (a.value === null && b.value === null) return Number(a.product.id) - Number(b.product.id);
        if (a.value === null) return 1;
        if (b.value === null) return -1;
        return String(a.value).localeCompare(String(b.value));
      })
      .map((row) => row.product);
  }
  return rows;
}

/** The origin of one product: the value of the specification attribute the client names. */
export async function originOfAsync({ product, attributeName = null }) {
  if (!attributeName) return null;
  const direct = (product.specifications ?? {})[attributeName];
  if (direct !== undefined && direct !== null && String(direct).trim() !== '') return String(direct);
  const attribute = await repository('SpecificationAttribute')
    .getOneAsync((a) => String(a.name ?? '').toLowerCase() === String(attributeName).toLowerCase());
  if (!attribute) return null;
  const mappings = await repository('ProductSpecificationAttribute')
    .getAllAsync((m) => Number(m.productId) === Number(product.id));
  for (const mapping of mappings) {
    // eslint-disable-next-line no-await-in-loop
    const option = await repository('SpecificationAttributeOption')
      .getByIdAsync(Number(mapping.specificationAttributeOptionId));
    if (option && Number(option.specificationAttributeId) === Number(attribute.id)) {
      return option.name ?? null;
    }
    if (mapping.customValue && Number(mapping.specificationAttributeId) === Number(attribute.id)) {
      return String(mapping.customValue);
    }
  }
  return null;
}

/** What the sort list says about the two SRC values, so a screen can explain them. */
export async function sortBasisAsync({ storeId = 1 } = {}) {
  const days = await getSettingAsync('srcsettings.popularityperioddays', storeId);
  const attributeName = await getSettingAsync('srcsettings.originattributename', storeId);
  return {
    popularity: {
      days: days ?? null,
      stated: days !== undefined && days !== null,
      note: days === undefined || days === null
        ? 'the period for popularity is a client value with no default (srcsettings.popularityperioddays); every order counts until one is set'
        : null,
    },
    origin: {
      attributeName: attributeName ?? null,
      stated: Boolean(attributeName),
      note: attributeName
        ? null
        : 'which specification attribute holds the origin is a client value with no default (srcsettings.originattributename); the origin sort has nothing to read until one is set',
    },
  };
}
