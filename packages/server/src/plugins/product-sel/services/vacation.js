// PRD-SEL-019 seller vacation mode.
//
// BR-SEL-018: vacation pauses the listings with reason Vacation and does not change
// Vendor.Active, so the seller's own users keep their portal access (an inactive vendor would be
// challenged by the native ValidateVendor filter). The notice is shown on the vendor page and,
// where unpublished product pages are viewable, on the product page.
// BR-SEL-005: the listings come back only when no pause reason remains - which CAT-022 decides,
// not this module.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { requestPauseAsync, PAUSE_REASON } from './documents.js';
import { applicationForVendorAsync, APPLICATION_STATE } from './applications.js';

const now = () => new Date().toISOString();
const vacationRepo = () => repository('SellerVacation');

export const VACATION_STATE = {
  Scheduled: 'Scheduled',
  Active: 'Active',
  Ended: 'Ended',
};

/** SM-SEL-10, as the chapter states it. */
export const SM_SEL_10 = [
  {
    from: null, trigger: 'seller schedules', to: VACATION_STATE.Scheduled, action: '-',
  },
  {
    from: VACATION_STATE.Scheduled, trigger: 'start time reached (task)', to: VACATION_STATE.Active, action: 'pause reason Vacation',
  },
  {
    from: `${VACATION_STATE.Active} / ${VACATION_STATE.Scheduled}`,
    trigger: 'end time reached or seller ends',
    to: VACATION_STATE.Ended,
    action: 'Vacation reason cleared',
  },
];

export const vacationsAsync = ({ vendorId = null, status = null } = {}) => vacationRepo()
  .getAllAsync((v) => (vendorId === null || Number(v.vendorId) === Number(vendorId))
    && (status === null || v.status === status));

export const currentVacationAsync = async (vendorId) => (await vacationsAsync({ vendorId }))
  .filter((v) => v.status !== VACATION_STATE.Ended)
  .sort((a, b) => String(a.startsOnUtc).localeCompare(String(b.startsOnUtc)))[0] ?? null;

/**
 * AC-SEL-019-01-01: the seller schedules vacation with a start, an end and a message in the
 * languages the shop runs. The message is localized, so it is kept per language.
 */
export async function scheduleAsync({
  vendorId, startsOnUtc, endsOnUtc, message = {}, actor = 'seller', storeId = 1,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (application?.status !== APPLICATION_STATE.Approved) {
    return { ok: false, message: 'vacation is for a seller that is selling' };
  }
  if (!startsOnUtc || !endsOnUtc) return { ok: false, message: 'vacation carries a start and an end' };
  if (String(endsOnUtc) <= String(startsOnUtc)) {
    return { ok: false, message: 'the end of the vacation comes after its start' };
  }
  const localized = typeof message === 'string' ? { 1: message } : message;
  if (Object.keys(localized).length === 0) {
    return { ok: false, message: 'vacation carries a message for customers', messageRequired: true };
  }
  const open = await currentVacationAsync(vendorId);
  if (open) return { ok: false, message: 'this seller already has a vacation scheduled or running', vacation: open };
  const saved = await vacationRepo().insertAsync({
    vendorId: Number(vendorId),
    startsOnUtc,
    endsOnUtc,
    message: localized,
    status: VACATION_STATE.Scheduled,
    scheduledBy: actor,
    scheduledOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SEL-006',
    area: 'SEL',
    feature: 'PRD-SEL-019',
    entity: 'SellerVacation',
    entityId: saved.id,
    actor,
    storeId,
    after: { status: saved.status, startsOnUtc, endsOnUtc },
  });
  return { ok: true, vacation: saved, states: SM_SEL_10 };
}

/** The vacation becomes Active and the listings are paused; Vendor.Active is left alone. */
async function activateAsync({ vacation, actor = 'system', storeId = 1 }) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vacation.vendorId));
  const activeBefore = vendor?.active === true;
  const saved = await vacationRepo().updateAsync({
    ...vacation, status: VACATION_STATE.Active, activatedOnUtc: now(),
  });
  const pause = await requestPauseAsync({
    vendorId: vacation.vendorId,
    reason: PAUSE_REASON.Vacation,
    actor,
    storeId,
    feature: 'PRD-SEL-019',
  });
  const after = await repository('Vendor').getByIdAsync(Number(vacation.vendorId));
  await auditAsync({
    event: 'AUD-SEL-006',
    area: 'SEL',
    feature: 'PRD-SEL-019',
    entity: 'SellerVacation',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: vacation.status },
    after: { status: saved.status, pauseReason: PAUSE_REASON.Vacation, listings: pause.listings },
  });
  return {
    ok: true,
    vacation: saved,
    listingPause: pause,
    listingsPaused: pause.listings ?? 0,
    vendorActiveChanged: activeBefore !== (after?.active === true),
    vendorActive: after?.active === true,
    portalAccessKept: true,
    rule: 'BR-SEL-018',
  };
}

/**
 * AC-SEL-019-01-05: the end time passes, or the seller ends it early. The Vacation reason is
 * cleared; whether the listings come back is CAT-022's answer, because another reason may remain.
 */
export async function endAsync({
  vendorId, actor = 'seller', early = true, storeId = 1,
}) {
  const vacation = await currentVacationAsync(vendorId);
  if (!vacation) return { ok: false, message: 'no vacation is scheduled or running for this seller' };
  const saved = await vacationRepo().updateAsync({
    ...vacation, status: VACATION_STATE.Ended, endedOnUtc: now(), endedEarly: early === true,
  });
  const resume = await requestPauseAsync({
    vendorId,
    reason: PAUSE_REASON.Vacation,
    resume: true,
    actor,
    storeId,
    feature: 'PRD-SEL-019',
  });
  await auditAsync({
    event: 'AUD-SEL-006',
    area: 'SEL',
    feature: 'PRD-SEL-019',
    entity: 'SellerVacation',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: vacation.status },
    after: { status: saved.status, pauseReasonCleared: PAUSE_REASON.Vacation, listings: resume.listings },
  });
  return {
    ok: true,
    vacation: saved,
    pauseReasonCleared: PAUSE_REASON.Vacation,
    listingResume: resume,
    listingsResumed: resume.listings ?? 0,
    stillPaused: resume.stillPaused === true,
    reasonsInForce: resume.reasonsInForce ?? null,
    rule: 'BR-SEL-005',
  };
}

/** The scheduled task: vacations that have reached their start, and those that have ended. */
export async function runVacationTaskAsync({ at = null, storeId = 1 } = {}) {
  const moment = at ?? now();
  const started = [];
  const ended = [];
  for (const vacation of await vacationsAsync({ status: VACATION_STATE.Scheduled })) {
    if (String(vacation.startsOnUtc) <= String(moment)) {
      // eslint-disable-next-line no-await-in-loop
      const activated = await activateAsync({ vacation, actor: 'system', storeId });
      started.push({ vendorId: vacation.vendorId, listingsPaused: activated.listingsPaused });
    }
  }
  for (const vacation of await vacationsAsync({ status: VACATION_STATE.Active })) {
    if (String(vacation.endsOnUtc) <= String(moment)) {
      // eslint-disable-next-line no-await-in-loop
      const finished = await endAsync({
        vendorId: vacation.vendorId, actor: 'system', early: false, storeId,
      });
      ended.push({
        vendorId: vacation.vendorId,
        listingsResumed: finished.listingsResumed,
        stillPaused: finished.stillPaused,
      });
    }
  }
  return {
    ok: true, at: moment, started, ended, states: SM_SEL_10,
  };
}

/**
 * AC-SEL-019-01-02 and 01-03: the notice customers see. The vendor page always shows it while
 * vacation is Active; the product page shows it where unpublished product pages are viewable,
 * and otherwise the page is not found, which is the native behaviour.
 */
export async function vacationNoticeAsync({
  vendorId, surface = 'vendor', languageId = 1, storeId = 1,
}) {
  const vacation = await currentVacationAsync(vendorId);
  const active = vacation?.status === VACATION_STATE.Active;
  if (!active) return { ok: true, show: false, vendorId: Number(vendorId) };
  const sellerMessage = vacation.message?.[String(languageId)]
    ?? vacation.message?.[languageId]
    ?? Object.values(vacation.message ?? {})[0]
    ?? '';
  const notice = {
    messageKey: 'Sel.VacationNotice',
    text: resource('Sel.VacationNotice', {
      0: String(vacation.endsOnUtc).slice(0, 10),
      1: sellerMessage,
    }),
    endsOn: String(vacation.endsOnUtc).slice(0, 10),
    sellerMessage,
  };
  if (surface === 'product') {
    const viewable = await getSettingAsync('catalogsettings.allowviewunpublishedproductpage', storeId);
    if (viewable !== true) {
      return {
        ok: true,
        show: false,
        notFound: true,
        vendorId: Number(vendorId),
        setting: 'catalogsettings.allowviewunpublishedproductpage',
        note: 'with the setting off the paused product page is not found, which is the native behaviour',
      };
    }
    return {
      ok: true, show: true, widgetZone: 'productdetails_top', notice, vendorId: Number(vendorId),
    };
  }
  return {
    ok: true, show: true, widgetZone: 'vendordetails_top', notice, vendorId: Number(vendorId),
  };
}

/** The seller's own vacation page. */
export async function vacationPageAsync({ vendorId, storeId = 1 }) {
  const vacation = await currentVacationAsync(vendorId);
  const past = (await vacationsAsync({ vendorId })).filter((v) => v.status === VACATION_STATE.Ended);
  return {
    ok: true,
    vendorId: Number(vendorId),
    vacation,
    past,
    notice: vacation?.status === VACATION_STATE.Active
      ? await vacationNoticeAsync({ vendorId, surface: 'vendor', storeId })
      : null,
    states: SM_SEL_10,
    rule: 'BR-SEL-018',
    note: 'your portal stays open while you are away; only your listings are paused',
  };
}
