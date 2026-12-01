// PRD-AI-005 OCR and ID document checks, PRD-AI-006 fraud scoring, PRD-AI-007 recommendations,
// PRD-AI-008 forecasting and image inspection - the features that call an external service.
//
// BR-AI-002: a read field, an identity result, a defect finding and a score are all suggestions.
// A staff member decides; AI applies no threshold and rejects nobody.
// BR-AI-011: a model that scores or ranks people stores its version and its main reasons on every
// result, which is what the AI use register links a bias report to.
// IC-AI-03 is the one external ML contract (Score, Recommend, SendEvents, DeleteSubjectData,
// Forecast, Inspect); IC-AI-04 is the document service, whose Extract is also IC-DOC-06 for
// DOC-005.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { featureEnabledAsync } from './governance.js';

const now = () => new Date().toISOString();
const checkRepo = () => repository('DocumentCheck');
const resultRepo = () => repository('ModelResult');
const forecastRepo = () => repository('AiForecast');
const inspectionRepo = () => repository('AiInspection');
const deletionRepo = () => repository('AiSubjectDeletion');

export const GOVERNANCE_VIEW = 'AI.Core.Governance.View';
export const ASSIST_USE = 'AI.Core.Assist.Use';

/** SM-AI-04. */
export const CHECK_STATE = {
  NeedsReview: 'NeedsReview', Confirmed: 'Confirmed', Rejected: 'Rejected',
};

/** The IC-IAM-02 standard identity results (decision ONE-RECORD). */
export const IDENTITY_RESULTS = ['Verified', 'NotVerified', 'Inconclusive', 'Unavailable'];

export const denied = (permission) => ({
  ok: false, denied: true, permission, nothingChanged: true, nothingSaved: true,
});

const serviceFor = (gateways, systemName) => gateways?.[systemName] ?? null;

/* ======================================================= AI-005 the documents ======== */

export const documentChecksAsync = ({ status = null, type = null } = {}) => checkRepo()
  .getAllAsync((c) => (status === null || c.status === status)
    && (type === null || c.type === type));

/**
 * AC-AI-005-01-01: the extracted text and fields are stored with their confidence; a field below
 * the confidence threshold is marked for manual review; the original file is not changed.
 */
export async function readDocumentAsync({
  documentRef, fileName, bytes = null, gateways = null, storeId = 1,
}) {
  const service = serviceFor(gateways, 'Ai.DocumentService');
  if (!service?.ocrAsync) {
    return {
      ok: false, serviceNotConfigured: true, message: 'no document reading service is configured', contract: 'IC-AI-04',
    };
  }
  const threshold = await getSettingAsync('aisettings.ocrconfidencethreshold', storeId, null);
  const answer = await service.ocrAsync({ documentRef, fileName, storeId })
    .catch((err) => ({ status: 'error', reason: err.message }));
  if (answer?.status !== 'read') {
    return {
      ok: false,
      serviceUnavailable: true,
      reason: answer?.reason ?? null,
      contract: 'IC-AI-04',
      originalFileChanged: false,
    };
  }
  const fields = Object.entries(answer.fields ?? {}).map(([name, found]) => ({
    name,
    value: found.value ?? found,
    confidence: found.confidence ?? null,
    needsManualReview: threshold === null || threshold === undefined
      ? null
      : Number(found.confidence ?? 0) < Number(threshold),
  }));
  const saved = await checkRepo().insertAsync({
    documentRef,
    fileName,
    type: 'OCR',
    result: 'read',
    text: answer.text ?? null,
    fields,
    reasons: [],
    status: CHECK_STATE.NeedsReview,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    check: saved,
    fields,
    confidenceThreshold: threshold,
    confidenceThresholdConfigured: threshold !== null && threshold !== undefined,
    markedForManualReview: fields.filter((f) => f.needsManualReview === true).map((f) => f.name),
    originalFileChanged: false,
    status: saved.status,
    stateModel: 'SM-AI-04',
    contract: 'IC-AI-04',
    rule: 'BR-AI-002',
  };
}

/**
 * AC-AI-005-02-01: an identity document. The result is one of the product identity values with its
 * reasons; the decision on the person is a staff member's, never the service's alone.
 */
export async function checkIdentityDocumentAsync({
  documentRef, documentType, fileName = null, gateways = null, storeId = 1,
}) {
  const service = serviceFor(gateways, 'Ai.DocumentService');
  const answer = service?.checkIdAsync
    ? await service.checkIdAsync({ documentRef, documentType, fileName, storeId })
      .catch((err) => ({ status: 'error', reason: err.message }))
    : { status: 'error', reason: 'no identity-check service is configured' };
  const result = answer?.status === 'checked' && IDENTITY_RESULTS.includes(answer.result)
    ? answer.result
    : 'Unavailable';
  const saved = await checkRepo().insertAsync({
    documentRef,
    fileName,
    documentType,
    type: 'ID',
    result,
    fields: [],
    reasons: answer?.reasons ?? (result === 'Unavailable' ? [answer?.reason ?? 'the service did not answer'] : []),
    status: CHECK_STATE.NeedsReview,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    check: saved,
    result,
    allowedResults: IDENTITY_RESULTS,
    resultStandard: 'IC-IAM-02',
    decision: 'ONE-RECORD',
    reasons: saved.reasons,
    decidedByAService: false,
    decidedBy: 'a staff member',
    status: saved.status,
    stateModel: 'SM-AI-04',
    rules: ['BR-AI-002', 'BR-IAM-110'],
  };
}

/** SM-AI-04 and AUD-AI-005: a staff member confirms or rejects a check. */
export async function decideCheckAsync({
  checkId, confirmed, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(ASSIST_USE, customer)) return denied(ASSIST_USE);
  const check = await checkRepo().getByIdAsync(Number(checkId));
  if (!check) return { ok: false, message: 'no such check' };
  if (check.status !== CHECK_STATE.NeedsReview) {
    return {
      ok: false, refused: true, from: check.status, stateModel: 'SM-AI-04', nothingChanged: true,
    };
  }
  const saved = await checkRepo().updateAsync({
    ...check,
    status: confirmed === true ? CHECK_STATE.Confirmed : CHECK_STATE.Rejected,
    reviewedBy: customer?.email ?? null,
    reviewedOnUtc: now(),
    reviewReason: reason,
  });
  await auditAsync({
    event: 'AUD-AI-005',
    area: 'AI',
    feature: 'PRD-AI-005',
    entity: 'DocumentCheck',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: CHECK_STATE.NeedsReview },
    after: { status: saved.status, reason },
  });
  return {
    ok: true, check: saved, status: saved.status, auditEvent: 'AUD-AI-005', stateModel: 'SM-AI-04',
  };
}

/**
 * IC-AI-04, registered as IC-DOC-06 as well (AC-AI-005-01-02): DOC-005 calls Extract with a file
 * and a document type and gets the field values of that type with their confidence. An unreadable
 * file answers Unreadable and an unavailable service answers the service-unavailable error;
 * DOC-005 decides Match, Mismatch or manual review.
 */
export function registerDocumentService({ gateways = null } = {}) {
  const fn = async ({ operation = 'Extract', ...args }) => {
    const service = serviceFor(args.gateways ?? gateways, 'Ai.DocumentService');
    if (!service) {
      return {
        ok: false,
        serviceUnavailable: true,
        message: 'the document service is not configured',
        contract: 'IC-AI-04',
      };
    }
    if (operation === 'Ocr') return readDocumentAsync({ ...args, gateways: args.gateways ?? gateways });
    if (operation === 'CheckId') {
      return checkIdentityDocumentAsync({ ...args, gateways: args.gateways ?? gateways });
    }
    // Extract: the IC-DOC-06 shape DOC-005 calls
    const answer = await service.extractAsync({
      documentType: args.documentType ?? null,
      fileName: args.fileName ?? null,
      storeId: args.storeId ?? 1,
    }).catch((err) => ({ status: 'error', reason: err.message }));
    if (answer?.status !== 'extracted') {
      return {
        ok: false,
        serviceUnavailable: true,
        reason: answer?.reason ?? null,
        contract: 'IC-AI-04',
        alsoServes: 'IC-DOC-06',
      };
    }
    const fields = {};
    const confidence = {};
    let unreadable = false;
    for (const [name, found] of Object.entries(answer.fields ?? {})) {
      const value = found.value ?? found;
      if (value === null || value === undefined || value === '') {
        unreadable = true;
        continue;
      }
      fields[name] = value;
      confidence[name] = found.confidence ?? null;
    }
    if (Object.keys(fields).length === 0) {
      return {
        ok: true,
        unreadable: true,
        fields: {},
        confidence: {},
        contract: 'IC-AI-04',
        alsoServes: 'IC-DOC-06',
        decidedBy: 'PRD-DOC-005',
      };
    }
    return {
      ok: true,
      fields,
      confidence,
      unreadable,
      documentType: answer.documentType ?? args.documentType ?? null,
      contract: 'IC-AI-04',
      alsoServes: 'IC-DOC-06',
      // DOC-005 decides Match, Mismatch or manual review (BR-DOC-040)
      decidedBy: 'PRD-DOC-005',
    };
  };
  return [
    registerProvider('IC-AI-04', {
      area: 'AI',
      feature: 'PRD-AI-005',
      name: 'Ocr, CheckId, Extract',
      operations: ['Ocr', 'CheckId', 'Extract'],
      fn,
    }),
    registerProvider('IC-DOC-06', {
      area: 'AI',
      feature: 'PRD-AI-005',
      name: 'Extract fields (IC-AI-04 Extract, consumed as IC-DOC-06)',
      operations: ['Extract'],
      fn,
    }),
  ];
}

/* ======================================================= AI-006 to AI-008 =========== */

export const modelResultsAsync = ({ model = null, entityName = null } = {}) => resultRepo()
  .getAllAsync((r) => (model === null || r.model === model)
    && (entityName === null || r.entityName === entityName));

/**
 * AC-AI-006-01-01 and 01-02 (IC-AI-03 Score): the score, the model version and the main reasons,
 * stored as a ModelResult. AI applies no threshold and writes no flag - PAY-018 compares the score
 * with its rule threshold. A service that does not answer within the timeout returns Unavailable
 * and the missing score is logged.
 */
export async function scoreAsync({
  transactionId = null, customer = null, amount = null, gateways = null, storeId = 1,
}) {
  const enabled = await featureEnabledAsync('PRD-AI-006', storeId);
  if (enabled !== true) {
    return {
      unavailable: true, featureOff: true, contract: 'IC-PLT-02', thresholdApplied: false,
    };
  }
  const service = serviceFor(gateways, 'Ai.MlService');
  const timeoutSeconds = await getSettingAsync('aisettings.mlservicetimeoutseconds', storeId, null);
  if (!service?.scoreAsync) {
    await repository('Log').insertAsync({
      level: 'Information',
      shortMessage: 'No fraud-scoring service is configured, so no score was produced',
      fullMessage: 'IC-AI-03 Score returned Unavailable (AC-AI-006-01-02)',
      feature: 'PRD-AI-006',
      createdOnUtc: now(),
    });
    return {
      unavailable: true,
      logged: true,
      score: null,
      contract: 'IC-AI-03',
      timeoutConfigured: timeoutSeconds !== null && timeoutSeconds !== undefined,
      thresholdApplied: false,
    };
  }
  const call = service.scoreAsync({
    transactionId, customerId: customer?.id ?? null, amount, storeId,
  });
  const answer = timeoutSeconds === null || timeoutSeconds === undefined
    ? await call.catch((err) => ({ status: 'error', reason: err.message }))
    : await Promise.race([
      call.catch((err) => ({ status: 'error', reason: err.message })),
      new Promise((resolve) => {
        setTimeout(() => resolve({ timedOut: true }), Math.max(1, Number(timeoutSeconds)) * 1000);
      }),
    ]);
  if (answer?.timedOut === true || answer?.status !== 'scored') {
    await repository('Log').insertAsync({
      level: 'Information',
      shortMessage: 'The fraud-scoring service did not answer',
      fullMessage: `IC-AI-03 Score returned Unavailable: ${answer?.reason ?? 'the service did not answer in time'} (AC-AI-006-01-02)`,
      feature: 'PRD-AI-006',
      createdOnUtc: now(),
    });
    return {
      unavailable: true,
      timedOut: answer?.timedOut === true,
      logged: true,
      score: null,
      contract: 'IC-AI-03',
      thresholdApplied: false,
    };
  }
  const saved = await resultRepo().insertAsync({
    model: 'fraud',
    modelVersion: answer.modelVersion ?? null,
    entityName: 'PaymentTransaction',
    entityId: transactionId === null ? null : Number(transactionId),
    score: Number(answer.score),
    reasons: answer.reasons ?? [],
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    score: Number(answer.score),
    modelVersion: answer.modelVersion ?? null,
    reasons: answer.reasons ?? [],
    result: saved,
    // PAY-018 owns the threshold, the flag and the block (BR-PAY-090)
    thresholdApplied: false,
    flagWritten: false,
    thresholdOwner: 'PRD-PAY-018',
    contract: 'IC-AI-03',
    rule: 'BR-AI-011',
  };
}

/**
 * AC-AI-007-01-01, 01-03 and 01-04 (IC-AI-03 Recommend / SendEvents / DeleteSubjectData): ranked
 * product ids with the model version, stored as a ModelResult. AI applies no product filter of its
 * own - SRC-009 removes what is not eligible before display - and an event carries the pseudonymous
 * key only.
 */
export async function recommendAsync({
  key = null, surface = null, candidateIds = [], gateways = null, storeId = 1,
}) {
  const service = serviceFor(gateways, 'Ai.MlService');
  if (!service?.recommendAsync) {
    return { unavailable: true, productIds: [], contract: 'IC-AI-03' };
  }
  const answer = await service.recommendAsync({
    key, surface, candidateIds, storeId,
  }).catch((err) => ({ status: 'error', reason: err.message }));
  if (answer?.status !== 'ranked') {
    return {
      unavailable: true, productIds: [], reason: answer?.reason ?? null, contract: 'IC-AI-03',
    };
  }
  const saved = await resultRepo().insertAsync({
    model: 'recommendation',
    modelVersion: answer.modelVersion ?? null,
    entityName: 'Customer',
    entityId: null,
    pseudonymousKey: key,
    ranking: answer.productIds ?? [],
    surface,
    reasons: [],
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    productIds: answer.productIds ?? [],
    modelVersion: answer.modelVersion ?? null,
    result: saved,
    // SRC-009 filters for eligibility (BR-SRC-050); AI filters nothing
    eligibilityFilterApplied: false,
    eligibilityOwner: 'PRD-SRC-009',
    contract: 'IC-AI-03',
    rule: 'BR-AI-011',
  };
}

export async function sendEventsAsync({
  key = null, events = [], gateways = null, storeId = 1,
}) {
  const stopped = await deletionRepo().getOneAsync((d) => d.key === key && d.active === true);
  if (stopped) {
    return {
      forwarded: 0,
      stoppedByDeletion: true,
      why: 'the subject asked for deletion and has not given consent again',
      contract: 'IC-AI-03',
    };
  }
  const service = serviceFor(gateways, 'Ai.MlService');
  if (!service?.sendEventsAsync) return { unavailable: true, forwarded: 0, contract: 'IC-AI-03' };
  // BR-AI-005: only the pseudonymous key and the event itself leave the platform
  const stripped = (events ?? []).map((e) => ({
    kind: e.kind ?? e.type ?? null,
    productId: e.productId ?? null,
    at: e.at ?? now(),
  }));
  const answer = await service.sendEventsAsync({ key, events: stripped, storeId })
    .catch((err) => ({ status: 'error', reason: err.message }));
  return {
    forwarded: answer?.forwarded ?? 0,
    sentFields: ['kind', 'productId', 'at'],
    personalDataSent: false,
    pseudonymousKeyOnly: true,
    contract: 'IC-AI-03',
    rule: 'BR-AI-005',
  };
}

export async function deleteSubjectDataAsync({ key, gateways = null, storeId = 1 }) {
  const service = serviceFor(gateways, 'Ai.MlService');
  const answer = service?.deleteSubjectDataAsync
    ? await service.deleteSubjectDataAsync({ key, storeId })
      .catch((err) => ({ status: 'error', reason: err.message }))
    : { status: 'error', reason: 'no machine-learning service is configured' };
  const existing = await deletionRepo().getOneAsync((d) => d.key === key);
  const row = {
    key,
    active: true,
    requestedOnUtc: now(),
    serviceAnswer: answer?.status ?? null,
    serviceAnsweredAt: answer?.at ?? null,
  };
  const saved = existing
    ? await deletionRepo().updateAsync({ ...existing, ...row })
    : await deletionRepo().insertAsync({ ...row, storeId: Number(storeId) });
  return {
    ok: answer?.status === 'deletion requested',
    deletion: saved,
    requestedAt: saved.requestedOnUtc,
    serviceAnswer: answer?.status ?? null,
    laterEventsForwarded: false,
    contract: 'IC-AI-03',
  };
}

/** Consent given again: events may be forwarded once more (AC-AI-007-01-04). */
export async function consentGivenAgainAsync({ key }) {
  const existing = await deletionRepo().getOneAsync((d) => d.key === key);
  if (!existing) return { ok: true, nothingToClear: true };
  const saved = await deletionRepo().updateAsync({
    ...existing, active: false, consentGivenAgainOnUtc: now(),
  });
  return { ok: true, deletion: saved, laterEventsForwarded: true };
}

/**
 * AC-AI-008-01-01 (IC-AI-03 Forecast): forecasts by category, region and period stored with the
 * run date and shown in reports; they change no stock and no order.
 */
export async function runForecastAsync({
  history = null, gateways = null, storeId = 1,
}) {
  const service = serviceFor(gateways, 'Ai.MlService');
  if (!service?.forecastAsync) {
    return { ok: false, serviceNotConfigured: true, contract: 'IC-AI-03' };
  }
  const rows = history ?? await orderHistoryAsync(storeId);
  const answer = await service.forecastAsync({ history: rows, storeId })
    .catch((err) => ({ status: 'error', reason: err.message }));
  if (answer?.status !== 'forecast') {
    return {
      ok: false, serviceUnavailable: true, reason: answer?.reason ?? null, contract: 'IC-AI-03',
    };
  }
  const runOnUtc = now();
  const saved = [];
  for (const row of answer.rows ?? []) {
    // eslint-disable-next-line no-await-in-loop
    saved.push(await forecastRepo().insertAsync({
      category: row.category ?? null,
      region: row.region ?? null,
      period: row.period ?? null,
      quantity: Number(row.quantity ?? 0),
      modelVersion: answer.modelVersion ?? null,
      runOnUtc,
      storeId: Number(storeId),
    }));
  }
  return {
    ok: true,
    forecasts: saved,
    runOnUtc,
    modelVersion: answer.modelVersion ?? null,
    stockChanged: false,
    ordersChanged: false,
    shownInReports: true,
    contract: 'IC-AI-03',
  };
}

async function orderHistoryAsync(storeId) {
  const orders = await repository('Order').getAllAsync((o) => Number(o.storeId ?? 1) === Number(storeId));
  const grouped = new Map();
  for (const order of orders) {
    const period = String(order.createdOnUtc ?? '').slice(0, 7);
    const items = await repository('OrderItem')
      // eslint-disable-next-line no-await-in-loop
      .getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      const key = `${item.productId}:${period}`;
      grouped.set(key, {
        category: item.productId ?? null,
        region: order.shippingRegion ?? null,
        period,
        quantity: (grouped.get(key)?.quantity ?? 0) + Number(item.quantity ?? 0),
      });
    }
  }
  return [...grouped.values()];
}

export const forecastsAsync = ({ period = null } = {}) => forecastRepo()
  .getAllAsync((f) => (period === null || f.period === period));

/**
 * AC-AI-008-02-01 (IC-AI-03 Inspect): detected defects stored with the photo and the confidence; a
 * staff member confirms or rejects each finding.
 */
export async function inspectPhotoAsync({
  pictureId, productId = null, gateways = null, storeId = 1,
}) {
  const service = serviceFor(gateways, 'Ai.MlService');
  if (!service?.inspectAsync) {
    return { ok: false, serviceNotConfigured: true, contract: 'IC-AI-03' };
  }
  const answer = await service.inspectAsync({ pictureId, productId, storeId })
    .catch((err) => ({ status: 'error', reason: err.message }));
  if (answer?.status !== 'inspected') {
    return {
      ok: false, serviceUnavailable: true, reason: answer?.reason ?? null, contract: 'IC-AI-03',
    };
  }
  const saved = await inspectionRepo().insertAsync({
    pictureId: Number(pictureId),
    productId: productId === null ? null : Number(productId),
    modelVersion: answer.modelVersion ?? null,
    findings: (answer.findings ?? []).map((f) => ({
      defect: f.defect, confidence: f.confidence, decision: null, decidedBy: null,
    })),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    inspection: saved,
    findings: saved.findings,
    storedWithThePhoto: true,
    eachFindingNeedsAPerson: true,
    contract: 'IC-AI-03',
    rule: 'BR-AI-002',
  };
}

/** AC-AI-008-02-01: a staff member confirms or rejects one finding. */
export async function decideFindingAsync({
  inspectionId, defect, confirmed, customer = null,
}) {
  if (!await authorizeAsync(ASSIST_USE, customer)) return denied(ASSIST_USE);
  const inspection = await inspectionRepo().getByIdAsync(Number(inspectionId));
  if (!inspection) return { ok: false, message: 'no such inspection' };
  const findings = (inspection.findings ?? []).map((f) => (f.defect === defect
    ? {
      ...f,
      decision: confirmed === true ? 'confirmed' : 'rejected',
      decidedBy: customer?.email ?? null,
      decidedOnUtc: now(),
    }
    : f));
  if (!findings.some((f) => f.defect === defect)) {
    return { ok: false, message: 'that inspection has no such finding' };
  }
  const saved = await inspectionRepo().updateAsync({ ...inspection, findings });
  return {
    ok: true,
    inspection: saved,
    findings: saved.findings,
    undecided: saved.findings.filter((f) => f.decision === null).map((f) => f.defect),
  };
}

/**
 * IC-AI-03: the one external machine-learning contract. AI-006, AI-007 and AI-008 are the features
 * behind its operations; PAY-018 asks for a score and SRC-009 for a ranking.
 */
export function registerMlService({ gateways = null } = {}) {
  return registerProvider('IC-AI-03', {
    area: 'AI',
    feature: 'PRD-AI-006',
    name: 'Score, Recommend, SendEvents, DeleteSubjectData, Forecast, Inspect',
    operations: ['Score', 'Recommend', 'SendEvents', 'DeleteSubjectData', 'Forecast', 'Inspect'],
    featurePerOperation: {
      Score: 'PRD-AI-006',
      Recommend: 'PRD-AI-007',
      SendEvents: 'PRD-AI-007',
      DeleteSubjectData: 'PRD-AI-007',
      Forecast: 'PRD-AI-008',
      Inspect: 'PRD-AI-008',
    },
    fn: async ({ operation, ...args }) => {
      const withGateways = { ...args, gateways: args.gateways ?? gateways };
      switch (operation) {
        case 'Score': return scoreAsync(withGateways);
        case 'Recommend': return recommendAsync(withGateways);
        case 'SendEvents': return sendEventsAsync(withGateways);
        case 'DeleteSubjectData': return deleteSubjectDataAsync(withGateways);
        case 'Forecast': return runForecastAsync(withGateways);
        case 'Inspect': return inspectPhotoAsync(withGateways);
        default: return { ok: false, message: `IC-AI-03 has no operation ${operation}` };
      }
    },
  });
}

/**
 * AC-AI-007-01-02 (IC-SRC-04): with the recommendation service configured the AI-007 plugin
 * registers itself as the SRC-009 recommendation provider and maps Recommend, SendEvents and
 * DeleteSubjectData to IC-AI-03. Uninstalled or disabled, SRC-009 uses its own fallback; AI-007
 * specifies none of its own.
 */
export async function registerRecommendationProviderAsync({ gateways = null, storeId = 1 } = {}) {
  const enabled = await featureEnabledAsync('PRD-AI-007', storeId);
  const configured = Boolean(gateways?.['Ai.MlService']);
  if (enabled !== true || configured !== true) {
    return {
      registered: false,
      why: enabled !== true
        ? 'PRD-AI-007 is not enabled for this store'
        : 'no recommendation service is configured',
      srcFallback: 'PRD-SRC-009 uses its own fallback (AC-SRC-009-01-04)',
      aiSpecifiesNoFallback: true,
    };
  }
  registerProvider('IC-SRC-04', {
    area: 'AI',
    feature: 'PRD-AI-007',
    name: 'the recommendation provider, mapped to IC-AI-03',
    operations: ['Recommend', 'SendEvents', 'DeleteSubjectData'],
    fn: async ({ operation, ...args }) => {
      const withGateways = { ...args, gateways: args.gateways ?? gateways };
      if (operation === 'Recommend') {
        const answer = await recommendAsync(withGateways);
        return { ...answer, ok: answer.unavailable !== true };
      }
      if (operation === 'SendEvents') {
        const answer = await sendEventsAsync(withGateways);
        return { ...answer, ok: answer.unavailable !== true };
      }
      if (operation === 'DeleteSubjectData') return deleteSubjectDataAsync(withGateways);
      return { ok: false, message: `the recommendation provider has no operation ${operation}` };
    },
  });
  return {
    registered: true,
    contract: 'IC-SRC-04',
    mappedTo: 'IC-AI-03',
    operations: ['Recommend', 'SendEvents', 'DeleteSubjectData'],
  };
}
