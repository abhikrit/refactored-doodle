// PRD-EGV-003 Appointments.
//
// Spec: docs/prd/modules/PRD-EGV.md section 7.3; BR-EGV-007; AUD-EGV-001.
//
// An appointment is a CAT-027 direct booking linked to one application: EGV calls IC-CAT-07 Book
// and Release and stores the BookingId; CAT enforces slot capacity (BR-CAT-021). EGV keeps no
// slot or capacity of its own.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './catalogue.js';
import {
  applicationAsync, saveApplicationAsync, recordHistoryAsync,
} from './applications.js';

const now = () => new Date().toISOString();
const applicationRepo = () => repository('ServiceApplication');
const slotRepo = () => repository('BookingSlot');
const bookingRepo = () => repository('Booking');
const reminderRepo = () => repository('EgvAppointmentReminder');

export const APPOINTMENTS_MANAGE = 'EGov.Appointments.CreateEditDelete';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const bookingService = () => providers('IC-CAT-07')[0] ?? null;

/**
 * AC-EGV-003-01-01: the free slots of the outlets that handle the service, and the booking through
 * IC-CAT-07 Book. A full slot is refused with Cat.SlotFull, which CAT owns.
 */
export async function freeSlotsAsync({ productId, outletIds = null, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-EGV-003', storeId)) return featureOff('PRD-EGV-003');
  const slots = await slotRepo().getAllAsync((s) => Number(s.productId) === Number(productId)
    && (outletIds === null || outletIds.map(Number).includes(Number(s.storePickupPointId ?? 0))));
  const free = [];
  for (const slot of slots) {
    // eslint-disable-next-line no-await-in-loop
    const taken = (await bookingRepo().getAllAsync(
      (b) => Number(b.slotId) === Number(slot.id) && ['Held', 'Confirmed', 'Completed'].includes(b.status),
    )).length;
    if (taken < Number(slot.capacity ?? 1)) {
      free.push({
        slotId: slot.id,
        start: slot.start ?? null,
        end: slot.end ?? null,
        outletId: slot.storePickupPointId ?? null,
        capacity: Number(slot.capacity ?? 1),
        taken,
      });
    }
  }
  return {
    ok: true, productId: Number(productId), slots: free, capacityOwnedBy: 'PRD-CAT-027 (BR-CAT-021)',
  };
}

export async function bookAppointmentAsync({
  applicationId, slotId, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-003', storeId)) return featureOff('PRD-EGV-003');
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (customer?.id && Number(application.customerId) !== Number(customer.id)
      && !await authorizeAsync(APPOINTMENTS_MANAGE, customer)) {
    return denied(APPOINTMENTS_MANAGE);
  }
  const service = bookingService();
  if (!service?.fn) return { ok: false, message: 'CAT-027 is not installed' };

  const free = await freeSlotsAsync({ productId: application.productId, storeId });
  if (slotId === undefined || slotId === null) {
    if ((free.slots ?? []).length === 0) {
      return {
        ok: false,
        noSlot: true,
        messageKey: 'Egv.NoSlotAvailable',
        message: resource('Egv.NoSlotAvailable'),
        applicationStaysAt: application.status,
      };
    }
    return { ok: true, offered: free.slots };
  }

  const booked = await service.fn({
    operation: 'Book',
    slotId: Number(slotId),
    customerId: application.customerId ?? customer?.id ?? null,
    reference: `ServiceApplication ${application.id}`,
    storeId,
  });
  if (booked?.ok === false) {
    return {
      ok: false,
      refused: true,
      messageKey: booked.messageKey ?? 'Cat.SlotFull',
      message: booked.message ?? resource('Cat.SlotFull'),
      refusedBy: 'PRD-CAT-027',
    };
  }
  const bookingId = booked?.booking?.id ?? booked?.bookingId ?? null;
  await saveApplicationAsync({ ...application, bookingId });
  await recordHistoryAsync(application.id, {
    status: application.status, note: `appointment booked (booking ${bookingId})`, by: customer?.email ?? 'citizen',
  });
  const slot = await slotRepo().getByIdAsync(Number(slotId));
  const outlet = slot?.storePickupPointId
    ? await repository('StorePickupPoint').getByIdAsync(Number(slot.storePickupPointId))
    : null;
  const notified = await sendEventAsync({
    code: 'Egv.Core.AppointmentConfirmed',
    to: application.customerEmail,
    tokens: {
      Application: application.id,
      Date: slot?.start ?? '',
      Outlet: outlet?.name ?? '',
      Address: outlet?.address1 ?? outlet?.address ?? '',
    },
    storeId,
    feature: 'PRD-EGV-003',
  });
  await scheduleReminderAsync({ applicationId: application.id, bookingId, slotId: Number(slotId), storeId });
  return {
    ok: true,
    bookingId,
    directBooking: true,
    bookingStatus: booked?.booking?.status ?? 'Confirmed',
    contract: 'IC-CAT-07',
    notified,
    shownOnApplicationPage: true,
  };
}

/** AC-EGV-003-02-01: a change is a Release and a new Book; a cancellation is a Release. */
export async function changeAppointmentAsync({
  applicationId, newSlotId = null, customer = null, storeId = 1,
}) {
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (!application.bookingId) return { ok: false, message: 'this application has no appointment' };
  const service = bookingService();
  if (!service?.fn) return { ok: false, message: 'CAT-027 is not installed' };
  const released = await service.fn({
    operation: 'Release', bookingId: Number(application.bookingId), reason: newSlotId ? 'appointment changed' : 'appointment cancelled',
  });
  await saveApplicationAsync({ ...application, bookingId: null });
  await recordHistoryAsync(application.id, {
    status: application.status,
    note: newSlotId ? 'appointment released for a change' : 'appointment cancelled',
    by: customer?.email ?? 'citizen',
  });
  if (!newSlotId) {
    const notified = await sendEventAsync({
      code: 'Egv.Core.AppointmentChanged',
      to: application.customerEmail,
      tokens: { Application: application.id, Date: 'cancelled', Outlet: '' },
      storeId,
      feature: 'PRD-EGV-003',
    });
    return {
      ok: true,
      cancelled: true,
      releasedBookingId: Number(application.bookingId),
      releaseStatus: released?.booking?.status ?? 'Released',
      contract: 'IC-CAT-07',
      notified,
    };
  }
  const booked = await bookAppointmentAsync({
    applicationId, slotId: newSlotId, customer, storeId,
  });
  return {
    ok: booked.ok,
    changed: booked.ok === true,
    releasedBookingId: Number(application.bookingId),
    releaseStatus: released?.booking?.status ?? 'Released',
    newBookingId: booked.bookingId ?? null,
    contract: 'IC-CAT-07',
  };
}

/** AC-EGV-003-02-03: the reminder, at the configured lead time (no default in source). */
export async function scheduleReminderAsync({
  applicationId, bookingId, slotId, storeId = 1,
}) {
  const leadHours = await getSettingAsync('egovsettings.appointmentreminderleadhours', storeId, null);
  const slot = await slotRepo().getByIdAsync(Number(slotId));
  const startsOn = slot?.start ?? null;
  const row = await reminderRepo().insertAsync({
    applicationId: Number(applicationId),
    bookingId: bookingId ?? null,
    slotId: Number(slotId),
    startsOnUtc: startsOn,
    leadHours,
    dueOnUtc: leadHours !== null && startsOn
      ? new Date(new Date(startsOn).getTime() - Number(leadHours) * 3600000).toISOString()
      : null,
    sent: false,
    createdOnUtc: now(),
  });
  return {
    ok: true,
    reminder: row,
    ...(leadHours === null
      ? { _notStatedInSource: 'egovsettings.appointmentreminderleadhours - PRD-EGV section 10.2 states the lead time is a setting with no default' }
      : {}),
  };
}

export async function runReminderTaskAsync({ storeId = 1, nowUtc = null } = {}) {
  if (!await featureEnabledAsync('PRD-EGV-003', storeId)) {
    return { ok: true, skippedStore: storeId, rule: 'BR-EGV-014' };
  }
  const at = nowUtc ?? now();
  const due = await reminderRepo().getAllAsync(
    (r) => r.sent !== true && r.dueOnUtc !== null && r.dueOnUtc <= at,
  );
  const sent = [];
  for (const reminder of due) {
    const application = await applicationRepo().getByIdAsync(Number(reminder.applicationId));
    const slot = await slotRepo().getByIdAsync(Number(reminder.slotId));
    const outlet = slot?.storePickupPointId
      ? await repository('StorePickupPoint').getByIdAsync(Number(slot.storePickupPointId)) : null;
    const notified = await sendEventAsync({
      code: 'Egv.Core.AppointmentReminder',
      to: application?.customerEmail,
      tokens: { Application: reminder.applicationId, Date: reminder.startsOnUtc ?? '', Outlet: outlet?.name ?? '' },
      storeId,
      feature: 'PRD-EGV-003',
    });
    await reminderRepo().updateAsync({ ...reminder, sent: true, sentOnUtc: now() });
    sent.push({ applicationId: reminder.applicationId, notified: notified.sent === true });
  }
  return {
    ok: true, due: due.length, sent, task: 'EgvAppointmentReminderTask',
  };
}

export const remindersAsync = () => reminderRepo().getAllAsync();

/** AC-EGV-003-03-01: the check-in records the time and the staff member; audited. */
export async function checkInAsync({
  applicationId, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-003', storeId)) return featureOff('PRD-EGV-003');
  if (!await authorizeAsync(APPOINTMENTS_MANAGE, customer)) return denied(APPOINTMENTS_MANAGE);
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (!application.bookingId) return { ok: false, message: 'this application has no appointment' };
  const checkedInOnUtc = now();
  await saveApplicationAsync({ ...application, checkedInOnUtc, checkedInBy: customer?.email ?? null });
  await recordHistoryAsync(application.id, {
    status: application.status, note: 'appointment checked in', by: customer?.email ?? null,
  });
  await auditAsync({
    event: 'AUD-EGV-001',
    area: 'EGV',
    feature: 'PRD-EGV-003',
    entity: 'ServiceApplication',
    entityId: application.id,
    actor: customer?.email ?? null,
    after: { checkedInOnUtc, checkedInBy: customer?.email ?? null },
    storeId,
    note: 'appointment check-in',
  });
  return {
    ok: true, applicationId: application.id, checkedInOnUtc, checkedInBy: customer?.email ?? null,
  };
}

export const appointmentAsync = async ({ applicationId, customer = null, storeId = 1 }) => {
  const view = await applicationAsync({ applicationId, customer, storeId });
  return view.ok === true
    ? { ok: true, appointment: view.appointment, applicationId: Number(applicationId) }
    : view;
};
