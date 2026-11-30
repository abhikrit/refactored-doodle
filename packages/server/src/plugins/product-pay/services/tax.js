// PAY-020 tax calculation and PAY-021 tax on fees, commission and the tax report.
//
// PAY-020 is native configuration: tax categories, the bundled fixed / by-country-state-zip
// provider, prices including or excluding tax, and the native flags that say whether shipping and
// the payment fee are taxable. This file is that provider and the settings around it, so the
// checkout host asks one service instead of applying a rate of its own.
//
// PAY-021 adds what nopCommerce has no concept of: tax on the client's own commission, rules with
// effective dates (BR-PAY-070) and a report finance can file from.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';

const categoryRepo = () => repository('TaxCategory');
const rateRepo = () => repository('TaxRate');
const ruleRepo = () => repository('TaxRule');

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/** The native tax settings this provider reads (section 10.2). */
export async function taxSettingsAsync(storeId = 1) {
  return {
    pricesIncludeTax: await getSettingAsync('taxsettings.pricesincludetax', storeId, false),
    taxDisplayType: await getSettingAsync('taxsettings.taxdisplaytype', storeId, 'ExcludingTax'),
    displayTaxSuffix: await getSettingAsync('taxsettings.displaytaxsuffix', storeId, false),
    taxBasedOn: await getSettingAsync('taxsettings.taxbasedon', storeId, 'ShippingAddress'),
    shippingIsTaxable: await getSettingAsync('taxsettings.shippingistaxable', storeId, false),
    shippingTaxClassId: await getSettingAsync('taxsettings.shippingtaxclassid', storeId, null),
    paymentMethodAdditionalFeeIsTaxable: await getSettingAsync('taxsettings.paymentmethodadditionalfeeistaxable', storeId, false),
    paymentMethodAdditionalFeeTaxClassId: await getSettingAsync('taxsettings.paymentmethodadditionalfeetaxclassid', storeId, null),
    // no hidden default: the PAY chapter states no rate, so an unset key means no tax, not a
    // rate of the prototype's choosing
    defaultRate: await getSettingAsync('taxsettings.defaultrate', storeId, null),
    defaultTaxCategoryId: await getSettingAsync('taxsettings.defaulttaxcategoryid', storeId, null),
  };
}

/* ====================================================== categories and their rates ===== */

export async function saveCategoryAsync({
  id = null, name, displayOrder = 0, actor = 'finance', storeId = 1,
}) {
  const existing = id ? await categoryRepo().getByIdAsync(Number(id)) : null;
  const saved = existing
    ? await categoryRepo().updateAsync({ ...existing, name, displayOrder })
    : await categoryRepo().insertAsync({ name, displayOrder, createdOnUtc: new Date().toISOString() });
  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-020',
    entity: 'TaxCategory',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { name: existing.name } : null,
    after: { name: saved.name },
    note: existing ? 'a tax category was renamed' : 'a tax category was added',
  });
  return { ok: true, category: saved };
}

export const categoriesAsync = () => categoryRepo().getAllAsync();

/**
 * A rate of the bundled fixed / by-country-state-zip provider: a percentage for a tax category,
 * narrowed as far as the client states it (country, then region, then postcode).
 */
export async function saveRateAsync({
  id = null, taxCategoryId, countryCode = null, stateProvince = null, postcode = null,
  percentage, actor = 'finance', storeId = 1,
}) {
  if (percentage === undefined || percentage === null) {
    return { ok: false, message: 'a tax rate needs a percentage' };
  }
  const existing = id ? await rateRepo().getByIdAsync(Number(id)) : null;
  const row = {
    taxCategoryId: taxCategoryId === null ? null : Number(taxCategoryId),
    countryCode,
    stateProvince,
    postcode,
    percentage: Number(percentage),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await rateRepo().updateAsync({ ...existing, ...row })
    : await rateRepo().insertAsync({ ...row, createdOnUtc: new Date().toISOString() });
  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-020',
    entity: 'TaxRate',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { percentage: existing.percentage } : null,
    after: { percentage: saved.percentage, countryCode, stateProvince },
    note: existing ? 'a tax rate was changed' : 'a tax rate was added',
  });
  return { ok: true, rate: saved };
}

export const ratesAsync = ({ storeId = null } = {}) => rateRepo()
  .getAllAsync((r) => (storeId === null ? true : Number(r.storeId ?? 1) === Number(storeId)));

/** The address the tax is based on, as TaxSettings.TaxBasedOn says (native). */
const addressForTax = ({ settings, shippingAddress, billingAddress }) => (
  settings.taxBasedOn === 'BillingAddress' ? (billingAddress ?? shippingAddress) : (shippingAddress ?? billingAddress)
);

/**
 * The rate in force for a tax category at an address: the most specific row the client stated
 * wins, and with no rate row at all the native default rate applies.
 */
export async function rateForAsync({
  taxCategoryId = null, address = null, storeId = 1,
}) {
  const settings = await taxSettingsAsync(storeId);
  const rows = await ratesAsync({ storeId });
  if (!rows.length) {
    const stated = settings.defaultRate !== null && settings.defaultRate !== undefined;
    return {
      percentage: stated ? Number(settings.defaultRate) * 100 : 0,
      rate: stated ? Number(settings.defaultRate) : 0,
      source: stated
        ? 'the native default rate (no rate row is configured)'
        : 'no rate row and no default rate is set for this store, so no tax is added',
      taxCategoryId: null,
      key: 'taxsettings.defaultrate',
      notStatedInSource: !stated,
    };
  }
  const category = taxCategoryId ?? settings.defaultTaxCategoryId ?? null;
  const country = address?.countryCode ?? null;
  const region = address?.stateProvince ?? address?.district ?? null;
  const postcode = address?.postalCode ?? null;

  const score = (row) => {
    // a rate row written for a tax category is only for that category: an uncategorised line
    // does not borrow it (native GetTaxRate looks the rate up by tax category id)
    if (row.taxCategoryId !== null && (category === null || Number(row.taxCategoryId) !== Number(category))) return -1;
    if (row.countryCode && row.countryCode !== country) return -1;
    if (row.stateProvince && row.stateProvince !== region) return -1;
    if (row.postcode && row.postcode !== postcode) return -1;
    return (row.taxCategoryId ? 4 : 0) + (row.countryCode ? 2 : 0) + (row.stateProvince ? 1 : 0) + (row.postcode ? 1 : 0);
  };
  const eligible = rows.map((row) => ({ row, score: score(row) })).filter((x) => x.score >= 0);
  if (!eligible.length) {
    return {
      percentage: 0,
      rate: 0,
      source: 'no rate covers this address, so no tax is added',
      taxCategoryId: category,
    };
  }
  const best = eligible.sort((a, b) => b.score - a.score)[0].row;
  return {
    percentage: Number(best.percentage),
    rate: Number(best.percentage) / 100,
    source: `tax rate ${best.id}`,
    rateId: best.id,
    taxCategoryId: best.taxCategoryId ?? category,
    countryCode: best.countryCode,
    stateProvince: best.stateProvince,
  };
}

/**
 * AC-PAY-020-01-01: tax per line, with the delivery fee and the payment fee taxed only where the
 * native flags say they are, and the prices read as including or excluding tax per the store.
 */
export async function calculateOrderTaxAsync({
  lines = [], deliveryFee = 0, paymentFee = 0, checkoutAttributeFee = 0, checkoutAttributes = [],
  shippingAddress = null, billingAddress = null, storeId = 1,
}) {
  const settings = await taxSettingsAsync(storeId);
  const address = addressForTax({ settings, shippingAddress, billingAddress });
  const perLine = [];
  const rates = {};

  for (const line of lines) {
    const product = line.product ?? (line.productId
      ? await repository('Product').getByIdAsync(Number(line.productId))
      : null);
    const taxCategoryId = line.taxCategoryId ?? product?.taxCategoryId ?? null;
    const found = await rateForAsync({ taxCategoryId, address, storeId });
    const net = settings.pricesIncludeTax === true
      ? money(Number(line.subtotal ?? 0) / (1 + found.rate))
      : money(line.subtotal ?? 0);
    const tax = money(net * found.rate);
    perLine.push({
      productId: line.productId ?? null,
      orderItemId: line.orderItemId ?? null,
      taxCategoryId: found.taxCategoryId,
      percentage: found.percentage,
      net,
      tax,
      gross: money(net + tax),
      pricesIncludeTax: settings.pricesIncludeTax === true,
    });
    rates[found.percentage] = money((rates[found.percentage] ?? 0) + tax);
  }

  // the delivery fee and the payment fee are taxed in their own tax class, as the native
  // settings name them (TaxSettings.ShippingTaxClassId, PaymentMethodAdditionalFeeTaxClassId)
  const shippingRate = await rateForAsync({
    taxCategoryId: settings.shippingTaxClassId, address, storeId,
  });
  const feeRate = await rateForAsync({
    taxCategoryId: settings.paymentMethodAdditionalFeeTaxClassId, address, storeId,
  });
  const shippingTax = settings.shippingIsTaxable === true
    ? money(Number(deliveryFee) * shippingRate.rate)
    : 0;
  const paymentFeeTax = settings.paymentMethodAdditionalFeeIsTaxable === true
    ? money(Number(paymentFee) * feeRate.rate)
    : 0;
  // CHK-015: a checkout attribute value carries its own tax category, and native nopCommerce taxes
  // the fee in that category. Callers that pass a bare fee and no categories get the rate for an
  // uncategorised charge.
  const attributeRows = checkoutAttributes.length
    ? checkoutAttributes.map((row) => ({
      amount: Number(row.priceAdjustment ?? row.fee ?? 0),
      taxCategoryId: row.taxCategoryId ?? null,
    }))
    : (Number(checkoutAttributeFee) ? [{ amount: Number(checkoutAttributeFee), taxCategoryId: null }] : []);
  let attributeTax = 0;
  const perAttribute = [];
  for (const row of attributeRows) {
    const found = await rateForAsync({ taxCategoryId: row.taxCategoryId, address, storeId });
    const tax = money(row.amount * found.rate);
    attributeTax = money(attributeTax + tax);
    perAttribute.push({
      amount: row.amount, taxCategoryId: found.taxCategoryId, percentage: found.percentage, tax,
    });
    if (tax) rates[found.percentage] = money((rates[found.percentage] ?? 0) + tax);
  }
  if (shippingTax) rates[shippingRate.percentage] = money((rates[shippingRate.percentage] ?? 0) + shippingTax);
  if (paymentFeeTax) rates[feeRate.percentage] = money((rates[feeRate.percentage] ?? 0) + paymentFeeTax);

  const total = money(perLine.reduce((sum, l) => sum + l.tax, 0) + shippingTax + paymentFeeTax + attributeTax);
  return {
    total,
    perLine,
    taxRates: rates,
    shippingTax,
    paymentFeeTax,
    checkoutAttributeTax: attributeTax,
    perCheckoutAttribute: perAttribute,
    settings,
    basedOn: settings.taxBasedOn,
    displayType: settings.taxDisplayType,
    provider: 'the bundled fixed / by-country-state-zip provider',
  };
}

/* ============================== PAY-021: the rules, the commission tax, the report ===== */

export const TAX_RULE_SCOPE = {
  commission: 'commission', fee: 'fee', shipping: 'shipping', line: 'line',
};

/**
 * A versioned tax rule for the client's own charges (BR-PAY-070): a future effective date does
 * not apply until that date, and every change is audited (AC-PAY-021-03-01).
 */
export async function saveTaxRuleAsync({
  id = null, scope = TAX_RULE_SCOPE.commission, percentage, countryCode = null,
  effectiveFromUtc = null, actor = 'finance', storeId = 1,
}) {
  if (!Object.values(TAX_RULE_SCOPE).includes(scope)) {
    return { ok: false, message: `${scope} is not a tax rule scope` };
  }
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const siblings = await ruleRepo().getAllAsync((r) => r.scope === scope
    && (r.countryCode ?? null) === (countryCode ?? null)
    && Number(r.storeId ?? 1) === Number(storeId));
  const version = existing
    ? existing.version
    : siblings.reduce((max, r) => Math.max(max, Number(r.version ?? 0)), 0) + 1;
  const row = {
    scope,
    percentage: Number(percentage),
    countryCode,
    effectiveFromUtc: effectiveFromUtc ?? new Date().toISOString(),
    version,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: new Date().toISOString() });
  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-021',
    entity: 'TaxRule',
    entityId: saved.id,
    actor,
    storeId,
    before: existing
      ? { percentage: existing.percentage, effectiveFromUtc: existing.effectiveFromUtc, version: existing.version }
      : null,
    after: { percentage: saved.percentage, effectiveFromUtc: saved.effectiveFromUtc, version: saved.version },
    note: existing ? 'a tax rule was changed' : 'a tax rule version was added',
  });
  return { ok: true, rule: saved, version };
}

export async function taxRuleInForceAsync({
  scope = TAX_RULE_SCOPE.commission, countryCode = null, at = null, storeId = 1,
}) {
  const when = at ? Date.parse(at) : Date.now();
  const rows = (await ruleRepo().getAllAsync((r) => r.scope === scope
    && Number(r.storeId ?? 1) === Number(storeId)
    && (r.countryCode ?? null) === (countryCode ?? null)))
    .filter((r) => Date.parse(r.effectiveFromUtc ?? 0) <= when);
  if (!rows.length) return null;
  return rows.sort((a, b) => String(b.effectiveFromUtc).localeCompare(String(a.effectiveFromUtc))
    || Number(b.version) - Number(a.version))[0];
}

export const taxRulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId ?? 1) === Number(storeId));

/**
 * AC-PAY-021-01-01: tax on the platform commission, calculated when a split is calculated and
 * stored with the split. PAY-010 owns the split itself; this is the tax on its commission line.
 */
export async function applyCommissionTaxAsync({
  splitId, at = null, countryCode = null, actor = 'system', storeId = 1,
}) {
  const split = await repository('PaymentSplit').getByIdAsync(Number(splitId));
  if (!split) return { ok: false, message: 'no such payment split' };
  const rule = await taxRuleInForceAsync({
    scope: TAX_RULE_SCOPE.commission, countryCode, at, storeId,
  });
  if (!rule) {
    return {
      ok: true,
      split,
      commissionTax: 0,
      noRule: true,
      note: 'no commission tax rule is in force, so no tax is added',
    };
  }
  const commission = Number(split.platformCommission ?? 0);
  const commissionTax = money(commission * (Number(rule.percentage) / 100));
  const saved = await repository('PaymentSplit').updateAsync({
    ...split,
    commissionTax,
    commissionTaxRuleId: rule.id,
    commissionTaxRuleVersion: rule.version,
    commissionTaxPercentage: Number(rule.percentage),
  });
  return {
    ok: true,
    split: saved,
    commissionTax,
    percentage: Number(rule.percentage),
    ruleVersion: rule.version,
    storedWithTheSplit: true,
    rule: 'AC-PAY-021-01-01 / BR-PAY-070',
  };
}

/**
 * AC-PAY-021-02-01: the report for a period - totals by tax category, by rate and by transaction
 * type - and the file finance files from.
 */
export async function taxReportAsync({
  from = null, to = null, format = null, storeId = 1,
}) {
  const since = from ? Date.parse(from) : 0;
  const until = to ? Date.parse(to) + 86400000 : Date.now() + 86400000;
  const inPeriod = (value) => {
    const at = Date.parse(value ?? 0);
    return at >= since && at <= until;
  };

  const orders = (await repository('Order').getAllAsync((o) => Number(o.storeId ?? 1) === Number(storeId)))
    .filter((o) => inPeriod(o.placedOnUtc));
  const categories = await categoriesAsync();
  const byCategory = {};
  const byRate = {};
  const byType = {
    sale: { net: 0, tax: 0, count: 0 },
    refund: { net: 0, tax: 0, count: 0 },
    commission: { net: 0, tax: 0, count: 0 },
    fee: { net: 0, tax: 0, count: 0 },
  };

  for (const order of orders) {
    const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
    const computed = await calculateOrderTaxAsync({
      lines: items.map((i) => ({ orderItemId: i.id, productId: i.productId, subtotal: i.subtotal })),
      deliveryFee: order.deliveryFee ?? 0,
      paymentFee: order.paymentFee ?? 0,
      checkoutAttributeFee: order.checkoutAttributeFee ?? 0,
      shippingAddress: order.shippingAddress,
      billingAddress: order.billingAddress,
      storeId,
    });
    for (const line of computed.perLine) {
      const name = categories.find((c) => Number(c.id) === Number(line.taxCategoryId))?.name ?? 'no category';
      byCategory[name] = {
        net: money((byCategory[name]?.net ?? 0) + line.net),
        tax: money((byCategory[name]?.tax ?? 0) + line.tax),
        lines: (byCategory[name]?.lines ?? 0) + 1,
      };
      byRate[line.percentage] = {
        net: money((byRate[line.percentage]?.net ?? 0) + line.net),
        tax: money((byRate[line.percentage]?.tax ?? 0) + line.tax),
      };
      byType.sale = {
        net: money(byType.sale.net + line.net), tax: money(byType.sale.tax + line.tax), count: byType.sale.count + 1,
      };
    }
    if (computed.paymentFeeTax) {
      byType.fee = {
        net: money(byType.fee.net + Number(order.paymentFee ?? 0)),
        tax: money(byType.fee.tax + computed.paymentFeeTax),
        count: byType.fee.count + 1,
      };
    }
    if (Number(order.refundedAmount ?? 0) > 0) {
      const refundTax = money(Number(order.refundedAmount) - (Number(order.refundedAmount) / (1 + (computed.perLine[0]?.percentage ?? 0) / 100)));
      byType.refund = {
        net: money(byType.refund.net + Number(order.refundedAmount)),
        tax: money(byType.refund.tax + refundTax),
        count: byType.refund.count + 1,
      };
    }
  }

  const splits = (await repository('PaymentSplit').getAllAsync())
    .filter((s) => Number(s.commissionTax ?? 0) > 0);
  for (const split of splits) {
    byType.commission = {
      net: money(byType.commission.net + Number(split.platformCommission ?? 0)),
      tax: money(byType.commission.tax + Number(split.commissionTax ?? 0)),
      count: byType.commission.count + 1,
    };
  }

  const chosen = format ?? await getSettingAsync('pay.taxreport.fileformat', storeId, null) ?? 'csv';
  const rows = [
    ...Object.entries(byCategory).map(([name, v]) => ['category', name, v.net, v.tax]),
    ...Object.entries(byRate).map(([rate, v]) => ['rate', `${rate}%`, v.net, v.tax]),
    ...Object.entries(byType).map(([type, v]) => ['type', type, v.net, v.tax]),
  ];
  const file = chosen === 'json'
    ? JSON.stringify(rows.map(([group, name, net, tax]) => ({
      group, name, net, tax,
    })), null, 1)
    : ['group,name,net,tax', ...rows.map((r) => r.join(','))].join('\n');

  return {
    ok: true,
    from,
    to,
    orders: orders.length,
    byCategory,
    byRate,
    byType,
    // the tax of the period: the sales, the fees the client charged and the tax on its own
    // commission. A refund is a reduction and is reported on its own line, not netted off here.
    totalTax: money(byType.sale.tax + byType.fee.tax + byType.commission.tax),
    format: chosen,
    formatNotStatedInSource: (await getSettingAsync('pay.taxreport.fileformat', storeId, null)) === null,
    file,
    exportable: true,
  };
}
