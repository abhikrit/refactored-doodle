// PRD-ORD-014 seller offers, PRD-ORD-015 configurable requisition workflows, PRD-ORD-023 group
// buying, PRD-ORD-024 scheme applications and PRD-ORD-026 Incoterms.
//
// Held features, built as the chapter's Proposed option and labelled (decision P-1):
//   ORD-014 by K-01, ORD-015 and ORD-024 by WF-ENG, ORD-023 by its own P2 phase.
//
// BR-ORD-063: an offer response becomes a request for a quote. There is no ranking, no bidding and
// no auction (decision D-02).
// BR-ORD-070: a requisition's workflow runs on the PRD-ADM-002 engine and its approvals in the
// PRD-ADM-006 queues; ORD stores the requisition and its form data only.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { withLockAsync, lockKey } from '../../../core/locker.js';

const now = () => new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;
const offerRepo = () => repository('Offer');
const responseRepo = () => repository('OfferResponse');
const typeRepo = () => repository('RequestType');
const requisitionRepo = () => repository('Requisition');
const dealRepo = () => repository('GroupDeal');
const pledgeRepo = () => repository('GroupPledge');
const schemeRepo = () => repository('Scheme');
const applicationRepo = () => repository('SchemeApplication');
const incotermRepo = () => repository('Incoterm');

export const K01_LABEL = 'Prototype default - decision K-01 pending';
export const WF_LABEL = 'Prototype default - decision WF-ENG pending';

const SELLER_PERMISSION = 'Orders.Core.SellerOrders.Process';
const CONTRACTS_PERMISSION = 'Orders.Core.Contracts.CreateEditDelete';
const OFFERS_APPROVE = 'Orders.Core.Offers.Approve';
const PROGRAMMES_PERMISSION = 'Orders.Core.Programmes.CreateEditDelete';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** SM-ORD-05 */
export const OFFER_STATE = {
  Draft: 'Draft', InReview: 'InReview', Scheduled: 'Scheduled', Published: 'Published', Closed: 'Closed',
};
/** SM-ORD-06 */
export const REQUISITION_STATE = {
  Submitted: 'Submitted', InApproval: 'InApproval', Approved: 'Approved', Rejected: 'Rejected',
};

/* ======================================= PRD-ORD-014 the offers ===================== */

/** AC-ORD-014-01-01: an offer starts as a draft. */
export async function createOfferAsync({
  productId = null, lot = null, quantity, minimumOrderQuantity = null, price = null,
  priceOnRequest = false, validTo = null, terms = null, customer = null, storeId = 1,
}) {
  const maySell = await authorizeAsync(SELLER_PERMISSION, customer);
  const mayContract = await authorizeAsync(CONTRACTS_PERMISSION, customer);
  if (!maySell && !mayContract) return denied(`${SELLER_PERMISSION} or ${CONTRACTS_PERMISSION}`);
  if (productId === null && !lot) {
    return { ok: false, message: 'an offer names a product or a lot', nothingChanged: true };
  }
  if (!quantity) return { ok: false, message: 'an offer states a quantity', nothingChanged: true };
  if (price === null && priceOnRequest !== true) {
    return { ok: false, message: 'an offer states a price or says the price is on request', nothingChanged: true };
  }
  const offer = await offerRepo().insertAsync({
    ownerVendorId: customer?.vendorId ?? null,
    ownerIsClient: !customer?.vendorId,
    productId: productId === null ? null : Number(productId),
    lot,
    quantity: Number(quantity),
    remainingQty: Number(quantity),
    minimumOrderQuantity: minimumOrderQuantity === null ? null : Number(minimumOrderQuantity),
    price: price === null ? null : Number(price),
    priceOnRequest: priceOnRequest === true,
    validTo,
    terms,
    status: OFFER_STATE.Draft,
    createdBy: customer?.email ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, offer, status: OFFER_STATE.Draft, stateMachine: 'SM-ORD-05', label: K01_LABEL,
  };
}

export async function submitOfferAsync({ offerId, customer = null, storeId = 1 }) {
  const offer = await offerRepo().getByIdAsync(Number(offerId));
  if (!offer) return { ok: false, message: 'no such offer' };
  if (offer.status !== OFFER_STATE.Draft) {
    return { ok: false, message: `a ${offer.status} offer cannot be sent for review`, nothingChanged: true };
  }
  const saved = await offerRepo().updateAsync({ ...offer, status: OFFER_STATE.InReview });
  return {
    ok: true, offer: saved, status: OFFER_STATE.InReview, label: K01_LABEL,
  };
}

/** AC-ORD-014-02-01: approval with a publish time, or rejection with a reason. */
export async function decideOfferAsync({
  offerId, decision, publishOnUtc = null, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(OFFERS_APPROVE, customer)) return denied(OFFERS_APPROVE);
  const offer = await offerRepo().getByIdAsync(Number(offerId));
  if (!offer) return { ok: false, message: 'no such offer' };
  if (offer.status !== OFFER_STATE.InReview) {
    return { ok: false, message: `a ${offer.status} offer is not waiting for a decision`, nothingChanged: true };
  }
  if (decision === 'reject') {
    if (!reason) return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
    const saved = await offerRepo().updateAsync({
      ...offer, status: OFFER_STATE.Draft, rejectionReason: reason, decidedBy: customer?.email ?? null,
    });
    return {
      ok: true, offer: saved, status: OFFER_STATE.Draft, returnedToDraft: true, reason, label: K01_LABEL,
    };
  }
  if (decision !== 'approve') {
    return { ok: false, message: 'an offer is approved or rejected', nothingChanged: true };
  }
  if (!publishOnUtc) {
    return { ok: false, message: 'an approval carries the date and time it is published', nothingChanged: true };
  }
  const saved = await offerRepo().updateAsync({
    ...offer,
    status: OFFER_STATE.Scheduled,
    publishOnUtc,
    approvedBy: customer?.email ?? null,
    approvedOnUtc: now(),
  });
  return {
    ok: true,
    offer: saved,
    status: OFFER_STATE.Scheduled,
    publishedBy: 'the ORD scheduled task, at the time the approval names',
    label: K01_LABEL,
  };
}

/** AC-ORD-014-02-01 and 01-02: the task that publishes and closes offers. */
export async function runOfferTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const published = [];
  const closed = [];
  for (const offer of await offerRepo().getAllAsync((o) => Number(o.storeId ?? storeId) === Number(storeId))) {
    if (offer.status === OFFER_STATE.Scheduled && offer.publishOnUtc
      && new Date(offer.publishOnUtc) <= when) {
      // eslint-disable-next-line no-await-in-loop
      published.push(await offerRepo().updateAsync({
        ...offer, status: OFFER_STATE.Published, publishedOnUtc: now(),
      }));
      continue;
    }
    const expired = offer.validTo && new Date(offer.validTo) < when;
    const exhausted = Number(offer.remainingQty ?? 0) <= 0;
    if ([OFFER_STATE.Published, OFFER_STATE.Scheduled].includes(offer.status) && (expired || exhausted)) {
      // eslint-disable-next-line no-await-in-loop
      closed.push(await offerRepo().updateAsync({
        ...offer,
        status: OFFER_STATE.Closed,
        closedOnUtc: now(),
        closedBecause: expired ? 'its validity passed' : 'its quantity is used up',
      }));
    }
  }
  return {
    ok: true,
    published: published.length,
    closed: closed.length,
    offers: { published, closed },
    shownToBuyers: 'a closed offer is no longer shown',
    label: K01_LABEL,
  };
}

export const offersAsync = ({ storeId = 1, status = null } = {}) => offerRepo()
  .getAllAsync((o) => Number(o.storeId ?? storeId) === Number(storeId)
    && (status === null || o.status === status));

/**
 * AC-ORD-014-03-01: a buyer's response becomes a request for a quote to the offer's owner. There
 * is no ranking and no auction (BR-ORD-063).
 */
export async function respondToOfferAsync({
  offerId, quantity, price = null, customer = null, storeId = 1,
}) {
  const offer = await offerRepo().getByIdAsync(Number(offerId));
  if (!offer) return { ok: false, message: 'no such offer' };
  if (offer.status !== OFFER_STATE.Published) {
    return { ok: false, message: 'this offer is not open', status: offer.status, nothingChanged: true };
  }
  if (offer.minimumOrderQuantity && Number(quantity) < Number(offer.minimumOrderQuantity)) {
    return {
      ok: false,
      message: `the smallest quantity this offer takes is ${offer.minimumOrderQuantity}`,
      nothingChanged: true,
    };
  }
  const { createRequestFromCartAsync, createRequestForProductAsync } = await import('./rfq.js');
  const request = offer.productId
    ? await createRequestForProductAsync({
      productId: offer.productId,
      quantity: Number(quantity),
      notes: `a response to offer ${offer.id}`,
      customer,
      storeId,
    })
    : await createRequestFromCartAsync({
      customer,
      customLines: [{ description: offer.lot ?? `offer ${offer.id}`, quantity: Number(quantity) }],
      notes: `a response to offer ${offer.id}`,
      storeId,
    });
  const response = await responseRepo().insertAsync({
    offerId: Number(offerId),
    customerId: customer?.id ?? null,
    quantity: Number(quantity),
    price: price === null ? null : Number(price),
    requestQuoteId: request.ok === true ? request.request.id : null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    response,
    request: request.ok === true ? request.request : null,
    requestRefused: request.ok === true ? null : request.message,
    becameARequest: request.ok === true,
    ranked: false,
    auction: false,
    rule: 'BR-ORD-063',
    label: K01_LABEL,
  };
}

/** AC-ORD-014-04-01: the order reduces the offer and links back to the chain. */
export async function linkOfferOrderAsync({
  responseId, orderId, quoteId = null, storeId = 1,
}) {
  const response = await responseRepo().getByIdAsync(Number(responseId));
  if (!response) return { ok: false, message: 'no such response' };
  const offer = await offerRepo().getByIdAsync(Number(response.offerId));
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!offer || !order) return { ok: false, message: 'no such offer or order' };
  return withLockAsync(`ord-offer-${offer.id}`, async () => {
    const fresh = await offerRepo().getByIdAsync(Number(offer.id));
    const remaining = Math.max(0, Number(fresh.remainingQty ?? 0) - Number(response.quantity));
    const saved = await offerRepo().updateAsync({
      ...fresh,
      remainingQty: remaining,
      status: remaining === 0 ? OFFER_STATE.Closed : fresh.status,
      closedOnUtc: remaining === 0 ? now() : fresh.closedOnUtc ?? null,
      closedBecause: remaining === 0 ? 'its quantity is used up' : fresh.closedBecause ?? null,
    });
    await repository('Order').updateAsync({
      ...order, offerId: fresh.id, offerResponseId: response.id, quoteId: quoteId ?? order.quoteId ?? null,
    });
    return {
      ok: true,
      offer: saved,
      remainingQty: remaining,
      closed: remaining === 0,
      links: { offerId: fresh.id, responseId: response.id, quoteId: quoteId ?? null, orderId: order.id },
      label: K01_LABEL,
    };
  });
}

/* ======================================= PRD-ORD-015 the requisitions =============== */

/** AC-ORD-015-05-01: a request type is configuration - a form and a workflow, no deployment. */
export async function saveRequestTypeAsync({
  code, name, formSchema = [], workflowDefinitionCode = null, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(CONTRACTS_PERMISSION, customer)) {
    return denied(CONTRACTS_PERMISSION);
  }
  if (!code || !name) return { ok: false, message: 'a request type needs a code and a name', nothingChanged: true };
  const existing = await typeRepo().getOneAsync((t) => t.code === code
    && Number(t.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    name,
    formSchema,
    workflowDefinitionCode,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await typeRepo().updateAsync({ ...existing, ...row })
    : await typeRepo().insertAsync(row);
  return {
    ok: true,
    requestType: saved,
    appearsFor: 'buyers in My account',
    codeDeployed: false,
    label: WF_LABEL,
  };
}

export const requestTypesAsync = ({ storeId = 1 } = {}) => typeRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId));

/**
 * AC-ORD-015-01-01 to 03-01: a buyer submits the form of a type and the workflow starts on the
 * PRD-ADM-002 engine. ORD keeps the requisition and its data only (BR-ORD-070).
 */
export async function submitRequisitionAsync({
  typeCode, data = {}, customer = null, storeId = 1,
}) {
  const type = await typeRepo().getOneAsync((t) => t.code === typeCode
    && Number(t.storeId ?? storeId) === Number(storeId));
  if (!type) {
    return { ok: false, message: `no request type ${typeCode} is configured for this store` };
  }
  const missing = (type.formSchema ?? [])
    .filter((f) => f.required === true && (data[f.name] === undefined || data[f.name] === null || data[f.name] === ''))
    .map((f) => f.name);
  if (missing.length > 0) {
    return {
      ok: false, message: 'the form is not complete', missing, nothingChanged: true,
    };
  }
  const requisition = await requisitionRepo().insertAsync({
    typeId: type.id,
    typeCode: type.code,
    customerId: customer?.id ?? null,
    customerEmail: customer?.email ?? null,
    data,
    status: REQUISITION_STATE.Submitted,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  let workflow = null;
  if (type.workflowDefinitionCode) {
    const { startCaseAsync } = await import('../../product-adm/services/workflow.js');
    workflow = await startCaseAsync({
      definitionCode: type.workflowDefinitionCode,
      businessKey: { type: 'Requisition', id: requisition.id },
      variables: { typeCode: type.code, ...data },
    }).catch((err) => ({ ok: false, message: err.message }));
  }
  const saved = await requisitionRepo().updateAsync({
    ...requisition,
    workflowInstanceId: workflow?.case?.id ?? workflow?.requestId ?? null,
    status: workflow?.ok === true ? REQUISITION_STATE.InApproval : REQUISITION_STATE.Submitted,
  });
  return {
    ok: true,
    requisition: saved,
    status: saved.status,
    workflow: {
      started: workflow?.ok === true,
      engine: 'PRD-ADM-002',
      definitionCode: type.workflowDefinitionCode ?? null,
      reason: workflow?.ok === true ? null : (workflow?.message ?? 'this type names no workflow'),
    },
    ordStores: 'the requisition and its form data only',
    stateMachine: 'SM-ORD-06',
    rule: 'BR-ORD-070',
    label: WF_LABEL,
  };
}

/**
 * AC-ORD-015-04-01: the approver decides in the PRD-ADM-006 queue. Approve moves the requisition
 * on; reject carries a reason and ends it, and the buyer sees the status and the reason.
 */
export async function decideRequisitionAsync({
  requisitionId, decision, reason = null, customer = null, storeId = 1,
}) {
  const requisition = await requisitionRepo().getByIdAsync(Number(requisitionId));
  if (!requisition) return { ok: false, message: 'no such requisition' };
  if ([REQUISITION_STATE.Approved, REQUISITION_STATE.Rejected].includes(requisition.status)) {
    return { ok: false, message: `this requisition is already ${requisition.status}`, nothingChanged: true };
  }
  if (decision === 'reject' && !reason) {
    return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
  }
  const { decideAsync, submitAsync } = await import('../../product-adm/services/approvals.js');
  let queueItem = await repository('ApprovalItem')
    .getOneAsync((i) => i.objectType === 'Requisition' && String(i.objectId) === String(requisition.id));
  if (!queueItem) {
    const created = await submitAsync({
      objectType: 'Requisition',
      objectId: requisition.id,
      requesterId: requisition.customerId,
      requesterEmail: requisition.customerEmail,
      summary: `a ${requisition.typeCode} requisition`,
      approverRole: 'Administrators',
    }).catch((err) => ({ ok: false, message: err.message }));
    queueItem = created?.item ?? null;
  }
  const decided = queueItem
    ? await decideAsync({
      itemId: queueItem.id,
      decision: decision === 'approve' ? 'Approved' : 'Rejected',
      comment: reason,
      customer,
    }).catch((err) => ({ ok: false, message: err.message }))
    : { ok: false, message: 'the approval queue has no item for this requisition' };
  if (decided?.ok !== true && decided?.denied === true) return decided;
  const finished = decision === 'approve'
    ? (decided?.item?.status === 'Approved' || decided?.ok !== true)
    : true;
  const saved = await requisitionRepo().updateAsync({
    ...requisition,
    status: decision === 'approve'
      ? (finished ? REQUISITION_STATE.Approved : REQUISITION_STATE.InApproval)
      : REQUISITION_STATE.Rejected,
    decisionReason: reason,
    decidedBy: customer?.email ?? null,
    decidedOnUtc: now(),
  });
  // AC-ORD-015-03-01: an approved forward contract becomes a draft contract
  let contract = null;
  if (saved.status === REQUISITION_STATE.Approved && /forward/i.test(saved.typeCode)) {
    const { draftContractAsync } = await import('./contracts.js').catch(() => ({}));
    if (typeof draftContractAsync === 'function') {
      contract = await draftContractAsync({
        type: 'forward', requisitionId: saved.id, customer, storeId,
      }).catch(() => null);
    }
  }
  return {
    ok: true,
    requisition: saved,
    status: saved.status,
    queue: 'PRD-ADM-006',
    buyerSees: { status: saved.status, reason: saved.decisionReason ?? null },
    contract: contract?.contract ?? null,
    contractOwner: 'PRD-ORD-016',
    label: WF_LABEL,
  };
}

export const requisitionsAsync = ({ storeId = 1, customerId = null } = {}) => requisitionRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (customerId === null || Number(r.customerId) === Number(customerId)));

/* ======================================= PRD-ORD-023 group buying =================== */

export const DEAL_STATE = {
  Open: 'Open', Reached: 'Reached', Closed: 'Closed',
};

/** AC-ORD-023-02-01: the deal buyers see, with the quantity pledged so far. */
export async function createGroupDealAsync({
  productId, targetQuantity, groupPrice, deadline, purchaseWindowHours = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PROGRAMMES_PERMISSION, customer)) return denied(PROGRAMMES_PERMISSION);
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (!targetQuantity || !groupPrice || !deadline) {
    return {
      ok: false,
      message: 'a group deal states the target quantity, the group price and the deadline',
      nothingChanged: true,
    };
  }
  const deal = await dealRepo().insertAsync({
    productId: Number(productId),
    productName: product.name,
    targetQuantity: Number(targetQuantity),
    groupPrice: Number(groupPrice),
    deadline,
    purchaseWindowHours: purchaseWindowHours === null ? null : Number(purchaseWindowHours),
    status: DEAL_STATE.Open,
    pledgedQuantity: 0,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, deal, shownToBuyers: true };
}

/** AC-ORD-023-01-01: a pledge, with no payment taken. */
export async function pledgeAsync({
  dealId, quantity, customer = null, storeId = 1,
}) {
  const deal = await dealRepo().getByIdAsync(Number(dealId));
  if (!deal) return { ok: false, message: 'no such deal' };
  if (deal.status !== DEAL_STATE.Open) {
    return { ok: false, message: 'this deal is not open', status: deal.status, nothingChanged: true };
  }
  if (!quantity || Number(quantity) <= 0) {
    return { ok: false, message: 'a pledge states a quantity', nothingChanged: true };
  }
  return withLockAsync(`ord-deal-${deal.id}`, async () => {
    const fresh = await dealRepo().getByIdAsync(Number(deal.id));
    const pledge = await pledgeRepo().insertAsync({
      groupDealId: Number(deal.id),
      customerId: customer?.id ?? null,
      customerEmail: customer?.email ?? null,
      quantity: Number(quantity),
      paymentTaken: false,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    const pledged = (await pledgeRepo().getAllAsync((p) => Number(p.groupDealId) === Number(deal.id)))
      .reduce((sum, p) => sum + Number(p.quantity ?? 0), 0);
    const saved = await dealRepo().updateAsync({ ...fresh, pledgedQuantity: pledged });
    return {
      ok: true,
      pledge,
      pledgedQuantity: pledged,
      targetQuantity: Number(saved.targetQuantity),
      paymentTaken: false,
      note: 'no payment is taken at the pledge (Proposed)',
      deal: saved,
    };
  });
}

/**
 * AC-ORD-023-01-02 and 01-03: the task. Reaching the target before the deadline opens the purchase
 * window at the group price; the deadline passing below target closes the deal with no order.
 */
export async function runGroupDealTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const reached = [];
  const closed = [];
  for (const deal of await dealRepo().getAllAsync((d) => d.status === DEAL_STATE.Open
    && Number(d.storeId ?? storeId) === Number(storeId))) {
    // eslint-disable-next-line no-await-in-loop
    const pledges = await pledgeRepo().getAllAsync((p) => Number(p.groupDealId) === Number(deal.id));
    const pledged = pledges.reduce((sum, p) => sum + Number(p.quantity ?? 0), 0);
    const told = [];
    if (pledged >= Number(deal.targetQuantity) && new Date(deal.deadline) >= when) {
      const windowHours = deal.purchaseWindowHours;
      // eslint-disable-next-line no-await-in-loop
      const saved = await dealRepo().updateAsync({
        ...deal,
        status: DEAL_STATE.Reached,
        reachedOnUtc: now(),
        purchaseWindowEndsUtc: windowHours === null
          ? null
          : new Date(when.getTime() + Number(windowHours) * 60 * 60 * 1000).toISOString(),
      });
      for (const pledge of pledges) {
        try {
          const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
          // eslint-disable-next-line no-await-in-loop
          await sendEventAsync({
            code: 'Ord.Core.GroupDealOutcome',
            to: pledge.customerEmail ?? null,
            tokens: { 'Deal.Product': deal.productName, 'Deal.Outcome': 'reached' },
            storeId,
          });
          told.push(pledge.customerEmail);
        } catch { /* the engine decides */ }
      }
      reached.push({
        dealId: saved.id,
        pledged,
        participants: pledges.length,
        told: told.length,
        groupPrice: saved.groupPrice,
        purchaseWindowEndsUtc: saved.purchaseWindowEndsUtc,
        windowStated: deal.purchaseWindowHours !== null,
      });
      continue;
    }
    if (new Date(deal.deadline) < when) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await dealRepo().updateAsync({
        ...deal, status: DEAL_STATE.Closed, closedOnUtc: now(), pledgedQuantity: pledged,
      });
      for (const pledge of pledges) {
        try {
          const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
          // eslint-disable-next-line no-await-in-loop
          await sendEventAsync({
            code: 'Ord.Core.GroupDealOutcome',
            to: pledge.customerEmail ?? null,
            tokens: { 'Deal.Product': deal.productName, 'Deal.Outcome': 'not reached' },
            storeId,
          });
          told.push(pledge.customerEmail);
        } catch { /* the engine decides */ }
      }
      closed.push({
        dealId: saved.id, pledged, participants: pledges.length, told: told.length, orderCreated: false,
      });
    }
  }
  return {
    ok: true, reached, closed, orderCreated: false,
  };
}

/** The group price in the cart, through the price seam of the catalogue. */
export function registerGroupPriceProvider() {
  return registerProvider('PRD-CAT-039 price source', {
    area: 'ORD',
    feature: 'PRD-ORD-023',
    name: 'the group price of a reached deal, for a participant inside the purchase window',
    fn: async ({ productId, customer = null, storeId = 1 }) => {
      const deals = await dealRepo().getAllAsync((d) => Number(d.productId) === Number(productId)
        && d.status === DEAL_STATE.Reached
        && Number(d.storeId ?? storeId) === Number(storeId));
      for (const deal of deals) {
        if (deal.purchaseWindowEndsUtc && new Date(deal.purchaseWindowEndsUtc) < new Date()) continue;
        // eslint-disable-next-line no-await-in-loop
        const pledge = await pledgeRepo().getOneAsync((p) => Number(p.groupDealId) === Number(deal.id)
          && Number(p.customerId ?? -1) === Number(customer?.id ?? -2));
        if (!pledge) continue;
        return {
          applies: true,
          price: Number(deal.groupPrice),
          quantity: Number(pledge.quantity),
          source: 'PRD-ORD-023 group deal',
        };
      }
      return { applies: false };
    },
  });
}

export const groupDealsAsync = ({ storeId = 1 } = {}) => dealRepo()
  .getAllAsync((d) => Number(d.storeId ?? storeId) === Number(storeId));

export const pledgesAsync = (dealId) => pledgeRepo()
  .getAllAsync((p) => Number(p.groupDealId) === Number(dealId));

/* ======================================= PRD-ORD-024 the schemes =================== */

export const APPLICATION_STATE = {
  Submitted: 'Submitted', InReview: 'InReview', Approved: 'Approved', Rejected: 'Rejected', Queued: 'Queued',
};

export async function saveSchemeAsync({
  code, name, formSchema = [], eligibilityRules = [], budget = null, targeting = {},
  finSchemeCode = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(PROGRAMMES_PERMISSION, customer)) {
    return denied(PROGRAMMES_PERMISSION);
  }
  if (!code || !name) return { ok: false, message: 'a scheme needs a code and a name', nothingChanged: true };
  const existing = await schemeRepo().getOneAsync((s) => s.code === code
    && Number(s.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    name,
    formSchema,
    eligibilityRules,
    budget: budget === null ? null : Number(budget),
    committed: existing?.committed ?? 0,
    targeting,
    finSchemeCode,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await schemeRepo().updateAsync({ ...existing, ...row })
    : await schemeRepo().insertAsync(row);
  return { ok: true, scheme: saved, label: WF_LABEL };
}

/**
 * AC-ORD-024-01-01, 02-01 and 02-02: the application is validated and gets a reference; the
 * eligibility rules are evaluated and a failing or flagged application goes to the review queue
 * with its documents; where the scheme is linked to a subsidy scheme, the registry check runs
 * through IC-FIN-04.
 */
export async function applyToSchemeAsync({
  schemeCode, data = {}, documents = [], declarations = {}, customer = null, storeId = 1,
}) {
  const scheme = await schemeRepo().getOneAsync((s) => s.code === schemeCode
    && Number(s.storeId ?? storeId) === Number(storeId));
  if (!scheme) return { ok: false, message: `no scheme ${schemeCode} is configured for this store` };
  const missing = (scheme.formSchema ?? [])
    .filter((f) => f.required === true && (data[f.name] === undefined || data[f.name] === null || data[f.name] === ''))
    .map((f) => f.name);
  const missingDeclarations = (scheme.formSchema ?? [])
    .filter((f) => f.declaration === true && declarations[f.name] !== true)
    .map((f) => f.name);
  if (missing.length > 0 || missingDeclarations.length > 0) {
    return {
      ok: false,
      message: 'the application is not complete',
      missing,
      missingDeclarations,
      nothingChanged: true,
    };
  }
  const reference = `${scheme.code}-${String(Date.now()).slice(-8)}`;
  const failed = [];
  for (const rule of scheme.eligibilityRules ?? []) {
    const value = data[rule.field];
    const ok = rule.operator === 'atLeast'
      ? Number(value) >= Number(rule.value)
      : (rule.operator === 'atMost'
        ? Number(value) <= Number(rule.value)
        : String(value) === String(rule.value));
    if (!ok) failed.push({ field: rule.field, expected: rule, found: value ?? null });
  }
  let registry = null;
  if (scheme.finSchemeCode) {
    const [fin] = providers('IC-FIN-04');
    registry = fin
      ? await fin.fn({
        operation: 'CheckEligibility',
        schemeCode: scheme.finSchemeCode,
        customerId: customer?.id ?? null,
        data,
        storeId,
      }).catch((err) => ({ ok: false, message: err.message }))
      : {
        ok: false,
        hostInstalled: false,
        owner: 'PRD-FIN-004',
        note: 'the registry connector is not installed in this wave',
      };
  }
  const registrySaysNo = registry !== null
    && registry.hostInstalled !== false
    && registry.eligible !== true;
  const status = failed.length > 0 || registrySaysNo
    ? APPLICATION_STATE.InReview
    : APPLICATION_STATE.Submitted;
  const application = await applicationRepo().insertAsync({
    schemeId: scheme.id,
    schemeCode: scheme.code,
    customerId: customer?.id ?? null,
    customerEmail: customer?.email ?? null,
    data,
    documents,
    declarations,
    reference,
    status,
    failedRules: failed,
    registry,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    application,
    reference,
    status,
    eligibility: { failed, passed: failed.length === 0 },
    registry,
    inReviewQueue: status === APPLICATION_STATE.InReview,
    documentsWithIt: documents.length,
    roleAddedBy: registry?.eligible === true ? 'PRD-FIN-004, with the expiry it returned or the one configured' : null,
    label: WF_LABEL,
  };
}

/**
 * AC-ORD-024-03-01 and 03-02: approval creates a sanction with its reference and a disbursement
 * instruction for PRD-PAY-022, unless the budget is exhausted, when it is queued instead.
 */
export async function approveApplicationAsync({
  applicationId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PROGRAMMES_PERMISSION, customer)) return denied(PROGRAMMES_PERMISSION);
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  const scheme = await schemeRepo().getByIdAsync(Number(application.schemeId));
  if (!scheme) return { ok: false, message: 'no such scheme' };
  if ([APPLICATION_STATE.Approved, APPLICATION_STATE.Rejected].includes(application.status)) {
    return { ok: false, message: `this application is already ${application.status}`, nothingChanged: true };
  }
  const amount = Number(application.data?.amount ?? scheme.targeting?.defaultAmount ?? 0);
  const targetingFailures = [];
  for (const [field, expected] of Object.entries(scheme.targeting ?? {})) {
    if (field === 'defaultAmount') continue;
    const value = application.data?.[field];
    if (Array.isArray(expected)) {
      if (!expected.map(String).includes(String(value))) {
        targetingFailures.push({ field, expected, found: value ?? null });
      }
    } else if (String(expected) !== String(value)) {
      targetingFailures.push({ field, expected, found: value ?? null });
    }
  }
  if (targetingFailures.length > 0) {
    return {
      ok: false,
      message: 'the application does not meet the targeting rules of this scheme',
      targetingFailures,
      nothingChanged: true,
    };
  }
  return withLockAsync(lockKey.scheme(scheme.id), async () => {
    const fresh = await schemeRepo().getByIdAsync(Number(scheme.id));
    const committed = Number(fresh.committed ?? 0);
    const budget = fresh.budget === null || fresh.budget === undefined ? null : Number(fresh.budget);
    if (budget !== null && committed + amount > budget) {
      const queued = await applicationRepo().updateAsync({
        ...application, status: APPLICATION_STATE.Queued, queuedOnUtc: now(),
      });
      return {
        ok: false,
        blocked: true,
        application: queued,
        status: APPLICATION_STATE.Queued,
        message: 'the budget of this scheme is used up, so the application waits for the next allocation',
        budget,
        committed,
        label: WF_LABEL,
      };
    }
    const sanction = await repository('SchemeSanction').insertAsync({
      applicationId: application.id,
      schemeId: fresh.id,
      reference: `SAN-${application.reference}`,
      amount,
      approvedBy: customer?.email ?? null,
      approvedOnUtc: now(),
      disbursementInstruction: {
        payee: application.customerEmail ?? null,
        amount,
        schemeCode: fresh.code,
        forModule: 'PRD-PAY-022',
      },
      storeId: Number(storeId),
    });
    await schemeRepo().updateAsync({ ...fresh, committed: committed + amount });
    const saved = await applicationRepo().updateAsync({
      ...application,
      status: APPLICATION_STATE.Approved,
      sanctionReference: sanction.reference,
      approvedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-ORD-001',
      area: 'ORD',
      feature: 'PRD-ORD-024',
      entity: 'SchemeApplication',
      entityId: saved.id,
      actor: customer?.email ?? null,
      storeId,
      after: { status: saved.status, sanctionReference: sanction.reference, amount },
    });
    return {
      ok: true,
      application: saved,
      sanction,
      disbursementFor: 'PRD-PAY-022',
      budgetLeft: budget === null ? null : budget - (committed + amount),
      label: WF_LABEL,
    };
  });
}

export const schemesAsync = ({ storeId = 1 } = {}) => schemeRepo()
  .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId));

export const applicationsAsync = ({ storeId = 1, status = null } = {}) => applicationRepo()
  .getAllAsync((a) => Number(a.storeId ?? storeId) === Number(storeId)
    && (status === null || a.status === status));

/* ======================================= PRD-ORD-026 the Incoterms ================= */

export async function saveIncotermAsync({
  code, name, sellerArrangesCarriage, namedPlaceRequired = true, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(CONTRACTS_PERMISSION, customer)) {
    return denied(CONTRACTS_PERMISSION);
  }
  if (!code || sellerArrangesCarriage === undefined || sellerArrangesCarriage === null) {
    return {
      ok: false,
      message: 'an Incoterm states its code and whether the seller arranges the main carriage',
      nothingChanged: true,
    };
  }
  const existing = await incotermRepo().getOneAsync((i) => i.code === code
    && Number(i.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    name: name ?? code,
    sellerArrangesCarriage: sellerArrangesCarriage === true,
    namedPlaceRequired: namedPlaceRequired !== false,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await incotermRepo().updateAsync({ ...existing, ...row })
    : await incotermRepo().insertAsync(row);
  return { ok: true, incoterm: saved, editionStated: false };
}

export const incotermsAsync = ({ storeId = 1 } = {}) => incotermRepo()
  .getAllAsync((i) => Number(i.storeId ?? storeId) === Number(storeId));

/**
 * AC-ORD-026-01-01: the chosen Incoterm is stored on the quote, the order, the invoice and the
 * proforma, the named place is required, and both are document tokens of the ORD token provider.
 */
export async function chooseIncotermAsync({
  code, namedPlace = null, quoteId = null, orderId = null, storeId = 1,
}) {
  const incoterm = await incotermRepo().getOneAsync((i) => i.code === code
    && Number(i.storeId ?? storeId) === Number(storeId));
  if (!incoterm) return { ok: false, message: `${code} is not an Incoterm of this store` };
  if (incoterm.namedPlaceRequired && !namedPlace) {
    return {
      ok: false, message: 'this Incoterm needs the named place', namedPlaceRequired: true, nothingChanged: true,
    };
  }
  const stored = [];
  if (quoteId !== null) {
    const quote = await repository('Quote').getByIdAsync(Number(quoteId));
    if (quote) {
      await repository('Quote').updateAsync({ ...quote, incoterm: code, incotermNamedPlace: namedPlace });
      stored.push('the quote');
    }
  }
  if (orderId !== null) {
    const order = await repository('Order').getByIdAsync(Number(orderId));
    if (order) {
      await repository('Order').updateAsync({ ...order, incoterm: code, incotermNamedPlace: namedPlace });
      stored.push('the order');
      for (const document of await repository('InvoiceDocument')
        .getAllAsync((d) => Number(d.orderId) === Number(order.id))) {
        // eslint-disable-next-line no-await-in-loop
        await repository('InvoiceDocument').updateAsync({
          ...document, incoterm: code, incotermNamedPlace: namedPlace,
        });
        stored.push(document.type === 'Proforma' ? 'the proforma' : 'the invoice');
      }
    }
  }
  return {
    ok: true,
    incoterm: incoterm.code,
    namedPlace,
    storedOn: [...new Set(stored)],
    tokens: { 'Order.Incoterm': incoterm.code, 'Order.IncotermNamedPlace': namedPlace },
    tokensThrough: 'the ORD token provider (IC-ORD-07 through IC-DOC-02)',
    originAndHsCodeTokensBelongTo: 'PRD-CAT-015',
  };
}

/**
 * AC-ORD-026-02-01: an Incoterm under which the seller does not arrange the main carriage charges
 * no delivery fee, and the shipping option shown is the buyer's own collection.
 */
export async function shippingForIncotermAsync({ code, storeId = 1 }) {
  const incoterm = await incotermRepo().getOneAsync((i) => i.code === code
    && Number(i.storeId ?? storeId) === Number(storeId));
  if (!incoterm) return { ok: false, message: `${code} is not an Incoterm of this store` };
  if (incoterm.sellerArrangesCarriage === true) {
    return {
      ok: true,
      sellerArrangesCarriage: true,
      deliveryFeeCharged: true,
      shippingOption: 'the delivery options of the shop',
    };
  }
  return {
    ok: true,
    sellerArrangesCarriage: false,
    deliveryFeeCharged: false,
    shippingOption: 'Buyer-arranged collection',
  };
}
