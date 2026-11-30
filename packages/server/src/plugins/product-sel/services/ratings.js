// PRD-SEL-012 seller ratings.
//
// BR-SEL-015: only the buyer of the order may rate, once per order and seller, and only after the
// order is Complete; whether a rating waits for a moderator is a client setting. SM-SEL-06 is the
// state model, and AUD-SEL-010 records every moderation.
//
// The native vendor reviews page (CatalogController.VendorReviews) keeps the product reviews of
// the seller's products; this is the rating of the seller itself, shown beside it.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';

const now = () => new Date().toISOString();
const ratingRepo = () => repository('SellerRating');
const reportRepo = () => repository('SellerRatingReport');

export const RATING_STATE = {
  Pending: 'Pending', Published: 'Published', Rejected: 'Rejected', Hidden: 'Hidden',
};

/** SM-SEL-06, as the chapter states it. */
export const SM_SEL_06 = [
  {
    from: null,
    trigger: 'buyer posts rating',
    guard: 'BR-SEL-015',
    to: `${RATING_STATE.Pending} (approval on) / ${RATING_STATE.Published} (approval off)`,
    action: '-',
  },
  {
    from: RATING_STATE.Pending,
    trigger: 'moderate',
    to: `${RATING_STATE.Published} / ${RATING_STATE.Rejected}`,
    action: 'AUD-SEL-010',
  },
  {
    from: RATING_STATE.Published,
    trigger: 'abuse report upheld',
    to: RATING_STATE.Hidden,
    action: 'AUD-SEL-010',
  },
];

/** Whether a rating waits for a moderator, and the scale. Client values with no default. */
export async function ratingSettingsAsync(storeId = 1) {
  const approvalRequired = await getSettingAsync('sel.ratings.approvalrequired', storeId);
  const scale = await getSettingAsync('sel.ratings.scale', storeId);
  return {
    approvalRequired: approvalRequired ?? null,
    scale: scale ?? null,
    keys: ['sel.ratings.approvalrequired', 'sel.ratings.scale'],
    notStatedInSource: [
      approvalRequired === undefined || approvalRequired === null ? 'sel.ratings.approvalrequired' : null,
      scale === undefined || scale === null ? 'sel.ratings.scale' : null,
    ].filter(Boolean),
  };
}

/**
 * AC-SEL-012-01-01: the form is offered once per order and seller, to the buyer of that order,
 * after the order is Complete. This is the same check the post goes through, so what the page
 * offers and what the service allows can never differ.
 */
export async function canRateAsync({
  orderId, vendorId = null, customer, storeId = 1,
}) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, allowed: false, message: 'no such order' };
  const seller = vendorId ?? order.vendorId ?? null;
  if (seller === null) {
    return { ok: true, allowed: false, reason: 'this order has no seller of its own to rate' };
  }
  if (!customer || Number(order.customerId) !== Number(customer.id)) {
    return {
      ok: true,
      allowed: false,
      messageKey: 'Sel.RatingNotAllowed',
      message: resource('Sel.RatingNotAllowed'),
      reason: 'only the buyer of the order may rate its seller',
      rule: 'BR-SEL-015',
    };
  }
  const complete = (order.orderStatus ?? order.stage) === 'Complete';
  if (!complete) {
    return {
      ok: true,
      allowed: false,
      messageKey: 'Sel.RatingNotAllowed',
      message: resource('Sel.RatingNotAllowed'),
      reason: `the order is ${order.orderStatus ?? order.stage}, and a seller is rated after it is complete`,
      rule: 'BR-SEL-015',
    };
  }
  const existing = await ratingRepo().getOneAsync((r) => Number(r.orderId) === Number(orderId)
    && Number(r.vendorId) === Number(seller));
  if (existing) {
    return {
      ok: true,
      allowed: false,
      alreadyRated: true,
      rating: existing,
      messageKey: 'Sel.RatingNotAllowed',
      message: resource('Sel.RatingNotAllowed'),
      reason: 'you have already rated this seller for this order',
      rule: 'BR-SEL-015',
    };
  }
  return {
    ok: true, allowed: true, vendorId: Number(seller), settings: await ratingSettingsAsync(storeId),
  };
}

/**
 * AC-SEL-012-01-02 and 02-01: the rating itself. Where the client asks for approval it is Pending
 * until a moderator publishes it; otherwise it is Published at once (SM-SEL-06).
 */
export async function rateSellerAsync({
  orderId, vendorId = null, score, comment = null, customer, storeId = 1,
}) {
  const allowed = await canRateAsync({
    orderId, vendorId, customer, storeId,
  });
  if (allowed.allowed !== true) {
    return {
      ok: false,
      refused: true,
      messageKey: allowed.messageKey ?? 'Sel.RatingNotAllowed',
      message: allowed.message ?? resource('Sel.RatingNotAllowed'),
      reason: allowed.reason,
      rule: 'BR-SEL-015',
    };
  }
  const settings = await ratingSettingsAsync(storeId);
  const highest = settings.scale === null ? null : Number(settings.scale);
  if (score === null || score === undefined || Number(score) < 1
    || (highest !== null && Number(score) > highest)) {
    return {
      ok: false,
      message: highest === null
        ? 'a rating carries a score; the scale is not stated in source, so any score of 1 or more is taken'
        : `a score is between 1 and ${highest}`,
      scaleStated: highest !== null,
    };
  }
  const status = settings.approvalRequired === true ? RATING_STATE.Pending : RATING_STATE.Published;
  const saved = await ratingRepo().insertAsync({
    orderId: Number(orderId),
    vendorId: Number(allowed.vendorId),
    customerId: Number(customer.id),
    score: Number(score),
    comment,
    status,
    moderatedBy: null,
    reason: null,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-010',
    area: 'SEL',
    feature: 'PRD-SEL-012',
    entity: 'SellerRating',
    entityId: saved.id,
    actor: customer.email,
    storeId,
    after: {
      vendorId: saved.vendorId, score: saved.score, status: saved.status, orderId: saved.orderId,
    },
  });
  return {
    ok: true,
    rating: saved,
    status,
    waitsForModeration: status === RATING_STATE.Pending,
    approvalRequiredStated: settings.approvalRequired !== null,
    states: SM_SEL_06,
  };
}

/** AC-SEL-012-02-01: the moderator publishes or rejects, and a rejection keeps its reason. */
export async function moderateRatingAsync({
  ratingId, decision, reason = null, moderator = 'moderator', storeId = 1,
}) {
  const rating = await ratingRepo().getByIdAsync(Number(ratingId));
  if (!rating) return { ok: false, message: 'no such rating' };
  if (rating.status !== RATING_STATE.Pending) {
    return { ok: false, message: `SM-SEL-06 moderates a Pending rating; this one is ${rating.status}` };
  }
  const to = decision === 'publish' ? RATING_STATE.Published : RATING_STATE.Rejected;
  if (to === RATING_STATE.Rejected && !reason) {
    return { ok: false, message: 'a rejected rating keeps its reason', reasonRequired: true };
  }
  const saved = await ratingRepo().updateAsync({
    ...rating, status: to, moderatedBy: moderator, moderatedOnUtc: now(), reason,
  });
  await auditAsync({
    event: 'AUD-SEL-010',
    area: 'SEL',
    feature: 'PRD-SEL-012',
    entity: 'SellerRating',
    entityId: saved.id,
    actor: moderator,
    reason,
    storeId,
    before: { status: rating.status },
    after: { status: saved.status },
  });
  return { ok: true, rating: saved, decision: to };
}

/** AC-SEL-012-02-02: a published rating reported as abusive, and the moderator's answer. */
export async function reportRatingAsync({
  ratingId, reportedBy, reason, storeId = 1,
}) {
  const rating = await ratingRepo().getByIdAsync(Number(ratingId));
  if (!rating) return { ok: false, message: 'no such rating' };
  if (rating.status !== RATING_STATE.Published) {
    return { ok: false, message: 'only a published rating can be reported' };
  }
  if (!reason) return { ok: false, message: 'a report carries its reason' };
  const report = await reportRepo().insertAsync({
    ratingId: Number(ratingId),
    reportedBy,
    reason,
    status: 'Open',
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  return { ok: true, report };
}

export async function decideReportAsync({
  reportId, decision, moderator = 'moderator', note = null, storeId = 1,
}) {
  const report = await reportRepo().getByIdAsync(Number(reportId));
  if (!report) return { ok: false, message: 'no such report' };
  if (report.status !== 'Open') return { ok: false, message: `this report is ${report.status}` };
  const upheld = decision === 'uphold';
  const saved = await reportRepo().updateAsync({
    ...report,
    status: upheld ? 'Upheld' : 'Dismissed',
    decidedBy: moderator,
    decidedOnUtc: now(),
    note,
  });
  let rating = await ratingRepo().getByIdAsync(Number(report.ratingId));
  if (upheld) {
    rating = await ratingRepo().updateAsync({
      ...rating, status: RATING_STATE.Hidden, hiddenOnUtc: now(), hiddenBy: moderator,
    });
    await auditAsync({
      event: 'AUD-SEL-010',
      area: 'SEL',
      feature: 'PRD-SEL-012',
      entity: 'SellerRating',
      entityId: rating.id,
      actor: moderator,
      reason: report.reason,
      storeId,
      before: { status: RATING_STATE.Published },
      after: { status: RATING_STATE.Hidden, reportId: saved.id },
    });
  }
  return {
    ok: true, report: saved, rating, hidden: upheld,
  };
}

export const ratingsAsync = ({ vendorId = null, status = null } = {}) => ratingRepo()
  .getAllAsync((r) => (vendorId === null || Number(r.vendorId) === Number(vendorId))
    && (status === null || r.status === status));

/**
 * AC-SEL-012-01-03: the average score and the count of published ratings, which the vendor page
 * shows beside the native vendor reviews link.
 */
export async function sellerRatingSummaryAsync({ vendorId, storeId = 1 }) {
  const published = (await ratingsAsync({ vendorId, status: RATING_STATE.Published }))
    .filter((r) => Number(r.storeId) === Number(storeId));
  const total = published.reduce((sum, r) => sum + Number(r.score), 0);
  const productIds = (await repository('Product')
    .getAllAsync((p) => Number(p.vendorId) === Number(vendorId) && p.deleted !== true))
    .map((p) => Number(p.id));
  const productReviews = (await repository('ProductReview').getAllAsync(() => true))
    .filter((r) => productIds.includes(Number(r.productId)));
  return {
    ok: true,
    vendorId: Number(vendorId),
    count: published.length,
    average: published.length ? Math.round((total / published.length) * 100) / 100 : null,
    scale: (await ratingSettingsAsync(storeId)).scale,
    nativeVendorReviews: {
      link: `/vendor/${vendorId}/reviews`,
      action: 'CatalogController.VendorReviews',
      productReviews: productReviews.length,
      note: 'the native page lists the product reviews of this seller s products; this summary is the rating of the seller itself',
    },
  };
}

/** The moderation screen. */
export async function ratingModerationViewAsync({ storeId = 1 } = {}) {
  const ratings = await ratingsAsync({});
  const vendors = await repository('Vendor').getAllAsync(() => true);
  const reports = await reportRepo().getAllAsync(() => true);
  return {
    ok: true,
    ratings: ratings
      .filter((r) => Number(r.storeId) === Number(storeId))
      .map((r) => ({
        ...r,
        vendorName: vendors.find((v) => Number(v.id) === Number(r.vendorId))?.name ?? null,
        reports: reports.filter((x) => Number(x.ratingId) === Number(r.id)),
      }))
      .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc))),
    reports,
    settings: await ratingSettingsAsync(storeId),
    states: SM_SEL_06,
    rule: 'BR-SEL-015',
  };
}
