// PRD-SRC-014 the relevance engine's own governance (synonyms, boosting rules and their history),
// PRD-SRC-016 taxonomy governance and PRD-SRC-017 seller badges and featured sellers.
//
// BR-SRC-040 and SM-SRC-01: a boosting rule or a synonym group carries a version; every create,
// change, enable or disable is a new version and is audited (AUD-SRC-001). Boosting changes the
// order only, never which products are eligible.
// BR-SRC-060 and SM-SRC-02: with SRC-016 active the category tree changes only through an
// approved proposal; the native category actions are refused by an SRC action filter, and the
// approver is never the proposer. SRC-016 is held by WF-ENG: the register names the queue-based
// option, which is what is built here, labelled.
// BR-SRC-070 and SM-SRC-03: a badge assignment and a featured seller are shown only inside their
// window, and never for a seller that is not active.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource } from '../../../core/messages.js';
import { registerProvider } from '../../../core/providers.js';
import { inWindow } from './merchandising.js';

const now = () => new Date().toISOString();
const synonymRepo = () => repository('SynonymGroup');
const boostRepo = () => repository('BoostingRule');
const versionRepo = () => repository('RelevanceVersion');
const proposalRepo = () => repository('TaxonomyProposal');
const badgeTypeRepo = () => repository('SellerBadgeType');
const badgeRepo = () => repository('SellerBadge');
const featuredRepo = () => repository('FeaturedSeller');

export const SRC_016_LABEL = 'Prototype default - decision WF-ENG pending';
export const PROPOSAL_STATE = {
  Submitted: 'Submitted',
  Approved: 'Approved',
  Rejected: 'Rejected',
  Withdrawn: 'Withdrawn',
};
export const PROPOSAL_KIND = { Create: 'create', Change: 'change', Retire: 'retire' };
export const BOOST_DIMENSIONS = ['category', 'featured', 'location'];

const lower = (value) => String(value ?? '').trim().toLowerCase();

/* ============================================== SRC-014 the governance ======== */

async function writeVersionAsync({
  entity, entityId, before, after, action, actor, storeId = 1,
}) {
  const held = await versionRepo().getAllAsync((v) => v.entity === entity
    && Number(v.entityId) === Number(entityId));
  const version = held.length + 1;
  const row = await versionRepo().insertAsync({
    entity,
    entityId: Number(entityId),
    version,
    action,
    before,
    after,
    actor,
    atUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SRC-001',
    area: 'SRC',
    feature: 'PRD-SRC-014',
    entity,
    entityId: Number(entityId),
    actor,
    storeId,
    before,
    after: { ...after, version },
  });
  return row;
}

/** AC-SRC-014-03-02: a synonym group, saved as a new version and audited. */
export async function saveSynonymGroupAsync({
  id = null, terms = [], languageId = null, isActive = true, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Relevance.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Relevance.CreateEditDelete',
      message: 'Access denied: Search.Core.Relevance.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const clean = terms.map((t) => String(t).trim()).filter(Boolean);
  if (clean.length < 2) return { ok: false, message: 'a synonym group carries two terms or more' };
  const existing = id ? await synonymRepo().getByIdAsync(Number(id)) : null;
  const by = actor ?? customer?.email ?? 'catalogue staff';
  const row = {
    terms: clean,
    languageId: languageId === null ? null : Number(languageId),
    isActive: isActive !== false,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await synonymRepo().updateAsync({ ...existing, ...row })
    : await synonymRepo().insertAsync({ ...row, createdOnUtc: now() });
  const version = await writeVersionAsync({
    entity: 'SynonymGroup',
    entityId: saved.id,
    before: existing ? { terms: existing.terms, isActive: existing.isActive } : null,
    after: { terms: saved.terms, isActive: saved.isActive },
    action: existing ? 'changed' : 'created',
    actor: by,
    storeId,
  });
  return {
    ok: true, group: saved, version: version.version, state: saved.isActive ? 'Active' : 'Inactive',
  };
}

/** AC-SRC-014-03-01 and 03-02: a boosting rule, with its dimension and weight. */
export async function saveBoostingRuleAsync({
  id = null, dimension, weight, categoryId = null, district = null, isActive = true,
  customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Relevance.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Relevance.CreateEditDelete',
      message: 'Access denied: Search.Core.Relevance.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  if (!BOOST_DIMENSIONS.includes(dimension)) {
    return {
      ok: false, message: `${dimension} is not a boosting dimension`, dimensions: BOOST_DIMENSIONS,
    };
  }
  const existing = id ? await boostRepo().getByIdAsync(Number(id)) : null;
  const by = actor ?? customer?.email ?? 'catalogue staff';
  const row = {
    dimension,
    weight: Number(weight ?? 0),
    categoryId: categoryId === null ? null : Number(categoryId),
    district,
    isActive: isActive !== false,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await boostRepo().updateAsync({ ...existing, ...row })
    : await boostRepo().insertAsync({ ...row, createdOnUtc: now() });
  const version = await writeVersionAsync({
    entity: 'BoostingRule',
    entityId: saved.id,
    before: existing
      ? { dimension: existing.dimension, weight: existing.weight, isActive: existing.isActive }
      : null,
    after: { dimension: saved.dimension, weight: saved.weight, isActive: saved.isActive },
    action: existing ? 'changed' : 'created',
    actor: by,
    storeId,
  });
  return {
    ok: true, rule: saved, version: version.version, state: saved.isActive ? 'Active' : 'Inactive',
  };
}

/** SM-SRC-01: switching a rule or a group off, and on again, is a new version each time. */
export async function setRelevanceActiveAsync({
  entity, id, isActive, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Relevance.CreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: 'Search.Core.Relevance.CreateEditDelete', nothingChanged: true,
    };
  }
  const repo = entity === 'SynonymGroup' ? synonymRepo() : boostRepo();
  const row = await repo.getByIdAsync(Number(id));
  if (!row) return { ok: false, message: `no such ${entity}` };
  const by = actor ?? customer?.email ?? 'catalogue staff';
  const saved = await repo.updateAsync({ ...row, isActive: isActive === true });
  const version = await writeVersionAsync({
    entity,
    entityId: saved.id,
    before: { isActive: row.isActive },
    after: { isActive: saved.isActive },
    action: isActive === true ? 'enabled' : 'disabled',
    actor: by,
    storeId,
  });
  return {
    ok: true,
    entity,
    id: saved.id,
    state: saved.isActive ? 'Active' : 'Inactive',
    version: version.version,
  };
}

/** AC-SRC-014-03-02: the history, for the people allowed to read it. */
export async function relevanceHistoryAsync({
  entity = null, entityId = null, customer = null,
}) {
  if (!await authorizeAsync('Search.Core.Relevance.View', customer)
    && !await authorizeAsync('Search.Core.Relevance.CreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: 'Search.Core.Relevance.View', versions: [],
    };
  }
  const rows = await versionRepo().getAllAsync((v) => (entity === null || v.entity === entity)
    && (entityId === null || Number(v.entityId) === Number(entityId)));
  return {
    ok: true,
    versions: rows.sort((a, b) => String(a.atUtc).localeCompare(String(b.atUtc))),
    auditEvent: 'AUD-SRC-001',
  };
}

export const synonymGroupsAsync = ({ languageId = null } = {}) => synonymRepo()
  .getAllAsync((g) => languageId === null || g.languageId === null
    || Number(g.languageId) === Number(languageId));
export const boostingRulesAsync = ({ storeId = 1 } = {}) => boostRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/* ============================================== SRC-016 the taxonomy ========= */

/** AC-SRC-016-01-01: a proposal. Nothing in the tree changes until it is approved. */
export async function proposeCategoryAsync({
  kind = PROPOSAL_KIND.Create, name = null, parentCategoryId = null, categoryId = null,
  reason, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Taxonomy.Propose', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Taxonomy.Propose',
      message: 'Access denied: Search.Core.Taxonomy.Propose is required.',
      nothingChanged: true,
    };
  }
  if (!Object.values(PROPOSAL_KIND).includes(kind)) {
    return { ok: false, message: `${kind} is not a kind of proposal` };
  }
  if (!reason || String(reason).trim() === '') {
    return { ok: false, message: 'a proposal carries its reason', nothingCreated: true };
  }
  if (kind === PROPOSAL_KIND.Create && (!name || String(name).trim() === '')) {
    return { ok: false, message: 'a new category carries a name', nothingCreated: true };
  }
  if (kind !== PROPOSAL_KIND.Create && categoryId === null) {
    return { ok: false, message: 'a change or a retirement names the category', nothingCreated: true };
  }
  const by = actor ?? customer?.email ?? 'catalogue staff';
  const saved = await proposalRepo().insertAsync({
    kind,
    name,
    parentCategoryId: parentCategoryId === null ? null : Number(parentCategoryId),
    categoryId: categoryId === null ? null : Number(categoryId),
    reason,
    status: PROPOSAL_STATE.Submitted,
    proposedBy: by,
    proposedOnUtc: now(),
    decidedBy: null,
    decidedOnUtc: null,
    decisionReason: null,
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SRC-002',
    area: 'SRC',
    feature: 'PRD-SRC-016',
    entity: 'TaxonomyProposal',
    entityId: saved.id,
    actor: by,
    storeId,
    after: { status: PROPOSAL_STATE.Submitted, kind, name, categoryId },
  });
  return {
    ok: true,
    proposal: saved,
    state: PROPOSAL_STATE.Submitted,
    visibleInStorefront: false,
    label: SRC_016_LABEL,
  };
}

/**
 * AC-SRC-016-02-01, 02-02 and 01-02: the decision. The approver is never the proposer, and only
 * this service changes the tree.
 */
export async function decideProposalAsync({
  proposalId, decision, reason = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Taxonomy.Approve', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Taxonomy.Approve',
      message: 'Access denied: Search.Core.Taxonomy.Approve is required.',
      nothingChanged: true,
    };
  }
  const proposal = await proposalRepo().getByIdAsync(Number(proposalId));
  if (!proposal) return { ok: false, message: 'no such proposal' };
  if (proposal.status !== PROPOSAL_STATE.Submitted) {
    return { ok: false, message: `this proposal is ${proposal.status}`, nothingChanged: true };
  }
  const by = actor ?? customer?.email ?? 'catalogue staff';
  if (lower(by) === lower(proposal.proposedBy)) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Src.CannotApproveOwn',
      message: resource('Src.CannotApproveOwn'),
      nothingChanged: true,
    };
  }
  if (decision !== 'approve') {
    if (!reason || String(reason).trim() === '') {
      return { ok: false, message: 'a rejection carries its reason', nothingChanged: true };
    }
    const rejected = await proposalRepo().updateAsync({
      ...proposal,
      status: PROPOSAL_STATE.Rejected,
      decidedBy: by,
      decidedOnUtc: now(),
      decisionReason: reason,
    });
    await auditAsync({
      event: 'AUD-SRC-002',
      area: 'SRC',
      feature: 'PRD-SRC-016',
      entity: 'TaxonomyProposal',
      entityId: rejected.id,
      actor: by,
      storeId,
      before: { status: PROPOSAL_STATE.Submitted },
      after: { status: PROPOSAL_STATE.Rejected, reason },
    });
    return {
      ok: true,
      proposal: rejected,
      state: PROPOSAL_STATE.Rejected,
      treeChanged: false,
      label: SRC_016_LABEL,
    };
  }

  // the tree change itself, through the category service the catalogue owns
  let category = null;
  let needsAnotherCategory = [];
  if (proposal.kind === PROPOSAL_KIND.Create) {
    const { saveCategoryAsync } = await import('../../product-cat/services/categories.js');
    const created = await saveCategoryAsync({
      name: proposal.name,
      parentCategoryId: proposal.parentCategoryId ?? 0,
      published: true,
      customer,
      actor: by,
      storeId,
    });
    if (created.ok !== true) {
      return {
        ok: false,
        message: created.message ?? 'the category service refused the change',
        denied: created.denied === true,
        nothingChanged: true,
      };
    }
    category = created.category ?? created;
  } else if (proposal.kind === PROPOSAL_KIND.Change) {
    const { saveCategoryAsync } = await import('../../product-cat/services/categories.js');
    const held = await repository('Category').getByIdAsync(Number(proposal.categoryId));
    const changed = await saveCategoryAsync({
      id: proposal.categoryId,
      name: proposal.name ?? held?.name,
      parentCategoryId: proposal.parentCategoryId ?? held?.parentCategoryId ?? 0,
      customer,
      actor: by,
      storeId,
    });
    if (changed.ok !== true) {
      return {
        ok: false,
        message: changed.message ?? 'the category service refused the change',
        denied: changed.denied === true,
        nothingChanged: true,
      };
    }
    category = changed.category ?? changed;
  } else {
    const row = await repository('Category').getByIdAsync(Number(proposal.categoryId));
    if (row) {
      category = await repository('Category').updateAsync({
        ...row, published: false, retired: true, retiredOnUtc: now(),
      });
      const products = await repository('Product')
        .getAllAsync((p) => (p.categoryIds ?? []).map(Number).includes(Number(proposal.categoryId))
          && p.deleted !== true);
      needsAnotherCategory = products.map((p) => ({ id: p.id, name: p.name }));
    }
  }
  const approved = await proposalRepo().updateAsync({
    ...proposal,
    status: PROPOSAL_STATE.Approved,
    decidedBy: by,
    decidedOnUtc: now(),
    decisionReason: reason,
    categoryId: category?.id ?? proposal.categoryId,
  });
  await auditAsync({
    event: 'AUD-SRC-002',
    area: 'SRC',
    feature: 'PRD-SRC-016',
    entity: 'TaxonomyProposal',
    entityId: approved.id,
    actor: by,
    storeId,
    before: { status: PROPOSAL_STATE.Submitted },
    after: { status: PROPOSAL_STATE.Approved, categoryId: category?.id ?? null },
  });
  return {
    ok: true,
    proposal: approved,
    state: PROPOSAL_STATE.Approved,
    category: category ? { id: category.id, name: category.name, published: category.published } : null,
    treeChanged: true,
    through: 'ICategoryService',
    needsAnotherCategory,
    label: SRC_016_LABEL,
  };
}

/** SM-SRC-02: the proposer may withdraw their own proposal. */
export async function withdrawProposalAsync({
  proposalId, customer = null, actor = null, storeId = 1,
}) {
  const proposal = await proposalRepo().getByIdAsync(Number(proposalId));
  if (!proposal) return { ok: false, message: 'no such proposal' };
  const by = actor ?? customer?.email ?? 'catalogue staff';
  if (lower(by) !== lower(proposal.proposedBy)) {
    return { ok: false, denied: true, message: 'only the person who proposed it may withdraw it' };
  }
  if (proposal.status !== PROPOSAL_STATE.Submitted) {
    return { ok: false, message: `this proposal is ${proposal.status}` };
  }
  const saved = await proposalRepo().updateAsync({
    ...proposal, status: PROPOSAL_STATE.Withdrawn, decidedBy: by, decidedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SRC-002',
    area: 'SRC',
    feature: 'PRD-SRC-016',
    entity: 'TaxonomyProposal',
    entityId: saved.id,
    actor: by,
    storeId,
    before: { status: PROPOSAL_STATE.Submitted },
    after: { status: PROPOSAL_STATE.Withdrawn },
  });
  return { ok: true, proposal: saved, state: PROPOSAL_STATE.Withdrawn };
}

export const proposalsAsync = ({ status = null, storeId = 1 } = {}) => proposalRepo()
  .getAllAsync((p) => (status === null || p.status === status)
    && Number(p.storeId ?? storeId) === Number(storeId));

/**
 * AC-SRC-016-01-03 and BR-SRC-060: the action filter. With the feature active, a direct post to a
 * native category action is refused, and only the governance service changes the tree.
 */
export function registerTaxonomyFilter() {
  return registerProvider('IC-SRC-02', {
    area: 'SRC',
    feature: 'PRD-SRC-016',
    name: 'the native category actions are refused while the taxonomy workflow is active',
    kind: 'action-filter',
    actions: ['Create', 'Edit', 'Delete', 'DeleteSelected', 'ImportFromXlsx'],
    fn: async ({ action, viaGovernance = false, storeId = 1 }) => {
      const { getSettingAsync } = await import('../../../core/settings.js');
      const active = await getSettingAsync('srcsettings.taxonomyworkflowactive', storeId);
      if (active !== true || viaGovernance === true) return { allowed: true };
      return {
        allowed: false,
        refused: true,
        action,
        messageKey: 'Src.UseTaxonomyWorkflow',
        message: resource('Src.UseTaxonomyWorkflow'),
        rule: 'BR-SRC-060',
        nothingChanged: true,
      };
    },
  });
}

/* ============================================== SRC-017 the badges =========== */

/** A badge type: a name and an icon, kept by the people who look after them. */
export async function saveBadgeTypeAsync({
  id = null, name, icon = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Badges.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Badges.CreateEditDelete',
      message: 'Access denied: Search.Core.Badges.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  if (!name) return { ok: false, message: 'a badge carries a name' };
  const existing = id ? await badgeTypeRepo().getByIdAsync(Number(id)) : null;
  const row = { name, icon, storeId: Number(storeId) };
  const saved = existing
    ? await badgeTypeRepo().updateAsync({ ...existing, ...row })
    : await badgeTypeRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, badgeType: saved };
}

/** AC-SRC-017-01-01 and 01-02: a badge on a seller, with an end date where there is one. */
export async function assignBadgeAsync({
  badgeTypeId, vendorId, startUtc = null, endUtc = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Badges.CreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: 'Search.Core.Badges.CreateEditDelete', nothingChanged: true,
    };
  }
  const type = await badgeTypeRepo().getByIdAsync(Number(badgeTypeId));
  if (!type) return { ok: false, message: 'no such badge' };
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  const saved = await badgeRepo().insertAsync({
    badgeTypeId: Number(badgeTypeId),
    vendorId: Number(vendorId),
    startUtc,
    endUtc,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    badge: saved,
    badgeType: { id: type.id, name: type.name, icon: type.icon ?? null },
    widgetZones: ['productbox_addinfo_before', 'productbox_addinfo_middle'],
  };
}

/**
 * AC-SRC-017-01-01 to 01-03: the badges showing for one seller now - inside their window, and
 * none at all for a seller that is not active.
 */
export async function badgesOfSellerAsync({
  vendorId, storeId = 1, at = new Date(),
}) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  if (vendor.active === false) {
    return {
      ok: true,
      shown: false,
      badges: [],
      reason: 'the seller is not active, so none of its badges or placements are shown',
      vendorId: Number(vendorId),
    };
  }
  const rows = await badgeRepo().getAllAsync((b) => Number(b.vendorId) === Number(vendorId)
    && Number(b.storeId ?? storeId) === Number(storeId));
  const badges = [];
  for (const row of rows) {
    if (!inWindow(row, at)) continue;
    // eslint-disable-next-line no-await-in-loop
    const type = await badgeTypeRepo().getByIdAsync(Number(row.badgeTypeId));
    if (type) {
      badges.push({
        id: row.id, name: type.name, icon: type.icon ?? null, endUtc: row.endUtc ?? null,
      });
    }
  }
  return {
    ok: true,
    shown: true,
    badges,
    vendorId: Number(vendorId),
    widgetZones: ['productbox_addinfo_before', 'productbox_addinfo_middle'],
    rule: 'BR-SRC-070',
  };
}

/** The badges of the seller of one product, for its card and its page. */
export async function badgesOfProductAsync({ productId, storeId = 1, at = new Date() }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (!product.vendorId) return { ok: true, badges: [], vendorId: null };
  return badgesOfSellerAsync({ vendorId: product.vendorId, storeId, at });
}

/** Every badge given out, for the admin grid (AC-SRC-017-01-01, 01-02, 01-03). */
export async function badgeAssignmentsAsync({ storeId = 1, at = new Date() } = {}) {
  const rows = await badgeRepo().getAllAsync((b) => Number(b.storeId ?? storeId) === Number(storeId));
  const out = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const type = await badgeTypeRepo().getByIdAsync(Number(row.badgeTypeId));
    // eslint-disable-next-line no-await-in-loop
    const vendor = await repository('Vendor').getByIdAsync(Number(row.vendorId));
    const active = vendor ? vendor.active !== false : false;
    out.push({
      id: row.id,
      badgeTypeId: row.badgeTypeId,
      badge: type?.name ?? null,
      icon: type?.icon ?? null,
      vendorId: row.vendorId,
      seller: vendor?.name ?? null,
      sellerActive: active,
      startUtc: row.startUtc ?? null,
      endUtc: row.endUtc ?? null,
      showing: active && inWindow(row, at),
    });
  }
  return out;
}

/**
 * The badges for a list of cards, one read per seller: the prototype's productbox_addinfo_before
 * widget zone (AC-SRC-017-01-01).
 */
export async function cardBadgesAsync({ productIds = [], storeId = 1, at = new Date() } = {}) {
  const cards = [];
  const bySeller = new Map();
  for (const id of productIds) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(id));
    if (!product) continue;
    if (!product.vendorId) { cards.push({ productId: Number(id), vendorId: null, badges: [] }); continue; }
    const key = String(product.vendorId);
    if (!bySeller.has(key)) {
      // eslint-disable-next-line no-await-in-loop
      bySeller.set(key, await badgesOfSellerAsync({ vendorId: product.vendorId, storeId, at }));
    }
    cards.push({
      productId: Number(id),
      vendorId: Number(product.vendorId),
      badges: bySeller.get(key)?.badges ?? [],
    });
  }
  return { ok: true, cards, widgetZone: 'productbox_addinfo_before' };
}

/** AC-SRC-017-02-01: a featured seller, shown only inside its window. */
export async function featureSellerAsync({
  vendorId, startUtc = null, endUtc = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Merchandising.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Merchandising.CreateEditDelete',
      nothingChanged: true,
    };
  }
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  const saved = await featuredRepo().insertAsync({
    vendorId: Number(vendorId), startUtc, endUtc, createdOnUtc: now(), storeId: Number(storeId),
  });
  return { ok: true, featured: saved };
}

export async function featuredSellersAsync({ storeId = 1, at = new Date() }) {
  const rows = await featuredRepo().getAllAsync((f) => Number(f.storeId ?? storeId) === Number(storeId));
  const showing = [];
  const waiting = [];
  const over = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const vendor = await repository('Vendor').getByIdAsync(Number(row.vendorId));
    if (!vendor) continue;
    const entry = {
      id: row.id,
      vendorId: vendor.id,
      name: vendor.name,
      active: vendor.active !== false,
      startUtc: row.startUtc ?? null,
      endUtc: row.endUtc ?? null,
    };
    if (vendor.active === false) { over.push({ ...entry, reason: 'the seller is not active' }); continue; }
    if (inWindow(row, at)) {
      // the block carries the seller's badges, so the storefront reads it once
      // eslint-disable-next-line no-await-in-loop
      const own = await badgesOfSellerAsync({ vendorId: vendor.id, storeId, at });
      showing.push({ ...entry, badges: own.badges ?? [] });
    }
    else if (row.startUtc && new Date(row.startUtc) > at) waiting.push(entry);
    else over.push(entry);
  }
  return {
    ok: true, showing, waiting, over, rule: 'BR-SRC-070',
  };
}
