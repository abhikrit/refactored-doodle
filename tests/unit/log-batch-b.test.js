// Batch B of PRD-LOG: PRD-LOG-005 the estimated delivery time engine (8 ACs). The cut-off time,
// the handling time and the working-day calendar come from the PRD-ORD-011 ServiceLevel, which is
// the one source BR-LOG-030 names; that entity and its reader are created with this batch, while
// PRD-ORD-011's own criteria are built with the ORD area.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { saveServiceAreaAsync } from '../../packages/server/src/plugins/product-log/services/coverage.js';
import { saveOutletAsync } from '../../packages/server/src/plugins/product-log/services/outlets.js';
import {
  saveDeliveryStandardAsync, deliveryStandardsAsync, edtAsync, dispatchDayOf, storePromiseAsync,
  orderQuoteAsync, runDeliveryWindowTaskAsync,
} from '../../packages/server/src/plugins/product-log/services/edt.js';
import {
  saveServiceLevelAsync, serviceLevelAsync, isWorkingDay,
} from '../../packages/server/src/plugins/product-ord/services/service-levels.js';
import { estimateAsync } from '../../packages/server/src/plugins/product-log/services/estimates.js';
import { deliveryWindowAsync } from '../../packages/server/src/plugins/product-log/services/delivery-data.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const adminAsync = () => repository('Customer').getOneAsync((c) => c.email === 'admin@example.com');
const buyerAsync = () => repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');

const methodAsync = (name) => repository('ShippingMethod').insertAsync({
  name, description: `${name} service`, displayOrder: 10, active: true,
});

/** A Monday 09:00 UTC, so the cut-off and calendar arithmetic is readable. */
const MONDAY = '2026-03-02T09:00:00.000Z';
const SATURDAY = '2026-03-07T09:00:00.000Z';
const SUNDAY = '2026-03-08T09:00:00.000Z';

describe('PRD-LOG-005 the estimated delivery time engine', () => {
  test('AC-LOG-005-02-01', async () => {
    const m = mark();
    const method = await methodAsync(`Standard ${m}`);
    const area = await saveServiceAreaAsync({
      county: `Standard district ${m}`,
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    const denied = await saveDeliveryStandardAsync({
      shippingMethodId: method.id, transitMin: 1, transitMax: 3, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageShippingSettings');

    const saved = await saveDeliveryStandardAsync({
      originId: 1,
      serviceAreaId: area.area.id,
      shippingMethodId: method.id,
      transitMin: 2,
      transitMax: 4,
      departureWeekdays: [1, 3, 5],
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.standard.transitMin, 2);
    assert.equal(saved.standard.transitMax, 4);
    assert.deepEqual(saved.standard.departureWeekdays, [1, 3, 5]);
    // the one source of the cut-off, the handling time and the calendar
    assert.equal(saved.cutOffFrom, 'PRD-ORD-011 ServiceLevel');
    assert.equal(saved.handlingTimeFrom, 'PRD-ORD-011 ServiceLevel');
    assert.equal(saved.calendarFrom, 'PRD-ORD-011 ServiceLevel');
    assert.equal(saved.keepsNoneOfItsOwn, true);
    for (const key of ['cutOffTime', 'handlingTimeDays', 'workingWeekdays', 'calendar']) {
      assert.equal(saved.standard[key], undefined, `the standard keeps no ${key} of its own`);
    }
    const refused = await saveDeliveryStandardAsync({
      shippingMethodId: method.id, transitMin: 5, transitMax: 2, customer: await adminAsync(),
    });
    assert.equal(refused.ok, false);

    const trail = await auditTrailAsync({ entity: 'DeliveryStandard', entityId: saved.standard.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-002'), 'the standard is audited');
    assert.ok((await deliveryStandardsAsync({})).some((s) => Number(s.id) === Number(saved.standard.id)));
  });

  test('AC-LOG-005-01-01', async () => {
    const m = mark();
    const method = await methodAsync(`Cut-off ${m}`);
    const level = await saveServiceLevelAsync({
      shippingMethodId: method.id,
      cutOffTime: '12:00',
      handlingTimeDays: 0,
      workingWeekdays: [1, 2, 3, 4, 5],
      customer: await adminAsync(),
    });
    assert.equal(level.ok, true, JSON.stringify(level));
    await saveDeliveryStandardAsync({
      shippingMethodId: method.id, transitMin: 1, transitMax: 1, customer: await adminAsync(),
    });

    // before the cut-off on a working day: the dispatch day is today
    const early = await edtAsync({
      shippingMethodId: method.id, placedAt: '2026-03-02T09:00:00.000Z',
    });
    assert.equal(early.dispatchDay, '2026-03-02', JSON.stringify(early));
    assert.match(early.reasons.join(' '), /before the cut-off/);

    // after it: the next working day
    const late = await edtAsync({
      shippingMethodId: method.id, placedAt: '2026-03-02T15:00:00.000Z',
    });
    assert.equal(late.dispatchDay, '2026-03-03');
    assert.match(late.reasons.join(' '), /after the cut-off/);

    // on a day that is not a working day: the next working day
    const weekend = await edtAsync({ shippingMethodId: method.id, placedAt: SATURDAY });
    assert.equal(weekend.dispatchDay, '2026-03-09', 'Saturday and Sunday are not working days here');
    assert.match(weekend.reasons.join(' '), /not a working day/);
    assert.equal(isWorkingDay(await serviceLevelAsync({ shippingMethodId: method.id }), SUNDAY), false);
  });

  test('AC-LOG-005-01-02', async () => {
    const m = mark();
    const method = await methodAsync(`Departures ${m}`);
    await saveServiceLevelAsync({
      shippingMethodId: method.id,
      cutOffTime: '16:00',
      handlingTimeDays: 0,
      workingWeekdays: [1, 2, 3, 4, 5],
      customer: await adminAsync(),
    });
    // the transport link departs on Wednesdays and Fridays only
    await saveDeliveryStandardAsync({
      shippingMethodId: method.id,
      transitMin: 1,
      transitMax: 1,
      departureWeekdays: [3, 5],
      customer: await adminAsync(),
    });
    const answer = await edtAsync({ shippingMethodId: method.id, placedAt: MONDAY });
    assert.equal(answer.dispatchDay, '2026-03-04', 'the dispatch day moved to the Wednesday');
    assert.match(answer.reasons.join(' '), /next day the transport link departs/);
    assert.deepEqual(answer.departureWeekdays, [3, 5]);
    // and the transit days are added after that move
    assert.equal(answer.earliest, '2026-03-05');

    const level = await serviceLevelAsync({ shippingMethodId: method.id });
    const standard = (await deliveryStandardsAsync({}))
      .find((s) => Number(s.shippingMethodId) === Number(method.id));
    const { dispatch } = dispatchDayOf({ level, standard, at: new Date(MONDAY) });
    assert.equal(dispatch.toISOString().slice(0, 10), '2026-03-04');
  });

  test('AC-LOG-005-01-03', async () => {
    const m = mark();
    const method = await methodAsync(`Range ${m}`);
    await saveServiceLevelAsync({
      shippingMethodId: method.id,
      cutOffTime: '17:00',
      handlingTimeDays: 1,
      workingWeekdays: [1, 2, 3, 4, 5],
      holidays: ['2026-03-05'],
      customer: await adminAsync(),
    });
    await saveDeliveryStandardAsync({
      shippingMethodId: method.id, transitMin: 1, transitMax: 3, customer: await adminAsync(),
    });
    const answer = await edtAsync({ shippingMethodId: method.id, placedAt: MONDAY });
    assert.equal(answer.messageKey, 'Log.EdtRange');
    assert.equal(answer.message, `Expected delivery: ${answer.earliest} to ${answer.latest}`);
    assert.equal(answer.dispatchDay, '2026-03-02');
    // handling 1 + transit 1 = two working days after the dispatch day, and 5 March is a holiday
    assert.equal(answer.earliest, '2026-03-04');
    assert.equal(answer.latest, '2026-03-09', 'the holiday and the weekend are skipped');
    assert.equal(answer.workingDaysOnly, true);
    assert.ok(answer.latest >= answer.earliest);
  });

  test('AC-LOG-005-01-04', async () => {
    const m = mark();
    const method = await methodAsync(`Fallback ${m}`);
    // no standard for the route: the native transit days of the rate are used
    const native = await edtAsync({
      shippingMethod: { id: method.id, name: `Fallback ${m}`, transitDays: 2 },
      placedAt: MONDAY,
    });
    assert.equal(native.unavailable, undefined);
    assert.equal(native.basis, 'the native transit days of the rate');
    assert.equal(native.transitMin, 2);

    // and with neither a standard nor transit days, the answer says the date is not available
    const nothing = await edtAsync({
      shippingMethod: { id: method.id, name: `Fallback ${m}`, transitDays: 0 },
      placedAt: MONDAY,
    });
    assert.equal(nothing.unavailable, true);
    assert.equal(nothing.messageKey, 'Log.EdtUnavailable');
    assert.equal(nothing.message, 'The expected delivery date is not available.');
    // the CHK-014 contract keeps its own shape: no date is simply no date
    assert.equal(await estimateAsync({
      shippingMethod: { id: method.id, name: `Fallback ${m}`, transitDays: 0 }, storeId: 1,
    }), null);

    // a pickup point with native transit days answers with the date it can be collected
    const outlet = await saveOutletAsync({
      name: `Fallback outlet ${m}`, county: `Fallback district ${m}`, transitDays: 3, customer: await adminAsync(),
    });
    const pickup = await edtAsync({
      pickupPoint: { id: outlet.outlet.id, transitDays: 3 }, placedAt: MONDAY,
    });
    assert.equal(pickup.kind, 'pickup');
    assert.equal(pickup.basis, 'the native transit days of the pickup point');
    assert.match(pickup.collectFrom, /^\d{4}-\d{2}-\d{2}$/);
    const noTransit = await edtAsync({ pickupPoint: { id: outlet.outlet.id, transitDays: null } });
    assert.equal(noTransit.unavailable, true);
    assert.equal(noTransit.messageKey, 'Log.EdtUnavailable');
  });

  test('AC-LOG-005-01-05', async () => {
    const m = mark();
    const method = await methodAsync(`Promise ${m}`);
    await saveServiceLevelAsync({
      shippingMethodId: method.id, cutOffTime: '17:00', handlingTimeDays: 0, customer: await adminAsync(),
    });
    await saveDeliveryStandardAsync({
      shippingMethodId: method.id, transitMin: 1, transitMax: 2, customer: await adminAsync(),
    });
    const answer = await edtAsync({ shippingMethodId: method.id, placedAt: MONDAY });
    const order = await repository('Order').insertAsync({
      orderNumber: `PROMISE-${m}`, customerId: (await buyerAsync()).id, storeId: 1, stage: 'Paid', total: 15,
    });
    const stored = await storePromiseAsync({
      orderId: order.id,
      shippingMethodId: method.id,
      earliest: answer.earliest,
      latest: answer.latest,
      originWarehouseId: null,
    });
    assert.equal(stored.ok, true, JSON.stringify(stored));
    assert.equal(stored.measuredBy, 'PRD-LOG-018');
    const quote = await orderQuoteAsync(order.id);
    assert.equal(quote.promisedEarliest, answer.earliest,
      'the promise is stored with the order, so it can be measured against');
    assert.equal(quote.promisedLatest, answer.latest);
    assert.equal(Number(quote.shippingMethodId), Number(method.id));
  });

  test('AC-LOG-005-01-06', async () => {
    const m = mark();
    const method = await methodAsync(`Contract ${m}`);
    await saveServiceLevelAsync({
      shippingMethodId: method.id, cutOffTime: '17:00', handlingTimeDays: 0, customer: await adminAsync(),
    });
    await saveDeliveryStandardAsync({
      shippingMethodId: method.id, transitMin: 1, transitMax: 2, customer: await adminAsync(),
    });
    const { providers } = await import('../../packages/server/src/core/providers.js');
    const [contract] = providers('IC-LOG-06');
    const asked = await contract.fn({
      operation: 'GetDeliveryEstimate',
      shippingMethod: { id: method.id, name: `Contract ${m}`, transitDays: 0 },
      address: { county: `Contract district ${m}` },
      placedAt: MONDAY,
    });
    assert.ok(asked, JSON.stringify(asked));
    assert.equal(asked.earliest >= '2026-03-02', true, JSON.stringify(asked));
    assert.equal(asked.messageKey, 'Log.EdtRange');

    // for a pickup point the answer is the date from which it can be collected
    const outlet = await saveOutletAsync({
      name: `Contract outlet ${m}`, county: `Contract district ${m}`, transitDays: 2, customer: await adminAsync(),
    });
    const forPickup = await contract.fn({
      operation: 'GetDeliveryEstimate',
      pickupPoint: { id: outlet.outlet.id, transitDays: 2 },
      placedAt: MONDAY,
    });
    assert.equal(forPickup.kind, 'pickup');
    assert.match(forPickup.collectFrom, /^\d{4}-\d{2}-\d{2}$/);

    // and nothing at all where neither a standard nor transit days exist
    const none = await contract.fn({
      operation: 'GetDeliveryEstimate',
      shippingMethod: { id: 0, name: 'Unknown', transitDays: 0 },
    });
    assert.equal(none, null);
  });

  test('AC-LOG-005-01-07', async () => {
    const m = mark();
    const method = await methodAsync(`Window ${m}`);
    await saveServiceLevelAsync({
      shippingMethodId: method.id, cutOffTime: '17:00', handlingTimeDays: 0, customer: await adminAsync(),
    });
    const area = await saveServiceAreaAsync({
      county: `Window district ${m}`,
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveDeliveryStandardAsync({
      serviceAreaId: area.area.id,
      shippingMethodId: method.id,
      transitMin: 2,
      transitMax: 3,
      customer: await adminAsync(),
    });
    const interval = await getSettingAsync('log.deliverywindowtaskintervalseconds', 1);
    const answer = await runDeliveryWindowTaskAsync({ storeId: 1, at: MONDAY });
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 300));
    assert.equal(answer.ran, true);
    assert.ok(answer.written > 0, 'windows were written');
    assert.equal(answer.storeDefaultWritten, true);
    assert.deepEqual(answer.readBy, ['PRD-SRC-018', 'PRD-SRC-004']);
    assert.equal(answer.through, 'IC-LOG-06 GetDeliveryWindow');
    assert.equal(answer.intervalStated, interval !== undefined && interval !== null);

    // the cache is what the listing cards read: one row per product and district, no rate call
    const product = (await repository('Product').getAllAsync((p) => p.published === true
      && p.deleted !== true && p.isShipEnabled !== false))[0];
    const forDistrict = await deliveryWindowAsync({
      productId: product.id, district: `Window district ${m}`,
    });
    assert.ok(forDistrict, 'a window for the district');
    assert.equal(forDistrict.fromCache, true);
    assert.ok(forDistrict.earliestDays >= 1);
    assert.match(forDistrict.text, /Delivery in/);
    const storeDefault = await deliveryWindowAsync({ productId: product.id });
    assert.ok(storeDefault, 'and a store default where no district is chosen');
  });
});
