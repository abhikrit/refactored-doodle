// Batch C of PRD-CAT, the editorial pipeline: PRD-CAT-022 listing lifecycle and operator approval
// (20 ACs), PRD-CAT-023 version history and autosave (6) and PRD-CAT-043 seller listing moderation
// (5). One test per AC, named by AC ID.
//
// CAT-022 and CAT-043 are held by decision WF-ENG; the prototype builds the PRD's Proposed option
// (CAT's own queues, with the ADM-006 route where the shop asks for it) and labels it.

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
import {
  insertProductAsync, updateProductAsync, listingStateAsync, LISTING_STATE, registerProductProvider,
  PROVIDER_KIND,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  saveQueueAsync, saveAssignmentRuleAsync, queuesAsync, rulesAsync, queueForAsync,
  submitListingAsync, decideStepAsync, publishListingAsync, pauseListingAsync, resumeListingAsync,
  archiveListingAsync, withdrawSubmissionOnEditAsync, lowStockRepublishAsync, queueWorklistAsync,
  listingDecisionAsync, moderationEngineAsync, registerPublishGate, SM_CAT_01, SM_CAT_02,
  STEP_STATE, LISTING_PAUSE_REASON, CAT_TEMPLATES,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import {
  versionListAsync, compareVersionsAsync, restoreVersionAsync, autosaveAsync, draftBufferAsync,
  resolveDraftBufferAsync, editConflictAsync, VERSION_SOURCE,
} from '../../packages/server/src/plugins/product-cat/services/versions.js';
import {
  pauseListingsAsync, resumeListingsAsync, setPublishedAsync,
} from '../../packages/server/src/plugins/product-cat/services/listing-lifecycle.js';
import { saveCategoryAsync } from '../../packages/server/src/plugins/product-cat/services/categories.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const approverAsync = () => byEmail('config.approver@example.com');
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

/** A listing that has everything BR-CAT-002 asks for, so only the lifecycle is under test. */
async function readyProductAsync(label, { customer = null, ...extra } = {}) {
  n += 1;
  const staff = customer ?? await catalogueAsync();
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`,
      fullDescription: 'Complete in every way.',
      price: 120,
      stockQuantity: 10,
      ...extra,
    },
    customer: staff,
  });
  assert.equal(saved.ok, true, saved.message);
  const bytes = Buffer.concat([
    Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
    Buffer.from('a picture', 'utf8'),
  ]);
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  const picture = await addPictureAsync({
    productId: saved.product.id,
    fileName: `ready-${n}.jpg`,
    contentType: 'image/jpeg',
    bytes,
    customer: staff,
  });
  assert.equal(picture.ok, true, picture.message);
  return saved.product;
}

/** One queue with the steps a test needs, and only its own rule active. */
async function onlyQueueAsync({ name, steps, forSellers = false }) {
  n += 1;
  for (const rule of await rulesAsync({})) {
    if (rule.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('AssignmentRule').updateAsync({ ...rule, isActive: false });
  }
  const saved = await saveQueueAsync({
    name: `${name} ${n}`, isDefault: true, forSellers, steps, customer: await adminAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.queue;
}

/* ====================================================== PRD-CAT-022 the lifecycle === */

describe('PRD-CAT-022 how a listing goes on sale', () => {
  test('AC-CAT-022-01-01', async () => {
    // "a listing is Draft, when its owner submits it and BR-CAT-002, BR-CAT-011 and the submission
    //  guard pass, then it moves to InReview and is placed in the queue chosen by the assignment
    //  rules (SM-CAT-01)"
    const queue = await onlyQueueAsync({ name: 'Staff review', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('Ready to submit');
    const submitted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(submitted.ok, true, submitted.message);
    assert.equal(submitted.state, LISTING_STATE.InReview);
    assert.equal(submitted.queue, queue.name, 'in the queue the rules chose');
    assert.equal(submitted.currentStep.order, 1);
    assert.equal(submitted.currentStep.state, STEP_STATE.Pending, 'step 1 is pending');
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.InReview);
    assert.ok(SM_CAT_01.some((t) => t.from.includes(LISTING_STATE.Draft)
      && t.to === LISTING_STATE.InReview));
    assert.match(submitted.held, /decision WF-ENG pending/);
  });

  test('AC-CAT-022-01-02', async () => {
    // "a listing is Draft or Rejected and SEL CheckEligibility returns Fail, when its owner submits
    //  it by any path, then the submission is refused with message Sel.ListingNotEligible naming
    //  each failed rule; the listing keeps its state; no queue item is created"
    await onlyQueueAsync({ name: 'Guarded review', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('Guarded listing');
    let fail = true;
    registerProductProvider({
      area: 'SEL',
      feature: 'PRD-SEL-007 (stand-in for this test)',
      name: 'CheckEligibility',
      kind: PROVIDER_KIND.guard,
      fn: async () => (fail
        ? {
          pass: false,
          messageKey: 'Sel.ListingNotEligible',
          message: 'This listing cannot go on sale yet: Minimum rating.',
          failedRules: ['Minimum rating'],
        }
        : { pass: true }),
    });
    const refused = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Sel.ListingNotEligible');
    assert.deepEqual(refused.failedRules, ['Minimum rating'], 'each failed rule is named');
    assert.equal(refused.queueItemCreated, false);
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.Draft, 'the listing keeps its state');
    const items = await repository('ModerationItem')
      .getAllAsync((i) => Number(i.productId) === Number(product.id));
    assert.equal(items.length, 0, 'and nothing is queued');
    fail = false;
  });

  test('AC-CAT-022-01-03', async () => {
    // "a listing is in any state other than Published, when anyone saves the product form with
    //  Published ticked, then the save is refused with message Cat.PublishNotAllowed (BR-CAT-005)"
    const product = await readyProductAsync('Ticked published');
    const saved = await updateProductAsync({
      product: product.id,
      changes: { published: true },
      customer: await catalogueAsync(),
      path: 'Admin ProductController.Edit [POST]',
    });
    assert.equal(saved.ok, true, 'the save itself goes through, as the native form does');
    assert.equal(saved.published, false, 'but the listing is not on sale');
    assert.equal(saved.decidedBy, 'PRD-CAT-022');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.published, false);
    const gate = providers('IC-CAT-04').find((p) => p.kind === PROVIDER_KIND.publishGate);
    const answer = await gate.fn({
      product: stored, requestedPublished: true, path: 'Admin ProductController.Edit [POST]', storeId: 1,
    });
    assert.equal(answer.messageKey, 'Cat.PublishNotAllowed');
    assert.equal(answer.rule, 'BR-CAT-005');
  });

  test('AC-CAT-022-01-04', async () => {
    // "a listing is not Published, when a path without ModelState sets Published (bulk edit, copy,
    //  Excel import, low-stock re-publish), then the host calls the publish-gate provider, which
    //  makes it save Published false (BR-CAT-005)"
    const product = await readyProductAsync('Imported listing');
    for (const path of ['BulkEditSave', 'CopyProductService', 'ImportManager', 'ApplyLowStockActivityAsync']) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await updateProductAsync({
        product: product.id, changes: { published: true }, customer: await catalogueAsync(), path,
      });
      assert.equal(saved.published, false, `${path} did not put it on sale`);
      assert.equal(saved.decidedBy, 'PRD-CAT-022');
      // eslint-disable-next-line no-await-in-loop
      const stored = await repository('Product').getByIdAsync(Number(product.id));
      assert.equal(stored.published, false);
    }
  });

  test('AC-CAT-022-01-05', async () => {
    // "a listing is Approved, its vendor has no pause reason and the publish guard passes, when a
    //  user with Misc.Catalogue.Listings.Manage publishes it, then it moves to Published and
    //  Product.Published becomes true"
    await onlyQueueAsync({ name: 'Publish review', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('To be published');
    await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    const approved = await decideStepAsync({
      productId: product.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(approved.state, LISTING_STATE.Approved, approved.message);

    const bySeller = await publishListingAsync({
      productId: product.id, customer: await catalogueAsync(),
    });
    assert.equal(bySeller.denied, true, 'publishing needs Misc.Catalogue.Listings.Manage');
    assert.equal(bySeller.permission, 'Misc.Catalogue.Listings.Manage');

    const published = await publishListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(published.ok, true, published.message);
    assert.equal(published.state, LISTING_STATE.Published);
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.published, true, 'and now it is on sale');
  });

  test('AC-CAT-022-01-06', async () => {
    // "a listing is Approved and SEL CheckEligibility returns Fail, when anyone publishes it, then
    //  the transition is refused with message Sel.ListingNotEligible naming each failed rule; the
    //  listing stays Approved and Published stays false"
    await onlyQueueAsync({ name: 'Eligibility review', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('Not eligible to publish');
    await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    await decideStepAsync({
      productId: product.id, decision: 'approve', customer: await adminAsync(),
    });
    let fail = true;
    registerProductProvider({
      area: 'SEL',
      feature: 'PRD-SEL-007 (publish stand-in for this test)',
      name: 'CheckEligibility at publish',
      kind: PROVIDER_KIND.guard,
      fn: async ({ stage }) => (fail && stage === 'Publish'
        ? {
          pass: false,
          messageKey: 'Sel.ListingNotEligible',
          message: 'This listing cannot go on sale yet: Outstanding commission.',
          failedRules: ['Outstanding commission'],
        }
        : { pass: true }),
    });
    const refused = await publishListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Sel.ListingNotEligible');
    assert.match(refused.message, /Outstanding commission/);
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.Approved, 'it stays approved');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.published, false);
    fail = false;
  });

  test('AC-CAT-022-01-07', async () => {
    // "a listing is Published and was unpublished by the native low-stock rule, when stock returns
    //  and ApplyLowStockActivityAsync sets Published true, then the gate runs the publish guard:
    //  on Pass Published true is saved; on Fail Published is saved false, the listing moves to
    //  Paused with reason NotEligible and the owner is notified"
    await onlyQueueAsync({ name: 'Low stock review', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('Back in stock');
    await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    await decideStepAsync({ productId: product.id, decision: 'approve', customer: await adminAsync() });
    await publishListingAsync({ productId: product.id, customer: await adminAsync() });
    // the native rule took it off sale when the stock ran out
    await setPublishedAsync({ productId: product.id, published: false, actor: 'system (low stock)' });

    const back = await lowStockRepublishAsync({ productId: product.id });
    assert.equal(back.published, true, 'the guard passed, so it comes back on sale');
    assert.equal(back.state, LISTING_STATE.Published);

    await setPublishedAsync({ productId: product.id, published: false, actor: 'system (low stock)' });
    let fail = true;
    registerProductProvider({
      area: 'SEL',
      feature: 'PRD-SEL-007 (low-stock stand-in for this test)',
      name: 'CheckEligibility on re-publish',
      kind: PROVIDER_KIND.guard,
      fn: async () => (fail
        ? { pass: false, messageKey: 'Sel.ListingNotEligible', message: 'The seller is not eligible.' }
        : { pass: true }),
    });
    const held = await lowStockRepublishAsync({ productId: product.id });
    assert.equal(held.published, false, 'the guard failed, so it stays off sale');
    assert.equal(held.state, LISTING_STATE.Paused);
    assert.deepEqual(held.pauseReasons, [LISTING_PAUSE_REASON.NotEligible]);
    assert.equal(held.notified.template, 'Catalogue.ListingDecision.VendorNotification',
      'and the owner is told');
    fail = false;
  });

  test('AC-CAT-022-01-08', async () => {
    // "a listing is Published, when a user with Misc.Catalogue.Listings.Manage pauses it, resumes
    //  it or archives it, then the state changes per SM-CAT-01; Published is true only in
    //  Published; each change is audited (AUD-CAT-001)"
    await onlyQueueAsync({ name: 'Pause review', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('Paused and resumed');
    await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    await decideStepAsync({ productId: product.id, decision: 'approve', customer: await adminAsync() });
    await publishListingAsync({ productId: product.id, customer: await adminAsync() });

    const paused = await pauseListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(paused.state, LISTING_STATE.Paused);
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).published, false);

    const resumed = await resumeListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(resumed.state, LISTING_STATE.Published);
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).published, true);

    await pauseListingAsync({ productId: product.id, customer: await adminAsync() });
    const archived = await archiveListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(archived.state, LISTING_STATE.Archived);
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).published, false);

    const bySeller = await pauseListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(bySeller.denied, true, 'and only a holder of the permission may do any of it');

    const trail = await auditTrailAsync({ entity: 'ListingState', entityId: product.id });
    const states = trail.filter((e) => e.event === 'AUD-CAT-001').map((e) => e.after?.state);
    for (const state of [LISTING_STATE.Paused, LISTING_STATE.Published, LISTING_STATE.Archived]) {
      assert.ok(states.includes(state), `${state} is audited`);
    }
  });

  test('AC-CAT-022-02-01', async () => {
    // "a queue has two steps (step 1 role A, step 2 role B), when step 1 approves, then the listing
    //  stays InReview and step 2 becomes the current step; when the last step approves the listing
    //  becomes Approved"
    await onlyQueueAsync({
      name: 'Two steps',
      steps: [{ order: 1, role: 'Catalogue' }, { order: 2, role: 'Administrators' }],
    });
    const product = await readyProductAsync('Two decisions', { customer: await adminAsync() });
    const submitted = await submitListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(submitted.steps, 2);

    const first = await decideStepAsync({
      productId: product.id, decision: 'approve', customer: await approverAsync(),
    });
    assert.equal(first.ok, true, first.message);
    assert.equal(first.state, LISTING_STATE.InReview, 'still in review');
    assert.equal(first.lastStep, false);
    assert.equal(first.currentStep.order, 2, 'step 2 is now current');
    assert.equal(first.currentStep.role, 'Administrators');

    const second = await decideStepAsync({
      productId: product.id, decision: 'approve', customer: await approverAsync(),
    });
    assert.equal(second.lastStep, true);
    assert.equal(second.state, LISTING_STATE.Approved, 'the last step approves, so the listing is approved');
    assert.ok(SM_CAT_02.some((t) => t.from === STEP_STATE.Pending && t.to === STEP_STATE.Approved));
  });

  test('AC-CAT-022-02-02', async () => {
    // "a step rejects or requests changes, when the approver records the decision, then a reason is
    //  mandatory (message Cat.ReasonRequired if empty); reject -> Rejected, request changes ->
    //  Draft; the owner is notified with the reason"
    await onlyQueueAsync({ name: 'Reason review', steps: [{ order: 1, role: 'Administrators' }] });
    const first = await readyProductAsync('To be rejected');
    await submitListingAsync({ productId: first.id, customer: await catalogueAsync() });
    const noReason = await decideStepAsync({
      productId: first.id, decision: 'reject', customer: await adminAsync(),
    });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.messageKey, 'Cat.ReasonRequired');
    assert.equal(noReason.nothingChanged, true);

    const rejected = await decideStepAsync({
      productId: first.id, decision: 'reject', reason: 'The pictures show another product.', customer: await adminAsync(),
    });
    assert.equal(rejected.state, LISTING_STATE.Rejected);
    assert.equal(rejected.notified.template, 'Catalogue.ListingDecision.VendorNotification');
    assert.equal(rejected.reason, 'The pictures show another product.');

    const second = await readyProductAsync('To be returned');
    await submitListingAsync({ productId: second.id, customer: await catalogueAsync() });
    const returned = await decideStepAsync({
      productId: second.id, decision: 'request-changes', reason: 'Add the weight.', customer: await adminAsync(),
    });
    assert.equal(returned.state, LISTING_STATE.Draft, 'asking for changes sends it back to draft');
    assert.equal(returned.reason, 'Add the weight.');
  });

  test('AC-CAT-022-02-03', async () => {
    // "the approver is the user who submitted the listing, when they try to decide it, then the
    //  decision is refused with message Cat.ApproveOwnListing (BR-CAT-006)"
    await onlyQueueAsync({ name: 'Own listing review', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('Submitted by the admin', { customer: await adminAsync() });
    await submitListingAsync({ productId: product.id, customer: await adminAsync() });
    const own = await decideStepAsync({
      productId: product.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(own.ok, false);
    assert.equal(own.messageKey, 'Cat.ApproveOwnListing');
    assert.equal(own.rule, 'BR-CAT-006');
    assert.equal(own.nothingChanged, true);
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.InReview);

    const other = await decideStepAsync({
      productId: product.id, decision: 'approve', customer: await approverAsync(),
    });
    assert.equal(other.ok, true, 'someone else may decide it');
  });

  test('AC-CAT-022-02-04', async () => {
    // "a seller edits a listing that is InReview, when the edit is saved, then the submission is
    //  withdrawn: the listing returns to Draft, the open step is closed and message
    //  Cat.SubmissionWithdrawn is shown (BR-CAT-008)"
    await onlyQueueAsync({ name: 'Withdraw review', steps: [{ order: 1, role: 'Administrators' }] });
    const vendors = await repository('Vendor').getAllAsync(() => true);
    const seller = await createCustomerAsync({
      email: `cat-c-seller-${n += 1}@example.com`,
      firstName: 'Busy',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547731${1000 + n}`,
      vendorId: vendors[0].id,
    });
    const product = await readyProductAsync('Edited in review', { customer: seller });
    const submitted = await submitListingAsync({ productId: product.id, customer: seller });
    assert.equal(submitted.state, LISTING_STATE.InReview, submitted.message);

    const edited = await updateProductAsync({
      product: product.id, changes: { shortDescription: 'Now with the grade.' }, customer: seller,
    });
    assert.equal(edited.ok, true, edited.message);
    assert.equal(edited.lifecycle.withdrawn, true);
    assert.equal(edited.lifecycle.messageKey, 'Cat.SubmissionWithdrawn');
    assert.equal(edited.state, LISTING_STATE.Draft, 'the listing is a draft again');
    const steps = await repository('ApprovalStep')
      .getAllAsync((s) => Number(s.productId) === Number(product.id));
    assert.ok(steps.every((s) => s.state !== STEP_STATE.Pending), 'the open step is closed');

    // an edit by someone who may decide listings changes no state
    const again = await submitListingAsync({ productId: product.id, customer: seller });
    assert.equal(again.state, LISTING_STATE.InReview);
    const byApprover = await withdrawSubmissionOnEditAsync({
      productId: product.id, customer: await adminAsync(),
    });
    assert.equal(byApprover.withdrawn, false);
    assert.match(byApprover.note, /does not withdraw/);
  });

  test('AC-CAT-022-03-01', async () => {
    // "assignment rules exist by category, seller, seller tier and store, each with a priority and
    //  a target queue, when a listing is submitted, then it goes to the queue of the first active
    //  rule that matches, in priority order; with no match it goes to the default queue
    //  (BR-CAT-007)"
    const fallback = await onlyQueueAsync({ name: 'Everything else', steps: [{ order: 1, role: 'Administrators' }] });
    const special = await saveQueueAsync({
      name: `Tea review ${n += 1}`, steps: [{ order: 1, role: 'Administrators' }], customer: await adminAsync(),
    });
    const category = await saveCategoryAsync({ name: `Rule category ${n}`, customer: await adminAsync() });
    const rule = await saveAssignmentRuleAsync({
      priority: 10,
      queueId: special.queue.id,
      categoryId: category.category.id,
      customer: await adminAsync(),
    });
    assert.equal(rule.ok, true, rule.message);

    const inCategory = await readyProductAsync('In the ruled category', { categoryIds: [category.category.id] });
    const chosen = await queueForAsync({
      product: await repository('Product').getByIdAsync(Number(inCategory.id)),
    });
    assert.equal(chosen.queue.name, special.queue.name, 'the matching rule wins');
    assert.equal(chosen.byDefault, false);

    const elsewhere = await readyProductAsync('In no ruled category');
    const byDefault = await queueForAsync({
      product: await repository('Product').getByIdAsync(Number(elsewhere.id)),
    });
    assert.equal(byDefault.queue.name, fallback.name, 'with no match the default queue takes it');
    assert.equal(byDefault.byDefault, true);

    // priority decides between two matching rules
    const urgent = await saveQueueAsync({
      name: `Urgent review ${n += 1}`, steps: [{ order: 1, role: 'Administrators' }], customer: await adminAsync(),
    });
    await saveAssignmentRuleAsync({
      priority: 1, queueId: urgent.queue.id, categoryId: category.category.id, customer: await adminAsync(),
    });
    const byPriority = await queueForAsync({
      product: await repository('Product').getByIdAsync(Number(inCategory.id)),
    });
    assert.equal(byPriority.queue.name, urgent.queue.name, 'the lower priority number is tried first');
  });

  test('AC-CAT-022-03-02', async () => {
    // "a user with Misc.Catalogue.Moderation.CreateEditDelete changes a queue, its steps or a rule,
    //  when it is saved, then listings already in review keep their current queue; the change is
    //  audited (AUD-CAT-003)"
    const queue = await onlyQueueAsync({ name: 'Changed queue', steps: [{ order: 1, role: 'Administrators' }] });
    const product = await readyProductAsync('Already in review');
    const submitted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(submitted.queue, queue.name);

    const denied = await saveQueueAsync({
      id: queue.id, name: queue.name, steps: [{ order: 1, role: 'Catalogue' }], customer: await catalogueAsync(),
    });
    assert.equal(denied.denied, true, 'only a holder of the permission changes a queue');
    assert.equal(denied.permission, 'Misc.Catalogue.Moderation.CreateEditDelete');

    const changed = await saveQueueAsync({
      id: queue.id,
      name: `${queue.name} (two steps)`,
      isDefault: true,
      steps: [{ order: 1, role: 'Catalogue' }, { order: 2, role: 'Administrators' }],
      customer: await adminAsync(),
    });
    assert.equal(changed.ok, true, changed.message);
    const item = (await repository('ModerationItem')
      .getAllAsync((i) => Number(i.productId) === Number(product.id)))[0];
    assert.equal(Number(item.queueId), Number(queue.id), 'the listing keeps the queue it was given');
    assert.equal(item.queueName, queue.name);
    const steps = await repository('ApprovalStep')
      .getAllAsync((s) => Number(s.itemId) === Number(item.id));
    assert.equal(steps.length, 1, 'and its own steps are untouched');

    const trail = await auditTrailAsync({ entity: 'ModerationQueue', entityId: queue.id });
    const entry = trail.find((e) => e.event === 'AUD-CAT-003');
    assert.ok(entry, 'the change is audited');
    assert.equal(entry.before.steps.length, 1);
    assert.equal(entry.after.steps.length, 2);
  });

  test('AC-CAT-022-03-03', async () => {
    // "WF-ENG selects the ADM-006 approval queues for listing moderation, when a listing is
    //  submitted, then CAT calls IC-ADM-03 Submit (object type Listing, object ID ProductId,
    //  requester, summary) and ADM-006 assigns it by its rules; the CAT OnApproved / OnRejected
    //  callback applies the decision through IC-CAT-03 Decide, so BR-CAT-006 and SM-CAT-02 still
    //  apply"
    await onlyQueueAsync({ name: 'Approvals route', steps: [{ order: 1, role: 'Administrators' }] });
    const engineOff = await moderationEngineAsync({});
    assert.equal(engineOff.stated, false, 'which engine moderates listings is not stated in source');
    assert.equal(engineOff.decision, 'WF-ENG');

    const product = await readyProductAsync('Through the approval queues');
    const staff = await catalogueAsync();
    const submitted = await withSettingsAsync({ 'cat.moderation.useadm006approvals': true }, () => submitListingAsync({
      productId: product.id, customer: staff,
    }));
    assert.equal(submitted.ok, true, submitted.message);
    assert.equal(submitted.approvals.engine, 'ADM-006');
    if (submitted.approvals.hostInstalled === true) {
      assert.equal(submitted.approvals.submitted, true, 'the item is registered with the approval queues');
      assert.equal(submitted.approvals.contract, 'IC-ADM-03 Submit');
    } else {
      assert.match(submitted.approvals.note, /not installed/);
    }

    // the callback applies the decision through the same Decide path, so BR-CAT-006 still holds
    const callback = providers('IC-ADM-03-callback').find((p) => p.objectType === 'Listing');
    assert.ok(callback, 'CAT answers the approval callbacks');
    await assert.rejects(
      () => callback.fn({
        decision: 'approve', objectId: product.id, decidedBy: 'catalogue@example.com', storeId: 1,
      }),
      /refused the callback/,
      'a callback CAT refuses raises, and the listing is not approved',
    );
    const decided = await callback.fn({
      decision: 'approve', objectId: product.id, decidedBy: 'admin@example.com', storeId: 1,
    });
    assert.equal(decided.ok, true);
    assert.equal(decided.state, LISTING_STATE.Approved);
    assert.equal(decided.viaApprovals, true);
  });

  test('AC-CAT-022-04-01', async () => {
    // "vendor V has Published, Approved and Draft listings, when SEL calls PauseListings(V,
    //  SellerSuspended), then the vendor pause reason is stored; every Published listing of V moves
    //  to Paused with listing reason VendorPause and Published false; the number paused is
    //  returned; audited (AUD-CAT-016)"
    const vendor = await repository('Vendor').insertAsync({
      name: `Paused seller ${n += 1}`, email: `paused-seller-${n}@example.com`, active: true,
    });
    await onlyQueueAsync({ name: 'Vendor pause review', steps: [{ order: 1, role: 'Administrators' }] });
    const seller = await createCustomerAsync({
      email: `cat-c-pause-${n}@example.com`,
      firstName: 'Paused',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547732${1000 + n}`,
      vendorId: vendor.id,
    });
    const onSale = await readyProductAsync('On sale when paused', { customer: seller });
    await submitListingAsync({ productId: onSale.id, customer: seller });
    await decideStepAsync({ productId: onSale.id, decision: 'approve', customer: await adminAsync() });
    await publishListingAsync({ productId: onSale.id, customer: await adminAsync() });
    const draft = await readyProductAsync('Still a draft when paused', { customer: seller });

    const paused = await pauseListingsAsync({
      vendorId: vendor.id, reason: 'SellerSuspended', actor: 'sel',
    });
    assert.equal(paused.ok, true, paused.message);
    assert.equal(paused.listings, 1, 'only the published listing was taken down');
    assert.deepEqual(paused.productIds.map(Number), [Number(onSale.id)]);
    assert.deepEqual(paused.reasonsInForce, ['SellerSuspended']);
    assert.equal((await repository('Product').getByIdAsync(Number(onSale.id))).published, false);
    assert.equal((await repository('Product').getByIdAsync(Number(draft.id))).published, false);
    // the listing moves to Paused and carries the reason VendorPause (SM-CAT-01)
    const pausedState = await listingStateAsync(onSale.id);
    assert.equal(pausedState.state, LISTING_STATE.Paused);
    assert.ok((pausedState.pauseReasons ?? []).includes('VendorPause'),
      JSON.stringify(pausedState.pauseReasons));
    const trail = await auditTrailAsync({ entity: 'VendorListingPause' });
    assert.ok(trail.some((e) => e.event === 'AUD-CAT-016'), 'the pause is audited');
  });

  test('AC-CAT-022-04-02', async () => {
    // "vendor V has pause reasons SellerSuspended and Vacation, when SEL calls ResumeListings(V,
    //  Vacation), then Vacation is removed; no listing resumes because SellerSuspended remains; the
    //  number resumed (0) is returned"
    const vendor = await repository('Vendor').insertAsync({
      name: `Two reasons seller ${n += 1}`, email: `two-reasons-${n}@example.com`, active: true,
    });
    await pauseListingsAsync({ vendorId: vendor.id, reason: 'SellerSuspended', actor: 'sel' });
    await pauseListingsAsync({ vendorId: vendor.id, reason: 'Vacation', actor: 'sel' });
    const resumed = await resumeListingsAsync({ vendorId: vendor.id, reason: 'Vacation', actor: 'sel' });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.listings, 0, 'nothing comes back');
    assert.equal(resumed.stillPaused, true);
    assert.deepEqual(resumed.reasonsInForce, ['SellerSuspended']);
  });

  test('AC-CAT-022-04-03', async () => {
    // "the last vendor pause reason of V is removed, when ResumeListings runs, then reason
    //  VendorPause is removed from the listings of V; each listing with no other pause reason and a
    //  passing publish guard returns to Published with Published true; the others stay Paused; the
    //  number resumed is returned"
    const vendor = await repository('Vendor').insertAsync({
      name: `Resumed seller ${n += 1}`, email: `resumed-seller-${n}@example.com`, active: true,
    });
    await onlyQueueAsync({ name: 'Vendor resume review', steps: [{ order: 1, role: 'Administrators' }] });
    const seller = await createCustomerAsync({
      email: `cat-c-resume-${n}@example.com`,
      firstName: 'Resumed',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547733${1000 + n}`,
      vendorId: vendor.id,
    });
    const first = await readyProductAsync('Comes back', { customer: seller });
    const second = await readyProductAsync('Stays down', { customer: seller });
    for (const product of [first, second]) {
      // eslint-disable-next-line no-await-in-loop
      await submitListingAsync({ productId: product.id, customer: seller });
      // eslint-disable-next-line no-await-in-loop
      await decideStepAsync({ productId: product.id, decision: 'approve', customer: await adminAsync() });
      // eslint-disable-next-line no-await-in-loop
      await publishListingAsync({ productId: product.id, customer: await adminAsync() });
    }
    await pauseListingsAsync({ vendorId: vendor.id, reason: 'Vacation', actor: 'sel' });

    // the second listing is held back by a guard of its own
    let holdSecond = true;
    registerProductProvider({
      area: 'SEL',
      feature: 'PRD-SEL-007 (resume stand-in for this test)',
      name: 'CheckEligibility on resume',
      kind: PROVIDER_KIND.guard,
      fn: async ({ productId }) => (holdSecond && Number(productId) === Number(second.id)
        ? { pass: false, messageKey: 'Sel.ListingNotEligible', message: 'This listing is not eligible.' }
        : { pass: true }),
    });
    const resumed = await resumeListingsAsync({ vendorId: vendor.id, reason: 'Vacation', actor: 'sel' });
    assert.equal(resumed.stillPaused, false, 'no reason remains for the seller');
    assert.equal(resumed.listings, 1, 'one listing came back');
    assert.deepEqual(resumed.productIds.map(Number), [Number(first.id)]);
    assert.equal((await repository('Product').getByIdAsync(Number(first.id))).published, true);
    assert.equal((await repository('Product').getByIdAsync(Number(second.id))).published, false);
    assert.ok(resumed.heldBack.some((h) => Number(h.productId) === Number(second.id)));
    holdSecond = false;
  });

  test('AC-CAT-022-04-04', async () => {
    // "vendor V has a pause reason, when anyone publishes or resumes a listing of V by a lifecycle
    //  action, or a form, bulk edit, import, API call or low-stock re-publish tries to set
    //  Published, then lifecycle actions are refused with message Cat.SellerListingsPaused; the
    //  other paths save Published false"
    const vendor = await repository('Vendor').insertAsync({
      name: `Blocked seller ${n += 1}`, email: `blocked-seller-${n}@example.com`, active: true,
    });
    await onlyQueueAsync({ name: 'Blocked review', steps: [{ order: 1, role: 'Administrators' }] });
    const seller = await createCustomerAsync({
      email: `cat-c-blocked-${n}@example.com`,
      firstName: 'Blocked',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547734${1000 + n}`,
      vendorId: vendor.id,
    });
    const product = await readyProductAsync('Cannot go on sale', { customer: seller });
    await submitListingAsync({ productId: product.id, customer: seller });
    await decideStepAsync({ productId: product.id, decision: 'approve', customer: await adminAsync() });
    await pauseListingsAsync({ vendorId: vendor.id, reason: 'CommissionOverdue', actor: 'sel' });

    const lifecycle = await publishListingAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(lifecycle.ok, false);
    assert.equal(lifecycle.messageKey, 'Cat.SellerListingsPaused');
    assert.equal(lifecycle.rule, 'BR-CAT-030');

    for (const path of ['BulkEditSave', 'ImportManager', 'ApplyLowStockActivityAsync', 'API']) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await updateProductAsync({
        product: product.id, changes: { published: true }, customer: await adminAsync(), path,
      });
      assert.equal(saved.published, false, `${path} saved Published false`);
    }
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).published, false);
  });

  test('AC-CAT-022-04-05', async () => {
    // "a reason code outside Vacation, SellerSuspended, SellerBlacklisted, DocumentExpired,
    //  CommissionOverdue, PerformanceIntervention, when PauseListings or ResumeListings is called,
    //  then it is refused with error Unknown reason and nothing changes"
    const vendor = await repository('Vendor').insertAsync({
      name: `Unknown reason seller ${n += 1}`, email: `unknown-reason-${n}@example.com`, active: true,
    });
    for (const call of [pauseListingsAsync, resumeListingsAsync]) {
      // eslint-disable-next-line no-await-in-loop
      const refused = await call({ vendorId: vendor.id, reason: 'JustBecause', actor: 'sel' });
      assert.equal(refused.ok, false);
      assert.equal(refused.unknownReason, true);
      assert.match(refused.message, /is not a pause reason/);
    }
    const rows = await repository('VendorListingPause')
      .getAllAsync((p) => Number(p.vendorId) === Number(vendor.id));
    assert.equal(rows.length, 0, 'and nothing was written');
  });
});

/* ====================================================== PRD-CAT-023 the versions ==== */

describe('PRD-CAT-023 every version kept', () => {
  test('AC-CAT-023-01-01', async () => {
    // "a product is saved by any path, when the IProductService update or insert override runs,
    //  then a version is written with version number, user, time, source and a snapshot of product
    //  fields, localized values, category mappings, specification attribute mappings, tier prices
    //  and picture references (BR-CAT-014)"
    const staff = await catalogueAsync();
    const category = await saveCategoryAsync({ name: `Version category ${n += 1}`, customer: await adminAsync() });
    const product = await readyProductAsync('Versioned', { categoryIds: [category.category.id] });
    await updateProductAsync({
      product: product.id, changes: { price: 150 }, customer: staff, source: VERSION_SOURCE.import,
    });
    const list = await versionListAsync({ productId: product.id });
    assert.ok(list.versions.length >= 2, 'the insert and the update each wrote one');
    assert.deepEqual(list.versions.map((v) => v.version), list.versions.map((_, i) => i + 1));
    const last = list.versions[list.versions.length - 1];
    assert.equal(last.source, 'import', 'the source is kept');
    assert.equal(last.createdBy, 'catalogue@example.com');
    assert.ok(last.createdOnUtc);

    const rows = await repository('ProductVersion')
      .getAllAsync((v) => Number(v.productId) === Number(product.id));
    const snapshot = rows[rows.length - 1].snapshot;
    assert.equal(snapshot.fields.price, 150);
    assert.deepEqual(snapshot.categoryIds.map(Number), [Number(category.category.id)]);
    assert.equal(snapshot.pictures.length, 1, 'the picture references are in the snapshot');
    for (const part of ['localized', 'specifications', 'tierPrices']) {
      assert.ok(part in snapshot, `the snapshot keeps the ${part}`);
    }
  });

  test('AC-CAT-023-01-02', async () => {
    // "two versions exist, when staff choose compare, then the changed fields are listed with old
    //  and new values"
    const product = await readyProductAsync('Compared');
    await updateProductAsync({
      product: product.id,
      changes: { price: 200, shortDescription: 'Now in a tin.' },
      customer: await catalogueAsync(),
    });
    const compared = await compareVersionsAsync({ productId: product.id, from: 1, to: 2 });
    assert.equal(compared.ok, true, compared.message);
    const price = compared.changes.find((c) => c.field === 'price');
    assert.ok(price, 'the price is listed as changed');
    assert.equal(price.before, 120);
    assert.equal(price.after, 200);
    const description = compared.changes.find((c) => c.field === 'shortDescription');
    assert.equal(description.after, 'Now in a tin.');
    assert.ok(compared.changes.every((c) => String(c.before ?? '') !== String(c.after ?? '')),
      'and nothing unchanged is listed');
  });

  test('AC-CAT-023-01-03', async () => {
    // "staff restore version N, when the restore is confirmed, then a new version is created with
    //  the values of N; the lifecycle rules BR-CAT-005 and BR-CAT-008 apply; the restore is audited
    //  (AUD-CAT-007)"
    const product = await readyProductAsync('Restored');
    await updateProductAsync({
      product: product.id, changes: { price: 300, name: `${product.name} (changed)` }, customer: await catalogueAsync(),
    });
    const bySeller = await restoreVersionAsync({
      productId: product.id, version: 1, customer: await catalogueAsync(),
    });
    assert.equal(bySeller.denied, true, 'restoring needs Misc.Catalogue.Listings.Manage');

    const restored = await restoreVersionAsync({
      productId: product.id, version: 1, customer: await adminAsync(),
    });
    assert.equal(restored.ok, true, restored.message);
    assert.equal(restored.fromVersion, 1);
    assert.equal(restored.newVersion, 3, 'a restore writes a new version');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.price, 120, 'the values of version 1 are back');
    assert.equal(stored.name, product.name);
    assert.equal(stored.published, false, 'and a restore never puts a listing on sale (BR-CAT-005)');

    const trail = await auditTrailAsync({ entity: 'ProductVersion' });
    assert.ok(trail.some((e) => e.event === 'AUD-CAT-007' && e.after?.fromVersion === 1),
      'the restore is audited');
  });

  test('AC-CAT-023-02-01', async () => {
    // "a user edits the product form without saving, when the autosave interval passes, then the
    //  form values are saved to a draft buffer for that user and product; the live product is not
    //  changed"
    const product = await readyProductAsync('Autosaved');
    const saved = await autosaveAsync({
      productId: product.id,
      values: { fullDescription: 'Half a sentence' },
      customer: await catalogueAsync(),
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.productChanged, false);
    assert.equal(saved.intervalStated, false, 'how often the form autosaves has no default');
    assert.match(saved.note, /no default/);
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.fullDescription, 'Complete in every way.', 'the live product is untouched');

    // the buffer belongs to the user who typed it
    const mine = await draftBufferAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(mine.buffer.values.fullDescription, 'Half a sentence');
    const someoneElse = await draftBufferAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(someoneElse.buffer, null, 'and to nobody else');
  });

  test('AC-CAT-023-02-02', async () => {
    // "a draft buffer exists, when the user reopens the product, then they are offered to restore
    //  or discard the draft"
    const product = await readyProductAsync('With a draft');
    await autosaveAsync({
      productId: product.id, values: { shortDescription: 'A draft line' }, customer: await catalogueAsync(),
    });
    const offered = await draftBufferAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.deepEqual(offered.offer, ['restore', 'discard']);
    assert.deepEqual(offered.fields, ['shortDescription']);

    const restored = await resolveDraftBufferAsync({
      productId: product.id, choice: 'restore', customer: await catalogueAsync(),
    });
    assert.equal(restored.ok, true, restored.message);
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.shortDescription, 'A draft line', 'restoring puts the draft on the product');
    const gone = await draftBufferAsync({ productId: product.id, customer: await catalogueAsync() });
    assert.equal(gone.buffer, null, 'and the draft is used up');

    await autosaveAsync({
      productId: product.id, values: { shortDescription: 'Another draft' }, customer: await catalogueAsync(),
    });
    const discarded = await resolveDraftBufferAsync({
      productId: product.id, choice: 'discard', customer: await catalogueAsync(),
    });
    assert.equal(discarded.discarded, true);
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.shortDescription, 'A draft line', 'discarding changes nothing');
  });

  test('AC-CAT-023-02-03', async () => {
    // "another user saved the product after this user opened the form, when this user saves, then
    //  the save is refused with message Cat.EditConflict (BR-CAT-019)"
    const product = await readyProductAsync('Edited by two');
    const openedOnUtc = new Date().toISOString();
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    await updateProductAsync({
      product: product.id, changes: { price: 175 }, customer: await adminAsync(),
    });
    const checked = await editConflictAsync({
      productId: product.id, openedOnUtc, actor: 'catalogue@example.com',
    });
    assert.equal(checked.conflict, true);
    assert.equal(checked.savedBy, 'admin@example.com');

    const refused = await updateProductAsync({
      product: product.id,
      changes: { price: 199 },
      customer: await catalogueAsync(),
      openedOnUtc,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.EditConflict');
    assert.equal(refused.nothingChanged, true);
    assert.equal(refused.rule, 'BR-CAT-019');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.price, 175, 'the other user\'s save stands');

    const reloaded = await updateProductAsync({
      product: product.id,
      changes: { price: 199 },
      customer: await catalogueAsync(),
      openedOnUtc: new Date().toISOString(),
    });
    assert.equal(reloaded.ok, true, 'and the save goes through once the form is reloaded');
  });
});

/* ====================================================== PRD-CAT-043 the moderation == */

describe('PRD-CAT-043 the seller listings staff review', () => {
  test('AC-CAT-043-01-01', async () => {
    // "a seller listing is InReview in a queue the approver is assigned to, when the approver opens
    //  the queue, then the listing is shown with seller, category, submission time, quality-check
    //  result (CAT-005) and policy flags (CAT-021)"
    const queue = await onlyQueueAsync({
      name: 'Seller listings', steps: [{ order: 1, role: 'Administrators' }], forSellers: true,
    });
    const vendors = await repository('Vendor').getAllAsync(() => true);
    const seller = await createCustomerAsync({
      email: `cat-c-worklist-${n += 1}@example.com`,
      firstName: 'Listed',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547735${1000 + n}`,
      vendorId: vendors[0].id,
    });
    const category = await saveCategoryAsync({ name: `Worklist category ${n}`, customer: await adminAsync() });
    const product = await readyProductAsync('In the worklist', {
      customer: seller, categoryIds: [category.category.id],
    });
    await submitListingAsync({ productId: product.id, customer: seller });

    const denied = await queueWorklistAsync({ customer: seller });
    assert.equal(denied.denied, true, 'the queue is for the people who decide');

    const worklist = await queueWorklistAsync({ queueId: queue.id, customer: await adminAsync() });
    assert.equal(worklist.ok, true, worklist.message);
    const row = worklist.items.find((i) => Number(i.productId) === Number(product.id));
    assert.ok(row, 'the listing is in the queue');
    assert.equal(row.sellerName, vendors[0].name, 'with the seller');
    assert.deepEqual(row.categories, [category.category.name], 'the category');
    assert.ok(row.submittedOnUtc, 'when it came in');
    assert.equal(row.quality.maySubmit, true, 'the quality check');
    assert.equal(row.policy.owner, 'PRD-CAT-021', 'and the policy flags');
    assert.equal(row.mineToDecide, true);
    assert.match(worklist.held, /decision WF-ENG pending/);
  });

  test('AC-CAT-043-01-02', async () => {
    // "the approver approves, rejects or requests changes, when the decision is saved, then reject
    //  and request changes need a reason from the configured reason list or free text (message
    //  Cat.ReasonRequired if empty); the state follows SM-CAT-01 and SM-CAT-02; audited
    //  (AUD-CAT-002)"
    await onlyQueueAsync({ name: 'Decided listings', steps: [{ order: 1, role: 'Administrators' }], forSellers: true });
    const product = await readyProductAsync('Decided');
    await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
    const noReason = await decideStepAsync({
      productId: product.id, decision: 'request-changes', customer: await adminAsync(),
    });
    assert.equal(noReason.messageKey, 'Cat.ReasonRequired');

    const decided = await decideStepAsync({
      productId: product.id,
      decision: 'request-changes',
      reason: 'The description is in the wrong language.',
      customer: await adminAsync(),
    });
    assert.equal(decided.ok, true, decided.message);
    assert.equal(decided.state, LISTING_STATE.Draft);
    const steps = await repository('ApprovalStep')
      .getAllAsync((s) => Number(s.productId) === Number(product.id));
    assert.equal(steps[0].state, STEP_STATE.ChangesRequested, 'the step follows SM-CAT-02');
    const trail = await auditTrailAsync({ entity: 'ApprovalStep', entityId: steps[0].id });
    const entry = trail.find((e) => e.event === 'AUD-CAT-002');
    assert.ok(entry, 'the decision is audited');
    assert.equal(entry.after.decision, 'request-changes');
    assert.equal(entry.after.reason, 'The description is in the wrong language.');
    assert.equal(entry.after.round, 1);
  });

  test('AC-CAT-043-02-01', async () => {
    // "a decision is saved, when the seller opens the listing, then the decision, reason and
    //  decision time are shown and the seller is notified by message template
    //  Catalogue.ListingDecision.VendorNotification"
    await onlyQueueAsync({ name: 'Seller sees it', steps: [{ order: 1, role: 'Administrators' }], forSellers: true });
    const vendors = await repository('Vendor').getAllAsync(() => true);
    const seller = await createCustomerAsync({
      email: `cat-c-told-${n += 1}@example.com`,
      firstName: 'Told',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547736${1000 + n}`,
      vendorId: vendors[0].id,
    });
    const product = await readyProductAsync('Seller is told', { customer: seller });
    await submitListingAsync({ productId: product.id, customer: seller });
    const rejected = await decideStepAsync({
      productId: product.id, decision: 'reject', reason: 'The grade is not stated.', customer: await adminAsync(),
    });
    assert.equal(rejected.notified.template, 'Catalogue.ListingDecision.VendorNotification');
    assert.equal(rejected.notified.to, vendors[0].email, 'sent to the seller');
    assert.match(rejected.notified.sentThrough, /PRD-TRK-005/);
    assert.ok(CAT_TEMPLATES.some((t) => t.name === 'Catalogue.ListingDecision.VendorNotification'));
    const template = await repository('MessageTemplate')
      .getOneAsync((t) => t.name === 'Catalogue.ListingDecision.VendorNotification');
    assert.ok(template, 'and the template is installed');

    const shown = await listingDecisionAsync({ productId: product.id });
    assert.equal(shown.decision, LISTING_STATE.Rejected);
    assert.equal(shown.reason, 'The grade is not stated.');
    assert.ok(shown.decidedOnUtc, 'with the time of the decision');
    assert.equal(shown.decidedBy, 'admin@example.com');
  });

  test('AC-CAT-043-03-01', async () => {
    // "a rule sends listings of seller tier T to queue Q, when a seller of tier T submits, then the
    //  listing is in queue Q (BR-CAT-007)"
    await onlyQueueAsync({ name: 'Other sellers', steps: [{ order: 1, role: 'Administrators' }] });
    const tierQueue = await saveQueueAsync({
      name: `Gold sellers ${n += 1}`, steps: [{ order: 1, role: 'Administrators' }], forSellers: true, customer: await adminAsync(),
    });
    const vendor = await repository('Vendor').insertAsync({
      name: `Gold seller ${n}`, email: `gold-seller-${n}@example.com`, active: true, tier: 'Gold',
    });
    await saveAssignmentRuleAsync({
      priority: 5, queueId: tierQueue.queue.id, sellerTier: 'Gold', customer: await adminAsync(),
    });
    const seller = await createCustomerAsync({
      email: `cat-c-gold-${n}@example.com`,
      firstName: 'Gold',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547737${1000 + n}`,
      vendorId: vendor.id,
    });
    const product = await readyProductAsync('From a gold seller', { customer: seller });
    const submitted = await submitListingAsync({ productId: product.id, customer: seller });
    assert.equal(submitted.ok, true, submitted.message);
    assert.equal(submitted.queue, tierQueue.queue.name, 'the tier rule chose the queue');
    assert.equal(submitted.byDefaultQueue, false);
  });

  test('AC-CAT-043-01-03', async () => {
    // "listings submitted by staff (no vendor), when are submitted, then they follow the staff
    //  queue rules of CAT-022, not the seller queue"
    const staffQueue = await onlyQueueAsync({
      name: 'Staff listings', steps: [{ order: 1, role: 'Administrators' }], forSellers: false,
    });
    const sellerQueue = await saveQueueAsync({
      name: `Only sellers ${n += 1}`, steps: [{ order: 1, role: 'Administrators' }], forSellers: true, customer: await adminAsync(),
    });
    const vendors = await repository('Vendor').getAllAsync(() => true);
    await saveAssignmentRuleAsync({
      priority: 20, queueId: sellerQueue.queue.id, vendorId: vendors[0].id, customer: await adminAsync(),
    });
    const staffProduct = await readyProductAsync('By the shop itself');
    assert.equal(staffProduct.vendorId ?? null, null, 'a staff listing has no seller');
    const submitted = await submitListingAsync({ productId: staffProduct.id, customer: await catalogueAsync() });
    assert.equal(submitted.queue, staffQueue.name, 'so it goes to the staff queue');
    const queues = await queuesAsync({});
    assert.ok(queues.some((q) => q.forSellers === true), 'the seller queue is there for seller listings');
  });
});
