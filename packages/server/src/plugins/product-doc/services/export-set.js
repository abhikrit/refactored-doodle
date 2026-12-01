// PRD-DOC-006 export document set: the commercial invoice, the packing list, the certificate of
// origin and the phytosanitary certificate of an export order, and what the set is still missing.
//
// Held by decision DOC-LIB with PRD-DOC-001, so every answer carries the label. The product never
// issues an authority's certificate: it records its reference, the issuing body and the date, and
// keeps the scan (PRD-DOC-002).

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource } from '../../../core/messages.js';
import { generateAsync, DOC_LIB_LABEL } from './templates.js';
import { storeDocumentAsync } from './storage.js';

const now = () => new Date().toISOString();
const setRepo = () => repository('ExportDocumentSet');
const orderRepo = () => repository('Order');

export const EXPORT_SET_EDIT = 'Documents.Core.ExportSet.CreateEditDelete';

export const SET_DOCUMENTS = [
  'CommercialInvoice', 'PackingList', 'CertificateOfOrigin', 'PhytosanitaryCertificate',
];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

async function setForAsync(orderId, storeId = 1) {
  const existing = await setRepo().getOneAsync((s) => Number(s.orderId) === Number(orderId));
  if (existing) return existing;
  return setRepo().insertAsync({
    orderId: Number(orderId),
    documents: {},
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

/**
 * AC-DOC-006-01-01: the commercial invoice, from the cross-border fields of the catalogue
 * (CAT-015: origin, HS code), the Incoterm of the order (ORD-026, through the ORD token provider
 * IC-ORD-07) and the duty note.
 */
export async function generateCommercialInvoiceAsync({
  orderId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXPORT_SET_EDIT, customer)) return denied(EXPORT_SET_EDIT);
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const lines = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(item.productId));
    lines.push({
      product: product?.name ?? null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      hsCode: product?.hsCode ?? null,
      countryOfOrigin: product?.countryOfOriginName ?? product?.countryOfOrigin ?? null,
      dutyNote: product?.dutyNote ?? null,
    });
  }
  const buyer = order.customerId
    ? await repository('Customer').getByIdAsync(Number(order.customerId))
    : null;
  const generated = await generateAsync({
    documentType: 'CommercialInvoice',
    orderId: order.id,
    entityType: 'Order',
    entityId: order.id,
    storeId,
    lines,
    tokens: {
      '%Order.Incoterm%': order.incoterm ?? null,
      '%Order.IncotermNamedPlace%': order.incotermNamedPlace ?? null,
      '%Order.CurrencyCode%': order.currencyCode ?? null,
      '%Buyer.Name%': buyer?.email ?? order.customerEmail ?? null,
    },
    actor: customer?.email ?? 'export staff',
  });
  const set = await setForAsync(order.id, storeId);
  await setRepo().updateAsync({
    ...set,
    documents: {
      ...set.documents,
      CommercialInvoice: {
        documentRecordId: generated.documentRecordId ?? null,
        producedOnUtc: now(),
      },
    },
  });
  const incotermStated = Boolean(order.incoterm);
  return {
    ok: generated.ok === true,
    document: generated,
    lines,
    incoterm: order.incoterm ?? null,
    incotermNamedPlace: order.incotermNamedPlace ?? null,
    incotermFrom: 'the ORD token provider (IC-ORD-07), PRD-ORD-026 data',
    hsCodesFrom: 'PRD-CAT-015',
    incotermStated,
    label: DOC_LIB_LABEL,
  };
}

/** AC-DOC-006-01-02: the packing list, from the shipment and its items. */
export async function generatePackingListAsync({
  orderId, shipmentId = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXPORT_SET_EDIT, customer)) return denied(EXPORT_SET_EDIT);
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const shipment = shipmentId !== null
    ? await repository('Shipment').getByIdAsync(Number(shipmentId))
    : await repository('Shipment').getOneAsync((s) => Number(s.orderId) === Number(order.id));
  if (!shipment) {
    return {
      ok: false,
      message: 'no shipment exists for this order yet',
      nothingChanged: true,
    };
  }
  const items = await repository('ShipmentItem')
    .getAllAsync((i) => Number(i.shipmentId) === Number(shipment.id));
  const packages = items.map((i) => ({
    orderItemId: i.orderItemId,
    quantity: i.quantity,
    netWeight: i.netWeight ?? null,
    grossWeight: i.grossWeight ?? shipment.totalWeight ?? null,
    dimensions: i.dimensions ?? null,
  }));
  const generated = await generateAsync({
    documentType: 'PackingList',
    orderId: order.id,
    shipmentId: shipment.id,
    entityType: 'Shipment',
    entityId: shipment.id,
    storeId,
    lines: packages,
    actor: customer?.email ?? 'export staff',
  });
  const set = await setForAsync(order.id, storeId);
  await setRepo().updateAsync({
    ...set,
    documents: {
      ...set.documents,
      PackingList: { documentRecordId: generated.documentRecordId ?? null, producedOnUtc: now() },
    },
  });
  return {
    ok: generated.ok === true,
    document: generated,
    packages,
    weightsRecorded: packages.some((p) => p.netWeight !== null || p.grossWeight !== null),
    label: DOC_LIB_LABEL,
  };
}

/**
 * AC-DOC-006-01-03: the certificate of origin is generated from the client template, or, where an
 * authority issues it, its reference is recorded and the scan attached.
 */
export async function certificateOfOriginAsync({
  orderId, issuedByAuthority = false, reference = null, issuingBody = null, issueDate = null,
  scan = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXPORT_SET_EDIT, customer)) return denied(EXPORT_SET_EDIT);
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const set = await setForAsync(order.id, storeId);
  if (issuedByAuthority !== true) {
    const generated = await generateAsync({
      documentType: 'CertificateOfOrigin',
      orderId: order.id,
      entityType: 'Order',
      entityId: order.id,
      storeId,
      actor: customer?.email ?? 'export staff',
    });
    await setRepo().updateAsync({
      ...set,
      documents: {
        ...set.documents,
        CertificateOfOrigin: {
          documentRecordId: generated.documentRecordId ?? null,
          producedOnUtc: now(),
          fromClientTemplate: true,
        },
      },
    });
    return {
      ok: generated.ok === true,
      document: generated,
      fromClientTemplate: true,
      label: DOC_LIB_LABEL,
    };
  }
  if (!reference || !issuingBody || !issueDate) {
    return {
      ok: false,
      message: 'an authority certificate carries its reference number, the issuing body and the issue date',
      nothingChanged: true,
    };
  }
  let attached = null;
  if (scan) {
    attached = await storeDocumentAsync({
      documentType: 'CertificateOfOrigin',
      number: reference,
      entityType: 'Order',
      entityId: order.id,
      customerId: order.customerId ?? null,
      retentionClass: 'export-document',
      owner: 'PRD-DOC-006',
      actor: customer?.email ?? 'export staff',
      format: String(scan.fileName ?? 'scan.pdf').split('.').pop().toUpperCase(),
      bytes: scan.bytes ?? Buffer.from('scan', 'utf8'),
      fileName: scan.fileName ?? 'certificate-of-origin.pdf',
      storeId,
      customer,
      system: true,
    });
  }
  await setRepo().updateAsync({
    ...set,
    documents: {
      ...set.documents,
      CertificateOfOrigin: {
        reference,
        issuingBody,
        issueDate,
        documentRecordId: attached?.record?.id ?? null,
        recordedOnUtc: now(),
        issuedByAuthority: true,
      },
    },
  });
  return {
    ok: true,
    recorded: { reference, issuingBody, issueDate },
    scanAttached: attached?.ok === true,
    issuedByTheProduct: false,
    label: DOC_LIB_LABEL,
  };
}

/**
 * AC-DOC-006-01-04: the phytosanitary certificate is always the authority's; the product records
 * its reference and keeps the scan.
 */
export async function recordPhytosanitaryAsync({
  orderId, reference, issuingAuthority, issueDate, scan = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXPORT_SET_EDIT, customer)) return denied(EXPORT_SET_EDIT);
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  if (!reference || !issuingAuthority || !issueDate) {
    return {
      ok: false,
      message: 'the certificate carries its reference number, the issuing authority and the issue date',
      nothingChanged: true,
    };
  }
  let attached = null;
  if (scan) {
    attached = await storeDocumentAsync({
      documentType: 'PhytosanitaryCertificate',
      number: reference,
      entityType: 'Order',
      entityId: order.id,
      customerId: order.customerId ?? null,
      retentionClass: 'export-document',
      owner: 'PRD-DOC-006',
      actor: customer?.email ?? 'export staff',
      format: String(scan.fileName ?? 'scan.pdf').split('.').pop().toUpperCase(),
      bytes: scan.bytes ?? Buffer.from('scan', 'utf8'),
      fileName: scan.fileName ?? 'phytosanitary-certificate.pdf',
      storeId,
      customer,
      system: true,
    });
  }
  const set = await setForAsync(order.id, storeId);
  await setRepo().updateAsync({
    ...set,
    documents: {
      ...set.documents,
      PhytosanitaryCertificate: {
        reference,
        issuingAuthority,
        issueDate,
        documentRecordId: attached?.record?.id ?? null,
        recordedOnUtc: now(),
      },
    },
  });
  return {
    ok: true,
    recorded: { reference, issuingAuthority, issueDate },
    scanAttached: attached?.ok === true,
    issuedByTheProduct: false,
    label: DOC_LIB_LABEL,
  };
}

/** AC-DOC-006-01-05: what the set is still missing. */
export async function exportSetAsync({ orderId, storeId = 1 }) {
  const set = await setRepo().getOneAsync((s) => Number(s.orderId) === Number(orderId));
  const held = set?.documents ?? {};
  const missing = SET_DOCUMENTS.filter((name) => !held[name]);
  return {
    ok: true,
    orderId: Number(orderId),
    documents: SET_DOCUMENTS.map((name) => ({
      name, present: Boolean(held[name]), detail: held[name] ?? null,
    })),
    missing,
    complete: missing.length === 0,
    messageKey: missing.length === 0 ? null : 'Doc.ExportSetIncomplete',
    message: missing.length === 0
      ? null
      : resource('Doc.ExportSetIncomplete').replace('{0}', missing.join(', ')),
    label: DOC_LIB_LABEL,
  };
}

export const exportSetsAsync = ({ storeId = 1 } = {}) => setRepo()
  .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId));
