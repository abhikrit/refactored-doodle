// PRD-PLT-010 Currencies and exchange rates, PRD-PLT-011 Time zone and formats,
// PRD-PLT-012 Fiscal calendar for reporting, PRD-PLT-015 Scalable open architecture,
// PRD-PLT-021 Product release and upgrade management,
// PRD-PLT-024 Exchange-rate provider framework, PRD-PLT-026 Hosting profile and sizing NFR.
//
// One test per acceptance criterion, named by the AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const currencyIdOf = async (code) => (await repository('Currency').getOneAsync((c) => c.code === code))?.id ?? null;

describe('PRD-PLT-010 currencies and exchange rates', () => {
  test('AC-PLT-010-01-01', async () => {
    // "prices and totals are shown in it, formatted by Currency.DisplayLocale or CustomFormatting
    //  and rounded by Currency.RoundingType"
    const types = await api.get('/api/platform/currencies/rounding-types', SESSIONS.admin);
    assert.ok(types.roundingTypes.includes('Rounding1Up'), 'the native RoundingType values');

    const denied = await api.post('/api/platform/currencies', { code: 'XOF', rate: 600 }, SESSIONS.buyer);
    assert.equal(denied.permission, 'Configuration.ManageCurrencies');

    await api.post('/api/platform/currencies', {
      code: 'KES', name: 'Kenyan Shilling', symbol: 'KSh', rate: 129.5, displayLocale: 'sw-KE', roundingType: 'Rounding1',
    }, SESSIONS.admin);
    await api.post('/api/platform/currencies', {
      code: 'MWK', name: 'Malawian Kwacha', rate: 1735, customFormatting: 'MK {0}', roundingType: 'Rounding05',
    }, SESSIONS.admin);
    await api.post('/api/platform/currencies', { code: 'GBP', name: 'Pound', rate: 0.79 }, SESSIONS.admin);
    await api.post('/api/platform/currencies/primary', { storeCurrency: 'USD', exchangeRateCurrency: 'USD' }, SESSIONS.admin);

    const kes = await api.get('/api/platform/currencies/format?amount=10&code=KES', SESSIONS.admin);
    assert.equal(kes.formattedBy, 'Currency.DisplayLocale');
    assert.equal(kes.roundingType, 'Rounding1');
    assert.equal(kes.rounded, 1295, 'rounded by Rounding1');
    assert.match(kes.text, /1,?295/);

    const mwk = await api.get('/api/platform/currencies/format?amount=1&code=MWK', SESSIONS.admin);
    assert.equal(mwk.formattedBy, 'Currency.CustomFormatting');
    assert.equal(mwk.text, 'MK 1735.00');

    const gbp = await api.get('/api/platform/currencies/format?amount=10&code=GBP', SESSIONS.admin);
    assert.match(gbp.formattedBy, /neither Currency.DisplayLocale nor CustomFormatting/);
    assert.match(gbp._notStatedInSource, /not stated in source/);
    assert.deepEqual(gbp.roundingTypeNotStated, types.roundingTypes, 'no rounding type is assumed');
  });

  test('AC-PLT-010-01-02', async () => {
    // "the new rate applies to prices shown after the save; automatic rates come from PLT-024"
    const before = await api.get('/api/platform/currencies/format?amount=100&code=KES', SESSIONS.admin);
    const saved = await api.post('/api/platform/currencies/rate', { code: 'KES', rate: 140 }, SESSIONS.admin);
    assert.equal(saved.ok, true);
    assert.equal(saved.automaticRates, 'PRD-PLT-024');
    assert.equal(saved.appliesTo, 'prices shown after the save');

    const after = await api.get('/api/platform/currencies/format?amount=100&code=KES', SESSIONS.admin);
    assert.notEqual(after.rounded, before.rounded);
    assert.equal(after.rate, 140);

    const bad = await api.post('/api/platform/currencies/rate', { code: 'KES', rate: 0 }, SESSIONS.admin);
    assert.equal(bad.ok, false);
    const denied = await api.post('/api/platform/currencies/rate', { code: 'KES', rate: 150 }, SESSIONS.buyer);
    assert.equal(denied.denied, true);
  });

  test('AC-PLT-010-02-01', async () => {
    // "order amounts are stored in the primary store currency with the customer currency and
    //  Order.CurrencyRate"
    await api.post('/api/platform/currencies/primary', { storeCurrency: 'USD', exchangeRateCurrency: 'USD' }, SESSIONS.admin);
    const primary = await api.get('/api/platform/currencies/primary', SESSIONS.admin);
    assert.equal(primary.primaryStoreCurrency.code, 'USD');
    assert.equal(primary.primaryExchangeRateCurrency.code, 'USD');
    assert.equal(await getSettingAsync('currencysettings.primarystorecurrencyid', 1, null), await currencyIdOf('USD'));

    const order = await api.post('/api/platform/currencies/order', {
      orderTotalInCustomerCurrency: 14000, customerCurrencyCode: 'KES',
    }, SESSIONS.admin);
    assert.equal(order.storedIn, 'USD');
    assert.equal(order.customerCurrencyCode, 'KES');
    assert.equal(order.currencyRate, 140);
    assert.equal(order.orderTotal, 100, '14000 KES at 140 is 100 USD');
    assert.equal(order.fields.CurrencyRate, 140);
  });

  test('AC-PLT-010-02-02', async () => {
    // "all reports and order totals use USD as base; the settlement currency of each payment
    //  method is held by C-FX (PAY-023)"
    const out = await api.post('/api/platform/currencies/primary', { storeCurrency: 'USD' }, SESSIONS.admin);
    assert.equal(out.reportsAndOrderTotalsBase, 'USD');
    assert.equal(out.settlementCurrencyOfEachPaymentMethod, 'held by C-FX (PAY-023)');

    const pay = await api.get('/api/payments/currency', SESSIONS.finance);
    const hold = JSON.stringify(pay);
    assert.match(hold, /C-FX/, 'PAY-023 carries the hold, not PLT-010');
  });
});

describe('PRD-PLT-011 time zone and formats', () => {
  test('AC-PLT-011-01-01', async () => {
    // "it is stored in UTC and shown in admin and storefront in the store time zone (or the
    //  customer's time zone if AllowCustomersToSetTimeZone is on)"
    const settings = await api.get('/api/platform/regional/time-zone', SESSIONS.admin);
    assert.equal(settings.defaultStoreTimeZoneId, 'Africa/Blantyre', 'the client pack states it');
    assert.equal(settings.allowCustomersToSetTimeZone, false);

    const utc = '2026-06-01T23:30:00.000Z';
    const admin = await api.get(`/api/platform/regional/display-date?utc=${utc}&surface=admin`, SESSIONS.admin);
    assert.equal(admin.storedIn, 'UTC');
    assert.equal(admin.shownIn, 'Africa/Blantyre');
    assert.match(admin.text, /02\/06\/2026/, 'UTC+2 puts it on the next day');

    const refused = await api.post('/api/platform/regional/customer-time-zone', {
      customerId: 1, timeZoneId: 'Europe/London',
    }, SESSIONS.admin);
    assert.equal(refused.refused, true, 'the native setting is off');

    await saveSettingAsync('datetimesettings.allowcustomerstosettimezone', true, 1);
    const own = await api.post('/api/platform/regional/customer-time-zone', {
      customerId: 1, timeZoneId: 'Europe/London',
    }, SESSIONS.admin);
    assert.equal(own.ok, true);
    assert.equal(own.keptIn, 'GenericAttribute');
    const forCustomer = await api.get(`/api/platform/regional/display-date?utc=${utc}&customerId=1&surface=storefront`, SESSIONS.admin);
    assert.equal(forCustomer.shownIn, 'Europe/London');
    assert.equal(forCustomer.usedCustomerTimeZone, true);
    await saveSettingAsync('datetimesettings.allowcustomerstosettimezone', false, 1);
  });

  test('AC-PLT-011-01-02', async () => {
    // "dates and numbers follow that culture's format"
    const languages = await api.get('/api/platform/languages', SESSIONS.admin);
    const english = languages.find((l) => /english/i.test(l.name)) ?? languages[0];
    const out = await api.get(`/api/platform/regional/format?languageId=${english.id}&date=2026-06-01T00:00:00.000Z&number=1234567.89`, SESSIONS.admin);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.ok(out.languageCulture, 'the language carries a LanguageCulture');
    assert.ok(out.date, 'the date follows the culture');
    assert.ok(out.number.includes('1') && /[.,\s]/.test(out.number), 'and so does the number');

    const added = await api.post('/api/platform/languages', {
      name: 'Deutsch', culture: 'de-DE', languageCulture: 'de-DE', uniqueSeoCode: 'de',
    }, SESSIONS.admin);
    const german = added.language ?? added;
    const germanFormat = await api.get(`/api/platform/regional/format?languageId=${german.id}&date=2026-06-01T00:00:00.000Z&number=1234567.89`, SESSIONS.admin);
    assert.equal(germanFormat.languageCulture, 'de-DE');
    assert.notEqual(germanFormat.number, out.number, 'a different culture formats differently');
  });
});

describe('PRD-PLT-012 the fiscal calendar', () => {
  test('AC-PLT-012-01-01', async () => {
    // "periods start on the configured date in the store time zone and each order date falls in
    //  exactly one period"
    const settings = await api.get('/api/platform/fiscal/settings', SESSIONS.admin);
    assert.equal(settings.settingsClass, 'FiscalCalendarSettings (new, client layer)');
    assert.equal(settings.configured, true, 'the global pack states the fiscal-year start');
    assert.equal(settings.fiscalYearStartMonth, 7);
    assert.equal(settings.fiscalYearStartDay, 1);

    const periods = await api.get('/api/platform/fiscal/periods?fromUtc=2025-01-01T00:00:00.000Z&toUtc=2026-12-31T00:00:00.000Z', SESSIONS.admin);
    assert.equal(periods.ok, true);
    assert.ok(periods.periods.length >= 2);
    for (const period of periods.periods) {
      assert.equal(period.startsOn, '01-07', 'every period starts on the configured date');
      assert.equal(period.timeZone, 'Africa/Blantyre', 'in the store time zone');
    }

    for (const date of ['2025-06-30T12:00:00.000Z', '2025-07-01T00:00:00.000Z', '2026-03-15T09:00:00.000Z']) {
      const one = await api.get(`/api/platform/fiscal/period-for?dateUtc=${date}`, SESSIONS.admin);
      assert.equal(one.matches, 1, `${date} falls in exactly one period`);
      assert.ok(one.period.label.startsWith('FY'));
    }
    const quarters = await api.get('/api/platform/fiscal/period-for?dateUtc=2026-03-15T09:00:00.000Z&granularity=quarter', SESSIONS.admin);
    assert.equal(quarters.matches, 1, 'and in exactly one quarter');
  });

  test('AC-PLT-012-01-02', async () => {
    // "past figures are regrouped by the new periods, and the change is in the configuration
    //  history (PLT-004)"
    const rows = [
      { createdOnUtc: '2026-02-10T00:00:00.000Z', orderTotal: 100 },
      { createdOnUtc: '2026-08-10T00:00:00.000Z', orderTotal: 250 },
    ];
    const julyStart = await api.post('/api/platform/fiscal/regroup', { rows }, SESSIONS.admin);
    assert.equal(julyStart.groups.length, 2, 'a July start splits the two orders');

    const changed = await api.post('/api/platform/fiscal/settings', { month: 1, day: 1 }, SESSIONS.admin);
    assert.equal(changed.ok, true, JSON.stringify(changed).slice(0, 300));
    assert.equal(changed.recordedIn, 'the configuration history (PLT-004)');
    assert.equal(changed.after.fiscalYearStartMonth, 1);

    const januaryStart = await api.post('/api/platform/fiscal/regroup', { rows }, SESSIONS.admin);
    assert.equal(januaryStart.groups.length, 1, 'a January start puts both in one year');
    assert.equal(januaryStart.groups[0].total, 350, 'past figures are regrouped');
    assert.match(januaryStart.groupedBy, /fiscal-calendar service/);

    const history = await api.get('/api/platform/change-control/history?key=fiscalcalendarsettings.fiscalyearstartmonth', SESSIONS.admin);
    assert.ok(JSON.stringify(history).includes('fiscalcalendarsettings.fiscalyearstartmonth'),
      'the change is in the configuration history');
    await api.post('/api/platform/fiscal/settings', { month: 7, day: 1 }, SESSIONS.admin);
  });
});

describe('PRD-PLT-015 scalable, open architecture', () => {
  test('AC-PLT-015-01-01', async () => {
    // "DistributedCacheConfig.Enabled is true (Redis or SQL Server), media are on shared storage,
    //  data-protection keys are shared and every node has identical plugin folders"
    const singleNode = await api.post('/api/platform/hosting/deployment-check', {
      nodes: [{ name: 'node-1', plugins: ['Product.PLT'] }],
    }, SESSIONS.admin);
    assert.equal(singleNode.deploymentType, 'single node');
    assert.deepEqual(singleNode.problems, []);

    const badFarm = await api.post('/api/platform/hosting/deployment-check', {
      nodes: [{ name: 'node-1', plugins: ['Product.PLT'] }, { name: 'node-2', plugins: ['Product.PLT', 'Product.CAT'] }],
      distributedCache: { enabled: false },
      mediaStorage: { shared: false },
      dataProtectionKeys: { shared: false },
    }, SESSIONS.admin);
    assert.equal(badFarm.deploymentType, 'web farm');
    assert.equal(badFarm.ok, false);
    assert.ok(badFarm.problems.some((p) => /DistributedCacheConfig.Enabled/.test(p)));
    assert.ok(badFarm.problems.some((p) => /media must be on shared storage/.test(p)));
    assert.ok(badFarm.problems.some((p) => /data-protection keys must be shared/.test(p)));
    assert.ok(badFarm.problems.some((p) => /identical plugin folders/.test(p)));
    assert.equal(badFarm.identicalPluginFolders, false);

    const goodFarm = await api.post('/api/platform/hosting/deployment-check', {
      nodes: [{ name: 'node-1', plugins: ['Product.PLT'] }, { name: 'node-2', plugins: ['Product.PLT'] }],
      distributedCache: { enabled: true, type: 'Redis', instanceName: 'ACME-LIVE' },
      mediaStorage: { shared: true },
      dataProtectionKeys: { shared: true },
    }, SESSIONS.admin);
    assert.equal(goodFarm.ok, true);
    assert.equal(goodFarm.basis, 'L1 section 6.4');
  });

  test('AC-PLT-015-01-02', async () => {
    // "it is a plugin added to the plugin folder and installed; no core file changes outside the
    //  L1 section 6.3 register (BR-PLT-041)"
    const plugin = await api.post('/api/platform/hosting/deploy-module', { systemName: 'Product.SVC' }, SESSIONS.admin);
    assert.equal(plugin.ok, true);
    assert.equal(plugin.deployedAs, 'a plugin added to the plugin folder and installed');
    assert.equal(plugin.installedThrough, 'IPluginService.PreparePluginToInstallAsync');
    assert.equal(plugin.coreFilesChanged.length, 0);

    const unregistered = await api.post('/api/platform/hosting/deploy-module', {
      systemName: 'Product.SVC', coreFilesChanged: ['Libraries/Nop.Services/Orders/OrderService.cs'], prdId: 'PRD-SVC-001',
    }, SESSIONS.admin);
    assert.equal(unregistered.refused, true);
    assert.match(unregistered.message, /BR-PLT-041/);
    assert.ok(unregistered.register.includes('PRD-PLT-027'), 'the register is the authority');

    const registered = await api.post('/api/platform/hosting/deploy-module', {
      systemName: 'Product.PLT', coreFilesChanged: ['Libraries/Nop.Data/EntityRepository.cs'], prdId: 'PRD-PLT-027',
    }, SESSIONS.admin);
    assert.equal(registered.ok, true);
    assert.equal(registered.registeredCoreModification, 'PRD-PLT-027');
  });

  test('AC-PLT-015-01-03', async () => {
    // "they pass with no dependency on one cloud provider (the optional media plugins
    //  Misc.AzureBlob and Misc.CloudflareImages are not required; both are in
    //  InstallationConfig.DisabledPlugins by default)"
    for (const platform of ['AWS', 'Azure']) {
      for (const hostingKind of ['virtual machines', 'app services']) {
        const out = await api.post('/api/platform/hosting/cloud-smoke-test', { platform, hostingKind }, SESSIONS.admin);
        assert.equal(out.smokeTests, 'passed', `${platform} ${hostingKind}`);
        assert.equal(out.cloudNeutral, true);
        assert.deepEqual(out.providerSpecificDependencies, []);
        for (const media of out.optionalMediaPlugins) {
          assert.equal(media.required, false, `${media.systemName} is not required`);
          assert.equal(media.disabledByDefault, true, `${media.systemName} is in DisabledPlugins`);
        }
      }
    }
    const other = await api.post('/api/platform/hosting/cloud-smoke-test', { platform: 'GCP' }, SESSIONS.admin);
    assert.equal(other.ok, false, 'the criterion names AWS and Azure');
  });

  test('AC-PLT-015-01-04', async () => {
    // "the instance works with the database, application and client tiers separated"
    const out = await api.post('/api/platform/hosting/deployment-check', {
      nodes: [{ name: 'app-1', plugins: [] }],
      databaseHost: 'db-1',
      applicationHosts: ['app-1'],
    }, SESSIONS.admin);
    assert.equal(out.tiersSeparated, true);
    assert.equal(out.tiers.database, 'db-1');
    assert.deepEqual(out.tiers.application, ['app-1']);
    assert.equal(out.tiers.client, 'browser');

    const sameHost = await api.post('/api/platform/hosting/deployment-check', {
      nodes: [{ name: 'all-in-one', plugins: [] }],
      databaseHost: 'all-in-one',
      applicationHosts: ['all-in-one'],
    }, SESSIONS.admin);
    assert.equal(sameHost.tiersSeparated, false);
  });

  test('AC-PLT-015-01-05', async () => {
    // "they work on that provider: every product plugin uses FluentMigrator 8.0.1 migrations and
    //  the nopCommerce data layer, with no provider-specific SQL (BR-PLT-040)"
    const providers = await api.get('/api/platform/hosting/providers', SESSIONS.admin);
    assert.deepEqual(providers.dataProviders, ['SqlServer', 'MySQL', 'PostgreSQL']);

    for (const [provider, version] of [['PostgreSQL', null], ['MySQL', '8.0'], ['MySQL', '8.4'], ['SqlServer', null]]) {
      const out = await api.get(`/api/platform/hosting/data-provider?provider=${provider}${version ? `&version=${version}` : ''}`, SESSIONS.admin);
      assert.equal(out.supported, true, `${provider} ${version ?? ''}`);
      assert.ok(out.plugins.length >= 20, 'every product plugin is checked');
      for (const plugin of out.plugins) {
        assert.match(plugin.migrations, /FluentMigrator 8\.0\.1/);
        assert.equal(plugin.dataAccess, 'the nopCommerce data layer (IRepository<>)');
        assert.equal(plugin.providerSpecificSql, false);
      }
      assert.equal(out.rule, 'BR-PLT-040');
    }
    const old = await api.get('/api/platform/hosting/data-provider?provider=MySQL&version=5.7', SESSIONS.admin);
    assert.equal(old.refused, true, '5.00.1 ships only the MySQL 8 type map');
    assert.equal(old.minimumVersion, '8.0');
  });

  test('AC-PLT-015-01-06', async () => {
    // "the smoke tests pass on that server" - Windows Server 2019 or newer with the .NET 10
    // runtime nopCommerce 5.00 requires
    const ok = await api.post('/api/platform/hosting/server-smoke-test', {
      os: 'Windows Server 2022', runtime: '.NET 10',
    }, SESSIONS.admin);
    assert.equal(ok.ok, true);
    assert.equal(ok.smokeTests, 'passed');
    assert.equal(ok.baseline.os, 'Windows Server 2019 or newer');
    assert.equal(ok.baseline.runtime, '.NET 10');

    const oldServer = await api.post('/api/platform/hosting/server-smoke-test', {
      os: 'Windows Server 2016', runtime: '.NET 10',
    }, SESSIONS.admin);
    assert.equal(oldServer.ok, false);
    assert.ok(oldServer.problems.some((p) => /2019 or newer/.test(p)));

    const oldRuntime = await api.post('/api/platform/hosting/server-smoke-test', {
      os: 'Windows Server 2019', runtime: '.NET 8',
    }, SESSIONS.admin);
    assert.equal(oldRuntime.ok, false);
    assert.ok(oldRuntime.problems.some((p) => /\.NET 10/.test(p)));
  });
});

describe('PRD-PLT-021 product release and upgrade management', () => {
  before(async () => {
    await api.post('/api/platform/instances/provision', {
      clientCode: 'REL', release: 'release-5.00.1', packSet: ['global', 'MW', 'postal-logistics', 'REL'],
    }, SESSIONS.admin);
  });

  test('AC-PLT-021-01-01', async () => {
    // "it is deployed to the test instance first, the regression set passes there, and only then
    //  is it deployed to the live instance (BR-PLT-060)"
    const tooSoon = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-LIVE', fromVersion: 'release-5.00.1', toVersion: 'release-5.00.2',
    }, SESSIONS.admin);
    assert.equal(tooSoon.refused, true);
    assert.match(tooSoon.message, /BR-PLT-060/);

    const onTest = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-TEST', fromVersion: 'release-5.00.1', toVersion: 'release-5.00.2',
    }, SESSIONS.admin);
    assert.equal(onTest.ok, true);
    assert.equal(onTest.run.status, 'TestDeployed');
    assert.equal(onTest.run.nopCommerceTag, 'release-5.00.2');
    assert.ok(onTest.run.plugins.length >= 20, 'the release is the tag plus the product plugins, each with a version');

    const checked = await api.post('/api/platform/releases/post-upgrade-check', { runId: onTest.run.id }, SESSIONS.admin);
    assert.equal(checked.ok, true, JSON.stringify(checked.checks));
    assert.equal(checked.run.status, 'TestPassed');

    const live = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-LIVE', fromVersion: 'release-5.00.1', toVersion: 'release-5.00.2',
    }, SESSIONS.admin);
    assert.equal(live.ok, true, 'only now may it reach the live instance');
    assert.equal(live.run.instanceRole, 'Live');
  });

  test('AC-PLT-021-01-02', async () => {
    // "native upgrade migrations (Libraries/Nop.Data/Migrations/UpgradeTo*) and plugin updates
    //  (IPluginService.UpdatePluginsAsync at AppStarted) run, and the instance records the release
    //  version"
    const out = await api.post('/api/platform/releases/application-start', {
      instanceCode: 'REL-TEST', release: 'release-5.00.1',
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.ok(out.migrationsRun.some((m) => /Migrations\/UpgradeTo/.test(m)), 'the native upgrade migrations');
    assert.equal(out.pluginUpdate, 'IPluginService.UpdatePluginsAsync at AppStarted');
    assert.equal(out.releaseVersionRecorded, 'release-5.00.1');
    const profile = await api.get('/api/platform/instances/REL-TEST', SESSIONS.admin);
    assert.equal(profile.releaseVersion, 'release-5.00.1');
  });

  test('AC-PLT-021-01-03', async () => {
    // "it reports incompatible plugins, re-validates the applied pack set against the new key
    //  catalogue (PLT-003), and checks the extension register (ADM-001); each failure appears as a
    //  system warning (SystemWarningCreatedEvent) and in the upgrade run report"
    const deployed = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-TEST', fromVersion: 'release-5.00.2', toVersion: 'release-5.00.3',
      plugins: [
        { systemName: 'Product.PLT', supportedVersions: ['5.00'], targetFramework: 'net10.0', version: '1.0' },
        { systemName: 'Other.Legacy', supportedVersions: ['4.90'], targetFramework: 'net8.0', version: '0.9' },
      ],
    }, SESSIONS.admin);
    const checked = await api.post('/api/platform/releases/post-upgrade-check', {
      runId: deployed.run.id,
      plugins: [
        { systemName: 'Product.PLT', supportedVersions: ['5.00'], targetFramework: 'net10.0' },
        { systemName: 'Other.Legacy', supportedVersions: ['4.90'], targetFramework: 'net8.0' },
      ],
      pack: { settings: { 'catalogsettings.notaproperty': 1 } },
    }, SESSIONS.admin);
    assert.equal(checked.ok, false);
    const names = checked.checks.map((c) => c.check);
    assert.ok(names.includes('incompatible plugins'));
    assert.ok(names.includes('the applied pack set against the new key catalogue'));
    assert.ok(names.includes('the extension register'));
    const plugins = checked.checks.find((c) => c.check === 'incompatible plugins');
    assert.equal(plugins.result, 'failed');
    assert.equal(plugins.detail[0].systemName, 'Other.Legacy');
    const pack = checked.checks.find((c) => c.check === 'the applied pack set against the new key catalogue');
    assert.equal(pack.result, 'failed');
    assert.equal(pack.detail[0].messageKey, 'Plt.PackKeyUnknown');
    assert.ok(checked.systemWarnings.length >= 2, 'each failure is a system warning');
    assert.equal(checked.eventCode, 'Platform.UpgradeCheckFailed');
    assert.equal(checked.run.status, 'TestFailed', 'and the release does not reach live');
    const warnings = await api.get('/api/platform/releases/system-warnings', SESSIONS.admin);
    assert.ok(warnings.some((w) => /Post-upgrade check/.test(w.text)));
  });

  test('AC-PLT-021-01-04', async () => {
    // "the pre-upgrade database backup and the previous application and plugin folders are
    //  restored; the upgrade run is marked RolledBack (SM-PLT-05)"
    const onTest = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-TEST', fromVersion: 'release-5.00.1', toVersion: 'release-5.10.0',
    }, SESSIONS.admin);
    await api.post('/api/platform/releases/post-upgrade-check', { runId: onTest.run.id }, SESSIONS.admin);
    const live = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-LIVE', fromVersion: 'release-5.00.1', toVersion: 'release-5.10.0',
    }, SESSIONS.admin);

    const out = await api.post('/api/platform/releases/rollback', {
      runId: live.run.id, reason: 'the payment page failed the live check',
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.run.status, 'RolledBack');
    assert.match(out.restored.database, /pre-upgrade backup/);
    assert.match(out.restored.application, /app\.previous/);
    assert.match(out.restored.plugins, /Plugins\.previous/);

    const again = await api.post('/api/platform/releases/rollback', { runId: live.run.id }, SESSIONS.admin);
    assert.equal(again.rejected, true, 'SM-PLT-05 allows no transition out of RolledBack');
    assert.equal(again.stateModel, 'SM-PLT-05');
  });

  test('AC-PLT-021-01-05', async () => {
    // "the product fork is rebased on the new tag, each core commit tagged with its PRD ID is
    //  re-applied and the register-driven regression set is run"
    const out = await api.post('/api/platform/releases/adopt-tag', { tag: 'release-5.10.0' }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.rebasedOn, 'release-5.10.0');
    assert.ok(out.coreCommits.length >= 3, 'every registered core modification');
    for (const commit of out.coreCommits) {
      assert.ok(commit.prdId.startsWith('PRD-'), 'each commit is tagged with its PRD ID');
      assert.equal(commit.reapplied, true);
    }
    assert.ok(out.coreCommits.some((c) => c.prdId === 'PRD-PLT-018'));
    assert.equal(out.registerDriven, true);
    assert.match(out.basis, /L1 section 6\.2 principle 2/);
  });

  test('AC-PLT-021-01-06', async () => {
    // "the values of ordersettings.returnrequest* and numberofdaysreturnrequestavailable are
    //  copied to returnrequestsettings.*, the removed phone-validation keys are deleted, and the
    //  applied pack set is then re-validated (PLT-003); keys still named the 4.90 way in a client
    //  pack are reported as pack errors (Plt.PackKeyUnknown)"
    await saveSettingAsync('ordersettings.returnrequestsenabled', true, 0);
    await saveSettingAsync('ordersettings.numberofdaysreturnrequestavailable', 30, 0);
    await saveSettingAsync('customersettings.phonenumbervalidationuseregex', true, 0);

    const out = await api.post('/api/platform/releases/setting-migration', {
      pack: { settings: { 'ordersettings.returnrequestsenabled': true, 'customersettings.phonenumbervalidationrule': '^.*$' } },
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.ok(out.copied.some((c) => c.from === 'ordersettings.returnrequestsenabled' && c.to === 'returnrequestsettings.returnrequestsenabled'));
    assert.ok(out.copied.some((c) => c.to === 'returnrequestsettings.numberofdaysreturnrequestavailable'));
    assert.equal(await getSettingAsync('returnrequestsettings.returnrequestsenabled', 0, null), true);
    assert.equal(await getSettingAsync('returnrequestsettings.numberofdaysreturnrequestavailable', 0, null), 30);
    assert.ok(out.deleted.some((d) => d.key === 'customersettings.phonenumbervalidationuseregex'));
    assert.equal(await getSettingAsync('customersettings.phonenumbervalidationuseregex', 0, null), null);
    assert.equal(out.packRevalidated, true);
    assert.ok(out.legacyKeys.length >= 2, 'the 4.90 names in the pack are reported');
    for (const legacy of out.legacyKeys) assert.equal(legacy.messageKey, 'Plt.PackKeyUnknown');
  });

  test('AC-PLT-021-01-07', async () => {
    // "the plugin targets net10.0, declares SupportedVersions "5.00" in plugin.json, references
    //  FluentMigrator 8.0.1 and calls only the asynchronous APIs; a plugin without a 5.00 build is
    //  reported in IPluginsInfo.IncompatiblePlugins and is not loaded, and the release is not
    //  deployed to a live instance (BR-PLT-097)"
    const release = await api.get('/api/platform/releases', SESSIONS.admin);
    assert.equal(release.baseline.targetFramework, 'net10.0');
    assert.deepEqual(release.baseline.supportedVersions, ['5.00']);
    assert.equal(release.baseline.fluentMigrator, '8.0.1');
    assert.equal(release.baseline.apis, 'asynchronous only');
    for (const family of ['NopStation', 'Nop-Templates', 'FoxNetSoft', 'AFR extensions']) {
      assert.ok(release.baseline.thirdPartyFamilies.includes(family));
    }
    for (const plugin of release.plugins) {
      assert.ok(plugin.supportedVersions.includes('5.00'), `${plugin.systemName} declares 5.00`);
      assert.equal(plugin.targetFramework, 'net10.0');
      assert.equal(plugin.asyncOnly, true);
    }

    const bad = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-TEST', fromVersion: 'release-5.00.1', toVersion: 'release-5.20.0',
      plugins: [
        { systemName: 'Product.PLT', supportedVersions: ['5.00'], targetFramework: 'net10.0' },
        { systemName: 'NopStation.Legacy', supportedVersions: ['4.90'], targetFramework: 'net8.0' },
        { systemName: 'FoxNetSoft.Old', supportedVersions: ['5.00'], targetFramework: 'net8.0' },
        { systemName: 'AFR.Sync', supportedVersions: ['5.00'], targetFramework: 'net10.0', fluentMigratorVersion: '3.3.2' },
        { systemName: 'Nop-Templates.Theme', supportedVersions: ['5.00'], targetFramework: 'net10.0', usesSynchronousApis: true },
      ],
    }, SESSIONS.admin);
    assert.ok(bad.incompatiblePlugins.length === 4, JSON.stringify(bad.incompatiblePlugins));
    assert.ok(bad.incompatiblePlugins.every((p) => p.loaded === false), 'none is loaded');
    const cleared = await api.post('/api/platform/releases/post-upgrade-check', {
      runId: bad.run.id,
      plugins: [{ systemName: 'Product.PLT', supportedVersions: ['5.00'], targetFramework: 'net10.0' }],
      pack: { settings: {} },
    }, SESSIONS.admin);
    assert.equal(cleared.run.status, 'TestPassed', 'with the incompatible plugins out, the test instance passes');
    const toLive = await api.post('/api/platform/releases/deploy', {
      instanceCode: 'REL-LIVE', fromVersion: 'release-5.00.1', toVersion: 'release-5.20.0',
      plugins: [{ systemName: 'NopStation.Legacy', supportedVersions: ['4.90'], targetFramework: 'net8.0' }],
    }, SESSIONS.admin);
    assert.equal(toLive.refused, true, 'the release is not deployed to a live instance');
    assert.match(toLive.message, /BR-PLT-097/);
  });
});

describe('PRD-PLT-026 hosting profile and sizing NFR', () => {
  test('AC-PLT-026-01-01', async () => {
    // "it lists every component hosted (application, database, cache, search engine, data
    //  warehouse, API gateway), its resource needs, and states the Malawi Post figures ... with
    //  whether the planned components fit within them"
    const denied = await api.get('/api/platform/hosting/profile', SESSIONS.buyer);
    assert.equal(denied.denied, true);

    for (const deploymentType of ['single node', 'web farm']) {
      const out = await api.get(`/api/platform/hosting/profile?deploymentType=${encodeURIComponent(deploymentType)}`, SESSIONS.admin);
      assert.equal(out.ok, true);
      assert.equal(out.deploymentType, deploymentType);
      assert.deepEqual(out.components.map((c) => c.component),
        ['application', 'database', 'cache', 'search engine', 'data warehouse', 'API gateway']);
      for (const component of out.components) {
        assert.equal(component.hosted, true);
        assert.equal(typeof component.resourceNeeds.cores, 'number', `${component.code} states its resource needs`);
        assert.equal(typeof component.resourceNeeds.ramGb, 'number');
        assert.equal(typeof component.resourceNeeds.storageGb, 'number');
      }
      assert.deepEqual(out.malawiPostFigures, {
        cores: 4, coreClockGhz: 2.0, ramGb: 8, storageTb: 2, hosting: 'cloud hosting for the first 6 months', basis: 'REQ-MPC-HST-002',
      });
      assert.equal(typeof out.fitsWithinFigures, 'boolean', 'the profile says whether the components fit');
      assert.equal(out.fitsWithinFigures, false, 'ten cores and 24 GB do not fit 4 cores and 8 GB');
      assert.equal(out.plannedTotals.cores, 10);
      assert.equal(out.plannedTotals.ramGb, 24);
    }
    const wrong = await api.get('/api/platform/hosting/profile?deploymentType=serverless', SESSIONS.admin);
    assert.equal(wrong.ok, false, 'the deployment types are single node and web farm');
  });

  test('AC-PLT-026-01-02', async () => {
    // "the profile shows the sizing that follows the decision - held by C-SIZE"
    const out = await api.get('/api/platform/hosting/profile', SESSIONS.admin);
    assert.equal(out.heldBy, 'C-SIZE');
    assert.equal(out.label, 'Prototype default - decision C-SIZE pending');
    assert.equal(out.sizingReading, 'ceiling', 'the prototype default reads the figures as a ceiling');
    assert.match(out.readings.ceiling, /must fit within 4 cores/);
    assert.match(out.readings.floor, /minimum/);
    assert.match(out.basis, /C-SIZE/);

    // with a component's resource need unset the profile states no total rather than inventing one
    await deleteSettingAsync('plt.hosting.cache.cores', 0);
    const incomplete = await api.get('/api/platform/hosting/profile', SESSIONS.admin);
    assert.equal(incomplete.plannedTotals, null);
    assert.equal(incomplete.fitsWithinFigures, null, 'no hidden default');
    assert.ok(incomplete.notStatedInSource.includes('plt.hosting.cache.cores'));
    assert.match(incomplete._notStatedInSource, /no hidden default/);
    await saveSettingAsync('plt.hosting.cache.cores', 1, 0);
  });
});

describe('PRD-PLT-024 the exchange-rate provider framework', () => {
  test('AC-PLT-024-01-01', async () => {
    // "the provider returns rates relative to the primary exchange-rate currency and the task
    //  updates Currency.Rate for each matching currency"
    const providers = await api.get('/api/platform/currencies/providers', SESSIONS.admin);
    assert.ok(providers.some((p) => p.interfaceName === 'IExchangeRateProvider'), 'IC-PLT-06');
    const systemName = providers[0].systemName;

    const notSelected = await api.post('/api/platform/currencies/update-rates', {}, SESSIONS.admin);
    assert.equal(notSelected.ran, false, 'nothing runs until the provider is selected and auto-update is on');

    const selected = await api.post('/api/platform/currencies/providers/select', {
      systemName, autoUpdate: true,
    }, SESSIONS.admin);
    assert.equal(selected.ok, true);
    assert.equal(selected.autoUpdateEnabled, true);
    assert.equal(selected.task, 'UpdateExchangeRateTask');

    await api.post('/api/platform/currencies/primary', { storeCurrency: 'USD', exchangeRateCurrency: 'USD' }, SESSIONS.admin);
    await api.post('/api/platform/currencies/rate', { code: 'KES', rate: 129.5 }, SESSIONS.admin);
    await saveSettingAsync('plt.rateprovider.tolerance', 0.5, 1);

    const run = await api.post('/api/platform/currencies/update-rates', {}, SESSIONS.admin);
    assert.equal(run.ok, true);
    assert.equal(run.base, 'USD', 'rates relative to the primary exchange-rate currency');
    assert.ok(run.updated.some((u) => u.currencyCode === 'KES' && u.to === 129.5));
    assert.ok(run.updated.some((u) => u.currencyCode === 'MWK'));
    const kes = await repository('Currency').getOneAsync((c) => c.code === 'KES');
    assert.equal(Number(kes.rate), 129.5, 'Currency.Rate is updated');
    const unknown = await api.post('/api/platform/currencies/providers/select', { systemName: 'No.Such' }, SESSIONS.admin);
    assert.equal(unknown.ok, false);
  });

  test('AC-PLT-024-01-02', async () => {
    // "no rate is changed and the error is written to the system log"
    const before = (await repository('Currency').getAllAsync()).map((c) => [c.code, Number(c.rate)]);
    await api.post('/api/platform/currencies/primary', { exchangeRateCurrency: 'KES' }, SESSIONS.admin);
    const run = await api.post('/api/platform/currencies/update-rates', {}, SESSIONS.admin);
    assert.equal(run.failed, true, 'the source has no rates relative to KES');
    assert.equal(run.ratesChanged, 0);
    assert.equal(run.systemLogEntry.level, 'Error');
    assert.equal(run.systemLogEntry.source, 'UpdateExchangeRateTask');
    const after = (await repository('Currency').getAllAsync()).map((c) => [c.code, Number(c.rate)]);
    assert.deepEqual(after, before, 'no rate changed');
    const log = await api.get('/api/platform/system-log?source=UpdateExchangeRateTask', SESSIONS.admin);
    assert.ok(log.some((l) => l.level === 'Error'));
    await api.post('/api/platform/currencies/primary', { exchangeRateCurrency: 'USD' }, SESSIONS.admin);
  });

  test('AC-PLT-024-01-03', async () => {
    // "that rate is left out of the result, so it is not applied, and the deviation is logged for
    //  finance staff" (BR-PLT-070)
    await saveSettingAsync('plt.rateprovider.tolerance', 0.02, 1);
    await api.post('/api/platform/currencies/rate', { code: 'KES', rate: 100 }, SESSIONS.admin);
    const run = await api.post('/api/platform/currencies/update-rates', {}, SESSIONS.admin);
    assert.equal(run.ok, true);
    const leftOut = run.leftOut.find((l) => l.currencyCode === 'KES');
    assert.ok(leftOut, 'the rate that moved too far is left out');
    assert.equal(leftOut.currentRate, 100);
    assert.equal(leftOut.sourceRate, 129.5);
    assert.equal(leftOut.tolerancePercent, 2);
    const kes = await repository('Currency').getOneAsync((c) => c.code === 'KES');
    assert.equal(Number(kes.rate), 100, 'so it is not applied');
    assert.equal(run.eventCode, 'Platform.RateNotApplied');
    const log = await api.get('/api/platform/system-log?source=UpdateExchangeRateTask', SESSIONS.admin);
    assert.ok(log.some((l) => l.level === 'Warning' && l.forRole === 'Finance'), 'logged for finance staff');

    // with no tolerance configured nothing is assumed
    await deleteSettingAsync('plt.rateprovider.tolerance', 1);
    await deleteSettingAsync('plt.rateprovider.tolerance', 0);
    const noTolerance = await api.post('/api/platform/currencies/update-rates', {}, SESSIONS.admin);
    assert.equal(noTolerance.tolerance, null);
    assert.match(noTolerance._notStatedInSource, /BR-PLT-070/);
    assert.deepEqual(noTolerance.leftOut, [], 'with no tolerance every rate the source returns is applied');
  });
});
