// PRD-CHN-009 Agent and correspondent networks, and PRD-CHN-010 the field agent app.
//
// BR-CHN-030: a commission accrues on payment of an order attributed to an ACTIVE network member
// through the CHK-013 AssistedOrder record (read through IC-CHK-10), and is reversed in proportion
// to a refund, using the rule version in force when the order was paid.
// BR-CHN-031: a field record is applied once per client-generated id, and a server-side change
// after the agent downloaded it makes the sync a conflict, never a silent overwrite. The field app
// is one app (decision FIELD-APP): CHN-010 owns its agent functions and TRK-003 its scanning.
// The agent's own login, outlets and assisted access belong to IAM-026, not to CHN.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { withLockAsync } from '../../../core/locker.js';
import { checkUploadAsync } from '../../product-adm/services/uploads.js';
import { denied } from './sms.js';
import { FIELD_PHOTO_CONTEXT } from './messaging.js';

const now = () => new Date().toISOString();
const networkRepo = () => repository('AgentNetwork');
const memberRepo = () => repository('AgentNetworkMember');
const ruleRepo = () => repository('CommissionRule');
const commissionRepo = () => repository('AgentCommission');
const jobRepo = () => repository('ChnJob');
const recordRepo = () => repository('FieldRecord');
const exceptionRepo = () => repository('AgentTransactionException');
const customerRepo = () => repository('Customer');
const orderRepo = () => repository('Order');

export const AGENTS_VIEW = 'Channels.Core.Agents.View';
export const AGENTS_MANAGE = 'Channels.Core.Agents.CreateEditDelete';

/** SM-CHN-03. */
export const MEMBER_STATE = {
  Active: 'Active', Suspended: 'Suspended', Deactivated: 'Deactivated',
};
/** SM-CHN-04. */
export const COMMISSION_STATE = {
  Accrued: 'Accrued', Reversed: 'Reversed', Paid: 'Paid',
};

/* ======================================================= the networks ================= */

export const networksAsync = () => networkRepo().getAllAsync(() => true);
export const membersAsync = ({ networkId = null, status = null } = {}) => memberRepo()
  .getAllAsync((m) => (networkId === null || Number(m.networkId) === Number(networkId))
    && (status === null || m.status === status));

export async function saveNetworkAsync({
  networkId = null, name, externalCodeField = 'externalCode', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(AGENTS_MANAGE, customer)) return denied(AGENTS_MANAGE);
  const existing = networkId === null ? null : await networkRepo().getByIdAsync(Number(networkId));
  const row = { name, externalCodeField, storeId: Number(storeId) };
  const saved = existing
    ? await networkRepo().updateAsync({ ...existing, ...row })
    : await networkRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, network: saved };
}

/**
 * AC-CHN-009-02-01 (SM-CHN-03): an account that holds the Agent role and has outlets assigned in
 * IAM-026 can be added to a network; the membership is Active, and the outlet assignment and the
 * customers the agent may serve stay with IAM-026.
 */
export async function addMemberAsync({
  networkId, customerId, externalCode = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(AGENTS_MANAGE, customer)) return denied(AGENTS_MANAGE);
  const network = await networkRepo().getByIdAsync(Number(networkId));
  if (!network) return { ok: false, message: 'no such network' };
  const agent = await customerRepo().getByIdAsync(Number(customerId));
  if (!agent) return { ok: false, message: 'no such customer' };
  if (!(agent.roles ?? []).includes('Agent')) {
    return {
      ok: false,
      refused: true,
      message: 'only an account that holds the Agent role can be a network member',
      roleOwner: 'PRD-IAM-026 (BR-IAM-050)',
      nothingSaved: true,
    };
  }
  // The outlet assignment is PRD-IAM-026's and the PRD names no contract id for reading it, so
  // CHN asks that service rather than inventing one, and keeps no outlet list of its own.
  const { agentProfileAsync } = await import('../../product-iam/services/agents.js');
  const profile = await agentProfileAsync({ customer: agent, storeId }).catch(() => null);
  const assigned = [profile?.outlet, ...(agent.outletIds ?? [])].filter(Boolean);
  if ((assigned ?? []).length === 0) {
    return {
      ok: false,
      refused: true,
      message: 'that agent has no outlet assigned in PRD-IAM-026',
      outletOwner: 'PRD-IAM-026',
      nothingSaved: true,
    };
  }
  const existing = await memberRepo().getOneAsync((m) => Number(m.networkId) === Number(networkId)
    && Number(m.customerId) === Number(customerId));
  const row = {
    networkId: Number(networkId),
    customerId: Number(customerId),
    externalCode,
    status: MEMBER_STATE.Active,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await memberRepo().updateAsync({ ...existing, ...row })
    : await memberRepo().insertAsync({ ...row, joinedOnUtc: now() });
  await auditAsync({
    event: 'AUD-CHN-003',
    area: 'CHN',
    feature: 'PRD-CHN-009',
    entity: 'AgentNetworkMember',
    entityId: saved.id,
    storeId,
    after: { networkId, customerId, status: MEMBER_STATE.Active, externalCode },
  });
  return {
    ok: true,
    member: saved,
    status: MEMBER_STATE.Active,
    outletsFrom: 'PRD-IAM-026',
    outlets: assigned,
    whoTheAgentMayServeStaysWith: 'PRD-IAM-026',
    stateModel: 'SM-CHN-03',
  };
}

/** SM-CHN-03: suspended, reinstated or deactivated; no commission accrues except while Active. */
export async function setMemberStateAsync({
  memberId, status, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(AGENTS_MANAGE, customer)) return denied(AGENTS_MANAGE);
  const member = await memberRepo().getByIdAsync(Number(memberId));
  if (!member) return { ok: false, message: 'no such member' };
  const allowed = {
    [MEMBER_STATE.Active]: [MEMBER_STATE.Suspended, MEMBER_STATE.Deactivated],
    [MEMBER_STATE.Suspended]: [MEMBER_STATE.Active, MEMBER_STATE.Deactivated],
    [MEMBER_STATE.Deactivated]: [],
  };
  if (!(allowed[member.status] ?? []).includes(status)) {
    return {
      ok: false,
      refused: true,
      from: member.status,
      to: status,
      stateModel: 'SM-CHN-03',
      nothingChanged: true,
    };
  }
  const saved = await memberRepo().updateAsync({ ...member, status, changedOnUtc: now() });
  await auditAsync({
    event: 'AUD-CHN-003',
    area: 'CHN',
    feature: 'PRD-CHN-009',
    entity: 'AgentNetworkMember',
    entityId: saved.id,
    storeId,
    before: { status: member.status },
    after: { status },
  });
  return {
    ok: true,
    member: saved,
    status,
    commissionAccrues: status === MEMBER_STATE.Active,
    pastCommissionsKept: true,
    pastAttributionsKept: true,
    loginAndAssistedAccessControlledBy: 'PRD-IAM-026',
    stateModel: 'SM-CHN-03',
  };
}

/* ======================================================= the attribution ============== */

/**
 * AC-CHN-009-01-01: the order, the agent and the outlet are recorded once by CHK-013 in its
 * AssistedOrder record; CHN-009 reads it through IC-CHK-10 and keeps no second copy.
 */
export async function attributionAsync({ orderId, storeId = 1 }) {
  const [chk] = providers('IC-CHK-10');
  if (!chk?.fn) {
    return {
      ok: false,
      message: 'PRD-CHK-013 is not installed, so there is no assisted-order record to read',
      recordOwner: 'PRD-CHK-013',
    };
  }
  const answer = await chk.fn({ operation: 'GetAssistedOrder', orderId: Number(orderId), storeId })
    .catch((err) => ({ ok: false, message: err.message }));
  if (answer?.ok !== true || !answer.assistedOrder) {
    return {
      ok: true,
      attributed: false,
      why: 'that order was not placed in an assisted session',
      recordOwner: 'PRD-CHK-013',
      contract: 'IC-CHK-10',
    };
  }
  const record = answer.assistedOrder;
  const member = await memberRepo().getOneAsync((m) => Number(m.customerId) === Number(record.agentCustomerId));
  return {
    ok: true,
    attributed: true,
    agentCustomerId: record.agentCustomerId,
    outletId: record.outletId,
    member: member ?? null,
    memberStatus: member?.status ?? null,
    readThrough: 'IC-CHK-10',
    recordedOnceBy: 'PRD-CHK-013',
    chnKeepsNoSecondCopy: true,
    rule: 'BR-IAM-130',
  };
}

/* ======================================================= the commission =============== */

export const commissionRulesAsync = ({ networkId = null } = {}) => ruleRepo()
  .getAllAsync((r) => (networkId === null || Number(r.networkId) === Number(networkId)));
export const commissionsAsync = ({ memberId = null, status = null } = {}) => commissionRepo()
  .getAllAsync((c) => (memberId === null || Number(c.memberId) === Number(memberId))
    && (status === null || c.status === status));

/** A commission rule, versioned, because BR-CHN-030 records the version used. */
export async function saveCommissionRuleAsync({
  networkId, basis = 'orderTotal', value, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(AGENTS_MANAGE, customer)) return denied(AGENTS_MANAGE);
  if (!['orderTotal', 'fixed'].includes(basis)) {
    return { ok: false, message: 'a commission basis is the order total or a fixed amount (the source states neither a basis nor a value)' };
  }
  const siblings = await ruleRepo().getAllAsync((r) => Number(r.networkId) === Number(networkId));
  const saved = await ruleRepo().insertAsync({
    networkId: Number(networkId),
    basis,
    value: Number(value),
    version: siblings.length + 1,
    effectiveFromUtc: now(),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, rule: saved, version: saved.version, basisAndValueNotStatedInSource: true,
  };
}

async function ruleInForceAsync({ networkId, at }) {
  const when = at ? new Date(at) : new Date();
  const rows = await ruleRepo().getAllAsync((r) => Number(r.networkId) === Number(networkId)
    && new Date(r.effectiveFromUtc) <= when);
  return rows.sort((a, b) => new Date(b.effectiveFromUtc) - new Date(a.effectiveFromUtc))[0] ?? null;
}

/**
 * AC-CHN-009-03-01: the OrderPaidEvent consumer only ENQUEUES the accrual; the commission task
 * records an Accrued commission with the rule version used (L1 section 6.2 principle 8).
 */
export async function enqueueAccrualAsync({ orderId, storeId = 1 }) {
  const existing = await jobRepo().getOneAsync((j) => j.kind === 'commission-accrual'
    && Number(j.orderId) === Number(orderId) && j.status === 'queued');
  if (existing) return { ok: true, job: existing, alreadyQueued: true };
  const job = await jobRepo().insertAsync({
    kind: 'commission-accrual',
    orderId: Number(orderId),
    status: 'queued',
    queuedOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, job, enqueuedOnly: true, principle: 'L1 section 6.2 principle 8',
  };
}

export async function runCommissionTaskAsync({ storeId = 1 } = {}) {
  const queued = await jobRepo().getAllAsync((j) => j.kind === 'commission-accrual' && j.status === 'queued');
  const accrued = [];
  const skipped = [];
  for (const job of queued) {
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(job.orderId));
    // eslint-disable-next-line no-await-in-loop
    const attribution = await attributionAsync({ orderId: job.orderId, storeId });
    if (attribution.attributed !== true) {
      skipped.push({ orderId: job.orderId, why: 'the order is not attributed to an agent' });
      // eslint-disable-next-line no-await-in-loop
      await jobRepo().updateAsync({ ...job, status: 'skipped', ranOnUtc: now() });
      continue;
    }
    // AC-CHN-009-02-02: no commission accrues for a member who is not Active
    if (attribution.memberStatus !== MEMBER_STATE.Active) {
      skipped.push({
        orderId: job.orderId,
        why: `the member is ${attribution.memberStatus ?? 'not in a network'}, so no commission accrues`,
        memberStatus: attribution.memberStatus ?? null,
      });
      // eslint-disable-next-line no-await-in-loop
      await jobRepo().updateAsync({ ...job, status: 'skipped', ranOnUtc: now() });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const rule = await ruleInForceAsync({
      networkId: attribution.member.networkId, at: order?.paidDateUtc ?? order?.createdOnUtc,
    });
    if (!rule) {
      skipped.push({ orderId: job.orderId, why: 'no commission rule is set for that network' });
      // eslint-disable-next-line no-await-in-loop
      await jobRepo().updateAsync({ ...job, status: 'skipped', ranOnUtc: now() });
      continue;
    }
    const base = Number(order?.total ?? order?.orderTotal ?? 0);
    const amount = rule.basis === 'fixed'
      ? Number(rule.value)
      : Number((base * (Number(rule.value) / 100)).toFixed(2));
    // eslint-disable-next-line no-await-in-loop
    const row = await commissionRepo().insertAsync({
      memberId: attribution.member.id,
      networkId: attribution.member.networkId,
      orderId: Number(job.orderId),
      outletId: attribution.outletId,
      base,
      amount,
      ruleId: rule.id,
      ruleVersion: rule.version,
      status: COMMISSION_STATE.Accrued,
      accruedOnUtc: now(),
      storeId: Number(storeId),
    });
    accrued.push(row);
    // eslint-disable-next-line no-await-in-loop
    await jobRepo().updateAsync({ ...job, status: 'done', ranOnUtc: now() });
  }
  return {
    ok: true,
    ran: true,
    accrued,
    skipped,
    ruleVersionRecorded: true,
    rule: 'BR-CHN-030',
  };
}

/**
 * AC-CHN-009-03-02: a refund reverses the commission in proportion to the refunded amount. The
 * refund itself is RET-005's and PAY-016's; CHN acts after it completes.
 */
export async function reverseCommissionAsync({
  orderId, refundedAmount, storeId = 1,
}) {
  const rows = await commissionRepo().getAllAsync((c) => Number(c.orderId) === Number(orderId)
    && c.status === COMMISSION_STATE.Accrued);
  if (rows.length === 0) {
    return { ok: true, reversed: [], why: 'no accrued commission for that order' };
  }
  const reversed = [];
  for (const row of rows) {
    const share = Number(row.base) === 0 ? 1 : Math.min(1, Number(refundedAmount) / Number(row.base));
    const reduction = Number((Number(row.amount) * share).toFixed(2));
    const remaining = Number((Number(row.amount) - reduction).toFixed(2));
    // eslint-disable-next-line no-await-in-loop
    reversed.push(await commissionRepo().updateAsync({
      ...row,
      amount: remaining,
      reversedAmount: Number((Number(row.reversedAmount ?? 0) + reduction).toFixed(2)),
      status: remaining <= 0 ? COMMISSION_STATE.Reversed : COMMISSION_STATE.Accrued,
      reversedOnUtc: now(),
    }));
  }
  return {
    ok: true,
    reversed,
    proportional: true,
    refundedAmount: Number(refundedAmount),
    refundOwner: 'PRD-RET-005 and PRD-PAY-016',
    rule: 'BR-CHN-030',
    stateModel: 'SM-CHN-04',
  };
}

/** SM-CHN-04: a commission is paid out; the process itself is not stated in the source. */
export async function payCommissionAsync({ commissionId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(AGENTS_MANAGE, customer)) return denied(AGENTS_MANAGE);
  const row = await commissionRepo().getByIdAsync(Number(commissionId));
  if (!row) return { ok: false, message: 'no such commission' };
  if (row.status !== COMMISSION_STATE.Accrued) {
    return {
      ok: false, refused: true, from: row.status, stateModel: 'SM-CHN-04', nothingChanged: true,
    };
  }
  const saved = await commissionRepo().updateAsync({
    ...row, status: COMMISSION_STATE.Paid, paidOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CHN-003',
    area: 'CHN',
    feature: 'PRD-CHN-009',
    entity: 'AgentCommission',
    entityId: saved.id,
    storeId,
    before: { status: COMMISSION_STATE.Accrued },
    after: { status: COMMISSION_STATE.Paid, amount: saved.amount },
  });
  return {
    ok: true, commission: saved, status: COMMISSION_STATE.Paid, processNotStatedInSource: true,
  };
}

/**
 * AC-CHN-009-02-03: an external network sends agent transactions through INT-001; each is matched
 * to a network member by external code, and an unmatched record is listed as an exception.
 */
export async function receiveAgentTransactionsAsync({
  networkId, transactions = [], storeId = 1,
}) {
  const matched = [];
  const exceptions = [];
  for (const transaction of transactions) {
    // eslint-disable-next-line no-await-in-loop
    const member = await memberRepo().getOneAsync((m) => Number(m.networkId) === Number(networkId)
      && String(m.externalCode ?? '') === String(transaction.externalCode ?? ''));
    if (!member) {
      // eslint-disable-next-line no-await-in-loop
      const row = await exceptionRepo().insertAsync({
        networkId: Number(networkId),
        externalCode: transaction.externalCode ?? null,
        payload: transaction,
        reason: 'no network member has that external code',
        receivedOnUtc: now(),
        storeId: Number(storeId),
      });
      exceptions.push(row);
      continue;
    }
    matched.push({
      externalCode: transaction.externalCode, memberId: member.id, customerId: member.customerId,
    });
  }
  return {
    ok: true,
    matched,
    exceptions,
    matchedBy: 'the external code',
    arrivedThrough: 'PRD-INT-001',
  };
}

export const transactionExceptionsAsync = () => exceptionRepo().getAllAsync(() => true);

/* ======================================================= CHN-010 the field app ======== */

export const fieldRecordsAsync = ({ agentCustomerId = null } = {}) => recordRepo()
  .getAllAsync((r) => (agentCustomerId === null
    || Number(r.agentCustomerId) === Number(agentCustomerId)));

/**
 * IC-CHN-06 (AC-CHN-010-01-01, BR-CHN-031): the field app syncs records captured offline. Each is
 * applied once per client-generated id (the PLT-027 idempotency key); a record the server changed
 * after the agent downloaded it is refused with 409 and shown to the agent, never overwritten.
 * AC-CHN-010-02-01 and 02-02: a record carries coordinates and the capture time where the agent
 * allowed location, and is marked "no location" where they refused.
 * AC-CHN-010-03-01 and 03-02: a photo is checked through IC-ADM-08 CheckUpload for the CHN field
 * photo context before it is stored, and a refused photo is not stored.
 */
export async function syncFieldRecordsAsync({
  agentCustomerId, records = [], storeId = 1,
}) {
  const applied = [];
  const conflicts = [];
  const refusedPhotos = [];
  for (const record of records) {
    if (!record.clientId) {
      conflicts.push({ clientId: null, status: 400, reason: 'a field record carries a client-generated id' });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const existing = await recordRepo().getOneAsync((r) => r.clientId === record.clientId);
    if (existing) {
      // applied once per client id: a repeat is the same record, not a second one
      if (record.rowVersion !== undefined && record.rowVersion !== null
        && Number(record.rowVersion) !== Number(existing.rowVersion ?? 0)) {
        conflicts.push({
          clientId: record.clientId,
          status: 409,
          reason: 'the record changed on the server after it was downloaded',
          serverRowVersion: existing.rowVersion ?? 0,
          shownToTheAgent: true,
          neverOverwritten: true,
        });
        continue;
      }
      applied.push({ clientId: record.clientId, appliedOnce: true, alreadyApplied: true, recordId: existing.id });
      continue;
    }
    const photos = [];
    for (const photo of record.photos ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const check = await checkUploadAsync({
        contextCode: FIELD_PHOTO_CONTEXT,
        fileName: photo.fileName,
        contentType: photo.contentType ?? null,
        // the app uploads the bytes it captured; ADM-008 checks type, size, signature and scan
        bytes: Buffer.isBuffer(photo.bytes)
          ? photo.bytes
          : (typeof photo.bytes === 'string'
            ? Buffer.from(photo.bytes, 'base64')
            : Buffer.from(String(photo.content ?? ' '), 'utf8')),
        actor: `field-agent:${agentCustomerId}`,
      });
      if (check.ok === true) photos.push(photo.fileName);
      else {
        refusedPhotos.push({
          clientId: record.clientId, fileName: photo.fileName, messageKey: check.messageKey ?? null, message: check.message ?? null,
        });
      }
    }
    const hasLocation = record.latitude !== undefined && record.latitude !== null;
    // eslint-disable-next-line no-await-in-loop
    const saved = await recordRepo().insertAsync({
      clientId: record.clientId,
      agentCustomerId: Number(agentCustomerId),
      kind: record.kind ?? null,
      payload: record.payload ?? {},
      latitude: hasLocation ? Number(record.latitude) : null,
      longitude: hasLocation ? Number(record.longitude) : null,
      capturedOnUtc: record.capturedOnUtc ?? now(),
      noLocation: !hasLocation,
      photos,
      verificationSteps: record.verificationSteps ?? {},
      rowVersion: 0,
      syncedOnUtc: now(),
      storeId: Number(storeId),
    });
    applied.push({
      clientId: saved.clientId,
      recordId: saved.id,
      appliedOnce: true,
      coordinates: hasLocation ? { latitude: saved.latitude, longitude: saved.longitude } : null,
      capturedOnUtc: saved.capturedOnUtc,
      noLocation: saved.noLocation,
      photos: saved.photos,
      verificationStepsComplete: Object.entries(saved.verificationSteps ?? {})
        .filter(([, done]) => done === true).map(([step]) => step),
    });
  }
  return {
    ok: true,
    applied,
    conflicts,
    refusedPhotos,
    idempotencyKey: 'the client-generated id (PRD-PLT-027)',
    uploadCheckedBy: 'PRD-ADM-008',
    uploadContext: FIELD_PHOTO_CONTEXT,
    oneApp: 'decision FIELD-APP: PRD-CHN-010 owns the agent functions and PRD-TRK-003 the scanning',
    rule: 'BR-CHN-031',
    contract: 'IC-CHN-06',
    throughApi: 'PRD-INT-001',
  };
}

/** IC-CHN-06: the sync endpoint and the reference data the app asks for. */
export function registerFieldSync() {
  return registerProvider('IC-CHN-06', {
    area: 'CHN',
    feature: 'PRD-CHN-010',
    name: 'the field app sync and its reference data',
    operations: ['Sync', 'GetReferenceData'],
    fn: async ({ operation = 'Sync', ...args }) => {
      if (operation === 'GetReferenceData') {
        const networks = await networksAsync();
        return {
          ok: true,
          networks: networks.map((n) => ({ id: n.id, name: n.name })),
          scanningOwner: 'PRD-TRK-003',
        };
      }
      return syncFieldRecordsAsync(args);
    },
  });
}
