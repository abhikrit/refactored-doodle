// PRD-ORD-001 the order console and PRD-ORD-007 order numbering.
//
// The stage model itself is PRD-ORD-002 (services/stages.js): it is a plugin entity loaded from the
// configuration pack, so no stage name is written here. This file keeps the console's reads, the
// order number and the one entry other modules use to move a stage, which runs the IC-CHK-07
// order-action guards first.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { runProviders } from '../../../core/providers.js';
import { publishAsync } from '../../../core/events.js';
import {
  stageModelAsync, initialStageAsync as modelInitialStageAsync, setStageAsync, autoAdvanceAsync,
  stageSequenceAsync, operationalStageForOrderAsync,
} from './stages.js';

const orderRepo = () => repository('Order');

export {
  stageModelAsync, autoAdvanceAsync, stageSequenceAsync, operationalStageForOrderAsync,
};

export async function initialStageAsync(args = {}) {
  return modelInitialStageAsync(args);
}

/**
 * PRD-ORD-007: the next order number. The mask, its tokens and the padding are the numbering
 * service's (BR-ORD-040), so this is one call rather than a second copy of the rules.
 */
export async function nextOrderNumberAsync(storeId = 1, orderType = null) {
  const { orderNumberForAsync } = await import('./cancellation.js');
  const sequence = (await orderRepo().getAllAsync()).length + 1;
  const answer = await orderNumberForAsync({ sequence, orderType, storeId });
  return answer.number;
}

/**
 * The entry other modules use to move a stage. The IC-CHK-07 order-action guards run first (an
 * active hold refuses the move), then PRD-ORD-002 applies the stage: the transition must be
 * declared and the native status must be compatible.
 */
export async function advanceStageAsync({
  orderNumber, to = null, event = null, actor = 'admin', actorRole = 'Administrators', reason = '',
  storeId = 1,
}) {
  const order = await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) throw new Error('order not found');
  const guards = await runProviders('IC-CHK-07', 'firstFail', { order, to, event });
  const refused = guards.find((g) => g.result && g.result.ok === false);
  if (refused) return { ok: false, message: refused.result.message, messageKey: refused.result.messageKey ?? null };

  const moved = event !== null
    ? await autoAdvanceAsync({
      orderId: order.id, event, actor, storeId,
    })
    : await setStageAsync({
      orderId: order.id,
      to,
      actor,
      how: reason || `a stage change by ${actorRole}`,
      storeId,
    });
  if (moved.ok !== true) {
    return {
      ok: false,
      message: moved.message ?? moved.reason,
      messageKey: moved.messageKey ?? null,
      allowed: (await stageModelAsync({ storeId })).transitions
        .filter((t) => t.from === order.stage)
        .map((t) => t.to),
      exception: moved.exception ?? null,
    };
  }
  await publishAsync('OrderStageChangedEvent', {
    order: moved.order, from: moved.from, to: moved.stage,
  });
  return { ok: true, order: moved.order, stage: moved.stage, stageName: moved.stageName };
}

export async function ordersAsync(filter = {}) {
  const rows = await orderRepo().getAllAsync((o) => (
    (!filter.customerId || o.customerId === Number(filter.customerId))
    && (!filter.vendorId || o.vendorId === Number(filter.vendorId))
    && (!filter.checkoutReference || o.checkoutReference === filter.checkoutReference)
    && (!filter.stage || o.stage === filter.stage)
  ));
  return rows.slice().sort((a, b) => b.id - a.id);
}

export async function orderAsync(orderNumber) {
  const order = await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return null;
  const [items, shipments, pickupCode, point, siblings] = await Promise.all([
    repository('OrderItem').getAllAsync((i) => i.orderId === order.id),
    repository('Shipment').getAllAsync((s) => s.orderId === order.id),
    repository('PickupCode').getOneAsync((p) => p.orderId === order.id),
    order.pickupPointId ? repository('StorePickupPoint').getByIdAsync(order.pickupPointId) : null,
    orderRepo().getAllAsync((o) => o.checkoutReference === order.checkoutReference),
  ]);
  return {
    ...order,
    items,
    shipments,
    pickupPoint: point,
    hasPickupCode: Boolean(pickupCode),
    pickupCodeUsed: pickupCode?.used ?? null,
    siblings: siblings.filter((s) => s.id !== order.id).map((s) => ({
      orderNumber: s.orderNumber, vendorName: s.vendorName, total: s.total, stage: s.stage,
    })),
    allowedTransitions: (await stageModelAsync()).transitions
      .filter((t) => t.from === order.stage)
      .map((t) => t.to),
  };
}
