// PRD-INT-002 the integration layer (API gateway). Held by API-GW: the gateway product is not
// named, so it is an external system and everything here is its mock (P-3) behind the console,
// registry, format mapping and sandbox the chapter describes.
//
// AC-INT-002-01-01: a call reaches nopCommerce only through the gateway; a direct call from
// outside the gateway network is refused by a network rule, which the prototype expresses as the
// gateway's own check because there is no network here.
// AC-INT-002-02-02: a credential saved in the console is masked, held in the gateway secret
// store, and never written to a configuration pack (CFG-01).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { sendAsync } from '../../../core/messages.js';
import { connectorsAsync, CONNECTORS_EDIT } from './connectors.js';
import { healthAsync, alertRecipientsAsync } from './outbox.js';
import { apiClientsAsync, SCOPES } from './api.js';

const now = () => new Date().toISOString();
const endpointRepo = () => repository('GatewayEndpoint');
const registryRepo = () => repository('ConnectedSystem');
const mappingRepo = () => repository('GatewayMapping');
const trafficRepo = () => repository('GatewayTrafficLine');
const blockRepo = () => repository('GatewayBlock');
const secretRepo = () => repository('GatewaySecret');

export const LABEL = 'Prototype default - decision API-GW pending';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ----------------------------------------------------------------------- the endpoints ---- */

export async function saveEndpointAsync({
  route, method = 'GET', target = 'nopCommerce', credential = null, allowedClients = [],
  rateLimit = null, windowSeconds = 60, throttleDelayMs = null, sandbox = false,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const existing = await endpointRepo().getOneAsync((e) => e.route === route && e.method === method);
  const row = {
    route,
    method,
    target,
    allowedClients,
    rateLimit: rateLimit === null ? null : Number(rateLimit),
    windowSeconds: Number(windowSeconds),
    throttleDelayMs: throttleDelayMs === null ? null : Number(throttleDelayMs),
    sandbox: sandbox === true,
    credentialStored: Boolean(credential) || existing?.credentialStored === true,
    health: 'up',
    lastErrorOnUtc: null,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await endpointRepo().updateAsync({ ...existing, ...row })
    : await endpointRepo().insertAsync({ ...row, createdOnUtc: now() });
  if (credential) {
    // the gateway secret store, never a setting and never a pack (CFG-01)
    const held = await secretRepo().getOneAsync((s) => s.route === route);
    const secretRow = {
      route, secret: credential, encrypted: true, updatedOnUtc: now(),
    };
    if (held) await secretRepo().updateAsync({ ...held, ...secretRow });
    else await secretRepo().insertAsync({ ...secretRow, createdOnUtc: now() });
  }
  await auditAsync({
    event: 'AUD-INT-004',
    area: 'INT',
    feature: 'PRD-INT-002',
    entity: 'GatewayEndpoint',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    after: { route, method, credential: credential ? '[kept secret]' : null },
    note: existing ? 'gateway endpoint changed' : 'gateway endpoint added',
  });
  return {
    ok: true,
    endpoint: { ...saved, credential: saved.credentialStored ? '[kept secret]' : null },
    credentialMasked: true,
    heldIn: 'the gateway secret store',
    writtenToPack: false,
    rule: 'CFG-01',
    label: LABEL,
  };
}

/** AC-INT-002-02-01: the console. Each endpoint with its route, credential and health state. */
export async function consoleAsync({ customer = null, storeId = 1, minutes = 60 } = {}) {
  if (customer !== null && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const endpoints = await endpointRepo().getAllAsync(() => true);
  const health = await healthAsync({ minutes, storeId });
  return {
    ok: true,
    endpoints: endpoints.map((e) => ({
      route: e.route,
      method: e.method,
      target: e.target,
      credential: e.credentialStored ? '[kept secret]' : 'none',
      credentialStatus: e.credentialStored ? 'stored' : 'missing',
      health: e.health ?? 'up',
      lastErrorOnUtc: e.lastErrorOnUtc ?? null,
      sandbox: e.sandbox === true,
    })),
    integrations: health.integrations ?? [],
    clients: (await apiClientsAsync({})).length,
    label: LABEL,
  };
}

/* ------------------------------------------------------------------------ the routing ------ */

/**
 * AC-INT-002-01-01 and 03-01: a call that did not pass the gateway is refused, and a client that
 * is not on the allowed list is rejected before the call reaches nopCommerce.
 */
export async function routeAsync({
  route, method = 'GET', clientName = null, token = null, viaGateway = true, body = null,
  storeId = 1, at = new Date(), mocks = null,
}) {
  const enabled = await getSettingAsync('int.gateway.enabled', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      gatewayEnabled: false,
      message: 'no gateway is configured for this client (int.gateway.enabled)',
      notStatedInSource: ['int.gateway.enabled'],
      label: LABEL,
    };
  }
  if (viaGateway !== true) {
    await logTrafficAsync({
      route, method, clientName, status: 403, reason: 'the call did not come through the gateway', storeId, at,
    });
    return {
      ok: false,
      status: 403,
      reachedPlatform: false,
      rule: 'a network rule allows the API path only from the gateway network',
      message: 'a direct call to the API path from outside the gateway network is refused',
    };
  }
  const block = await blockRepo().getOneAsync((b) => b.clientName === clientName
    && new Date(b.untilUtc).getTime() > at.getTime());
  if (block) {
    await logTrafficAsync({
      route, method, clientName, status: 403, reason: 'the client is blocked', storeId, at,
    });
    return {
      ok: false, status: 403, blocked: true, untilUtc: block.untilUtc, reachedPlatform: false,
    };
  }
  const endpoint = await endpointRepo().getOneAsync((e) => e.route === route && e.method === method);
  if (!endpoint) {
    await logTrafficAsync({
      route, method, clientName, status: 404, reason: 'no such route', storeId, at,
    });
    return { ok: false, status: 404, reachedPlatform: false, message: `the gateway has no route ${method} ${route}` };
  }
  const allowedClients = endpoint.allowedClients?.length
    ? endpoint.allowedClients
    : (await getSettingAsync('int.gateway.allowedclients', storeId)) ?? [];
  if (allowedClients.length && !allowedClients.includes(clientName)) {
    await logTrafficAsync({
      route, method, clientName, status: 403, reason: 'the client application is not on the allowed list', storeId, at,
    });
    return {
      ok: false,
      status: 403,
      reachedPlatform: false,
      rule: 'REQ-MPC-FR-321',
      message: `${clientName ?? 'the caller'} is not on the allowed list`,
    };
  }
  // AC-INT-002-08-01: the gateway validates the token before the call reaches nopCommerce
  const validator = mocks?.['Api.Gateway'] ?? mocks?.mockRegistry?.['Api.Gateway'] ?? null;
  const validated = validator
    ? await validator.validateTokenAsync({ token, issuer: endpoint.issuer ?? null })
    : { valid: Boolean(token) };
  if (validated.valid !== true) {
    await logTrafficAsync({
      route, method, clientName, status: 401, reason: 'the token is invalid or expired', storeId, at,
    });
    return {
      ok: false, status: 401, reachedPlatform: false, message: 'the gateway rejected the token', issuer: validated.issuer ?? null,
    };
  }
  // AC-INT-002-03-02: the per-client limit and the throttling rule
  const since = new Date(at.getTime() - Number(endpoint.windowSeconds ?? 60) * 1000).toISOString();
  const used = await trafficRepo().getAllAsync((t) => t.clientName === clientName
    && t.route === route
    && t.atUtc >= since);
  if (endpoint.rateLimit !== null && used.length >= Number(endpoint.rateLimit)) {
    await logTrafficAsync({
      route, method, clientName, status: 429, reason: 'the gateway rate limit was reached', storeId, at,
    });
    return {
      ok: false,
      status: endpoint.throttleDelayMs ? 200 : 429,
      delayedMs: endpoint.throttleDelayMs ?? null,
      throttled: Boolean(endpoint.throttleDelayMs),
      reachedPlatform: false,
      limit: Number(endpoint.rateLimit),
      message: endpoint.throttleDelayMs
        ? `the call is delayed ${endpoint.throttleDelayMs} ms by the throttling rule`
        : 'the gateway rate limit was reached',
    };
  }
  if (endpoint.sandbox === true) {
    await logTrafficAsync({
      route, method, clientName, status: 200, reason: 'answered by the sandbox', storeId, at,
    });
    return {
      ok: true,
      status: 200,
      reachedPlatform: false,
      answeredBy: 'the sandbox instance',
      productionDataRead: false,
      productionDataChanged: false,
    };
  }
  await logTrafficAsync({
    route, method, clientName, status: 200, reason: null, storeId, at,
  });
  return {
    ok: true,
    status: 200,
    reachedPlatform: true,
    viaGateway: true,
    scopesEnforcedBy: 'PRD-INT-001 (BR-INT-002)',
    token: token ? '[kept secret]' : null,
  };
}

/** AC-INT-002-01-02: an adapter's outbound request passes through the gateway's egress route. */
export async function egressAsync({
  systemName, target, payload = null, storeId = 1, mocks = null,
}) {
  const gateway = mocks?.['Api.Gateway'] ?? mocks?.mockRegistry?.['Api.Gateway'] ?? null;
  const answer = gateway
    ? await gateway.egressAsync({ target, payload })
    : { sent: false, loggedInGatewayTrafficLog: false };
  await logTrafficAsync({
    route: target, method: 'POST', clientName: systemName, status: answer.sent ? 200 : 503, reason: 'egress', storeId, at: new Date(),
  });
  return {
    ok: answer.sent === true,
    throughGateway: true,
    inTrafficLog: true,
    target,
    label: LABEL,
  };
}

async function logTrafficAsync({
  route, method, clientName, status, reason, storeId, at,
}) {
  const line = await trafficRepo().insertAsync({
    route,
    method,
    clientName,
    status,
    reason,
    atUtc: at.toISOString(),
    storeId: Number(storeId),
  });
  if (status === 401) await abuseCheckAsync({ clientName, storeId, at });
  if (status >= 500 || status === 503) {
    const endpoint = await endpointRepo().getOneAsync((e) => e.route === route);
    if (endpoint) await endpointRepo().updateAsync({ ...endpoint, health: 'down', lastErrorOnUtc: at.toISOString() });
  }
  return line;
}

export const trafficLogAsync = ({ clientName = null } = {}) => trafficRepo()
  .getAllAsync((t) => (clientName === null ? true : t.clientName === clientName));

/**
 * AC-INT-002-03-03: the abuse rule. Repeated authentication failures from one client block it for
 * the configured period and an alert goes to the configured recipients. Both values are settings
 * with no default.
 */
export async function abuseCheckAsync({ clientName, storeId = 1, at = new Date() }) {
  const threshold = await getSettingAsync('int.gateway.abusefailurethreshold', storeId);
  const blockMinutes = await getSettingAsync('int.gateway.abuseblockminutes', storeId);
  if (threshold === undefined || threshold === null) {
    return {
      blocked: false,
      thresholdStated: false,
      notStatedInSource: ['int.gateway.abusefailurethreshold', 'int.gateway.abuseblockminutes'],
    };
  }
  const since = new Date(at.getTime() - 3600000).toISOString();
  const failures = await trafficRepo().getAllAsync((t) => t.clientName === clientName
    && t.status === 401
    && t.atUtc >= since);
  if (failures.length < Number(threshold)) return { blocked: false, failures: failures.length };
  const untilUtc = new Date(at.getTime() + Number(blockMinutes ?? 60) * 60000).toISOString();
  await blockRepo().insertAsync({
    clientName, untilUtc, failures: failures.length, createdOnUtc: now(), storeId: Number(storeId),
  });
  const recipients = await alertRecipientsAsync(storeId);
  if (recipients.length) {
    await sendAsync({
      event: 'Int.Core.HealthAlert',
      to: recipients,
      tokens: { integration: clientName, kind: 'abuse detected', measured: failures.length, threshold: Number(threshold) },
      storeId,
      feature: 'PRD-INT-002',
    }).catch(() => null);
  }
  return {
    blocked: true,
    untilUtc,
    failures: failures.length,
    threshold: Number(threshold),
    alerted: recipients.length > 0,
    recipients,
  };
}

/* ------------------------------------------------------------------- the system registry -- */

/**
 * AC-INT-002-05-01: the registry of connected systems. System name, owner, interface version,
 * test endpoint and production endpoint; a change of version or endpoint is kept as history.
 */
export async function saveConnectedSystemAsync({
  systemName, owner = null, interfaceVersion = null, testEndpoint = null, productionEndpoint = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const existing = await registryRepo().getOneAsync((r) => r.systemName === systemName);
  const history = existing
    && (existing.interfaceVersion !== interfaceVersion
      || existing.testEndpoint !== testEndpoint
      || existing.productionEndpoint !== productionEndpoint)
    ? [...(existing.history ?? []), {
      interfaceVersion: existing.interfaceVersion,
      testEndpoint: existing.testEndpoint,
      productionEndpoint: existing.productionEndpoint,
      changedOnUtc: now(),
    }]
    : (existing?.history ?? []);
  const row = {
    systemName, owner, interfaceVersion, testEndpoint, productionEndpoint, history, storeId: Number(storeId),
  };
  const saved = existing
    ? await registryRepo().updateAsync({ ...existing, ...row })
    : await registryRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, system: saved, historyKept: history.length };
}

export async function connectedSystemsAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const registered = await registryRepo().getAllAsync(() => true);
  const connectors = await connectorsAsync({});
  return {
    ok: true,
    systems: registered,
    connectors: connectors.map((c) => ({
      systemName: c.systemName,
      adapterType: c.adapterType,
      environment: c.environment,
      interfaceVersion: c.interfaceVersion,
      isActive: c.isActive,
    })),
  };
}

/* ------------------------------------------------------------------- format conversion ---- */

/**
 * AC-INT-002-06-01 and 06-02: a CSV or XML mapping staff set up without code. A row that cannot
 * be mapped is returned to the partner with the failing field, and an XML response is converted
 * back to XML.
 */
export async function saveMappingAsync({
  route, format, fields = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  if (!['CSV', 'XML', 'JSON'].includes(format)) {
    return { ok: false, refused: true, message: 'the format is CSV, XML or JSON' };
  }
  const existing = await mappingRepo().getOneAsync((m) => m.route === route && m.format === format);
  const row = {
    route, format, fields, storeId: Number(storeId),
  };
  const saved = existing
    ? await mappingRepo().updateAsync({ ...existing, ...row })
    : await mappingRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, mapping: saved, setUpWithoutCode: true };
}

export async function convertInboundAsync({
  route, format, payload, storeId = 1,
}) {
  const mapping = await mappingRepo().getOneAsync((m) => m.route === route && m.format === format);
  if (!mapping) {
    return { ok: false, message: `no ${format} mapping is defined for ${route}` };
  }
  if (format === 'CSV') {
    const [headerLine, ...lines] = String(payload).trim().split(/\r?\n/);
    const headers = headerLine.split(',').map((h) => h.trim());
    const mapped = [];
    const failed = [];
    lines.forEach((line, index) => {
      const cells = line.split(',').map((c) => c.trim());
      const row = Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? null]));
      const problem = mapping.fields.find((f) => f.required === true
        && (row[f.from] === null || row[f.from] === undefined || row[f.from] === ''));
      if (problem) {
        failed.push({ row: index + 1, failingField: problem.from, reason: `${problem.from} is missing` });
        return;
      }
      mapped.push(Object.fromEntries(mapping.fields.map((f) => [f.to, row[f.from] ?? null])));
    });
    return {
      ok: true, json: mapped, returnedToPartner: failed, format: 'CSV',
    };
  }
  const mapped = {};
  const failed = [];
  for (const field of mapping.fields) {
    const match = new RegExp(`<${field.from}>([^<]*)</${field.from}>`).exec(String(payload));
    if (!match) {
      if (field.required === true) failed.push({ failingField: field.from, reason: `${field.from} is missing` });
      continue;
    }
    mapped[field.to] = match[1];
  }
  return {
    ok: failed.length === 0,
    json: mapped,
    returnedToPartner: failed,
    format: 'XML',
    responseConvertedBackTo: 'XML',
  };
}

export const convertOutbound = ({ json, root = 'Response' }) => [
  `<${root}>`,
  ...Object.entries(json ?? {}).map(([k, v]) => `<${k}>${v}</${k}>`),
  `</${root}>`,
].join('');

/* ------------------------------------------------------------------ the developer portal -- */

/**
 * AC-INT-002-04-01: the portal shows the reference of each published version, generated from that
 * version's OpenAPI definition, and a developer can request credentials which an administrator
 * approves.
 */
export async function developerPortalAsync({ storeId = 1 } = {}) {
  const { versionsAsync } = await import('./api.js');
  const versions = await versionsAsync();
  return {
    ok: true,
    published: versions.filter((v) => v.status !== 'Retired').map((v) => ({
      version: v.version,
      status: v.status,
      openApi: `/api/integrations/openapi/${v.version}`,
      changeLog: (v.changeLog ?? []).length,
    })),
    generatedFrom: 'the OpenAPI definition of that version',
    scopes: SCOPES,
    credentialRequest: '/api/integrations/credential-requests',
    label: LABEL,
  };
}

export async function requestCredentialAsync({
  partner, contactEmail, scopes = [], storeId = 1,
}) {
  const outside = scopes.filter((s) => !SCOPES.includes(s));
  if (outside.length) {
    return { ok: false, refused: true, message: `${outside.join(', ')} is not in the API scope catalogue`, rule: 'BR-INT-006' };
  }
  const row = await repository('ApiCredentialRequest').insertAsync({
    partner, contactEmail, scopes, status: 'PendingApproval', createdOnUtc: now(), storeId: Number(storeId),
  });
  return {
    ok: true, request: row, state: row.status, approvedBy: null,
  };
}

export async function approveCredentialRequestAsync({
  id, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Integrations.Core.ApiClients.CreateEditDelete', customer)) {
    return denied('Integrations.Core.ApiClients.CreateEditDelete');
  }
  const request = await repository('ApiCredentialRequest').getByIdAsync(id);
  if (!request) return { ok: false, message: 'no such request' };
  const { saveApiClientAsync } = await import('./api.js');
  const client = await saveApiClientAsync({
    name: request.partner,
    scopes: request.scopes,
    storeIds: [storeId],
    customer,
    storeId,
  });
  if (client.ok !== true) return client;
  const approved = await repository('ApiCredentialRequest').updateAsync({
    ...request, status: 'Approved', approvedBy: customer?.email ?? null, approvedOnUtc: now(),
  });
  return { ok: true, request: approved, client: client.client };
}

/** AC-INT-002-01-03 and 02-02: what a newly registered external system may call. */
export async function registerExternalSystemAsync({
  systemName, owner = null, routes = [], scopes = [], token = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONNECTORS_EDIT, customer)) return denied(CONNECTORS_EDIT);
  const { saveApiClientAsync } = await import('./api.js');
  const client = await saveApiClientAsync({
    name: systemName, token, scopes, storeIds: [storeId], customer, storeId,
  });
  if (client.ok !== true) return client;
  await saveConnectedSystemAsync({
    systemName, owner, customer, storeId,
  });
  for (const route of routes) {
    await saveEndpointAsync({
      route, method: 'GET', allowedClients: [systemName], customer, storeId,
    });
  }
  return {
    ok: true,
    client: client.client,
    routes,
    mayCallOnly: routes,
    scopes,
  };
}

/** AC-INT-002-07-01: the sandbox answers with test data and touches no production data. */
export async function sandboxAsync({
  route, clientName, token, storeId = 1, mocks = null,
}) {
  const endpoint = await endpointRepo().getOneAsync((e) => e.route === route && e.sandbox === true);
  if (!endpoint) {
    return { ok: false, message: `${route} is not set up as a sandbox endpoint` };
  }
  return routeAsync({
    route, clientName, token, viaGateway: true, storeId, mocks,
  });
}

export async function endpointHealthAsync({ route, health, storeId = 1 }) {
  const endpoint = await endpointRepo().getOneAsync((e) => e.route === route);
  if (!endpoint) return { ok: false, message: 'no such endpoint' };
  const saved = await endpointRepo().updateAsync({
    ...endpoint,
    health,
    lastErrorOnUtc: health === 'down' ? now() : endpoint.lastErrorOnUtc,
    storeId: Number(storeId),
  });
  return { ok: true, endpoint: saved };
}
