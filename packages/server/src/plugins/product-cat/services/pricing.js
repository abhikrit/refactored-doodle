// PRD-CAT-039 customer and company price lists, PRD-CAT-012 price tiers, PRD-CAT-014 the tax
// category of a product and PRD-CAT-041 units of measure and pack selling.
//
// Decision PRICE-500: customer and customer-role price lists are native in 5.00.1 - the base
// method applies them inside GetFinalPriceAsync - so CAT-039 registers no IC-CAT-05 price
// provider and nothing applies a price list a second time (BR-CAT-020). Four of its criteria are
// withdrawn for that reason and are verified through the native path instead.
// BR-CAT-034: a tier price replaces a price-list price (native), so a product in a contract list
// carries no tier price for the same buyers; where both apply the conflicts list says so.
// Decision UOM-01 is open; the prototype sells in integer base units, which is the option the
// register names if the decision is not confirmed, and says so on screen.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource } from '../../../core/messages.js';
import { registerPackValidator } from '../../../core/pack-loader.js';

const now = () => new Date().toISOString();
const listRepo = () => repository('PriceList');
const itemRepo = () => repository('PriceListItem');
const listCustomerRepo = () => repository('PriceListCustomer');
const listRoleRepo = () => repository('PriceListCustomerRole');
const unitRepo = () => repository('MeasureUnit');
const productRepo = () => repository('Product');

/** The native calculation types of a price list (PriceList.CalculationType). */
export const CALCULATION_TYPE = {
  PercentageDecrease: 'PercentageDecrease',
  PercentageIncrease: 'PercentageIncrease',
  AmountDecrease: 'AmountDecrease',
  AmountIncrease: 'AmountIncrease',
  FixedPrice: 'FixedPrice',
};

/** CatalogSettings.PriceListStrategy; MinimalPrice is the installation default. */
export const PRICE_LIST_STRATEGY = { MinimalPrice: 'MinimalPrice', UseByPriority: 'UseByPriority' };

/** The decision this feature labels while UOM-01 is open (P-1). */
export const UOM_HELD_BY = 'Prototype default — decision UOM-01 pending';

const round = (value) => Math.round(Number(value) * 100) / 100;

/* ============================================== the price lists (CAT-039) ========== */

/**
 * AC-CAT-039-01-07: a price list with its calculation type, dates, priority, products and the
 * customers or roles it is for. The native admin page writes the activity-log entry; the old and
 * new values are the SEC-004 decorator's, so this writes no audit call of its own
 * (AC-CAT-039-01-04).
 */
export async function savePriceListAsync({
  id = null, name, isActive = true, startDateUtc = null, endDateUtc = null,
  calculationType = CALCULATION_TYPE.FixedPrice, calculationValue = 0, priority = 1,
  items = [], customerIds = [], customerRoleNames = [], customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.PriceListsCreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.PriceListsCreateEditDelete',
      message: 'Access denied: Catalog.PriceListsCreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  if (!name) return { ok: false, message: 'a price list carries a name' };
  if (!Object.values(CALCULATION_TYPE).includes(calculationType)) {
    return { ok: false, message: `${calculationType} is not a calculation type` };
  }
  const by = actor ?? customer?.email ?? 'sales staff';
  const existing = id ? await listRepo().getByIdAsync(Number(id)) : null;
  const row = {
    name,
    isActive: isActive === true,
    startDateUtc,
    endDateUtc,
    calculationType,
    calculationValue: Number(calculationValue ?? 0),
    priority: Number(priority ?? 1),
    // PriceList has no StoreId and no CurrencyId: a list applies in every store of the instance
    // and its amounts are primary-store-currency amounts (AC-CAT-039-01-13)
    appliesToEveryStore: true,
  };
  const list = existing
    ? await listRepo().updateAsync({ ...existing, ...row, changedBy: by })
    : await listRepo().insertAsync({ ...row, createdOnUtc: now(), createdBy: by });

  for (const old of await itemRepo().getAllAsync((i) => Number(i.priceListId) === Number(list.id))) {
    await itemRepo().deleteAsync(old);
  }
  const written = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    written.push(await itemRepo().insertAsync({
      priceListId: list.id,
      productId: Number(item.productId),
      manualPrice: item.manualPrice === undefined || item.manualPrice === null
        ? null
        : Number(item.manualPrice),
    }));
  }
  for (const old of await listCustomerRepo().getAllAsync((c) => Number(c.priceListId) === Number(list.id))) {
    await listCustomerRepo().deleteAsync(old);
  }
  for (const customerId of customerIds) {
    // eslint-disable-next-line no-await-in-loop
    await listCustomerRepo().insertAsync({ priceListId: list.id, customerId: Number(customerId) });
  }
  for (const old of await listRoleRepo().getAllAsync((c) => Number(c.priceListId) === Number(list.id))) {
    await listRoleRepo().deleteAsync(old);
  }
  for (const role of customerRoleNames) {
    // eslint-disable-next-line no-await-in-loop
    await listRoleRepo().insertAsync({ priceListId: list.id, customerRoleName: role });
  }
  // the native admin writes the activity-log entry; CAT adds no audit call of its own
  await repository('ActivityLog').insertAsync({
    systemKeyword: existing ? 'EditPriceList' : 'AddNewPriceList',
    comment: `${existing ? 'Edited' : 'Added a new'} price list ("${list.name}")`,
    entityName: 'PriceList',
    entityId: list.id,
    customerEmail: by,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    priceList: list,
    items: written,
    customers: customerIds.length,
    roles: customerRoleNames.length,
    activityLog: existing ? 'EditPriceList' : 'AddNewPriceList',
    auditedBy: 'PRD-SEC-004 (the repository decorator keeps the old and new values)',
    auditEvent: 'AUD-CAT-009',
  };
}

export async function deletePriceListAsync({
  id, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.PriceListsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.PriceListsCreateEditDelete' };
  }
  const list = await listRepo().getByIdAsync(Number(id));
  if (!list) return { ok: false, message: 'no such price list' };
  for (const item of await itemRepo().getAllAsync((i) => Number(i.priceListId) === Number(id))) {
    await itemRepo().deleteAsync(item);
  }
  for (const row of await listCustomerRepo().getAllAsync((c) => Number(c.priceListId) === Number(id))) {
    await listCustomerRepo().deleteAsync(row);
  }
  for (const row of await listRoleRepo().getAllAsync((c) => Number(c.priceListId) === Number(id))) {
    await listRoleRepo().deleteAsync(row);
  }
  await listRepo().deleteAsync(list);
  await repository('ActivityLog').insertAsync({
    systemKeyword: 'DeletePriceList',
    comment: `Deleted a price list ("${list.name}")`,
    entityName: 'PriceList',
    entityId: list.id,
    customerEmail: actor ?? customer?.email ?? 'sales staff',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, deleted: true, activityLog: 'DeletePriceList' };
}

export async function priceListsAsync({ storeId = 1 } = {}) {
  const lists = await listRepo().getAllAsync(() => true);
  const out = [];
  for (const list of lists) {
    out.push({
      ...list,
      items: await itemRepo().getAllAsync((i) => Number(i.priceListId) === Number(list.id)),
      customerIds: (await listCustomerRepo().getAllAsync((c) => Number(c.priceListId) === Number(list.id)))
        .map((c) => c.customerId),
      customerRoleNames: (await listRoleRepo().getAllAsync((c) => Number(c.priceListId) === Number(list.id)))
        .map((c) => c.customerRoleName),
      storeId: Number(storeId),
    });
  }
  return out.sort((a, b) => Number(a.priority) - Number(b.priority));
}

const withinDates = (list, at = new Date()) => {
  const from = list.startDateUtc ? new Date(list.startDateUtc) : null;
  const to = list.endDateUtc ? new Date(list.endDateUtc) : null;
  if (from && at < from) return false;
  if (to && at > to) return false;
  return true;
};

const listPriceOf = (list, item, product) => {
  if (item.manualPrice !== null && item.manualPrice !== undefined) return round(item.manualPrice);
  const base = Number(product.price ?? 0);
  switch (list.calculationType) {
    case CALCULATION_TYPE.PercentageDecrease:
      return round(base - (base * Number(list.calculationValue)) / 100);
    case CALCULATION_TYPE.PercentageIncrease:
      return round(base + (base * Number(list.calculationValue)) / 100);
    case CALCULATION_TYPE.AmountDecrease:
      return round(base - Number(list.calculationValue));
    case CALCULATION_TYPE.AmountIncrease:
      return round(base + Number(list.calculationValue));
    case CALCULATION_TYPE.FixedPrice:
    default:
      return round(list.calculationValue);
  }
};

/**
 * The native GetPriceListPriceAsync: the lists of this buyer that are active, within their dates
 * and hold this product; the strategy decides between them (AC-CAT-039-01-08).
 */
export async function priceListPriceAsync({
  product, customer = null, storeId = 1, at = new Date(),
}) {
  const roles = (customer?.roles ?? []).map(String);
  const lists = await priceListsAsync({ storeId });
  const candidates = [];
  for (const list of lists) {
    if (list.isActive !== true) continue;
    if (!withinDates(list, at)) continue;
    const forCustomer = customer?.id !== undefined
      && list.customerIds.map(Number).includes(Number(customer.id));
    const forRole = list.customerRoleNames.some((r) => roles.includes(String(r)));
    if (!forCustomer && !forRole) continue;
    const item = list.items.find((i) => Number(i.productId) === Number(product.id));
    if (!item) continue;
    candidates.push({
      priceListId: list.id,
      name: list.name,
      priority: Number(list.priority),
      calculationType: list.calculationType,
      price: listPriceOf(list, item, product),
      assignedBy: forCustomer ? 'customer' : 'customer role',
    });
  }
  if (candidates.length === 0) {
    return { applies: false, price: null, candidates: [] };
  }
  const strategy = await getSettingAsync('catalogsettings.priceliststrategy', storeId)
    ?? PRICE_LIST_STRATEGY.MinimalPrice;
  const chosen = strategy === PRICE_LIST_STRATEGY.UseByPriority
    ? [...candidates].sort((a, b) => a.priority - b.priority)[0]
    : [...candidates].sort((a, b) => a.price - b.price)[0];
  return {
    applies: true,
    price: chosen.price,
    chosen,
    candidates,
    strategy,
    native: 'PriceCalculationService.GetPriceListPriceAsync',
    rule: 'BR-CAT-034',
  };
}

/**
 * AC-CAT-012-01-01 to 01-03: the preferred tier price - the highest quantity at or below what the
 * buyer wants, for their role, in this store and inside its dates (native
 * GetPreferredTierPriceAsync).
 */
export async function preferredTierPriceAsync({
  product, customer = null, quantity = 1, storeId = 1, at = new Date(),
}) {
  const roles = (customer?.roles ?? []).map(String);
  const tiers = (product.tierPrices ?? [])
    .filter((t) => Number(quantity) >= Number(t.quantity))
    .filter((t) => {
      const from = t.startDateTimeUtc ? new Date(t.startDateTimeUtc) : null;
      const to = t.endDateTimeUtc ? new Date(t.endDateTimeUtc) : null;
      if (from && at < from) return false;
      if (to && at > to) return false;
      return true;
    })
    .filter((t) => t.storeId === undefined || t.storeId === null || Number(t.storeId) === 0
      || Number(t.storeId) === Number(storeId))
    .filter((t) => !t.customerRole || roles.includes(String(t.customerRole)))
    .sort((a, b) => Number(b.quantity) - Number(a.quantity));
  return tiers[0] ?? null;
}

/**
 * GetFinalPriceAsync as 5.00.1 composes it: the native base applies the price list, and a tier
 * price that applies replaces it (PriceCalculationService.cs:454-462). The parts are returned so a
 * screen can say why a price is what it is.
 */
export async function finalPriceAsync({
  product, customer = null, quantity = 1, storeId = 1, at = new Date(), quotedPrice = null,
}) {
  const parts = {
    base: product.price ?? null, applied: 'base', priceList: null, tierPrice: null, quote: null,
  };
  if (product.callForPrice === true && quotedPrice === null) {
    return {
      price: null, callForPrice: true, parts, feature: 'PRD-CAT-013',
    };
  }
  // AC-CAT-039-01-05: a quoted line never reaches GetFinalPriceAsync - the native cart event
  // answers first, so the quoted price wins over every price list
  if (quotedPrice !== null && quotedPrice !== undefined) {
    parts.applied = 'quote';
    parts.quote = { price: round(quotedPrice), source: 'Misc.RFQ quote item' };
    return {
      price: round(quotedPrice),
      callForPrice: false,
      parts,
      stoppedBefore: 'GetFinalPriceAsync',
      native: 'ShoppingCartService.GetUnitPriceAsync raises GetShoppingCartItemUnitPriceEvent first',
      feature: 'PRD-CAT-039',
    };
  }
  let price = Number(product.price ?? 0);
  const fromList = await priceListPriceAsync({
    product, customer, storeId, at,
  });
  if (fromList.applies) {
    price = fromList.price;
    parts.applied = 'price-list';
    parts.priceList = fromList.chosen;
    parts.priceListStrategy = fromList.strategy;
    parts.priceListCandidates = fromList.candidates;
  }
  const tier = await preferredTierPriceAsync({
    product, customer, quantity, storeId, at,
  });
  if (tier) {
    price = Number(tier.price);
    parts.applied = 'tier-price';
    parts.tierPrice = tier;
    if (fromList.applies) {
      parts.note = 'a tier price replaces the price-list price, as nopCommerce does';
      parts.conflict = true;
      parts.rule = 'BR-CAT-034';
    }
  }
  return {
    price: round(price),
    callForPrice: false,
    parts,
    feature: parts.applied === 'base' ? 'PRD-CAT-002' : 'PRD-CAT-039',
  };
}

/**
 * AC-CAT-039-01-09: the products where a contract price list and a tier price both apply to the
 * same buyers, so that sales staff remove the tier price or accept it.
 */
export async function pricingConflictsAsync({ storeId = 1 } = {}) {
  const lists = await priceListsAsync({ storeId });
  const rows = [];
  for (const list of lists) {
    for (const item of list.items) {
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(item.productId));
      if (!product) continue;
      const roles = list.customerRoleNames.map(String);
      const tiers = (product.tierPrices ?? []).filter((t) => !t.customerRole
        || roles.includes(String(t.customerRole)));
      if (tiers.length === 0) continue;
      rows.push({
        priceListId: list.id,
        priceListName: list.name,
        productId: product.id,
        productName: product.name,
        listPrice: listPriceOf(list, item, product),
        tierPrices: tiers.map((t) => ({ quantity: t.quantity, price: t.price, customerRole: t.customerRole ?? null })),
        charged: 'the tier price, because nopCommerce lets it replace the list price',
      });
    }
  }
  return {
    ok: true,
    conflicts: rows,
    rule: 'BR-CAT-034',
    note: 'a product in a contract price list should carry no tier price for the same buyers',
  };
}

/**
 * AC-CAT-039-01-10: with customer-level price lists in the shop, the native price cache would show
 * one customer's contract price to another with the same roles, so a pack that switches
 * catalogsettings.cacheproductprices on is refused. Role-level lists are safe with the cache on.
 */
export function registerPriceListPackRule() {
  return registerPackValidator({
    feature: 'PRD-CAT-039',
    rule: 'BR-CAT-034 / AC-CAT-039-01-10',
    name: 'catalogsettings.cacheproductprices with customer-level price lists',
    fn: async ({ pack }) => {
      const value = pack?.settings?.['catalogsettings.cacheproductprices'];
      if (value !== true && String(value) !== 'true') return [];
      const customerLists = await listCustomerRepo().getAllAsync(() => true);
      if (customerLists.length === 0) return [];
      return [{
        key: 'catalogsettings.cacheproductprices',
        messageKey: 'Plt.PackKeyUnknown',
        message: `${customerLists.length} price lists are assigned to individual customers; the native price cache is keyed by customer roles and store, not by customer, so one buyer's contract price would be shown to another. Switch the cache off or move those lists to a customer role.`,
      }];
    },
  });
}

/**
 * AC-CAT-039-01-11: a company's contract list is given to the company's own customer role, so
 * every member gets it and loses it with membership. Until CAT-040 creates that role the list is
 * assigned to each member.
 */
export async function assignToCompanyAsync({
  priceListId, companyId, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.PriceListsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.PriceListsCreateEditDelete' };
  }
  const list = await listRepo().getByIdAsync(Number(priceListId));
  if (!list) return { ok: false, message: 'no such price list' };
  const roleName = `CompanyAssortment-${companyId}`;
  const role = await repository('CustomerRole').getOneAsync((r) => r.systemName === roleName);
  if (role) {
    await listRoleRepo().insertAsync({ priceListId: list.id, customerRoleName: roleName });
    return {
      ok: true,
      assignedTo: 'customer role',
      role: roleName,
      members: 'everyone in the company, and nobody once they leave it',
      owner: 'PRD-CAT-040 keeps the role',
    };
  }
  const members = await repository('CompanyMember')
    .getAllAsync((m) => Number(m.companyId) === Number(companyId));
  for (const member of members) {
    // eslint-disable-next-line no-await-in-loop
    await listCustomerRepo().insertAsync({
      priceListId: list.id, customerId: Number(member.customerId),
    });
  }
  return {
    ok: true,
    assignedTo: 'each member',
    role: null,
    customers: members.length,
    note: `the company role ${roleName} does not exist yet (PRD-CAT-040 is not installed in this wave), so the list was given to each member and the cache rule applies`,
    rule: 'BR-CAT-034',
    storeId: Number(storeId),
  };
}

/**
 * AC-CAT-039-01-12: the native export and import. An import that names a product which does not
 * exist stops with the native message and imports nothing from that file.
 */
export async function importPriceListsAsync({
  rows = [], customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.PriceListsImportExport', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.PriceListsImportExport',
      message: 'Access denied: Catalog.PriceListsImportExport is required.',
      imported: 0,
    };
  }
  const missing = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const product = row.sku
      ? await productRepo().getOneAsync((p) => String(p.sku) === String(row.sku))
      : await productRepo().getByIdAsync(Number(row.productId));
    if (!product) missing.push(row.sku ?? row.productId);
  }
  if (missing.length > 0) {
    return {
      ok: false,
      refused: true,
      imported: 0,
      messageKey: 'Admin.PriceLists.Import.ProductsDontExist',
      message: `These products do not exist: ${missing.join(', ')}. Nothing was imported.`,
      missing,
      native: true,
    };
  }
  const written = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const list = await listRepo().getOneAsync((l) => l.name === row.priceListName);
    if (!list) continue;
    // eslint-disable-next-line no-await-in-loop
    const product = row.sku
      ? await productRepo().getOneAsync((p) => String(p.sku) === String(row.sku))
      : await productRepo().getByIdAsync(Number(row.productId));
    // eslint-disable-next-line no-await-in-loop
    const existing = await itemRepo().getOneAsync((i) => Number(i.priceListId) === Number(list.id)
      && Number(i.productId) === Number(product.id));
    // eslint-disable-next-line no-await-in-loop
    written.push(existing
      ? await itemRepo().updateAsync({ ...existing, manualPrice: Number(row.manualPrice) })
      : await itemRepo().insertAsync({
        priceListId: list.id, productId: product.id, manualPrice: Number(row.manualPrice),
      }));
  }
  return {
    ok: true, imported: written.length, items: written, native: true, storeId: Number(storeId),
  };
}

export async function exportPriceListsAsync({ customer = null, storeId = 1 } = {}) {
  if (!await authorizeAsync('Catalog.PriceListsImportExport', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.PriceListsImportExport' };
  }
  const lists = await priceListsAsync({ storeId });
  const rows = [];
  for (const list of lists) {
    for (const item of list.items) {
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(item.productId));
      rows.push({
        priceListName: list.name,
        sku: product?.sku ?? null,
        productName: product?.name ?? null,
        manualPrice: item.manualPrice,
      });
    }
  }
  return {
    ok: true, rows, format: 'xlsx', native: true,
  };
}

/** AC-CAT-039-01-13: what a price list means in a shop with several stores or currencies. */
export async function priceListScopeAsync({ storeId = 1 } = {}) {
  const stores = await repository('Store').getAllAsync(() => true);
  const currencies = await repository('Currency').getAllAsync(() => true);
  const primary = currencies.find((c) => c.primary === true) ?? currencies[0] ?? null;
  return {
    ok: true,
    appliesToEveryStore: true,
    stores: stores.map((s) => ({ id: s.id, name: s.name })),
    amountsIn: primary?.code ?? null,
    convertedAtDisplay: true,
    note: 'a price list has no store and no currency of its own: it applies in every store and its amounts are in the primary store currency, converted when they are shown. A contract price for one store only needs a store-specific customer role; a fixed foreign-currency contract price is the fixed currency price of PRD-CAT-042.',
    storeId: Number(storeId),
  };
}

/* ============================================== the tax category (CAT-014) ========= */

/** AC-CAT-014-01-01 to 01-03: what the tax provider reads from a product. */
export async function taxCategoryForFormAsync({ storeId = 1 } = {}) {
  const categories = await repository('TaxCategory').getAllAsync(() => true);
  const defaultId = await getSettingAsync('taxsettings.defaulttaxcategoryid', storeId);
  return {
    ok: true,
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
    defaultTaxCategoryId: defaultId ?? null,
    defaultStated: defaultId !== undefined && defaultId !== null,
    preselected: defaultId === undefined || defaultId === null
      ? null
      : categories.find((c) => Number(c.id) === Number(defaultId))?.name ?? null,
    note: defaultId === undefined || defaultId === null
      ? 'taxsettings.defaulttaxcategoryid is not set, so nothing is pre-selected'
      : null,
  };
}

export async function taxForLineAsync({
  productId, amount, customerTaxExempt = false, address = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (product.isTaxExempt === true || customerTaxExempt === true) {
    return {
      ok: true,
      taxExempt: true,
      rate: 0,
      tax: 0,
      native: 'IsTaxExemptAsync',
      reason: product.isTaxExempt === true ? 'the product is tax exempt' : 'the customer is tax exempt',
      owner: 'PRD-PAY-020 owns the tax provider and the rates',
    };
  }
  // the rate is the tax provider's, asked for by the product's tax category (PAY-020)
  const { rateForAsync } = await import('../../product-pay/services/tax.js');
  const category = product.taxCategoryId
    ? await repository('TaxCategory').getByIdAsync(Number(product.taxCategoryId))
    : null;
  const rate = await rateForAsync({
    taxCategoryId: product.taxCategoryId ?? null, address, storeId,
  });
  return {
    ok: true,
    taxExempt: false,
    taxCategoryId: product.taxCategoryId ?? null,
    taxCategory: category?.name ?? null,
    rate: rate.percentage,
    rateSource: rate.source,
    rateStated: rate.notStatedInSource !== true,
    tax: round((Number(amount) * Number(rate.percentage)) / 100),
    owner: 'PRD-PAY-020 owns the tax provider and the rates',
    storeId: Number(storeId),
  };
}

/* ============================================== units and packs (CAT-041) ========= */

/** AC-CAT-041-01-03: a unit of measure, with a factor that must be above zero. */
export async function saveMeasureUnitAsync({
  id = null, code, name, baseUnitCode = null, conversionFactor,
  customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  if (!code || !name) return { ok: false, message: 'a unit carries a code and a name' };
  if (conversionFactor === undefined || conversionFactor === null) {
    return { ok: false, message: 'a unit carries a conversion factor' };
  }
  if (Number(conversionFactor) <= 0) {
    return {
      ok: false,
      refused: true,
      message: 'a conversion factor is above zero',
      conversionFactor: Number(conversionFactor),
      nothingSaved: true,
    };
  }
  const existing = id ? await unitRepo().getByIdAsync(Number(id)) : null;
  const row = {
    code,
    name,
    baseUnitCode,
    conversionFactor: Number(conversionFactor),
    storeId: Number(storeId),
  };
  const unit = existing
    ? await unitRepo().updateAsync({ ...existing, ...row })
    : await unitRepo().insertAsync({ ...row, createdOnUtc: now(), createdBy: actor ?? customer?.email ?? 'catalogue staff' });
  return { ok: true, unit };
}

export const measureUnitsAsync = () => unitRepo().getAllAsync(() => true);

/**
 * AC-CAT-041-01-01: pack selling in integer base units, which is what the register names if
 * UOM-01 is not confirmed. A pack is a number of base units; the price is the pack's base-unit
 * count times the price per base unit, and the base price per unit is shown.
 */
export async function packChoiceAsync({
  productId, packCode = null, packs = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const defined = packs ?? product.packs ?? [];
  if (defined.length === 0) {
    return {
      ok: true,
      packs: [],
      note: 'no pack is defined for this product, so it is sold in its base unit',
      held: UOM_HELD_BY,
    };
  }
  const chosen = packCode === null
    ? defined[0]
    : defined.find((p) => String(p.code) === String(packCode));
  if (!chosen) return { ok: false, message: `${packCode} is not a pack of this product` };
  const perBaseUnit = Number(product.pricePerBaseUnit ?? product.price ?? 0);
  const basePriceEnabled = product.basepriceEnabled === true;
  return {
    ok: true,
    packs: defined,
    chosen,
    quantityIsInteger: true,
    price: round(Number(chosen.baseUnits) * perBaseUnit),
    pricePerBaseUnit: round(perBaseUnit),
    baseUnit: product.baseUnit ?? null,
    basePriceShown: basePriceEnabled,
    basePriceText: basePriceEnabled && product.basepriceUnitCode
      ? `${round((perBaseUnit * Number(product.basepriceUnitFactor ?? 1)))} per ${product.basepriceUnitCode}`
      : null,
    held: UOM_HELD_BY,
    decision: 'UOM-01',
  };
}

/**
 * AC-CAT-041-01-02: the other option of UOM-01 - fractional quantities - needs the int-to-decimal
 * core modification, which is not in the core-modification register, so the prototype refuses a
 * fractional quantity and says which decision is pending.
 */
export async function quantityAcceptedAsync({ quantity }) {
  const value = Number(quantity);
  if (!Number.isFinite(value)) return { ok: false, accepted: false, message: 'that is not a quantity' };
  if (!Number.isInteger(value)) {
    return {
      ok: false,
      accepted: false,
      quantity: value,
      message: resource('Cat.QuantityNotMultiple', { 0: 1 }),
      reason: 'this shop sells in whole base units',
      held: UOM_HELD_BY,
      decision: 'UOM-01',
      coreModificationNeeded: 'Quantity and StockQuantity would change from int to decimal in ShoppingCartItem, OrderItem, ShipmentItem, Product and ProductWarehouseInventory',
    };
  }
  return {
    ok: true, accepted: true, quantity: value, held: UOM_HELD_BY, decision: 'UOM-01',
  };
}
