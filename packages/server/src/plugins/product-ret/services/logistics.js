// PRD-RET-003 return logistics: the shipping models and who pays, the destination rules, the
// return shipment with its tracking reference, and the pickup or drop-off the shopper chooses.
//
// Held by T-MISS for Malawi Post: Table 10 (the models and the selection rules) is not provided,
// so the prototype carries the models the pack states and labels the Table 10 criterion.
// BR-RET-020: a customer-paid or shared model makes a return-delivery fee; a merchant-paid model
// charges the seller through IC-SEL-05; a client-subsidised model charges no one.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { RULES_EDIT, RETURN_STATE } from './eligibility.js';
import { setStatusAsync } from './returns.js';
import { recordDeliveryFeeAsync } from './fees.js';

const now = () => new Date().toISOString();
const shipmentRepo = () => repository('ReturnShipment');
const modelRepo = () => repository('ReturnShippingModel');
const destinationRepo = () => repository('ReturnDestinationRule');
const requestRepo = () => repository('ReturnRequest');

export const T_MISS_LABEL = 'Prototype default - decision T-MISS pending';

/** SM-RET-03 */
export const SHIPMENT_STATE = {
  Created: 'Created',
  Booked: 'Booked',
  InTransit: 'InTransit',
  Delivered: 'Delivered',
  Failed: 'Failed',
  Cancelled: 'Cancelled',
};

export const PAYERS = ['merchant-paid', 'customer-paid', 'shared', 'client-subsidised'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ================================================ the models and the destinations ====== */

/** AC-RET-003-03-01: a shipping model with its payer and what it offers. */
export async function saveShippingModelAsync({
  id = null, code, name = null, payer, allowsPickup = true, allowsDropOff = true,
  labelRequired = false, instructions = null, selectionRule = null, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  if (!code) return { ok: false, message: 'a model needs a code', nothingChanged: true };
  if (!PAYERS.includes(payer)) {
    return { ok: false, message: `the payer is one of ${PAYERS.join(', ')}`, nothingChanged: true };
  }
  const existing = id === null
    ? await modelRepo().getOneAsync((m) => m.code === code
      && Number(m.storeId ?? storeId) === Number(storeId))
    : await modelRepo().getByIdAsync(Number(id));
  const row = {
    code,
    name: name ?? code,
    payer,
    allowsPickup: allowsPickup === true,
    allowsDropOff: allowsDropOff === true,
    labelRequired: labelRequired === true,
    instructions,
    selectionRule,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await modelRepo().updateAsync({ ...existing, ...row })
    : await modelRepo().insertAsync(row);
  return {
    ok: true, model: saved, rule: 'BR-RET-020', label: T_MISS_LABEL,
  };
}

export const shippingModelsAsync = ({ storeId = 1 } = {}) => modelRepo()
  .getAllAsync((m) => Number(m.storeId ?? storeId) === Number(storeId));

/** AC-RET-003-04-01: where a returned item goes. */
export async function saveDestinationRuleAsync({
  id = null, scope = 'seller-fulfilled', destinationType, warehouseId = null, outletId = null,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  if (!['seller', 'warehouse', 'outlet'].includes(destinationType)) {
    return { ok: false, message: 'a destination is the seller, a warehouse or an outlet', nothingChanged: true };
  }
  const existing = id === null
    ? await destinationRepo().getOneAsync((r) => r.scope === scope
      && Number(r.storeId ?? storeId) === Number(storeId))
    : await destinationRepo().getByIdAsync(Number(id));
  const row = {
    scope,
    destinationType,
    warehouseId: warehouseId === null ? null : Number(warehouseId),
    outletId: outletId === null ? null : Number(outletId),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await destinationRepo().updateAsync({ ...existing, ...row })
    : await destinationRepo().insertAsync(row);
  return { ok: true, rule: saved, proposed: 'the destination rules are Proposed in the chapter' };
}

export const destinationRulesAsync = ({ storeId = 1 } = {}) => destinationRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/** The model that applies to a return, and the destination of its items. */
async function modelForAsync({ request, storeId }) {
  const models = await shippingModelsAsync({ storeId });
  if (models.length === 0) {
    return {
      model: null,
      note: 'no return shipping model is configured for this store',
      tableTen: 'Malawi Post Table 10 is not provided (T-MISS), so no selection rule is applied',
    };
  }
  const product = request.productId
    ? await repository('Product').getByIdAsync(Number(request.productId))
    : null;
  const chosen = models.find((m) => m.selectionRule
    && String(m.selectionRule).includes(product?.vendorId ? `vendor:${product.vendorId}` : 'never'))
    ?? models.find((m) => !m.selectionRule)
    ?? models[0];
  return { model: chosen, selectedBy: chosen.selectionRule ? 'its selection rule' : 'the only model without a rule' };
}

async function destinationForAsync({ request, storeId }) {
  const rules = await destinationRulesAsync({ storeId });
  const item = request.orderItemId
    ? await repository('OrderItem').getByIdAsync(Number(request.orderItemId))
    : null;
  const product = await repository('Product')
    .getByIdAsync(Number(item?.productId ?? request.productId ?? -1));
  const sellerFulfilled = Boolean(product?.vendorId);
  const rule = rules.find((r) => r.scope === (sellerFulfilled ? 'seller-fulfilled' : 'client-stock'))
    ?? rules[0] ?? null;
  if (!rule) {
    return {
      destinationType: sellerFulfilled ? 'seller' : 'warehouse',
      destination: sellerFulfilled ? `vendor ${product?.vendorId}` : 'the warehouse that shipped it',
      fromRule: false,
      proposed: true,
    };
  }
  if (rule.destinationType === 'seller') {
    const vendor = product?.vendorId
      ? await repository('Vendor').getByIdAsync(Number(product.vendorId))
      : null;
    return {
      destinationType: 'seller',
      destination: vendor?.name ?? `vendor ${product?.vendorId ?? ''}`,
      vendorId: product?.vendorId ?? null,
      fromRule: true,
    };
  }
  if (rule.destinationType === 'warehouse') {
    const warehouse = rule.warehouseId
      ? await repository('Warehouse').getByIdAsync(Number(rule.warehouseId))
      : (await repository('Warehouse').getAllAsync(() => true))[0] ?? null;
    return {
      destinationType: 'warehouse',
      destination: warehouse?.name ?? 'the warehouse that shipped it',
      warehouseId: warehouse?.id ?? null,
      fromRule: true,
    };
  }
  const outlet = rule.outletId
    ? await repository('StorePickupPoint').getByIdAsync(Number(rule.outletId))
    : null;
  return {
    destinationType: 'outlet',
    destination: outlet?.name ?? 'the outlet that shipped it',
    outletId: outlet?.id ?? null,
    fromRule: true,
  };
}

/* ================================================ the return shipment ================= */

const checkDigit = (text) => {
  const sum = [...String(text)].reduce((acc, ch) => acc + (ch.charCodeAt(0) % 10), 0);
  return String(sum % 10);
};

/**
 * AC-RET-003-02-01 and 03-01: the shipment of an approved return, with its tracking reference
 * registered with TRK, the model recorded on the return and the fee or seller charge the model
 * calls for.
 */
export async function createReturnShipmentAsync({
  returnRequestId, storeId = 1, actor = 'the system',
}) {
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (!request) return { ok: false, message: 'no such return' };
  const existing = await shipmentRepo()
    .getOneAsync((s) => Number(s.returnRequestId) === Number(request.id));
  if (existing) return { ok: true, shipment: existing, alreadyCreated: true };
  const { model, note, selectedBy } = await modelForAsync({ request, storeId });
  const destination = await destinationForAsync({ request, storeId });

  // the tracking reference: the carrier's, else RET's own with a check digit
  let reference = null;
  let registered = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const candidate = `RET${String(request.id).padStart(6, '0')}${attempt}`;
    reference = `${candidate}${checkDigit(candidate)}`;
    const [hub] = providers('IC-TRK-01');
    if (!hub) { registered = { ok: false, hostInstalled: false }; break; }
    // eslint-disable-next-line no-await-in-loop
    registered = await hub.fn({
      operation: 'RegisterExternalReference',
      reference,
      owningModule: 'RET',
      entityType: 'ReturnShipment',
      entityId: request.id,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (registered?.ok !== false) break;
  }

  const shipment = await shipmentRepo().insertAsync({
    returnRequestId: request.id,
    orderId: request.orderId,
    type: null,
    modelCode: model?.code ?? null,
    payer: model?.payer ?? null,
    destinationType: destination.destinationType,
    destination: destination.destination,
    vendorId: destination.vendorId ?? null,
    warehouseId: destination.warehouseId ?? null,
    outletId: destination.outletId ?? null,
    trackingReference: reference,
    status: SHIPMENT_STATE.Created,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await requestRepo().updateAsync({
    ...request, shippingModelCode: model?.code ?? null, shippingPayer: model?.payer ?? null,
  });

  // BR-RET-020: who pays
  let fee = null;
  let sellerCharge = null;
  if (model?.payer === 'customer-paid' || model?.payer === 'shared') {
    const product = request.productId
      ? await repository('Product').getByIdAsync(Number(request.productId))
      : null;
    fee = await recordDeliveryFeeAsync({
      returnRequestId: request.id,
      model: model.payer,
      productId: request.productId ?? null,
      vendorId: product?.vendorId ?? null,
      storeId,
    });
  } else if (model?.payer === 'merchant-paid') {
    const [sel] = providers('IC-SEL-05');
    const product = request.productId
      ? await repository('Product').getByIdAsync(Number(request.productId))
      : null;
    if (sel && product?.vendorId) {
      sellerCharge = await sel.fn({
        operation: 'AddSellerCharge',
        vendorId: product.vendorId,
        sourceModule: 'RET',
        sourceType: 'ReturnShipping',
        sourceReference: request.customNumber ?? String(request.id),
        instructedAmount: Number(model.amount ?? 0),
        storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
    } else {
      sellerCharge = {
        ok: false,
        hostInstalled: Boolean(sel),
        note: sel ? 'the item has no seller to charge' : 'PRD-SEL-017 is not installed in this wave',
      };
    }
  }

  return {
    ok: true,
    shipment,
    model: model?.code ?? null,
    payer: model?.payer ?? null,
    modelSelectedBy: selectedBy ?? null,
    modelNote: note ?? null,
    destination,
    trackingReference: reference,
    referenceRegisteredWithTrk: registered?.ok !== false,
    referenceGeneratedByRet: true,
    deliveryFee: fee,
    sellerCharge,
    chargedToNobody: model?.payer === 'client-subsidised',
    stateMachine: 'SM-RET-03',
    tableTen: 'the Malawi Post Table 10 rules are not provided (T-MISS)',
    label: T_MISS_LABEL,
    rule: 'BR-RET-020',
  };
}

/** AC-RET-003-01-01: the pickup the shopper books, through the carrier adapter of LOG-021. */
export async function bookPickupAsync({
  returnRequestId, address = null, slot = null, customer = null, storeId = 1,
}) {
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (!request) return { ok: false, message: 'no such return' };
  if (customer?.id && Number(request.customerId ?? -1) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'that return belongs to another shopper' };
  }
  if (request.status !== RETURN_STATE.Approved) {
    return {
      ok: false,
      messageKey: 'Ret.StatusChangeNotAllowed',
      message: resource('Ret.StatusChangeNotAllowed'),
      status: request.status,
      nothingChanged: true,
    };
  }
  const shipment = await shipmentRepo()
    .getOneAsync((s) => Number(s.returnRequestId) === Number(request.id));
  if (!shipment) return { ok: false, message: 'this return has no shipment yet' };
  const model = shipment.modelCode
    ? await modelRepo().getOneAsync((m) => m.code === shipment.modelCode)
    : null;
  if (model && model.allowsPickup !== true) {
    return {
      ok: false,
      message: 'the shipping model of this return does not offer a pickup',
      nothingChanged: true,
    };
  }
  const [carrier] = providers('IC-LOG-01');
  let booking = null;
  if (carrier) {
    booking = await carrier.fn({
      operation: 'BookReturn',
      pickupAddress: address,
      destination: shipment.destination,
      reference: shipment.trackingReference,
      slot,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
  } else {
    booking = {
      ok: false,
      hostInstalled: false,
      note: 'no carrier connector declares the reverse booking of PRD-LOG-021 in this wave',
    };
  }
  const saved = await shipmentRepo().updateAsync({
    ...shipment,
    type: 'pickup',
    status: SHIPMENT_STATE.Booked,
    bookingReference: booking?.bookingReference ?? booking?.reference ?? null,
    bookedSlot: slot,
    pickupAddress: address,
    bookedOnUtc: now(),
    trackingReference: booking?.trackingReference ?? shipment.trackingReference,
  });
  let label = null;
  if (model?.labelRequired === true) {
    label = await returnLabelAsync({ returnRequestId: request.id, storeId });
  }
  return {
    ok: true,
    shipment: saved,
    status: SHIPMENT_STATE.Booked,
    bookedSlot: slot,
    messageKey: 'Ret.PickupBooked',
    message: resource('Ret.PickupBooked'),
    carrierInstalled: Boolean(carrier),
    booking,
    label,
    contract: 'IC-RET-03 served by IC-LOG-01 BookReturn',
    stateMachine: 'SM-RET-03',
  };
}

/** AC-RET-003-01-02: the outlets that take returns, read through the LOG outlet host. */
export async function dropOffPointsAsync({ returnRequestId, storeId = 1 }) {
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (!request) return { ok: false, message: 'no such return' };
  const shipment = await shipmentRepo()
    .getOneAsync((s) => Number(s.returnRequestId) === Number(request.id));
  const model = shipment?.modelCode
    ? await modelRepo().getOneAsync((m) => m.code === shipment.modelCode)
    : null;
  if (model && model.allowsDropOff !== true) {
    return {
      ok: false,
      message: 'the shipping model of this return does not offer a drop-off',
      nothingChanged: true,
    };
  }
  const [log] = providers('IC-LOG-06');
  let outlets = [];
  if (log) {
    const answer = await log.fn({
      operation: 'GetOutlets', acceptsReturns: true, storeId,
    }).catch(() => null);
    outlets = (answer?.outlets ?? []).filter((o) => o.acceptsReturns !== false);
  }
  if (outlets.length === 0) {
    outlets = (await repository('StorePickupPoint')
      .getAllAsync((p) => p.acceptsReturns === true
        && Number(p.storeId ?? storeId) === Number(storeId)))
      .map((p) => ({
        id: p.id, name: p.name, address: p.address, acceptsReturns: true,
      }));
  }
  return {
    ok: true,
    outlets,
    reference: shipment?.trackingReference ?? request.customNumber,
    messageKey: 'Ret.DropOffInstructions',
    message: resource('Ret.DropOffInstructions'),
    readThrough: 'IC-LOG-06 GetOutlets with the returns filter',
    hostInstalled: Boolean(log),
  };
}

export async function chooseDropOffAsync({
  returnRequestId, outletId = null, customer = null, storeId = 1,
}) {
  const points = await dropOffPointsAsync({ returnRequestId, storeId });
  if (points.ok !== true) return points;
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (customer?.id && Number(request.customerId ?? -1) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'that return belongs to another shopper' };
  }
  const shipment = await shipmentRepo()
    .getOneAsync((s) => Number(s.returnRequestId) === Number(request.id));
  const saved = await shipmentRepo().updateAsync({
    ...shipment,
    type: 'drop-off',
    status: SHIPMENT_STATE.Booked,
    chosenOutletId: outletId === null ? null : Number(outletId),
    bookedOnUtc: now(),
  });
  const model = shipment?.modelCode
    ? await modelRepo().getOneAsync((m) => m.code === shipment.modelCode)
    : null;
  const label = model?.labelRequired === true
    ? await returnLabelAsync({ returnRequestId: request.id, storeId })
    : { required: false, instructions: model?.instructions ?? points.message };
  return {
    ok: true,
    shipment: saved,
    outlets: points.outlets,
    messageKey: 'Ret.DropOffInstructions',
    message: points.message,
    reference: points.reference,
    label,
  };
}

/** AC-RET-003-01-03: the label LOG-007 produces, or the instructions of the model instead. */
export async function returnLabelAsync({ returnRequestId, storeId = 1 }) {
  const shipment = await shipmentRepo()
    .getOneAsync((s) => Number(s.returnRequestId) === Number(returnRequestId));
  if (!shipment) return { ok: false, message: 'this return has no shipment yet' };
  const model = shipment.modelCode
    ? await modelRepo().getOneAsync((m) => m.code === shipment.modelCode)
    : null;
  if (model && model.labelRequired !== true) {
    return {
      ok: true,
      required: false,
      instructions: model.instructions ?? 'Follow the instructions of the return model.',
    };
  }
  // PRD-LOG-007 owns the label, its templates and its barcode rules, and it already answers for
  // a return (its returnLabelAsync, requested by PRD-RET-003)
  let produced = null;
  try {
    const labels = await import('../../product-log/services/labels.js');
    produced = await labels.returnLabelAsync({
      returnShipmentId: shipment.id,
      returnReference: shipment.trackingReference,
      destination: shipment.destination,
      customer: { email: 'the returns service', roles: ['Logistics', 'Administrators'] },
      storeId,
    });
  } catch (err) {
    produced = { ok: false, message: err.message, hostInstalled: false };
  }
  if (produced?.ok !== true) {
    return {
      ok: true,
      required: true,
      rendered: false,
      owner: 'PRD-LOG-007',
      note: produced?.hostInstalled === false
        ? 'PRD-LOG-007 produces the label and is not installed in this wave'
        : (produced?.message ?? 'the label service refused'),
      downloadOffered: false,
    };
  }
  return {
    ok: true,
    required: true,
    rendered: true,
    owner: 'PRD-LOG-007',
    label: produced.label,
    barcode: produced.label?.barcode ?? null,
    downloadOffered: true,
  };
}

/**
 * AC-RET-003-02-02: the tracking events of the reference move the shipment through SM-RET-03,
 * and delivery at the destination makes the return Received.
 */
export async function applyTrackingEventAsync({
  reference = null, returnRequestId = null, event, storeId = 1, gateways = null,
}) {
  const shipment = reference !== null
    ? await shipmentRepo().getOneAsync((s) => s.trackingReference === reference)
    : await shipmentRepo().getOneAsync((s) => Number(s.returnRequestId) === Number(returnRequestId));
  if (!shipment) return { ok: false, message: 'no return shipment carries that reference' };
  const map = {
    collected: SHIPMENT_STATE.InTransit,
    handedin: SHIPMENT_STATE.InTransit,
    intransit: SHIPMENT_STATE.InTransit,
    delivered: SHIPMENT_STATE.Delivered,
    failed: SHIPMENT_STATE.Failed,
    cancelled: SHIPMENT_STATE.Cancelled,
  };
  const to = map[String(event).toLowerCase().replace(/[^a-z]/g, '')] ?? null;
  if (!to) return { ok: false, message: `${event} is not a return shipment event` };
  const saved = await shipmentRepo().updateAsync({
    ...shipment, status: to, statusChangedOnUtc: now(),
  });
  let request = null;
  if (to === SHIPMENT_STATE.Delivered) {
    const row = await requestRepo().getByIdAsync(Number(shipment.returnRequestId));
    if (row && row.status === RETURN_STATE.Approved) {
      const changed = await setStatusAsync({
        request: row, to: RETURN_STATE.Received, actor: 'the carrier event', storeId, gateways,
      });
      request = changed.request;
    }
  }
  let staffAlerted = false;
  if (to === SHIPMENT_STATE.Failed) {
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: 'Returns.Core.ReturnShipmentBooked',
        to: null,
        tokens: { 'ReturnShipment.Reference': saved.trackingReference ?? '', 'ReturnShipment.Outcome': 'failed' },
        storeId,
      });
      staffAlerted = true;
    } catch { /* the engine decides */ }
  }
  return {
    ok: true,
    shipment: saved,
    status: to,
    returnStatus: request?.status ?? null,
    staffAlerted,
    newBookingPossible: to === SHIPMENT_STATE.Failed,
    stateMachine: 'SM-RET-03',
  };
}

/** AC-RET-003-04-01: an item dropped at an outlet that is not the destination travels on. */
export async function recordDropOffHandInAsync({
  returnRequestId, outletId, storeId = 1, gateways = null,
}) {
  const shipment = await shipmentRepo()
    .getOneAsync((s) => Number(s.returnRequestId) === Number(returnRequestId));
  if (!shipment) return { ok: false, message: 'this return has no shipment' };
  const atDestination = shipment.destinationType === 'outlet'
    && Number(shipment.outletId ?? -1) === Number(outletId);
  if (atDestination) {
    const applied = await applyTrackingEventAsync({
      returnRequestId, event: 'delivered', storeId, gateways,
    });
    return {
      ok: true, atDestination: true, onwardTask: null, ...applied,
    };
  }
  const applied = await applyTrackingEventAsync({
    returnRequestId, event: 'handed in', storeId, gateways,
  });
  const [onward] = providers('PRD-LOG-011 onward task');
  let task = null;
  if (onward) {
    task = await onward.fn({
      returnShipmentId: shipment.id,
      returnReference: shipment.trackingReference,
      fromOutletId: outletId,
      destination: shipment.destination,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
  }
  return {
    ok: true,
    atDestination: false,
    onwardTask: task ?? {
      created: false,
      owner: 'PRD-LOG-011',
      note: 'the onward task is created where the postal and logistics pack is active',
    },
    shipment: applied.shipment,
    status: applied.status,
  };
}

export const returnShipmentsAsync = ({ storeId = 1 } = {}) => shipmentRepo()
  .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId));

export const returnShipmentAsync = (returnRequestId) => shipmentRepo()
  .getOneAsync((s) => Number(s.returnRequestId) === Number(returnRequestId));
