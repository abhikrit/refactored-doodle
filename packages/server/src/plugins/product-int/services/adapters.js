// PRD-INT-006 SAGE 200, PRD-INT-007 PostGlobal and PRD-INT-008 banking integrations.
//
// Each is an adapter on a framework, never a framework of its own: INT-006 posts through the
// INT-005 posting machinery (SM-INT-03), INT-007 submits tracking through IC-TRK-01 so TRK-002
// owns the code mapping (BR-INT-030) and writes a tracking number through
// IShipmentService.UpdateShipmentAsync (BR-INT-031), INT-008 offers IC-INT-04 VerifyAccount
// beside the IC-PAY-01 operations of PAY-024.
// AC-INT-006-01-01 is held by MG-09 and AC-INT-007-01-01 by FG-06 and the specification; both
// build the PRD's Proposed option and say so.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { connectorAsync, registerAdapter, CONNECTORS_EDIT } from './connectors.js';
import { recordExchangeAsync, enqueueAsync } from './outbox.js';

const now = () => new Date().toISOString();

export const SAGE_LABEL = 'Prototype default - decision MG-09 pending';
export const POSTGLOBAL_LABEL = 'Prototype default - decision FG-06 pending';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ================================================ PRD-INT-005 the generic ERP =========== */

/**
 * The template adapter the connector kit gives (AC-INT-005-03-01), registered for the client ERP
 * the kit does not name (KG-03). A real adapter plugin registers itself the same way.
 */
export function registerErpAdapter({ mocks = null, systemName = 'Erp.Generic' } = {}) {
  const system = mocks?.[systemName] ?? mocks?.mockRegistry?.[systemName] ?? null;
  if (!system) return null;
  return registerAdapter({
    systemName,
    adapterType: 'ERP',
    contract: 'IC-INT-03',
    owner: 'PRD-INT-005',
    operations: ['PostDocument', 'GetPostingStatus', 'PullChanges', 'PushChanges', 'GetTotals'],
    fn: async ({ operation, payload, config }) => {
      const call = {
        PostDocument: () => system.postDocumentAsync(payload),
        GetPostingStatus: () => system.getPostingStatusAsync(payload),
        PullChanges: () => system.pullChangesAsync(payload),
        PushChanges: () => system.pushChangesAsync(payload),
        GetTotals: () => system.getTotalsAsync(payload),
      }[operation];
      if (!call) return { ok: false, error: 'NotSupported', operation };
      const answer = await call();
      if (operation === 'PostDocument') {
        return {
          ok: answer?.status === 'Posted',
          reference: answer?.reference ?? null,
          status: answer?.status ?? null,
          duplicate: answer?.duplicate === true,
          message: answer?.status === 'Posted' ? null : 'the ERP did not acknowledge the posting',
        };
      }
      if (operation === 'GetTotals') {
        return {
          ok: true,
          amount: answer?.amount ?? null,
          postingType: payload?.postingType ?? null,
          periodStart: payload?.periodStart ?? null,
        };
      }
      return { ok: true, ...answer, environment: config?.environment ?? null };
    },
  });
}

/* ===================================================== PRD-INT-006 SAGE 200 ============== */

/**
 * The SAGE 200 adapter. The posting specification Malawi Post provides is not received (MG-09),
 * so the posting types the prototype sends are the generic ones and the adapter says which
 * specification it is waiting for.
 */
export function registerSageAdapter({ mocks = null } = {}) {
  const system = mocks?.SAGE200 ?? mocks?.mockRegistry?.SAGE200 ?? null;
  return registerAdapter({
    systemName: 'SAGE200',
    adapterType: 'SAGE200',
    contract: 'IC-INT-03',
    owner: 'PRD-INT-006',
    operations: ['PostDocument', 'GetPostingStatus', 'PullChanges', 'PushChanges', 'GetTotals'],
    fn: async ({ operation, payload, config }) => {
      if (!system) {
        return { ok: false, message: 'the SAGE 200 mock is not available', label: SAGE_LABEL };
      }
      const call = {
        PostDocument: () => system.postDocumentAsync(payload),
        GetPostingStatus: () => system.getPostingStatusAsync(payload),
        PullChanges: () => system.pullChangesAsync(payload),
        PushChanges: () => system.pushChangesAsync(payload),
        GetTotals: () => system.getTotalsAsync(payload),
      }[operation];
      if (!call) return { ok: false, error: 'NotSupported', operation };
      const answer = await call();
      if (operation === 'PostDocument') {
        return {
          ok: answer?.status === 'Posted',
          reference: answer?.reference ?? null,
          status: answer?.status ?? null,
          duplicate: answer?.duplicate === true,
          specificationReceived: system.specificationReceived === true,
          label: SAGE_LABEL,
          message: answer?.status === 'Posted' ? null : 'SAGE 200 did not acknowledge the posting',
        };
      }
      if (operation === 'GetTotals') {
        return {
          ok: true,
          amount: answer?.amount ?? null,
          postingType: payload?.postingType ?? null,
          periodStart: payload?.periodStart ?? null,
        };
      }
      return { ok: true, ...answer, environment: config?.environment ?? null };
    },
  });
}

export const sagePostingSpecificationAsync = async () => {
  const connector = await connectorAsync('SAGE200');
  return {
    systemName: 'SAGE200',
    configured: Boolean(connector),
    specificationReceived: false,
    heldBy: 'MG-09',
    label: SAGE_LABEL,
    postingTypesSent: connector?.postingTypes ?? null,
    notStatedInSource: ['the SAGE 200 posting specification (one summarised posting per period and posting type it defines)'],
  };
};

/* ==================================================== PRD-INT-007 PostGlobal ============= */

export function registerPostGlobalAdapter({ mocks = null } = {}) {
  const system = mocks?.['PostGlobal.System'] ?? mocks?.mockRegistry?.['PostGlobal.System'] ?? null;
  return registerAdapter({
    systemName: 'PostGlobal.System',
    adapterType: 'PostGlobal',
    contract: 'IC-INT-06',
    owner: 'PRD-INT-007',
    operations: ['SendOrder', 'SendShipment', 'ReceiveEvent'],
    fn: async ({ operation, payload }) => {
      if (!system) return { ok: false, message: 'the PostGlobal mock is not available' };
      const call = {
        SendOrder: () => system.sendOrderAsync(payload),
        SendShipment: () => system.sendShipmentAsync(payload),
        ReceiveEvent: () => system.receiveEventAsync(payload),
      }[operation];
      if (!call) return { ok: false, error: 'NotSupported', operation };
      const answer = await call();
      return {
        ok: answer?.accepted !== false,
        ...answer,
        specificationReceived: system.specificationReceived === true,
        label: POSTGLOBAL_LABEL,
      };
    },
  });
}

/**
 * AC-INT-007-01-01: the order and shipment data are sent at the hand-off point and the PostGlobal
 * reference is stored. The trigger is to be fixed with the specification (FG-06), so the
 * prototype takes the hand-off as an explicit call and labels it.
 */
export async function handOffToPostGlobalAsync({
  orderId, shipmentId = null, customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const connector = await connectorAsync('PostGlobal.System');
  if (!connector || connector.isActive !== true) {
    return {
      ok: false, error: 'AdapterInactive', message: 'the PostGlobal adapter is not active', sent: false,
    };
  }
  const order = await repository('Order').getByIdAsync(orderId);
  if (!order) return { ok: false, message: 'no such order' };
  const shipment = shipmentId
    ? await repository('Shipment').getByIdAsync(shipmentId)
    : null;
  const { runOperationAsync } = await import('./connectors.js');
  const sentOrder = await runOperationAsync({
    systemName: 'PostGlobal.System',
    operation: 'SendOrder',
    payload: {
      orderNumber: order.orderNumber,
      total: order.total,
      shippingAddressId: order.shippingAddressId ?? null,
    },
    correlationId: `postglobal-order-${order.id}`,
    storeId,
    feature: 'PRD-INT-007',
  });
  let sentShipment = null;
  let trackingSet = null;
  if (shipment) {
    sentShipment = await runOperationAsync({
      systemName: 'PostGlobal.System',
      operation: 'SendShipment',
      payload: {
        orderNumber: order.orderNumber,
        shipmentId: shipment.id,
        items: (shipment.items ?? []).length,
      },
      correlationId: `postglobal-shipment-${shipment.id}`,
      storeId,
      feature: 'PRD-INT-007',
    });
    const identifier = sentShipment?.result?.itemIdentifier ?? null;
    if (identifier) trackingSet = await setTrackingNumberAsync({ shipmentId: shipment.id, trackingNumber: identifier });
  }
  const reference = sentOrder?.result?.reference ?? null;
  if (reference) {
    await repository('Order').updateAsync({ ...order, postGlobalReference: reference });
  }
  return {
    ok: sentOrder.ok !== false,
    reference,
    referenceStored: Boolean(reference),
    shipment: sentShipment ? { reference: sentShipment.result?.reference ?? null } : null,
    trackingNumber: trackingSet?.trackingNumber ?? null,
    specificationReceived: false,
    heldBy: 'FG-06 and the PostGlobal interface specification',
    label: POSTGLOBAL_LABEL,
  };
}

/**
 * AC-INT-007-01-02: the item or tracking identifier is set on the shipment through
 * IShipmentService.UpdateShipmentAsync; the native ShipmentTrackingNumberSetEvent is not raised
 * by this path, because only the admin controller publishes it.
 */
export async function setTrackingNumberAsync({ shipmentId, trackingNumber }) {
  const shipment = await repository('Shipment').getByIdAsync(shipmentId);
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const updated = await repository('Shipment').updateAsync({ ...shipment, trackingNumber });
  return {
    ok: true,
    shipment: updated,
    trackingNumber,
    through: 'IShipmentService.UpdateShipmentAsync',
    trackingNumberSetEventRaised: false,
    rule: 'BR-INT-031',
  };
}

/**
 * AC-INT-007-03-01 and 03-02: PostGlobal is a TRK-002 tracking source. The adapter submits the
 * event through IC-TRK-01 with source code, reference, time and location; TRK-002 maps it and
 * rejects an unmapped code. INT keeps no status map of its own (BR-INT-030).
 */
export async function submitPostGlobalEventsAsync({
  events = [], sourceCode = 'PostGlobal', credentials = null, gateways = null, storeId = 1,
}) {
  const { submitEventsAsync } = await import('../../product-trk/services/event-hub.js');
  const answer = await submitEventsAsync({
    sourceCode,
    credentials,
    // the hub's own shape: the source's own code, the time it happened and the place
    events: events.map((e) => ({
      reference: e.reference,
      code: e.code ?? e.sourceCode ?? null,
      sourceEventId: e.sourceEventId ?? null,
      eventTimeUtc: e.eventTimeUtc ?? e.occurredOnUtc ?? now(),
      location: e.location ?? null,
    })),
    actor: 'PRD-INT-007 PostGlobal adapter',
    gateways,
  });
  await recordExchangeAsync({
    integration: 'PostGlobal.System', ok: answer?.ok !== false, storeId,
  });
  return {
    ok: answer?.ok !== false,
    submittedThrough: 'IC-TRK-01 SubmitEvents',
    mappingOwner: 'PRD-TRK-002 SourceCodeMapping',
    intKeepsNoStatusMap: true,
    rule: 'BR-INT-030',
    ...answer,
  };
}

/** AC-INT-007-02-01: PostGlobal is a subscriber of the order and shipment events (INT-003). */
export async function subscribePostGlobalAsync({
  url, customer = null, storeId = 1,
}) {
  const { saveSubscriptionAsync } = await import('./webhooks.js');
  return saveSubscriptionAsync({
    url,
    eventTypes: ['order.placed', 'order.paid', 'shipment.created', 'shipment.dispatched', 'shipment.delivered'],
    ownerEmail: 'postglobal@malawipost.example',
    customer,
    storeId,
  });
}

/* ================================================== PRD-INT-008 banking ================== */

export function registerBankAdapters({ mocks = null } = {}) {
  const registered = [];
  for (const systemName of ['Bank.Statements', 'Bank.NoVerification']) {
    const system = mocks?.[systemName] ?? mocks?.mockRegistry?.[systemName] ?? null;
    if (!system) continue;
    registered.push(registerAdapter({
      systemName,
      adapterType: 'Bank',
      contract: 'IC-PAY-01 / IC-INT-04',
      owner: 'PRD-INT-008',
      operations: system.verificationOffered
        ? ['InitiatePayment', 'GetStatement', 'Payout', 'VerifyAccount']
        : ['InitiatePayment', 'GetStatement', 'Payout'],
      fn: async ({ operation, payload }) => {
        const call = {
          InitiatePayment: () => system.initiatePaymentAsync(payload),
          GetStatement: () => system.getStatementAsync(payload),
          Payout: () => system.payoutAsync(payload),
          VerifyAccount: () => system.verifyAccountAsync(payload),
        }[operation];
        if (!call) return { ok: false, error: 'NotSupported', operation };
        const answer = await call();
        return { ok: true, ...answer };
      },
    }));
  }
  return registered;
}

/**
 * AC-INT-008-01-01: the statement task retrieves the lines and hands them to PAY-014
 * reconciliation. INT reads nothing of the payment state itself.
 */
export async function runStatementTaskAsync({
  systemName = 'Bank.Statements', from = null, to = null, lines = null, storeId = 1,
  customer = null, system = false,
}) {
  if (!system && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const { runOperationAsync } = await import('./connectors.js');
  const fetched = await runOperationAsync({
    systemName,
    operation: 'GetStatement',
    payload: { from, to, lines },
    storeId,
    feature: 'PRD-INT-008',
  });
  if (fetched.ok === false) return fetched;
  const statementLines = fetched.result?.lines ?? [];
  const { importStatementAsync } = await import('../../product-pay/services/bank-transfer.js')
    .catch(() => ({ importStatementAsync: null }));
  const handed = importStatementAsync
    ? await importStatementAsync({
      lines: statementLines, source: `${systemName} (INT-008)`, actor: 'system', storeId,
    }).catch((err) => ({ ok: false, message: err.message }))
    : { ok: false, message: 'PRD-PAY-014 reconciliation is not installed' };
  return {
    ok: true,
    systemName,
    lines: statementLines.length,
    handedTo: 'PRD-PAY-014 reconciliation',
    reconciliation: handed,
  };
}

/**
 * IC-INT-04 VerifyAccount. AC-INT-008-01-02 and 01-03: the adapter answers Match, Mismatch or
 * NotSupported with the bank reference, and changes no account state itself - SEL-005 sets the
 * account Verified or Failed.
 */
export async function verifyAccountAsync({
  systemName = null, bank = null, accountNumber = null, account = null, holderName = null,
  storeId = 1,
}) {
  const number = accountNumber ?? account;
  // the caller names the bank, not the adapter: the active bank connector of the store answers
  const chosen = systemName
    ?? (await repository('ConnectorConfig').getAllAsync((c) => c.adapterType === 'Bank'
      && c.isActive === true
      && Number(c.storeId) === Number(storeId)))[0]?.systemName
    ?? null;
  if (!chosen) {
    return {
      ok: true,
      result: 'NotSupported',
      notSupported: true,
      bankReference: null,
      holderName: null,
      accountStateChanged: false,
      reason: 'no bank adapter can verify an account',
      fallbackTo: 'the other SEL-005 verification methods',
      contract: 'IC-INT-04 VerifyAccount',
    };
  }
  const connector = await connectorAsync(chosen);
  if (!connector || connector.isActive !== true) {
    return {
      ok: false,
      result: 'Unavailable',
      error: 'AdapterInactive',
      bankReference: null,
      holderName: null,
      accountStateChanged: false,
      contract: 'IC-INT-04 VerifyAccount',
    };
  }
  const { runOperationAsync, adapterFor } = await import('./connectors.js');
  const adapter = adapterFor(chosen);
  if (!adapter || !adapter.operations.includes('VerifyAccount')) {
    return {
      ok: true,
      result: 'NotSupported',
      notSupported: true,
      bankReference: null,
      holderName: null,
      accountStateChanged: false,
      reason: 'the bank does not offer account verification',
      fallbackTo: 'the other SEL-005 verification methods',
      contract: 'IC-INT-04 VerifyAccount',
    };
  }
  const answer = await runOperationAsync({
    systemName: chosen,
    operation: 'VerifyAccount',
    payload: { bank: bank ?? chosen, accountNumber: number, holderName },
    storeId,
    feature: 'PRD-INT-008',
  });
  return {
    ok: answer.ok !== false,
    result: answer.result?.result ?? 'Unavailable',
    bankReference: answer.result?.bankReference ?? null,
    reference: answer.result?.bankReference ?? null,
    holderName: answer.result?.holderName ?? null,
    reason: answer.result?.reason ?? null,
    systemName: chosen,
    accountStateChanged: false,
    stateSetBy: 'PRD-SEL-005 (SM-SEL-04)',
    payoutsOwner: 'PRD-SEL-017',
    contract: 'IC-INT-04 VerifyAccount',
  };
}

export function registerBankContract() {
  return registerProvider('IC-INT-04', {
    area: 'INT',
    feature: 'PRD-INT-008',
    name: 'bank account verification',
    operations: ['VerifyAccount'],
    fn: async ({ operation = 'VerifyAccount', ...args }) => {
      if (operation !== 'VerifyAccount') return { ok: false, error: 'NotSupported', operation };
      return verifyAccountAsync(args);
    },
  });
}

/** AC-INT-008-01-04: the KTDA bank and its interface are not named (KG-04). */
export const ktdaBankAsync = async () => ({
  systemName: null,
  heldBy: 'KG-04',
  label: 'Prototype default - decision KG-04 pending',
  notStatedInSource: ['the KTDA bank and its interface'],
  reaches: ['PRD-PAY-005 payment notifications', 'PRD-PAY-014 reconciliation'],
});

/** AC-INT-001-01-04's counterpart on this side: a bank notification arrives as an API call. */
export async function queueBankNotificationAsync({
  reference, amount, systemName = 'Bank.Statements', storeId = 1,
}) {
  return enqueueAsync({
    channel: systemName,
    messageType: 'payment.notification',
    payload: { reference, amount },
    feature: 'PRD-INT-008',
    direction: 'Inbound',
    storeId,
  });
}

export const postGlobalTrackingAsync = async ({ shipmentId }) => {
  const [hub] = providers('IC-TRK-01');
  const shipment = await repository('Shipment').getByIdAsync(shipmentId);
  return {
    ok: true,
    shipmentId,
    trackingNumber: shipment?.trackingNumber ?? null,
    timelineOwner: 'PRD-TRK-001 / PRD-TRK-002',
    hubInstalled: Boolean(hub),
  };
};
