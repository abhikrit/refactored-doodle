// PRD-LOG-013 Delivery exceptions, and PRD-LOG-014 the cash a courier collects on delivery.
//
// BR-LOG-090: the reason codes are a configurable list whose initial values come from the source
// (unreachable, not at home, address issue, refused; incident types lost, damaged, delayed).
// After the configured maximum of failed attempts the action is return to sender, and an
// exception open beyond the threshold for its type is escalated.
// BR-LOG-100: a collected amount belongs to the courier's open remittance for the delivery run;
// expected is the sum of the collected amounts of the run, and PAY-008 marks the order paid from
// the same confirmation - LOG records no payment of its own.
// BR-LOG-082: evidence files go through IC-ADM-08 CheckUpload for the LOG upload context
// "delivery exception evidence".
// BR-LOG-180: every notice goes out as a PRD-TRK-005 event code; LOG sends nothing itself.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { publishAsync } from '../../../core/events.js';
import { checkUploadAsync } from '../../product-adm/services/uploads.js';
import { isServiceableAsync } from './coverage.js';
import { EVIDENCE_CONTEXT } from './proof.js';

const exceptionRepo = () => repository('DeliveryException');
const remittanceRepo = () => repository('CodRemittance');
const now = () => new Date().toISOString();

export const EXCEPTION_PERMISSION = 'Logistics.Core.Exceptions.CreateEditDelete';
export const CASH_PERMISSION = 'Logistics.Core.CashReconciliation.CreateEditDelete';
/** The initial list the source states; a client may configure its own (BR-LOG-090). */
export const REASON_CODES = ['unreachable', 'not at home', 'address issue', 'refused'];
export const INCIDENT_TYPES = ['lost', 'damaged', 'delayed'];
export const EXCEPTION_STATE = {
  Open: 'Open', Escalated: 'Escalated', Resolved: 'Resolved',
};
export const OUTCOME = {
  Redelivered: 'Redelivered',
  ReturnedToSender: 'ReturnedToSender',
  Lost: 'Lost',
  Damaged: 'Damaged',
};
export const REMITTANCE_STATE = {
  Expected: 'Expected', Reconciled: 'Reconciled', Discrepancy: 'Discrepancy', Resolved: 'Resolved',
};

const denied = (permission) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingChanged: true,
});

export async function reasonCodesAsync(storeId = 1) {
  const configured = await getSettingAsync('log.deliveryexceptionreasoncodes', storeId);
  return {
    codes: Array.isArray(configured) && configured.length > 0 ? configured : REASON_CODES,
    stated: Array.isArray(configured) && configured.length > 0,
    initialFromSource: REASON_CODES,
    setting: 'log.deliveryexceptionreasoncodes',
  };
}

/* ============================================ the failed attempt ============== */

/**
 * AC-LOG-013-01-01 and 01-02: a failed delivery attempt. The attempt is counted on the
 * exception, the buyer is told through the messaging engine, and after the configured maximum the
 * action becomes return to sender.
 */
export async function recordFailedAttemptAsync({
  shipmentId, reasonCode, note = null, actor = null, customer = null, storeId = 1,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment', nothingChanged: true };
  const { codes } = await reasonCodesAsync(storeId);
  if (!codes.includes(reasonCode)) {
    return {
      ok: false, message: `${reasonCode} is not a reason code`, codes, nothingChanged: true,
    };
  }
  const existing = (await exceptionRepo().getAllAsync((e) => Number(e.shipmentId) === Number(shipmentId)
    && e.status !== EXCEPTION_STATE.Resolved))[0] ?? null;
  const attempts = Number(existing?.attempts ?? 0) + 1;
  const maximum = await getSettingAsync('log.maximumdeliveryattempts', storeId);
  const maximumStated = maximum !== undefined && maximum !== null;
  const returnToSender = maximumStated && attempts >= Number(maximum);
  const row = {
    shipmentId: Number(shipmentId),
    orderId: Number(shipment.orderId),
    type: 'failed attempt',
    reasonCode,
    attempts,
    status: EXCEPTION_STATE.Open,
    action: returnToSender ? 'return to sender' : 'redelivery offered',
    note,
    openedOnUtc: existing?.openedOnUtc ?? now(),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await exceptionRepo().updateAsync({ ...existing, ...row })
    : await exceptionRepo().insertAsync({ ...row, evidence: [] });
  await auditAsync({
    event: 'AUD-LOG-006',
    area: 'LOG',
    feature: 'PRD-LOG-013',
    entity: 'DeliveryException',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? null,
    storeId,
    after: {
      status: saved.status, action: saved.action, attempts, reasonCode,
    },
  });
  // AC-LOG-013-01-01: the attempt-failed event belongs to the PRD-TRK-002 hub, and PRD-TRK-012
  // notifies the buyer from it with the reason. LOG records the event and sends nothing itself.
  const { submitEventsAsync, ensureHubInstalledAsync } = await import('../../product-trk/services/event-hub.js');
  await ensureHubInstalledAsync();
  const recorded = await submitEventsAsync({
    sourceCode: 'manual',
    credentials: (await repository('TrackingSource')
      .getOneAsync((s) => s.code === 'manual'))?.credentialsRef ?? null,
    events: [{
      reference: shipment.trackingNumber,
      code: 'ATTEMPT_FAILED',
      reasonCode,
      occurredOnUtc: now(),
      note,
    }],
    actor: actor ?? customer?.email ?? 'courier',
  }).catch((err) => ({ ok: false, reason: err.message }));
  return {
    ok: true,
    exception: saved,
    attempts,
    returnToSender,
    maximumStated,
    maximumSetting: 'log.maximumdeliveryattempts',
    reschedulingOffered: !returnToSender,
    trackingEvent: {
      recorded: recorded?.ok === true,
      code: 'ATTEMPT_FAILED',
      hub: 'PRD-TRK-002',
      buyerNotifiedBy: 'PRD-TRK-012',
    },
    rule: 'BR-LOG-090',
  };
}

/* ============================================ the buyer's own choice ========== */

/**
 * AC-LOG-013-02-01 and 02-02: the buyer chooses a new date, or corrects the address, which is
 * re-checked for serviceability and audited.
 */
export async function rescheduleAsync({
  exceptionId, newDate = null, newAddress = null, customer = null, storeId = 1,
}) {
  const exception = await exceptionRepo().getByIdAsync(Number(exceptionId));
  if (!exception) return { ok: false, message: 'no such exception', nothingChanged: true };
  if (exception.status === EXCEPTION_STATE.Resolved) {
    return { ok: false, message: 'this exception is closed', nothingChanged: true };
  }
  if (exception.action === 'return to sender') {
    return {
      ok: false,
      message: 'no further redelivery is offered for this shipment',
      nothingChanged: true,
      rule: 'BR-LOG-090',
    };
  }
  const order = await repository('Order').getByIdAsync(Number(exception.orderId));
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  if (customer?.id && Number(order.customerId) !== Number(customer.id)
    && !await authorizeAsync(EXCEPTION_PERMISSION, customer)) {
    return { ok: false, message: 'that order belongs to another customer', nothingChanged: true };
  }
  if (newAddress) {
    const serviceable = await isServiceableAsync({
      address: newAddress, vendorIds: order.vendorId ? [order.vendorId] : [], storeId,
    });
    if (serviceable.serviceable !== true) {
      return {
        ok: false,
        messageKey: serviceable.messageKey,
        message: serviceable.reason,
        nothingChanged: true,
        rule: 'BR-LOG-020',
      };
    }
    const before = order.shippingAddress ?? null;
    // the order keeps a copy of the address, which is updated through the address service
    await repository('Order').updateAsync({ ...order, shippingAddress: newAddress });
    await auditAsync({
      event: 'AUD-LOG-008',
      area: 'LOG',
      feature: 'PRD-LOG-013',
      entity: 'Order',
      entityId: order.id,
      actor: customer?.email ?? null,
      storeId,
      before: { shippingAddress: before },
      after: { shippingAddress: newAddress, exceptionId: Number(exceptionId) },
    });
  }
  const saved = await exceptionRepo().updateAsync({
    ...exception,
    action: 'redelivery booked',
    redeliveryDate: newDate ?? exception.redeliveryDate ?? null,
    addressChanged: Boolean(newAddress),
  });
  // the redelivery task itself is a LOG-008 task for the same order
  const { allocateOrderAsync } = await import('./fulfilment.js');
  const task = await allocateOrderAsync({ orderId: order.id, trigger: 'paid', storeId });
  let feeChecked = null;
  if (newAddress) {
    const { quoteFeeAsync } = await import('./fees.js');
    const quote = await repository('OrderDeliveryQuote')
      .getOneAsync((q) => Number(q.orderId) === Number(order.id));
    feeChecked = await quoteFeeAsync({
      shippingMethodId: quote?.shippingMethodId ?? 0, address: newAddress, storeId,
    });
  }
  return {
    ok: true,
    exception: saved,
    redeliveryTask: task.tasks?.[0] ?? null,
    addressChanged: Boolean(newAddress),
    feeRechecked: feeChecked === null ? null : {
      offered: feeChecked.offered === true, fee: feeChecked.fee ?? null,
    },
    rule: 'BR-LOG-110',
  };
}

/* ============================================ return to sender =============== */

/** AC-LOG-013-01-03: the return leg, the outcome and the module event. */
export async function returnToSenderAsync({
  exceptionId, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXCEPTION_PERMISSION, customer)) return denied(EXCEPTION_PERMISSION);
  const exception = await exceptionRepo().getByIdAsync(Number(exceptionId));
  if (!exception) return { ok: false, message: 'no such exception', nothingChanged: true };
  const shipment = await repository('Shipment').getByIdAsync(Number(exception.shipmentId));
  const returnLeg = await repository('Shipment').insertAsync({
    orderId: exception.orderId,
    orderNumber: shipment?.orderNumber ?? null,
    trackingNumber: `RET-${exception.shipmentId}`,
    carrier: shipment?.carrier ?? null,
    items: shipment?.items ?? [],
    returnLegOf: Number(exception.shipmentId),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const saved = await exceptionRepo().updateAsync({
    ...exception,
    status: EXCEPTION_STATE.Resolved,
    outcome: OUTCOME.ReturnedToSender,
    resolvedOnUtc: now(),
    returnShipmentId: returnLeg.id,
  });
  await auditAsync({
    event: 'AUD-LOG-006',
    area: 'LOG',
    feature: 'PRD-LOG-013',
    entity: 'DeliveryException',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? null,
    storeId,
    before: { status: exception.status, outcome: exception.outcome ?? null },
    after: { status: saved.status, outcome: saved.outcome },
  });
  await publishAsync('DeliveryOutcomeRecorded', {
    orderId: Number(exception.orderId),
    shipmentId: Number(exception.shipmentId),
    outcome: OUTCOME.ReturnedToSender,
  });
  return {
    ok: true,
    exception: saved,
    returnLeg,
    event: 'DeliveryOutcomeRecorded',
    contract: 'IC-LOG-05',
  };
}

/* ============================================ incidents and escalation ======== */

/** AC-LOG-013-03-01: an incident of type lost, damaged or delayed, with its evidence. */
export async function recordIncidentAsync({
  shipmentId, type, note = null, evidence = [], customer = null, actor = null, storeId = 1,
  system = false,
}) {
  // A scheduled task has no signed-in user, so it opens an incident as the system; every path a
  // person can reach still carries the permission (the task itself is started by the scheduler).
  if (!system && !await authorizeAsync(EXCEPTION_PERMISSION, customer)) {
    return denied(EXCEPTION_PERMISSION);
  }
  if (!INCIDENT_TYPES.includes(type)) {
    return {
      ok: false, message: `${type} is not an incident type`, types: INCIDENT_TYPES, nothingChanged: true,
    };
  }
  const stored = [];
  const refused = [];
  for (const file of evidence) {
    // eslint-disable-next-line no-await-in-loop
    const checked = await checkUploadAsync({
      contextCode: EVIDENCE_CONTEXT,
      fileName: file.fileName,
      contentType: file.contentType ?? null,
      bytes: file.bytes ?? Buffer.alloc(0),
      actor: actor ?? customer?.email ?? 'logistics',
    });
    if (checked.ok !== true) {
      refused.push({ fileName: file.fileName, messageKey: checked.messageKey ?? null });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      fileName: file.fileName,
      contentType: file.contentType ?? null,
      size: (file.bytes ?? Buffer.alloc(0)).length,
      context: EVIDENCE_CONTEXT,
      createdOnUtc: now(),
    });
    stored.push(download.id);
  }
  const saved = await exceptionRepo().insertAsync({
    shipmentId: Number(shipmentId),
    orderId: Number((await repository('Shipment').getByIdAsync(Number(shipmentId)))?.orderId ?? 0),
    type,
    reasonCode: null,
    attempts: 0,
    status: EXCEPTION_STATE.Open,
    action: 'under investigation',
    note,
    evidence: stored,
    openedOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-LOG-006',
    area: 'LOG',
    feature: 'PRD-LOG-013',
    entity: 'DeliveryException',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? null,
    storeId,
    after: { status: saved.status, type, evidence: stored.length },
  });
  return {
    ok: true, exception: saved, evidence: { stored, refused }, rule: 'BR-LOG-082',
  };
}

/** AC-LOG-013-03-02: the escalation task. */
export async function runEscalationTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const open = await exceptionRepo().getAllAsync((e) => e.status === EXCEPTION_STATE.Open
    && Number(e.storeId ?? storeId) === Number(storeId));
  const escalated = [];
  const thresholds = {};
  for (const exception of open) {
    const key = `log.escalationhours.${String(exception.type ?? 'failed attempt').replace(/\s+/g, '')}`;
    // eslint-disable-next-line no-await-in-loop
    const hours = await getSettingAsync(key, storeId);
    thresholds[key] = hours ?? null;
    if (hours === undefined || hours === null) continue;
    const openedFor = (when - new Date(exception.openedOnUtc)) / (60 * 60 * 1000);
    if (openedFor < Number(hours)) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await exceptionRepo().updateAsync({
      ...exception, status: EXCEPTION_STATE.Escalated, escalatedOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-LOG-006',
      area: 'LOG',
      feature: 'PRD-LOG-013',
      entity: 'DeliveryException',
      entityId: saved.id,
      actor: 'the escalation task',
      storeId,
      before: { status: EXCEPTION_STATE.Open },
      after: { status: EXCEPTION_STATE.Escalated, afterHours: Number(hours) },
    });
    escalated.push(saved);
  }
  return {
    ok: true,
    escalated: escalated.length,
    exceptions: escalated,
    thresholds,
    thresholdsStated: Object.values(thresholds).some((v) => v !== null),
    eventCode: 'Log.ExceptionEscalated',
    sentThrough: 'PRD-TRK-005 (BR-LOG-180)',
  };
}

/** AC-LOG-013-03-03: the outcome of an escalated exception. */
export async function resolveExceptionAsync({
  exceptionId, outcome, note = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXCEPTION_PERMISSION, customer)) return denied(EXCEPTION_PERMISSION);
  if (!Object.values(OUTCOME).includes(outcome)) {
    return {
      ok: false, message: `${outcome} is not an outcome`, outcomes: Object.values(OUTCOME), nothingChanged: true,
    };
  }
  const exception = await exceptionRepo().getByIdAsync(Number(exceptionId));
  if (!exception) return { ok: false, message: 'no such exception', nothingChanged: true };
  const saved = await exceptionRepo().updateAsync({
    ...exception,
    status: EXCEPTION_STATE.Resolved,
    outcome,
    note: note ?? exception.note,
    resolvedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-LOG-006',
    area: 'LOG',
    feature: 'PRD-LOG-013',
    entity: 'DeliveryException',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? null,
    storeId,
    before: { status: exception.status, outcome: exception.outcome ?? null },
    after: { status: saved.status, outcome, note: saved.note },
  });
  let published = false;
  if ([OUTCOME.Lost, OUTCOME.Damaged, OUTCOME.ReturnedToSender].includes(outcome)) {
    await publishAsync('DeliveryOutcomeRecorded', {
      orderId: Number(exception.orderId), shipmentId: Number(exception.shipmentId), outcome,
    });
    published = true;
  }
  return {
    ok: true, exception: saved, outcome, event: published ? 'DeliveryOutcomeRecorded' : null,
  };
}

export const exceptionsAsync = ({ storeId = 1, status = null } = {}) => exceptionRepo()
  .getAllAsync((e) => Number(e.storeId ?? storeId) === Number(storeId)
    && (status === null || e.status === status));

/* ============================================ PRD-LOG-014 the COD cash ======= */

/** AC-LOG-014-01-01 and 01-04: the collected amount joins the courier's open remittance. */
export async function recordCollectedCashAsync({
  shipmentId, courierId, amount, runId = null, date = null, storeId = 1,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const day = (date ?? now()).slice(0, 10);
  // with no delivery run in use the run is the courier and the delivery date (Proposed)
  const run = runId ?? `${courierId}-${day}`;
  const existing = await remittanceRepo().getOneAsync((r) => String(r.runId) === String(run)
    && r.status !== REMITTANCE_STATE.Resolved);
  const line = {
    shipmentId: Number(shipmentId),
    trackingNumber: shipment.trackingNumber,
    amount: Number(amount),
  };
  const saved = existing
    ? await remittanceRepo().updateAsync({
      ...existing,
      lines: [...(existing.lines ?? []), line],
      expected: Number((Number(existing.expected ?? 0) + Number(amount)).toFixed(2)),
    })
    : await remittanceRepo().insertAsync({
      runId: run,
      courierId: Number(courierId),
      date: day,
      lines: [line],
      expected: Number(Number(amount).toFixed(2)),
      remitted: null,
      status: REMITTANCE_STATE.Expected,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  return {
    ok: true,
    remittance: saved,
    runFrom: runId ? 'the delivery run' : 'the courier and the delivery date',
    orderPaidBy: 'PRD-PAY-008 from the same confirmation',
    rule: 'BR-LOG-100',
  };
}

/** AC-LOG-014-01-02: the cash handed over at the depot, compared with what was collected. */
export async function recordRemittanceAsync({
  runId, remitted, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASH_PERMISSION, customer)) return denied(CASH_PERMISSION);
  const remittance = await remittanceRepo().getOneAsync((r) => String(r.runId) === String(runId));
  if (!remittance) return { ok: false, message: 'no such remittance', nothingChanged: true };
  const expected = Number(remittance.expected ?? 0);
  const difference = Number((Number(remitted) - expected).toFixed(2));
  const status = difference === 0 ? REMITTANCE_STATE.Reconciled : REMITTANCE_STATE.Discrepancy;
  const saved = await remittanceRepo().updateAsync({
    ...remittance,
    remitted: Number(remitted),
    difference,
    status,
    recordedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-LOG-007',
    area: 'LOG',
    feature: 'PRD-LOG-014',
    entity: 'CodRemittance',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? null,
    storeId,
    after: {
      expected, remitted: Number(remitted), difference, status,
    },
  });
  return {
    ok: true,
    remittance: saved,
    expected,
    difference,
    status,
    financeAlerted: status === REMITTANCE_STATE.Discrepancy,
    eventCode: status === REMITTANCE_STATE.Discrepancy ? 'Log.CodDiscrepancy' : null,
    sentThrough: 'PRD-TRK-005 (BR-LOG-180)',
  };
}

/** AC-LOG-014-01-03: a discrepancy resolved by finance, locked and audited. */
export async function resolveRemittanceAsync({
  runId, note, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASH_PERMISSION, customer)) return denied(CASH_PERMISSION);
  if (!note) return { ok: false, message: 'a resolution carries a note', nothingChanged: true };
  const remittance = await remittanceRepo().getOneAsync((r) => String(r.runId) === String(runId));
  if (!remittance) return { ok: false, message: 'no such remittance', nothingChanged: true };
  if (remittance.status === REMITTANCE_STATE.Resolved) {
    return { ok: false, message: 'this remittance is locked', nothingChanged: true };
  }
  const saved = await remittanceRepo().updateAsync({
    ...remittance,
    status: REMITTANCE_STATE.Resolved,
    note,
    locked: true,
    resolvedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-LOG-007',
    area: 'LOG',
    feature: 'PRD-LOG-014',
    entity: 'CodRemittance',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? null,
    storeId,
    before: { status: remittance.status },
    after: { status: saved.status, note, locked: true },
  });
  return { ok: true, remittance: saved, locked: true };
}

/** AC-LOG-014-01-05: a partner remittance file, matched by tracking number. */
export async function importPartnerRemittanceAsync({
  partnerId, lines = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASH_PERMISSION, customer)) return denied(CASH_PERMISSION);
  const matched = [];
  const unmatched = [];
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const shipment = await repository('Shipment')
      .getOneAsync((s) => s.trackingNumber === line.trackingNumber);
    if (!shipment) { unmatched.push({ ...line, reason: 'no shipment with that tracking number' }); continue; }
    // eslint-disable-next-line no-await-in-loop
    const collected = (await repository('ProofOfDelivery')
      .getAllAsync((p) => Number(p.shipmentId) === Number(shipment.id)))
      .find((p) => p.collectedCodAmount !== null && p.collectedCodAmount !== undefined);
    if (!collected) {
      unmatched.push({ ...line, reason: 'no collected amount is recorded for that parcel' });
      continue;
    }
    const difference = Number((Number(line.amount) - Number(collected.collectedCodAmount)).toFixed(2));
    matched.push({
      trackingNumber: line.trackingNumber,
      remitted: Number(line.amount),
      collected: Number(collected.collectedCodAmount),
      difference,
    });
  }
  const saved = await remittanceRepo().insertAsync({
    runId: `partner-${partnerId}-${now().slice(0, 10)}`,
    partnerId: Number(partnerId),
    date: now().slice(0, 10),
    lines: matched,
    expected: Number(matched.reduce((s, l) => s + l.collected, 0).toFixed(2)),
    remitted: Number(matched.reduce((s, l) => s + l.remitted, 0).toFixed(2)),
    status: matched.every((l) => l.difference === 0) && unmatched.length === 0
      ? REMITTANCE_STATE.Reconciled
      : REMITTANCE_STATE.Discrepancy,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, remittance: saved, matched, unmatched, listedAsExceptions: unmatched.length,
  };
}

export const remittancesAsync = ({ storeId = 1, status = null } = {}) => remittanceRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (status === null || r.status === status));
