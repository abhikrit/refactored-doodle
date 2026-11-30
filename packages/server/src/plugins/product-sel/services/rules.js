// PRD-SEL-007 marketplace rules and listing eligibility.
//
// BR-SEL-009: rules are versioned; each publish creates a new version, which the rule summary
// page shows; eligibility is checked against the current version at publish. A product passes
// only if every active rule passes, and the native checks apply as well
// (Category.RestrictFromVendors, VendorSettings.MaximumProductNumber - both in CAT).
//
// One owner per rule type (AC-SEL-007-01-01): the prohibited list belongs to PRD-CAT-021 and the
// mandatory fields to PRD-CAT-002, so this module asks them and shows their answers; it keeps
// neither list of its own. SEL never sets Product.Published (BR-SEL-005): the check is registered
// as a publish-guard provider of the CAT-002 host (IC-CAT-04).

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { mandatoryProductFieldsAsync } from '../../product-cat/services/catalogue.js';
import { applicationForVendorAsync } from './applications.js';

const now = () => new Date().toISOString();
const ruleRepo = () => repository('MarketplaceRule');
const versionRepo = () => repository('MarketplaceRuleVersion');

/** The rule types the source names (AC-SEL-007-01-01). */
export const RULE_TYPE = {
  SellerTypeAllowedPerCategory: 'SellerTypeAllowedPerCategory',
  MinimumPictures: 'MinimumPictures',
  TierListingLimit: 'TierListingLimit',
};

export const rulesAsync = ({ storeId = 1, activeOnly = false } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId) === Number(storeId)
    && (activeOnly !== true || r.isActive === true));

/** AC-SEL-007-01-01: an administrator writes a rule; it takes effect when the rules are published. */
export async function saveRuleAsync({
  id = null, type, parameters = {}, scope = {}, isActive = true,
  actor = 'administrator', storeId = 1,
}) {
  if (!Object.values(RULE_TYPE).includes(type)) {
    return { ok: false, message: `${type} is not a marketplace rule type`, types: Object.values(RULE_TYPE) };
  }
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const row = {
    ...(existing ?? {}),
    type,
    parameters,
    scope: {
      categoryIds: (scope.categoryIds ?? []).map(Number),
      sellerTypeIds: (scope.sellerTypeIds ?? []).map(Number),
    },
    isActive: isActive === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...row, id: existing.id })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-007',
    entity: 'MarketplaceRule',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { type: existing.type, parameters: existing.parameters, isActive: existing.isActive } : null,
    after: { type: saved.type, parameters: saved.parameters, isActive: saved.isActive },
  });
  return {
    ok: true,
    rule: saved,
    published: false,
    note: 'the rule applies once the rules are published, which creates a version (BR-SEL-009)',
  };
}

export const publishedVersionAsync = async ({ storeId = 1 } = {}) => {
  const rows = await versionRepo().getAllAsync((v) => Number(v.storeId) === Number(storeId));
  return rows.sort((a, b) => Number(b.version) - Number(a.version))[0] ?? null;
};

/**
 * AC-SEL-007-01-01: publishing the rules creates a version; AC-SEL-007-02-05: products that now
 * violate a rule are listed for compliance staff and are *not* unpublished (Proposed).
 */
export async function publishRulesAsync({
  actor = 'administrator', summaryTopicId = null, storeId = 1,
}) {
  const active = await rulesAsync({ storeId, activeOnly: true });
  const previous = await publishedVersionAsync({ storeId });
  const version = await versionRepo().insertAsync({
    version: Number(previous?.version ?? 0) + 1,
    rules: active.map((r) => ({
      id: r.id, type: r.type, parameters: r.parameters, scope: r.scope,
    })),
    publishedOnUtc: now(),
    publishedBy: actor,
    summaryTopicId: summaryTopicId ?? previous?.summaryTopicId ?? null,
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-007',
    entity: 'MarketplaceRuleVersion',
    entityId: version.id,
    actor,
    storeId,
    before: previous ? { version: previous.version, rules: previous.rules.length } : null,
    after: { version: version.version, rules: version.rules.length, effectiveFrom: version.publishedOnUtc },
  });
  const violations = await violationsReportAsync({ storeId });
  return {
    ok: true,
    version,
    rule: 'BR-SEL-009',
    violations: violations.violations,
    productsUnpublished: 0,
    note: 'products that now break a rule are listed for compliance staff; none is unpublished by this publish',
  };
}

/* ============================================== the summary page ===================== */

/** What CAT-021 would answer; it owns the prohibited list and is not built in this wave. */
async function prohibitedContentAsync({ storeId = 1 }) {
  const asked = providers('CAT-021:prohibited-content');
  if (asked.length === 0) {
    return {
      hostInstalled: false,
      items: [],
      owner: 'PRD-CAT-021',
      note: 'PRD-CAT-021 owns the prohibited categories, items and terms (BR-CAT-011) and is not built in this wave',
    };
  }
  const answers = [];
  for (const provider of asked) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({ storeId });
      answers.push(...(answer?.items ?? []));
    } catch { /* the owner answers or it does not; the page says which */ }
  }
  return { hostInstalled: true, items: answers, owner: 'PRD-CAT-021' };
}

/** What ORD-011 would answer: the delivery service levels sellers must meet (AC-SEL-007-01-02). */
async function serviceLevelsAsync({ storeId = 1 }) {
  const asked = providers('ORD-011:service-levels');
  if (asked.length === 0) {
    return {
      hostInstalled: false,
      levels: [],
      owner: 'PRD-ORD-011',
      note: 'PRD-ORD-011 defines the delivery service levels and is not built in this wave; their measurement is PRD-SEL-011',
    };
  }
  const levels = [];
  for (const provider of asked) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({ storeId });
      levels.push(...(answer?.levels ?? []));
    } catch { /* as above */ }
  }
  return { hostInstalled: true, levels, owner: 'PRD-ORD-011', measuredBy: 'PRD-SEL-011' };
}

/**
 * AC-SEL-007-01-01 and 01-02: the page sellers read - the published SEL version with its rules,
 * the current CAT-021 prohibited list, the CAT-002 mandatory fields and the ORD-011 service
 * levels. The topic is visible to the Vendors role.
 */
export async function ruleSummaryAsync({ storeId = 1 } = {}) {
  const version = await publishedVersionAsync({ storeId });
  const unpublishedChanges = (await rulesAsync({ storeId, activeOnly: true }))
    .filter((r) => !(version?.rules ?? []).some((v) => Number(v.id) === Number(r.id)
      && JSON.stringify(v.parameters) === JSON.stringify(r.parameters)));
  return {
    ok: true,
    publishedVersion: version ? version.version : null,
    publishedOnUtc: version?.publishedOnUtc ?? null,
    rules: (version?.rules ?? []).map((r) => ({ ...r, text: ruleTextOf(r) })),
    unpublishedChanges: unpublishedChanges.length,
    prohibited: await prohibitedContentAsync({ storeId }),
    mandatoryFields: await mandatoryProductFieldsAsync(),
    serviceLevels: await serviceLevelsAsync({ storeId }),
    visibleTo: 'Vendors (topic)',
    rule: 'BR-SEL-009',
  };
}

const ruleTextOf = (rule) => {
  const p = rule.parameters ?? {};
  if (rule.type === RULE_TYPE.MinimumPictures) {
    return `a listing carries at least ${p.minimum} picture(s)`;
  }
  if (rule.type === RULE_TYPE.SellerTypeAllowedPerCategory) {
    return 'only the named seller types may list in the named categories';
  }
  if (rule.type === RULE_TYPE.TierListingLimit) {
    return `a seller of the named tier has at most ${p.maxActiveListings} active listing(s)`;
  }
  return rule.type;
};

/* ============================================== the check at publish ================== */

const inScope = (rule, { categoryIds, sellerTypeId }) => {
  const scope = rule.scope ?? {};
  const categories = scope.categoryIds ?? [];
  const types = scope.sellerTypeIds ?? [];
  if (categories.length > 0 && !categories.some((c) => categoryIds.includes(Number(c)))) return false;
  if (types.length > 0 && !types.includes(Number(sellerTypeId))) return false;
  return true;
};

/**
 * IC-SEL-01 CheckEligibility for the SEL-007 rules, checked against the published version
 * (BR-SEL-009). Each failed rule is named, and the message is Sel.ListingNotEligible.
 */
export async function checkRulesAsync({
  product = null, productId = null, vendorId = null, stage = 'Publish', storeId = 1,
}) {
  const subject = product ?? (productId ? await repository('Product').getByIdAsync(Number(productId)) : null);
  const vendor = vendorId ?? subject?.vendorId ?? null;
  if (!subject || vendor === null) return { ok: true, pass: true, note: 'no seller listing to check' };
  const version = await publishedVersionAsync({ storeId });
  if (!version) {
    return {
      ok: true,
      pass: true,
      checkedAgainstVersion: null,
      note: 'no marketplace rule version is published, so no SEL rule applies',
    };
  }
  const application = await applicationForVendorAsync(vendor);
  const categoryIds = (await repository('ProductCategory')
    .getAllAsync((pc) => Number(pc.productId) === Number(subject.id)))
    .map((pc) => Number(pc.categoryId));
  const pictures = (await repository('ProductPicture')
    .getAllAsync((pp) => Number(pp.productId) === Number(subject.id))).length;
  const failed = [];
  for (const rule of version.rules) {
    if (!inScope(rule, { categoryIds, sellerTypeId: application?.sellerTypeId ?? null })) continue;
    const p = rule.parameters ?? {};
    if (rule.type === RULE_TYPE.MinimumPictures && pictures < Number(p.minimum ?? 0)) {
      failed.push({
        ruleId: rule.id,
        type: rule.type,
        text: `this listing has ${pictures} picture(s) and the rules ask for ${p.minimum}`,
      });
    }
    if (rule.type === RULE_TYPE.SellerTypeAllowedPerCategory) {
      const allowed = (p.sellerTypeIds ?? rule.scope?.sellerTypeIds ?? []).map(Number);
      if (allowed.length > 0 && !allowed.includes(Number(application?.sellerTypeId))) {
        failed.push({
          ruleId: rule.id,
          type: rule.type,
          text: 'this seller type may not list in this category',
        });
      }
    }
    if (rule.type === RULE_TYPE.TierListingLimit
      && Number(p.tierId ?? application?.tierId) === Number(application?.tierId)) {
      // eslint-disable-next-line no-await-in-loop
      const active = (await repository('Product').getAllAsync(
        (x) => Number(x.vendorId) === Number(vendor) && x.published === true && x.deleted !== true,
      )).length;
      if (active >= Number(p.maxActiveListings ?? Infinity)) {
        failed.push({
          ruleId: rule.id,
          type: rule.type,
          text: `the rules allow ${p.maxActiveListings} active listing(s) for this tier and this seller has ${active}`,
        });
      }
    }
  }
  return {
    ok: true,
    pass: failed.length === 0,
    stage,
    checkedAgainstVersion: version.version,
    failed,
    failedRules: failed.map((f) => f.ruleId),
    messageKey: failed.length ? 'Sel.ListingNotEligible' : null,
    message: failed.length
      ? resource('Sel.ListingNotEligible', { 0: failed.map((f) => f.text).join('; ') })
      : null,
    contract: 'IC-SEL-01 CheckEligibility (registered as the IC-CAT-04 publish guard provider)',
    rule: 'BR-SEL-009',
  };
}

/** SEL-007 plugs into the CAT-002 publish host; it registers no override (OVR-REG). */
export function registerRulesProvider() {
  return registerProvider('IC-CAT-04', {
    area: 'SEL',
    feature: 'PRD-SEL-007',
    name: 'marketplace rules',
    fn: checkRulesAsync,
  });
}

/**
 * AC-SEL-007-02-05: after a rule change, the products that now break a rule, for compliance
 * staff. Nothing is unpublished by this report.
 */
export async function violationsReportAsync({ storeId = 1 } = {}) {
  const products = await repository('Product').getAllAsync(
    (p) => p.deleted !== true && p.vendorId !== null && p.vendorId !== undefined,
  );
  const violations = [];
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    const checked = await checkRulesAsync({ product, stage: 'Report', storeId });
    if (checked.pass === false) {
      violations.push({
        productId: product.id,
        name: product.name,
        vendorId: product.vendorId,
        published: product.published === true,
        failed: checked.failed,
      });
    }
  }
  return {
    ok: true,
    violations,
    productsUnpublished: 0,
    note: 'they are listed, not unpublished; a listing leaves the shop only through CAT-022',
  };
}
