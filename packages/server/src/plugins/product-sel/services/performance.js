// PRD-SEL-011 seller performance monitoring, and PRD-SEL-021 the onboarding funnel report,
// PRD-SEL-022 the diversity report - the three reads the client management asks for.
//
// BR-SEL-014: a threshold has a KPI, a comparator, a value, a period and an action (Warn,
// PauseListings, Suspend). Suspend only proposes; compliance staff confirm.
// BR-SEL-023: a diversity characteristic is a vendor attribute the seller declares; the report
// shows shares, never one seller's values, to anyone without Marketplace.Core.Applications.View.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import { providers } from '../../../core/providers.js';
import { submitAsync } from '../../product-adm/services/approvals.js';
import { requestPauseAsync, PAUSE_REASON } from './documents.js';
import { applicationForVendorAsync, applicationHistoryAsync, vendorAttributesAsync, APPLICATION_STATE } from './applications.js';
import { tiersAsync, sellerTypesAsync } from './verification.js';
import { sendSelEventAsync } from './notifications.js';

const now = () => new Date().toISOString();
const round = (value) => Math.round(Number(value ?? 0) * 10000) / 10000;
const snapshotRepo = () => repository('SellerKpiSnapshot');
const thresholdRepo = () => repository('KpiThreshold');
const interventionRepo = () => repository('SellerIntervention');

export const KPI = {
  ordersFulfilled: 'ordersFulfilled',
  cancellationRate: 'cancellationRate',
  returnRate: 'returnRate',
  complaintCount: 'complaintCount',
  onTimeDeliveryRate: 'onTimeDeliveryRate',
};

export const ACTION = { Warn: 'Warn', PauseListings: 'PauseListings', Suspend: 'Suspend' };

export const COMPARATOR = { above: 'above', below: 'below' };

/* ============================================== the snapshot ======================== */

/** What CRM-004 would answer (IC-CRM-05 GetComplaintCounts). It is not built in this wave. */
async function complaintCountAsync({ vendorId, from, to, storeId = 1 }) {
  const asked = providers('IC-CRM-05');
  if (asked.length === 0) {
    return {
      count: 0,
      hostInstalled: false,
      owner: 'PRD-CRM-004',
      note: 'PRD-CRM-004 owns the complaints and is not built in this wave, so the count is not known',
    };
  }
  for (const provider of asked) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({
        operation: 'GetComplaintCounts', vendorId, from, to, storeId,
      });
      if (answer && answer.count !== undefined) {
        return { count: Number(answer.count), hostInstalled: true, owner: provider.feature };
      }
    } catch { /* the owner answers or it does not */ }
  }
  return { count: 0, hostInstalled: true, owner: asked[0].feature };
}

/**
 * AC-SEL-011-01-01: the daily snapshot per seller and period, from the seller's own orders
 * (single-seller orders, CHK-004), its shipments and its return requests, with the complaint count
 * read from CRM-004 through its contract.
 */
export async function runKpiTaskAsync({
  at = null, periodDays = null, storeId = 1, actor = 'system', gateways = null,
}) {
  const when = at ?? now();
  const days = periodDays ?? await getSettingAsync('sel.kpi.perioddays', storeId) ?? 30;
  const from = new Date(Date.parse(when) - Number(days) * 86400000).toISOString();
  const vendors = await repository('Vendor').getAllAsync((v) => v.deleted !== true);
  const written = [];
  const interventions = [];
  for (const vendor of vendors) {
    const orders = (await repository('Order').getAllAsync((o) => Number(o.vendorId) === Number(vendor.id)))
      .filter((o) => String(o.placedOnUtc ?? o.createdOnUtc ?? '') >= from);
    if (orders.length === 0 && !(await applicationForVendorAsync(vendor.id))) continue;
    const fulfilled = orders.filter((o) => ['Complete', 'Shipped', 'Delivered'].includes(o.orderStatus ?? o.stage)).length;
    const cancelled = orders.filter((o) => (o.orderStatus ?? o.stage) === 'Cancelled').length;
    const orderIds = orders.map((o) => Number(o.id));
    const returns = (await repository('ReturnRequest').getAllAsync(() => true))
      .filter((r) => orderIds.includes(Number(r.orderId)));
    const shipments = (await repository('Shipment').getAllAsync(() => true))
      .filter((s) => orderIds.includes(Number(s.orderId)));
    const delivered = shipments.filter((s) => s.deliveredDateUtc !== null && s.deliveredDateUtc !== undefined);
    const onTime = delivered.filter((s) => !s.promisedDateUtc
      || String(s.deliveredDateUtc) <= String(s.promisedDateUtc));
    // eslint-disable-next-line no-await-in-loop
    const complaints = await complaintCountAsync({
      vendorId: vendor.id, from, to: when, storeId,
    });
    const snapshot = await snapshotRepo().insertAsync({
      vendorId: vendor.id,
      periodFrom: from,
      periodTo: when,
      orders: orders.length,
      ordersFulfilled: fulfilled,
      cancellationRate: orders.length ? round(cancelled / orders.length) : 0,
      returnRate: orders.length ? round(returns.length / orders.length) : 0,
      complaintCount: complaints.count,
      complaintCountKnown: complaints.hostInstalled,
      complaintSource: complaints.owner,
      onTimeDeliveryRate: delivered.length ? round(onTime.length / delivered.length) : null,
      deliveries: delivered.length,
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
    written.push(snapshot);
    // eslint-disable-next-line no-await-in-loop
    const crossed = await applyThresholdsAsync({
      snapshot, actor, storeId, gateways,
    });
    interventions.push(...crossed.interventions);
  }
  return {
    ok: true,
    at: when,
    periodDays: Number(days),
    snapshots: written,
    interventions,
    complaintSource: 'IC-CRM-05 GetComplaintCounts',
  };
}

export const snapshotsAsync = ({ vendorId = null, storeId = 1 } = {}) => snapshotRepo()
  .getAllAsync((s) => (vendorId === null || Number(s.vendorId) === Number(vendorId))
    && Number(s.storeId) === Number(storeId));

/* ============================================== the thresholds ===================== */

export const thresholdsAsync = ({ storeId = 1 } = {}) => thresholdRepo()
  .getAllAsync((t) => Number(t.storeId) === Number(storeId));

/** AC-SEL-011-02-01 to 02-04: a threshold and what it does (BR-SEL-014). */
export async function saveThresholdAsync({
  id = null, kpi, comparator = COMPARATOR.above, value, periodDays = null, action = ACTION.Warn,
  sellerTypeId = null, tierId = null, actor = 'administrator', storeId = 1,
}) {
  if (!Object.values(KPI).includes(kpi)) {
    return { ok: false, message: `${kpi} is not a KPI`, kpis: Object.values(KPI) };
  }
  if (!Object.values(ACTION).includes(action)) {
    return { ok: false, message: `${action} is not an action`, actions: Object.values(ACTION) };
  }
  if (!Object.values(COMPARATOR).includes(comparator)) {
    return { ok: false, message: `${comparator} is not a comparator`, comparators: Object.values(COMPARATOR) };
  }
  if (value === null || value === undefined) return { ok: false, message: 'a threshold carries its value' };
  const existing = id ? await thresholdRepo().getByIdAsync(Number(id)) : null;
  const row = {
    kpi,
    comparator,
    value: Number(value),
    periodDays: periodDays === null ? null : Number(periodDays),
    action,
    sellerTypeId: sellerTypeId === null ? null : Number(sellerTypeId),
    tierId: tierId === null ? null : Number(tierId),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await thresholdRepo().updateAsync({ ...existing, ...row })
    : await thresholdRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-011',
    entity: 'KpiThreshold',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { kpi: existing.kpi, value: existing.value, action: existing.action } : null,
    after: { kpi: saved.kpi, value: saved.value, action: saved.action },
  });
  return { ok: true, threshold: saved, rule: 'BR-SEL-014' };
}

const crosses = (threshold, snapshot) => {
  const value = snapshot[threshold.kpi];
  if (value === null || value === undefined) return false;
  return threshold.comparator === COMPARATOR.above
    ? Number(value) > Number(threshold.value)
    : Number(value) < Number(threshold.value);
};

/** What happens when a seller crosses a threshold: Warn, PauseListings or a Suspend proposal. */
export async function applyThresholdsAsync({
  snapshot, actor = 'system', storeId = 1, gateways = null,
}) {
  const thresholds = await thresholdsAsync({ storeId });
  const application = await applicationForVendorAsync(snapshot.vendorId);
  const interventions = [];
  for (const threshold of thresholds) {
    if (threshold.sellerTypeId !== null && Number(threshold.sellerTypeId) !== Number(application?.sellerTypeId)) continue;
    if (threshold.tierId !== null && Number(threshold.tierId) !== Number(application?.tierId)) continue;
    if (!crosses(threshold, snapshot)) continue;
    // eslint-disable-next-line no-await-in-loop
    const already = await interventionRepo().getOneAsync((i) => Number(i.vendorId) === Number(snapshot.vendorId)
      && Number(i.thresholdId) === Number(threshold.id)
      && i.periodTo === snapshot.periodTo);
    if (already) continue;
    // eslint-disable-next-line no-await-in-loop
    const record = await interventionRepo().insertAsync({
      vendorId: Number(snapshot.vendorId),
      thresholdId: threshold.id,
      kpi: threshold.kpi,
      observed: snapshot[threshold.kpi],
      threshold: threshold.value,
      comparator: threshold.comparator,
      action: threshold.action,
      periodFrom: snapshot.periodFrom,
      periodTo: snapshot.periodTo,
      status: threshold.action === ACTION.Suspend ? 'ProposedForSuspension' : 'Applied',
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
    let pause = null;
    let proposal = null;
    let told = null;
    if (threshold.action === ACTION.Warn || threshold.action === ACTION.PauseListings) {
      // eslint-disable-next-line no-await-in-loop
      told = await sendSelEventAsync({
        code: 'Sel.Core.KpiWarning',
        to: { vendorId: snapshot.vendorId },
        tokens: {
          kpi: threshold.kpi, observed: String(snapshot[threshold.kpi]), threshold: String(threshold.value),
        },
        storeId,
        gateways,
      });
    }
    if (threshold.action === ACTION.PauseListings) {
      // eslint-disable-next-line no-await-in-loop
      pause = await requestPauseAsync({
        vendorId: snapshot.vendorId,
        reason: PAUSE_REASON.PerformanceIntervention,
        actor,
        storeId,
        feature: 'PRD-SEL-011',
      });
    }
    if (threshold.action === ACTION.Suspend) {
      // BR-SEL-014: Suspend only proposes; compliance staff confirm
      // eslint-disable-next-line no-await-in-loop
      proposal = await submitAsync({
        objectType: 'SellerSuspensionProposal',
        objectId: record.id,
        requesterEmail: null,
        summary: `${threshold.kpi} of seller ${snapshot.vendorId} is ${snapshot[threshold.kpi]} (threshold ${threshold.value})`,
        chainCode: 'seller-application',
        sellerTier: null,
      });
      // eslint-disable-next-line no-await-in-loop
      await interventionRepo().updateAsync({
        ...record, approvalItemId: proposal.item?.id ?? null,
      });
    }
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-SEL-006',
      area: 'SEL',
      feature: 'PRD-SEL-011',
      entity: 'SellerIntervention',
      entityId: record.id,
      actor,
      storeId,
      after: {
        vendorId: snapshot.vendorId,
        kpi: threshold.kpi,
        observed: snapshot[threshold.kpi],
        action: threshold.action,
        pauseRequested: pause?.ok === true,
        proposedForSuspension: proposal !== null,
      },
    });
    interventions.push({
      intervention: record,
      sellerTold: told?.ok === true,
      listingPause: pause,
      suspensionProposal: proposal
        ? { approvalItemId: proposal.item?.id ?? null, confirmedByComplianceOnly: true }
        : null,
      rule: 'BR-SEL-014',
    });
  }
  return { ok: true, interventions };
}

export const interventionsAsync = ({ vendorId = null } = {}) => interventionRepo()
  .getAllAsync((i) => (vendorId === null || Number(i.vendorId) === Number(vendorId)));

/**
 * AC-SEL-011-01-02: the performance view. A seller sees only its own, which the route enforces by
 * passing its own vendor id.
 */
export async function performanceViewAsync({
  vendorId = null, storeId = 1, from = null, to = null, sellerTypeId = null, tierId = null,
} = {}) {
  const vendors = await repository('Vendor').getAllAsync(() => true);
  const applications = await repository('SellerApplication').getAllAsync(() => true);
  let rows = await snapshotsAsync({ vendorId, storeId });
  if (from) rows = rows.filter((r) => String(r.periodTo) >= String(from));
  if (to) rows = rows.filter((r) => String(r.periodTo) <= String(to));
  if (sellerTypeId !== null) {
    rows = rows.filter((r) => Number(applications
      .find((a) => Number(a.vendorId) === Number(r.vendorId))?.sellerTypeId) === Number(sellerTypeId));
  }
  if (tierId !== null) {
    rows = rows.filter((r) => Number(applications
      .find((a) => Number(a.vendorId) === Number(r.vendorId))?.tierId) === Number(tierId));
  }
  const withNames = rows
    .map((r) => ({
      ...r,
      vendorName: vendors.find((v) => Number(v.id) === Number(r.vendorId))?.name ?? null,
    }))
    .sort((a, b) => String(b.periodTo).localeCompare(String(a.periodTo)));
  const header = ['seller', 'period to', 'orders', 'fulfilled', 'cancellation rate', 'return rate',
    'complaints', 'on-time delivery'];
  const csv = [header.join(',')].concat(withNames.map((r) => [
    r.vendorName ?? r.vendorId, String(r.periodTo).slice(0, 10), r.orders, r.ordersFulfilled,
    r.cancellationRate, r.returnRate, r.complaintCount, r.onTimeDeliveryRate ?? '',
  ].join(','))).join('\n');
  return {
    ok: true,
    snapshots: withNames,
    thresholds: await thresholdsAsync({ storeId }),
    interventions: await interventionsAsync({ vendorId }),
    kpis: Object.values(KPI),
    actions: Object.values(ACTION),
    comparators: Object.values(COMPARATOR),
    csv,
    exportable: true,
    ownDataOnly: vendorId !== null,
    serviceLevels: {
      owner: 'PRD-ORD-011',
      hostInstalled: providers('ORD-011:service-levels').length > 0,
      note: 'PRD-ORD-011 defines the delivery service levels; the on-time rate here is measured against the promised date of each shipment',
    },
    rule: 'BR-SEL-014',
  };
}

/* ============================================== PRD-SEL-021 the funnel ============== */

const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round(((sorted[middle - 1] + sorted[middle]) / 2) * 100) / 100
    : sorted[middle];
};

/**
 * AC-SEL-021-01-01 and 01-02: how many sellers registered, submitted, were approved or rejected,
 * and how long each step took, from the application history (SM-SEL-01 transitions with times).
 */
export async function funnelReportAsync({
  from = null, to = null, sellerTypeId = null, tierId = null, storeId = 1,
} = {}) {
  const applications = (await repository('SellerApplication').getAllAsync(() => true))
    .filter((a) => Number(a.storeId) === Number(storeId))
    .filter((a) => (from === null || String(a.submittedOnUtc ?? '') >= String(from)))
    .filter((a) => (to === null || String(a.submittedOnUtc ?? '') <= String(to)))
    .filter((a) => (sellerTypeId === null || Number(a.sellerTypeId) === Number(sellerTypeId)))
    .filter((a) => (tierId === null || Number(a.tierId) === Number(tierId)));
  // "registered": the customers who started a seller registration through the seller sign-up
  // entry (the Proposed definition of AC-SEL-021-01-02)
  const started = await repository('SellerSignUpStart').getAllAsync(
    (s) => (from === null || String(s.startedOnUtc) >= String(from))
      && (to === null || String(s.startedOnUtc) <= String(to)),
  );
  const toDecision = [];
  const stepTimes = { submittedToUnderReview: [], underReviewToDecision: [] };
  let approved = 0;
  let rejected = 0;
  for (const application of applications) {
    if (application.status === APPLICATION_STATE.Approved) approved += 1;
    if (application.status === APPLICATION_STATE.Rejected) rejected += 1;
    // eslint-disable-next-line no-await-in-loop
    const history = await applicationHistoryAsync(application.id);
    const submittedAt = Date.parse(application.submittedOnUtc ?? application.createdOnUtc ?? now());
    const review = history.find((h) => h.to === APPLICATION_STATE.UnderReview);
    const decision = history.find((h) => [APPLICATION_STATE.Approved, APPLICATION_STATE.Rejected].includes(h.to));
    if (decision) {
      toDecision.push(Math.round((Date.parse(decision.at) - submittedAt) / 3600000 * 100) / 100);
    }
    if (review) {
      stepTimes.submittedToUnderReview.push(
        Math.round((Date.parse(review.at) - submittedAt) / 3600000 * 100) / 100,
      );
      if (decision) {
        stepTimes.underReviewToDecision.push(
          Math.round((Date.parse(decision.at) - Date.parse(review.at)) / 3600000 * 100) / 100,
        );
      }
    }
  }
  const header = ['step', 'count'];
  const csv = [header.join(',')].concat([
    `registered,${started.length}`,
    `submitted,${applications.length}`,
    `approved,${approved}`,
    `rejected,${rejected}`,
  ]).join('\n');
  return {
    ok: true,
    counts: {
      registered: started.length,
      submitted: applications.length,
      approved,
      rejected,
      underReview: applications.filter((a) => a.status === APPLICATION_STATE.UnderReview).length,
      suspended: applications.filter((a) => a.status === APPLICATION_STATE.Suspended).length,
    },
    hoursFromSubmittedToDecision: { median: median(toDecision), maximum: toDecision.length ? Math.max(...toDecision) : null },
    hoursPerStep: {
      submittedToUnderReview: {
        median: median(stepTimes.submittedToUnderReview),
        maximum: stepTimes.submittedToUnderReview.length ? Math.max(...stepTimes.submittedToUnderReview) : null,
      },
      underReviewToDecision: {
        median: median(stepTimes.underReviewToDecision),
        maximum: stepTimes.underReviewToDecision.length ? Math.max(...stepTimes.underReviewToDecision) : null,
      },
    },
    filters: {
      sellerTypes: await sellerTypesAsync({ storeId }),
      tiers: await tiersAsync({ storeId }),
    },
    definitions: {
      registered: 'customers who started a seller registration through the seller sign-up entry (Proposed)',
      submitted: 'applications created (PRD-SEL-001)',
    },
    csv,
    exportable: true,
  };
}

/** The seller sign-up entry records that someone started, which is what "registered" counts. */
export async function recordSignUpStartAsync({
  customerId = null, email = null, source = 'the seller sign-up entry', storeId = 1,
}) {
  const existing = email
    ? await repository('SellerSignUpStart').getOneAsync((s) => s.email === String(email).toLowerCase())
    : null;
  if (existing) return { ok: true, start: existing, alreadyRecorded: true };
  const start = await repository('SellerSignUpStart').insertAsync({
    customerId: customerId === null ? null : Number(customerId),
    email: email ? String(email).toLowerCase() : null,
    source,
    startedOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, start };
}

/* ============================================== PRD-SEL-022 the diversity ========== */

/**
 * AC-SEL-022-01-01 and 01-02: the characteristics are vendor attributes the seller declares, and
 * the report shows shares - of approved sellers, of active listings and of sales value - never one
 * seller's values to anyone without the applications permission (BR-SEL-023).
 */
export async function diversityReportAsync({
  storeId = 1, from = null, to = null, maySeeSellers = false,
} = {}) {
  const attributes = (await vendorAttributesAsync({ storeId }))
    .filter((a) => a.diversity === true
      || ['DropdownList', 'Checkboxes'].includes(a.controlType));
  const vendors = await repository('Vendor').getAllAsync((v) => v.deleted !== true);
  const applications = await repository('SellerApplication').getAllAsync(() => true);
  const approved = vendors.filter((v) => applications
    .some((a) => Number(a.vendorId) === Number(v.id) && a.status === APPLICATION_STATE.Approved));
  const products = await repository('Product').getAllAsync((p) => p.deleted !== true && p.published === true);
  const orders = (await repository('Order').getAllAsync(() => true))
    .filter((o) => (from === null || String(o.placedOnUtc ?? '') >= String(from)))
    .filter((o) => (to === null || String(o.placedOnUtc ?? '') <= String(to)));
  const characteristics = [];
  for (const attribute of attributes) {
    const values = new Map();
    for (const vendor of approved) {
      const value = (vendor.attributes ?? {})[String(attribute.id)] ?? null;
      if (value === null || String(value).trim() === '') continue;
      const list = values.get(String(value)) ?? [];
      list.push(vendor);
      values.set(String(value), list);
    }
    const perValue = [];
    for (const [value, holders] of values) {
      const ids = holders.map((v) => Number(v.id));
      const listings = products.filter((p) => ids.includes(Number(p.vendorId))).length;
      const sales = orders
        .filter((o) => ids.includes(Number(o.vendorId)))
        .reduce((sum, o) => sum + Number(o.total ?? 0), 0);
      perValue.push({
        value,
        sellers: holders.length,
        shareOfApprovedSellers: approved.length ? round(holders.length / approved.length) : 0,
        activeListings: listings,
        shareOfActiveListings: products.length ? round(listings / products.length) : 0,
        salesValue: Math.round(sales * 100) / 100,
        shareOfSalesValue: orders.length
          ? round(sales / orders.reduce((sum, o) => sum + Number(o.total ?? 0), 0))
          : 0,
        sellerNames: maySeeSellers ? holders.map((v) => v.name) : undefined,
      });
    }
    characteristics.push({
      attributeId: attribute.id,
      name: attribute.name,
      controlType: attribute.controlType,
      values: perValue.sort((a, b) => b.sellers - a.sellers),
    });
  }
  return {
    ok: true,
    characteristics,
    approvedSellers: approved.length,
    activeListings: products.length,
    sharesOnly: maySeeSellers !== true,
    rule: 'BR-SEL-023',
    note: attributes.length === 0
      ? 'no vendor attribute is marked as a characteristic, so there is nothing to report'
      : null,
  };
}
