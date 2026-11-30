// BR-ORD-055: the shipment-guard host.
//
// ORD-010 owns the only IShipmentService.InsertShipmentAsync override. It calls every registered
// guard provider (IC-ORD-11) in registration order and refuses the insert on the first refusal;
// a provider that throws refuses the insert too (fail closed). The same providers are called by
// the ORD action filter on the admin AddShipment action, so the page shows the first refusal's
// message key before the native action runs.
//
// Only the host seam is built here. ORD-010's own features - the hold entity, its release and the
// shipment status guards (IC-CHK-07) - are not built in this wave, so PRD-ORD-010 stays unbuilt
// in the trace; AC-ORD-010-04-01 is the one criterion this file answers.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { recordExtension } from '../../../core/providers.js';

const guards = []; // { area, feature, name, fn, order }

/** IC-ORD-11: a module whose pack is installed registers its guard here. */
export function registerShipmentGuard({
  area, feature, name, fn, order = 100,
}) {
  const existing = guards.find((g) => g.feature === feature && g.name === name);
  if (existing) return existing;
  const guard = {
    area, feature, name, fn, order,
  };
  guards.push(guard);
  guards.sort((a, b) => a.order - b.order);
  recordExtension({
    mechanism: 'DI override',
    target: 'IShipmentService.InsertShipmentAsync',
    owner: 'Product.ORD',
    feature: 'PRD-ORD-010',
    order: 3000,
    rule: 'BR-ORD-055',
    note: `guard provider ${feature} ${name} (IC-ORD-11)`,
  });
  return guard;
}

export const shipmentGuardsRegistered = () => guards.map(({ fn, ...rest }) => rest);

/**
 * AC-ORD-010-04-01: every provider is called in registration order, the first refusal stops the
 * insert, nothing is saved and the refusal is audited (AUD-ORD-008) with the message key the
 * provider returned.
 */
export async function checkShipmentAllowedAsync({ order, actor = 'logistics', source = 'code' }) {
  const checked = [];
  for (const guard of guards) {
    let answer;
    try {
      answer = await guard.fn({ order, actor, source });
    } catch (err) {
      // fail closed: a guard that cannot answer does not let the shipment through
      answer = {
        ok: false,
        messageKey: 'Ord.ShipmentGuardFailed',
        message: `${guard.feature} could not be asked: ${err.message}`,
      };
    }
    checked.push({
      feature: guard.feature, name: guard.name, allowed: answer?.ok !== false,
    });
    if (answer?.ok === false) {
      await auditAsync({
        event: 'AUD-ORD-008',
        area: 'ORD',
        feature: 'PRD-ORD-010',
        entity: 'Order',
        entityId: order?.id ?? null,
        actor,
        actorRole: 'Logistics',
        reason: answer.message ?? answer.messageKey,
        after: {
          refusedBy: guard.feature,
          messageKey: answer.messageKey ?? null,
          source,
        },
      });
      await repository('Log').insertAsync({
        level: 'Warning',
        shortMessage: `shipment refused by ${guard.feature}`,
        fullMessage: `${answer.messageKey ?? ''} ${answer.message ?? ''}`.trim(),
        feature: 'PRD-ORD-010',
        createdOnUtc: new Date().toISOString(),
      });
      return {
        ok: false,
        refusedBy: guard.feature,
        guard: guard.name,
        messageKey: answer.messageKey ?? null,
        message: answer.message ?? null,
        checked,
        rule: 'BR-ORD-055',
      };
    }
  }
  return {
    ok: true, checked, rule: 'BR-ORD-055', host: 'PRD-ORD-010',
  };
}
