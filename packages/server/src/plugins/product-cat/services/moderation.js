// PRD-CAT-022 listing lifecycle and operator approval, and PRD-CAT-043 seller listing moderation.
//
// Both are held by decision WF-ENG (build a workflow engine or embed a product), so this builds
// the PRD's Proposed option and labels it "Prototype default - decision WF-ENG pending": CAT keeps
// its own queues, steps and assignment rules, and where the shop says so (setting
// cat.moderation.useadm006approvals, no default) submission also goes through the ADM-006
// approval queues on IC-ADM-03, whose OnApproved / OnRejected callbacks come back here as
// IC-CAT-03 Decide (AC-CAT-022-03-03).
//
// IC-CAT-03 is the only entry for a state change, and the only code that sets Product.Published
// true is setPublishedAsync in listing-lifecycle.js (BR-CAT-005, OVR-REG).

import { repository } from '../../../core/repository.js';
import { withLockAsync } from '../../../core/locker.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource, sendAsync } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';
import {
  LISTING_STATE, listingStateAsync, mandatoryFieldsAsync,
} from './products.js';
import {
  listingLockKey, pauseReasonsAsync, runPublishGuardsAsync, setPublishedAsync,
} from './listing-lifecycle.js';
import { qualityCheckAsync } from './schema.js';

const now = () => new Date().toISOString();
const queueRepo = () => repository('ModerationQueue');
const stepRepo = () => repository('ApprovalStep');
const ruleRepo = () => repository('AssignmentRule');
const itemRepo = () => repository('ModerationItem');
const stateRepo = () => repository('ListingState');
const productRepo = () => repository('Product');

/** The decision this module labels while WF-ENG is open (P-1). */
export const HELD_BY = 'Prototype default — decision WF-ENG pending';

/** SM-CAT-01, as the chapter states it. */
export const SM_CAT_01 = [
  { from: [null], event: 'product inserted (any path)', to: LISTING_STATE.Draft, effect: 'Published forced false' },
  { from: [LISTING_STATE.Draft], event: 'owner submits', to: LISTING_STATE.InReview, effect: 'queue assigned; step 1 Pending' },
  { from: [LISTING_STATE.InReview], event: 'last step approves', to: LISTING_STATE.Approved, effect: 'owner notified; auto-publish if set' },
  { from: [LISTING_STATE.InReview], event: 'a step requests changes', to: LISTING_STATE.Draft, effect: 'owner notified with reason' },
  { from: [LISTING_STATE.InReview], event: 'seller edits the listing', to: LISTING_STATE.Draft, effect: 'open step closed' },
  { from: [LISTING_STATE.InReview], event: 'a step rejects', to: LISTING_STATE.Rejected, effect: 'owner notified with reason' },
  { from: [LISTING_STATE.Rejected], event: 'owner edits and resubmits', to: LISTING_STATE.InReview, effect: 'new review round' },
  { from: [LISTING_STATE.Approved], event: 'publish', to: LISTING_STATE.Published, effect: 'Product.Published = true' },
  { from: [LISTING_STATE.Published], event: 'seller edits a re-approval field', to: LISTING_STATE.InReview, effect: 'Product.Published = false' },
  { from: [LISTING_STATE.Published], event: 'pause', to: LISTING_STATE.Paused, effect: 'Product.Published = false' },
  { from: [LISTING_STATE.Paused], event: 'a pause reason is removed and none remains', to: LISTING_STATE.Published, effect: 'Product.Published = true' },
  { from: [LISTING_STATE.Published, LISTING_STATE.Paused], event: 'withdraw', to: LISTING_STATE.Withdrawn, effect: 'Published false; Listing.Withdrawn raised' },
  {
    from: [LISTING_STATE.Draft, LISTING_STATE.Rejected, LISTING_STATE.Paused, LISTING_STATE.Withdrawn],
    event: 'archive',
    to: LISTING_STATE.Archived,
    effect: 'hidden from seller lists; kept for audit',
  },
];

/** SM-CAT-02, the step. */
export const STEP_STATE = {
  Pending: 'Pending',
  Approved: 'Approved',
  Rejected: 'Rejected',
  ChangesRequested: 'ChangesRequested',
  Closed: 'Closed',
};
export const SM_CAT_02 = [
  { from: STEP_STATE.Pending, event: 'approver approves', to: STEP_STATE.Approved, effect: 'next step Pending, or listing Approved after the last step' },
  { from: STEP_STATE.Pending, event: 'approver rejects or requests changes', to: `${STEP_STATE.Rejected} / ${STEP_STATE.ChangesRequested}`, effect: 'listing Rejected / Draft' },
  { from: STEP_STATE.Pending, event: 'submission withdrawn by seller edit', to: STEP_STATE.Closed, effect: 'listing Draft' },
];

/** The listing-level pause reasons SM-CAT-01 names, beside the vendor ones. */
export const LISTING_PAUSE_REASON = {
  Manual: 'Manual',
  Stale: 'Stale',
  CertificateExpired: 'CertificateExpired',
  NotEligible: 'NotEligible',
  VendorPause: 'VendorPause',
};

/** The message templates CAT installs; the send itself is the TRK-005 override's. */
export const CAT_TEMPLATES = [
  {
    name: 'Catalogue.ListingDecision.VendorNotification',
    subject: '%Store.Name%. Your listing %Product.Name% was %Listing.Decision%',
    body: 'Your listing %Product.Name% was %Listing.Decision% on %Listing.DecidedOn%. Reason: %Listing.Reason%',
  },
  {
    name: 'Catalogue.ListingWithdrawn.VendorNotification',
    subject: '%Store.Name%. Your listing %Product.Name% was withdrawn',
    body: 'Your listing %Product.Name% was withdrawn on %Listing.DecidedOn%. Reason: %Listing.Reason%',
  },
  {
    name: 'Catalogue.ListingWithdrawn.CustomerNotification',
    subject: '%Store.Name%. %Product.Name% is no longer available',
    body: '%Product.Name% is no longer available in our shop.',
  },
];

/**
 * The pack loader resets the store when a client pack is applied, so the module makes sure its
 * templates are there before it sends anything rather than relying on installation order (the
 * same reason PRD-TRK-005 ensures its own).
 */
export async function ensureTemplatesAsync({ storeId = 0 } = {}) {
  const repo = repository('MessageTemplate');
  const missing = [];
  for (const template of CAT_TEMPLATES) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await repo.getOneAsync((t) => t.name === template.name);
    if (!existing) missing.push(template.name);
  }
  if (missing.length === 0) return { installed: false };
  return installTemplatesAsync({ storeId });
}

export async function installTemplatesAsync({ storeId = 0 } = {}) {
  const repo = repository('MessageTemplate');
  const installed = [];
  for (const template of CAT_TEMPLATES) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await repo.getOneAsync((t) => t.name === template.name
      && Number(t.storeId ?? 0) === Number(storeId));
    if (existing) { installed.push(existing.name); continue; }
    // eslint-disable-next-line no-await-in-loop
    await repo.insertAsync({
      ...template,
      systemName: template.name,
      storeId: Number(storeId),
      limitedToStores: false,
      active: true,
      languageId: 1,
      version: 1,
      owningFeature: 'PRD-CAT-022',
    });
    installed.push(template.name);
  }
  return { installed: installed.length, templates: installed };
}

/* ============================================== the queues, steps and rules ======== */

export const queuesAsync = async ({ storeId = 1 } = {}) => {
  const queues = await queueRepo().getAllAsync((q) => Number(q.storeId) === Number(storeId));
  const out = [];
  for (const queue of queues) {
    out.push({
      ...queue,
      steps: (await stepRepo().getAllAsync((s) => Number(s.queueId) === Number(queue.id) && s.productId === null))
        .sort((a, b) => Number(a.order) - Number(b.order)),
    });
  }
  return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
};

export const rulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId) === Number(storeId))
  .then((rows) => rows.sort((a, b) => Number(a.priority) - Number(b.priority)));

/**
 * AC-CAT-022-03-02: a queue, its steps or a rule is changed by a holder of
 * Misc.Catalogue.Moderation.CreateEditDelete; listings already in review keep their queue, and the
 * change is audited (AUD-CAT-003).
 */
export async function saveQueueAsync({
  id = null, name, isDefault = false, forSellers = false, steps = [], customer = null,
  actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Moderation.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Moderation.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Moderation.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  if (!name) return { ok: false, message: 'a queue carries a name' };
  const by = actor ?? customer?.email ?? 'administrator';
  const existing = id ? await queueRepo().getByIdAsync(Number(id)) : null;
  const before = existing
    ? {
      name: existing.name,
      isDefault: existing.isDefault === true,
      steps: (await stepRepo().getAllAsync((s) => Number(s.queueId) === Number(existing.id) && s.productId === null))
        .map((s) => ({ order: s.order, role: s.role })),
    }
    : null;
  if (isDefault === true) {
    for (const other of await queueRepo().getAllAsync((q) => Number(q.storeId) === Number(storeId)
      && q.isDefault === true && (!existing || Number(q.id) !== Number(existing.id)))) {
      // eslint-disable-next-line no-await-in-loop
      await queueRepo().updateAsync({ ...other, isDefault: false });
    }
  }
  const row = {
    name,
    isDefault: isDefault === true,
    forSellers: forSellers === true,
    storeId: Number(storeId),
  };
  const queue = existing
    ? await queueRepo().updateAsync({ ...existing, ...row })
    : await queueRepo().insertAsync({ ...row, createdOnUtc: now() });
  // the template steps of the queue; the steps of a listing in review are its own rows
  if (steps.length > 0) {
    for (const old of await stepRepo().getAllAsync((s) => Number(s.queueId) === Number(queue.id)
      && s.productId === null)) {
      // eslint-disable-next-line no-await-in-loop
      await stepRepo().deleteAsync(old);
    }
    let order = 0;
    for (const step of steps) {
      order += 1;
      // eslint-disable-next-line no-await-in-loop
      await stepRepo().insertAsync({
        queueId: queue.id,
        productId: null,
        order: Number(step.order ?? order),
        role: step.role,
        state: null,
        storeId: Number(storeId),
      });
    }
  }
  const inReview = await itemRepo().getAllAsync((i) => i.closedOnUtc === null);
  await auditAsync({
    event: 'AUD-CAT-003',
    area: 'CAT',
    feature: 'PRD-CAT-022',
    entity: 'ModerationQueue',
    entityId: queue.id,
    actor: by,
    storeId,
    before,
    after: {
      name: queue.name,
      isDefault: queue.isDefault,
      steps: steps.map((s, i) => ({ order: s.order ?? i + 1, role: s.role })),
    },
    note: 'listings already in review keep the queue they were assigned (BR-CAT-007)',
  });
  return {
    ok: true,
    queue: { ...queue, steps: (await queuesAsync({ storeId })).find((q) => Number(q.id) === Number(queue.id))?.steps ?? [] },
    listingsInReviewUnchanged: inReview.length,
    rule: 'BR-CAT-007',
    held: HELD_BY,
  };
}

export async function saveAssignmentRuleAsync({
  id = null, priority, queueId, categoryId = null, vendorId = null, sellerTier = null,
  limitedToStoreId = null, isActive = true, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Moderation.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Moderation.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Moderation.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const queue = await queueRepo().getByIdAsync(Number(queueId));
  if (!queue) return { ok: false, message: 'no such queue' };
  const by = actor ?? customer?.email ?? 'administrator';
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const row = {
    priority: Number(priority ?? 100),
    queueId: Number(queueId),
    categoryId: categoryId === null ? null : Number(categoryId),
    vendorId: vendorId === null ? null : Number(vendorId),
    sellerTier: sellerTier ?? null,
    limitedToStoreId: limitedToStoreId === null ? null : Number(limitedToStoreId),
    isActive: isActive === true,
    storeId: Number(storeId),
  };
  const rule = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-003',
    area: 'CAT',
    feature: 'PRD-CAT-022',
    entity: 'AssignmentRule',
    entityId: rule.id,
    actor: by,
    storeId,
    before: existing
      ? {
        priority: existing.priority, queueId: existing.queueId, isActive: existing.isActive, sellerTier: existing.sellerTier,
      }
      : null,
    after: {
      priority: rule.priority, queueId: rule.queueId, isActive: rule.isActive, sellerTier: rule.sellerTier,
    },
  });
  return { ok: true, rule, queue: queue.name };
}

/** The seller tier SEL-010 holds for a vendor, asked for through its contract. */
async function sellerTierAsync(vendorId) {
  if (!vendorId) return null;
  for (const provider of providers('IC-SEL-06')) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({ vendorId });
      if (answer?.tier) return answer.tier;
    } catch { /* the owner answers or it does not */ }
  }
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  return vendor?.tier ?? vendor?.tierCode ?? null;
}

/**
 * BR-CAT-007: the first active rule that matches, in priority order; with no match the default
 * queue. The dimensions are category, seller, seller tier and store.
 */
export async function queueForAsync({ product, storeId = 1 }) {
  const rules = await rulesAsync({ storeId });
  const tier = await sellerTierAsync(product?.vendorId ?? null);
  const categoryIds = (product?.categoryIds ?? []).map(Number);
  for (const rule of rules) {
    if (rule.isActive !== true) continue;
    if (rule.categoryId !== null && !categoryIds.includes(Number(rule.categoryId))) continue;
    if (rule.vendorId !== null && Number(rule.vendorId) !== Number(product?.vendorId)) continue;
    if (rule.sellerTier !== null && String(rule.sellerTier) !== String(tier)) continue;
    if (rule.limitedToStoreId !== null && Number(rule.limitedToStoreId) !== Number(storeId)) continue;
    const queue = await queueRepo().getByIdAsync(Number(rule.queueId));
    if (!queue) continue;
    return {
      queue, matchedRule: rule, sellerTier: tier, byDefault: false, rule_: 'BR-CAT-007',
    };
  }
  const fallback = await queueRepo().getOneAsync((q) => Number(q.storeId) === Number(storeId)
    && q.isDefault === true);
  return {
    queue: fallback ?? null, matchedRule: null, sellerTier: tier, byDefault: true, rule_: 'BR-CAT-007',
  };
}

/* ============================================== the policy seam (BR-CAT-011) ======= */

/**
 * BR-CAT-011 is CAT-021's rule set, applied at submission. CAT-021 is not built in this wave, so
 * the submission asks for it through the host's provider kind and records that nobody answered -
 * it never guesses that a listing is clean.
 */
export async function policyCheckAsync({ product, storeId = 1 }) {
  const answers = [];
  for (const provider of providers('IC-CAT-04').filter((p) => p.kind === 'policy')) {
    try {
      // eslint-disable-next-line no-await-in-loop
      answers.push({ feature: provider.feature, ...await provider.fn({ product, storeId }) });
    } catch (err) {
      answers.push({ feature: provider.feature, block: true, message: `${provider.feature} could not answer: ${err.message}` });
    }
  }
  const blocked = answers.filter((a) => a.block === true);
  const flagged = answers.filter((a) => a.flag === true);
  return {
    checked: answers.length > 0,
    pass: blocked.length === 0,
    blocked,
    flagged,
    owner: 'PRD-CAT-021',
    note: answers.length === 0
      ? 'the prohibited rules are PRD-CAT-021, which is not installed in this wave, so no term was checked'
      : null,
    rule: 'BR-CAT-011',
  };
}

/* ============================================== submission (SM-CAT-01) ============= */

async function setStateAsync({
  productId, to, reason = null, actor = 'system', storeId = 1, pauseReasons = undefined,
}) {
  const existing = await stateRepo().getOneAsync((s) => Number(s.productId) === Number(productId));
  const before = existing ? { state: existing.state, reason: existing.reason ?? null } : { state: null };
  const row = {
    productId: Number(productId),
    state: to,
    reason,
    changedOnUtc: now(),
    changedBy: actor,
    storeId: Number(storeId),
    ...(pauseReasons === undefined ? {} : { pauseReasons }),
  };
  const saved = existing
    ? await stateRepo().updateAsync({ ...existing, ...row })
    : await stateRepo().insertAsync({ ...row, pauseReasons: pauseReasons ?? [] });
  await auditAsync({
    event: 'AUD-CAT-001',
    area: 'CAT',
    feature: 'PRD-CAT-022',
    entity: 'ListingState',
    entityId: Number(productId),
    actor,
    storeId,
    before,
    after: { state: to, reason, pauseReasons: saved.pauseReasons ?? [] },
  });
  await publishAsync('Listing.StateChanged', {
    productId: Number(productId), from: before.state, to, reason,
  });
  // AC-CAT-033-02-03: a listing that leaves Published suspends its active placements and the
  // native flag is cleared. CAT-033 is the same module, so this is a direct call, not an event
  // consumer, which may only notify or enqueue.
  if (before.state === LISTING_STATE.Published && to !== LISTING_STATE.Published) {
    const { suspendPlacementsOfAsync } = await import('./content.js');
    await suspendPlacementsOfAsync({ productId: Number(productId), storeId });
  }
  return saved;
}

export const listingPauseReasonsAsync = async (productId) => {
  const state = await listingStateAsync(productId);
  return state?.pauseReasons ?? [];
};

/**
 * IC-CAT-03 Submit. AC-CAT-022-01-01 and 01-02: the mandatory fields, the prohibited rules and the
 * submission guard all have to pass; then the listing is InReview in the queue the rules choose,
 * with step 1 Pending.
 */
export async function submitListingAsync({
  productId, customer = null, actor = null, storeId = 1, path = 'Admin ProductController.Edit',
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const by = actor ?? customer?.email ?? 'seller';
  const state = await listingStateAsync(productId);
  const from = state?.state ?? LISTING_STATE.Draft;
  if (![LISTING_STATE.Draft, LISTING_STATE.Rejected].includes(from)) {
    return {
      ok: false, message: `a listing is submitted from Draft or Rejected, not ${from}`, state: from, nothingChanged: true,
    };
  }
  const mandatory = await mandatoryFieldsAsync({ product, storeId });
  if (mandatory.ok !== true) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.MandatoryFieldMissing',
      message: resource('Cat.MandatoryFieldMissing', { 0: mandatory.missing.join(', ') }),
      missing: mandatory.missing,
      state: from,
      nothingChanged: true,
      rule: 'BR-CAT-002',
    };
  }
  const policy = await policyCheckAsync({ product, storeId });
  if (policy.pass !== true) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ProhibitedContent',
      message: resource('Cat.ProhibitedContent', { 0: policy.blocked.map((b) => b.term ?? b.message).join(', ') }),
      state: from,
      nothingChanged: true,
      rule: 'BR-CAT-011',
    };
  }
  const guard = await runPublishGuardsAsync({
    product, stage: 'Submit', actor: by, storeId,
  });
  if (guard.pass !== true) {
    return {
      ok: false,
      refused: true,
      messageKey: guard.failed[0]?.messageKey ?? 'Sel.ListingNotEligible',
      message: guard.failed.map((f) => f.message).filter(Boolean).join(' '),
      failedRules: guard.failed.flatMap((f) => f.failedRules ?? []),
      failed: guard.failed,
      state: from,
      queueItemCreated: false,
      nothingChanged: true,
      contract: 'IC-CAT-04',
    };
  }
  const chosen = await queueForAsync({ product, storeId });
  if (!chosen.queue) {
    return {
      ok: false,
      message: 'no moderation queue is configured, so nothing can be submitted for review',
      state: from,
      nothingChanged: true,
    };
  }
  const steps = (await stepRepo().getAllAsync((s) => Number(s.queueId) === Number(chosen.queue.id)
    && s.productId === null)).sort((a, b) => Number(a.order) - Number(b.order));
  if (steps.length === 0) {
    return {
      ok: false,
      message: `the queue ${chosen.queue.name} has no approval step, so nothing can be reviewed in it`,
      state: from,
      nothingChanged: true,
    };
  }
  const round = ((await itemRepo().getAllAsync((i) => Number(i.productId) === Number(productId))).length) + 1;
  const item = await itemRepo().insertAsync({
    productId: Number(productId),
    queueId: chosen.queue.id,
    queueName: chosen.queue.name,
    submittedBy: by,
    submittedOnUtc: now(),
    round,
    currentStepOrder: Number(steps[0].order),
    closedOnUtc: null,
    outcome: null,
    storeId: Number(storeId),
    externalReference: null,
  });
  for (const step of steps) {
    // eslint-disable-next-line no-await-in-loop
    await stepRepo().insertAsync({
      queueId: chosen.queue.id,
      itemId: item.id,
      productId: Number(productId),
      order: Number(step.order),
      role: step.role,
      state: Number(step.order) === Number(steps[0].order) ? STEP_STATE.Pending : null,
      decidedBy: null,
      decidedOnUtc: null,
      reason: null,
      storeId: Number(storeId),
    });
  }
  await setStateAsync({
    productId, to: LISTING_STATE.InReview, actor: by, storeId,
  });
  // where the shop uses the ADM-006 approval queues, the same submission is registered there and
  // its decision comes back through the callbacks (AC-CAT-022-03-03)
  const viaAdm = await submitToAdmApprovalsAsync({
    item, product, by, storeId,
  });
  if (viaAdm.submitted) {
    await itemRepo().updateAsync({
      ...await itemRepo().getByIdAsync(Number(item.id)), externalReference: viaAdm.reference,
    });
  }
  return {
    ok: true,
    state: LISTING_STATE.InReview,
    item: await itemRepo().getByIdAsync(Number(item.id)),
    queue: chosen.queue.name,
    queueId: chosen.queue.id,
    matchedRule: chosen.matchedRule?.id ?? null,
    byDefaultQueue: chosen.byDefault,
    currentStep: { order: Number(steps[0].order), role: steps[0].role, state: STEP_STATE.Pending },
    steps: steps.length,
    round,
    approvals: viaAdm,
    policy,
    held: HELD_BY,
    contract: 'IC-CAT-03 Submit',
  };
}

/* ============================================== the ADM-006 route (WF-ENG) ========= */

export async function moderationEngineAsync({ storeId = 1 } = {}) {
  const useAdm = await getSettingAsync('cat.moderation.useadm006approvals', storeId);
  return {
    stated: useAdm !== undefined && useAdm !== null,
    useAdm006: useAdm === true,
    setting: 'cat.moderation.useadm006approvals',
    decision: 'WF-ENG',
    held: HELD_BY,
    note: useAdm === undefined || useAdm === null
      ? 'which engine moderates listings is decision WF-ENG; with no value the CAT queues are used and nothing is sent to the approval queues'
      : null,
  };
}

async function submitToAdmApprovalsAsync({
  item, product, by, storeId = 1,
}) {
  const engine = await moderationEngineAsync({ storeId });
  if (engine.useAdm006 !== true) {
    return { submitted: false, engine: 'the CAT queues', ...engine };
  }
  const [host] = providers('IC-ADM-03');
  if (!host) {
    return {
      submitted: false,
      engine: 'ADM-006',
      hostInstalled: false,
      note: 'the approval queues of PRD-ADM-006 are not installed, so the CAT queue stands on its own',
    };
  }
  try {
    const answer = await host.fn({
      operation: 'Submit',
      objectType: 'Listing',
      objectId: Number(product.id),
      requester: by,
      summary: `Listing "${product.name}" submitted for review`,
      storeId,
      onApproved: 'IC-CAT-03 Decide',
      onRejected: 'IC-CAT-03 Decide',
    });
    return {
      submitted: answer?.ok === true,
      engine: 'ADM-006',
      hostInstalled: true,
      reference: answer?.reference ?? answer?.item?.id ?? null,
      contract: 'IC-ADM-03 Submit',
      itemId: item.id,
    };
  } catch (err) {
    return {
      submitted: false, engine: 'ADM-006', hostInstalled: true, error: err.message,
    };
  }
}

/**
 * The OnApproved / OnRejected callback ADM-006 calls. It applies the decision through the same
 * Decide path, so BR-CAT-006 and SM-CAT-02 still hold; a decision CAT refuses raises, which is
 * what AC-CAT-022-03-03 asks for (the item stays decided in ADM and ADM-009 hears about it).
 */
export function registerApprovalCallbacks() {
  return registerProvider('IC-ADM-03-callback', {
    area: 'CAT',
    feature: 'PRD-CAT-022',
    name: 'listing moderation callbacks',
    objectType: 'Listing',
    fn: async ({
      decision, objectId, decidedBy, reason, storeId = 1,
    }) => {
      const customer = decidedBy
        ? await repository('Customer').getOneAsync((c) => c.email === decidedBy)
        : null;
      const decided = await decideStepAsync({
        productId: objectId,
        decision: decision === 'approve' ? 'approve' : 'reject',
        reason,
        customer,
        actor: decidedBy,
        storeId,
        viaApprovals: true,
      });
      if (decided.ok !== true) {
        throw new Error(`IC-CAT-03 Decide refused the callback: ${decided.message}`);
      }
      return decided;
    },
  });
}

/* ============================================== the decision (SM-CAT-02) =========== */

/**
 * IC-CAT-03 Decide. AC-CAT-022-02-01/02/03 and AC-CAT-043-01-02: the steps run in order, a reason
 * is needed to reject or ask for changes, and the person who submitted the listing never decides
 * it (BR-CAT-006).
 */
export async function decideStepAsync({
  productId, decision, reason = null, customer = null, actor = null, storeId = 1,
  viaApprovals = false,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const by = actor ?? customer?.email ?? 'approver';
  const item = (await itemRepo().getAllAsync((i) => Number(i.productId) === Number(productId)
    && i.closedOnUtc === null))[0] ?? null;
  if (!item) {
    return { ok: false, message: 'this listing is not in review', nothingChanged: true };
  }
  if (!await authorizeAsync('Misc.Catalogue.Listings.Approve', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Approve',
      message: 'Access denied: Misc.Catalogue.Listings.Approve is required.',
      nothingChanged: true,
    };
  }
  // BR-CAT-006: not the person who submitted it, on any step of it
  if (String(item.submittedBy).toLowerCase() === String(by).toLowerCase()) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ApproveOwnListing',
      message: resource('Cat.ApproveOwnListing'),
      rule: 'BR-CAT-006',
      nothingChanged: true,
    };
  }
  if (['reject', 'request-changes'].includes(decision)
    && (reason === null || String(reason).trim() === '')) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ReasonRequired',
      message: resource('Cat.ReasonRequired'),
      rule: 'BR-CAT-006',
      nothingChanged: true,
    };
  }
  const steps = (await stepRepo().getAllAsync((s) => Number(s.itemId) === Number(item.id)))
    .sort((a, b) => Number(a.order) - Number(b.order));
  const current = steps.find((s) => Number(s.order) === Number(item.currentStepOrder));
  if (!current) return { ok: false, message: 'this listing has no open step', nothingChanged: true };

  return withLockAsync(listingLockKey(productId), async () => {
    const decidedStep = await stepRepo().updateAsync({
      ...current,
      state: decision === 'approve'
        ? STEP_STATE.Approved
        : (decision === 'reject' ? STEP_STATE.Rejected : STEP_STATE.ChangesRequested),
      decidedBy: by,
      decidedOnUtc: now(),
      reason,
    });
    await auditAsync({
      event: 'AUD-CAT-002',
      area: 'CAT',
      feature: 'PRD-CAT-022',
      entity: 'ApprovalStep',
      entityId: decidedStep.id,
      actor: by,
      storeId,
      after: {
        decision, reason, step: decidedStep.order, round: item.round,
      },
    });

    if (decision === 'approve') {
      const next = steps.find((s) => Number(s.order) > Number(current.order));
      if (next) {
        await stepRepo().updateAsync({ ...next, state: STEP_STATE.Pending });
        await itemRepo().updateAsync({
          ...await itemRepo().getByIdAsync(Number(item.id)), currentStepOrder: Number(next.order),
        });
        return {
          ok: true,
          state: LISTING_STATE.InReview,
          stepDecided: decidedStep.order,
          currentStep: { order: Number(next.order), role: next.role, state: STEP_STATE.Pending },
          lastStep: false,
          decidedBy: by,
          viaApprovals,
        };
      }
      await itemRepo().updateAsync({
        ...await itemRepo().getByIdAsync(Number(item.id)),
        closedOnUtc: now(),
        outcome: LISTING_STATE.Approved,
      });
      await setStateAsync({
        productId, to: LISTING_STATE.Approved, actor: by, storeId,
      });
      const told = await notifyDecisionAsync({
        product, decision: 'approved', reason, by, storeId,
      });
      const auto = await getSettingAsync('cat.lifecycle.autopublishonapproval', storeId);
      let published = null;
      if (auto === true) {
        published = await publishListingAsync({
          productId, customer, actor: by, storeId, auto: true,
        });
      }
      return {
        ok: true,
        state: published?.ok === true ? LISTING_STATE.Published : LISTING_STATE.Approved,
        stepDecided: decidedStep.order,
        lastStep: true,
        currentStep: null,
        decidedBy: by,
        notified: told,
        autoPublish: {
          stated: auto !== undefined && auto !== null,
          on: auto === true,
          setting: 'cat.lifecycle.autopublishonapproval',
          result: published,
        },
        viaApprovals,
      };
    }

    const to = decision === 'reject' ? LISTING_STATE.Rejected : LISTING_STATE.Draft;
    await itemRepo().updateAsync({
      ...await itemRepo().getByIdAsync(Number(item.id)),
      closedOnUtc: now(),
      outcome: to,
    });
    for (const step of steps) {
      if (step.state !== STEP_STATE.Pending || Number(step.id) === Number(decidedStep.id)) continue;
      // eslint-disable-next-line no-await-in-loop
      await stepRepo().updateAsync({ ...step, state: STEP_STATE.Closed });
    }
    await setStateAsync({
      productId, to, reason, actor: by, storeId,
    });
    const told = await notifyDecisionAsync({
      product,
      decision: decision === 'reject' ? 'rejected' : 'returned for changes',
      reason,
      by,
      storeId,
    });
    return {
      ok: true,
      state: to,
      stepDecided: decidedStep.order,
      reason,
      decidedBy: by,
      notified: told,
      viaApprovals,
    };
  });
}

/** AC-CAT-043-02-01: the seller is told, by the CAT template, through the TRK-005 override. */
async function notifyDecisionAsync({
  product, decision, reason, by, storeId = 1,
}) {
  await ensureTemplatesAsync({ storeId: 0 });
  const vendor = product.vendorId
    ? await repository('Vendor').getByIdAsync(Number(product.vendorId))
    : null;
  const to = vendor?.email ?? (await repository('Customer')
    .getOneAsync((c) => c.email === product.createdBy))?.email ?? null;
  const sent = await sendAsync({
    event: 'Catalogue.ListingDecision.VendorNotification',
    to,
    tokens: {
      'Product.Name': product.name,
      'Listing.Decision': decision,
      'Listing.Reason': reason ?? '',
      'Listing.DecidedOn': now(),
    },
    feature: 'PRD-CAT-043',
    storeId,
  });
  return {
    template: 'Catalogue.ListingDecision.VendorNotification',
    to,
    sentThrough: 'PRD-TRK-005 (IWorkflowMessageService override)',
    deliveries: sent?.deliveries ?? sent?.length ?? null,
    decidedBy: by,
  };
}

/** AC-CAT-043-02-01: what the seller sees on the listing. */
export async function listingDecisionAsync({ productId }) {
  const items = (await itemRepo().getAllAsync((i) => Number(i.productId) === Number(productId)))
    .sort((a, b) => Number(b.round) - Number(a.round));
  const last = items[0] ?? null;
  if (!last) return { ok: true, decision: null, note: 'this listing has never been submitted' };
  const steps = (await stepRepo().getAllAsync((s) => Number(s.itemId) === Number(last.id)))
    .sort((a, b) => Number(a.order) - Number(b.order));
  const decided = steps.filter((s) => s.decidedOnUtc !== null);
  const final = decided[decided.length - 1] ?? null;
  const state = await listingStateAsync(productId);
  return {
    ok: true,
    decision: last.outcome ?? (final ? final.state : null),
    reason: final?.reason ?? null,
    decidedOnUtc: final?.decidedOnUtc ?? null,
    decidedBy: final?.decidedBy ?? null,
    round: last.round,
    queue: last.queueName,
    state: state?.state ?? LISTING_STATE.Draft,
    template: 'Catalogue.ListingDecision.VendorNotification',
    steps: steps.map((s) => ({
      order: s.order, role: s.role, state: s.state, reason: s.reason, decidedBy: s.decidedBy,
    })),
    held: HELD_BY,
  };
}

/**
 * AC-CAT-043-01-01: the queue as its approver sees it - seller, category, when it came in, the
 * quality check and the policy flags.
 */
export async function queueWorklistAsync({
  queueId = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Listings.Approve', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Approve',
      message: 'Access denied: Misc.Catalogue.Listings.Approve is required.',
    };
  }
  const roles = (customer?.roles ?? []).map((r) => String(r));
  const items = await itemRepo().getAllAsync((i) => i.closedOnUtc === null
    && (queueId === null || Number(i.queueId) === Number(queueId)));
  const rows = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(item.productId));
    if (!product) continue;
    // eslint-disable-next-line no-await-in-loop
    const steps = (await stepRepo().getAllAsync((s) => Number(s.itemId) === Number(item.id)))
      .sort((a, b) => Number(a.order) - Number(b.order));
    const current = steps.find((s) => Number(s.order) === Number(item.currentStepOrder)) ?? null;
    // eslint-disable-next-line no-await-in-loop
    const vendor = product.vendorId
      ? await repository('Vendor').getByIdAsync(Number(product.vendorId))
      : null;
    // eslint-disable-next-line no-await-in-loop
    const categories = [];
    for (const categoryId of product.categoryIds ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const category = await repository('Category').getByIdAsync(Number(categoryId));
      if (category) categories.push(category.name);
    }
    rows.push({
      itemId: item.id,
      productId: product.id,
      productName: product.name,
      vendorId: product.vendorId ?? null,
      sellerName: vendor?.name ?? 'the shop',
      sellerListing: Boolean(product.vendorId),
      categories,
      submittedBy: item.submittedBy,
      submittedOnUtc: item.submittedOnUtc,
      round: item.round,
      queueId: item.queueId,
      queueName: item.queueName,
      currentStep: current ? { order: current.order, role: current.role } : null,
      mineToDecide: current ? roles.includes(String(current.role)) : false,
      // eslint-disable-next-line no-await-in-loop
      quality: await qualityCheckAsync({ productId: product.id, storeId }),
      // eslint-disable-next-line no-await-in-loop
      policy: await policyCheckAsync({ product, storeId }),
      externalReference: item.externalReference ?? null,
    });
  }
  return {
    ok: true,
    items: rows.sort((a, b) => String(a.submittedOnUtc).localeCompare(String(b.submittedOnUtc))),
    held: HELD_BY,
  };
}

/* ============================================== the rest of SM-CAT-01 ============== */

/** AC-CAT-022-01-05 and 01-06: publishing an approved listing, guard and pause reasons included. */
export async function publishListingAsync({
  productId, customer = null, actor = null, storeId = 1, auto = false,
}) {
  const by = actor ?? customer?.email ?? 'administrator';
  if (auto !== true && !await authorizeAsync('Misc.Catalogue.Listings.Manage', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Manage',
      message: 'Access denied: Misc.Catalogue.Listings.Manage is required.',
      nothingChanged: true,
    };
  }
  const state = await listingStateAsync(productId);
  const from = state?.state ?? LISTING_STATE.Draft;
  if (from !== LISTING_STATE.Approved) {
    return {
      ok: false,
      message: `a listing is published from Approved, not ${from}`,
      messageKey: 'Cat.PublishNotAllowed',
      state: from,
      nothingChanged: true,
      rule: 'BR-CAT-005',
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  const vendorReasons = product.vendorId ? await pauseReasonsAsync(product.vendorId) : [];
  if (vendorReasons.length > 0) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.SellerListingsPaused',
      message: resource('Cat.SellerListingsPaused'),
      pauseReasons: vendorReasons,
      state: from,
      nothingChanged: true,
      rule: 'BR-CAT-030',
    };
  }
  const published = await setPublishedAsync({
    productId, published: true, actor: by, storeId, path: auto ? 'auto-publish on approval' : 'IC-CAT-03 Publish',
  });
  if (published.ok !== true) {
    return {
      ...published,
      messageKey: published.messageKey ?? 'Sel.ListingNotEligible',
      state: from,
      nothingChanged: true,
    };
  }
  await setStateAsync({
    productId, to: LISTING_STATE.Published, actor: by, storeId, pauseReasons: [],
  });
  return {
    ok: true, state: LISTING_STATE.Published, published: true, auto, guard: published.guard,
  };
}

/** AC-CAT-022-01-08: pause, resume and archive, and only Published carries Published true. */
export async function pauseListingAsync({
  productId, reason = LISTING_PAUSE_REASON.Manual, customer = null, actor = null, storeId = 1,
  system = false,
}) {
  const by = actor ?? customer?.email ?? 'administrator';
  if (system !== true && !await authorizeAsync('Misc.Catalogue.Listings.Manage', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Manage',
      message: 'Access denied: Misc.Catalogue.Listings.Manage is required.',
      nothingChanged: true,
    };
  }
  if (!Object.values(LISTING_PAUSE_REASON).includes(reason)) {
    return { ok: false, message: `${reason} is not a pause reason`, unknownReason: true };
  }
  const state = await listingStateAsync(productId);
  const from = state?.state ?? LISTING_STATE.Draft;
  if (![LISTING_STATE.Published, LISTING_STATE.Paused].includes(from)) {
    return {
      ok: false, message: `a listing is paused from Published, not ${from}`, state: from, nothingChanged: true,
    };
  }
  const reasons = [...new Set([...(state?.pauseReasons ?? []), reason])];
  await setPublishedAsync({
    productId, published: false, actor: by, storeId, path: 'IC-CAT-03 Pause',
  });
  await setStateAsync({
    productId, to: LISTING_STATE.Paused, reason, actor: by, storeId, pauseReasons: reasons,
  });
  return {
    ok: true, state: LISTING_STATE.Paused, published: false, pauseReasons: reasons,
  };
}

export async function resumeListingAsync({
  productId, reason = LISTING_PAUSE_REASON.Manual, customer = null, actor = null, storeId = 1,
  system = false,
}) {
  const by = actor ?? customer?.email ?? 'administrator';
  if (system !== true && !await authorizeAsync('Misc.Catalogue.Listings.Manage', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Manage',
      message: 'Access denied: Misc.Catalogue.Listings.Manage is required.',
      nothingChanged: true,
    };
  }
  const state = await listingStateAsync(productId);
  const from = state?.state ?? LISTING_STATE.Draft;
  if (from !== LISTING_STATE.Paused) {
    return {
      ok: false, message: `a listing is resumed from Paused, not ${from}`, state: from, nothingChanged: true,
    };
  }
  const remaining = (state?.pauseReasons ?? []).filter((r) => r !== reason);
  const product = await productRepo().getByIdAsync(Number(productId));
  const vendorReasons = product?.vendorId ? await pauseReasonsAsync(product.vendorId) : [];
  if (remaining.length > 0 || vendorReasons.length > 0) {
    await setStateAsync({
      productId,
      to: LISTING_STATE.Paused,
      reason: remaining[0] ?? vendorReasons[0] ?? null,
      actor: by,
      storeId,
      pauseReasons: remaining,
    });
    return {
      ok: true,
      state: LISTING_STATE.Paused,
      published: false,
      stillPaused: true,
      pauseReasons: remaining,
      vendorPauseReasons: vendorReasons,
    };
  }
  const published = await setPublishedAsync({
    productId, published: true, actor: by, storeId, path: 'IC-CAT-03 Resume',
  });
  if (published.ok !== true) {
    await setStateAsync({
      productId,
      to: LISTING_STATE.Paused,
      reason: LISTING_PAUSE_REASON.NotEligible,
      actor: by,
      storeId,
      pauseReasons: [LISTING_PAUSE_REASON.NotEligible],
    });
    return {
      ...published,
      state: LISTING_STATE.Paused,
      pauseReasons: [LISTING_PAUSE_REASON.NotEligible],
      messageKey: published.messageKey ?? 'Sel.ListingNotEligible',
    };
  }
  await setStateAsync({
    productId, to: LISTING_STATE.Published, actor: by, storeId, pauseReasons: [],
  });
  return {
    ok: true, state: LISTING_STATE.Published, published: true, pauseReasons: [],
  };
}

export async function archiveListingAsync({
  productId, customer = null, actor = null, storeId = 1,
}) {
  const by = actor ?? customer?.email ?? 'administrator';
  if (!await authorizeAsync('Misc.Catalogue.Listings.Manage', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Manage',
      message: 'Access denied: Misc.Catalogue.Listings.Manage is required.',
      nothingChanged: true,
    };
  }
  const state = await listingStateAsync(productId);
  const from = state?.state ?? LISTING_STATE.Draft;
  const allowed = [
    LISTING_STATE.Draft, LISTING_STATE.Rejected, LISTING_STATE.Paused, LISTING_STATE.Withdrawn,
  ];
  if (!allowed.includes(from)) {
    return {
      ok: false,
      message: `a listing is archived from ${allowed.join(', ')}, not ${from}`,
      state: from,
      nothingChanged: true,
    };
  }
  await setPublishedAsync({
    productId, published: false, actor: by, storeId, path: 'IC-CAT-03 Archive',
  });
  await setStateAsync({
    productId, to: LISTING_STATE.Archived, actor: by, storeId,
  });
  return {
    ok: true, state: LISTING_STATE.Archived, published: false, hiddenFromSellerLists: true,
  };
}

/**
 * AC-CAT-022-02-04: a seller's edit of a listing in review withdraws the submission; the step is
 * closed and the listing is Draft again (BR-CAT-008). An edit by an approver changes no state.
 */
export async function withdrawSubmissionOnEditAsync({
  productId, customer = null, actor = null, storeId = 1,
}) {
  const by = actor ?? customer?.email ?? 'seller';
  const state = await listingStateAsync(productId);
  if ((state?.state ?? LISTING_STATE.Draft) !== LISTING_STATE.InReview) {
    return { ok: true, withdrawn: false, state: state?.state ?? LISTING_STATE.Draft };
  }
  if (await authorizeAsync('Misc.Catalogue.Listings.Approve', customer)) {
    return {
      ok: true,
      withdrawn: false,
      state: LISTING_STATE.InReview,
      note: 'an edit by someone who may decide listings does not withdraw the submission (BR-CAT-008)',
    };
  }
  const item = (await itemRepo().getAllAsync((i) => Number(i.productId) === Number(productId)
    && i.closedOnUtc === null))[0] ?? null;
  if (item) {
    await itemRepo().updateAsync({
      ...item, closedOnUtc: now(), outcome: 'Withdrawn by edit',
    });
    for (const step of await stepRepo().getAllAsync((s) => Number(s.itemId) === Number(item.id))) {
      if (step.state !== STEP_STATE.Pending) continue;
      // eslint-disable-next-line no-await-in-loop
      await stepRepo().updateAsync({ ...step, state: STEP_STATE.Closed });
    }
  }
  await setStateAsync({
    productId, to: LISTING_STATE.Draft, actor: by, storeId,
  });
  return {
    ok: true,
    withdrawn: true,
    state: LISTING_STATE.Draft,
    messageKey: 'Cat.SubmissionWithdrawn',
    message: resource('Cat.SubmissionWithdrawn'),
    stepClosed: true,
    rule: 'BR-CAT-008',
  };
}

/**
 * The other half of the native low-stock activity (ProductService.ApplyLowStockActivityAsync): a
 * product whose activity is Unpublish and whose stock has reached its minimum is taken off sale.
 * Only the lifecycle changes Published (BR-CAT-005), so the host does it here and the search of
 * PRD-SRC-019 asks for it rather than writing the product itself (AC-SRC-019-01-06).
 */
export async function lowStockUnpublishAsync({
  productId, actor = 'system (low stock)', storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const manages = Number(product.manageInventoryMethod ?? 0) === 1
    || product.manageInventoryMethod === 'ManageStock';
  if (!manages || product.lowStockActivity !== 'Unpublish') {
    return {
      ok: false,
      applied: false,
      lowStockActivity: product.lowStockActivity ?? 'Nothing',
      message: 'this product does not unpublish itself on low stock',
    };
  }
  if (Number(product.stockQuantity ?? 0) > Number(product.minStockQuantity ?? 0)) {
    return { ok: false, applied: false, aboveMinimum: true };
  }
  const paused = await pauseListingAsync({
    productId,
    // the pause reasons of SM-CAT-01 are Manual, Stale, CertificateExpired, NotEligible and
    // VendorPause (AC-CAT-022-04-03); a listing the native low-stock rule takes off sale is not
    // eligible to be on sale, so that is the reason it carries
    reason: LISTING_PAUSE_REASON.NotEligible,
    actor,
    storeId,
    system: true,
  });
  return {
    ok: paused.ok === true,
    applied: paused.ok === true,
    state: paused.state ?? null,
    published: false,
    path: 'ProductService.ApplyLowStockActivityAsync',
    pauseReason: LISTING_PAUSE_REASON.NotEligible,
  };
}

/**
 * AC-CAT-022-01-07: the native low-stock re-publish asks the host to set Published true again. The
 * guard runs; on a failure the listing is paused with reason NotEligible and the owner is told.
 */
export async function lowStockRepublishAsync({
  productId, actor = 'system (low stock)', storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const published = await setPublishedAsync({
    productId, published: true, actor, storeId, path: 'ProductService.ApplyLowStockActivityAsync',
  });
  if (published.ok === true) {
    await setStateAsync({
      productId, to: LISTING_STATE.Published, actor, storeId, pauseReasons: [],
    });
    return {
      ok: true, published: true, state: LISTING_STATE.Published, path: published.path,
    };
  }
  await setStateAsync({
    productId,
    to: LISTING_STATE.Paused,
    reason: LISTING_PAUSE_REASON.NotEligible,
    actor,
    storeId,
    pauseReasons: [LISTING_PAUSE_REASON.NotEligible],
  });
  const told = await notifyDecisionAsync({
    product,
    decision: 'paused because it is not eligible to be on sale',
    reason: published.message ?? published.pauseReasons?.join(', ') ?? null,
    by: actor,
    storeId,
  });
  return {
    ok: true,
    published: false,
    state: LISTING_STATE.Paused,
    pauseReasons: [LISTING_PAUSE_REASON.NotEligible],
    refusedBy: published.refusedBy ?? null,
    notified: told,
    path: 'ProductService.ApplyLowStockActivityAsync',
    rule: 'BR-CAT-005',
  };
}

/**
 * BR-CAT-005 and AC-CAT-022-01-03/01-04: the publish gate of the lifecycle, registered with the
 * CAT-002 host (IC-CAT-04). Product.Published is true only while the listing state is Published,
 * whatever path saved the product - form, bulk edit, copy, import, API or the native low-stock
 * re-publish. Where the pack switches PRD-CAT-022 off for a store (IC-PLT-02 IsEnabled,
 * BR-CAT-027), the gate decides nothing and the host keeps the value the caller set, which is the
 * state AC-CAT-002-05-05 describes.
 */
export async function lifecycleEnabledAsync(storeId = 1) {
  const value = await getSettingAsync('productfeature.prd-cat-022', storeId);
  return {
    enabled: value === undefined || value === null ? true : Boolean(value),
    contract: 'IC-PLT-02 IsEnabled',
    feature: 'PRD-CAT-022',
    rule: 'BR-CAT-027',
  };
}

export function registerPublishGate() {
  return registerProvider('IC-CAT-04', {
    area: 'CAT',
    feature: 'PRD-CAT-022',
    name: 'publish gate: Published is true only in state Published',
    kind: 'publish-gate',
    fn: async ({ product, requestedPublished, path, storeId = 1 }) => {
      const on = await lifecycleEnabledAsync(storeId);
      if (on.enabled !== true) {
        return { decided: false, note: 'PRD-CAT-022 is switched off for this store (IC-PLT-02)' };
      }
      const state = await listingStateAsync(product?.id);
      const inPublished = (state?.state ?? LISTING_STATE.Draft) === LISTING_STATE.Published;
      if (requestedPublished === true && inPublished !== true) {
        return {
          published: false,
          decided: true,
          messageKey: 'Cat.PublishNotAllowed',
          message: resource('Cat.PublishNotAllowed'),
          state: state?.state ?? LISTING_STATE.Draft,
          path,
          rule: 'BR-CAT-005',
        };
      }
      // a listing in state Published whose vendor is paused never goes back on sale by a save
      if (requestedPublished === true && product?.vendorId) {
        const reasons = await pauseReasonsAsync(product.vendorId);
        if (reasons.length > 0) {
          return {
            published: false,
            decided: true,
            messageKey: 'Cat.SellerListingsPaused',
            message: resource('Cat.SellerListingsPaused'),
            pauseReasons: reasons,
            path,
            rule: 'BR-CAT-030',
          };
        }
      }
      return { published: requestedPublished === true, decided: true, state: state?.state ?? null };
    },
  });
}

/** IC-CAT-03, so other modules and the ADM callbacks have one entry for a state change. */
export function registerLifecycleService() {
  return registerProvider('IC-CAT-03-lifecycle', {
    area: 'CAT',
    feature: 'PRD-CAT-022',
    name: 'listing lifecycle: Submit, Decide, Publish, Pause, Resume, Withdraw, Archive',
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'Submit': return submitListingAsync(args);
        case 'Decide': return decideStepAsync(args);
        case 'Publish': return publishListingAsync(args);
        case 'Pause': return pauseListingAsync(args);
        case 'Resume': return resumeListingAsync(args);
        case 'Archive': return archiveListingAsync(args);
        default: return { ok: false, message: `IC-CAT-03 has no operation ${operation}` };
      }
    },
  });
}
