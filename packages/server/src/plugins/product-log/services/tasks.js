// PRD-LOG-011 logistics tasks and seller pickups, PRD-LOG-022 drop-off at an outlet,
// PRD-LOG-023 the hub hand-over scans and PRD-LOG-024 the courier route list.
//
// All four are held by decision FG-06 (the field-operations group: who builds the scanning and
// courier apps), so each is built as the chapter's Proposed option and labelled
// "Prototype default - decision FG-06 pending" (decision P-1 of the handoff). What is real here
// is everything inside the platform: the task and pickup records and their state machines
// (SM-LOG-04, SM-LOG-10), the drop-off acceptance against the expected parcels, the hub route and
// its missed-scan rule, the route list and its items (SM-LOG-09), and the operational stage
// PRD-ADM-007 reads (BR-LOG-170). What a device does is a mock: the scans arrive through the
// PRD-TRK-002 ingestion interface exactly as a scanning app would send them.
//
// BR-LOG-130: a task is completed only by its matching scan or confirmation, never by hand.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider } from '../../../core/providers.js';
import { recordIncidentAsync } from './exceptions.js';

export const FG06_LABEL = 'Prototype default - decision FG-06 pending';
const OPERATIONS_PERMISSION = 'Logistics.Core.Operations.CreateEditDelete';

const now = () => new Date().toISOString();
const taskRepo = () => repository('LogisticsTask');
const pickupRepo = () => repository('SellerPickup');
const listRepo = () => repository('RouteList');
const itemRepo = () => repository('RouteListItem');
const acceptanceRepo = () => repository('DropOffAcceptance');
const hubRouteRepo = () => repository('HubRoute');

const denied = (permission = OPERATIONS_PERMISSION) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** SM-LOG-04: the states of a logistics task. */
export const TASK_STATE = {
  Created: 'Created', Scheduled: 'Scheduled', Completed: 'Completed', NotDone: 'NotDone', Cancelled: 'Cancelled',
};

/** SM-LOG-10: the states of a seller pickup. */
export const PICKUP_STATE = {
  Scheduled: 'Scheduled', Collected: 'Collected', Missed: 'Missed', Cancelled: 'Cancelled',
};

/** SM-LOG-09: the states of one stop on a route list. */
export const ROUTE_ITEM_STATE = {
  Assigned: 'Assigned', OutForDelivery: 'OutForDelivery', Delivered: 'Delivered', Failed: 'Failed',
};

/**
 * AC-LOG-011-01-01: the task types of one shipment leg. "collect (if the parcel is at the
 * seller), sort, dispatch and deliver or collection-at-outlet"; AC-LOG-011-01-03 adds the onward
 * task a return asks for.
 */
export const TASK_TYPE = {
  collect: 'collect',
  sort: 'sort',
  dispatch: 'dispatch',
  deliver: 'deliver',
  collectionAtOutlet: 'collection-at-outlet',
  onward: 'onward',
};

/** The TRK-002 event that completes each task type (BR-LOG-130). */
const COMPLETING_EVENT = {
  [TASK_TYPE.collect]: 'PICKED_UP',
  [TASK_TYPE.sort]: 'ARRIVED_HUB',
  [TASK_TYPE.dispatch]: 'DEPARTED_HUB',
  [TASK_TYPE.deliver]: 'DELIVERED',
  [TASK_TYPE.collectionAtOutlet]: 'READY_FOR_PICKUP',
  [TASK_TYPE.onward]: 'ARRIVED_HUB',
};

/** The event codes PRD-LOG-011 and PRD-LOG-022 register with PRD-TRK-005 (IC-TRK-04). */
export const LOG_EVENT_CODES = [
  {
    code: 'Log.SellerPickupScheduled', feature: 'PRD-LOG-011', channels: ['sms', 'email'],
  },
  {
    code: 'Log.DropOffAccepted', feature: 'PRD-LOG-022', channels: ['sms', 'email'],
  },
];

export async function registerEventCodesAsync() {
  const { registerEventCode } = await import('../../product-trk/services/event-codes.js');
  const registered = [];
  for (const row of LOG_EVENT_CODES) {
    const text = resource(row.code);
    registered.push(registerEventCode({
      code: row.code,
      owner: 'Product.LOG',
      feature: row.feature,
      category: 'Operations',
      defaultChannels: row.channels,
      content: Object.fromEntries(row.channels.map((channel) => [channel, text])),
      note: FG06_LABEL,
    }));
  }
  return { ok: true, codes: registered.map((r) => r.code), label: FG06_LABEL };
}

async function sendEventSafelyAsync({ code, to, tokens, storeId }) {
  if (!to) return { sent: false, reason: 'nobody to tell' };
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const messages = await sendEventAsync({
      code, to, tokens, storeId,
    });
    return { sent: true, messages, through: 'PRD-TRK-005' };
  } catch (err) {
    return { sent: false, reason: err.message };
  }
}

/* ======================================= PRD-LOG-011 the logistics tasks ============== */

/**
 * AC-LOG-011-01-01: the tasks of a shipment leg, created when the order is released for
 * fulfilment. Which legs a parcel has is the network's own question: a parcel that starts at the
 * seller is collected first, a parcel the buyer collects ends at an outlet. Nothing here invents
 * a sequence of its own beyond the four the criterion names, in that order.
 */
export async function createLegTasksAsync({
  shipmentId = null, returnShipmentId = null, atSeller = false, collectionAtOutlet = false,
  customer = null, actor = null, storeId = 1,
}) {
  if (!shipmentId && !returnShipmentId) {
    return { ok: false, message: 'a task belongs to a shipment or to a return shipment' };
  }
  const types = returnShipmentId
    ? [TASK_TYPE.onward]
    : [
      ...(atSeller ? [TASK_TYPE.collect] : []),
      TASK_TYPE.sort,
      TASK_TYPE.dispatch,
      collectionAtOutlet ? TASK_TYPE.collectionAtOutlet : TASK_TYPE.deliver,
    ];
  const existing = await taskRepo().getAllAsync((t) => (shipmentId
    ? Number(t.shipmentId) === Number(shipmentId)
    : String(t.returnShipmentId) === String(returnShipmentId)));
  if (existing.length > 0) {
    return {
      ok: true, tasks: existing, created: 0, alreadyThere: true, label: FG06_LABEL,
    };
  }
  const tasks = [];
  for (const [index, type] of types.entries()) {
    // eslint-disable-next-line no-await-in-loop
    tasks.push(await taskRepo().insertAsync({
      shipmentId: shipmentId === null ? null : Number(shipmentId),
      returnShipmentId: returnShipmentId === null ? null : String(returnShipmentId),
      type,
      sequence: index + 1,
      status: TASK_STATE.Created,
      completingEvent: COMPLETING_EVENT[type],
      createdOnUtc: now(),
      createdBy: actor ?? customer?.email ?? 'the fulfilment release',
      storeId: Number(storeId),
    }));
  }
  return {
    ok: true,
    tasks,
    created: tasks.length,
    due: tasks[0] ?? null,
    state: TASK_STATE.Created,
    stateMachine: 'SM-LOG-04',
    label: FG06_LABEL,
  };
}

/** SM-LOG-04: a task is scheduled with a date and a resource before it is worked. */
export async function scheduleTaskAsync({
  taskId, dueOn = null, resource: assignedTo = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  if (![TASK_STATE.Created, TASK_STATE.Scheduled].includes(task.status)) {
    return { ok: false, message: `a ${task.status} task cannot be scheduled`, nothingChanged: true };
  }
  const saved = await taskRepo().updateAsync({
    ...task, status: TASK_STATE.Scheduled, dueOn, resource: assignedTo,
  });
  return { ok: true, task: saved, label: FG06_LABEL };
}

/**
 * AC-LOG-011-01-02: the task completes on its matching scan or confirmation, and the next task of
 * the leg becomes due. The event itself comes from the PRD-TRK-002 hub, so a task is never
 * completed by a screen (BR-LOG-130).
 */
export async function completeTaskOnEventAsync({
  shipmentId = null, returnReference = null, eventCode, at = null, storeId = 1,
}) {
  const tasks = (await taskRepo().getAllAsync((t) => (shipmentId !== null
    ? Number(t.shipmentId) === Number(shipmentId)
    : String(t.returnShipmentId) === String(returnReference))))
    .slice()
    .sort((a, b) => a.sequence - b.sequence);
  const open = tasks.filter((t) => [TASK_STATE.Created, TASK_STATE.Scheduled].includes(t.status));
  const match = open.find((t) => t.completingEvent === eventCode);
  if (!match) {
    return {
      ok: false,
      completed: 0,
      reason: `no open task of this leg is completed by ${eventCode}`,
      rule: 'BR-LOG-130',
    };
  }
  const completed = await taskRepo().updateAsync({
    ...match,
    status: TASK_STATE.Completed,
    completedOnUtc: at ?? now(),
    completedByEvent: eventCode,
  });
  const next = open.filter((t) => t.id !== match.id).sort((a, b) => a.sequence - b.sequence)[0] ?? null;
  return {
    ok: true,
    completed: 1,
    task: completed,
    due: next,
    rule: 'BR-LOG-130',
    storeId,
    label: FG06_LABEL,
  };
}

/** SM-LOG-04: the task was not done, with a reason; and the whole leg when an order is cancelled. */
export async function taskNotDoneAsync({
  taskId, reasonCode = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  if (!reasonCode) return { ok: false, message: 'a task that was not done carries a reason', nothingChanged: true };
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  const saved = await taskRepo().updateAsync({
    ...task, status: TASK_STATE.NotDone, reasonCode, notDoneOnUtc: now(),
  });
  return {
    ok: true, task: saved, storeId, label: FG06_LABEL,
  };
}

export async function cancelLegTasksAsync({ shipmentId, storeId = 1 }) {
  const open = await taskRepo().getAllAsync((t) => Number(t.shipmentId) === Number(shipmentId)
    && [TASK_STATE.Created, TASK_STATE.Scheduled].includes(t.status));
  const cancelled = [];
  for (const task of open) {
    // eslint-disable-next-line no-await-in-loop
    cancelled.push(await taskRepo().updateAsync({
      ...task, status: TASK_STATE.Cancelled, cancelledOnUtc: now(),
    }));
  }
  return {
    ok: true, cancelled: cancelled.length, tasks: cancelled, storeId,
  };
}

export const tasksAsync = ({ storeId = 1, status = null, type = null } = {}) => taskRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId)
    && (status === null || t.status === status)
    && (type === null || t.type === type));

/* ======================================= PRD-LOG-011 the seller pickups =============== */

/**
 * AC-LOG-011-02-01: operations schedule a collection from a seller location whose preference is
 * pickup (PRD-SEL-018); the collection address is that location, and the seller is told through
 * PRD-TRK-005 with the event code the chapter names.
 */
export async function scheduleSellerPickupAsync({
  vendorId, sellerLocationId = null, date, from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  if (!date) return { ok: false, message: 'a collection needs a date', nothingChanged: true };
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller', nothingChanged: true };
  const locations = await repository('SellerLocation')
    .getAllAsync((l) => Number(l.vendorId) === Number(vendorId) && l.isActive !== false);
  const location = sellerLocationId === null
    ? locations.find((l) => l.preference === 'pickup') ?? null
    : locations.find((l) => Number(l.id) === Number(sellerLocationId)) ?? null;
  if (!location) {
    return {
      ok: false,
      message: 'this seller has no registered location that asks for a collection',
      owner: 'PRD-SEL-018',
      nothingChanged: true,
    };
  }
  if (location.preference !== 'pickup') {
    return {
      ok: false,
      message: 'that location asks to drop parcels off, not to be collected from',
      preference: location.preference,
      nothingChanged: true,
    };
  }
  // the collection address is the address of that seller location, which PRD-SEL-018 owns
  const address = location.addressId
    ? await repository('Address').getByIdAsync(Number(location.addressId))
    : null;
  const saved = await pickupRepo().insertAsync({
    vendorId: Number(vendorId),
    vendorName: vendor.name,
    sellerLocationId: Number(location.id),
    collectionAddress: address ?? location.address ?? null,
    date,
    from,
    to,
    status: PICKUP_STATE.Scheduled,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const told = await sendEventSafelyAsync({
    code: 'Log.SellerPickupScheduled',
    to: vendor.email ?? null,
    tokens: { 0: date, 1: from ?? '', 2: to ?? '' },
    storeId,
  });
  return {
    ok: true,
    pickup: saved,
    collectionAddress: saved.collectionAddress,
    addressFrom: 'PRD-SEL-018',
    notified: told,
    eventCode: 'Log.SellerPickupScheduled',
    stateMachine: 'SM-LOG-10',
    label: FG06_LABEL,
  };
}

/**
 * AC-LOG-011-02-02: the collector records what was collected; each parcel gets a pickup event in
 * the PRD-TRK-002 hub and the confirmation is audited (AUD-LOG-012).
 */
export async function recordSellerPickupAsync({
  pickupId, shipmentIds = [], customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  const pickup = await pickupRepo().getByIdAsync(Number(pickupId));
  if (!pickup) return { ok: false, message: 'no such collection', nothingChanged: true };
  if (pickup.status !== PICKUP_STATE.Scheduled) {
    return { ok: false, message: `a ${pickup.status} collection cannot be recorded`, nothingChanged: true };
  }
  if (shipmentIds.length === 0) {
    return {
      ok: false,
      message: 'nothing was collected, so the visit is recorded as missed instead',
      nothingChanged: true,
    };
  }
  const who = actor ?? customer?.email ?? 'the collector';
  const { submitEventsAsync, ensureHubInstalledAsync } = await import('../../product-trk/services/event-hub.js');
  await ensureHubInstalledAsync();
  const source = await repository('TrackingSource').getOneAsync((s) => s.code === 'scanner-app');
  const events = [];
  const completed = [];
  for (const shipmentId of shipmentIds) {
    // eslint-disable-next-line no-await-in-loop
    const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
    if (!shipment) continue;
    events.push({
      reference: shipment.trackingNumber ?? shipment.shipmentNumber,
      code: 'pickup',
      occurredOnUtc: now(),
      note: `collected from ${pickup.vendorName}`,
    });
    // eslint-disable-next-line no-await-in-loop
    const leg = await completeTaskOnEventAsync({ shipmentId, eventCode: 'PICKED_UP', storeId });
    if (leg.ok === true) completed.push(leg.task.id);
  }
  const recorded = await submitEventsAsync({
    sourceCode: 'scanner-app',
    credentials: source?.credentialsRef ?? null,
    events,
    actor: who,
  }).catch((err) => ({ ok: false, reason: err.message, accepted: 0 }));
  const saved = await pickupRepo().updateAsync({
    ...pickup,
    status: PICKUP_STATE.Collected,
    collectedOnUtc: now(),
    collectedBy: who,
    shipmentIds: shipmentIds.map(Number),
  });
  await auditAsync({
    event: 'AUD-LOG-012',
    area: 'LOG',
    feature: 'PRD-LOG-011',
    entity: 'SellerPickup',
    entityId: saved.id,
    actor: who,
    storeId,
    after: {
      parcels: shipmentIds.length,
      time: saved.collectedOnUtc,
      location: saved.collectionAddress ?? null,
      staff: who,
    },
  });
  return {
    ok: true,
    pickup: saved,
    parcels: shipmentIds.length,
    trackingEvents: recorded.accepted ?? 0,
    tasksCompleted: completed,
    hub: 'PRD-TRK-002',
    label: FG06_LABEL,
  };
}

/** AC-LOG-011-02-03: nothing to collect, so the visit is Missed with a reason, and reschedulable. */
export async function missSellerPickupAsync({
  pickupId, reasonCode = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  if (!reasonCode) return { ok: false, message: 'a missed visit carries a reason', nothingChanged: true };
  const pickup = await pickupRepo().getByIdAsync(Number(pickupId));
  if (!pickup) return { ok: false, message: 'no such collection', nothingChanged: true };
  const saved = await pickupRepo().updateAsync({
    ...pickup, status: PICKUP_STATE.Missed, reasonCode, missedOnUtc: now(),
  });
  return {
    ok: true, pickup: saved, canBeRescheduled: true, storeId, label: FG06_LABEL,
  };
}

export async function rescheduleSellerPickupAsync({
  pickupId, date, from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  const pickup = await pickupRepo().getByIdAsync(Number(pickupId));
  if (!pickup) return { ok: false, message: 'no such collection', nothingChanged: true };
  if (![PICKUP_STATE.Missed, PICKUP_STATE.Scheduled].includes(pickup.status)) {
    return { ok: false, message: `a ${pickup.status} collection cannot be moved`, nothingChanged: true };
  }
  if (!date) return { ok: false, message: 'a collection needs a date', nothingChanged: true };
  const saved = await pickupRepo().updateAsync({
    ...pickup,
    status: PICKUP_STATE.Scheduled,
    date,
    from,
    to,
    rescheduledFrom: pickup.date,
  });
  const vendor = await repository('Vendor').getByIdAsync(Number(pickup.vendorId));
  const told = await sendEventSafelyAsync({
    code: 'Log.SellerPickupScheduled',
    to: vendor?.email ?? null,
    tokens: { 0: date, 1: from ?? '', 2: to ?? '' },
    storeId,
  });
  return {
    ok: true, pickup: saved, notified: told, label: FG06_LABEL,
  };
}

export const sellerPickupsAsync = ({ storeId = 1, vendorId = null, status = null } = {}) => pickupRepo()
  .getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId)
    && (vendorId === null || Number(p.vendorId) === Number(vendorId))
    && (status === null || p.status === status));

/* ======================================= PRD-LOG-011 the operational stage ============ */

/**
 * AC-LOG-011-01-04 and BR-LOG-170: where PRD-ADM-007 shows an open shipment. The rule states the
 * four stages and that the first match in its order applies, and that a shipment which is ready
 * for pickup or delivered is in none of them. The stage definitions themselves are Proposed
 * (MG-06), so the answer carries that.
 */
export async function operationalStageAsync({ shipment, storeId = 1 }) {
  if (!shipment) return { stage: null, reason: 'no shipment' };
  const row = typeof shipment === 'object'
    ? shipment
    : await repository('Shipment').getByIdAsync(Number(shipment));
  if (!row) return { stage: null, reason: 'no such shipment' };
  const done = row.readyForPickupDateUtc || row.deliveryDateUtc || row.deliveredDateUtc
    || row.deliveredOnUtc;
  if (done) {
    return {
      stage: null,
      inNoStage: true,
      reason: 'the parcel is ready for collection or delivered',
      rule: 'BR-LOG-170',
      label: FG06_LABEL,
    };
  }
  const pickups = await pickupRepo().getAllAsync((p) => (p.shipmentIds ?? []).map(Number).includes(Number(row.id))
    || (Number(p.vendorId) === Number(row.vendorId ?? -1)
      && [PICKUP_STATE.Scheduled, PICKUP_STATE.Missed].includes(p.status)));
  const fulfilment = await repository('FulfilmentTask')
    .getOneAsync((t) => Number(t.shipmentId ?? -1) === Number(row.id)
      || Number(t.orderId) === Number(row.orderId));
  const legTasks = await taskRepo().getAllAsync((t) => Number(t.shipmentId) === Number(row.id));
  const lastEvent = (await repository('TrackingEvent')
    .getAllAsync((e) => Number(e.shipmentId ?? -1) === Number(row.id) && e.status === 'Applied'))
    .slice()
    .sort((a, b) => String(b.occurredOnUtc ?? '').localeCompare(String(a.occurredOnUtc ?? '')))[0] ?? null;
  const routeItem = await itemRepo().getOneAsync((i) => Number(i.shipmentId) === Number(row.id)
    && i.status === ROUTE_ITEM_STATE.OutForDelivery);

  const awaitingPickup = pickups.some((p) => [PICKUP_STATE.Scheduled, PICKUP_STATE.Missed].includes(p.status))
    || (fulfilment?.status === 'Allocated' && !fulfilment?.handedOverOnUtc);
  const awaitingSorting = legTasks.some((t) => t.type === TASK_TYPE.sort
    && [TASK_STATE.Created, TASK_STATE.Scheduled].includes(t.status))
    || lastEvent?.eventCode === 'ARRIVED_HUB';
  const awaitingDispatch = ['Packed', 'Staged'].includes(fulfilment?.status ?? '')
    || !row.shippedDateUtc;
  const outForDelivery = Boolean(routeItem) || lastEvent?.eventCode === 'OUT_FOR_DELIVERY';

  // the first matching stage in the order the rule states. The console groups by the stage codes
  // PRD-ORD-002 names on its own stage definitions, so the answer uses those and carries the
  // rule's wording beside them.
  const stage = awaitingPickup
    ? 'AwaitingPickup'
    : (awaitingSorting
      ? 'AwaitingSorting'
      : (awaitingDispatch
        ? 'AwaitingDispatch'
        : (outForDelivery ? 'OutForLastMile' : null)));
  const text = {
    AwaitingPickup: 'awaiting pickup',
    AwaitingSorting: 'awaiting sorting',
    AwaitingDispatch: 'awaiting dispatch',
    OutForLastMile: 'out for last-mile delivery',
  };
  return {
    stage,
    stageText: stage === null ? null : text[stage],
    inNoStage: stage === null,
    stages: Object.keys(text),
    stageWording: Object.values(text),
    rule: 'BR-LOG-170',
    stated: false,
    note: 'the stage definitions are the chapter’s Proposed option',
    orderStageBelongsTo: 'PRD-ORD-001 (BR-ORD-015)',
    storeId,
    label: FG06_LABEL,
  };
}

/* ======================================= PRD-LOG-022 the drop-off ===================== */

/**
 * AC-LOG-022-01-01: what the seller must drop off, and where. The parcels are the shipments of
 * that seller which are not yet dispatched; the outlets are the PRD-LOG-003 outlets that accept
 * drop-offs. Whether an outlet accepts them is an outlet extension, with no value stated here.
 */
export async function dropOffListAsync({ vendorId, storeId = 1 }) {
  const locations = await repository('SellerLocation')
    .getAllAsync((l) => Number(l.vendorId) === Number(vendorId) && l.isActive !== false);
  const prefersDropOff = locations.some((l) => l.preference === 'drop-off');
  const orders = await repository('Order').getAllAsync((o) => Number(o.vendorId ?? -1) === Number(vendorId));
  const parcels = [];
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const shipments = await repository('Shipment')
      .getAllAsync((s) => Number(s.orderId) === Number(order.id) && !s.shippedDateUtc);
    for (const shipment of shipments) {
      // eslint-disable-next-line no-await-in-loop
      const accepted = await acceptanceRepo()
        .getOneAsync((a) => Number(a.shipmentId) === Number(shipment.id));
      if (accepted) continue;
      parcels.push({
        shipmentId: shipment.id,
        orderNumber: order.orderNumber,
        trackingNumber: shipment.trackingNumber ?? null,
        declaredWeightKg: shipment.totalWeight ?? null,
      });
    }
  }
  const outlets = (await repository('StorePickupPoint').getAllAsync(() => true)).filter((o) => o.storeId == null || Number(o.storeId) === Number(storeId));
  const accepting = [];
  for (const outlet of outlets) {
    // eslint-disable-next-line no-await-in-loop
    const extension = await repository('OutletExtension')
      .getOneAsync((e) => Number(e.storePickupPointId) === Number(outlet.id));
    if (extension?.acceptsDropOff === false) continue;
    accepting.push({
      id: outlet.id,
      name: outlet.name,
      city: outlet.city ?? null,
      acceptsDropOff: extension?.acceptsDropOff ?? null,
      stated: extension?.acceptsDropOff !== undefined && extension?.acceptsDropOff !== null,
    });
  }
  return {
    ok: true,
    preference: prefersDropOff ? 'drop-off' : (locations[0]?.preference ?? null),
    preferenceFrom: 'PRD-SEL-018',
    parcels,
    outlets: accepting,
    setting: 'the outlet extension field that says whether an outlet accepts drop-offs',
    label: FG06_LABEL,
  };
}

/**
 * AC-LOG-022-02-01..02-03: the scan at the counter. A code that belongs to no parcel awaiting
 * drop-off is refused with Log.UnknownParcel and the attempt is logged; a weight is recorded
 * where the outlet captures one, and a difference against the declared weight is flagged.
 */
export async function acceptDropOffAsync({
  code, pickupPointId = null, weightKg = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  const who = actor ?? customer?.email ?? 'outlet staff';
  const shipment = await repository('Shipment').getOneAsync((s) => [
    s.trackingNumber, s.shipmentNumber, s.s10Reference,
  ].filter(Boolean).map(String).includes(String(code)));
  const expected = shipment && !shipment.shippedDateUtc;
  if (!shipment || !expected) {
    const attempt = await acceptanceRepo().insertAsync({
      code: String(code),
      storePickupPointId: pickupPointId === null ? null : Number(pickupPointId),
      outcome: 'refused',
      staff: who,
      atUtc: now(),
      reason: shipment ? 'that parcel is already on its way' : 'no parcel awaiting drop-off carries that code',
      storeId: Number(storeId),
    });
    return {
      ok: false,
      messageKey: 'Log.UnknownParcel',
      message: resource('Log.UnknownParcel'),
      attemptLogged: true,
      attemptId: attempt.id,
      label: FG06_LABEL,
    };
  }
  const captureWeight = await getSettingAsync('log.outletweightcapture', storeId);
  const weightStated = captureWeight !== undefined && captureWeight !== null;
  const declared = shipment.totalWeight === null || shipment.totalWeight === undefined
    ? null
    : Number(shipment.totalWeight);
  const captured = captureWeight === true && weightKg !== null ? Number(weightKg) : null;
  const tolerance = await getSettingAsync('log.weightdifferencetolerancekg', storeId);
  const toleranceStated = tolerance !== undefined && tolerance !== null;
  const difference = captured !== null && declared !== null
    ? Number((captured - declared).toFixed(3))
    : null;
  const flagged = difference !== null
    && (toleranceStated ? Math.abs(difference) > Number(tolerance) : difference !== 0);

  const { submitEventsAsync, ensureHubInstalledAsync } = await import('../../product-trk/services/event-hub.js');
  await ensureHubInstalledAsync();
  const source = await repository('TrackingSource').getOneAsync((s) => s.code === 'scanner-app');
  const outlet = pickupPointId === null
    ? null
    : await repository('StorePickupPoint').getByIdAsync(Number(pickupPointId));
  const recorded = await submitEventsAsync({
    sourceCode: 'scanner-app',
    credentials: source?.credentialsRef ?? null,
    events: [{
      reference: shipment.trackingNumber ?? shipment.shipmentNumber,
      code: 'SCAN_IN',
      occurredOnUtc: now(),
      location: outlet?.name ?? null,
      note: `accepted at ${outlet?.name ?? 'the outlet'} by ${who}`,
    }],
    actor: who,
  }).catch((err) => ({ ok: false, accepted: 0, reason: err.message }));

  const saved = await acceptanceRepo().insertAsync({
    shipmentId: Number(shipment.id),
    code: String(code),
    storePickupPointId: pickupPointId === null ? null : Number(pickupPointId),
    outcome: 'accepted',
    staff: who,
    atUtc: now(),
    declaredWeightKg: declared,
    capturedWeightKg: captured,
    weightDifferenceKg: difference,
    weightFlagged: flagged,
    storeId: Number(storeId),
  });
  const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
  const vendor = order?.vendorId ? await repository('Vendor').getByIdAsync(Number(order.vendorId)) : null;
  const receipt = await sendEventSafelyAsync({
    code: 'Log.DropOffAccepted',
    to: vendor?.email ?? null,
    tokens: {
      0: shipment.trackingNumber ?? String(shipment.id),
      1: outlet?.name ?? 'the outlet',
      2: new Date(saved.atUtc).toDateString(),
    },
    storeId,
  });
  await auditAsync({
    event: 'AUD-LOG-012',
    area: 'LOG',
    feature: 'PRD-LOG-022',
    entity: 'Shipment',
    entityId: shipment.id,
    actor: who,
    storeId,
    after: {
      parcels: 1,
      time: saved.atUtc,
      location: outlet?.name ?? null,
      staff: who,
      capturedWeightKg: captured,
      weightFlagged: flagged,
    },
  });
  return {
    ok: true,
    acceptance: saved,
    trackingEvent: { recorded: (recorded.accepted ?? 0) > 0, hub: 'PRD-TRK-002', code: 'ACCEPTED' },
    receipt: { sent: receipt.sent, eventCode: 'Log.DropOffAccepted' },
    weight: {
      captureEnabled: captureWeight === true,
      stated: weightStated,
      setting: 'log.outletweightcapture',
      declared,
      captured,
      difference,
      flagged,
      toleranceStated,
      toleranceSetting: 'log.weightdifferencetolerancekg',
    },
    label: FG06_LABEL,
  };
}

export const dropOffAttemptsAsync = ({ storeId = 1, outcome = null } = {}) => acceptanceRepo()
  .getAllAsync((a) => Number(a.storeId ?? storeId) === Number(storeId)
    && (outcome === null || a.outcome === outcome));

/* ======================================= PRD-LOG-023 the hub hand-over ================ */

/** The hubs and the sequence a parcel is expected to pass, from the postal pack settings. */
export async function saveHubRouteAsync({
  code, name = null, hubs = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Configuration.ManageShippingSettings', customer)) {
    return denied('Configuration.ManageShippingSettings');
  }
  if (!code) return { ok: false, message: 'a hub route needs a code', nothingChanged: true };
  const existing = await hubRouteRepo().getOneAsync((r) => r.code === code
    && Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    name: name ?? code,
    hubs: hubs.map(String),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await hubRouteRepo().updateAsync({ ...existing, ...row })
    : await hubRouteRepo().insertAsync(row);
  return { ok: true, route: saved, label: FG06_LABEL };
}

export const hubRoutesAsync = ({ storeId = 1 } = {}) => hubRouteRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/**
 * AC-LOG-023-01-01 and 01-03: the sorting system's hand-over scans arrive through the PRD-TRK-002
 * ingestion interface, so each is stored with its hub, time and event code; a scan that names a
 * hub no route knows is rejected to the review queue instead of being applied.
 */
export async function receiveHubScansAsync({ scans = [], routeCode = null, storeId = 1 }) {
  const routes = await hubRoutesAsync({ storeId });
  const known = new Set(routes.flatMap((r) => r.hubs.map(String)));
  const { submitEventsAsync, ensureHubInstalledAsync } = await import('../../product-trk/services/event-hub.js');
  await ensureHubInstalledAsync();
  const source = await repository('TrackingSource').getOneAsync((s) => s.code === 'scanner-app');
  const accepted = [];
  const rejected = [];
  for (const scan of scans) {
    if (known.size > 0 && !known.has(String(scan.hub))) {
      rejected.push({
        reference: scan.reference,
        hub: scan.hub,
        reason: `no configured hub route knows the hub ${scan.hub}`,
        goesTo: 'the PRD-TRK-002 review queue',
      });
      continue;
    }
    accepted.push({
      reference: scan.reference,
      code: scan.code ?? 'SCAN_IN',
      occurredOnUtc: scan.atUtc ?? now(),
      location: String(scan.hub),
      note: `hand-over scan at ${scan.hub}`,
    });
  }
  const submitted = accepted.length > 0
    ? await submitEventsAsync({
      sourceCode: 'scanner-app',
      credentials: source?.credentialsRef ?? null,
      events: accepted,
      actor: 'the sorting system',
    }).catch((err) => ({ ok: false, accepted: 0, reason: err.message }))
    : { ok: true, accepted: 0, results: [] };
  // a rejected scan is stored as a rejected event so operations see it in the same queue
  for (const bad of rejected) {
    // eslint-disable-next-line no-await-in-loop
    await repository('TrackingEvent').insertAsync({
      reference: bad.reference,
      sourceCode: String(bad.hub),
      status: 'Rejected',
      rejectionReason: bad.reason,
      receivedOnUtc: now(),
      feature: 'PRD-LOG-023',
      storeId: Number(storeId),
    });
  }
  return {
    ok: true,
    stored: submitted.accepted ?? 0,
    rejected: rejected.length,
    rejections: rejected,
    hubsConfigured: known.size,
    routeCode,
    through: 'PRD-TRK-002',
    label: FG06_LABEL,
  };
}

/**
 * AC-LOG-023-01-02: a parcel that missed an expected hand-over scan is flagged for operations
 * review. The expected sequence is the hub route; the rule is the missed-scan rule of the hub.
 */
export async function missedScanReviewAsync({ routeCode, storeId = 1 }) {
  const route = await hubRouteRepo().getOneAsync((r) => r.code === routeCode
    && Number(r.storeId ?? storeId) === Number(storeId));
  if (!route) return { ok: false, message: 'no such hub route' };
  const shipments = await repository('Shipment').getAllAsync((s) => !s.deliveryDateUtc
    && !s.deliveredOnUtc && Number(s.storeId ?? storeId) === Number(storeId));
  const flagged = [];
  for (const shipment of shipments) {
    // eslint-disable-next-line no-await-in-loop
    const events = await repository('TrackingEvent')
      .getAllAsync((e) => Number(e.shipmentId ?? -1) === Number(shipment.id) && e.status === 'Applied');
    const seen = events.map((e) => String(e.location ?? '')).filter(Boolean);
    if (seen.length === 0) continue;
    const reached = route.hubs.findIndex((h) => String(h) === seen[seen.length - 1]);
    if (reached <= 0) continue;
    const missing = route.hubs.slice(0, reached).filter((h) => !seen.includes(String(h)));
    if (missing.length === 0) continue;
    flagged.push({
      shipmentId: shipment.id,
      reference: shipment.trackingNumber ?? null,
      reachedHub: route.hubs[reached],
      missedHubs: missing,
    });
  }
  return {
    ok: true,
    route: route.code,
    expectedSequence: route.hubs,
    flagged,
    forReviewBy: 'PRD-TRK-002',
    rule: 'the missed-scan rule of the hub route',
    label: FG06_LABEL,
  };
}

/* ======================================= PRD-LOG-024 the route list =================== */

/**
 * AC-LOG-024-01-01: the day's list for one courier. The sequence is the one operations give, or,
 * where no routing provider is installed, postal code and street - which is what the criterion
 * names, so no optimisation of our own is invented.
 */
export async function createRouteListAsync({
  courierId, date, shipmentIds = [], sequence = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  if (!courierId || !date) return { ok: false, message: 'a route list needs a courier and a date', nothingChanged: true };
  const courier = await repository('Customer').getByIdAsync(Number(courierId));
  if (!courier) return { ok: false, message: 'no such courier', nothingChanged: true };
  const rows = [];
  for (const shipmentId of shipmentIds) {
    // eslint-disable-next-line no-await-in-loop
    const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
    if (!shipment) continue;
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
    rows.push({
      shipmentId: Number(shipmentId),
      postalCode: order?.shippingAddress?.zipPostalCode ?? null,
      street: order?.shippingAddress?.address1 ?? null,
      orderNumber: order?.orderNumber ?? null,
    });
  }
  const ordered = Array.isArray(sequence) && sequence.length > 0
    ? sequence
      .map((id) => rows.find((r) => Number(r.shipmentId) === Number(id)))
      .filter(Boolean)
    : rows.slice().sort((a, b) => String(a.postalCode ?? '').localeCompare(String(b.postalCode ?? ''))
      || String(a.street ?? '').localeCompare(String(b.street ?? '')));
  const list = await listRepo().insertAsync({
    courierId: Number(courierId),
    courierName: `${courier.firstName ?? ''} ${courier.lastName ?? ''}`.trim(),
    date,
    createdOnUtc: now(),
    createdBy: customer?.email ?? null,
    storeId: Number(storeId),
  });
  const items = [];
  for (const [index, row] of ordered.entries()) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await itemRepo().insertAsync({
      routeListId: list.id,
      shipmentId: row.shipmentId,
      orderNumber: row.orderNumber,
      sequence: index + 1,
      status: ROUTE_ITEM_STATE.Assigned,
      storeId: Number(storeId),
    }));
  }
  return {
    ok: true,
    list,
    items,
    sequencedBy: Array.isArray(sequence) && sequence.length > 0
      ? 'the order operations gave'
      : 'postal code and street, because no routing provider is installed',
    state: ROUTE_ITEM_STATE.Assigned,
    stateMachine: 'SM-LOG-09',
    label: FG06_LABEL,
  };
}

/** AC-LOG-024-01-02: a courier may open their own list and no other. */
export async function routeListAsync({ listId, customer = null, storeId = 1 }) {
  const list = await listRepo().getByIdAsync(Number(listId));
  if (!list) return { ok: false, message: 'no such route list' };
  const roles = (customer?.roles ?? []).map(String);
  const isCourier = roles.includes('Courier');
  const mine = Number(list.courierId) === Number(customer?.id ?? -1);
  if (isCourier && !mine) {
    return {
      ok: false,
      denied: true,
      message: 'This round belongs to another courier.',
      label: FG06_LABEL,
    };
  }
  if (!isCourier && !await authorizeAsync(OPERATIONS_PERMISSION, customer)) return denied();
  const items = (await itemRepo().getAllAsync((i) => Number(i.routeListId) === Number(list.id)))
    .slice()
    .sort((a, b) => a.sequence - b.sequence);
  return {
    ok: true, list, items, storeId, label: FG06_LABEL,
  };
}

export const routeListsAsync = ({ storeId = 1, courierId = null, date = null } = {}) => listRepo()
  .getAllAsync((l) => Number(l.storeId ?? storeId) === Number(storeId)
    && (courierId === null || Number(l.courierId) === Number(courierId))
    && (date === null || l.date === date));

/**
 * AC-LOG-024-02-01: the courier starts the round, so every stop becomes OutForDelivery and the
 * PRD-TRK-002 hub records an out-for-delivery event per parcel - which is what triggers the
 * PRD-TRK-012 notification. LOG sends nothing itself.
 */
export async function startRoundAsync({ listId, customer = null, storeId = 1 }) {
  const opened = await routeListAsync({ listId, customer, storeId });
  if (opened.ok !== true) return opened;
  const { submitEventsAsync, ensureHubInstalledAsync } = await import('../../product-trk/services/event-hub.js');
  await ensureHubInstalledAsync();
  const source = await repository('TrackingSource').getOneAsync((s) => s.code === 'scanner-app');
  const events = [];
  const moved = [];
  for (const item of opened.items) {
    if (item.status !== ROUTE_ITEM_STATE.Assigned) continue;
    // eslint-disable-next-line no-await-in-loop
    const shipment = await repository('Shipment').getByIdAsync(Number(item.shipmentId));
    if (shipment) {
      events.push({
        reference: shipment.trackingNumber ?? shipment.shipmentNumber,
        code: 'LOAD',
        occurredOnUtc: now(),
        note: 'the round has started',
      });
    }
    // eslint-disable-next-line no-await-in-loop
    moved.push(await itemRepo().updateAsync({
      ...item, status: ROUTE_ITEM_STATE.OutForDelivery, startedOnUtc: now(),
    }));
  }
  const recorded = events.length > 0
    ? await submitEventsAsync({
      sourceCode: 'scanner-app',
      credentials: source?.credentialsRef ?? null,
      events,
      actor: opened.list.courierName ?? 'the courier',
    }).catch((err) => ({ ok: false, accepted: 0, reason: err.message }))
    : { accepted: 0 };
  return {
    ok: true,
    items: moved,
    outForDelivery: moved.length,
    trackingEvents: recorded.accepted ?? 0,
    notifiedBy: 'PRD-TRK-012',
    stateMachine: 'SM-LOG-09',
    label: FG06_LABEL,
  };
}

/**
 * AC-LOG-024-02-02: delivered with accepted proof, so the native delivery runs once (BR-LOG-080);
 * the proof itself and the one call belong to PRD-LOG-012.
 */
export async function deliverRouteItemAsync({
  itemId, method = null, recipientName = null, media = [], collectedCodAmount = null,
  customer = null, storeId = 1,
}) {
  const item = await itemRepo().getByIdAsync(Number(itemId));
  if (!item) return { ok: false, message: 'no such stop' };
  const opened = await routeListAsync({ listId: item.routeListId, customer, storeId });
  if (opened.ok !== true) return opened;
  if (item.status !== ROUTE_ITEM_STATE.OutForDelivery) {
    return { ok: false, message: `a ${item.status} stop cannot be delivered`, nothingChanged: true };
  }
  // the proof is stored first and the native delivery then runs once, both inside PRD-LOG-012
  const { recordProofAsync } = await import('./proof.js');
  const delivered = await recordProofAsync({
    shipmentId: item.shipmentId,
    method: method ?? 'courier confirmation',
    recipientName,
    media,
    collectedCodAmount,
    capturedBy: opened.list.courierName ?? customer?.email ?? 'the courier',
    customer,
    storeId,
  });
  if (delivered.ok !== true) return { ...delivered, nothingChanged: true, label: FG06_LABEL };
  const saved = await itemRepo().updateAsync({
    ...item, status: ROUTE_ITEM_STATE.Delivered, deliveredOnUtc: now(),
  });
  return {
    ok: true,
    item: saved,
    delivered,
    deliveredThrough: 'PRD-LOG-012',
    rule: 'BR-LOG-080',
    label: FG06_LABEL,
  };
}

/** AC-LOG-024-02-03: the attempt failed with a reason, so a PRD-LOG-013 exception opens. */
export async function failRouteItemAsync({
  itemId, reasonCode = null, note = null, customer = null, storeId = 1,
}) {
  const item = await itemRepo().getByIdAsync(Number(itemId));
  if (!item) return { ok: false, message: 'no such stop' };
  const opened = await routeListAsync({ listId: item.routeListId, customer, storeId });
  if (opened.ok !== true) return opened;
  if (!reasonCode) return { ok: false, message: 'a failed attempt carries a reason', nothingChanged: true };
  const { recordFailedAttemptAsync } = await import('./exceptions.js');
  const exception = await recordFailedAttemptAsync({
    shipmentId: item.shipmentId,
    reasonCode,
    note,
    customer,
    actor: opened.list.courierName ?? 'the courier',
    storeId,
  });
  if (exception.ok !== true) return { ...exception, nothingChanged: true };
  const saved = await itemRepo().updateAsync({
    ...item, status: ROUTE_ITEM_STATE.Failed, reasonCode, failedOnUtc: now(),
  });
  return {
    ok: true,
    item: saved,
    exception: exception.exception,
    openedBy: 'PRD-LOG-013',
    label: FG06_LABEL,
  };
}

/* ======================================= the contracts ================================ */

/**
 * PRD-LOG-011 answers the PRD-ADM-007 console through IC-LOG-07 GetOperationalStage, which the
 * one fulfilment-service provider carries, so the stage is delegated there rather than a second
 * provider being registered on the same contract (OVR-REG: one owner).
 *
 * The onward task a return asks for has no contract of its own in the kit - AC-RET-003-04-01 says
 * only "created through LOG-011" - so the seam is registered under its feature.
 */
export function registerTaskContracts() {
  const onward = registerProvider('PRD-LOG-011 onward task', {
    area: 'LOG',
    feature: 'PRD-LOG-011',
    name: 'the onward task of a return handed in at an outlet that is not its destination',
    fn: async ({ returnShipmentId = null, returnReference = null, storeId = 1 }) => createLegTasksAsync({
      returnShipmentId: returnShipmentId ?? returnReference,
      storeId,
    }),
  });
  return { onward };
}

/** The incident a courier's failed stop opens is PRD-LOG-013's; this keeps the import honest. */
export const incidentOwner = recordIncidentAsync;
