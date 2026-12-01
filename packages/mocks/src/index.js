// Mock external systems - decision P-3 of the handoff section 4.
//
// "45 external-system features -> Mock services with recorded sample payloads (one mock project),
// switchable to real sandboxes later (e.g. Safaricom Daraja sandbox)."
//
// Each adapter sits behind the interface the PRD names for it (nopCommerce IPaymentMethod,
// IShipmentTracker, ISmsProvider, or a PRD contract IC-...), so the real adapter replaces the
// mock without the callers changing. Nothing here reaches the network: every response comes from
// packages/mocks/payloads/*.json, which are shaped like the real provider's documented payloads.
//
// Each adapter has a health switch - healthy | slow | failing - driven from the admin Mocks
// console, so the prototype can demonstrate the failure paths the acceptance criteria describe.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAYLOADS = join(HERE, '..', 'payloads');

const payloadCache = new Map();
function payload(name) {
  if (!payloadCache.has(name)) {
    const file = join(PAYLOADS, `${name}.json`);
    payloadCache.set(name, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
  }
  return structuredClone(payloadCache.get(name));
}

const state = new Map(); // systemName -> { health, latencyMs, calls: [] }

function ensure(systemName) {
  if (!state.has(systemName)) state.set(systemName, { health: 'healthy', latencyMs: 0, calls: [] });
  return state.get(systemName);
}

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** Wrap an adapter call with the health switch and the call log. */
async function guarded(systemName, operation, request, handler) {
  const s = ensure(systemName);
  const started = Date.now();
  if (s.health === 'slow') await wait(s.latencyMs || 1500);
  let entry;
  try {
    if (s.health === 'failing') {
      const err = new Error(`${systemName} is unavailable (mock set to failing)`);
      err.code = 'MOCK_FAILING';
      throw err;
    }
    // BR-CHN-010: a channel adapter only delivers and reports Sent / Delivered / Failed /
    // Refused. A refusal is an answer, not an error: the provider declined this message.
    if (s.health === 'refusing') {
      const response = {
        status: 'refused',
        providerRef: null,
        reason: `${systemName} refused the message (mock set to refusing)`,
      };
      entry = {
        systemName, operation, request, response, outcome: 'refused', ms: Date.now() - started, at: new Date().toISOString(),
      };
      return response;
    }
    const response = await handler();
    entry = {
      systemName, operation, request, response, outcome: 'success', ms: Date.now() - started, at: new Date().toISOString(),
    };
    return response;
  } catch (err) {
    entry = {
      systemName, operation, request, error: err.message, outcome: 'failed', ms: Date.now() - started, at: new Date().toISOString(),
    };
    throw err;
  } finally {
    s.calls.unshift(entry);
    if (s.calls.length > 50) s.calls.pop();
  }
}

const ref = (prefix) => `${prefix}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

// ---------------------------------------------------------------- payments --
function paymentAdapter({
  systemName, name, kind, country, feature, interfaceName = 'IPaymentMethod',
  supportsGroupPayment = false, supportsRefund = true, capture = 'immediate', payloadName,
  requiresPhone = false, offlineAtCounter = false, hostedPage = false, threeDSecure = false,
  tokenisation = false, supportsQr = false, authorizeOnly = false,
}) {
  return {
    systemName,
    name,
    kind,
    category: 'payment',
    country,
    feature,
    interfaceName,
    supportsGroupPayment,
    supportsRefund,
    capture,
    requiresPhone,
    offlineAtCounter,
    // a card gateway takes the card on its own page (PAY-002, BR-PAY-011): the shop is given a
    // URL to send the shopper to, and hears the result on the callback route
    hostedPage,
    threeDSecure,
    tokenisation,
    supportsQr,
    authorizeOnly,
    /** IPaymentMethod.ProcessPaymentAsync */
    async processPaymentAsync(request) {
      return guarded(systemName, 'ProcessPayment', request, async () => {
        const sample = payload(payloadName) ?? {};
        if (hostedPage) {
          // the shop never sees a card: it only gets somewhere to send the shopper
          const reference = ref('TXN-');
          return {
            status: 'Pending',
            providerRef: reference,
            redirectUrl: `mock://${String(systemName).toLowerCase()}/hosted-page/${reference}`,
            customerAction: 'Continue to the bank page to enter your card details',
            threeDSecure,
            tokenisation,
            raw: sample.request ?? null,
          };
        }
        if (capture === 'push') {
          // A mobile-money STK push: the customer confirms on the handset. The prototype
          // returns Pending and the confirm step calls confirmPushAsync.
          return {
            status: 'Pending',
            providerRef: ref('STK-'),
            customerAction: 'Confirm the payment request on your phone with your PIN',
            raw: { ...sample.request, Amount: request.amount, PhoneNumber: request.phone },
          };
        }
        if (offlineAtCounter) {
          return {
            status: 'Pending',
            providerRef: ref('CASH-'),
            customerAction: 'Pay at the counter with this reference',
            raw: sample.request ?? null,
          };
        }
        if (capture === 'manual') {
          // a bank transfer or a letter of credit: the order waits for the money to arrive, and
          // the payment is matched to it later (PAY-005, PAY-006)
          return {
            status: 'Pending',
            providerRef: ref('BT-'),
            customerAction: 'Transfer the amount using the payment reference on your order',
            raw: sample.request ?? null,
          };
        }
        return {
          status: 'Paid',
          providerRef: ref(`${systemName.slice(-4).toUpperCase()}-`),
          raw: sample.response ?? null,
        };
      });
    },
    /**
     * The provider's callback: the handset confirmation of a mobile-money push, or the result of
     * a card payment on the gateway's hosted page. `outcome` is what the provider reports:
     * success, authorised (funds held, not captured) or failure.
     */
    async confirmPushAsync({ providerRef, accept = true, outcome = null }) {
      const reported = outcome ?? (accept ? 'success' : 'failure');
      return guarded(systemName, 'Callback', { providerRef, outcome: reported }, async () => {
        const sample = payload(payloadName) ?? {};
        if (reported === 'failure') {
          return {
            status: 'Failed', providerRef, reason: 'Request cancelled by user', raw: sample.callbackCancelled ?? null,
          };
        }
        const ids = hostedPage
          ? {
            authorizationTransactionId: ref('AUTH-'),
            captureTransactionId: reported === 'authorised' ? null : ref('CAP-'),
            gatewayToken: tokenisation ? ref('tok_') : null,
            maskedLastDigits: '4242',
            threeDSecure: threeDSecure ? 'authenticated' : 'not offered',
          }
          : {};
        if (reported === 'authorised') {
          return {
            status: 'Authorized', providerRef, ...ids, raw: sample.callback ?? null,
          };
        }
        return {
          status: 'Paid', providerRef, receipt: ref('RCPT-'), ...ids, raw: sample.callback ?? null,
        };
      });
    },

    /** The capture of an authorisation the gateway is holding. */
    async captureAsync({ providerRef }) {
      return guarded(systemName, 'Capture', { providerRef }, async () => ({
        status: 'Paid', providerRef, captureTransactionId: ref('CAP-'),
      }));
    },

    /** IPaymentConnector QueryStatus: what the provider says about a reference right now. */
    async queryStatusAsync({ providerRef, reportAs = null }) {
      return guarded(systemName, 'QueryStatus', { providerRef }, async () => ({
        providerRef,
        status: reportAs ?? 'Unknown',
        queriedOnUtc: new Date().toISOString(),
      }));
    },

    /** A provider-side reversal of a payment that had succeeded. */
    async reverseAsync({ providerRef, amount = null, reason = null }) {
      return guarded(systemName, 'Reverse', { providerRef, amount, reason }, async () => ({
        status: 'Reversed', providerRef, reversalRef: ref('REV-'), amount, reason,
      }));
    },

    /** The QR code a provider that supports it shows for the same payment reference. */
    async qrAsync({ reference, amount }) {
      if (!supportsQr) {
        return { ok: false, notSupported: true, message: `${name} does not support QR payments` };
      }
      return guarded(systemName, 'Qr', { reference, amount }, async () => ({
        ok: true,
        providerRef: ref('QR-'),
        qrPayload: `mock://${String(systemName).toLowerCase()}/qr?ref=${reference}&amount=${amount}`,
        expiresInSeconds: 300,
      }));
    },
    async refundAsync({ providerRef, amount }) {
      return guarded(systemName, 'Refund', { providerRef, amount }, async () => ({
        status: 'Refunded', providerRef, refundRef: ref('RF-'),
      }));
    },
  };
}

// ---------------------------------------------------------------- carriers --
function carrierAdapter({
  systemName, name, country, feature, interfaceName = 'IShipmentTracker',
}) {
  return {
    systemName,
    name,
    category: 'carrier',
    country,
    feature,
    interfaceName,
    async createShipmentAsync(request) {
      return guarded(systemName, 'CreateShipment', request, async () => ({
        trackingNumber: systemName === 'MalawiPostNetwork' ? `MW${Math.floor(Math.random() * 1e9)}MW` : ref(`${systemName.slice(0, 3).toUpperCase()}`),
        labelUrl: `mock://label/${ref('L-')}.pdf`,
        service: request.service ?? 'Standard',
      }));
    },
    async trackAsync({ trackingNumber }) {
      return guarded(systemName, 'Track', { trackingNumber }, async () => {
        const sample = payload('carrier-tracking') ?? { events: [] };
        return { trackingNumber, events: sample.events };
      });
    },
  };
}

// ----------------------------------------------------- messaging and other --
function smsAdapter({ systemName, name, country, feature }) {
  return {
    systemName,
    name,
    category: 'messaging',
    country,
    feature,
    interfaceName: 'ISmsProvider',
    async sendAsync({ to, text, event }) {
      return guarded(systemName, 'SendSms', { to, event, text }, async () => ({
        status: 'sent', providerRef: ref('SMS-'), segments: Math.max(1, Math.ceil((text ?? '').length / 160)),
      }));
    },
  };
}

function channelAdapter({
  systemName, name, category, feature, interfaceName, operations = ['Send'],
}) {
  const adapter = {
    systemName, name, category, feature, interfaceName,
  };
  for (const op of operations) {
    adapter[`${op.charAt(0).toLowerCase()}${op.slice(1)}Async`] = async (request) => guarded(
      systemName,
      op,
      request,
      async () => ({ status: 'accepted', providerRef: ref(`${op.slice(0, 3).toUpperCase()}-`), echo: request }),
    );
  }
  adapter.sendAsync = adapter.sendAsync ?? (async (request) => guarded(systemName, 'Send', request, async () => ({ status: 'sent', providerRef: ref('MSG-') })));
  return adapter;
}


/**
 * The back-office systems of PRD-INT-005 to PRD-INT-013, each behind the contract the chapter
 * names for it (IC-INT-03 ERP, IC-INT-04 bank account verification, IC-INT-05 government,
 * IC-INT-06 PostGlobal). Nothing reaches the network: a posting is remembered so that
 * GetPostingStatus answers it (BR-INT-021 idempotency) and GetTotals reads it back, which is what
 * the INT-006 reconciliation compares against.
 */
function erpAdapter({
  systemName, name, feature, interfaceName, specificationReceived = true,
}) {
  const postings = new Map(); // idempotency key -> { reference, amount, postingType, periodStart }
  return {
    systemName,
    name,
    feature,
    category: 'erp',
    interfaceName,
    specificationReceived,
    operations: ['PostDocument', 'GetPostingStatus', 'PullChanges', 'PushChanges', 'GetTotals'],
    postDocumentAsync: async (request) => guarded(systemName, 'PostDocument', request, async () => {
      const key = request?.idempotencyKey ?? ref('KEY-');
      if (postings.has(key)) {
        return { ...postings.get(key), status: 'Posted', duplicate: true };
      }
      const row = {
        reference: ref(`${systemName.slice(0, 4).toUpperCase()}-`),
        amount: Number(request?.amount ?? 0),
        postingType: request?.postingType ?? null,
        periodStart: request?.periodStart ?? null,
      };
      postings.set(key, row);
      return { ...row, status: 'Posted' };
    }),
    getPostingStatusAsync: async (request) => guarded(systemName, 'GetPostingStatus', request, async () => {
      const row = postings.get(request?.idempotencyKey);
      return row ? { ...row, status: 'Posted' } : { status: 'NotFound' };
    }),
    pullChangesAsync: async (request) => guarded(systemName, 'PullChanges', request, async () => ({
      records: request?.records ?? [], since: request?.since ?? null,
    })),
    pushChangesAsync: async (request) => guarded(systemName, 'PushChanges', request, async () => ({
      accepted: (request?.records ?? []).length, reference: ref('PUSH-'),
    })),
    getTotalsAsync: async (request) => guarded(systemName, 'GetTotals', request, async () => {
      const rows = [...postings.values()].filter((r) => (request?.postingType
        ? r.postingType === request.postingType
        : true) && (request?.periodStart ? r.periodStart === request.periodStart : true));
      return {
        postingType: request?.postingType ?? null,
        periodStart: request?.periodStart ?? null,
        amount: rows.reduce((sum, r) => sum + Number(r.amount ?? 0), 0),
        found: rows.length,
      };
    }),
  };
}

/** IC-INT-04 VerifyAccount, beside the IC-PAY-01 operations of PAY-024. */
function bankAdapter({
  systemName, name, feature, verificationOffered = true,
}) {
  const accounts = new Map();
  return {
    systemName,
    name,
    feature,
    category: 'bank',
    interfaceName: 'IBankAdapter (IC-PAY-01, IC-INT-04)',
    verificationOffered,
    operations: ['InitiatePayment', 'GetStatement', 'Payout', 'VerifyAccount'],
    registerAccount: (accountNumber, holderName) => accounts.set(String(accountNumber), holderName),
    initiatePaymentAsync: async (request) => guarded(systemName, 'InitiatePayment', request, async () => ({
      status: 'accepted', providerRef: ref('BNK-'),
    })),
    getStatementAsync: async (request) => guarded(systemName, 'GetStatement', request, async () => ({
      lines: request?.lines ?? payload('bank-transfer')?.statementLines ?? [],
      from: request?.from ?? null,
      to: request?.to ?? null,
    })),
    payoutAsync: async (request) => guarded(systemName, 'Payout', request, async () => ({
      status: 'accepted', providerRef: ref('PAY-'),
    })),
    verifyAccountAsync: async (request) => guarded(systemName, 'VerifyAccount', request, async () => {
      if (!verificationOffered) {
        return { result: 'NotSupported', bankReference: null };
      }
      const held = accounts.get(String(request?.accountNumber));
      if (held === undefined) {
        return {
          result: 'Mismatch', bankReference: ref('VER-'), holderName: null, reason: 'the account is not held at this bank',
        };
      }
      const same = String(held).trim().toLowerCase() === String(request?.holderName ?? '').trim().toLowerCase();
      return {
        result: same ? 'Match' : 'Mismatch',
        bankReference: ref('VER-'),
        holderName: held,
        reason: same ? null : 'the holder name does not match the account held at this bank',
      };
    }),
  };
}

/** IC-INT-06: orders, shipments and tracking with the postal operations system. */
function postalOperationsAdapter({
  systemName, name, feature, specificationReceived = false,
}) {
  return {
    systemName,
    name,
    feature,
    category: 'postal',
    interfaceName: 'IPostalSystemAdapter (IC-INT-06)',
    specificationReceived,
    operations: ['SendOrder', 'SendShipment', 'ReceiveEvent'],
    sendOrderAsync: async (request) => guarded(systemName, 'SendOrder', request, async () => ({
      reference: ref('PG-O-'), accepted: true,
    })),
    sendShipmentAsync: async (request) => guarded(systemName, 'SendShipment', request, async () => ({
      reference: ref('PG-S-'), itemIdentifier: ref('MW'), accepted: true,
    })),
    receiveEventAsync: async (request) => guarded(systemName, 'ReceiveEvent', request, async () => ({
      events: request?.events ?? [],
    })),
  };
}

/** IC-INT-05: a government or regulator system, submissions only after approval. */
function governmentAdapter({
  systemName, name, feature, purposeStated = true, supports = ['Submit', 'GetStatus'],
  category = 'government', interfaceName = 'IGovernmentAdapter (IC-INT-05)', paymentSwitch = false,
}) {
  const submissions = new Map();
  return {
    systemName,
    name,
    feature,
    category,
    interfaceName,
    purposeStated,
    operations: paymentSwitch ? [...supports, 'Settle'] : supports,
    // MANEPS is also the national payment switch PAY settles through, so it keeps that operation
    settleAsync: paymentSwitch
      ? async (request) => guarded(systemName, 'Settle', request, async () => ({
        status: 'accepted', providerRef: ref('SET-'), echo: request,
      }))
      : undefined,
    submitAsync: async (request) => guarded(systemName, 'Submit', request, async () => {
      if (!purposeStated) {
        return { status: 'NotConfigured', reference: null, sent: false };
      }
      const reference = ref(`${systemName.slice(0, 3).toUpperCase()}-`);
      submissions.set(reference, { status: 'Sent', submissionType: request?.submissionType ?? null });
      return { status: 'Sent', reference, response: 'received' };
    }),
    getStatusAsync: async (request) => guarded(systemName, 'GetStatus', request, async () => {
      const row = submissions.get(request?.reference);
      return row ? { status: 'Acknowledged', reference: request.reference } : { status: 'NotFound' };
    }),
  };
}


/**
 * The platform's own external systems, PRD-PLT section 12.1. None of them is named in the
 * source, so each mock is the shape of the contract only.
 *   - the provisioning pipeline (IC-PLT-05): creates instances, drives installation, sets status
 *   - the monitoring platform (PLT-014): takes telemetry, raises alerts, holds the operator view
 *   - the backup and disaster-recovery service (PLT-016): backups, restore tests, failover
 *   - the exchange-rate source (IC-PLT-06): GetCurrencyLiveRates
 *   - machine translation (PLT-025): the native Google Translate and DeepL options
 */
function provisioningPipelineAdapter({ systemName, name, feature }) {
  const notifications = [];
  return {
    systemName,
    name,
    feature,
    category: 'provisioning',
    interfaceName: 'IProvisioningPipeline (IC-PLT-05)',
    operations: ['CreateInstance', 'ReleasePlugins', 'Notify'],
    createInstanceAsync: async (request) => guarded(systemName, 'CreateInstance', request, async () => ({
      status: 'created', instanceCode: request?.instanceCode ?? null, databaseCreated: true,
    })),
    releasePluginsAsync: async (request) => guarded(systemName, 'ReleasePlugins', request, async () => ([
      'Product.PLT', 'Product.CAT', 'Product.CHK', 'Product.PAY', 'Product.SEC',
      'Misc.AzureBlob', 'Misc.CloudflareImages',
    ])),
    notifyAsync: async (request) => guarded(systemName, 'Notify', request, async () => {
      const entry = {
        to: request?.to ?? [], instanceCode: request?.instanceCode ?? null, status: request?.status ?? null, sentOutsideInstance: true,
      };
      notifications.push(entry);
      return { status: 'sent', ...entry };
    }),
    notificationsSent: () => notifications.slice(),
  };
}

/**
 * The data warehouse PRD-RPT-003 extracts into. The source names no product (MG-12), so this is a
 * mock behind IC-RPT-01: it keeps the files and manifests a run writes, serves the views a
 * consumer reads, and hands out read-only accounts.
 */
function dataWarehouseAdapter({ systemName, name, feature }) {
  const staging = [];
  const views = {};
  const accounts = [];
  const checksum = (rows) => {
    const text = JSON.stringify(rows);
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) {
      hash = ((hash * 31) + text.charCodeAt(i)) % 2147483647;
    }
    return `crc-${hash.toString(16)}`;
  };
  return {
    systemName,
    name,
    feature,
    category: 'analytics',
    interfaceName: 'IDataWarehouse (IC-RPT-01)',
    operations: ['WriteStaging', 'ReadView', 'GrantReadOnlyAccount', 'LoadView'],
    writeStagingAsync: async (request) => guarded(systemName, 'WriteStaging', request, async () => {
      const manifest = {
        dataset: request?.dataset ?? null,
        runId: request?.runId ?? null,
        rowCount: (request?.rows ?? []).length,
        checksum: checksum(request?.rows ?? []),
        treatedFields: request?.treatedFields ?? [],
        dataDictionaryFields: (request?.dataDictionary ?? []).length,
        writtenOnUtc: new Date().toISOString(),
      };
      staging.push({ manifest, rows: request?.rows ?? [] });
      views[request?.dataset] = request?.rows ?? [];
      return { status: 'accepted', manifest };
    }),
    /** A view a BI tool or another consumer reads; a view that was never loaded is absent. */
    readViewAsync: async (request) => guarded(systemName, 'ReadView', request, async () => {
      const rows = views[request?.view];
      if (rows === undefined) return { found: false, rows: null };
      return { found: true, rows };
    }),
    /** A dataset another system loads straight into the warehouse (GA4 visits, for example). */
    loadViewAsync: async (request) => guarded(systemName, 'LoadView', request, async () => {
      views[request?.view] = request?.rows ?? [];
      return { status: 'loaded', view: request?.view, rowCount: (request?.rows ?? []).length };
    }),
    grantReadOnlyAccountAsync: async (request) => guarded(systemName, 'GrantReadOnlyAccount', request, async () => {
      const account = {
        consumer: request?.consumer ?? null,
        username: `ro_${String(request?.consumer ?? 'consumer').toLowerCase().replace(/\W+/g, '_')}`,
        readOnly: true,
        writeAccessToShopDatabase: false,
        viewsOnly: true,
      };
      accounts.push(account);
      return { account };
    }),
    stagingWritten: () => staging.slice(),
    accountsGranted: () => accounts.slice(),
  };
}

/**
 * The BI platform PRD-RPT-002, 004, 005, 006, 010, 011 and 012 build their dashboards in. The
 * source names no product (KG-17) and it is licensed (PAID-STUB), so this is a mock behind
 * IC-RPT-03: it takes the KPI catalogue, keeps groups and their rights, schedules deliveries and
 * records what it sent.
 */
function biPlatformAdapter({ systemName, name, feature }) {
  let catalogue = [];
  const groups = [];
  const dashboards = [];
  const schedules = [];
  const deliveries = [];
  const savedQueries = [];
  const log = [];
  return {
    systemName,
    name,
    feature,
    category: 'analytics',
    interfaceName: 'IBiPlatform (IC-RPT-03)',
    operations: [
      'ImportKpiCatalogue', 'GetMonthlyTemplate', 'SaveGroup', 'MapRoleToGroup', 'SaveDashboard',
      'OpenDashboard', 'SaveSchedule', 'Deliver', 'RunQuery', 'SaveQuery', 'CommentOnQuery', 'Export',
    ],
    importKpiCatalogueAsync: async (request) => guarded(systemName, 'ImportKpiCatalogue', request, async () => {
      catalogue = request?.definitions ?? [];
      return { status: 'imported', definitions: catalogue.length, format: 'the semantic-layer payload of this BI platform (the product is not named in the source)' };
    }),
    /** The monthly template's sections and KPIs are configured here; the source states neither. */
    getMonthlyTemplateAsync: async (request) => guarded(systemName, 'GetMonthlyTemplate', request, async () => ({
      sections: null, note: 'the monthly template is configured in the BI platform; its content is not stated in the source',
    })),
    saveGroupAsync: async (request) => guarded(systemName, 'SaveGroup', request, async () => {
      const existing = groups.find((g) => g.name === request?.name);
      const row = {
        name: request?.name ?? null,
        roles: request?.roles ?? [],
        sensitiveData: request?.sensitiveData === true,
        rowScope: request?.rowScope ?? null,
      };
      if (existing) Object.assign(existing, row);
      else groups.push(row);
      log.push({ event: 'group saved', ...row, at: new Date().toISOString() });
      return { status: 'saved', group: row };
    }),
    mapRoleToGroupAsync: async (request) => guarded(systemName, 'MapRoleToGroup', request, async () => {
      const group = groups.find((g) => g.name === request?.group);
      if (!group) return { status: 'refused', reason: 'no such group' };
      const before = [...group.roles];
      group.roles = request?.roles ?? [];
      log.push({
        event: 'role mapping changed', group: group.name, before, after: group.roles, at: new Date().toISOString(),
      });
      return { status: 'saved', group: group.name, roles: group.roles };
    }),
    saveDashboardAsync: async (request) => guarded(systemName, 'SaveDashboard', request, async () => {
      const unknown = (request?.kpiCodes ?? []).filter((c) => !catalogue.some((k) => k.code === c));
      if (unknown.length > 0) return { status: 'refused', reason: 'those KPI codes are not in the imported catalogue', unknown };
      const row = {
        name: request?.name ?? null,
        kpiCodes: request?.kpiCodes ?? [],
        sharedWithGroup: request?.sharedWithGroup ?? null,
        author: request?.author ?? null,
      };
      dashboards.push(row);
      return { status: 'saved', dashboard: row };
    }),
    /** Group membership, field-level security and row-level scope, as PRD-RPT-005 describes them. */
    openDashboardAsync: async (request) => guarded(systemName, 'OpenDashboard', request, async () => {
      const dashboard = dashboards.find((d) => d.name === request?.dashboard);
      if (!dashboard) return { allowed: false, reason: 'no such dashboard' };
      const memberGroups = groups.filter((g) => (g.roles ?? [])
        .some((r) => (request?.roles ?? []).includes(r)));
      if (dashboard.sharedWithGroup
        && !memberGroups.some((g) => g.name === dashboard.sharedWithGroup)) {
        return { allowed: false, reason: 'the user is in no group this dashboard is shared with', rows: null };
      }
      const sensitiveAllowed = memberGroups.some((g) => g.sensitiveData === true);
      const scopes = memberGroups.map((g) => g.rowScope).filter(Boolean);
      const rows = (request?.rows ?? []).filter((row) => scopes.length === 0
        || scopes.some((scope) => Object.entries(scope).every(([k, v]) => String(row[k]) === String(v))));
      const fields = request?.fields ?? [];
      const masked = fields
        .filter((f) => f.dataClass && f.dataClass !== 'None' && !sensitiveAllowed)
        .map((f) => f.name);
      return {
        allowed: true,
        rows: rows.map((row) => {
          const out = { ...row };
          for (const field of masked) out[field] = '***';
          return out;
        }),
        maskedFields: masked,
        sensitiveDataAllowed: sensitiveAllowed,
        rowScopes: scopes,
      };
    }),
    saveScheduleAsync: async (request) => guarded(systemName, 'SaveSchedule', request, async () => {
      const row = {
        report: request?.report ?? null,
        frequency: request?.frequency ?? null,
        recipients: request?.recipients ?? [],
        format: request?.format ?? null,
      };
      schedules.push(row);
      return { status: 'saved', schedule: row };
    }),
    deliverAsync: async (request) => guarded(systemName, 'Deliver', request, async () => {
      const row = {
        report: request?.report ?? null,
        to: request?.to ?? null,
        format: request?.format ?? null,
        asAttachment: request?.asAttachment !== false,
        failed: request?.failRecipient === request?.to,
        at: new Date().toISOString(),
      };
      deliveries.push(row);
      return row.failed
        ? { status: 'failed', reason: 'the recipient mailbox refused the message', delivery: row }
        : { status: 'sent', delivery: row };
    }),
    /** An analyst queries the warehouse views only, never the shop database. */
    runQueryAsync: async (request) => guarded(systemName, 'RunQuery', request, async () => {
      const onViews = /^\s*select/i.test(String(request?.sql ?? ''))
        && !/\b(dbo\.)?(Order|Customer|Product)\b/.test(String(request?.sql ?? ''));
      if (!onViews) {
        return { status: 'refused', reason: 'an analyst query runs on the warehouse views only', ranOnShopDatabase: false };
      }
      return { status: 'ran', rows: request?.rows ?? [], ranOnShopDatabase: false, exportFormats: ['xlsx', 'csv'] };
    }),
    saveQueryAsync: async (request) => guarded(systemName, 'SaveQuery', request, async () => {
      const existing = savedQueries.find((q) => q.name === request?.name);
      if (existing) {
        existing.versions.push({ sql: request?.sql ?? null, at: new Date().toISOString(), by: request?.author ?? null });
        return { status: 'saved', query: existing.name, versions: existing.versions.length };
      }
      const row = {
        name: request?.name ?? null,
        versions: [{ sql: request?.sql ?? null, at: new Date().toISOString(), by: request?.author ?? null }],
        comments: [],
        sharedWith: request?.sharedWith ?? [],
      };
      savedQueries.push(row);
      return { status: 'saved', query: row.name, versions: 1 };
    }),
    commentOnQueryAsync: async (request) => guarded(systemName, 'CommentOnQuery', request, async () => {
      const query = savedQueries.find((q) => q.name === request?.query);
      if (!query) return { status: 'refused', reason: 'no such saved query' };
      query.comments.push({ by: request?.by ?? null, text: request?.text ?? null, at: new Date().toISOString() });
      return {
        status: 'saved', comments: query.comments.length, versions: query.versions.length, query: query.name,
      };
    }),
    /** What a report open in the BI platform offers (AC-RPT-004-03-01). */
    exportAsync: async (request) => guarded(systemName, 'Export', request, async () => ({
      formats: ['pdf', 'xlsx', 'csv'],
      imageExportForCharts: true,
      chosen: request?.format ?? 'pdf',
    })),
    catalogueImported: () => catalogue.slice(),
    groupsConfigured: () => groups.slice(),
    deliveriesSent: () => deliveries.slice(),
    schedulesConfigured: () => schedules.slice(),
    platformLog: () => log.slice(),
    savedQueriesHeld: () => savedQueries.slice(),
  };
}

function monitoringPlatformAdapter({ systemName, name, feature }) {
  const telemetry = [];
  const alerts = [];
  return {
    systemName,
    name,
    feature,
    category: 'monitoring',
    interfaceName: 'IMonitoringPlatform (PLT-014)',
    operations: ['ExportTelemetry', 'RaiseAlert', 'CrossClientView'],
    exportTelemetryAsync: async (request) => guarded(systemName, 'ExportTelemetry', request, async () => {
      telemetry.push(request);
      return { status: 'accepted', received: telemetry.length };
    }),
    raiseAlertAsync: async (request) => guarded(systemName, 'RaiseAlert', request, async () => {
      const entry = {
        rule: request?.rule ?? null,
        metric: request?.metric ?? null,
        measured: request?.measured ?? null,
        threshold: request?.threshold ?? null,
        recipients: request?.recipients ?? [],
        raisedAt: new Date().toISOString(),
      };
      alerts.push(entry);
      return { status: 'raised', ...entry };
    }),
    telemetryReceived: () => telemetry.slice(),
    alertsRaised: () => alerts.slice(),
  };
}

function backupServiceAdapter({ systemName, name, feature }) {
  return {
    systemName,
    name,
    feature,
    category: 'backup',
    interfaceName: 'IBackupAndRecoveryService (PLT-016)',
    operations: ['RunBackup', 'VerifyBackup', 'RestoreToRecoverySite'],
    runBackupAsync: async (request) => guarded(systemName, 'RunBackup', request, async () => ({
      status: 'succeeded',
      reference: ref('BAK-'),
      sizeBytes: 1024 * 1024 * 512,
      startedAt: new Date().toISOString(),
      // AC-PLT-016-01-01: the backup runs at the database or hosting layer and takes no
      // application lock, so the storefront and admin keep working while it runs.
      applicationLocked: false,
      onlineBackup: true,
    })),
    verifyBackupAsync: async (request) => guarded(systemName, 'VerifyBackup', request, async () => ({
      status: 'verified', reference: request?.reference ?? null,
    })),
    restoreToRecoverySiteAsync: async (request) => guarded(systemName, 'RestoreToRecoverySite', request, async () => ({
      status: 'restored',
      site: request?.site ?? null,
      recoveryTimeMinutes: 42,
      dataLossMinutes: 5,
      smokeTests: 'passed',
    })),
  };
}

function exchangeRateAdapter({
  systemName, name, feature, rates = {},
}) {
  return {
    systemName,
    name,
    feature,
    category: 'exchange-rate',
    interfaceName: 'IExchangeRateProvider (IC-PLT-06)',
    operations: ['GetCurrencyLiveRates'],
    getCurrencyLiveRatesAsync: async (request) => guarded(systemName, 'GetCurrencyLiveRates', request, async () => {
      const table = rates[request?.primaryExchangeRateCurrencyCode] ?? null;
      if (!table) {
        const err = new Error(`${systemName} has no rates relative to ${request?.primaryExchangeRateCurrencyCode}`);
        err.code = 'RATE_SOURCE_UNAVAILABLE';
        throw err;
      }
      return Object.entries(table).map(([currencyCode, rate]) => ({ currencyCode, rate }));
    }),
  };
}

function translationServiceAdapter({ systemName, name, feature }) {
  return {
    systemName,
    name,
    feature,
    category: 'translation',
    interfaceName: 'ITranslationService (PLT-025, native TranslationSettings)',
    operations: ['Translate'],
    translateAsync: async (request) => guarded(systemName, 'Translate', request, async () => ({
      status: 'translated',
      languageCode: request?.targetLanguageCode ?? null,
      text: `[${systemName}:${request?.targetLanguageCode ?? '??'}] ${request?.text ?? ''}`,
      machineGenerated: true,
    })),
  };
}


/**
 * The AI and machine-learning external systems, PRD-AI section 12.1. The source names none of
 * them, so each mock is the shape of the contract only.
 *
 * IC-AI-01 is the native language-model client (ArtificialIntelligenceHttpClient.SendQueryAsync
 * with the provider from ArtificialIntelligenceSettings). IC-AI-03 is the one external ML service
 * contract: Score, Recommend, SendEvents, DeleteSubjectData, Forecast and Inspect. IC-AI-04 is the
 * document service: OCR, CheckId and the IC-DOC-06 field extraction.
 */
function languageModelAdapter({ systemName, name, feature }) {
  return {
    systemName,
    name,
    feature,
    category: 'language-model',
    interfaceName: 'IArtificialIntelligenceHttpClient (IC-AI-01)',
    operations: ['SendQuery', 'GenerateImage'],
    // the mock answers from the excerpts it was given, never from itself: a prompt with no
    // approved content comes back with no answer, which is what BR-AI-001 requires
    sendQueryAsync: async (request) => guarded(systemName, 'SendQuery', request, async () => {
      const excerpts = request?.excerpts ?? [];
      if (excerpts.length === 0) {
        return { status: 'answered', text: null, groundedIn: [], noApprovedContent: true };
      }
      return {
        status: 'answered',
        text: `${excerpts.map((e) => e.text ?? e).join(' ')}`.slice(0, 480),
        groundedIn: excerpts.map((e) => e.title ?? e.source ?? 'an approved answer'),
        provider: systemName,
      };
    }),
    generateTextAsync: async (request) => guarded(systemName, 'SendQuery', request, async () => ({
      status: 'answered',
      text: `${request?.keywords ?? ''} - ${request?.tone ?? 'plain'} description generated for ${request?.subject ?? 'the product'}.`,
      provider: systemName,
    })),
    generateImageAsync: async (request) => guarded(systemName, 'GenerateImage', request, async () => ({
      status: 'generated',
      // the bytes a real provider would return; the signature is a real PNG header so that the
      // ADM-008 upload check has something to check
      fileName: `ai-${ref('IMG-').toLowerCase()}.png`,
      contentType: 'image/png',
      bytesBase64: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'),
      prompt: request?.prompt ?? null,
      provider: systemName,
    })),
  };
}

function mlServiceAdapter({ systemName, name, feature }) {
  const deleted = new Set();
  const events = [];
  return {
    systemName,
    name,
    feature,
    category: 'machine-learning',
    interfaceName: 'IMlServiceAdapter (IC-AI-03)',
    operations: ['Score', 'Recommend', 'SendEvents', 'DeleteSubjectData', 'Forecast', 'Inspect'],
    modelVersion: '2026.11.1',
    scoreAsync: async (request) => guarded(systemName, 'Score', request, async () => ({
      status: 'scored',
      score: Number(((Number(request?.amount ?? 100) % 97) / 100).toFixed(2)),
      modelVersion: '2026.11.1',
      reasons: ['the amount is above this account average', 'a new device'],
    })),
    recommendAsync: async (request) => guarded(systemName, 'Recommend', request, async () => ({
      status: 'ranked',
      productIds: request?.candidateIds ?? [],
      modelVersion: '2026.11.1',
      surface: request?.surface ?? null,
    })),
    sendEventsAsync: async (request) => guarded(systemName, 'SendEvents', request, async () => {
      // The platform is what stops events for a deleted subject (AC-AI-007-01-04); a service that
      // is sent events again takes them, because the platform only sends them once consent is
      // given again. The mock says so rather than refusing for ever.
      const afterDeletion = deleted.delete(request?.key);
      events.push(...(request?.events ?? []));
      return {
        status: 'accepted', forwarded: (request?.events ?? []).length, afterDeletion,
      };
    }),
    deleteSubjectDataAsync: async (request) => guarded(systemName, 'DeleteSubjectData', request, async () => {
      deleted.add(request?.key);
      return { status: 'deletion requested', key: request?.key ?? null, at: new Date().toISOString() };
    }),
    forecastAsync: async (request) => guarded(systemName, 'Forecast', request, async () => ({
      status: 'forecast',
      modelVersion: '2026.11.1',
      rows: (request?.history ?? []).map((h) => ({
        category: h.category ?? null,
        region: h.region ?? null,
        period: h.period ?? null,
        quantity: Math.round(Number(h.quantity ?? 0) * 1.1),
      })),
    })),
    inspectAsync: async (request) => guarded(systemName, 'Inspect', request, async () => ({
      status: 'inspected',
      modelVersion: '2026.11.1',
      findings: [
        { defect: 'a torn corner', confidence: 0.82 },
        { defect: 'discolouring', confidence: 0.41 },
      ],
    })),
  };
}

function identityDocumentAdapter({ systemName, name, feature }) {
  return {
    systemName,
    name,
    feature,
    category: 'document-ai',
    interfaceName: 'IDocumentAiAdapter (IC-AI-04)',
    operations: ['Ocr', 'CheckId', 'Extract'],
    ocrAsync: async (request) => guarded(systemName, 'Ocr', request, async () => ({
      status: 'read',
      text: `the text of ${request?.fileName ?? 'the image'}`,
      fields: {
        fullName: { value: 'A Person', confidence: 0.94 },
        documentNumber: { value: 'ID-4457821', confidence: 0.88 },
        dateOfBirth: { value: '1988-04-02', confidence: 0.52 },
      },
    })),
    // the result values are the IC-IAM-02 standard ones (decision ONE-RECORD)
    checkIdAsync: async (request) => guarded(systemName, 'CheckId', request, async () => ({
      status: 'checked',
      result: 'Verified',
      reasons: ['the photograph matches', 'the document is not expired'],
      documentType: request?.documentType ?? null,
    })),
    extractAsync: async (request) => guarded(systemName, 'Extract', request, async () => ({
      status: 'extracted',
      documentType: request?.documentType ?? null,
      fields: {
        fullName: { value: 'A Person', confidence: 0.94 },
        documentNumber: { value: 'ID-4457821', confidence: 0.88 },
      },
    })),
  };
}

/**
 * The e-Government external systems, PRD-EGV section 12.1. Neither an agency system nor an
 * identity system is named in the source, so each mock is the shape of the contract only:
 * IC-EGV-01 NotifyFeePaid / RemittanceReport / RemittanceConfirmation, and IC-EGV-02
 * VerifyOrRegister whose results are the IC-IAM-02 values.
 */
function agencySystemAdapter({ systemName, name, feature = 'PRD-EGV-005' }) {
  return {
    systemName,
    name,
    feature,
    category: 'agency',
    interfaceName: 'IAgencyConnector (IC-EGV-01)',
    operations: ['NotifyFeePaid', 'RemittanceReport', 'RemittanceConfirmation'],
    notifyFeePaidAsync: async (request) => guarded(systemName, 'NotifyFeePaid', request, async () => ({
      status: 'acknowledged', reference: ref('FEE-'), echo: request,
    })),
    remittanceReportAsync: async (request) => guarded(systemName, 'RemittanceReport', request, async () => ({
      status: 'acknowledged', fileReference: ref('RPT-'), lines: (request?.lines ?? []).length, format: request?.format ?? null,
    })),
    verifyConfirmationAsync: async (request) => guarded(systemName, 'RemittanceConfirmation', request, async () => ({
      valid: request?.signature === `sig-${request?.batchId}`,
      batchId: request?.batchId ?? null,
    })),
  };
}

function identityServiceAdapter({ systemName, name, feature = 'PRD-EGV-007' }) {
  return {
    systemName,
    name,
    feature,
    category: 'identity-service',
    interfaceName: 'IIdentityConnector (IC-EGV-02)',
    operations: ['VerifyOrRegister'],
    verifyOrRegisterAsync: async (request) => guarded(systemName, 'VerifyOrRegister', request, async () => {
      const data = request?.identityData ?? {};
      // the mock answers from the data it is given, in the IC-IAM-02 values
      if (!data.nationalId) return { result: 'Inconclusive', externalReference: null };
      if (String(data.nationalId).startsWith('NOT')) return { result: 'NotVerified', externalReference: null };
      return { result: 'Verified', externalReference: ref('ID-') };
    }),
  };
}


/**
 * The financial-services partners, PRD-FIN section 12.1. No lender, insurer, service provider or
 * programme registry is named in the source, so each mock is the shape of the contract only:
 * IC-FIN-01 (lender), IC-FIN-02 (insurer), IC-FIN-03 (service provider) and IC-FIN-04 (registry).
 */
function lenderAdapter({ systemName, name, feature = 'PRD-FIN-001' }) {
  return {
    systemName,
    name,
    feature,
    category: 'finance-lender',
    interfaceName: 'ILenderConnector (IC-FIN-01)',
    operations: ['SubmitApplication', 'WithdrawConsent', 'StatusCallback', 'ReportRepayment', 'ShareInvoice'],
    submitApplicationAsync: async (request) => guarded(systemName, 'SubmitApplication', request, async () => ({
      status: 'received', reference: ref('APP-'), categoriesReceived: Object.keys(request?.dataSet ?? {}),
    })),
    withdrawConsentAsync: async (request) => guarded(systemName, 'WithdrawConsent', request, async () => ({
      status: 'acknowledged', consentReference: request?.consentReference ?? null,
    })),
    reportRepaymentAsync: async (request) => guarded(systemName, 'ReportRepayment', request, async () => ({
      status: 'acknowledged', reference: ref('REP-'), amount: request?.amount ?? null,
    })),
    shareInvoiceAsync: async (request) => guarded(systemName, 'ShareInvoice', request, async () => ({
      status: 'received', reference: ref('INV-'),
    })),
    // the callback the partner posts back is signed; an unsigned or wrong signature is refused
    verifyCallbackAsync: async (request) => guarded(systemName, 'StatusCallback', request, async () => ({
      valid: request?.signature === `sig-${request?.referralId}`,
    })),
  };
}

function insurerAdapter({ systemName, name, feature = 'PRD-FIN-003' }) {
  return {
    systemName,
    name,
    feature,
    category: 'finance-insurer',
    interfaceName: 'IInsurerConnector (IC-FIN-02)',
    operations: ['IssuePolicy', 'CancelPolicy', 'SubmitClaim', 'ClaimStatus'],
    issuePolicyAsync: async (request) => guarded(systemName, 'IssuePolicy', request, async () => ({
      status: 'issued', policyNumber: ref('POL-'), orderReference: request?.orderReference ?? null,
    })),
    cancelPolicyAsync: async (request) => guarded(systemName, 'CancelPolicy', request, async () => ({
      status: 'cancelled', policyNumber: request?.policyNumber ?? null,
    })),
    submitClaimAsync: async (request) => guarded(systemName, 'SubmitClaim', request, async () => ({
      status: 'received', claimReference: ref('CLM-'), evidence: (request?.evidence ?? []).length,
    })),
    verifyCallbackAsync: async (request) => guarded(systemName, 'ClaimStatus', request, async () => ({
      valid: request?.signature === `sig-${request?.referralId}`,
    })),
  };
}

function partnerServiceAdapter({ systemName, name, feature = 'PRD-FIN-005' }) {
  return {
    systemName,
    name,
    feature,
    category: 'finance-service',
    interfaceName: 'IPartnerServiceConnector (IC-FIN-03)',
    operations: ['ValidateAccount', 'Fulfil'],
    validateAccountAsync: async (request) => guarded(systemName, 'ValidateAccount', request, async () => {
      const reference = String(request?.accountReference ?? '');
      if (!reference || reference.startsWith('BAD')) return { valid: false, reason: 'the provider did not accept the reference' };
      return { valid: true, accountName: `Account ${reference}` };
    }),
    fulfilAsync: async (request) => guarded(systemName, 'Fulfil', request, async () => ({
      status: 'fulfilled', receiptReference: ref('RCT-'), amount: request?.amount ?? null,
    })),
  };
}

function programmeRegistryAdapter({ systemName, name, feature = 'PRD-FIN-004' }) {
  return {
    systemName,
    name,
    feature,
    category: 'finance-registry',
    interfaceName: 'IProgrammeRegistry (IC-FIN-04)',
    operations: ['CheckEligibility'],
    checkEligibilityAsync: async (request) => guarded(systemName, 'CheckEligibility', request, async () => {
      const id = String(request?.identifiers?.farmerNumber ?? request?.identifiers?.nationalId ?? '');
      if (!id) return { result: 'Not eligible', reason: 'no identifier was given' };
      if (id.startsWith('NOT')) return { result: 'Not eligible' };
      return {
        result: 'Eligible',
        reference: ref('ELG-'),
        expiresOnUtc: new Date(Date.now() + 365 * 86400000).toISOString(),
      };
    }),
  };
}

/** The master-data sources of PRD-INT-010: outlets, service catalogue and tariffs. */
function masterDataAdapter({ systemName, name, feature }) {
  return {
    systemName,
    name,
    feature,
    category: 'master-data',
    interfaceName: 'IMasterDataAdapter (IC-INT-03 PullChanges)',
    operations: ['PullOutlets', 'PullServices', 'PullTariffs'],
    pullOutletsAsync: async (request) => guarded(systemName, 'PullOutlets', request, async () => ({
      records: request?.records ?? [],
    })),
    pullServicesAsync: async (request) => guarded(systemName, 'PullServices', request, async () => ({
      records: request?.records ?? [],
    })),
    pullTariffsAsync: async (request) => guarded(systemName, 'PullTariffs', request, async () => ({
      records: request?.records ?? [],
    })),
  };
}

/** The API gateway of PRD-INT-002: an external product, so everything here is its mock. */
function gatewayAdapter({ systemName, name, feature }) {
  return {
    systemName,
    name,
    feature,
    category: 'gateway',
    interfaceName: 'IApiGateway (INT-002, decision API-GW)',
    operations: ['Route', 'ValidateToken', 'Egress'],
    routeAsync: async (request) => guarded(systemName, 'Route', request, async () => ({
      routed: true, route: request?.route ?? null, viaGateway: true,
    })),
    validateTokenAsync: async (request) => guarded(systemName, 'ValidateToken', request, async () => ({
      valid: Boolean(request?.token) && request.token !== 'expired' && request.token !== 'invalid',
      issuer: request?.issuer ?? 'the configured authorization server',
    })),
    egressAsync: async (request) => guarded(systemName, 'Egress', request, async () => ({
      sent: true, target: request?.target ?? null, loggedInGatewayTrafficLog: true,
    })),
  };
}

/**
 * Google Cloud Retail Search, as the bundled AIRecommendation.GoogleAI plugin calls it
 * (PRD-SRC-001, AC-SRC-001-02-01 and 02-05). The catalogue rows the plugin synced are passed in
 * with the query, because nothing here reads the shop's store. The understanding of the words is
 * deliberately simple and written down: every word must appear somewhere in the row's text, a
 * quantity such as "1 kg" matches the pack size or a specification value, and the rows come back
 * in the order of how much of the query they carry.
 */
function googleAiSearchAdapter({ systemName, name, feature }) {
  const shape = payload('google-ai-search');
  const understand = (query) => {
    const words = String(query ?? '').toLowerCase().match(/[a-z0-9.,]+/g) ?? [];
    const stop = ['in', 'of', 'the', 'a', 'an', 'with', 'for', 'and', 'packs', 'pack'];
    const quantities = [];
    const terms = [];
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i];
      if (stop.includes(word)) continue;
      const unit = /^(kg|g|kilogram|kilograms|gram|grams|ml|l|litre|litres)$/.test(word);
      if (unit && i > 0 && /^[0-9]+([.,][0-9]+)?$/.test(words[i - 1])) {
        quantities.push(`${words[i - 1]} ${word}`);
        continue;
      }
      if (/^[0-9]+([.,][0-9]+)?$/.test(word) && i + 1 < words.length
        && /^(kg|g|ml|l)$/.test(words[i + 1])) continue;
      terms.push(word);
    }
    return { terms, quantities };
  };
  return {
    systemName,
    name,
    feature,
    interfaceName: 'IAIRecommendationProvider (bundled AIRecommendation.GoogleAI)',
    payloadShape: shape,
    async searchAsync(request) {
      return guarded(systemName, 'Search', { query: request?.query, visitorId: request?.visitorId }, async () => {
        const { terms, quantities } = understand(request?.query);
        const rows = request?.catalogue ?? [];
        const scored = [];
        for (const row of rows) {
          const text = [
            row.title, row.shortDescription, row.fullDescription, row.categories?.join(' '),
            row.manufacturer, row.tags?.join(' '), row.packSize,
            Object.values(row.attributes ?? {}).join(' '),
          ].filter(Boolean).join(' ').toLowerCase();
          const everyTerm = terms.every((t) => text.includes(t));
          const everyQuantity = quantities.every((qty) => {
            const [amount, unit] = qty.split(' ');
            const normalized = text.replace(/\s+/g, ' ');
            return normalized.includes(`${amount} ${unit}`) || normalized.includes(`${amount}${unit}`);
          });
          if (terms.length + quantities.length === 0 || !(everyTerm && everyQuantity)) continue;
          const score = terms.reduce((sum, t) => sum
            + (String(row.title ?? '').toLowerCase().includes(t) ? 3 : 1), 0)
            + quantities.length * 2;
          scored.push({ id: String(row.id), score, title: row.title });
        }
        scored.sort((a, b) => b.score - a.score || Number(a.id) - Number(b.id));
        return {
          results: scored.map((row) => ({ id: row.id, product: { title: row.title }, score: row.score })),
          totalSize: scored.length,
          attributionToken: shape?.searchResponse?.attributionToken ?? 'mock-attribution-token',
          understood: { terms, quantities },
        };
      });
    },
    async call(operation, request) {
      if (operation === 'Search') return this.searchAsync(request);
      throw new Error(`${systemName} has no operation ${operation}`);
    },
  };
}

/**
 * Antivirus engine (IC-ADM-05 Scan) - PRD-ADM-008. The engine is not named in the source, so the
 * adapter is the contract only. The industry EICAR test string is what a real engine is tested
 * with, so a file whose name or bytes carry it comes back infected.
 */
/**
 * Web analytics (PRD-SRC-021). The analytics property is external, so both bundled widgets talk
 * to a mock behind the same call the real one makes: Google Analytics 4 Measurement Protocol for
 * the server-side e-commerce events and gtag in the page for the rest, and the Facebook Pixel
 * browser event. The measurement key never reaches this mock and is never recorded.
 */
function analyticsAdapter({
  systemName, name, feature, payloadName, idField, events,
}) {
  const shape = payload(payloadName);
  return {
    systemName,
    name,
    category: 'analytics',
    feature,
    interfaceName: 'IWidgetPlugin (bundled)',
    events,
    payloadName,
    async sendEventAsync({
      event, payload: body = {}, serverSide = false, ...rest
    }) {
      const propertyId = rest[idField] ?? null;
      return guarded(systemName, 'SendEvent', { event, [idField]: propertyId, serverSide }, async () => {
        if (!propertyId) {
          return { accepted: false, status: 400, reason: `${idField} is empty, so the property is unknown` };
        }
        if (!events.includes(event)) {
          return { accepted: false, status: 400, reason: `${event} is not an event this widget sends` };
        }
        return {
          accepted: true,
          status: shape?.response?.status ?? 204,
          event,
          [idField]: propertyId,
          serverSide: serverSide === true,
          received: body,
          endpoint: systemName === 'Widgets.GoogleAnalytics'
            ? 'https://www.google-analytics.com/mp/collect'
            : 'https://www.facebook.com/tr/',
          recordedShape: payloadName,
        };
      });
    },
  };
}

/**
 * Cross-border postal systems (PRD-LOG-016): the customs declaration system, the global
 * monitoring exchange and the duty lookup. Each is external and not named in the kit beyond its
 * role, so the mock answers in the shape the chapter describes and records what it was sent.
 */
function postalSystemAdapter({
  systemName, name, feature, operations,
}) {
  return {
    systemName,
    name,
    category: 'postal',
    feature,
    interfaceName: 'IPostalSystemAdapter',
    operations,
    async submitDeclarationAsync({ declaration }) {
      return guarded(systemName, 'SubmitDeclaration', { lines: (declaration?.lines ?? []).length }, async () => {
        const missing = (declaration?.lines ?? []).filter((l) => !l.hsCode || !l.countryOfOrigin);
        if (missing.length > 0) {
          return {
            accepted: false,
            reference: null,
            reasons: missing.map((l) => `${l.productName}: the tariff code and the country of origin are needed`),
          };
        }
        return { accepted: true, reference: ref('CDS-'), reasons: [] };
      });
    },
    async exchangeAsync() {
      return guarded(systemName, 'Exchange', {}, async () => ({
        sent: { items: 0, bags: 0 },
        received: { items: 0, bags: 0 },
        note: 'the data set of the interface specification is not stated in the kit',
      }));
    },
    async dutyAsync({ order }) {
      return guarded(systemName, 'GetDuty', { orderNumber: order?.orderNumber ?? null }, async () => ({
        amount: Number((Number(order?.total ?? 0) * 0.12).toFixed(2)),
        currency: order?.currency ?? null,
        source: name,
      }));
    },
  };
}

function antivirusAdapter({ systemName, name, feature }) {
  return {
    systemName,
    name,
    category: 'security',
    feature,
    interfaceName: 'IAntivirusEngine (IC-ADM-05)',
    async scanAsync({ fileName, contentType, bytes }) {
      return guarded(systemName, 'Scan', { fileName, contentType, size: bytes?.length ?? 0 }, async () => {
        const text = Buffer.from(bytes ?? []).toString('latin1');
        const infected = /eicar/i.test(String(fileName)) || text.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE');
        return infected
          ? { result: 'Infected', signature: 'EICAR-Test-File', engine: systemName }
          : { result: 'Clean', engine: systemName };
      });
    },
  };
}

/**
 * Sanctions-list provider (IC-ADM-06 Screen party) - PRD-ADM-005. Not named in the source.
 * The watch list here is synthetic (P-5) and matches on a surname, as a real list does.
 */
function sanctionsAdapter({ systemName, name, feature }) {
  const list = ['Redlist', 'Sanctioned', 'Blocked Trading Co'];
  return {
    systemName,
    name,
    category: 'compliance',
    feature,
    interfaceName: 'ISanctionsProvider (IC-ADM-06)',
    async screenAsync({ name: party, country, identifiers = [] }) {
      return guarded(systemName, 'ScreenParty', { party, country, identifiers }, async () => {
        const hit = list.find((entry) => String(party ?? '').toLowerCase().includes(entry.toLowerCase()));
        return hit
          ? {
            result: 'PossibleMatch', score: 0.92, listVersion: '2026-11-01', matches: [{ name: hit, list: 'synthetic watch list (P-5)' }],
          }
          : { result: 'NoMatch', score: 0, listVersion: '2026-11-01' };
      });
    },
  };
}

/**
 * Escrow provider (PAY-007), section 12.1: open escrow, release stage, balance. The bank or PSP
 * is not named in either client source (KG-07), so the mock is the contract only: the money is
 * never real and a release is a recorded instruction.
 */
function escrowAdapter({ systemName, name, country, feature, decision }) {
  const balances = new Map();
  return {
    systemName,
    name,
    category: 'escrow',
    country,
    feature,
    decision,
    interfaceName: 'IEscrowAdapter (PAY section 12.1)',
    async openEscrowAsync({ orderReference, amount, currency }) {
      return guarded(systemName, 'OpenEscrow', { orderReference, amount }, async () => {
        const reference = ref('ESC-');
        balances.set(reference, Number(amount ?? 0));
        return { status: 'Held', providerReference: reference, balance: Number(amount ?? 0), currency };
      });
    },
    async releaseStageAsync({ providerReference, amount, reference }) {
      return guarded(systemName, 'ReleaseStage', { providerReference, amount }, async () => {
        const held = balances.get(providerReference);
        if (held !== undefined) balances.set(providerReference, Number((held - Number(amount ?? 0)).toFixed(2)));
        return {
          status: 'Released',
          providerReference: ref('REL-'),
          instructionReference: reference ?? null,
          balance: balances.get(providerReference) ?? null,
        };
      });
    },
    async balanceAsync({ providerReference }) {
      return guarded(systemName, 'Balance', { providerReference }, async () => ({
        providerReference, balance: balances.get(providerReference) ?? 0,
      }));
    },
  };
}

function fiscalAdapter({
  systemName, name, country, feature, decision,
}) {
  return {
    systemName,
    name,
    category: 'fiscal',
    country,
    feature,
    decision,
    interfaceName: 'IFiscalInvoiceAdapter (IC-PAY-11)',
    async submitInvoiceAsync(invoice) {
      return guarded(systemName, 'SubmitInvoice', invoice, async () => {
        const sample = payload(systemName === 'KRA-eTIMS' ? 'kra-etims' : 'mra-eis') ?? {};
        return {
          status: 'Accepted',
          fiscalNumber: ref(systemName === 'KRA-eTIMS' ? 'KRA-' : 'MRA-'),
          qr: `mock://fiscal-qr/${ref('')}`,
          raw: sample.response ?? null,
        };
      });
    },
  };
}

// ---------------------------------------------------------------- registry --
const adapters = [
  // Kenya payment rails (PAY-002, PAY-003, PAY-004, PAY-005, PAY-006, PAY-031)
  paymentAdapter({
    systemName: 'Payments.MPesa', name: 'M-Pesa (Safaricom Daraja)', kind: 'mobile-money', country: 'KE', feature: 'PRD-PAY-028', capture: 'push', payloadName: 'mpesa-stkpush', requiresPhone: true, supportsGroupPayment: true, supportsQr: true,
  }),
  paymentAdapter({
    systemName: 'Payments.KtdaBankGateway', name: 'KTDA bank card gateway (CBK-regulated bank, not named - KG-04)', kind: 'card', country: 'KE', feature: 'PRD-PAY-031', payloadName: 'card-gateway', supportsGroupPayment: true, hostedPage: true, threeDSecure: true, tokenisation: true,
  }),
  paymentAdapter({
    systemName: 'Payments.Card', name: 'Card payments', kind: 'card', country: 'KE', feature: 'PRD-PAY-002', payloadName: 'card-gateway', supportsGroupPayment: true, hostedPage: true, threeDSecure: true, tokenisation: true,
  }),
  paymentAdapter({
    systemName: 'Payments.MpcCardGateway', name: 'Malawi Post card gateway (gateway not named - MG-03)', kind: 'card', country: 'MW', feature: 'PRD-PAY-032', payloadName: 'card-gateway', supportsGroupPayment: true, hostedPage: true, threeDSecure: true, tokenisation: true,
  }),
  paymentAdapter({
    // a Redirection-type rail that can take one payment for a split checkout: BR-PAY-014 states
    // that such an adapter redirects for the checkout total from PostProcessPaymentAsync
    systemName: 'Payments.PayPalStandard', name: 'PayPal', kind: 'wallet', country: 'KE', feature: 'PRD-PAY-003', payloadName: 'paypal', supportsGroupPayment: true,
  }),
  paymentAdapter({
    systemName: 'Payments.BankTransfer', name: 'Bank transfer', kind: 'offline', country: 'KE/MW', feature: 'PRD-PAY-005', capture: 'manual', payloadName: 'bank-transfer', offlineAtCounter: false,
  }),
  paymentAdapter({
    systemName: 'Payments.LetterOfCredit', name: 'Letter of credit', kind: 'offline', country: 'KE', feature: 'PRD-PAY-006', capture: 'manual', payloadName: 'bank-transfer',
  }),
  // Malawi payment rails (PAY-029, PAY-030, PAY-008, PAY-032)
  paymentAdapter({
    systemName: 'Payments.Escrow', name: 'Escrow (staged release)', kind: 'offline', country: 'KE', feature: 'PRD-PAY-007', capture: 'manual', payloadName: 'bank-transfer',
  }),
  paymentAdapter({
    systemName: 'Payments.TnmMpamba', name: 'TNM Mpamba', kind: 'mobile-money', country: 'MW', feature: 'PRD-PAY-029', capture: 'push', payloadName: 'tnm-mpamba', requiresPhone: true, supportsGroupPayment: true, supportsQr: true,
  }),
  paymentAdapter({
    systemName: 'Payments.AirtelMoney', name: 'Airtel Money', kind: 'mobile-money', country: 'MW', feature: 'PRD-PAY-030', capture: 'push', payloadName: 'airtel-money', requiresPhone: true, supportsGroupPayment: true, supportsQr: true,
  }),
  paymentAdapter({
    systemName: 'Payments.Wallet', name: 'Wallet balance', kind: 'offline', country: 'KE/MW', feature: 'PRD-PAY-009', capture: 'manual', payloadName: 'bank-transfer',
  }),
  paymentAdapter({
    systemName: 'Payments.SellerDirect', name: "Pay the seller directly (seller's own account)", kind: 'mobile-money', country: 'KE/MW', feature: 'PRD-PAY-035', capture: 'push', payloadName: 'tnm-mpamba', requiresPhone: true,
  }),
  paymentAdapter({
    systemName: 'Payments.CashAtOutlet', name: 'Cash at a post office', kind: 'offline', country: 'MW', feature: 'PRD-PAY-008', capture: 'counter', payloadName: 'cash-at-outlet', offlineAtCounter: true,
  }),
  paymentAdapter({
    systemName: 'Payments.CashOnDelivery', name: 'Cash on delivery', kind: 'offline', country: 'MW', feature: 'PRD-PAY-008', capture: 'on-delivery', payloadName: 'cash-at-outlet', offlineAtCounter: true,
  }),
  paymentAdapter({
    systemName: 'Payments.OnAccount', name: 'On account (invoice)', kind: 'offline', country: 'KE/MW', feature: 'PRD-CHK-016', capture: 'invoice', payloadName: 'bank-transfer', offlineAtCounter: true,
  }),
  // Carriers (LOG-006, LOG-025 to LOG-031)
  carrierAdapter({
    systemName: 'DHL', name: 'DHL', country: 'KE', feature: 'PRD-LOG-006',
  }),
  carrierAdapter({
    systemName: 'FedEx', name: 'FedEx', country: 'KE', feature: 'PRD-LOG-025',
  }),
  carrierAdapter({
    systemName: 'G4S', name: 'G4S', country: 'KE', feature: 'PRD-LOG-026',
  }),
  carrierAdapter({
    systemName: 'Skynet', name: 'Skynet', country: 'KE', feature: 'PRD-LOG-027',
  }),
  carrierAdapter({
    systemName: 'WellsFargo', name: 'Wells Fargo (Kenya)', country: 'KE', feature: 'PRD-LOG-028',
  }),
  carrierAdapter({
    systemName: 'Aramex', name: 'Aramex', country: 'KE', feature: 'PRD-LOG-029',
  }),
  carrierAdapter({
    systemName: 'MalawiPostNetwork', name: 'Malawi Post network (outlets, hubs, last mile)', country: 'MW', feature: 'PRD-LOG-031',
  }),
  carrierAdapter({
    systemName: 'PostGlobal', name: 'PostGlobal', country: 'MW', feature: 'PRD-INT-007',
  }),
  // Escrow (PAY-007) - the provider is not named (KG-07); decision PAY-DIRECT / LIC-01
  escrowAdapter({
    systemName: 'Escrow.Provider', name: 'Escrow account (bank or PSP, not named - KG-07)', country: 'KE/MW', feature: 'PRD-PAY-007', decision: 'PAY-DIRECT / LIC-01',
  }),
  // Fiscal e-invoicing (PAY-026, PAY-027) - decision E-INV
  fiscalAdapter({
    systemName: 'KRA-eTIMS', name: 'Kenya Revenue Authority eTIMS', country: 'KE', feature: 'PRD-PAY-026', decision: 'E-INV',
  }),
  fiscalAdapter({
    systemName: 'MRA-EIS', name: 'Malawi Revenue Authority EIS', country: 'MW', feature: 'PRD-PAY-027', decision: 'E-INV',
  }),
  // Messaging (CHN-005, CHN-006, CHN-013, TRK-005)
  smsAdapter({
    systemName: 'Sms.Gateway', name: 'SMS gateway', country: 'KE/MW', feature: 'PRD-CHN-005',
  }),
  channelAdapter({
    systemName: 'WhatsApp.Business', name: 'WhatsApp Business', category: 'messaging', feature: 'PRD-CHN-006', interfaceName: 'IChannelAdapter (IC-CHN-02)',
  }),
  channelAdapter({
    systemName: 'Email.Smtp', name: 'E-mail (SMTP)', category: 'messaging', feature: 'PRD-TRK-004', interfaceName: 'IEmailSender',
  }),
  channelAdapter({
    systemName: 'Push.Provider', name: 'Push notifications', category: 'messaging', feature: 'PRD-CHN-013', interfaceName: 'IPushProvider',
  }),
  channelAdapter({
    systemName: 'Ussd.Gateway', name: 'USSD gateway', category: 'channel', feature: 'PRD-CHN-003', interfaceName: 'IUssdGateway',
  }),
  // the channels PRD-CHN names and the source does not: a WeChat official account (KG-24), the
  // Telegram Bot API and an IVR or voice platform
  channelAdapter({
    systemName: 'WeChat.OfficialAccount', name: 'WeChat official account (account type not stated, KG-24)', category: 'messaging', feature: 'PRD-CHN-007', interfaceName: 'IChannelAdapter (IC-CHN-04)',
  }),
  channelAdapter({
    systemName: 'Telegram.Bot', name: 'Telegram Bot API', category: 'messaging', feature: 'PRD-CHN-008', interfaceName: 'IChannelAdapter (IC-CHN-04)',
  }),
  channelAdapter({
    systemName: 'Ivr.Platform', name: 'IVR and voice platform (not named)', category: 'channel', feature: 'PRD-CHN-004', interfaceName: 'IVoiceAdapter (IC-CHN-03)',
  }),
  // Back-office systems (INT-005 to INT-013)
  erpAdapter({
    systemName: 'SAGE200', name: 'SAGE 200', feature: 'PRD-INT-006', interfaceName: 'IErpAdapter (IC-INT-03)', specificationReceived: false,
  }),
  erpAdapter({
    systemName: 'Erp.Generic', name: 'ERP (client ERP, not named - KG-03)', feature: 'PRD-INT-005', interfaceName: 'IErpAdapter (IC-INT-03)',
  }),
  governmentAdapter({
    systemName: 'MANEPS',
    name: 'MANEPS (Malawi government e-procurement and national payment switch)',
    feature: 'PRD-INT-013',
    purposeStated: false,
    category: 'payments-switch',
    interfaceName: 'IPaymentSwitchAdapter / IGovernmentAdapter (IC-INT-05)',
    paymentSwitch: true,
  }),
  governmentAdapter({
    systemName: 'Regulator.Generic', name: 'Regulator or oversight body (not named - FR-343)', feature: 'PRD-INT-009',
  }),
  bankAdapter({
    systemName: 'Bank.Statements', name: 'Bank statement feed', feature: 'PRD-INT-008',
  }),
  bankAdapter({
    systemName: 'Bank.NoVerification', name: 'Bank without account verification', feature: 'PRD-INT-008', verificationOffered: false,
  }),
  postalOperationsAdapter({
    systemName: 'PostGlobal.System', name: 'PostGlobal (orders, shipments, tracking)', feature: 'PRD-INT-007',
  }),
  masterDataAdapter({
    systemName: 'MasterData.Mpc', name: 'Malawi Post master-data source (systems not named - FR-349)', feature: 'PRD-INT-010',
  }),
  gatewayAdapter({
    systemName: 'Api.Gateway', name: 'API gateway (product not named - API-GW)', feature: 'PRD-INT-002',
  }),
  channelAdapter({
    systemName: 'Identity.Registry', name: 'National ID / tax registry / MNO KYC', category: 'identity', feature: 'PRD-IAM-020', interfaceName: 'IIdentityVerificationAdapter', operations: ['Verify'],
  }),
  channelAdapter({
    systemName: 'Google.Services', name: 'Google services (maps, analytics, translate)', category: 'google', feature: 'PRD-LOG-015', interfaceName: 'IGeocodingAdapter', operations: ['Geocode'],
  }),
  // Search (SRC-001: the bundled Google AI Commerce Search plugin sends the shopper's own words
  // to Google Cloud Retail Search; the quality of the answer is Google-side behaviour that cannot
  // be verified from source, so the mock below applies a documented, simple understanding of the
  // words and returns a response shaped like the real SearchResponse)
  googleAiSearchAdapter({
    systemName: 'Google.AiCommerceSearch',
    name: 'Google AI Commerce Search (Google Cloud Retail Search)',
    feature: 'PRD-SRC-001',
  }),
  // Web analytics (SRC-021: the two bundled widgets send to an external analytics property)
  analyticsAdapter({
    systemName: 'Widgets.GoogleAnalytics',
    name: 'Google Analytics 4 (bundled widget)',
    feature: 'PRD-SRC-021',
    payloadName: 'google-analytics',
    idField: 'measurementId',
    events: ['view_item', 'add_to_cart', 'purchase', 'page_view', 'search', 'begin_checkout', 'add_to_wishlist'],
  }),
  analyticsAdapter({
    systemName: 'Widgets.FacebookPixel',
    name: 'Facebook Pixel (bundled widget)',
    feature: 'PRD-SRC-021',
    payloadName: 'facebook-pixel',
    idField: 'pixelId',
    events: ['PageView', 'ViewContent', 'AddToCart', 'AddToWishlist', 'InitiateCheckout', 'Search', 'Purchase'],
  }),
  // Cross-border postal systems (LOG-016: customs, the monitoring exchange and duties)
  postalSystemAdapter({
    systemName: 'Customs.CDS',
    name: 'Customs declaration system',
    feature: 'PRD-LOG-016',
    operations: ['SubmitDeclaration'],
  }),
  postalSystemAdapter({
    systemName: 'Post.GMS',
    name: 'Global monitoring exchange',
    feature: 'PRD-LOG-016',
    operations: ['Exchange'],
  }),
  postalSystemAdapter({
    systemName: 'Customs.Duty',
    name: 'Duty lookup',
    feature: 'PRD-LOG-016',
    operations: ['GetDuty'],
  }),
  // Administration (ADM-008 upload scanning, ADM-005 sanctions screening)
  antivirusAdapter({ systemName: 'Antivirus.Engine', name: 'Antivirus engine', feature: 'PRD-ADM-008' }),
  sanctionsAdapter({ systemName: 'Sanctions.Provider', name: 'Sanctions-list provider', feature: 'PRD-ADM-005' }),
  // The e-signature service of PRD-ORD-017 (IC-ORD-06). The PRD does not name a provider, so the
  // mock is the shape of the contract only: an envelope per signer, and a callback carrying the
  // signer evidence the provider returns.
  // The document signing service of PRD-DOC-003 (IC-DOC-04) and the reading service of
  // PRD-DOC-005 / PRD-AI-005 (IC-DOC-06). Neither is named in the source.
  channelAdapter({
    systemName: 'Document.SigningService',
    name: 'Document signing service (not named)',
    category: 'signing',
    feature: 'PRD-DOC-003',
    interfaceName: 'ISigningServiceAdapter (IC-DOC-04)',
    operations: ['Sign', 'VerifySignature'],
  }),
  channelAdapter({
    systemName: 'Document.OcrService',
    name: 'Document reading service (OCR, not named)',
    category: 'ocr',
    feature: 'PRD-DOC-005',
    interfaceName: 'IDocumentOcrAdapter (IC-DOC-06)',
    operations: ['Extract'],
  }),
  channelAdapter({
    systemName: 'Esignature.Provider',
    name: 'E-signature service (provider not named)',
    category: 'esignature',
    feature: 'PRD-ORD-017',
    interfaceName: 'IESignatureAdapter (IC-ORD-06)',
    operations: ['SendForSigning', 'VerifyCallback'],
  }),
  // The platform's own external systems (PRD-PLT section 12.1); none is named in the source.
  provisioningPipelineAdapter({
    systemName: 'Platform.ProvisioningPipeline',
    name: 'Provisioning pipeline (CI/CD and infrastructure tooling, not named)',
    feature: 'PRD-PLT-001',
  }),
  // The analytics external systems (PRD-RPT section 12.1); the source names neither product.
  dataWarehouseAdapter({
    systemName: 'Analytics.DataWarehouse',
    name: 'Data warehouse and ETL pipeline (not named, MG-12)',
    feature: 'PRD-RPT-003',
  }),
  biPlatformAdapter({
    systemName: 'Analytics.BiPlatform',
    name: 'BI platform (licensed, not named, KG-17)',
    feature: 'PRD-RPT-002',
  }),
  monitoringPlatformAdapter({
    systemName: 'Platform.MonitoringPlatform',
    name: 'Monitoring platform (not named)',
    feature: 'PRD-PLT-014',
  }),
  backupServiceAdapter({
    systemName: 'Platform.BackupService',
    name: 'Backup and disaster-recovery service (database or hosting platform, not named)',
    feature: 'PRD-PLT-016',
  }),
  exchangeRateAdapter({
    systemName: 'Platform.ExchangeRateSource',
    name: 'Exchange-rate source (not named, KG-15)',
    feature: 'PRD-PLT-024',
    rates: {
      USD: {
        KES: 129.5, MWK: 1735.0, EUR: 0.92, GBP: 0.79, ZAR: 18.4,
      },
      MWK: { USD: 0.000576, KES: 0.0746 },
    },
  }),
  translationServiceAdapter({
    systemName: 'Google.Translate',
    name: 'Google Translate (native TranslationServiceId option)',
    feature: 'PRD-PLT-025',
  }),
  translationServiceAdapter({
    systemName: 'DeepL',
    name: 'DeepL (native TranslationServiceId option)',
    feature: 'PRD-PLT-025',
  }),
  // The AI external systems (PRD-AI section 12.1); the source names none of them.
  languageModelAdapter({
    systemName: 'Ai.LanguageModel',
    name: 'Language-model provider (Gemini, ChatGPT or DeepSeek per ArtificialIntelligenceSettings)',
    feature: 'PRD-AI-003',
  }),
  languageModelAdapter({
    systemName: 'Ai.ImageGeneration',
    name: 'Image-generation provider (not named)',
    feature: 'PRD-AI-002',
  }),
  mlServiceAdapter({
    systemName: 'Ai.MlService',
    name: 'Machine-learning service: fraud scoring, recommendations, forecasting, inspection (not named)',
    feature: 'PRD-AI-006',
  }),
  identityDocumentAdapter({
    systemName: 'Ai.DocumentService',
    name: 'Document reading and identity-check service (not named)',
    feature: 'PRD-AI-005',
  }),
  // The e-Government external systems (PRD-EGV section 12.1); neither is named in the source.
  agencySystemAdapter({
    systemName: 'Agency.RegistrarGeneral',
    name: 'Registrar General agency system (not named)',
  }),
  agencySystemAdapter({
    systemName: 'Agency.RoadTraffic',
    name: 'Road Traffic Directorate agency system (not named)',
  }),
  identityServiceAdapter({
    systemName: 'Identity.NationalRegister',
    name: 'National identity register (not named, conditional on Table 13)',
  }),
  // The financial-services partners (PRD-FIN section 12.1); none is named in the source.
  lenderAdapter({ systemName: 'Finance.PartnerLender', name: 'Partner lender (not named)' }),
  lenderAdapter({ systemName: 'Finance.InvoiceDiscounter', name: 'Invoice discounting partner (not named)', feature: 'PRD-FIN-002' }),
  insurerAdapter({ systemName: 'Finance.PartnerInsurer', name: 'Partner insurer (not named)' }),
  partnerServiceAdapter({ systemName: 'Finance.PartnerServiceProvider', name: 'Partner service provider (not named)' }),
  programmeRegistryAdapter({ systemName: 'Finance.ProgrammeRegistry', name: 'Programme registry (not named)' }),
];

export const mockRegistry = Object.fromEntries(adapters.map((a) => [a.systemName, a]));

/** The payment methods active for a client, in the order the pack lists them. */
export function paymentMethodsFor(activeSystemNames) {
  return (activeSystemNames ?? [])
    .map((n) => mockRegistry[n])
    .filter(Boolean);
}

/** Channel gateways in the shape core/messages.js expects. */
export const messageGateways = {
  email: mockRegistry['Email.Smtp'],
  sms: mockRegistry['Sms.Gateway'],
  whatsapp: mockRegistry['WhatsApp.Business'],
  wechat: mockRegistry['WeChat.OfficialAccount'],
  telegram: mockRegistry['Telegram.Bot'],
  voice: mockRegistry['Ivr.Platform'],
  push: mockRegistry['Push.Provider'],
  inapp: {
    async sendAsync() { return { status: 'sent', providerRef: 'inapp' }; },
  },
};

export function mockStatus() {
  return adapters.map((a) => {
    const s = ensure(a.systemName);
    return {
      systemName: a.systemName,
      name: a.name,
      category: a.category,
      country: a.country ?? null,
      feature: a.feature,
      interfaceName: a.interfaceName,
      supportsGroupPayment: a.supportsGroupPayment ?? null,
      health: s.health,
      latencyMs: s.latencyMs,
      calls: s.calls.length,
      lastCall: s.calls[0] ?? null,
      payloads: existsSync(PAYLOADS) ? readdirSync(PAYLOADS).filter((f) => f.endsWith('.json')).length : 0,
    };
  });
}

export function setMockHealth(systemName, health, latencyMs = 1500) {
  if (!mockRegistry[systemName]) throw new Error(`unknown mock ${systemName}`);
  if (!['healthy', 'slow', 'failing', 'refusing'].includes(health)) throw new Error('health must be healthy | slow | failing | refusing');
  const s = ensure(systemName);
  s.health = health;
  s.latencyMs = latencyMs;
  return { systemName, health, latencyMs };
}

export function mockCalls(systemName) {
  return systemName ? ensure(systemName).calls : adapters.flatMap((a) => ensure(a.systemName).calls)
    .sort((x, y) => y.at.localeCompare(x.at)).slice(0, 100);
}

export function resetMocks() {
  state.clear();
}
