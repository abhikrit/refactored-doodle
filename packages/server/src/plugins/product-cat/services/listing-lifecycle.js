// CAT - the listing lifecycle: who may change Product.Published, and the vendor pause-reason set.
//
// This is the part of PRD-CAT-022 that the seller features of this wave need, and nothing more:
// PRD-CAT-022 itself (submission, approval steps, its own checks BR-CAT-002 / BR-CAT-011) is not
// built in this wave and is not claimed as built anywhere. It lives here, in CAT, because:
//
//   - decision OVR-REG: CAT-002 owns IProductService, so Product.Published changes only in CAT.
//     SEL never sets it (BR-SEL-005); it asks, through IC-SEL-01, which CAT answers as IC-CAT-03.
//   - BR-CAT-030: the vendor reason set (VendorListingPause) is kept under ILocker key
//     'cat-vendor-listings-{VendorId}' and each listing under 'cat-listing-{ProductId}';
//     a listing resumes only when no reason remains.
//   - IC-CAT-04: before a listing advances, the host calls the publish-guard providers other
//     modules register (SEL-003 tier limits, SEL-007 marketplace rules). A guard that fails
//     stops the listing; the host records nothing else.

import { repository } from '../../../core/repository.js';
import { withLockAsync } from '../../../core/locker.js';
import { auditAsync } from '../../../core/audit.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { publishAsync } from '../../../core/events.js';

const now = () => new Date().toISOString();
const pauseRepo = () => repository('VendorListingPause');
const productRepo = () => repository('Product');

export const vendorListingsLockKey = (vendorId) => `cat-vendor-listings-${vendorId}`;
export const listingLockKey = (productId) => `cat-listing-${productId}`;

/** The reason codes IC-SEL-01 may pass; CAT refuses anything else (IC-SEL-01 "Unknown reason"). */
export const PAUSE_REASON = {
  Vacation: 'Vacation',
  SellerSuspended: 'SellerSuspended',
  SellerBlacklisted: 'SellerBlacklisted',
  DocumentExpired: 'DocumentExpired',
  CommissionOverdue: 'CommissionOverdue',
  PerformanceIntervention: 'PerformanceIntervention',
};

/** The reasons in force for a seller right now. */
export async function pauseReasonsAsync(vendorId) {
  const rows = await pauseRepo().getAllAsync((p) => Number(p.vendorId) === Number(vendorId)
    && p.clearedOnUtc === null);
  return rows.map((r) => r.reason);
}

const vendorProductsAsync = (vendorId) => productRepo()
  .getAllAsync((p) => Number(p.vendorId) === Number(vendorId) && p.deleted !== true);

/**
 * IC-CAT-03 PauseListings. The reason is added to the vendor's set and every listing of that
 * seller is unpublished. Asking twice for the same reason adds nothing (the set is a set).
 */
export async function pauseListingsAsync({
  vendorId, reason, actor = 'system', storeId = 1,
}) {
  if (!Object.values(PAUSE_REASON).includes(reason)) {
    return { ok: false, message: `${reason} is not a pause reason`, unknownReason: true };
  }
  return withLockAsync(vendorListingsLockKey(vendorId), async () => {
    const open = await pauseRepo().getOneAsync((p) => Number(p.vendorId) === Number(vendorId)
      && p.reason === reason && p.clearedOnUtc === null);
    const record = open ?? await pauseRepo().insertAsync({
      vendorId: Number(vendorId),
      reason,
      setBy: actor,
      setOnUtc: now(),
      clearedOnUtc: null,
      clearedBy: null,
      resumedOnUtc: null,
      productIds: [],
      storeId: Number(storeId),
    });
    const products = await vendorProductsAsync(vendorId);
    const paused = [];
    const { pauseListingAsync, LISTING_PAUSE_REASON } = await import('./moderation.js');
    for (const product of products) {
      if (product.published === false) continue;
      // the lifecycle owns the state as well as Published: the listing moves to Paused with
      // reason VendorPause (AC-CAT-022-04-01, SM-CAT-01). It takes the listing lock itself, so
      // this loop holds only the vendor lock (BR-CAT-030).
      // eslint-disable-next-line no-await-in-loop
      const stopped = await pauseListingAsync({
        productId: product.id,
        reason: LISTING_PAUSE_REASON.VendorPause,
        actor,
        storeId,
        system: true,
      });
      if (stopped.ok !== true) {
        // a listing in a state a pause does not apply to still loses Published, because no listing
        // of this seller may be on sale while a reason is in force
        // eslint-disable-next-line no-await-in-loop
        await withLockAsync(listingLockKey(product.id), async () => {
          await productRepo().updateAsync({ ...product, published: false });
        });
      }
      paused.push(product.id);
    }
    // which listings this reason took down, so that a resume brings back those and no others
    await pauseRepo().updateAsync({
      ...await pauseRepo().getByIdAsync(Number(record.id)),
      productIds: [...new Set([...(record.productIds ?? []), ...paused])],
    });
    await auditAsync({
      event: 'AUD-CAT-016',
      area: 'CAT',
      feature: 'PRD-CAT-022 (listing lifecycle: the pause set and Product.Published)',
      entity: 'VendorListingPause',
      entityId: record.id,
      actor,
      storeId,
      after: { vendorId: Number(vendorId), reason, listings: paused.length },
      note: 'CAT owns Product.Published; the reason was asked for through IC-SEL-01',
    });
    return {
      ok: true,
      operation: 'PauseListings',
      vendorId: Number(vendorId),
      reason,
      listings: paused.length,
      productIds: paused,
      reasonsInForce: await pauseReasonsAsync(vendorId),
    };
  });
}

/**
 * IC-CAT-03 ResumeListings. The reason is cleared; the listings come back only when no reason
 * remains (BR-CAT-030, BR-SEL-005). A listing held back by a guard stays unpublished and is
 * reported, because the guard is the one that decides.
 */
export async function resumeListingsAsync({
  vendorId, reason, actor = 'system', storeId = 1,
}) {
  if (!Object.values(PAUSE_REASON).includes(reason)) {
    return { ok: false, message: `${reason} is not a pause reason`, unknownReason: true };
  }
  return withLockAsync(vendorListingsLockKey(vendorId), async () => {
    const open = await pauseRepo().getOneAsync((p) => Number(p.vendorId) === Number(vendorId)
      && p.reason === reason && p.clearedOnUtc === null);
    if (open) {
      await pauseRepo().updateAsync({ ...open, clearedOnUtc: now(), clearedBy: actor });
    }
    const remaining = await pauseReasonsAsync(vendorId);
    if (remaining.length > 0) {
      await auditAsync({
        event: 'AUD-CAT-016',
        area: 'CAT',
        feature: 'PRD-CAT-022 (listing lifecycle: the pause set and Product.Published)',
        entity: 'VendorListingPause',
        entityId: open?.id ?? 0,
        actor,
        storeId,
        after: { vendorId: Number(vendorId), cleared: reason, reasonsInForce: remaining },
        note: 'the listings stay paused: another reason remains (BR-CAT-030)',
      });
      return {
        ok: true,
        operation: 'ResumeListings',
        vendorId: Number(vendorId),
        reason,
        listings: 0,
        stillPaused: true,
        reasonsInForce: remaining,
      };
    }
    // only the listings a pause took down come back - a product that was never published stays
    // unpublished, because nothing here published it in the first place
    const cleared = await pauseRepo().getAllAsync((p) => Number(p.vendorId) === Number(vendorId)
      && p.clearedOnUtc !== null && p.resumedOnUtc === null);
    const toResume = [...new Set(cleared.flatMap((p) => p.productIds ?? []))];
    const resumed = [];
    const heldBack = [];
    for (const productId of toResume) {
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(productId));
      if (!product || product.deleted === true || product.published === true) continue;
      // eslint-disable-next-line no-await-in-loop
      const guard = await runPublishGuardsAsync({ product, stage: 'Publish', actor, storeId });
      if (guard.pass !== true) { heldBack.push({ productId: product.id, failed: guard.failed }); continue; }
      // AC-CAT-022-04-03: the reason VendorPause is removed and the listing returns to Published
      // only when it carries no other pause reason. The lifecycle takes the listing lock itself.
      // eslint-disable-next-line no-await-in-loop
      const { resumeListingAsync, LISTING_PAUSE_REASON } = await import('./moderation.js');
      // eslint-disable-next-line no-await-in-loop
      const back = await resumeListingAsync({
        productId: product.id,
        reason: LISTING_PAUSE_REASON.VendorPause,
        actor,
        storeId,
        system: true,
      });
      if (back.ok === true && back.published === true) {
        resumed.push(product.id);
      } else if (back.ok === true) {
        heldBack.push({ productId: product.id, pauseReasons: back.pauseReasons ?? [] });
      } else {
        // a listing with no state row of its own (nothing ever moved it) comes back the plain way
        // eslint-disable-next-line no-await-in-loop
        await withLockAsync(listingLockKey(product.id), async () => {
          await productRepo().updateAsync({ ...product, published: true });
        });
        resumed.push(product.id);
      }
    }
    for (const row of cleared) {
      // eslint-disable-next-line no-await-in-loop
      await pauseRepo().updateAsync({ ...row, resumedOnUtc: now() });
    }
    await auditAsync({
      event: 'AUD-CAT-016',
      area: 'CAT',
      feature: 'PRD-CAT-022 (listing lifecycle: the pause set and Product.Published)',
      entity: 'VendorListingPause',
      entityId: open?.id ?? 0,
      actor,
      storeId,
      after: { vendorId: Number(vendorId), cleared: reason, listings: resumed.length },
    });
    return {
      ok: true,
      operation: 'ResumeListings',
      vendorId: Number(vendorId),
      reason,
      listings: resumed.length,
      productIds: resumed,
      heldBack,
      stillPaused: false,
      reasonsInForce: [],
    };
  });
}

/**
 * IC-CAT-04: the publish guards of the other modules, in their registered order. A provider that
 * throws fails closed - a listing never advances on an error.
 */
export async function runPublishGuardsAsync({
  product, stage = 'Publish', actor = 'system', storeId = 1,
}) {
  const failed = [];
  const asked = [];
  for (const provider of providers('IC-CAT-04')) {
    let answer;
    try {
      // eslint-disable-next-line no-await-in-loop
      answer = await provider.fn({
        product,
        productId: product?.id ?? null,
        vendorId: product?.vendorId ?? null,
        stage,
        actor,
        storeId,
      });
    } catch (err) {
      answer = { pass: false, message: `${provider.feature} could not answer: ${err.message}` };
    }
    asked.push({ feature: provider.feature, pass: answer?.pass !== false });
    if (answer?.pass === false) {
      failed.push({
        feature: provider.feature,
        messageKey: answer.messageKey ?? null,
        message: answer.message ?? null,
        failedRules: answer.failedRules ?? [],
      });
    }
  }
  return {
    pass: failed.length === 0, failed, asked, stage, contract: 'IC-CAT-04',
  };
}

/**
 * The CAT-002 host path that would set Published. Every publish path goes through it, so a
 * product held back by a guard or by a pause reason stays unpublished whichever way it is saved
 * (admin create and edit, bulk edit, import, and the native low-stock republish).
 */
export async function setPublishedAsync({
  productId, published, actor = 'administrator', path = 'Admin ProductController.Edit', storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (published !== true) {
    return withLockAsync(listingLockKey(productId), async () => {
      const saved = await productRepo().updateAsync({ ...product, published: false });
      return { ok: true, product: saved, published: false, path };
    });
  }
  const reasons = product.vendorId ? await pauseReasonsAsync(product.vendorId) : [];
  if (reasons.length > 0) {
    return {
      ok: false,
      refused: true,
      published: false,
      path,
      pauseReasons: reasons,
      message: `the listings of this seller are paused (${reasons.join(', ')})`,
      rule: 'BR-SEL-005',
    };
  }
  const guard = await runPublishGuardsAsync({
    product, stage: 'Publish', actor, storeId,
  });
  if (guard.pass !== true) {
    return {
      ok: false,
      refused: true,
      published: false,
      path,
      refusedBy: guard.failed.map((f) => f.feature),
      messageKey: guard.failed[0]?.messageKey ?? null,
      message: guard.failed.map((f) => f.message).filter(Boolean).join(' '),
      failed: guard.failed,
      contract: 'IC-CAT-04',
    };
  }
  return withLockAsync(listingLockKey(productId), async () => {
    const saved = await productRepo().updateAsync({ ...product, published: true });
    // the listing went on sale: the modules that charge for that (SEL-016) are told, and their
    // consumers only enqueue the work
    await publishAsync('ListingPublishedEvent', { product: saved, vendorId: saved.vendorId ?? null });
    return {
      ok: true, product: saved, published: true, path, guard,
    };
  });
}

/**
 * IC-CAT-04 stage Submit: the same guards, asked when a product is submitted for review, before
 * anything is published. AC-SEL-007-02-03 asks for every path, so the stage is an input.
 */
export async function submitForReviewAsync({
  productId, actor = 'seller', storeId = 1, path = 'Admin ProductController.Create',
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const guard = await runPublishGuardsAsync({
    product, stage: 'Submit', actor, storeId,
  });
  return {
    ok: guard.pass === true,
    advanced: guard.pass === true,
    stage: 'Submit',
    path,
    messageKey: guard.failed[0]?.messageKey ?? null,
    message: guard.failed.map((f) => f.message).filter(Boolean).join(' ') || null,
    failed: guard.failed,
    note: guard.pass === true
      ? 'the guards passed; PRD-CAT-022 continues with its own checks and approval steps, which are not built in this wave'
      : null,
  };
}

/**
 * Native: CategoryService.CanVendorAddProductsAsync. A category flagged RestrictFromVendors
 * takes no seller products at all (AC-SEL-007-02-01).
 */
export async function canVendorAddProductsAsync(categoryId) {
  const category = await repository('Category').getByIdAsync(Number(categoryId));
  if (!category) return { ok: false, message: 'no such category' };
  if (category.restrictFromVendors === true) {
    return {
      ok: false,
      allowed: false,
      categoryId: Number(categoryId),
      check: 'CategoryService.CanVendorAddProductsAsync',
      message: 'This category does not take seller products.',
      native: true,
    };
  }
  return {
    ok: true, allowed: true, categoryId: Number(categoryId), check: 'CategoryService.CanVendorAddProductsAsync', native: true,
  };
}

/**
 * Native: the admin product-create refusal when a seller is at VendorSettings.MaximumProductNumber
 * (AC-SEL-007-02-02). The setting has no value of its own in the prototype unless a pack sets one.
 */
export async function vendorProductLimitAsync({ vendorId, storeId = 1 }) {
  const maximum = await getSettingAsync('vendorsettings.maximumproductnumber', storeId);
  const products = await vendorProductsAsync(vendorId);
  if (maximum === undefined || maximum === null) {
    return {
      ok: true,
      allowed: true,
      maximum: null,
      count: products.length,
      note: 'vendorsettings.maximumproductnumber is not stated in source; with no value the native check does not apply',
    };
  }
  const allowed = products.length < Number(maximum);
  return {
    ok: allowed,
    allowed,
    maximum: Number(maximum),
    count: products.length,
    check: 'Admin ProductController.Create',
    messageKey: allowed ? null : 'Admin.Catalog.Products.ExceededMaximumNumber',
    message: allowed ? null : `You have reached the maximum number of products (${maximum}).`,
    native: true,
  };
}

/** The lifecycle of one seller's listings, for a screen or a check. */
export async function vendorListingStateAsync({ vendorId, storeId = 1 }) {
  const products = await vendorProductsAsync(vendorId);
  return {
    ok: true,
    vendorId: Number(vendorId),
    reasonsInForce: await pauseReasonsAsync(vendorId),
    published: products.filter((p) => p.published === true).length,
    unpublished: products.filter((p) => p.published !== true).length,
    products: products.map((p) => ({ id: p.id, name: p.name, published: p.published === true })),
    productLimit: await vendorProductLimitAsync({ vendorId, storeId }),
    owner: 'PRD-CAT-002 owns the product record; the pause set and the lifecycle are PRD-CAT-022',
  };
}

/** CAT answers IC-SEL-01 as IC-CAT-03, so SEL has a host to ask. */
export function registerListingLifecycle() {
  registerProvider('IC-CAT-03', {
    area: 'CAT',
    feature: 'PRD-CAT-022 (pause and resume only; the rest of CAT-022 is not built in this wave)',
    name: 'pause and resume a seller\'s listings',
    fn: async ({
      operation, vendorId, reason, actor, storeId,
    }) => (operation === 'ResumeListings'
      ? resumeListingsAsync({
        vendorId, reason, actor, storeId,
      })
      : pauseListingsAsync({
        vendorId, reason, actor, storeId,
      })),
  });
}
