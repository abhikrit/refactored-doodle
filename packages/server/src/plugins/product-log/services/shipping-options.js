// PRD-LOG-001 Shipping methods and rates: what the shopper sees at the delivery step - the
// service levels allowed for their address, each with its price, its breakdown and its expected
// delivery range - and the free-delivery threshold.
//
// BR-LOG-002: an option is shown only if its rate method is active
// (ShippingSettings.ActiveShippingRateComputationMethodSystemNames), the method is allowed for
// the destination country (ShippingMethodCountryMapping) and serviceability allows it
// (BR-LOG-020, PRD-LOG-004).
// BR-LOG-010: with the LOG-002 fee engine as the active rate method the charge comes from the fee
// rules, not from a fixed amount.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { serviceLevelsForAsync } from './coverage.js';
import { outletsForAsync } from './outlets.js';
import { quoteFeeAsync, storeQuoteOnOrderAsync } from './fees.js';
import { edtAsync, storePromiseAsync } from './edt.js';

export const FEE_ENGINE_SYSTEM_NAME = 'Shipping.LogFeeEngine';

/** The rate methods the shop has switched on (the native setting names them). */
export async function activeRateMethodsAsync(storeId = 1) {
  const active = await getSettingAsync('shippingsettings.activeshippingratecomputationmethodsystemnames', storeId);
  const names = Array.isArray(active) ? active : (active ? [String(active)] : []);
  return {
    systemNames: names,
    feeEngineActive: names.length === 0 || names.includes(FEE_ENGINE_SYSTEM_NAME),
    setting: 'shippingsettings.activeshippingratecomputationmethodsystemnames',
    note: names.length === 0
      ? 'no rate method is named, so the LOG fee engine answers (it is the product’s own method)'
      : null,
  };
}

/**
 * AC-LOG-001-01-01 to 01-04, 02-01, 02-02 and 03-01: the delivery step for one (sub-)order.
 * Every option carries its fee with the component breakdown and its expected delivery range, in
 * the display order the shop set.
 */
export async function shippingOptionsAsync({
  address = {}, weightKg = 0, subtotal = 0, vendorIds = [], productIds = [],
  originWarehouseId = null, pickupPointId = null, at = null, placedAt = null, storeId = 1,
}) {
  const when = at ? new Date(at) : new Date();
  const rate = await activeRateMethodsAsync(storeId);
  const levels = await serviceLevelsForAsync({
    address, vendorIds, productIds, storeId,
  });
  const freeOverEnabled = await getSettingAsync('shippingsettings.freeshippingoverxenabled', storeId);
  const freeOverValue = await getSettingAsync('shippingsettings.freeshippingoverxvalue', storeId);
  const freeOver = freeOverEnabled === true
    && freeOverValue !== undefined && freeOverValue !== null && freeOverValue !== ''
    && Number(subtotal) >= Number(freeOverValue);

  const options = [];
  for (const level of levels.offered) {
    // eslint-disable-next-line no-await-in-loop
    const quote = await quoteFeeAsync({
      shippingMethodId: level.id,
      address,
      weightKg,
      subtotal,
      option: 'delivery',
      originWarehouseId,
      at: when,
      storeId,
    });
    if (quote.offered !== true) {
      // BR-LOG-011: the option is not offered and the case is logged
      // eslint-disable-next-line no-continue
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const estimate = await edtAsync({
      shippingMethodId: level.id, address, originId: originWarehouseId, placedAt: placedAt ?? when, storeId,
    });
    options.push({
      shippingMethodId: level.id,
      name: level.name,
      description: level.description,
      displayOrder: level.displayOrder ?? 0,
      fee: freeOver ? 0 : quote.fee,
      feeBeforeFreeDelivery: quote.fee,
      components: freeOver
        ? [{ type: 'delivery', label: 'Free delivery on this order', amount: 0 }]
        : quote.components,
      breakdownKey: quote.breakdownKey,
      breakdownLabel: quote.breakdownLabel,
      feeTableVersion: quote.feeTableVersion,
      basis: quote.basis,
      freeDelivery: freeOver,
      earliest: estimate.unavailable === true ? null : estimate.earliest,
      latest: estimate.unavailable === true ? null : estimate.latest,
      rangeMessageKey: estimate.messageKey ?? null,
      rangeMessage: estimate.message ?? null,
      transitDays: estimate.unavailable === true
        ? null
        : { min: estimate.transitMin ?? null, max: estimate.transitMax ?? null },
      fromFeeEngine: true,
    });
  }
  options.sort((a, b) => Number(a.displayOrder) - Number(b.displayOrder)
    || Number(a.shippingMethodId) - Number(b.shippingMethodId));

  const pickup = await outletsForAsync({
    address, productIds, arrivalDate: null, storeId,
  });
  const outlets = [];
  for (const outlet of pickup.outlets) {
    // eslint-disable-next-line no-await-in-loop
    const quote = await quoteFeeAsync({
      shippingMethodId: levels.offered[0]?.id ?? 0,
      address,
      weightKg,
      subtotal,
      option: 'pickup',
      pickupPointId: outlet.id,
      at: when,
      storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    const estimate = await edtAsync({
      pickupPoint: outlet, address, placedAt: placedAt ?? when, storeId,
    });
    outlets.push({
      pickupPointId: outlet.id,
      name: outlet.name,
      district: outlet.district,
      openingHours: outlet.openingHours,
      fee: quote.offered === true ? quote.fee : Number(outlet.pickupFee ?? 0),
      components: quote.offered === true ? quote.components : [],
      collectFrom: estimate.unavailable === true ? null : estimate.collectFrom,
    });
  }

  const nothing = options.length === 0 && outlets.length === 0;
  return {
    ok: !nothing,
    stopped: nothing,
    options,
    outlets,
    refused: levels.refused,
    outletsRefused: pickup.refused,
    area: levels.area,
    sellerMessage: levels.sellerMessage,
    freeDelivery: freeOver
      ? {
        over: Number(freeOverValue),
        setting: 'shippingsettings.freeshippingoverxvalue',
        includingTax: await getSettingAsync('shippingsettings.freeshippingoverxincludingtax', storeId) === true,
        text: 'Free delivery on this order.',
      }
      : null,
    rateMethod: rate,
    message: nothing
      ? { key: 'Log.NoDeliveryAvailable', text: resource('Log.NoDeliveryAvailable') }
      : null,
    offersPickupInstead: options.length === 0 && outlets.length > 0,
    rules: ['BR-LOG-002', 'BR-LOG-010', 'BR-LOG-020'],
  };
}

/**
 * AC-LOG-001-01-03 and AC-LOG-002-02-02: the service level, the price and the promised range are
 * stored with the order from the option the shopper chose.
 */
export async function storeChosenOptionAsync({
  orderId, shippingMethodId, option = null, originWarehouseId = null, storeId = 1,
}) {
  const quote = option?.components
    ? {
      ok: true,
      fee: option.fee,
      components: option.components,
      feeTableVersion: option.feeTableVersion ?? null,
      feeTableId: option.feeTableId ?? null,
    }
    : null;
  const stored = await storeQuoteOnOrderAsync({
    orderId, shippingMethodId, quote, originWarehouseId, storeId,
  });
  if (stored.ok !== true) return stored;
  await storePromiseAsync({
    orderId,
    shippingMethodId,
    earliest: option?.earliest ?? null,
    latest: option?.latest ?? null,
    originWarehouseId,
    storeId,
  });
  const { orderQuoteAsync } = await import('./edt.js');
  return {
    ok: true,
    quote: await orderQuoteAsync(orderId),
    storedWithOrder: ['service level', 'price', 'promised range'],
  };
}
