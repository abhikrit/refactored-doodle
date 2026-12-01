// PRD-INT-009 the government system connector framework and PRD-INT-013 the MANEPS adapter.
// SM-INT-04, BR-INT-040, IC-INT-05.
//
// BR-INT-040: a submission to a government system is sent only after approval by a second person
// holding Integrations.Core.GovSubmissions.Approve. Nothing is sent while it waits.
// INT-013 is held by MG-09: Malawi Post has not stated the purpose, the data or the interface, so
// the adapter shows as not configured and sends nothing (AC-INT-013-01-02).

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider } from '../../../core/providers.js';
import { resource } from '../../../core/messages.js';
import {
  connectorAsync, registerAdapter, runOperationAsync, adapterFor,
} from './connectors.js';

const now = () => new Date().toISOString();
const submissionRepo = () => repository('GovSubmission');

export const GOV_APPROVE = 'Integrations.Core.GovSubmissions.Approve';

/** SM-INT-04. */
export const SUBMISSION_STATE = {
  pendingApproval: 'PendingApproval',
  approved: 'Approved',
  declined: 'Declined',
  sent: 'Sent',
  acknowledged: 'Acknowledged',
  rejected: 'Rejected',
};

/** The submission types the chapter names. */
export const SUBMISSION_TYPES = ['report', 'complaint escalation'];

export const MANEPS_LABEL = 'Prototype default - decision MG-09 pending';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ------------------------------------------------------------------ the adapters ---------- */

export function registerGovernmentAdapters({ mocks = null } = {}) {
  const registered = [];
  for (const [systemName, adapterType, owner] of [
    ['Regulator.Generic', 'Government', 'PRD-INT-009'],
    ['MANEPS', 'MANEPS', 'PRD-INT-013'],
  ]) {
    const system = mocks?.[systemName] ?? mocks?.mockRegistry?.[systemName] ?? null;
    if (!system) continue;
    registered.push(registerAdapter({
      systemName,
      adapterType,
      contract: 'IC-INT-05',
      owner,
      operations: ['Submit', 'GetStatus'],
      fn: async ({ operation, payload }) => {
        const call = {
          Submit: () => system.submitAsync(payload),
          GetStatus: () => system.getStatusAsync(payload),
        }[operation];
        if (!call) return { ok: false, error: 'NotSupported', operation };
        const answer = await call();
        if (operation === 'Submit' && answer?.status === 'NotConfigured') {
          return {
            ok: false,
            notConfigured: true,
            sent: false,
            purposeStated: false,
            message: `${systemName} has no stated purpose, data or interface`,
            label: systemName === 'MANEPS' ? MANEPS_LABEL : null,
          };
        }
        return { ok: true, ...answer };
      },
    }));
  }
  return registered;
}

/* ---------------------------------------------------------------- the submissions --------- */

/**
 * AC-INT-009-01-01: a prepared submission is stored PendingApproval and nothing is sent; the
 * preparer sees Int.SubmissionAwaitingApproval.
 */
export async function prepareSubmissionAsync({
  systemName, submissionType, payload = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Security.AccessAdminPanel', customer)) {
    return denied('Security.AccessAdminPanel');
  }
  const connector = await connectorAsync(systemName);
  if (!connector) {
    return { ok: false, message: `no connector is configured as ${systemName}`, nothingSaved: true };
  }
  if (!SUBMISSION_TYPES.includes(submissionType)
    && !(connector.submissionTypes ?? []).includes(submissionType)) {
    return {
      ok: false,
      refused: true,
      message: `${submissionType} is not a configured submission type`,
      types: [...SUBMISSION_TYPES, ...(connector.submissionTypes ?? [])],
      nothingSaved: true,
    };
  }
  const saved = await submissionRepo().insertAsync({
    systemName,
    submissionType,
    payloadRef: payload,
    status: SUBMISSION_STATE.pendingApproval,
    preparedBy: customer?.email ?? null,
    preparedOnUtc: now(),
    approvedBy: null,
    declineReason: null,
    response: null,
    reference: null,
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-INT-006',
    area: 'INT',
    feature: 'PRD-INT-009',
    entity: 'GovSubmission',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    after: { status: saved.status, submissionType, systemName },
    note: 'government submission prepared',
  });
  return {
    ok: true,
    submission: saved,
    state: saved.status,
    sent: false,
    messageKey: 'Int.SubmissionAwaitingApproval',
    message: resource('Int.SubmissionAwaitingApproval'),
    audit: 'AUD-INT-006',
  };
}

/**
 * AC-INT-009-01-02 to 01-04: a second person approves, and the submission is sent and its
 * response stored; the preparer cannot approve the own submission (Int.CannotApproveOwn,
 * BR-INT-040); a decline is not sent and the reason is recorded.
 */
export async function decideSubmissionAsync({
  id, decision, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(GOV_APPROVE, customer)) return denied(GOV_APPROVE);
  const submission = await submissionRepo().getByIdAsync(id);
  if (!submission) return { ok: false, message: 'no such submission' };
  if (submission.status !== SUBMISSION_STATE.pendingApproval) {
    return {
      ok: false,
      refused: true,
      rule: 'SM-INT-04',
      state: submission.status,
      message: `a submission in ${submission.status} is not waiting for a decision`,
      nothingChanged: true,
    };
  }
  if (submission.preparedBy && submission.preparedBy === (customer?.email ?? null)) {
    return {
      ok: false,
      refused: true,
      rule: 'BR-INT-040',
      messageKey: 'Int.CannotApproveOwn',
      message: resource('Int.CannotApproveOwn'),
      sent: false,
      nothingChanged: true,
    };
  }
  if (decision === 'decline') {
    if (!String(reason ?? '').trim()) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Int.ReasonRequired',
        message: resource('Int.ReasonRequired'),
        nothingChanged: true,
      };
    }
    const declined = await submissionRepo().updateAsync({
      ...submission,
      status: SUBMISSION_STATE.declined,
      declineReason: reason,
      approvedBy: null,
      decidedBy: customer?.email ?? null,
      decidedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-INT-006',
      area: 'INT',
      feature: 'PRD-INT-009',
      entity: 'GovSubmission',
      entityId: id,
      actor: customer?.email ?? null,
      storeId,
      before: { status: submission.status },
      after: { status: SUBMISSION_STATE.declined, reason },
      note: 'government submission declined',
    });
    return {
      ok: true,
      submission: declined,
      state: declined.status,
      sent: false,
      reasonRecorded: reason,
      audit: 'AUD-INT-006',
    };
  }
  const approved = await submissionRepo().updateAsync({
    ...submission,
    status: SUBMISSION_STATE.approved,
    approvedBy: customer?.email ?? null,
    approvedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INT-006',
    area: 'INT',
    feature: 'PRD-INT-009',
    entity: 'GovSubmission',
    entityId: id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: submission.status, preparedBy: submission.preparedBy },
    after: { status: SUBMISSION_STATE.approved, approvedBy: customer?.email ?? null },
    note: 'government submission approved',
  });
  const sent = await sendSubmissionAsync({ id, storeId });
  return {
    ok: true,
    submission: sent.submission ?? approved,
    state: (sent.submission ?? approved).status,
    approvedBy: customer?.email ?? null,
    secondPerson: true,
    sent: sent.sent,
    response: sent.response ?? null,
    reference: sent.reference ?? null,
    audit: 'AUD-INT-006',
  };
}

/** SM-INT-04: Approved -> Sent, then the authority response -> Acknowledged or Rejected. */
export async function sendSubmissionAsync({ id, storeId = 1 }) {
  const submission = await submissionRepo().getByIdAsync(id);
  if (!submission) return { ok: false, message: 'no such submission' };
  if (submission.status !== SUBMISSION_STATE.approved) {
    return {
      ok: false, refused: true, rule: 'SM-INT-04', message: 'only an approved submission is sent', sent: false,
    };
  }
  const answer = await runOperationAsync({
    systemName: submission.systemName,
    operation: 'Submit',
    payload: { submissionType: submission.submissionType, body: submission.payloadRef },
    correlationId: `gov-submission-${id}`,
    storeId,
    feature: 'PRD-INT-009',
  });
  if (answer.ok === false || answer.result?.sent === false) {
    return {
      ok: false,
      sent: false,
      submission,
      error: answer.error ?? 'NotConfigured',
      message: answer.message ?? answer.result?.message ?? 'the connector sent nothing',
      label: answer.result?.label ?? null,
    };
  }
  const reference = answer.result?.reference ?? null;
  const posted = await submissionRepo().updateAsync({
    ...submission,
    status: SUBMISSION_STATE.sent,
    reference,
    sentOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INT-006',
    area: 'INT',
    feature: 'PRD-INT-009',
    entity: 'GovSubmission',
    entityId: id,
    actor: 'system',
    storeId,
    after: { status: SUBMISSION_STATE.sent, reference },
    note: 'government submission sent',
  });
  return {
    ok: true, sent: true, submission: posted, reference, response: answer.result?.response ?? null,
  };
}

/** SM-INT-04: the authority answers. */
export async function recordResponseAsync({
  id, outcome = 'Acknowledged', response = null, storeId = 1,
}) {
  const submission = await submissionRepo().getByIdAsync(id);
  if (!submission) return { ok: false, message: 'no such submission' };
  if (submission.status !== SUBMISSION_STATE.sent) {
    return {
      ok: false, refused: true, rule: 'SM-INT-04', message: 'only a sent submission takes a response',
    };
  }
  if (![SUBMISSION_STATE.acknowledged, SUBMISSION_STATE.rejected].includes(outcome)) {
    return { ok: false, refused: true, rule: 'SM-INT-04', message: `${outcome} is not an allowed outcome` };
  }
  const updated = await submissionRepo().updateAsync({
    ...submission, status: outcome, response, respondedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INT-006',
    area: 'INT',
    feature: 'PRD-INT-009',
    entity: 'GovSubmission',
    entityId: id,
    actor: submission.systemName,
    storeId,
    before: { status: submission.status },
    after: { status: outcome, response },
    note: 'government submission response recorded',
  });
  return { ok: true, submission: updated, state: outcome };
}

/** The approval queue of section 11.1 and the submissions log of section 14.1. */
export async function submissionsAsync({
  systemName = null, status = null, customer = null, storeId = null,
} = {}) {
  if (customer !== null && !await authorizeAsync('Security.AccessAdminPanel', customer)) {
    return denied('Security.AccessAdminPanel');
  }
  return submissionRepo().getAllAsync((s) => (systemName === null ? true : s.systemName === systemName)
    && (status === null ? true : s.status === status)
    && (storeId === null ? true : Number(s.storeId) === Number(storeId)));
}

/* -------------------------------------------------------------------- IC-INT-05 ----------- */

export function registerGovernmentContract() {
  return registerProvider('IC-INT-05', {
    area: 'INT',
    feature: 'PRD-INT-009',
    name: 'the government system connector',
    operations: ['Submit', 'GetStatus', 'Prepare', 'Decide'],
    fn: async ({ operation = 'Submit', ...args }) => {
      if (operation === 'Prepare') return prepareSubmissionAsync(args);
      if (operation === 'Decide') return decideSubmissionAsync(args);
      if (operation === 'GetStatus') {
        const row = args.reference
          ? await submissionRepo().getOneAsync((s) => s.reference === args.reference)
          : await submissionRepo().getByIdAsync(args.id);
        return row
          ? { ok: true, status: row.status, reference: row.reference, response: row.response }
          : { ok: false, status: 'NotFound' };
      }
      // Submit: the caller has already named the approver, so the submission is prepared and
      // decided in one call; BR-INT-040 still refuses the preparer as the approver.
      const systemName = args.systemName
        ?? (await repository('ConnectorConfig').getAllAsync((c) => c.adapterType === 'Government'
          && c.isActive === true))[0]?.systemName
        ?? null;
      if (!systemName) {
        return {
          ok: false,
          hostInstalled: true,
          message: 'no government connector is active',
          owner: 'PRD-INT-009',
        };
      }
      const prepared = await prepareSubmissionAsync({
        systemName,
        submissionType: args.submissionType ?? 'complaint escalation',
        payload: args.payload ?? args.target ?? null,
        customer: args.customer ?? { email: args.preparedBy ?? 'system', roles: ['Administrators'] },
        storeId: args.storeId ?? 1,
      });
      if (prepared.ok !== true) return prepared;
      if (!args.approvedBy) {
        return {
          ok: true,
          submission: prepared.submission,
          state: prepared.state,
          sent: false,
          messageKey: 'Int.SubmissionAwaitingApproval',
          owner: 'PRD-INT-009',
        };
      }
      const decided = await decideSubmissionAsync({
        id: prepared.submission.id,
        decision: 'approve',
        customer: { email: args.approvedBy, roles: ['Administrators'] },
        storeId: args.storeId ?? 1,
      });
      return {
        ...decided, owner: 'PRD-INT-009', reference: decided.reference ?? prepared.submission.reference ?? null,
      };
    },
  });
}

/* ------------------------------------------------------- PRD-INT-013 MANEPS -------------- */

/**
 * AC-INT-013-01-01 and 01-02: the MANEPS adapter is built on INT-009 and uses its approval,
 * retry and audit rules; while MG-09 is unanswered nothing is sent and it shows as not
 * configured.
 */
export async function manepsAsync({ storeId = 1 } = {}) {
  const connector = await connectorAsync('MANEPS');
  const adapter = adapterFor('MANEPS');
  const purposeStated = false;
  return {
    systemName: 'MANEPS',
    configured: purposeStated && Boolean(connector?.isActive),
    adapterInstalled: Boolean(adapter),
    builtOn: 'PRD-INT-009',
    usesFrameworkRules: ['approval (BR-INT-040)', 'retry (INT-004)', 'audit (AUD-INT-006)'],
    sends: false,
    heldBy: 'MG-09',
    label: MANEPS_LABEL,
    notStatedInSource: ['the purpose, the data and the interface of the MANEPS integration'],
    storeId: Number(storeId),
  };
}
