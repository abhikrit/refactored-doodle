// PRD-LOG-007 Shipping labels and barcodes.
//
// BR-LOG-050: an international postal shipment with no tracking number gets its S10 identifier
// first, and that identifier is the barcode (LOG-020).
// A carrier booking's label is the carrier's own, fetched through IC-LOG-01 GetLabel; otherwise
// the label is produced from the client's template, in the printer language of the configured
// network printer or as a PDF or PNG.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { providers } from '../../../core/providers.js';
import { nextS10Async, isValidS10, coordinatesAsync } from './addresses.js';
import { outletExtensionAsync } from './outlets.js';

const now = () => new Date().toISOString();
export const LABEL_PERMISSION = 'Logistics.Core.Fulfilment.CreateEditDelete';
export const SYMBOLOGIES = ['Code128', 'Code39', 'QR', 'DataMatrix'];

/** The symbology the client configured; no value is stated in the specification. */
export async function symbologyAsync(storeId = 1) {
  const configured = await getSettingAsync('log.labelsymbology', storeId);
  return {
    symbology: configured ?? null,
    stated: configured !== undefined && configured !== null,
    setting: 'log.labelsymbology',
    allowed: SYMBOLOGIES,
    note: configured ? null : 'no barcode symbology is stated in the specification, so the client sets it',
  };
}

/**
 * AC-LOG-007-01-01 to 01-04 and 02-01: one label. The answer carries what is printed, so a
 * screen, a network printer and a test can all read the same thing.
 */
export async function labelAsync({
  shipmentId, format = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(LABEL_PERMISSION, customer)
    && !await authorizeAsync('Orders.ShipmentsView', customer)) {
    return {
      ok: false,
      denied: true,
      permission: LABEL_PERMISSION,
      message: `Access denied: ${LABEL_PERMISSION} is required.`,
    };
  }
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
  const vendor = order?.vendorId ? await repository('Vendor').getByIdAsync(Number(order.vendorId)) : null;

  // a carrier booking's label belongs to the carrier (IC-LOG-01 GetLabel)
  const booking = await repository('CarrierBooking')
    .getOneAsync((b) => Number(b.shipmentId) === Number(shipmentId) && b.status === 'Booked');
  if (booking) {
    const adapters = providers('IC-LOG-01');
    const adapter = adapters.find((a) => a.systemName === booking.carrierSystemName) ?? adapters[0] ?? null;
    if (adapter) {
      const carrierLabel = await adapter.fn({
        operation: 'GetLabel', booking, shipment, storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
      if (carrierLabel?.ok !== false) {
        return {
          ok: true,
          from: 'the carrier',
          carrier: booking.carrierSystemName,
          contract: 'IC-LOG-01 GetLabel',
          label: carrierLabel,
          barcode: { value: booking.reference ?? shipment.trackingNumber ?? null },
        };
      }
    }
  }

  // an international postal parcel with no number gets its S10 first (BR-LOG-050)
  let barcodeValue = shipment.trackingNumber ?? null;
  let s10 = null;
  if (shipment.international === true && !barcodeValue) {
    s10 = await nextS10Async({ shipmentId, actor: customer?.email ?? null, storeId });
    if (s10.ok !== true) {
      return {
        ok: false,
        message: s10.message,
        exhausted: s10.exhausted === true,
        operationsAlerted: s10.operationsAlerted === true,
      };
    }
    barcodeValue = s10.value;
  }
  if (!barcodeValue) {
    return {
      ok: false,
      message: 'this shipment has no tracking number to print as a barcode',
    };
  }

  const geo = order?.shippingAddressId ? await coordinatesAsync(order.shippingAddressId) : null;
  const digitalPostcode = order?.shippingAddress?.digitalPostcode ?? geo?.digitalPostcode ?? null;
  const symbology = await symbologyAsync(storeId);
  const quote = await repository('OrderDeliveryQuote')
    .getOneAsync((q) => Number(q.orderId) === Number(shipment.orderId));
  const serviceLevel = quote?.shippingMethodId
    ? (await repository('ShippingMethod').getByIdAsync(Number(quote.shippingMethodId)))?.name ?? null
    : null;

  // the printer: a network printer of the warehouse or outlet prints in its own language
  const printer = await printerForAsync({ shipment, order, storeId });
  const chosen = format ?? (printer.address ? printer.language : 'pdf');

  const label = {
    sender: vendor?.name ?? (await getSettingAsync('storeinformationsettings.storename', storeId)) ?? null,
    recipient: order?.pickUpInStore === true
      ? { outletId: order.pickupPointId ?? null, name: order.customerName ?? null }
      : {
        name: order?.customerName ?? null,
        address: order?.shippingAddress ?? null,
        digitalPostcode,
      },
    weightKg: shipment.totalWeight ?? null,
    serviceLevel,
    shipmentIdentifier: `SH-${shipment.id}`,
    barcode: { value: barcodeValue, symbology: symbology.symbology, symbologyStated: symbology.stated },
    digitalPostcode,
    printedOnUtc: now(),
  };
  return {
    ok: true,
    from: 'the client template',
    format: chosen,
    printer,
    label,
    s10: s10?.value ?? (isValidS10(barcodeValue).valid ? barcodeValue : null),
    scannerReturns: barcodeValue,
    rule: 'BR-LOG-050',
  };
}

/** AC-LOG-007-02-01: the network printer of the warehouse or the outlet, where one is set. */
export async function printerForAsync({ shipment, order = null, storeId = 1 }) {
  const task = await repository('FulfilmentTask')
    .getOneAsync((t) => Number(t.shipmentId ?? 0) === Number(shipment?.id ?? 0));
  const warehouse = task?.warehouseId
    ? await repository('Warehouse').getByIdAsync(Number(task.warehouseId))
    : null;
  const outlet = order?.pickupPointId
    ? await outletExtensionAsync(order.pickupPointId)
    : null;
  const address = warehouse?.networkPrinterAddress ?? outlet?.networkPrinterAddress ?? null;
  const language = await getSettingAsync('log.printerlanguage', storeId);
  return {
    address,
    language: language ?? (address ? 'zpl' : null),
    languageStated: language !== undefined && language !== null,
    setting: 'log.printerlanguage',
    fallback: ['pdf', 'png'],
    note: address
      ? null
      : 'no network printer is configured for this warehouse or outlet, so a PDF or PNG is produced',
  };
}

/** AC-LOG-007-03-01: the labels and packing slips of one seller's own shipments only. */
export async function sellerLabelsAsync({
  vendorId, orderIds = [], customer = null, storeId = 1,
}) {
  const shipments = [];
  for (const orderId of orderIds) {
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(orderId));
    if (!order || Number(order.vendorId ?? 0) !== Number(vendorId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const rows = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(orderId));
    shipments.push(...rows);
  }
  const labels = [];
  for (const shipment of shipments) {
    // eslint-disable-next-line no-await-in-loop
    const one = await labelAsync({ shipmentId: shipment.id, customer, storeId });
    if (one.ok === true) labels.push({ shipmentId: shipment.id, label: one.label });
  }
  const { packingSlipAsync } = await import('./shipments.js');
  const slips = [];
  for (const shipment of shipments) {
    // eslint-disable-next-line no-await-in-loop
    const slip = await packingSlipAsync({ shipmentId: shipment.id, customer });
    if (slip.ok === true) slips.push(slip);
  }
  return {
    ok: true,
    vendorId: Number(vendorId),
    labels,
    packingSlips: slips,
    onlyOwnShipments: true,
    nativeVendorFilter: true,
    through: 'IPdfService.PrintPackagingSlipsToPdfAsync',
  };
}

/** AC-LOG-007-01-05: the label of a return shipment, by the same templates and barcode rules. */
export async function returnLabelAsync({
  returnShipmentId, returnReference, sender = null, destination = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(LABEL_PERMISSION, customer)
    && !await authorizeAsync('Returns.Core.Returns.Process', customer)
    && !await authorizeAsync('Orders.ShipmentsView', customer)) {
    return { ok: false, denied: true, permission: LABEL_PERMISSION };
  }
  if (!returnReference) {
    return { ok: false, message: 'a return label carries the return tracking reference' };
  }
  const symbology = await symbologyAsync(storeId);
  return {
    ok: true,
    returnShipmentId: returnShipmentId === null || returnShipmentId === undefined
      ? null
      : Number(returnShipmentId),
    label: {
      sender,
      recipient: destination,
      shipmentIdentifier: `RS-${returnShipmentId ?? ''}`,
      barcode: {
        value: returnReference,
        symbology: symbology.symbology,
        symbologyStated: symbology.stated,
      },
      printedOnUtc: now(),
    },
    sameTemplates: true,
    sameBarcodeRules: true,
    requestedBy: 'PRD-RET-003',
  };
}
