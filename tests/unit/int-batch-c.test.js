// PRD-INT batch C: the integration layer PRD-INT-002 (14 ACs), the government connector
// framework PRD-INT-009 (5), master data synchronisation PRD-INT-010 (5 here, one in batch B),
// plugin extensibility PRD-INT-011 (6), punch-out PRD-INT-012 (7) and MANEPS PRD-INT-013 (2).
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  validatePack, runPackValidatorsAsync, declaredSettingKeys,
} from '../../packages/server/src/core/pack-loader.js';
import { mockRegistry } from '../../packages/mocks/src/index.js';
import {
  saveConnectorAsync, connectorAsync, connectorsAsync, masterOfRecordAsync, linksAsync,
} from '../../packages/server/src/plugins/product-int/services/connectors.js';
import {
  saveEndpointAsync, consoleAsync, routeAsync, egressAsync, trafficLogAsync, abuseCheckAsync,
  saveConnectedSystemAsync, connectedSystemsAsync, saveMappingAsync, convertInboundAsync,
  convertOutbound, developerPortalAsync, requestCredentialAsync, approveCredentialRequestAsync,
  registerExternalSystemAsync, sandboxAsync, endpointHealthAsync,
} from '../../packages/server/src/plugins/product-int/services/gateway.js';
import {
  prepareSubmissionAsync, decideSubmissionAsync, sendSubmissionAsync, recordResponseAsync,
  submissionsAsync, manepsAsync, SUBMISSION_STATE,
} from '../../packages/server/src/plugins/product-int/services/government.js';
import {
  runOutletSyncAsync, runServiceSyncAsync, runTariffSyncAsync, runMasterDataTaskAsync,
  pushPlatformChangeAsync, rejectionsAsync,
} from '../../packages/server/src/plugins/product-int/services/masterdata.js';
import {
  installPluginAsync, pluginsAsync, activeFor, extensionPointsAsync, connectorPluginsAsync,
  keyCatalogueAsync, scheduleTasksAsync, INT_KEY_CATALOGUE, PLATFORM_VERSION, MIN_STARTUP_ORDER,
} from '../../packages/server/src/plugins/product-int/services/plugins.js';
import {
  saveIdentityAsync, identitiesAsync, setupRequestAsync, startSessionAsync, returnCartAsync,
  purchaseOrderAsync, sessionsAsync, punchOutLogAsync, nativeStateAsync, SESSION_STATE,
} from '../../packages/server/src/plugins/product-int/services/punchout.js';
import { callAsync, saveApiClientAsync } from '../../packages/server/src/plugins/product-int/services/api.js';
import { messagesAsync } from '../../packages/server/src/plugins/product-int/services/outbox.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = { store: await getSettingAsync(key, storeId), shared: await getSettingAsync(key, 0) };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

const gatewayOn = (fn) => withSettingsAsync({ 'int.gateway.enabled': true }, fn);

/* =============================== PRD-INT-002 the integration layer ==================== */

describe('PRD-INT-002 the integration layer (API gateway)', () => {
  test('AC-INT-002-01-01', async () => {
    const m = mark();
    await saveEndpointAsync({
      route: `/api/v1/orders-${m}`, method: 'GET', allowedClients: [`Partner ${m}`], customer: await adminAsync(), storeId: 1,
    });
    const through = await gatewayOn(() => routeAsync({
      route: `/api/v1/orders-${m}`, clientName: `Partner ${m}`, token: 'a-valid-token', viaGateway: true, storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(through.ok, true, JSON.stringify(through).slice(0, 300));
    assert.equal(through.reachedPlatform, true, 'the call reaches the shop through the gateway');

    const direct = await gatewayOn(() => routeAsync({
      route: `/api/v1/orders-${m}`, clientName: `Partner ${m}`, token: 'a-valid-token', viaGateway: false, storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(direct.ok, false);
    assert.equal(direct.status, 403);
    assert.equal(direct.reachedPlatform, false, 'a direct call from outside the gateway network is refused');
    assert.match(direct.rule, /network rule/);

    const off = await withSettingsAsync({ 'int.gateway.enabled': undefined }, () => routeAsync({
      route: `/api/v1/orders-${m}`, clientName: `Partner ${m}`, storeId: 1,
    }));
    assert.equal(off.gatewayEnabled, false, 'with no gateway configured nothing is invented');
    assert.deepEqual(off.notStatedInSource, ['int.gateway.enabled']);
  });

  test('AC-INT-002-01-02', async () => {
    const m = mark();
    const sent = await egressAsync({
      systemName: `Adapter-${m}`, target: 'https://partner.example/inbound', payload: { hello: m }, storeId: 1, mocks: mockRegistry,
    });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 200));
    assert.equal(sent.throughGateway, true, 'the request passes through the gateway');
    assert.equal(sent.inTrafficLog, true, 'and appears in its traffic log');
    const log = await trafficLogAsync({ clientName: `Adapter-${m}` });
    assert.equal(log.length, 1);
    assert.equal(log[0].route, 'https://partner.example/inbound');
  });

  test('AC-INT-002-01-03', async () => {
    const m = mark();
    const registered = await registerExternalSystemAsync({
      systemName: `New system ${m}`,
      owner: 'the client IT team',
      routes: [`/api/v1/catalogue-${m}`],
      scopes: ['products.read'],
      token: `ext-${m}`,
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(registered.ok, true, JSON.stringify(registered).slice(0, 300));
    assert.deepEqual(registered.mayCallOnly, [`/api/v1/catalogue-${m}`]);
    const allowed = await gatewayOn(() => routeAsync({
      route: `/api/v1/catalogue-${m}`, clientName: `New system ${m}`, token: `ext-${m}`, storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    const elsewhere = await gatewayOn(() => routeAsync({
      route: '/api/v1/somewhere-else', clientName: `New system ${m}`, token: `ext-${m}`, storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(elsewhere.ok, false, 'it can call only the routes assigned to it');
    assert.equal(elsewhere.status, 404);
    // and only within the scopes of its API client (BR-INT-002)
    const outside = await callAsync({
      token: `ext-${m}`, resource: 'orders', storeId: 1,
    });
    assert.equal(outside.status, 403);
  });

  test('AC-INT-002-02-01', async () => {
    const m = mark();
    await saveEndpointAsync({
      route: `/api/v1/health-${m}`, method: 'GET', credential: `secret-${m}`, customer: await adminAsync(), storeId: 1,
    });
    await endpointHealthAsync({ route: `/api/v1/health-${m}`, health: 'down', storeId: 1 });
    const view = await consoleAsync({ customer: await adminAsync(), storeId: 1 });
    assert.equal(view.ok, true, JSON.stringify(view).slice(0, 200));
    const row = view.endpoints.find((e) => e.route === `/api/v1/health-${m}`);
    assert.ok(row, 'the endpoint is listed');
    assert.equal(row.credentialStatus, 'stored', 'with its credential status');
    assert.equal(row.health, 'down', 'and its health status');
    assert.ok(row.lastErrorOnUtc, 'with the last error time');
  });

  test('AC-INT-002-02-02', async () => {
    const m = mark();
    const saved = await saveEndpointAsync({
      route: `/api/v1/masked-${m}`, method: 'GET', credential: `very-secret-${m}`, customer: await adminAsync(), storeId: 1,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    assert.equal(saved.endpoint.credential, '[kept secret]', 'the credential is shown masked');
    assert.equal(saved.credentialMasked, true);
    assert.match(saved.heldIn, /gateway secret store/);
    assert.equal(saved.writtenToPack, false);
    assert.equal(saved.rule, 'CFG-01');
    const audit = await auditTrailAsync({ event: 'AUD-INT-004' });
    assert.equal(
      JSON.stringify(audit).includes(`very-secret-${m}`),
      false,
      'and never appears in the audit trail',
    );

    // CFG-01: a pack that carries an INT credential is refused and nothing is written
    const problems = await runPackValidatorsAsync({
      id: 'probe', layer: 'client', settings: { 'int.connector.credentials': 'nope' },
    }, {});
    assert.ok(problems.some((p) => p.severity === 'refused'), JSON.stringify(problems).slice(0, 300));
    const refused = validatePack({
      id: 'probe2', layer: 'client', settings: { 'int.webhook.secret': 'nope' },
    }, { root: ROOT });
    assert.ok(
      refused.some((p) => p.severity === 'refused' && p.key === 'int.webhook.secret'),
      JSON.stringify(refused).slice(0, 300),
    );
  });

  test('AC-INT-002-03-01', async () => {
    const m = mark();
    await saveEndpointAsync({
      route: `/api/v1/allowed-${m}`, method: 'GET', allowedClients: [`Allowed ${m}`], customer: await adminAsync(), storeId: 1,
    });
    const refused = await gatewayOn(() => routeAsync({
      route: `/api/v1/allowed-${m}`, clientName: `Not allowed ${m}`, token: 'a-token', storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 403);
    assert.equal(refused.reachedPlatform, false, 'the gateway rejects it before it reaches the shop');
    const allowed = await gatewayOn(() => routeAsync({
      route: `/api/v1/allowed-${m}`, clientName: `Allowed ${m}`, token: 'a-token', storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
  });

  test('AC-INT-002-03-02', async () => {
    const m = mark();
    await saveEndpointAsync({
      route: `/api/v1/limited-${m}`, method: 'GET', rateLimit: 2, windowSeconds: 60, customer: await adminAsync(), storeId: 1,
    });
    await gatewayOn(() => routeAsync({
      route: `/api/v1/limited-${m}`, clientName: `Busy ${m}`, token: 't', storeId: 1, mocks: mockRegistry,
    }));
    await gatewayOn(() => routeAsync({
      route: `/api/v1/limited-${m}`, clientName: `Busy ${m}`, token: 't', storeId: 1, mocks: mockRegistry,
    }));
    const third = await gatewayOn(() => routeAsync({
      route: `/api/v1/limited-${m}`, clientName: `Busy ${m}`, token: 't', storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(third.ok, false);
    assert.equal(third.status, 429, 'further calls in the window are rejected');
    assert.equal(third.limit, 2);

    // a throttling rule delays instead of rejecting
    await saveEndpointAsync({
      route: `/api/v1/throttled-${m}`, method: 'GET', rateLimit: 1, windowSeconds: 60, throttleDelayMs: 250, customer: await adminAsync(), storeId: 1,
    });
    await gatewayOn(() => routeAsync({
      route: `/api/v1/throttled-${m}`, clientName: `Slow ${m}`, token: 't', storeId: 1, mocks: mockRegistry,
    }));
    const delayed = await gatewayOn(() => routeAsync({
      route: `/api/v1/throttled-${m}`, clientName: `Slow ${m}`, token: 't', storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(delayed.throttled, true, 'as the rule states');
    assert.equal(delayed.delayedMs, 250);
  });

  test('AC-INT-002-03-03', async () => {
    const m = mark();
    await saveEndpointAsync({
      route: `/api/v1/abuse-${m}`, method: 'GET', customer: await adminAsync(), storeId: 1,
    });
    const quiet = await abuseCheckAsync({ clientName: `Abusive ${m}`, storeId: 1 });
    await withSettingsAsync({
      'int.gateway.abusefailurethreshold': undefined, 'int.gateway.abuseblockminutes': undefined,
    }, async () => {
      const none = await abuseCheckAsync({ clientName: `Abusive ${m}`, storeId: 1 });
      assert.equal(none.blocked, false);
      assert.equal(none.thresholdStated, false, 'the threshold is not stated in source');
    });
    assert.ok(quiet !== null);

    const blocked = await withSettingsAsync({
      'int.gateway.abusefailurethreshold': 2,
      'int.gateway.abuseblockminutes': 30,
      'int.gateway.enabled': true,
      'int.health.alertrecipients': ['ops@example.com'],
    }, async () => {
      // two authentication failures from the one client
      for (let i = 0; i < 2; i += 1) {
        await routeAsync({
          route: `/api/v1/abuse-${m}`, clientName: `Abusive ${m}`, token: 'invalid', storeId: 1, mocks: mockRegistry,
        });
      }
      return routeAsync({
        route: `/api/v1/abuse-${m}`, clientName: `Abusive ${m}`, token: 'a-token', storeId: 1, mocks: mockRegistry,
      });
    });
    assert.equal(blocked.blocked, true, JSON.stringify(blocked).slice(0, 300));
    assert.ok(blocked.untilUtc, 'the client is blocked for the configured period');
    const notices = await deliveriesAsync({ event: 'Int.Core.HealthAlert' });
    assert.ok(notices.length >= 1, 'and an alert is sent to the configured recipients');
  });

  test('AC-INT-002-04-01', async () => {
    const m = mark();
    const portal = await developerPortalAsync({ storeId: 1 });
    assert.equal(portal.ok, true);
    assert.ok(portal.published.some((v) => v.version === 'v1'), 'the reference of each published version');
    assert.ok(portal.published.every((v) => v.openApi), 'generated from its OpenAPI definition');
    assert.match(portal.generatedFrom, /OpenAPI definition/);

    const request = await requestCredentialAsync({
      partner: `Partner dev ${m}`, contactEmail: `dev-${m}@example.com`, scopes: ['products.read'], storeId: 1,
    });
    assert.equal(request.ok, true, JSON.stringify(request).slice(0, 200));
    assert.equal(request.state, 'PendingApproval', 'the developer requests credentials');
    const denied = await approveCredentialRequestAsync({ id: request.request.id, customer: await catalogueAsync(), storeId: 1 });
    assert.equal(denied.denied, true);
    const approved = await approveCredentialRequestAsync({ id: request.request.id, customer: await adminAsync(), storeId: 1 });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 200));
    assert.equal(approved.request.status, 'Approved', 'which an administrator approves');
    assert.ok(approved.client, 'and an API client is created');

    const outside = await requestCredentialAsync({
      partner: `Bad dev ${m}`, contactEmail: `dev2-${m}@example.com`, scopes: ['everything'], storeId: 1,
    });
    assert.equal(outside.ok, false);
    assert.equal(outside.rule, 'BR-INT-006');
  });

  test('AC-INT-002-05-01', async () => {
    const m = mark();
    await saveConnectedSystemAsync({
      systemName: `Registry system ${m}`,
      owner: 'Malawi Post IT',
      interfaceVersion: '1.0',
      testEndpoint: 'https://test.example/api',
      productionEndpoint: 'https://live.example/api',
      customer: await adminAsync(),
      storeId: 1,
    });
    const first = await connectedSystemsAsync({ customer: await adminAsync() });
    const row = first.systems.find((s) => s.systemName === `Registry system ${m}`);
    assert.ok(row, 'the entry is in the registry');
    assert.equal(row.owner, 'Malawi Post IT', 'with its owner');
    assert.equal(row.interfaceVersion, '1.0', 'its interface version');
    assert.equal(row.testEndpoint, 'https://test.example/api', 'its test endpoint');
    assert.equal(row.productionEndpoint, 'https://live.example/api', 'and its production endpoint');

    const changed = await saveConnectedSystemAsync({
      systemName: `Registry system ${m}`,
      owner: 'Malawi Post IT',
      interfaceVersion: '2.0',
      testEndpoint: 'https://test2.example/api',
      productionEndpoint: 'https://live.example/api',
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(changed.historyKept, 1, 'a change of version or endpoint is kept as history');
    assert.equal(changed.system.history[0].interfaceVersion, '1.0');
  });

  test('AC-INT-002-06-01', async () => {
    const m = mark();
    await saveMappingAsync({
      route: `/partner/${m}/orders`,
      format: 'CSV',
      fields: [
        { from: 'ref', to: 'reference', required: true },
        { from: 'amt', to: 'amount', required: true },
      ],
      customer: await adminAsync(),
      storeId: 1,
    });
    const converted = await convertInboundAsync({
      route: `/partner/${m}/orders`,
      format: 'CSV',
      payload: 'ref,amt\nORD-1,100\nORD-2,\n',
      storeId: 1,
    });
    assert.equal(converted.ok, true, JSON.stringify(converted).slice(0, 300));
    assert.deepEqual(converted.json, [{ reference: 'ORD-1', amount: '100' }], 'the API receives the mapped JSON');
    assert.equal(converted.returnedToPartner.length, 1, 'a row that cannot be mapped is returned');
    assert.equal(converted.returnedToPartner[0].failingField, 'amt', 'with the failing field');
  });

  test('AC-INT-002-06-02', async () => {
    const m = mark();
    await saveMappingAsync({
      route: `/partner/${m}/xml`,
      format: 'XML',
      fields: [
        { from: 'Reference', to: 'reference', required: true },
        { from: 'Amount', to: 'amount', required: true },
      ],
      customer: await adminAsync(),
      storeId: 1,
    });
    const converted = await convertInboundAsync({
      route: `/partner/${m}/xml`,
      format: 'XML',
      payload: '<Order><Reference>ORD-7</Reference><Amount>250</Amount></Order>',
      storeId: 1,
    });
    assert.equal(converted.ok, true, JSON.stringify(converted).slice(0, 300));
    assert.deepEqual(converted.json, { reference: 'ORD-7', amount: '250' }, 'the API receives the mapped JSON');
    assert.equal(converted.responseConvertedBackTo, 'XML');
    const back = convertOutbound({ json: converted.json, root: 'Order' });
    assert.match(back, /<reference>ORD-7<\/reference>/, 'and the response is converted back to XML');
  });

  test('AC-INT-002-07-01', async () => {
    const m = mark();
    await saveEndpointAsync({
      route: `/sandbox/${m}/orders`, method: 'GET', sandbox: true, customer: await adminAsync(), storeId: 1,
    });
    const answer = await gatewayOn(() => sandboxAsync({
      route: `/sandbox/${m}/orders`, clientName: `Sandbox partner ${m}`, token: 'a-token', storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 300));
    assert.match(answer.answeredBy, /sandbox/);
    assert.equal(answer.productionDataRead, false, 'no production data is read');
    assert.equal(answer.productionDataChanged, false, 'or changed');
    assert.equal(answer.reachedPlatform, false);
  });

  test('AC-INT-002-08-01', async () => {
    const m = mark();
    await saveEndpointAsync({
      route: `/api/v1/token-${m}`, method: 'GET', customer: await adminAsync(), storeId: 1,
    });
    for (const token of ['invalid', 'expired']) {
      const refused = await gatewayOn(() => routeAsync({
        route: `/api/v1/token-${m}`, clientName: `Partner ${m}`, token, storeId: 1, mocks: mockRegistry,
      }));
      assert.equal(refused.ok, false, token);
      assert.equal(refused.status, 401);
      assert.equal(refused.reachedPlatform, false, 'the gateway rejects it before it reaches the shop');
    }
    const good = await gatewayOn(() => routeAsync({
      route: `/api/v1/token-${m}`, clientName: `Partner ${m}`, token: 'a-valid-token', storeId: 1, mocks: mockRegistry,
    }));
    assert.equal(good.ok, true, JSON.stringify(good).slice(0, 200));
  });
});

/* ============================ PRD-INT-009 the government framework ==================== */

describe('PRD-INT-009 the government system connector framework', () => {
  const regulatorAsync = async (isActive = true) => saveConnectorAsync({
    systemName: 'Regulator.Generic',
    adapterType: 'Government',
    environment: 'Test',
    endpointUrl: 'https://regulator.example/api',
    credentials: 'regulator-secret',
    isActive,
    system: true,
    storeId: 1,
  });

  test('AC-INT-009-01-01', async () => {
    const m = mark();
    await regulatorAsync();
    const prepared = await prepareSubmissionAsync({
      systemName: 'Regulator.Generic',
      submissionType: 'report',
      payload: { report: `a quarterly report ${m}` },
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(prepared.ok, true, JSON.stringify(prepared).slice(0, 300));
    assert.equal(prepared.state, SUBMISSION_STATE.pendingApproval, 'SM-INT-04 PendingApproval');
    assert.equal(prepared.sent, false, 'and nothing is sent');
    assert.equal(prepared.messageKey, 'Int.SubmissionAwaitingApproval');
    assert.match(prepared.message, /waits for approval/);
    assert.equal(prepared.audit, 'AUD-INT-006');
  });

  test('AC-INT-009-01-02', async () => {
    const m = mark();
    await regulatorAsync();
    const preparer = await byEmail('config.approver@example.com');
    const prepared = await prepareSubmissionAsync({
      systemName: 'Regulator.Generic',
      submissionType: 'complaint escalation',
      payload: { complaint: `a complaint ${m}` },
      customer: preparer,
      storeId: 1,
    });
    const approved = await decideSubmissionAsync({
      id: prepared.submission.id, decision: 'approve', customer: await adminAsync(), storeId: 1,
    });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    assert.equal(approved.secondPerson, true);
    assert.equal(approved.sent, true, 'it is sent through the connector');
    assert.ok(approved.reference, 'and the response is stored');
    assert.equal(approved.state, SUBMISSION_STATE.sent);
    assert.equal(approved.audit, 'AUD-INT-006');
    const audit = await auditTrailAsync({ event: 'AUD-INT-006' });
    assert.ok(audit.some((e) => Number(e.entityId) === Number(prepared.submission.id)
      && String(e.note ?? '').includes('approved')), 'the approval is audited');

    const answered = await recordResponseAsync({
      id: prepared.submission.id, outcome: SUBMISSION_STATE.acknowledged, response: 'received', storeId: 1,
    });
    assert.equal(answered.state, SUBMISSION_STATE.acknowledged, 'SM-INT-04 Acknowledged');
  });

  test('AC-INT-009-01-03', async () => {
    const m = mark();
    await regulatorAsync();
    const admin = await adminAsync();
    const prepared = await prepareSubmissionAsync({
      systemName: 'Regulator.Generic',
      submissionType: 'report',
      payload: { report: `own ${m}` },
      customer: admin,
      storeId: 1,
    });
    const refused = await decideSubmissionAsync({
      id: prepared.submission.id, decision: 'approve', customer: admin, storeId: 1,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.rule, 'BR-INT-040');
    assert.equal(refused.messageKey, 'Int.CannotApproveOwn');
    assert.match(refused.message, /cannot approve a submission you prepared/);
    assert.equal(refused.sent, false);
    assert.equal(refused.nothingChanged, true);
    const still = await repository('GovSubmission').getByIdAsync(prepared.submission.id);
    assert.equal(still.status, SUBMISSION_STATE.pendingApproval);
  });

  test('AC-INT-009-01-04', async () => {
    const m = mark();
    await regulatorAsync();
    const preparer = await byEmail('config.approver@example.com');
    const prepared = await prepareSubmissionAsync({
      systemName: 'Regulator.Generic',
      submissionType: 'report',
      payload: { report: `to decline ${m}` },
      customer: preparer,
      storeId: 1,
    });
    const noReason = await decideSubmissionAsync({
      id: prepared.submission.id, decision: 'decline', customer: await adminAsync(), storeId: 1,
    });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.messageKey, 'Int.ReasonRequired');

    const declined = await decideSubmissionAsync({
      id: prepared.submission.id,
      decision: 'decline',
      reason: 'the figures need checking first',
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(declined.ok, true, JSON.stringify(declined).slice(0, 200));
    assert.equal(declined.state, SUBMISSION_STATE.declined);
    assert.equal(declined.sent, false, 'it is not sent');
    assert.equal(declined.reasonRecorded, 'the figures need checking first', 'and the reason is recorded');
    const sentAnyway = await sendSubmissionAsync({ id: prepared.submission.id, storeId: 1 });
    assert.equal(sentAnyway.ok, false, 'only an approved submission is sent');
    assert.equal(sentAnyway.rule, 'SM-INT-04');
  });

  test('AC-INT-009-02-01', async () => {
    const m = mark();
    await regulatorAsync();
    // a new government-system adapter implements IC-INT-05 and is installed as a plugin
    const [contract] = providers('IC-INT-05');
    assert.ok(contract, 'IC-INT-05 is registered');
    assert.equal(contract.feature, 'PRD-INT-009');
    const { registerAdapter, adapterRegister } = await import('../../packages/server/src/plugins/product-int/services/connectors.js');
    registerAdapter({
      systemName: `NewGov.${m}`,
      adapterType: 'Government',
      contract: 'IC-INT-05',
      owner: `a new plugin ${m}`,
      operations: ['Submit', 'GetStatus'],
      fn: async ({ operation }) => (operation === 'Submit'
        ? { ok: true, status: 'Sent', reference: `NEW-${m}`, response: 'received' }
        : { ok: true, status: 'Acknowledged' }),
    });
    await saveConnectorAsync({
      systemName: `NewGov.${m}`,
      adapterType: 'Government',
      endpointUrl: 'https://newgov.example/api',
      isActive: true,
      system: true,
      storeId: 1,
    });
    const listed = await connectorsAsync({ customer: await adminAsync() });
    assert.ok(listed.some((c) => c.systemName === `NewGov.${m}`), 'it appears in the connector list');
    assert.ok(adapterRegister().some((a) => a.systemName === `NewGov.${m}`));

    const preparer = await byEmail('config.approver@example.com');
    const prepared = await prepareSubmissionAsync({
      systemName: `NewGov.${m}`, submissionType: 'report', payload: { r: 1 }, customer: preparer, storeId: 1,
    });
    assert.equal(prepared.state, SUBMISSION_STATE.pendingApproval, 'the same approval');
    const approved = await decideSubmissionAsync({
      id: prepared.submission.id, decision: 'approve', customer: await adminAsync(), storeId: 1,
    });
    assert.equal(approved.sent, true);
    assert.equal(approved.reference, `NEW-${m}`, 'the same retry and audit, with no change to the framework');
  });

  test('AC-INT-PERM-12', async () => {
    const m = mark();
    await regulatorAsync();
    const preparer = await byEmail('config.approver@example.com');
    const prepared = await prepareSubmissionAsync({
      systemName: 'Regulator.Generic', submissionType: 'report', payload: { r: m }, customer: preparer, storeId: 1,
    });
    const refused = await decideSubmissionAsync({
      id: prepared.submission.id, decision: 'approve', customer: await catalogueAsync(), storeId: 1,
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Integrations.Core.GovSubmissions.Approve');
    const still = await repository('GovSubmission').getByIdAsync(prepared.submission.id);
    assert.equal(still.status, SUBMISSION_STATE.pendingApproval, 'and nothing changed');
    const allowed = await decideSubmissionAsync({
      id: prepared.submission.id, decision: 'approve', customer: await adminAsync(), storeId: 1,
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    const queue = await submissionsAsync({ customer: await adminAsync() });
    assert.ok(Array.isArray(queue));
  });
});

/* ============================ PRD-INT-010 master data synchronisation ================= */

describe('PRD-INT-010 master data synchronisation', () => {
  const sourceAsync = async (isActive = true) => saveConnectorAsync({
    systemName: 'MasterData.Mpc',
    adapterType: 'MasterData',
    environment: 'Test',
    endpointUrl: 'https://masterdata.example/api',
    credentials: 'masterdata-secret',
    masterOfRecord: { Outlet: 'MasterData.Mpc', Service: 'MasterData.Mpc', Tariff: 'MasterData.Mpc' },
    isActive,
    system: true,
    storeId: 1,
  });

  test('AC-INT-010-01-01', async () => {
    const m = mark();
    await sourceAsync();
    const first = await runOutletSyncAsync({
      records: [
        {
          externalKey: `OUT-${m}-1`, name: `Lilongwe counter ${m}`, city: 'Lilongwe', latitude: -13.98, longitude: 33.78,
        },
        { externalKey: `OUT-${m}-2`, name: `Blantyre counter ${m}`, city: 'Blantyre' },
      ],
      system: true,
      storeId: 1,
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 300));
    assert.equal(first.applied.length, 2, 'each outlet is created');
    assert.match(first.applied[0].through, /IStorePickupPointService/);
    assert.equal(first.entity, 'StorePickupPoint');
    const links = await linksAsync({ entityName: 'StorePickupPoint', systemName: 'MasterData.Mpc' });
    assert.ok(links.some((l) => l.externalKey === `OUT-${m}-1`), 'linked to its external key');

    // the same key again updates rather than duplicating
    const again = await runOutletSyncAsync({
      records: [
        { externalKey: `OUT-${m}-1`, name: `Lilongwe counter renamed ${m}`, city: 'Lilongwe' },
        { externalKey: `OUT-${m}-2`, name: `Blantyre counter ${m}`, city: 'Blantyre' },
      ],
      system: true,
      storeId: 1,
    });
    assert.equal(again.applied.filter((a) => a.created).length, 0, 'nothing is created twice');
    const point = await repository('StorePickupPoint').getByIdAsync(first.applied[0].pickupPointId);
    assert.equal(point.name, `Lilongwe counter renamed ${m}`);

    // an outlet removed at the source is closed, not deleted
    const removed = await runOutletSyncAsync({
      records: [{ externalKey: `OUT-${m}-1`, name: `Lilongwe counter renamed ${m}`, city: 'Lilongwe' }],
      system: true,
      storeId: 1,
    });
    const closed = removed.closed.find((c) => c.externalKey === `OUT-${m}-2`);
    assert.ok(closed, JSON.stringify(removed.closed).slice(0, 300));
    assert.equal(closed.deleted, false);
    assert.match(closed.closedThrough, /PRD-LOG-003 outlet extension/);
    assert.ok(await repository('StorePickupPoint').getByIdAsync(closed.pickupPointId), 'the outlet still exists');
    const extension = await repository('OutletExtension')
      .getOneAsync((e) => Number(e.pickupPointId) === Number(closed.pickupPointId));
    assert.equal(extension.isFull, true, 'and is marked closed on the extension');
  });

  test('AC-INT-010-01-02', async () => {
    const m = mark();
    await sourceAsync();
    const run = await runServiceSyncAsync({
      records: [{
        externalKey: `SRV-${m}`, name: `A postal service ${m}`, price: 1500, sku: `SRV-${m}`,
      }],
      system: true,
      storeId: 1,
    });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 300));
    assert.equal(run.applied.length, 1);
    assert.match(run.applied[0].through, /IProductService/);
    assert.match(run.applied[0].through, /CAT-026/, 'as a CAT-026 service listing');
    const product = await repository('Product').getByIdAsync(run.applied[0].productId);
    assert.equal(product.productType, 'Service');
    assert.equal(product.name, `A postal service ${m}`);

    const again = await runServiceSyncAsync({
      records: [{ externalKey: `SRV-${m}`, name: `A renamed service ${m}`, price: 1600 }],
      system: true,
      storeId: 1,
    });
    assert.equal(again.applied[0].created, false, 'the same external key updates the same product');
    const updated = await repository('Product').getByIdAsync(run.applied[0].productId);
    assert.equal(updated.name, `A renamed service ${m}`);
  });

  test('AC-INT-010-01-03', async () => {
    const m = mark();
    await sourceAsync();
    const method = await repository('ShippingMethod').insertAsync({
      name: `A tariff service level ${m}`, displayOrder: 1, createdOnUtc: new Date().toISOString(),
    });
    const effectiveFromUtc = new Date(Date.now() + 86400000).toISOString();
    const run = await runTariffSyncAsync({
      records: [{
        externalKey: `TAR-${m}`,
        shippingMethodId: method.id,
        effectiveFromUtc,
        basis: 'zone',
        components: [{ type: 'base', amount: 500 }],
      }],
      system: true,
      storeId: 1,
    });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 300));
    assert.equal(run.applied.length, 1, JSON.stringify(run.rejected).slice(0, 300));
    assert.match(run.applied[0].through, /PRD-LOG-002 fee tables/);
    assert.equal(run.applied[0].effectiveFromUtc, effectiveFromUtc, 'with its effective date');
    assert.equal(run.applied[0].ordersAlreadyPlacedKeepTheirTariff, true);
    const table = await repository('DeliveryFeeTable').getByIdAsync(run.applied[0].feeTableId);
    assert.equal(table.externalKey, `TAR-${m}`);
    assert.equal(table.effectiveFromUtc, effectiveFromUtc);
  });

  test('AC-INT-010-01-04', async () => {
    const m = mark();
    await sourceAsync();
    const run = await runOutletSyncAsync({
      records: [
        { externalKey: `GOOD-${m}`, name: `A good outlet ${m}`, city: 'Lilongwe' },
        { externalKey: `BAD-${m}` },
        { name: `No key ${m}` },
      ],
      closeMissing: false,
      system: true,
      storeId: 1,
    });
    assert.equal(run.applied.length, 1, 'the others are applied');
    assert.equal(run.rejected.length, 2, 'the records that fail validation are not');
    assert.match(run.rejected[0].reason, /name is missing/, 'with the reason');
    const reported = await rejectionsAsync({ systemName: 'MasterData.Mpc' });
    assert.ok(reported.some((r) => r.externalKey === `BAD-${m}`));
    const logged = (await messagesAsync({ channel: 'MasterData.Mpc' }))
      .filter((x) => x.messageType === 'outlet.rejected');
    assert.ok(logged.length >= 2, 'and reported in the INT-004 message log');
  });

  test('AC-INT-010-01-05', async () => {
    const m = mark();
    await saveConnectorAsync({
      systemName: 'MasterData.Mpc',
      adapterType: 'MasterData',
      endpointUrl: 'https://masterdata.example/api',
      masterOfRecord: { Outlet: 'platform' },
      isActive: true,
      system: true,
      storeId: 1,
    });
    const master = await masterOfRecordAsync({ systemName: 'MasterData.Mpc', entityName: 'Outlet', storeId: 1 });
    assert.equal(master.platformIsMaster, true);
    const pushed = await pushPlatformChangeAsync({
      entityName: 'Outlet', entityId: 7, values: { name: `A platform change ${m}` }, storeId: 1,
    });
    assert.equal(pushed.sent, true, 'the change is sent to the client system');
    assert.equal(pushed.overwrittenBySync, false, 'and the sync task does not overwrite it');
    assert.equal(pushed.rule, 'BR-INT-020');

    await saveConnectorAsync({
      systemName: 'MasterData.Mpc',
      adapterType: 'MasterData',
      masterOfRecord: { Outlet: 'MasterData.Mpc' },
      isActive: true,
      system: true,
      storeId: 1,
    });
    const notMine = await pushPlatformChangeAsync({
      entityName: 'Outlet', entityId: 7, values: { name: 'nope' }, storeId: 1,
    });
    assert.equal(notMine.sent, false, 'a field mastered elsewhere is not sent');
    assert.equal(notMine.rule, 'BR-INT-020');

    const task = await runMasterDataTaskAsync({ storeId: 1, outlets: [], services: [], tariffs: [] });
    assert.equal(task.ok, true);
    assert.match(task.intervalSetting, /ScheduleTask.Seconds/);
    assert.ok(task.notStatedInSource.length >= 1, 'the sources and the interval are not stated in source');
  });
});

/* ================================ PRD-INT-011 plugin extensibility ==================== */

describe('PRD-INT-011 plugin extensibility', () => {
  test('AC-INT-011-01-01', async () => {
    const m = mark();
    const installed = await installPluginAsync({
      descriptor: {
        systemName: `Product.Test${m}`,
        area: 'TST',
        group: 'Product',
        supportedVersions: ['5.00'],
      },
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(installed.ok, true, JSON.stringify(installed).slice(0, 300));
    assert.equal(installed.loaded, true, 'its functions are available');
    assert.equal(installed.targetFramework, 'net10.0');
    assert.equal(installed.coreFilesChanged, 0, 'and no nopCommerce core file has changed');
    assert.equal(installed.coreUnchanged, true);
    const listed = await pluginsAsync({ root: ROOT, customer: await adminAsync() });
    assert.ok(listed.installed.some((p) => p.systemName === `Product.Test${m}`));
    assert.equal(listed.currentVersion, PLATFORM_VERSION);
    assert.equal(listed.descriptors.length, 24, 'the 24 area plugins are described');
    assert.ok(listed.descriptors.every((d) => d.compatible), 'each built for 5.00');
  });

  test('AC-INT-011-01-02', async () => {
    const m = mark();
    const refused = await installPluginAsync({
      descriptor: {
        systemName: `Product.Old${m}`, area: 'OLD', supportedVersions: ['4.90'],
      },
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.loaded, false, 'the plugin is not loaded');
    assert.equal(refused.reported, 'NotCompatibleWithCurrentVersion', 'and is reported as incompatible');
    assert.equal(refused.currentVersion, '5.00');
    const listed = await pluginsAsync({ root: ROOT, customer: await adminAsync() });
    assert.ok(listed.notCompatible.some((p) => p.systemName === `Product.Old${m}`));
  });

  test('AC-INT-011-01-03', async () => {
    const points = await extensionPointsAsync({ root: ROOT });
    assert.equal(points.ok, true);
    const names = points.points.map((p) => p.point);
    for (const point of ['widget zones', 'event consumers', 'scheduled tasks', 'service replacement']) {
      assert.ok(names.includes(point), `${point} is an extension point`);
    }
    assert.ok(points.points.find((p) => p.point === 'event consumers').used, 'consumers are in use');
    const replacement = points.points.find((p) => p.point === 'service replacement');
    assert.ok(replacement.used, 'and a replaced service is registered');
    assert.match(replacement.register, /DI-override register/);
    assert.equal(points.minimumStartupOrder, MIN_STARTUP_ORDER);
    // principle 7 asks for the register entry; the one plugin that starts earlier is SEC, whose
    // IRepository<> decorator has to wrap before the rest, and the register records it
    assert.ok(
      points.pluginsBelowMinimumOrder.every((p) => p.recordedInOverrideRegister),
      JSON.stringify(points.pluginsBelowMinimumOrder).slice(0, 300),
    );
    assert.equal(points.everyOverrideRecorded, true, 'and every override names its feature');
  });

  test('AC-INT-011-02-01', async () => {
    const limited = {
      systemName: 'Product.Limited',
      limitedToStores: [1],
      limitedToCustomerRoles: ['Registered'],
    };
    const inStoreWithRole = activeFor({ descriptor: limited, storeId: 1, roles: ['Registered'] });
    assert.equal(inStoreWithRole.active, true);
    const otherStore = activeFor({ descriptor: limited, storeId: 2, roles: ['Registered'] });
    assert.equal(otherStore.active, false, 'a customer of another store');
    assert.equal(otherStore.storeOk, false);
    const withoutRole = activeFor({ descriptor: limited, storeId: 1, roles: ['Guests'] });
    assert.equal(withoutRole.active, false, 'or without the role');
    assert.equal(withoutRole.roleOk, false);
    const unlimited = activeFor({ descriptor: { systemName: 'Product.Open' }, storeId: 9, roles: [] });
    assert.equal(unlimited.active, true, 'with no limits it is active everywhere');
  });

  test('AC-INT-011-02-02', async () => {
    const catalogue = await keyCatalogueAsync();
    assert.equal(catalogue.ok, true);
    assert.equal(catalogue.keys.length, INT_KEY_CATALOGUE.length);
    assert.ok(catalogue.keys.every((k) => k.key && k.type && k.layer && k.secret !== undefined),
      'every key with type, layer and secret flag');
    assert.ok(catalogue.keys.every((k) => k.default === null), 'and no hidden default');
    assert.ok(catalogue.declared, 'the catalogue is declared to pack validation');
    assert.ok(declaredSettingKeys().some((d) => d.owner === 'Product.INT'));

    // the catalogue is what the pack chain checks, so the chain validators are asked
    const unknown = await runPackValidatorsAsync({
      id: 'probe-unknown', layer: 'client', settings: { 'int.not.in.the.catalogue': 1 },
    }, {});
    assert.ok(
      unknown.some((p) => p.severity === 'refused' && p.key === 'int.not.in.the.catalogue'),
      JSON.stringify(unknown).slice(0, 300),
    );
    const secret = await runPackValidatorsAsync({
      id: 'probe-secret', layer: 'client', settings: { 'int.api.clientsecret': 'nope' },
    }, {});
    assert.ok(
      secret.some((p) => p.severity === 'refused' && p.key === 'int.api.clientsecret'),
      JSON.stringify(secret).slice(0, 300),
    );
    const alsoSecret = validatePack({
      id: 'probe-secret-2', layer: 'client', settings: { 'int.api.clientsecret': 'nope' },
    }, { root: ROOT });
    assert.ok(
      alsoSecret.some((p) => p.severity === 'refused' && p.key === 'int.api.clientsecret'),
      'and the declared secret keys refuse it in validatePack too',
    );
    const good = await runPackValidatorsAsync({
      id: 'probe-good', layer: 'client', settings: { 'int.api.pagesize': 25 },
    }, {});
    assert.equal(
      good.some((p) => p.severity === 'refused' && p.key === 'int.api.pagesize'),
      false,
      'a catalogue key is accepted',
    );
  });

  test('AC-INT-011-03-01', async () => {
    const m = mark();
    const { registerAdapter } = await import('../../packages/server/src/plugins/product-int/services/connectors.js');
    registerAdapter({
      systemName: `NewESystem.${m}`,
      adapterType: 'Government',
      contract: 'IC-INT-05',
      owner: `a new e-system plugin ${m}`,
      operations: ['Submit', 'GetStatus'],
      fn: async () => ({ ok: true, status: 'Sent', reference: `ES-${m}` }),
    });
    await saveConnectorAsync({
      systemName: `NewESystem.${m}`,
      adapterType: 'Government',
      endpointUrl: 'https://esystem.example/api',
      isActive: true,
      system: true,
      storeId: 1,
    });
    const view = await connectorPluginsAsync();
    assert.ok(view.adapters.some((a) => a.systemName === `NewESystem.${m}`), 'it appears in the connector list');
    assert.ok(view.connectors.some((c) => c.systemName === `NewESystem.${m}`));
    assert.equal(view.frameworkChanged, false);
    assert.equal(view.otherModulesChanged, false, 'with no change to other modules');
  });

  test('AC-INT-PERM-01', async () => {
    const refused = await installPluginAsync({
      descriptor: { systemName: 'Product.Denied', supportedVersions: ['5.00'] },
      customer: await catalogueAsync(),
      storeId: 1,
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Configuration.ManagePlugins');
    const listed = await pluginsAsync({ root: ROOT, customer: await catalogueAsync() });
    assert.equal(listed.denied, true);
    const allowed = await pluginsAsync({ root: ROOT, customer: await adminAsync() });
    assert.equal(allowed.ok, true);
  });

  test('AC-INT-PERM-02', async () => {
    const refused = await scheduleTasksAsync({ customer: await catalogueAsync() });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'System.ManageScheduleTasks');
    const allowed = await scheduleTasksAsync({ customer: await adminAsync() });
    assert.equal(allowed.ok, true);
    assert.ok(allowed.tasks.length >= 6, 'the INT scheduled tasks are listed');
    assert.ok(allowed.tasks.every((t) => t.seconds === null), 'with no interval stated in source');
  });
});

/* ===================================== PRD-INT-012 punch-out ========================== */

describe('PRD-INT-012 punch-out', () => {
  const identityAsync = async (m, extra = {}) => saveIdentityAsync({
    senderIdentity: `buyer-system-${m}`,
    sharedSecret: `secret-${m}`,
    buyerOrganisation: `A buyer organisation ${m}`,
    protocol: 'cXML',
    customer: await adminAsync(),
    storeId: 1,
    ...extra,
  });

  test('AC-INT-012-01-01', async () => {
    // Withdrawn (VER-500): cXML punch-out is native in 5.00. What the prototype records is that
    // withdrawal, and the native behaviour is verified by AC-INT-012-01-05 and 01-06.
    const state = await nativeStateAsync();
    assert.equal(state.nativePlugin, 'Nop.Plugin.Misc.PunchOut (cXML)');
    assert.ok(state.withdrawnCriteria.includes('AC-INT-012-01-01'));
    assert.deepEqual(state.nativeRoutes, ['punchout/setup', 'punchout/start', 'punchout/return']);
    assert.ok(state.openItems.some((i) => i.includes('OCI')), 'OCI is not native and is an open item');
    const m = mark();
    const oci = await identityAsync(m, { protocol: 'OCI' });
    assert.equal(oci.ok, false, 'so an OCI identity is not accepted');
    assert.equal(oci.notNative, true);
    assert.equal(oci.nothingSaved, true);
  });

  test('AC-INT-012-01-02', async () => {
    // Withdrawn (VER-500): the secret is compared with the stored hash; verified by 01-05
    const m = mark();
    const saved = await identityAsync(m);
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    assert.equal(saved.secretStoredAsHash, true, 'the shared secret is kept as a hash');
    assert.equal(saved.identity.secretHash, '[hash]', 'and never read back');
    const state = await nativeStateAsync();
    assert.ok(state.withdrawnCriteria.includes('AC-INT-012-01-02'));
    const listed = await identitiesAsync();
    assert.ok(listed.every((i) => i.secretHash === '[hash]'));
  });

  test('AC-INT-012-01-03', async () => {
    // Withdrawn (VER-500): the cart returns as a cXML PunchOutOrderMessage; verified by 01-07
    const state = await nativeStateAsync();
    assert.ok(state.withdrawnCriteria.includes('AC-INT-012-01-03'));
    assert.ok(state.builtHere.some((b) => b.includes('AC-INT-012-01-04')), 'only the purchase order is built here');
    assert.equal(state.phase, 'P3');
  });

  test('AC-INT-012-01-04', async () => {
    const m = mark();
    await identityAsync(m);
    const buyer = await repository('Customer').insertAsync({
      email: `punchout-${m}@example.com`,
      firstName: 'Punch',
      lastName: 'Buyer',
      roles: ['Registered'],
      active: true,
      deleted: false,
      createdOnUtc: new Date().toISOString(),
    });
    const setup = await setupRequestAsync({
      senderIdentity: `buyer-system-${m}`,
      sharedSecret: `secret-${m}`,
      contactEmail: buyer.email,
      returnUrl: 'https://procurement.example/return',
      storeId: 1,
    });
    const cartSessionId = `punchout-cart-${m}`;
    const product = await repository('Product').insertAsync({
      name: `A punch-out product ${m}`,
      sku: `PO-${m}`,
      published: true,
      price: 300,
      createdOnUtc: new Date().toISOString(),
    });
    await repository('ShoppingCartItem').insertAsync({
      sessionId: cartSessionId,
      customerId: buyer.id,
      productId: product.id,
      quantity: 2,
      cartType: 'ShoppingCart',
      fulfilment: 'delivery',
    });
    await startSessionAsync({ sessionId: setup.session.sessionId, cartSessionId, storeId: 1 });
    await returnCartAsync({ sessionId: setup.session.sessionId, storeId: 1 });

    const unknown = await purchaseOrderAsync({ sessionId: `no-such-${m}`, poNumber: `PO-${m}`, storeId: 1 });
    assert.equal(unknown.ok, false, 'a purchase order for an unknown session is refused');
    assert.equal(unknown.orderCreated, false);

    const placed = await purchaseOrderAsync({
      sessionId: setup.session.sessionId, poNumber: `PO-${m}`, storeId: 1,
    });
    assert.match(placed.through, /IOrderProcessingService.PlaceOrderAsync/);
    assert.match(placed.through, /PRD-CHK-003 override/);
    assert.equal(placed.poNumberStored, true, 'and the PO number is stored');
    assert.equal(placed.state, SESSION_STATE.ordered);
    const session = await repository('PunchOutSession').getByIdAsync(setup.session.id);
    assert.equal(session.poNumber, `PO-${m}`);

    // a session that has expired refuses a later purchase order
    const expired = await identityAsync(`${m}x`);
    assert.equal(expired.ok, true);
    const other = await setupRequestAsync({
      senderIdentity: `buyer-system-${m}x`, sharedSecret: `secret-${m}x`, contactEmail: buyer.email, storeId: 1,
    });
    await repository('PunchOutSession').updateAsync({
      ...await repository('PunchOutSession').getByIdAsync(other.session.id),
      status: SESSION_STATE.expired,
    });
    const refused = await purchaseOrderAsync({
      sessionId: other.session.sessionId, poNumber: `PO-${m}x`, storeId: 1,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.expired, true);
    assert.equal(refused.orderCreated, false);
  });

  test('AC-INT-012-01-05', async () => {
    const m = mark();
    await identityAsync(m);
    const wrongSecret = await setupRequestAsync({
      senderIdentity: `buyer-system-${m}`, sharedSecret: 'not-the-secret', storeId: 1,
    });
    assert.equal(wrongSecret.ok, false);
    assert.match(wrongSecret.cxml, /Status code="401"/, 'a cXML error response is returned');
    assert.equal(wrongSecret.sessionStarted, false, 'and no session starts');
    assert.equal(wrongSecret.logged, true, 'the attempt is written to the punch-out log');

    const wrongIdentity = await setupRequestAsync({
      senderIdentity: `unknown-${m}`, sharedSecret: `secret-${m}`, storeId: 1,
    });
    assert.equal(wrongIdentity.ok, false);
    assert.equal(wrongIdentity.sessionStarted, false);
    const log = await punchOutLogAsync();
    assert.ok(log.some((l) => l.senderIdentity === `unknown-${m}` && l.outcome === 'rejected'));
    assert.equal((await sessionsAsync({ senderIdentity: `unknown-${m}` })).length, 0);
  });

  test('AC-INT-012-01-06', async () => {
    const m = mark();
    await identityAsync(m);
    const setup = await setupRequestAsync({
      senderIdentity: `buyer-system-${m}`,
      sharedSecret: `secret-${m}`,
      contactEmail: `new-punchout-${m}@example.com`,
      returnUrl: 'https://procurement.example/return',
      buyerCookie: `cookie-${m}`,
      storeId: 1,
    });
    assert.equal(setup.ok, true, JSON.stringify(setup).slice(0, 300));
    assert.equal(setup.session.buyerCookie, `cookie-${m}`, 'the session carries the buyer cookie');
    assert.equal(setup.session.returnUrl, 'https://procurement.example/return', 'and the return URL');
    assert.match(setup.startUrl, /punchout\/start/);

    const started = await startSessionAsync({ sessionId: setup.session.sessionId, storeId: 1 });
    assert.equal(started.ok, true, JSON.stringify(started).slice(0, 300));
    assert.equal(started.signedIn, true, 'the customer is signed in');
    assert.equal(started.customerCreated, true, 'created when missing');
    assert.equal(started.punchOutMode, true, 'and the storefront opens in punch-out mode');

    // a restricted role may not punch out
    const restricted = await saveIdentityAsync({
      senderIdentity: `restricted-${m}`,
      sharedSecret: `secret-${m}`,
      protocol: 'cXML',
      restrictedCustomerRoles: ['Registered'],
      customer: await adminAsync(),
      storeId: 1,
    });
    assert.equal(restricted.ok, true);
    const blockedSetup = await setupRequestAsync({
      senderIdentity: `restricted-${m}`, sharedSecret: `secret-${m}`, contactEmail: `new-punchout-${m}@example.com`, storeId: 1,
    });
    const blocked = await startSessionAsync({ sessionId: blockedSetup.session.sessionId, storeId: 1 });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.restrictedRole, true);
    assert.match(blocked.setting, /PunchOutSettings.RestrictedCustomerRoleIds/);
  });

  test('AC-INT-012-01-07', async () => {
    const m = mark();
    await identityAsync(m);
    const buyer = await repository('Customer').insertAsync({
      email: `cart-punchout-${m}@example.com`,
      firstName: 'Cart',
      lastName: 'Buyer',
      roles: ['Registered'],
      active: true,
      deleted: false,
      createdOnUtc: new Date().toISOString(),
    });
    const setup = await setupRequestAsync({
      senderIdentity: `buyer-system-${m}`,
      sharedSecret: `secret-${m}`,
      contactEmail: buyer.email,
      returnUrl: 'https://procurement.example/return',
      storeId: 1,
    });
    const cartSessionId = `cart-session-${m}`;
    const product = await repository('Product').insertAsync({
      name: `A returned product ${m}`, sku: `RET-${m}`, published: true, price: 120, createdOnUtc: new Date().toISOString(),
    });
    await repository('ShoppingCartItem').insertAsync({
      sessionId: cartSessionId,
      customerId: buyer.id,
      productId: product.id,
      sku: `RET-${m}`,
      quantity: 3,
      cartType: 'ShoppingCart',
      fulfilment: 'delivery',
    });
    await startSessionAsync({ sessionId: setup.session.sessionId, cartSessionId, storeId: 1 });
    const ordersBefore = (await repository('Order').getAllAsync(() => true)).length;
    const returned = await withSettingsAsync(
      { 'int.punchout.unitofmeasurecode': 'EA' },
      () => returnCartAsync({ sessionId: setup.session.sessionId, storeId: 1 }),
    );
    assert.equal(returned.ok, true, JSON.stringify(returned).slice(0, 300));
    assert.equal(returned.postedTo, 'https://procurement.example/return', 'the cart is sent to the return URL');
    assert.match(returned.cxml, /PunchOutOrderMessage/, 'as a cXML PunchOutOrderMessage');
    assert.match(returned.cxml, /<UnitOfMeasure>EA<\/UnitOfMeasure>/, 'with the configured unit of measure');
    assert.match(returned.cxml, /quantity="3"/);
    assert.equal(returned.sessionCleared, true, 'the session data is cleared');
    assert.equal(returned.orderCreated, false, 'and no order is created');
    assert.equal((await repository('Order').getAllAsync(() => true)).length, ordersBefore);
    assert.equal(returned.state, SESSION_STATE.cartReturned);
  });
});

/* ======================================= PRD-INT-013 MANEPS =========================== */

describe('PRD-INT-013 the MANEPS adapter', () => {
  test('AC-INT-013-01-01', async () => {
    // held by MG-09: built on INT-009 and using its rules, the data is not stated
    const state = await manepsAsync({ storeId: 1 });
    assert.equal(state.builtOn, 'PRD-INT-009');
    assert.equal(state.adapterInstalled, true, 'the adapter is installed on the framework');
    for (const rule of ['approval (BR-INT-040)', 'retry (INT-004)', 'audit (AUD-INT-006)']) {
      assert.ok(state.usesFrameworkRules.includes(rule), rule);
    }
    assert.equal(state.heldBy, 'MG-09');
    assert.match(state.label, /decision MG-09 pending/);
    assert.ok(state.notStatedInSource.length >= 1);
  });

  test('AC-INT-013-01-02', async () => {
    const m = mark();
    await saveConnectorAsync({
      systemName: 'MANEPS',
      adapterType: 'MANEPS',
      environment: 'Test',
      endpointUrl: 'https://maneps.example/api',
      isActive: true,
      system: true,
      storeId: 1,
    });
    const state = await manepsAsync({ storeId: 1 });
    assert.equal(state.configured, false, 'the adapter shows as not configured');
    assert.equal(state.sends, false, 'and sends nothing');

    const preparer = await byEmail('config.approver@example.com');
    const prepared = await prepareSubmissionAsync({
      systemName: 'MANEPS', submissionType: 'report', payload: { r: m }, customer: preparer, storeId: 1,
    });
    assert.equal(prepared.ok, true, JSON.stringify(prepared).slice(0, 200));
    const decided = await decideSubmissionAsync({
      id: prepared.submission.id, decision: 'approve', customer: await adminAsync(), storeId: 1,
    });
    assert.equal(decided.sent, false, 'no data is sent to MANEPS');
    const row = await repository('GovSubmission').getByIdAsync(prepared.submission.id);
    assert.equal(row.status, SUBMISSION_STATE.approved, 'the submission stays approved and unsent');
    assert.equal(row.reference, null);
  });
});
