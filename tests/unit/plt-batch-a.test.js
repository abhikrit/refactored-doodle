// PRD-PLT-001 Client instance provisioning, PRD-PLT-002 Client data isolation,
// PRD-PLT-007 Custom domain and SSL, PRD-PLT-008 Email sender identity,
// PRD-PLT-014 Instance health and SLA monitoring, PRD-PLT-016 Backup and disaster recovery,
// and AC-PLT-018-01-02 (the admin-view core modification).
//
// One test per acceptance criterion, named by the AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { mockRegistry } from '../../packages/mocks/src/index.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const provision = (body) => api.post('/api/platform/instances/provision', body, SESSIONS.admin);
const status = (body) => api.post('/api/platform/instances/status', body, SESSIONS.admin);

/** A client provisioned and taken all the way to a live instance that may go Active. */
async function readyClientAsync(clientCode) {
  await provision({ clientCode, release: 'release-5.00.1', packSet: ['global', 'KE', 'marketplace', clientCode] });
  await api.post('/api/platform/instances/uat-sign-off', {
    instanceCode: `${clientCode}-LIVE`, reference: `UAT-${clientCode}-01`, signedBy: 'client administrator',
  }, SESSIONS.admin);
  const passed = Object.fromEntries((await api.get('/api/platform/instances/checklists', SESSIONS.admin))
    .goLive.map((item) => [item.code, { result: 'passed', evidence: `${item.code}-evidence.pdf` }]));
  await api.post('/api/platform/instances/go-live-checklist', {
    instanceCode: `${clientCode}-LIVE`, results: passed,
  }, SESSIONS.admin);
  return `${clientCode}-LIVE`;
}

describe('PRD-PLT-001 provisioning and the instance lifecycle', () => {
  test('AC-PLT-001-01-01', async () => {
    // "two installations are created, live and test, each with its own database, its own
    //  App_Data/appsettings.json connection string, its own App_Data folder (plugins.json,
    //  DataProtectionKeys) and the same product release (BR-PLT-001, BR-PLT-003)"
    const denied = await api.post('/api/platform/instances/provision', {
      clientCode: 'NOPERM', release: 'release-5.00.1',
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true, 'provisioning needs Platform.Core.Instance.CreateEditDelete');
    assert.equal(denied.permission, 'Platform.Core.Instance.CreateEditDelete');

    const out = await provision({
      clientCode: 'ACME', release: 'release-5.00.1', packSet: ['global', 'KE', 'marketplace', 'ACME'],
    });
    assert.equal(out.ok, true);
    assert.equal(out.instances.length, 2, 'one live and one test installation');
    const live = out.instances.find((i) => i.role === 'Live');
    const testInstance = out.instances.find((i) => i.role === 'Test');
    assert.ok(live && testInstance, 'both roles');
    assert.equal(live.releaseVersion, testInstance.releaseVersion, 'the same product release (BR-PLT-001)');
    assert.notEqual(live.databaseName, testInstance.databaseName, 'its own database');
    assert.notEqual(live.connectionString, testInstance.connectionString, 'its own connection string');
    assert.notEqual(live.appDataPath, testInstance.appDataPath, 'its own App_Data folder');
    assert.match(live.pluginsJsonPath, /App_Data\/plugins\.json$/);
    assert.match(live.dataProtectionKeysPath, /App_Data\/DataProtectionKeys$/);
    assert.ok(out.steps.some((s) => s.step === 'create database' && s.result === 'done'));
  });

  test('AC-PLT-001-01-02', async () => {
    // "only the plugins in the release plugin folder that are not listed in
    //  InstallationConfig.DisabledPlugins are installed, then the PLT plugin applies the client
    //  pack set through the pack loader (PLT-003) and records the applied pack set"
    const disabled = await getSettingAsync('plt.installation.disabledplugins', 0, null);
    assert.deepEqual(disabled, ['Misc.AzureBlob', 'Misc.CloudflareImages'], 'the stated exclusions');

    const out = await provision({
      clientCode: 'INST', release: 'release-5.00.1', packSet: ['global', 'MW', 'postal-logistics', 'INST'],
    });
    const install = out.steps.find((s) => s.step === 'run the nopCommerce installation');
    assert.ok(install.detail.releasePlugins.includes('Misc.AzureBlob'), 'the folder holds the optional plugin');
    assert.equal(install.detail.installedPlugins.includes('Misc.AzureBlob'), false, 'but it is not installed');
    assert.equal(install.detail.installedPlugins.includes('Misc.CloudflareImages'), false);
    assert.ok(install.detail.installedPlugins.includes('Product.PLT'));

    const apply = out.steps.find((s) => s.step === 'apply the client pack set');
    assert.deepEqual(apply.detail.appliedPackSet, ['global', 'MW', 'postal-logistics', 'INST']);
    const profile = await api.get('/api/platform/instances/INST-LIVE', SESSIONS.admin);
    assert.deepEqual(profile.appliedPackSet, ['global', 'MW', 'postal-logistics', 'INST'], 'recorded on the instance');
  });

  test('AC-PLT-001-01-03', async () => {
    // "the test instance reaches status Active first; the live instance cannot be set Active until
    //  a UAT sign-off (reference, signed by, date) is recorded on it; an attempt is refused with
    //  message Plt.InstanceNotSignedOff (BR-PLT-002)"
    const out = await provision({ clientCode: 'GATE', release: 'release-5.00.1' });
    const test1 = out.instances.find((i) => i.role === 'Test');
    assert.equal(test1.status, 'Active', 'the test instance is Active first');
    assert.equal(out.instances.find((i) => i.role === 'Live').status, 'Provisioning');

    const refused = await status({ instanceCode: 'GATE-LIVE', status: 'Active' });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Plt.InstanceNotSignedOff');
    assert.match(refused.message, /cannot be activated before UAT sign-off/i);
    assert.ok(refused.reasons.includes('no UAT sign-off is recorded'));

    const incomplete = await api.post('/api/platform/instances/uat-sign-off', {
      instanceCode: 'GATE-LIVE', reference: 'UAT-GATE-01',
    }, SESSIONS.admin);
    assert.equal(incomplete.ok, false, 'a sign-off records a reference, a person and a date');

    const signed = await api.post('/api/platform/instances/uat-sign-off', {
      instanceCode: 'GATE-LIVE', reference: 'UAT-GATE-01', signedBy: 'client administrator',
    }, SESSIONS.admin);
    assert.equal(signed.ok, true);
    assert.equal(signed.instance.uatSignOffRef, 'UAT-GATE-01');
    assert.equal(signed.instance.uatSignedBy, 'client administrator');
    assert.ok(signed.instance.uatSignedOnUtc, 'and the date');

    const stillRefused = await status({ instanceCode: 'GATE-LIVE', status: 'Active' });
    assert.equal(stillRefused.ok, false, 'the go-live checklist still gates it (BR-PLT-004)');
    assert.ok(stillRefused.reasons.some((rsn) => /checklist/.test(rsn)));
  });

  test('AC-PLT-001-01-04', async () => {
    // "the instance status becomes ProvisioningFailed, the failed step and the resources already
    //  created are reported to the platform team, and no live instance is set Active"
    const out = await provision({
      clientCode: 'FAIL', release: 'release-5.00.1', failAtStep: 'run the nopCommerce installation',
    });
    assert.equal(out.ok, false);
    assert.equal(out.status, 'ProvisioningFailed');
    assert.equal(out.failedStep, 'run the nopCommerce installation');
    assert.equal(out.report.to, 'the platform team');
    assert.ok(out.report.resourcesAlreadyCreated.length >= 1, 'the resources already created are reported');
    assert.equal(out.liveActivated, false);
    const live = out.instances.find((i) => i.role === 'Live');
    assert.equal(live.status, 'ProvisioningFailed');
    assert.equal(out.instances.some((i) => i.status === 'Active'), false, 'nothing is Active');

    const restart = await status({ instanceCode: 'FAIL-LIVE', status: 'Provisioning' });
    assert.equal(restart.ok, true, 'SM-PLT-01 allows a restart from ProvisioningFailed');
  });

  test('AC-PLT-001-01-05', async () => {
    // "it holds no production customer, order or payment data and uses its own provider
    //  credentials, entered per instance (BR-PLT-013)"
    const instances = await api.get('/api/platform/instances?clientCode=ACME', SESSIONS.admin);
    const testInstance = instances.find((i) => i.role === 'Test');
    assert.equal(testInstance.holdsProductionData, false);
    assert.equal(instances.find((i) => i.role === 'Live').holdsProductionData, true);
    assert.equal(testInstance.credentialsEnteredPerInstance, true);

    const keys = await api.get('/api/platform/keys', SESSIONS.admin);
    assert.ok(keys.secretKeys.includes('plt.health.token'), 'the instance secrets are declared');
    const refusedPack = await api.post('/api/platform/packs/validate', {
      pack: { settings: { 'plt.health.token': 'abc123' } },
    }, SESSIONS.admin);
    assert.ok(refusedPack.problems.some((p) => p.messageKey === 'Plt.PackSecretRefused'),
      'a secret is entered per instance, never in a pack');
  });

  test('AC-PLT-001-01-06', async () => {
    // "each item is recorded as passed or failed with evidence, and the instance cannot be set
    //  Active while an item is failed (BR-PLT-004)"
    const checklists = await api.get('/api/platform/instances/checklists', SESSIONS.admin);
    const codes = checklists.goLive.map((c) => c.code);
    for (const expected of ['https', 'forwarded-headers', 'tls-versions', 'encryption-at-rest', 'waf',
      'audit-login', 'hosting-region', 'distributed-cache', 'single-checkout-node']) {
      assert.ok(codes.includes(expected), `the checklist covers ${expected}`);
    }

    await provision({ clientCode: 'CHECK', release: 'release-5.00.1' });
    await api.post('/api/platform/instances/uat-sign-off', {
      instanceCode: 'CHECK-LIVE', reference: 'UAT-CHECK-01', signedBy: 'client administrator',
    }, SESSIONS.admin);

    const oneFailed = Object.fromEntries(codes.map((code) => [code, {
      result: code === 'waf' ? 'failed' : 'passed', evidence: `${code}.pdf`,
    }]));
    const run = await api.post('/api/platform/instances/go-live-checklist', {
      instanceCode: 'CHECK-LIVE', results: oneFailed,
    }, SESSIONS.admin);
    assert.equal(run.allPassed, false);
    assert.deepEqual(run.failedItems, ['waf']);
    assert.equal(run.checklist.find((c) => c.code === 'https').evidence, 'https.pdf', 'evidence per item');
    assert.ok(run.checklist.find((c) => c.code === 'https').checkedBy, 'and who checked it');

    const refused = await status({ instanceCode: 'CHECK-LIVE', status: 'Active' });
    assert.equal(refused.ok, false, 'a failed item blocks go-live');
    assert.ok(refused.reasons.some((rsn) => /failed items: waf/.test(rsn)));

    await api.post('/api/platform/instances/go-live-checklist', {
      instanceCode: 'CHECK-LIVE',
      results: Object.fromEntries(codes.map((code) => [code, { result: 'passed', evidence: `${code}.pdf` }])),
    }, SESSIONS.admin);
    const activated = await status({ instanceCode: 'CHECK-LIVE', status: 'Active' });
    assert.equal(activated.ok, true, 'with every item passed the live instance may go Active');
    assert.equal(activated.instance.status, 'Active');
  });
});

describe('PRD-PLT-001 the instance lifecycle after go-live', () => {
  test('AC-PLT-001-02-01', async () => {
    // "StoreInformationSettings.StoreClosed is set true for every store, so the storefront shows
    //  the native store-closed page except to users holding PublicStore.AccessClosedStore; the
    //  client contact is notified; audited (AUD-PLT-001)"
    const code = await readyClientAsync('SUSP');
    await status({ instanceCode: code, status: 'Active' });
    await saveSettingAsync('storeinformationsettings.storeclosed', false, 1);

    const noReason = await status({ instanceCode: code, status: 'Suspended' });
    assert.equal(noReason.ok, false, 'a suspension records a reason');

    const out = await status({ instanceCode: code, status: 'Suspended', reason: 'unpaid subscription' });
    assert.equal(out.ok, true);
    assert.equal(out.instance.status, 'Suspended');
    assert.equal(out.accessKeptBy, 'PublicStore.AccessClosedStore');
    const stores = await repository('Store').getAllAsync();
    for (const store of stores) {
      assert.equal(await getSettingAsync('storeinformationsettings.storeclosed', store.id, false), true,
        `store ${store.id} is closed`);
    }
    assert.ok(out.notified, 'the client contact is notified from outside the instance (BR-PLT-096)');
    const trail = await auditTrailAsync({ event: 'AUD-PLT-001' });
    assert.ok(trail.some((e) => e.after?.status === 'Suspended'), 'AUD-PLT-001');
  });

  test('AC-PLT-001-02-02', async () => {
    // "StoreClosed returns to the value recorded before suspension; the client contact is
    //  notified; audited (AUD-PLT-001)"
    const code = await readyClientAsync('BACK');
    await status({ instanceCode: code, status: 'Active' });
    await saveSettingAsync('storeinformationsettings.storeclosed', false, 1);
    const stores = await repository('Store').getAllAsync();
    const second = stores[1] ?? null;
    if (second) await saveSettingAsync('storeinformationsettings.storeclosed', true, second.id);

    await status({ instanceCode: code, status: 'Suspended', reason: 'maintenance window' });
    const out = await status({ instanceCode: code, status: 'Active' });
    assert.equal(out.ok, true);
    assert.equal(out.instance.status, 'Active');
    assert.equal(await getSettingAsync('storeinformationsettings.storeclosed', 1, null), false,
      'the value recorded before the suspension comes back');
    if (second) {
      assert.equal(await getSettingAsync('storeinformationsettings.storeclosed', second.id, null), true,
        'a store that was already closed stays closed');
    }
    assert.ok(out.notified);
  });

  test('AC-PLT-001-02-03', async () => {
    // "a final backup is taken and verified (PLT-016), the application is stopped and the database
    //  is kept for the archive period (setting, default not stated); the client contact is notified"
    const code = await readyClientAsync('ARCH');
    await status({ instanceCode: code, status: 'Active' });
    const out = await status({ instanceCode: code, status: 'Archived', reason: 'contract ended' });
    assert.equal(out.ok, true);
    assert.equal(out.instance.status, 'Archived');
    assert.equal(out.finalBackup.kind, 'final');
    assert.equal(out.finalBackup.verified, true, 'the final backup is verified');
    assert.equal(out.applicationStopped, true);
    assert.equal(out.archivePeriodDays, 365, 'the pack states the archive period; the code has no default');
    assert.ok(out.instance.databaseKeptUntilUtc, 'the database is kept for that period');
    assert.ok(out.notified);
  });

  test('AC-PLT-001-02-04', async () => {
    // "the database and App_Data are restored from the archive backup, the status becomes Restored
    //  and then Active after a smoke test passes; any other transition is rejected (SM-PLT-01)"
    const code = await readyClientAsync('REST');
    await status({ instanceCode: code, status: 'Active' });
    await status({ instanceCode: code, status: 'Archived', reason: 'paused' });

    const wrong = await status({ instanceCode: code, status: 'Suspended' });
    assert.equal(wrong.rejected, true, 'SM-PLT-01 rejects any other transition');
    assert.equal(wrong.stateModel, 'SM-PLT-01');
    assert.deepEqual(wrong.allowed, ['Restored']);

    const restored = await status({ instanceCode: code, status: 'Restored' });
    assert.equal(restored.ok, true);
    assert.equal(restored.instance.status, 'Restored');
    assert.ok(restored.restored.database, 'the database is restored from the archive backup');
    assert.ok(restored.restored.appData, 'and App_Data');

    const noSmoke = await status({ instanceCode: code, status: 'Active' });
    assert.equal(noSmoke.ok, false, 'Active needs a passing smoke test');
    const live = await status({ instanceCode: code, status: 'Active', smokeTestPassed: true });
    assert.equal(live.ok, true);
    assert.equal(live.instance.status, 'Active');
  });
});

describe('PRD-PLT-002 client data isolation', () => {
  test('AC-PLT-002-01-01', async () => {
    // "each installation has its own database connection string, App_Data folder, data-protection
    //  keys and media storage; none of these is shared between clients (BR-PLT-003)"
    const denied = await api.get('/api/platform/isolation', SESSIONS.buyer);
    assert.equal(denied.denied, true);

    const report = await api.get('/api/platform/isolation', SESSIONS.admin);
    assert.equal(report.ok, true);
    assert.ok(report.instances.length >= 4, 'several instances are provisioned by now');
    assert.deepEqual(report.sharedItems, [], 'nothing is shared');
    assert.equal(report.isolated, true);
    const codes = report.checklist.map((c) => c.code);
    for (const expected of ['database', 'appdata', 'media', 'credentials', 'cache-instance-name', 'ssl', 'stores']) {
      assert.ok(codes.includes(expected), `the checklist covers ${expected}`);
    }
    assert.equal(report.rule, 'BR-PLT-003');
  });

  test('AC-PLT-002-01-02', async () => {
    // "DistributedCacheConfig.InstanceName is unique per instance (the native default
    //  "nopCommerce" is never used), so cache keys and locks of one instance are never read by
    //  another"
    const report = await api.get('/api/platform/isolation', SESSIONS.admin);
    assert.equal(report.cacheInstanceNamesUnique, true);
    assert.deepEqual(report.nativeCacheInstanceNameUsedBy, [], 'the native default is never used');
    const names = report.instances.map((i) => i.cacheInstanceName);
    assert.equal(names.includes('nopCommerce'), false);
    assert.equal(new Set(names).size, names.length, 'one name per instance');
  });

  test('AC-PLT-002-01-03', async () => {
    // "both are stores of the same client installation (PLT-013); stores are never used to
    //  separate two clients, because stores share one database and admin users are not limited
    //  by store"
    const ok = await api.post('/api/platform/isolation/store-separation', {
      clientCode: 'ACME',
      storefronts: [{ name: 'ACME B2B', kind: 'B2B' }, { name: 'ACME B2C', kind: 'B2C' }],
    }, SESSIONS.admin);
    assert.equal(ok.ok, true);
    assert.match(ok.message, /stores of the same client installation/);
    assert.ok(ok.installations.includes('ACME-LIVE'));

    const refused = await api.post('/api/platform/isolation/store-separation', {
      storefronts: [{ name: 'A storefront', clientCode: 'ACME' }, { name: 'B storefront', clientCode: 'INST' }],
    }, SESSIONS.admin);
    assert.equal(refused.refused, true);
    assert.match(refused.message, /Stores never separate two clients/);
    assert.match(refused.message, /one installation per client/);
  });

  test('AC-PLT-002-01-04', async () => {
    // "sign-in fails on client B unless an account was created there; no customer, order or price
    //  of client A is returned by any page or API of client B"
    await api.post('/api/platform/isolation/accounts', {
      instanceCode: 'ACME-LIVE', email: 'shared.user@example.com', password: 'same-password',
    }, SESSIONS.admin);
    await api.post('/api/platform/isolation/records', {
      instanceCode: 'ACME-LIVE', entity: 'Order', entityId: 'A-1001', values: { total: 1000 },
    }, SESSIONS.admin);

    const atA = await api.post('/api/platform/isolation/sign-in', {
      instanceCode: 'ACME-LIVE', email: 'shared.user@example.com', password: 'same-password',
    }, SESSIONS.admin);
    assert.equal(atA.signedIn, true);

    const atB = await api.post('/api/platform/isolation/sign-in', {
      instanceCode: 'INST-LIVE', email: 'shared.user@example.com', password: 'same-password',
    }, SESSIONS.admin);
    assert.equal(atB.signedIn, false);
    assert.match(atB.message, /No account exists on this client installation/);

    const dataB = await api.get('/api/platform/isolation/data?instanceCode=INST-LIVE&entity=Order', SESSIONS.admin);
    assert.deepEqual(dataB.rows, [], 'client B returns none of client A\'s orders');
    const dataA = await api.get('/api/platform/isolation/data?instanceCode=ACME-LIVE&entity=Order', SESSIONS.admin);
    assert.equal(dataA.rows.length, 1);
  });

  test('AC-PLT-002-01-05', async () => {
    // "it reads only monitoring data exported by each instance; no instance holds data of another
    //  client"
    await api.post('/api/platform/monitoring/telemetry', {
      instanceCode: 'ACME-LIVE', kind: 'page', route: '/', status: 200, ms: 120,
    }, SESSIONS.admin);
    await api.post('/api/platform/monitoring/telemetry', {
      instanceCode: 'INST-LIVE', kind: 'api', route: '/api/v1/orders', status: 500, ms: 450,
    }, SESSIONS.admin);

    const denied = await api.get('/api/platform/monitoring/cross-client', SESSIONS.catalogue);
    assert.equal(denied.denied, true, 'client staff cannot open the operator view');

    const view = await api.get('/api/platform/monitoring/cross-client', SESSIONS.admin);
    assert.equal(view.ok, true);
    assert.equal(view.source, 'monitoring data exported by each instance');
    assert.equal(view.readsInstanceDatabases, false);
    assert.ok(view.clients.length >= 2, 'the view spans clients');
    assert.equal(view.rule, 'BR-PLT-003');
  });
});

describe('PRD-PLT-007 custom domain and SSL', () => {
  test('AC-PLT-007-01-01', async () => {
    // "requests on any listed host resolve to that store and HTTP requests are redirected to
    //  HTTPS by the native HttpsRequirement filter"
    const denied = await api.post('/api/platform/hosting/store', {
      storeId: 1, url: 'https://shop.example.com/', hosts: 'shop.example.com', sslEnabled: true,
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageStores');

    const saved = await api.post('/api/platform/hosting/store', {
      storeId: 1,
      url: 'https://shop.example.com/',
      hosts: 'shop.example.com, www.shop.example.com',
      sslEnabled: true,
    }, SESSIONS.admin);
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.hostNames, ['shop.example.com', 'www.shop.example.com']);

    for (const host of ['shop.example.com', 'www.shop.example.com']) {
      const resolved = await api.post('/api/platform/hosting/resolve', { host, scheme: 'https' }, SESSIONS.admin);
      assert.equal(resolved.storeId, 1, `${host} resolves to the store`);
      assert.equal(resolved.redirect, null, 'a secure request is served');
    }
    const insecure = await api.post('/api/platform/hosting/resolve', {
      host: 'shop.example.com', scheme: 'http',
    }, SESSIONS.admin);
    assert.equal(insecure.redirect, 'https://shop.example.com');
    assert.equal(insecure.filter, 'native HttpsRequirement');

    const unknown = await api.post('/api/platform/hosting/resolve', { host: 'other.example.com' }, SESSIONS.admin);
    assert.equal(unknown.resolved, false);
  });

  test('AC-PLT-007-01-02', async () => {
    // "HostingConfig.UseProxy is true with the forwarded-protocol header set, so a secure request
    //  is recognised and no redirect loop occurs"
    await api.post('/api/platform/hosting/config', {
      useProxy: true,
      forwardedProtoHeaderName: 'X-Forwarded-Proto',
      forwardedForHeaderName: 'X-Forwarded-For',
      knownProxies: ['10.0.0.1'],
    }, SESSIONS.admin);
    const config = await api.get('/api/platform/hosting/config', SESSIONS.admin);
    assert.equal(config.useProxy, true);
    assert.equal(config.forwardedProtoHeaderName, 'X-Forwarded-Proto');
    assert.equal(config.file, 'App_Data/appsettings.json');

    const behindProxy = await api.post('/api/platform/hosting/resolve', {
      host: 'shop.example.com', scheme: 'http', headers: { 'X-Forwarded-Proto': 'https' },
    }, SESSIONS.admin);
    assert.equal(behindProxy.secureRequestRecognised, true, 'TLS ended at the proxy');
    assert.equal(behindProxy.redirect, null, 'so there is no redirect, and no loop');
    assert.equal(behindProxy.forwardedProtoHeader, 'X-Forwarded-Proto');
  });

  test('AC-PLT-007-01-03', async () => {
    // "the native filter redirects it to HTTP; therefore every client store is set
    //  SslEnabled = true (BR-PLT-003 checklist)"
    await api.post('/api/platform/hosting/store', { storeId: 1, sslEnabled: false }, SESSIONS.admin);
    const insecureStore = await api.post('/api/platform/hosting/resolve', {
      host: 'shop.example.com', scheme: 'https', headers: {},
    }, SESSIONS.admin);
    assert.equal(insecureStore.redirect, 'http://shop.example.com', 'the native filter sends it to HTTP');

    const checklist = await api.get('/api/platform/hosting/ssl-checklist', SESSIONS.admin);
    assert.equal(checklist.allSecure, false);
    assert.ok(checklist.insecureStores.includes(1));
    assert.equal(checklist.rule, 'BR-PLT-003 / BR-PLT-004');

    await api.post('/api/platform/hosting/store', { storeId: 1, sslEnabled: true }, SESSIONS.admin);
    const after = await api.get('/api/platform/hosting/ssl-checklist', SESSIONS.admin);
    assert.equal(after.stores.find((s) => s.storeId === 1).sslEnabled, true);
  });
});

describe('PRD-PLT-008 e-mail sender identity', () => {
  test('AC-PLT-008-01-01', async () => {
    // "it is sent from that address; a template with its own EmailAccountId uses that account
    //  instead"
    const denied = await api.post('/api/platform/email/accounts', {
      email: 'no@example.com', displayName: 'No', password: 'x',
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageEmailAccounts');

    const methods = await api.get('/api/platform/email/authentication-methods', SESSIONS.admin);
    assert.deepEqual(methods.methods, ['Login', 'GmailOAuth2', 'MicrosoftOAuth2']);

    const badMethod = await api.post('/api/platform/email/accounts', {
      email: 'a@example.com', displayName: 'A', authenticationMethod: 'Basic', password: 'x',
    }, SESSIONS.admin);
    assert.equal(badMethod.ok, false);

    const missingSecret = await api.post('/api/platform/email/accounts', {
      email: 'oauth@example.com', displayName: 'OAuth', authenticationMethod: 'GmailOAuth2',
    }, SESSIONS.admin);
    assert.equal(missingSecret.ok, false, 'OAuth2 needs the client id and secret');

    const account = await api.post('/api/platform/email/accounts', {
      email: 'noreply@client.example.com',
      displayName: 'Malawi Post online',
      host: 'smtp.client.example.com',
      port: 587,
      authenticationMethod: 'Login',
      password: 'smtp-secret',
      setAsDefault: true,
    }, SESSIONS.admin);
    assert.equal(account.ok, true);
    assert.equal(account.account.password, '********', 'the password is never returned');
    assert.equal(account.defaultSetting, 'emailaccountsettings.defaultemailaccountid');

    const second = await api.post('/api/platform/email/accounts', {
      email: 'orders@client.example.com',
      displayName: 'Orders',
      authenticationMethod: 'MicrosoftOAuth2',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      tenantId: 'tenant',
    }, SESSIONS.admin);
    assert.equal(second.ok, true);

    const systemMail = await api.get('/api/platform/email/sender', SESSIONS.admin);
    assert.equal(systemMail.from.email, 'noreply@client.example.com');
    assert.equal(systemMail.chosenBy, 'EmailAccountSettings.DefaultEmailAccountId');

    // a native message template with its own EmailAccountId (MessageTemplate.EmailAccountId)
    const templateName = 'OrderPlaced.CustomerNotification';
    await repository('MessageTemplate').insertAsync({
      name: templateName, subject: 'Your order', body: 'Thank you', isActive: true, storeId: 0,
    });
    await api.post('/api/platform/email/template-account', {
      templateName, emailAccountId: second.account.id,
    }, SESSIONS.admin);
    const viaTemplate = await api.get(`/api/platform/email/sender?template=${encodeURIComponent(templateName)}`, SESSIONS.admin);
    assert.equal(viaTemplate.from.email, 'orders@client.example.com', 'the template account wins');
    assert.equal(viaTemplate.chosenBy, 'the template EmailAccountId');
  });

  test('AC-PLT-008-01-02', async () => {
    // "the test e-mail is delivered and passes the receiving server's SPF and DKIM checks,
    //  recorded in the go-live checklist"
    const missing = await api.post('/api/platform/email/test', {
      to: 'postmaster@example.com', dns: { SPF: true },
    }, SESSIONS.admin);
    assert.equal(missing.ok, false);
    assert.equal(missing.test.dkim, 'fail');
    assert.equal(missing.test.recordedInGoLiveChecklist, false);

    const out = await api.post('/api/platform/email/test', {
      to: 'postmaster@example.com', dns: { SPF: true, DKIM: true, DMARC: true },
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.action, 'native Send test email');
    assert.equal(out.test.delivered, true);
    assert.equal(out.test.spf, 'pass');
    assert.equal(out.test.dkim, 'pass');
    assert.equal(out.test.recordedInGoLiveChecklist, true);
    assert.equal(out.test.from, 'noreply@client.example.com');
  });

  test('AC-PLT-008-01-03', async () => {
    // "the password and client secret are not exported (BR-PLT-013)"
    const exported = await api.post('/api/platform/promotion/export', { instanceCode: 'EMAIL' }, SESSIONS.admin);
    const accounts = exported.pack.entities?.emailAccounts ?? [];
    assert.ok(accounts.length >= 2, 'the accounts travel');
    for (const account of accounts) {
      assert.equal(account.password, undefined, 'no password in the pack');
      assert.equal(account.clientSecret, undefined, 'no client secret in the pack');
      assert.ok(account.email, 'the address does travel');
    }
    assert.ok(exported.manifest.secretsToEnter.includes('EmailAccount.Password'));
    assert.ok(exported.manifest.secretsToEnter.includes('EmailAccount.ClientSecret'));
    assert.equal(JSON.stringify(exported.pack).includes('smtp-secret'), false, 'the value is nowhere in the file');
    assert.equal(JSON.stringify(exported.pack).includes('client-secret'), false);
  });
});

describe('PRD-PLT-014 instance health and SLA monitoring', () => {
  test('AC-PLT-014-01-01', async () => {
    // "it returns the status of the database connection, the cache, the scheduled-task runner
    //  (last success time of each enabled task), the queued-e-mail backlog and the product release
    //  version, with no personal data; the native keepalive/index route remains for liveness"
    const unauthorised = await api.get('/api/platform/health', SESSIONS.admin);
    assert.equal(unauthorised.ok, false);
    assert.equal(unauthorised.status, 401);
    assert.equal(unauthorised.contract, 'IC-PLT-04');

    const byIp = await api.get('/api/platform/health?remoteIp=127.0.0.1', SESSIONS.admin);
    assert.equal(byIp.ok, true, 'the allow-list in the pack admits the caller');
    assert.equal(byIp.authorisedBy, 'ip allow-list');

    await saveSettingAsync('plt.health.token', 'monitoring-token', 0);
    const byToken = await api.get('/api/platform/health?token=monitoring-token', SESSIONS.admin);
    assert.equal(byToken.ok, true);
    assert.equal(byToken.authorisedBy, 'token');
    assert.equal(byToken.components.database.status, 'up');
    assert.equal(byToken.components.cache.status, 'up');
    assert.ok(Array.isArray(byToken.components.scheduledTaskRunner.tasks), 'the task runner');
    assert.ok('lastSuccessUtc' in (byToken.components.scheduledTaskRunner.tasks[0] ?? { lastSuccessUtc: null }),
      'with the last success time of each enabled task');
    assert.equal(typeof byToken.components.queuedEmailBacklog.count, 'number');
    assert.equal(byToken.releaseVersion, 'release-5.00.1');
    assert.equal(byToken.personalDataIncluded, false);
    assert.equal(byToken.nativeLivenessRoute, '/keepalive/index');
    assert.equal(JSON.stringify(byToken).includes('@example.com'), false, 'no personal data');
  });

  test('AC-PLT-014-01-02', async () => {
    // "it shows page views, API calls, error rates and response-time percentiles per instance"
    for (const sample of [
      { kind: 'page', status: 200, ms: 100 },
      { kind: 'page', status: 200, ms: 300 },
      { kind: 'api', status: 200, ms: 50 },
      { kind: 'api', status: 500, ms: 900 },
    ]) {
      await api.post('/api/platform/monitoring/telemetry', { instanceCode: 'ACME-LIVE', ...sample }, SESSIONS.admin);
    }
    const denied = await api.get('/api/platform/monitoring/usage', SESSIONS.buyer);
    assert.equal(denied.denied, true);

    const dashboard = await api.get('/api/platform/monitoring/usage', SESSIONS.admin);
    const acme = dashboard.perInstance['ACME-LIVE'];
    assert.ok(acme.pageViews >= 2, 'page views');
    assert.ok(acme.apiCalls >= 2, 'API calls');
    assert.ok(acme.errorRate > 0, 'the error rate');
    assert.ok(acme.responseTimeMs.p50 !== null && acme.responseTimeMs.p95 !== null && acme.responseTimeMs.p99 !== null,
      'response-time percentiles');
    assert.match(dashboard.heldBy, /monitoring platform/);
    assert.ok(mockRegistry['Platform.MonitoringPlatform'].telemetryReceived().length > 0, 'telemetry was exported');
  });

  test('AC-PLT-014-01-03', async () => {
    // "it shows the latency of each key transaction per instance over a chosen period"
    const transactions = await api.get('/api/platform/monitoring/key-transactions', SESSIONS.admin);
    assert.deepEqual(transactions.keyTransactions, ['search', 'checkout', 'payment confirmation']);

    const old = new Date(Date.now() - 30 * 86400000).toISOString();
    await api.post('/api/platform/monitoring/telemetry', {
      instanceCode: 'ACME-LIVE', kind: 'transaction', transaction: 'checkout', ms: 9000, occurredOnUtc: old,
    }, SESSIONS.admin);
    for (const [transaction, ms] of [['search', 220], ['checkout', 1800], ['payment confirmation', 2400]]) {
      await api.post('/api/platform/monitoring/telemetry', {
        instanceCode: 'ACME-LIVE', kind: 'transaction', transaction, ms,
      }, SESSIONS.admin);
    }
    const from = new Date(Date.now() - 86400000).toISOString();
    const dashboard = await api.get(`/api/platform/monitoring/performance?fromUtc=${from}`, SESSIONS.admin);
    const acme = dashboard.perInstance['ACME-LIVE'];
    assert.equal(acme.search.samples, 1);
    assert.equal(acme.checkout.samples, 1, 'the chosen period leaves the older sample out');
    assert.equal(acme.checkout.p50, 1800);
    assert.equal(acme['payment confirmation'].p50, 2400);
  });

  test('AC-PLT-014-01-04', async () => {
    // "the monitoring platform raises an alert to the configured recipients; thresholds are client
    //  settings, default not stated"
    const noThreshold = await api.post('/api/platform/monitoring/alert-rules', { metric: 'queuedemails' }, SESSIONS.admin);
    assert.equal(noThreshold.ok, false, 'no hidden default');
    assert.equal(noThreshold.settingKey, 'plt.monitoring.threshold.queuedemails');
    assert.match(noThreshold._notStatedInSource, /not stated/i);

    const fromPack = await api.post('/api/platform/monitoring/alert-rules', { metric: 'errorrate' }, SESSIONS.admin);
    assert.equal(fromPack.ok, true, 'the pack states this threshold');
    assert.equal(fromPack.rule.threshold, 0.05);
    assert.deepEqual(fromPack.rule.recipients, ['admin@example.com']);

    const under = await api.post('/api/platform/monitoring/evaluate', {
      metric: 'errorrate', measured: 0.01, instanceCode: 'ACME-LIVE',
    }, SESSIONS.admin);
    assert.equal(under.raised, false);

    const over = await api.post('/api/platform/monitoring/evaluate', {
      metric: 'errorrate', measured: 0.2, instanceCode: 'ACME-LIVE',
    }, SESSIONS.admin);
    assert.equal(over.raised, true);
    assert.deepEqual(over.recipients, ['admin@example.com']);
    assert.equal(over.platformAnswer.status, 'raised', 'the monitoring platform raised it');
    assert.ok(mockRegistry['Platform.MonitoringPlatform'].alertsRaised().some((a) => a.metric === 'errorrate'));
  });

  test('AC-PLT-014-02-01', async () => {
    // "health and usage of all instances are shown; client staff cannot open this view, and no
    //  instance stores another client's data (BR-PLT-003)"
    const denied = await api.get('/api/platform/monitoring/cross-client', SESSIONS.seller);
    assert.equal(denied.denied, true, 'client staff cannot open it');

    const view = await api.get('/api/platform/monitoring/cross-client', SESSIONS.admin);
    assert.equal(view.openedBy, 'the platform operator');
    const acme = view.instances.find((i) => i.instanceCode === 'ACME-LIVE');
    assert.ok(acme.samples > 0, 'usage per instance');
    assert.ok('status' in acme && 'releaseVersion' in acme, 'and health');
    assert.ok(view.instances.length >= 4, 'all instances');
    assert.equal(view.readsInstanceDatabases, false);
  });
});

describe('PRD-PLT-016 backup and disaster recovery', () => {
  test('AC-PLT-016-01-01', async () => {
    // "the storefront and admin keep working and the backup completes without locking out users"
    const out = await api.post('/api/platform/backups', {
      instanceCode: 'ACME-LIVE', kind: 'scheduled', duringTradingHours: true,
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.backup.status, 'succeeded');
    assert.equal(out.storefrontAvailable, true);
    assert.equal(out.adminAvailable, true);
    assert.equal(out.usersLockedOut, false);
    assert.equal(out.backup.runsAt, 'the database or hosting layer');
  });

  test('AC-PLT-016-01-02', async () => {
    // "the native action is not offered for those providers (they throw "does not support
    //  backup"); backups are provided only by the external backup service"
    const sqlServer = await api.get('/api/platform/backups/native-action?dataProvider=SqlServer', SESSIONS.admin);
    assert.equal(sqlServer.offered, true);

    for (const provider of ['MySQL', 'PostgreSQL']) {
      const out = await api.get(`/api/platform/backups/native-action?dataProvider=${provider}`, SESSIONS.admin);
      assert.equal(out.offered, false, `${provider} has no native backup`);
      assert.equal(out.nativeError, `${provider} does not support backup`);
      assert.equal(out.backupsProvidedBy, 'the external backup service only');
      assert.equal(out.screen, 'Admin - System - Maintenance - Backup database');
    }
  });

  test('AC-PLT-016-02-01', async () => {
    // "the instance is restored on the recovery site from the latest backup and passes the smoke
    //  tests; the measured recovery time and data loss are recorded"
    const denied = await api.post('/api/platform/backups/failover-test', {
      instanceCode: 'ACME-LIVE', site: 'eu-west-1b',
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true);

    const out = await api.post('/api/platform/backups/failover-test', {
      instanceCode: 'ACME-LIVE', site: 'eu-west-1b',
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.test.site, 'eu-west-1b');
    assert.equal(out.test.smokeTests, 'passed');
    assert.equal(out.test.result, 'passed');
    assert.equal(typeof out.test.recoveryTimeMinutes, 'number', 'the measured recovery time');
    assert.equal(typeof out.test.dataLossMinutes, 'number', 'and the data loss');
    assert.ok(out.test.fromBackupReference, 'restored from the latest backup');
  });

  test('AC-PLT-016-03-01', async () => {
    // "it lists each backup (time, size, success or failure) and the date and result of the last
    //  restore test, and failures raise an alert"
    await api.post('/api/mocks/Platform.BackupService/health', { health: 'failing' }, SESSIONS.admin);
    const failed = await api.post('/api/platform/backups', { instanceCode: 'ACME-LIVE', kind: 'scheduled' }, SESSIONS.admin);
    assert.equal(failed.ok, false);
    assert.equal(failed.backup.status, 'failed');
    assert.equal(failed.alertRaised, true, 'a failure raises an alert');
    await api.post('/api/mocks/Platform.BackupService/health', { health: 'healthy' }, SESSIONS.admin);

    const report = await api.get('/api/platform/backups/report?instanceCode=ACME-LIVE', SESSIONS.admin);
    assert.equal(report.ok, true);
    assert.ok(report.backups.length >= 2);
    for (const row of report.backups) {
      assert.ok(row.takenOnUtc, 'the time');
      assert.ok('sizeBytes' in row, 'the size');
      assert.ok(['succeeded', 'failed'].includes(row.status), 'success or failure');
    }
    assert.ok(report.lastRestoreTest.testedOnUtc, 'the date of the last restore test');
    assert.equal(report.lastRestoreTest.result, 'passed', 'and its result');
    assert.equal(report.failures, 1);
    assert.ok(report.alertsRaised >= 1);
  });
});

describe('PRD-PLT-018 the admin-view core modification', () => {
  test('AC-PLT-018-01-02', async () => {
    // "each change is a registered core modification (L1 section 6.3, PRD-PLT-018) committed
    //  separately and tagged with the PRD ID (BR-PLT-041)"
    const out = await api.get('/api/platform/accessibility/admin-views?views=Order/List,Product/Edit', SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.registeredCoreModification, true);
    assert.equal(out.registerEntry['PRD ID'], 'PRD-PLT-018');
    assert.match(out.registerEntry['Code change type'], /Core modification/);
    assert.deepEqual(out.views, ['Order/List', 'Product/Edit']);
    assert.equal(out.commit.separate, true);
    assert.equal(out.commit.tag, 'PRD-PLT-018');
    assert.match(out.rule, /BR-PLT-041/);

    const register = await api.get('/api/platform/hosting/core-modifications', SESSIONS.admin);
    assert.ok(register.register.some((r) => r['PRD ID'] === 'PRD-PLT-018'));
    assert.ok(register.register.some((r) => r['PRD ID'] === 'PRD-PLT-027'));
  });
});
