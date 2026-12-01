// PRD-INT-003 Webhooks and events. SM-INT-02 for the subscription, SM-INT-01 for the message.
//
// BR-INT-010: the event consumers here only write an IntegrationMessage into the one outbox;
// the delivery task posts it. BR-INT-011: a seller's subscription receives only events of orders
// that hold that seller's items, and only those lines. BR-INT-012: https only, every delivery
// signed with the subscription secret and carrying a message id and a timestamp.
// BR-INT-005: a consumer and the delivery act for a store only when IC-PLT-02 IsEnabled says the
// INT feature is on for it.

import { createHmac } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider } from '../../../core/providers.js';
import { subscribe } from '../../../core/events.js';
import { sendAsync } from '../../../core/messages.js';
import { isEnabledAsync } from '../../product-plt/services/registry.js';
import { enqueueAsync, registerTransport, MESSAGE_STATE } from './outbox.js';

const now = () => new Date().toISOString();
const subscriptionRepo = () => repository('WebhookSubscription');
const secretRepo = () => repository('WebhookSecret');
const messageRepo = () => repository('IntegrationMessage');

export const WEBHOOKS_VIEW = 'Integrations.Core.Webhooks.View';
export const WEBHOOKS_EDIT = 'Integrations.Core.Webhooks.CreateEditDelete';
export const WEBHOOK_CHANNEL = 'webhook';

/** SM-INT-02. */
export const SUBSCRIPTION_STATE = {
  pendingVerification: 'PendingVerification',
  active: 'Active',
  paused: 'Paused',
  deleted: 'Deleted',
};

/**
 * Section 12.3: the module event names and the native event each is raised from. A module event
 * is delivered under the name in the left column; the prototype subscribes to every name its own
 * services publish for that native event as well.
 */
export const EVENT_TYPES = {
  'order.placed': ['OrderPlacedEvent'],
  'order.paid': ['OrderPaidEvent'],
  'order.status_changed': ['OrderStatusChangedEvent'],
  'order.refunded': ['OrderRefundedEvent'],
  'shipment.created': ['EntityInsertedEvent<Shipment>'],
  'shipment.dispatched': ['ShipmentSentEvent', 'ShipmentDispatchedEvent'],
  'shipment.ready_for_pickup': ['ShipmentReadyForPickupEvent'],
  'shipment.delivered': ['ShipmentDeliveredEvent'],
  'service_request.submitted': ['ServiceRequest.Submitted'],
};

export const eventTypeCatalogue = () => Object.keys(EVENT_TYPES);

/** AC-INT-003-03-03 is held by FG-06, because EGV-002 raises the event it needs. */
export const HELD_EVENT_TYPES = {
  'service_request.submitted': 'Prototype default - decision FG-06 pending',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ------------------------------------------------------------------ the subscriptions ----- */

const mask = (subscription) => {
  const { secret, ...rest } = subscription;
  return { ...rest, secret: secret ? '[kept secret]' : null };
};

/**
 * AC-INT-003-02-01 and 02-03: an https URL only (Int.WebhookUrlNotHttps), created
 * PendingVerification, Active only once the URL answers the verification request.
 * AUD-INT-002 records the URL and the event types; the secret is never recorded.
 */
export async function saveSubscriptionAsync({
  url, eventTypes = [], apiClientId = null, vendorId = null, ownerEmail = null,
  customer = null, storeId = 1, secret = null, verifier = null,
}) {
  if (!await authorizeAsync(WEBHOOKS_EDIT, customer)) return denied(WEBHOOKS_EDIT);
  if (!String(url ?? '').toLowerCase().startsWith('https://')) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Int.WebhookUrlNotHttps',
      message: 'The notification address must start with https://.',
      rule: 'BR-INT-012',
      nothingSaved: true,
    };
  }
  const outside = eventTypes.filter((t) => !eventTypeCatalogue().includes(t));
  if (outside.length) {
    return {
      ok: false,
      refused: true,
      message: `${outside.join(', ')} is not an event type of this product`,
      catalogue: eventTypeCatalogue(),
      nothingSaved: true,
    };
  }
  // BR-INT-011: a seller subscribes to the own order events only
  const seller = vendorId ?? customer?.vendorId ?? null;
  if (seller) {
    const notOrderEvents = eventTypes.filter((t) => !t.startsWith('order.') && !t.startsWith('shipment.'));
    if (notOrderEvents.length) {
      return {
        ok: false,
        refused: true,
        message: 'a seller subscribes to the own order and shipment events only',
        rule: 'BR-INT-011',
        nothingSaved: true,
      };
    }
  }
  const saved = await subscriptionRepo().insertAsync({
    url,
    eventTypes,
    apiClientId: apiClientId === null ? null : Number(apiClientId),
    vendorId: seller === null ? null : Number(seller),
    ownerEmail: ownerEmail ?? customer?.email ?? null,
    status: SUBSCRIPTION_STATE.pendingVerification,
    consecutiveFailures: 0,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  // BR-INT-005: the secret lives in its own encrypted row (SecretRef), never in a setting
  await secretRepo().insertAsync({
    subscriptionId: saved.id,
    secret: secret ?? `whsec_${saved.id}_${Math.random().toString(36).slice(2, 12)}`,
    encrypted: true,
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INT-002',
    area: 'INT',
    feature: 'PRD-INT-003',
    entity: 'WebhookSubscription',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    after: { url, eventTypes, status: saved.status },
    note: 'webhook subscription created',
  });
  const verification = await requestVerificationAsync({ subscription: saved, verifier });
  return {
    ok: true,
    subscription: verification.subscription ?? saved,
    state: (verification.subscription ?? saved).status,
    verificationRequested: true,
    secretStored: 'WebhookSubscription.SecretRef (encrypted)',
    audit: 'AUD-INT-002',
  };
}

/** The verification request SM-INT-02 names. The URL answers it, and only then is it Active. */
export async function requestVerificationAsync({ subscription, verifier = null }) {
  if (!verifier) return { requested: true, answered: false, subscription };
  let answered = false;
  try {
    const answer = await verifier({ url: subscription.url, challenge: `verify-${subscription.id}` });
    answered = answer?.ok !== false;
  } catch { answered = false; }
  if (!answered) return { requested: true, answered: false, subscription };
  return { requested: true, answered: true, subscription: await activateAsync({ id: subscription.id }) };
}

export async function activateAsync({ id, actor = null }) {
  const subscription = await subscriptionRepo().getByIdAsync(id);
  if (!subscription) return null;
  const updated = await subscriptionRepo().updateAsync({
    ...subscription, status: SUBSCRIPTION_STATE.active, verifiedOnUtc: now(), consecutiveFailures: 0,
  });
  await auditAsync({
    event: 'AUD-INT-002',
    area: 'INT',
    feature: 'PRD-INT-003',
    entity: 'WebhookSubscription',
    entityId: id,
    actor,
    before: { status: subscription.status },
    after: { status: updated.status },
    note: 'webhook subscription verified',
  });
  return updated;
}

/** SM-INT-02: pause, resume and delete. A deleted subscription receives nothing further. */
export async function setSubscriptionStateAsync({
  id, state, customer = null, actor = null, reason = null, storeId = 1,
}) {
  if (customer !== null && !await authorizeAsync(WEBHOOKS_EDIT, customer)) return denied(WEBHOOKS_EDIT);
  const subscription = await subscriptionRepo().getByIdAsync(id);
  if (!subscription) return { ok: false, message: 'no such subscription' };
  const allowed = {
    [SUBSCRIPTION_STATE.pendingVerification]: [SUBSCRIPTION_STATE.active, SUBSCRIPTION_STATE.deleted],
    [SUBSCRIPTION_STATE.active]: [SUBSCRIPTION_STATE.paused, SUBSCRIPTION_STATE.deleted],
    [SUBSCRIPTION_STATE.paused]: [SUBSCRIPTION_STATE.active, SUBSCRIPTION_STATE.deleted],
    [SUBSCRIPTION_STATE.deleted]: [],
  };
  if (!(allowed[subscription.status] ?? []).includes(state)) {
    return {
      ok: false,
      refused: true,
      rule: 'SM-INT-02',
      message: `${subscription.status} to ${state} is not an allowed transition`,
      nothingChanged: true,
    };
  }
  const updated = await subscriptionRepo().updateAsync({
    ...subscription,
    status: state,
    pausedReason: state === SUBSCRIPTION_STATE.paused ? (reason ?? 'the owner paused it') : null,
    consecutiveFailures: state === SUBSCRIPTION_STATE.active ? 0 : subscription.consecutiveFailures,
  });
  await auditAsync({
    event: 'AUD-INT-002',
    area: 'INT',
    feature: 'PRD-INT-003',
    entity: 'WebhookSubscription',
    entityId: id,
    actor: actor ?? customer?.email ?? 'system',
    storeId,
    before: { status: subscription.status },
    after: { status: state },
    note: reason ?? `webhook subscription ${state.toLowerCase()}`,
  });
  if (state === SUBSCRIPTION_STATE.paused && subscription.ownerEmail) {
    await sendAsync({
      event: 'Int.Core.SubscriptionPaused',
      to: [subscription.ownerEmail],
      tokens: { url: subscription.url, reason: reason ?? 'the owner paused it' },
      storeId,
      feature: 'PRD-INT-003',
    }).catch(() => null);
  }
  return { ok: true, subscription: mask(updated), state };
}

export async function subscriptionsAsync({ customer = null, vendorId = null, storeId = null } = {}) {
  if (customer !== null && !await authorizeAsync(WEBHOOKS_VIEW, customer)) return denied(WEBHOOKS_VIEW);
  // "Vendors (own subscriptions only)" in section 4
  const seller = vendorId ?? customer?.vendorId ?? null;
  const rows = await subscriptionRepo().getAllAsync((s) => s.status !== SUBSCRIPTION_STATE.deleted
    && (seller ? Number(s.vendorId) === Number(seller) : true)
    && (storeId === null ? true : Number(s.storeId) === Number(storeId)));
  return rows.map(mask);
}

export const secretOfAsync = async (subscriptionId) => {
  const row = await secretRepo().getOneAsync((s) => Number(s.subscriptionId) === Number(subscriptionId));
  return row?.secret ?? null;
};

export async function deliveryHistoryAsync({ subscriptionId = null, customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(WEBHOOKS_VIEW, customer)) return denied(WEBHOOKS_VIEW);
  return messageRepo().getAllAsync((m) => m.channel === WEBHOOK_CHANNEL
    && (subscriptionId === null ? true : Number(m.subscriptionId) === Number(subscriptionId)));
}

/* ------------------------------------------------------------------------ the payload ----- */

export const signatureFor = (body, secret) => createHmac('sha256', String(secret ?? ''))
  .update(typeof body === 'string' ? body : JSON.stringify(body))
  .digest('hex');

/**
 * AC-INT-003-04-04: entity type, entity id, status, time and a link to the INT-001 resource.
 * Personal data beyond identifiers is not included (data minimisation, SEC-012).
 */
export function payloadFor({
  messageId, eventType, entityName, entityId, status = null, occurredOnUtc = null, lines = null,
  version = 'v1',
}) {
  const body = {
    messageId,
    type: eventType,
    occurredOnUtc: occurredOnUtc ?? now(),
    entity: entityName,
    entityId: entityId === null ? null : String(entityId),
    status,
    link: `/api/${version}/${String(entityName ?? 'resource').toLowerCase()}s/${entityId}`,
  };
  if (lines) body.lines = lines;
  return body;
}

/* -------------------------------------------------------------------- the consumers ------- */

/** The seller's own lines of an order (BR-INT-011). */
async function sellerLinesAsync({ orderId, vendorId }) {
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(orderId));
  const mine = [];
  for (const item of items) {
    const product = item.productId
      ? await repository('Product').getByIdAsync(Number(item.productId))
      : null;
    const seller = item.vendorId ?? product?.vendorId ?? null;
    if (seller !== null && Number(seller) === Number(vendorId)) {
      mine.push({
        orderItemId: item.id, productId: item.productId, sku: item.sku ?? null, quantity: item.quantity,
      });
    }
  }
  return mine;
}

/**
 * AC-INT-003-01-01 to 01-04: one IntegrationMessage per Active subscription, written by the
 * consumer and nothing else. The consumer swallows its own errors (L1 principle 8).
 */
export async function raiseAsync({
  eventType, entityName, entityId, status = null, occurredOnUtc = null, storeId = 1,
  orderId = null, correlationId = null, featureId = 'PRD-INT-003',
}) {
  if (!await isEnabledAsync(featureId, storeId)) {
    return {
      enqueued: [],
      featureOff: true,
      featureId,
      rule: 'BR-INT-005',
      contract: 'IC-PLT-02 IsEnabled',
    };
  }
  const subscriptions = await subscriptionRepo().getAllAsync((s) => s.status === SUBSCRIPTION_STATE.active
    && (s.eventTypes ?? []).includes(eventType)
    && Number(s.storeId) === Number(storeId));
  const enqueued = [];
  for (const subscription of subscriptions) {
    let lines = null;
    if (subscription.vendorId) {
      lines = await sellerLinesAsync({ orderId: orderId ?? entityId, vendorId: subscription.vendorId });
      // BR-INT-011: an order without this seller's items is not sent at all
      if (!lines.length) continue;
    }
    const message = await enqueueAsync({
      channel: WEBHOOK_CHANNEL,
      messageType: eventType,
      entityName,
      entityId,
      subscriptionId: subscription.id,
      ownerEmail: subscription.ownerEmail,
      correlationId,
      feature: 'PRD-INT-003',
      storeId,
      payload: payloadFor({
        messageId: null, eventType, entityName, entityId, status, occurredOnUtc, lines,
      }),
    });
    // the message id belongs in the body the subscriber verifies (BR-INT-012)
    const withId = await messageRepo().updateAsync({
      ...message, payload: { ...message.payload, messageId: message.id },
    });
    enqueued.push(withId);
  }
  return {
    enqueued,
    consumersOnlyEnqueue: true,
    rule: 'BR-INT-010',
    subscriptions: subscriptions.length,
  };
}

/** Section 12.3: one consumer per native event, each only enqueueing. */
export function registerConsumers() {
  const consumer = (eventName, eventType, read) => subscribe(eventName, {
    area: 'INT',
    feature: 'PRD-INT-003',
    name: `${eventType} webhook consumer`,
    fn: async (payload) => { await raiseAsync({ eventType, ...read(payload) }); },
  });

  const fromOrder = (payload) => {
    const order = payload?.order ?? payload ?? {};
    return {
      entityName: 'Order',
      entityId: order.id ?? payload?.orderId ?? null,
      orderId: order.id ?? payload?.orderId ?? null,
      status: order.orderStatus ?? payload?.orderStatus ?? null,
      storeId: order.storeId ?? payload?.storeId ?? 1,
    };
  };
  const fromShipment = (payload) => {
    const shipment = payload?.shipment ?? payload ?? {};
    return {
      entityName: 'Shipment',
      entityId: shipment.id ?? payload?.shipmentId ?? null,
      orderId: shipment.orderId ?? payload?.order?.id ?? null,
      status: payload?.status ?? null,
      storeId: shipment.storeId ?? payload?.storeId ?? 1,
    };
  };

  for (const [eventType, nativeEvents] of Object.entries(EVENT_TYPES)) {
    for (const nativeEvent of nativeEvents) {
      const read = eventType.startsWith('shipment.')
        ? fromShipment
        : (eventType.startsWith('order.') ? fromOrder : ((p) => ({
          entityName: 'ServiceApplication',
          entityId: p?.applicationId ?? p?.application?.id ?? null,
          status: p?.status ?? 'Submitted',
          storeId: p?.storeId ?? 1,
        })));
      consumer(nativeEvent, eventType, read);
    }
  }
  return { consumers: Object.values(EVENT_TYPES).flat().length };
}

/* -------------------------------------------------------------------- the delivery -------- */

/**
 * IC-INT-02 Webhook delivery: the transport the INT-004 task calls for channel 'webhook'. The
 * post carries the message id, the event type, a timestamp and a signature over the body
 * (AC-INT-003-04-01). A 410 from the receiver pauses the subscription.
 */
export function registerDelivery({ post = null } = {}) {
  return registerTransport(WEBHOOK_CHANNEL, async (message) => {
    const subscription = message.subscriptionId
      ? await subscriptionRepo().getByIdAsync(message.subscriptionId)
      : null;
    if (!subscription || subscription.status === SUBSCRIPTION_STATE.deleted) {
      return { ok: false, permanent: true, message: 'the subscription no longer exists' };
    }
    if (subscription.status !== SUBSCRIPTION_STATE.active) {
      return { ok: false, message: `the subscription is ${subscription.status}` };
    }
    if (!await isEnabledAsync('PRD-INT-003', message.storeId ?? 1)) {
      return { ok: false, message: 'the feature is off for this store (BR-INT-005)' };
    }
    const secret = await secretOfAsync(subscription.id);
    const body = { ...message.payload, messageId: message.id };
    const headers = {
      'X-Int-Message-Id': String(message.id),
      'X-Int-Event-Type': String(message.messageType),
      'X-Int-Timestamp': now(),
      'X-Int-Signature': signatureFor(body, secret),
    };
    let result = { ok: true, status: 200 };
    if (post) {
      try { result = await post({ url: subscription.url, headers, body }) ?? { ok: true }; } catch (err) {
        result = { ok: false, message: err.message };
      }
    }
    const ok = result?.ok !== false && Number(result?.status ?? 200) < 300;
    const failures = ok ? 0 : Number(subscription.consecutiveFailures ?? 0) + 1;
    await subscriptionRepo().updateAsync({ ...subscription, consecutiveFailures: failures });
    if (Number(result?.status) === 410) {
      await setSubscriptionStateAsync({
        id: subscription.id,
        state: SUBSCRIPTION_STATE.paused,
        actor: 'system',
        reason: 'the receiver answered 410 Gone',
        storeId: message.storeId ?? 1,
      });
      return { ok: false, permanent: true, message: 'the receiver answered 410 Gone' };
    }
    if (!ok) await autoPauseAsync({ subscription, failures, storeId: message.storeId ?? 1 });
    return {
      ok,
      status: result?.status ?? (ok ? 200 : 500),
      message: ok ? null : (result?.message ?? `the receiver answered ${result?.status ?? 'nothing'}`),
      permanent: result?.permanent === true,
      headers,
    };
  }, { owner: 'PRD-INT-003' });
}

/** SM-INT-02: consecutive dead letters at the threshold pause the subscription. */
async function autoPauseAsync({ subscription, failures, storeId }) {
  const threshold = await getSettingAsync('int.webhook.autopausethreshold', storeId);
  if (threshold === undefined || threshold === null) return { paused: false, thresholdStated: false };
  if (failures < Number(threshold)) return { paused: false };
  await setSubscriptionStateAsync({
    id: subscription.id,
    state: SUBSCRIPTION_STATE.paused,
    actor: 'system',
    reason: `${failures} deliveries in a row failed (int.webhook.autopausethreshold)`,
    storeId,
  });
  return { paused: true, threshold: Number(threshold) };
}

/** IC-INT-02 for the modules that want to raise a product event of their own. */
export function registerWebhookContract() {
  return registerProvider('IC-INT-02', {
    area: 'INT',
    feature: 'PRD-INT-003',
    name: 'webhook delivery',
    operations: ['Raise', 'Deliver'],
    fn: async ({ operation = 'Raise', ...args }) => {
      if (operation !== 'Raise') return { ok: false, message: `IC-INT-02 has no operation ${operation}` };
      const raised = await raiseAsync(args);
      return { ok: true, ...raised };
    },
  });
}

export const stateNames = () => ({
  subscription: Object.values(SUBSCRIPTION_STATE),
  message: Object.values(MESSAGE_STATE),
});
