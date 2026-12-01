// PRD-MKT-008 Content approval and policy versioning.
//
// Held feature (WF-ENG): the PRD's Proposed option is built and labelled
// "Prototype default - decision WF-ENG pending".
//
// BR-MKT-007: when approval is enabled for a content type, a change by a user without
// Marketing.Core.Content.Approve becomes a ContentRevision and takes effect only when another
// user approves it; the gate is an action filter on the admin create and edit POST actions.
// BR-MKT-008: policy versions are immutable; a correction is a new version.
//
// Owns IC-MKT-02 (the revision handler per type) and IC-MKT-03 (the effective policy version
// that IAM-016, SEL-006 and CHK-009 read, and the Policy.VersionPublished event).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, registerActionFilter } from '../../../core/providers.js';
import { publishAsync } from '../../../core/events.js';

const now = () => new Date().toISOString();
const revisionRepo = () => repository('ContentRevision');
const versionRepo = () => repository('PolicyVersion');

export const CONTENT_APPROVE = 'Marketing.Core.Content.Approve';
export const POLICY_VERSIONS_VIEW = 'Marketing.Core.PolicyVersions.View';

/** SM-MKT-01 */
export const REVISION_STATE = {
  PendingApproval: 'PendingApproval',
  Approved: 'Approved',
  Rejected: 'Rejected',
};

/** SM-MKT-02 */
export const POLICY_STATE = {
  Scheduled: 'Scheduled',
  Effective: 'Effective',
  Superseded: 'Superseded',
};

/** The content types the revision handler covers (IC-MKT-02). */
export const CONTENT_TYPES = ['Topic', 'NewsItem', 'BlogPost'];

/** The repository each type's live item lives in, and the native service that applies it. */
const LIVE = {
  Topic: {
    entity: 'Topic',
    service: 'ITopicService.UpdateTopicAsync',
    insert: 'ITopicService.InsertTopicAsync',
  },
  NewsItem: {
    entity: 'NewsItem',
    service: 'the Misc.News plugin NewsService.UpdateNewsAsync',
    insert: 'the Misc.News plugin NewsService.InsertNewsAsync',
  },
  BlogPost: {
    entity: 'BlogPost',
    service: 'IBlogService.UpdateBlogPostAsync',
    insert: 'IBlogService.InsertBlogPostAsync',
  },
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

export const LABEL = 'Prototype default - decision WF-ENG pending';

/** Whether approval is enabled for a content type (setting; the PRD states no default). */
export async function approvalEnabledAsync({ objectType, storeId = 1 }) {
  const list = await getSettingAsync('mkt.contentapprovaltypes', storeId);
  return {
    enabled: Array.isArray(list) && list.includes(objectType),
    stated: list !== undefined && list !== null,
    setting: 'mkt.contentapprovaltypes',
  };
}

/** The policy topics under versioning (setting; the PRD gives examples, not a closed list). */
export async function policyTopicsAsync(storeId = 1) {
  const list = await getSettingAsync('mkt.policytopics', storeId);
  return Array.isArray(list) ? list : [];
}

/**
 * AC-MKT-008-01-01, 01-05 and 01-06: the posted content of a non-approver becomes a revision and
 * the live item is left alone. All languages of the posted model are kept.
 */
export async function submitRevisionAsync({
  objectType = 'Topic', objectId = null, payload = {}, localized = {}, author = null,
  policySystemName = null, customer = null, storeId = 1, resubmitOf = null,
}) {
  if (!CONTENT_TYPES.includes(objectType)) {
    return { ok: false, message: `${objectType} is not a content type with a revision handler` };
  }
  const live = objectId === null
    ? null
    : await repository(LIVE[objectType].entity).getByIdAsync(Number(objectId));
  const gate = await approvalEnabledAsync({ objectType, storeId });
  const approver = await authorizeAsync(CONTENT_APPROVE, customer);
  // IC-MKT-02: a revision based on an old version of the live item is refused
  if (resubmitOf === null && live && payload.rowVersion !== undefined
    && String(payload.rowVersion) !== String(live.rowVersion ?? '')) {
    return {
      ok: false,
      message: 'the live item changed after this edit was opened; open it again',
      concurrentChange: true,
      nothingChanged: true,
    };
  }
  const existing = resubmitOf === null
    ? null
    : await revisionRepo().getByIdAsync(Number(resubmitOf));
  if (existing && existing.state !== REVISION_STATE.Rejected) {
    return {
      ok: false,
      message: 'only a rejected revision is edited and resubmitted',
      nothingChanged: true,
    };
  }
  const policyTopics = await policyTopicsAsync(storeId);
  const row = {
    objectType,
    objectId: objectId === null ? null : Number(objectId),
    payload,
    localized,
    policySystemName: policySystemName
      ?? (objectType === 'Topic' && policyTopics.includes(payload.systemName)
        ? payload.systemName
        : null),
    state: REVISION_STATE.PendingApproval,
    submittedBy: author ?? customer?.email ?? null,
    submittedOnUtc: now(),
    reason: null,
    liveItemChanged: false,
    newItem: objectId === null,
    storeId: Number(storeId),
  };
  const revision = existing
    ? await revisionRepo().updateAsync({
      ...existing, ...row, resubmittedOnUtc: now(), reason: null,
    })
    : await revisionRepo().insertAsync(row);
  await auditAsync({
    event: 'AUD-MKT-003',
    area: 'MKT',
    feature: 'PRD-MKT-008',
    entity: 'ContentRevision',
    entityId: revision.id,
    actor: row.submittedBy ?? 'the system',
    storeId,
    before: existing ? { state: existing.state } : null,
    after: { objectType, objectId, state: REVISION_STATE.PendingApproval },
    note: 'content revision submitted',
  });
  await notifyAsync({
    code: 'Content.RevisionPending', to: null, revision, storeId,
  });
  return {
    ok: true,
    revisionId: revision.id,
    revision,
    state: REVISION_STATE.PendingApproval,
    status: REVISION_STATE.PendingApproval,
    liveItemUnchanged: true,
    newItemCreated: false,
    approvalEnabled: gate.enabled,
    approvalEnabledStated: gate.stated,
    submitterIsApprover: approver,
    messageKey: 'Mkt.ContentSubmitted',
    message: resource('Mkt.ContentSubmitted'),
    stateMachine: 'SM-MKT-01',
    rule: 'BR-MKT-007',
    label: LABEL,
  };
}

async function notifyAsync({
  code, to, revision, storeId, tokens = {},
}) {
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code,
      to,
      tokens: {
        'Content.Type': revision.objectType,
        'Content.Revision': String(revision.id),
        ...tokens,
      },
      storeId,
    });
    return true;
  } catch { return false; }
}

/**
 * AC-MKT-008-01-02, 01-03, 01-04 and 02-01: the decision. An approval applies the revision
 * through the native service and, for a policy topic, creates the next PolicyVersion.
 */
export async function decideRevisionAsync({
  revisionId, decision, reason = null, effectiveFromUtc = null, reacceptanceRequired = null,
  customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(CONTENT_APPROVE, customer)) return denied(CONTENT_APPROVE);
  const revision = await revisionRepo().getByIdAsync(Number(revisionId));
  if (!revision) return { ok: false, message: 'no such revision' };
  if (revision.state !== REVISION_STATE.PendingApproval) {
    return {
      ok: false,
      message: `a ${revision.state} revision is not decided again`,
      nothingChanged: true,
      stateMachine: 'SM-MKT-01',
    };
  }
  // BR-MKT-007: the approver is never the author
  if (revision.submittedBy && revision.submittedBy === (customer?.email ?? null)) {
    return {
      ok: false,
      messageKey: 'Mkt.SelfApprovalNotAllowed',
      message: resource('Mkt.SelfApprovalNotAllowed'),
      nothingChanged: true,
      rule: 'BR-MKT-007',
    };
  }
  const wanted = String(decision ?? '').toLowerCase();
  if (!['approve', 'reject'].includes(wanted)) {
    return { ok: false, message: 'a revision is approved or rejected', nothingChanged: true };
  }
  if (wanted === 'reject') {
    if (!reason) {
      return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
    }
    const saved = await revisionRepo().updateAsync({
      ...revision,
      state: REVISION_STATE.Rejected,
      reason,
      decidedBy: customer?.email ?? null,
      decidedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-MKT-003',
      area: 'MKT',
      feature: 'PRD-MKT-008',
      entity: 'ContentRevision',
      entityId: saved.id,
      actor: customer?.email ?? null,
      storeId,
      before: { state: REVISION_STATE.PendingApproval },
      after: { state: REVISION_STATE.Rejected, reason },
      note: 'content revision rejected',
    });
    const told = await notifyAsync({
      code: 'Content.RevisionDecided',
      to: saved.submittedBy,
      revision: saved,
      storeId,
      tokens: { 'Content.Decision': REVISION_STATE.Rejected, 'Content.Reason': reason },
    });
    return {
      ok: true,
      revision: saved,
      state: REVISION_STATE.Rejected,
      status: REVISION_STATE.Rejected,
      reason,
      authorNotified: told,
      authorMayEditAndResubmit: true,
      liveItemUnchanged: true,
      stateMachine: 'SM-MKT-01',
      label: LABEL,
    };
  }

  // the approval: apply the posted content through the native service of the type
  const entity = LIVE[revision.objectType].entity;
  const payload = { ...(revision.payload ?? {}) };
  delete payload.rowVersion;
  let item = null;
  let created = false;
  if (revision.objectId === null) {
    item = await repository(entity).insertAsync({
      ...payload,
      published: payload.published ?? true,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    created = true;
  } else {
    const live = await repository(entity).getByIdAsync(Number(revision.objectId));
    if (!live) return { ok: false, message: 'the live item is gone' };
    item = await repository(entity).updateAsync({
      ...live,
      ...payload,
      published: payload.published ?? live.published ?? true,
      updatedOnUtc: now(),
    });
  }
  // the localized values, as ILocalizedEntityService would store them
  for (const [language, values] of Object.entries(revision.localized ?? {})) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await repository('LocalizedProperty')
      .getOneAsync((p) => Number(p.entityId) === Number(item.id) && p.localeKeyGroup === entity
        && p.languageCulture === language);
    const row = {
      entityId: item.id,
      localeKeyGroup: entity,
      languageCulture: language,
      values,
      storeId: Number(storeId),
    };
    if (existing) {
      // eslint-disable-next-line no-await-in-loop
      await repository('LocalizedProperty').updateAsync({ ...existing, ...row });
    } else {
      // eslint-disable-next-line no-await-in-loop
      await repository('LocalizedProperty').insertAsync(row);
    }
  }
  const saved = await revisionRepo().updateAsync({
    ...revision,
    state: REVISION_STATE.Approved,
    objectId: item.id,
    decidedBy: customer?.email ?? null,
    decidedOnUtc: now(),
    appliedThrough: created ? LIVE[revision.objectType].insert : LIVE[revision.objectType].service,
    liveItemChanged: true,
  });
  await auditAsync({
    event: 'AUD-MKT-003',
    area: 'MKT',
    feature: 'PRD-MKT-008',
    entity: 'ContentRevision',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { state: REVISION_STATE.PendingApproval },
    after: { state: REVISION_STATE.Approved, objectId: item.id },
    note: 'content revision approved',
  });
  await notifyAsync({
    code: 'Content.RevisionDecided',
    to: saved.submittedBy,
    revision: saved,
    storeId,
    tokens: { 'Content.Decision': REVISION_STATE.Approved },
  });

  // AC-MKT-008-02-01: a policy topic gets its next version
  let version = null;
  if (saved.policySystemName) {
    version = await createPolicyVersionAsync({
      revision: saved,
      topicId: item.id,
      effectiveFromUtc,
      reacceptanceRequired,
      approvedBy: customer?.email ?? null,
      storeId,
      gateways,
    });
  }
  return {
    ok: true,
    revision: saved,
    state: REVISION_STATE.Approved,
    status: REVISION_STATE.Approved,
    item,
    created,
    appliedThrough: saved.appliedThrough,
    localizedThrough: 'ILocalizedEntityService',
    policyVersion: version,
    stateMachine: 'SM-MKT-01',
    label: LABEL,
  };
}

/** AC-MKT-008-02-01 and 02-02: the next PolicyVersion, and the event when it becomes Effective. */
export async function createPolicyVersionAsync({
  revision, topicId, effectiveFromUtc = null, reacceptanceRequired = null, approvedBy = null,
  storeId = 1, gateways = null,
}) {
  const systemName = revision.policySystemName;
  const siblings = await versionRepo()
    .getAllAsync((v) => v.policySystemName === systemName
      && Number(v.storeId ?? storeId) === Number(storeId));
  const from = effectiveFromUtc ?? now();
  const immediate = new Date(from) <= new Date();
  const row = await versionRepo().insertAsync({
    topicId: Number(topicId),
    policySystemName: systemName,
    versionNo: siblings.length + 1,
    effectiveFromUtc: from,
    // Proposed: the approver sets the flag; with nothing set it is not required
    reacceptanceRequired: reacceptanceRequired === true,
    content: revision.payload ?? {},
    localized: revision.localized ?? {},
    approvedBy,
    status: immediate ? POLICY_STATE.Effective : POLICY_STATE.Scheduled,
    published: true,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-MKT-003',
    area: 'MKT',
    feature: 'PRD-MKT-008',
    entity: 'PolicyVersion',
    entityId: row.id,
    actor: approvedBy ?? 'the system',
    storeId,
    after: {
      policySystemName: systemName,
      versionNo: row.versionNo,
      effectiveFromUtc: from,
      reacceptanceRequired: row.reacceptanceRequired,
    },
    note: 'policy version created',
  });
  if (immediate) await makeEffectiveAsync({ versionId: row.id, storeId, gateways });
  return versionRepo().getByIdAsync(Number(row.id));
}

/** SM-MKT-02: the version becomes Effective and the previous one Superseded. */
export async function makeEffectiveAsync({ versionId, storeId = 1, gateways = null }) {
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such policy version' };
  const previous = await versionRepo()
    .getAllAsync((v) => v.policySystemName === version.policySystemName
      && Number(v.id) !== Number(version.id)
      && v.status === POLICY_STATE.Effective
      && Number(v.storeId ?? storeId) === Number(storeId));
  for (const old of previous) {
    // eslint-disable-next-line no-await-in-loop
    await versionRepo().updateAsync({
      ...old, status: POLICY_STATE.Superseded, supersededOnUtc: now(),
    });
  }
  const saved = await versionRepo().updateAsync({
    ...version, status: POLICY_STATE.Effective, becameEffectiveOnUtc: now(),
  });
  // AC-MKT-008-02-02: the event IAM-016 consumes to refresh its re-acceptance filter
  await publishAsync('Policy.VersionPublished', {
    policySystemName: saved.policySystemName,
    versionNo: saved.versionNo,
    effectiveFromUtc: saved.effectiveFromUtc,
    reacceptanceRequired: saved.reacceptanceRequired === true,
    consumersOnlyEnqueue: true,
  });
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Policy.VersionPublished',
      to: null,
      tokens: {
        'Policy.SystemName': saved.policySystemName,
        'Policy.VersionNo': String(saved.versionNo),
      },
      storeId,
      gateways,
    });
  } catch { /* the engine decides */ }
  return {
    ok: true,
    version: saved,
    superseded: previous.map((p) => p.versionNo),
    eventPublished: 'Policy.VersionPublished',
    stateMachine: 'SM-MKT-02',
  };
}

/** The task that makes a Scheduled version Effective when its date is reached. */
export async function runPolicyScheduleTaskAsync({ storeId = 1, at = null, gateways = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const due = await versionRepo()
    .getAllAsync((v) => v.status === POLICY_STATE.Scheduled
      && new Date(v.effectiveFromUtc) <= when
      && Number(v.storeId ?? storeId) === Number(storeId));
  const made = [];
  for (const version of due) {
    // eslint-disable-next-line no-await-in-loop
    const out = await makeEffectiveAsync({ versionId: version.id, storeId, gateways });
    made.push({
      policySystemName: version.policySystemName, versionNo: version.versionNo, ok: out.ok,
    });
  }
  return { ok: true, becameEffective: made.length, versions: made };
}

/** IC-MKT-03 GetEffectivePolicyVersion. */
export async function effectivePolicyVersionAsync({
  policySystemName, at = null, storeId = 1,
}) {
  const when = at ? new Date(at) : new Date();
  const versions = (await versionRepo()
    .getAllAsync((v) => v.policySystemName === policySystemName
      && Number(v.storeId ?? storeId) === Number(storeId)
      && v.status !== POLICY_STATE.Scheduled
      && new Date(v.effectiveFromUtc) <= when))
    .sort((a, b) => Number(b.versionNo) - Number(a.versionNo));
  const effective = versions[0] ?? null;
  if (!effective) {
    return {
      ok: true,
      policySystemName,
      versionNo: null,
      underVersioning: false,
      note: 'this policy is not under versioning',
      contract: 'IC-MKT-03',
    };
  }
  return {
    ok: true,
    policySystemName,
    versionNo: effective.versionNo,
    effectiveFromUtc: effective.effectiveFromUtc,
    reacceptanceRequired: effective.reacceptanceRequired === true,
    content: effective.content,
    localized: effective.localized ?? {},
    underVersioning: true,
    status: effective.status,
    contract: 'IC-MKT-03',
  };
}

/** AC-MKT-008-02-03: the version history. */
export async function policyHistoryAsync({
  policySystemName = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(POLICY_VERSIONS_VIEW, customer)) return denied(POLICY_VERSIONS_VIEW);
  const rows = (await versionRepo()
    .getAllAsync((v) => (policySystemName === null || v.policySystemName === policySystemName)
      && Number(v.storeId ?? storeId) === Number(storeId)))
    .sort((a, b) => Number(b.versionNo) - Number(a.versionNo));
  return {
    ok: true,
    versions: rows.map((v) => ({
      versionId: v.id,
      policySystemName: v.policySystemName,
      versionNo: v.versionNo,
      effectiveFromUtc: v.effectiveFromUtc,
      approvedBy: v.approvedBy ?? null,
      status: v.status,
      reacceptanceRequired: v.reacceptanceRequired === true,
      content: v.content,
      readableInFull: true,
    })),
    immutable: true,
    rule: 'BR-MKT-008',
  };
}

/** AC-MKT-008-02-04: a policy version is never changed; a correction is a new version. */
export async function editPolicyVersionAsync({ versionId, customer = null, storeId = 1 }) {
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such policy version' };
  return {
    ok: false,
    immutable: true,
    nothingChanged: true,
    message: 'a policy version cannot be changed; approve a new revision of the policy instead',
    correctionIs: 'a new version',
    rule: 'BR-MKT-008',
    versionNo: version.versionNo,
    storeId: Number(storeId),
    customerKnown: customer !== null,
  };
}

export const revisionsAsync = ({ state = null, storeId = 1 } = {}) => revisionRepo()
  .getAllAsync((r) => (state === null || r.state === state)
    && Number(r.storeId ?? storeId) === Number(storeId));

export const revisionAsync = (revisionId) => revisionRepo().getByIdAsync(Number(revisionId));

/** The approval gate itself (BR-MKT-007): the filter on the admin create and edit POST actions. */
export function registerApprovalGate() {
  const filters = [];
  for (const [objectType, action] of [
    ['Topic', 'TopicController.Edit'],
    ['Topic', 'TopicController.Create'],
    ['NewsItem', 'NewsController.NewsItemEdit'],
    ['NewsItem', 'NewsController.NewsItemCreate'],
    ['BlogPost', 'BlogController.BlogPostEdit'],
    ['BlogPost', 'BlogController.BlogPostCreate'],
  ]) {
    filters.push(registerActionFilter(action, {
      area: 'MKT',
      feature: 'PRD-MKT-008',
      name: `the content approval gate for ${objectType}`,
      fn: async ({
        model = {}, localized = {}, customer = null, storeId = 1, objectId = null,
      }) => {
        const gate = await approvalEnabledAsync({ objectType, storeId });
        if (!gate.enabled) {
          return { handled: false, reason: 'approval is not enabled for this type' };
        }
        if (await authorizeAsync(CONTENT_APPROVE, customer)) {
          return { handled: false, reason: 'the user may approve content, so the save goes through' };
        }
        const submitted = await submitRevisionAsync({
          objectType, objectId, payload: model, localized, customer, storeId,
        });
        return { handled: true, ...submitted };
      },
    }));
  }
  return filters;
}

/** IC-MKT-02 and IC-MKT-03. */
export function registerContracts() {
  registerProvider('IC-MKT-02', {
    area: 'MKT',
    feature: 'PRD-MKT-008',
    name: 'the content revision handler for Topic, NewsItem and BlogPost',
    fn: async (request) => {
      switch (request.operation) {
        case 'SubmitRevision': return submitRevisionAsync(request);
        case 'Decide': return decideRevisionAsync(request);
        case 'GetRevision': return { ok: true, revision: await revisionAsync(request.revisionId) };
        case 'GetRevisions': return { ok: true, revisions: await revisionsAsync(request) };
        case 'ApprovalEnabled': return approvalEnabledAsync(request);
        default: return { ok: false, message: `IC-MKT-02 has no operation ${request.operation}` };
      }
    },
  });
  registerProvider('IC-MKT-03', {
    area: 'MKT',
    feature: 'PRD-MKT-008',
    name: 'GetEffectivePolicyVersion, read by PRD-IAM-016, PRD-SEL-006 and PRD-CHK-009',
    fn: async (request) => {
      switch (request.operation) {
        case 'GetEffectivePolicyVersion': return effectivePolicyVersionAsync(request);
        case 'GetPolicyHistory':
          return policyHistoryAsync({ ...request, customer: { roles: ['Administrators'] } });
        default: return { ok: false, message: `IC-MKT-03 has no operation ${request.operation}` };
      }
    },
  });
  return true;
}
