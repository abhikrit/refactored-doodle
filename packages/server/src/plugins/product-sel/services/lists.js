// SEL-013 block, watch and allow lists. This is Platform core, not the Marketplace pack: a client
// that runs no marketplace still needs to stop a known fraudster, so these lists work with the
// pack switched off and every module reads them from here (BR-SEL-016).
//
// Three list types, and the difference between them is the whole feature:
//   Block  stops the actions in its scope, and the message never says why;
//   Watch  stops nothing and raises a flag for someone to look at;
//   Allow  suppresses the Watch flags for that subject.
// An entry runs from its start date to its optional end, expires by itself, and every change is
// audited with its old and new values (AUD-SEL-007).

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';

const entryRepo = () => repository('ListEntry');
const appealRepo = () => repository('ListAppeal');
const flagRepo = () => repository('ListWatchFlag');

/** The subject of an entry. A device identifier is stored hashed, never in the clear. */
/**
 * AC-SEL-013-01-01 names the subject types a user may add on the list screen: customer, vendor,
 * email, phone, IP address or range, device identifier. BR-SEL-017 then says a blacklisting adds
 * the seller's registration number and payout account identifiers as linked Block entries - two
 * identifiers that are not in that list. Both citations stand, so the two are kept here as
 * subject types that only PRD-SEL-024 writes: the list screen still offers exactly the six the
 * acceptance criterion names (see SUBJECT_TYPE_ON_SCREEN below).
 */
export const SUBJECT_TYPE = {
  customer: 'customer',
  vendor: 'vendor',
  email: 'email',
  phone: 'phone',
  ip: 'ip',
  iprange: 'iprange',
  device: 'device',
  registrationnumber: 'registrationnumber',
  payoutaccount: 'payoutaccount',
};

/** The subject types the SEL-013 screen offers (AC-SEL-013-01-01, exactly). */
export const SUBJECT_TYPE_ON_SCREEN = [
  SUBJECT_TYPE.customer, SUBJECT_TYPE.vendor, SUBJECT_TYPE.email, SUBJECT_TYPE.phone,
  SUBJECT_TYPE.ip, SUBJECT_TYPE.iprange, SUBJECT_TYPE.device,
];

/** The subject types only a blacklisting writes (BR-SEL-017). */
export const SUBJECT_TYPE_LINKED_ONLY = [
  SUBJECT_TYPE.registrationnumber, SUBJECT_TYPE.payoutaccount,
];

export const LIST_TYPE = { Block: 'Block', Watch: 'Watch', Allow: 'Allow' };

/** Where an entry applies. 'all' is every scope, including the storefront itself. */
export const SCOPE = {
  registration: 'registration',
  login: 'login',
  checkout: 'checkout',
  sellerapplication: 'sellerapplication',
  all: 'all',
};

export const ENTRY_STATE = {
  Active: 'Active', Expired: 'Expired', Revoked: 'Revoked',
};

export const APPEAL_STATE = {
  Open: 'Open', Upheld: 'Upheld', Dismissed: 'Dismissed',
};

/** SM-SEL-07. */
export const SM_SEL_07 = [
  { from: null, trigger: 'entry created', to: `${ENTRY_STATE.Active} (from the start date)`, action: 'AUD-SEL-007' },
  { from: ENTRY_STATE.Active, trigger: 'end date passed (task)', to: ENTRY_STATE.Expired, action: '-' },
  { from: ENTRY_STATE.Active, trigger: 'revoke (manual or appeal Upheld)', guard: 'reason given', to: ENTRY_STATE.Revoked, action: 'AUD-SEL-007' },
];

/** SM-SEL-08. */
export const SM_SEL_08 = [
  { from: null, trigger: 'the subject appeals', guard: 'the entry is Active', to: APPEAL_STATE.Open, action: '-' },
  { from: APPEAL_STATE.Open, trigger: 'decide', guard: 'the reviewer did not create the entry', to: `${APPEAL_STATE.Upheld} / ${APPEAL_STATE.Dismissed}`, action: 'Upheld: the entry is revoked and the seller reinstated; the subject is told' },
];

const now = () => new Date().toISOString();

/** A device identifier is kept as a hash: the list needs to recognise it, not to read it. */
const hashDevice = (value) => {
  let hash = 0;
  for (const char of String(value)) {
    hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  }
  return `dev-${(hash >>> 0).toString(16)}`;
};

export const storedValueFor = (subjectType, value) => (subjectType === SUBJECT_TYPE.device
  ? hashDevice(value)
  : String(value ?? '').trim().toLowerCase());

/** Whether an entry applies at this moment (its dates, not its status field). */
const inForce = (entry, at = now()) => {
  if (entry.status === ENTRY_STATE.Revoked) return false;
  if (entry.startsOnUtc && String(entry.startsOnUtc) > at) return false;
  if (entry.endsOnUtc && String(entry.endsOnUtc) <= at) return false;
  return true;
};

const ipInRange = (value, range) => {
  const [from, to] = String(range).split('-').map((p) => p.trim());
  if (!from || !to) return false;
  const asNumber = (ip) => String(ip).split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
  const candidate = asNumber(value);
  return candidate >= asNumber(from) && candidate <= asNumber(to);
};

/**
 * AC-SEL-013-01-01: an entry with its subject, list type, scope, reason and period. The actor's
 * permission is checked by the route; this records and audits.
 */
export async function addEntryAsync({
  subjectType, value, listType = LIST_TYPE.Block, scope = SCOPE.all, reason,
  startsOnUtc = null, endsOnUtc = null, linkedToEntryId = null, createdBy = 'risk',
  storeId = 1, feature = 'PRD-SEL-013',
}) {
  if (!Object.values(SUBJECT_TYPE).includes(subjectType)) {
    return { ok: false, message: `${subjectType} is not a list subject type` };
  }
  if (!Object.values(LIST_TYPE).includes(listType)) {
    return { ok: false, message: `${listType} is not a list type (Block, Watch or Allow)` };
  }
  if (!Object.values(SCOPE).includes(scope)) {
    return { ok: false, message: `${scope} is not a list scope` };
  }
  if (!reason) return { ok: false, message: 'every list entry carries the reason it was added' };
  if (value === null || value === undefined || String(value).trim() === '') {
    return { ok: false, message: 'a list entry needs the subject it is about' };
  }
  const row = await entryRepo().insertAsync({
    subjectType,
    value: storedValueFor(subjectType, value),
    rawValueKept: subjectType !== SUBJECT_TYPE.device,
    listType,
    scope,
    reason,
    startsOnUtc: startsOnUtc ?? now(),
    endsOnUtc,
    status: ENTRY_STATE.Active,
    linkedToEntryId: linkedToEntryId === null ? null : Number(linkedToEntryId),
    createdBy,
    feature,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-007',
    area: 'SEL',
    feature,
    entity: 'ListEntry',
    entityId: row.id,
    actor: createdBy,
    actorRole: 'Risk',
    reason,
    storeId,
    after: {
      subjectType,
      value: row.value,
      listType,
      scope,
      startsOnUtc: row.startsOnUtc,
      endsOnUtc,
      status: row.status,
    },
  });
  return { ok: true, entry: row, active: inForce(row) };
}

/** AC-SEL-013-01-01: a change is audited with its old and new values. */
export async function changeEntryAsync({
  entryId, reason = null, endsOnUtc = undefined, scope = undefined, listType = undefined,
  actor = 'risk', storeId = 1,
}) {
  const entry = await entryRepo().getByIdAsync(Number(entryId));
  if (!entry) return { ok: false, message: 'no such list entry' };
  if (entry.status !== ENTRY_STATE.Active) {
    return { ok: false, message: `a ${entry.status.toLowerCase()} entry cannot be changed` };
  }
  const saved = await entryRepo().updateAsync({
    ...entry,
    reason: reason ?? entry.reason,
    endsOnUtc: endsOnUtc === undefined ? entry.endsOnUtc : endsOnUtc,
    scope: scope === undefined ? entry.scope : scope,
    listType: listType === undefined ? entry.listType : listType,
  });
  await auditAsync({
    event: 'AUD-SEL-007',
    area: 'SEL',
    feature: 'PRD-SEL-013',
    entity: 'ListEntry',
    entityId: saved.id,
    actor,
    actorRole: 'Risk',
    reason: reason ?? entry.reason,
    storeId,
    before: { listType: entry.listType, scope: entry.scope, endsOnUtc: entry.endsOnUtc, reason: entry.reason },
    after: { listType: saved.listType, scope: saved.scope, endsOnUtc: saved.endsOnUtc, reason: saved.reason },
  });
  return { ok: true, entry: saved };
}

export async function revokeEntryAsync({
  entryId, reason, actor = 'risk', storeId = 1, via = 'manual',
}) {
  const entry = await entryRepo().getByIdAsync(Number(entryId));
  if (!entry) return { ok: false, message: 'no such list entry' };
  if (!reason) return { ok: false, message: 'a revocation carries its reason (SM-SEL-07)' };
  if (entry.status !== ENTRY_STATE.Active) {
    return { ok: false, message: `SM-SEL-07 revokes only an Active entry; this one is ${entry.status}` };
  }
  const saved = await entryRepo().updateAsync({
    ...entry, status: ENTRY_STATE.Revoked, revokedOnUtc: now(), revokedBy: actor, revokeReason: reason,
  });
  // BR-SEL-017: a blacklisting adds linked entries, and revoking the parent revokes them with it
  const linked = await entryRepo().getAllAsync((e) => Number(e.linkedToEntryId) === Number(entry.id)
    && e.status === ENTRY_STATE.Active);
  for (const child of linked) {
    await entryRepo().updateAsync({
      ...child, status: ENTRY_STATE.Revoked, revokedOnUtc: now(), revokedBy: actor, revokeReason: reason,
    });
  }
  await auditAsync({
    event: 'AUD-SEL-007',
    area: 'SEL',
    feature: 'PRD-SEL-013',
    entity: 'ListEntry',
    entityId: saved.id,
    actor,
    actorRole: 'Risk',
    reason,
    storeId,
    before: { status: entry.status },
    after: { status: saved.status, via, linkedRevoked: linked.length },
  });
  return { ok: true, entry: saved, linkedRevoked: linked.length };
}

/**
 * AC-SEL-013-01-02: the scheduled pass that expires an entry whose end date has passed. It is a
 * task, not a read-time guess, so the list screen and the audit trail agree.
 */
export async function expireEntriesTaskAsync({ at = null, storeId = 1 } = {}) {
  const when = at ?? now();
  const active = await entryRepo().getAllAsync((e) => e.status === ENTRY_STATE.Active && e.endsOnUtc);
  const expired = [];
  for (const entry of active) {
    if (String(entry.endsOnUtc) > when) continue;
    const saved = await entryRepo().updateAsync({ ...entry, status: ENTRY_STATE.Expired, expiredOnUtc: when });
    expired.push(saved);
    await auditAsync({
      event: 'AUD-SEL-007',
      area: 'SEL',
      feature: 'PRD-SEL-013',
      entity: 'ListEntry',
      entityId: saved.id,
      actor: 'system',
      storeId,
      before: { status: entry.status },
      after: { status: saved.status, endsOnUtc: saved.endsOnUtc },
      note: 'the entry reached its end date and no longer applies',
    });
  }
  return { ok: true, expired: expired.length, entries: expired };
}

/**
 * The one read every module uses (BR-SEL-016): what the lists say about this subject in this
 * scope. Block wins; a Watch is suppressed by an Allow for the same subject; nothing else blocks.
 */
export async function matchAsync({
  customerId = null, vendorId = null, email = null, phone = null, ipAddress = null,
  deviceId = null, registrationNumber = null, payoutAccountIdentifier = null,
  scope = SCOPE.all, at = null,
}) {
  const when = at ?? now();
  const subjects = [
    [SUBJECT_TYPE.customer, customerId],
    [SUBJECT_TYPE.vendor, vendorId],
    [SUBJECT_TYPE.email, email],
    [SUBJECT_TYPE.phone, phone],
    [SUBJECT_TYPE.ip, ipAddress],
    [SUBJECT_TYPE.device, deviceId],
    [SUBJECT_TYPE.registrationnumber, registrationNumber],
    [SUBJECT_TYPE.payoutaccount, payoutAccountIdentifier],
  ].filter(([, value]) => value !== null && value !== undefined && String(value) !== '');

  const entries = await entryRepo().getAllAsync((e) => e.status === ENTRY_STATE.Active);
  const applies = (entry) => {
    if (!inForce(entry, when)) return false;
    if (entry.scope !== SCOPE.all && entry.scope !== scope) return false;
    if (entry.subjectType === SUBJECT_TYPE.iprange) {
      return ipAddress !== null && ipInRange(ipAddress, entry.value);
    }
    return subjects.some(([type, value]) => type === entry.subjectType
      && entry.value === storedValueFor(type, value));
  };
  const hits = entries.filter(applies);
  const block = hits.find((e) => e.listType === LIST_TYPE.Block) ?? null;
  const allow = hits.find((e) => e.listType === LIST_TYPE.Allow) ?? null;
  const watch = hits.find((e) => e.listType === LIST_TYPE.Watch) ?? null;

  return {
    blocked: block !== null,
    blockEntry: block,
    // AC-SEL-013-01-03: an Allow entry suppresses the Watch flag that would otherwise be raised
    watch: watch !== null && allow === null,
    watchEntry: watch !== null && allow === null ? watch : null,
    watchSuppressedBy: watch !== null && allow !== null ? allow.id : null,
    allowEntry: allow,
    hits,
    scope,
    owner: 'PRD-SEL-013',
    // the message never says why (BR-SEL-016)
    messageKey: block ? 'Sel.Blocked' : null,
    message: block ? resource('Sel.Blocked') : null,
  };
}

/**
 * AC-SEL-013-02-04: a Watch entry does not stop the action; it raises a flag with the entry's
 * reason for someone to look at.
 */
export async function raiseWatchFlagAsync({
  entry, subjectType = null, subjectValue = null, action, customerId = null, vendorId = null,
  reference = null, storeId = 1,
}) {
  if (!entry) return { ok: true, flagged: false };
  const row = await flagRepo().insertAsync({
    entryId: entry.id,
    listType: entry.listType,
    reason: entry.reason,
    subjectType: subjectType ?? entry.subjectType,
    subjectValue: subjectValue ?? entry.value,
    action,
    customerId: customerId === null ? null : Number(customerId),
    vendorId: vendorId === null ? null : Number(vendorId),
    reference,
    status: 'Open',
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  return { ok: true, flagged: true, flag: row };
}

export const watchFlagsAsync = ({ status = null } = {}) => flagRepo()
  .getAllAsync((f) => (status === null || f.status === status));

/** The entries themselves, for the features that use the list (SEL-024). */
export const entriesAsync = ({
  listType = null, subjectType = null, status = null, scope = null,
} = {}) => entryRepo().getAllAsync((e) => (listType === null || e.listType === listType)
  && (subjectType === null || e.subjectType === subjectType)
  && (status === null || e.status === status)
  && (scope === null || e.scope === scope));

/**
 * The shape the action filters want (AC-SEL-013-02-02, 02-03, 02-06): refuse with Sel.Blocked,
 * which says nothing about the reason, and log the attempt. A Watch raises its flag and lets the
 * action through.
 */
export async function gateAsync({
  scope, action, customerId = null, vendorId = null, email = null, phone = null,
  ipAddress = null, deviceId = null, storeId = 1,
}) {
  const verdict = await matchAsync({
    customerId, vendorId, email, phone, ipAddress, deviceId, scope,
  });
  if (verdict.blocked) {
    await repository('Log').insertAsync({
      level: 'Warning',
      shortMessage: `A ${scope} attempt was refused by the ${verdict.blockEntry.listType.toLowerCase()} list`,
      fullMessage: `entry ${verdict.blockEntry.id} (${verdict.blockEntry.subjectType}) applied to ${action}`,
      feature: 'PRD-SEL-013',
      createdOnUtc: now(),
    });
    return {
      ok: false,
      blocked: true,
      refusedBy: 'PRD-SEL-013',
      entryId: verdict.blockEntry.id,
      messageKey: 'Sel.Blocked',
      message: resource('Sel.Blocked'),
      logged: true,
    };
  }
  if (verdict.watch) {
    await raiseWatchFlagAsync({
      entry: verdict.watchEntry, action, customerId, vendorId, storeId, reference: email ?? phone ?? ipAddress ?? null,
    });
  }
  return {
    ok: true,
    watched: verdict.watch,
    watchSuppressedBy: verdict.watchSuppressedBy,
    owner: 'PRD-SEL-013',
  };
}

/**
 * AC-SEL-013-02-05: an Active Block entry on the request's address with scope all stops every
 * storefront page with HTTP 403 and the same message.
 */
export async function storefrontGateAsync({ ipAddress, customerId = null }) {
  if (!ipAddress) return { ok: true };
  const verdict = await matchAsync({ ipAddress, customerId, scope: SCOPE.all });
  if (!verdict.blocked || verdict.blockEntry.scope !== SCOPE.all) return { ok: true };
  return {
    ok: false,
    status: 403,
    blocked: true,
    messageKey: 'Sel.Blocked',
    message: resource('Sel.Blocked'),
    entryId: verdict.blockEntry.id,
  };
}

/* ============================================== appeals (SM-SEL-08) ==================== */

export async function appealAsync({
  entryId, statement = null, subject = null, storeId = 1,
}) {
  const entry = await entryRepo().getByIdAsync(Number(entryId));
  if (!entry) return { ok: false, message: 'no such list entry' };
  if (entry.status !== ENTRY_STATE.Active) {
    return { ok: false, message: 'only an entry that still applies can be appealed (SM-SEL-08)' };
  }
  const existing = await appealRepo().getOneAsync(
    (a) => Number(a.entryId) === Number(entry.id) && a.status === APPEAL_STATE.Open,
  );
  if (existing) return { ok: true, appeal: existing, alreadyOpen: true };
  const row = await appealRepo().insertAsync({
    entryId: entry.id,
    statement,
    subject,
    status: APPEAL_STATE.Open,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  return { ok: true, appeal: row };
}

/**
 * SM-SEL-08: the reviewer must not be the person who created the entry. Upheld revokes the entry
 * (and whatever was linked to it) and tells the subject through TRK-005.
 */
export async function decideAppealAsync({
  appealId, decision, reason = null, reviewer = 'compliance', storeId = 1, gateways = null,
}) {
  const appeal = await appealRepo().getByIdAsync(Number(appealId));
  if (!appeal) return { ok: false, message: 'no such appeal' };
  if (appeal.status !== APPEAL_STATE.Open) {
    return { ok: false, message: `SM-SEL-08 decides an Open appeal; this one is ${appeal.status}` };
  }
  const entry = await entryRepo().getByIdAsync(Number(appeal.entryId));
  if (entry && String(entry.createdBy ?? '').toLowerCase() === String(reviewer).toLowerCase()) {
    return {
      ok: false,
      refused: true,
      reason: 'an appeal is not decided by the person who created the entry (SM-SEL-08)',
    };
  }
  const to = decision === 'uphold' ? APPEAL_STATE.Upheld : APPEAL_STATE.Dismissed;
  if (!reason) return { ok: false, message: 'an appeal decision carries its reason' };
  const saved = await appealRepo().updateAsync({
    ...appeal, status: to, decidedBy: reviewer, decidedOnUtc: now(), reason,
  });
  let revoked = null;
  if (to === APPEAL_STATE.Upheld && entry) {
    revoked = await revokeEntryAsync({
      entryId: entry.id, reason: `appeal ${saved.id} upheld: ${reason}`, actor: reviewer, storeId, via: 'appeal',
    });
  }
  await auditAsync({
    event: 'AUD-SEL-007',
    area: 'SEL',
    feature: 'PRD-SEL-013',
    entity: 'ListAppeal',
    entityId: saved.id,
    actor: reviewer,
    actorRole: 'Compliance',
    reason,
    storeId,
    before: { status: appeal.status },
    after: { status: saved.status, entryRevoked: revoked?.ok === true },
  });
  const { sendSelEventAsync } = await import('./notifications.js');
  const told = await sendSelEventAsync({
    code: 'Sel.Core.AppealDecided',
    to: appeal.subject ?? null,
    tokens: { decision: to },
    storeId,
    gateways,
  });
  return {
    ok: true,
    appeal: saved,
    decision: to,
    entryRevoked: revoked?.ok === true,
    subjectTold: told?.ok !== false,
  };
}

export const appealsAsync = ({ status = null } = {}) => appealRepo()
  .getAllAsync((a) => (status === null || a.status === status));

/** The admin screen: the lists, the appeals and the watch flags (section 11.1, Platform core). */
export async function listsViewAsync({ storeId = 1, listType = null, scope = null } = {}) {
  const entries = (await entryRepo().getAllAsync(() => true))
    .filter((e) => (listType === null || e.listType === listType))
    .filter((e) => (scope === null || e.scope === scope))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  const appeals = await appealsAsync({});
  const flags = await watchFlagsAsync({});
  return {
    ok: true,
    entries: entries.map((e) => ({ ...e, inForce: inForce(e) })),
    appeals,
    watchFlags: flags,
    subjectTypes: SUBJECT_TYPE_ON_SCREEN,
    linkedOnlySubjectTypes: SUBJECT_TYPE_LINKED_ONLY,
    listTypes: Object.values(LIST_TYPE),
    scopes: Object.values(SCOPE),
    states: SM_SEL_07,
    appealStates: SM_SEL_08,
    platformCore: true,
    note: 'these lists are Platform core: they work whether or not the client runs a marketplace',
    storeId,
  };
}
