// Batch G of PRD-CAT, what may be sold and to whom: PRD-CAT-021 listing policy enforcement
// (9 ACs), PRD-CAT-024 availability and withdrawal (6), PRD-CAT-025 stale listings (3),
// PRD-CAT-030 the returnability flag (3), PRD-CAT-036 segmentation by buyer channel (3) and
// PRD-CAT-037 order quantity rules (4). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { subscribe } from '../../packages/server/src/core/events.js';
import {
  insertProductAsync, updateProductAsync, LISTING_STATE, listingStateAsync,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import { saveCategoryAsync } from '../../packages/server/src/plugins/product-cat/services/categories.js';
import {
  saveQueueAsync, rulesAsync, submitListingAsync, decideStepAsync, publishListingAsync,
  queueWorklistAsync, pauseListingAsync,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import {
  saveProhibitedRuleAsync, prohibitedRulesAsync, checkProhibitedAsync, reportListingAsync,
  listingReportsAsync, recordTakedownAsync, decideReportAsync, availabilityCheckAsync,
  withdrawListingAsync, cartLineCheckAsync, runStaleTaskAsync, staleFlagsAsync,
  confirmListingFreshAsync, returnabilityAsync, returnabilityForNewProductAsync,
  channelCatalogueAsync, quantityRuleCheckAsync, requestOverMaximumAsync, useOverMaximumAsync,
  RULE_TYPE, RULE_ACTION, REPORT_STATE,
} from '../../packages/server/src/plugins/product-cat/services/policy.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const approverAsync = () => byEmail('config.approver@example.com');
const complianceAsync = () => byEmail('compliance@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const before_ = {};
  for (const [key, value] of Object.entries(values)) {
    before_[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before_)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

async function productAsync(label, extra = {}, customer = null) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`, fullDescription: 'Sold here.', price: 100, stockQuantity: 20, ...extra,
    },
    customer: customer ?? await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.product;
}

const jpeg = () => Buffer.concat([
  Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
  Buffer.from('a picture', 'utf8'),
]);

/** A listing with everything it needs, taken all the way to on sale. */
async function onSaleAsync(label, extra = {}) {
  for (const rule of await rulesAsync({})) {
    if (rule.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('AssignmentRule').updateAsync({ ...rule, isActive: false });
  }
  const existing = (await repository('ModerationQueue').getAllAsync((q) => q.isDefault === true))[0];
  if (!existing) {
    await saveQueueAsync({
      name: `Policy review ${n += 1}`,
      isDefault: true,
      steps: [{ order: 1, role: 'Administrators' }],
      customer: await adminAsync(),
    });
  }
  const product = await productAsync(label, extra);
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  await addPictureAsync({
    productId: product.id,
    fileName: `policy-${product.id}.jpg`,
    contentType: 'image/jpeg',
    bytes: jpeg(),
    customer: await catalogueAsync(),
  });
  const submitted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
  assert.equal(submitted.ok, true, submitted.message);
  const decided = await decideStepAsync({
    productId: product.id, decision: 'approve', customer: await adminAsync(),
  });
  assert.equal(decided.state, LISTING_STATE.Approved, decided.message);
  const published = await publishListingAsync({ productId: product.id, customer: await adminAsync() });
  assert.equal(published.ok, true, published.message);
  return repository('Product').getByIdAsync(Number(product.id));
}

/** Switch off every prohibited rule a previous test left behind. */
async function onlyRulesAsync() {
  for (const rule of await prohibitedRulesAsync({})) {
    if (rule.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('ProhibitedRule').updateAsync({ ...rule, isActive: false });
  }
}

/* ====================================================== PRD-CAT-021 ============== */

describe('PRD-CAT-021 what may not be listed', () => {
  test('AC-CAT-021-01-01', async () => {
    // "a prohibited-term rule with action Block exists, when a listing whose name or descriptions
    //  (any language) contain the term is submitted, imported or sent through the API, then the
    //  submission is refused with message Cat.ProhibitedContent naming the term"
    await onlyRulesAsync();
    const term = `forbidden${n += 1}`;
    const rule = await saveProhibitedRuleAsync({
      type: RULE_TYPE.term, value: term, action: RULE_ACTION.Block, customer: await adminAsync(),
    });
    assert.equal(rule.ok, true, rule.message);

    const product = await productAsync('Policy listing', { fullDescription: `This is ${term} tea.` });
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: product.id, fileName: 'policy.jpg', contentType: 'image/jpeg', bytes: jpeg(), customer: await catalogueAsync(),
    });
    const refused = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.ProhibitedContent');
    assert.match(refused.message, new RegExp(term), 'the term is named');
    assert.equal(refused.rule, 'BR-CAT-011');
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.Draft, 'the listing stays a draft');

    // the same rule applies to a localized description
    const localized = await productAsync('Localised policy listing');
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(localized.id)),
      localized: { 2: { fullDescription: `Hii ni ${term}.` } },
    });
    const checked = await checkProhibitedAsync({
      product: await repository('Product').getByIdAsync(Number(localized.id)),
    });
    assert.equal(checked.block, true, 'the rule reads every language');
    assert.equal(checked.blocked[0].languageId, 2);
  });

  test('AC-CAT-021-01-02', async () => {
    // "a rule with action Flag exists, when a matching listing is submitted, then it enters review
    //  with the flag reason shown to the approver"
    await onlyRulesAsync();
    const term = `watchword${n += 1}`;
    await saveProhibitedRuleAsync({
      type: RULE_TYPE.term, value: term, action: RULE_ACTION.Flag, customer: await adminAsync(),
    });
    const queue = (await repository('ModerationQueue').getAllAsync((q) => q.isDefault === true))[0]
      ?? (await saveQueueAsync({
        name: `Flag review ${n}`,
        isDefault: true,
        steps: [{ order: 1, role: 'Administrators' }],
        customer: await adminAsync(),
      })).queue;
    const product = await productAsync('Flagged listing', { fullDescription: `Contains ${term}.` });
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: product.id, fileName: 'flag.jpg', contentType: 'image/jpeg', bytes: jpeg(), customer: await catalogueAsync(),
    });
    const submitted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(submitted.ok, true, submitted.message);
    assert.equal(submitted.state, LISTING_STATE.InReview, 'a flag lets it into review');
    assert.equal(submitted.policy.flagged.length, 1);

    const worklist = await queueWorklistAsync({ queueId: queue.id, customer: await adminAsync() });
    const row = worklist.items.find((i) => Number(i.productId) === Number(product.id));
    assert.ok(row, 'the approver sees it');
    assert.ok(row.policy.flagged.length > 0, 'the approver sees that it was flagged');
    assert.match(row.policy.flagged[0].message, new RegExp(term), 'with the reason it was flagged');
  });

  test('AC-CAT-021-01-03', async () => {
    // "a category is marked prohibited, when anyone maps a product to it, then the listing cannot
    //  be submitted (message Cat.ProhibitedContent)"
    await onlyRulesAsync();
    const category = await saveCategoryAsync({ name: `Not allowed ${n += 1}`, customer: await adminAsync() });
    await saveProhibitedRuleAsync({
      type: RULE_TYPE.category,
      value: category.category.name,
      action: RULE_ACTION.Block,
      customer: await adminAsync(),
    });
    const product = await productAsync('In a prohibited category', {
      categoryIds: [category.category.id],
    });
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: product.id, fileName: 'cat.jpg', contentType: 'image/jpeg', bytes: jpeg(), customer: await catalogueAsync(),
    });
    const refused = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.ProhibitedContent');
    assert.match(refused.message, new RegExp(category.category.name));
  });

  test('AC-CAT-021-01-04', async () => {
    // "a rule is created, changed or disabled, when it is saved, then who, when, old and new values
    //  are audited (AUD-CAT-004)"
    const bySeller = await saveProhibitedRuleAsync({
      type: RULE_TYPE.term, value: 'nope', customer: await catalogueAsync(),
    });
    assert.equal(bySeller.denied, true, 'rules are kept by compliance');
    assert.equal(bySeller.permission, 'Misc.Catalogue.Policy.CreateEditDelete');

    const created = await saveProhibitedRuleAsync({
      type: RULE_TYPE.term,
      value: `audited${n += 1}`,
      action: RULE_ACTION.Block,
      customer: await adminAsync(),
    });
    assert.equal(created.auditEvent, 'AUD-CAT-004');
    const changed = await saveProhibitedRuleAsync({
      id: created.rule.id,
      type: RULE_TYPE.term,
      value: created.rule.value,
      action: RULE_ACTION.Flag,
      isActive: false,
      customer: await adminAsync(),
    });
    assert.equal(changed.ok, true, changed.message);
    const trail = await auditTrailAsync({ entity: 'ProhibitedRule', entityId: created.rule.id });
    const entry = trail.find((e) => e.event === 'AUD-CAT-004' && e.before?.action === RULE_ACTION.Block);
    assert.ok(entry, 'the change is audited with the old value');
    assert.equal(entry.after.action, RULE_ACTION.Flag, 'and the new one');
    assert.equal(entry.after.isActive, false);
    assert.equal(entry.actor, 'admin@example.com', 'and who made it');
    assert.ok(entry.at ?? entry.createdOnUtc, 'and when');
  });

  test('AC-CAT-021-02-01', async () => {
    // "a shopper is on a product page or a search result, when they choose "report this listing",
    //  pick a reason and add text, then a listing report is created as Open (SM-CAT-04), message
    //  Cat.ReportReceived is shown and compliance staff are notified"
    const product = await productAsync('Reported listing');
    const shopper = await byEmail('buyer@example.com');
    const reported = await reportListingAsync({
      productId: product.id,
      reasonCode: 'Counterfeit',
      text: 'The pictures are from another shop.',
      customer: shopper,
    });
    assert.equal(reported.ok, true, reported.message);
    assert.equal(reported.created, true);
    assert.equal(reported.state, REPORT_STATE.Open);
    assert.equal(reported.messageKey, 'Cat.ReportReceived');
    assert.equal(reported.message, 'Thank you. Your report has been received.');
    assert.ok(reported.complianceNotified.length > 0, 'compliance staff are told');
    const notifications = await repository('AdminNotification')
      .getAllAsync((x) => x.entity === 'ListingReport' && Number(x.entityId) === Number(reported.report.id));
    assert.ok(notifications.length > 0);
    const open = await listingReportsAsync({ status: REPORT_STATE.Open });
    assert.ok(open.some((r) => Number(r.id) === Number(reported.report.id)));
  });

  test('AC-CAT-021-02-02', async () => {
    // "the same reporter already has an Open report on the product, when they report again, then
    //  the new text is added to the existing report"
    const product = await productAsync('Reported twice');
    const shopper = await byEmail('buyer@example.com');
    const first = await reportListingAsync({
      productId: product.id, reasonCode: 'Counterfeit', text: 'First note.', customer: shopper,
    });
    const second = await reportListingAsync({
      productId: product.id, reasonCode: 'Counterfeit', text: 'Second note.', customer: shopper,
    });
    assert.equal(second.created, false, 'no second report is made');
    assert.equal(second.added, true);
    assert.equal(Number(second.report.id), Number(first.report.id));
    assert.match(second.report.text, /First note\./);
    assert.match(second.report.text, /Second note\./);
    assert.equal(second.report.reports, 2);
    const mine = await listingReportsAsync({});
    assert.equal(mine.filter((r) => Number(r.productId) === Number(product.id)).length, 1);
  });

  test('AC-CAT-021-03-01', async () => {
    // "a takedown request is received with evidence files, when compliance staff record it, then
    //  the request, requester, basis and evidence (Download records) are stored against the product"
    const product = await productAsync('Takedown listing');
    const bySeller = await recordTakedownAsync({
      productId: product.id, requester: 'A rights holder', basis: 'Trade mark', customer: await catalogueAsync(),
    });
    assert.equal(bySeller.denied, true, 'a takedown is recorded by compliance');

    const recorded = await recordTakedownAsync({
      productId: product.id,
      requester: 'Tea Brands Limited',
      basis: 'Trade mark infringement',
      evidence: [
        { fileName: 'registration.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 registration') },
        { fileName: 'letter.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 letter') },
      ],
      customer: await adminAsync(),
    });
    assert.equal(recorded.ok, true, recorded.message);
    assert.equal(recorded.state, REPORT_STATE.Open);
    assert.equal(recorded.evidence, 2, 'the evidence is kept as downloads');
    assert.equal(recorded.request.requester, 'Tea Brands Limited');
    assert.equal(recorded.request.basis, 'Trade mark infringement');
    assert.match(recorded.keptAgainst, new RegExp(`product ${product.id}`));
    for (const downloadId of recorded.request.evidenceDownloadIds) {
      // eslint-disable-next-line no-await-in-loop
      const download = await repository('Download').getByIdAsync(Number(downloadId));
      assert.ok(download, 'each file is a download record');
    }
  });

  test('AC-CAT-021-03-02', async () => {
    // "a report or takedown is Upheld, when the decision is recorded with a reason, then the
    //  listing moves to Withdrawn with that reason (SM-CAT-01), the seller is notified, the
    //  evidence is kept and the decision is audited (AUD-CAT-005)"
    const product = await onSaleAsync('Upheld takedown');
    const recorded = await recordTakedownAsync({
      productId: product.id,
      requester: 'Tea Brands Limited',
      basis: 'Trade mark infringement',
      evidence: [{ fileName: 'proof.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 proof') }],
      customer: await adminAsync(),
    });
    const noReason = await decideReportAsync({
      kind: 'takedown', id: recorded.request.id, decision: 'uphold', customer: await adminAsync(),
    });
    assert.equal(noReason.messageKey, 'Cat.ReasonRequired');

    const decided = await decideReportAsync({
      kind: 'takedown',
      id: recorded.request.id,
      decision: 'uphold',
      reason: 'The trade mark is registered and the listing copies it.',
      customer: await adminAsync(),
    });
    assert.equal(decided.ok, true, decided.message);
    assert.equal(decided.state, REPORT_STATE.Upheld);
    assert.equal(decided.withdrawn.state, LISTING_STATE.Withdrawn, 'the listing is withdrawn');
    assert.equal(decided.withdrawn.reason, 'The trade mark is registered and the listing copies it.');
    assert.equal(decided.evidenceKept, 1);
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.published, false);
    const trail = await auditTrailAsync({ entity: 'TakedownRequest', entityId: recorded.request.id });
    assert.ok(trail.some((e) => e.event === 'AUD-CAT-005' && e.after?.status === REPORT_STATE.Upheld));
  });

  test('AC-CAT-021-03-03', async () => {
    // "a report is Dismissed, when the decision is recorded with a reason, then the listing is
    //  unchanged and the reporter, if registered, is told the outcome"
    const product = await onSaleAsync('Dismissed report');
    const shopper = await byEmail('buyer@example.com');
    const reported = await reportListingAsync({
      productId: product.id, reasonCode: 'Misleading', text: 'I think the weight is wrong.', customer: shopper,
    });
    const decided = await decideReportAsync({
      kind: 'report',
      id: reported.report.id,
      decision: 'dismiss',
      reason: 'The weight on the packet matches the listing.',
      customer: await adminAsync(),
    });
    assert.equal(decided.state, REPORT_STATE.Dismissed);
    assert.equal(decided.listingUnchanged, true);
    assert.equal(decided.withdrawn, null);
    assert.equal(decided.reporterTold.to, shopper.email, 'the reporter is told');
    assert.equal(decided.reporterTold.outcome, REPORT_STATE.Dismissed);
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.published, true, 'and the listing stays on sale');
  });
});

/* ====================================================== PRD-CAT-024 ============== */

describe('PRD-CAT-024 when a listing may be bought', () => {
  test('AC-CAT-024-01-01', async () => {
    // "AvailableStartDateTimeUtc and AvailableEndDateTimeUtc are set, when a shopper tries to buy
    //  outside the window, then the native warning ShoppingCart.NotAvailable is shown and the item
    //  is not added"
    const product = await productAsync('Available later', {
      availableStartDateTimeUtc: new Date(Date.now() + 5 * 86400000).toISOString(),
    });
    const tooEarly = await availabilityCheckAsync({ productId: product.id });
    assert.equal(tooEarly.added, false);
    assert.deepEqual(tooEarly.warnings, ['ShoppingCart.NotAvailable']);
    assert.equal(tooEarly.nativeWarning, 'ShoppingCart.NotAvailable');

    const finished = await productAsync('No longer available', {
      availableEndDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
    });
    const tooLate = await availabilityCheckAsync({ productId: finished.id });
    assert.equal(tooLate.added, false);
    assert.equal(tooLate.nativeWarning, 'ShoppingCart.NotAvailable');

    const open = await productAsync('Available now', {
      availableStartDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
      availableEndDateTimeUtc: new Date(Date.now() + 86400000).toISOString(),
    });
    const inWindow = await availabilityCheckAsync({ productId: open.id });
    assert.equal(inWindow.added, true, 'inside the window it goes in');
  });

  test('AC-CAT-024-01-02', async () => {
    // "AvailableForPreOrder is on with a pre-order start date, when a shopper opens the product
    //  before that date, then the pre-order button and start date are shown and the order can be
    //  placed (native)"
    const start = new Date(Date.now() + 10 * 86400000).toISOString();
    const product = await productAsync('For pre-order', {
      availableForPreOrder: true,
      preOrderAvailabilityStartDateTimeUtc: start,
    });
    const view = await availabilityCheckAsync({ productId: product.id });
    assert.equal(view.preOrder, true);
    assert.equal(view.button, 'Pre-order');
    assert.equal(view.availableFrom, start, 'the start date is shown');
    assert.equal(view.added, true, 'and the order can be placed');
    assert.deepEqual(view.warnings, []);
  });

  test('AC-CAT-024-02-01', async () => {
    // "a listing is Published or Paused, when a user with Misc.Catalogue.Listings.Manage withdraws
    //  it, then a reason is mandatory (message Cat.ReasonRequired), the state becomes Withdrawn,
    //  Published becomes false and the CAT event Listing.Withdrawn is raised; audited (AUD-CAT-006)"
    const product = await onSaleAsync('Withdrawn listing');
    const bySeller = await withdrawListingAsync({
      productId: product.id, reason: 'Because', customer: await catalogueAsync(),
    });
    assert.equal(bySeller.denied, true, 'withdrawing needs Misc.Catalogue.Listings.Manage');

    const noReason = await withdrawListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(noReason.messageKey, 'Cat.ReasonRequired');
    assert.equal(noReason.nothingChanged, true);

    const seen = [];
    subscribe('Listing.Withdrawn', {
      area: 'CAT',
      feature: 'PRD-CAT-024 (watcher for this test)',
      name: 'records the event',
      fn: async (payload) => { seen.push(payload); },
    });
    const withdrawn = await withdrawListingAsync({
      productId: product.id, reason: 'The seller asked us to take it down.', customer: await adminAsync(),
    });
    assert.equal(withdrawn.ok, true, withdrawn.message);
    assert.equal(withdrawn.state, LISTING_STATE.Withdrawn);
    assert.equal(withdrawn.published, false);
    assert.equal(withdrawn.event, 'Listing.Withdrawn');
    assert.ok(seen.some((p) => Number(p.productId) === Number(product.id)), 'the event is raised');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.published, false);
    const trail = await auditTrailAsync({ entity: 'ListingState', entityId: product.id });
    assert.ok(trail.some((e) => e.event === 'AUD-CAT-006' && e.after?.state === LISTING_STATE.Withdrawn));
  });

  test('AC-CAT-024-02-02', async () => {
    // "a listing is withdrawn, when back-in-stock subscribers and customers with it in a wishlist
    //  exist, then each is notified once with message template
    //  Catalogue.ListingWithdrawn.CustomerNotification"
    const product = await onSaleAsync('Watched listing');
    const watcher = await createCustomerAsync({
      email: `cat-g-watcher-${n += 1}@example.com`,
      firstName: 'Waiting',
      lastName: 'Shopper',
      roles: ['Registered'],
      phone: `+2547781${1000 + n}`,
    });
    await repository('BackInStockSubscription').insertAsync({
      productId: product.id, customerId: watcher.id, email: watcher.email, createdOnUtc: new Date().toISOString(),
    });
    // the same shopper also has it in a wishlist, and is told once, not twice
    await repository('ShoppingCartItem').insertAsync({
      productId: product.id, customerId: watcher.id, shoppingCartType: 'Wishlist', quantity: 1,
    });
    const other = await createCustomerAsync({
      email: `cat-g-wishlist-${n += 1}@example.com`,
      firstName: 'Wishing',
      lastName: 'Shopper',
      roles: ['Registered'],
      phone: `+2547782${1000 + n}`,
    });
    await repository('ShoppingCartItem').insertAsync({
      productId: product.id, customerId: other.id, shoppingCartType: 'Wishlist', quantity: 1,
    });
    const withdrawn = await withdrawListingAsync({
      productId: product.id, reason: 'It is no longer made.', customer: await adminAsync(),
    });
    assert.equal(withdrawn.ok, true, withdrawn.message);
    assert.equal(withdrawn.template, 'Catalogue.ListingWithdrawn.CustomerNotification');
    assert.equal(withdrawn.notifiedCount, 2, 'each watcher is told once');
    assert.ok(withdrawn.notified.includes(watcher.email));
    assert.ok(withdrawn.notified.includes(other.email));
    const direct = await repository('MessageDelivery')
      .getAllAsync((d) => d.event === 'Catalogue.ListingWithdrawn.CustomerNotification');
    const throughEngine = await repository('NotificationMessage')
      .getAllAsync((d) => String(d.event ?? d.definitionKey ?? '') === 'Catalogue.ListingWithdrawn.CustomerNotification');
    assert.ok(direct.length + throughEngine.length >= 2,
      'and the messages went out through the engine that owns sending');
  });

  test('AC-CAT-024-02-03', async () => {
    // "a withdrawn product is in a cart, when the shopper goes to checkout, then the native warning
    //  ShoppingCart.ProductUnpublished blocks checkout of that item"
    const product = await onSaleAsync('In a cart when withdrawn');
    const before = await cartLineCheckAsync({ productId: product.id });
    assert.equal(before.blocked, false, 'while it is on sale the line is fine');

    await withdrawListingAsync({
      productId: product.id, reason: 'Taken off sale.', customer: await adminAsync(),
    });
    const after = await cartLineCheckAsync({ productId: product.id });
    assert.equal(after.blocked, true);
    assert.deepEqual(after.warnings, ['ShoppingCart.ProductUnpublished']);
    assert.equal(after.nativeWarning, 'ShoppingCart.ProductUnpublished');
    assert.equal(after.state, LISTING_STATE.Withdrawn);
  });

  test('AC-CAT-024-02-04', async () => {
    // "Listing.Withdrawn is raised, when consumers in INV, PAY and RET receive it, then each only
    //  enqueues work for its owner; CAT does not change orders or payments"
    const product = await onSaleAsync('Withdrawn with consumers');
    const enqueued = [];
    subscribe('Listing.Withdrawn', {
      area: 'INV',
      feature: 'PRD-INV-004 (stand-in for this test)',
      name: 'release cart holds',
      fn: async (payload) => {
        enqueued.push({ owner: 'PRD-INV-004', work: 'release cart holds', productId: payload.productId });
      },
    });
    subscribe('Listing.Withdrawn', {
      area: 'PAY',
      feature: 'PRD-PAY-007 (stand-in for this test)',
      name: 'list escrow orders for staff',
      fn: async () => {
        enqueued.push({ owner: 'PRD-PAY-007', work: 'list escrow orders for staff' });
        throw new Error('this consumer failed');
      },
    });
    subscribe('Listing.Withdrawn', {
      area: 'RET',
      feature: 'PRD-RET-007 (stand-in for this test)',
      name: 'list open cases for staff',
      fn: async () => {
        enqueued.push({ owner: 'PRD-RET-007', work: 'list open cases for staff' });
      },
    });
    const withdrawn = await withdrawListingAsync({
      productId: product.id, reason: 'Withdrawn for the consumers.', customer: await adminAsync(),
    });
    assert.equal(withdrawn.ok, true, 'a consumer that throws does not stop the withdrawal');
    assert.equal(withdrawn.ordersChangedByCat, false);
    assert.equal(withdrawn.paymentsChangedByCat, false);
    assert.ok(enqueued.some((e) => e.owner === 'PRD-INV-004'));
    assert.ok(enqueued.some((e) => e.owner === 'PRD-PAY-007'));
    assert.ok(enqueued.some((e) => e.owner === 'PRD-RET-007'), 'the consumer after the failing one still ran');
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.Withdrawn);
  });
});

/* ====================================================== PRD-CAT-025 ============== */

describe('PRD-CAT-025 the listings nobody has touched', () => {
  test('AC-CAT-025-01-01', async () => {
    // "category C has a stale period setting, when a Published listing in C has UpdatedOnUtc older
    //  than that period, then the daily task flags it Stale and the seller is reminded once"
    const category = await saveCategoryAsync({ name: `Stale category ${n += 1}`, customer: await adminAsync() });
    await repository('Category').updateAsync({
      ...await repository('Category').getByIdAsync(Number(category.category.id)),
      staleAfterDays: 30,
      staleGraceDays: 14,
      staleAutoPause: false,
    });
    const product = await onSaleAsync('Untouched listing', { categoryIds: [category.category.id] });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)),
      updatedOnUtc: new Date(Date.now() - 60 * 86400000).toISOString(),
    });
    const run = await runStaleTaskAsync({});
    assert.equal(run.ok, true);
    assert.ok(run.flagged.some((f) => Number(f.productId) === Number(product.id)), 'it is flagged');
    assert.ok(run.reminded.includes(product.id), 'and the seller is reminded');
    assert.equal(run.rule, 'BR-CAT-026');

    const again = await runStaleTaskAsync({});
    assert.equal(again.reminded.includes(product.id), false, 'and reminded once only');
    const flags = await staleFlagsAsync({});
    assert.equal(flags.filter((f) => Number(f.productId) === Number(product.id)).length, 1);
  });

  test('AC-CAT-025-01-02', async () => {
    // "a listing is flagged Stale, when the seller re-confirms it without changes or edits it, then
    //  the flag is cleared and the re-confirmation is recorded"
    const category = await saveCategoryAsync({ name: `Reconfirm category ${n += 1}`, customer: await adminAsync() });
    await repository('Category').updateAsync({
      ...await repository('Category').getByIdAsync(Number(category.category.id)),
      staleAfterDays: 30,
    });
    const product = await onSaleAsync('Re-confirmed listing', { categoryIds: [category.category.id] });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)),
      updatedOnUtc: new Date(Date.now() - 45 * 86400000).toISOString(),
    });
    await runStaleTaskAsync({});
    const flagged = await staleFlagsAsync({});
    assert.ok(flagged.some((f) => Number(f.productId) === Number(product.id)));

    const confirmed = await confirmListingFreshAsync({
      productId: product.id, customer: await catalogueAsync(),
    });
    assert.equal(confirmed.cleared, true);
    assert.equal(confirmed.reconfirmedBy, 'catalogue@example.com', 'who re-confirmed it is recorded');
    assert.ok(confirmed.reconfirmedOnUtc);
    const after = await staleFlagsAsync({});
    assert.equal(after.some((f) => Number(f.productId) === Number(product.id)), false, 'the flag is gone');
  });

  test('AC-CAT-025-01-03', async () => {
    // "a listing stays Stale beyond the grace period and auto-pause is on, when the daily task
    //  runs, then it moves to Paused with reason Stale (SM-CAT-01), Published becomes false and the
    //  seller is notified"
    const category = await saveCategoryAsync({ name: `Auto pause category ${n += 1}`, customer: await adminAsync() });
    await repository('Category').updateAsync({
      ...await repository('Category').getByIdAsync(Number(category.category.id)),
      staleAfterDays: 30,
      staleGraceDays: 14,
      staleAutoPause: true,
    });
    const product = await onSaleAsync('Paused as stale', { categoryIds: [category.category.id] });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)),
      updatedOnUtc: new Date(Date.now() - 90 * 86400000).toISOString(),
    });
    await runStaleTaskAsync({});
    // the grace period has passed since the flag was written
    const flag = (await staleFlagsAsync({})).find((f) => Number(f.productId) === Number(product.id));
    await repository('ListingStaleFlag').updateAsync({
      ...flag, flaggedOnUtc: new Date(Date.now() - 20 * 86400000).toISOString(),
    });
    const run = await runStaleTaskAsync({});
    assert.ok(run.paused.some((p) => Number(p.productId) === Number(product.id)), 'it is paused');
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.Paused);
    assert.ok((state.pauseReasons ?? []).includes('Stale'), 'with reason Stale');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.published, false);
  });
});

/* ====================================================== PRD-CAT-030 ============== */

describe('PRD-CAT-030 what cannot be sent back', () => {
  test('AC-CAT-030-01-01', async () => {
    // "a seller sets NotReturnable on a product, when a shopper opens the return request page for
    //  an order holding it, then the item is not offered for return"
    const returnable = await productAsync('Can be returned');
    const not = await productAsync('Cannot be returned', { notReturnable: true });
    const first = await returnabilityAsync({ productId: returnable.id });
    assert.equal(first.offeredForReturn, true);
    const second = await returnabilityAsync({ productId: not.id });
    assert.equal(second.notReturnable, true);
    assert.equal(second.offeredForReturn, false, 'it is not offered for return');
    assert.equal(second.native, 'Product.NotReturnable');
  });

  test('AC-CAT-030-01-02', async () => {
    // "a product is not returnable, when a shopper opens its page, then the label Cat.NotReturnable
    //  is shown near the price"
    const product = await productAsync('Labelled not returnable', { notReturnable: true });
    const view = await returnabilityAsync({ productId: product.id });
    assert.equal(view.label.messageKey, 'Cat.NotReturnable');
    assert.equal(view.label.text, 'This item cannot be returned.');
    assert.equal(view.label.shownNear, 'the price');
    const returnable = await productAsync('No label needed');
    const plain = await returnabilityAsync({ productId: returnable.id });
    assert.equal(plain.label, null);
  });

  test('AC-CAT-030-01-03', async () => {
    // "the platform returns policy marks a category as not returnable (setting), when a seller
    //  creates a product in it, then NotReturnable is pre-set and the seller cannot clear it"
    const category = await saveCategoryAsync({ name: `No returns ${n += 1}`, customer: await adminAsync() });
    const unset = await returnabilityForNewProductAsync({ categoryIds: [category.category.id] });
    assert.equal(unset.policyStated, false, 'which categories cannot be returned has no default');
    assert.equal(unset.preSet, false);

    const inPolicy = await withSettingsAsync({
      'cat.returns.notreturnablecategories': [category.category.name],
    }, async () => {
      const forNew = await returnabilityForNewProductAsync({ categoryIds: [category.category.id] });
      const product = await productAsync('In a no-returns category', {
        categoryIds: [category.category.id],
      });
      const view = await returnabilityAsync({ productId: product.id });
      return { forNew, view, productId: product.id };
    });
    assert.equal(inPolicy.forNew.preSet, true, 'the flag is pre-set');
    assert.equal(inPolicy.forNew.sellerMayClear, false, 'and the seller cannot clear it');
    assert.equal(inPolicy.view.notReturnable, true);
    assert.equal(inPolicy.view.byPolicy, true);
    assert.equal(inPolicy.view.sellerMayClear, false);
  });
});

/* ====================================================== PRD-CAT-036 ============== */

describe('PRD-CAT-036 the ranges a buyer sees', () => {
  test('AC-CAT-036-01-01', async () => {
    // "bulk teas and packaged teas are in separate top-level categories, when a shopper browses,
    //  then the two ranges are listed separately in navigation and category pages"
    const bulk = await saveCategoryAsync({ name: `Bulk teas ${n += 1}`, customer: await adminAsync() });
    const packaged = await saveCategoryAsync({ name: `Packaged teas ${n}`, customer: await adminAsync() });
    const view = await channelCatalogueAsync({ customer: null });
    const names = view.categories.shown.map((c) => c.name);
    assert.ok(names.includes(bulk.category.name), 'both ranges are listed');
    assert.ok(names.includes(packaged.category.name));
    assert.equal(Number(bulk.category.parentCategoryId ?? 0), 0, 'and each is a top-level range');
    assert.equal(Number(packaged.category.parentCategoryId ?? 0), 0);
  });

  test('AC-CAT-036-01-02', async () => {
    // "the bulk category and its products are limited to a trader role (ACL) and
    //  catalogsettings.ignoreacl is false, when a customer without that role browses or searches,
    //  then bulk products and the bulk category are not shown"
    n += 1;
    const roleName = `Trader${n}`;
    await repository('CustomerRole').insertAsync({
      name: roleName, systemName: roleName, active: true, isSystemRole: false,
    });
    const bulk = await saveCategoryAsync({
      name: `Trade only teas ${n}`,
      subjectToAcl: true,
      limitedToCustomerRoles: [roleName],
      customer: await adminAsync(),
    });
    const product = await productAsync('Trade only tea', { categoryIds: [bulk.category.id] });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)),
      subjectToAcl: true,
      limitedToCustomerRoles: [roleName],
    });
    const trader = await createCustomerAsync({
      email: `cat-g-trader-${n}@example.com`,
      firstName: 'Trade',
      lastName: 'Buyer',
      roles: ['Registered', roleName],
      phone: `+2547783${1000 + n}`,
    });

    const forAnyone = await withSettingsAsync({ 'catalogsettings.ignoreacl': false }, () => channelCatalogueAsync({ customer: null }));
    assert.ok(forAnyone.categories.hidden.some((c) => c.name === bulk.category.name),
      'the range is not shown to a shopper without the role');
    assert.ok(forAnyone.products.hidden.some((p) => Number(p.id) === Number(product.id)));

    const forTrader = await withSettingsAsync({ 'catalogsettings.ignoreacl': false }, () => channelCatalogueAsync({ customer: trader }));
    assert.ok(forTrader.categories.shown.some((c) => c.name === bulk.category.name), 'and is shown to a trader');
    assert.ok(forTrader.products.shown.some((p) => Number(p.id) === Number(product.id)));

    const ignored = await withSettingsAsync({ 'catalogsettings.ignoreacl': true }, () => channelCatalogueAsync({ customer: null }));
    assert.equal(ignored.ignoreAcl, true);
    assert.ok(ignored.categories.shown.some((c) => c.name === bulk.category.name),
      'with the access control list ignored, everything is shown');
  });

  test('AC-CAT-036-02-01', async () => {
    // "a separate storefront exists for a business model (store mapping), when a product is mapped
    //  only to that store, then it is shown only in that store"
    const product = await productAsync('Only in the other store');
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)), limitedToStores: [2],
    });
    const inStoreOne = await channelCatalogueAsync({ customer: null, storeId: 1 });
    const hidden = inStoreOne.products.hidden.find((p) => Number(p.id) === Number(product.id));
    assert.ok(hidden, 'it is not shown in this store');
    assert.match(hidden.why, /another store/);
    const inStoreTwo = await channelCatalogueAsync({ customer: null, storeId: 2 });
    assert.ok(inStoreTwo.products.shown.some((p) => Number(p.id) === Number(product.id)),
      'and is shown in its own');
  });
});

/* ====================================================== PRD-CAT-037 ============== */

describe('PRD-CAT-037 how much may be bought at once', () => {
  test('AC-CAT-037-01-01', async () => {
    // "OrderMinimumQuantity and OrderMaximumQuantity are set, when a shopper enters a quantity
    //  outside them, then the native warnings ShoppingCart.MinimumQuantity /
    //  ShoppingCart.MaximumQuantity are shown (unless BR-CAT-023 approval applies)"
    const product = await productAsync('Between two and ten', {
      orderMinimumQuantity: 2, orderMaximumQuantity: 10,
    });
    const tooFew = await quantityRuleCheckAsync({ productId: product.id, quantity: 1 });
    assert.equal(tooFew.added, false);
    assert.ok(tooFew.warnings.some((w) => w.messageKey === 'ShoppingCart.MinimumQuantity'));
    assert.equal(tooFew.warnings[0].native, true);

    const tooMany = await quantityRuleCheckAsync({ productId: product.id, quantity: 11 });
    assert.ok(tooMany.warnings.some((w) => w.messageKey === 'ShoppingCart.MaximumQuantity'));

    const fine = await quantityRuleCheckAsync({ productId: product.id, quantity: 5 });
    assert.equal(fine.added, true);
    assert.deepEqual(fine.warnings, []);
    assert.equal(fine.contract, 'IC-CHK-01');
  });

  test('AC-CAT-037-01-02', async () => {
    // "a multiple of 12 is set, when a shopper enters 30, then the item is refused with message
    //  Cat.QuantityNotMultiple; 24 or 36 are accepted (CAT cart rule provider IC-CHK-01 of the
    //  CHK-003 IShoppingCartService host, BR-CAT-032)"
    const product = await productAsync('Sold in dozens', { orderQuantityMultiple: 12 });
    const refused = await quantityRuleCheckAsync({ productId: product.id, quantity: 30 });
    assert.equal(refused.added, false);
    const warning = refused.warnings.find((w) => w.messageKey === 'Cat.QuantityNotMultiple');
    assert.ok(warning, 'the multiple rule refuses it');
    assert.equal(warning.message, 'This product is sold in multiples of 12.');
    assert.equal(refused.rule, 'BR-CAT-032');

    for (const quantity of [24, 36]) {
      // eslint-disable-next-line no-await-in-loop
      const accepted = await quantityRuleCheckAsync({ productId: product.id, quantity });
      assert.equal(accepted.added, true, `${quantity} is accepted`);
    }
    // the rule is registered with the cart host, so it runs wherever a line is added
    const provider = providers('IC-CHK-01').find((p) => p.feature === 'PRD-CAT-037');
    assert.ok(provider, 'CAT-037 is a cart rule provider');
    const answer = await provider.fn({
      product: await repository('Product').getByIdAsync(Number(product.id)), quantity: 30,
    });
    assert.ok(answer.warnings.includes('Cat.QuantityNotMultiple'));
  });

  test('AC-CAT-037-02-01', async () => {
    // "over-maximum approval is on for the product, when a buyer enters a quantity above the
    //  maximum, then message Cat.QuantityAboveMaximum offers "send for approval"; choosing it calls
    //  IC-ADM-03 Submit (object type OverMaxRequest) and the line is not added to the cart until
    //  approved"
    const product = await productAsync('Approval above ten', {
      orderMaximumQuantity: 10, overMaxApprovalEnabled: true,
    });
    const buyer = await byEmail('buyer@example.com');
    const offered = await quantityRuleCheckAsync({
      productId: product.id, quantity: 25, customer: buyer,
    });
    assert.equal(offered.added, false);
    const warning = offered.warnings.find((w) => w.messageKey === 'Cat.QuantityAboveMaximum');
    assert.ok(warning, 'the message offers approval');
    assert.equal(warning.message, 'The quantity is above the maximum of 10. You can send it for approval.');
    assert.equal(warning.offersApproval, true);

    const requested = await requestOverMaximumAsync({
      productId: product.id, quantity: 25, customer: buyer,
    });
    assert.equal(requested.ok, true, requested.message);
    assert.equal(requested.lineAdded, false, 'the line waits for the decision');
    assert.equal(requested.request.status, 'Submitted');
    assert.equal(requested.rule, 'BR-CAT-023');
    if (requested.approvals.hostInstalled === true) {
      assert.equal(requested.approvals.contract, 'IC-ADM-03 Submit');
    }
  });

  test('AC-CAT-037-02-02', async () => {
    // "the approval is granted, when ADM-006 calls the CAT OnApproved callback (IC-ADM-03) and the
    //  buyer adds the line, then the OverMaxRequest becomes Approved and the line can be added once
    //  with the approved quantity; the native ShoppingCart.MaximumQuantity warning is dropped for
    //  that line by the CAT replacer registered with the CHK-003 host"
    const product = await productAsync('Approved above ten', {
      orderMaximumQuantity: 10, overMaxApprovalEnabled: true,
    });
    const buyer = await byEmail('buyer@example.com');
    const requested = await requestOverMaximumAsync({
      productId: product.id, quantity: 20, customer: buyer,
    });
    const callback = providers('IC-ADM-03-callback').find((p) => p.objectType === 'OverMaxRequest');
    assert.ok(callback, 'CAT answers the approval callbacks for these requests');
    const approved = await callback.fn({
      decision: 'approve', objectId: requested.request.id, decidedBy: 'admin@example.com',
    });
    assert.equal(approved.status, 'Approved');

    const checked = await quantityRuleCheckAsync({
      productId: product.id, quantity: 20, customer: buyer,
    });
    assert.equal(checked.added, true, 'the line may be added now');
    assert.equal(checked.approval.replacesNativeWarning, true);
    assert.deepEqual(checked.warnings, [], 'and the native maximum warning is dropped');

    const used = await useOverMaximumAsync({ productId: product.id, quantity: 20, customer: buyer });
    assert.equal(used.added, true);
    assert.equal(used.usedApproval, true);
    assert.equal(used.droppedWarning, 'ShoppingCart.MaximumQuantity');
    assert.equal(used.onceOnly, true);

    const again = await useOverMaximumAsync({ productId: product.id, quantity: 20, customer: buyer });
    assert.equal(again.added, false, 'and only once');
    assert.ok(again.warnings.some((w) => w.messageKey === 'Cat.QuantityAboveMaximum'
      || w.messageKey === 'ShoppingCart.MaximumQuantity'));
  });
});
