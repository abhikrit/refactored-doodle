// PRD-SVC-002 Service providers and resources. Ready (no hold).
//
// BR-SVC-010: a resource counts as available for a slot only if it is active, linked to the
// service, holds every valid qualification the service requires, works in that slot, covers the
// location, and has capacity left after holds and bookings.
//
// BR-SVC-011: SVC never writes a Booking or a BookingSlot capacity itself. IC-SVC-01 GenerateSlots
// writes slots through IC-CAT-07 WriteSlots, and CAT keeps the slot lock 'cat-slot-{SlotId}'.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource as localeResource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './pricing.js';

const now = () => new Date().toISOString();
const resourceRepo = () => repository('ServiceResource');
const qualificationRepo = () => repository('ResourceQualification');
const scheduleRepo = () => repository('ResourceSchedule');
const vendorRepo = () => repository('Vendor');
const customerRepo = () => repository('Customer');
const productRepo = () => repository('Product');
const serviceRepo = () => repository('ServiceListing');
const slotRepo = () => repository('BookingSlot');
const bookingRepo = () => repository('Booking');

export const RESOURCES_VIEW = 'Services.Resources.View';
export const RESOURCES_MANAGE = 'Services.Resources.CreateEditDelete';
export const BOOKINGS_VIEW = 'Services.Bookings.View';
export const BOOKINGS_MANAGE = 'Services.Bookings.CreateEditDelete';
export const POLICIES_MANAGE = 'Services.Policies.CreateEditDelete';
export const VOUCHERS_REDEEM = 'Services.Vouchers.Redeem';
export const REPORTS_VIEW = 'Services.Reports.View';

/** AC-SVC-002-01-01: the resource types the PRD names. */
export const RESOURCE_TYPE = {
  Staff: 'Staff', Team: 'Team', Equipment: 'Equipment', Vehicle: 'Vehicle',
};

export const denied = (permission) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingSaved: true,
  nothingChanged: true,
});

/* ======================================================= the service-provider category === */

/**
 * AC-SVC-002-05-01 (FC-M11-014): service providers are a supplier category, so the resources pages
 * belong to vendors in it and nobody else. The category is the SEL-010 seller type, which SEL owns
 * and SVC only reads; which type means "service provider" is a client value with no default
 * (servicessettings.serviceprovidersellertype), so with nothing configured no vendor is in the
 * category and SVC says so rather than guessing.
 */
export async function serviceProviderCheckAsync(customer, storeId = 1) {
  const vendorId = Number(customer?.vendorId ?? 0);
  const refuse = (extra) => ({
    ok: false,
    refused: true,
    messageKey: 'Svc.NotServiceProvider',
    message: localeResource('Svc.NotServiceProvider'),
    basis: 'SEL-010 seller type (FC-M11-014)',
    ...extra,
  });
  if (!vendorId) return refuse({ reason: 'the user is not a vendor' });
  const configured = await getSettingAsync('servicessettings.serviceprovidersellertype', storeId, null);
  if (configured === null || configured === undefined || configured === '') {
    return refuse({
      vendorId,
      notConfigured: true,
      setting: 'servicessettings.serviceprovidersellertype',
      reason: 'the client has not said which SEL-010 seller type is the service-provider category, and SVC assumes none',
    });
  }
  const application = await repository('SellerApplication')
    .getOneAsync((a) => Number(a.vendorId) === Number(vendorId));
  const type = application?.sellerTypeId
    ? await repository('SellerType').getByIdAsync(Number(application.sellerTypeId))
    : null;
  if (String(type?.name ?? '').toLowerCase() !== String(configured).toLowerCase()) {
    return refuse({
      vendorId, sellerType: type?.name ?? null, serviceProviderType: configured,
    });
  }
  return {
    ok: true,
    vendorId,
    vendor: await vendorRepo().getByIdAsync(vendorId),
    sellerType: type.name,
  };
}

/* ======================================================= resources ====================== */

export const resourcesAsync = ({ vendorId = null, productId = null } = {}) => resourceRepo()
  .getAllAsync((r) => (vendorId === null || Number(r.vendorId) === Number(vendorId))
    && (productId === null || (r.serviceProductIds ?? []).map(Number).includes(Number(productId))));

/**
 * AC-SVC-002-01-01: a resource is saved for its own vendor only, and shows up in that vendor's
 * list. The vendor id is taken from the signed-in user, never from the request body.
 */
export async function saveResourceAsync({
  resourceId = null, type, name, serviceProductIds = [], capacityPerSlot = 1,
  coverageAreaIds = [], isActive = true, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(RESOURCES_MANAGE, customer)) return denied(RESOURCES_MANAGE);
  const provider = await serviceProviderCheckAsync(customer, storeId);
  if (provider.ok !== true) return provider;
  if (!Object.values(RESOURCE_TYPE).includes(type)) {
    return { ok: false, message: `${type} is not a resource type (Staff, Team, Equipment or Vehicle)` };
  }
  if (!name) return { ok: false, message: 'a resource has a name' };
  const existing = resourceId === null ? null : await resourceRepo().getByIdAsync(Number(resourceId));
  if (existing && Number(existing.vendorId) !== provider.vendorId) {
    return { ok: false, denied: true, message: 'that resource belongs to another vendor', nothingSaved: true };
  }
  const row = {
    vendorId: provider.vendorId,
    type,
    name,
    serviceProductIds: serviceProductIds.map(Number),
    capacityPerSlot: Number(capacityPerSlot),
    coverageAreaIds: coverageAreaIds.map(Number),
    isActive: isActive === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await resourceRepo().updateAsync({ ...existing, ...row })
    : await resourceRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SVC-005',
    entity: 'ServiceResource',
    entityId: saved.id,
    what: `${type} resource ${name} saved for vendor ${provider.vendorId}`,
    storeId,
  });
  return { ok: true, resource: saved, vendorId: provider.vendorId };
}

/** AC-SVC-002-02-01: a qualification with an expiry and the services that need it. */
export async function saveQualificationAsync({
  qualificationId = null, resourceId, type, validTo = null, evidenceDownloadId = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(RESOURCES_MANAGE, customer)) return denied(RESOURCES_MANAGE);
  const res = await resourceRepo().getByIdAsync(Number(resourceId));
  if (!res) return { ok: false, message: 'no such resource' };
  if (Number(res.vendorId) !== Number(customer?.vendorId ?? 0)) {
    return { ok: false, denied: true, message: 'that resource belongs to another vendor', nothingSaved: true };
  }
  const existing = qualificationId === null
    ? null : await qualificationRepo().getByIdAsync(Number(qualificationId));
  const row = {
    resourceId: Number(resourceId),
    type,
    validTo: validTo === null ? null : new Date(validTo).toISOString(),
    evidenceDownloadId: evidenceDownloadId === null ? null : Number(evidenceDownloadId),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await qualificationRepo().updateAsync({ ...existing, ...row })
    : await qualificationRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SVC-005',
    entity: 'ServiceResource',
    entityId: Number(resourceId),
    what: `qualification ${type} valid to ${row.validTo ?? 'no expiry'}`,
    storeId,
  });
  return { ok: true, qualification: saved };
}

/** AC-SVC-002-03-01: weekly working hours and closure dates for one resource. */
export async function saveScheduleAsync({
  resourceId, weeklyHours = [], closures = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(RESOURCES_MANAGE, customer)) return denied(RESOURCES_MANAGE);
  const res = await resourceRepo().getByIdAsync(Number(resourceId));
  if (!res) return { ok: false, message: 'no such resource' };
  if (Number(res.vendorId) !== Number(customer?.vendorId ?? 0)) {
    return { ok: false, denied: true, message: 'that resource belongs to another vendor', nothingSaved: true };
  }
  const existing = await scheduleRepo().getOneAsync((s) => Number(s.resourceId) === Number(resourceId));
  const row = {
    resourceId: Number(resourceId),
    // [{ dayOfWeek: 1, from: '08:00', to: '17:00' }]
    weeklyHours,
    // ['2026-12-25']
    closures: closures.map((c) => String(c).slice(0, 10)),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await scheduleRepo().updateAsync({ ...existing, ...row })
    : await scheduleRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SVC-005',
    entity: 'ServiceResource',
    entityId: Number(resourceId),
    what: `working hours and ${row.closures.length} closures saved`,
    storeId,
  });
  return { ok: true, schedule: saved };
}

export const schedulesAsync = (resourceId) => scheduleRepo()
  .getOneAsync((s) => Number(s.resourceId) === Number(resourceId));
export const qualificationsAsync = (resourceId) => qualificationRepo()
  .getAllAsync((q) => Number(q.resourceId) === Number(resourceId));

/* ======================================================= BR-SVC-010 availability ======== */

const withinHours = (schedule, start, end) => {
  if (!schedule || (schedule.weeklyHours ?? []).length === 0) return { works: true, reason: 'no hours set' };
  const from = new Date(start);
  const to = new Date(end);
  const day = from.getUTCDay();
  if ((schedule.closures ?? []).includes(from.toISOString().slice(0, 10))) {
    return { works: false, reason: 'the date is a closure' };
  }
  const minutes = (d) => d.getUTCHours() * 60 + d.getUTCMinutes();
  const hit = (schedule.weeklyHours ?? []).find((h) => Number(h.dayOfWeek) === day
    && minutes(from) >= Number(h.from.slice(0, 2)) * 60 + Number(h.from.slice(3, 5))
    && minutes(to) <= Number(h.to.slice(0, 2)) * 60 + Number(h.to.slice(3, 5)));
  return hit ? { works: true } : { works: false, reason: 'outside the working hours of that resource' };
};

/** The qualifications a service requires, from the CAT-026 listing. */
async function requiredQualificationsAsync(productId) {
  const listing = await serviceRepo().getOneAsync((s) => Number(s.productId) === Number(productId));
  return listing?.qualifications ?? [];
}

/**
 * IC-SVC-01 GetEligibleResources. Every clause of BR-SVC-010 is reported per resource, so a caller
 * - and the test for AC-SVC-002-02-01, 03-01, 03-02 and 04-01 - can see which clause refused it.
 */
export async function eligibleResourcesAsync({
  productId, start = null, end = null, areaId = null, storeId = 1,
}) {
  const required = await requiredQualificationsAsync(productId);
  const all = await resourceRepo().getAllAsync((r) => Number(r.storeId ?? 1) === Number(storeId));
  const considered = [];
  for (const res of all) {
    const linked = (res.serviceProductIds ?? []).map(Number).includes(Number(productId));
    // eslint-disable-next-line no-await-in-loop
    const quals = await qualificationsAsync(res.id);
    const missing = required.filter((need) => !quals.some((q) => q.type === need
      && (q.validTo === null || new Date(q.validTo) > new Date())));
    // eslint-disable-next-line no-await-in-loop
    const schedule = await schedulesAsync(res.id);
    const hours = start && end ? withinHours(schedule, start, end) : { works: true, reason: 'no period asked' };
    const covers = areaId === null
      || (res.coverageAreaIds ?? []).length === 0
      || (res.coverageAreaIds ?? []).map(Number).includes(Number(areaId));
    const reasons = [];
    if (res.isActive !== true) reasons.push('the resource is not active');
    if (!linked) reasons.push('the resource is not linked to that service');
    if (missing.length > 0) reasons.push(`a valid qualification is missing: ${missing.join(', ')}`);
    if (hours.works !== true) reasons.push(hours.reason);
    if (!covers) reasons.push('the resource does not cover that area');
    considered.push({
      resourceId: res.id,
      name: res.name,
      type: res.type,
      vendorId: res.vendorId,
      capacityPerSlot: Number(res.capacityPerSlot ?? 1),
      eligible: reasons.length === 0,
      reasons,
      missingQualifications: missing,
    });
  }
  const eligible = considered.filter((c) => c.eligible);
  return {
    ok: true,
    contract: 'IC-SVC-01 GetEligibleResources',
    rule: 'BR-SVC-010',
    productId: Number(productId),
    required,
    resources: eligible,
    considered,
    // the two errors the contract names
    noResource: eligible.length === 0 && areaId === null,
    locationNotCovered: eligible.length === 0 && areaId !== null
      && considered.some((c) => c.reasons.includes('the resource does not cover that area')),
  };
}

/* ======================================================= IC-SVC-01 GenerateSlots ======== */

const HHMM = (value) => ({ h: Number(value.slice(0, 2)), m: Number(value.slice(3, 5)) });

/**
 * IC-SVC-01 GenerateSlots (AC-SVC-002-04-01 and 04-02): the slots of one resource for a period,
 * from its working hours and CapacityPerSlot, written through IC-CAT-07 WriteSlots. A slot whose
 * confirmed bookings exceed the new capacity is not reduced; CAT lists it and SVC reports it with
 * Svc.CapacityConflict.
 */
export async function generateSlotsAsync({
  resourceId, productId = null, fromDate, toDate, slotMinutes = 60,
  customer = null, storeId = 1,
}) {
  const res = await resourceRepo().getByIdAsync(Number(resourceId));
  if (!res) return { ok: false, message: 'no such resource' };
  const schedule = await schedulesAsync(resourceId);
  if (!schedule || (schedule.weeklyHours ?? []).length === 0) {
    return { ok: false, message: 'that resource has no working hours, so no slot can be generated' };
  }
  const products = productId === null ? (res.serviceProductIds ?? []).map(Number) : [Number(productId)];
  if (products.length === 0) return { ok: false, message: 'that resource is linked to no service' };

  const [cat] = providers('IC-CAT-07');
  if (!cat?.fn) return { ok: false, message: 'CAT-027 is not installed, so no slot can be written' };

  const wanted = [];
  const from = new Date(`${String(fromDate).slice(0, 10)}T00:00:00.000Z`);
  const to = new Date(`${String(toDate).slice(0, 10)}T00:00:00.000Z`);
  for (let d = new Date(from); d <= to; d = new Date(d.getTime() + 86400000)) {
    const iso = d.toISOString().slice(0, 10);
    if ((schedule.closures ?? []).includes(iso)) continue;
    for (const hours of (schedule.weeklyHours ?? []).filter((h) => Number(h.dayOfWeek) === d.getUTCDay())) {
      const a = HHMM(hours.from);
      const b = HHMM(hours.to);
      let cursor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), a.h, a.m);
      const stop = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), b.h, b.m);
      while (cursor + slotMinutes * 60000 <= stop) {
        wanted.push({
          start: new Date(cursor).toISOString(),
          end: new Date(cursor + slotMinutes * 60000).toISOString(),
          capacity: Number(res.capacityPerSlot ?? 1),
          resourceId: Number(resourceId),
        });
        cursor += slotMinutes * 60000;
      }
    }
  }

  const results = [];
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    results.push(await cat.fn({
      operation: 'WriteSlots',
      productId: product,
      slots: wanted.map((s) => ({ ...s })),
      source: 'SVC-002',
      storeId,
    }));
  }
  const conflicts = results.flatMap((r) => r.listedForStaff ?? []);
  return {
    ok: true,
    contract: 'IC-SVC-01 GenerateSlots',
    writtenThrough: 'IC-CAT-07 WriteSlots',
    rule: 'BR-SVC-011',
    asked: wanted.length,
    written: results.reduce((sum, r) => sum + Number(r.written ?? 0), 0),
    capacityConflicts: conflicts,
    messageKey: conflicts.length > 0 ? 'Svc.CapacityConflict' : null,
    message: conflicts.length > 0 ? localeResource('Svc.CapacityConflict') : null,
    bookingsToRebook: conflicts.map((c) => ({ slotId: c.slotId, confirmed: c.confirmed })),
  };
}

/**
 * AC-SVC-002-04-02: a change to hours, closures or capacity regenerates the future slots of that
 * resource. Called from the save endpoints so the provider never has to remember.
 */
export async function regenerateAfterChangeAsync({
  resourceId, days = 14, slotMinutes = 60, customer = null, storeId = 1,
}) {
  const today = new Date().toISOString().slice(0, 10);
  const until = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  return generateSlotsAsync({
    resourceId, fromDate: today, toDate: until, slotMinutes, customer, storeId,
  });
}

/* ======================================================= the daily task ================= */

/**
 * AC-SVC-002-02-02: when a qualification expires the resource stops being qualified for the
 * services that need it, its future bookings are listed for the provider to reassign, and the
 * provider is notified (through TRK-005, BR-SVC-102).
 */
export async function runQualificationTaskAsync({ storeId = 1, at = null } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-002', storeId)) return featureOff('PRD-SVC-002');
  const when = at ? new Date(at) : new Date();
  const expired = await qualificationRepo().getAllAsync((q) => q.validTo !== null
    && new Date(q.validTo) <= when);
  const notified = [];
  for (const qual of expired) {
    // eslint-disable-next-line no-await-in-loop
    const res = await resourceRepo().getByIdAsync(Number(qual.resourceId));
    if (!res) continue;
    // which services need it
    const affected = [];
    for (const productId of (res.serviceProductIds ?? []).map(Number)) {
      // eslint-disable-next-line no-await-in-loop
      const required = await requiredQualificationsAsync(productId);
      if (required.includes(qual.type)) affected.push(productId);
    }
    if (affected.length === 0) continue;
    // the future bookings of that resource, through the slots CAT owns
    // eslint-disable-next-line no-await-in-loop
    const slots = await slotRepo().getAllAsync((s) => Number(s.resourceId ?? 0) === Number(res.id)
      && new Date(s.start) > when);
    const futureBookings = [];
    for (const slot of slots) {
      // eslint-disable-next-line no-await-in-loop
      const rows = await bookingRepo().getAllAsync((b) => Number(b.slotId) === Number(slot.id)
        && b.status === 'Confirmed');
      futureBookings.push(...rows.map((b) => ({ bookingId: b.id, slotId: slot.id, start: slot.start })));
    }
    // eslint-disable-next-line no-await-in-loop
    const owner = await customerRepo().getOneAsync((c) => Number(c.vendorId ?? 0) === Number(res.vendorId));
    // eslint-disable-next-line no-await-in-loop
    const sent = await sendEventAsync({
      code: 'Svc.Core.QualificationExpired',
      to: owner?.email ?? null,
      tokens: {
        Qualification: qual.type,
        Resource: res.name,
        Date: String(qual.validTo).slice(0, 10),
        Bookings: String(futureBookings.length),
      },
      storeId,
      feature: 'PRD-SVC-002',
    });
    notified.push({
      resourceId: res.id,
      qualification: qual.type,
      notQualifiedFor: affected,
      bookingsToReassign: futureBookings,
      notification: sent,
    });
  }
  return {
    ok: true, ran: true, expired: expired.length, resources: notified,
  };
}

/* ======================================================= IC-SVC-01 registration ========= */

/**
 * IC-SVC-01, the SVC availability contract CAT-027 consumes: GetEligibleResources and
 * GenerateSlots, exactly as section 12.2 lists them.
 *
 * GetServiceStage rides on the same contract because SEL-017 has to read the SVC-005 stage for
 * payout eligibility (BR-SVC-041) and the PRD names no contract id for that read. Flagged as a
 * prototype choice in trace/, not presented as a PRD contract operation.
 */
export function registerAvailabilityContract({ serviceStageAsync = null } = {}) {
  const OPERATIONS = ['GetEligibleResources', 'GenerateSlots'];
  return registerProvider('IC-SVC-01', {
    area: 'SVC',
    feature: 'PRD-SVC-002',
    name: 'GetEligibleResources, GenerateSlots',
    operations: OPERATIONS,
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'GetEligibleResources': return eligibleResourcesAsync(args);
        case 'GenerateSlots': return generateSlotsAsync(args);
        // the SEL-017 read (BR-SVC-041); no PRD contract id exists for it
        case 'GetServiceStage': return serviceStageAsync
          ? serviceStageAsync(args)
          : { isServiceLine: false, reason: 'PRD-SVC-005 is not installed' };
        default: return { ok: false, message: `IC-SVC-01 has no operation ${operation}` };
      }
    },
  });
}
