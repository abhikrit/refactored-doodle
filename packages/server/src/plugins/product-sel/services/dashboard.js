// PRD-SEL-008 seller dashboard and onboarding checklist, and PRD-SEL-010 seller categorisation.
//
// The checklist items are the ones the chapter proposes: profile complete, terms accepted, each
// required document Accepted, identity checks passed, payout account Verified. Each open item
// links to the page that completes it, so the seller is never told only that something is
// missing.
//
// SEL-010: the seller type is the SEL SellerType (authoritative) and the size is a vendor
// attribute captured under MKT-011; the type drives the verification tier, the required
// documents, the commission rules, the settlement cycle and the terms version.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import {
  applicationForVendorAsync, APPLICATION_STATE, termsStateAsync, vendorAttributesAsync,
} from './applications.js';
import { requirementsAsync, DOCUMENT_STATE } from './documents.js';
import { outstandingChecksAsync } from './identity-checks.js';
import { accountsAsync, ACCOUNT_STATE } from './payout-accounts.js';
import { tiersAsync, sellerTypesAsync, assignTypeAndTierAsync } from './verification.js';
import { currentVacationAsync, VACATION_STATE } from './vacation.js';
import { appealsAsync, APPEAL_STATE } from './lists.js';

const now = () => new Date().toISOString();

/**
 * AC-SEL-008-01-01: the checklist, with done or open for every item and a link for the open
 * ones. The same list answers the applicant's page and the approved seller's widget.
 */
export async function checklistAsync({ vendorId, customerId = null, storeId = 1 }) {
  const application = await applicationForVendorAsync(vendorId);
  if (!application) return { ok: false, message: 'no application record for that seller' };
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  const attributes = await vendorAttributesAsync({ storeId });
  const required = attributes.filter((a) => a.isRequired === true);
  const values = vendor?.attributes ?? {};
  const profileComplete = required.every((a) => {
    const value = values[String(a.id)] ?? values[a.id] ?? null;
    return value !== null && String(value).trim() !== '';
  }) && Boolean(vendor?.name);
  const terms = await termsStateAsync({
    customerId: customerId ?? application.customerId ?? null, vendorId, storeId,
  });
  const documents = await requirementsAsync({ vendorId, storeId });
  const documentsDone = documents.requirements.length > 0
    && documents.requirements.every((r) => r.status === DOCUMENT_STATE.Accepted);
  const checks = await outstandingChecksAsync({ vendorId, storeId });
  const accounts = await accountsAsync({ vendorId, storeId });
  const verifiedAccount = accounts.some((a) => a.status === ACCOUNT_STATE.Verified);
  const products = await repository('Product').getAllAsync(
    (p) => Number(p.vendorId) === Number(vendorId) && p.deleted !== true,
  );
  const items = [
    {
      key: 'profile',
      label: 'your business details',
      done: profileComplete,
      to: '/apply-to-sell',
    },
    {
      key: 'terms',
      label: 'the seller terms',
      done: terms.required !== true || terms.accepted === true,
      to: '/account/seller/terms',
    },
    {
      key: 'documents',
      label: documents.requirements.length === 0
        ? 'your documents (none are asked for yet)'
        : 'your documents',
      done: documents.requirements.length === 0 ? true : documentsDone,
      to: '/account/seller',
      open: documents.requirements.filter((r) => r.status !== DOCUMENT_STATE.Accepted)
        .map((r) => r.name),
    },
    {
      key: 'checks',
      label: 'the checks against official sources',
      done: checks.unmet.length === 0,
      to: '/account/seller/verification',
      open: checks.unmet,
    },
    {
      key: 'payout',
      label: 'where we pay you',
      done: verifiedAccount,
      to: '/account/seller/payout-accounts',
    },
  ];
  if (application.status === APPLICATION_STATE.Approved) {
    items.push({
      key: 'firstProduct',
      label: 'your first listing',
      done: products.some((p) => p.published === true),
      to: '/admin/catalog/products',
    });
  }
  const open = items.filter((i) => i.done !== true);
  return {
    ok: true,
    vendorId: Number(vendorId),
    status: application.status,
    items,
    open,
    complete: open.length === 0,
    collapsed: open.length === 0,
    nextAction: open[0] ?? null,
  };
}

/**
 * AC-SEL-008-01-02: the widget on the seller's admin home - what is still open, what needs doing
 * now, and the next payout. The payout comes from SEL-017, which is not built in this wave, so
 * the widget says that rather than showing a number nobody computed.
 */
export async function dashboardWidgetAsync({ vendorId, customerId = null, storeId = 1 }) {
  const checklist = await checklistAsync({ vendorId, customerId, storeId });
  if (checklist.ok !== true) return checklist;
  const documents = await requirementsAsync({ vendorId, storeId });
  const accounts = await accountsAsync({ vendorId, storeId });
  const changes = await repository('PayoutAccountChange')
    .getAllAsync((c) => Number(c.vendorId) === Number(vendorId));
  const appeals = (await appealsAsync({ status: APPEAL_STATE.Open }));
  const vacation = await currentVacationAsync(vendorId);
  const required = [
    ...documents.requirements
      .filter((r) => r.status === DOCUMENT_STATE.ExpiringSoon)
      .map((r) => ({ what: `${r.name} expires on ${r.expiresOn}`, to: '/account/seller' })),
    ...documents.requirements
      .filter((r) => r.status === DOCUMENT_STATE.ResubmitRequested)
      .map((r) => ({ what: `${r.name}: we have asked for a new copy`, to: '/account/seller' })),
    ...changes
      .filter((c) => c.status === 'Rejected')
      .map((c) => ({ what: `your payout account change was not approved: ${c.reason ?? ''}`, to: '/account/seller/payout-accounts' })),
    ...appeals
      .filter((a) => a.subject?.vendorId === Number(vendorId) || Number(a.subjectVendorId) === Number(vendorId))
      .map((a) => ({ what: 'your appeal is open', to: '/account/seller/verification' })),
  ];
  return {
    ok: true,
    widgetZone: 'admin_vendor_dashboard_top',
    vendorId: Number(vendorId),
    checklist: checklist.items,
    openItems: checklist.open,
    complete: checklist.complete,
    collapsed: checklist.collapsed,
    requiredActions: required,
    accounts: accounts.length,
    vacation: vacation?.status === VACATION_STATE.Active ? vacation : null,
    nextPayout: {
      known: false,
      note: 'PRD-SEL-017 works out the next settlement and its amount; it is not built in this wave',
    },
    feature: 'PRD-SEL-008',
  };
}

/* ============================================== PRD-SEL-010 the seller's type ======== */

/**
 * AC-SEL-010-01-01: the type is stored as the SEL SellerType and is authoritative; the size is a
 * vendor attribute captured under MKT-011. The type is what drives the rest.
 */
export async function classifySellerAsync({
  vendorId, sellerTypeId, size = null, actor = 'compliance', storeId = 1,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (!application) return { ok: false, message: 'no application record for that seller' };
  const before = application.sellerTypeId ?? null;
  const assigned = await assignTypeAndTierAsync({
    vendorId, sellerTypeId, actor, storeId,
  });
  if (assigned.ok !== true) return assigned;
  let sizeAttribute = null;
  if (size !== null) {
    const attributes = await vendorAttributesAsync({ storeId });
    const attribute = attributes.find((a) => String(a.name).toLowerCase() === 'seller size') ?? null;
    if (!attribute) {
      sizeAttribute = {
        saved: false,
        note: 'the vendor attribute "seller size" is captured under PRD-MKT-011 (AC-MKT-011-01-03); it is not configured in this store',
      };
    } else {
      const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
      await repository('Vendor').updateAsync({
        ...vendor,
        attributes: { ...(vendor.attributes ?? {}), [String(attribute.id)]: size },
      });
      sizeAttribute = { saved: true, attributeId: attribute.id, value: size, capturedUnder: 'PRD-MKT-011' };
    }
  }
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-010',
    entity: 'SellerApplication',
    entityId: application.id,
    actor,
    storeId,
    before: { sellerTypeId: before },
    after: {
      sellerTypeId: assigned.application.sellerTypeId,
      size,
      effectiveFrom: now(),
    },
  });
  return {
    ok: true,
    application: assigned.application,
    sellerType: assigned.sellerType,
    authoritative: 'SEL SellerType',
    size: sizeAttribute,
    appliesFrom: now(),
    drives: await typeEffectsAsync({ vendorId, storeId }),
  };
}

/** What the seller's type decides, each named with the feature that owns it. */
export async function typeEffectsAsync({ vendorId, storeId = 1 }) {
  const application = await applicationForVendorAsync(vendorId);
  const types = await sellerTypesAsync({ storeId });
  const tiers = await tiersAsync({ storeId });
  const type = types.find((t) => Number(t.id) === Number(application?.sellerTypeId)) ?? null;
  const tier = tiers.find((t) => Number(t.id) === Number(application?.tierId)) ?? null;
  const documents = (await repository('SellerDocumentType').getAllAsync(() => true))
    .filter((d) => (d.requiredForTiers ?? []).some((t) => Number(t) === Number(tier?.id)));
  const terms = await termsStateAsync({
    customerId: application?.customerId ?? null, vendorId, storeId,
  });
  return {
    ok: true,
    sellerType: type?.name ?? null,
    verificationTier: { feature: 'PRD-SEL-003', tier: tier?.name ?? null },
    requiredDocuments: { feature: 'PRD-SEL-002', types: documents.map((d) => d.name) },
    commissionRules: {
      feature: 'PRD-SEL-016',
      known: false,
      note: 'PRD-SEL-016 owns the commission rules; it is not built in this wave',
    },
    settlementCycle: {
      feature: 'PRD-SEL-017',
      cycle: tier?.settlementCycle ?? null,
      note: tier?.settlementCycle
        ? 'the cycle named on the tier; PRD-SEL-017 runs it and is not built in this wave'
        : 'PRD-SEL-017 owns the settlement cycles; it is not built in this wave',
    },
    termsVersion: { feature: 'PRD-SEL-006', version: terms.version ?? null },
  };
}
