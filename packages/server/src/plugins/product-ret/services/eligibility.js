// PRD-RET-001 return requests and PRD-RET-002 return eligibility rules.
//
// BR-RET-010: an item may be returned only when native returns are on, the order is Complete, the
// product is not NotReturnable, the rule that applies allows it, its window has not passed and a
// quantity is still left after earlier requests.
// BR-RET-011: precedence - the native product flag, then a product rule, then a seller rule, then
// a category rule, then the global setting.
// BR-RET-012: the check runs again on submit, as an action filter on the native submit action and
// as the IReturnRequestService.InsertReturnRequestAsync override.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerActionFilter } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;
const ruleRepo = () => repository('ReturnRule');
const requestRepo = () => repository('ReturnRequest');
const orderRepo = () => repository('Order');

export const RULES_EDIT = 'Returns.Core.Rules.CreateEditDelete';

/** SM-RET-01, with the native ReturnRequestStatus each RET status maps to. */
export const RETURN_STATE = {
  Requested: 'Requested',
  Approved: 'Approved',
  RequestRejected: 'RequestRejected',
  Cancelled: 'Cancelled',
  Received: 'Received',
  Accepted: 'Accepted',
  PartiallyAccepted: 'PartiallyAccepted',
  InspectionRejected: 'InspectionRejected',
  RefundRequested: 'RefundRequested',
  Refunded: 'Refunded',
  Repaired: 'Repaired',
};

export const NATIVE_STATUS_FOR = {
  Requested: 'Pending',
  Approved: 'ReturnAuthorized',
  RequestRejected: 'RequestRejected',
  Cancelled: 'Cancelled',
  Received: 'Received',
  Accepted: 'Received',
  PartiallyAccepted: 'Received',
  InspectionRejected: 'RequestRejected',
  RefundRequested: 'Received',
  Refunded: 'ItemsRefunded',
  Repaired: 'ItemsRepaired',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ================================================ the rules (PRD-RET-002) ============== */

/**
 * AC-RET-002-01-01, 01-02, 01-04 and 01-06: a rule by product, seller or category, with its
 * window, where the window starts and the conditions the shopper must confirm.
 */
export async function saveRuleAsync({
  id = null, scope, productId = null, vendorId = null, categoryId = null, returnable = true,
  windowDays = null, windowStart = 'order', conditions = null, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  if (!['product', 'seller', 'category', 'global'].includes(scope)) {
    return { ok: false, message: 'a rule covers a product, a seller, a category or the whole shop', nothingChanged: true };
  }
  if (!['order', 'delivery'].includes(windowStart)) {
    return { ok: false, message: 'a window starts at the order date or the delivery date', nothingChanged: true };
  }
  // AC-RET-002-01-04: the native order-level window runs first, so it may not be shorter
  const nativeWindow = await getSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', storeId);
  const others = await ruleRepo().getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (id === null || Number(r.id) !== Number(id)));
  const longest = Math.max(
    Number(windowDays ?? 0),
    ...others.map((r) => Number(r.windowDays ?? 0)),
  );
  if (nativeWindow !== undefined && nativeWindow !== null
    && Number(nativeWindow) !== 0 && longest > Number(nativeWindow)) {
    return {
      ok: false,
      messageKey: 'Ret.WindowSettingConflict',
      message: resource('Ret.WindowSettingConflict'),
      nativeWindowDays: Number(nativeWindow),
      longestRuleWindowDays: longest,
      nothingChanged: true,
      rule: 'BR-RET-011',
    };
  }
  const existing = id === null ? null : await ruleRepo().getByIdAsync(Number(id));
  const row = {
    scope,
    productId: productId === null ? null : Number(productId),
    vendorId: vendorId === null ? null : Number(vendorId),
    categoryId: categoryId === null ? null : Number(categoryId),
    returnable: returnable === true,
    windowDays: windowDays === null ? null : Number(windowDays),
    windowStart,
    conditions,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync(row);
  await auditAsync({
    event: 'AUD-RET-002',
    area: 'RET',
    feature: 'PRD-RET-002',
    entity: 'ReturnRule',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: existing ?? null,
    after: row,
  });
  return { ok: true, rule: saved, rulePrecedence: 'BR-RET-011' };
}

export async function deleteRuleAsync({ ruleId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  const rule = await ruleRepo().getByIdAsync(Number(ruleId));
  if (!rule) return { ok: false, message: 'no such rule' };
  await ruleRepo().deleteAsync(Number(ruleId));
  await auditAsync({
    event: 'AUD-RET-002',
    area: 'RET',
    feature: 'PRD-RET-002',
    entity: 'ReturnRule',
    entityId: ruleId,
    actor: customer?.email ?? null,
    storeId,
    before: rule,
    after: null,
  });
  return { ok: true, deleted: true };
}

export const rulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/** BR-RET-011: the rule that decides, and why. */
async function ruleForAsync({ product, order, storeId }) {
  const rules = await rulesAsync({ storeId });
  if (product?.notReturnable === true) {
    return {
      returnable: false, source: 'the native product flag', windowDays: null, windowStart: 'order', conditions: null,
    };
  }
  const byProduct = rules.find((r) => r.scope === 'product'
    && Number(r.productId) === Number(product?.id ?? -1));
  if (byProduct) return { ...byProduct, source: 'a product rule' };
  const bySeller = rules.find((r) => r.scope === 'seller'
    && Number(r.vendorId) === Number(product?.vendorId ?? order?.vendorId ?? -1));
  if (bySeller) return { ...bySeller, source: 'a seller rule' };
  const categories = await repository('ProductCategory')
    .getAllAsync((m) => Number(m.productId) === Number(product?.id ?? -1));
  const byCategory = rules.find((r) => r.scope === 'category'
    && categories.some((m) => Number(m.categoryId) === Number(r.categoryId)));
  if (byCategory) return { ...byCategory, source: 'a category rule' };
  const global = rules.find((r) => r.scope === 'global');
  if (global) return { ...global, source: 'the rule for the whole shop' };
  const enabled = await getSettingAsync('returnrequestsettings.returnrequestsenabled', storeId);
  return {
    returnable: enabled !== false,
    source: 'the global setting',
    windowDays: null,
    windowStart: 'order',
    conditions: null,
  };
}

/* ================================================ the return form (PRD-RET-001) ======== */

/**
 * AC-RET-001-01-01, 01-02, 01-03 and AC-RET-002-01-01, 01-02, 01-03, 01-05: the items a shopper
 * may return, and why each of the others may not.
 */
export async function returnFormAsync({
  orderNumber = null, orderId = null, customer = null, storeId = 1,
}) {
  const order = orderNumber !== null
    ? await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber)
    : await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  if (customer?.id && Number(order.customerId ?? -1) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'that order belongs to another shopper' };
  }
  const enabled = await getSettingAsync('returnrequestsettings.returnrequestsenabled', storeId);
  const completedOnly = await getSettingAsync('returnrequestsettings.returnrequestsforcompletedordersonly', storeId);
  const days = await getSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', storeId);
  const downloadableAllowed = await getSettingAsync('returnrequestsettings.downloadableproductsreturnrequestsallowed', storeId);
  const reasons = (await repository('ReturnRequestReason')
    .getAllAsync((r) => r.storeId === undefined || Number(r.storeId ?? storeId) === Number(storeId)))
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
  const actions = (await repository('ReturnRequestAction')
    .getAllAsync((r) => r.storeId === undefined || Number(r.storeId ?? storeId) === Number(storeId)))
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
  const policyTopic = await getSettingAsync('ret.returnspolicytopicsystemname', storeId);
  const topic = policyTopic
    ? await repository('Topic').getOneAsync((t) => t.systemName === policyTopic)
    : null;

  // AC-RET-001-01-02: no form at all when returns are off, the order is not Complete or the
  // native window has passed
  const refusals = [];
  if (enabled === false) refusals.push('returns are switched off for this shop');
  if (completedOnly !== false && order.orderStatus !== 'Complete') {
    refusals.push('the order is not complete yet');
  }
  if (days !== undefined && days !== null && Number(days) !== 0) {
    const placed = new Date(order.createdOnUtc ?? now());
    if (Date.now() - placed.getTime() > Number(days) * DAY) {
      refusals.push('the time for returning this order has passed');
    }
  }
  if (refusals.length > 0) {
    return {
      ok: true,
      formShown: false,
      linkShown: false,
      redirectTo: '/',
      reasons: refusals,
      returnCreated: false,
    };
  }

  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const offered = [];
  const withheld = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(item.productId));
    // eslint-disable-next-line no-await-in-loop
    const already = (await requestRepo()
      .getAllAsync((r) => Number(r.orderItemId) === Number(item.id)
        && r.status !== RETURN_STATE.Cancelled))
      .reduce((sum, r) => sum + Number(r.quantity ?? 0), 0);
    const left = Number(item.quantity ?? 0) - already;
    const line = {
      orderItemId: item.id,
      productId: item.productId,
      productName: product?.name ?? null,
      quantity: Number(item.quantity ?? 0),
      alreadyRequested: already,
      quantityAvailable: Math.max(0, left),
      unitPrice: Number(item.priceInclTax ?? item.unitPrice ?? 0),
    };
    if (product?.isDownload === true && downloadableAllowed !== true) {
      withheld.push({ ...line, why: 'a downloadable product cannot be returned' });
      continue;
    }
    if (left <= 0) {
      withheld.push({ ...line, why: 'every one of these is already in a return request' });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const rule = await ruleForAsync({ product, order, storeId });
    if (rule.returnable !== true) {
      withheld.push({ ...line, why: `this item cannot be returned (${rule.source})`, decidedBy: rule.source });
      continue;
    }
    if (rule.windowDays !== null && rule.windowDays !== undefined) {
      const from = rule.windowStart === 'delivery'
        ? new Date(order.deliveredOnUtc ?? order.createdOnUtc ?? now())
        : new Date(order.createdOnUtc ?? now());
      if (Date.now() - from.getTime() > Number(rule.windowDays) * DAY) {
        withheld.push({
          ...line,
          why: `the ${rule.windowDays} days for returning this item have passed`,
          decidedBy: rule.source,
        });
        continue;
      }
    }
    offered.push({
      ...line,
      decidedBy: rule.source,
      windowDays: rule.windowDays ?? null,
      windowStart: rule.windowStart ?? 'order',
      conditions: rule.conditions ?? null,
      confirmationRequired: Boolean(rule.conditions),
    });
  }

  const { estimatedFeesAsync } = await import('./fees.js');
  const fees = await estimatedFeesAsync({ lines: offered, orderId: order.id, storeId });

  return {
    ok: true,
    formShown: true,
    linkShown: true,
    order: { id: order.id, orderNumber: order.orderNumber, status: order.orderStatus },
    items: offered,
    withheld,
    reasons: reasons.map((r) => ({ id: r.id, name: r.name, displayOrder: r.displayOrder ?? 0 })),
    actions: actions.map((a) => ({ id: a.id, name: a.name, displayOrder: a.displayOrder ?? 0 })),
    policy: topic ? { systemName: topic.systemName, title: topic.title, link: `/topic/${topic.systemName}` } : null,
    policyTopicShared: 'PRD-CAT-031 shows the same topic on the product and order pages',
    filesAllowed: await getSettingAsync('returnrequestsettings.returnrequestsallowfiles', storeId) === true,
    maximumFileSizeKb: await getSettingAsync('returnrequestsettings.returnrequestsfilemaximumsize', storeId) ?? null,
    estimatedFees: fees.perItem,
    feesMessageKey: fees.perItem.length > 0 ? 'Ret.FeesNotice' : null,
    feesMessage: fees.perItem.length > 0 ? resource('Ret.FeesNotice') : null,
    rule: 'BR-RET-010',
  };
}

/** The check a submission goes through, line by line (BR-RET-010 and BR-RET-012). */
export async function checkLinesAsync({
  orderId, lines = [], storeId = 1,
}) {
  const form = await returnFormAsync({ orderId, storeId });
  if (form.ok !== true) return { ok: false, message: form.message };
  if (form.formShown !== true) {
    return {
      ok: false,
      messageKey: 'Ret.ItemNotEligible',
      message: resource('Ret.ItemNotEligible'),
      reasons: form.reasons,
      refused: lines.map((l) => l.orderItemId),
    };
  }
  const refused = [];
  for (const line of lines) {
    const offered = form.items.find((i) => Number(i.orderItemId) === Number(line.orderItemId));
    if (!offered) {
      refused.push({ orderItemId: line.orderItemId, why: 'this item cannot be returned' });
      continue;
    }
    if (Number(line.quantity ?? 0) <= 0) {
      refused.push({ orderItemId: line.orderItemId, why: 'the quantity must be at least one' });
      continue;
    }
    if (Number(line.quantity) > offered.quantityAvailable) {
      refused.push({
        orderItemId: line.orderItemId,
        why: `only ${offered.quantityAvailable} of these are still available to return`,
        quantityAvailable: offered.quantityAvailable,
      });
      continue;
    }
    if (offered.confirmationRequired && line.conditionsConfirmed !== true) {
      refused.push({
        orderItemId: line.orderItemId,
        why: 'the conditions of the return must be confirmed',
        conditions: offered.conditions,
      });
    }
  }
  if (refused.length > 0) {
    return {
      ok: false,
      messageKey: 'Ret.ItemNotEligible',
      message: resource('Ret.ItemNotEligible'),
      refused,
      formShownAgain: true,
      created: 0,
      rule: 'BR-RET-012',
    };
  }
  return { ok: true, lines, form };
}

/**
 * BR-RET-012: the action filter on the native submit action, and the override of
 * IReturnRequestService.InsertReturnRequestAsync as the second guard.
 */
export function registerSubmitGuards() {
  const filter = registerActionFilter('ReturnRequestController.ReturnRequestSubmit', {
    area: 'RET',
    feature: 'PRD-RET-002',
    name: 'the return eligibility check of every submitted line',
    fn: async ({ orderId, lines = [], storeId = 1 }) => {
      const checked = await checkLinesAsync({ orderId, lines, storeId });
      if (checked.ok === true) return { ok: true };
      return {
        ok: false,
        refuse: true,
        messageKey: checked.messageKey,
        message: checked.message,
        refused: checked.refused ?? [],
      };
    },
  });
  const insertGuard = registerActionFilter('IReturnRequestService.InsertReturnRequestAsync', {
    area: 'RET',
    feature: 'PRD-RET-002',
    name: 'the second guard on the insert itself',
    fn: async ({
      orderId, orderItemId, quantity, storeId = 1,
    }) => {
      const checked = await checkLinesAsync({
        orderId, lines: [{ orderItemId, quantity, conditionsConfirmed: true }], storeId,
      });
      if (checked.ok === true) return { ok: true };
      return {
        ok: false,
        refuse: true,
        messageKey: checked.messageKey,
        message: checked.message,
        rule: 'BR-RET-012',
      };
    },
  });
  return { filter, insertGuard, rule: 'BR-RET-012' };
}

/** AC-RET-001-05-03: the return settings the product pack states, and the 5.00.1 defaults. */
export async function returnSettingsAsync({ storeId = 1 } = {}) {
  const keys = [
    'returnrequestsettings.returnrequestsenabled',
    'returnrequestsettings.returnrequestsforcompletedordersonly',
    'returnrequestsettings.returnreasonsenabled',
    'returnrequestsettings.returnactionsenabled',
    'returnrequestsettings.guestreturnrequestsallowed',
    'returnrequestsettings.useeuwithdrawallocales',
    'returnrequestsettings.downloadableproductsreturnrequestsallowed',
    'returnrequestsettings.numberofdaysreturnrequestavailable',
    'returnrequestsettings.returnrequestnumbermask',
    'returnrequestsettings.returnrequestsallowfiles',
    'returnrequestsettings.returnrequestsfilemaximumsize',
  ];
  const values = {};
  for (const key of keys) {
    // eslint-disable-next-line no-await-in-loop
    values[key] = await getSettingAsync(key, storeId) ?? null;
  }
  return {
    values,
    reasonsAndActionsOn: values['returnrequestsettings.returnreasonsenabled'] !== false
      && values['returnrequestsettings.returnactionsenabled'] !== false,
    whyItMatters: 'with the reason or action lists off the native submit stores "not available" instead of the choice, which BR-RET-002 relies on',
    storeThenShared: 'a store value wins over the shared value at StoreId 0',
  };
}
