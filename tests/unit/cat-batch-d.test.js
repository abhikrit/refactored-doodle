// Batch D of PRD-CAT, what a buyer pays: PRD-CAT-039 customer and company price lists (13 ACs),
// PRD-CAT-012 price tiers by customer group and quantity (5), PRD-CAT-014 the product tax category
// (3) and PRD-CAT-041 units of measure and pack selling (3). One test per AC, named by AC ID.
//
// Four of the CAT-039 criteria were withdrawn by decisions VER-500 and PRICE-500 because 5.00.1
// applies price lists natively; each of those tests verifies the native path the criterion was
// superseded by, and that CAT adds no second application of its own.
// PRD-CAT-041 is held by decision UOM-01; the prototype sells in integer base units, the option
// the register names if the decision is not confirmed, and says so.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { validatePack, runPackValidatorsAsync } from '../../packages/server/src/core/pack-loader.js';
import { insertProductAsync, updateProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  savePriceListAsync, deletePriceListAsync, priceListsAsync, priceListPriceAsync,
  preferredTierPriceAsync, finalPriceAsync, pricingConflictsAsync, assignToCompanyAsync,
  importPriceListsAsync, exportPriceListsAsync, priceListScopeAsync, taxCategoryForFormAsync,
  taxForLineAsync, saveMeasureUnitAsync, packChoiceAsync, quantityAcceptedAsync,
  CALCULATION_TYPE, PRICE_LIST_STRATEGY, UOM_HELD_BY,
} from '../../packages/server/src/plugins/product-cat/services/pricing.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const salesAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const before_ = {};
  for (const [key, value] of Object.entries(values)) {
    before_[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before_)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

async function productAsync(label, extra = {}) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`, fullDescription: 'Priced.', price: 100, stockQuantity: 50, ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.product;
}

/** A buyer in a role of their own, so a list or a tier never leaks between tests. */
async function buyerAsync(label) {
  n += 1;
  const roleName = `${label}${n}`;
  await repository('CustomerRole').insertAsync({
    name: roleName, systemName: roleName, active: true, isSystemRole: false,
  });
  return createCustomerAsync({
    email: `cat-d-${roleName.toLowerCase()}@example.com`,
    firstName: label,
    lastName: 'Buyer',
    roles: ['Registered', roleName],
    phone: `+2547751${1000 + n}`,
  });
}

/** Switch off every list a previous test left behind, so only this test's list applies. */
async function onlyListsAsync() {
  for (const list of await priceListsAsync({})) {
    if (list.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('PriceList').updateAsync({ ...list, isActive: false });
  }
}

/* ====================================================== PRD-CAT-039 the price lists = */

describe('PRD-CAT-039 the price a company has agreed', () => {
  test('AC-CAT-039-01-07', async () => {
    // "a user holding Catalog.PriceListsCreateEditDelete creates price list L (name, active, start
    //  and end date, calculation type ... with its value, priority), adds product P (optionally
    //  with a manual price) and assigns customer C or customer role R ... the price-list price
    //  replaces the product price on the product page, in the cart and in the order; outside the
    //  dates, or with L inactive, the product price applies"
    await onlyListsAsync();
    const product = await productAsync('Contract tea');
    const buyer = await buyerAsync('Contract');
    const role = buyer.roles.find((r) => r.startsWith('Contract'));

    const bySomeoneElse = await savePriceListAsync({
      name: `Refused list ${n}`, customer: await catalogueAsync(),
    });
    assert.equal(bySomeoneElse.denied, true, 'a price list needs Catalog.PriceListsCreateEditDelete');

    const saved = await savePriceListAsync({
      name: `Contract list ${n}`,
      isActive: true,
      startDateUtc: new Date(Date.now() - 86400000).toISOString(),
      endDateUtc: new Date(Date.now() + 86400000).toISOString(),
      calculationType: CALCULATION_TYPE.PercentageDecrease,
      calculationValue: 25,
      priority: 1,
      items: [{ productId: product.id }],
      customerRoleNames: [role],
      customer: await salesAsync(),
    });
    assert.equal(saved.ok, true, saved.message);

    const priced = await finalPriceAsync({ product, customer: buyer });
    assert.equal(priced.price, 75, 'the calculation type and value decide the price');
    assert.equal(priced.parts.applied, 'price-list');
    assert.equal(priced.parts.priceList.name, `Contract list ${n}`);

    // a manual price on the item wins over the calculation
    await savePriceListAsync({
      id: saved.priceList.id,
      name: saved.priceList.name,
      isActive: true,
      startDateUtc: saved.priceList.startDateUtc,
      endDateUtc: saved.priceList.endDateUtc,
      calculationType: CALCULATION_TYPE.PercentageDecrease,
      calculationValue: 25,
      items: [{ productId: product.id, manualPrice: 60 }],
      customerRoleNames: [role],
      customer: await salesAsync(),
    });
    const manual = await finalPriceAsync({ product, customer: buyer });
    assert.equal(manual.price, 60, 'the manual price of the item is charged');

    // somebody who is not on the list pays the product price
    const anyone = await finalPriceAsync({ product, customer: await catalogueAsync() });
    assert.equal(anyone.price, 100);
    assert.equal(anyone.parts.applied, 'base');

    // outside the dates, and while the list is inactive, the product price applies
    const expired = await finalPriceAsync({
      product, customer: buyer, at: new Date(Date.now() + 5 * 86400000),
    });
    assert.equal(expired.price, 100, 'outside the dates the product price applies');
    await repository('PriceList').updateAsync({
      ...await repository('PriceList').getByIdAsync(Number(saved.priceList.id)), isActive: false,
    });
    const inactive = await finalPriceAsync({ product, customer: buyer });
    assert.equal(inactive.price, 100, 'and so it does while the list is off');
  });

  test('AC-CAT-039-01-01', async () => {
    // Withdrawn (VER-500, PRICE-500): applying a customer or customer-role price list is native in
    // 5.00.1, inside GetFinalPriceAsync. The behaviour it described is verified by
    // AC-CAT-039-01-07; what this test keeps is that nothing applies a list a second time.
    await onlyListsAsync();
    const product = await productAsync('Native list');
    const buyer = await buyerAsync('Native');
    await savePriceListAsync({
      name: `Native list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 80,
      items: [{ productId: product.id }],
      customerIds: [buyer.id],
      customer: await salesAsync(),
    });
    const priced = await finalPriceAsync({ product, customer: buyer });
    assert.equal(priced.price, 80, 'the native path applies the list');
    assert.equal(priced.parts.priceList.assignedBy, 'customer');
    const twice = await priceListPriceAsync({ product, customer: buyer });
    assert.equal(twice.price, 80, 'and asking again gives the same price, not a second reduction');
    assert.equal(providers('IC-CAT-05').filter((p) => p.feature === 'PRD-CAT-039').length, 0,
      'CAT-039 registers no price provider of its own');
  });

  test('AC-CAT-039-01-02', async () => {
    // Withdrawn (VER-500, PRICE-500): natively a tier price that applies replaces the price-list
    // price and there is no precedence setting. The configuration rule BR-CAT-034 and
    // AC-CAT-039-01-09 replace this criterion.
    await onlyListsAsync();
    const buyer = await buyerAsync('Both');
    const role = buyer.roles.find((r) => r.startsWith('Both'));
    const product = await productAsync('Both apply', {
      tierPrices: [{ quantity: 10, price: 70, customerRole: role }],
    });
    await savePriceListAsync({
      name: `Both list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 85,
      items: [{ productId: product.id }],
      customerRoleNames: [role],
      customer: await salesAsync(),
    });
    const one = await finalPriceAsync({ product, customer: buyer, quantity: 1 });
    assert.equal(one.price, 85, 'below the tier quantity the list price stands');
    const ten = await finalPriceAsync({ product, customer: buyer, quantity: 10 });
    assert.equal(ten.price, 70, 'the tier price replaces the list price, as nopCommerce does');
    assert.equal(ten.parts.applied, 'tier-price');
    assert.equal(ten.parts.conflict, true);
    assert.equal(ten.parts.rule, 'BR-CAT-034');
    assert.match(ten.parts.note, /replaces the price-list price/);
  });

  test('AC-CAT-039-01-03', async () => {
    // Withdrawn (VER-500, PRICE-500): the price-list price is computed natively inside the cached
    // block, whose key holds roles but not the customer. The rule that keeps two companies apart
    // is now the configuration rule BR-CAT-034, verified by AC-CAT-039-01-10.
    await onlyListsAsync();
    const product = await productAsync('Two companies');
    const first = await buyerAsync('CompanyOne');
    const second = await buyerAsync('CompanyTwo');
    await savePriceListAsync({
      name: `Company one list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 90,
      items: [{ productId: product.id }],
      customerIds: [first.id],
      customer: await salesAsync(),
    });
    await savePriceListAsync({
      name: `Company two list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 70,
      items: [{ productId: product.id }],
      customerIds: [second.id],
      customer: await salesAsync(),
    });
    const forFirst = await finalPriceAsync({ product, customer: first });
    const forSecond = await finalPriceAsync({ product, customer: second });
    assert.equal(forFirst.price, 90, 'each buyer sees the price of their own list');
    assert.equal(forSecond.price, 70);
    // and the cache that would confuse them is refused by the pack rule of AC-CAT-039-01-10
    const problems = await runPackValidatorsAsync({
      settings: { 'catalogsettings.cacheproductprices': true },
    });
    assert.ok(problems.some((p) => p.key === 'catalogsettings.cacheproductprices'),
      'with customer-level lists in the shop the cache is refused');
  });

  test('AC-CAT-039-01-04', async () => {
    // "a price list is changed, when it is saved, then the change is audited (AUD-CAT-009): the
    //  native admin writes the activity-log entries AddNewPriceList, EditPriceList and
    //  DeletePriceList, and the SEC-004 repository decorator records old and new values of
    //  PriceList, PriceListItem, PriceListCustomer and PriceListCustomerRole rows; CAT writes no
    //  audit call of its own"
    await onlyListsAsync();
    const product = await productAsync('Audited price');
    const buyer = await buyerAsync('Audited');
    const added = await savePriceListAsync({
      name: `Audited list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 50,
      items: [{ productId: product.id }],
      customerIds: [buyer.id],
      customer: await salesAsync(),
    });
    assert.equal(added.activityLog, 'AddNewPriceList');
    assert.match(added.auditedBy, /PRD-SEC-004/);

    const edited = await savePriceListAsync({
      id: added.priceList.id,
      name: `Audited list ${n} (changed)`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 45,
      items: [{ productId: product.id }],
      customerIds: [buyer.id],
      customer: await salesAsync(),
    });
    assert.equal(edited.activityLog, 'EditPriceList');

    const log = await repository('ActivityLog')
      .getAllAsync((a) => a.entityName === 'PriceList' && Number(a.entityId) === Number(added.priceList.id));
    assert.deepEqual(log.map((a) => a.systemKeyword), ['AddNewPriceList', 'EditPriceList']);

    // the old and new values come from the decorator, not from a call in CAT
    const trail = await auditTrailAsync({ entity: 'PriceList', entityId: added.priceList.id });
    assert.ok(trail.length > 0, 'the decorator recorded the change');
    const change = trail.find((e) => e.before?.calculationValue === 50);
    assert.ok(change, 'with the old value');
    assert.equal(change.after.calculationValue, 45, 'and the new one');
    assert.ok(trail.every((e) => e.event !== 'AUD-CAT-009' || e.actor !== 'CAT'),
      'and CAT writes no audit call of its own');

    const removed = await deletePriceListAsync({ id: added.priceList.id, customer: await salesAsync() });
    assert.equal(removed.activityLog, 'DeletePriceList');
  });

  test('AC-CAT-039-01-05', async () => {
    // "a quote item from Misc.RFQ is in the cart, when the cart price is computed, then the quoted
    //  price wins over the price list"
    await onlyListsAsync();
    const product = await productAsync('Quoted');
    const buyer = await buyerAsync('Quoted');
    await savePriceListAsync({
      name: `Quoted list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 80,
      items: [{ productId: product.id }],
      customerIds: [buyer.id],
      customer: await salesAsync(),
    });
    const fromList = await finalPriceAsync({ product, customer: buyer });
    assert.equal(fromList.price, 80);

    const quoted = await finalPriceAsync({ product, customer: buyer, quotedPrice: 65 });
    assert.equal(quoted.price, 65, 'the quoted price is charged');
    assert.equal(quoted.parts.applied, 'quote');
    assert.equal(quoted.parts.priceList, null, 'and the price list is not even looked at');
    assert.equal(quoted.stoppedBefore, 'GetFinalPriceAsync');
  });

  test('AC-CAT-039-01-06', async () => {
    // Withdrawn (VER-500, PRICE-500): the native base method applies price lists, so CAT-039
    // registers no IC-CAT-05 provider and the CAT-042 host never applies a price list a second
    // time (BR-CAT-020).
    const forCat039 = providers('IC-CAT-05').filter((p) => p.feature === 'PRD-CAT-039');
    assert.equal(forCat039.length, 0, 'CAT-039 is not a provider of the price host');
    await onlyListsAsync();
    const product = await productAsync('Once only');
    const buyer = await buyerAsync('Once');
    await savePriceListAsync({
      name: `Once list ${n}`,
      calculationType: CALCULATION_TYPE.AmountDecrease,
      calculationValue: 30,
      items: [{ productId: product.id }],
      customerIds: [buyer.id],
      customer: await salesAsync(),
    });
    const once = await finalPriceAsync({ product, customer: buyer });
    assert.equal(once.price, 70, 'the amount comes off once');
    const again = await finalPriceAsync({ product, customer: buyer });
    assert.equal(again.price, 70, 'and again gives the same answer');
  });

  test('AC-CAT-039-01-08', async () => {
    // "more than one active price list of the buyer contains P ... with
    //  CatalogSettings.PriceListStrategy MinimalPrice (installation default) the lowest of the list
    //  prices applies; with UseByPriority the list with the lowest Priority number applies"
    await onlyListsAsync();
    const product = await productAsync('In two lists');
    const buyer = await buyerAsync('TwoLists');
    const role = buyer.roles.find((r) => r.startsWith('TwoLists'));
    await savePriceListAsync({
      name: `Cheaper list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 60,
      priority: 5,
      items: [{ productId: product.id }],
      customerRoleNames: [role],
      customer: await salesAsync(),
    });
    await savePriceListAsync({
      name: `Higher priority list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 75,
      priority: 1,
      items: [{ productId: product.id }],
      customerRoleNames: [role],
      customer: await salesAsync(),
    });

    const byMinimal = await withSettingsAsync({
      'catalogsettings.priceliststrategy': PRICE_LIST_STRATEGY.MinimalPrice,
    }, () => finalPriceAsync({ product, customer: buyer }));
    assert.equal(byMinimal.price, 60, 'the lowest list price applies');
    assert.equal(byMinimal.parts.priceListStrategy, PRICE_LIST_STRATEGY.MinimalPrice);

    const byPriority = await withSettingsAsync({
      'catalogsettings.priceliststrategy': PRICE_LIST_STRATEGY.UseByPriority,
    }, () => finalPriceAsync({ product, customer: buyer }));
    assert.equal(byPriority.price, 75, 'the list with the lowest priority number applies');
    assert.equal(byPriority.parts.priceList.priority, 1);

    const unset = await priceListPriceAsync({ product, customer: buyer });
    assert.equal(unset.strategy, PRICE_LIST_STRATEGY.MinimalPrice,
      'with nothing set the installation default stands');
  });

  test('AC-CAT-039-01-09', async () => {
    // "product P is in a price list of buyer B and a tier price of P also applies to B ... the tier
    //  price is charged; configuration rule BR-CAT-034: a product in a contract price list carries
    //  no tier price for the same buyers, and the CAT pricing-conflicts list shows every product
    //  where both apply"
    await onlyListsAsync();
    const buyer = await buyerAsync('Conflicted');
    const role = buyer.roles.find((r) => r.startsWith('Conflicted'));
    const product = await productAsync('Conflicted price', {
      tierPrices: [{ quantity: 5, price: 65, customerRole: role }],
    });
    await savePriceListAsync({
      name: `Conflicted list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 80,
      items: [{ productId: product.id }],
      customerRoleNames: [role],
      customer: await salesAsync(),
    });
    const priced = await finalPriceAsync({ product, customer: buyer, quantity: 5 });
    assert.equal(priced.price, 65, 'the tier price is charged');

    const conflicts = await pricingConflictsAsync({});
    const row = conflicts.conflicts.find((c) => Number(c.productId) === Number(product.id));
    assert.ok(row, 'the conflict is listed for sales staff');
    assert.equal(row.listPrice, 80);
    assert.equal(row.tierPrices[0].price, 65);
    assert.match(row.charged, /tier price/);
    assert.equal(conflicts.rule, 'BR-CAT-034');
  });

  test('AC-CAT-039-01-10', async () => {
    // "any price list is assigned to individual customers (PriceListCustomer) ... when the client
    //  configuration is applied or validated (PLT-003), then
    //  catalogsettings.cacheproductprices must be off; a pack that switches it on while
    //  customer-level price lists exist fails validation ... role-level price lists are safe with
    //  the cache on"
    await onlyListsAsync();
    for (const row of await repository('PriceListCustomer').getAllAsync(() => true)) {
      await repository('PriceListCustomer').deleteAsync(row);
    }
    const product = await productAsync('Cached price');
    const buyer = await buyerAsync('Cached');
    const role = buyer.roles.find((r) => r.startsWith('Cached'));

    // with only role-level lists the cache is safe
    await savePriceListAsync({
      name: `Role list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 70,
      items: [{ productId: product.id }],
      customerRoleNames: [role],
      customer: await salesAsync(),
    });
    const withRolesOnly = await runPackValidatorsAsync({
      settings: { 'catalogsettings.cacheproductprices': true },
    });
    assert.equal(withRolesOnly.length, 0, 'a role-level list does not refuse the cache');

    // one customer-level list, and the pack is refused
    await savePriceListAsync({
      name: `Customer list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 65,
      items: [{ productId: product.id }],
      customerIds: [buyer.id],
      customer: await salesAsync(),
    });
    const refused = await runPackValidatorsAsync({
      settings: { 'catalogsettings.cacheproductprices': true },
    });
    assert.equal(refused.length, 1);
    assert.equal(refused[0].severity, 'refused');
    assert.equal(refused[0].feature, 'PRD-CAT-039');
    assert.match(refused[0].message, /keyed by customer roles and store, not by customer/);
    assert.equal(validatePack({ settings: { 'catalogsettings.cacheproductprices': false } }).length, 0,
      'and the key itself is a known setting');
  });

  test('AC-CAT-039-01-11', async () => {
    // "company K exists in IAM-022, when sales staff give K a contract price list, then the list is
    //  assigned to the system customer role of company K (the CompanyAssortment-{CompanyId} role
    //  created by CAT-040) so that every member of K gets it and loses it with membership; until
    //  CAT-040 is delivered the list is assigned to each member customer"
    await onlyListsAsync();
    const product = await productAsync('Company price');
    const company = await repository('Company').insertAsync({
      name: `Tea buyers ${n += 1}`, active: true,
    });
    const member = await buyerAsync('Member');
    await repository('CompanyMember').insertAsync({
      companyId: company.id, customerId: member.id, role: 'Buyer',
    });
    const list = await savePriceListAsync({
      name: `Company list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 55,
      items: [{ productId: product.id }],
      customer: await salesAsync(),
    });
    const assigned = await assignToCompanyAsync({
      priceListId: list.priceList.id, companyId: company.id, customer: await salesAsync(),
    });
    assert.equal(assigned.ok, true, assigned.message);
    assert.equal(assigned.assignedTo, 'each member', 'the company role does not exist in this wave');
    assert.match(assigned.note, /PRD-CAT-040 is not installed/);
    assert.equal(assigned.customers, 1);
    const priced = await finalPriceAsync({ product, customer: member });
    assert.equal(priced.price, 55, 'and the member gets the company price');

    // once CAT-040 has made the company role, the list is given to the role instead
    await repository('CustomerRole').insertAsync({
      name: `CompanyAssortment-${company.id}`,
      systemName: `CompanyAssortment-${company.id}`,
      active: true,
      isSystemRole: true,
    });
    const byRole = await assignToCompanyAsync({
      priceListId: list.priceList.id, companyId: company.id, customer: await salesAsync(),
    });
    assert.equal(byRole.assignedTo, 'customer role');
    assert.equal(byRole.role, `CompanyAssortment-${company.id}`);
    assert.match(byRole.members, /nobody once they leave it/);
  });

  test('AC-CAT-039-01-12', async () => {
    // "a user holds Catalog.PriceListsImportExport, when they export price lists to Excel or import
    //  a price-list workbook, then the native export and import run; an import that names a product
    //  that does not exist stops with the native message
    //  Admin.PriceLists.Import.ProductsDontExist and imports nothing from that file"
    await onlyListsAsync();
    const product = await productAsync('Imported price', { sku: `IMPORT-${n + 1}` });
    const list = await savePriceListAsync({
      name: `Imported list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 90,
      items: [{ productId: product.id }],
      customer: await salesAsync(),
    });
    const denied = await importPriceListsAsync({
      rows: [{ priceListName: list.priceList.name, sku: product.sku, manualPrice: 50 }],
      customer: await catalogueAsync(),
    });
    assert.equal(denied.denied, true, 'importing needs Catalog.PriceListsImportExport');

    const refused = await importPriceListsAsync({
      rows: [
        { priceListName: list.priceList.name, sku: product.sku, manualPrice: 50 },
        { priceListName: list.priceList.name, sku: 'NO-SUCH-SKU', manualPrice: 40 },
      ],
      customer: await salesAsync(),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Admin.PriceLists.Import.ProductsDontExist');
    assert.equal(refused.imported, 0, 'nothing is imported from a file with an unknown product');
    const unchanged = await priceListsAsync({});
    const row = unchanged.find((l) => Number(l.id) === Number(list.priceList.id));
    assert.equal(row.items[0].manualPrice, null, 'the list is as it was');

    const imported = await importPriceListsAsync({
      rows: [{ priceListName: list.priceList.name, sku: product.sku, manualPrice: 50 }],
      customer: await salesAsync(),
    });
    assert.equal(imported.imported, 1);
    const exported = await exportPriceListsAsync({ customer: await salesAsync() });
    assert.equal(exported.ok, true);
    assert.equal(exported.format, 'xlsx');
    assert.ok(exported.rows.some((r) => r.sku === product.sku && r.manualPrice === 50));
  });

  test('AC-CAT-039-01-13', async () => {
    // "a client runs several stores or several currencies, when a price list applies to a buyer,
    //  then it applies in every store of the instance and its price is a primary-store-currency
    //  amount converted at display; a store-only or fixed foreign-currency contract price needs a
    //  store-specific role or the CAT-042 fixed currency price"
    const scope = await priceListScopeAsync({});
    assert.equal(scope.appliesToEveryStore, true);
    assert.ok(scope.amountsIn, 'the amounts are in the primary store currency');
    assert.equal(scope.convertedAtDisplay, true);
    assert.match(scope.note, /no store and no currency of its own/);
    assert.match(scope.note, /PRD-CAT-042/);

    await onlyListsAsync();
    const product = await productAsync('In every store');
    const buyer = await buyerAsync('EveryStore');
    const saved = await savePriceListAsync({
      name: `Every store list ${n}`,
      calculationType: CALCULATION_TYPE.FixedPrice,
      calculationValue: 88,
      items: [{ productId: product.id }],
      customerIds: [buyer.id],
      customer: await salesAsync(),
    });
    assert.equal(saved.priceList.appliesToEveryStore, true);
    const inStoreOne = await finalPriceAsync({ product, customer: buyer, storeId: 1 });
    const inStoreTwo = await finalPriceAsync({ product, customer: buyer, storeId: 2 });
    assert.equal(inStoreOne.price, 88);
    assert.equal(inStoreTwo.price, 88, 'the same price in another store');
  });
});

/* ====================================================== PRD-CAT-012 the tiers ======= */

describe('PRD-CAT-012 the price for buying more', () => {
  test('AC-CAT-012-01-01', async () => {
    // "tier prices exist for a bulk-buyer role at quantity 1 and 100 with start and end dates, when
    //  a customer in that role adds 100 units within the dates, then the 100-unit tier price is
    //  used in the product page price table and the cart"
    await onlyListsAsync();
    const buyer = await buyerAsync('Bulk');
    const role = buyer.roles.find((r) => r.startsWith('Bulk'));
    const product = await productAsync('Sold in bulk', {
      tierPrices: [
        {
          quantity: 1,
          price: 95,
          customerRole: role,
          startDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
          endDateTimeUtc: new Date(Date.now() + 86400000).toISOString(),
        },
        {
          quantity: 100,
          price: 70,
          customerRole: role,
          startDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
          endDateTimeUtc: new Date(Date.now() + 86400000).toISOString(),
        },
      ],
    });
    const one = await finalPriceAsync({ product, customer: buyer, quantity: 1 });
    assert.equal(one.price, 95, 'the one-unit tier');
    const hundred = await finalPriceAsync({ product, customer: buyer, quantity: 100 });
    assert.equal(hundred.price, 70, 'and the hundred-unit tier for a hundred units');
    assert.equal(hundred.parts.tierPrice.quantity, 100);

    const notInRole = await finalPriceAsync({
      product, customer: await catalogueAsync(), quantity: 100,
    });
    assert.equal(notInRole.price, 100, 'a buyer outside the role pays the product price');
    const preferred = await preferredTierPriceAsync({ product, customer: buyer, quantity: 150 });
    assert.equal(preferred.quantity, 100, 'the highest tier at or below the quantity is preferred');
  });

  test('AC-CAT-012-01-02', async () => {
    // "a tier price has an end date in the past, when a customer adds the product, then the tier
    //  price is not used"
    await onlyListsAsync();
    const buyer = await buyerAsync('Expired');
    const role = buyer.roles.find((r) => r.startsWith('Expired'));
    const product = await productAsync('Expired tier', {
      tierPrices: [{
        quantity: 10,
        price: 60,
        customerRole: role,
        startDateTimeUtc: new Date(Date.now() - 10 * 86400000).toISOString(),
        endDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
      }],
    });
    const priced = await finalPriceAsync({ product, customer: buyer, quantity: 10 });
    assert.equal(priced.price, 100, 'the product price applies');
    assert.equal(priced.parts.tierPrice, null);
    const notYet = await productAsync('Future tier', {
      tierPrices: [{
        quantity: 10,
        price: 60,
        customerRole: role,
        startDateTimeUtc: new Date(Date.now() + 86400000).toISOString(),
      }],
    });
    const future = await finalPriceAsync({ product: notYet, customer: buyer, quantity: 10 });
    assert.equal(future.price, 100, 'and a tier that has not started yet is not used either');
  });

  test('AC-CAT-012-01-03', async () => {
    // "a tier price is limited to store S, when a customer buys in store T, then it is not used"
    await onlyListsAsync();
    const buyer = await buyerAsync('StoreBound');
    const role = buyer.roles.find((r) => r.startsWith('StoreBound'));
    const product = await productAsync('Store tier', {
      tierPrices: [{
        quantity: 1, price: 55, customerRole: role, storeId: 1,
      }],
    });
    const inStoreOne = await finalPriceAsync({
      product, customer: buyer, quantity: 1, storeId: 1,
    });
    assert.equal(inStoreOne.price, 55, 'in its own store the tier applies');
    const inStoreTwo = await finalPriceAsync({
      product, customer: buyer, quantity: 1, storeId: 2,
    });
    assert.equal(inStoreTwo.price, 100, 'in another store it does not');
  });

  test('AC-CAT-012-02-01', async () => {
    // "a seller edits own product, when they change the base price or add a dated tier price, then
    //  the new values apply from the stated dates; the change is in the version history (CAT-023)"
    await onlyListsAsync();
    const vendors = await repository('Vendor').getAllAsync(() => true);
    const seller = await createCustomerAsync({
      email: `cat-d-seller-${n += 1}@example.com`,
      firstName: 'Priced',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547752${1000 + n}`,
      vendorId: vendors[0].id,
    });
    const created = await insertProductAsync({
      product: { name: `Seller priced ${n}`, fullDescription: 'Theirs.', price: 100 },
      customer: seller,
    });
    const buyer = await buyerAsync('SellerTier');
    const role = buyer.roles.find((r) => r.startsWith('SellerTier'));
    const changed = await updateProductAsync({
      product: created.product.id,
      changes: {
        price: 120,
        tierPrices: [{
          quantity: 10,
          price: 90,
          customerRole: role,
          startDateTimeUtc: new Date(Date.now() + 2 * 86400000).toISOString(),
        }],
      },
      customer: seller,
    });
    assert.equal(changed.ok, true, changed.message);
    const stored = await repository('Product').getByIdAsync(Number(created.product.id));
    assert.equal(stored.price, 120, 'the new base price is stored');

    const beforeStart = await finalPriceAsync({
      product: stored, customer: buyer, quantity: 10,
    });
    assert.equal(beforeStart.price, 120, 'the tier does not apply before its start date');
    const afterStart = await finalPriceAsync({
      product: stored, customer: buyer, quantity: 10, at: new Date(Date.now() + 3 * 86400000),
    });
    assert.equal(afterStart.price, 90, 'and it does from then on');

    const { versionListAsync } = await import('../../packages/server/src/plugins/product-cat/services/versions.js');
    const versions = await versionListAsync({ productId: created.product.id });
    assert.ok(versions.versions.length >= 2, 'and the change is in the version history');
    const rows = await repository('ProductVersion')
      .getAllAsync((v) => Number(v.productId) === Number(created.product.id));
    const last = rows[rows.length - 1];
    assert.equal(last.snapshot.fields.price, 120);
    assert.equal(last.snapshot.tierPrices.length, 1, 'with the tier price in the snapshot');
  });

  test('AC-CAT-012-02-02', async () => {
    // "a seller tries to change the price of another seller's product, when the request is posted,
    //  then it is refused (native vendor ownership check)"
    const vendors = await repository('Vendor').getAllAsync(() => true);
    const seller = await createCustomerAsync({
      email: `cat-d-other-seller-${n += 1}@example.com`,
      firstName: 'Other',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547753${1000 + n}`,
      vendorId: vendors[vendors.length - 1].id,
    });
    const someoneElses = await insertProductAsync({
      product: { name: `Not theirs ${n}`, fullDescription: 'It belongs to the shop.', price: 100 },
      customer: await catalogueAsync(),
    });
    const refused = await updateProductAsync({
      product: someoneElses.product.id, changes: { price: 1 }, customer: seller,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.denied, true);
    assert.equal(refused.native, true);
    assert.equal(refused.nothingChanged, true);
    const stored = await repository('Product').getByIdAsync(Number(someoneElses.product.id));
    assert.equal(stored.price, 100, 'the price is untouched');
  });
});

/* ====================================================== PRD-CAT-014 the tax ========= */

describe('PRD-CAT-014 which tax a product carries', () => {
  test('AC-CAT-014-01-01', async () => {
    // "tax categories exist and taxsettings.defaulttaxcategoryid is set, when a product is created
    //  without a tax category, then the default tax category is pre-selected on the form"
    const category = await repository('TaxCategory').insertAsync({
      name: `Standard rate ${n += 1}`, displayOrder: 1,
    });
    const unset = await taxCategoryForFormAsync({});
    if (unset.defaultStated !== true) {
      assert.equal(unset.preselected, null);
      assert.match(unset.note, /not set/);
    }
    const withDefault = await withSettingsAsync({
      'taxsettings.defaulttaxcategoryid': category.id,
    }, () => taxCategoryForFormAsync({}));
    assert.equal(withDefault.defaultStated, true);
    assert.equal(withDefault.preselected, category.name, 'the default is pre-selected');
    assert.ok(withDefault.categories.some((c) => Number(c.id) === Number(category.id)));
  });

  test('AC-CAT-014-01-02', async () => {
    // "a product has tax category T, when the tax provider calculates an order line, then the rate
    //  configured for T applies (PAY-020)"
    const category = await repository('TaxCategory').insertAsync({
      name: `Tea rate ${n += 1}`, displayOrder: 2,
    });
    await repository('TaxRate').insertAsync({
      taxCategoryId: category.id, percentage: 16, countryCode: null, stateProvince: null, postcode: null,
    });
    const product = await productAsync('Taxed', { taxCategoryId: category.id });
    const line = await taxForLineAsync({ productId: product.id, amount: 200 });
    assert.equal(line.ok, true, line.message);
    assert.equal(line.taxCategory, category.name);
    assert.equal(line.rate, 16, 'the rate configured for the category applies');
    assert.equal(line.tax, 32);
    assert.match(line.owner, /PRD-PAY-020/);
  });

  test('AC-CAT-014-01-03', async () => {
    // "a product is marked tax exempt, when it is sold, then no tax is charged on it (native
    //  IsTaxExemptAsync)"
    const category = await repository('TaxCategory').insertAsync({
      name: `Exempt rate ${n += 1}`, displayOrder: 3,
    });
    await repository('TaxRate').insertAsync({ taxCategoryId: category.id, percentage: 16 });
    const product = await productAsync('Tax exempt', {
      taxCategoryId: category.id, isTaxExempt: true,
    });
    const line = await taxForLineAsync({ productId: product.id, amount: 500 });
    assert.equal(line.taxExempt, true);
    assert.equal(line.tax, 0, 'no tax is charged');
    assert.equal(line.native, 'IsTaxExemptAsync');
    assert.match(line.reason, /the product is tax exempt/);

    const taxable = await productAsync('Taxable', { taxCategoryId: category.id });
    const forExemptCustomer = await taxForLineAsync({
      productId: taxable.id, amount: 500, customerTaxExempt: true,
    });
    assert.equal(forExemptCustomer.tax, 0, 'and none for a tax-exempt customer either');
    assert.match(forExemptCustomer.reason, /the customer is tax exempt/);
  });
});

/* ====================================================== PRD-CAT-041 the units ======= */

describe('PRD-CAT-041 how much of it is sold', () => {
  test('AC-CAT-041-01-01', async () => {
    // "UOM-01 is decided "integer base units", product P has base unit 100 g and a price per base
    //  unit, and pack sizes 1 kg and chest are defined with their base-unit counts, when a buyer
    //  selects the chest pack, then quantity is held as an integer number of packs, the price is
    //  pack base-unit count times the price per base unit, and the base price per kg is shown"
    //  - held by UOM-01; the prototype sells in integer base units, which is the option the
    //  register names if the decision is not confirmed.
    const product = await productAsync('Tea in packs', {
      price: 2.5,
      pricePerBaseUnit: 2.5,
      baseUnit: '100 g',
      basepriceEnabled: true,
      basepriceUnitCode: 'kg',
      basepriceUnitFactor: 10,
      packs: [
        { code: 'pack-1kg', name: '1 kg', baseUnits: 10 },
        { code: 'pack-chest', name: 'chest', baseUnits: 500 },
      ],
    });
    const kilo = await packChoiceAsync({ productId: product.id, packCode: 'pack-1kg' });
    assert.equal(kilo.ok, true, kilo.message);
    assert.equal(kilo.price, 25, 'ten base units at the price per base unit');
    assert.equal(kilo.quantityIsInteger, true);

    const chest = await packChoiceAsync({ productId: product.id, packCode: 'pack-chest' });
    assert.equal(chest.price, 1250, 'and five hundred for a chest');
    assert.equal(chest.chosen.name, 'chest');
    assert.equal(chest.baseUnit, '100 g');
    assert.equal(chest.basePriceShown, true);
    assert.equal(chest.basePriceText, '25 per kg', 'with the base price per kilogram');
    assert.equal(chest.held, UOM_HELD_BY);
    assert.equal(chest.decision, 'UOM-01');
  });

  test('AC-CAT-041-01-02', async () => {
    // "UOM-01 is decided "fractional quantities", when a buyer enters 2.5 kg, then the quantity is
    //  accepted and stored as a decimal through cart, order, shipment and stock - held by UOM-01;
    //  this needs the core modification registered in L1 section 6.3."
    //  The prototype builds the other option: whole base units, labelled while UOM-01 is open.
    const whole = await quantityAcceptedAsync({ quantity: 3 });
    assert.equal(whole.accepted, true);
    assert.equal(whole.held, UOM_HELD_BY);

    const fractional = await quantityAcceptedAsync({ quantity: 2.5 });
    assert.equal(fractional.accepted, false, 'a decimal quantity is refused in this shop');
    assert.equal(fractional.decision, 'UOM-01');
    assert.equal(fractional.held, UOM_HELD_BY);
    assert.match(fractional.reason, /whole base units/);
    assert.match(fractional.coreModificationNeeded, /int to decimal/);
    // and no core modification is registered for it, which is what makes this the held option
    const { overrideRegister } = await import('../../packages/server/src/core/providers.js');
    assert.equal(overrideRegister().some((o) => String(o.note ?? '').includes('decimal quantities')), false);
  });

  test('AC-CAT-041-01-03', async () => {
    // "a unit of measure is defined, when it is saved, then it has a code, a name, a base unit and
    //  a conversion factor; a factor of zero or below is refused"
    const saved = await saveMeasureUnitAsync({
      code: `KG${n += 1}`,
      name: 'Kilogram',
      baseUnitCode: 'G100',
      conversionFactor: 10,
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.unit.conversionFactor, 10);
    assert.equal(saved.unit.baseUnitCode, 'G100');

    for (const factor of [0, -1]) {
      // eslint-disable-next-line no-await-in-loop
      const refused = await saveMeasureUnitAsync({
        code: `BAD${n}`, name: 'Bad unit', conversionFactor: factor, customer: await adminAsync(),
      });
      assert.equal(refused.ok, false, `a factor of ${factor} is refused`);
      assert.equal(refused.nothingSaved, true);
      assert.match(refused.message, /above zero/);
    }
    const missing = await saveMeasureUnitAsync({
      code: `NOFACTOR${n}`, name: 'No factor', customer: await adminAsync(),
    });
    assert.equal(missing.ok, false, 'and a unit without a factor is refused');
  });
});
