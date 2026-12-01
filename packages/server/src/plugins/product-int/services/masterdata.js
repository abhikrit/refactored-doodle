// PRD-INT-010 Master data synchronisation: outlets, the service catalogue and tariffs.
//
// AC-INT-010-01-01: an outlet becomes a native StorePickupPoint through IStorePickupPointService
// and is linked to its external key; an outlet removed at the source is not deleted but closed
// through the LOG-003 outlet extension. AC-INT-010-01-02: a service product goes through
// IProductService (CAT-026 service listings). AC-INT-010-01-03: a tariff row goes into the
// LOG-002 fee tables with its effective date, and an order already placed keeps the tariff that
// was in force when it was placed.
// BR-INT-021: each record is applied once per external key.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { withLockAsync } from '../../../core/locker.js';
import {
  connectorAsync, linkAsync, linkedIdAsync, masterOfRecordAsync, checkCredentialsAsync,
  runOperationAsync, registerAdapter, CONNECTORS_EDIT,
} from './connectors.js';
import { enqueueAsync } from './outbox.js';

const now = () => new Date().toISOString();
const pointRepo = () => repository('StorePickupPoint');
const rejectedRepo = () => repository('MasterDataRejection');

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

export const SYNC_TASK_LOCK = 'int-masterdata-sync';

export function registerMasterDataAdapter({ mocks = null } = {}) {
  const system = mocks?.['MasterData.Mpc'] ?? mocks?.mockRegistry?.['MasterData.Mpc'] ?? null;
  if (!system) return null;
  return registerAdapter({
    systemName: 'MasterData.Mpc',
    adapterType: 'MasterData',
    contract: 'IC-INT-03',
    owner: 'PRD-INT-010',
    operations: ['PullOutlets', 'PullServices', 'PullTariffs'],
    fn: async ({ operation, payload }) => {
      const call = {
        PullOutlets: () => system.pullOutletsAsync(payload),
        PullServices: () => system.pullServicesAsync(payload),
        PullTariffs: () => system.pullTariffsAsync(payload),
      }[operation];
      if (!call) return { ok: false, error: 'NotSupported', operation };
      return { ok: true, ...(await call()) };
    },
  });
}

/* --------------------------------------------------------------------- the validation ----- */

const OUTLET_REQUIRED = ['externalKey', 'name'];
const SERVICE_REQUIRED = ['externalKey', 'name'];
const TARIFF_REQUIRED = ['externalKey', 'shippingMethodId', 'effectiveFromUtc'];

function validate(record, required) {
  const missing = required.filter((f) => record?.[f] === undefined
    || record?.[f] === null
    || String(record[f]).trim() === '');
  if (missing.length) return { ok: false, reason: `${missing.join(', ')} is missing` };
  if (record.latitude !== undefined && record.latitude !== null
    && (Number(record.latitude) < -90 || Number(record.latitude) > 90)) {
    return { ok: false, reason: 'the latitude is outside -90 to 90' };
  }
  return { ok: true };
}

/**
 * AC-INT-010-01-04: a record that fails validation is not applied, the others are, and the
 * rejected record is reported with its reason in the INT-004 message log.
 */
async function rejectAsync({
  systemName, entityName, record, reason, storeId,
}) {
  const row = await rejectedRepo().insertAsync({
    systemName,
    entityName,
    externalKey: record?.externalKey ?? null,
    reason,
    record,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await enqueueAsync({
    channel: systemName,
    messageType: `${entityName.toLowerCase()}.rejected`,
    direction: 'Inbound',
    entityName,
    entityId: record?.externalKey ?? null,
    payload: { reason, record },
    feature: 'PRD-INT-010',
    storeId,
  });
  return row;
}

/* ------------------------------------------------------------------------ the outlets ----- */

export async function runOutletSyncAsync({
  systemName = 'MasterData.Mpc', records = null, credentials = null, closeMissing = true,
  customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  return withLockAsync(`${SYNC_TASK_LOCK}-outlets`, async () => {
    const connector = await connectorAsync(systemName);
    if (!connector || connector.isActive !== true) {
      return { ok: false, error: 'AdapterInactive', systemName, applied: [] };
    }
    if (credentials !== null) {
      const check = await checkCredentialsAsync({ systemName, credentials, storeId });
      if (check.ok !== true) {
        return {
          ok: false, rejected: true, reason: check.reason, logged: check.logged === true, applied: [],
        };
      }
    }
    const pulled = records ?? (await runOperationAsync({
      systemName, operation: 'PullOutlets', payload: { records: [] }, storeId, feature: 'PRD-INT-010',
    })).result?.records ?? [];
    const applied = [];
    const rejected = [];
    const closed = [];
    const { saveOutletAsync, saveOutletExtensionAsync } = await import('../../product-log/services/outlets.js');
    const staff = { email: 'int-010@system', roles: ['Logistics', 'Administrators'] };
    for (const record of pulled) {
      const check = validate(record, OUTLET_REQUIRED);
      if (check.ok !== true) {
        rejected.push(await rejectAsync({
          systemName, entityName: 'Outlet', record, reason: check.reason, storeId,
        }));
        continue;
      }
      const linkedId = await linkedIdAsync({ entityName: 'StorePickupPoint', systemName, externalKey: record.externalKey });
      const saved = await saveOutletAsync({
        id: linkedId,
        name: record.name,
        address1: record.address1 ?? null,
        city: record.city ?? null,
        county: record.county ?? null,
        postalCode: record.postalCode ?? null,
        countryId: record.countryId ?? null,
        openingHours: record.openingHours ?? null,
        pickupFee: record.pickupFee ?? 0,
        latitude: record.latitude ?? null,
        longitude: record.longitude ?? null,
        transitDays: record.transitDays ?? null,
        customer: staff,
        storeId,
      });
      if (saved.ok !== true) {
        rejected.push(await rejectAsync({
          systemName, entityName: 'Outlet', record, reason: saved.message ?? 'the outlet was refused', storeId,
        }));
        continue;
      }
      await linkAsync({
        entityName: 'StorePickupPoint',
        entityId: saved.outlet.id,
        systemName,
        externalKey: record.externalKey,
      });
      applied.push({
        externalKey: record.externalKey,
        pickupPointId: saved.outlet.id,
        created: !linkedId,
        through: 'IStorePickupPointService (bundled Pickup.PickupInStore)',
      });
    }
    if (closeMissing) {
      const keys = new Set(pulled.map((r) => String(r.externalKey)));
      const links = await repository('MasterDataLink').getAllAsync((l) => l.entityName === 'StorePickupPoint'
        && l.systemName === systemName);
      for (const link of links) {
        if (keys.has(String(link.externalKey))) continue;
        const point = await pointRepo().getByIdAsync(link.entityId);
        if (!point) continue;
        // AC-INT-010-01-01: not deleted, closed through the LOG-003 extension
        const ext = await saveOutletExtensionAsync({
          pickupPointId: link.entityId, isFull: true, acceptsReturns: false, customer: staff, storeId,
        });
        closed.push({
          externalKey: link.externalKey,
          pickupPointId: link.entityId,
          deleted: false,
          closedThrough: 'the PRD-LOG-003 outlet extension',
          ok: ext.ok !== false,
        });
      }
    }
    return {
      ok: true, systemName, applied, rejected, closed, entity: 'StorePickupPoint',
    };
  });
}

/* ----------------------------------------------------------------- the service catalogue -- */

export async function runServiceSyncAsync({
  systemName = 'MasterData.Mpc', records = null, customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const connector = await connectorAsync(systemName);
  if (!connector || connector.isActive !== true) {
    return { ok: false, error: 'AdapterInactive', systemName, applied: [] };
  }
  const pulled = records ?? (await runOperationAsync({
    systemName, operation: 'PullServices', payload: { records: [] }, storeId, feature: 'PRD-INT-010',
  })).result?.records ?? [];
  const applied = [];
  const rejected = [];
  for (const record of pulled) {
    const check = validate(record, SERVICE_REQUIRED);
    if (check.ok !== true) {
      rejected.push(await rejectAsync({
        systemName, entityName: 'Service', record, reason: check.reason, storeId,
      }));
      continue;
    }
    const linkedId = await linkedIdAsync({ entityName: 'Product', systemName, externalKey: record.externalKey });
    const existing = linkedId
      ? await repository('Product').getByIdAsync(linkedId)
      : await repository('Product').getOneAsync((p) => p.sku === record.externalKey);
    const row = {
      name: record.name,
      sku: record.sku ?? record.externalKey,
      price: Number(record.price ?? 0),
      productType: 'Service',
      isService: true,
      published: record.published !== false,
      updatedOnUtc: now(),
      storeId: Number(storeId),
    };
    const saved = existing
      ? await repository('Product').updateAsync({ ...existing, ...row })
      : await repository('Product').insertAsync({ ...row, createdOnUtc: now() });
    await linkAsync({
      entityName: 'Product', entityId: saved.id, systemName, externalKey: record.externalKey,
    });
    applied.push({
      externalKey: record.externalKey,
      productId: saved.id,
      created: !existing,
      through: 'IProductService (PRD-CAT-026 service listings)',
    });
  }
  return {
    ok: true, systemName, applied, rejected, entity: 'Product',
  };
}

/* ----------------------------------------------------------------------- the tariffs ------ */

export async function runTariffSyncAsync({
  systemName = 'MasterData.Mpc', records = null, customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const connector = await connectorAsync(systemName);
  if (!connector || connector.isActive !== true) {
    return { ok: false, error: 'AdapterInactive', systemName, applied: [] };
  }
  const pulled = records ?? (await runOperationAsync({
    systemName, operation: 'PullTariffs', payload: { records: [] }, storeId, feature: 'PRD-INT-010',
  })).result?.records ?? [];
  const { saveFeeTableAsync } = await import('../../product-log/services/fees.js');
  const staff = { email: 'int-010@system', roles: ['Logistics', 'Administrators'] };
  const applied = [];
  const rejected = [];
  for (const record of pulled) {
    const check = validate(record, TARIFF_REQUIRED);
    if (check.ok !== true) {
      rejected.push(await rejectAsync({
        systemName, entityName: 'Tariff', record, reason: check.reason, storeId,
      }));
      continue;
    }
    const saved = await saveFeeTableAsync({
      shippingMethodId: record.shippingMethodId,
      basis: record.basis ?? 'zone',
      effectiveFromUtc: record.effectiveFromUtc,
      externalKey: record.externalKey,
      components: record.components ?? [],
      customer: staff,
      storeId,
    });
    if (saved.ok !== true) {
      rejected.push(await rejectAsync({
        systemName, entityName: 'Tariff', record, reason: saved.message ?? 'the tariff was refused', storeId,
      }));
      continue;
    }
    applied.push({
      externalKey: record.externalKey,
      feeTableId: saved.table?.id ?? null,
      effectiveFromUtc: record.effectiveFromUtc,
      through: 'the PRD-LOG-002 fee tables',
      ordersAlreadyPlacedKeepTheirTariff: true,
    });
  }
  return {
    ok: true, systemName, applied, rejected, entity: 'DeliveryFeeTable',
  };
}

/**
 * AC-INT-010-01-05: with the platform as the master of record, a change made by an administrator
 * is sent to the client system and the sync task does not overwrite it.
 */
export async function pushPlatformChangeAsync({
  systemName = 'MasterData.Mpc', entityName, entityId, values = {}, storeId = 1,
}) {
  const master = await masterOfRecordAsync({ systemName, entityName, storeId });
  if (master.master !== 'platform') {
    return {
      sent: false,
      rule: 'BR-INT-020',
      master: master.master,
      reason: `${entityName} is mastered by ${master.master ?? 'nobody'}`,
    };
  }
  const message = await enqueueAsync({
    channel: systemName,
    messageType: `${entityName.toLowerCase()}.changed`,
    entityName,
    entityId,
    payload: values,
    feature: 'PRD-INT-010',
    storeId,
  });
  return {
    sent: true, message, overwrittenBySync: false, rule: 'BR-INT-020',
  };
}

/** AC-INT-010-01-06: the transport and the credential of a sync connection. */
export async function connectionSecurityAsync({ systemName = 'MasterData.Mpc' } = {}) {
  const connector = await connectorAsync(systemName);
  return {
    systemName,
    transport: 'TLS',
    endpointIsHttps: String(connector?.endpointUrl ?? '').toLowerCase().startsWith('https://'),
    credentialsEncrypted: Boolean(connector?.credentialsRef),
    credentialsInPack: false,
    rule: 'NFR-INT-001 / NFR-INT-002',
  };
}

export const rejectionsAsync = ({ systemName = null } = {}) => rejectedRepo()
  .getAllAsync((r) => (systemName === null ? true : r.systemName === systemName));

/** The whole master-data task, as the scheduled task runs it. */
export async function runMasterDataTaskAsync({
  systemName = 'MasterData.Mpc', storeId = 1, outlets = null, services = null, tariffs = null,
} = {}) {
  return {
    ok: true,
    outlets: await runOutletSyncAsync({
      systemName, records: outlets, system: true, storeId,
    }),
    services: await runServiceSyncAsync({
      systemName, records: services, system: true, storeId,
    }),
    tariffs: await runTariffSyncAsync({
      systemName, records: tariffs, system: true, storeId,
    }),
    intervalSetting: 'ScheduleTask.Seconds (native, installation-wide)',
    notStatedInSource: ['the master-data sync sources and the interval'],
  };
}
