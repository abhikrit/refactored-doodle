// PRD-SVC-010 Service reminders and follow-up; PRD-SVC-011 Service-level targets for service
// orders; PRD-SVC-012 Service reports. One test per acceptance criterion, named by the AC ID.
//
// SVC-010 and SVC-012 are held by PO-REC-v8 (SVC-012 also by FG-06); SVC-011 is Ready.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';

let api;
let vendorId;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 12; n += 1) {
    await saveSettingAsync(`productfeature.prd-svc-${String(n).padStart(3, '0')}`, true, 0);
  }
  const seller = await repository('Customer').getOneAsync((c) => c.email === 'seller@example.com');
  vendorId = Number(seller.vendorId);
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const inHours = (hours) => new Date(Date.now() + hours * 3600000).toISOString();

async function serviceProductAsync({ name, price = 2000 } = {}) {
  return repository('Product').insertAsync({
    name,
    sku: `SVCE-${name.replace(/\W+/g, '-').toUpperCase()}`,
    price,
    published: true,
    isShipEnabled: false,
    manageInventoryMethod: 'DontManageStock',
    vendorId,
    storeId: 1,
    createdOnUtc: now(),
  });
}

async function serviceOrderAsync({ productId, price = 2000, openStages = true }) {
  const buyer = await api.actorAsync(SESSIONS.buyer);
  const order = await repository('Order').insertAsync({
    customerId: buyer.id,
    orderNumber: `SVCE-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    orderStatus: 'Complete',
    paymentStatus: 'Paid',
    total: price,
    subtotal: price,
    paidDateUtc: now(),
    createdOnUtc: now(),
    storeId: 1,
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: Number(productId),
    quantity: 1,
    unitPrice: price,
    subtotal: price,
    storeId: 1,
  });
  if (openStages) await api.post(`/api/services/orders/${order.id}/open-stages`, {});
  return { order, item, buyer };
}

async function confirmedBookingAsync({ productId, startsInHours = 24, customerSession = SESSIONS.buyer }) {
  const buyer = await api.actorAsync(customerSession);
  const slot = await repository('BookingSlot').insertAsync({
    productId: Number(productId),
    start: inHours(startsInHours),
    end: inHours(startsInHours + 1),
    capacity: 2,
    storeId: 1,
  });
  const booking = await repository('Booking').insertAsync({
    slotId: slot.id,
    productId: Number(productId),
    customerId: buyer.id,
    status: 'Confirmed',
    confirmedOnUtc: now(),
    storeId: 1,
  });
  return { slot, booking, buyer };
}

/* ====================================================== PRD-SVC-010 ==================== */

describe('PRD-SVC-010 service reminders and follow-up', () => {
  test('AC-SVC-010-01-01', async () => {
    // "reminder lead times are set for a service, when the SVC task runs and a Confirmed booking
    //  reaches a lead time, then one reminder per lead time is sent through TRK-005 on the
    //  channels the customer allows; it is not sent twice"
    const product = await serviceProductAsync({ name: 'Reminder service' });
    const rule = await api.post('/api/services/reminders/rule', {
      productId: product.id, leadTimeHours: [48, 24], followUpDelayHours: 24,
    }, SESSIONS.operations);
    assert.equal(rule.ok, true, JSON.stringify(rule));
    // a booking 20 hours away has reached both lead times
    const made = await confirmedBookingAsync({ productId: product.id, startsInHours: 20 });
    const ran = await api.post('/api/services/tasks/reminders', {});
    assert.equal(ran.ok, true, JSON.stringify(ran).slice(0, 200));
    const sent = ran.sent.filter((s) => Number(s.bookingId) === Number(made.booking.id));
    assert.equal(sent.length, 2, 'one reminder per lead time');
    assert.deepEqual(sent.map((s) => s.leadTime).sort((a, b) => a - b), [24, 48]);
    assert.ok(sent.every((s) => s.notification.code === 'Svc.Core.BookingReminder'));
    assert.ok(sent.every((s) => s.notification.sentBy === 'PRD-TRK-005'));
    assert.ok(sent.every((s) => s.channels.length > 0), 'on the channels the customer allows');
    const again = await api.post('/api/services/tasks/reminders', {});
    const resent = again.sent.filter((s) => Number(s.bookingId) === Number(made.booking.id));
    assert.equal(resent.length, 0, 'it is not sent twice');
    assert.ok(again.skipped.some((s) => Number(s.bookingId) === Number(made.booking.id) && s.why === 'already sent'));
    assert.equal(again.rule, 'BR-SVC-080');
  });

  test('AC-SVC-010-01-02', async () => {
    // "a booking is cancelled or rescheduled, when the task runs, then no reminder is sent for the
    //  cancelled slot; reminders follow the new slot"
    const product = await serviceProductAsync({ name: 'Rescheduled reminder service' });
    await api.post('/api/services/reminders/rule', {
      productId: product.id, leadTimeHours: [12], followUpDelayHours: null,
    }, SESSIONS.operations);
    const cancelled = await confirmedBookingAsync({ productId: product.id, startsInHours: 6 });
    await repository('Booking').updateAsync({
      ...await repository('Booking').getByIdAsync(cancelled.booking.id), status: 'Released',
    });
    const ran = await api.post('/api/services/tasks/reminders', {});
    assert.ok(!ran.sent.some((s) => Number(s.bookingId) === Number(cancelled.booking.id)),
      'no reminder for a cancelled booking');
    // a rescheduled booking: the lead time is measured against the slot it points at now
    const moved = await confirmedBookingAsync({ productId: product.id, startsInHours: 200 });
    const first = await api.post('/api/services/tasks/reminders', {});
    assert.ok(!first.sent.some((s) => Number(s.bookingId) === Number(moved.booking.id)),
      'the far slot has not reached the lead time');
    const nearer = await repository('BookingSlot').insertAsync({
      productId: product.id, start: inHours(6), end: inHours(7), capacity: 2, storeId: 1,
    });
    await repository('Booking').updateAsync({
      ...await repository('Booking').getByIdAsync(moved.booking.id), slotId: nearer.id,
    });
    const second = await api.post('/api/services/tasks/reminders', {});
    const forNew = second.sent.find((s) => Number(s.bookingId) === Number(moved.booking.id));
    assert.ok(forNew, 'the reminder follows the new slot');
    assert.equal(forNew.slotStart, nearer.start);
  });

  test('AC-SVC-010-02-01', async () => {
    // "a service line becomes Accepted, when the follow-up delay passes, then a feedback request
    //  is sent with a link to the product review form; only one request per order line"
    const product = await serviceProductAsync({ name: 'Feedback service' });
    await api.post('/api/services/reminders/rule', {
      productId: product.id, leadTimeHours: [], followUpDelayHours: 0,
    }, SESSIONS.operations);
    const made = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/stages/confirm', {
      orderItemId: made.item.id, scheduledForUtc: inHours(1),
    }, SESSIONS.seller);
    await api.post('/api/services/stages/start', { orderItemId: made.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/complete', {
      orderItemId: made.item.id, completionNote: 'done',
    }, SESSIONS.seller);
    await api.post('/api/services/stages/accept', { orderItemId: made.item.id }, SESSIONS.buyer);
    const ran = await api.post('/api/services/tasks/feedback', {});
    assert.equal(ran.ok, true, JSON.stringify(ran).slice(0, 200));
    const sent = ran.sent.find((s) => Number(s.orderItemId) === Number(made.item.id));
    assert.ok(sent, JSON.stringify(ran));
    assert.equal(sent.notification.code, 'Svc.Core.FeedbackRequest');
    assert.equal(sent.reviewLink, `/productreviews/${product.id}`, 'a link to the review form');
    assert.equal(sent.reviewFeature, 'PRD-CAT-029');
    const again = await api.post('/api/services/tasks/feedback', {});
    assert.ok(!again.sent.some((s) => Number(s.orderItemId) === Number(made.item.id)),
      'only one request per order line');
  });

  test('AC-SVC-010-02-02', async () => {
    // "the customer has opted out of feedback messages (TRK-006), when the follow-up is due, then
    //  no request is sent"
    const product = await serviceProductAsync({ name: 'Opted-out feedback service' });
    await api.post('/api/services/reminders/rule', {
      productId: product.id, leadTimeHours: [], followUpDelayHours: 0,
    }, SESSIONS.operations);
    const made = await serviceOrderAsync({ productId: product.id });
    // the customer turns off every channel for the category the request belongs to
    for (const channel of ['email', 'sms']) {
      // eslint-disable-next-line no-await-in-loop
      await repository('NotificationPreference').insertAsync({
        customerId: made.buyer.id, channel, category: 'Marketing', optedOut: true, storeId: 1,
      });
    }
    await api.post('/api/services/stages/confirm', {
      orderItemId: made.item.id, scheduledForUtc: inHours(1),
    }, SESSIONS.seller);
    await api.post('/api/services/stages/start', { orderItemId: made.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/complete', {
      orderItemId: made.item.id, completionNote: 'done',
    }, SESSIONS.seller);
    await api.post('/api/services/stages/accept', { orderItemId: made.item.id }, SESSIONS.buyer);
    const ran = await api.post('/api/services/tasks/feedback', {});
    assert.ok(!ran.sent.some((s) => Number(s.orderItemId) === Number(made.item.id)),
      'no request is sent');
    const skipped = ran.skipped.find((s) => Number(s.orderItemId) === Number(made.item.id));
    assert.ok(skipped, JSON.stringify(ran.skipped));
    assert.equal(skipped.why, 'the customer has opted out of feedback messages');
  });

  test('AC-SVC-010-01-03', async () => {
    // "the feature state productfeature.<prd-id> of PRD-SVC-010 is off for store S, when the SVC
    //  reminder task runs, then no reminder or feedback request is sent for bookings or order
    //  lines of S (BR-SVC-100)"
    await saveSettingAsync('productfeature.prd-svc-010', false, 0);
    const product = await serviceProductAsync({ name: 'Feature-off reminder service' });
    await api.post('/api/services/reminders/rule', {
      productId: product.id, leadTimeHours: [12], followUpDelayHours: 0,
    }, SESSIONS.operations);
    await confirmedBookingAsync({ productId: product.id, startsInHours: 6 });
    const reminders = await api.post('/api/services/tasks/reminders', {});
    assert.equal(reminders.featureOff, true);
    assert.equal(reminders.ran, false, 'the task does not run for that store');
    assert.deepEqual(reminders.sent, []);
    assert.equal(reminders.contract, 'IC-PLT-02');
    assert.equal(reminders.rule, 'BR-SVC-100');
    const feedback = await api.post('/api/services/tasks/feedback', {});
    assert.equal(feedback.featureOff, true);
    assert.deepEqual(feedback.sent, []);
    await saveSettingAsync('productfeature.prd-svc-010', true, 0);
    const back = await api.post('/api/services/tasks/reminders', {});
    assert.equal(back.ran, true, 'and it runs again when the feature is on');
  });
});

/* ====================================================== PRD-SVC-011 ==================== */

describe('PRD-SVC-011 service-level targets', () => {
  test('AC-SVC-011-01-01', async () => {
    // "a target set is saved for a service with a response target, a completion target and the
    //  start point of each clock, then it is versioned with an effective date; orders keep the
    //  version in force when placed; audited (AUD-SVC-003)"
    const product = await serviceProductAsync({ name: 'SLA target service' });
    const saved = await api.post('/api/services/sla/targets', {
      productId: product.id,
      responseHours: 2,
      completionHours: 72,
      responseStartPoint: 'OrderPlaced',
      completionStartPoint: 'OrderPlaced',
      atRiskPercent: 80,
      escalationLevels: [{ level: 1, afterHours: 0, recipients: ['Operations'] }],
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
    }, SESSIONS.operations);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.version, 1);
    assert.equal(saved.versioned, true);
    const bad = await api.post('/api/services/sla/targets', {
      productId: product.id, responseHours: 1, completionHours: 2, responseStartPoint: 'Whenever',
    }, SESSIONS.operations);
    assert.equal(bad.ok, false, 'a clock starts when the order is placed or at the scheduled start');
    const made = await serviceOrderAsync({ productId: product.id });
    const applied = await api.get(`/api/services/sla/targets?orderItemId=${made.item.id}`);
    assert.equal(applied.version, 1, 'the order keeps the version in force when it was placed');
    assert.equal(applied.responseHours, 2);
    const trail = await auditTrailAsync({ entity: 'ServicePolicy', entityId: saved.policy.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SVC-003'), 'AUD-SVC-003 is written');
  });

  test('AC-SVC-011-02-01', async () => {
    // "a service order line starts its SLA clocks, when the targets apply, then the response due
    //  time (until Confirmed) and completion due time (until Completed) are computed and stored on
    //  the SlaClock"
    const product = await serviceProductAsync({ name: 'SLA clock service' });
    await api.post('/api/services/sla/targets', {
      productId: product.id, responseHours: 2, completionHours: 72, atRiskPercent: 80,
    }, SESSIONS.operations);
    const made = await serviceOrderAsync({ productId: product.id });
    const started = await api.post('/api/services/sla/start', { orderItemId: made.item.id });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.clocks.length, 2);
    assert.equal(started.stateModel, 'SM-SVC-05');
    const response = started.clocks.find((c) => c.type === 'Response');
    const completion = started.clocks.find((c) => c.type === 'Completion');
    assert.equal(response.status, 'Running');
    assert.ok(response.dueUtc, 'the response due time is stored');
    assert.ok(completion.dueUtc);
    const span = (new Date(response.dueUtc) - new Date(response.startUtc)) / 3600000;
    assert.equal(Math.round(span), 2, 'two hours to respond');
    const completionSpan = (new Date(completion.dueUtc) - new Date(completion.startUtc)) / 3600000;
    assert.equal(Math.round(completionSpan), 72);
  });

  test('AC-SVC-011-02-02', async () => {
    // "the at-risk threshold of a clock is reached before the stage is reached, when the SVC task
    //  runs, then the clock becomes AtRisk and the first escalation level is notified"
    const product = await serviceProductAsync({ name: 'At-risk service' });
    await api.post('/api/services/sla/targets', {
      productId: product.id,
      responseHours: 10,
      completionHours: 100,
      atRiskPercent: 50,
      escalationLevels: [
        { level: 1, afterHours: 0, recipients: ['Operations'] },
        { level: 2, afterHours: 4, recipients: ['Administrators'] },
      ],
    }, SESSIONS.operations);
    const made = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/sla/start', { orderItemId: made.item.id });
    // move the clock's start back so more than half its span has passed
    for (const clock of await repository('SlaClock')
      .getAllAsync((c) => Number(c.orderItemId) === Number(made.item.id) && c.type === 'Response')) {
      await repository('SlaClock').updateAsync({
        ...clock, startUtc: inHours(-6), dueUtc: inHours(4),
      });
    }
    const ran = await api.post('/api/services/tasks/sla', {});
    assert.equal(ran.ok, true, JSON.stringify(ran).slice(0, 200));
    const flagged = ran.atRisk.find((a) => a.sent === true);
    assert.ok(flagged, JSON.stringify(ran.atRisk));
    assert.equal(flagged.level, 1, 'the first escalation level');
    assert.equal(flagged.notifications[0].code, 'Svc.Core.SlaAtRisk');
    const clock = (await repository('SlaClock')
      .getAllAsync((c) => Number(c.orderItemId) === Number(made.item.id) && c.type === 'Response'))[0];
    assert.equal(clock.status, 'AtRisk');
  });

  test('AC-SVC-011-02-03', async () => {
    // "a due time passes before the stage is reached, when the SVC task runs, then the clock
    //  becomes Breached, each escalation level is notified in turn at its configured interval, and
    //  the breach is recorded for reports"
    const product = await serviceProductAsync({ name: 'Breached service' });
    await api.post('/api/services/sla/targets', {
      productId: product.id,
      responseHours: 2,
      completionHours: 4,
      atRiskPercent: 80,
      escalationLevels: [
        { level: 1, afterHours: 0, recipients: ['Operations'] },
        { level: 2, afterHours: 2, recipients: ['Administrators'] },
      ],
    }, SESSIONS.operations);
    const made = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/sla/start', { orderItemId: made.item.id });
    for (const clock of await repository('SlaClock')
      .getAllAsync((c) => Number(c.orderItemId) === Number(made.item.id))) {
      await repository('SlaClock').updateAsync({
        ...clock, startUtc: inHours(-10), dueUtc: inHours(-5),
      });
    }
    const first = await api.post('/api/services/tasks/sla', {});
    const breached = first.breached.filter((b) => b.sent === true);
    assert.ok(breached.length >= 1, JSON.stringify(first.breached));
    assert.deepEqual([...new Set(breached.map((b) => b.level))], [1],
      'level 1 at once, and level 2 not yet: each level waits its configured interval');
    assert.equal(breached[0].notifications[0].code, 'Svc.Core.SlaBreached');
    const clocks = await repository('SlaClock')
      .getAllAsync((c) => Number(c.orderItemId) === Number(made.item.id));
    assert.ok(clocks.every((c) => c.status === 'Breached'));
    assert.ok(clocks.every((c) => c.breachedOnUtc), 'the breach is recorded for reports');
    // once level 2's interval has passed, it is notified in turn
    for (const clock of clocks) {
      await repository('SlaClock').updateAsync({ ...clock, breachedOnUtc: inHours(-3) });
    }
    const second = await api.post('/api/services/tasks/sla', {});
    const later = second.breached.filter((b) => b.sent === true);
    assert.ok(later.some((b) => b.level === 2), JSON.stringify(second.breached));
    assert.ok(!later.some((b) => b.level === 1), 'level 1 is not notified twice');
  });

  test('AC-SVC-011-02-04', async () => {
    // "the stage is reached before the due time, when the stage change is saved, then the clock
    //  becomes Met and no escalation is sent"
    const product = await serviceProductAsync({ name: 'Met service' });
    await api.post('/api/services/sla/targets', {
      productId: product.id,
      responseHours: 24,
      completionHours: 72,
      atRiskPercent: 80,
      escalationLevels: [{ level: 1, afterHours: 0, recipients: ['Operations'] }],
    }, SESSIONS.operations);
    const made = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/sla/start', { orderItemId: made.item.id });
    const confirmed = await api.post('/api/services/stages/confirm', {
      orderItemId: made.item.id, scheduledForUtc: inHours(24),
    }, SESSIONS.seller);
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
    const clocks = await api.get(`/api/services/sla/clocks?orderItemId=${made.item.id}`);
    const response = clocks.find((c) => c.type === 'Response');
    assert.equal(response.status, 'Met', 'the stage was reached in time');
    assert.ok(response.actualHours !== undefined);
    const escalations = await api.get(`/api/services/sla/escalations?clockId=${response.id}`);
    assert.deepEqual(escalations, [], 'no escalation is sent');
  });

  test('AC-SVC-011-03-01', async () => {
    // "targets exist for the service, when the shopper views the service and the order, then the
    //  response and completion targets are shown"
    const product = await serviceProductAsync({ name: 'Promised service' });
    await api.post('/api/services/sla/targets', {
      productId: product.id, responseHours: 4, completionHours: 48,
    }, SESSIONS.operations);
    const onService = await api.get(`/api/services/sla/promised?productId=${product.id}`);
    assert.equal(onService.shown, true);
    assert.equal(onService.responseHours, 4);
    assert.equal(onService.completionHours, 48);
    const made = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/sla/start', { orderItemId: made.item.id });
    const onOrder = await api.get(`/api/services/sla/promised?orderItemId=${made.item.id}`);
    assert.equal(onOrder.shown, true);
    assert.equal(onOrder.responseHours, 4);
    assert.equal(onOrder.clocks.length, 2, 'with the clocks of that line');
    const without = await serviceProductAsync({ name: 'No target service' });
    const none = await api.get(`/api/services/sla/promised?productId=${without.id}`);
    assert.equal(none.shown, false);
    assert.match(none.note, /no target set is configured/);
  });

  test('AC-SVC-011-01-02', async () => {
    // "a service level (for example express or standard) is chosen by the shopper as an attribute
    //  of the service, when the order is placed, then the targets of that service level apply to
    //  the line"
    const product = await serviceProductAsync({ name: 'Service-level service' });
    await api.post('/api/services/sla/targets', {
      productId: product.id, responseHours: 24, completionHours: 120, serviceLevel: null,
    }, SESSIONS.operations);
    await api.post('/api/services/sla/targets', {
      productId: product.id, responseHours: 2, completionHours: 8, serviceLevel: 'express',
    }, SESSIONS.operations);
    const standard = await serviceOrderAsync({ productId: product.id });
    const standardTargets = await api.get(`/api/services/sla/targets?orderItemId=${standard.item.id}`);
    assert.equal(standardTargets.responseHours, 24, 'the general target set applies');
    assert.equal(standardTargets.appliedForLevel, false);
    // a line that carries the service-level attribute
    const express = await serviceOrderAsync({ productId: product.id, openStages: false });
    await repository('OrderItem').updateAsync({
      ...await repository('OrderItem').getByIdAsync(express.item.id),
      attributes: [{ name: 'Service level', value: 'express' }],
    });
    const expressTargets = await api.get(`/api/services/sla/targets?orderItemId=${express.item.id}`);
    assert.equal(expressTargets.responseHours, 2, 'the targets of that service level apply');
    assert.equal(expressTargets.completionHours, 8);
    assert.equal(expressTargets.serviceLevelChosen, 'express');
    assert.equal(expressTargets.appliedForLevel, true);
  });
});

/* ====================================================== PRD-SVC-012 ==================== */

describe('PRD-SVC-012 service reports', () => {
  test('AC-SVC-012-01-01', async () => {
    // "bookings exist, when the bookings report runs for a period, then counts by service,
    //  provider and status are shown and exportable"
    const product = await serviceProductAsync({ name: 'Reported service' });
    const attended = await confirmedBookingAsync({ productId: product.id, startsInHours: 2 });
    await repository('BookingExtension').insertAsync({
      bookingId: attended.booking.id, outcome: 'Attended', rescheduleCount: 0, storeId: 1,
    });
    await confirmedBookingAsync({ productId: product.id, startsInHours: 3 });
    const report = await api.get('/api/services/reports/bookings');
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    assert.equal(report.report, 'Bookings by service, provider and status');
    const rows = report.rows.filter((r) => r.service === 'Reported service');
    assert.ok(rows.some((r) => r.status === 'Attended' && r.count === 1), JSON.stringify(rows));
    assert.ok(rows.some((r) => r.status === 'Confirmed' && r.count === 1));
    assert.ok(rows.every((r) => r.provider !== undefined), 'by provider');
    assert.equal(report.exportable, true);
    assert.match(report.file.content, /service,provider,status,count/, 'exportable');
    assert.deepEqual(report.statuses, [
      'Confirmed', 'Attended', 'CancelledByCustomer', 'CancelledByProvider', 'NoShowCustomer', 'NoShowProvider',
    ]);
  });

  test('AC-SVC-012-01-02', async () => {
    // "resources with capacity exist, when the utilisation report runs, then for each resource and
    //  period, booked units divided by available units is shown"
    const product = await serviceProductAsync({ name: 'Utilised service' });
    const resource = await repository('ServiceResource').insertAsync({
      vendorId, type: 'Staff', name: 'Utilised fitter', serviceProductIds: [product.id], capacityPerSlot: 2, isActive: true, storeId: 1,
    });
    const slot = await repository('BookingSlot').insertAsync({
      productId: product.id, resourceId: resource.id, start: inHours(4), end: inHours(5), capacity: 2, storeId: 1,
    });
    await repository('Booking').insertAsync({
      slotId: slot.id, productId: product.id, status: 'Confirmed', storeId: 1,
    });
    const report = await api.get('/api/services/reports/utilisation');
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    assert.equal(report.report, 'Provider and resource utilisation');
    const row = report.rows.find((r) => Number(r.resourceId) === Number(resource.id));
    assert.ok(row, JSON.stringify(report.rows.slice(0, 3)));
    assert.equal(row.availableUnits, 2);
    assert.equal(row.bookedUnits, 1);
    assert.equal(row.utilisation, 0.5, 'booked divided by available');
    assert.match(row.availableFrom, /PRD-SVC-002/);
  });

  test('AC-SVC-012-01-03', async () => {
    // "service orders exist, when the completion report runs, then counts of Accepted,
    //  NotDelivered, Failed and cancelled service lines by service and provider are shown"
    const product = await serviceProductAsync({ name: 'Completion report service' });
    const accepted = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/stages/confirm', {
      orderItemId: accepted.item.id, scheduledForUtc: inHours(1),
    }, SESSIONS.seller);
    await api.post('/api/services/stages/start', { orderItemId: accepted.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/complete', {
      orderItemId: accepted.item.id, completionNote: 'done',
    }, SESSIONS.seller);
    await api.post('/api/services/stages/accept', { orderItemId: accepted.item.id }, SESSIONS.buyer);
    const disputed = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/stages/confirm', {
      orderItemId: disputed.item.id, scheduledForUtc: inHours(1),
    }, SESSIONS.seller);
    await api.post('/api/services/stages/start', { orderItemId: disputed.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/complete', {
      orderItemId: disputed.item.id, completionNote: 'claimed done',
    }, SESSIONS.seller);
    await api.post('/api/services/stages/not-delivered', {
      orderItemId: disputed.item.id, reason: 'nothing happened',
    }, SESSIONS.buyer);
    const report = await api.get('/api/services/reports/completion');
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    assert.equal(report.report, 'Completed, not delivered, failed and cancelled services');
    const rows = report.rows.filter((r) => r.service === 'Completion report service');
    assert.ok(rows.some((r) => r.stage === 'Accepted' && r.count === 1), JSON.stringify(rows));
    assert.ok(rows.some((r) => r.stage === 'NotDelivered' && r.count === 1));
    assert.deepEqual(report.stages, ['Accepted', 'NotDelivered', 'Failed', 'Cancelled']);
  });

  test('AC-SVC-012-01-04', async () => {
    // "SLA clocks exist, when the SLA report runs, then per service and target: Met, Breached,
    //  share met, and average time to response and completion"
    const product = await serviceProductAsync({ name: 'SLA report service' });
    await api.post('/api/services/sla/targets', {
      productId: product.id, responseHours: 24, completionHours: 72,
    }, SESSIONS.operations);
    const met = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/sla/start', { orderItemId: met.item.id });
    await api.post('/api/services/stages/confirm', {
      orderItemId: met.item.id, scheduledForUtc: inHours(1),
    }, SESSIONS.seller);
    const breached = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/sla/start', { orderItemId: breached.item.id });
    for (const clock of await repository('SlaClock')
      .getAllAsync((c) => Number(c.orderItemId) === Number(breached.item.id) && c.type === 'Response')) {
      await repository('SlaClock').updateAsync({ ...clock, startUtc: inHours(-30), dueUtc: inHours(-6) });
    }
    await api.post('/api/services/tasks/sla', {});
    const report = await api.get('/api/services/reports/sla');
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    assert.equal(report.report, 'Service-level performance');
    const row = report.rows.find((r) => r.service === 'SLA report service' && r.target === 'Response');
    assert.ok(row, JSON.stringify(report.rows.slice(0, 4)));
    assert.equal(row.met, 1);
    assert.equal(row.breached, 1);
    assert.equal(row.shareMet, 0.5, 'the share met');
    assert.ok(row.averageHours !== null, 'the average time');
    assert.deepEqual(report.targets, ['Response', 'Completion']);
    assert.match(report.basis, /REQ-MPC-FR-311/);
  });

  test('AC-SVC-012-01-05', async () => {
    // "a vendor user runs any service report, when the report is shown, then only the vendor own
    //  services and resources are included"
    const mine = await serviceProductAsync({ name: 'My vendor service' });
    const otherVendor = await repository('Vendor').insertAsync({ name: 'Another provider', storeId: 1 });
    const theirs = await repository('Product').insertAsync({
      name: 'Their vendor service',
      sku: 'OTHER-SVC-1',
      price: 100,
      published: true,
      isShipEnabled: false,
      vendorId: otherVendor.id,
      storeId: 1,
    });
    const minebooking = await confirmedBookingAsync({ productId: mine.id, startsInHours: 2 });
    await confirmedBookingAsync({ productId: theirs.id, startsInHours: 2 });
    await repository('ServiceResource').insertAsync({
      vendorId: otherVendor.id, type: 'Staff', name: 'Their fitter', serviceProductIds: [theirs.id], capacityPerSlot: 1, isActive: true, storeId: 1,
    });
    const asVendor = await api.get('/api/services/reports/bookings', SESSIONS.seller);
    assert.equal(asVendor.ok, true, JSON.stringify(asVendor).slice(0, 200));
    assert.equal(asVendor.vendorScoped, true);
    assert.equal(asVendor.basis, 'Customer.VendorId');
    assert.ok(asVendor.rows.some((r) => r.service === 'My vendor service'), 'own services are included');
    assert.ok(!asVendor.rows.some((r) => r.service === 'Their vendor service'), 'another vendor is not');
    const utilisation = await api.get('/api/services/reports/utilisation', SESSIONS.seller);
    assert.equal(utilisation.vendorScoped, true);
    assert.ok(!utilisation.rows.some((r) => r.resource === 'Their fitter'), 'nor their resources');
    const asAdmin = await api.get('/api/services/reports/bookings');
    assert.equal(asAdmin.vendorScoped, false);
    assert.ok(asAdmin.rows.some((r) => r.service === 'Their vendor service'), 'an administrator sees both');
  });

  test('AC-SVC-012-01-06-no-shows', async () => {
    // section 14.1: the no-show report, customer and provider
    const product = await serviceProductAsync({ name: 'No-show report service' });
    const made = await confirmedBookingAsync({ productId: product.id, startsInHours: -2 });
    await repository('BookingExtension').insertAsync({
      bookingId: made.booking.id, outcome: 'NoShowCustomer', rescheduleCount: 0, storeId: 1,
    });
    const report = await api.get('/api/services/reports/no-shows');
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 200));
    assert.equal(report.report, 'No-shows (customer and provider)');
    assert.ok(report.customerNoShows >= 1);
    assert.match(report.file.content, /service,provider,status,count/);
  });
});
