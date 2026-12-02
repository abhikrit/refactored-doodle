// Product.PLT - Platform foundation and multi-client configuration
// Spec: docs/prd/modules/PRD-PLT.md (wave 1 Foundation)
// Owns: the configuration pack loader (PLT-003), the feature registry (PLT-022) and the
// ISettingService override (PLT-004, decision OVR-REG - held by WF-ENG, so the prototype
// records settings changes in the audit trail instead of routing them to a workflow).

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import {
  applyClientAsync, availableClientsAsync, currentState, featureRegistryAsync, packInventory,
  settingsViewAsync, repoRoot,
} from './services/platform.js';
import {
  registryAsync, setFeatureAsync, stateAsync, isEnabledAsync, surfaceAsync, scheduledWorkAsync,
  implementingPlugin,
} from './services/registry.js';
import {
  setTypeOverrideAsync, setTransactionOverrideAsync, effectiveParameterAsync, deviationsAsync,
  isNativeSettingKey,
} from './services/overrides.js';
import {
  buildChain, applyPackChainAsync, validatePack, validateChain, discoverPacks, settingsCatalogue,
  runPackValidatorsAsync, packValidatorRegister,
  declaredSettingKeys, appliedPackSetsAsync, checksumOf, ARTEFACT_SERVICES, WRITE_LOCK_KEY,
} from '../../core/pack-loader.js';
import {
  controlledItemsAsync, controlledAsync, instanceRoleAsync, validateChangeAsync,
  saveSettingThroughControlAsync, changeSetsAsync, changeSetAsync, previewAsync, approveAsync,
  rejectAsync, applyChangeSetAsync, historyAsync, asOfAsync, requestRollbackAsync,
  snapshotAsync, compareSnapshots, changeSetFromDifferencesAsync, registerControlledType,
  registeredTypesAsync, PROTOTYPE_DEFAULT_LABEL,
} from './services/change-control.js';
import {
  exportConfigurationAsync, importConfigurationAsync, promoteAsync, cloneAsync,
  derivedPacksAsync, productRelease, INSTANCE_BOUND_KEYS,
} from './services/promotion.js';
import {
  brandingAsync, themeVariablesAsync, themesPerStoreAsync, documentBrandingAsync,
  setDocumentBrandingAsync, setLogoAsync, setThemeAsync, uploadLogoAsync,
} from './services/branding.js';
import {
  languagesAsync, addLanguageAsync, setLanguageStateAsync, selectorAsync, resourceForAsync,
  interfaceTextAsync, importResourceXmlAsync, coverageAsync, directionAsync, setResourceAsync,
  countriesAsync, addCountryAsync, importStatesCsvAsync, statesForCountryAsync, addressFormAsync,
  setDefaultLanguageAsync,
} from './services/localisation.js';
import {
  storesAsync, storeAsync, resolveStoreAsync, mapToStoresAsync, mappedStoresAsync,
  visibilityAsync, effectiveSettingAsync, settingAcrossStoresAsync, storefrontAsync,
} from './services/stores.js';
import {
  saveTipAsync, deleteTipAsync, tipsForAsync, saveTourAsync, tourForAsync, finishTourAsync,
  replayTourAsync, tourCompletionsAsync, adminFirstRunAsync, setDocumentationLinksAsync,
  tipsAsync, toursAsync, TOUR_ROLES,
} from './services/help.js';
import {
  registerRecordTypeAsync, recordTypesAsync, rulesScreenAsync, rulesAsync, saveRuleAsync,
  runRetentionAsync, runTrackingRetentionAsync, runsAsync, archiveAsync, archiveEntryAsync,
  nativeTasksAsync, holdReasonAsync, recordTypeAsync, ACTIONS, LAYERS, RETENTION_LOCK_KEY,
} from './services/retention.js';
import {
  provisionAsync, recordUatSignOffAsync, runGoLiveChecklistAsync, setStatusAsync as setInstanceStatusAsync,
  instancesAsync, instanceAsync, provisioningRunsAsync, isolationReportAsync, storeSeparationCheckAsync,
  createInstanceAccountAsync, writeInstanceRecordAsync, signInAtInstanceAsync, instanceDataAsync,
  GO_LIVE_CHECKLIST, ISOLATION_CHECKLIST, INSTANCE_STATE, PROVISIONING_STEPS,
} from './services/instances.js';
import {
  registerMonitoringAdapters, healthAsync, recordTelemetryAsync, usageDashboardAsync,
  performanceDashboardAsync, saveAlertRuleAsync, alertRulesAsync, alertsAsync, evaluateMetricAsync,
  crossClientViewAsync, takeBackupAsync, backupsAsync, nativeBackupActionAsync,
  runFailoverTestAsync, restoreTestsAsync, backupReportAsync, KEY_TRANSACTIONS,
} from './services/monitoring.js';
import {
  saveStoreHostingAsync, saveHostingConfigAsync, hostingConfigAsync, resolveRequestAsync,
  sslChecklistAsync, deploymentCheckAsync, deployModuleAsync, cloudSmokeTestAsync,
  dataProviderSupportAsync, serverSmokeTestAsync, hostingProfileAsync, coreModificationsAsync,
  DATA_PROVIDERS, HOSTED_COMPONENTS, MPC_HOSTING_FIGURES, DEPLOYMENT_TYPES,
} from './services/hosting.js';
import {
  saveEmailAccountAsync, emailAccountsAsync, defaultEmailAccountAsync, senderForAsync,
  setTemplateAccountAsync, sendTestEmailAsync, emailDeliveryTestsAsync, AUTHENTICATION_METHODS,
  DNS_RECORDS,
} from './services/email-identity.js';
import {
  formatAsync, publishedCurrenciesAsync, primaryStoreCurrencyAsync, primaryExchangeRateCurrencyAsync,
  setPrimaryCurrenciesAsync, orderCurrencyAsync, setRateAsync, saveCurrencyAsync,
  registerRateProvider, rateProvidersAsync, activeRateProviderAsync, selectRateProviderAsync,
  runUpdateExchangeRateTaskAsync, exchangeRateRunsAsync, systemLogAsync, ROUNDING_TYPES,
} from './services/currency.js';
import {
  timeZoneSettingsAsync, displayDateAsync, setCustomerTimeZoneAsync, formatForLanguageAsync,
  fiscalSettingsAsync, setFiscalYearStartAsync, fiscalPeriodsAsync, periodForAsync, regroupAsync,
} from './services/regional.js';
import {
  responsiveTestPlanAsync, recordFindingAsync, closeFindingAsync, findingsAsync,
  incrementGateAsync, adminViewChangeAsync, setAccessibilityChoiceAsync, accessibilityChoiceAsync,
  accessibilityToggleAsync, TEST_VIEWPORTS, STANDARD as WCAG_STANDARD,
} from './services/accessibility.js';
import {
  deployReleaseAsync, applicationStartAsync, postUpgradeCheckAsync, rollbackAsync,
  adoptNopCommerceReleaseAsync, runSettingMigrationAsync, upgradeRunsAsync, upgradeRunAsync,
  systemWarningsAsync, releaseAsync, pluginDescriptorsAsync, checkPluginBaseline,
} from './services/releases.js';
import {
  uploadMigrationFilesAsync, dryRunAsync, runImportAsync, reconciliationReportAsync,
  migrationRunsAsync, migrationRunAsync, keyMapAsync, ENTITY_TYPES as MIGRATION_ENTITY_TYPES,
} from './services/migration.js';
import {
  registerTranslationContract, registerTranslationServices, setStatusAsync as setTranslationStatusAsync,
  statusesAsync, exportForTranslationAsync, importTranslationAsync, coverageReportAsync,
  markCheckedAsync, sourceTextChangedAsync, aiDraftWrittenAsync, preTranslateAsync,
  TRANSLATION_STATUS,
} from './services/translation.js';
import {
  registerIdempotencyContract, registerRowVersionedEntity, rowVersionedEntitiesAsync,
  readForUpdateAsync, updateWithVersionAsync, idempotentAsync, apiWriteAsync,
  idempotencyRecordsAsync, IDEMPOTENCY_HEADER, STATE_CHANGING_METHODS,
} from './services/consistency.js';
import { declarePltKeys, registerPltPackValidation, keyCatalogueAsync } from './services/keys.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';

export default definePlugin({
  area: 'PLT',
  startupOrder: 3000,
  async install(ctx) {
    ctx.providers.claimOverride('ISettingService', {
      owner: 'Product.PLT',
      feature: 'PRD-PLT-004',
      startupOrder: 3000,
      note: 'Settings change control. Held by WF-ENG: the prototype default records the change in the SEC-004 trail and labels the feature "Prototype default - decision WF-ENG pending".',
    });

    // PRD-PLT-013 configures multi-store and owns the read side of the native store-mapping
    // service; PRD-SEC-004 owns the save side (BR-SEC-011), which is a separate register entry.
    ctx.providers.claimOverride('StoreMappingService.AuthorizeAsync', {
      owner: 'Product.PLT',
      feature: 'PRD-PLT-013',
      startupOrder: 3000,
      note: 'store-scoped catalogue, search and purchase: an entity with LimitedToStores set is available only in the stores its StoreMapping rows name.',
    });

    const r = Router();
    r.get('/clients', (req, res) => res.json(availableClientsAsync()));
    r.get('/state', (req, res) => {
      const s = currentState();
      res.json({ clientId: s.clientId, storeId: s.storeId, seed: s.seed, chain: s.report?.chain ?? [] });
    });
    r.get('/packs', (req, res) => res.json(packInventory()));
    r.get('/packs/report', (req, res) => res.json(currentState().report));
    r.post('/packs/apply', async (req, res, next) => {
      try {
        const { clientId, storeId = 1 } = req.body ?? {};
        const state = await applyClientAsync({ clientId, storeId, actor: req.actorEmail ?? 'platform' });
        res.json({ clientId: state.clientId, storeId: state.storeId, seed: state.seed, chain: state.report.chain });
      } catch (err) { next(err); }
    });
    r.get('/settings', async (req, res, next) => {
      try { res.json(await settingsViewAsync()); } catch (err) { next(err); }
    });
    r.get('/features', async (req, res, next) => {
      try { res.json(await featureRegistryAsync({ storeId: Number(req.query.storeId ?? 1) })); } catch (err) { next(err); }
    });
    // IC-PLT-03: a module registers its own controlled configuration type. PAY-018 risk rules
    // are the example the chapter names, so the prototype registers them here on PAY's behalf
    // until the PAY module is built.
    registerControlledType({
      typeCode: 'pay.riskrule',
      owningModule: 'Product.PAY',
      impact: 'High',
      validate: async ({ value }) => (typeof value?.enabled === 'boolean'
        ? { errors: [] }
        : { errors: ['a risk rule is enabled or disabled'] }),
      preview: async () => {
        const orders = await ctx.repository('Order').getAllAsync((o) => ['Pending', 'Processing'].includes(o.orderStatus));
        return { impacts: [{ what: 'open orders checked by this rule', count: orders.length }] };
      },
      apply: async (item) => ctx.settings.saveSettingAsync(item.key, item.newValue, item.storeId, 'change-set'),
      readCurrent: async (item) => ctx.settings.getSettingAsync(item.key, item.storeId, null),
    });

    // IC-PLT-08: the record types of modules that are not built in this prototype are registered
    // here, so the retention rules screen offers a rule for each of them, as
    // AC-PLT-020-01-07 requires. The owning module registers its own once it is built.
    for (const descriptor of [
      {
        code: 'orders', owningModule: 'Product.ORD', entity: 'Order', dateField: 'createdOnUtc', allowedActions: ['Archive', 'Anonymise', 'Delete'], personalData: true, anonymiseFields: ['customerEmail', 'customerPhone', 'billingAddress', 'shippingAddress'], note: 'REQ-MPC-FR-322; registered here until PRD-ORD is built',
      },
      {
        code: 'payments', owningModule: 'Product.PAY', entity: 'PaymentTransaction', dateField: 'createdOnUtc', allowedActions: ['Archive', 'Delete'], holdCheckName: 'an open payment', holdCheck: async (row) => ['Pending', 'Authorised', 'Authorized', 'RefundPending', 'Disputed'].includes(row?.status), note: 'REQ-MPC-FR-322; registered here until PRD-PAY is built',
      },
      {
        code: 'logs', owningModule: 'Product.ADM', entity: 'Log', dateField: 'createdOnUtc', allowedActions: ['Delete', 'Archive'], note: 'the native ClearLogTask reads CommonSettings.ClearLogOlderThanDays, which the rule sets',
      },
      {
        code: 'crm.tickets', owningModule: 'Product.CRM', entity: 'SupportTicket', dateField: 'createdOnUtc', allowedActions: ['Archive', 'Anonymise', 'Delete'], personalData: true, moduleBuilt: false, holdCheckName: 'an open ticket', note: 'support tickets (REQ-MPC-FR-322); registered here until PRD-CRM is built',
      },
      {
        code: 'crm.calllogs', owningModule: 'Product.CRM', entity: 'CallLog', dateField: 'createdOnUtc', allowedActions: ['Archive', 'Delete'], personalData: true, moduleBuilt: false,
      },
      {
        code: 'crm.inboundmessages', owningModule: 'Product.CRM', entity: 'InboundMessage', dateField: 'createdOnUtc', allowedActions: ['Archive', 'Delete'], personalData: true, moduleBuilt: false,
      },
      {
        code: 'crm.ratings', owningModule: 'Product.CRM', entity: 'Rating', dateField: 'createdOnUtc', allowedActions: ['Anonymise', 'Delete'], personalData: true, moduleBuilt: false,
      },
      {
        code: 'ai.chattranscripts', owningModule: 'Product.AI', entity: 'ChatTranscript', dateField: 'createdOnUtc', allowedActions: ['Archive', 'Anonymise', 'Delete'], personalData: true, moduleBuilt: false, note: 'PRD-AI-003 chat transcripts',
      },
    ]) registerRecordTypeAsync(descriptor);

    // the contracts and the external systems of this module (sections 12.1 and 12.2)
    registerTranslationContract();            // IC-PLT-09 translation status, the only writer
    registerIdempotencyContract();            // IC-PLT-07 idempotent request
    const mocks = ctx.mocks ?? null;
    if (mocks) {
      // IC-PLT-05 the provisioning pipeline, PLT-014 monitoring, PLT-016 backup and recovery
      const pipeline = mocks['Platform.ProvisioningPipeline'] ?? null;
      if (pipeline) {
        ctx.providers.registerProvider('IC-PLT-05', {
          owner: 'Product.PLT', feature: 'PRD-PLT-001', external: true, ...pipeline,
        });
      }
      registerMonitoringAdapters(mocks);
      registerTranslationServices(mocks);
      // IC-PLT-06: the rate source stands behind a rate-provider plugin (KG-15, not named)
      const rateSource = mocks['Platform.ExchangeRateSource'] ?? null;
      if (rateSource) {
        registerRateProvider({
          systemName: rateSource.systemName,
          external: true,
          getCurrencyLiveRatesAsync: rateSource.getCurrencyLiveRatesAsync,
        });
      }
    }

    // BR-PLT-081: the entities the prototype carries a row version on. Which core tables carry
    // RowVersion is not stated in source, so each owning module registers its own.
    for (const entity of [
      { entity: 'Product', owningModule: 'Product.CAT' },
      { entity: 'Order', owningModule: 'Product.ORD' },
      { entity: 'Customer', owningModule: 'Product.IAM' },
      { entity: 'Shipment', owningModule: 'Product.LOG' },
    ]) registerRowVersionedEntity({ ...entity, note: 'registered core modification PRD-PLT-027 (L1 section 6.3)' });

    // the PLT key catalogue and its pack rule (section 10.2, BR-PLT-013, BR-PLT-014)
    declarePltKeys();
    registerPltPackValidation();

    // BR-PLT-096: the event codes PLT registers through IC-TRK-04 at installation
    for (const [code, feature, content] of [
      ['Platform.ChangeSetPending', 'PRD-PLT-004', 'Change set %ChangeSet.Id% is waiting for approval: %ChangeSet.Reason%.'],
      ['Platform.ChangeSetDecided', 'PRD-PLT-004', 'Change set %ChangeSet.Id% was %ChangeSet.Status%.'],
      ['Platform.PackApplyAttention', 'PRD-PLT-003', 'The configuration pack run %Run.Id% needs attention: %Run.Status%.'],
      ['Platform.UpgradeCheckFailed', 'PRD-PLT-021', 'The post-upgrade check %Check.Name% failed on %Instance.Code%.'],
      ['Platform.RateNotApplied', 'PRD-PLT-024', 'The %Currency.Code% rate moved %Rate.Movement%% and was not applied.'],
    ]) {
      registerEventCode({
        code,
        owner: 'Product.PLT',
        feature,
        category: 'System',
        defaultChannels: ['email'],
        content: { email: content },
      });
    }

    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };
    const gate = (permission) => async (req, res, next) => {
      if (!await ctx.security.authorizeAsync(permission, req.actor)) {
        return res.status(403).json({
          ok: false, denied: true, permission, message: `Access denied: ${permission} is required.`,
        });
      }
      return next();
    };

    /* ---------------------------------------- PRD-PLT-003 the pack loader --------------- */
    r.get('/packs/catalogue', send(() => {
      const cat = settingsCatalogue(repoRoot());
      return {
        nativeClasses: Object.fromEntries(Object.entries(cat.nativeClasses).map(([k, v]) => [k, Object.keys(v)])),
        productKeys: Object.keys(cat.productKeys ?? {}),
        removedIn500: cat.removedIn500,
        movedIn500: cat.movedIn500,
        removedPermissionsIn500: cat.removedPermissionsIn500,
        declaredByPlugins: declaredSettingKeys(),
        artefactServices: ARTEFACT_SERVICES,
      };
    }));
    r.post('/packs/validate', send(async (req) => {
      const stores = (await ctx.repository('Store').getAllAsync()).map((x) => x.code ?? String(x.id));
      const pack = req.body?.pack ?? {};
      return {
        problems: [
          ...validatePack(pack, { root: repoRoot(), stores }),
          ...await runPackValidatorsAsync(pack, { storeId: req.storeId, stores, root: repoRoot() }),
        ],
        checksum: checksumOf(pack),
        moduleRules: packValidatorRegister(),
      };
    }));
    r.post('/packs/validate-set', send((req) => ({ problems: validateChain(req.body?.chain ?? []) })));
    r.post('/packs/apply-chain', gate('Platform.Core.Packs.CreateEditDelete'), send(async (req) => {
      const stores = (await ctx.repository('Store').getAllAsync()).map((x) => x.code ?? String(x.id));
      const chain = req.body?.chain
        ?? buildChain(repoRoot(), req.body?.clientId ?? currentState().clientId, req.body?.storeId ?? 1);
      try {
        return await applyPackChainAsync(chain, {
          storeId: req.body?.storeId ?? 1,
          replace: req.body?.replace !== false,
          actor: req.actorEmail ?? 'platform',
          stores,
          root: repoRoot(),
          conflictChoices: req.body?.conflictChoices ?? null,
          failFileWrite: req.body?.failFileWrite === true,
          failWrite: req.body?.failWrite ?? null,
          force: req.body?.force === true,
        });
      } catch (err) {
        return {
          status: 'Refused', refused: err.refused ?? [], problems: err.problems ?? [], message: err.message,
        };
      }
    }));
    r.get('/packs/applied', send(() => appliedPackSetsAsync()));
    r.get('/packs/deviations', send((req) => deviationsAsync(req.query)));
    r.get('/packs/lock', send(() => ({ lockKey: WRITE_LOCK_KEY })));
    r.get('/packs/parameter', send((req) => effectiveParameterAsync({
      typeCode: req.query.typeCode, parameter: req.query.parameter, storeId: Number(req.query.storeId ?? 1),
    })));
    r.post('/packs/parameter/type-override', send(async (req) => setTypeOverrideAsync({
      ...req.body, actor: req.actorEmail ?? 'administrator', storeId: req.storeId,
    })));
    r.post('/packs/parameter/transaction-override', send(async (req) => setTransactionOverrideAsync({
      ...req.body, actor: req.actorEmail ?? 'operator', storeId: req.storeId,
    })));
    r.get('/packs/native-key', send((req) => ({
      key: req.query.key, nativeSetting: isNativeSettingKey(req.query.key),
    })));

    /* ------------------------------------------- PRD-PLT-022 the feature registry ------- */
    r.get('/registry', send(async (req) => registryAsync({
      storeId: Number(req.query.storeId ?? 1), actor: req.actor, area: req.query.area ?? null,
    })));
    r.post('/registry/features', send(async (req) => setFeatureAsync({
      featureId: req.body?.featureId,
      enabled: req.body?.enabled === true,
      storeId: req.body?.storeId ?? null,
      actor: req.actor,
      by: req.actorEmail ?? 'administrator',
    })));
    r.get('/registry/features/:id', send((req) => stateAsync({
      featureId: req.params.id, storeId: Number(req.query.storeId ?? 1),
    })));
    r.get('/registry/features/:id/enabled', send(async (req) => ({
      featureId: req.params.id,
      enabled: await isEnabledAsync(req.params.id, Number(req.query.storeId ?? 1)),
      contract: 'IC-PLT-02 IsEnabled',
      plugin: implementingPlugin(req.params.id),
    })));
    r.get('/registry/features/:id/surface', send((req) => surfaceAsync({
      featureId: req.params.id, storeId: Number(req.query.storeId ?? 1),
    })));
    r.get('/registry/features/:id/scheduled-work', send((req) => scheduledWorkAsync({ featureId: req.params.id })));

    /* ------------------------------------------- PRD-PLT-004 settings change control ---- */
    r.get('/change-control', send(async (req) => ({
      controlledItems: await controlledItemsAsync(req.storeId),
      instanceRole: await instanceRoleAsync(req.storeId),
      registeredTypes: await registeredTypesAsync(),
      heldBy: 'WF-ENG',
      prototypeDefaultLabel: PROTOTYPE_DEFAULT_LABEL,
      contract: 'IC-PLT-03',
    })));
    r.get('/change-control/controlled', send((req) => controlledAsync(req.query.key, req.storeId)));
    r.post('/change-control/validate', send((req) => validateChangeAsync({ ...req.body, storeId: req.storeId })));
    r.post('/change-control/settings', send(async (req) => saveSettingThroughControlAsync({
      ...req.body, actor: req.actorEmail ?? 'administrator',
    })));
    r.get('/change-control/sets', send((req) => changeSetsAsync(req.query)));
    r.get('/change-control/sets/:id', send((req) => changeSetAsync(Number(req.params.id))));
    r.get('/change-control/sets/:id/preview', send((req) => previewAsync({ changeSetId: Number(req.params.id) })));
    r.post('/change-control/sets/:id/approve', send(async (req) => approveAsync({
      changeSetId: Number(req.params.id), actor: req.actor, by: req.actorEmail, storeId: req.storeId,
    })));
    r.post('/change-control/sets/:id/reject', send(async (req) => rejectAsync({
      changeSetId: Number(req.params.id), reason: req.body?.reason, actor: req.actor, by: req.actorEmail, storeId: req.storeId,
    })));
    r.get('/change-control/history', send(async (req) => historyAsync({
      key: req.query.key ?? null,
      actor: req.query.actor ?? null,
      storeId: req.query.storeId === undefined ? null : Number(req.query.storeId),
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      requester: req.query.gated === 'true' ? req.actor : null,
    })));
    r.get('/change-control/as-of', send((req) => asOfAsync({ at: req.query.at, storeId: req.storeId })));
    r.post('/change-control/rollback', send(async (req) => requestRollbackAsync({
      ...req.body, actor: req.actorEmail ?? 'administrator',
    })));
    r.get('/change-control/snapshot', send((req) => snapshotAsync({
      storeId: Number(req.query.storeId ?? 0), label: req.query.label ?? 'now',
    })));
    r.post('/change-control/compare', send((req) => compareSnapshots({ left: req.body?.left, right: req.body?.right })));
    r.post('/change-control/from-differences', send(async (req) => changeSetFromDifferencesAsync({
      ...req.body, actor: req.actorEmail ?? 'administrator',
    })));
    r.post('/change-control/apply', send(async (req) => applyChangeSetAsync({
      changeSetId: Number(req.body?.changeSetId), actor: req.actorEmail, storeId: req.storeId,
    })));

    /* ---------------------------- PRD-PLT-005 export, import, promotion and clone ------- */
    r.get('/promotion/release', send(() => ({ productRelease: productRelease(), instanceBoundKeys: INSTANCE_BOUND_KEYS })));
    r.post('/promotion/export', send(async (req) => exportConfigurationAsync({
      actor: req.actor, by: req.actorEmail, instanceCode: req.body?.instanceCode ?? null, storeId: req.storeId, excludeInstanceBound: req.body?.excludeInstanceBound === true,
    })));
    r.post('/promotion/import', send(async (req) => importConfigurationAsync({
      pack: req.body?.pack,
      manifest: req.body?.manifest,
      actor: req.actor,
      by: req.actorEmail,
      storeId: req.storeId,
      countryPackId: req.body?.countryPackId ?? null,
      conflictChoices: req.body?.conflictChoices ?? null,
      conflictChoice: req.body?.conflictChoice ?? null,
    })));
    r.post('/promotion/promote', send(async (req) => promoteAsync({
      testSnapshot: req.body?.testSnapshot, keys: req.body?.keys ?? null, actor: req.actor, by: req.actorEmail, storeId: req.body?.storeId ?? 0,
    })));
    r.post('/promotion/clone', send(async (req) => cloneAsync({
      ...req.body, actor: req.actor, by: req.actorEmail, storeId: req.storeId,
    })));
    r.get('/promotion/derived', send(() => derivedPacksAsync()));

    /* ---------------------------------------- PRD-PLT-006 branding and theme ----------- */
    r.get('/branding', send((req) => brandingAsync({ storeId: Number(req.query.storeId ?? req.storeId) })));
    r.get('/branding/theme', send((req) => themeVariablesAsync({ storeId: Number(req.query.storeId ?? req.storeId) })));
    r.get('/branding/themes', send(() => themesPerStoreAsync()));
    r.get('/branding/documents', send((req) => documentBrandingAsync({ storeId: Number(req.query.storeId ?? req.storeId) })));
    r.post('/branding/documents', send((req) => setDocumentBrandingAsync({ ...req.body, actor: req.actor })));
    r.post('/branding/logo/upload', send((req) => uploadLogoAsync({
      storeId: Number(req.body?.storeId ?? req.storeId),
      fileName: req.body?.fileName,
      contentType: req.body?.contentType ?? null,
      bytes: Buffer.from(req.body?.base64 ?? '', 'base64'),
      actor: req.actor,
    })));
    r.post('/branding/logo', send((req) => setLogoAsync({
      storeId: Number(req.body?.storeId ?? req.storeId), pictureId: req.body?.pictureId, actor: req.actor,
    })));
    r.post('/branding/theme', send((req) => setThemeAsync({
      storeId: Number(req.body?.storeId ?? req.storeId), theme: req.body?.theme, actor: req.actor,
    })));

    /* ---------------------------------------- PRD-PLT-009 languages and regions -------- */
    r.get('/languages', send(() => languagesAsync()));
    r.post('/languages', send((req) => addLanguageAsync({ ...req.body, actor: req.actor })));
    r.post('/languages/:id/state', send((req) => setLanguageStateAsync({
      languageId: Number(req.params.id), ...req.body, actor: req.actor,
    })));
    r.get('/languages/selector', send((req) => selectorAsync({ storeId: Number(req.query.storeId ?? req.storeId) })));
    r.get('/languages/coverage', send((req) => coverageAsync({ keys: req.query.keys ? String(req.query.keys).split(',') : null })));
    r.get('/languages/:id/direction', send((req) => directionAsync({
      languageId: Number(req.params.id), storeId: Number(req.query.storeId ?? req.storeId),
    })));
    r.get('/languages/:id/resource', send((req) => resourceForAsync({
      key: req.query.key, languageId: Number(req.params.id), storeId: Number(req.query.storeId ?? req.storeId),
    })));
    r.post('/languages/:id/resource', send(async (req) => ({
      ok: true,
      resource: await setResourceAsync({ languageId: Number(req.params.id), ...req.body, actor: req.actor }),
    })));
    r.post('/languages/:id/interface-text', send((req) => interfaceTextAsync({
      keys: req.body?.keys ?? [], languageId: Number(req.params.id), storeId: Number(req.body?.storeId ?? req.storeId),
    })));
    r.post('/languages/:id/import-xml', send((req) => importResourceXmlAsync({
      languageId: Number(req.params.id), xml: req.body?.xml, fileName: req.body?.fileName ?? 'language.xml', actor: req.actor,
    })));
    r.post('/languages/default', send((req) => setDefaultLanguageAsync({
      languageId: req.body?.languageId, storeId: Number(req.body?.storeId ?? 0), actor: req.actor,
    })));
    r.get('/countries', send(() => countriesAsync()));
    r.post('/countries', send((req) => addCountryAsync({ ...req.body, actor: req.actor })));
    r.post('/countries/:id/import-states', send((req) => importStatesCsvAsync({
      countryId: Number(req.params.id), csv: req.body?.csv, fileName: req.body?.fileName ?? 'states.csv', actor: req.actor,
    })));
    r.get('/countries/:id/states', send((req) => statesForCountryAsync(Number(req.params.id))));
    r.get('/address-form', send((req) => addressFormAsync({ countryId: req.query.countryId ? Number(req.query.countryId) : null })));

    /* ---------------------------------------- PRD-PLT-013 multi-store ------------------ */
    r.get('/stores', send(() => storesAsync()));
    r.get('/stores/resolve', send((req) => resolveStoreAsync({ host: req.query.host ?? null, storeId: req.query.storeId ?? req.storeId })));
    r.get('/stores/setting', send((req) => (req.query.allStores === 'true'
      ? settingAcrossStoresAsync(req.query.key)
      : effectiveSettingAsync({ key: req.query.key, storeId: Number(req.query.storeId ?? req.storeId) }))));
    r.get('/stores/visibility', send((req) => visibilityAsync({
      entity: req.query.entity ?? 'Product', entityId: Number(req.query.entityId), storeId: Number(req.query.storeId ?? req.storeId),
    })));
    r.get('/stores/mappings', send((req) => mappedStoresAsync(req.query.entity ?? 'Product', Number(req.query.entityId))));
    r.post('/stores/mappings', gate('Configuration.ManageStores'), send((req) => mapToStoresAsync({
      ...req.body, actor: req.actorEmail,
    })));
    r.get('/stores/:id/storefront', send(async (req) => storefrontAsync({ storeId: req.params.id, customer: req.actor })));
    r.get('/stores/:id', send((req) => storeAsync(req.params.id)));

    /* ---------------------------------------- PRD-PLT-019 help and tours --------------- */
    r.get('/help/tips', send((req) => tipsForAsync({
      route: req.query.route,
      role: req.query.role ?? null,
      languageId: Number(req.query.languageId ?? 1),
      storeId: Number(req.query.storeId ?? req.storeId),
    })));
    r.get('/help/tips/all', send(() => tipsAsync()));
    r.post('/help/tips', send((req) => saveTipAsync({ ...req.body, actor: req.actor })));
    r.delete('/help/tips/:id', send((req) => deleteTipAsync({ tipId: Number(req.params.id), actor: req.actor })));
    r.get('/help/tours', send(() => toursAsync()));
    r.get('/help/tours/roles', send(() => ({ roles: TOUR_ROLES })));
    r.post('/help/tours', send((req) => saveTourAsync({ ...req.body, actor: req.actor })));
    r.get('/help/tour', send((req) => tourForAsync({
      role: req.query.role,
      customerId: Number(req.query.customerId ?? req.actor?.id ?? 0),
      languageId: Number(req.query.languageId ?? 1),
    })));
    r.post('/help/tour/finish', send((req) => finishTourAsync({
      tourId: Number(req.body?.tourId), customerId: Number(req.body?.customerId ?? req.actor?.id ?? 0), status: req.body?.status,
    })));
    r.post('/help/tour/replay', send((req) => replayTourAsync({
      tourId: Number(req.body?.tourId), customerId: Number(req.body?.customerId ?? req.actor?.id ?? 0),
    })));
    r.get('/help/tour/completions', send((req) => tourCompletionsAsync(req.query.customerId ? Number(req.query.customerId) : null)));
    r.get('/help/admin-first-run', send((req) => adminFirstRunAsync({
      storeId: Number(req.query.storeId ?? req.storeId), languageId: Number(req.query.languageId ?? 1),
    })));
    r.post('/help/documentation-links', send((req) => setDocumentationLinksAsync({
      storeId: Number(req.body?.storeId ?? 0), show: req.body?.show, actor: req.actor,
    })));

    /* ---------------------------------------- PRD-PLT-020 retention and archival ------- */
    r.get('/retention/record-types', send(() => recordTypesAsync()));
    r.get('/retention/record-types/:code', send((req) => recordTypeAsync(req.params.code).then((t) => (t ? { ...t, holdCheck: undefined, hasHoldCheck: typeof t.holdCheck === 'function' } : { ok: false, message: 'no such record type' }))));
    r.get('/retention/rules', send(() => rulesScreenAsync()));
    r.get('/retention/rules/raw', send(() => rulesAsync()));
    r.post('/retention/rules', send((req) => saveRuleAsync({ ...req.body, actor: req.actor, storeId: req.storeId })));
    r.post('/retention/run', gate('Platform.Core.Retention.CreateEditDelete'), send((req) => runRetentionAsync({
      actor: req.actor,
      batchSize: Number(req.body?.batchSize ?? 100),
      recordType: req.body?.recordType ?? null,
      dryRun: req.body?.dryRun === true,
      storeId: req.storeId,
    })));
    r.post('/retention/run-tracking', gate('Platform.Core.Retention.CreateEditDelete'), send((req) => runTrackingRetentionAsync({
      actor: req.actor, storeId: req.storeId,
    })));
    r.get('/retention/runs', gate('Platform.Core.Retention.CreateEditDelete'), send(() => runsAsync()));
    r.get('/retention/archive', send((req) => archiveAsync({ recordType: req.query.recordType ?? null, requester: req.actor })));
    r.get('/retention/archive/:id', gate('Platform.Core.Retention.CreateEditDelete'), send((req) => archiveEntryAsync(Number(req.params.id))));
    r.get('/retention/native-tasks', send((req) => nativeTasksAsync({ storeId: req.storeId })));
    r.get('/retention/hold', send(async (req) => {
      const type = await recordTypeAsync(req.query.recordType);
      if (!type) return { ok: false, message: 'no such record type' };
      const row = await ctx.repository(type.entity).getByIdAsync(req.query.entityId);
      const reason = row ? await holdReasonAsync(type, row) : null;
      return {
        recordType: type.code, entityId: Number(req.query.entityId), held: Boolean(reason), reason, rule: 'BR-PLT-050',
      };
    }));
    r.get('/retention/lock', send(() => ({ lockKey: RETENTION_LOCK_KEY, actions: ACTIONS, layers: LAYERS })));


    /* ------------------------------- PRD-PLT-001 / 002 instances and isolation --------- */
    r.get('/instances', send((req) => instancesAsync({ clientCode: req.query.clientCode ?? null })));
    r.get('/instances/checklists', send(() => ({
      goLive: GO_LIVE_CHECKLIST, isolation: ISOLATION_CHECKLIST, states: INSTANCE_STATE, steps: PROVISIONING_STEPS,
    })));
    r.get('/instances/runs', send(() => provisioningRunsAsync()));
    r.get('/instances/:code', send((req) => instanceAsync(req.params.code)));
    r.post('/instances/provision', send((req) => provisionAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/instances/uat-sign-off', send((req) => recordUatSignOffAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/instances/go-live-checklist', send((req) => runGoLiveChecklistAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/instances/status', send((req) => setInstanceStatusAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/isolation', send((req) => isolationReportAsync({ customer: req.actor })));
    r.post('/isolation/store-separation', send((req) => storeSeparationCheckAsync(req.body ?? {})));
    r.post('/isolation/accounts', send((req) => createInstanceAccountAsync(req.body ?? {})));
    r.post('/isolation/records', send((req) => writeInstanceRecordAsync(req.body ?? {})));
    r.post('/isolation/sign-in', send((req) => signInAtInstanceAsync(req.body ?? {})));
    r.get('/isolation/data', send((req) => instanceDataAsync({ instanceCode: req.query.instanceCode, entity: req.query.entity ?? null })));

    /* -------------------------------------- PRD-PLT-007 / 015 / 026 hosting ------------ */
    r.post('/hosting/store', send((req) => saveStoreHostingAsync({ ...req.body, customer: req.actor })));
    r.get('/hosting/config', send(() => hostingConfigAsync()));
    r.post('/hosting/config', send((req) => saveHostingConfigAsync({ ...req.body, customer: req.actor })));
    r.post('/hosting/resolve', send((req) => resolveRequestAsync(req.body ?? {})));
    r.get('/hosting/ssl-checklist', send((req) => sslChecklistAsync({ customer: req.actor })));
    r.post('/hosting/deployment-check', send((req) => deploymentCheckAsync({ ...req.body, customer: req.actor })));
    r.post('/hosting/deploy-module', send((req) => deployModuleAsync({ ...req.body, customer: req.actor })));
    r.post('/hosting/cloud-smoke-test', send((req) => cloudSmokeTestAsync({ ...req.body, customer: req.actor })));
    r.get('/hosting/data-provider', send((req) => dataProviderSupportAsync({
      provider: req.query.provider, version: req.query.version ?? null, customer: req.actor, root: repoRoot(),
    })));
    r.get('/hosting/providers', send(() => ({ dataProviders: DATA_PROVIDERS })));
    r.post('/hosting/server-smoke-test', send((req) => serverSmokeTestAsync({ ...req.body, customer: req.actor })));
    r.get('/hosting/profile', send((req) => hostingProfileAsync({
      deploymentType: req.query.deploymentType ?? 'single node', customer: req.actor, storeId: req.storeId,
    })));
    r.get('/hosting/components', send(() => ({
      components: HOSTED_COMPONENTS, figures: MPC_HOSTING_FIGURES, deploymentTypes: DEPLOYMENT_TYPES,
    })));
    r.get('/hosting/core-modifications', send(() => coreModificationsAsync()));

    /* ------------------------------------------- PRD-PLT-008 e-mail sender identity ---- */
    r.get('/email/accounts', send(() => emailAccountsAsync()));
    r.get('/email/accounts/default', send(() => defaultEmailAccountAsync()));
    r.get('/email/authentication-methods', send(() => ({ methods: AUTHENTICATION_METHODS, dnsRecords: DNS_RECORDS })));
    r.post('/email/accounts', send((req) => saveEmailAccountAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/email/sender', send((req) => senderForAsync({ templateName: req.query.template ?? null })));
    r.post('/email/template-account', send((req) => setTemplateAccountAsync({ ...req.body, customer: req.actor })));
    r.post('/email/test', send((req) => sendTestEmailAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/email/tests', send(() => emailDeliveryTestsAsync()));

    /* ------------------------------------ PRD-PLT-010 / 024 currencies and rates -------- */
    r.get('/currencies', send((req) => publishedCurrenciesAsync({ storeId: req.storeId })));
    r.get('/currencies/rounding-types', send(() => ({ roundingTypes: ROUNDING_TYPES })));
    r.post('/currencies', send((req) => saveCurrencyAsync({ ...req.body, customer: req.actor })));
    r.get('/currencies/format', send((req) => formatAsync({
      amount: Number(req.query.amount), currencyCode: req.query.code, storeId: req.storeId,
    })));
    r.get('/currencies/primary', send(async (req) => ({
      primaryStoreCurrency: await primaryStoreCurrencyAsync({ storeId: req.storeId }),
      primaryExchangeRateCurrency: await primaryExchangeRateCurrencyAsync({ storeId: req.storeId }),
    })));
    r.post('/currencies/primary', send((req) => setPrimaryCurrenciesAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/currencies/rate', send((req) => setRateAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/currencies/order', send((req) => orderCurrencyAsync({ ...req.body, storeId: req.storeId })));
    r.get('/currencies/providers', send(() => rateProvidersAsync()));
    r.get('/currencies/providers/active', send((req) => activeRateProviderAsync({ storeId: req.storeId })
      .then((x) => ({ systemName: x.systemName, installed: x.installed }))));
    r.post('/currencies/providers/select', send((req) => selectRateProviderAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/currencies/update-rates', gate('Configuration.ManageCurrencies'), send((req) => runUpdateExchangeRateTaskAsync({
      storeId: req.storeId, customer: req.actor,
    })));
    r.get('/currencies/rate-runs', send(() => exchangeRateRunsAsync()));
    r.get('/system-log', send((req) => systemLogAsync(req.query.source ?? null)));

    /* ----------------------------------- PRD-PLT-011 / 012 time zone and fiscal year --- */
    r.get('/regional/time-zone', send((req) => timeZoneSettingsAsync({ storeId: req.storeId })));
    r.get('/regional/display-date', send((req) => displayDateAsync({
      utc: req.query.utc,
      storeId: req.storeId,
      customerId: req.query.customerId ? Number(req.query.customerId) : null,
      surface: req.query.surface ?? 'admin',
    })));
    r.post('/regional/customer-time-zone', send((req) => setCustomerTimeZoneAsync({ ...req.body, storeId: req.storeId })));
    r.get('/regional/format', send((req) => formatForLanguageAsync({
      languageId: Number(req.query.languageId), date: req.query.date ?? null, number: req.query.number ?? null,
    })));
    r.get('/fiscal/settings', send((req) => fiscalSettingsAsync({ storeId: req.storeId })));
    r.post('/fiscal/settings', send((req) => setFiscalYearStartAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/fiscal/periods', send((req) => fiscalPeriodsAsync({
      fromUtc: req.query.fromUtc, toUtc: req.query.toUtc, granularity: req.query.granularity ?? 'year', storeId: req.storeId,
    })));
    r.get('/fiscal/period-for', send((req) => periodForAsync({
      dateUtc: req.query.dateUtc, granularity: req.query.granularity ?? 'year', storeId: req.storeId,
    })));
    r.post('/fiscal/regroup', send((req) => regroupAsync({ ...req.body, storeId: req.storeId })));

    /* ---------------------------------- PRD-PLT-014 / 016 monitoring and backups ------- */
    r.get('/health', send((req) => healthAsync({
      token: req.query.token ?? req.get('x-health-token') ?? null,
      remoteIp: req.query.remoteIp ?? null,
      storeId: req.storeId,
    })));
    r.post('/monitoring/telemetry', send((req) => recordTelemetryAsync(req.body ?? {})));
    r.get('/monitoring/usage', send((req) => usageDashboardAsync({
      customer: req.actor, fromUtc: req.query.fromUtc ?? null, toUtc: req.query.toUtc ?? null,
    })));
    r.get('/monitoring/performance', send((req) => performanceDashboardAsync({
      customer: req.actor, fromUtc: req.query.fromUtc ?? null, toUtc: req.query.toUtc ?? null,
    })));
    r.get('/monitoring/key-transactions', send(() => ({ keyTransactions: KEY_TRANSACTIONS })));
    r.get('/monitoring/alert-rules', send(() => alertRulesAsync()));
    r.post('/monitoring/alert-rules', send((req) => saveAlertRuleAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/monitoring/evaluate', send((req) => evaluateMetricAsync(req.body ?? {})));
    r.get('/monitoring/alerts', send(() => alertsAsync()));
    r.get('/monitoring/cross-client', send((req) => crossClientViewAsync({ customer: req.actor })));
    r.post('/backups', send((req) => takeBackupAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/backups', send(() => backupsAsync()));
    r.get('/backups/native-action', send((req) => nativeBackupActionAsync({
      dataProvider: req.query.dataProvider ?? null, storeId: req.storeId,
    })));
    r.post('/backups/failover-test', send((req) => runFailoverTestAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/backups/restore-tests', send(() => restoreTestsAsync()));
    r.get('/backups/report', send((req) => backupReportAsync({
      customer: req.actor, instanceCode: req.query.instanceCode ?? null,
    })));

    /* ------------------------------- PRD-PLT-017 / 018 responsive and accessible ------- */
    r.get('/responsive/test-plan', send(() => responsiveTestPlanAsync()));
    r.get('/accessibility/findings', send((req) => findingsAsync({
      increment: req.query.increment ?? null, status: req.query.status ?? null,
    })));
    r.post('/accessibility/findings', send((req) => recordFindingAsync({ ...req.body, customer: req.actor })));
    r.post('/accessibility/findings/close', send((req) => closeFindingAsync({ ...req.body, customer: req.actor })));
    r.get('/accessibility/increment-gate', send((req) => incrementGateAsync({
      increment: req.query.increment, customer: req.actor,
    })));
    r.get('/accessibility/admin-views', send((req) => adminViewChangeAsync({
      views: req.query.views ? String(req.query.views).split(',') : [],
    })));
    // AC-PLT-018-02-01: the choice belongs to the customer when there is one (GenericAttribute)
    // and to the browser session of a guest.
    r.get('/accessibility/choice', send((req) => accessibilityChoiceAsync({
      customerId: req.actor?.id ?? (req.query.customerId ? Number(req.query.customerId) : null),
      sessionId: req.query.sessionId ?? req.sessionId ?? null,
    })));
    r.post('/accessibility/choice', send((req) => setAccessibilityChoiceAsync({
      ...req.body,
      customerId: req.body?.customerId ?? req.actor?.id ?? null,
      sessionId: req.body?.sessionId ?? req.sessionId ?? null,
    })));
    r.get('/accessibility/toggle', send((req) => accessibilityToggleAsync({
      customerId: req.actor?.id ?? (req.query.customerId ? Number(req.query.customerId) : null),
      sessionId: req.query.sessionId ?? req.sessionId ?? null,
    })));
    r.get('/accessibility/standard', send(() => ({ standard: WCAG_STANDARD, viewports: TEST_VIEWPORTS })));

    /* ----------------------------------------- PRD-PLT-021 releases and upgrades ------- */
    r.get('/releases', send((req) => releaseAsync({ customer: req.actor, root: repoRoot() })));
    r.get('/releases/plugins', send(async () => ({
      plugins: await pluginDescriptorsAsync({ root: repoRoot() }),
      baseline: checkPluginBaseline(await pluginDescriptorsAsync({ root: repoRoot() })),
    })));
    r.get('/releases/runs', send(() => upgradeRunsAsync()));
    r.get('/releases/runs/:id', send((req) => upgradeRunAsync(Number(req.params.id))));
    r.post('/releases/deploy', send((req) => deployReleaseAsync({
      ...req.body, customer: req.actor, storeId: req.storeId, root: repoRoot(),
    })));
    r.post('/releases/application-start', send((req) => applicationStartAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/releases/post-upgrade-check', send((req) => postUpgradeCheckAsync({
      ...req.body, customer: req.actor, storeId: req.storeId, root: repoRoot(),
    })));
    r.post('/releases/rollback', send((req) => rollbackAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/releases/adopt-tag', send((req) => adoptNopCommerceReleaseAsync({ ...req.body, customer: req.actor })));
    r.post('/releases/setting-migration', send((req) => runSettingMigrationAsync({
      ...req.body, customer: req.actor, root: repoRoot(),
    })));
    r.get('/releases/system-warnings', send(() => systemWarningsAsync()));

    /* ------------------------------------------ PRD-PLT-023 the migration toolkit ------ */
    r.get('/migration/entity-types', send(() => ({ entityTypes: MIGRATION_ENTITY_TYPES })));
    r.get('/migration/runs', send(() => migrationRunsAsync()));
    r.get('/migration/runs/:id', send((req) => migrationRunAsync(Number(req.params.id))));
    r.post('/migration/upload', send((req) => uploadMigrationFilesAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/migration/dry-run', send((req) => dryRunAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/migration/import', send((req) => runImportAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/migration/reconcile', send((req) => reconciliationReportAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/migration/key-map', send((req) => keyMapAsync({ entityType: req.query.entityType ?? null })));

    /* --------------------------------------- PRD-PLT-025 translation management -------- */
    r.get('/translation/statuses', send((req) => statusesAsync({
      languageId: req.query.languageId ?? null, status: req.query.status ?? null,
    })));
    r.get('/translation/export', send((req) => exportForTranslationAsync({
      languageId: Number(req.query.languageId), customer: req.actor, storeId: req.storeId,
    })));
    r.post('/translation/import', send((req) => importTranslationAsync({ ...req.body, customer: req.actor })));
    r.get('/translation/coverage', send((req) => coverageReportAsync({ customer: req.actor, storeId: req.storeId })));
    r.post('/translation/check', send((req) => markCheckedAsync({ ...req.body, customer: req.actor })));
    r.post('/translation/source-changed', send((req) => sourceTextChangedAsync(req.body ?? {})));
    r.post('/translation/status', send((req) => setTranslationStatusAsync(req.body ?? {})));
    r.post('/translation/ai-draft', send((req) => aiDraftWrittenAsync({ ...req.body, approver: req.actor })));
    r.post('/translation/pre-translate', send((req) => preTranslateAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/translation/states', send(() => ({ states: TRANSLATION_STATUS })));

    /* ------------------------------------- PRD-PLT-027 data consistency safeguards ----- */
    r.get('/consistency/row-versioned', send(() => rowVersionedEntitiesAsync()));
    r.get('/consistency/read', send((req) => readForUpdateAsync({
      entity: req.query.entity, entityId: Number(req.query.entityId),
    })));
    r.post('/consistency/update', send((req) => updateWithVersionAsync({ ...req.body, actor: req.actor })));
    r.post('/consistency/idempotent', send((req) => idempotentAsync({
      key: req.get(IDEMPOTENCY_HEADER) ?? req.body?.key ?? null,
      customerId: req.actor?.id ?? null,
      route: req.body?.route ?? '/api/platform/consistency/idempotent',
      method: 'POST',
      body: req.body?.payload ?? null,
      storeId: req.storeId,
      execute: async () => ({ status: 200, body: { handled: true, at: new Date().toISOString() } }),
    })));
    r.post('/consistency/api-write', send((req) => apiWriteAsync({
      method: req.body?.method ?? 'POST',
      route: req.body?.route ?? '/api/integrations/v1/orders',
      headers: req.body?.headers ?? {},
      customerId: req.actor?.id ?? null,
      body: req.body?.payload ?? null,
      storeId: req.storeId,
      execute: async () => ({ status: 201, body: { created: true } }),
    })));
    r.get('/consistency/records', send(() => idempotencyRecordsAsync()));
    r.get('/consistency/header', send(() => ({ header: IDEMPOTENCY_HEADER, methods: STATE_CHANGING_METHODS })));
    r.get('/keys', send(() => keyCatalogueAsync()));

    ctx.addRouter('/api/platform', r);
    const pltFeatures = ['PRD-PLT-001', 'PRD-PLT-002', 'PRD-PLT-003', 'PRD-PLT-004', 'PRD-PLT-005', 'PRD-PLT-006', 'PRD-PLT-007', 'PRD-PLT-008', 'PRD-PLT-009', 'PRD-PLT-010', 'PRD-PLT-011', 'PRD-PLT-012', 'PRD-PLT-013', 'PRD-PLT-014', 'PRD-PLT-015', 'PRD-PLT-016', 'PRD-PLT-017', 'PRD-PLT-018', 'PRD-PLT-019', 'PRD-PLT-020', 'PRD-PLT-021', 'PRD-PLT-022', 'PRD-PLT-023', 'PRD-PLT-024', 'PRD-PLT-025', 'PRD-PLT-026', 'PRD-PLT-027'];
    ctx.declare({
      built: true,
      owns: pltFeatures,
      builtFeatures: pltFeatures,
      note: 'the whole platform foundation: instance provisioning and isolation, the pack loader, settings change control (prototype default, decision WF-ENG pending), export, import and promotion, branding, domains and TLS, the e-mail sender identity, languages, currencies and the rate-provider framework, time zone, formats and the fiscal calendar, multi-store, monitoring and backups, the deployment profile (sizing held by C-SIZE), the responsive and accessible storefront, contextual help, retention, releases and upgrades, the migration toolkit, translation management and the data consistency safeguards',
    });
  },
});
