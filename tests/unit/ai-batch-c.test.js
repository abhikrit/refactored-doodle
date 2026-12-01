// PRD-AI-005 OCR and ID document checks, PRD-AI-006 ML fraud detection,
// PRD-AI-007 ML recommendation engine, PRD-AI-008 forecasting and image inspection.
// One test per acceptance criterion, named by the AC ID.
//
// Every service is a mock behind IC-AI-03 or IC-AI-04 (decision P-3). AI applies no threshold and
// decides nothing about a person: PAY-018 owns the fraud threshold and the flag, SRC-009 owns
// eligibility and consent, DOC-005 decides Match or Mismatch, and a staff member decides the rest.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { mockRegistry, setMockHealth } from '../../packages/mocks/src/index.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  readDocumentAsync, checkIdentityDocumentAsync, decideCheckAsync, documentChecksAsync,
  scoreAsync, recommendAsync, sendEventsAsync, deleteSubjectDataAsync, consentGivenAgainAsync,
  runForecastAsync, forecastsAsync, inspectPhotoAsync, decideFindingAsync, modelResultsAsync,
  registerRecommendationProviderAsync, CHECK_STATE, IDENTITY_RESULTS,
} from '../../packages/server/src/plugins/product-ai/services/models.js';

let api;
let admin;

const now = () => new Date().toISOString();

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 10; n += 1) {
    await saveSettingAsync(`productfeature.prd-ai-${String(n).padStart(3, '0')}`, true, 0);
  }
  admin = await api.actorAsync(SESSIONS.admin);
  setMockHealth('Ai.DocumentService', 'healthy');
  setMockHealth('Ai.MlService', 'healthy');
});
after(() => {
  setMockHealth('Ai.DocumentService', 'healthy');
  setMockHealth('Ai.MlService', 'healthy');
  api?.stop();
});

/* ====================================================== PRD-AI-005 ==================== */

describe('PRD-AI-005 OCR and identity document checks', () => {
  test('AC-AI-005-01-01', async () => {
    // "an OCR service is configured (not named), when a document image is submitted, then the
    //  extracted text and fields are stored with their confidence; fields below the confidence
    //  threshold (setting, default not stated) are marked for manual review; the original file is
    //  not changed"
    await saveSettingAsync('aisettings.ocrconfidencethreshold', null, 0);
    const withoutThreshold = await readDocumentAsync({
      documentRef: 'doc-1', fileName: 'identity.png', gateways: mockRegistry, storeId: 1,
    });
    assert.equal(withoutThreshold.ok, true, JSON.stringify(withoutThreshold).slice(0, 300));
    assert.equal(withoutThreshold.confidenceThresholdConfigured, false,
      'the threshold is not stated in the source');
    assert.ok(withoutThreshold.fields.every((f) => f.needsManualReview === null),
      'so no field is marked either way');
    await saveSettingAsync('aisettings.ocrconfidencethreshold', 0.8, 0);
    const read = await readDocumentAsync({
      documentRef: 'doc-2', fileName: 'identity.png', gateways: mockRegistry, storeId: 1,
    });
    assert.equal(read.ok, true, JSON.stringify(read).slice(0, 300));
    assert.ok(read.check.text, 'the extracted text is stored');
    assert.ok(read.fields.every((f) => f.confidence !== null), 'each field with its confidence');
    assert.deepEqual(read.markedForManualReview, ['dateOfBirth'],
      'the field below the threshold is marked');
    assert.equal(read.originalFileChanged, false, 'the original file is not changed');
    assert.equal(read.status, CHECK_STATE.NeedsReview);
    assert.equal(read.stateModel, 'SM-AI-04');
    assert.equal(read.contract, 'IC-AI-04');
    // an unavailable service says so and stores nothing
    setMockHealth('Ai.DocumentService', 'failing');
    const unavailable = await readDocumentAsync({
      documentRef: 'doc-3', fileName: 'identity.png', gateways: mockRegistry, storeId: 1,
    });
    assert.equal(unavailable.serviceUnavailable, true, JSON.stringify(unavailable).slice(0, 250));
    assert.equal(unavailable.originalFileChanged, false);
    setMockHealth('Ai.DocumentService', 'healthy');
  });

  test('AC-AI-005-02-01', async () => {
    // "an ID-check service is configured (not named), when an identity document is submitted, then
    //  the result is stored as one of the product identity-result values Verified, NotVerified,
    //  Inconclusive or Unavailable (IC-IAM-02 standard, decision ONE-RECORD) with its reasons; the
    //  decision on the person is taken by a staff member, never by the service alone"
    assert.deepEqual(IDENTITY_RESULTS, ['Verified', 'NotVerified', 'Inconclusive', 'Unavailable']);
    const checked = await checkIdentityDocumentAsync({
      documentRef: 'id-1', documentType: 'NationalId', fileName: 'id.png', gateways: mockRegistry, storeId: 1,
    });
    assert.equal(checked.ok, true, JSON.stringify(checked).slice(0, 300));
    assert.ok(IDENTITY_RESULTS.includes(checked.result), 'one of the product values');
    assert.equal(checked.resultStandard, 'IC-IAM-02');
    assert.equal(checked.decision, 'ONE-RECORD');
    assert.ok(checked.reasons.length > 0, 'with its reasons');
    assert.equal(checked.decidedByAService, false, 'the service decides nothing about the person');
    assert.equal(checked.decidedBy, 'a staff member');
    assert.equal(checked.status, CHECK_STATE.NeedsReview);
    assert.deepEqual(checked.rules, ['BR-AI-002', 'BR-IAM-110']);
    // an unavailable service is itself one of the four results
    setMockHealth('Ai.DocumentService', 'failing');
    const unavailable = await checkIdentityDocumentAsync({
      documentRef: 'id-2', documentType: 'NationalId', gateways: mockRegistry, storeId: 1,
    });
    assert.equal(unavailable.result, 'Unavailable', JSON.stringify(unavailable).slice(0, 250));
    setMockHealth('Ai.DocumentService', 'healthy');
    // a staff member confirms it, which is audited (AUD-AI-005)
    const refused = await decideCheckAsync({
      checkId: checked.check.id, confirmed: true, customer: await api.actorAsync(SESSIONS.buyer),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Assist.Use');
    const decided = await decideCheckAsync({
      checkId: checked.check.id, confirmed: true, customer: admin, storeId: 1,
    });
    assert.equal(decided.status, CHECK_STATE.Confirmed, JSON.stringify(decided).slice(0, 250));
    assert.equal(decided.auditEvent, 'AUD-AI-005');
    const trail = await auditTrailAsync({ entity: 'DocumentCheck', entityId: checked.check.id });
    assert.ok(trail.some((e) => e.event === 'AUD-AI-005'));
    const again = await decideCheckAsync({
      checkId: checked.check.id, confirmed: false, customer: admin, storeId: 1,
    });
    assert.equal(again.refused, true, 'a decided check is not decided twice');
  });

  test('AC-AI-005-01-02', async () => {
    // "an OCR service is configured and DOC-005 calls IC-DOC-06 Extract fields with a file and a
    //  document type, when the service returns, then AI-005 returns the field values of that
    //  document type, each with its confidence; an unreadable file returns Unreadable and an
    //  unavailable service returns the service-unavailable error; DOC-005 decides Match, Mismatch
    //  or manual review"
    const [reader] = providers('IC-DOC-06');
    assert.ok(reader, 'AI-005 serves IC-DOC-06');
    assert.equal(reader.feature, 'PRD-AI-005');
    const extracted = await reader.fn({
      operation: 'Extract', documentType: 'NationalId', fileName: 'id.png', storeId: 1,
    });
    assert.equal(extracted.ok, true, JSON.stringify(extracted).slice(0, 300));
    assert.ok(Object.keys(extracted.fields).length > 0, 'the field values come back');
    assert.ok(Object.values(extracted.confidence).every((c) => c !== null), 'each with its confidence');
    assert.equal(extracted.alsoServes, 'IC-DOC-06');
    assert.equal(extracted.decidedBy, 'PRD-DOC-005', 'DOC-005 decides Match or Mismatch');
    // an unreadable file
    const service = mockRegistry['Ai.DocumentService'];
    const original = service.extractAsync;
    service.extractAsync = async () => ({ status: 'extracted', fields: { fullName: { value: '', confidence: 0 } } });
    const unreadable = await reader.fn({
      operation: 'Extract', documentType: 'NationalId', fileName: 'smudged.png', storeId: 1,
    });
    assert.equal(unreadable.unreadable, true, JSON.stringify(unreadable).slice(0, 250));
    assert.deepEqual(unreadable.fields, {});
    service.extractAsync = original;
    // an unavailable service
    setMockHealth('Ai.DocumentService', 'failing');
    const unavailable = await reader.fn({
      operation: 'Extract', documentType: 'NationalId', fileName: 'id.png', storeId: 1,
    });
    assert.equal(unavailable.serviceUnavailable, true, JSON.stringify(unavailable).slice(0, 250));
    setMockHealth('Ai.DocumentService', 'healthy');
  });
});

/* ====================================================== PRD-AI-006 ==================== */

describe('PRD-AI-006 ML fraud detection', () => {
  test('AC-AI-006-01-01', async () => {
    // "the fraud-scoring service is configured (not named) and a PAY-018 rule of type model score
    //  is active (its threshold and action are held on the PAY-018 rule), when PAY-018 requests a
    //  score for a payment through IC-AI-03 Score, then AI-006 returns the score, the model version
    //  and the main reasons and stores them as a ModelResult; PAY stores FraudScore and
    //  FraudModelVersion on the transaction; AI applies no threshold and writes no flag"
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const transaction = await repository('PaymentTransaction').insertAsync({
      customerId: buyer.id, status: 'Pending', amount: 777, currency: 'MWK', createdOnUtc: now(), storeId: 1,
    });
    const [ml] = providers('IC-AI-03');
    assert.ok(ml, 'IC-AI-03 is registered');
    assert.equal(ml.featurePerOperation.Score, 'PRD-AI-006');
    const scored = await ml.fn({
      operation: 'Score', transactionId: transaction.id, amount: 777, gateways: mockRegistry, storeId: 1,
    });
    assert.equal(typeof scored.score, 'number', JSON.stringify(scored).slice(0, 300));
    assert.ok(scored.modelVersion, 'the model version');
    assert.ok(scored.reasons.length > 0, 'and the main reasons');
    assert.equal(scored.thresholdApplied, false, 'AI applies no threshold');
    assert.equal(scored.flagWritten, false, 'and writes no flag');
    assert.equal(scored.thresholdOwner, 'PRD-PAY-018');
    assert.equal(scored.rule, 'BR-AI-011');
    const results = await modelResultsAsync({ model: 'fraud' });
    const stored = results.find((r) => Number(r.entityId) === Number(transaction.id));
    assert.ok(stored, 'a ModelResult is stored');
    assert.equal(stored.modelVersion, scored.modelVersion);
    assert.deepEqual(stored.reasons, scored.reasons);
    const flags = await repository('RiskFlag')
      .getAllAsync((f) => Number(f.transactionId ?? 0) === Number(transaction.id));
    assert.deepEqual(flags, [], 'AI wrote no RiskFlag');
    // and PAY-018, asked through its own rule, writes the flag and stores the score
    const {
      saveRuleAsync: saveRiskRuleAsync, setRuleActiveAsync: setRiskRuleActiveAsync,
      riskValidatorAsync, recordPlacementFlagsAsync, clearPendingFlags, RULE_TYPE, RULE_ACTION,
    } = await import('../../packages/server/src/plugins/product-pay/services/risk.js');
    const rule = await saveRiskRuleAsync({
      name: 'Model score above 0 (AI test)',
      type: RULE_TYPE.modelScore,
      action: RULE_ACTION.flag,
      threshold: 0,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const verdict = await riskValidatorAsync({ storeId: 1, customer: buyer });
      assert.equal(verdict.ok, true, 'a flag rule does not block the payment');
      const order = await repository('Order').insertAsync({
        orderNumber: `AI-RISK-${Date.now().toString(36)}`, customerId: buyer.id, total: 777, storeId: 1, placedOnUtc: now(),
      });
      const written = await recordPlacementFlagsAsync({
        order, flagsToWrite: verdict.flagsToWrite, storeId: 1,
      });
      const flag = (written.flags ?? []).find((f) => f.ruleType === RULE_TYPE.modelScore);
      assert.ok(flag, JSON.stringify(written).slice(0, 300));
      assert.equal(flag.modelVersion, scored.modelVersion, 'PAY stores the model version');
      assert.ok(typeof flag.score === 'number', 'and the score');
    } finally {
      await setRiskRuleActiveAsync({ id: rule.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-AI-006-01-02', async () => {
    // "the scoring service does not answer within the IC-AI-03 timeout (setting, default not
    //  stated), when a payment is initiated, then IC-AI-03 Score returns Unavailable and the
    //  missing score is logged; PAY-018 then does not fire the model-score rule, evaluates the
    //  other rules and the payment continues"
    await saveSettingAsync('aisettings.mlservicetimeoutseconds', null, 0);
    setMockHealth('Ai.MlService', 'failing');
    const unavailable = await scoreAsync({
      transactionId: null, amount: 100, gateways: mockRegistry, storeId: 1,
    });
    assert.equal(unavailable.unavailable, true, JSON.stringify(unavailable).slice(0, 250));
    assert.equal(unavailable.score, null);
    assert.equal(unavailable.logged, true, 'the missing score is logged');
    assert.equal(unavailable.thresholdApplied, false);
    const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-AI-006');
    assert.ok(logs.length > 0);
    // PAY-018 goes on without it
    const {
      saveRuleAsync: saveRiskRuleAsync, setRuleActiveAsync: setRiskRuleActiveAsync,
      riskValidatorAsync, RULE_TYPE, RULE_ACTION,
    } = await import('../../packages/server/src/plugins/product-pay/services/risk.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const scoreRule = await saveRiskRuleAsync({
      name: 'Model score above 0.5 (AI test)',
      type: RULE_TYPE.modelScore,
      action: RULE_ACTION.block,
      threshold: 0.5,
      actor: 'risk@example.com',
      storeId: 1,
    });
    const otherRule = await saveRiskRuleAsync({
      name: 'Velocity that does not fire (AI test)',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.block,
      threshold: 99,
      windowMinutes: 60,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const verdict = await riskValidatorAsync({ storeId: 1, customer: buyer });
      assert.equal(verdict.ok, true, 'the payment continues');
      assert.ok(verdict.rulesEvaluated >= 2, 'every other active rule was evaluated');
    } finally {
      await setRiskRuleActiveAsync({ id: scoreRule.rule.id, isActive: false, storeId: 1 });
      await setRiskRuleActiveAsync({ id: otherRule.rule.id, isActive: false, storeId: 1 });
      setMockHealth('Ai.MlService', 'healthy');
    }
    // the timeout itself is a setting with no stated default
    const keys = await api.get('/api/ai/keys');
    const entry = keys.keys.find((k) => k.key === 'aisettings.mlservicetimeoutseconds');
    assert.equal(entry.notStatedInSource, true);
    assert.equal(entry.default, null);
  });
});

/* ====================================================== PRD-AI-007 ==================== */

describe('PRD-AI-007 ML recommendations', () => {
  test('AC-AI-007-01-01', async () => {
    setMockHealth('Ai.MlService', 'healthy');
    // "the recommendation service is configured (not named), when SRC-009 asks for suggestions for
    //  a customer and a surface through IC-AI-03 Recommend, then AI-007 returns the ranked product
    //  ids with the model version and stores a ModelResult; AI applies no product filter of its
    //  own: SRC-009 removes products that are not eligible under BR-SRC-050 before display"
    const ranked = await recommendAsync({
      key: 'pseudo-key-1',
      surface: 'product page',
      candidateIds: [11, 22, 33],
      gateways: mockRegistry,
      storeId: 1,
    });
    assert.deepEqual(ranked.productIds, [11, 22, 33], JSON.stringify(ranked).slice(0, 250));
    assert.ok(ranked.modelVersion, 'with the model version');
    assert.equal(ranked.eligibilityFilterApplied, false, 'AI filters nothing');
    assert.equal(ranked.eligibilityOwner, 'PRD-SRC-009');
    assert.equal(ranked.contract, 'IC-AI-03');
    const results = await modelResultsAsync({ model: 'recommendation' });
    assert.ok(results.some((r) => r.pseudonymousKey === 'pseudo-key-1'), 'a ModelResult is stored');
  });

  test('AC-AI-007-01-02', async () => {
    setMockHealth('Ai.MlService', 'healthy');
    // "the AI pack is installed and the recommendation service is configured, when the AI-007
    //  plugin starts, then it registers itself as the SRC-009 recommendation provider (IC-SRC-04)
    //  and maps Recommend, SendEvents and DeleteSubjectData to IC-AI-03; when it is uninstalled or
    //  disabled SRC-009 uses its own fallback (AI-007 specifies no fallback of its own)"
    await saveSettingAsync('productfeature.prd-ai-007', false, 0);
    const whenOff = await registerRecommendationProviderAsync({ gateways: mockRegistry, storeId: 1 });
    assert.equal(whenOff.registered, false, JSON.stringify(whenOff).slice(0, 250));
    assert.match(whenOff.srcFallback, /PRD-SRC-009 uses its own fallback/);
    assert.equal(whenOff.aiSpecifiesNoFallback, true);
    await saveSettingAsync('productfeature.prd-ai-007', true, 0);
    const registered = await registerRecommendationProviderAsync({ gateways: mockRegistry, storeId: 1 });
    assert.equal(registered.registered, true, JSON.stringify(registered).slice(0, 250));
    assert.equal(registered.contract, 'IC-SRC-04');
    assert.equal(registered.mappedTo, 'IC-AI-03');
    assert.deepEqual(registered.operations, ['Recommend', 'SendEvents', 'DeleteSubjectData']);
    const [provider] = providers('IC-SRC-04');
    assert.ok(provider, 'SRC-009 now has a provider');
    assert.equal(provider.feature, 'PRD-AI-007');
    const answer = await provider.fn({
      operation: 'Recommend', key: 'pseudo-key-2', surface: 'cart', candidateIds: [5], gateways: mockRegistry, storeId: 1,
    });
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 250));
    assert.deepEqual(answer.productIds, [5]);
  });

  test('AC-AI-007-01-03', async () => {
    setMockHealth('Ai.MlService', 'healthy');
    // "the shopper has given personalisation consent, which SRC-009 checks, when SRC-009 passes
    //  view, add-to-cart and purchase events through IC-AI-03 SendEvents with a pseudonymous
    //  customer key, then AI-007 forwards them to the recommendation service with that key only;
    //  no name, contact or address is sent"
    const sent = await sendEventsAsync({
      key: 'pseudo-key-3',
      events: [
        {
          kind: 'view', productId: 11, at: now(), customerEmail: 'buyer@example.com', customerName: 'A Buyer',
        },
        { kind: 'add to cart', productId: 22, at: now() },
        { kind: 'purchase', productId: 33, at: now() },
      ],
      gateways: mockRegistry,
      storeId: 1,
    });
    assert.equal(sent.forwarded, 3, JSON.stringify(sent).slice(0, 250));
    assert.deepEqual(sent.sentFields, ['kind', 'productId', 'at'], 'only the event itself');
    assert.equal(sent.personalDataSent, false, 'no name, contact or address');
    assert.equal(sent.pseudonymousKeyOnly, true);
    assert.equal(sent.rule, 'BR-AI-005');
    // what reached the service carries no personal field
    const calls = (await api.get('/api/mocks/calls?systemName=Ai.MlService')).calls
      ?? await api.get('/api/mocks/calls');
    const call = (Array.isArray(calls) ? calls : [])
      .filter((c) => c.systemName === 'Ai.MlService' && c.operation === 'SendEvents').pop();
    if (call) {
      assert.equal(JSON.stringify(call.request).includes('buyer@example.com'), false,
        'the e-mail address never left the platform');
      assert.equal(JSON.stringify(call.request).includes('A Buyer'), false);
    }
  });

  test('AC-AI-007-01-04', async () => {
    setMockHealth('Ai.MlService', 'healthy');
    // "the shopper withdraws consent, when SRC-009 calls IC-AI-03 DeleteSubjectData with the
    //  pseudonymous key, then AI-007 sends the deletion request to the service and records the
    //  request time and the service answer; later events for that key are not forwarded until
    //  consent is given again"
    const deleted = await deleteSubjectDataAsync({
      key: 'pseudo-key-3', gateways: mockRegistry, storeId: 1,
    });
    assert.equal(deleted.ok, true, JSON.stringify(deleted).slice(0, 250));
    assert.ok(deleted.requestedAt, 'the request time is recorded');
    assert.equal(deleted.serviceAnswer, 'deletion requested', 'and the service answer');
    assert.equal(deleted.laterEventsForwarded, false);
    const later = await sendEventsAsync({
      key: 'pseudo-key-3', events: [{ kind: 'view', productId: 44 }], gateways: mockRegistry, storeId: 1,
    });
    assert.equal(later.forwarded, 0, 'later events are not forwarded');
    assert.equal(later.stoppedByDeletion, true);
    // until consent is given again
    const again = await consentGivenAgainAsync({ key: 'pseudo-key-3' });
    assert.equal(again.ok, true);
    const resumed = await sendEventsAsync({
      key: 'pseudo-key-3', events: [{ kind: 'view', productId: 55 }], gateways: mockRegistry, storeId: 1,
    });
    assert.equal(resumed.forwarded, 1, 'and then they are');
  });
});

/* ====================================================== PRD-AI-008 ==================== */

describe('PRD-AI-008 forecasting and image inspection', () => {
  test('AC-AI-008-01-01', async () => {
    setMockHealth('Ai.MlService', 'healthy');
    // "the forecasting service is configured (not named) and receives order history, when a
    //  forecast run completes, then forecasts by category, region and period are stored with the
    //  run date and shown in reports; they change no stock or order"
    const refused = await api.post('/api/ai/models/forecast', {}, SESSIONS.buyer);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Governance.CreateEditDelete');
    const history = [
      { category: 'Tea', region: 'Southern', period: '2026-10', quantity: 100 },
      { category: 'Tea', region: 'Northern', period: '2026-10', quantity: 40 },
    ];
    const stockBefore = await repository('ProductWarehouseInventory').getAllAsync(() => true);
    const ordersBefore = (await repository('Order').getAllAsync(() => true)).length;
    const run = await runForecastAsync({ history, gateways: mockRegistry, storeId: 1 });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 300));
    assert.equal(run.forecasts.length, 2);
    assert.ok(run.runOnUtc, 'with the run date');
    assert.ok(run.modelVersion);
    assert.equal(run.stockChanged, false, 'they change no stock');
    assert.equal(run.ordersChanged, false, 'and no order');
    assert.equal(run.shownInReports, true);
    const rows = await forecastsAsync({ period: '2026-10' });
    assert.equal(rows.length >= 2, true, JSON.stringify(rows).slice(0, 250));
    assert.ok(rows.every((r) => r.category && r.period && r.runOnUtc));
    const stockAfter = await repository('ProductWarehouseInventory').getAllAsync(() => true);
    assert.equal(JSON.stringify(stockAfter), JSON.stringify(stockBefore), 'stock is untouched');
    assert.equal((await repository('Order').getAllAsync(() => true)).length, ordersBefore);
    const listed = await api.get('/api/ai/models/forecasts?period=2026-10');
    assert.ok(listed.length >= 2, 'and the reports show them');
  });

  test('AC-AI-008-02-01', async () => {
    setMockHealth('Ai.MlService', 'healthy');
    // "the inspection service is configured (not named), when a product photo is submitted, then
    //  detected defects are stored with the photo and confidence; a staff member confirms or
    //  rejects each finding"
    const picture = await repository('Picture').insertAsync({
      entityName: 'Product', fileName: 'damaged.jpg', mimeType: 'image/jpeg', createdOnUtc: now(),
    });
    const inspected = await inspectPhotoAsync({
      pictureId: picture.id, gateways: mockRegistry, storeId: 1,
    });
    assert.equal(inspected.ok, true, JSON.stringify(inspected).slice(0, 300));
    assert.equal(inspected.storedWithThePhoto, true);
    assert.ok(inspected.findings.length > 0, 'the defects are stored');
    assert.ok(inspected.findings.every((f) => f.confidence !== undefined), 'with their confidence');
    assert.ok(inspected.findings.every((f) => f.decision === null), 'and nothing is decided yet');
    assert.equal(inspected.eachFindingNeedsAPerson, true);
    assert.equal(inspected.rule, 'BR-AI-002');
    const refused = await decideFindingAsync({
      inspectionId: inspected.inspection.id,
      defect: inspected.findings[0].defect,
      confirmed: true,
      customer: await api.actorAsync(SESSIONS.buyer),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'AI.Core.Assist.Use');
    const confirmed = await decideFindingAsync({
      inspectionId: inspected.inspection.id,
      defect: inspected.findings[0].defect,
      confirmed: true,
      customer: admin,
    });
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed).slice(0, 250));
    assert.equal(confirmed.findings[0].decision, 'confirmed');
    assert.equal(confirmed.findings[0].decidedBy, admin.email);
    assert.deepEqual(confirmed.undecided, [inspected.findings[1].defect],
      'each finding is decided on its own');
    const rejected = await decideFindingAsync({
      inspectionId: inspected.inspection.id,
      defect: inspected.findings[1].defect,
      confirmed: false,
      customer: admin,
    });
    assert.equal(rejected.findings[1].decision, 'rejected');
    assert.deepEqual(rejected.undecided, []);
  });
});
