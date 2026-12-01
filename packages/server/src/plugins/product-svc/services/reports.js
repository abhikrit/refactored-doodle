// PRD-SVC-012 Service reports (held by FG-06 and PO-REC-v8). Five reports, each exportable, and
// each scoped to the vendor's own services and resources when a vendor runs it
// (AC-SVC-012-01-05, Customer.VendorId).

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { REPORTS_VIEW, denied } from './resources.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { CLOCK_STATE, CLOCK_TYPE } from './sla.js';
import { STAGE } from './stages.js';

const bookingRepo = () => repository('Booking');
const slotRepo = () => repository('BookingSlot');
const extensionRepo = () => repository('BookingExtension');
const resourceRepo = () => repository('ServiceResource');
const scheduleRepo = () => repository('ResourceSchedule');
const stageRepo = () => repository('ServiceOrderStage');
const clockRepo = () => repository('SlaClock');
const productRepo = () => repository('Product');
const vendorRepo = () => repository('Vendor');

export const HELD_LABEL = 'Prototype default - decision FG-06 pending';

const inPeriod = (value, from, to) => {
  if (!value) return false;
  const at = new Date(value);
  return (from === null || at >= new Date(from)) && (to === null || at <= new Date(to));
};

/** The vendor scope: a vendor user sees only their own services and resources. */
function scopeOf(customer) {
  const vendorId = Number(customer?.vendorId ?? 0);
  return {
    vendorId: vendorId || null,
    vendorScoped: vendorId > 0,
    basis: 'Customer.VendorId',
  };
}

const csv = (rows, columns) => [
  columns.join(','),
  ...rows.map((r) => columns.map((c) => JSON.stringify(r[c] ?? '')).join(',')),
].join('\n');

/**
 * AC-SVC-012-01-01: counts of bookings by service, provider and status for a period, exportable.
 * The statuses are the SM-SVC-02 outcomes plus Confirmed, which is the CAT booking status.
 */
export async function bookingsReportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPORTS_VIEW, customer)) return denied(REPORTS_VIEW);
  if (!await featureEnabledAsync('PRD-SVC-012', storeId)) return featureOff('PRD-SVC-012');
  const scope = scopeOf(customer);
  const bookings = await bookingRepo().getAllAsync(() => true);
  const rows = {};
  let counted = 0;
  for (const booking of bookings) {
    // eslint-disable-next-line no-await-in-loop
    const slot = await slotRepo().getByIdAsync(Number(booking.slotId));
    if (!slot || !inPeriod(slot.start, from, to)) continue;
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(booking.productId));
    if (scope.vendorScoped && Number(product?.vendorId ?? 0) !== scope.vendorId) continue;
    // eslint-disable-next-line no-await-in-loop
    const extension = await extensionRepo().getOneAsync((e) => Number(e.bookingId) === Number(booking.id));
    const status = extension?.outcome ?? booking.status;
    // eslint-disable-next-line no-await-in-loop
    const vendor = product?.vendorId ? await vendorRepo().getByIdAsync(Number(product.vendorId)) : null;
    const key = `${booking.productId}|${product?.vendorId ?? 0}|${status}`;
    rows[key] = rows[key] ?? {
      service: product?.name ?? null,
      productId: booking.productId,
      provider: vendor?.name ?? null,
      vendorId: product?.vendorId ?? null,
      status,
      count: 0,
    };
    rows[key].count += 1;
    counted += 1;
  }
  const list = Object.values(rows);
  return {
    ok: true,
    report: 'Bookings by service, provider and status',
    rows: list,
    total: counted,
    statuses: ['Confirmed', 'Attended', 'CancelledByCustomer', 'CancelledByProvider', 'NoShowCustomer', 'NoShowProvider'],
    ...scope,
    exportable: true,
    file: { name: 'svc-bookings.csv', content: csv(list, ['service', 'provider', 'status', 'count']) },
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-012-01-02: for each resource and period, booked units divided by available units, where
 * available comes from the working hours and the capacity (SVC-002).
 */
export async function utilisationReportAsync({
  from = null, to = null, slotMinutes = 60, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPORTS_VIEW, customer)) return denied(REPORTS_VIEW);
  if (!await featureEnabledAsync('PRD-SVC-012', storeId)) return featureOff('PRD-SVC-012');
  const scope = scopeOf(customer);
  const resources = await resourceRepo().getAllAsync((r) => !scope.vendorScoped
    || Number(r.vendorId) === scope.vendorId);
  const rows = [];
  for (const res of resources) {
    // eslint-disable-next-line no-await-in-loop
    const slots = await slotRepo().getAllAsync((s) => Number(s.resourceId ?? 0) === Number(res.id)
      && inPeriod(s.start, from, to));
    const availableUnits = slots.reduce((sum, s) => sum + Number(s.capacity ?? 1), 0);
    let bookedUnits = 0;
    for (const slot of slots) {
      // eslint-disable-next-line no-await-in-loop
      const taken = await bookingRepo().getAllAsync((b) => Number(b.slotId) === Number(slot.id)
        && ['Confirmed', 'Completed'].includes(b.status));
      bookedUnits += taken.length;
    }
    // eslint-disable-next-line no-await-in-loop
    const schedule = await scheduleRepo().getOneAsync((s) => Number(s.resourceId) === Number(res.id));
    rows.push({
      resourceId: res.id,
      resource: res.name,
      type: res.type,
      vendorId: res.vendorId,
      availableUnits,
      bookedUnits,
      utilisation: availableUnits === 0 ? null : Number((bookedUnits / availableUnits).toFixed(3)),
      availableFrom: 'the working hours and CapacityPerSlot of PRD-SVC-002',
      hasWorkingHours: (schedule?.weeklyHours ?? []).length > 0,
    });
  }
  return {
    ok: true,
    report: 'Provider and resource utilisation',
    rows,
    ...scope,
    exportable: true,
    file: { name: 'svc-utilisation.csv', content: csv(rows, ['resource', 'type', 'availableUnits', 'bookedUnits', 'utilisation']) },
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-012-01-03: counts of Accepted, NotDelivered, Failed and cancelled service lines by
 * service and provider.
 */
export async function completionReportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPORTS_VIEW, customer)) return denied(REPORTS_VIEW);
  if (!await featureEnabledAsync('PRD-SVC-012', storeId)) return featureOff('PRD-SVC-012');
  const scope = scopeOf(customer);
  const stages = await stageRepo().getAllAsync((s) => (!scope.vendorScoped
    || Number(s.vendorId ?? 0) === scope.vendorId)
    && inPeriod(s.createdOnUtc, from, to));
  const counted = [STAGE.Accepted, STAGE.NotDelivered, STAGE.Failed, STAGE.Cancelled];
  const rows = {};
  for (const record of stages) {
    if (!counted.includes(record.stage)) continue;
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(record.productId));
    // eslint-disable-next-line no-await-in-loop
    const vendor = record.vendorId ? await vendorRepo().getByIdAsync(Number(record.vendorId)) : null;
    const key = `${record.productId}|${record.vendorId ?? 0}|${record.stage}`;
    rows[key] = rows[key] ?? {
      service: product?.name ?? null,
      provider: vendor?.name ?? null,
      stage: record.stage,
      count: 0,
    };
    rows[key].count += 1;
  }
  const list = Object.values(rows);
  return {
    ok: true,
    report: 'Completed, not delivered, failed and cancelled services',
    rows: list,
    stages: counted,
    ...scope,
    exportable: true,
    file: { name: 'svc-completion.csv', content: csv(list, ['service', 'provider', 'stage', 'count']) },
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-012-01-04: per service and target - Met, Breached, the share met, and the average time to
 * response and to completion.
 */
export async function slaReportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPORTS_VIEW, customer)) return denied(REPORTS_VIEW);
  if (!await featureEnabledAsync('PRD-SVC-012', storeId)) return featureOff('PRD-SVC-012');
  const scope = scopeOf(customer);
  const clocks = await clockRepo().getAllAsync((c) => inPeriod(c.startUtc, from, to));
  const rows = {};
  for (const clock of clocks) {
    // eslint-disable-next-line no-await-in-loop
    const record = await stageRepo().getOneAsync((s) => Number(s.orderItemId) === Number(clock.orderItemId));
    if (!record) continue;
    if (scope.vendorScoped && Number(record.vendorId ?? 0) !== scope.vendorId) continue;
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(record.productId));
    const key = `${record.productId}|${clock.type}`;
    rows[key] = rows[key] ?? {
      service: product?.name ?? null,
      target: clock.type,
      met: 0,
      breached: 0,
      running: 0,
      hours: [],
    };
    if (clock.status === CLOCK_STATE.Met) rows[key].met += 1;
    else if (clock.status === CLOCK_STATE.Breached) rows[key].breached += 1;
    else rows[key].running += 1;
    if (clock.actualHours !== undefined && clock.actualHours !== null) {
      rows[key].hours.push(Number(clock.actualHours));
    }
  }
  const list = Object.values(rows).map((r) => {
    const closed = r.met + r.breached;
    return {
      service: r.service,
      target: r.target,
      met: r.met,
      breached: r.breached,
      running: r.running,
      shareMet: closed === 0 ? null : Number((r.met / closed).toFixed(3)),
      averageHours: r.hours.length === 0
        ? null
        : Number((r.hours.reduce((s, h) => s + h, 0) / r.hours.length).toFixed(2)),
    };
  });
  return {
    ok: true,
    report: 'Service-level performance',
    rows: list,
    targets: [CLOCK_TYPE.Response, CLOCK_TYPE.Completion],
    ...scope,
    exportable: true,
    file: { name: 'svc-sla.csv', content: csv(list, ['service', 'target', 'met', 'breached', 'shareMet', 'averageHours']) },
    basis: 'REQ-MPC-FR-311 through PRD-SVC-011',
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/** Section 14.1: the no-show report, customer and provider, by service and provider. */
export async function noShowReportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPORTS_VIEW, customer)) return denied(REPORTS_VIEW);
  if (!await featureEnabledAsync('PRD-SVC-012', storeId)) return featureOff('PRD-SVC-012');
  const all = await bookingsReportAsync({
    from, to, customer, storeId,
  });
  if (all.ok !== true) return all;
  const rows = all.rows.filter((r) => ['NoShowCustomer', 'NoShowProvider'].includes(r.status));
  return {
    ok: true,
    report: 'No-shows (customer and provider)',
    rows,
    customerNoShows: rows.filter((r) => r.status === 'NoShowCustomer').reduce((s, r) => s + r.count, 0),
    providerNoShows: rows.filter((r) => r.status === 'NoShowProvider').reduce((s, r) => s + r.count, 0),
    vendorScoped: all.vendorScoped,
    vendorId: all.vendorId,
    exportable: true,
    file: { name: 'svc-no-shows.csv', content: csv(rows, ['service', 'provider', 'status', 'count']) },
  };
}
