// PRD-INT-001 Public REST API. IC-INT-01, BR-INT-002, BR-INT-003, BR-INT-004, BR-INT-006.
//
// Held by API-01 (which licensed Web API product is the base), PAID-STUB and API-GW (whether the
// gateway or a custom build issues the tokens). The PRD's Proposed option is built and labelled.
//
// BR-INT-001: nothing here writes a core table. A price goes through the one IProductService
// owner (CAT-002) by way of IC-CAT-01, stock through IC-INV-01 PostMovement, a tracking event
// through IC-TRK-01, a payment notification through PAY-005; the API never marks an order paid.
// BR-INT-002: access is denied by default - a client holds explicit scopes and store limits, and
// every call outside them is 403 and logged (AUD-INT-007).

import { createHash } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { sendAsync } from '../../../core/messages.js';

const now = () => new Date().toISOString();
const clientRepo = () => repository('ApiClient');
const versionRepo = () => repository('ApiVersion');
const tokenRepo = () => repository('ApiAccessToken');
const callRepo = () => repository('ApiCall');
const subjectRepo = () => repository('ApiSubjectMapping');
const idempotencyRepo = () => repository('ApiIdempotencyRecord');

export const CLIENTS_VIEW = 'Integrations.Core.ApiClients.View';
export const CLIENTS_EDIT = 'Integrations.Core.ApiClients.CreateEditDelete';

export const LABEL = 'Prototype default - decisions API-01, API-GW pending';

/** BR-INT-006: the API scope catalogue. A scope outside it cannot be granted. */
export const SCOPES = [
  'products.read',
  'products.read.unpublished',
  'products.write',
  'orders.read',
  'search.read',
  'payments.notify',
  'shipments.write',
  'documents.read',
  'webhooks.manage',
];

/** SM-INT-05. */
export const VERSION_STATE = { active: 'Active', deprecated: 'Deprecated', retired: 'Retired' };

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const hashOf = (value) => createHash('sha256').update(String(value ?? '')).digest('hex');
const mask = (client) => {
  const { token, keyHash, ...rest } = client ?? {};
  return client ? { ...rest, token: '[kept secret]', keyHash: keyHash ? '[hash]' : null } : null;
};

/* ------------------------------------------------------------------- the API clients ------ */

/**
 * AC-INT-001-01-07 and 01-08: a client is registered with only the scopes it needs, and only
 * catalogue scopes can be assigned. AUD-INT-001 records the scopes, the store limits and the
 * status; the key is never recorded.
 */
export async function saveApiClientAsync({
  id = null, name, token = null, scopes = [], storeIds = [], allowedVersions = [],
  ownerType = 'Partner', vendorId = null, externalClientId = null, rateLimit = null,
  windowSeconds = 60, status = 'Active', customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const outside = (scopes ?? []).filter((s) => !SCOPES.includes(s));
  if (outside.length) {
    return {
      ok: false,
      refused: true,
      message: `${outside.join(', ')} is not in the API scope catalogue`,
      rule: 'BR-INT-006',
      catalogue: SCOPES,
      nothingSaved: true,
    };
  }
  const existing = id === null ? null : await clientRepo().getByIdAsync(id);
  const key = token ?? existing?.token ?? `apikey_${Math.random().toString(36).slice(2, 14)}`;
  const row = {
    name,
    ownerType,
    vendorId: vendorId === null ? null : Number(vendorId),
    scopes: scopes ?? [],
    storeIds: (storeIds ?? []).map(Number),
    allowedVersions: allowedVersions ?? [],
    externalClientId,
    rateLimit: rateLimit === null || rateLimit === undefined ? null : Number(rateLimit),
    windowSeconds: Number(windowSeconds ?? 60),
    status,
    token: key,
    keyHash: hashOf(key),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await clientRepo().updateAsync({ ...existing, ...row })
    : await clientRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-INT-001',
    area: 'INT',
    feature: 'PRD-INT-001',
    entity: 'ApiClient',
    entityId: saved.id,
    actor: customer?.email ?? (system ? 'system' : null),
    storeId,
    before: existing ? { scopes: existing.scopes, storeIds: existing.storeIds, status: existing.status } : null,
    after: { scopes: saved.scopes, storeIds: saved.storeIds, status: saved.status },
    note: existing ? 'API client changed' : 'API client created',
  });
  return {
    ok: true, client: mask(saved), audit: 'AUD-INT-001', keyRecorded: false, label: LABEL,
  };
}

export async function rotateKeyAsync({ id, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const client = await clientRepo().getByIdAsync(id);
  if (!client) return { ok: false, message: 'no such client' };
  const key = `apikey_${Math.random().toString(36).slice(2, 14)}`;
  const saved = await clientRepo().updateAsync({ ...client, token: key, keyHash: hashOf(key) });
  await tokenRepo().getAllAsync((t) => Number(t.clientId) === Number(id))
    .then((rows) => Promise.all(rows.map((t) => tokenRepo().updateAsync({ ...t, revoked: true }))));
  await auditAsync({
    event: 'AUD-INT-001',
    area: 'INT',
    feature: 'PRD-INT-001',
    entity: 'ApiClient',
    entityId: id,
    actor: customer?.email ?? null,
    storeId,
    after: { status: saved.status, keyRotated: true },
    note: 'API client key rotated',
  });
  // the new key is handed to the caller once and never read back from the registry
  return {
    ok: true, client: mask(saved), key, keyRecorded: false, audit: 'AUD-INT-001',
  };
}

export async function revokeApiClientAsync({ id, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const client = await clientRepo().getByIdAsync(id);
  if (!client) return { ok: false, message: 'no such client' };
  const saved = await clientRepo().updateAsync({ ...client, status: 'Revoked' });
  await auditAsync({
    event: 'AUD-INT-001',
    area: 'INT',
    feature: 'PRD-INT-001',
    entity: 'ApiClient',
    entityId: id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: client.status },
    after: { status: 'Revoked' },
    note: 'API client revoked',
  });
  return { ok: true, client: mask(saved) };
}

export async function apiClientsAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(CLIENTS_VIEW, customer)) return denied(CLIENTS_VIEW);
  return (await clientRepo().getAllAsync(() => true)).map(mask);
}

export const apiCallsAsync = ({ clientId = null } = {}) => callRepo()
  .getAllAsync((c) => (clientId === null ? true : Number(c.clientId) === Number(clientId)));

/* --------------------------------------------------------------- OAuth 2.0 / OpenID ------- */

/**
 * AC-INT-001-02-01: the client-credentials grant. The token carries only the client's granted
 * scopes. Which authorization server issues it is decision API-GW; the prototype issues it here
 * and says so.
 */
export async function issueTokenAsync({
  clientId = null, key = null, grantType = 'client_credentials', scopes = null, lifetimeSeconds = 3600,
}) {
  if (grantType !== 'client_credentials') {
    return { ok: false, status: 400, message: `grant type ${grantType} is not supported` };
  }
  const client = clientId !== null
    ? await clientRepo().getByIdAsync(clientId)
    : await clientRepo().getOneAsync((c) => c.token === key);
  if (!client || (key !== null && client.token !== key)) {
    return { ok: false, status: 401, message: 'the client credentials are not valid' };
  }
  if (client.status !== 'Active') return { ok: false, status: 401, message: `the client is ${client.status}` };
  const granted = (scopes ?? client.scopes ?? []).filter((s) => (client.scopes ?? []).includes(s));
  const row = await tokenRepo().insertAsync({
    clientId: client.id,
    token: `at_${client.id}_${Math.random().toString(36).slice(2, 16)}`,
    scopes: granted,
    subject: null,
    revoked: false,
    issuedOnUtc: now(),
    expiresOnUtc: new Date(Date.now() + Number(lifetimeSeconds) * 1000).toISOString(),
  });
  return {
    ok: true,
    accessToken: row.token,
    tokenType: 'Bearer',
    scopes: granted,
    expiresIn: Number(lifetimeSeconds),
    issuer: 'the prototype authorization server',
    label: LABEL,
  };
}

/**
 * AC-INT-001-02-03: an OpenID Connect user is mapped to one customer account by the subject
 * identifier stored on the account; an unmapped user gets 403.
 */
export async function mapSubjectAsync({ subject, email, customer = null }) {
  if (!await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const account = await repository('Customer').getOneAsync((c) => c.email === email && !c.deleted);
  if (!account) return { ok: false, message: 'no such account' };
  const existing = await subjectRepo().getOneAsync((s) => s.subject === subject);
  const row = existing
    ? await subjectRepo().updateAsync({ ...existing, customerId: account.id })
    : await subjectRepo().insertAsync({ subject, customerId: account.id, createdOnUtc: now() });
  return { ok: true, mapping: row, customerId: account.id };
}

export async function issueUserTokenAsync({ clientId, subject, lifetimeSeconds = 3600 }) {
  const client = await clientRepo().getByIdAsync(clientId);
  if (!client) return { ok: false, status: 401, message: 'the client is not known' };
  const mapping = await subjectRepo().getOneAsync((s) => s.subject === subject);
  const row = await tokenRepo().insertAsync({
    clientId: client.id,
    token: `ut_${client.id}_${Math.random().toString(36).slice(2, 16)}`,
    scopes: client.scopes ?? [],
    subject,
    customerId: mapping?.customerId ?? null,
    revoked: false,
    issuedOnUtc: now(),
    expiresOnUtc: new Date(Date.now() + Number(lifetimeSeconds) * 1000).toISOString(),
  });
  return {
    ok: true, accessToken: row.token, subject, mapped: Boolean(mapping), customerId: mapping?.customerId ?? null,
  };
}

/* -------------------------------------------------------------------- authentication ------ */

/**
 * IC-INT-01 authentication. A call carries either an issued access token or the client key.
 * AC-INT-001-02-02: no token, an expired token or a token with a bad signature is 401, and
 * nothing is read or changed.
 */
export async function authenticateAsync({
  token, scope = null, storeId = 1, at = new Date(),
}) {
  if (!token) return { ok: false, status: 401, message: 'no token' };
  const issued = await tokenRepo().getOneAsync((t) => t.token === token);
  let client = null;
  let subject = null;
  let customerId = null;
  let tokenScopes = null;
  if (issued) {
    if (issued.revoked === true) return { ok: false, status: 401, message: 'the token was revoked' };
    if (issued.expiresOnUtc && new Date(issued.expiresOnUtc).getTime() < at.getTime()) {
      return { ok: false, status: 401, message: 'the token has expired' };
    }
    client = await clientRepo().getByIdAsync(issued.clientId);
    subject = issued.subject ?? null;
    customerId = issued.customerId ?? null;
    tokenScopes = issued.scopes ?? [];
  } else {
    client = await clientRepo().getOneAsync((c) => c.token === token);
  }
  if (!client) return { ok: false, status: 401, message: 'the token is not known' };
  if (client.status !== 'Active') return { ok: false, status: 401, message: `the client is ${client.status}` };
  if (subject !== null && customerId === null) {
    return {
      ok: false, status: 403, message: 'the signed-in user is not mapped to an account', client,
    };
  }
  const held = tokenScopes ?? client.scopes ?? [];
  if (scope && !held.includes(scope)) {
    return {
      ok: false, status: 403, message: `the client does not hold ${scope}`, client, rule: 'BR-INT-002',
    };
  }
  if ((client.storeIds ?? []).length > 0 && !client.storeIds.map(Number).includes(Number(storeId))) {
    return {
      ok: false, status: 403, message: `the client is not allowed store ${storeId}`, client, rule: 'BR-INT-002',
    };
  }
  return {
    ok: true, client, scopes: held, subject, customerId, by: 'PRD-INT-001',
  };
}

/** BR-INT-004: the limit is per API client; another client is not affected. */
export async function withinRateLimitAsync({ client, at = new Date() }) {
  if (!client?.rateLimit) {
    return {
      within: true,
      limitStated: false,
      note: 'the rate limit per API client is a client value with no default (BR-INT-004)',
      nativeLimiter: 'CommonConfig.PermitLimit is per user name or host and off by default',
    };
  }
  const since = new Date(at.getTime() - Number(client.windowSeconds ?? 60) * 1000).toISOString();
  const calls = await callRepo().getAllAsync((c) => Number(c.clientId) === Number(client.id)
    && c.atUtc >= since);
  return {
    within: calls.length < Number(client.rateLimit),
    limitStated: true,
    used: calls.length,
    limit: Number(client.rateLimit),
    windowSeconds: Number(client.windowSeconds ?? 60),
  };
}

export async function recordCallAsync({
  client, resource, status, message = null, storeId = 1, version = null, at = new Date(),
}) {
  return callRepo().insertAsync({
    clientId: client?.id ?? null,
    clientName: client?.name ?? null,
    resource,
    version,
    status,
    message,
    storeId: Number(storeId),
    atUtc: at.toISOString(),
  });
}

/* --------------------------------------------------------------------- the versions ------- */

/** SM-INT-05 and BR-INT-003. The deprecation window is a setting with no default. */
export async function releaseVersionAsync({
  version, changeLog = [], customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const existing = await versionRepo().getOneAsync((v) => v.version === version);
  if (existing) return { ok: false, message: `${version} is already published`, version: existing };
  const saved = await versionRepo().insertAsync({
    version,
    status: VERSION_STATE.active,
    releasedOnUtc: now(),
    deprecatedOnUtc: null,
    retirementDate: null,
    changeLog,
    storeId: Number(storeId),
  });
  return { ok: true, version: saved };
}

/**
 * AC-INT-001-04-01 and 04-03: a version is deprecated with a retirement date taken from the
 * window; every answer of that version then carries the notice, and the change log lists what
 * changed with its date. AUD-INT-009.
 */
export async function deprecateVersionAsync({
  version, changeLog = [], customer = null, system = false, storeId = 1, at = new Date(),
}) {
  if (!system && !await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const row = await versionRepo().getOneAsync((v) => v.version === version);
  if (!row) return { ok: false, message: `${version} is not published` };
  const windowDays = await getSettingAsync('int.api.deprecationwindowdays', storeId);
  if (windowDays === undefined || windowDays === null) {
    return {
      ok: false,
      refused: true,
      message: 'the deprecation window is not configured (int.api.deprecationwindowdays)',
      notStatedInSource: ['int.api.deprecationwindowdays'],
      nothingChanged: true,
    };
  }
  const retirementDate = new Date(at.getTime() + Number(windowDays) * 86400000).toISOString();
  const saved = await versionRepo().updateAsync({
    ...row,
    status: VERSION_STATE.deprecated,
    deprecatedOnUtc: at.toISOString(),
    retirementDate,
    changeLog: [
      ...(row.changeLog ?? []),
      ...changeLog,
      { change: 'deprecated', onUtc: at.toISOString(), retirementDate },
    ],
  });
  await auditAsync({
    event: 'AUD-INT-009',
    area: 'INT',
    feature: 'PRD-INT-001',
    entity: 'ApiVersion',
    entityId: version,
    actor: customer?.email ?? 'system',
    storeId,
    before: { status: row.status },
    after: { status: saved.status, retirementDate },
    note: 'API version deprecated',
  });
  const owners = await clientRepo().getAllAsync((c) => (c.allowedVersions ?? []).includes(version));
  for (const owner of owners) {
    await sendAsync({
      event: 'Int.Core.ApiVersionDeprecated',
      to: [owner.name],
      tokens: { version, retirementDate },
      storeId,
      feature: 'PRD-INT-001',
    }).catch(() => null);
  }
  return {
    ok: true, version: saved, retirementDate, windowDays: Number(windowDays), audit: 'AUD-INT-009',
  };
}

export async function retireVersionAsync({
  version, customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const row = await versionRepo().getOneAsync((v) => v.version === version);
  if (!row) return { ok: false, message: `${version} is not published` };
  const saved = await versionRepo().updateAsync({
    ...row,
    status: VERSION_STATE.retired,
    retirementDate: row.retirementDate ?? now(),
    changeLog: [...(row.changeLog ?? []), { change: 'retired', onUtc: now() }],
  });
  await auditAsync({
    event: 'AUD-INT-009',
    area: 'INT',
    feature: 'PRD-INT-001',
    entity: 'ApiVersion',
    entityId: version,
    actor: customer?.email ?? 'system',
    storeId,
    before: { status: row.status },
    after: { status: VERSION_STATE.retired },
    note: 'API version retired',
  });
  return { ok: true, version: saved };
}

export const versionsAsync = async () => {
  await ensureVersionsAsync();
  return versionRepo().getAllAsync(() => true);
};

/** AC-INT-001-04-03: the change log of a version, every item with its date. */
export async function changeLogAsync({ version = null } = {}) {
  const rows = await versionsAsync();
  return rows
    .filter((v) => (version === null ? true : v.version === version))
    .map((v) => ({
      version: v.version,
      status: v.status,
      releasedOnUtc: v.releasedOnUtc,
      deprecatedOnUtc: v.deprecatedOnUtc,
      retirementDate: v.retirementDate,
      items: v.changeLog ?? [],
    }));
}

/**
 * AC-INT-001-04-02: an incompatible change is released only in a new major version. The check is
 * the rule itself: a change that removes or renames a field, changes a type or changes the
 * meaning of a value cannot be added to a published version.
 */
const INCOMPATIBLE = ['field removed', 'field renamed', 'type changed', 'meaning changed'];

export async function addChangeAsync({
  version, change, kind = 'added', customer = null, system = false,
}) {
  if (!system && !await authorizeAsync(CLIENTS_EDIT, customer)) return denied(CLIENTS_EDIT);
  const row = await versionRepo().getOneAsync((v) => v.version === version);
  if (!row) return { ok: false, message: `${version} is not published` };
  if (INCOMPATIBLE.includes(kind)) {
    return {
      ok: false,
      refused: true,
      rule: 'BR-INT-003',
      message: `${kind} is an incompatible change and belongs in a new major version`,
      incompatibleKinds: INCOMPATIBLE,
      nothingChanged: true,
    };
  }
  const saved = await versionRepo().updateAsync({
    ...row,
    changeLog: [...(row.changeLog ?? []), { change, kind, onUtc: now() }],
  });
  return { ok: true, version: saved };
}

async function versionStateAsync({ version, at = new Date() }) {
  await ensureVersionsAsync();
  const row = await versionRepo().getOneAsync((v) => v.version === version);
  if (!row) return { known: false, status: 410, message: `version ${version} is not published` };
  if (row.status === VERSION_STATE.retired) {
    return {
      known: true, status: 410, retired: true, retirementDate: row.retirementDate,
    };
  }
  if (row.retirementDate && new Date(row.retirementDate).getTime() <= at.getTime()) {
    // AC-INT-001-04-04: once the retirement date has passed the version answers 410
    await versionRepo().updateAsync({ ...row, status: VERSION_STATE.retired });
    return {
      known: true, status: 410, retired: true, retirementDate: row.retirementDate,
    };
  }
  return {
    known: true,
    status: 200,
    deprecated: row.status === VERSION_STATE.deprecated,
    retirementDate: row.retirementDate ?? null,
  };
}

/* ---------------------------------------------------------------- the scope of a call ----- */

export function scopeFor({ resource, method = 'GET', query = {} }) {
  if (resource === 'products') {
    if (method !== 'GET') return 'products.write';
    return query.showUnpublished === true ? 'products.read.unpublished' : 'products.read';
  }
  if (resource === 'orders') return 'orders.read';
  if (resource === 'search') return 'search.read';
  if (resource === 'payments.notify') return 'payments.notify';
  if (resource === 'shipments.events') return 'shipments.write';
  if (resource === 'documents') return 'documents.read';
  if (resource === 'webhooks') return 'webhooks.manage';
  return null;
}

const STATE_CHANGING = ['POST', 'PUT', 'PATCH', 'DELETE'];

/* ----------------------------------------------------------------------- the front door --- */

/**
 * IC-INT-01: one API call. Version, authentication, scope, store limit and rate limit first
 * (BR-INT-002, BR-INT-003, BR-INT-004), then the owner of the resource does the work.
 */
export async function callAsync({
  token = null, version = 'v1', resource, method = 'GET', query = {}, body = null,
  storeId = 1, idempotencyKey = null, at = new Date(), gateways = null, actor = null,
}) {
  const versionState = await versionStateAsync({ version, at });
  if (versionState.status === 410) {
    const call = await recordCallAsync({
      client: null, resource, version, status: 410, message: versionState.message ?? 'retired', storeId, at,
    });
    return {
      ok: false,
      status: 410,
      data: null,
      rule: 'BR-INT-003',
      message: versionState.retired
        ? `version ${version} was retired on ${String(versionState.retirementDate).slice(0, 10)}`
        : versionState.message,
      logged: call.id,
      label: LABEL,
    };
  }
  const scope = scopeFor({ resource, method, query });
  if (!scope) {
    const call = await recordCallAsync({
      client: null, resource, version, status: 404, message: 'no such resource', storeId, at,
    });
    return {
      ok: false, status: 404, data: null, message: `no such resource ${resource}`, logged: call.id,
    };
  }
  const auth = await authenticateAsync({
    token, scope, storeId, at,
  });
  if (auth.ok !== true) {
    const call = await recordCallAsync({
      client: auth.client ?? null, resource, version, status: auth.status, message: auth.message, storeId, at,
    });
    // AUD-INT-007: an API call refused with 401 or 403 is recorded
    await auditAsync({
      event: 'AUD-INT-007',
      area: 'INT',
      feature: 'PRD-INT-001',
      entity: 'ApiClient',
      entityId: auth.client?.id ?? null,
      actor: auth.client?.name ?? 'unknown client',
      outcome: 'rejected',
      storeId,
      after: { route: `${method} ${resource}`, status: auth.status, reason: auth.message },
      note: 'API call refused',
    });
    return {
      ok: false,
      status: auth.status,
      data: null,
      message: auth.message,
      rule: auth.rule ?? 'BR-INT-002',
      logged: call.id,
      audit: 'AUD-INT-007',
    };
  }
  const limit = await withinRateLimitAsync({ client: auth.client, at });
  if (!limit.within) {
    const call = await recordCallAsync({
      client: auth.client, resource, version, status: 429, message: 'the rate limit was reached', storeId, at,
    });
    return {
      ok: false,
      status: 429,
      data: null,
      rule: 'BR-INT-004',
      limit,
      message: `the rate limit of ${limit.limit} calls per ${limit.windowSeconds} seconds was reached`,
      logged: call.id,
    };
  }
  // section 12.4: PLT-027 idempotency key on state-changing calls
  if (idempotencyKey && STATE_CHANGING.includes(method)) {
    const already = await idempotencyRepo().getOneAsync((r) => r.key === idempotencyKey
      && Number(r.clientId) === Number(auth.client.id));
    if (already) {
      return { ...already.result, replayedFromIdempotencyKey: true, rule: 'PLT-027' };
    }
  }
  const result = await dispatchAsync({
    resource,
    method,
    query,
    body,
    storeId,
    auth,
    version,
    gateways,
    actor,
    at,
  });
  const call = await recordCallAsync({
    client: auth.client, resource, version, status: result.status ?? 200, message: result.message ?? null, storeId, at,
  });
  const answer = {
    ok: result.ok !== false,
    status: result.status ?? 200,
    version,
    data: result.data ?? null,
    paging: result.paging ?? null,
    through: result.through ?? null,
    message: result.message ?? null,
    deprecation: versionState.deprecated
      ? { deprecated: true, retirementDate: versionState.retirementDate, rule: 'BR-INT-003' }
      : null,
    client: auth.client.name,
    logged: call.id,
    label: LABEL,
  };
  if (idempotencyKey && STATE_CHANGING.includes(method)) {
    await idempotencyRepo().insertAsync({
      key: idempotencyKey, clientId: auth.client.id, result: answer, createdOnUtc: now(),
    });
  }
  return answer;
}

async function dispatchAsync({
  resource, method, query, body, storeId, auth, version, gateways, actor, at,
}) {
  if (resource === 'products') return productsAsync({
    method, query, body, storeId, auth, version, actor,
  });
  if (resource === 'orders') return ordersAsync({ query, storeId, auth });
  if (resource === 'search') return searchAsync({ query, storeId });
  if (resource === 'payments.notify') return paymentNotifyAsync({ body, storeId, auth });
  if (resource === 'shipments.events') return shipmentEventsAsync({ body, storeId, gateways });
  if (resource === 'documents') return documentsAsync({ query, storeId });
  if (resource === 'webhooks') return webhooksAsync({
    method, body, storeId, auth,
  });
  return { ok: false, status: 404, message: `no such resource ${resource}` };
}

/* ----------------------------------------------------------------- the resource owners ---- */

/** AC-INT-001-01-08: the catalogue API is CAT-011's, reached through IC-CAT-01. */
async function productsAsync({
  method, query, body, storeId, auth, version, actor,
}) {
  if (method === 'GET') {
    const [catalogue] = providers('IC-CAT-01');
    if (!catalogue) {
      return {
        ok: false, status: 503, message: 'the catalogue resources of PRD-CAT-011 are not installed',
      };
    }
    const answer = await catalogue.fn({
      token: auth.client.token, version, resource: 'products.read', query, storeId,
    });
    return {
      ok: answer.ok !== false,
      status: answer.status ?? 200,
      data: answer.data ?? null,
      through: 'IC-CAT-01 (PRD-CAT-011)',
      message: answer.message ?? null,
    };
  }
  // AC-INT-001-01-02: a price goes through the one IProductService owner; stock through INV
  const changes = body?.product ?? body ?? {};
  const results = {};
  if (changes.stockQuantity !== undefined || changes.quantityChange !== undefined) {
    const [inventory] = providers('IC-INV-01');
    if (!inventory) {
      return { ok: false, status: 503, message: 'IC-INV-01 PostMovement is not installed' };
    }
    const movement = await inventory.fn({
      operation: 'PostMovement',
      productId: changes.productId ?? body?.productId,
      warehouseId: changes.warehouseId ?? null,
      quantityChange: changes.quantityChange ?? Number(changes.stockQuantity),
      reasonCode: 'ERP sync',
      documentType: 'Sync',
      documentReference: `api-${version}`,
      serialNumbers: [],
      storeId,
      system: true,
    });
    results.stock = {
      through: 'IC-INV-01 PostMovement (BR-INV-001)',
      ok: movement?.ok !== false,
      message: movement?.message ?? null,
      stockHistoryKept: true,
    };
  }
  if (changes.price !== undefined) {
    const [catalogue] = providers('IC-CAT-01');
    const answer = catalogue
      ? await catalogue.fn({
        token: auth.client.token,
        version,
        resource: 'products.write',
        body: { product: { id: changes.productId ?? body?.productId, price: changes.price } },
        storeId,
      })
      : { ok: false, status: 503, message: 'the catalogue host is not installed' };
    results.price = {
      through: 'IProductService, by way of the CAT-002 override (OVR-REG)',
      ok: answer.ok !== false,
      status: answer.status ?? null,
      message: answer.message ?? null,
    };
  }
  if (!Object.keys(results).length) {
    return { ok: false, status: 400, message: 'the body names neither a price nor a stock quantity' };
  }
  const failed = Object.values(results).some((r) => r.ok === false);
  return {
    ok: !failed,
    status: failed ? 409 : 200,
    data: results,
    through: 'native services only (BR-INT-001)',
    message: failed ? 'part of the change was refused by its owner' : null,
  };
}

/**
 * AC-INT-001-01-01: orders of the allowed store changed since a given time, as JSON, in pages.
 * The page size is a setting with no default; with none set the whole result is returned and the
 * answer says the page size is not stated.
 */
async function ordersAsync({ query, storeId, auth }) {
  const since = query.changedSince ?? null;
  const allowed = (auth.client.storeIds ?? []).length
    ? auth.client.storeIds.map(Number)
    : [Number(storeId)];
  let rows = await repository('Order').getAllAsync((o) => allowed.includes(Number(o.storeId ?? 1)));
  if (since) {
    rows = rows.filter((o) => {
      const changed = o.updatedOnUtc ?? o.createdOnUtc ?? null;
      return changed && new Date(changed).getTime() >= new Date(since).getTime();
    });
  }
  if (auth.customerId) rows = rows.filter((o) => Number(o.customerId) === Number(auth.customerId));
  rows.sort((a, b) => Number(a.id) - Number(b.id));
  const configured = await getSettingAsync('int.api.pagesize', storeId);
  const pageSize = configured === undefined || configured === null ? null : Number(configured);
  const page = Number(query.page ?? 1);
  const data = pageSize === null ? rows : rows.slice((page - 1) * pageSize, page * pageSize);
  return {
    ok: true,
    status: 200,
    data: {
      orders: data.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        storeId: o.storeId ?? 1,
        orderStatus: o.orderStatus,
        paymentStatus: o.paymentStatus,
        total: o.total,
        changedOnUtc: o.updatedOnUtc ?? o.createdOnUtc ?? null,
      })),
    },
    paging: {
      page,
      pageSize,
      pageSizeStated: pageSize !== null,
      totalCount: rows.length,
      notStatedInSource: pageSize === null ? ['int.api.pagesize'] : [],
    },
    through: 'the native order repository, read only',
  };
}

async function searchAsync({ query, storeId }) {
  const [search] = providers('IC-SRC-02');
  if (!search) {
    return { ok: false, status: 503, message: 'the search API of PRD-SRC-024 is not installed' };
  }
  const answer = await search.fn({ term: query.q ?? query.term ?? '', storeId });
  return {
    ok: answer?.ok !== false, status: 200, data: answer, through: 'IC-SRC-02 (PRD-SRC-024)',
  };
}

/** AC-INT-001-01-04: the notification is passed to PAY matching; the API never marks it paid. */
async function paymentNotifyAsync({ body, storeId, auth }) {
  const { bankNotificationAsync } = await import('../../product-pay/services/bank-transfer.js');
  const answer = await bankNotificationAsync({
    reference: body?.reference,
    amount: body?.amount,
    currency: body?.currency ?? null,
    scope: 'payments.notify',
    caller: auth.client.name,
    storeId,
  });
  return {
    ok: answer.ok !== false,
    status: answer.ok === false ? 400 : 200,
    data: answer,
    through: 'PRD-PAY-005 matching (BR-PAY-021)',
    message: answer.message ?? null,
    orderMarkedByApi: false,
  };
}

/** AC-INT-001-01-05: the event is submitted to the TRK-002 hub through IC-TRK-01. */
async function shipmentEventsAsync({ body, storeId, gateways }) {
  const { submitEventsAsync } = await import('../../product-trk/services/event-hub.js');
  const answer = await submitEventsAsync({
    sourceCode: body?.sourceCode,
    credentials: body?.credentials ?? null,
    events: body?.events ?? [],
    actor: 'INT-001 API',
    gateways,
  });
  return {
    ok: answer.ok !== false,
    status: answer.ok === false ? 403 : 202,
    data: answer,
    through: 'IC-TRK-01 SubmitEvents (PRD-TRK-002 owns the code mapping)',
    message: answer.reason ?? null,
  };
}

/** AC-INT-001-01-06: document metadata and download links; the content is DOC's. */
async function documentsAsync({ query, storeId }) {
  const orderId = query.orderId ?? null;
  const rows = await repository('DocumentRecord').getAllAsync((d) => (orderId === null
    ? true
    : String(d.entityId ?? d.orderId ?? '') === String(orderId)));
  return {
    ok: true,
    status: 200,
    data: {
      documents: rows.map((d) => ({
        id: d.id,
        documentType: d.documentType ?? null,
        entity: d.entityType ?? null,
        entityId: d.entityId ?? d.orderId ?? null,
        createdOnUtc: d.createdOnUtc ?? null,
        downloadLink: `/api/documents/${d.id}/download`,
      })),
    },
    through: 'PRD-DOC document metadata; the content is downloaded through SEC-002',
  };
}

async function webhooksAsync({
  method, body, storeId, auth,
}) {
  const { saveSubscriptionAsync, subscriptionsAsync } = await import('./webhooks.js');
  if (method === 'GET') {
    return {
      ok: true,
      status: 200,
      data: { subscriptions: await subscriptionsAsync({ vendorId: auth.client.vendorId ?? null }) },
    };
  }
  const saved = await saveSubscriptionAsync({
    url: body?.url,
    eventTypes: body?.eventTypes ?? [],
    apiClientId: auth.client.id,
    vendorId: auth.client.vendorId ?? null,
    ownerEmail: body?.ownerEmail ?? null,
    storeId,
    customer: { email: `api-client:${auth.client.name}`, roles: ['Administrators'] },
  });
  return {
    ok: saved.ok !== false,
    status: saved.ok === false ? 400 : 201,
    data: saved,
    message: saved.message ?? null,
    through: 'PRD-INT-003',
  };
}

/* ------------------------------------------------------------------------- GraphQL -------- */

/**
 * AC-INT-001-07-01: the optional GraphQL endpoint. Only the requested fields are returned, under
 * the same scopes, store limits and rate limits as REST.
 */
export async function graphqlAsync({
  token = null, version = 'v1', query = '', storeId = 1, at = new Date(),
}) {
  const enabled = await getSettingAsync('int.api.graphqlenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false, status: 404, message: 'GraphQL is not enabled for this client (int.api.graphqlenabled)',
    };
  }
  const match = /\{\s*(\w+)\s*(?:\(([^)]*)\))?\s*\{([^}]*)\}/.exec(String(query));
  if (!match) return { ok: false, status: 400, message: 'the query could not be read' };
  const [, root, argumentText, fieldText] = match;
  const fields = fieldText.split(/[\s,]+/).map((f) => f.trim()).filter(Boolean);
  const args = Object.fromEntries(String(argumentText ?? '').split(',').map((pair) => {
    const [k, v] = pair.split(':').map((s) => String(s ?? '').trim().replace(/^"|"$/g, ''));
    return [k, v];
  }).filter(([k]) => k));
  const resource = root === 'order' || root === 'orders' ? 'orders' : root;
  const answer = await callAsync({
    token, version, resource, method: 'GET', query: args, storeId, at,
  });
  if (answer.ok !== true) return answer;
  const rows = answer.data?.orders ?? answer.data?.products ?? [];
  const wanted = args.id
    ? rows.filter((r) => String(r.id) === String(args.id))
    : rows;
  return {
    ok: true,
    status: 200,
    data: wanted.map((row) => Object.fromEntries(fields
      .filter((f) => f in row)
      .map((f) => [f, row[f]]))),
    fields,
    sameRulesAsRest: ['scopes', 'store limits', 'rate limits'],
  };
}

/* ------------------------------------------------------------------- the contract --------- */

/**
 * IC-INT-01. CAT-011 and SRC-024 ask this host to authenticate their callers as soon as it is
 * installed, so the API clients, scopes, store limits and rate limits live here only.
 */
export function registerApiContract() {
  return registerProvider('IC-INT-01', {
    area: 'INT',
    feature: 'PRD-INT-001',
    name: 'the public API host',
    operations: ['Authenticate', 'RegisterClient', 'Clients', 'Call'],
    fn: async ({ operation = 'Authenticate', ...args }) => {
      if (operation === 'RegisterClient') return saveApiClientAsync({ ...args, system: true });
      if (operation === 'Clients') return { ok: true, clients: await apiClientsAsync({}) };
      if (operation === 'Call') return callAsync(args);
      return authenticateAsync(args);
    },
  });
}

/**
 * The versions the prototype publishes at installation: v1 Active (BR-INT-003). The seed resets
 * the store after the plugins install, so this is called again the first time a version is read.
 */
export async function seedVersionsAsync() {
  const existing = await versionRepo().getOneAsync((v) => v.version === 'v1');
  if (existing) return existing;
  return releaseVersionAsync({
    version: 'v1',
    system: true,
    changeLog: [{ change: 'first published version', kind: 'added', onUtc: now() }],
  }).then((r) => r.version);
}

async function ensureVersionsAsync() {
  const rows = await versionRepo().getAllAsync(() => true);
  if (rows.length) return rows;
  await seedVersionsAsync();
  return versionRepo().getAllAsync(() => true);
}
