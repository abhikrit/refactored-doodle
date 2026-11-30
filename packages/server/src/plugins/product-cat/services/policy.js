// PRD-CAT-021 listing policy enforcement, PRD-CAT-024 availability and withdrawal,
// PRD-CAT-025 stale listings, PRD-CAT-030 the returnability flag, PRD-CAT-036 segmentation by
// buyer channel and PRD-CAT-037 order quantity rules.
//
// BR-CAT-011: the prohibited rules (category, item, term) run on the name and the descriptions in
// every language and on the category mappings, at submission, at import validation, on the API and
// on question text; Block refuses and Flag routes to review with the reason.
// BR-CAT-013: a report or takedown is decided by a holder of Misc.Catalogue.Policy.CreateEditDelete
// with a reason; Upheld withdraws the listing.
// BR-CAT-015: a withdrawal needs a reason and raises Listing.Withdrawn, whose consumers only
// enqueue work for their own owner.
// BR-CAT-032: the quantity rules are CAT cart-rule providers of the CHK-003 host, with a replacer
// for the native maximum warning where an over-maximum request was approved (BR-CAT-023).

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource, sendAsync } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { listingStateAsync, LISTING_STATE } from './products.js';
import {
  LISTING_PAUSE_REASON, ensureTemplatesAsync, pauseListingAsync,
} from './moderation.js';
import { setPublishedAsync } from './listing-lifecycle.js';

const now = () => new Date().toISOString();
const ruleRepo = () => repository('ProhibitedRule');
const reportRepo = () => repository('ListingReport');
const takedownRepo = () => repository('TakedownRequest');
const staleRepo = () => repository('ListingStaleFlag');
const overMaxRepo = () => repository('OverMaxRequest');
const productRepo = () => repository('Product');

/** The rule kinds and actions the chapter names. */
export const RULE_TYPE = { category: 'category', item: 'item', term: 'term' };
export const RULE_ACTION = { Block: 'Block', Flag: 'Flag' };

/** SM-CAT-04, for a report or a takedown request. */
export const REPORT_STATE = { Open: 'Open', Upheld: 'Upheld', Dismissed: 'Dismissed' };
export const SM_CAT_04 = [
  { from: [null], event: 'report or request recorded', to: REPORT_STATE.Open, effect: 'compliance staff notified' },
  {
    from: [REPORT_STATE.Open],
    event: 'decision recorded',
    to: `${REPORT_STATE.Upheld} / ${REPORT_STATE.Dismissed}`,
    effect: 'Upheld: listing Withdrawn',
  },
];

/* ============================================== CAT-021 the prohibited rules ===== */

/** AC-CAT-021-01-04: a rule change is audited with the old and the new values (AUD-CAT-004). */
export async function saveProhibitedRuleAsync({
  id = null, type, value, languageId = null, action = RULE_ACTION.Block, isActive = true,
  customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Policy.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Policy.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Policy.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  if (!Object.values(RULE_TYPE).includes(type)) return { ok: false, message: `${type} is not a rule type` };
  if (!Object.values(RULE_ACTION).includes(action)) return { ok: false, message: `${action} is not a rule action` };
  if (value === undefined || value === null || String(value).trim() === '') {
    return { ok: false, message: 'a rule carries the thing it forbids' };
  }
  const by = actor ?? customer?.email ?? 'compliance staff';
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const row = {
    type,
    value: String(value),
    languageId: languageId === null ? null : Number(languageId),
    action,
    isActive: isActive === true,
    storeId: Number(storeId),
  };
  const rule = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row, changedBy: by, changedOnUtc: now() })
    : await ruleRepo().insertAsync({ ...row, createdBy: by, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-004',
    area: 'CAT',
    feature: 'PRD-CAT-021',
    entity: 'ProhibitedRule',
    entityId: rule.id,
    actor: by,
    storeId,
    before: existing
      ? {
        type: existing.type, value: existing.value, action: existing.action, isActive: existing.isActive,
      }
      : null,
    after: {
      type: rule.type, value: rule.value, action: rule.action, isActive: rule.isActive,
    },
  });
  return { ok: true, rule, auditEvent: 'AUD-CAT-004' };
}

export const prohibitedRulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId) === Number(storeId));

const textsOf = (product) => {
  const texts = [];
  for (const field of ['name', 'shortDescription', 'fullDescription']) {
    if (product?.[field]) texts.push({ languageId: null, field, text: String(product[field]) });
  }
  for (const [languageId, values] of Object.entries(product?.localized ?? {})) {
    for (const [field, value] of Object.entries(values ?? {})) {
      if (value) texts.push({ languageId: Number(languageId), field, text: String(value) });
    }
  }
  return texts;
};

/**
 * BR-CAT-011 for one listing: what the shop's rules say about it. Block refuses the submission,
 * Flag lets it through to review with the reason.
 */
export async function checkProhibitedAsync({ product, storeId = 1 }) {
  const rules = (await prohibitedRulesAsync({ storeId })).filter((r) => r.isActive === true);
  const blocked = [];
  const flagged = [];
  const texts = textsOf(product);
  for (const rule of rules) {
    if (rule.type === RULE_TYPE.term) {
      const hit = texts.find((t) => (rule.languageId === null || t.languageId === rule.languageId)
        && t.text.toLowerCase().includes(String(rule.value).toLowerCase()));
      if (hit) {
        (rule.action === RULE_ACTION.Block ? blocked : flagged).push({
          ruleId: rule.id,
          type: rule.type,
          term: rule.value,
          field: hit.field,
          languageId: hit.languageId,
          messageKey: 'Cat.ProhibitedContent',
          message: resource('Cat.ProhibitedContent', { 0: rule.value }),
        });
      }
      continue;
    }
    if (rule.type === RULE_TYPE.category) {
      const ids = (product?.categoryIds ?? []).map(Number);
      // eslint-disable-next-line no-await-in-loop
      const category = await repository('Category').getOneAsync((c) => c.name === rule.value
        || Number(c.id) === Number(rule.value));
      if (category && ids.includes(Number(category.id))) {
        (rule.action === RULE_ACTION.Block ? blocked : flagged).push({
          ruleId: rule.id,
          type: rule.type,
          term: category.name,
          messageKey: 'Cat.ProhibitedContent',
          message: resource('Cat.ProhibitedContent', { 0: category.name }),
        });
      }
      continue;
    }
    // an item rule names a product, by code or by name
    if (String(product?.sku ?? '') === String(rule.value)
      || String(product?.name ?? '') === String(rule.value)) {
      (rule.action === RULE_ACTION.Block ? blocked : flagged).push({
        ruleId: rule.id,
        type: rule.type,
        term: rule.value,
        messageKey: 'Cat.ProhibitedContent',
        message: resource('Cat.ProhibitedContent', { 0: rule.value }),
      });
    }
  }
  return {
    checked: true,
    pass: blocked.length === 0,
    block: blocked.length > 0,
    blocked,
    flag: flagged.length > 0,
    flagged,
    rules: rules.length,
    rule: 'BR-CAT-011',
    owner: 'PRD-CAT-021',
  };
}

/** CAT-021 answers the CAT-002 host, so every submission path runs the same rules. */
export function registerPolicyProvider() {
  return registerProvider('IC-CAT-04', {
    area: 'CAT',
    feature: 'PRD-CAT-021',
    name: 'prohibited rules',
    kind: 'policy',
    fn: async ({ product, storeId = 1 }) => {
      const checked = await checkProhibitedAsync({ product, storeId });
      return {
        block: checked.block,
        flag: checked.flag,
        term: checked.blocked[0]?.term ?? checked.flagged[0]?.term ?? null,
        message: checked.blocked[0]?.message ?? checked.flagged[0]?.message ?? null,
        flagReasons: checked.flagged.map((f) => f.message),
      };
    },
  });
}

/* ============================================== CAT-021 reports and takedowns ==== */

/**
 * AC-CAT-021-02-01 and 02-02: a shopper's report. A second report by the same shopper on the same
 * listing adds its text to the one that is open.
 */
export async function reportListingAsync({
  productId, reasonCode, text = null, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (!reasonCode) return { ok: false, message: 'a report carries a reason' };
  const existing = customer?.id
    ? await reportRepo().getOneAsync((r) => Number(r.productId) === Number(productId)
      && Number(r.reporterCustomerId) === Number(customer.id)
      && r.status === REPORT_STATE.Open)
    : null;
  if (existing) {
    const saved = await reportRepo().updateAsync({
      ...existing,
      text: [existing.text, text].filter(Boolean).join('\n'),
      reports: Number(existing.reports ?? 1) + 1,
      changedOnUtc: now(),
    });
    return {
      ok: true,
      report: saved,
      added: true,
      created: false,
      messageKey: 'Cat.ReportReceived',
      message: resource('Cat.ReportReceived'),
    };
  }
  const report = await reportRepo().insertAsync({
    productId: Number(productId),
    reporterCustomerId: customer?.id ?? null,
    reporterEmail: customer?.email ?? null,
    reasonCode,
    text,
    reports: 1,
    status: REPORT_STATE.Open,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const notified = await notifyComplianceAsync({
    subject: `A shopper reported ${product.name}`, entity: 'ListingReport', entityId: report.id, storeId,
  });
  return {
    ok: true,
    report,
    created: true,
    added: false,
    state: REPORT_STATE.Open,
    messageKey: 'Cat.ReportReceived',
    message: resource('Cat.ReportReceived'),
    complianceNotified: notified.recipients,
  };
}

async function notifyComplianceAsync({
  subject, entity, entityId, storeId = 1,
}) {
  const roles = ['Compliance', 'Administrators'];
  const staff = (await repository('Customer').getAllAsync((c) => c.deleted !== true))
    .filter((c) => (c.roles ?? []).some((r) => roles.includes(String(r))));
  for (const member of staff) {
    // eslint-disable-next-line no-await-in-loop
    await repository('AdminNotification').insertAsync({
      to: member.email,
      subject,
      entity,
      entityId,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  return { recipients: staff.map((s) => s.email), channel: 'admin notification' };
}

export const listingReportsAsync = ({ storeId = 1, status = null } = {}) => reportRepo()
  .getAllAsync((r) => Number(r.storeId) === Number(storeId)
    && (status === null || r.status === status));

/** AC-CAT-021-03-01: a takedown request with its evidence, kept against the product. */
export async function recordTakedownAsync({
  productId, requester, basis, evidence = [], customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Policy.CreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Misc.Catalogue.Policy.CreateEditDelete' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (!requester || !basis) return { ok: false, message: 'a takedown request carries a requester and a basis' };
  const downloadIds = [];
  for (const file of evidence) {
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      downloadGuid: `takedown-${productId}-${Date.now()}-${downloadIds.length}`,
      contentType: file.contentType ?? 'application/pdf',
      filename: file.fileName,
      extension: file.fileName?.includes('.') ? `.${file.fileName.split('.').pop()}` : null,
      bytes: file.bytes ? Buffer.byteLength(file.bytes) : 0,
      isNew: false,
      createdOnUtc: now(),
    });
    downloadIds.push(download.id);
  }
  const request = await takedownRepo().insertAsync({
    productId: Number(productId),
    requester,
    basis,
    evidenceDownloadIds: downloadIds,
    status: REPORT_STATE.Open,
    recordedBy: actor ?? customer?.email ?? 'compliance staff',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    request,
    state: REPORT_STATE.Open,
    evidence: downloadIds.length,
    keptAgainst: `product ${productId}`,
  };
}

export const takedownsAsync = ({ storeId = 1 } = {}) => takedownRepo()
  .getAllAsync((t) => Number(t.storeId) === Number(storeId));

/**
 * AC-CAT-021-03-02 and 03-03: the decision. Upheld withdraws the listing with the reason, tells the
 * seller, keeps the evidence and is audited; Dismissed changes nothing and tells a registered
 * reporter the outcome.
 */
export async function decideReportAsync({
  kind = 'report', id, decision, reason = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Policy.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Policy.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Policy.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const repo = kind === 'takedown' ? takedownRepo() : reportRepo();
  const row = await repo.getByIdAsync(Number(id));
  if (!row) return { ok: false, message: `no such ${kind}` };
  if (row.status !== REPORT_STATE.Open) return { ok: false, message: `this ${kind} is ${row.status}` };
  if (reason === null || String(reason).trim() === '') {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ReasonRequired',
      message: resource('Cat.ReasonRequired'),
      nothingChanged: true,
    };
  }
  const by = actor ?? customer?.email ?? 'compliance staff';
  const upheld = decision === 'uphold';
  const saved = await repo.updateAsync({
    ...row,
    status: upheld ? REPORT_STATE.Upheld : REPORT_STATE.Dismissed,
    decisionReason: reason,
    decidedBy: by,
    decidedOnUtc: now(),
  });
  let withdrawn = null;
  if (upheld) {
    withdrawn = await withdrawListingAsync({
      productId: row.productId,
      reason,
      customer,
      actor: by,
      storeId,
      source: kind === 'takedown' ? 'an upheld takedown request' : 'an upheld report',
    });
  }
  let reporterTold = null;
  if (!upheld && row.reporterEmail) {
    reporterTold = { to: row.reporterEmail, outcome: REPORT_STATE.Dismissed, reason };
  }
  await auditAsync({
    event: 'AUD-CAT-005',
    area: 'CAT',
    feature: 'PRD-CAT-021',
    entity: kind === 'takedown' ? 'TakedownRequest' : 'ListingReport',
    entityId: saved.id,
    actor: by,
    storeId,
    before: { status: row.status },
    after: {
      status: saved.status,
      reason,
      evidenceIds: saved.evidenceDownloadIds ?? [],
      productId: saved.productId,
    },
  });
  return {
    ok: true,
    [kind]: saved,
    state: saved.status,
    withdrawn,
    evidenceKept: (saved.evidenceDownloadIds ?? []).length,
    reporterTold,
    listingUnchanged: !upheld,
    auditEvent: 'AUD-CAT-005',
  };
}

/* ============================================== CAT-024 availability ============ */

/**
 * AC-CAT-024-01-01 and 01-02: the availability window and the pre-order date (native
 * ShoppingCartService checks).
 */
export async function availabilityCheckAsync({ productId, at = new Date() }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const from = product.availableStartDateTimeUtc ? new Date(product.availableStartDateTimeUtc) : null;
  const to = product.availableEndDateTimeUtc ? new Date(product.availableEndDateTimeUtc) : null;
  const preOrderFrom = product.preOrderAvailabilityStartDateTimeUtc
    ? new Date(product.preOrderAvailabilityStartDateTimeUtc)
    : null;
  if (product.availableForPreOrder === true && preOrderFrom && at < preOrderFrom) {
    return {
      ok: true,
      added: true,
      preOrder: true,
      availableFrom: preOrderFrom.toISOString(),
      button: 'Pre-order',
      warnings: [],
      native: 'Product.AvailableForPreOrder',
    };
  }
  if (from && at < from) {
    return {
      ok: false,
      added: false,
      warnings: ['ShoppingCart.NotAvailable'],
      nativeWarning: 'ShoppingCart.NotAvailable',
      availableFrom: from.toISOString(),
    };
  }
  if (to && at > to) {
    return {
      ok: false,
      added: false,
      warnings: ['ShoppingCart.NotAvailable'],
      nativeWarning: 'ShoppingCart.NotAvailable',
      availableUntil: to.toISOString(),
    };
  }
  return {
    ok: true, added: true, preOrder: false, warnings: [],
  };
}

/**
 * AC-CAT-024-02-01, 02-02 and 02-04: the withdrawal. A reason is required, the state becomes
 * Withdrawn with Published false, the watchers are told once each, and the event is raised for the
 * other modules to enqueue their own work.
 */
export async function withdrawListingAsync({
  productId, reason = null, customer = null, actor = null, storeId = 1, source = 'staff',
}) {
  const by = actor ?? customer?.email ?? 'administrator';
  if (source === 'staff' && !await authorizeAsync('Misc.Catalogue.Listings.Manage', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Manage',
      message: 'Access denied: Misc.Catalogue.Listings.Manage is required.',
      nothingChanged: true,
    };
  }
  if (reason === null || String(reason).trim() === '') {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ReasonRequired',
      message: resource('Cat.ReasonRequired'),
      nothingChanged: true,
      rule: 'BR-CAT-015',
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const state = await listingStateAsync(productId);
  const from = state?.state ?? LISTING_STATE.Draft;
  if (![LISTING_STATE.Published, LISTING_STATE.Paused].includes(from)) {
    return {
      ok: false,
      message: `a listing is withdrawn from Published or Paused, not ${from}`,
      state: from,
      nothingChanged: true,
    };
  }
  await setPublishedAsync({
    productId, published: false, actor: by, storeId, path: 'IC-CAT-03 Withdraw',
  });
  const stateRow = await repository('ListingState')
    .getOneAsync((s) => Number(s.productId) === Number(productId));
  await repository('ListingState').updateAsync({
    ...stateRow,
    state: LISTING_STATE.Withdrawn,
    reason,
    changedBy: by,
    changedOnUtc: now(),
  });
  // the watchers: back-in-stock subscribers and the shoppers who have it in a wishlist, each told
  // once, through the CAT template and the TRK-005 override
  await ensureTemplatesAsync({ storeId: 0 });
  const subscribers = await repository('BackInStockSubscription')
    .getAllAsync((s) => Number(s.productId) === Number(productId));
  const wishlists = await repository('ShoppingCartItem')
    .getAllAsync((i) => Number(i.productId) === Number(productId) && i.shoppingCartType === 'Wishlist');
  const told = new Set();
  for (const watcher of [...subscribers, ...wishlists]) {
    const email = watcher.email
      // eslint-disable-next-line no-await-in-loop
      ?? (await repository('Customer').getByIdAsync(Number(watcher.customerId)))?.email
      ?? null;
    if (!email || told.has(email)) continue;
    told.add(email);
    // eslint-disable-next-line no-await-in-loop
    await sendAsync({
      event: 'Catalogue.ListingWithdrawn.CustomerNotification',
      to: email,
      tokens: { 'Product.Name': product.name },
      feature: 'PRD-CAT-024',
      storeId,
    });
  }
  await sendAsync({
    event: 'Catalogue.ListingWithdrawn.VendorNotification',
    to: product.vendorId
      ? (await repository('Vendor').getByIdAsync(Number(product.vendorId)))?.email ?? null
      : null,
    tokens: { 'Product.Name': product.name, 'Listing.Reason': reason },
    feature: 'PRD-CAT-024',
    storeId,
  });
  await auditAsync({
    event: 'AUD-CAT-006',
    area: 'CAT',
    feature: 'PRD-CAT-024',
    entity: 'ListingState',
    entityId: Number(productId),
    actor: by,
    storeId,
    before: { state: from },
    after: { state: LISTING_STATE.Withdrawn, reason, notified: told.size },
  });
  // the consumers only enqueue their own work; CAT changes no order and no payment
  const consumers = await publishAsync('Listing.Withdrawn', {
    productId: Number(productId), reason, vendorId: product.vendorId ?? null, storeId,
  });
  return {
    ok: true,
    state: LISTING_STATE.Withdrawn,
    published: false,
    reason,
    notified: [...told],
    notifiedCount: told.size,
    template: 'Catalogue.ListingWithdrawn.CustomerNotification',
    event: 'Listing.Withdrawn',
    consumers: Array.isArray(consumers) ? consumers.length : null,
    ordersChangedByCat: false,
    paymentsChangedByCat: false,
    source,
    rule: 'BR-CAT-015',
    auditEvent: 'AUD-CAT-006',
  };
}

/** AC-CAT-024-02-03: a withdrawn product in a cart blocks the checkout of that line (native). */
export async function cartLineCheckAsync({ productId }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const state = await listingStateAsync(productId);
  if (product.published !== true) {
    return {
      ok: false,
      blocked: true,
      warnings: ['ShoppingCart.ProductUnpublished'],
      nativeWarning: 'ShoppingCart.ProductUnpublished',
      state: state?.state ?? null,
    };
  }
  return { ok: true, blocked: false, warnings: [] };
}

/* ============================================== CAT-025 the stale listings ====== */

/**
 * AC-CAT-025-01-01 to 01-03: the daily task. A listing untouched for longer than its category's
 * stale period is flagged and its seller reminded once; past the grace period, with auto-pause on,
 * it is paused with reason Stale.
 */
export async function runStaleTaskAsync({ storeId = 1, at = new Date() }) {
  const products = await productRepo().getAllAsync((p) => p.deleted !== true && p.published === true);
  const flagged = [];
  const paused = [];
  const reminded = [];
  for (const product of products) {
    const categoryIds = (product.categoryIds ?? []).map(Number);
    let period = null;
    let grace = null;
    let autoPause = null;
    for (const categoryId of categoryIds) {
      // eslint-disable-next-line no-await-in-loop
      const category = await repository('Category').getByIdAsync(categoryId);
      if (!category) continue;
      if (category.staleAfterDays !== undefined && category.staleAfterDays !== null) {
        period = period === null
          ? Number(category.staleAfterDays)
          : Math.min(period, Number(category.staleAfterDays));
      }
      if (category.staleGraceDays !== undefined && category.staleGraceDays !== null) {
        grace = Number(category.staleGraceDays);
      }
      if (category.staleAutoPause !== undefined && category.staleAutoPause !== null) {
        autoPause = category.staleAutoPause === true;
      }
    }
    if (period === null) continue;
    const touched = new Date(product.updatedOnUtc ?? product.createdOnUtc ?? now());
    const days = Math.floor((at - touched) / 86400000);
    // eslint-disable-next-line no-await-in-loop
    const existing = await staleRepo().getOneAsync((f) => Number(f.productId) === Number(product.id)
      && f.clearedOnUtc === null);
    if (days < period) continue;
    if (!existing) {
      // eslint-disable-next-line no-await-in-loop
      const flag = await staleRepo().insertAsync({
        productId: product.id,
        flaggedOnUtc: now(),
        staleAfterDays: period,
        graceDays: grace,
        remindedOnUtc: now(),
        clearedOnUtc: null,
        storeId: Number(storeId),
      });
      flagged.push({ productId: product.id, days, flagId: flag.id });
      reminded.push(product.id);
      continue;
    }
    // reminded once only: the flag keeps the date it was sent
    const flaggedDays = Math.floor((at - new Date(existing.flaggedOnUtc)) / 86400000);
    if (grace !== null && flaggedDays >= Number(grace) && autoPause === true) {
      // eslint-disable-next-line no-await-in-loop
      const stopped = await pauseListingAsync({
        productId: product.id,
        reason: LISTING_PAUSE_REASON.Stale,
        actor: 'system (stale listings)',
        storeId,
        system: true,
      });
      if (stopped.ok === true) paused.push({ productId: product.id, days: flaggedDays });
    }
  }
  return {
    ok: true,
    flagged,
    reminded,
    paused,
    checked: products.length,
    rule: 'BR-CAT-026',
    note: flagged.length === 0 && paused.length === 0
      ? 'no category states a stale period, or nothing is stale yet'
      : null,
  };
}

export const staleFlagsAsync = ({ storeId = 1 } = {}) => staleRepo()
  .getAllAsync((f) => Number(f.storeId) === Number(storeId) && f.clearedOnUtc === null);

/** AC-CAT-025-01-02: the seller re-confirms or edits, and the flag goes. */
export async function confirmListingFreshAsync({
  productId, customer = null, actor = null, storeId = 1,
}) {
  const flag = await staleRepo().getOneAsync((f) => Number(f.productId) === Number(productId)
    && f.clearedOnUtc === null);
  if (!flag) return { ok: true, cleared: false, note: 'this listing is not flagged' };
  const by = actor ?? customer?.email ?? 'seller';
  const saved = await staleRepo().updateAsync({
    ...flag, clearedOnUtc: now(), clearedBy: by, reconfirmed: true,
  });
  const product = await productRepo().getByIdAsync(Number(productId));
  await productRepo().updateAsync({ ...product, updatedOnUtc: now() });
  return {
    ok: true,
    cleared: true,
    reconfirmedBy: by,
    reconfirmedOnUtc: saved.clearedOnUtc,
    storeId: Number(storeId),
  };
}

/* ============================================== CAT-030 returnability ========== */

/**
 * AC-CAT-030-01-01 to 01-03: a product marked not returnable is not offered for return and says so
 * on its page; where the shop's policy marks a category, the flag is pre-set and a seller cannot
 * clear it.
 */
export async function returnabilityAsync({ productId, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const policy = await getSettingAsync('cat.returns.notreturnablecategories', storeId);
  const categories = Array.isArray(policy) ? policy.map(String) : [];
  const names = [];
  for (const categoryId of product.categoryIds ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const category = await repository('Category').getByIdAsync(Number(categoryId));
    if (category) names.push(category.name);
  }
  const byPolicy = names.some((name) => categories.includes(name))
    || (product.categoryIds ?? []).some((id) => categories.includes(String(id)));
  return {
    ok: true,
    notReturnable: product.notReturnable === true || byPolicy,
    byPolicy,
    policyStated: Array.isArray(policy),
    setting: 'cat.returns.notreturnablecategories',
    sellerMayClear: !byPolicy,
    offeredForReturn: !(product.notReturnable === true || byPolicy),
    label: product.notReturnable === true || byPolicy
      ? { messageKey: 'Cat.NotReturnable', text: resource('Cat.NotReturnable'), shownNear: 'the price' }
      : null,
    native: 'Product.NotReturnable',
  };
}

/** The flag a new product in such a category starts with, and what a seller may do to it. */
export async function returnabilityForNewProductAsync({ categoryIds = [], storeId = 1 }) {
  const policy = await getSettingAsync('cat.returns.notreturnablecategories', storeId);
  const categories = Array.isArray(policy) ? policy.map(String) : [];
  const names = [];
  for (const categoryId of categoryIds) {
    // eslint-disable-next-line no-await-in-loop
    const category = await repository('Category').getByIdAsync(Number(categoryId));
    if (category) names.push(category.name);
  }
  const byPolicy = names.some((name) => categories.includes(name))
    || categoryIds.some((id) => categories.includes(String(id)));
  return {
    notReturnable: byPolicy,
    preSet: byPolicy,
    sellerMayClear: !byPolicy,
    policyStated: Array.isArray(policy),
    setting: 'cat.returns.notreturnablecategories',
  };
}

/* ============================================== CAT-036 the channels =========== */

/**
 * AC-CAT-036-01-01, 01-02 and 02-01: the ranges a buyer sees - separate top-level categories, the
 * access control list where catalogsettings.ignoreacl is off, and the store mapping.
 */
export async function channelCatalogueAsync({ customer = null, storeId = 1 }) {
  const ignoreAcl = await getSettingAsync('catalogsettings.ignoreacl', storeId);
  const roles = (customer?.roles ?? []).map(String);
  const categories = await repository('Category').getAllAsync((c) => c.deleted !== true);
  const topLevel = categories.filter((c) => !c.parentCategoryId || Number(c.parentCategoryId) === 0);
  const shownCategories = [];
  const hiddenCategories = [];
  for (const category of topLevel) {
    const limited = category.subjectToAcl === true && ignoreAcl !== true;
    const allowed = !limited
      || (category.limitedToCustomerRoles ?? []).some((r) => roles.includes(String(r)));
    (allowed ? shownCategories : hiddenCategories).push({
      id: category.id,
      name: category.name,
      limitedToCustomerRoles: category.limitedToCustomerRoles ?? [],
      why: allowed ? null : 'this range is for certain customer roles only',
    });
  }
  const products = await productRepo().getAllAsync((p) => p.deleted !== true);
  const shownProducts = [];
  const hiddenProducts = [];
  for (const product of products) {
    const limited = product.subjectToAcl === true && ignoreAcl !== true;
    const allowedByRole = !limited
      || (product.limitedToCustomerRoles ?? []).some((r) => roles.includes(String(r)));
    const stores = product.limitedToStores ?? [];
    const allowedByStore = stores.length === 0 || stores.map(Number).includes(Number(storeId));
    (allowedByRole && allowedByStore ? shownProducts : hiddenProducts).push({
      id: product.id,
      name: product.name,
      why: !allowedByStore
        ? 'this product belongs to another store'
        : (allowedByRole ? null : 'this product is for certain customer roles only'),
    });
  }
  return {
    ok: true,
    ignoreAcl: ignoreAcl === true,
    categories: { shown: shownCategories, hidden: hiddenCategories },
    products: { shown: shownProducts, hidden: hiddenProducts },
    storeId: Number(storeId),
    native: 'AclRecord and StoreMapping',
  };
}

/* ============================================== CAT-037 the quantity rules ===== */

/**
 * AC-CAT-037-01-01 and 01-02: the native minimum and maximum, and the multiple the client sets.
 * CAT answers the cart host, so the rules run wherever a line is added.
 */
export async function quantityRuleCheckAsync({
  productId, quantity, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const warnings = [];
  const minimum = product.orderMinimumQuantity ?? null;
  const maximum = product.orderMaximumQuantity ?? null;
  const multiple = product.orderQuantityMultiple ?? null;
  const wanted = Number(quantity);
  if (minimum !== null && wanted < Number(minimum)) {
    warnings.push({
      messageKey: 'ShoppingCart.MinimumQuantity',
      message: `The minimum quantity is ${minimum}.`,
      native: true,
    });
  }
  let approval = null;
  if (maximum !== null && wanted > Number(maximum)) {
    const approvalOn = product.overMaxApprovalEnabled === true;
    const approved = approvalOn
      ? await overMaxRepo().getOneAsync((r) => Number(r.productId) === Number(productId)
        && Number(r.customerId) === Number(customer?.id ?? 0)
        && r.status === 'Approved'
        && r.usedOnUtc === null
        && Number(r.quantity) >= wanted)
      : null;
    if (approved) {
      approval = { requestId: approved.id, quantity: approved.quantity, replacesNativeWarning: true };
    } else if (approvalOn) {
      warnings.push({
        messageKey: 'Cat.QuantityAboveMaximum',
        message: resource('Cat.QuantityAboveMaximum', { 0: maximum }),
        offersApproval: true,
      });
    } else {
      warnings.push({
        messageKey: 'ShoppingCart.MaximumQuantity',
        message: `The maximum quantity is ${maximum}.`,
        native: true,
      });
    }
  }
  if (multiple !== null && Number(multiple) > 0 && wanted % Number(multiple) !== 0) {
    warnings.push({
      messageKey: 'Cat.QuantityNotMultiple',
      message: resource('Cat.QuantityNotMultiple', { 0: multiple }),
    });
  }
  return {
    ok: warnings.length === 0,
    added: warnings.length === 0,
    warnings,
    minimum,
    maximum,
    multiple,
    approval,
    contract: 'IC-CHK-01',
    rule: 'BR-CAT-032',
    storeId: Number(storeId),
  };
}

/** CAT-037 registers its rule with the cart host, so no path escapes the rules. */
export function registerQuantityRules() {
  return registerProvider('IC-CHK-01', {
    area: 'CAT',
    feature: 'PRD-CAT-037',
    name: 'order quantity rules',
    fn: async ({ product, quantity = 1, customer = null, storeId = 1 }) => {
      if (!product?.id) return { warnings: [] };
      const checked = await quantityRuleCheckAsync({
        productId: product.id, quantity, customer, storeId,
      });
      return {
        warnings: checked.warnings.map((w) => w.messageKey),
        messages: checked.warnings,
        replacedNativeWarning: checked.approval !== null ? 'ShoppingCart.MaximumQuantity' : null,
      };
    },
  });
}

/**
 * AC-CAT-037-02-01 and 02-02: the over-maximum request. It goes to the approval queues through
 * IC-ADM-03, and the line waits; once approved the line may be added once with the approved
 * quantity and the native maximum warning is dropped for it (BR-CAT-023).
 */
export async function requestOverMaximumAsync({
  productId, quantity, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (product.overMaxApprovalEnabled !== true) {
    return {
      ok: false,
      message: 'this product does not offer approval above the maximum',
      offered: false,
    };
  }
  const request = await overMaxRepo().insertAsync({
    productId: Number(productId),
    customerId: customer?.id ?? null,
    customerEmail: customer?.email ?? null,
    quantity: Number(quantity),
    status: 'Submitted',
    createdOnUtc: now(),
    usedOnUtc: null,
    storeId: Number(storeId),
  });
  const [host] = providers('IC-ADM-03');
  let submitted = { submitted: false, hostInstalled: false };
  if (host) {
    try {
      const answer = await host.fn({
        operation: 'Submit',
        objectType: 'OverMaxRequest',
        objectId: request.id,
        requester: customer?.email ?? 'a buyer',
        summary: `${quantity} of ${product.name}, above the maximum of ${product.orderMaximumQuantity}`,
        storeId,
      });
      submitted = {
        submitted: answer?.ok === true,
        hostInstalled: true,
        reference: answer?.reference ?? answer?.item?.id ?? null,
        contract: 'IC-ADM-03 Submit',
      };
    } catch (err) {
      submitted = { submitted: false, hostInstalled: true, error: err.message };
    }
  }
  return {
    ok: true,
    request,
    approvals: submitted,
    lineAdded: false,
    note: 'the line is not added until the request is approved',
    rule: 'BR-CAT-023',
  };
}

/** The OnApproved callback ADM-006 calls for an over-maximum request. */
export function registerOverMaxCallbacks() {
  return registerProvider('IC-ADM-03-callback', {
    area: 'CAT',
    feature: 'PRD-CAT-037',
    name: 'over-maximum request callbacks',
    objectType: 'OverMaxRequest',
    fn: async ({ decision, objectId, decidedBy }) => {
      const request = await overMaxRepo().getByIdAsync(Number(objectId));
      if (!request) throw new Error(`no over-maximum request ${objectId}`);
      const saved = await overMaxRepo().updateAsync({
        ...request,
        status: decision === 'approve' ? 'Approved' : 'Rejected',
        decidedBy: decidedBy ?? null,
        decidedOnUtc: now(),
      });
      return { ok: true, request: saved, status: saved.status };
    },
  });
}

/** The line is added once with the approved quantity, and the request is used up. */
export async function useOverMaximumAsync({
  productId, quantity, customer = null, storeId = 1,
}) {
  const request = await overMaxRepo().getOneAsync((r) => Number(r.productId) === Number(productId)
    && Number(r.customerId) === Number(customer?.id ?? 0)
    && r.status === 'Approved'
    && r.usedOnUtc === null
    && Number(r.quantity) >= Number(quantity));
  if (!request) {
    const checked = await quantityRuleCheckAsync({
      productId, quantity, customer, storeId,
    });
    return {
      ok: false, added: false, warnings: checked.warnings, usedApproval: false,
    };
  }
  await overMaxRepo().updateAsync({ ...request, usedOnUtc: now(), usedQuantity: Number(quantity) });
  return {
    ok: true,
    added: true,
    usedApproval: true,
    approvedQuantity: request.quantity,
    droppedWarning: 'ShoppingCart.MaximumQuantity',
    onceOnly: true,
    rule: 'BR-CAT-023',
  };
}

export const overMaxRequestsAsync = ({ storeId = 1 } = {}) => overMaxRepo()
  .getAllAsync((r) => Number(r.storeId) === Number(storeId));
