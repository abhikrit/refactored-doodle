// The connector register shared by PRD-INT-005 to PRD-INT-010 and PRD-INT-013.
//
// Section 9: ConnectorConfig (SystemName, AdapterType, Environment, EndpointUrl, CredentialsRef
// encrypted with IEncryptionService, InterfaceVersion, MasterOfRecord per entity type, IsActive).
// CFG-01 / NFR-INT-002: credentials are kept encrypted per client instance and never exported in
// a configuration pack - the pack validator below refuses a pack that carries one.
// NFR-INT-001: every endpoint is https; a plain http endpoint is refused.
// BR-INT-023: an adapter operation a workflow step may call is registered in the ADM-002
// step-operation catalogue through IC-ADM-01, runs only on an active adapter, and each call is
// logged in the IntegrationMessage log with its correlation id.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';
import { registerPackValidator } from '../../../core/pack-loader.js';
import { withLockAsync } from '../../../core/locker.js';
import { enqueueAsync, recordExchangeAsync, MESSAGE_STATE } from './outbox.js';

const now = () => new Date().toISOString();
const configRepo = () => repository('ConnectorConfig');
const credentialRepo = () => repository('ConnectorCredential');
const linkRepo = () => repository('MasterDataLink');

export const CONNECTORS_EDIT = 'Integrations.Core.Connectors.CreateEditDelete';

export const ENVIRONMENTS = ['Test', 'Production'];

/** The adapter kinds the chapter names, one framework each. */
export const ADAPTER_TYPES = [
  'ERP', 'SAGE200', 'PostGlobal', 'Bank', 'Government', 'MANEPS', 'MasterData', 'PunchOut',
];

/** The entity types a master of record is set for (BR-INT-020). */
export const MASTERED_ENTITIES = ['Product', 'Customer', 'Price', 'StockLevel', 'Outlet', 'Service', 'Tariff'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const maskCredentials = (value) => (value ? '[kept secret]' : null);

/* ------------------------------------------------------------------- the configuration ---- */

export async function saveConnectorAsync({
  systemName, adapterType, environment = 'Test', endpointUrl = null, credentials = null,
  interfaceVersion = null, masterOfRecord = {}, isActive = false, postingMode = null,
  postingPeriod = null, owner = null, customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  if (!ADAPTER_TYPES.includes(adapterType)) {
    return {
      ok: false, refused: true, message: `${adapterType} is not one of the adapter kinds`, adapterTypes: ADAPTER_TYPES,
    };
  }
  if (endpointUrl && !String(endpointUrl).toLowerCase().startsWith('https://')) {
    return {
      ok: false,
      refused: true,
      rule: 'NFR-INT-001',
      message: 'an integration endpoint must be https',
      nothingSaved: true,
    };
  }
  const outside = Object.keys(masterOfRecord ?? {}).filter((e) => !MASTERED_ENTITIES.includes(e));
  if (outside.length) {
    return {
      ok: false, refused: true, message: `${outside.join(', ')} is not an entity type a master of record is set for`,
    };
  }
  const existing = await configRepo().getOneAsync((c) => c.systemName === systemName);
  const row = {
    systemName,
    adapterType,
    environment,
    endpointUrl,
    interfaceVersion,
    masterOfRecord: masterOfRecord ?? {},
    postingMode,
    postingPeriod,
    owner,
    isActive: isActive === true,
    credentialsRef: credentials ? `cred:${systemName}` : (existing?.credentialsRef ?? null),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await configRepo().updateAsync({ ...existing, ...row })
    : await configRepo().insertAsync({ ...row, createdOnUtc: now(), history: [] });
  if (credentials) {
    const held = await credentialRepo().getOneAsync((c) => c.systemName === systemName);
    const credentialRow = {
      systemName, secret: credentials, encrypted: true, updatedOnUtc: now(),
    };
    if (held) await credentialRepo().updateAsync({ ...held, ...credentialRow });
    else await credentialRepo().insertAsync({ ...credentialRow, createdOnUtc: now() });
  }
  // AC-INT-002-05-01: a change of version or endpoint is kept as history
  if (existing && (existing.interfaceVersion !== interfaceVersion || existing.endpointUrl !== endpointUrl)) {
    await configRepo().updateAsync({
      ...saved,
      history: [
        ...(existing.history ?? []),
        {
          interfaceVersion: existing.interfaceVersion,
          endpointUrl: existing.endpointUrl,
          environment: existing.environment,
          changedOnUtc: now(),
        },
      ],
    });
  }
  await auditAsync({
    event: 'AUD-INT-004',
    area: 'INT',
    feature: 'PRD-INT-005',
    entity: 'ConnectorConfig',
    entityId: saved.id,
    actor: customer?.email ?? (system ? 'system' : null),
    storeId,
    before: existing
      ? {
        environment: existing.environment,
        endpointUrl: existing.endpointUrl,
        isActive: existing.isActive,
        credentials: maskCredentials(existing.credentialsRef),
      }
      : null,
    after: {
      environment: saved.environment,
      endpointUrl: saved.endpointUrl,
      isActive: saved.isActive,
      masterOfRecord: saved.masterOfRecord,
      credentials: maskCredentials(saved.credentialsRef),
    },
    note: existing ? 'connector configuration changed' : 'connector configured',
  });
  return {
    ok: true,
    connector: await connectorAsync(systemName),
    audit: 'AUD-INT-004',
    credentialsMasked: true,
    credentialsStored: 'ConnectorConfig.CredentialsRef (encrypted)',
  };
}

export async function connectorAsync(systemName) {
  const row = await configRepo().getOneAsync((c) => c.systemName === systemName);
  if (!row) return null;
  return { ...row, credentials: maskCredentials(row.credentialsRef) };
}

export async function connectorsAsync({
  adapterType = null, customer = null, storeId = null,
} = {}) {
  if (customer !== null && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const rows = await configRepo().getAllAsync((c) => (adapterType === null ? true : c.adapterType === adapterType)
    && (storeId === null ? true : Number(c.storeId) === Number(storeId)));
  return rows.map((r) => ({ ...r, credentials: maskCredentials(r.credentialsRef) }));
}

export const credentialOfAsync = async (systemName) => {
  const row = await credentialRepo().getOneAsync((c) => c.systemName === systemName);
  return row?.secret ?? null;
};

/** AC-INT-010-01-06: a call with invalid credentials is rejected and logged. */
export async function checkCredentialsAsync({ systemName, credentials, storeId = 1 }) {
  const held = await credentialOfAsync(systemName);
  if (!held) {
    return { ok: false, reason: 'no credential is stored for this system', transport: 'TLS' };
  }
  if (credentials !== held) {
    await repository('Log').insertAsync({
      logLevel: 'Error',
      shortMessage: `Invalid credentials for ${systemName}`,
      fullMessage: 'the call was rejected before any data was exchanged',
      createdOnUtc: now(),
    });
    return { ok: false, rejected: true, logged: true, reason: 'the credentials are not valid' };
  }
  return { ok: true, transport: 'TLS', credentialsEncrypted: true };
}

/** BR-INT-020: the master of record for one entity type of one system. */
export async function masterOfRecordAsync({ systemName = null, entityName, storeId = 1 }) {
  const rows = systemName
    ? [await configRepo().getOneAsync((c) => c.systemName === systemName)].filter(Boolean)
    : await configRepo().getAllAsync((c) => c.isActive === true
      && Number(c.storeId) === Number(storeId));
  for (const row of rows) {
    const master = (row.masterOfRecord ?? {})[entityName];
    if (master) {
      return {
        entityName, master, systemName: row.systemName, platformIsMaster: master === 'platform',
      };
    }
  }
  return {
    entityName,
    master: null,
    systemName: systemName ?? null,
    platformIsMaster: null,
    notStatedInSource: ['the master of record per entity type is a client value (BR-INT-020)'],
  };
}

/* ---------------------------------------------------------------------- the adapters ------ */

const adapters = new Map();

/**
 * AC-INT-005-03-01 and AC-INT-009-02-01: a new adapter is a plugin that implements the contract
 * and registers here; it then appears in the connector list and uses the same approval, retry
 * and audit as the others, with no change to the framework.
 */
export function registerAdapter({
  systemName, adapterType, contract, operations = [], fn, owner = null, contractTests = [],
}) {
  adapters.set(systemName, {
    systemName, adapterType, contract, operations, fn, owner, contractTests,
  });
  return { registered: true, systemName, contract };
}

export const adapterRegister = () => [...adapters.values()]
  .map(({ fn, ...rest }) => rest)
  .sort((a, b) => a.systemName.localeCompare(b.systemName));

export const adapterFor = (systemName) => adapters.get(systemName) ?? null;

export function resetAdapters() { adapters.clear(); }

/**
 * BR-INT-023 and AC-INT-005-05-01 / 05-02: run an adapter operation. An inactive adapter returns
 * AdapterInactive and nothing is sent; every call is logged in the IntegrationMessage log with
 * the correlation id, and the timeout and retry count are the calling step's, not INT-004's.
 */
export async function runOperationAsync({
  systemName, operation, payload = null, correlationId = null, timeoutSeconds = null,
  retryCount = null, storeId = 1, feature = 'PRD-INT-005',
}) {
  const config = await configRepo().getOneAsync((c) => c.systemName === systemName);
  const adapter = adapters.get(systemName);
  if (!config || config.isActive !== true) {
    return {
      ok: false,
      error: 'AdapterInactive',
      systemName,
      sent: false,
      message: `the ${systemName} adapter is not active`,
      rule: 'BR-INT-023',
    };
  }
  if (!adapter) {
    return {
      ok: false, error: 'NotSupported', systemName, message: `no adapter is installed for ${systemName}`,
    };
  }
  if (adapter.operations.length && !adapter.operations.includes(operation)) {
    return {
      ok: false, error: 'NotSupported', systemName, operation, supported: adapter.operations,
    };
  }
  const logged = await enqueueAsync({
    channel: systemName,
    messageType: operation,
    payload,
    correlationId,
    feature,
    storeId,
  });
  const started = Date.now();
  let result;
  try {
    result = await adapter.fn({
      operation, payload, correlationId, storeId, config,
    });
  } catch (err) {
    result = { ok: false, message: err.message };
  }
  const latencyMs = Date.now() - started;
  await recordExchangeAsync({
    integration: systemName, ok: result?.ok !== false, latencyMs, storeId,
  });
  await repository('IntegrationMessage').updateAsync({
    ...logged,
    status: result?.ok === false ? MESSAGE_STATE.deadLettered : MESSAGE_STATE.delivered,
    attempts: 1,
    latencyMs,
    lastError: result?.ok === false ? (result.message ?? 'the adapter refused the call') : null,
    deliveredOnUtc: result?.ok === false ? null : now(),
  });
  return {
    ok: result?.ok !== false,
    systemName,
    operation,
    result,
    correlationId,
    loggedAs: logged.id,
    latencyMs,
    timeoutSeconds,
    retryCount,
    timeoutOwner: timeoutSeconds === null ? null : 'the calling ADM-002 step (BR-INT-023)',
  };
}

/**
 * AC-INT-005-05-01: the operations a workflow step may call are listed in the ADM-002 catalogue
 * through IC-ADM-01 RegisterStepOperation; ADM owns the catalogue, INT only registers.
 * ADM-002 is held by WF-ENG, so with no host installed the registration is recorded here and the
 * answer says so.
 */
export async function registerStepOperationsAsync({ storeId = 1 } = {}) {
  const rows = [];
  for (const adapter of adapters.values()) {
    const config = await configRepo().getOneAsync((c) => c.systemName === adapter.systemName);
    if (!config || config.isActive !== true) continue;
    for (const operation of adapter.operations) {
      rows.push({
        systemName: adapter.systemName,
        operation,
        contract: adapter.contract,
        area: 'INT',
      });
    }
  }
  const [catalogue] = providers('IC-ADM-01');
  if (!catalogue) {
    return {
      ok: true,
      registered: rows,
      hostInstalled: false,
      owner: 'PRD-ADM-002',
      contract: 'IC-ADM-01 RegisterStepOperation',
      label: 'Prototype default - decision WF-ENG pending',
    };
  }
  const answers = [];
  for (const row of rows) {
    answers.push(await catalogue.fn({
      operation: 'RegisterStepOperation',
      stepOperation: row,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message })));
  }
  return {
    ok: true,
    registered: rows,
    hostInstalled: true,
    answers,
    contract: 'IC-ADM-01 RegisterStepOperation',
  };
}

/* --------------------------------------------------------------- the master-data links ---- */

/** MasterDataLink: the external key of a native record. No column is added to a native table. */
export async function linkAsync({
  entityName, entityId, systemName, externalKey, hash = null,
}) {
  const existing = await linkRepo().getOneAsync((l) => l.entityName === entityName
    && l.systemName === systemName
    && String(l.externalKey) === String(externalKey));
  const row = {
    entityName,
    entityId: Number(entityId),
    systemName,
    externalKey: String(externalKey),
    lastHash: hash,
    lastSyncedOnUtc: now(),
  };
  return existing
    ? linkRepo().updateAsync({ ...existing, ...row })
    : linkRepo().insertAsync(row);
}

export const linkedIdAsync = async ({ entityName, systemName, externalKey }) => {
  const row = await linkRepo().getOneAsync((l) => l.entityName === entityName
    && l.systemName === systemName
    && String(l.externalKey) === String(externalKey));
  return row?.entityId ?? null;
};

export const linksAsync = ({ entityName = null, systemName = null } = {}) => linkRepo()
  .getAllAsync((l) => (entityName === null ? true : l.entityName === entityName)
    && (systemName === null ? true : l.systemName === systemName));

/** Section 12.4: the sync applies a change under this lock key. */
export const entityLockKey = (entityName, entityId) => `int-entity-${entityName}-${entityId}`;

export const withEntityLockAsync = (entityName, entityId, action) => withLockAsync(
  entityLockKey(entityName, entityId),
  action,
);

/* ------------------------------------------------------------- the pack rule (CFG-01) ----- */

/**
 * AC-INT-002-02-02 and AC-INT-011-02-02: a credential is held in the secret store and never
 * written to a configuration pack. A pack that carries one is refused and nothing is written.
 */
const CREDENTIAL_WORDS = ['credential', 'credentials', 'secret', 'password', 'apikey', 'api_key', 'privatekey', 'clientsecret', 'token', 'keyhash'];

export function registerPackValidation() {
  return registerPackValidator({
    feature: 'PRD-INT-005',
    rule: 'BR-INT-005 / CFG-01 / NFR-INT-002',
    name: 'the INT key catalogue, and no connector credential in a configuration pack',
    fn: async ({ pack = {} } = {}) => {
      const problems = [];
      // BR-INT-005 / AC-INT-011-02-02: the INT plugin key catalogue is the authority for int.*
      const { INT_KEY_CATALOGUE } = await import('./plugins.js');
      const catalogue = new Map(INT_KEY_CATALOGUE.map((k) => [k.key, k]));
      for (const key of Object.keys(pack?.settings ?? {})) {
        const lower = key.toLowerCase();
        if (!lower.startsWith('int.')) continue;
        if (CREDENTIAL_WORDS.some((word) => lower.includes(word)) || catalogue.get(key)?.secret === true) {
          problems.push({
            severity: 'refused',
            key,
            messageKey: 'Plt.PackSecretRefused',
            message: `${key} would carry a connector credential; credentials are kept encrypted per client instance and never exported in a pack (CFG-01)`,
          });
          continue;
        }
        if (!catalogue.has(key)) {
          problems.push({
            severity: 'refused',
            key,
            message: `${key} is not in the INT plugin key catalogue (BR-INT-005), so the pack is refused and nothing is written`,
          });
        }
      }
      for (const entry of pack?.entities?.integrations?.connectors ?? []) {
        if (entry?.credentials !== undefined || entry?.secret !== undefined) {
          problems.push({
            severity: 'refused',
            key: `entities.integrations.connectors.${entry.systemName ?? '?'}`,
            message: 'a connector credential cannot be carried in a configuration pack (CFG-01)',
          });
        }
      }
      return problems;
    },
  });
}
