// PRD-SVC-001 Service pricing models (held by PO-REC-v8, so the PRD's Proposed option is built and
// labelled). BR-SVC-001: Fixed, Per time unit (hour, day, week), Per unit (with a unit label),
// From-price (native, attribute-driven) and Price on request.
//
// BR-SVC-002: a Price-on-request service keeps the native CallForPrice and DisableBuyButton OFF,
// because both fail the cart warnings PlaceOrderAsync re-runs; SVC hides the price and refuses a
// direct add to cart, and only a line created from an accepted quote enters the cart.
//
// SVC owns no override: the add-to-cart refusal is a provider to the one CHK-003 cart check
// (IC-CHK-01), and the quote is created by ORD-012 through IC-ORD-08.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { registerCartCheckProvider } from '../../product-chk/services/validation.js';

const now = () => new Date().toISOString();
const pricingRepo = () => repository('ServicePricing');
const productRepo = () => repository('Product');

export const HELD_LABEL = 'Prototype default - decision PO-REC-v8 pending';

/** BR-SVC-001. The names are the PRD's; "FromPrice" is native and attribute-driven. */
export const PRICING_MODEL = {
  Fixed: 'Fixed',
  PerTimeUnit: 'PerTimeUnit',
  PerUnit: 'PerUnit',
  FromPrice: 'FromPrice',
  PriceOnRequest: 'PriceOnRequest',
};
/** AC-SVC-001-02-01: the time units the PRD names. RentalPricePeriod has no Hour, so SVC owns these. */
export const TIME_UNIT = { Hour: 'Hour', Day: 'Day', Week: 'Week' };
const UNIT_MINUTES = { Hour: 60, Day: 60 * 24, Week: 60 * 24 * 7 };

const CATALOGUE_MANAGE = 'Catalog.ProductsCreateEditDelete';
const denied = (permission) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingSaved: true,
});

/* ======================================================= IC-PLT-02 feature state ======== */

export async function featureEnabledAsync(featureId, storeId = 1) {
  const [plt] = providers('IC-PLT-02');
  if (plt?.fn) {
    const out = await plt.fn({ operation: 'IsEnabled', featureId, storeId });
    if (typeof out === 'boolean') return out;
    if (out && typeof out.enabled === 'boolean') return out.enabled;
  }
  const store = await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, storeId, null);
  if (store !== null) return store === true;
  const shared = await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, 0, null);
  return shared === true;
}

/** BR-SVC-100: when the feature is off for a store nothing is shown and no task runs for it. */
export const featureOff = (featureId) => ({
  ok: false,
  featureOff: true,
  feature: featureId,
  contract: 'IC-PLT-02',
  rule: 'BR-SVC-100',
  message: `${featureId} is switched off for this store, so nothing is shown.`,
});

/* ======================================================= the ServicePricing row ========= */

export const pricingAsync = ({ productId = null } = {}) => (productId === null
  ? pricingRepo().getAllAsync(() => true)
  : pricingRepo().getOneAsync((p) => Number(p.productId) === Number(productId)));

/**
 * The pricing model of a service. Native Product fields stay native: price, the quantity limits
 * (OrderMinimumQuantity / OrderMaximumQuantity) and the from-price flag are not copied here.
 */
export async function savePricingAsync({
  productId, model, unitLabel = null, timeUnit = null, unitPrice = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CATALOGUE_MANAGE, customer)) return denied(CATALOGUE_MANAGE);
  if (!Object.values(PRICING_MODEL).includes(model)) {
    return { ok: false, message: `${model} is not a pricing model of BR-SVC-001` };
  }
  if (model === PRICING_MODEL.PerTimeUnit && !Object.values(TIME_UNIT).includes(timeUnit)) {
    return { ok: false, message: 'the Per time unit model needs unit Hour, Day or Week (AC-SVC-001-02-01)' };
  }
  if (model === PRICING_MODEL.PerUnit && !unitLabel) {
    return { ok: false, message: 'the Per unit model needs a unit label (AC-SVC-001-03-01)' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (model === PRICING_MODEL.PriceOnRequest
    && (product.callForPrice === true || product.disableBuyButton === true)) {
    // BR-SVC-002: both native flags fail the cart warnings that placement re-runs
    return {
      ok: false,
      refused: true,
      rule: 'BR-SVC-002',
      message: 'a Price on request service keeps CallForPrice and DisableBuyButton off; SVC hides the price instead',
    };
  }
  const existing = await pricingRepo().getOneAsync((p) => Number(p.productId) === Number(productId));
  const row = {
    productId: Number(productId),
    model,
    unitLabel: unitLabel ?? null,
    timeUnit: timeUnit ?? null,
    unitPrice: unitPrice === null ? null : Number(unitPrice),
    priceOnRequest: model === PRICING_MODEL.PriceOnRequest,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await pricingRepo().updateAsync({ ...existing, ...row })
    : await pricingRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SVC-003',
    entity: 'ServicePricing',
    entityId: saved.id,
    what: `pricing model of product ${productId} is ${model}`,
    storeId,
  });
  return {
    ok: true, pricing: saved, held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-001-01-01: with no model other than Fixed the native price applies unchanged.
 * AC-SVC-001-02-01: Per time unit sets the quantity to the whole units the slot covers, rounding
 * up, and the line total is unit price x quantity.
 */
export async function priceLineAsync({
  productId, slotStart = null, slotEnd = null, quantity = 1, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const pricing = await pricingRepo().getOneAsync((p) => Number(p.productId) === Number(productId));
  const model = pricing?.model ?? PRICING_MODEL.Fixed;

  if (model === PRICING_MODEL.PriceOnRequest) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Svc.QuoteRequired',
      message: resource('Svc.QuoteRequired'),
      model,
    };
  }
  if (model === PRICING_MODEL.PerTimeUnit && slotStart && slotEnd) {
    const minutes = (new Date(slotEnd) - new Date(slotStart)) / 60000;
    const per = UNIT_MINUTES[pricing.timeUnit];
    // Proposed in AC-SVC-001-02-01: whole units, rounding up
    const units = Math.max(1, Math.ceil(minutes / per));
    const unitPrice = Number(pricing.unitPrice ?? product.price);
    return {
      ok: true,
      model,
      timeUnit: pricing.timeUnit,
      minutes,
      quantity: units,
      unitPrice,
      lineTotal: Number((unitPrice * units).toFixed(2)),
      rounding: 'whole units, rounded up',
      rule: 'BR-SVC-001',
      held: { decision: 'PO-REC-v8', label: HELD_LABEL },
    };
  }
  const unitPrice = Number(pricing?.unitPrice ?? product.price);
  return {
    ok: true,
    model,
    unitLabel: pricing?.unitLabel ?? null,
    quantity: Number(quantity),
    unitPrice,
    lineTotal: Number((unitPrice * Number(quantity)).toFixed(2)),
    native: model === PRICING_MODEL.Fixed,
    rule: 'BR-SVC-001',
  };
}

/**
 * AC-SVC-001-03-01 and 03-02: what the product page shows for a Per unit service - the localised
 * unit label beside the price and on the quantity box - and the native quantity limits.
 * AC-SVC-001-04-01: the native from-price when attributes change the price and
 * CatalogSettings.DisplayFromPrices is on.
 * AC-SVC-001-05-01: Price on request shows no price and a Request a quote button.
 */
export async function productPageAsync({ productId, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-SVC-001', storeId)) return featureOff('PRD-SVC-001');
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const pricing = await pricingRepo().getOneAsync((p) => Number(p.productId) === Number(productId));
  const model = pricing?.model ?? PRICING_MODEL.Fixed;
  const displayFromPrices = await getSettingAsync('catalogsettings.displayfromprices', storeId, false);
  const attributes = await repository('ProductAttributeMapping')
    .getAllAsync((m) => Number(m.productId) === Number(productId));
  const values = [];
  for (const mapping of attributes) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await repository('ProductAttributeValue')
      .getAllAsync((v) => Number(v.productAttributeMappingId) === Number(mapping.id));
    values.push(...rows);
  }
  const priceAdjusted = values.some((v) => Number(v.priceAdjustment ?? 0) !== 0);
  const required = attributes.some((m) => m.isRequired === true);
  const fromPrice = displayFromPrices === true && priceAdjusted && required
    ? Number(product.price) + Math.min(0, ...values.map((v) => Number(v.priceAdjustment ?? 0)))
    : null;

  return {
    ok: true,
    productId: Number(productId),
    name: product.name,
    model,
    // AC-SVC-001-05-01: no price, and the buy button is replaced
    showPrice: model !== PRICING_MODEL.PriceOnRequest,
    price: model === PRICING_MODEL.PriceOnRequest ? null : Number(product.price),
    unitLabel: pricing?.unitLabel ?? null,
    // the label the view override puts beside the price and on the quantity box
    priceSuffix: model === PRICING_MODEL.PerUnit && pricing?.unitLabel ? `per ${pricing.unitLabel}` : null,
    quantityLabel: model === PRICING_MODEL.PerUnit && pricing?.unitLabel
      ? pricing.unitLabel
      : (model === PRICING_MODEL.PerTimeUnit ? pricing.timeUnit : null),
    orderMinimumQuantity: product.orderMinimumQuantity ?? null,
    orderMaximumQuantity: product.orderMaximumQuantity ?? null,
    fromPrice,
    fromLabel: fromPrice === null ? null : 'From',
    displayFromPrices: displayFromPrices === true,
    buyButton: model === PRICING_MODEL.PriceOnRequest ? 'Request a quote' : 'Add to cart',
    quoteContract: model === PRICING_MODEL.PriceOnRequest ? 'IC-ORD-08' : null,
    // BR-SVC-002: the native flags stay off whatever the model is
    callForPrice: product.callForPrice === true,
    disableBuyButton: product.disableBuyButton === true,
    held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-001-03-02: the quantity limits are the native ones, so the native warning is what the
 * shopper sees and the item is not added.
 */
export async function quantityWarningAsync({ productId, quantity, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const min = Number(product.orderMinimumQuantity ?? 1);
  const max = Number(product.orderMaximumQuantity ?? 10000);
  const q = Number(quantity);
  if (q < min) {
    return {
      refused: true,
      native: true,
      key: 'ShoppingCart.MinimumQuantity',
      message: `The minimum quantity is ${min}.`,
      added: false,
    };
  }
  if (q > max) {
    return {
      refused: true,
      native: true,
      key: 'ShoppingCart.MaximumQuantity',
      message: `The maximum quantity is ${max}.`,
      added: false,
    };
  }
  return { refused: false, added: true, quantity: q };
}

/* ======================================================= the quote path ================= */

/**
 * AC-SVC-001-05-01: Request a quote calls IC-ORD-08 (ORD-012) to create a quote request for the
 * service, without using the cart.
 */
export async function requestQuoteAsync({
  productId, customer = null, quantity = 1, note = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-SVC-001', storeId)) return featureOff('PRD-SVC-001');
  const pricing = await pricingRepo().getOneAsync((p) => Number(p.productId) === Number(productId));
  if (pricing?.model !== PRICING_MODEL.PriceOnRequest) {
    return { ok: false, message: 'this service is not priced on request, so it is bought from the cart' };
  }
  const [ord] = providers('IC-ORD-08');
  if (!ord?.fn) return { ok: false, message: 'ORD-012 is not installed, so no quote can be created' };
  const answer = await ord.fn({
    operation: 'CreateQuoteRequest',
    productId: Number(productId),
    quantity: Number(quantity),
    customer,
    note,
    storeId,
    usedCart: false,
    source: 'PRD-SVC-001',
  });
  return {
    ok: answer?.ok === true,
    quote: answer,
    contract: 'IC-ORD-08',
    usedCart: false,
    held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-001-05-02: the SVC cart check refuses a direct add of a Price-on-request service with
 * Svc.QuoteRequired. It is a provider to the one CHK-003 cart check (IC-CHK-01), never an
 * IShoppingCartService override of SVC's own (OVR-REG).
 */
export function registerQuoteGuard() {
  return registerCartCheckProvider({
    area: 'SVC',
    feature: 'PRD-SVC-001',
    name: 'a service priced on request enters the cart only from an accepted quote',
    fn: async ({
      product = null, productId = null, item = null, fromQuote = false, quoteId = null,
    }) => {
      const id = Number(product?.id ?? productId ?? item?.productId ?? 0);
      if (!id) return null;
      const pricing = await pricingRepo().getOneAsync((p) => Number(p.productId) === id);
      if (pricing?.model !== PRICING_MODEL.PriceOnRequest) return null;
      // AC-SVC-001-05-03: a line created from an accepted quote is allowed through. ORD-012 marks
      // such a line with the quote it came from, so the guard reads that rather than being told.
      if (fromQuote === true || quoteId || item?.priceFromQuoteId) return null;
      // the host reads result.warnings as an array
      return {
        warnings: [{
          key: 'Svc.QuoteRequired',
          messageKey: 'Svc.QuoteRequired',
          message: resource('Svc.QuoteRequired'),
          feature: 'PRD-SVC-001',
          rule: 'BR-SVC-002',
        }],
      };
    },
  });
}

/**
 * AC-SVC-001-05-03: when the cart line comes from an accepted quote the quoted unit price applies.
 * In 5.00.1 that is the Misc.RFQ GetShoppingCartItemUnitPriceEvent handler; here SVC asks ORD-012
 * for the accepted quote's price through the same contract rather than pricing it itself.
 */
export async function quotedUnitPriceAsync({ quoteId = null, productId = null, storeId = 1 }) {
  const [ord] = providers('IC-ORD-08');
  if (!ord?.fn) return { ok: false, message: 'ORD-012 is not installed' };
  const answer = await ord.fn({
    operation: 'QuotedPriceInCart', quoteId, productId: Number(productId), storeId,
  });
  if (answer?.ok !== true) {
    return { ok: false, message: answer?.message ?? 'no accepted quote for that service' };
  }
  return {
    ok: true,
    unitPrice: Number(answer.unitPrice),
    quoteId: answer.quoteId,
    cartItemId: answer.cartItemId,
    handler: answer.handler,
    priceOwner: answer.priceOwner,
    contract: 'IC-ORD-08',
  };
}
