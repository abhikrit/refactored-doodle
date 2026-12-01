// PRD-SEL-014 approved supplier panels, and PRD-SEL-015 the bulk participant import.
//
// BR-SEL-019: only Approved, unexpired panel members of a category are invited to quote for
// requests in that category. The invitation itself belongs to ORD-012 / ORD-013, which ask this
// module who is on the panel.
// BR-SEL-020: an import row is validated field by field, and a row whose email or phone matches
// an existing customer or another row is a duplicate and creates no invitation.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { registerProvider } from '../../../core/providers.js';
import { applicationForVendorAsync, APPLICATION_STATE } from './applications.js';
import { sendSelEventAsync } from './notifications.js';

const now = () => new Date().toISOString();
const panelRepo = () => repository('PanelMembership');
const importRepo = () => repository('ParticipantImport');
const rowRepo = () => repository('ParticipantImportRow');
const invitationRepo = () => repository('ParticipantInvitation');

export const PANEL_STATE = {
  Approved: 'Approved', RenewalDue: 'RenewalDue', Expired: 'Expired', Removed: 'Removed',
};

/** SM-SEL-09, as the chapter states it, with the renewal and expiry the task applies. */
export const SM_SEL_09 = [
  {
    from: null,
    trigger: 'procurement approves supplier for category',
    guard: 'seller Approved',
    to: PANEL_STATE.Approved,
    action: 'AUD-SEL-005',
  },
  {
    from: PANEL_STATE.Approved,
    trigger: 'within the renewal lead time (task)',
    to: PANEL_STATE.RenewalDue,
    action: 'the supplier is told (Sel.PanelExpiring.SellerNotification)',
  },
  {
    from: `${PANEL_STATE.Approved} / ${PANEL_STATE.RenewalDue}`,
    trigger: 'the end date passes without renewal (task)',
    to: PANEL_STATE.Expired,
    action: 'the supplier is no longer invited',
  },
];

export const membershipsAsync = ({ categoryId = null, vendorId = null, storeId = 1 } = {}) => panelRepo()
  .getAllAsync((m) => (categoryId === null || Number(m.categoryId) === Number(categoryId))
    && (vendorId === null || Number(m.vendorId) === Number(vendorId))
    && Number(m.storeId) === Number(storeId));

/**
 * AC-SEL-014-01-01: procurement staff add an approved seller to the panel of a category, with a
 * validity end date.
 */
export async function addToPanelAsync({
  vendorId, categoryId, validFrom = null, validTo, actor = 'procurement', storeId = 1,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (application?.status !== APPLICATION_STATE.Approved) {
    return { ok: false, message: 'only a seller that is selling can go on a panel' };
  }
  const category = await repository('Category').getByIdAsync(Number(categoryId));
  if (!category) return { ok: false, message: 'no such category' };
  if (!validTo) return { ok: false, message: 'a panel approval carries the date it runs to' };
  const existing = await panelRepo().getOneAsync((m) => Number(m.vendorId) === Number(vendorId)
    && Number(m.categoryId) === Number(categoryId)
    && [PANEL_STATE.Approved, PANEL_STATE.RenewalDue].includes(m.status));
  if (existing) {
    const renewed = await panelRepo().updateAsync({
      ...existing, validTo, status: PANEL_STATE.Approved, renewedOnUtc: now(), renewedBy: actor,
    });
    await auditAsync({
      event: 'AUD-SEL-005',
      area: 'SEL',
      feature: 'PRD-SEL-014',
      entity: 'PanelMembership',
      entityId: renewed.id,
      actor,
      storeId,
      before: { validTo: existing.validTo, status: existing.status },
      after: { validTo: renewed.validTo, status: renewed.status },
    });
    return { ok: true, membership: renewed, renewed: true };
  }
  const saved = await panelRepo().insertAsync({
    vendorId: Number(vendorId),
    categoryId: Number(categoryId),
    categoryName: category.name,
    validFrom: validFrom ?? now(),
    validTo,
    status: PANEL_STATE.Approved,
    approvedBy: actor,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-014',
    entity: 'PanelMembership',
    entityId: saved.id,
    actor,
    storeId,
    after: {
      vendorId: Number(vendorId), categoryId: Number(categoryId), validTo, status: saved.status,
    },
  });
  return { ok: true, membership: saved, states: SM_SEL_09 };
}

export async function removeFromPanelAsync({
  membershipId, reason = null, actor = 'procurement', storeId = 1,
}) {
  const membership = await panelRepo().getByIdAsync(Number(membershipId));
  if (!membership) return { ok: false, message: 'no such membership' };
  const saved = await panelRepo().updateAsync({
    ...membership, status: PANEL_STATE.Removed, removedOnUtc: now(), removedBy: actor, reason,
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-014',
    entity: 'PanelMembership',
    entityId: saved.id,
    actor,
    reason,
    storeId,
    before: { status: membership.status },
    after: { status: saved.status },
  });
  return { ok: true, membership: saved };
}

/**
 * BR-SEL-019 / AC-SEL-014-01-02: who may be invited to quote in a category. ORD-012 and ORD-013
 * own the request for quotation and ask this; they are not built in this wave, so the answer is
 * registered as a provider and the screen says who would use it.
 */
export async function panelMembersForCategoryAsync({ categoryId, at = null, storeId = 1 }) {
  const when = at ?? now();
  const all = await membershipsAsync({ categoryId, storeId });
  const invited = [];
  const notInvited = [];
  for (const membership of all) {
    const unexpired = String(membership.validTo) > String(when);
    // eslint-disable-next-line no-await-in-loop
    const application = await applicationForVendorAsync(membership.vendorId);
    const approved = application?.status === APPLICATION_STATE.Approved;
    const onPanel = [PANEL_STATE.Approved, PANEL_STATE.RenewalDue].includes(membership.status);
    if (unexpired && approved && onPanel) {
      invited.push({ vendorId: membership.vendorId, membershipId: membership.id, validTo: membership.validTo });
    } else {
      notInvited.push({
        vendorId: membership.vendorId,
        membershipId: membership.id,
        why: !onPanel ? `the membership is ${membership.status}`
          : !unexpired ? 'the approval has run out'
            : `the seller is ${application?.status ?? 'not approved'}`,
      });
    }
  }
  return {
    ok: true,
    categoryId: Number(categoryId),
    invited,
    notInvited,
    rule: 'BR-SEL-019',
    askedBy: 'PRD-ORD-012 / PRD-ORD-013 (requests for quotation) - not built in this wave',
  };
}

export function registerPanelProvider() {
  return registerProvider('PRD-SEL-014 panel membership', {
    area: 'SEL',
    feature: 'PRD-SEL-014',
    name: 'who may be invited to quote in a category',
    fn: async ({ categoryId, at = null, storeId = 1 }) => panelMembersForCategoryAsync({
      categoryId, at, storeId,
    }),
  });
}

/**
 * AC-SEL-014-02-01 and 02-02: the daily task. A membership inside the renewal lead time becomes
 * RenewalDue and the supplier is told; one whose end date has passed becomes Expired.
 */
export async function runPanelTaskAsync({
  at = null, storeId = 1, gateways = null,
}) {
  const when = at ?? now();
  const leadDays = await getSettingAsync('sel.panels.renewalleaddays', storeId);
  const due = [];
  const expired = [];
  for (const membership of await membershipsAsync({ storeId })) {
    if (![PANEL_STATE.Approved, PANEL_STATE.RenewalDue].includes(membership.status)) continue;
    if (String(membership.validTo) <= String(when)) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await panelRepo().updateAsync({
        ...membership, status: PANEL_STATE.Expired, expiredOnUtc: when,
      });
      // eslint-disable-next-line no-await-in-loop
      await auditAsync({
        event: 'AUD-SEL-005',
        area: 'SEL',
        feature: 'PRD-SEL-014',
        entity: 'PanelMembership',
        entityId: saved.id,
        actor: 'system',
        storeId,
        before: { status: membership.status },
        after: { status: saved.status },
      });
      expired.push(saved);
      continue;
    }
    if (leadDays === undefined || leadDays === null) continue;
    const window = Date.parse(membership.validTo) - Number(leadDays) * 86400000;
    if (window > Date.parse(when) || membership.status === PANEL_STATE.RenewalDue) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await panelRepo().updateAsync({
      ...membership, status: PANEL_STATE.RenewalDue, renewalDueOnUtc: when,
    });
    // eslint-disable-next-line no-await-in-loop
    const told = await sendSelEventAsync({
      code: 'Sel.PanelExpiring.SellerNotification',
      to: { vendorId: membership.vendorId },
      tokens: { 0: membership.categoryName ?? String(membership.categoryId), 1: String(membership.validTo).slice(0, 10) },
      storeId,
      gateways,
    });
    due.push({ membership: saved, supplierTold: told?.ok === true });
  }
  return {
    ok: true,
    at: when,
    renewalDue: due,
    expired,
    leadDaysStated: leadDays !== undefined && leadDays !== null,
    note: leadDays === undefined || leadDays === null
      ? 'sel.panels.renewalleaddays is not stated in source; with no value nobody is warned before the end date'
      : null,
  };
}

export async function panelViewAsync({ storeId = 1 } = {}) {
  const memberships = await membershipsAsync({ storeId });
  const vendors = await repository('Vendor').getAllAsync(() => true);
  const categories = await repository('Category').getAllAsync(() => true);
  return {
    ok: true,
    memberships: memberships.map((m) => ({
      ...m,
      vendorName: vendors.find((v) => Number(v.id) === Number(m.vendorId))?.name ?? null,
      categoryName: m.categoryName
        ?? categories.find((c) => Number(c.id) === Number(m.categoryId))?.name ?? null,
    })),
    states: SM_SEL_09,
    renewalLeadDays: await getSettingAsync('sel.panels.renewalleaddays', storeId) ?? null,
    rule: 'BR-SEL-019',
    quotingOwner: 'PRD-ORD-012 / PRD-ORD-013 - not built in this wave',
  };
}

/* ============================================== PRD-SEL-015 the import ============== */

export const ROW_STATE = {
  Created: 'Created', Duplicate: 'Duplicate', Error: 'Error',
};

export const INVITATION_STATE = {
  Pending: 'Pending', Accepted: 'Accepted', Expired: 'Expired',
};

/** The template the upload must follow, which the screen publishes. */
export const IMPORT_TEMPLATE = {
  participantKinds: ['customer', 'seller'],
  columns: ['kind', 'email', 'phone', 'firstName', 'lastName', 'businessName'],
  required: ['kind', 'email'],
};

const normalise = (value) => String(value ?? '').trim().toLowerCase();

/**
 * AC-SEL-015-01-01, 02-01 and 02-02: every row is checked field by field; a row whose e-mail or
 * phone matches an existing customer or another row of the same file is a duplicate and creates
 * nothing (BR-SEL-020); every row carries its result.
 */
export async function runImportAsync({
  fileName, rows = [], actor = 'client staff', storeId = 1, gateways = null,
}) {
  const expiryDays = await getSettingAsync('sel.invitations.expirydays', storeId);
  const importRecord = await importRepo().insertAsync({
    fileName: fileName ?? 'participants.csv',
    rows: rows.length,
    uploadedBy: actor,
    storeId: Number(storeId),
    createdOnUtc: now(),
    template: IMPORT_TEMPLATE,
  });
  const customers = await repository('Customer').getAllAsync(() => true);
  const seenEmail = new Set();
  const seenPhone = new Set();
  const results = [];
  let created = 0;
  let duplicates = 0;
  let errors = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] ?? {};
    const problems = [];
    for (const field of IMPORT_TEMPLATE.required) {
      if (!row[field] || String(row[field]).trim() === '') {
        problems.push({ field, reason: `${field} is required` });
      }
    }
    if (row.kind && !IMPORT_TEMPLATE.participantKinds.includes(normalise(row.kind))) {
      problems.push({ field: 'kind', reason: `kind is customer or seller, not "${row.kind}"` });
    }
    if (row.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(row.email))) {
      problems.push({ field: 'email', reason: 'that is not an e-mail address' });
    }
    if (row.phone && !/^\+?[0-9][0-9\s-]{6,}$/.test(String(row.phone))) {
      problems.push({ field: 'phone', reason: 'that is not a phone number' });
    }
    if (normalise(row.kind) === 'seller' && !row.businessName) {
      problems.push({ field: 'businessName', reason: 'a seller row carries the business name' });
    }
    const email = normalise(row.email);
    const phone = normalise(row.phone);
    const duplicateOfFile = (email && seenEmail.has(email)) || (phone && seenPhone.has(phone));
    const duplicateOfCustomer = customers.some((c) => (email && normalise(c.email) === email)
      || (phone && phone !== '' && normalise(c.phone) === phone));
    let state = ROW_STATE.Created;
    let message = null;
    let invitation = null;
    if (problems.length > 0) {
      state = ROW_STATE.Error;
      errors += 1;
      message = problems.map((p) => `${p.field}: ${p.reason}`).join('; ');
    } else if (duplicateOfFile || duplicateOfCustomer) {
      state = ROW_STATE.Duplicate;
      duplicates += 1;
      message = resource('Sel.DuplicateRow');
    } else {
      // eslint-disable-next-line no-await-in-loop
      invitation = await invitationRepo().insertAsync({
        importId: importRecord.id,
        rowNumber: index + 1,
        kind: normalise(row.kind),
        email,
        phone: row.phone ?? null,
        firstName: row.firstName ?? null,
        lastName: row.lastName ?? null,
        businessName: row.businessName ?? null,
        token: `inv-${importRecord.id}-${index + 1}`,
        status: INVITATION_STATE.Pending,
        expiresOnUtc: expiryDays === undefined || expiryDays === null
          ? null
          : new Date(Date.now() + Number(expiryDays) * 86400000).toISOString(),
        storeId: Number(storeId),
        createdOnUtc: now(),
      });
      created += 1;
    }
    if (email) seenEmail.add(email);
    if (phone) seenPhone.add(phone);
    // eslint-disable-next-line no-await-in-loop
    const saved = await rowRepo().insertAsync({
      importId: importRecord.id,
      rowNumber: index + 1,
      values: row,
      status: state,
      messageKey: state === ROW_STATE.Duplicate ? 'Sel.DuplicateRow' : null,
      message,
      problems,
      invitationId: invitation?.id ?? null,
      storeId: Number(storeId),
    });
    results.push(saved);
  }
  const header = ['row', 'result', 'email', 'phone', 'message'];
  const csv = [header.join(',')].concat(results.map((r) => [
    r.rowNumber, r.status, r.values?.email ?? '', r.values?.phone ?? '', (r.message ?? '').replace(/,/g, ';'),
  ].join(','))).join('\n');
  const download = await repository('Download').insertAsync({
    downloadGuid: `import-result-${importRecord.id}`,
    contentType: 'text/csv',
    filename: `import-${importRecord.id}-result.csv`,
    extension: '.csv',
    bytes: Buffer.byteLength(csv, 'utf8'),
    isNew: false,
    createdOnUtc: now(),
  });
  const saved = await importRepo().updateAsync({
    ...importRecord, created, duplicates, errors, downloadId: download.id,
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-015',
    entity: 'ParticipantImport',
    entityId: saved.id,
    actor,
    storeId,
    after: {
      fileName: saved.fileName, rows: rows.length, created, duplicates, errors,
    },
  });
  const sent = [];
  for (const row of results.filter((r) => r.invitationId !== null)) {
    // eslint-disable-next-line no-await-in-loop
    const invite = await invitationRepo().getByIdAsync(Number(row.invitationId));
    // eslint-disable-next-line no-await-in-loop
    const told = await sendSelEventAsync({
      code: 'Sel.Core.Invitation',
      to: { email: invite.email },
      tokens: { link: `/invitation/${invite.token}`, name: invite.firstName ?? '' },
      storeId,
      gateways,
    });
    sent.push({ invitationId: invite.id, sent: told?.ok === true, channels: told?.channels ?? null });
  }
  return {
    ok: true,
    import: saved,
    rows: results,
    created,
    duplicates,
    errors,
    invitationsSent: sent,
    csv,
    downloadId: download.id,
    expiryDaysStated: expiryDays !== undefined && expiryDays !== null,
    rule: 'BR-SEL-020',
  };
}

export const importRowsAsync = ({ importId }) => rowRepo()
  .getAllAsync((r) => Number(r.importId) === Number(importId));

export const invitationsAsync = ({ importId = null, status = null } = {}) => invitationRepo()
  .getAllAsync((i) => (importId === null || Number(i.importId) === Number(importId))
    && (status === null || i.status === status));

/**
 * AC-SEL-015-01-02: the recipient opens the link, completes the pre-filled profile and sets a
 * password; a seller lands on the seller application with the details filled in.
 */
export async function openInvitationAsync({ token }) {
  const invitation = await invitationRepo().getOneAsync((i) => i.token === token);
  if (!invitation) return { ok: false, message: 'that invitation is not one of ours' };
  if (invitation.status === INVITATION_STATE.Expired) {
    return {
      ok: false, expired: true, message: 'that invitation has run out; ask us for a new one', invitation,
    };
  }
  return {
    ok: true,
    invitation,
    prefilled: {
      email: invitation.email,
      phone: invitation.phone,
      firstName: invitation.firstName,
      lastName: invitation.lastName,
      businessName: invitation.businessName,
    },
    passwordRequired: true,
    landsOn: invitation.kind === 'seller' ? '/apply-to-sell' : '/account',
  };
}

export async function acceptInvitationAsync({
  token, password = null, storeId = 1,
}) {
  const invitation = await invitationRepo().getOneAsync((i) => i.token === token);
  if (!invitation) return { ok: false, message: 'that invitation is not one of ours' };
  if (invitation.status !== INVITATION_STATE.Pending) {
    return { ok: false, message: `that invitation is ${invitation.status}` };
  }
  if (!password) return { ok: false, message: 'choose a password to finish', passwordRequired: true };
  const existing = await repository('Customer').getOneAsync((c) => normalise(c.email) === invitation.email);
  const customer = existing ?? await repository('Customer').insertAsync({
    email: invitation.email,
    firstName: invitation.firstName ?? null,
    lastName: invitation.lastName ?? null,
    phone: invitation.phone ?? null,
    password,
    roles: ['Registered'],
    active: true,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  const saved = await invitationRepo().updateAsync({
    ...invitation,
    status: INVITATION_STATE.Accepted,
    acceptedOnUtc: now(),
    customerId: customer.id,
  });
  return {
    ok: true,
    invitation: saved,
    customer,
    landsOn: invitation.kind === 'seller' ? '/apply-to-sell' : '/account',
    prefilled: invitation.kind === 'seller'
      ? { name: invitation.businessName, email: invitation.email }
      : null,
  };
}

/** AC-SEL-015-01-03: an invitation not accepted before its expiry, and the re-send. */
export async function runInvitationExpiryTaskAsync({ at = null, storeId = 1 } = {}) {
  const when = at ?? now();
  const expired = [];
  for (const invitation of await invitationsAsync({ status: INVITATION_STATE.Pending })) {
    if (!invitation.expiresOnUtc || String(invitation.expiresOnUtc) > String(when)) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await invitationRepo().updateAsync({
      ...invitation, status: INVITATION_STATE.Expired, expiredOnUtc: when,
    });
    expired.push(saved);
  }
  return { ok: true, at: when, expired, canBeResent: true };
}

export async function resendInvitationAsync({
  invitationId, storeId = 1, gateways = null,
}) {
  const invitation = await invitationRepo().getByIdAsync(Number(invitationId));
  if (!invitation) return { ok: false, message: 'no such invitation' };
  if (invitation.status === INVITATION_STATE.Accepted) {
    return { ok: false, message: 'that invitation has already been accepted' };
  }
  const expiryDays = await getSettingAsync('sel.invitations.expirydays', storeId);
  const saved = await invitationRepo().updateAsync({
    ...invitation,
    status: INVITATION_STATE.Pending,
    expiresOnUtc: expiryDays === undefined || expiryDays === null
      ? null
      : new Date(Date.now() + Number(expiryDays) * 86400000).toISOString(),
    resentOnUtc: now(),
  });
  const told = await sendSelEventAsync({
    code: 'Sel.Core.Invitation',
    to: { email: invitation.email },
    tokens: { link: `/invitation/${invitation.token}`, name: invitation.firstName ?? '' },
    storeId,
    gateways,
  });
  return { ok: true, invitation: saved, sent: told?.ok === true };
}

export async function importViewAsync({ storeId = 1 } = {}) {
  const imports = (await importRepo().getAllAsync(() => true))
    .filter((i) => Number(i.storeId) === Number(storeId))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  const withRows = [];
  for (const record of imports) {
    // eslint-disable-next-line no-await-in-loop
    withRows.push({ ...record, rowResults: await importRowsAsync({ importId: record.id }) });
  }
  return {
    ok: true,
    imports: withRows,
    invitations: await invitationsAsync({}),
    template: IMPORT_TEMPLATE,
    expiryDays: await getSettingAsync('sel.invitations.expirydays', storeId) ?? null,
    rule: 'BR-SEL-020',
  };
}
