// PRD-LOG-012 Proof of delivery record: what was handed over, to whom, when, by whom and with
// what proof - and the rule that a delivery is not recorded without the proof its service level
// asks for.
//
// BR-LOG-080: each service level has a set of accepted proof methods (signature, OTP, QR scan,
// courier confirmation, staff confirmation); DeliverAsync is called only after a POD record of an
// accepted method exists for the shipment.
// BR-LOG-081: a home-delivery OTP is valid only for its shipment, is single-use and is locked
// after the configured number of wrong attempts. Pickup codes and QR codes are PRD-CHK-012's:
// LOG calls IC-CHK-09 Verify inside the shipment lock and acts only on Valid, and calls MarkUsed
// after the delivery is recorded.
// BR-LOG-082: media arrive through IC-ADM-08 CheckUpload for the LOG upload context
// "proof-of-delivery media", and LOG keeps no type or size check of its own; the media are
// readable only by holders of Logistics.Core.ProofOfDelivery.View (IC-SEC-05).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { withLockAsync, lockKey } from '../../../core/locker.js';
import { processShipmentActionAsync } from '../../product-chk/services/validation.js';
import { verifyAsync as verifyPickupCodeAsync, markUsedAsync } from '../../product-chk/services/pickup-code.js';
import { checkUploadAsync, registerUploadContextAsync } from '../../product-adm/services/uploads.js';
import { SHIPPING_PERMISSION } from './coverage.js';

const podRepo = () => repository('ProofOfDelivery');
const methodRepo = () => repository('ServiceLevelProofMethod');
const otpRepo = () => repository('DeliveryOtp');
const now = () => new Date().toISOString();

export const PROOF_METHODS = ['signature', 'otp', 'qr scan', 'courier confirmation', 'staff confirmation'];
export const POD_VIEW_PERMISSION = 'Logistics.Core.ProofOfDelivery.View';
export const MEDIA_CONTEXT = 'proof-of-delivery media';
export const EVIDENCE_CONTEXT = 'delivery exception evidence';

/* ============================================ the accepted methods ============ */

/** AC-LOG-012-02-03: the proof methods of one service level, audited when changed. */
export async function saveProofMethodsAsync({
  shippingMethodId, methods = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)) {
    return {
      ok: false,
      denied: true,
      permission: SHIPPING_PERMISSION,
      message: `Access denied: ${SHIPPING_PERMISSION} is required.`,
      nothingChanged: true,
    };
  }
  const outside = methods.filter((m) => !PROOF_METHODS.includes(m));
  if (outside.length > 0) {
    return {
      ok: false,
      message: `${outside.join(', ')} is not a proof method`,
      methods: PROOF_METHODS,
      nothingChanged: true,
    };
  }
  const existing = await methodRepo()
    .getOneAsync((r) => Number(r.shippingMethodId) === Number(shippingMethodId));
  const row = { shippingMethodId: Number(shippingMethodId), methods, storeId: Number(storeId) };
  const saved = existing
    ? await methodRepo().updateAsync({ ...existing, ...row })
    : await methodRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-LOG-002',
    area: 'LOG',
    feature: 'PRD-LOG-012',
    entity: 'ServiceLevelProofMethod',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing ? { methods: existing.methods } : null,
    after: { methods: saved.methods, from: saved.createdOnUtc ?? now() },
  });
  return {
    ok: true,
    proofMethods: saved,
    appliesTo: 'shipments created after this change',
    changedOnUtc: now(),
  };
}

export const proofMethodsAsync = ({ shippingMethodId = null, storeId = 1 } = {}) => methodRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (shippingMethodId === null || Number(r.shippingMethodId) === Number(shippingMethodId)));

/** The methods a shipment's service level asks for, from the order's chosen level. */
async function requiredMethodsAsync({ shipment, storeId = 1 }) {
  const quote = await repository('OrderDeliveryQuote')
    .getOneAsync((q) => Number(q.orderId) === Number(shipment.orderId));
  const shippingMethodId = quote?.shippingMethodId ?? null;
  if (shippingMethodId === null) return { methods: [], shippingMethodId: null };
  const rows = await proofMethodsAsync({ shippingMethodId, storeId });
  const row = rows[0] ?? null;
  // a row saved after the shipment was created does not apply to it (AC-LOG-012-02-03)
  if (row && shipment.createdOnUtc && row.createdOnUtc
    && new Date(row.createdOnUtc) > new Date(shipment.createdOnUtc)) {
    return { methods: [], shippingMethodId, laterThanTheShipment: true };
  }
  return { methods: row?.methods ?? [], shippingMethodId };
}

/* ============================================ the record ===================== */

/**
 * AC-LOG-012-01-01, 01-02 and 01-04: one proof-of-delivery record, with its media checked
 * through IC-ADM-08 before they are stored, and the module event other modules consume.
 */
export async function recordProofAsync({
  shipmentId, method, recipientName = null, latitude = null, longitude = null,
  collectedCodAmount = null, capturedBy = null, deviceId = null, receivedOnUtc = null,
  media = [], customer = null, storeId = 1, skipDeliver = false, alreadyLocked = false,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment', nothingChanged: true };
  if (!PROOF_METHODS.includes(method)) {
    return {
      ok: false, message: `${method} is not a proof method`, methods: PROOF_METHODS, nothingChanged: true,
    };
  }
  const order = await repository('Order').getByIdAsync(Number(shipment.orderId));

  // BR-LOG-082: every file is checked by the ADM-008 host for the LOG context before it is kept
  const stored = [];
  const refused = [];
  for (const file of media) {
    // eslint-disable-next-line no-await-in-loop
    const checked = await checkUploadAsync({
      contextCode: MEDIA_CONTEXT,
      fileName: file.fileName,
      contentType: file.contentType ?? null,
      bytes: file.bytes ?? Buffer.alloc(0),
      actor: capturedBy ?? customer?.email ?? 'courier',
    });
    if (checked.ok !== true) {
      refused.push({ fileName: file.fileName, messageKey: checked.messageKey ?? null, message: checked.message });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      fileName: file.fileName,
      contentType: file.contentType ?? null,
      size: (file.bytes ?? Buffer.alloc(0)).length,
      context: MEDIA_CONTEXT,
      createdOnUtc: now(),
    });
    stored.push(download.id);
  }

  const record = await podRepo().insertAsync({
    shipmentId: Number(shipmentId),
    orderId: Number(shipment.orderId),
    orderNumber: order?.orderNumber ?? null,
    method,
    capturedOnUtc: now(),
    receivedOnUtc: receivedOnUtc ?? now(),
    latitude,
    longitude,
    recipientName,
    collectedCodAmount: collectedCodAmount === null ? null : Number(collectedCodAmount),
    capturedBy: capturedBy ?? customer?.email ?? null,
    deviceId,
    mediaDownloadIds: stored,
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-LOG-005',
    area: 'LOG',
    feature: 'PRD-LOG-012',
    entity: 'ProofOfDelivery',
    entityId: record.id,
    actor: record.capturedBy,
    storeId,
    after: {
      method, capturedOnUtc: record.capturedOnUtc, deviceId, result: 'stored',
    },
  });
  // IC-LOG-05: the module event; consumers only enqueue work
  await publishAsync('ProofOfDeliveryRecorded', {
    orderId: Number(shipment.orderId), shipmentId: Number(shipmentId), recordId: record.id,
  });

  let delivered = null;
  if (skipDeliver !== true) {
    delivered = await deliverWithProofAsync({
      shipmentId, actor: record.capturedBy, customer, storeId, alreadyLocked,
    });
  }
  return {
    ok: true,
    record,
    media: { stored, refused },
    event: 'ProofOfDeliveryRecorded',
    contract: 'IC-LOG-05',
    delivered,
  };
}

/**
 * AC-LOG-012-02-01: DeliverAsync is called only when a proof record of an accepted method exists
 * for the shipment; otherwise the shipment stays undelivered and staff see Log.PodRequired.
 */
export async function deliverWithProofAsync({
  shipmentId, actor = null, customer = null, storeId = 1, alreadyLocked = false,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const { methods } = await requiredMethodsAsync({ shipment, storeId });
  const records = await podRepo().getAllAsync((r) => Number(r.shipmentId) === Number(shipmentId));
  const accepted = methods.length === 0
    ? records.length > 0
    : records.some((r) => methods.includes(r.method));
  if (!accepted) {
    return {
      ok: false,
      messageKey: 'Log.PodRequired',
      message: resource('Log.PodRequired'),
      required: methods,
      held: records.map((r) => r.method),
      deliverAsyncCalled: false,
      rule: 'BR-LOG-080',
    };
  }
  const processed = await processShipmentActionAsync({
    action: 'Deliver', shipmentId, actor: actor ?? customer?.email ?? null, storeId, alreadyLocked,
  });
  return { ...processed, proofAccepted: true, rule: 'BR-LOG-080' };
}

/** AC-LOG-012-02-02 and BR-LOG-160: the filter on the native "Set as delivered" action. */
export function registerDeliveredFilter() {
  return registerProvider('BR-LOG-160 action filter', {
    area: 'LOG',
    feature: 'PRD-LOG-012',
    name: 'the action filter on the native set-as-delivered action',
    kind: 'action-filter',
    fn: async ({ action, shipmentId = null, storeId = 1 }) => {
      if (!['SetAsDelivered', 'SetAsDeliveredSelected'].includes(action)) return { allowed: true };
      const ids = Array.isArray(shipmentId) ? shipmentId : [shipmentId];
      for (const id of ids) {
        // eslint-disable-next-line no-await-in-loop
        const shipment = await repository('Shipment').getByIdAsync(Number(id));
        if (!shipment) continue;
        // eslint-disable-next-line no-await-in-loop
        const { methods } = await requiredMethodsAsync({ shipment, storeId });
        if (methods.length === 0) continue;
        // eslint-disable-next-line no-await-in-loop
        const records = await podRepo().getAllAsync((r) => Number(r.shipmentId) === Number(id));
        if (!records.some((r) => methods.includes(r.method))) {
          return {
            allowed: false,
            messageKey: 'Log.PodRequired',
            message: resource('Log.PodRequired'),
            shipmentId: Number(id),
            required: methods,
            rule: 'BR-LOG-160',
          };
        }
      }
      return { allowed: true };
    },
  });
}

/* ============================================ the hand-over at an outlet ====== */

/**
 * AC-LOG-012-03-01 and 03-02: the collection at an outlet. Inside the shipment lock the pickup
 * code is checked through IC-CHK-09, the proof is stored, the delivery is recorded and only then
 * the code is marked used.
 */
export async function handOverAtOutletAsync({
  shipmentId, code, pickupPointId = null, recipientName = null, collectedCodAmount = null,
  media = [], customer = null, actor = null, storeId = 1,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const who = actor ?? customer?.email ?? 'outlet staff';
  return withLockAsync(lockKey.shipment(shipment.id), async () => {
    const verdict = await verifyPickupCodeAsync({
      orderNumber: order.orderNumber,
      code,
      pickupPointId: pickupPointId ?? order.pickupPointId ?? null,
      verifiedBy: who,
      storeId,
    });
    if (verdict.ok !== true) {
      await auditAsync({
        event: 'AUD-LOG-005',
        area: 'LOG',
        feature: 'PRD-LOG-012',
        entity: 'Shipment',
        entityId: shipment.id,
        actor: who,
        storeId,
        outcome: 'rejected',
        after: { result: verdict.verdict, messageKey: verdict.messageKey },
      });
      return {
        ok: false,
        verdict: verdict.verdict,
        messageKey: verdict.messageKey,
        message: verdict.message,
        nothingHandedOver: true,
        proofStored: false,
        attemptsCountedBy: 'PRD-CHK-012',
      };
    }
    // BR-LOG-111 (PRD-LOG-017): a parcel that has run past its free storage days is handed over
    // once the holding charge is paid with a receipt or waived with a reason. A parcel with no
    // charge answers "allowed", so an ordinary collection is unaffected.
    const { handOverCheckAsync } = await import('./holding.js');
    const charge = await handOverCheckAsync({ shipmentId, storeId });
    if (charge.allowed === false) {
      return {
        ok: false,
        verdict: 'Valid',
        heldForCharge: true,
        accrued: charge.accrued,
        message: charge.shownToStaff,
        reason: charge.reason,
        nothingHandedOver: true,
        label: charge.label,
        rule: 'BR-LOG-111',
      };
    }
    const recorded = await recordProofAsync({
      shipmentId,
      method: 'qr scan',
      recipientName,
      collectedCodAmount,
      capturedBy: who,
      media,
      customer,
      storeId,
      // this step already holds the shipment lock, and IC-CHK-09 ran inside it
      alreadyLocked: true,
    });
    if (recorded.ok !== true) return recorded;
    const used = await markUsedAsync({ orderNumber: order.orderNumber, verifiedBy: who, storeId });
    return {
      ...recorded,
      verdict: 'Valid',
      codeMarkedUsed: used?.ok !== false,
      order: 'verify, store the proof, record the delivery, then mark the code used',
      lockKey: lockKey.shipment(shipment.id),
      rule: 'BR-LOG-001',
    };
  });
}

/* ============================================ the home-delivery OTP =========== */

/** BR-LOG-081: an OTP for one shipment, single-use, locked after the configured attempts. */
export async function issueDeliveryOtpAsync({ shipmentId, storeId = 1 }) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const existing = await otpRepo().getOneAsync((r) => Number(r.shipmentId) === Number(shipmentId));
  const row = {
    shipmentId: Number(shipmentId),
    code,
    status: 'Issued',
    failedAttempts: 0,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await otpRepo().updateAsync({ ...existing, ...row })
    : await otpRepo().insertAsync({ ...row, issuedOnUtc: now() });
  return { ok: true, otp: { id: saved.id, shipmentId: saved.shipmentId }, code };
}

export async function verifyDeliveryOtpAsync({
  shipmentId, code, actor = null, storeId = 1,
}) {
  const row = await otpRepo().getOneAsync((r) => Number(r.shipmentId) === Number(shipmentId));
  if (!row) {
    return {
      ok: false, verdict: 'Invalid', messageKey: 'Log.CodeInvalid', message: resource('Log.CodeInvalid'),
    };
  }
  const limit = await getSettingAsync('log.otpattemptlimit', storeId);
  const stated = limit !== undefined && limit !== null;
  if (row.status === 'Locked') {
    return {
      ok: false,
      verdict: 'Locked',
      messageKey: 'Log.CodeInvalid',
      message: resource('Log.CodeInvalid'),
      locked: true,
      failedAttempts: row.failedAttempts,
      limitStated: stated,
      setting: 'log.otpattemptlimit',
    };
  }
  if (row.status === 'Used') {
    return {
      ok: false, verdict: 'Used', messageKey: 'Log.CodeInvalid', message: resource('Log.CodeInvalid'),
    };
  }
  if (String(row.code) !== String(code)) {
    const failedAttempts = Number(row.failedAttempts ?? 0) + 1;
    const locked = stated && failedAttempts >= Number(limit);
    const saved = await otpRepo().updateAsync({
      ...row, failedAttempts, status: locked ? 'Locked' : row.status,
    });
    await auditAsync({
      event: 'AUD-LOG-005',
      area: 'LOG',
      feature: 'PRD-LOG-012',
      entity: 'Shipment',
      entityId: Number(shipmentId),
      actor,
      storeId,
      outcome: 'rejected',
      after: { result: 'wrong OTP', failedAttempts, locked },
    });
    return {
      ok: false,
      verdict: locked ? 'Locked' : 'Invalid',
      messageKey: 'Log.CodeInvalid',
      message: resource('Log.CodeInvalid'),
      failedAttempts: saved.failedAttempts,
      locked,
      limitStated: stated,
      setting: 'log.otpattemptlimit',
      note: stated
        ? null
        : 'the number of attempts before the shipment is locked is a setting with no value stated',
    };
  }
  await otpRepo().updateAsync({ ...row, status: 'Used', usedOnUtc: now() });
  return { ok: true, verdict: 'Valid', singleUse: true };
}

/* ============================================ what the order page shows ======= */

/**
 * AC-LOG-012-01-03: the summary everyone sees, and the media, signature and coordinates only for
 * holders of Logistics.Core.ProofOfDelivery.View.
 */
export async function proofSummaryAsync({ shipmentId = null, orderId = null, customer = null }) {
  const rows = await podRepo().getAllAsync((r) => (shipmentId === null
    || Number(r.shipmentId) === Number(shipmentId))
    && (orderId === null || Number(r.orderId) === Number(orderId)));
  const maySee = await authorizeAsync(POD_VIEW_PERMISSION, customer);
  return {
    ok: true,
    maySeeMedia: maySee,
    records: rows.map((r) => (maySee
      ? {
        id: r.id,
        method: r.method,
        capturedOnUtc: r.capturedOnUtc,
        recipientName: r.recipientName,
        latitude: r.latitude,
        longitude: r.longitude,
        mediaDownloadIds: r.mediaDownloadIds ?? [],
        capturedBy: r.capturedBy,
        deviceId: r.deviceId,
        collectedCodAmount: r.collectedCodAmount,
      }
      : {
        id: r.id,
        method: r.method,
        capturedOnUtc: r.capturedOnUtc,
        hidden: ['signature', 'photo', 'coordinates', 'recipient name'],
      })),
    permission: POD_VIEW_PERMISSION,
  };
}

/** BR-LOG-082: the LOG upload contexts and the download rule that guards their media. */
export async function registerProofUploadsAsync() {
  for (const code of [MEDIA_CONTEXT, EVIDENCE_CONTEXT]) {
    // eslint-disable-next-line no-await-in-loop
    await registerUploadContextAsync({
      code,
      owningFeature: code === MEDIA_CONTEXT ? 'PRD-LOG-012' : 'PRD-LOG-013',
      coveredActions: [],
      ownEndpoint: true,
      allowedExtensions: ['jpg', 'jpeg', 'png', 'pdf', 'mp4'],
      maxSizeKb: 8192,
      scanEnabled: true,
      failMode: 'reject',
    });
  }
  // IC-SEC-05: the media of a proof record are readable only with the POD permission
  registerProvider('IC-SEC-05', {
    area: 'LOG',
    feature: 'PRD-LOG-012',
    name: 'proof-of-delivery media',
    fn: async ({ downloadId, customer }) => {
      const rows = await podRepo().getAllAsync((r) => (r.mediaDownloadIds ?? [])
        .map(Number).includes(Number(downloadId)));
      if (rows.length === 0) return { claimed: false };
      return {
        claimed: true,
        allowed: await authorizeAsync(POD_VIEW_PERMISSION, customer),
        permission: POD_VIEW_PERMISSION,
      };
    },
  });
  return { contexts: [MEDIA_CONTEXT, EVIDENCE_CONTEXT], rule: 'BR-LOG-082' };
}

export const proofRecordsAsync = ({ shipmentId = null, orderId = null } = {}) => podRepo()
  .getAllAsync((r) => (shipmentId === null || Number(r.shipmentId) === Number(shipmentId))
    && (orderId === null || Number(r.orderId) === Number(orderId)));
