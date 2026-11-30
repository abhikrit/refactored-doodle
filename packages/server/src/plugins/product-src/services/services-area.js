// PRD-SRC-020 the services browsing area, and PRD-SRC-013 the comparison list.
//
// SRC-020 is held by FG-06 (which postal operations stay in PostGlobal and what the client runs
// itself). The register names option "the scope decision", and the area itself is native
// configuration - a root category with its children, a main-menu entry and a topic landing page -
// so the prototype builds it that way and labels it.
// SRC-013 is native: CompareProductsEnabled, CompareProductsNumber and the two description flags.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizedForStoreAsync } from '../../../core/store-mapping.js';
import { viewProductAsync } from '../../product-cat/services/catalogue.js';

export const SRC_020_LABEL = 'Prototype default - decision FG-06 pending';

const lower = (value) => String(value ?? '').trim().toLowerCase();

/**
 * AC-SRC-020-01-01 and 01-02: the services area. The root category the client names is shown with
 * its children and its landing page, apart from the goods categories, and only to the shoppers
 * the access control list and the store mapping allow.
 */
export async function servicesAreaAsync({ customer = null, storeId = 1 }) {
  const rootName = await getSettingAsync('srcsettings.servicesrootcategoryname', storeId);
  const topicSystemName = await getSettingAsync('srcsettings.serviceslandingtopicsystemname', storeId);
  if (!rootName) {
    return {
      ok: true,
      configured: false,
      label: SRC_020_LABEL,
      note: 'which category is the services area is a client value with no default (srcsettings.servicesrootcategoryname)',
    };
  }
  const root = await repository('Category')
    .getOneAsync((c) => lower(c.name) === lower(rootName) && c.published !== false);
  if (!root) {
    return {
      ok: true, configured: true, shown: false, label: SRC_020_LABEL, reason: 'that category does not exist',
    };
  }
  const roles = customer?.roles ?? ['Guests'];
  const allowedByAcl = !(root.subjectToAcl === true && (root.limitedToCustomerRoles ?? []).length > 0)
    || (root.limitedToCustomerRoles ?? []).some((r) => roles.includes(r));
  const allowedByStore = await authorizedForStoreAsync('Category', root, Number(storeId));
  if (allowedByAcl !== true || allowedByStore !== true) {
    return {
      ok: true,
      configured: true,
      shown: false,
      label: SRC_020_LABEL,
      reason: allowedByAcl !== true
        ? 'the services area is not open to this customer'
        : 'the services area is not carried by this shop',
    };
  }
  const children = (await repository('Category')
    .getAllAsync((c) => Number(c.parentCategoryId) === Number(root.id) && c.published !== false))
    .map((c) => ({ id: c.id, name: c.name, description: c.description ?? null }));
  const goods = (await repository('Category')
    .getAllAsync((c) => !c.parentCategoryId && Number(c.id) !== Number(root.id) && c.published !== false))
    .map((c) => ({ id: c.id, name: c.name }));
  const topic = topicSystemName
    ? await repository('Topic').getOneAsync((t) => t.systemName === topicSystemName && t.published === true)
    : null;
  const menu = await repository('MenuItem')
    .getOneAsync((i) => Number(i.entityId) === Number(root.id));
  return {
    ok: true,
    configured: true,
    shown: true,
    label: SRC_020_LABEL,
    root: { id: root.id, name: root.name, description: root.description ?? null },
    categories: children,
    goodsCategories: goods,
    apartFromGoods: true,
    landingPage: topic
      ? { systemName: topic.systemName, title: topic.title, url: `/t/${topic.systemName}` }
      : null,
    menuEntry: menu ? { id: menu.id, title: menu.title } : null,
  };
}

/** AC-SRC-020-01-03: one service page - its description, and who owns the ordering. */
export async function servicePageAsync({ productId, customer = null, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product || product.published !== true) return { ok: false, message: 'no such service' };
  const view = await viewProductAsync(product, { customer, storeId });
  const service = await repository('ServiceListing')
    .getOneAsync((s) => Number(s.productId) === Number(productId));
  return {
    ok: true,
    label: SRC_020_LABEL,
    service: {
      id: product.id,
      name: product.name,
      shortDescription: product.shortDescription ?? null,
      fullDescription: product.fullDescription ?? null,
      price: view.finalPrice,
      callForPrice: view.callForPrice === true,
      serviceType: service?.serviceType ?? null,
      deliveryMethod: service?.deliveryMethod ?? null,
    },
    ordering: {
      owner: 'PRD-SVC-005',
      note: 'ordering a service follows the service flow of PRD-SVC-005, which SRC does not own',
    },
  };
}

/* ============================================== SRC-013 the comparison ======== */

const compareRepo = () => repository('CompareProductsList');

/**
 * AC-SRC-013-01-01: the comparison list keeps up to CompareProductsNumber products and the oldest
 * one drops out when another is added.
 */
export async function addToComparisonAsync({
  sessionId, productId, customer = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('catalogsettings.compareproductsenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false, enabled: false, setting: 'catalogsettings.compareproductsenabled', items: [],
    };
  }
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product || product.published !== true) return { ok: false, message: 'no such product' };
  const maximum = Number((await getSettingAsync('catalogsettings.compareproductsnumber', storeId)) ?? 4);
  const key = customer?.id ? `customer-${customer.id}` : `session-${sessionId}`;
  const held = (await compareRepo().getAllAsync((r) => r.key === key))
    .sort((a, b) => String(a.addedOnUtc).localeCompare(String(b.addedOnUtc)));
  const already = held.find((r) => Number(r.productId) === Number(productId));
  if (!already) {
    await compareRepo().insertAsync({
      key, productId: Number(productId), addedOnUtc: new Date().toISOString(), storeId: Number(storeId),
    });
  }
  const after = (await compareRepo().getAllAsync((r) => r.key === key))
    .sort((a, b) => String(a.addedOnUtc).localeCompare(String(b.addedOnUtc)));
  const removed = [];
  while (after.length > maximum) {
    const oldest = after.shift();
    // eslint-disable-next-line no-await-in-loop
    await compareRepo().deleteAsync(oldest);
    removed.push(Number(oldest.productId));
  }
  return {
    ok: true,
    enabled: true,
    maximum,
    items: after.map((r) => Number(r.productId)),
    removedOldest: removed,
  };
}

export async function removeFromComparisonAsync({ sessionId, productId, customer = null }) {
  const key = customer?.id ? `customer-${customer.id}` : `session-${sessionId}`;
  const row = await compareRepo().getOneAsync((r) => r.key === key
    && Number(r.productId) === Number(productId));
  if (row) await compareRepo().deleteAsync(row);
  const after = await compareRepo().getAllAsync((r) => r.key === key);
  return { ok: true, items: after.map((r) => Number(r.productId)) };
}

/**
 * AC-SRC-013-01-02: the comparison page - the name, the price and every specification attribute
 * side by side, with the descriptions where the settings say so.
 */
export async function comparisonAsync({ sessionId, customer = null, storeId = 1 }) {
  const enabled = await getSettingAsync('catalogsettings.compareproductsenabled', storeId);
  const withShort = await getSettingAsync('catalogsettings.includeshortdescriptionincompareproducts', storeId);
  const withFull = await getSettingAsync('catalogsettings.includefulldescriptionincompareproducts', storeId);
  const key = customer?.id ? `customer-${customer.id}` : `session-${sessionId}`;
  const held = (await compareRepo().getAllAsync((r) => r.key === key))
    .sort((a, b) => String(a.addedOnUtc).localeCompare(String(b.addedOnUtc)));
  const { productSpecificationsAsync } = await import('../../product-cat/services/attributes.js');
  const columns = [];
  const attributeNames = [];
  for (const row of held) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(row.productId));
    if (!product || product.published !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    const view = await viewProductAsync(product, { customer, storeId });
    // eslint-disable-next-line no-await-in-loop
    const specs = await productSpecificationsAsync({ productId: product.id });
    const values = {};
    for (const spec of specs.specifications ?? []) {
      values[spec.name] = spec.value ?? spec.customValue ?? null;
      if (!attributeNames.includes(spec.name)) attributeNames.push(spec.name);
    }
    for (const [name, value] of Object.entries(product.specifications ?? {})) {
      if (values[name] === undefined) values[name] = value;
      if (!attributeNames.includes(name)) attributeNames.push(name);
    }
    columns.push({
      productId: product.id,
      name: product.name,
      price: view.finalPrice,
      callForPrice: view.callForPrice === true,
      picture: product.picture ?? null,
      shortDescription: withShort === true ? (product.shortDescription ?? '') : null,
      fullDescription: withFull === true ? (product.fullDescription ?? '') : null,
      specifications: values,
    });
  }
  return {
    ok: true,
    enabled: enabled !== false,
    columns,
    attributeNames,
    shortDescriptionShown: withShort === true,
    fullDescriptionShown: withFull === true,
    settings: {
      'catalogsettings.compareproductsenabled': enabled ?? null,
      'catalogsettings.includeshortdescriptionincompareproducts': withShort ?? null,
      'catalogsettings.includefulldescriptionincompareproducts': withFull ?? null,
    },
  };
}
