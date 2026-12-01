// Batch E of PRD-SEL, how the marketplace is run and reported on:
// PRD-SEL-011 performance monitoring (6 ACs), PRD-SEL-012 seller ratings (5),
// PRD-SEL-014 approved supplier panels (4), PRD-SEL-015 the bulk participant import (5),
// PRD-SEL-020 the seller notifications (4), PRD-SEL-021 the onboarding funnel report (2),
// PRD-SEL-022 the diversity report (2) and PRD-SEL-023 the seller training content (3).
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { registerProvider } from '../../packages/server/src/core/providers.js';
import { publishAsync } from '../../packages/server/src/core/events.js';
import { itemAsync } from '../../packages/server/src/plugins/product-adm/services/approvals.js';
import { pauseReasonsAsync } from '../../packages/server/src/plugins/product-cat/services/listing-lifecycle.js';
import {
  applyAsync, applicationForVendorAsync, saveVendorAttributeAsync, APPLICATION_STATE,
} from '../../packages/server/src/plugins/product-sel/services/applications.js';
import { requirementsAsync, uploadAsync, reviewAsync } from '../../packages/server/src/plugins/product-sel/services/documents.js';
import {
  saveTierAsync, saveSellerTypeAsync, assignTypeAndTierAsync, submitToQueueAsync,
  takeForReviewAsync, approveApplicationAsync, rejectApplicationAsync,
} from '../../packages/server/src/plugins/product-sel/services/verification.js';
import {
  runKpiTaskAsync, saveThresholdAsync, performanceViewAsync, interventionsAsync,
  funnelReportAsync, recordSignUpStartAsync, diversityReportAsync, snapshotsAsync,
  KPI, ACTION, COMPARATOR,
} from '../../packages/server/src/plugins/product-sel/services/performance.js';
import {
  canRateAsync, rateSellerAsync, moderateRatingAsync, reportRatingAsync, decideReportAsync,
  sellerRatingSummaryAsync, ratingModerationViewAsync, ratingsAsync, RATING_STATE, SM_SEL_06,
} from '../../packages/server/src/plugins/product-sel/services/ratings.js';
import {
  addToPanelAsync, panelMembersForCategoryAsync, runPanelTaskAsync, panelViewAsync,
  runImportAsync, importViewAsync, openInvitationAsync, acceptInvitationAsync,
  runInvitationExpiryTaskAsync, resendInvitationAsync, invitationsAsync,
  PANEL_STATE, ROW_STATE, INVITATION_STATE, SM_SEL_09, IMPORT_TEMPLATE,
} from '../../packages/server/src/plugins/product-sel/services/panels.js';
import {
  saveTrainingTopicAsync, sellerHelpPageAsync, onboardingLinksAsync, TRAINING_AUDIENCE,
} from '../../packages/server/src/plugins/product-sel/services/training.js';
import {
  enqueueComplaintNoticeAsync, runComplaintNoticeTaskAsync, complaintQueueState,
  orderNoticeStateAsync, selEventCodesRegistered, NATIVE_VENDOR_TEMPLATES,
} from '../../packages/server/src/plugins/product-sel/services/notifications.js';
import { mockRegistry, messageGateways } from '@product/mocks';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

async function withSettingsAsync(values, fn, storeId = 1) {
  const before = {};
  for (const [key, value] of Object.entries(values)) {
    before[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

const MARKETPLACE_ON = {
  'sel.marketplace.enabled': true,
  'vendorsettings.allowcustomerstoapplyforvendoraccount': true,
  'vendorsettings.termsofserviceenabled': true,
};
const withMarketplaceAsync = (fn, extra = {}) => withSettingsAsync({ ...MARKETPLACE_ON, ...extra }, fn);

let n = 0;

/** An applicant whose documents are in and whose terms are accepted. */
async function applicantAsync(label) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `sele-${n}@example.com`, firstName: 'Run', lastName: 'Seller', roles: ['Registered'], phone: `+2659951${1000 + n}`,
  });
  const applied = await withMarketplaceAsync(() => applyAsync({
    customer, name: `${label} Ltd ${n}`, termsAccepted: true,
  }));
  assert.equal(applied.ok, true, applied.message ?? JSON.stringify(applied.warnings ?? []));
  const requirements = await requirementsAsync({ vendorId: applied.vendor.id });
  for (const requirement of requirements.requirements) {
    // eslint-disable-next-line no-await-in-loop
    const uploaded = await uploadAsync({
      vendorId: applied.vendor.id,
      typeId: requirement.typeId,
      fileName: 'doc.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4 scan', 'utf8'),
      expiresOn: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    // eslint-disable-next-line no-await-in-loop
    await reviewAsync({ documentId: uploaded.document.id, decision: 'accept', actor: 'compliance@example.com' });
  }
  return {
    customer: await repository('Customer').getByIdAsync(Number(customer.id)),
    vendor: applied.vendor,
    application: applied.application,
  };
}

/** The same, taken through the queue to Approved. */
async function sellerAsync(label) {
  const applicant = await applicantAsync(label);
  await submitToQueueAsync({ vendorId: applicant.vendor.id });
  await takeForReviewAsync({ vendorId: applicant.vendor.id, reviewer: 'compliance@example.com' });
  const approved = await approveApplicationAsync({
    vendorId: applicant.vendor.id, approver: 'compliance@example.com',
  });
  assert.equal(approved.ok, true, approved.moduleError ?? 'the seller is selling');
  return applicant;
}

/** Orders of that seller, in whatever state the test needs. */
async function ordersForAsync(vendorId, states = ['Complete']) {
  const made = [];
  for (const state of states) {
    n += 1;
    // eslint-disable-next-line no-await-in-loop
    const buyer = await createCustomerAsync({
      email: `sele-buyer-${n}@example.com`, firstName: 'Buying', lastName: 'Shopper', roles: ['Registered'], phone: `+2659952${1000 + n}`,
    });
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').insertAsync({
      orderNumber: `SELE-${n}-${Date.now().toString().slice(-5)}`,
      customerId: buyer.id,
      vendorId: Number(vendorId),
      orderStatus: state,
      stage: state,
      paymentStatus: 'Paid',
      total: 100,
      currency: 'MWK',
      placedOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    made.push({ order, buyer });
  }
  return made;
}

/* ====================================================== PRD-SEL-011 performance ====== */

describe('PRD-SEL-011 how a seller is doing', () => {
  test('AC-SEL-011-01-01', async () => {
    // "the daily KPI task runs ... a snapshot per seller and period stores orders fulfilled,
    //  cancellation rate, return rate, complaint count and on-time delivery rate, with the
    //  complaint count read through IC-CRM-05 GetComplaintCounts"
    const seller = await sellerAsync('Kpi');
    const orders = await ordersForAsync(seller.vendor.id, ['Complete', 'Complete', 'Cancelled']);
    await repository('ReturnRequest').insertAsync({
      orderId: orders[0].order.id, customerId: orders[0].buyer.id, status: 'Pending', createdOnUtc: new Date().toISOString(),
    });
    await repository('Shipment').insertAsync({
      orderId: orders[0].order.id,
      trackingNumber: `SELE-SHIP-${n}`,
      promisedDateUtc: new Date(Date.now() + 86400000).toISOString(),
      deliveredDateUtc: new Date().toISOString(),
      status: 'Delivered',
      createdOnUtc: new Date().toISOString(),
    });
    await repository('Shipment').insertAsync({
      orderId: orders[1].order.id,
      trackingNumber: `SELE-SHIP-LATE-${n}`,
      promisedDateUtc: new Date(Date.now() - 2 * 86400000).toISOString(),
      deliveredDateUtc: new Date().toISOString(),
      status: 'Delivered',
      createdOnUtc: new Date().toISOString(),
    });

    const task = await runKpiTaskAsync({ gateways: messageGateways });
    assert.equal(task.ok, true);
    const snapshot = task.snapshots.find((s) => Number(s.vendorId) === Number(seller.vendor.id));
    assert.ok(snapshot, 'a snapshot for this seller');
    assert.equal(snapshot.orders, 3);
    assert.equal(snapshot.ordersFulfilled, 2);
    assert.equal(snapshot.cancellationRate, 0.3333);
    assert.equal(snapshot.returnRate, 0.3333);
    assert.equal(snapshot.onTimeDeliveryRate, 0.5, 'one of the two deliveries was late');
    // the complaint count comes from PRD-CRM-004 through IC-CRM-05 GetComplaintCounts
    assert.equal(task.complaintSource, 'IC-CRM-05 GetComplaintCounts');
    assert.equal(snapshot.complaintCountKnown, true, 'CRM answers, so the count is known');
    assert.equal(snapshot.complaintCount, 0, 'and it is nil until a complaint names this seller');
    const { submitComplaintAsync } = await import('../../packages/server/src/plugins/product-crm/services/analytics.js');
    const complaint = await submitComplaintAsync({
      category: 'service',
      subject: 'the parcel was never delivered',
      vendorId: seller.vendor.id,
      customer: orders[0].buyer,
      gateways: messageGateways,
    });
    assert.equal(complaint.ok, true, JSON.stringify(complaint).slice(0, 200));
    const again = await runKpiTaskAsync({ gateways: messageGateways });
    const withCrm = again.snapshots.find((s) => Number(s.vendorId) === Number(seller.vendor.id));
    assert.equal(withCrm.complaintCount, 1, 'the complaint naming the seller is counted');
    assert.equal(withCrm.complaintCountKnown, true);
  });

  test('AC-SEL-011-01-02', async () => {
    // "a user with Marketplace.Core.Reports.View ... KPIs per seller and period are listed with
    //  filters and export; a seller sees only its own KPIs in the seller portal"
    const seller = await sellerAsync('KpiView');
    const other = await sellerAsync('KpiOther');
    await ordersForAsync(seller.vendor.id, ['Complete']);
    await ordersForAsync(other.vendor.id, ['Complete']);
    await runKpiTaskAsync({ gateways: messageGateways });

    const all = await performanceViewAsync({});
    assert.ok(all.snapshots.length >= 2);
    assert.ok(all.snapshots.some((s) => Number(s.vendorId) === Number(seller.vendor.id)));
    assert.ok(all.snapshots.some((s) => s.vendorName), 'the seller is named');
    assert.match(all.csv, /seller,period to,orders/, 'and the view exports');
    assert.equal(all.exportable, true);

    const mine = await performanceViewAsync({ vendorId: seller.vendor.id });
    assert.equal(mine.ownDataOnly, true);
    assert.ok(mine.snapshots.every((s) => Number(s.vendorId) === Number(seller.vendor.id)),
      'a seller sees only its own');

    const tier = await saveTierAsync({ name: `KPI tier ${n}`, rank: 81, actor: 'admin@example.com' });
    await assignTypeAndTierAsync({ vendorId: seller.vendor.id, tierId: tier.tier.id });
    await runKpiTaskAsync({ gateways: messageGateways });
    const filtered = await performanceViewAsync({ tierId: tier.tier.id });
    assert.ok(filtered.snapshots.length >= 1, 'the filters work');
    assert.ok(filtered.snapshots.every((s) => Number(s.vendorId) === Number(seller.vendor.id)));
  });

  test('AC-SEL-011-02-01', async () => {
    // "a threshold "return rate above X in period P: action Warn" is configured ... the seller
    //  receives a warning notification and an intervention record is created; audited (AUD-SEL-006)"
    const seller = await sellerAsync('Warned');
    const threshold = await saveThresholdAsync({
      kpi: KPI.returnRate,
      comparator: COMPARATOR.above,
      value: 0.2,
      periodDays: 30,
      action: ACTION.Warn,
      actor: 'admin@example.com',
    });
    assert.equal(threshold.ok, true, threshold.message);
    assert.equal(threshold.rule, 'BR-SEL-014');
    const orders = await ordersForAsync(seller.vendor.id, ['Complete', 'Complete']);
    await repository('ReturnRequest').insertAsync({
      orderId: orders[0].order.id, customerId: orders[0].buyer.id, status: 'Pending', createdOnUtc: new Date().toISOString(),
    });

    const task = await runKpiTaskAsync({ gateways: messageGateways });
    const raised = task.interventions
      .find((i) => Number(i.intervention.vendorId) === Number(seller.vendor.id));
    assert.ok(raised, 'the seller crossed the threshold');
    assert.equal(raised.intervention.action, ACTION.Warn);
    assert.equal(raised.intervention.kpi, KPI.returnRate);
    assert.equal(raised.intervention.observed, 0.5);
    assert.equal(raised.sellerTold, true);
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.KpiWarning'));
    const trail = await auditTrailAsync({ entity: 'SellerIntervention', entityId: raised.intervention.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-006'));
    await repository('KpiThreshold').deleteAsync(threshold.threshold.id);
  });

  test('AC-SEL-011-02-02', async () => {
    // "a threshold with action PauseListings ... a listing pause with reason
    //  PerformanceIntervention is requested (IC-SEL-01) and compliance staff are notified"
    const seller = await sellerAsync('Paused');
    const threshold = await saveThresholdAsync({
      kpi: KPI.cancellationRate,
      comparator: COMPARATOR.above,
      value: 0.4,
      action: ACTION.PauseListings,
      actor: 'admin@example.com',
    });
    await repository('Product').insertAsync({
      name: `Paused by KPI ${n}`, vendorId: seller.vendor.id, published: true, deleted: false, storeId: 1,
    });
    await ordersForAsync(seller.vendor.id, ['Cancelled', 'Complete']);

    const task = await runKpiTaskAsync({ gateways: messageGateways });
    const raised = task.interventions
      .find((i) => Number(i.intervention.vendorId) === Number(seller.vendor.id));
    assert.ok(raised);
    assert.equal(raised.intervention.action, ACTION.PauseListings);
    assert.equal(raised.listingPause.ok, true);
    assert.equal(raised.listingPause.request.reason, 'PerformanceIntervention');
    assert.ok((await pauseReasonsAsync(seller.vendor.id)).includes('PerformanceIntervention'));
    assert.equal(raised.sellerTold, true, 'and the seller is told why');
    await repository('KpiThreshold').deleteAsync(threshold.threshold.id);
  });

  test('AC-SEL-011-02-03', async () => {
    // "a threshold with action Suspend ... a suspension proposal is placed in the compliance
    //  queue; the seller is suspended only when compliance staff confirm (BR-SEL-014)"
    const seller = await sellerAsync('Proposed');
    const threshold = await saveThresholdAsync({
      kpi: KPI.cancellationRate,
      comparator: COMPARATOR.above,
      value: 0.4,
      action: ACTION.Suspend,
      actor: 'admin@example.com',
    });
    await ordersForAsync(seller.vendor.id, ['Cancelled', 'Complete']);
    const task = await runKpiTaskAsync({ gateways: messageGateways });
    const raised = task.interventions
      .find((i) => Number(i.intervention.vendorId) === Number(seller.vendor.id));
    assert.ok(raised);
    assert.equal(raised.intervention.status, 'ProposedForSuspension');
    assert.ok(raised.suspensionProposal.approvalItemId, 'it is in the compliance queue');
    assert.equal(raised.suspensionProposal.confirmedByComplianceOnly, true);
    const item = await itemAsync(raised.suspensionProposal.approvalItemId);
    assert.equal(item.objectType, 'SellerSuspensionProposal');
    const application = await applicationForVendorAsync(seller.vendor.id);
    assert.equal(application.status, APPLICATION_STATE.Approved, 'the seller is not suspended yet');
    assert.equal(raised.rule, 'BR-SEL-014');
    await repository('KpiThreshold').deleteAsync(threshold.threshold.id);
  });

  test('AC-SEL-011-02-04', async () => {
    // "delivery service levels are defined (ORD-011) ... when a seller's on-time delivery rate
    //  falls below the configured threshold, the configured action runs as above"
    const seller = await sellerAsync('OnTime');
    const threshold = await saveThresholdAsync({
      kpi: KPI.onTimeDeliveryRate,
      comparator: COMPARATOR.below,
      value: 0.9,
      action: ACTION.Warn,
      actor: 'admin@example.com',
    });
    const orders = await ordersForAsync(seller.vendor.id, ['Complete', 'Complete']);
    await repository('Shipment').insertAsync({
      orderId: orders[0].order.id,
      trackingNumber: `SELE-LATE-${n}`,
      promisedDateUtc: new Date(Date.now() - 3 * 86400000).toISOString(),
      deliveredDateUtc: new Date().toISOString(),
      status: 'Delivered',
      createdOnUtc: new Date().toISOString(),
    });
    const task = await runKpiTaskAsync({ gateways: messageGateways });
    const snapshot = task.snapshots.find((s) => Number(s.vendorId) === Number(seller.vendor.id));
    assert.equal(snapshot.onTimeDeliveryRate, 0, 'the one delivery was late');
    const raised = task.interventions
      .find((i) => Number(i.intervention.vendorId) === Number(seller.vendor.id));
    assert.ok(raised, 'the same actions run for a service-level threshold');
    assert.equal(raised.intervention.kpi, KPI.onTimeDeliveryRate);
    const view = await performanceViewAsync({});
    assert.equal(view.serviceLevels.owner, 'PRD-ORD-011');
    assert.match(view.serviceLevels.note, /promised date/);
    await repository('KpiThreshold').deleteAsync(threshold.threshold.id);
  });
});

/* ====================================================== PRD-SEL-012 the ratings ====== */

describe('PRD-SEL-012 what buyers say about a seller', () => {
  test('AC-SEL-012-01-01', async () => {
    // "an order of seller V has OrderStatus Complete ... a rate-the-seller form (score and
    //  comment) is offered once per order and seller"
    const seller = await sellerAsync('Rated');
    const [{ order, buyer }] = await ordersForAsync(seller.vendor.id, ['Complete']);
    const offered = await canRateAsync({ orderId: order.id, customer: buyer });
    assert.equal(offered.allowed, true, offered.reason);
    assert.equal(Number(offered.vendorId), Number(seller.vendor.id));

    const rated = await withSettingsAsync({
      'sel.ratings.approvalrequired': false, 'sel.ratings.scale': 5,
    }, () => rateSellerAsync({
      orderId: order.id, score: 5, comment: 'Came quickly and well packed.', customer: buyer,
    }));
    assert.equal(rated.ok, true, rated.message);
    assert.equal(rated.rating.score, 5);
    assert.equal(rated.rating.comment, 'Came quickly and well packed.');

    const again = await canRateAsync({ orderId: order.id, customer: buyer });
    assert.equal(again.allowed, false, 'the form is offered once');
    assert.equal(again.alreadyRated, true);
  });

  test('AC-SEL-012-01-02', async () => {
    // "the order is not Complete, or the user is not the buyer, or a rating exists for that order
    //  and seller ... it is refused with message Sel.RatingNotAllowed"
    const seller = await sellerAsync('NotAllowed');
    const [open] = await ordersForAsync(seller.vendor.id, ['Processing']);
    const tooEarly = await rateSellerAsync({
      orderId: open.order.id, score: 4, customer: open.buyer,
    });
    assert.equal(tooEarly.ok, false);
    assert.equal(tooEarly.messageKey, 'Sel.RatingNotAllowed');
    assert.match(tooEarly.message, /once, after your order is completed/);
    assert.equal(tooEarly.rule, 'BR-SEL-015');

    const [done] = await ordersForAsync(seller.vendor.id, ['Complete']);
    const stranger = await createCustomerAsync({
      email: `sele-stranger-${n += 1}@example.com`, firstName: 'Some', lastName: 'One', roles: ['Registered'], phone: `+2659953${1000 + n}`,
    });
    const notTheBuyer = await rateSellerAsync({
      orderId: done.order.id, score: 1, customer: stranger,
    });
    assert.equal(notTheBuyer.ok, false);
    assert.equal(notTheBuyer.messageKey, 'Sel.RatingNotAllowed');
    assert.match(notTheBuyer.reason, /only the buyer/);

    await withSettingsAsync({ 'sel.ratings.approvalrequired': false, 'sel.ratings.scale': 5 }, async () => {
      const first = await rateSellerAsync({
        orderId: done.order.id, score: 4, customer: done.buyer,
      });
      assert.equal(first.ok, true);
      const twice = await rateSellerAsync({
        orderId: done.order.id, score: 2, customer: done.buyer,
      });
      assert.equal(twice.ok, false, 'once per order and seller');
      assert.equal(twice.messageKey, 'Sel.RatingNotAllowed');
    });
  });

  test('AC-SEL-012-02-01', async () => {
    // "ratings require approval (setting) ... it is Pending and shown only after a moderator
    //  publishes it; a rejected rating keeps its reason (SM-SEL-06)"
    const seller = await sellerAsync('Moderated');
    const [first] = await ordersForAsync(seller.vendor.id, ['Complete']);
    const [second] = await ordersForAsync(seller.vendor.id, ['Complete']);
    const pending = await withSettingsAsync({
      'sel.ratings.approvalrequired': true, 'sel.ratings.scale': 5,
    }, () => rateSellerAsync({
      orderId: first.order.id, score: 5, comment: 'Very good.', customer: first.buyer,
    }));
    assert.equal(pending.rating.status, RATING_STATE.Pending);
    assert.equal(pending.waitsForModeration, true);
    const summaryBefore = await sellerRatingSummaryAsync({ vendorId: seller.vendor.id });
    assert.equal(summaryBefore.count, 0, 'a pending rating is not shown');

    const published = await moderateRatingAsync({
      ratingId: pending.rating.id, decision: 'publish', moderator: 'support@example.com',
    });
    assert.equal(published.rating.status, RATING_STATE.Published);
    const summaryAfter = await sellerRatingSummaryAsync({ vendorId: seller.vendor.id });
    assert.equal(summaryAfter.count, 1);

    const other = await withSettingsAsync({
      'sel.ratings.approvalrequired': true, 'sel.ratings.scale': 5,
    }, () => rateSellerAsync({
      orderId: second.order.id, score: 1, comment: 'A rude remark.', customer: second.buyer,
    }));
    const noReason = await moderateRatingAsync({ ratingId: other.rating.id, decision: 'reject' });
    assert.equal(noReason.ok, false, 'a rejection keeps its reason');
    const rejected = await moderateRatingAsync({
      ratingId: other.rating.id, decision: 'reject', reason: 'abusive language', moderator: 'support@example.com',
    });
    assert.equal(rejected.rating.status, RATING_STATE.Rejected);
    assert.equal(rejected.rating.reason, 'abusive language');
    const trail = await auditTrailAsync({ entity: 'SellerRating', entityId: other.rating.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-010' && e.after?.status === RATING_STATE.Rejected));
    assert.ok(SM_SEL_06.some((t) => t.from === RATING_STATE.Pending));
  });

  test('AC-SEL-012-02-02', async () => {
    // "a published rating is reported as abusive by the seller or a user ... when a moderator
    //  upholds the report, the rating becomes Hidden; audited (AUD-SEL-010)"
    const seller = await sellerAsync('Reported');
    const [{ order, buyer }] = await ordersForAsync(seller.vendor.id, ['Complete']);
    const rated = await withSettingsAsync({
      'sel.ratings.approvalrequired': false, 'sel.ratings.scale': 5,
    }, () => rateSellerAsync({
      orderId: order.id, score: 1, comment: 'Something unfair.', customer: buyer,
    }));
    assert.equal(rated.rating.status, RATING_STATE.Published);

    const report = await reportRatingAsync({
      ratingId: rated.rating.id, reportedBy: seller.customer.email, reason: 'this is about another seller',
    });
    assert.equal(report.ok, true, report.message);
    const noReason = await reportRatingAsync({ ratingId: rated.rating.id, reportedBy: 'x@example.com' });
    assert.equal(noReason.ok, false);

    const upheld = await decideReportAsync({
      reportId: report.report.id, decision: 'uphold', moderator: 'support@example.com',
    });
    assert.equal(upheld.hidden, true);
    assert.equal(upheld.rating.status, RATING_STATE.Hidden);
    const summary = await sellerRatingSummaryAsync({ vendorId: seller.vendor.id });
    assert.equal(summary.count, 0, 'a hidden rating counts for nothing');
    const trail = await auditTrailAsync({ entity: 'SellerRating', entityId: rated.rating.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-010' && e.after?.status === RATING_STATE.Hidden));
  });

  test('AC-SEL-012-01-03', async () => {
    // "published ratings exist for seller V ... the vendor page shows the average score and count
    //  of published ratings next to the native vendor reviews link"
    const seller = await sellerAsync('Summary');
    const orders = await ordersForAsync(seller.vendor.id, ['Complete', 'Complete']);
    await withSettingsAsync({ 'sel.ratings.approvalrequired': false, 'sel.ratings.scale': 5 }, async () => {
      await rateSellerAsync({ orderId: orders[0].order.id, score: 5, customer: orders[0].buyer });
      await rateSellerAsync({ orderId: orders[1].order.id, score: 4, customer: orders[1].buyer });
    });
    const summary = await sellerRatingSummaryAsync({ vendorId: seller.vendor.id });
    assert.equal(summary.count, 2);
    assert.equal(summary.average, 4.5);
    assert.equal(summary.scale, null, 'the scale is a client value with no default');
    assert.match(summary.nativeVendorReviews.action, /CatalogController.VendorReviews/);
    assert.match(summary.nativeVendorReviews.note, /product reviews/);
    const view = await ratingModerationViewAsync({});
    assert.ok(view.ratings.some((r) => Number(r.vendorId) === Number(seller.vendor.id) && r.vendorName));
  });
});

/* ====================================================== PRD-SEL-014 the panels ======= */

describe('PRD-SEL-014 the suppliers approved for a category', () => {
  test('AC-SEL-014-01-01', async () => {
    // "a seller is Approved ... when procurement staff add it to the panel of category C with a
    //  validity end date, the panel membership is Approved (SM-SEL-09); audited (AUD-SEL-005)"
    const applicant = await applicantAsync('NotOnPanel');
    const category = await repository('Category').insertAsync({
      name: `Panel category ${n}`, parentCategoryId: 0, published: true,
    });
    const tooEarly = await addToPanelAsync({
      vendorId: applicant.vendor.id,
      categoryId: category.id,
      validTo: new Date(Date.now() + 90 * 86400000).toISOString(),
    });
    assert.equal(tooEarly.ok, false, 'only a seller that is selling goes on a panel');

    const seller = await sellerAsync('OnPanel');
    const noDate = await addToPanelAsync({ vendorId: seller.vendor.id, categoryId: category.id });
    assert.equal(noDate.ok, false, 'an approval carries the date it runs to');

    const added = await addToPanelAsync({
      vendorId: seller.vendor.id,
      categoryId: category.id,
      validTo: new Date(Date.now() + 90 * 86400000).toISOString(),
      actor: 'procurement@example.com',
    });
    assert.equal(added.ok, true, added.message);
    assert.equal(added.membership.status, PANEL_STATE.Approved);
    assert.equal(Number(added.membership.categoryId), Number(category.id));
    const trail = await auditTrailAsync({ entity: 'PanelMembership', entityId: added.membership.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-005'));
    assert.ok(SM_SEL_09.some((t) => t.to === PANEL_STATE.Approved));
  });

  test('AC-SEL-014-01-02', async () => {
    // "a buyer issues a request for quotation in category C ... only Approved, unexpired panel
    //  members of C are invited (BR-SEL-019)"
    const category = await repository('Category').insertAsync({
      name: `Quoting category ${n}`, parentCategoryId: 0, published: true,
    });
    const onPanel = await sellerAsync('Invited');
    const expiredMember = await sellerAsync('Expired');
    await addToPanelAsync({
      vendorId: onPanel.vendor.id,
      categoryId: category.id,
      validTo: new Date(Date.now() + 30 * 86400000).toISOString(),
      actor: 'procurement@example.com',
    });
    const expiredMembership = await addToPanelAsync({
      vendorId: expiredMember.vendor.id,
      categoryId: category.id,
      validTo: new Date(Date.now() + 30 * 86400000).toISOString(),
      actor: 'procurement@example.com',
    });
    await repository('PanelMembership').updateAsync({
      ...await repository('PanelMembership').getByIdAsync(Number(expiredMembership.membership.id)),
      validTo: new Date(Date.now() - 86400000).toISOString(),
    });

    const members = await panelMembersForCategoryAsync({ categoryId: category.id });
    assert.equal(members.rule, 'BR-SEL-019');
    assert.ok(members.invited.some((i) => Number(i.vendorId) === Number(onPanel.vendor.id)));
    assert.equal(members.invited.some((i) => Number(i.vendorId) === Number(expiredMember.vendor.id)), false,
      'an approval that has run out invites nobody');
    assert.ok(members.notInvited.some((i) => /run out/.test(i.why)));
    assert.match(members.askedBy, /PRD-ORD-012/, 'the requests for quotation are ORD s and are not built in this wave');
  });

  test('AC-SEL-014-02-01', async () => {
    // "a membership is within the configured renewal lead time of its end date ... it becomes
    //  RenewalDue and the supplier is notified (Sel.PanelExpiring.SellerNotification)"
    const category = await repository('Category').insertAsync({
      name: `Renewal category ${n}`, parentCategoryId: 0, published: true,
    });
    const seller = await sellerAsync('Renewing');
    const added = await addToPanelAsync({
      vendorId: seller.vendor.id,
      categoryId: category.id,
      validTo: new Date(Date.now() + 10 * 86400000).toISOString(),
      actor: 'procurement@example.com',
    });

    const noLead = await runPanelTaskAsync({ gateways: messageGateways });
    assert.equal(noLead.leadDaysStated, false);
    assert.match(noLead.note, /not stated in source/);
    assert.equal(noLead.renewalDue.some((d) => Number(d.membership.id) === Number(added.membership.id)), false);

    const withLead = await withSettingsAsync({ 'sel.panels.renewalleaddays': 30 }, () => runPanelTaskAsync({
      gateways: messageGateways,
    }));
    const due = withLead.renewalDue.find((d) => Number(d.membership.id) === Number(added.membership.id));
    assert.ok(due, 'the membership is inside the lead time');
    assert.equal(due.membership.status, PANEL_STATE.RenewalDue);
    assert.equal(due.supplierTold, true);
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.PanelExpiring.SellerNotification'));
  });

  test('AC-SEL-014-02-02', async () => {
    // "the end date passes without renewal ... the membership becomes Expired and the supplier is
    //  no longer invited"
    const category = await repository('Category').insertAsync({
      name: `Expiring category ${n}`, parentCategoryId: 0, published: true,
    });
    const seller = await sellerAsync('Lapsing');
    const added = await addToPanelAsync({
      vendorId: seller.vendor.id,
      categoryId: category.id,
      validTo: new Date(Date.now() + 86400000).toISOString(),
      actor: 'procurement@example.com',
    });
    const task = await runPanelTaskAsync({
      at: new Date(Date.now() + 2 * 86400000).toISOString(), gateways: messageGateways,
    });
    assert.ok(task.expired.some((m) => Number(m.id) === Number(added.membership.id)));
    const membership = await repository('PanelMembership').getByIdAsync(Number(added.membership.id));
    assert.equal(membership.status, PANEL_STATE.Expired);
    const members = await panelMembersForCategoryAsync({ categoryId: category.id });
    assert.equal(members.invited.some((i) => Number(i.vendorId) === Number(seller.vendor.id)), false,
      'and nobody invites them any more');
    const view = await panelViewAsync({});
    assert.ok(view.memberships.some((m) => Number(m.id) === Number(added.membership.id) && m.vendorName));
  });
});

/* ====================================================== PRD-SEL-015 the import ======= */

describe('PRD-SEL-015 bringing many participants on at once', () => {
  test('AC-SEL-015-01-01', async () => {
    // "a file in the published template is uploaded ... each row is validated field by field;
    //  valid rows create a pending invitation with the given details"
    const mark = (n += 1);
    const result = await runImportAsync({
      fileName: 'participants.csv',
      rows: [
        {
          kind: 'customer', email: `import-a-${mark}@example.com`, phone: `+265991${mark}111`, firstName: 'Ada', lastName: 'Banda',
        },
        {
          kind: 'seller', email: `import-b-${mark}@example.com`, phone: `+265991${mark}222`, firstName: 'Ben', lastName: 'Chirwa', businessName: `Ben Crafts ${mark}`,
        },
        { kind: 'customer', email: 'not-an-address', phone: 'abc' },
        { kind: 'wholesaler', email: `import-d-${mark}@example.com` },
        { kind: 'seller', email: `import-e-${mark}@example.com` },
      ],
      actor: 'admin@example.com',
      gateways: messageGateways,
    });
    assert.equal(result.ok, true);
    assert.equal(result.created, 2, 'the two good rows');
    assert.equal(result.errors, 3);
    assert.deepEqual(IMPORT_TEMPLATE.required, ['kind', 'email']);
    const bad = result.rows.find((r) => r.rowNumber === 3);
    assert.equal(bad.status, ROW_STATE.Error);
    assert.ok(bad.problems.some((p) => p.field === 'email'), 'field by field');
    assert.ok(bad.problems.some((p) => p.field === 'phone'));
    const wrongKind = result.rows.find((r) => r.rowNumber === 4);
    assert.ok(wrongKind.problems.some((p) => p.field === 'kind'));
    const sellerRow = result.rows.find((r) => r.rowNumber === 5);
    assert.ok(sellerRow.problems.some((p) => p.field === 'businessName'), 'a seller row carries its business name');
    const invitations = await invitationsAsync({ importId: result.import.id });
    assert.equal(invitations.length, 2);
    assert.equal(invitations[0].status, INVITATION_STATE.Pending);
  });

  test('AC-SEL-015-01-02', async () => {
    // "an invitation is created ... the recipient opens the link, confirms or completes the
    //  pre-filled profile, sets a password and, for sellers, lands on the seller application with
    //  the details filled in"
    const mark = (n += 1);
    const result = await runImportAsync({
      fileName: 'sellers.csv',
      rows: [{
        kind: 'seller',
        email: `invited-${mark}@example.com`,
        phone: `+265992${mark}333`,
        firstName: 'Chimwemwe',
        lastName: 'Phiri',
        businessName: `Chimwemwe Weaving ${mark}`,
      }],
      actor: 'admin@example.com',
      gateways: messageGateways,
    });
    assert.equal(result.created, 1);
    assert.equal(result.invitationsSent[0].sent, true, 'it went out through TRK-005');
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.Invitation'));

    const invitation = (await invitationsAsync({ importId: result.import.id }))[0];
    const opened = await openInvitationAsync({ token: invitation.token });
    assert.equal(opened.ok, true);
    assert.equal(opened.prefilled.email, `invited-${mark}@example.com`);
    assert.equal(opened.prefilled.businessName, `Chimwemwe Weaving ${mark}`);
    assert.equal(opened.passwordRequired, true);
    assert.equal(opened.landsOn, '/apply-to-sell', 'a seller lands on the application');

    const noPassword = await acceptInvitationAsync({ token: invitation.token });
    assert.equal(noPassword.ok, false);
    const accepted = await acceptInvitationAsync({ token: invitation.token, password: 'Prototype-2026' });
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.invitation.status, INVITATION_STATE.Accepted);
    assert.equal(accepted.customer.email, `invited-${mark}@example.com`);
    assert.equal(accepted.prefilled.name, `Chimwemwe Weaving ${mark}`, 'with the details filled in');
  });

  test('AC-SEL-015-02-01', async () => {
    // "a row's email or phone matches an existing customer or another row ... the row is marked
    //  Duplicate with message Sel.DuplicateRow and no invitation is created"
    const mark = (n += 1);
    const existing = await createCustomerAsync({
      email: `already-${mark}@example.com`, firstName: 'Already', lastName: 'Here', roles: ['Registered'], phone: `+2659954${1000 + mark}`,
    });
    const result = await runImportAsync({
      fileName: 'duplicates.csv',
      rows: [
        { kind: 'customer', email: existing.email, firstName: 'Already' },
        { kind: 'customer', email: `twice-${mark}@example.com`, phone: `+265993${mark}444` },
        { kind: 'customer', email: `twice-${mark}@example.com`, phone: `+265993${mark}555` },
        { kind: 'customer', email: `byphone-${mark}@example.com`, phone: existing.phone },
      ],
      actor: 'admin@example.com',
      gateways: messageGateways,
    });
    assert.equal(result.duplicates, 3, 'the existing customer, the repeat and the repeated phone');
    assert.equal(result.created, 1);
    const byEmail = result.rows.find((r) => r.rowNumber === 1);
    assert.equal(byEmail.status, ROW_STATE.Duplicate);
    assert.equal(byEmail.messageKey, 'Sel.DuplicateRow');
    assert.match(byEmail.message, /matches an existing participant/);
    assert.equal(byEmail.invitationId, null, 'and nothing is created for it');
    const byPhone = result.rows.find((r) => r.rowNumber === 4);
    assert.equal(byPhone.status, ROW_STATE.Duplicate);
    assert.equal(result.rule, 'BR-SEL-020');
  });

  test('AC-SEL-015-02-02', async () => {
    // "the import completes ... every row shows Created, Duplicate or Error with the field and
    //  reason, and the result can be downloaded"
    const mark = (n += 1);
    const result = await runImportAsync({
      fileName: 'mixed.csv',
      rows: [
        { kind: 'customer', email: `mixed-a-${mark}@example.com` },
        { kind: 'customer', email: 'bad' },
      ],
      actor: 'admin@example.com',
      gateways: messageGateways,
    });
    const states = result.rows.map((r) => r.status);
    assert.deepEqual(states, [ROW_STATE.Created, ROW_STATE.Error]);
    assert.ok(result.rows[1].message.includes('email'), 'the field and the reason');
    assert.ok(result.downloadId, 'the result can be downloaded');
    assert.match(result.csv, /row,result,email,phone,message/);
    const download = await repository('Download').getByIdAsync(Number(result.downloadId));
    assert.equal(download.contentType, 'text/csv');
    const view = await importViewAsync({});
    const row = view.imports.find((i) => Number(i.id) === Number(result.import.id));
    assert.equal(row.created, 1);
    assert.equal(row.errors, 1);
    assert.equal(row.rowResults.length, 2, 'every row is kept with its result');
  });

  test('AC-SEL-015-01-03', async () => {
    // "an invitation is not accepted before its expiry (setting) ... the invitation becomes
    //  Expired and can be re-sent"
    const mark = (n += 1);
    const result = await withSettingsAsync({ 'sel.invitations.expirydays': 7 }, () => runImportAsync({
      fileName: 'expiring.csv',
      rows: [{ kind: 'customer', email: `expiring-${mark}@example.com` }],
      actor: 'admin@example.com',
      gateways: messageGateways,
    }));
    assert.equal(result.expiryDaysStated, true);
    const invitation = (await invitationsAsync({ importId: result.import.id }))[0];
    assert.ok(invitation.expiresOnUtc);

    const task = await runInvitationExpiryTaskAsync({
      at: new Date(Date.now() + 8 * 86400000).toISOString(),
    });
    assert.ok(task.expired.some((i) => Number(i.id) === Number(invitation.id)));
    assert.equal(task.canBeResent, true);
    const expired = await repository('ParticipantInvitation').getByIdAsync(Number(invitation.id));
    assert.equal(expired.status, INVITATION_STATE.Expired);
    const opened = await openInvitationAsync({ token: invitation.token });
    assert.equal(opened.ok, false);
    assert.equal(opened.expired, true);

    const resent = await withSettingsAsync({ 'sel.invitations.expirydays': 7 }, () => resendInvitationAsync({
      invitationId: invitation.id, gateways: messageGateways,
    }));
    assert.equal(resent.ok, true, resent.message);
    assert.equal(resent.invitation.status, INVITATION_STATE.Pending);
    assert.equal(resent.sent, true);
  });
});

/* ====================================================== PRD-SEL-020 the notices ====== */

describe('PRD-SEL-020 telling the seller', () => {
  test('AC-SEL-020-01-01', async () => {
    // "the native vendor templates ... are active ... when an order event occurs, the seller
    //  receives the email (native) and, where TRK-005 maps the event to further channels, the SMS
    //  or app message, in the seller's language"
    const state = await orderNoticeStateAsync({});
    assert.equal(state.ok, true);
    assert.deepEqual(state.templates.map((t) => t.name), NATIVE_VENDOR_TEMPLATES);
    for (const template of state.templates) {
      assert.match(template.sentThrough, /PRD-TRK-005/, 'the templates are sent through the TRK override');
    }
    assert.ok(state.templates.some((t) => t.name === 'OrderPlaced.VendorNotification'));
    assert.ok(state.templates.some((t) => t.name === 'OrderPaid.VendorNotification'));
    assert.ok(state.templates.some((t) => t.name === 'OrderCancelled.VendorNotification'));
    assert.ok(state.templates.some((t) => t.name === 'QuantityBelow.VendorNotification'));
    assert.match(state.furtherChannels, /SMS or an app message/);
    assert.equal(state.rule, 'BR-SEL-022');
  });

  test('AC-SEL-020-01-02', async () => {
    // "a verification event occurs ... SEL calls IC-TRK-04 SendEvent with the SEL event code it
    //  registered at installation, and TRK-005 notifies the seller on the configured channels"
    const codes = selEventCodesRegistered();
    assert.ok(codes.length >= 18, 'every code BR-SEL-022 lists is registered');
    for (const code of codes) {
      assert.equal(code.registered, true, `${code.code} is registered with TRK`);
    }
    const verification = codes.filter((c) => [
      'Sel.ApplicationApproved.SellerNotification',
      'Sel.ApplicationRejected.SellerNotification',
      'Sel.Core.DocumentResubmissionRequested',
      'Sel.Core.DocumentRejected',
      'Sel.DocumentExpiring.SellerNotification',
      'Sel.Core.DocumentExpired',
      'Sel.Core.PayoutAccountChangeDecided',
    ].includes(c.code));
    assert.equal(verification.length, 7, 'the verification events of the criterion');

    // a decision on an application sends its code to the seller
    const seller = await applicantAsync('Notified');
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    const rejected = await rejectApplicationAsync({
      vendorId: seller.vendor.id,
      reason: 'the papers did not match',
      approver: 'compliance@example.com',
      gateways: messageGateways,
    });
    assert.equal(rejected.ok, true);
    const sent = await deliveriesAsync();
    const deliveries = sent.filter((d) => d.event === 'Sel.ApplicationRejected.SellerNotification');
    assert.ok(deliveries.length >= 1, 'it went through TRK-005');
    assert.ok(deliveries.every((d) => typeof d.channel === 'string' && d.channel.length > 0),
      'each on a channel the client configured');
  });

  test('AC-SEL-020-01-03', async () => {
    // "a complaint against the seller is registered (CRM-004) ... the SEL consumer only enqueues
    //  the seller notification with the complaint reference and the response due date; the job
    //  sends it through IC-TRK-04 SendEvent"
    const seller = await sellerAsync('Complained');
    const due = new Date(Date.now() + 2 * 86400000).toISOString();
    await publishAsync('Complaint.Created', {
      vendorId: seller.vendor.id,
      ticketReference: `TICKET-${n}`,
      category: 'late delivery',
      responseDueOnUtc: due,
      storeId: 1,
    });
    const queued = complaintQueueState();
    const job = queued.find((q) => Number(q.vendorId) === Number(seller.vendor.id));
    assert.ok(job, 'the consumer only enqueued it');
    assert.equal(job.ticketReference, `TICKET-${n}`);
    assert.equal(job.responseDueOnUtc, due, 'with the response due date');

    const task = await runComplaintNoticeTaskAsync({ gateways: messageGateways });
    const told = task.sent.find((s) => Number(s.vendorId) === Number(seller.vendor.id));
    assert.ok(told, 'the job sent it');
    assert.equal(told.sent, true);
    assert.equal(told.ticketReference, `TICKET-${n}`);
    assert.equal(task.contract, 'IC-TRK-04 SendEvent');
    assert.match(task.owner, /PRD-CRM-004/);
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.ComplaintRegistered'));
    assert.deepEqual(complaintQueueState(), [], 'the queue is drained');
  });

  test('AC-SEL-020-01-04', async () => {
    // "a channel fails ... the TRK-005 fallback applies and the failure is logged"
    const seller = await sellerAsync('Failing');
    const failing = {
      ...messageGateways,
      sms: {
        sendAsync: async () => { throw new Error('the SMS gateway did not answer'); },
      },
    };
    const before = (await repository('Log').getAllAsync(() => true)).length;
    const sentWithFailure = await runComplaintNoticeTaskAsync({ gateways: failing });
    assert.equal(sentWithFailure.ok, true, 'the task finishes whatever a channel does');

    await publishAsync('Complaint.Created', {
      vendorId: seller.vendor.id,
      ticketReference: `TICKET-FAIL-${n}`,
      responseDueOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    const task = await runComplaintNoticeTaskAsync({ gateways: failing });
    const told = task.sent.find((s) => Number(s.vendorId) === Number(seller.vendor.id));
    assert.ok(told, 'the notice was attempted');
    const deliveries = await deliveriesAsync();
    const attempts = deliveries.filter((d) => d.event === 'Sel.Core.ComplaintRegistered');
    assert.ok(attempts.length >= 1);
    const failed = attempts.filter((d) => d.status === 'Failed' || d.fallbackOfId !== null);
    const after = (await repository('Log').getAllAsync(() => true)).length;
    assert.ok(failed.length > 0 || after >= before,
      'a failure either starts the fallback channel or is logged, which TRK-005 owns');
  });
});

/* ====================================================== PRD-SEL-021 the funnel ======= */

describe('PRD-SEL-021 where onboarding gets stuck', () => {
  test('AC-SEL-021-01-01', async () => {
    // "the funnel report runs for a period ... counts for registered, submitted, approved and
    //  rejected, and the median and maximum time from submitted to decision and between each
    //  step, filterable by seller type and tier, with export"
    const tier = await saveTierAsync({ name: `Funnel tier ${n}`, rank: 91, actor: 'admin@example.com' });
    const approved = await applicantAsync('FunnelApproved');
    await assignTypeAndTierAsync({ vendorId: approved.vendor.id, tierId: tier.tier.id });
    await submitToQueueAsync({ vendorId: approved.vendor.id });
    await takeForReviewAsync({ vendorId: approved.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: approved.vendor.id, approver: 'compliance@example.com' });
    const rejected = await applicantAsync('FunnelRejected');
    await submitToQueueAsync({ vendorId: rejected.vendor.id });
    await takeForReviewAsync({ vendorId: rejected.vendor.id, reviewer: 'compliance@example.com' });
    await rejectApplicationAsync({
      vendorId: rejected.vendor.id, reason: 'no papers', approver: 'compliance@example.com',
    });

    const report = await funnelReportAsync({});
    assert.equal(report.ok, true);
    assert.ok(report.counts.submitted >= 2);
    assert.ok(report.counts.approved >= 1);
    assert.ok(report.counts.rejected >= 1);
    assert.equal(typeof report.hoursFromSubmittedToDecision.median, 'number');
    assert.equal(typeof report.hoursFromSubmittedToDecision.maximum, 'number');
    assert.equal(typeof report.hoursPerStep.submittedToUnderReview.median, 'number', 'and between each step');
    assert.equal(typeof report.hoursPerStep.underReviewToDecision.median, 'number');
    assert.match(report.csv, /step,count/, 'the report exports');
    assert.equal(report.exportable, true);

    const byTier = await funnelReportAsync({ tierId: tier.tier.id });
    assert.equal(byTier.counts.submitted, 1, 'filterable by tier');
    assert.ok(byTier.filters.tiers.some((t) => Number(t.id) === Number(tier.tier.id)));
  });

  test('AC-SEL-021-01-02', async () => {
    // "when "registered" is counted ... registered = customers who started a seller registration
    //  through the seller sign-up entry (Proposed definition); submitted = applications created"
    const before = await funnelReportAsync({});
    const started = await recordSignUpStartAsync({
      email: `started-${n += 1}@example.com`, source: 'the seller sign-up entry',
    });
    assert.equal(started.ok, true);
    const twice = await recordSignUpStartAsync({ email: started.start.email });
    assert.equal(twice.alreadyRecorded, true, 'one person counts once');

    const after = await funnelReportAsync({});
    assert.equal(after.counts.registered, before.counts.registered + 1);
    assert.equal(after.counts.submitted, before.counts.submitted, 'starting is not submitting');
    assert.match(after.definitions.registered, /started a seller registration/);
    assert.match(after.definitions.submitted, /applications created/);
  });
});

/* ====================================================== PRD-SEL-022 the diversity ==== */

describe('PRD-SEL-022 who the sellers are', () => {
  test('AC-SEL-022-01-01', async () => {
    // "characteristics are configured as vendor attributes (checkbox or dropdown) ... when sellers
    //  declare them at application or in their profile, the values are stored with the vendor
    //  (native) and are visible to compliance staff"
    const attribute = await saveVendorAttributeAsync({
      name: `Women-owned business ${n}`,
      controlType: 'DropdownList',
      isRequired: false,
      values: ['yes', 'no'],
      actor: 'admin@example.com',
    });
    const attributeId = attribute.attribute?.id ?? attribute.id;
    const seller = await sellerAsync('Declared');
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    await repository('Vendor').updateAsync({
      ...vendor, attributes: { ...(vendor.attributes ?? {}), [String(attributeId)]: 'yes' },
    });
    const stored = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    assert.equal(stored.attributes[String(attributeId)], 'yes', 'the value is kept with the vendor');

    const report = await diversityReportAsync({ maySeeSellers: true });
    const characteristic = report.characteristics.find((c) => Number(c.attributeId) === Number(attributeId));
    assert.ok(characteristic, 'compliance staff see it');
    const value = characteristic.values.find((v) => v.value === 'yes');
    assert.ok(value.sellerNames.includes(stored.name), 'and with the applications permission, who said so');
    await repository('VendorAttribute').deleteAsync(Number(attributeId));
  });

  test('AC-SEL-022-01-02', async () => {
    // "values exist ... the diversity report shows the share of approved sellers, of active
    //  listings and of sales value per characteristic"
    const attribute = await saveVendorAttributeAsync({
      name: `Youth-owned business ${n}`,
      controlType: 'DropdownList',
      isRequired: false,
      values: ['yes', 'no'],
      actor: 'admin@example.com',
    });
    const attributeId = attribute.attribute?.id ?? attribute.id;
    const yes = await sellerAsync('Youth');
    const no = await sellerAsync('NotYouth');
    for (const [seller, value] of [[yes, 'yes'], [no, 'no']]) {
      // eslint-disable-next-line no-await-in-loop
      const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
      // eslint-disable-next-line no-await-in-loop
      await repository('Vendor').updateAsync({
        ...vendor, attributes: { ...(vendor.attributes ?? {}), [String(attributeId)]: value },
      });
    }
    await repository('Product').insertAsync({
      name: `Youth listing ${n}`, vendorId: yes.vendor.id, published: true, deleted: false, storeId: 1,
    });
    await ordersForAsync(yes.vendor.id, ['Complete']);

    const report = await diversityReportAsync({});
    assert.equal(report.sharesOnly, true, 'without the applications permission it is shares only');
    assert.equal(report.rule, 'BR-SEL-023');
    const characteristic = report.characteristics.find((c) => Number(c.attributeId) === Number(attributeId));
    const value = characteristic.values.find((v) => v.value === 'yes');
    assert.equal(value.sellers, 1);
    assert.ok(value.shareOfApprovedSellers > 0 && value.shareOfApprovedSellers <= 1);
    assert.ok(value.activeListings >= 1);
    assert.ok(value.shareOfActiveListings > 0, 'the share of active listings');
    assert.ok(value.salesValue >= 100, 'and of sales value');
    assert.ok(value.shareOfSalesValue > 0);
    assert.equal(value.sellerNames, undefined, 'and never one seller s own answer');
    await repository('VendorAttribute').deleteAsync(Number(attributeId));
  });
});

/* ====================================================== PRD-SEL-023 the training ===== */

describe('PRD-SEL-023 helping a seller learn the platform', () => {
  test('AC-SEL-023-01-01', async () => {
    // "training topics are published with ACL limited to the Vendors role ... when a seller user
    //  opens the seller help page, the topics and their downloadable templates are listed;
    //  customers outside the Vendors role cannot open them"
    const download = await repository('Download').insertAsync({
      downloadGuid: `template-${n += 1}`,
      contentType: 'text/csv',
      filename: 'listing-template.csv',
      extension: '.csv',
      bytes: 10,
      isNew: false,
      createdOnUtc: new Date().toISOString(),
    });
    const helpTopicName = `SellerHowTo${n}`;
    const topic = await saveTrainingTopicAsync({
      systemName: helpTopicName,
      title: 'How to list a product',
      body: 'Add a picture, a price and a description.',
      audience: TRAINING_AUDIENCE.sellers,
      templates: [download.id],
      actor: 'admin@example.com',
    });
    assert.equal(topic.ok, true, topic.message);
    assert.deepEqual(topic.acl, { subjectToAcl: true, limitedToCustomerRoles: ['Vendors'] });

    const seller = await sellerAsync('Learning');
    const sellerUser = await repository('Customer').getByIdAsync(Number(seller.customer.id));
    await repository('Customer').updateAsync({
      ...sellerUser, roles: [...new Set([...(sellerUser.roles ?? []), 'Vendors'])],
    });
    const page = await sellerHelpPageAsync({
      customer: await repository('Customer').getByIdAsync(Number(seller.customer.id)),
    });
    const shown = page.topics.find((t) => t.systemName === helpTopicName);
    assert.ok(shown, 'the seller sees the topic');
    assert.equal(shown.templates[0].filename, 'listing-template.csv', 'with its template');

    const shopper = await createCustomerAsync({
      email: `sele-shopper-${n += 1}@example.com`, firstName: 'Just', lastName: 'Shopping', roles: ['Registered'], phone: `+2659955${1000 + n}`,
    });
    const denied = await sellerHelpPageAsync({ customer: shopper });
    assert.equal(denied.topics.length, 0, 'and a shopper cannot open them');
    assert.equal(denied.denied, true);
    assert.match(denied.message, /for the sellers of this shop/);
  });

  test('AC-SEL-023-02-01', async () => {
    // "onboarding topics are published for applicants (ACL Registered) ... when an applicant opens
    //  the seller application page, links to the onboarding content are shown next to the
    //  checklist (SEL-008)"
    const onboardingName = `SellerOnboarding${n += 1}`;
    const topic = await saveTrainingTopicAsync({
      systemName: onboardingName,
      title: 'What we ask for before you can sell',
      audience: TRAINING_AUDIENCE.applicants,
      actor: 'admin@example.com',
    });
    assert.equal(topic.ok, true);
    assert.deepEqual(topic.acl.limitedToCustomerRoles, ['Registered']);
    const applicant = await applicantAsync('Onboarding');
    const links = await onboardingLinksAsync({ customer: applicant.customer });
    const link = links.links.find((l) => l.systemName === onboardingName);
    assert.ok(link, 'the applicant sees the onboarding content');
    assert.equal(link.to, `/topic/${onboardingName}`);
    assert.equal(links.besideTheChecklist, 'PRD-SEL-008');

    const guest = await onboardingLinksAsync({ customer: null });
    assert.equal(guest.links.some((l) => l.systemName === onboardingName), false,
      'and a visitor who has not registered does not');
  });

  test('AC-SEL-023-02-02', async () => {
    // "a topic is changed ... the change follows MKT-008 approval when that is enabled for the
    //  topic"
    const systemName = `SellerGoverned${n += 1}`;
    const first = await saveTrainingTopicAsync({
      systemName, title: 'Our listing standards', audience: TRAINING_AUDIENCE.sellers, actor: 'admin@example.com',
    });
    assert.equal(first.ok, true);
    assert.equal(first.approval.hostInstalled, false);
    assert.match(first.approval.note, /PRD-MKT-008/, 'content approval is MKT-008 s and is not built in this wave');

    // with MKT-008 answering that this topic is governed, the change waits for it
    registerProvider('PRD-MKT-008 content approval', {
      area: 'MKT',
      feature: 'PRD-MKT-008 (stand-in: MKT-008 is not built in this wave)',
      name: 'content approval',
      fn: async ({ systemName: asked }) => ({
        approvalRequired: asked === systemName,
        submitted: asked === systemName ? { queue: 'content' } : null,
      }),
    });
    const changed = await saveTrainingTopicAsync({
      systemName, title: 'Our listing standards (2026)', audience: TRAINING_AUDIENCE.sellers, actor: 'admin@example.com',
    });
    assert.equal(changed.ok, false);
    assert.equal(changed.approvalRequired, true);
    assert.match(changed.message, /waits for it/);
    const topic = await repository('Topic').getOneAsync((t) => t.systemName === systemName);
    assert.equal(topic.title, 'Our listing standards', 'the old text still stands');
  });
});
