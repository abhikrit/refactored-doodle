// PRD-FIN-005 Financial and partner services catalogue.
//
// Spec: docs/prd/modules/PRD-FIN.md section 7.5, SM-FIN-05; BR-FIN-005, BR-FIN-008, BR-FIN-011;
// IC-FIN-03. Held by a decision, so the prototype builds the PRD's Proposed option and labels it.
//
// BR-FIN-008: a partner service is an ordinary product. Fees, prices, publication and store
// availability are the native catalogue's; FIN adds the partner link, the fulfilment mode and the
// fulfilment record only.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { authorizedForStoreAsync } from '../../../core/store-mapping.js';
import { sendEventAsync } from './notify.js';
import {
  featureEnabledAsync, featureOff, adapterFor, partnerAsync, PARTNERS_MANAGE, REFERRALS_VIEW,
} from './partners.js';

const now = () => new Date().toISOString();
const configRepo = () => repository('PartnerServiceConfig');
const fulfilmentRepo = () => repository('PartnerFulfilment');
const referralRepo = () => plainRepository('PartnerServiceReferral');
const jobRepo = () => plainRepository('FinJob');

export const MODES = ['Information only', 'Hand-off', 'Integrated'];
/** SM-FIN-05. */
export const FULFILMENT_STATE = { pending: 'Pending', fulfilled: 'Fulfilled', failed: 'Failed' };
export const HELD_LABEL = 'Prototype default - decision FG-06 pending';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/**
 * AC-FIN-005-01-01 and BR-FIN-008: the service is a native product with shipping disabled, in the
 * partner-services category, linked to a partner.
 */
export async function savePartnerServiceAsync({
  productId = null, name, description = null, partnerId, mode = 'Information only',
  price = null, customerEntersPrice = false, accountReferenceRequired = false,
  categoryId = null, partnerUrl = null, ticketing = false, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return denied('Catalog.ProductsCreateEditDelete');
  }
  if (!MODES.includes(mode)) return { ok: false, message: `the mode is one of ${MODES.join(', ')}` };
  const partner = await partnerAsync(partnerId);
  if (!partner) return { ok: false, message: 'no such partner' };
  const category = categoryId
    ?? (await repository('Category').getOneAsync((c) => /financial services|partner services/i.test(c.name ?? '')))?.id
    ?? null;
  const existing = productId ? await repository('Product').getByIdAsync(Number(productId)) : null;
  const product = existing
    ? await repository('Product').updateAsync({
      ...existing, name, shortDescription: description, price: price === null ? existing.price : Number(price),
    })
    : await repository('Product').insertAsync({
      name,
      shortDescription: description,
      fullDescription: description,
      price: price === null ? 0 : Number(price),
      // BR-FIN-008: an ordinary product with shipping disabled
      isShipEnabled: false,
      manageInventoryMethod: 'DontManageStock',
      customerEntersPrice: customerEntersPrice === true,
      disableBuyButton: mode === 'Information only',
      categoryIds: category ? [category] : [],
      published: true,
      partnerService: true,
      sku: `FIN-${String(name).replace(/\W+/g, '-').toUpperCase().slice(0, 16)}`,
      createdOnUtc: now(),
    });
  const before = await configRepo().getOneAsync((c) => Number(c.productId) === product.id);
  const row = {
    productId: product.id,
    partnerId: partner.id,
    mode,
    partnerUrl,
    accountReferenceRequired: accountReferenceRequired === true || mode === 'Integrated',
    customerEntersPrice: customerEntersPrice === true,
    ticketing: ticketing === true,
    storeId,
    updatedOnUtc: now(),
  };
  const config = before
    ? await configRepo().updateAsync({ ...before, ...row })
    : await configRepo().insertAsync({ ...row, createdOnUtc: now() });
  if (mode === 'Information only' && existing) {
    await repository('Product').updateAsync({ ...product, disableBuyButton: true });
  }
  return {
    ok: true,
    service: {
      id: product.id,
      name: product.name,
      partnerId: partner.id,
      partnerName: partner.name,
      price: product.price,
      isShipEnabled: product.isShipEnabled,
      published: product.published,
      categoryIds: product.categoryIds ?? [],
      disableBuyButton: product.disableBuyButton === true,
    },
    config,
    rule: 'BR-FIN-008',
    label: HELD_LABEL,
  };
}

export const serviceConfigAsync = async (productId) => configRepo()
  .getOneAsync((c) => Number(c.productId) === Number(productId));

/** AC-FIN-005-01-01: the category listing, with name, partner, description and the fee. */
export async function partnerServicesAsync({ storeId = 1, categoryId = null } = {}) {
  if (!await featureEnabledAsync('PRD-FIN-005', storeId)) return featureOff('PRD-FIN-005');
  const configs = await configRepo().getAllAsync();
  const services = [];
  for (const config of configs) {
    const product = await repository('Product').getByIdAsync(Number(config.productId));
    if (!product || product.published === false) continue;
    // AC-FIN-005-04-01: native Published and StoreMapping decide where it is shown
    // eslint-disable-next-line no-await-in-loop
    if (!await authorizedForStoreAsync('Product', product, storeId)) continue;
    if (categoryId !== null && !(product.categoryIds ?? []).map(Number).includes(Number(categoryId))) continue;
    const partner = await partnerAsync(config.partnerId);
    services.push({
      productId: product.id,
      name: product.name,
      partnerName: partner?.name ?? null,
      description: product.shortDescription ?? null,
      price: product.price ?? null,
      fee: product.price ?? null,
      mode: config.mode,
      customerEntersPrice: product.customerEntersPrice === true,
      ticketing: config.ticketing === true,
    });
  }
  return { ok: true, services, rule: 'BR-FIN-008' };
}

/** AC-FIN-005-04-01: what a store sees of an unpublished or unmapped service. */
export async function serviceVisibilityAsync({ productId, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const published = product.published !== false;
  const mapped = await authorizedForStoreAsync('Product', product, storeId);
  return {
    ok: true,
    productId: Number(productId),
    storeId,
    published,
    mappedToStore: mapped,
    shown: published && mapped,
    canBeBought: published && mapped,
    decidedBy: 'native Published and StoreMapping',
  };
}

/** AC-FIN-005-02-01: Information only shows the description and the contact, buy button off. */
export async function openServiceAsync({
  productId, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-005', storeId)) return featureOff('PRD-FIN-005');
  const config = await serviceConfigAsync(productId);
  if (!config) return { ok: false, message: 'that product is not a partner service' };
  const product = await repository('Product').getByIdAsync(Number(productId));
  const partner = await partnerAsync(config.partnerId);
  const visibility = await serviceVisibilityAsync({ productId, storeId });
  if (visibility.shown !== true) {
    return {
      ok: false, shown: false, canBeBought: false, reason: visibility.published ? 'not mapped to this store' : 'not published',
    };
  }
  return {
    ok: true,
    mode: config.mode,
    name: product.name,
    description: product.shortDescription ?? product.fullDescription ?? null,
    partnerName: partner?.name ?? null,
    partnerContact: partner?.contactUrl ?? config.partnerUrl ?? null,
    buyButtonDisabled: config.mode === 'Information only',
    nativeField: config.mode === 'Information only' ? 'DisableBuyButton' : null,
    accountReferenceRequired: config.accountReferenceRequired === true,
    customerEntersPrice: product.customerEntersPrice === true,
    ticketing: config.ticketing === true,
    label: HELD_LABEL,
  };
}

/** AC-FIN-005-02-02: Hand-off opens the partner URL with the referral reference, recorded. */
export async function handOffAsync({
  productId, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-005', storeId)) return featureOff('PRD-FIN-005');
  const config = await serviceConfigAsync(productId);
  if (!config) return { ok: false, message: 'that product is not a partner service' };
  if (config.mode !== 'Hand-off') return { ok: false, message: `this service is in mode ${config.mode}` };
  const partner = await partnerAsync(config.partnerId);
  const reference = `FIN-${config.productId}-${Date.now().toString(36).toUpperCase()}`;
  const row = await referralRepo().insertAsync({
    partnerId: partner?.id ?? null,
    partnerName: partner?.name ?? null,
    productId: Number(productId),
    customerId: customer?.id ?? null,
    reference,
    atUtc: now(),
    storeId,
  });
  const url = config.partnerUrl
    ? `${config.partnerUrl}${config.partnerUrl.includes('?') ? '&' : '?'}ref=${reference}`
    : null;
  return {
    ok: true,
    url,
    reference,
    referral: row,
    recorded: { partner: partner?.name ?? null, service: productId, customer: customer?.id ?? null, time: row.atUtc },
    ...(url === null
      ? { _notStatedInSource: 'the partner URL is a client value; PRD-FIN section 10.2 marks the partner services "Not stated (Table 8, T-MISS)"' }
      : {}),
  };
}

export const referralsAsync = () => referralRepo().getAllAsync();

/**
 * AC-FIN-005-03-01: Integrated validates the account reference through IC-FIN-03 ValidateAccount
 * before add to cart; an invalid reference is refused with Fin.AccountInvalid.
 */
export async function validateAccountAsync({
  productId, accountReference, amount = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-005', storeId)) return featureOff('PRD-FIN-005');
  const config = await serviceConfigAsync(productId);
  if (!config) return { ok: false, message: 'that product is not a partner service' };
  if (config.mode !== 'Integrated') return { ok: false, message: `this service is in mode ${config.mode}` };
  if (!accountReference) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Fin.AccountInvalid',
      message: resource('Fin.AccountInvalid'),
      addedToCart: false,
      reason: 'the account reference is required',
    };
  }
  const partner = await partnerAsync(config.partnerId);
  const adapter = adapterFor('IC-FIN-03', partner?.connectorSystemName);
  let answer = null;
  try {
    answer = adapter?.validateAccountAsync
      ? await adapter.validateAccountAsync({ service: productId, accountReference, amount })
      : null;
  } catch (err) { answer = { valid: false, error: err.message }; }
  if (answer?.valid !== true) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Fin.AccountInvalid',
      message: resource('Fin.AccountInvalid'),
      addedToCart: false,
      contract: 'IC-FIN-03 ValidateAccount',
    };
  }
  return {
    ok: true,
    valid: true,
    accountReference,
    accountName: answer.accountName ?? null,
    amount,
    mayAddToCart: true,
    contract: 'IC-FIN-03 ValidateAccount',
  };
}

/** AC-FIN-005-03-02: the consumer only enqueues the fulfilment job. */
export async function enqueueFulfilmentAsync({
  orderId, orderItemId, storeId = 1,
}) {
  const item = await repository('OrderItem').getByIdAsync(Number(orderItemId));
  if (!item) return { ok: false, message: 'no such order line' };
  const config = await serviceConfigAsync(item.productId);
  if (!config || config.mode !== 'Integrated') {
    return { ok: true, enqueued: false, reason: 'that line is not an integrated partner service' };
  }
  const existing = await fulfilmentRepo().getOneAsync((f) => Number(f.orderItemId) === Number(orderItemId));
  const fulfilment = existing ?? await fulfilmentRepo().insertAsync({
    orderId: Number(orderId),
    orderItemId: Number(orderItemId),
    productId: Number(item.productId),
    partnerId: config.partnerId,
    accountReference: item.accountReference ?? null,
    amount: Number(item.unitPriceInclTax ?? item.unitPrice ?? 0),
    status: FULFILMENT_STATE.pending,
    attempts: 0,
    createdOnUtc: now(),
  });
  const job = await jobRepo().insertAsync({
    kind: 'Fulfil',
    fulfilmentId: fulfilment.id,
    orderId: Number(orderId),
    status: 'Queued',
    attempts: 0,
    storeId,
    createdOnUtc: now(),
  });
  return {
    ok: true, enqueued: true, fulfilment, job, consumerOnlyEnqueues: true, stateModel: 'SM-FIN-05',
  };
}

/**
 * AC-FIN-005-03-02 and 03-03, BR-FIN-005: the fulfilment task. On success the receipt reference is
 * stored on the order line and added as an order note; after the retries the fulfilment is Failed,
 * finance staff are alerted and FIN asks RET-005 for the refund.
 */
export async function runFulfilmentTaskAsync({ storeId = 1, maxAttempts = null } = {}) {
  if (!await featureEnabledAsync('PRD-FIN-005', storeId)) {
    return { ok: true, skippedStore: storeId, rule: 'BR-FIN-011' };
  }
  const limit = maxAttempts ?? await getSettingAsync('financialservicessettings.connectorretrycount', storeId, null);
  const queued = await jobRepo().getAllAsync((j) => j.kind === 'Fulfil' && ['Queued', 'Retrying'].includes(j.status));
  const fulfilled = [];
  const failed = [];
  for (const job of queued) {
    const fulfilment = await fulfilmentRepo().getByIdAsync(Number(job.fulfilmentId));
    if (!fulfilment) continue;
    const partner = await partnerAsync(fulfilment.partnerId);
    const adapter = adapterFor('IC-FIN-03', partner?.connectorSystemName);
    let answer = null;
    try {
      answer = adapter?.fulfilAsync
        ? await adapter.fulfilAsync({
          service: fulfilment.productId,
          accountReference: fulfilment.accountReference,
          amount: fulfilment.amount,
          orderReference: fulfilment.orderId,
        })
        : null;
    } catch (err) { answer = { status: 'unavailable', error: err.message }; }
    const attempts = Number(job.attempts ?? 0) + 1;
    const order = await repository('Order').getByIdAsync(Number(fulfilment.orderId));
    const customer = order?.customerId ? await repository('Customer').getByIdAsync(Number(order.customerId)) : null;
    if (answer?.receiptReference) {
      const saved = await fulfilmentRepo().updateAsync({
        ...fulfilment,
        status: FULFILMENT_STATE.fulfilled,
        receiptReference: answer.receiptReference,
        fulfilledOnUtc: now(),
        attempts,
      });
      await jobRepo().updateAsync({ ...job, status: 'Done', attempts });
      const item = await repository('OrderItem').getByIdAsync(Number(fulfilment.orderItemId));
      if (item) {
        await repository('OrderItem').updateAsync({ ...item, partnerReceiptReference: answer.receiptReference });
      }
      await repository('OrderNote').insertAsync({
        orderId: fulfilment.orderId,
        note: `The partner service was completed. Receipt ${answer.receiptReference}.`,
        displayToCustomer: true,
        createdOnUtc: now(),
      });
      await sendEventAsync({
        code: 'Fin.Core.PartnerFulfilmentCompleted',
        to: customer?.email,
        tokens: { Service: item?.productId ?? '', Partner: partner?.name ?? '', Receipt: answer.receiptReference },
        storeId,
        feature: 'PRD-FIN-005',
      });
      fulfilled.push({ fulfilmentId: saved.id, receiptReference: answer.receiptReference });
      continue;
    }
    const exhausted = limit !== null && attempts >= Number(limit);
    await jobRepo().updateAsync({
      ...job, status: exhausted ? 'Failed' : 'Retrying', attempts, lastError: answer?.error ?? 'the partner did not answer',
    });
    await fulfilmentRepo().updateAsync({
      ...fulfilment, attempts, status: exhausted ? FULFILMENT_STATE.failed : fulfilment.status,
    });
    if (exhausted) {
      const [ret] = providers('IC-RET-04');
      const trigger = ret?.fn
        ? await ret.fn({
          sourceModule: 'PRD-FIN-005',
          sourceType: 'PartnerFulfilmentFailed',
          sourceId: fulfilment.id,
          orderId: fulfilment.orderId,
          lines: [{ orderItemId: fulfilment.orderItemId, amount: Number(fulfilment.amount) }],
          amount: Number(fulfilment.amount),
          reason: 'the partner service could not be fulfilled',
          storeId,
        })
        : { ok: false, message: 'RET-005 is not installed' };
      await sendEventAsync({
        code: 'Fin.Core.PartnerFulfilmentFailed',
        to: customer?.email,
        tokens: { Service: fulfilment.productId, Partner: partner?.name ?? '' },
        storeId,
        feature: 'PRD-FIN-005',
      });
      failed.push({
        fulfilmentId: fulfilment.id, attempts, financeAlerted: true, refundTrigger: trigger,
      });
    }
  }
  return {
    ok: true,
    fulfilled,
    failed,
    retryCount: limit,
    contract: 'IC-FIN-03 Fulfil / IC-RET-04 RaiseRefundTrigger',
    task: 'FinFulfilmentTask',
    rule: 'BR-FIN-005',
  };
}

export const fulfilmentsAsync = async ({ customer = null } = {}) => {
  if (!await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  return fulfilmentRepo().getAllAsync();
};

/**
 * AC-FIN-005-01-02: a ticketing service is not offered for sale in P1, because no e-ticket can be
 * issued until SVC-009 is delivered.
 */
export async function ticketingAvailabilityAsync({ productId, storeId = 1 }) {
  const config = await serviceConfigAsync(productId);
  if (!config) return { ok: false, message: 'that product is not a partner service' };
  const svc009 = await featureEnabledAsync('PRD-SVC-009', storeId);
  if (config.ticketing !== true) {
    return { ok: true, ticketing: false, offeredForSale: true };
  }
  return {
    ok: true,
    ticketing: true,
    offeredForSale: svc009 === true,
    eTicketIssuedBy: svc009 === true ? 'PRD-SVC-009' : null,
    reason: svc009 === true ? null : 'no e-ticket can be issued until the ticketing feature is delivered',
    phase: svc009 === true ? 'P2' : 'P1',
  };
}
