// PRD-SEL-023 seller training content. The chapter's implementation is Configuration - None: the
// content is native topics with the native ACL, so this module configures and reads them rather
// than keeping pages of its own.
//
// A topic limited to the Vendors role (Topic.SubjectToAcl) is the seller help; a topic limited to
// Registered is the onboarding content shown beside the checklist (PRD-SEL-008). A change to a
// topic follows the MKT-008 approval where that is enabled for the topic.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const topicRepo = () => repository('Topic');

export const TRAINING_AUDIENCE = {
  sellers: 'Vendors',
  applicants: 'Registered',
};

/** A training or onboarding topic, with its ACL and the templates sellers may download. */
export async function saveTrainingTopicAsync({
  id = null, systemName, title, body = null, audience = TRAINING_AUDIENCE.sellers,
  templates = [], published = true, actor = 'administrator', storeId = 1,
}) {
  if (!systemName || !title) return { ok: false, message: 'a topic carries a system name and a title' };
  if (!Object.values(TRAINING_AUDIENCE).includes(audience)) {
    return {
      ok: false,
      message: `${audience} is not an audience for seller content`,
      audiences: Object.values(TRAINING_AUDIENCE),
    };
  }
  const existing = id
    ? await topicRepo().getByIdAsync(Number(id))
    : await topicRepo().getOneAsync((t) => t.systemName === systemName);

  // where MKT-008 governs this topic, the change goes through its approval and not around it
  const approval = await approvalForTopicAsync({ systemName, storeId });
  if (existing && approval.approvalRequired === true) {
    return {
      ok: false,
      approvalRequired: true,
      owner: approval.owner,
      submitted: approval.submitted ?? null,
      message: 'this topic is under content approval, so the change waits for it',
    };
  }

  const row = {
    systemName,
    title,
    body: body ?? existing?.body ?? null,
    published: published === true,
    subjectToAcl: true,
    limitedToCustomerRoles: [audience],
    sellerTraining: true,
    audience,
    templates,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await topicRepo().updateAsync({ ...existing, ...row })
    : await topicRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-023',
    entity: 'Topic',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { title: existing.title, audience: existing.audience ?? null } : null,
    after: { title: saved.title, audience, templates: templates.length },
  });
  return {
    ok: true,
    topic: saved,
    acl: { subjectToAcl: true, limitedToCustomerRoles: [audience] },
    approval,
  };
}

/** What MKT-008 would say about this topic; it is not built in this wave. */
export async function approvalForTopicAsync({ systemName, storeId = 1 }) {
  const asked = providers('PRD-MKT-008 content approval');
  if (asked.length === 0) {
    return {
      approvalRequired: false,
      hostInstalled: false,
      owner: 'PRD-MKT-008',
      note: 'PRD-MKT-008 owns content approval and is not built in this wave, so a change is saved at once',
    };
  }
  for (const provider of asked) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({ operation: 'GetApproval', objectType: 'Topic', systemName, storeId });
      if (answer && answer.approvalRequired !== undefined) {
        return { ...answer, hostInstalled: true, owner: provider.feature };
      }
    } catch { /* the owner answers or it does not */ }
  }
  return { approvalRequired: false, hostInstalled: true, owner: asked[0].feature };
}

const mayRead = (topic, customer) => {
  if (topic.subjectToAcl !== true) return true;
  const allowed = topic.limitedToCustomerRoles ?? [];
  if (allowed.length === 0) return true;
  return (customer?.roles ?? []).some((role) => allowed.includes(role));
};

export const trainingTopicsAsync = ({ audience = null, storeId = 1 } = {}) => topicRepo()
  .getAllAsync((t) => t.sellerTraining === true
    && Number(t.storeId) === Number(storeId)
    && (audience === null || t.audience === audience));

/**
 * AC-SEL-023-01-01: the seller help page lists the topics and their downloadable templates; a
 * customer outside the Vendors role cannot open them.
 */
export async function sellerHelpPageAsync({ customer = null, storeId = 1 }) {
  const topics = await trainingTopicsAsync({ audience: TRAINING_AUDIENCE.sellers, storeId });
  const readable = topics.filter((t) => t.published === true && mayRead(t, customer));
  const withTemplates = [];
  for (const topic of readable) {
    const templates = [];
    for (const downloadId of topic.templates ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const download = await repository('Download').getByIdAsync(Number(downloadId));
      if (download) {
        templates.push({ downloadId: download.id, filename: download.filename });
      }
    }
    withTemplates.push({
      systemName: topic.systemName, title: topic.title, body: topic.body, templates,
    });
  }
  return {
    ok: readable.length > 0 || topics.length === 0,
    forSellersOnly: true,
    topics: withTemplates,
    hidden: topics.length - readable.length,
    denied: topics.length > 0 && readable.length === 0,
    message: topics.length > 0 && readable.length === 0
      ? 'these pages are for the sellers of this shop'
      : null,
    acl: 'Topic.SubjectToAcl limited to the Vendors role',
  };
}

/**
 * AC-SEL-023-02-01: the onboarding content shown beside the checklist of an applicant
 * (PRD-SEL-008).
 */
export async function onboardingLinksAsync({ customer = null, storeId = 1 }) {
  const topics = await trainingTopicsAsync({ audience: TRAINING_AUDIENCE.applicants, storeId });
  const readable = topics
    .filter((t) => t.published === true && mayRead(t, customer))
    .map((t) => ({ systemName: t.systemName, title: t.title, to: `/topic/${t.systemName}` }));
  return {
    ok: true,
    links: readable,
    besideTheChecklist: 'PRD-SEL-008',
    acl: 'Topic.SubjectToAcl limited to the Registered role',
  };
}
