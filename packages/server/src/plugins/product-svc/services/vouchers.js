// PRD-SVC-009 Service vouchers and e-tickets (held by PO-REC-v8).
//
// A service voucher is proof of a paid service, not store credit: the native GiftCard is not
// reused. BR-SVC-070: a code is unique per store, not guessable and carries a check character, and
// a voucher can be redeemed only by the vendor of its service (or outlet staff for operator
// services), within its validity, while uses remain.
//
// L1 section 6.2 principle 8: the OrderPaidEvent consumer only ENQUEUES an issue job; the job
// issues the vouchers, because a consumer's exception is swallowed.

import { randomBytes } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource as localeResource } from '../../../core/messages.js';
import { registerProvider } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync } from '../../../core/locker.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { VOUCHERS_REDEEM, denied } from './resources.js';
import { POLICY_TYPE, policyInForceAsync } from './bookings.js';

const now = () => new Date().toISOString();
const voucherRepo = () => repository('ServiceVoucher');
const redemptionRepo = () => repository('VoucherRedemption');
const jobRepo = () => repository('SvcJob');
const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const productRepo = () => repository('Product');
const customerRepo = () => repository('Customer');

export const HELD_LABEL = 'Prototype default - decision PO-REC-v8 pending';

/** SM-SVC-04. */
export const VOUCHER_STATE = {
  Issued: 'Issued', Redeemed: 'Redeemed', Expired: 'Expired', Cancelled: 'Cancelled',
};

export const voucherLockKey = (code) => `svc-voucher-${code}`;

/* ======================================================= the code ======================= */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1: a code is read aloud

/** BR-SVC-070: a check character over the body, so a mistyped code fails before any lookup. */
export function checkCharacter(body) {
  const sum = [...body].reduce((acc, ch) => acc + ALPHABET.indexOf(ch) + 1, 0);
  return ALPHABET[sum % ALPHABET.length];
}

function randomBody(length) {
  const bytes = randomBytes(length);
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

export function validCodeFormat(code) {
  const text = String(code ?? '').toUpperCase();
  if (text.length < 2) return false;
  return checkCharacter(text.slice(0, -1)) === text.slice(-1);
}

/**
 * A code that is unique in the store. The length is a client value with no stated default, so
 * issuing says so rather than choosing one.
 */
async function newCodeAsync({ storeId }) {
  const length = await getSettingAsync('servicessettings.vouchercodelength', storeId, null);
  if (length === null || length === undefined) {
    return { ok: false, notConfigured: true, setting: 'servicessettings.vouchercodelength' };
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const body = randomBody(Number(length));
    const code = body + checkCharacter(body);
    // eslint-disable-next-line no-await-in-loop
    const clash = await voucherRepo().getOneAsync((v) => v.code === code
      && Number(v.storeId ?? 1) === Number(storeId));
    if (!clash) return { ok: true, code };
  }
  return { ok: false, message: 'no free voucher code was found' };
}

/* ======================================================= the issue job ================== */

/** The OrderPaidEvent consumer only enqueues; it never issues (consumer exceptions are swallowed). */
export async function enqueueIssueAsync({ orderId, storeId = 1 }) {
  const existing = await jobRepo().getOneAsync((j) => j.kind === 'voucher-issue'
    && Number(j.orderId) === Number(orderId) && j.status === 'queued');
  if (existing) return { ok: true, job: existing, alreadyQueued: true };
  const job = await jobRepo().insertAsync({
    kind: 'voucher-issue',
    orderId: Number(orderId),
    status: 'queued',
    queuedOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, job, enqueuedOnly: true, principle: 'L1 section 6.2 principle 8',
  };
}

export const jobsAsync = (kind = null) => jobRepo()
  .getAllAsync((j) => (kind === null || j.kind === kind));

/** The per-service voucher rule: validity and uses, a row, never a setting key (BR-SVC-101). */
export async function voucherRuleAsync({ productId, at = null, storeId = 1 }) {
  const policy = await policyInForceAsync({
    productId, type: POLICY_TYPE.SignOff, at, storeId,
  });
  const values = policy?.values?.voucher ?? null;
  if (!values) return null;
  return { ...values, policyId: policy.id, version: policy.version };
}

export async function saveVoucherRuleAsync({
  productId, validityDays, usesPerVoucher = 1, customer = null, storeId = 1,
}) {
  const { savePolicyAsync } = await import('./bookings.js');
  return savePolicyAsync({
    productId,
    type: POLICY_TYPE.SignOff,
    values: { voucher: { validityDays: Number(validityDays), usesPerVoucher: Number(usesPerVoucher), issuesVouchers: true } },
    customer,
    storeId,
  });
}

/**
 * AC-SVC-009-01-01: the job issues one voucher per unit with a unique, non-guessable code and a QR
 * payload, status Issued, sent through TRK-005. Issuing is idempotent per order line.
 * AC-SVC-009-03-01: a ticketing partner service listed under FIN-005 with voucher issue enabled
 * takes exactly the same path.
 */
export async function runIssueTaskAsync({ storeId = 1 } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-009', storeId)) return featureOff('PRD-SVC-009');
  const queued = await jobRepo().getAllAsync((j) => j.kind === 'voucher-issue' && j.status === 'queued');
  const issued = [];
  const skipped = [];
  for (const job of queued) {
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(job.orderId));
    if (!order || order.paymentStatus !== 'Paid') {
      skipped.push({ orderId: job.orderId, why: 'the order is not paid' });
      // eslint-disable-next-line no-await-in-loop
      await jobRepo().updateAsync({ ...job, status: 'skipped', ranOnUtc: now() });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      // eslint-disable-next-line no-await-in-loop
      const rule = await voucherRuleAsync({ productId: item.productId, storeId });
      if (!rule || rule.issuesVouchers !== true) continue;
      // idempotent per order line
      // eslint-disable-next-line no-await-in-loop
      const already = await voucherRepo().getAllAsync((v) => Number(v.orderItemId) === Number(item.id));
      if (already.length > 0) {
        skipped.push({ orderItemId: item.id, why: 'already issued', vouchers: already.length });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(item.productId));
      for (let unit = 0; unit < Number(item.quantity ?? 1); unit += 1) {
        // eslint-disable-next-line no-await-in-loop
        const made = await newCodeAsync({ storeId });
        if (made.ok !== true) { skipped.push({ orderItemId: item.id, ...made }); break; }
        const validTo = rule.validityDays
          ? new Date(Date.now() + Number(rule.validityDays) * 86400000).toISOString()
          : null;
        // eslint-disable-next-line no-await-in-loop
        const voucher = await voucherRepo().insertAsync({
          code: made.code,
          orderItemId: item.id,
          orderId: order.id,
          productId: item.productId,
          vendorId: product?.vendorId ?? null,
          customerId: order.customerId,
          usesTotal: Number(rule.usesPerVoucher ?? 1),
          usesLeft: Number(rule.usesPerVoucher ?? 1),
          validFromUtc: now(),
          validToUtc: validTo,
          status: VOUCHER_STATE.Issued,
          // the QR payload is the code, so a scan and a typed code reach the same check
          qrPayload: `svc-voucher:${made.code}`,
          createdOnUtc: now(),
          storeId: Number(storeId),
        });
        issued.push(voucher);
        // eslint-disable-next-line no-await-in-loop
        const shopper = order.customerId ? await customerRepo().getByIdAsync(Number(order.customerId)) : null;
        // eslint-disable-next-line no-await-in-loop
        await sendEventAsync({
          code: 'Svc.Core.VoucherIssued',
          to: shopper?.email ?? null,
          tokens: { Service: product?.name ?? '', Code: voucher.code, Qr: voucher.qrPayload },
          storeId,
          feature: 'PRD-SVC-009',
        });
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await jobRepo().updateAsync({ ...job, status: 'done', ranOnUtc: now() });
  }
  return {
    ok: true,
    ran: true,
    issued,
    issuedCount: issued.length,
    skipped,
    idempotentPerLine: true,
    rule: 'BR-SVC-070',
    held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/* ======================================================= validate and redeem ============ */

const invalid = (why) => ({
  ok: false,
  valid: false,
  messageKey: 'Svc.VoucherInvalid',
  // the message says only that it is not valid
  message: localeResource('Svc.VoucherInvalid'),
  why,
});

/**
 * IC-SVC-02 ValidateVoucher. AC-SVC-009-02-02: a Redeemed, Expired or Cancelled voucher, or one
 * for another vendor's service, is refused with Svc.VoucherInvalid, which says nothing more.
 */
export async function validateVoucherAsync({
  code, customer = null, outlet = null, storeId = 1,
}) {
  const text = String(code ?? '').toUpperCase();
  if (!validCodeFormat(text)) return invalid('the code fails its check character');
  const voucher = await voucherRepo().getOneAsync((v) => v.code === text
    && Number(v.storeId ?? 1) === Number(storeId));
  if (!voucher) return invalid('no voucher with that code in this store');
  if (voucher.status !== VOUCHER_STATE.Issued) return invalid(`the voucher is ${voucher.status}`);
  if (voucher.validToUtc && new Date(voucher.validToUtc) < new Date()) {
    return invalid('the validity has ended');
  }
  if (Number(voucher.usesLeft) <= 0) return invalid('no uses are left');
  // the vendor of the service, or outlet staff for an operator service (no vendor)
  const redeemerVendor = Number(customer?.vendorId ?? 0);
  const atOutlet = outlet !== null || (customer?.roles ?? []).includes('Agent');
  if (voucher.vendorId && redeemerVendor && Number(voucher.vendorId) !== redeemerVendor) {
    return invalid('the voucher is for another vendor service');
  }
  if (voucher.vendorId && !redeemerVendor && !atOutlet) {
    return invalid('the redeemer is neither the vendor of that service nor outlet staff');
  }
  return {
    ok: true,
    valid: true,
    code: voucher.code,
    service: voucher.productId,
    usesLeft: Number(voucher.usesLeft),
    usesTotal: Number(voucher.usesTotal),
    validToUtc: voucher.validToUtc,
    contract: 'IC-SVC-02 ValidateVoucher',
  };
}

/**
 * IC-SVC-02 RedeemVoucher. AC-SVC-009-02-01: the uses fall by one, at zero the voucher is
 * Redeemed, and the time, user and place are recorded; audited (AUD-SVC-004).
 * AC-SVC-009-02-03: under ILocker key 'svc-voucher-{Code}' only one of two simultaneous scans wins.
 */
export async function redeemVoucherAsync({
  code, customer = null, outlet = null, storeId = 1,
}) {
  if (!await authorizeAsync(VOUCHERS_REDEEM, customer)) {
    await auditAsync({
      event: 'AUD-SVC-004',
      area: 'SVC',
      feature: 'PRD-SVC-009',
      entity: 'ServiceVoucher',
      entityId: null,
      storeId,
      after: { code, result: 'refused: no permission' },
    });
    return denied(VOUCHERS_REDEEM);
  }
  const text = String(code ?? '').toUpperCase();
  return withLockAsync(voucherLockKey(text), async () => {
    const check = await validateVoucherAsync({
      code: text, customer, outlet, storeId,
    });
    if (check.valid !== true) {
      await auditAsync({
        event: 'AUD-SVC-004',
        area: 'SVC',
        feature: 'PRD-SVC-009',
        entity: 'ServiceVoucher',
        entityId: null,
        storeId,
        after: {
          code: text, user: customer?.email ?? null, place: outlet ?? null, result: 'refused',
        },
      });
      return check;
    }
    const voucher = await voucherRepo().getOneAsync((v) => v.code === text
      && Number(v.storeId ?? 1) === Number(storeId));
    const left = Number(voucher.usesLeft) - 1;
    const saved = await voucherRepo().updateAsync({
      ...voucher,
      usesLeft: left,
      status: left <= 0 ? VOUCHER_STATE.Redeemed : VOUCHER_STATE.Issued,
      redeemedOnUtc: left <= 0 ? now() : voucher.redeemedOnUtc ?? null,
    });
    const redemption = await redemptionRepo().insertAsync({
      voucherId: voucher.id,
      code: text,
      redeemedBy: customer?.email ?? 'the provider',
      place: outlet ?? (customer?.vendorId ? `vendor ${customer.vendorId}` : 'unknown'),
      redeemedOnUtc: now(),
      storeId: Number(storeId),
    });
    await auditAsync({
      event: 'AUD-SVC-004',
      area: 'SVC',
      feature: 'PRD-SVC-009',
      entity: 'ServiceVoucher',
      entityId: voucher.id,
      storeId,
      before: { usesLeft: Number(voucher.usesLeft), status: voucher.status },
      after: {
        code: text,
        user: customer?.email ?? null,
        place: redemption.place,
        result: 'redeemed',
        usesLeft: left,
        status: saved.status,
      },
    });
    return {
      ok: true,
      voucher: saved,
      usesLeft: left,
      status: saved.status,
      redemption,
      lockKey: voucherLockKey(text),
      contract: 'IC-SVC-02 RedeemVoucher',
      rule: 'BR-SVC-070',
    };
  });
}

/** IC-SVC-02, callable by the seller portal, the outlet and the CHN mobile channel. */
export function registerVoucherContract() {
  const OPERATIONS = ['ValidateVoucher', 'RedeemVoucher'];
  return registerProvider('IC-SVC-02', {
    area: 'SVC',
    feature: 'PRD-SVC-009',
    name: 'ValidateVoucher, RedeemVoucher',
    operations: OPERATIONS,
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'ValidateVoucher': return validateVoucherAsync(args);
        case 'RedeemVoucher': return redeemVoucherAsync(args);
        default: return { ok: false, message: `IC-SVC-02 has no operation ${operation}` };
      }
    },
  });
}

/* ======================================================= the shopper's vouchers ========= */

/** AC-SVC-009-01-02: My account shows code, QR, service, validity and status. */
export async function myVouchersAsync({ customer = null, storeId = 1 }) {
  if (!customer?.id) return { ok: false, message: 'sign in to see your vouchers' };
  const rows = await voucherRepo().getAllAsync((v) => Number(v.customerId) === Number(customer.id)
    && Number(v.storeId ?? 1) === Number(storeId));
  const out = [];
  for (const voucher of rows) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(voucher.productId));
    out.push({
      code: voucher.code,
      qr: voucher.qrPayload,
      service: product?.name ?? null,
      validFromUtc: voucher.validFromUtc,
      validToUtc: voucher.validToUtc,
      status: voucher.status,
      usesLeft: Number(voucher.usesLeft),
      usesTotal: Number(voucher.usesTotal),
    });
  }
  return { ok: true, vouchers: out };
}

/* ======================================================= the daily task and refunds ===== */

/** AC-SVC-009-01-04: unredeemed vouchers past their validity become Expired. */
export async function runVoucherExpiryTaskAsync({ storeId = 1, at = null } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-009', storeId)) return featureOff('PRD-SVC-009');
  const when = at ? new Date(at) : new Date();
  const live = await voucherRepo().getAllAsync((v) => v.status === VOUCHER_STATE.Issued
    && v.validToUtc !== null && new Date(v.validToUtc) <= when);
  const expired = [];
  for (const voucher of live) {
    // eslint-disable-next-line no-await-in-loop
    expired.push(await voucherRepo().updateAsync({ ...voucher, status: VOUCHER_STATE.Expired }));
  }
  return {
    ok: true, ran: true, expired: expired.length, vouchers: expired,
  };
}

/** AC-SVC-009-01-03: an unredeemed voucher on a refunded line becomes Cancelled. */
export async function cancelOnRefundAsync({ orderId, orderItemId = null, storeId = 1 }) {
  const rows = await voucherRepo().getAllAsync((v) => (orderItemId === null
    ? Number(v.orderId) === Number(orderId)
    : Number(v.orderItemId) === Number(orderItemId))
    && v.status === VOUCHER_STATE.Issued);
  const cancelled = [];
  for (const voucher of rows) {
    // eslint-disable-next-line no-await-in-loop
    cancelled.push(await voucherRepo().updateAsync({
      ...voucher, status: VOUCHER_STATE.Cancelled, cancelledOnUtc: now(), cancelReason: 'the line was refunded',
    }));
  }
  return {
    ok: true, cancelled: cancelled.length, vouchers: cancelled, stateModel: 'SM-SVC-04',
  };
}

export const vouchersAsync = ({ vendorId = null, status = null } = {}) => voucherRepo()
  .getAllAsync((v) => (vendorId === null || Number(v.vendorId ?? 0) === Number(vendorId))
    && (status === null || v.status === status));
export const redemptionsAsync = ({ voucherId = null } = {}) => redemptionRepo()
  .getAllAsync((r) => (voucherId === null || Number(r.voucherId) === Number(voucherId)));
