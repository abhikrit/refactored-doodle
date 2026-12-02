// Product.INT - Integrations and APIs
// Spec: docs/prd/modules/PRD-INT.md (wave 6 Reach)
// 13 features, 109 acceptance criteria.
//
// BR-INT-001: nothing here writes a core table or changes an order, payment or shipment status
// outside the native service methods; INT registers no service override of its own (OVR-REG).
// BR-INT-010: every event consumer only writes an IntegrationMessage; delivery runs in the
// scheduled task.
// BR-INT-015: one outbox - IAM-019, INV-012, the webhooks and every adapter use the same rows,
// the same retries, the same dead-letter list and the same replay.
// BR-INT-005: every INT setting key is in the key catalogue of services/plugins.js, credentials
// live only in encrypted plugin-table fields, and a pack that states one is refused.

import { Router } from 'express';
import { answerFor, statusFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';
import {
  enqueueAsync, messageStatusAsync, runDeliveryTaskAsync, messagesAsync, deadLetterAsync,
  decideDeadLetterAsync, healthAsync, runHealthCheckAsync, recordExchangeAsync, retryPolicyAsync,
  registerOutboxContract, transportRegister, MESSAGE_STATE,
} from './services/outbox.js';
import {
  saveSubscriptionAsync, setSubscriptionStateAsync, activateAsync, subscriptionsAsync,
  deliveryHistoryAsync, raiseAsync, registerConsumers, registerDelivery, registerWebhookContract,
  eventTypeCatalogue, signatureFor, secretOfAsync, SUBSCRIPTION_STATE,
} from './services/webhooks.js';
import {
  saveApiClientAsync, rotateKeyAsync, revokeApiClientAsync, apiClientsAsync, apiCallsAsync,
  issueTokenAsync, issueUserTokenAsync, mapSubjectAsync, authenticateAsync, callAsync,
  graphqlAsync, releaseVersionAsync, deprecateVersionAsync, retireVersionAsync, versionsAsync,
  changeLogAsync, addChangeAsync, registerApiContract, seedVersionsAsync, SCOPES, VERSION_STATE,
} from './services/api.js';
import {
  saveConnectorAsync, connectorsAsync, connectorAsync, masterOfRecordAsync, adapterRegister,
  runOperationAsync, registerStepOperationsAsync, registerPackValidation, linksAsync,
  checkCredentialsAsync, ADAPTER_TYPES, MASTERED_ENTITIES, ENVIRONMENTS,
} from './services/connectors.js';
import {
  enqueuePostingAsync, closePeriodAsync, runPostingTaskAsync, rePostAsync, reconcileAsync,
  resolveExceptionAsync, postingBatchesAsync, postingExceptionsAsync, postingReportAsync,
  registerPostingConsumers, POSTING_STATE, POSTING_TYPES, POSTING_MODES,
} from './services/posting.js';
import {
  applyInboundRecordAsync, enqueueOutboundRecordAsync, managedFieldsAsync,
  registerMasterDataConsumers, connectorKitAsync, runContractTestsAsync, registerErpContract,
  frameworkAsync,
} from './services/erp.js';
import {
  registerErpAdapter, registerSageAdapter, registerPostGlobalAdapter, registerBankAdapters,
  registerBankContract,
  sagePostingSpecificationAsync, handOffToPostGlobalAsync, setTrackingNumberAsync,
  submitPostGlobalEventsAsync, subscribePostGlobalAsync, runStatementTaskAsync,
  verifyAccountAsync, ktdaBankAsync,
} from './services/adapters.js';
import {
  registerGovernmentAdapters, prepareSubmissionAsync, decideSubmissionAsync, sendSubmissionAsync,
  recordResponseAsync, submissionsAsync, registerGovernmentContract, manepsAsync,
  SUBMISSION_STATE, SUBMISSION_TYPES,
} from './services/government.js';
import {
  registerMasterDataAdapter, runOutletSyncAsync, runServiceSyncAsync, runTariffSyncAsync,
  runMasterDataTaskAsync, pushPlatformChangeAsync, connectionSecurityAsync, rejectionsAsync,
} from './services/masterdata.js';
import {
  declareIntKeys, keyCatalogueAsync, installPluginAsync, pluginsAsync, activeFor,
  extensionPointsAsync, connectorPluginsAsync, scheduleTasksAsync, INT_KEY_CATALOGUE,
  PLATFORM_VERSION,
} from './services/plugins.js';
import {
  saveIdentityAsync, identitiesAsync, setupRequestAsync, startSessionAsync, returnCartAsync,
  purchaseOrderAsync, sessionsAsync, punchOutLogAsync, registerPunchOutContract,
  nativeStateAsync, SESSION_STATE,
} from './services/punchout.js';
import {
  saveEndpointAsync, consoleAsync, routeAsync, egressAsync, trafficLogAsync, abuseCheckAsync,
  saveConnectedSystemAsync, connectedSystemsAsync, saveMappingAsync, convertInboundAsync,
  convertOutbound, developerPortalAsync, requestCredentialAsync, approveCredentialRequestAsync,
  registerExternalSystemAsync, sandboxAsync, endpointHealthAsync,
} from './services/gateway.js';

export default definePlugin({
  area: 'INT',
  startupOrder: 3500,
  async install(ctx) {
    const mocks = ctx.mocks ?? null;

    // the contracts INT owns (section 12.2)
    registerApiContract();          // IC-INT-01 the public API host
    registerWebhookContract();      // IC-INT-02 webhook delivery
    registerErpContract();          // IC-INT-03 the ERP connector framework
    registerBankContract();         // IC-INT-04 bank account verification
    registerGovernmentContract();   // IC-INT-05 the government connector
    registerPunchOutContract();     // IC-INT-07 punch-out
    registerOutboxContract();       // IC-INT-09 the one outbox

    // the consumers, each of which only enqueues (BR-INT-010)
    registerConsumers();
    registerPostingConsumers();
    registerMasterDataConsumers();

    // the transports: a webhook post, and one per adapter
    registerDelivery({ post: ctx.webhookPost ?? null });
    registerErpAdapter({ mocks });
    registerSageAdapter({ mocks });
    registerPostGlobalAdapter({ mocks });
    registerBankAdapters({ mocks });
    registerGovernmentAdapters({ mocks });
    registerMasterDataAdapter({ mocks });

    // the key catalogue (BR-INT-005) and the pack rule that keeps credentials out (CFG-01)
    declareIntKeys();
    registerPackValidation();

    // the published API versions (BR-INT-003) and the ADM-002 step operations (BR-INT-023)
    await seedVersionsAsync();
    await registerStepOperationsAsync();

    for (const [code, feature, content] of [
      ['Int.Core.MessageDeadLettered', 'PRD-INT-004', 'Message %Message.Id% on %Message.Channel% could not be delivered after %Message.Attempts% attempts: %Message.LastError%.'],
      ['Int.Core.HealthAlert', 'PRD-INT-004', '%Integration.Name%: %Alert.Kind% is %Alert.Measured% against a threshold of %Alert.Threshold%.'],
      ['Int.Core.PostingFailed', 'PRD-INT-006', 'The %Posting.Type% posting to %Posting.System% was not accepted: %Posting.Reason%.'],
      ['Int.Core.ReconciliationExceptions', 'PRD-INT-006', '%Reconciliation.Count% reconciliation exceptions are open for %Posting.System%.'],
      ['Int.Core.ApiVersionDeprecated', 'PRD-INT-001', 'API version %Api.Version% is deprecated and retires on %Api.RetirementDate%.'],
      ['Int.Core.SubscriptionPaused', 'PRD-INT-003', 'Your notification subscription %Subscription.Url% was paused: %Subscription.Reason%.'],
    ]) {
      registerEventCode({
        code,
        owner: 'Product.INT',
        feature,
        category: 'System',
        defaultChannels: ['email'],
        content: { email: content },
      });
    }

    const send = (fn) => async (req, res, next) => {
      try {
        const out = answerFor(await fn(req));
        res.status(statusFor(out)).json(out);
      } catch (err) { next(err); }
    };
    const plain = (fn) => async (req, res, next) => {
      try { res.json(await fn(req)); } catch (err) { next(err); }
    };
    const who = (req) => currentCustomerAsync(req.sessionId);
    const gate = (permission) => async (req, res, next) => {
      if (!await ctx.security.authorizeAsync(permission, req.actor)) {
        return res.status(403).json({ ok: false, denied: true, permission });
      }
      return next();
    };

    const r = Router();

    /* ------------------------------------------ PRD-INT-001 the public REST API ------- */
    r.get('/clients', send(async (req) => ({
      ok: true, clients: await apiClientsAsync({ customer: await who(req) }), scopes: SCOPES,
    })));
    r.post('/clients', send(async (req) => saveApiClientAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/clients/:id/rotate-key', send(async (req) => rotateKeyAsync({
      id: Number(req.params.id), customer: await who(req), storeId: req.storeId,
    })));
    r.post('/clients/:id/revoke', send(async (req) => revokeApiClientAsync({
      id: Number(req.params.id), customer: await who(req), storeId: req.storeId,
    })));
    r.get('/calls', gate('Integrations.Core.ApiClients.View'), plain(() => apiCallsAsync({})));
    r.post('/token', send((req) => issueTokenAsync(req.body)));
    r.post('/user-token', send((req) => issueUserTokenAsync(req.body)));
    r.post('/subjects', send(async (req) => mapSubjectAsync({
      ...req.body, customer: await who(req),
    })));
    r.post('/call', send((req) => callAsync({ ...req.body, storeId: req.storeId, gateways: mocks })));
    r.post('/graphql', send((req) => graphqlAsync({ ...req.body, storeId: req.storeId })));
    r.get('/versions', plain(async () => ({
      ok: true, versions: await versionsAsync(), states: Object.values(VERSION_STATE),
    })));
    r.get('/change-log', plain((req) => changeLogAsync({ version: req.query.version ?? null })));
    r.post('/versions', send(async (req) => releaseVersionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/versions/deprecate', send(async (req) => deprecateVersionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/versions/retire', send(async (req) => retireVersionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/versions/change', send(async (req) => addChangeAsync({
      ...req.body, customer: await who(req),
    })));
    r.post('/authenticate', send((req) => authenticateAsync({ ...req.body, storeId: req.storeId })));

    /* ------------------------------------------ PRD-INT-002 the gateway -------------- */
    r.get('/gateway/console', send(async (req) => consoleAsync({
      customer: await who(req), storeId: req.storeId,
    })));
    r.post('/gateway/endpoints', send(async (req) => saveEndpointAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/gateway/route', send((req) => routeAsync({ ...req.body, storeId: req.storeId, mocks })));
    r.post('/gateway/egress', send((req) => egressAsync({ ...req.body, storeId: req.storeId, mocks })));
    r.get('/gateway/traffic', plain((req) => trafficLogAsync({ clientName: req.query.client ?? null })));
    r.post('/gateway/systems', send(async (req) => saveConnectedSystemAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/gateway/systems', send(async (req) => connectedSystemsAsync({ customer: await who(req) })));
    r.post('/gateway/mappings', send(async (req) => saveMappingAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/gateway/convert', send((req) => convertInboundAsync({ ...req.body, storeId: req.storeId })));
    r.get('/gateway/portal', plain((req) => developerPortalAsync({ storeId: req.storeId })));
    r.post('/gateway/credential-requests', send((req) => requestCredentialAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/gateway/credential-requests/:id/approve', send(async (req) => approveCredentialRequestAsync({
      id: Number(req.params.id), customer: await who(req), storeId: req.storeId,
    })));
    r.post('/gateway/external-systems', send(async (req) => registerExternalSystemAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/gateway/sandbox', send((req) => sandboxAsync({ ...req.body, storeId: req.storeId, mocks })));

    /* ------------------------------------------ PRD-INT-003 webhooks ---------------- */
    r.get('/subscriptions', send(async (req) => ({
      ok: true,
      subscriptions: await subscriptionsAsync({ customer: await who(req), storeId: req.storeId }),
      eventTypes: eventTypeCatalogue(),
      states: Object.values(SUBSCRIPTION_STATE),
    })));
    r.post('/subscriptions', send(async (req) => saveSubscriptionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/subscriptions/:id/state', send(async (req) => setSubscriptionStateAsync({
      id: Number(req.params.id), state: req.body.state, reason: req.body.reason ?? null, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/subscriptions/:id/verify', send(async (req) => {
      const updated = await activateAsync({ id: Number(req.params.id), actor: (await who(req))?.email ?? null });
      return updated ? { ok: true, subscription: updated, state: updated.status } : { ok: false, message: 'no such subscription' };
    }));
    r.get('/subscriptions/:id/deliveries', send(async (req) => ({
      ok: true,
      deliveries: await deliveryHistoryAsync({
        subscriptionId: Number(req.params.id), customer: await who(req),
      }),
    })));
    r.post('/events/raise', send((req) => raiseAsync({ ...req.body, storeId: req.storeId })));

    /* ------------------------------------------ PRD-INT-004 health and retries ------ */
    r.get('/messages', gate('Integrations.Core.Messages.View'), plain((req) => messagesAsync({
      channel: req.query.channel ?? null, status: req.query.status ?? null,
    })));
    r.get('/dead-letter', gate('Integrations.Core.Messages.View'), plain(() => deadLetterAsync()));
    r.post('/messages', send((req) => enqueueAsync({ ...req.body, storeId: req.storeId })));
    r.get('/messages/:id/status', plain((req) => messageStatusAsync(Number(req.params.id))));
    r.post('/delivery-task', plain((req) => runDeliveryTaskAsync({
      failChannel: req.body?.failChannel ?? null,
      permanentFailChannel: req.body?.permanentFailChannel ?? null,
      channel: req.body?.channel ?? null,
      at: req.body?.at ? new Date(req.body.at) : new Date(),
      storeId: req.storeId,
      adapter: req.body?.failChannel || req.body?.permanentFailChannel ? null : {
        // IC-IAM-03 PublishAccountChange is served by the Integration Layer mock
        publishAsync: async () => ({ ok: true, contract: 'IC-IAM-03 PublishAccountChange' }),
      },
    })));
    r.post('/dead-letter/:id/decide', send(async (req) => decideDeadLetterAsync({
      messageId: Number(req.params.id),
      action: req.body.action,
      reason: req.body.reason ?? null,
      customer: await who(req),
      storeId: req.storeId,
    })));
    r.get('/health', send(async (req) => healthAsync({
      minutes: Number(req.query.minutes ?? 60), customer: await who(req), storeId: req.storeId,
    })));
    r.post('/health-check', send((req) => runHealthCheckAsync({ storeId: req.storeId })));
    r.get('/retry-policy', plain((req) => retryPolicyAsync({ storeId: req.storeId })));
    r.get('/transports', plain(() => ({ ok: true, transports: transportRegister() })));

    /* ------------------------------------------ PRD-INT-005 the ERP framework ------- */
    r.get('/connectors', send(async (req) => ({
      ok: true,
      connectors: await connectorsAsync({ customer: await who(req) }),
      adapterTypes: ADAPTER_TYPES,
      environments: ENVIRONMENTS,
      masteredEntities: MASTERED_ENTITIES,
      adapters: adapterRegister(),
    })));
    r.post('/connectors', send(async (req) => saveConnectorAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/connectors/:systemName', plain((req) => connectorAsync(req.params.systemName)));
    r.post('/connectors/:systemName/operation', send(async (req) => runOperationAsync({
      systemName: req.params.systemName, ...req.body, storeId: req.storeId,
    })));
    r.post('/connectors/:systemName/credentials/check', send((req) => checkCredentialsAsync({
      systemName: req.params.systemName, credentials: req.body.credentials, storeId: req.storeId,
    })));
    r.get('/master-of-record', plain((req) => masterOfRecordAsync({
      systemName: req.query.systemName ?? null, entityName: req.query.entityName, storeId: req.storeId,
    })));
    r.get('/links', plain((req) => linksAsync({
      entityName: req.query.entityName ?? null, systemName: req.query.systemName ?? null,
    })));
    r.post('/erp/inbound', send(async (req) => applyInboundRecordAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/erp/outbound', send((req) => enqueueOutboundRecordAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/erp/managed-fields', plain((req) => managedFieldsAsync({
      entityName: req.query.entityName ?? 'Product', storeId: req.storeId,
    })));
    r.get('/erp/kit', plain(() => connectorKitAsync()));
    r.post('/erp/contract-tests', send((req) => runContractTestsAsync(req.body)));
    r.get('/erp/framework', plain(() => frameworkAsync()));
    r.post('/erp/postings', send((req) => enqueuePostingAsync({ ...req.body, storeId: req.storeId })));
    r.post('/erp/close-period', send(async (req) => closePeriodAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/erp/posting-task', send((req) => runPostingTaskAsync({
      systemName: req.body.systemName, storeId: req.storeId,
    })));
    r.post('/erp/step-operations', plain((req) => registerStepOperationsAsync({ storeId: req.storeId })));

    /* ------------------------------------------ PRD-INT-006 SAGE 200 ---------------- */
    r.get('/posting/batches', send(async (req) => ({
      ok: true,
      batches: await postingBatchesAsync({
        systemName: req.query.systemName ?? null, customer: await who(req),
      }),
      states: Object.values(POSTING_STATE),
      types: POSTING_TYPES,
      modes: POSTING_MODES,
    })));
    r.get('/posting/exceptions', send(async (req) => ({
      ok: true,
      exceptions: await postingExceptionsAsync({
        systemName: req.query.systemName ?? null,
        openOnly: req.query.open !== 'false',
        customer: await who(req),
      }),
    })));
    r.post('/posting/batches/:id/repost', send(async (req) => rePostAsync({
      batchId: Number(req.params.id), customer: await who(req), storeId: req.storeId,
    })));
    r.post('/posting/reconcile', send(async (req) => reconcileAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/posting/exceptions/:id/resolve', send(async (req) => resolveExceptionAsync({
      exceptionId: Number(req.params.id), note: req.body.note ?? null, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/posting/report', send(async (req) => postingReportAsync({
      systemName: req.query.systemName ?? null, customer: await who(req),
    })));
    r.get('/sage/specification', plain(() => sagePostingSpecificationAsync()));

    /* ------------------------------------------ PRD-INT-007 PostGlobal ------------- */
    r.post('/postglobal/hand-off', send(async (req) => handOffToPostGlobalAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/postglobal/tracking-number', send((req) => setTrackingNumberAsync(req.body)));
    r.post('/postglobal/events', send((req) => submitPostGlobalEventsAsync({
      ...req.body, gateways: mocks, storeId: req.storeId,
    })));
    r.post('/postglobal/subscribe', send(async (req) => subscribePostGlobalAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));

    /* ------------------------------------------ PRD-INT-008 banking --------------- */
    r.post('/banking/statement-task', send(async (req) => runStatementTaskAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/banking/verify-account', send((req) => verifyAccountAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/banking/ktda', plain(() => ktdaBankAsync()));

    /* ------------------------------------------ PRD-INT-009 government ------------ */
    r.get('/submissions', send(async (req) => ({
      ok: true,
      submissions: await submissionsAsync({
        systemName: req.query.systemName ?? null,
        status: req.query.status ?? null,
        customer: await who(req),
      }),
      states: Object.values(SUBMISSION_STATE),
      types: SUBMISSION_TYPES,
    })));
    r.post('/submissions', send(async (req) => prepareSubmissionAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/submissions/:id/decide', send(async (req) => decideSubmissionAsync({
      id: Number(req.params.id),
      decision: req.body.decision,
      reason: req.body.reason ?? null,
      customer: await who(req),
      storeId: req.storeId,
    })));
    r.post('/submissions/:id/send', send((req) => sendSubmissionAsync({
      id: Number(req.params.id), storeId: req.storeId,
    })));
    r.post('/submissions/:id/response', send((req) => recordResponseAsync({
      id: Number(req.params.id), ...req.body, storeId: req.storeId,
    })));
    r.get('/maneps', plain((req) => manepsAsync({ storeId: req.storeId })));

    /* ------------------------------------------ PRD-INT-010 master data ---------- */
    r.post('/master-data/outlets', send(async (req) => runOutletSyncAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/master-data/services', send(async (req) => runServiceSyncAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/master-data/tariffs', send(async (req) => runTariffSyncAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/master-data/task', send((req) => runMasterDataTaskAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.post('/master-data/push', send((req) => pushPlatformChangeAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/master-data/security', plain((req) => connectionSecurityAsync(req.query)));
    r.get('/master-data/rejections', plain((req) => rejectionsAsync({
      systemName: req.query.systemName ?? null,
    })));

    /* ------------------------------------------ PRD-INT-011 plugins -------------- */
    r.get('/plugins', send(async (req) => pluginsAsync({ customer: await who(req) })));
    r.post('/plugins/install', send(async (req) => installPluginAsync({
      descriptor: req.body.descriptor ?? req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.get('/plugins/extension-points', plain(() => extensionPointsAsync()));
    r.get('/plugins/connectors', plain(() => connectorPluginsAsync()));
    r.get('/plugins/key-catalogue', plain(() => keyCatalogueAsync()));
    r.get('/plugins/schedule-tasks', send(async (req) => scheduleTasksAsync({ customer: await who(req) })));

    /* ------------------------------------------ PRD-INT-012 punch-out ----------- */
    r.get('/punchout/identities', plain(() => identitiesAsync()));
    r.post('/punchout/identities', send(async (req) => saveIdentityAsync({
      ...req.body, customer: await who(req), storeId: req.storeId,
    })));
    r.post('/punchout/setup', send((req) => setupRequestAsync({ ...req.body, storeId: req.storeId })));
    r.post('/punchout/start', send((req) => startSessionAsync({ ...req.body, storeId: req.storeId })));
    r.post('/punchout/return', send((req) => returnCartAsync({ ...req.body, storeId: req.storeId })));
    r.post('/punchout/purchase-order', send((req) => purchaseOrderAsync({
      ...req.body, storeId: req.storeId,
    })));
    r.get('/punchout/sessions', plain(() => sessionsAsync()));
    r.get('/punchout/log', plain(() => punchOutLogAsync()));
    r.get('/punchout/native', plain(() => nativeStateAsync()));

    ctx.addRouter('/api/integrations', r);

    ctx.declare({
      built: true,
      features: ctx.features.length,
      screens: ctx.screens.length,
      builtFeatures: [
        'PRD-INT-001', 'PRD-INT-002', 'PRD-INT-003', 'PRD-INT-004', 'PRD-INT-005',
        'PRD-INT-006', 'PRD-INT-007', 'PRD-INT-008', 'PRD-INT-009', 'PRD-INT-010',
        'PRD-INT-011', 'PRD-INT-012', 'PRD-INT-013',
      ],
      note: 'the public API, the gateway mock, webhooks, the one outbox, the ERP, SAGE 200, PostGlobal, bank, government, MANEPS and master-data connectors, plugin extensibility and punch-out.',
      states: {
        message: Object.values(MESSAGE_STATE),
        subscription: Object.values(SUBSCRIPTION_STATE),
        posting: Object.values(POSTING_STATE),
        submission: Object.values(SUBMISSION_STATE),
        apiVersion: Object.values(VERSION_STATE),
        punchOutSession: Object.values(SESSION_STATE),
      },
      keys: INT_KEY_CATALOGUE.length,
      platformVersion: PLATFORM_VERSION,
      helpers: { activeFor, signatureFor, secretOfAsync, convertOutbound, recordExchangeAsync, abuseCheckAsync, endpointHealthAsync },
    });
  },
});
