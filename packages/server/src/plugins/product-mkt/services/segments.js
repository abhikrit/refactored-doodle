// PRD-MKT-011 customer segmentation attributes and PRD-MKT-013 affiliates and referrals.
//
// BR-MKT-009: a segment role is maintained only by the segment task from its rule; a manual
// change to its membership is overwritten at the next run. The task runs under ILocker key
// 'mkt-segment-{RuleId}' (section 12.4).
// BR-MKT-010: a referral reward is given once per referred customer, after the first order is
// Complete, and never when the referred customer matches the referrer by e-mail, phone or device.
// SM-MKT-04 for the referral and SM-MKT-05 for the affiliate commission.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { sendAsync } from '../../../core/messages.js';
import { withLockAsync } from '../../../core/locker.js';
import { subscribe } from '../../../core/events.js';

const now = () => new Date().toISOString();
const round = (n) => Number(Number(n ?? 0).toFixed(2));
const ruleRepo = () => repository('SegmentRule');
const customerRepo = () => repository('Customer');
const roleRepo = () => repository('CustomerRole');
const attributeRepo = () => repository('CustomerAttribute');
const vendorAttributeRepo = () => repository('VendorAttribute');
const affiliateRepo = () => repository('Affiliate');
const referralRepo = () => repository('Referral');
const codeRepo = () => repository('ReferralCode');
const commissionRuleRepo = () => repository('AffiliateCommissionRule');
const commissionRepo = () => repository('AffiliateCommission');

export const SEGMENTS_EDIT = 'Marketing.Core.Segments.CreateEditDelete';
export const REFERRALS_VIEW = 'Marketing.Engagement.Referrals.View';
export const REFERRALS_EDIT = 'Marketing.Engagement.Referrals.CreateEditDelete';
export const AFFILIATES_VIEW = 'Promotions.AffiliatesView';
export const AFFILIATES_EDIT = 'Promotions.AffiliatesCreateEditDelete';

/** SM-MKT-04. */
export const REFERRAL_STATE = {
  registered: 'Registered', void: 'Void', qualified: 'Qualified', rewarded: 'Rewarded',
};

/** SM-MKT-05. */
export const COMMISSION_STATE = {
  accrued: 'Accrued', payable: 'Payable', reversed: 'Reversed', paid: 'Paid',
};

export const segmentLockKey = (ruleId) => `mkt-segment-${ruleId}`;

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ============================ PRD-MKT-011 segmentation attributes ===================== */

/**
 * AC-MKT-011-01-01: gender and date of birth are captured when the native settings are on; the
 * age is derived from the date of birth.
 */
export async function captureProfileAsync({
  customerId, gender = null, dateOfBirth = null, storeId = 1,
}) {
  const genderOn = await getSettingAsync('customersettings.genderenabled', storeId);
  const dobOn = await getSettingAsync('customersettings.dateofbirthenabled', storeId);
  const customer = await customerRepo().getByIdAsync(customerId);
  if (!customer) return { ok: false, message: 'no such account' };
  const changes = {};
  const ignored = [];
  if (gender !== null) {
    if (genderOn === true) changes.gender = gender;
    else ignored.push({ field: 'gender', setting: 'customersettings.genderenabled' });
  }
  if (dateOfBirth !== null) {
    if (dobOn === true) changes.dateOfBirth = dateOfBirth;
    else ignored.push({ field: 'dateOfBirth', setting: 'customersettings.dateofbirthenabled' });
  }
  const saved = Object.keys(changes).length
    ? await customerRepo().updateAsync({ ...customer, ...changes, updatedOnUtc: now() })
    : customer;
  const age = saved.dateOfBirth
    ? Math.floor((Date.now() - new Date(saved.dateOfBirth).getTime()) / (365.25 * 86400000))
    : null;
  return {
    ok: true,
    captured: Object.keys(changes),
    ignored,
    gender: saved.gender ?? null,
    dateOfBirth: saved.dateOfBirth ?? null,
    age,
    ageDerived: age !== null,
  };
}

/** AC-MKT-011-01-02: the native custom customer attributes. */
export async function saveCustomerAttributeAsync({
  name, controlType = 'DropdownList', values = [], isRequired = false,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync('Configuration.ManageSettings', customer)) {
    return denied('Configuration.ManageSettings');
  }
  const existing = await attributeRepo().getOneAsync((a) => a.name === name);
  const row = {
    name,
    controlType,
    values: values.map((v, index) => ({ id: index + 1, name: v })),
    isRequired: isRequired === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await attributeRepo().updateAsync({ ...existing, ...row })
    : await attributeRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, attribute: saved, native: 'CustomerAttribute' };
}

export async function setCustomerAttributeAsync({
  customerId, name, value, storeId = 1,
}) {
  const attribute = await attributeRepo().getOneAsync((a) => a.name === name);
  if (!attribute) return { ok: false, message: `no customer attribute called ${name}` };
  const allowed = (attribute.values ?? []).map((v) => v.name);
  if (allowed.length && !allowed.includes(value)) {
    return {
      ok: false, refused: true, message: `${value} is not one of the values of ${name}`, values: allowed,
    };
  }
  const customer = await customerRepo().getByIdAsync(customerId);
  if (!customer) return { ok: false, message: 'no such account' };
  const attributes = { ...(customer.customerAttributes ?? {}), [name]: value };
  const saved = await customerRepo().updateAsync({ ...customer, customerAttributes: attributes, updatedOnUtc: now() });
  return {
    ok: true, customerAttributes: saved.customerAttributes, storedWithTheCustomer: true, storeId: Number(storeId),
  };
}

/** AC-MKT-011-01-03: the native vendor attribute of a seller. */
export async function saveVendorAttributeAsync({
  name, values = [], customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync('Configuration.ManageSettings', customer)) {
    return denied('Configuration.ManageSettings');
  }
  const existing = await vendorAttributeRepo().getOneAsync((a) => a.name === name);
  const row = {
    name, values: values.map((v, index) => ({ id: index + 1, name: v })), storeId: Number(storeId),
  };
  const saved = existing
    ? await vendorAttributeRepo().updateAsync({ ...existing, ...row })
    : await vendorAttributeRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, attribute: saved, native: 'VendorAttribute' };
}

export async function setVendorAttributeAsync({ vendorId, name, value }) {
  const attribute = await vendorAttributeRepo().getOneAsync((a) => a.name === name);
  if (!attribute) return { ok: false, message: `no vendor attribute called ${name}` };
  const vendor = await repository('Vendor').getByIdAsync(vendorId);
  if (!vendor) return { ok: false, message: 'no such seller' };
  const attributes = { ...(vendor.vendorAttributes ?? {}), [name]: value };
  const saved = await repository('Vendor').updateAsync({ ...vendor, vendorAttributes: attributes });
  return { ok: true, vendorAttributes: saved.vendorAttributes, storedWithTheVendor: true };
}

/**
 * AC-MKT-011-02-01: the segment rule and its target role. The rule names customer attributes,
 * gender, an age band or a role, and the task keeps the role's membership (BR-MKT-009).
 */
export async function saveSegmentRuleAsync({
  id = null, name, conditions = {}, targetRoleSystemName, isActive = true,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(SEGMENTS_EDIT, customer)) return denied(SEGMENTS_EDIT);
  if (!Object.keys(conditions).length) {
    return { ok: false, refused: true, message: 'a segment rule names at least one condition' };
  }
  let role = await roleRepo().getOneAsync((r) => r.systemName === targetRoleSystemName);
  if (!role) {
    role = await roleRepo().insertAsync({
      name: name ?? targetRoleSystemName,
      systemName: targetRoleSystemName,
      active: true,
      isSystemRole: false,
      systemManaged: true,
      createdOnUtc: now(),
    });
  } else if (role.systemManaged !== true) {
    role = await roleRepo().updateAsync({ ...role, systemManaged: true });
  }
  const existing = id === null ? null : await ruleRepo().getByIdAsync(id);
  const row = {
    name,
    conditions,
    targetCustomerRoleId: role.id,
    targetRoleSystemName,
    isActive: isActive !== false,
    lastRunUtc: existing?.lastRunUtc ?? null,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-MKT-005',
    area: 'MKT',
    feature: 'PRD-MKT-011',
    entity: 'SegmentRule',
    entityId: saved.id,
    actor: customer?.email ?? (system ? 'system' : null),
    storeId,
    before: existing ? { conditions: existing.conditions, isActive: existing.isActive } : null,
    after: { conditions: saved.conditions, targetRole: targetRoleSystemName },
    note: existing ? 'segment rule changed' : 'segment rule created',
  });
  return {
    ok: true, rule: saved, targetRole: role.systemName, roleSystemManaged: true, audit: 'AUD-MKT-005',
  };
}

export async function segmentRulesAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(SEGMENTS_EDIT, customer)) return denied(SEGMENTS_EDIT);
  return ruleRepo().getAllAsync(() => true);
}

const matchesConditions = (account, conditions, at) => {
  for (const [field, wanted] of Object.entries(conditions)) {
    if (field === 'gender') { if (account.gender !== wanted) return false; continue; }
    if (field === 'ageBand') {
      if (!account.dateOfBirth) return false;
      const age = Math.floor((at.getTime() - new Date(account.dateOfBirth).getTime()) / (365.25 * 86400000));
      const [from, to] = wanted;
      if (age < Number(from) || (to !== null && age > Number(to))) return false;
      continue;
    }
    if (field === 'role') {
      if (!(account.roles ?? []).includes(wanted)) return false;
      continue;
    }
    if ((account.customerAttributes ?? {})[field] !== wanted) return false;
  }
  return true;
};

/**
 * AC-MKT-011-02-01: the segment task. Customers matching the rule are in the role and customers
 * no longer matching are removed; a manual change is overwritten (BR-MKT-009).
 */
export async function runSegmentTaskAsync({
  ruleId = null, at = new Date(), storeId = 1,
}) {
  const rules = ruleId === null
    ? await ruleRepo().getAllAsync((r) => r.isActive !== false)
    : [await ruleRepo().getByIdAsync(ruleId)].filter(Boolean);
  const runs = [];
  for (const rule of rules) {
    const run = await withLockAsync(segmentLockKey(rule.id), async () => {
      const role = await roleRepo().getByIdAsync(rule.targetCustomerRoleId);
      if (!role) return { ruleId: rule.id, ok: false, reason: 'the target role no longer exists' };
      const accounts = await customerRepo().getAllAsync((c) => !c.deleted && c.active !== false);
      const added = [];
      const removed = [];
      for (const account of accounts) {
        const inRole = (account.roles ?? []).includes(role.systemName);
        const matches = matchesConditions(account, rule.conditions ?? {}, at);
        if (matches && !inRole) {
          await customerRepo().updateAsync({ ...account, roles: [...(account.roles ?? []), role.systemName] });
          added.push(account.email);
          continue;
        }
        if (!matches && inRole) {
          await customerRepo().updateAsync({
            ...account, roles: (account.roles ?? []).filter((r) => r !== role.systemName),
          });
          removed.push(account.email);
        }
      }
      await ruleRepo().updateAsync({ ...rule, lastRunUtc: now() });
      await auditAsync({
        event: 'AUD-MKT-005',
        area: 'MKT',
        feature: 'PRD-MKT-011',
        entity: 'SegmentRule',
        entityId: rule.id,
        actor: 'system',
        storeId,
        after: { added: added.length, removed: removed.length },
        note: 'segment membership run',
      });
      return {
        ruleId: rule.id,
        ok: true,
        role: role.systemName,
        added,
        removed,
        lockKey: segmentLockKey(rule.id),
        maintainedOnlyByTheTask: true,
      };
    });
    runs.push(run);
  }
  return { ok: true, runs, rule: 'BR-MKT-009' };
}

/** AC-MKT-011-02-02: who a campaign or a discount for the segment role reaches. */
export async function segmentMembersAsync({ targetRoleSystemName }) {
  const accounts = await customerRepo().getAllAsync((c) => (c.roles ?? [])
    .includes(targetRoleSystemName) && !c.deleted);
  return {
    role: targetRoleSystemName,
    members: accounts.map((c) => c.email),
    usableBy: ['a campaign (Campaign.CustomerRoleId)', 'a discount requirement (DiscountRules.CustomerRoles)'],
  };
}

/* ============================ PRD-MKT-013 affiliates and referrals ==================== */

export async function saveAffiliateAsync({
  id = null, friendlyUrlName, firstName = null, lastName = null, email = null, active = true,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(AFFILIATES_EDIT, customer)) return denied(AFFILIATES_EDIT);
  const existing = id === null
    ? await affiliateRepo().getOneAsync((a) => a.friendlyUrlName === friendlyUrlName)
    : await affiliateRepo().getByIdAsync(id);
  const row = {
    friendlyUrlName, firstName, lastName, email, active: active !== false, storeId: Number(storeId),
  };
  const saved = existing
    ? await affiliateRepo().updateAsync({ ...existing, ...row })
    : await affiliateRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, affiliate: saved };
}

export async function affiliatesAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(AFFILIATES_VIEW, customer)) return denied(AFFILIATES_VIEW);
  return affiliateRepo().getAllAsync(() => true);
}

/**
 * AC-MKT-013-01-01: a visitor arriving with ?affiliate= or ?affiliateid= carries the affiliate on
 * the customer and on the orders they place; the native affiliate notifications are sent.
 */
export async function arriveFromAffiliateAsync({
  customerId, affiliate = null, affiliateId = null, storeId = 1,
}) {
  const row = affiliateId !== null
    ? await affiliateRepo().getByIdAsync(affiliateId)
    : await affiliateRepo().getOneAsync((a) => a.friendlyUrlName === affiliate);
  if (!row || row.active === false) {
    return { ok: false, applied: false, reason: 'no active affiliate carries that name' };
  }
  const customer = await customerRepo().getByIdAsync(customerId);
  if (!customer) return { ok: false, message: 'no such account' };
  const saved = await customerRepo().updateAsync({ ...customer, affiliateId: row.id });
  return {
    ok: true,
    applied: true,
    affiliateId: row.id,
    customerAffiliateId: saved.affiliateId,
    queryParameters: ['affiliate', 'affiliateid'],
  };
}

export async function affiliateOrdersAsync({ affiliateId, customer = null }) {
  if (customer !== null && !await authorizeAsync(AFFILIATES_VIEW, customer)) return denied(AFFILIATES_VIEW);
  const orders = await repository('Order').getAllAsync((o) => Number(o.affiliateId) === Number(affiliateId));
  return { affiliateId: Number(affiliateId), orders };
}

export async function notifyAffiliateAsync({ orderId, event = 'OrderPlaced.AffiliateNotification', storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(orderId);
  if (!order?.affiliateId) return { sent: false, reason: 'the order carries no affiliate' };
  const affiliate = await affiliateRepo().getByIdAsync(order.affiliateId);
  if (!affiliate?.email) return { sent: false, reason: 'the affiliate has no e-mail address' };
  await sendAsync({
    event,
    to: [affiliate.email],
    tokens: { orderNumber: order.orderNumber, total: order.total },
    storeId,
    feature: 'PRD-MKT-013',
  }).catch(() => null);
  return { sent: true, to: affiliate.email, template: event };
}

/* --------------------------------------------------------------------- the referrals ------ */

export async function referralCodeAsync({ customerId }) {
  const existing = await codeRepo().getOneAsync((c) => Number(c.customerId) === Number(customerId));
  if (existing) return existing;
  return codeRepo().insertAsync({
    customerId: Number(customerId),
    code: `REF-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    createdOnUtc: now(),
  });
}

/**
 * AC-MKT-013-02-01 and 02-03: a referral is Registered when the referred customer registers
 * through the link, and Void when they match the referrer by e-mail, phone or device (BR-MKT-010).
 */
export async function recordReferralAsync({
  code, referredCustomerId, deviceId = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('mkt.referralsenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false, refused: true, reason: 'referrals are not switched on for this client', setting: 'mkt.referralsenabled',
    };
  }
  const row = await codeRepo().getOneAsync((c) => c.code === code);
  if (!row) return { ok: false, message: 'no such referral code' };
  const referrer = await customerRepo().getByIdAsync(row.customerId);
  const referred = await customerRepo().getByIdAsync(referredCustomerId);
  if (!referrer || !referred) return { ok: false, message: 'no such account' };
  const already = await referralRepo().getOneAsync((r) => Number(r.referredCustomerId) === Number(referredCustomerId));
  if (already) return { ok: true, referral: already, alreadyRecorded: true };
  const sameEmail = referrer.email && referrer.email === referred.email;
  const samePhone = referrer.phone && referrer.phone === referred.phone;
  const sameDevice = deviceId && referrer.lastDeviceId && referrer.lastDeviceId === deviceId;
  const selfReferral = Boolean(sameEmail || samePhone || sameDevice
    || Number(referrer.id) === Number(referred.id));
  const saved = await referralRepo().insertAsync({
    referrerId: referrer.id,
    referredCustomerId: referred.id,
    status: selfReferral ? REFERRAL_STATE.void : REFERRAL_STATE.registered,
    qualifyingOrderId: null,
    pointsAwarded: 0,
    voidReason: selfReferral
      ? [sameEmail ? 'the same e-mail' : null, samePhone ? 'the same phone' : null, sameDevice ? 'the same device' : null]
        .filter(Boolean).join(', ')
      : null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    referral: saved,
    state: saved.status,
    selfReferral,
    rule: selfReferral ? 'BR-MKT-010' : null,
  };
}

/**
 * AC-MKT-013-02-02: the referral becomes Qualified when the referred customer's first order is
 * Complete, and Rewarded once the points are added; a reward is given once (BR-MKT-010).
 */
export async function qualifyReferralAsync({ orderId, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(orderId);
  if (!order) return { ok: false, message: 'no such order' };
  if (order.orderStatus !== 'Complete') {
    return { ok: false, reason: `the order is ${order.orderStatus}, not Complete` };
  }
  const referral = await referralRepo().getOneAsync((r) => Number(r.referredCustomerId) === Number(order.customerId));
  if (!referral) return { ok: false, reason: 'that customer was not referred' };
  if (referral.status === REFERRAL_STATE.void) {
    return {
      ok: false, state: REFERRAL_STATE.void, rewarded: false, reason: referral.voidReason, rule: 'BR-MKT-010',
    };
  }
  if (referral.status !== REFERRAL_STATE.registered) {
    return {
      ok: true, state: referral.status, rewarded: referral.status === REFERRAL_STATE.rewarded, alreadyDecided: true,
    };
  }
  const earlier = await repository('Order').getAllAsync((o) => Number(o.customerId) === Number(order.customerId)
    && Number(o.id) !== Number(order.id)
    && o.orderStatus === 'Complete'
    && String(o.createdOnUtc ?? '') < String(order.createdOnUtc ?? ''));
  if (earlier.length) {
    return { ok: false, reason: 'that order is not the first completed order of the referred customer' };
  }
  const qualified = await referralRepo().updateAsync({
    ...referral, status: REFERRAL_STATE.qualified, qualifyingOrderId: order.id, qualifiedOnUtc: now(),
  });
  const points = await getSettingAsync('mkt.referralpoints', storeId);
  if (points === undefined || points === null) {
    return {
      ok: true,
      state: qualified.status,
      rewarded: false,
      reason: 'the referral reward is not configured',
      notStatedInSource: ['mkt.referralpoints'],
    };
  }
  const history = await repository('RewardPointsHistory').insertAsync({
    customerId: qualified.referrerId,
    storeId: Number(storeId),
    points: Number(points),
    message: `Referral reward for order ${order.orderNumber}`,
    usedWithOrderId: order.id,
    usedAmount: 0,
    createdOnUtc: now(),
    endDateUtc: null,
    validPoints: Number(points),
  });
  const rewarded = await referralRepo().updateAsync({
    ...qualified, status: REFERRAL_STATE.rewarded, pointsAwarded: Number(points), rewardedOnUtc: now(),
  });
  const referrer = await customerRepo().getByIdAsync(qualified.referrerId);
  if (referrer?.email) {
    await sendAsync({
      event: 'Mkt.Core.ReferralRewarded',
      to: [referrer.email],
      tokens: { points: Number(points) },
      storeId,
      feature: 'PRD-MKT-013',
    }).catch(() => null);
  }
  await auditAsync({
    event: 'AUD-MKT-006',
    area: 'MKT',
    feature: 'PRD-MKT-013',
    entity: 'Referral',
    entityId: rewarded.id,
    actor: 'system',
    storeId,
    before: { status: REFERRAL_STATE.registered },
    after: { status: REFERRAL_STATE.rewarded, points: Number(points) },
    note: 'referral rewarded',
  });
  return {
    ok: true,
    state: rewarded.status,
    rewarded: true,
    points: Number(points),
    history: history.id,
    through: 'IRewardPointService.AddRewardPointsHistoryEntryAsync',
    audit: 'AUD-MKT-006',
  };
}

export async function referralsAsync({ customer = null, referrerId = null } = {}) {
  if (customer !== null && !await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  return referralRepo().getAllAsync((r) => (referrerId === null
    ? true
    : Number(r.referrerId) === Number(referrerId)));
}

/** The referral tab of My account. */
export async function myReferralsAsync({ customer, storeId = 1 }) {
  const enabled = await getSettingAsync('mkt.referralsenabled', storeId);
  if (enabled !== true) return { shown: false, reason: 'referrals are not switched on' };
  const code = await referralCodeAsync({ customerId: customer.id });
  const rows = await referralRepo().getAllAsync((r) => Number(r.referrerId) === Number(customer.id));
  return {
    shown: true,
    link: `/?ref=${code.code}`,
    code: code.code,
    referrals: rows.map((r) => ({
      status: r.status, pointsAwarded: r.pointsAwarded, createdOnUtc: r.createdOnUtc,
    })),
  };
}

/* ------------------------------------------------------------------ the commissions ------- */

export async function saveCommissionRuleAsync({
  id = null, affiliateId = null, percentage, holdDays, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(REFERRALS_EDIT, customer)) return denied(REFERRALS_EDIT);
  if (!(Number(percentage) > 0)) {
    return { ok: false, refused: true, message: 'a commission rule names a percentage above zero' };
  }
  const existing = id === null ? null : await commissionRuleRepo().getByIdAsync(id);
  const row = {
    affiliateId: affiliateId === null ? null : Number(affiliateId),
    percentage: Number(percentage),
    holdDays: holdDays === null || holdDays === undefined ? null : Number(holdDays),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await commissionRuleRepo().updateAsync({ ...existing, ...row })
    : await commissionRuleRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    rule: saved,
    notStatedInSource: row.holdDays === null ? ['the hold period of a commission rule'] : [],
  };
}

export const commissionRulesAsync = () => commissionRuleRepo().getAllAsync(() => true);

/** AC-MKT-013-03-01: a commission is Accrued when an affiliate order is paid (SM-MKT-05). */
export async function accrueCommissionAsync({ orderId, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(orderId);
  if (!order?.affiliateId) return { ok: false, reason: 'the order carries no affiliate' };
  const rules = await commissionRuleRepo().getAllAsync((r) => r.affiliateId === null
    || Number(r.affiliateId) === Number(order.affiliateId));
  const rule = rules.find((r) => Number(r.affiliateId) === Number(order.affiliateId)) ?? rules[0] ?? null;
  if (!rule) return { ok: false, reason: 'no commission rule applies to that affiliate' };
  const already = await commissionRepo().getOneAsync((c) => Number(c.orderId) === Number(order.id));
  if (already) return { ok: true, commission: already, alreadyAccrued: true };
  const base = Number(order.subTotal ?? order.total ?? 0);
  const saved = await commissionRepo().insertAsync({
    affiliateId: order.affiliateId,
    orderId: order.id,
    amount: round(base * (Number(rule.percentage) / 100)),
    status: COMMISSION_STATE.accrued,
    paymentReference: null,
    holdDays: rule.holdDays,
    accruedOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-MKT-006',
    area: 'MKT',
    feature: 'PRD-MKT-013',
    entity: 'AffiliateCommission',
    entityId: saved.id,
    actor: 'system',
    storeId,
    after: { status: saved.status, amount: saved.amount },
    note: 'affiliate commission accrued',
  });
  return { ok: true, commission: saved, state: saved.status };
}

/** SM-MKT-05: the hold period passes without a refund, so it becomes Payable. */
export async function runCommissionHoldTaskAsync({ at = new Date(), storeId = 1 }) {
  const accrued = await commissionRepo().getAllAsync((c) => c.status === COMMISSION_STATE.accrued);
  const payable = [];
  const waiting = [];
  for (const commission of accrued) {
    if (commission.holdDays === null || commission.holdDays === undefined) {
      waiting.push({ id: commission.id, reason: 'the hold period is not configured' });
      continue;
    }
    const due = new Date(commission.accruedOnUtc).getTime() + Number(commission.holdDays) * 86400000;
    if (at.getTime() < due) { waiting.push({ id: commission.id, reason: 'the hold period has not passed' }); continue; }
    const order = await repository('Order').getByIdAsync(commission.orderId);
    if (order && ['Refunded', 'PartiallyRefunded'].includes(order.paymentStatus)) {
      waiting.push({ id: commission.id, reason: 'the order was refunded' });
      continue;
    }
    payable.push(await commissionRepo().updateAsync({
      ...commission, status: COMMISSION_STATE.payable, payableOnUtc: now(),
    }));
  }
  return {
    ok: true, payable: payable.length, waiting, storeId: Number(storeId),
  };
}

/** SM-MKT-05: the order is refunded first, so the commission is Reversed. */
export async function reverseCommissionAsync({ orderId, storeId = 1 }) {
  const commission = await commissionRepo().getOneAsync((c) => Number(c.orderId) === Number(orderId)
    && [COMMISSION_STATE.accrued, COMMISSION_STATE.payable].includes(c.status));
  if (!commission) return { ok: false, reason: 'no commission of that order can be reversed' };
  const saved = await commissionRepo().updateAsync({
    ...commission, status: COMMISSION_STATE.reversed, reversedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-MKT-006',
    area: 'MKT',
    feature: 'PRD-MKT-013',
    entity: 'AffiliateCommission',
    entityId: saved.id,
    actor: 'system',
    storeId,
    before: { status: commission.status },
    after: { status: COMMISSION_STATE.reversed },
    note: 'affiliate commission reversed',
  });
  return { ok: true, commission: saved, state: saved.status };
}

/** AC-MKT-013-03-02: finance pays a payable commission, through PAY-024 Payout or offline. */
export async function payCommissionAsync({
  id, paymentReference = null, throughPayout = false, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REFERRALS_EDIT, customer)
    && !await authorizeAsync('Payments.Core.Disbursement.Approve', customer)) {
    return denied(REFERRALS_EDIT);
  }
  const commission = await commissionRepo().getByIdAsync(id);
  if (!commission) return { ok: false, message: 'no such commission' };
  if (commission.status !== COMMISSION_STATE.payable) {
    return {
      ok: false, refused: true, rule: 'SM-MKT-05', state: commission.status, message: 'only a payable commission is paid',
    };
  }
  let reference = paymentReference;
  let through = 'offline';
  if (throughPayout) {
    const { providers } = await import('../../../core/providers.js');
    const [payout] = providers('IC-PAY-01');
    if (payout) {
      const answer = await payout.fn({
        operation: 'Payout',
        amount: commission.amount,
        reference: `affiliate-commission-${commission.id}`,
        storeId,
      }).catch(() => null);
      reference = answer?.providerRef ?? answer?.reference ?? reference;
      through = 'PRD-PAY-024 Payout (IC-PAY-01)';
    }
  }
  const saved = await commissionRepo().updateAsync({
    ...commission,
    status: COMMISSION_STATE.paid,
    paymentReference: reference,
    paidOnUtc: now(),
    paidBy: customer?.email ?? null,
  });
  await auditAsync({
    event: 'AUD-MKT-006',
    area: 'MKT',
    feature: 'PRD-MKT-013',
    entity: 'AffiliateCommission',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: COMMISSION_STATE.payable },
    after: { status: COMMISSION_STATE.paid, paymentReference: reference },
    note: 'affiliate commission paid',
  });
  return {
    ok: true, commission: saved, state: saved.status, paymentReference: reference, through,
  };
}

export async function commissionsAsync({ customer = null, affiliateId = null } = {}) {
  if (customer !== null && !await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  return commissionRepo().getAllAsync((c) => (affiliateId === null
    ? true
    : Number(c.affiliateId) === Number(affiliateId)));
}

/** The affiliate and referral report of section 14.1. */
export async function referralReportAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  const affiliates = await affiliateRepo().getAllAsync(() => true);
  const commissions = await commissionRepo().getAllAsync(() => true);
  const referrals = await referralRepo().getAllAsync(() => true);
  return {
    ok: true,
    report: 'Affiliate orders and commissions; referrals',
    affiliates: affiliates.map((a) => ({
      friendlyUrlName: a.friendlyUrlName,
      active: a.active !== false,
      commissions: commissions.filter((c) => Number(c.affiliateId) === Number(a.id)).length,
      payable: round(commissions.filter((c) => Number(c.affiliateId) === Number(a.id)
        && c.status === COMMISSION_STATE.payable)
        .reduce((sum, c) => sum + Number(c.amount), 0)),
    })),
    referrals: {
      registered: referrals.filter((r) => r.status === REFERRAL_STATE.registered).length,
      qualified: referrals.filter((r) => r.status === REFERRAL_STATE.qualified).length,
      rewarded: referrals.filter((r) => r.status === REFERRAL_STATE.rewarded).length,
      void: referrals.filter((r) => r.status === REFERRAL_STATE.void).length,
    },
  };
}

/** The consumers of section 12.3: each only enqueues or records, never moves money. */
export function registerReferralConsumers() {
  subscribe('CustomerRegisteredEvent', {
    area: 'MKT',
    feature: 'PRD-MKT-013',
    name: 'record the referral',
    fn: async (payload) => {
      if (!payload?.referralCode || !payload?.customerId) return;
      await recordReferralAsync({
        code: payload.referralCode,
        referredCustomerId: payload.customerId,
        deviceId: payload.deviceId ?? null,
        storeId: payload.storeId ?? 1,
      });
    },
  });
  subscribe('OrderStatusChangedEvent', {
    area: 'MKT',
    feature: 'PRD-MKT-013',
    name: 'qualify the referral',
    fn: async (payload) => {
      const order = payload?.order ?? payload;
      if (!order?.id || (payload?.orderStatus ?? order.orderStatus) !== 'Complete') return;
      await qualifyReferralAsync({ orderId: order.id, storeId: order.storeId ?? 1 });
    },
  });
  subscribe('OrderPaidEvent', {
    area: 'MKT',
    feature: 'PRD-MKT-013',
    name: 'accrue the affiliate commission',
    fn: async (payload) => {
      const order = payload?.order ?? payload;
      if (!order?.id) return;
      await accrueCommissionAsync({ orderId: order.id, storeId: order.storeId ?? 1 });
    },
  });
  subscribe('OrderRefundedEvent', {
    area: 'MKT',
    feature: 'PRD-MKT-013',
    name: 'reverse the affiliate commission',
    fn: async (payload) => {
      const order = payload?.order ?? payload;
      if (!order?.id) return;
      await reverseCommissionAsync({ orderId: order.id, storeId: order.storeId ?? 1 });
    },
  });
  return { consumers: 4 };
}
