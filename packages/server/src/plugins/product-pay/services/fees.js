// PAY-015 payment fees: a fee for a method, kept in versioned schedules with effective dates, so
// an order keeps the fee that applied when it was placed (BR-PAY-070).
//
// A schedule row is scoped (method, provider, platform or COD) and may narrow by location type -
// read from the LOG-004 coverage area, never stored here - and by service level. The fee charged
// on an order is stored per line with the version that produced it, so the PAY-016 refund
// calculation can reduce it in proportion (AC-PAY-015-04-01, BR-PAY-051).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';

const scheduleRepo = () => repository('PaymentFeeSchedule');
const feeLineRepo = () => repository('PaymentFeeLine');

export const FEE_SCOPE = {
  method: 'method', provider: 'provider', platform: 'platform', cod: 'cod',
};
export const FEE_BASIS = { fixed: 'fixed', percent: '%' };

const money = (value) => Number(Number(value).toFixed(2));

/**
 * Saves a schedule version. A row with a future effective date does not apply until that date,
 * and the previous version keeps applying until then (AC-PAY-015-02-01).
 */
export async function saveScheduleAsync({
  id = null, scope = FEE_SCOPE.method, methodSystemName = null, basis = FEE_BASIS.fixed, value,
  locationType = null, serviceLevel = null, effectiveFromUtc = null, currency = null,
  actor = 'finance', storeId = 1,
}) {
  if (!Object.values(FEE_SCOPE).includes(scope)) {
    return { ok: false, message: `${scope} is not a fee scope` };
  }
  if (!Object.values(FEE_BASIS).includes(basis)) {
    return { ok: false, message: `${basis} is not a fee basis (fixed or %)` };
  }
  const existing = id ? await scheduleRepo().getByIdAsync(Number(id)) : null;
  const siblings = await scheduleRepo().getAllAsync((r) => r.scope === scope
    && (r.methodSystemName ?? null) === (methodSystemName ?? null)
    && (r.locationType ?? null) === (locationType ?? null)
    && (r.serviceLevel ?? null) === (serviceLevel ?? null)
    && Number(r.storeId ?? 1) === Number(storeId));
  const version = existing
    ? existing.version
    : siblings.reduce((max, r) => Math.max(max, Number(r.version ?? 0)), 0) + 1;

  const row = {
    scope,
    methodSystemName,
    basis,
    value: Number(value),
    locationType,
    serviceLevel,
    currency,
    effectiveFromUtc: effectiveFromUtc ?? new Date().toISOString(),
    version,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await scheduleRepo().updateAsync({ ...existing, ...row })
    : await scheduleRepo().insertAsync({ ...row, createdOnUtc: new Date().toISOString() });

  // AC-PAY-015-02-02: who, when, old and new values, and the effective date
  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-015',
    entity: 'PaymentFeeSchedule',
    entityId: saved.id,
    actor,
    storeId,
    before: existing
      ? {
        basis: existing.basis, value: existing.value, effectiveFromUtc: existing.effectiveFromUtc, version: existing.version,
      }
      : null,
    after: {
      basis: saved.basis, value: saved.value, effectiveFromUtc: saved.effectiveFromUtc, version: saved.version,
    },
    note: existing ? 'a fee schedule was changed' : 'a fee schedule version was added',
  });
  return { ok: true, schedule: saved, version };
}

export async function schedulesAsync({ storeId = null, methodSystemName = null } = {}) {
  const rows = await scheduleRepo().getAllAsync();
  return rows
    .filter((r) => (storeId === null ? true : Number(r.storeId ?? 1) === Number(storeId)))
    .filter((r) => (methodSystemName === null ? true : r.methodSystemName === methodSystemName))
    .sort((a, b) => String(b.effectiveFromUtc).localeCompare(String(a.effectiveFromUtc)));
}

/**
 * The version in force at a moment (BR-PAY-070): the newest row whose effective date has passed,
 * narrowed as far as the context allows - a row for this location type and service level beats a
 * general one.
 */
export async function scheduleInForceAsync({
  scope = FEE_SCOPE.method, methodSystemName = null, locationType = null, serviceLevel = null,
  at = null, storeId = 1,
}) {
  const when = at ? Date.parse(at) : Date.now();
  const rows = (await scheduleRepo().getAllAsync((r) => r.scope === scope
    && Number(r.storeId ?? 1) === Number(storeId)
    && (r.methodSystemName ?? null) === (methodSystemName ?? null)))
    .filter((r) => Date.parse(r.effectiveFromUtc ?? 0) <= when);
  if (!rows.length) return null;

  const score = (r) => (r.locationType ? (r.locationType === locationType ? 2 : -1) : 0)
    + (r.serviceLevel ? (r.serviceLevel === serviceLevel ? 2 : -1) : 0);
  const eligible = rows.filter((r) => score(r) >= 0);
  if (!eligible.length) return null;
  return eligible.sort((a, b) => (score(b) - score(a))
    || String(b.effectiveFromUtc).localeCompare(String(a.effectiveFromUtc))
    || Number(b.version) - Number(a.version))[0];
}

/**
 * The fee a method carries for this order. The native per-method additional fee remains for the
 * simple case (section 9), so a store with no schedule keeps whatever the pack states.
 */
export async function feeForAsync({
  methodSystemName, amount = 0, locationType = null, serviceLevel = null, at = null, storeId = 1,
  isCod = false,
}) {
  const scope = isCod ? FEE_SCOPE.cod : FEE_SCOPE.method;
  const schedule = await scheduleInForceAsync({
    scope, methodSystemName, locationType, serviceLevel, at, storeId,
  })
    // a COD table may be written against the method scope as well
    ?? (isCod
      ? await scheduleInForceAsync({
        scope: FEE_SCOPE.method, methodSystemName, locationType, serviceLevel, at, storeId,
      })
      : null);

  if (!schedule) {
    const simple = await getSettingAsync(`pay.additionalfee.${String(methodSystemName).toLowerCase()}`, storeId, 0);
    return {
      fee: money(simple ?? 0),
      source: 'the native per-method additional fee',
      key: `pay.additionalfee.${String(methodSystemName).toLowerCase()}`,
      scheduleId: null,
      version: null,
      taxable: await feeTaxableAsync(storeId),
    };
  }
  const fee = schedule.basis === FEE_BASIS.percent
    ? money((Number(amount) * Number(schedule.value)) / 100)
    : money(schedule.value);
  return {
    fee,
    source: `fee schedule version ${schedule.version}`,
    scheduleId: schedule.id,
    version: schedule.version,
    basis: schedule.basis,
    locationType: schedule.locationType ?? null,
    serviceLevel: schedule.serviceLevel ?? null,
    effectiveFromUtc: schedule.effectiveFromUtc,
    taxable: await feeTaxableAsync(storeId),
    rule: 'BR-PAY-070',
  };
}

/** AC-PAY-015-01-01: the fee's taxability is the native setting, not a PAY decision. */
export async function feeTaxableAsync(storeId = 1) {
  return getSettingAsync('taxsettings.paymentmethodadditionalfeeistaxable', storeId, false);
}

/* ================================= AC-PAY-015-04-01 the fee per line and its version == */

/**
 * Stores the fee charged on an order per line, with the schedule version that produced it. The
 * PAY-016 refund calculation is the one owner of the proportional adjustment (BR-PAY-051).
 */
export async function recordOrderFeeAsync({
  order, fee = null, version = null, scheduleId = null, storeId = 1,
}) {
  const amount = Number(fee ?? order.paymentFee ?? 0);
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  if (!items.length || amount === 0) {
    if (amount === 0) return { ok: true, lines: [], fee: 0 };
  }
  const subtotal = items.reduce((sum, i) => sum + Number(i.subtotal ?? 0), 0);
  const rows = [];
  let allocated = 0;
  for (const [index, item] of items.entries()) {
    const share = subtotal > 0
      ? money((amount * Number(item.subtotal ?? 0)) / subtotal)
      : money(amount / items.length);
    // BR-PAY-052: the rounding remainder goes on the last line, so the parts sum to the fee
    const value = index === items.length - 1 ? money(amount - allocated) : share;
    allocated = money(allocated + value);
    rows.push(await feeLineRepo().insertAsync({
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderItemId: item.id,
      amount: value,
      feeScheduleId: scheduleId,
      feeScheduleVersion: version,
      methodSystemName: order.paymentMethodSystemName,
      refundedAmount: 0,
      storeId,
      createdOnUtc: new Date().toISOString(),
    }));
  }
  return {
    ok: true, lines: rows, fee: amount, version, scheduleId, rule: 'AC-PAY-015-04-01',
  };
}

export async function orderFeeLinesAsync(orderId) {
  return feeLineRepo().getAllAsync((l) => Number(l.orderId) === Number(orderId));
}

/**
 * The proportional reduction of the stored fee for a refunded share of a line (BR-PAY-051). The
 * adjustment itself is applied by PAY-016, which is its one owner; this returns the amounts.
 */
export async function feeAdjustmentForAsync({ orderId, lines = [] }) {
  const feeLines = await orderFeeLinesAsync(orderId);
  const out = [];
  for (const line of lines) {
    const feeLine = feeLines.find((f) => Number(f.orderItemId) === Number(line.orderItemId));
    if (!feeLine) continue;
    const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
    const paid = Number(item?.subtotal ?? 0);
    const share = paid > 0 ? Number(line.amount) / paid : 0;
    const adjustment = money(Number(feeLine.amount) * share);
    out.push({
      orderItemId: line.orderItemId,
      feeLineId: feeLine.id,
      feeCharged: Number(feeLine.amount),
      refundedShareOfLine: Number(share.toFixed(4)),
      feeAdjustment: adjustment,
      feeScheduleVersion: feeLine.feeScheduleVersion,
    });
  }
  return {
    adjustments: out,
    total: money(out.reduce((sum, a) => sum + a.feeAdjustment, 0)),
    rule: 'BR-PAY-051 / BR-PAY-052',
    owner: 'PRD-PAY-016',
  };
}

export async function applyFeeAdjustmentAsync({ orderId, adjustments = [] }) {
  const applied = [];
  for (const adjustment of adjustments) {
    const feeLine = await feeLineRepo().getByIdAsync(Number(adjustment.feeLineId));
    if (!feeLine) continue;
    const saved = await feeLineRepo().updateAsync({
      ...feeLine,
      refundedAmount: money(Number(feeLine.refundedAmount ?? 0) + Number(adjustment.feeAdjustment)),
    });
    applied.push(saved);
  }
  return { ok: true, feeLines: applied };
}
