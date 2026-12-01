// Batch F of PRD-ORD: seller offers PRD-ORD-014 (5 ACs), requisition workflows PRD-ORD-015 (5),
// group buying PRD-ORD-023 (4), scheme applications PRD-ORD-024 (5) and Incoterms PRD-ORD-026 (2).
// One test per AC.
//
// ORD-014 is held by K-01 and ORD-015 and ORD-024 by WF-ENG, so each answer carries its label.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { registerProvider } from '../../packages/server/src/core/providers.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import {
  createOfferAsync, submitOfferAsync, decideOfferAsync, runOfferTaskAsync, offersAsync,
  respondToOfferAsync, linkOfferOrderAsync, saveRequestTypeAsync, requestTypesAsync,
  submitRequisitionAsync, decideRequisitionAsync, createGroupDealAsync, pledgeAsync,
  runGroupDealTaskAsync, groupDealsAsync, saveSchemeAsync, applyToSchemeAsync,
  approveApplicationAsync, applicationsAsync, saveIncotermAsync, incotermsAsync,
  chooseIncotermAsync, shippingForIncotermAsync, OFFER_STATE, REQUISITION_STATE, DEAL_STATE,
  APPLICATION_STATE,
} from '../../packages/server/src/plugins/product-ord/services/programmes.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const sellerAsync = () => byEmail('seller@example.com');
// the programmes permission is granted to Administrators by the chapter's own table
const programmeAsync = () => byEmail('admin@example.com');

async function productAsync(m) {
  const seller = await sellerAsync();
  return repository('Product').insertAsync({
    name: `Offered item ${m}`,
    sku: `OFR-${m}`,
    published: true,
    price: 100,
    vendorId: seller.vendorId,
    isShipEnabled: true,
  });
}

/* ======================================= PRD-ORD-014 ================================== */

describe('PRD-ORD-014 seller offers', () => {
  test('AC-ORD-014-01-01', async () => {
    const m = mark();
    const product = await productAsync(m);
    const denied = await createOfferAsync({
      productId: product.id, quantity: 100, price: 90, customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a shopper cannot create an offer');

    const noPrice = await createOfferAsync({
      productId: product.id, quantity: 100, customer: await sellerAsync(),
    });
    assert.equal(noPrice.ok, false, 'an offer states a price or says the price is on request');

    const offer = await createOfferAsync({
      productId: product.id,
      quantity: 500,
      minimumOrderQuantity: 50,
      price: 90,
      validTo: new Date(Date.now() + 30 * DAY).toISOString(),
      terms: 'collection from the warehouse',
      customer: await sellerAsync(),
    });
    assert.equal(offer.ok, true, JSON.stringify(offer).slice(0, 240));
    assert.equal(offer.status, OFFER_STATE.Draft, 'it is saved as a draft');
    assert.equal(offer.offer.remainingQty, 500);
    assert.equal(offer.offer.minimumOrderQuantity, 50);
    assert.equal(offer.stateMachine, 'SM-ORD-05');
    assert.match(offer.label, /decision K-01 pending/);

    const onRequest = await createOfferAsync({
      lot: `lot ${m}`, quantity: 10, priceOnRequest: true, customer: await adminAsync(),
    });
    assert.equal(onRequest.ok, true, 'a lot with the price on request is allowed too');
  });

  test('AC-ORD-014-02-01', async () => {
    const m = mark();
    const product = await productAsync(m);
    const offer = await createOfferAsync({
      productId: product.id, quantity: 100, price: 90, customer: await sellerAsync(),
    });
    await submitOfferAsync({ offerId: offer.offer.id, customer: await sellerAsync() });
    const denied = await decideOfferAsync({
      offerId: offer.offer.id, decision: 'approve', publishOnUtc: new Date().toISOString(), customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'approval needs its own permission');
    assert.equal(denied.permission, 'Orders.Core.Offers.Approve');

    const rejected = await decideOfferAsync({
      offerId: offer.offer.id, decision: 'reject', reason: 'the price is too high', customer: await adminAsync(),
    });
    assert.equal(rejected.ok, true, JSON.stringify(rejected).slice(0, 220));
    assert.equal(rejected.status, OFFER_STATE.Draft, 'a rejection returns it to draft');
    assert.equal(rejected.reason, 'the price is too high', 'with its reason');

    await submitOfferAsync({ offerId: offer.offer.id, customer: await sellerAsync() });
    const approved = await decideOfferAsync({
      offerId: offer.offer.id,
      decision: 'approve',
      publishOnUtc: new Date(Date.now() - 60 * 1000).toISOString(),
      customer: await adminAsync(),
    });
    assert.equal(approved.status, OFFER_STATE.Scheduled, 'an approval schedules it');
    const run = await runOfferTaskAsync({ storeId: 1 });
    assert.ok(
      run.offers.published.some((o) => Number(o.id) === Number(offer.offer.id)),
      `the task publishes it: ${JSON.stringify(run).slice(0, 240)}`,
    );
  });

  test('AC-ORD-014-03-01', async () => {
    const m = mark();
    const product = await productAsync(m);
    const offer = await createOfferAsync({
      productId: product.id, quantity: 100, minimumOrderQuantity: 10, price: 90, customer: await sellerAsync(),
    });
    await submitOfferAsync({ offerId: offer.offer.id, customer: await sellerAsync() });
    await decideOfferAsync({
      offerId: offer.offer.id,
      decision: 'approve',
      publishOnUtc: new Date(Date.now() - 1000).toISOString(),
      customer: await adminAsync(),
    });
    await runOfferTaskAsync({ storeId: 1 });

    const tooFew = await respondToOfferAsync({
      offerId: offer.offer.id, quantity: 5, customer: await buyerAsync(),
    });
    assert.equal(tooFew.ok, false, 'a response below the minimum is refused');

    const responded = await respondToOfferAsync({
      offerId: offer.offer.id, quantity: 20, price: 88, customer: await buyerAsync(),
    });
    assert.equal(responded.ok, true, JSON.stringify(responded).slice(0, 260));
    assert.equal(responded.becameARequest, true, 'the response becomes a request for a quote');
    assert.equal(responded.ranked, false, 'responses are not ranked');
    assert.equal(responded.auction, false, 'and no auction runs');
    assert.equal(responded.rule, 'BR-ORD-063');
    assert.ok(responded.response.requestQuoteId, 'the response keeps its request');
  });

  test('AC-ORD-014-04-01', async () => {
    const m = mark();
    const product = await productAsync(m);
    const offer = await createOfferAsync({
      productId: product.id, quantity: 30, price: 90, customer: await sellerAsync(),
    });
    await submitOfferAsync({ offerId: offer.offer.id, customer: await sellerAsync() });
    await decideOfferAsync({
      offerId: offer.offer.id,
      decision: 'approve',
      publishOnUtc: new Date(Date.now() - 1000).toISOString(),
      customer: await adminAsync(),
    });
    await runOfferTaskAsync({ storeId: 1 });
    const responded = await respondToOfferAsync({
      offerId: offer.offer.id, quantity: 30, customer: await buyerAsync(),
    });
    const buyer = await buyerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `OF-${m}`, customerId: buyer.id, storeId: 1, stage: 'Created', total: 2700,
    });
    const linked = await linkOfferOrderAsync({
      responseId: responded.response.id, orderId: order.id, quoteId: 4242,
    });
    assert.equal(linked.ok, true, JSON.stringify(linked).slice(0, 260));
    assert.equal(linked.remainingQty, 0, 'the remaining quantity is reduced');
    assert.equal(linked.closed, true, 'and the offer closes at zero');
    assert.equal(linked.offer.status, OFFER_STATE.Closed);
    const row = await repository('Order').getByIdAsync(order.id);
    assert.equal(Number(row.offerId), Number(offer.offer.id), 'the order links to the offer');
    assert.equal(Number(row.offerResponseId), Number(responded.response.id), 'the response');
    assert.equal(Number(row.quoteId), 4242, 'and the quote');
  });

  test('AC-ORD-014-01-02', async () => {
    const m = mark();
    const product = await productAsync(m);
    const offer = await createOfferAsync({
      productId: product.id,
      quantity: 100,
      price: 90,
      validTo: new Date(Date.now() - DAY).toISOString(),
      customer: await sellerAsync(),
    });
    await submitOfferAsync({ offerId: offer.offer.id, customer: await sellerAsync() });
    await decideOfferAsync({
      offerId: offer.offer.id,
      decision: 'approve',
      publishOnUtc: new Date(Date.now() - 2000).toISOString(),
      customer: await adminAsync(),
    });
    await runOfferTaskAsync({ storeId: 1 });
    const run = await runOfferTaskAsync({ storeId: 1 });
    const closed = run.offers.closed.find((o) => Number(o.id) === Number(offer.offer.id));
    assert.ok(closed, `the offer closes when its validity passes: ${JSON.stringify(run).slice(0, 240)}`);
    assert.equal(closed.closedBecause, 'its validity passed');
    assert.match(run.shownToBuyers, /no longer shown/);
    const open = await offersAsync({ status: OFFER_STATE.Published });
    assert.ok(!open.some((o) => Number(o.id) === Number(offer.offer.id)));
  });
});

/* ======================================= PRD-ORD-015 ================================== */

describe('PRD-ORD-015 configurable requisition workflows', () => {
  /**
   * The request types are configuration: the KTDA pack carries the three its own chapter names,
   * and no source states any for this store's client, so the tests configure them as an
   * administrator would - which is AC-ORD-015-05-01's own point.
   */
  async function ensureTypesAsync() {
    const admin = await adminAsync();
    for (const type of [
      {
        code: 'custom-blend',
        name: 'Custom blend',
        workflowDefinitionCode: 'custom-blend',
        formSchema: [
          { name: 'blendName', label: 'What should the blend be called?', required: true },
          { name: 'quantityKg', label: 'How many kilograms?', required: true },
          { name: 'notes', label: 'Anything else we should know' },
        ],
      },
      {
        code: 'contract-packaging',
        name: 'Contract packaging',
        workflowDefinitionCode: 'contract-packaging',
        formSchema: [
          { name: 'packSize', label: 'What pack size?', required: true },
          { name: 'quantity', label: 'How many packs?', required: true },
        ],
      },
      {
        code: 'forward-contract',
        name: 'Forward contract',
        workflowDefinitionCode: 'forward-contract',
        formSchema: [
          { name: 'volumeKg', label: 'What volume, in kilograms?', required: true },
          { name: 'deliveryFrom', label: 'From when?', required: true },
          { name: 'deliveryTo', label: 'Until when?', required: true },
        ],
      },
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await saveRequestTypeAsync({ ...type, customer: admin, storeId: 1 });
    }
  }

  test('AC-ORD-015-01-01', async () => {
    await ensureTypesAsync();
    const buyer = await buyerAsync();
    const types = await requestTypesAsync({ storeId: 1 });
    const blend = types.find((t) => t.code === 'custom-blend');
    assert.ok(blend, 'the request type is configuration, not code');
    const incomplete = await submitRequisitionAsync({
      typeCode: 'custom-blend', data: { blendName: 'a blend' }, customer: buyer,
    });
    assert.equal(incomplete.ok, false, 'the form must be complete');
    assert.ok(incomplete.missing.includes('quantityKg'));

    const submitted = await submitRequisitionAsync({
      typeCode: 'custom-blend',
      data: { blendName: `morning blend ${mark()}`, quantityKg: 500, notes: 'for the hotel trade' },
      customer: buyer,
    });
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 260));
    assert.ok([REQUISITION_STATE.Submitted, REQUISITION_STATE.InApproval].includes(submitted.status));
    assert.equal(submitted.workflow.engine, 'PRD-ADM-002', 'the workflow runs on the engine');
    assert.equal(submitted.workflow.definitionCode, 'custom-blend');
    assert.match(submitted.ordStores, /requisition and its form data only/, 'and ORD stores only its own');
    assert.equal(submitted.rule, 'BR-ORD-070');
    assert.match(submitted.label, /decision WF-ENG pending/);
  });

  test('AC-ORD-015-02-01', async () => {
    await ensureTypesAsync();
    const buyer = await buyerAsync();
    const submitted = await submitRequisitionAsync({
      typeCode: 'contract-packaging',
      data: { packSize: '250 g', quantity: 10000 },
      customer: buyer,
    });
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 240));
    assert.equal(submitted.requisition.typeCode, 'contract-packaging');
    assert.equal(submitted.workflow.definitionCode, 'contract-packaging', 'its own workflow starts');
  });

  test('AC-ORD-015-03-01', async () => {
    await ensureTypesAsync();
    const buyer = await buyerAsync();
    const submitted = await submitRequisitionAsync({
      typeCode: 'forward-contract',
      data: { volumeKg: 20000, deliveryFrom: '2027-01-01', deliveryTo: '2027-06-30' },
      customer: buyer,
    });
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 240));
    assert.equal(submitted.requisition.typeCode, 'forward-contract');
    const decided = await decideRequisitionAsync({
      requisitionId: submitted.requisition.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 260));
    assert.equal(decided.contractOwner, 'PRD-ORD-016', 'an approved forward contract becomes a draft contract');
  });

  test('AC-ORD-015-04-01', async () => {
    await ensureTypesAsync();
    const buyer = await buyerAsync();
    const submitted = await submitRequisitionAsync({
      typeCode: 'custom-blend',
      data: { blendName: `another blend ${mark()}`, quantityKg: 100 },
      customer: buyer,
    });
    const noReason = await decideRequisitionAsync({
      requisitionId: submitted.requisition.id, decision: 'reject', customer: await adminAsync(),
    });
    assert.equal(noReason.ok, false, 'a rejection carries a reason');

    const rejected = await decideRequisitionAsync({
      requisitionId: submitted.requisition.id,
      decision: 'reject',
      reason: 'we cannot blend that this season',
      customer: await adminAsync(),
    });
    assert.equal(rejected.ok, true, JSON.stringify(rejected).slice(0, 260));
    assert.equal(rejected.status, REQUISITION_STATE.Rejected, 'and it ends the requisition');
    assert.equal(rejected.queue, 'PRD-ADM-006', 'the decision is taken in the approval queue');
    assert.equal(rejected.buyerSees.reason, 'we cannot blend that this season', 'the buyer sees the reason');

    const approved = await submitRequisitionAsync({
      typeCode: 'custom-blend',
      data: { blendName: `a third blend ${mark()}`, quantityKg: 200 },
      customer: buyer,
    });
    const decided = await decideRequisitionAsync({
      requisitionId: approved.requisition.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.ok(
      [REQUISITION_STATE.Approved, REQUISITION_STATE.InApproval].includes(decided.status),
      'an approval moves it on',
    );
  });

  test('AC-ORD-015-05-01', async () => {
    const m = mark();
    const denied = await saveRequestTypeAsync({
      code: `new-type-${m}`, name: 'A new kind of request', customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'only staff configure a request type');

    const saved = await saveRequestTypeAsync({
      code: `new-type-${m}`,
      name: 'A new kind of request',
      formSchema: [{ name: 'what', label: 'What do you need?', required: true }],
      workflowDefinitionCode: 'custom-blend',
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 240));
    assert.equal(saved.codeDeployed, false, 'with no code deployment');
    assert.match(saved.appearsFor, /buyers in My account/, 'and it appears for buyers');

    const types = await requestTypesAsync({ storeId: 1 });
    assert.ok(types.some((t) => t.code === `new-type-${m}`), 'the new type is in the list');
    const used = await submitRequisitionAsync({
      typeCode: `new-type-${m}`, data: { what: 'something new' }, customer: await buyerAsync(),
    });
    assert.equal(used.ok, true, 'a request of that type can be submitted');
    assert.equal(used.workflow.definitionCode, 'custom-blend', 'and runs through the configured workflow');
  });
});

/* ======================================= PRD-ORD-023 ================================== */

describe('PRD-ORD-023 group buying', () => {
  test('AC-ORD-023-02-01', async () => {
    const m = mark();
    const product = await productAsync(m);
    const denied = await createGroupDealAsync({
      productId: product.id, targetQuantity: 100, groupPrice: 80, deadline: new Date(Date.now() + DAY).toISOString(), customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a deal is created by staff');

    const deal = await createGroupDealAsync({
      productId: product.id,
      targetQuantity: 100,
      groupPrice: 80,
      deadline: new Date(Date.now() + 7 * DAY).toISOString(),
      purchaseWindowHours: 48,
      customer: await programmeAsync(),
    });
    assert.equal(deal.ok, true, JSON.stringify(deal).slice(0, 240));
    assert.equal(deal.shownToBuyers, true, 'buyers see the deal');
    assert.equal(deal.deal.pledgedQuantity, 0, 'with nothing pledged yet');
    const listed = await groupDealsAsync({ storeId: 1 });
    assert.ok(listed.some((d) => Number(d.id) === Number(deal.deal.id)));
  });

  test('AC-ORD-023-01-01', async () => {
    const m = mark();
    const product = await productAsync(m);
    const deal = await createGroupDealAsync({
      productId: product.id,
      targetQuantity: 100,
      groupPrice: 80,
      deadline: new Date(Date.now() + 7 * DAY).toISOString(),
      customer: await programmeAsync(),
    });
    const pledged = await pledgeAsync({
      dealId: deal.deal.id, quantity: 30, customer: await buyerAsync(),
    });
    assert.equal(pledged.ok, true, JSON.stringify(pledged).slice(0, 240));
    assert.equal(pledged.paymentTaken, false, 'no payment is taken');
    assert.equal(pledged.pledgedQuantity, 30, 'and the pledged total is updated');
    const again = await pledgeAsync({
      dealId: deal.deal.id, quantity: 20, customer: await adminAsync(),
    });
    assert.equal(again.pledgedQuantity, 50, 'each pledge adds to the total');
  });

  test('AC-ORD-023-01-02', async () => {
    const m = mark();
    const product = await productAsync(m);
    const deal = await createGroupDealAsync({
      productId: product.id,
      targetQuantity: 40,
      groupPrice: 75,
      deadline: new Date(Date.now() + 7 * DAY).toISOString(),
      purchaseWindowHours: 48,
      customer: await programmeAsync(),
    });
    await pledgeAsync({ dealId: deal.deal.id, quantity: 40, customer: await buyerAsync() });
    const run = await runGroupDealTaskAsync({ storeId: 1 });
    const reached = run.reached.find((d) => Number(d.dealId) === Number(deal.deal.id));
    assert.ok(reached, `the target is reached: ${JSON.stringify(run).slice(0, 240)}`);
    assert.equal(reached.participants, 1, 'each participant is counted');
    assert.ok(reached.told >= 1, 'and told');
    assert.equal(reached.groupPrice, 75, 'at the group price');
    assert.ok(reached.purchaseWindowEndsUtc, 'inside the purchase window');

    // the group price reaches the cart through the catalogue's price seam
    const { providers } = await import('../../packages/server/src/core/providers.js');
    const seam = providers('PRD-CAT-039 price source').find((p) => p.feature === 'PRD-ORD-023');
    assert.ok(seam, 'the price source is registered');
    const priced = await seam.fn({ productId: product.id, customer: await buyerAsync() });
    assert.equal(priced.applies, true, 'and applies for a participant');
    assert.equal(priced.price, 75);
  });

  test('AC-ORD-023-01-03', async () => {
    const m = mark();
    const product = await productAsync(m);
    const deal = await createGroupDealAsync({
      productId: product.id,
      targetQuantity: 1000,
      groupPrice: 70,
      deadline: new Date(Date.now() - DAY).toISOString(),
      customer: await programmeAsync(),
    });
    await pledgeAsync({ dealId: deal.deal.id, quantity: 10, customer: await buyerAsync() });
    const run = await runGroupDealTaskAsync({ storeId: 1 });
    const closed = run.closed.find((d) => Number(d.dealId) === Number(deal.deal.id));
    assert.ok(closed, `the deal closes below target: ${JSON.stringify(run).slice(0, 240)}`);
    assert.equal(closed.orderCreated, false, 'and no order is created');
    assert.ok(closed.told >= 1, 'the participants are told');
    const row = (await groupDealsAsync({ storeId: 1 })).find((d) => Number(d.id) === Number(deal.deal.id));
    assert.equal(row.status, DEAL_STATE.Closed);
  });
});

/* ======================================= PRD-ORD-024 ================================== */

describe('PRD-ORD-024 scheme applications', () => {
  test('AC-ORD-024-01-01', async () => {
    const buyer = await buyerAsync();
    const incomplete = await applyToSchemeAsync({
      schemeCode: 'input-subsidy',
      data: { nationalId: 'MW123' },
      declarations: {},
      customer: buyer,
    });
    assert.equal(incomplete.ok, false, 'the application is validated');
    assert.ok(incomplete.missing.length > 0);
    assert.ok(incomplete.missingDeclarations.includes('truthful'), 'and its declarations are needed');

    const applied = await applyToSchemeAsync({
      schemeCode: 'input-subsidy',
      data: {
        nationalId: `MW${mark()}`, district: 'Central', landSizeHectares: 2, amount: 2500,
      },
      declarations: { truthful: true },
      documents: [{ name: 'identity card', downloadId: null }],
      customer: buyer,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 280));
    assert.ok(applied.reference.startsWith('input-subsidy-'), 'and it gets a reference');
    assert.match(applied.label, /decision WF-ENG pending/);
  });

  test('AC-ORD-024-02-01', async () => {
    const buyer = await buyerAsync();
    const failing = await applyToSchemeAsync({
      schemeCode: 'input-subsidy',
      data: {
        nationalId: `MW${mark()}`, district: 'Central', landSizeHectares: 50, amount: 2500,
      },
      declarations: { truthful: true },
      documents: [{ name: 'identity card' }, { name: 'land certificate' }],
      customer: buyer,
    });
    assert.equal(failing.ok, true, JSON.stringify(failing).slice(0, 260));
    assert.equal(failing.eligibility.passed, false, 'the rules are evaluated');
    assert.equal(failing.status, APPLICATION_STATE.InReview, 'and a failing application goes to review');
    assert.equal(failing.inReviewQueue, true);
    assert.equal(failing.documentsWithIt, 2, 'with all its documents');
  });

  test('AC-ORD-024-02-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    let asked = null;
    registerProvider('IC-FIN-04', {
      area: 'FIN',
      feature: 'PRD-FIN-004',
      name: `the registry of the test ${m}`,
      fn: async (args) => {
        asked = args;
        if (args.operation !== 'CheckEligibility') return { ok: false };
        return {
          ok: true,
          eligible: String(args.data?.nationalId ?? '').endsWith('9'),
          expiry: '2027-12-31',
          registry: 'the programme registry (not named in the source)',
        };
      },
    });
    const eligible = await applyToSchemeAsync({
      schemeCode: 'input-subsidy',
      data: {
        nationalId: 'MW000009', district: 'Central', landSizeHectares: 1, amount: 2000,
      },
      declarations: { truthful: true },
      customer: buyer,
    });
    assert.equal(eligible.ok, true, JSON.stringify(eligible).slice(0, 280));
    assert.equal(asked.operation, 'CheckEligibility', 'the registry check runs through the shared connector');
    assert.equal(eligible.registry.eligible, true);
    assert.match(eligible.roleAddedBy, /PRD-FIN-004/, 'and the role is added by the finance module');
    assert.equal(eligible.status, APPLICATION_STATE.Submitted);

    const notEligible = await applyToSchemeAsync({
      schemeCode: 'input-subsidy',
      data: {
        nationalId: 'MW000001', district: 'Central', landSizeHectares: 1, amount: 2000,
      },
      declarations: { truthful: true },
      customer: buyer,
    });
    assert.equal(notEligible.status, APPLICATION_STATE.InReview, 'a not-eligible answer goes to review');
  });

  test('AC-ORD-024-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveSchemeAsync({
      code: `roomy-${m}`,
      name: 'A scheme with room',
      budget: 10000,
      targeting: { district: ['Central'], defaultAmount: 1000 },
      formSchema: [
        { name: 'district', label: 'District', required: true },
        { name: 'amount', label: 'Amount', required: true },
      ],
      customer: await programmeAsync(),
    });
    const applied = await applyToSchemeAsync({
      schemeCode: `roomy-${m}`,
      data: { district: 'Central', amount: 1000 },
      customer: buyer,
    });
    const denied = await approveApplicationAsync({
      applicationId: applied.application.id, customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'only a programme officer approves');

    const approved = await approveApplicationAsync({
      applicationId: applied.application.id, customer: await programmeAsync(),
    });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 280));
    assert.ok(approved.sanction.reference.startsWith('SAN-'), 'a sanction with its reference');
    assert.equal(approved.sanction.amount, 1000);
    assert.equal(approved.sanction.disbursementInstruction.forModule, 'PRD-PAY-022', 'and a disbursement instruction');
    assert.equal(approved.budgetLeft, 9000, 'the budget is committed');
    const trail = await auditTrailAsync({ entity: 'SchemeApplication', entityId: applied.application.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-001'));

    const offTarget = await applyToSchemeAsync({
      schemeCode: `roomy-${m}`,
      data: { district: 'Northern', amount: 1000 },
      customer: buyer,
    });
    const blocked = await approveApplicationAsync({
      applicationId: offTarget.application.id, customer: await programmeAsync(),
    });
    assert.equal(blocked.ok, false, 'an application outside the targeting rules is not approved');
    assert.ok(blocked.targetingFailures.length > 0);
  });

  test('AC-ORD-024-03-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await saveSchemeAsync({
      code: `tight-${m}`,
      name: 'A scheme with no room left',
      budget: 500,
      targeting: { defaultAmount: 1000 },
      formSchema: [{ name: 'amount', label: 'Amount', required: true }],
      customer: await programmeAsync(),
    });
    const applied = await applyToSchemeAsync({
      schemeCode: `tight-${m}`, data: { amount: 1000 }, customer: buyer,
    });
    const blocked = await approveApplicationAsync({
      applicationId: applied.application.id, customer: await programmeAsync(),
    });
    assert.equal(blocked.ok, false, 'approval is blocked when the budget is used up');
    assert.equal(blocked.status, APPLICATION_STATE.Queued, 'and the application waits for the next allocation');
    const queued = (await applicationsAsync({ status: APPLICATION_STATE.Queued }))
      .find((a) => Number(a.id) === Number(applied.application.id));
    assert.ok(queued);
  });
});

/* ======================================= PRD-ORD-026 ================================== */

describe('PRD-ORD-026 Incoterms', () => {
  test('AC-ORD-026-01-01', async () => {
    const m = mark();
    const terms = await incotermsAsync({ storeId: 1 });
    assert.ok(terms.length > 0, 'the Incoterm list comes from the configuration pack');
    const buyer = await buyerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `IN-${m}`, customerId: buyer.id, storeId: 1, stage: 'Created', total: 100,
    });
    await repository('InvoiceDocument').insertAsync({
      orderId: order.id, type: 'Proforma', number: `PF-${m}`,
    });
    const quote = await repository('Quote').insertAsync({
      requestQuoteId: 1, customerId: buyer.id, status: 'Submitted', storeId: 1,
    });
    const missingPlace = await chooseIncotermAsync({ code: 'CIF', orderId: order.id });
    assert.equal(missingPlace.ok, false, 'the named place is required');
    assert.equal(missingPlace.namedPlaceRequired, true);

    const chosen = await chooseIncotermAsync({
      code: 'CIF', namedPlace: 'Beira', orderId: order.id, quoteId: quote.id,
    });
    assert.equal(chosen.ok, true, JSON.stringify(chosen).slice(0, 260));
    assert.ok(chosen.storedOn.includes('the order'), 'it is stored on the order');
    assert.ok(chosen.storedOn.includes('the quote'), 'the quote');
    assert.ok(chosen.storedOn.includes('the proforma'), 'and the proforma');
    assert.equal(chosen.tokens['Order.Incoterm'], 'CIF', 'and both are document tokens');
    assert.equal(chosen.tokens['Order.IncotermNamedPlace'], 'Beira');
    assert.match(chosen.tokensThrough, /IC-ORD-07/);
    assert.match(chosen.originAndHsCodeTokensBelongTo, /PRD-CAT-015/);
  });

  test('AC-ORD-026-02-01', async () => {
    const carried = await shippingForIncotermAsync({ code: 'CIF' });
    assert.equal(carried.ok, true);
    assert.equal(carried.sellerArrangesCarriage, true);
    assert.equal(carried.deliveryFeeCharged, true, 'the shop charges delivery when it carries');

    const collected = await shippingForIncotermAsync({ code: 'EXW' });
    assert.equal(collected.sellerArrangesCarriage, false);
    assert.equal(collected.deliveryFeeCharged, false, 'no delivery fee is charged');
    assert.equal(collected.shippingOption, 'Buyer-arranged collection', 'and the option says so');

    const m = mark();
    const saved = await saveIncotermAsync({
      code: `FCA${m}`.slice(0, 6),
      name: 'Free carrier',
      sellerArrangesCarriage: false,
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, 'an administrator can add one');
    assert.equal(saved.editionStated, false, 'the edition of the rules is not stated in source');
  });
});
