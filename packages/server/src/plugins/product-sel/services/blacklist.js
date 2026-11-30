// PRD-SEL-024 seller blacklisting.
//
// BR-SEL-017: blacklisting a seller suspends it, pauses its listings with reason
// SellerBlacklisted and adds its identifiers (owner and staff email and phone, registration
// number, payout account identifiers) as linked Block entries with the same period.
// BR-SEL-016: Block prevents the actions in its scope; Watch raises a review flag without
// blocking; a Block message never states the reason.
//
// The list itself is PRD-SEL-013 (Platform core): this feature is the seller-shaped use of it,
// so every entry is written through the SEL-013 service and nothing keeps a second list.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import {
  addEntryAsync, revokeEntryAsync, matchAsync, raiseWatchFlagAsync, appealAsync, decideAppealAsync,
  entriesAsync, SUBJECT_TYPE, LIST_TYPE, SCOPE, ENTRY_STATE, APPEAL_STATE,
} from './lists.js';
import { suspendAsync, reinstateAsync } from './verification.js';
import { applicationForVendorAsync, APPLICATION_STATE } from './applications.js';
import { PAUSE_REASON } from './documents.js';
import { maskIdentifier } from './payout-accounts.js';

const now = () => new Date().toISOString();

/**
 * The seller's registration number: the value of the vendor attribute the administrator has
 * named "registration number". No key is hidden here - where the attribute is not configured,
 * there is no number to follow and the answer says so.
 */
export async function registrationNumberOfAsync(vendorId) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  const attributes = await repository('VendorAttribute').getAllAsync(() => true);
  const attribute = attributes
    .find((a) => String(a.name).trim().toLowerCase() === 'registration number') ?? null;
  if (!attribute) return null;
  const values = vendor?.attributes ?? {};
  return values[String(attribute.id)] ?? values[attribute.id] ?? null;
}

/**
 * The identifiers a blacklisting follows (BR-SEL-017). Payout-account identifiers are read for
 * the list and never shown: the entry keeps the value it must recognise, and every screen and
 * answer shows it masked (BR-SEL-008).
 */
export async function linkedIdentifiersAsync(vendorId) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  const customers = await repository('Customer')
    .getAllAsync((c) => Number(c.vendorId) === Number(vendorId));
  const accounts = await repository('SellerPayoutAccount')
    .getAllAsync((a) => Number(a.vendorId) === Number(vendorId));
  const application = await applicationForVendorAsync(vendorId);
  const identifiers = [];
  for (const customer of customers) {
    if (customer.email) {
      identifiers.push({ subjectType: SUBJECT_TYPE.email, value: customer.email, of: 'owner or staff user' });
    }
    if (customer.phone) {
      identifiers.push({ subjectType: SUBJECT_TYPE.phone, value: customer.phone, of: 'owner or staff user' });
    }
  }
  if (vendor?.email) {
    identifiers.push({ subjectType: SUBJECT_TYPE.email, value: vendor.email, of: 'the business' });
  }
  const registration = await registrationNumberOfAsync(vendorId);
  if (registration) {
    identifiers.push({
      subjectType: SUBJECT_TYPE.registrationnumber,
      value: registration,
      of: 'registration number',
    });
  }
  for (const account of accounts) {
    identifiers.push({
      subjectType: SUBJECT_TYPE.payoutaccount,
      value: account.accountIdentifier,
      of: 'payout account',
      payoutAccountId: account.id,
      shown: maskIdentifier(account.accountIdentifier),
    });
  }
  return {
    ok: true,
    identifiers,
    emailsAndPhones: identifiers.filter((i) => i.value !== null).length,
    registrationNumber: registration,
    payoutAccounts: accounts.length,
  };
}

/**
 * AC-SEL-024-01-01: compliance staff blacklist a seller with a reason and a period. The entry is
 * a SEL-013 Block entry on the vendor; the seller is Suspended, its listings are paused with
 * reason SellerBlacklisted and its identifiers follow as linked entries.
 */
export async function blacklistAsync({
  vendorId, reason, startsOnUtc = null, endsOnUtc = null, actor = 'risk', storeId = 1, gateways = null,
}) {
  if (!reason) return { ok: false, message: 'a blacklisting carries its reason' };
  const application = await applicationForVendorAsync(vendorId);
  if (!application) return { ok: false, message: 'no application record for that seller' };
  const entry = await addEntryAsync({
    subjectType: SUBJECT_TYPE.vendor,
    value: vendorId,
    listType: LIST_TYPE.Block,
    scope: SCOPE.all,
    reason,
    startsOnUtc,
    endsOnUtc,
    createdBy: actor,
    storeId,
  });
  if (entry.ok !== true) return entry;

  // the identifiers of the seller, with the same period, each linked to the entry above
  const found = await linkedIdentifiersAsync(vendorId);
  const linked = [];
  for (const identifier of found.identifiers) {
    const value = identifier.value ?? null;
    if (value === null) continue;
    const subjectType = identifier.subjectType;
    // eslint-disable-next-line no-await-in-loop
    const child = await addEntryAsync({
      subjectType,
      value,
      listType: LIST_TYPE.Block,
      scope: SCOPE.sellerapplication,
      reason,
      startsOnUtc,
      endsOnUtc,
      linkedToEntryId: entry.entry.id,
      createdBy: actor,
      storeId,
    });
    if (child.ok === true) {
      linked.push({
        id: child.entry.id,
        of: identifier.of,
        subjectType,
        shown: identifier.shown ?? child.entry.value,
      });
    }
  }

  // the seller stops selling: Suspended (SM-SEL-01) and the listings paused with its own reason
  let suspension = null;
  if (application.status !== APPLICATION_STATE.Suspended) {
    suspension = await suspendAsync({
      vendorId, reason: `blacklisted: ${reason}`, actor, storeId, gateways,
    });
  }
  const pause = await (await import('./documents.js')).requestPauseAsync({
    vendorId,
    reason: PAUSE_REASON.SellerBlacklisted,
    actor,
    storeId,
    feature: 'PRD-SEL-024',
  });
  await auditAsync({
    event: 'AUD-SEL-007',
    area: 'SEL',
    feature: 'PRD-SEL-024',
    entity: 'ListEntry',
    entityId: entry.entry.id,
    actor,
    actorRole: 'Risk',
    reason,
    storeId,
    after: {
      vendorId: Number(vendorId),
      listType: LIST_TYPE.Block,
      scope: SCOPE.all,
      period: { startsOnUtc, endsOnUtc },
      linkedEntries: linked.length,
      suspended: true,
      pauseReason: PAUSE_REASON.SellerBlacklisted,
    },
  });
  return {
    ok: true,
    entry: entry.entry,
    linkedEntries: linked,
    suspension,
    suspended: true,
    listingPause: pause,
    listingsPaused: pause.listings ?? 0,
    pauseReason: PAUSE_REASON.SellerBlacklisted,
    rule: 'BR-SEL-017',
  };
}

/**
 * AC-SEL-024-01-02: an identifier of a blacklisted seller used in a new application. The check
 * is the SEL-013 one, in the seller-application scope; the message says nothing about why.
 */
export async function applicationBlockCheckAsync({
  email = null, phone = null, customerId = null, vendorId = null, registrationNumber = null,
  payoutAccountIdentifier = null, storeId = 1,
}) {
  const verdict = await matchAsync({
    email, phone, customerId, vendorId, payoutAccountIdentifier, scope: SCOPE.sellerapplication,
  });
  if (verdict.blocked === true) {
    return {
      ok: false,
      blocked: true,
      refusedBy: 'PRD-SEL-024',
      messageKey: verdict.messageKey,
      message: verdict.message,
      linkedTo: verdict.blockEntry?.linkedToEntryId ?? null,
      storeId: Number(storeId),
    };
  }
  if (registrationNumber) {
    const byNumber = await matchAsync({
      registrationNumber, scope: SCOPE.sellerapplication,
    });
    if (byNumber.blocked === true) {
      return {
        ok: false,
        blocked: true,
        refusedBy: 'PRD-SEL-024',
        messageKey: byNumber.messageKey,
        message: byNumber.message,
        linkedTo: byNumber.blockEntry?.linkedToEntryId ?? null,
        matchedOn: 'registration number',
      };
    }
  }
  return { ok: true, blocked: false, watch: verdict.watch === true, watchEntry: verdict.watchEntry };
}

/**
 * AC-SEL-024-01-03: a seller on the watch list goes on working; each action it takes is flagged
 * for someone to look at.
 */
export async function flagSellerActionAsync({
  vendorId, action, reference = null, storeId = 1,
}) {
  const verdict = await matchAsync({ vendorId, scope: SCOPE.all });
  if (verdict.watch !== true) {
    return {
      ok: true,
      proceeded: true,
      flagged: false,
      watchSuppressedBy: verdict.watchSuppressedBy ?? null,
    };
  }
  const flag = await raiseWatchFlagAsync({
    entry: verdict.watchEntry,
    subjectType: SUBJECT_TYPE.vendor,
    subjectValue: String(vendorId),
    action,
    vendorId,
    reference,
    storeId,
  });
  return {
    ok: true, proceeded: true, flagged: true, flag: flag.flag, action,
  };
}

/** AC-SEL-024-02-01: the seller appeals from the storefront, because its admin access is gone. */
export async function openSellerAppealAsync({
  vendorId, statement = null, subject = null, storeId = 1,
}) {
  const entry = (await entriesAsync({ listType: LIST_TYPE.Block }))
    .find((e) => e.subjectType === SUBJECT_TYPE.vendor
      && e.value === String(vendorId)
      && e.status === ENTRY_STATE.Active);
  if (!entry) return { ok: false, message: 'this seller is not blacklisted' };
  const opened = await appealAsync({
    entryId: entry.id, statement, subject, storeId,
  });
  return {
    ...opened,
    entryId: entry.id,
    from: 'storefront',
    note: 'the appeal is made in the storefront: a suspended seller has no admin access',
  };
}

/**
 * AC-SEL-024-02-01: Upheld revokes the entry - and the entries linked to it - and reinstates the
 * seller; Dismissed keeps it. The reviewer may not be the person who created the entry.
 */
export async function decideSellerAppealAsync({
  appealId, decision, reason = null, reviewer = 'compliance', storeId = 1, gateways = null,
}) {
  const decided = await decideAppealAsync({
    appealId, decision, reason, reviewer, storeId, gateways,
  });
  if (decided.ok !== true) return decided;
  if (decided.decision !== APPEAL_STATE.Upheld) {
    return { ...decided, sellerReinstated: false, entryKept: true };
  }
  const appeal = decided.appeal;
  const entry = await repository('ListEntry').getByIdAsync(Number(appeal.entryId));
  const vendorId = entry?.subjectType === SUBJECT_TYPE.vendor ? Number(entry.value) : null;
  if (vendorId === null) return { ...decided, sellerReinstated: false };
  const cleared = await (await import('./documents.js')).requestPauseAsync({
    vendorId,
    reason: PAUSE_REASON.SellerBlacklisted,
    resume: true,
    actor: reviewer,
    storeId,
    feature: 'PRD-SEL-024',
  });
  const reinstated = await reinstateAsync({
    vendorId, reason: `appeal ${appeal.id} upheld: ${reason}`, actor: reviewer, storeId,
  });
  return {
    ...decided,
    sellerReinstated: reinstated.ok === true,
    reinstatement: reinstated,
    blacklistPauseCleared: cleared.ok === true,
    vendorId,
  };
}

/**
 * AC-SEL-024-01-04: when the period ends the entry expires with the SEL-013 task; the seller
 * stays Suspended until compliance staff reinstate it (Proposed).
 */
export async function blacklistStateAsync({ vendorId, storeId = 1 }) {
  const entries = (await entriesAsync({}))
    .filter((e) => (e.subjectType === SUBJECT_TYPE.vendor && e.value === String(vendorId))
      || (e.linkedToEntryId !== null && e.linkedToEntryId !== undefined));
  const own = entries.filter((e) => e.subjectType === SUBJECT_TYPE.vendor && e.value === String(vendorId));
  const active = own.find((e) => e.status === ENTRY_STATE.Active) ?? null;
  const expired = own.filter((e) => e.status === ENTRY_STATE.Expired);
  const application = await applicationForVendorAsync(vendorId);
  const linked = (await entriesAsync({}))
    .filter((e) => own.some((o) => Number(o.id) === Number(e.linkedToEntryId)))
    .map((e) => ({
      id: e.id, subjectType: e.subjectType, status: e.status, scope: e.scope,
    }));
  return {
    ok: true,
    vendorId: Number(vendorId),
    blacklisted: active !== null,
    entry: active,
    expiredEntries: expired.length,
    linkedEntries: linked,
    applicationStatus: application?.status ?? null,
    staysSuspendedUntilReinstated: expired.length > 0 && application?.status === APPLICATION_STATE.Suspended,
    storeId: Number(storeId),
    checkedAt: now(),
  };
}
