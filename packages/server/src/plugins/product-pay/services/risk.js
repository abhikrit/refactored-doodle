// PAY-018 payment and order risk controls: rules a client writes against behaviour, the flags
// they raise, the checkout they block, and the review queue fraud staff work from.
//
// BR-PAY-090: a rule has a type (velocity, device, model score from AI-006, other), an action
// (Flag or Block; a Flag may also ask ORD-010 for a hold), a threshold and an on/off state.
// Block is evaluated before payment as a CHK placement validator (IC-PAY-03). Every firing
// raises Risk.Flagged; every change is audited and, once PLT-004 exists, approved first.
//
// What PAY does not own: the SEL-013 block, watch and allow lists. PAY-018 enforces an entry of
// type Block with scope checkout at checkout, and keeps no copy of the list (AC-PAY-018-03-02).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';

const ruleRepo = () => repository('RiskRule');
const flagRepo = () => repository('RiskFlag');

export const RULE_TYPE = {
  velocity: 'velocity', device: 'device', modelScore: 'model score', other: 'other',
};
export const RULE_ACTION = { flag: 'Flag', block: 'Block' };
export const FLAG_SUBJECT = { customer: 'customer', transaction: 'transaction' };

/**
 * AC-PAY-018-02-02 is held by WF-ENG: until PLT-004 exists a change takes effect when it is
 * saved by a user holding the risk-rule permission, the previous version is kept so it can be
 * restored, and old and new values are audited.
 */
export const CONTROLLED_CONFIGURATION = {
  type: 'RiskRule',
  registeredWith: 'PRD-PLT-004 (IC-PLT-03)',
  decision: 'WF-ENG',
  label: 'Prototype default - decision WF-ENG pending',
  untilThen: 'the change takes effect when it is saved, the previous version is kept, and the change is audited',
};

/** AC-PAY-018-01-04: the hold PAY asks ORD-010 for. The PRD numbers no contract for the ask. */
export const ORD_HOLD_CONTRACT = 'PRD-ORD-010.CreateHold';

export function registerHoldProvider({ feature, name, fn }) {
  return registerProvider(ORD_HOLD_CONTRACT, { area: 'ORD', feature, name, fn });
}

/* ================================================= the rules and their audit ========== */

export async function saveRuleAsync({
  id = null, name, type = RULE_TYPE.velocity, action = RULE_ACTION.flag, threshold = null,
  windowMinutes = null, holdOrder = false, isActive = true, actor = 'risk', storeId = 1,
}) {
  if (!Object.values(RULE_TYPE).includes(type)) {
    return { ok: false, message: `${type} is not a risk rule type (BR-PAY-090)` };
  }
  if (!Object.values(RULE_ACTION).includes(action)) {
    return { ok: false, message: `${action} is not a rule action; a rule flags or blocks` };
  }
  if (holdOrder === true && action !== RULE_ACTION.flag) {
    return { ok: false, message: 'only a rule that flags may also ask for a hold (BR-PAY-090)' };
  }
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const row = {
    name,
    type,
    action,
    threshold: threshold === null ? null : Number(threshold),
    windowMinutes: windowMinutes === null ? null : Number(windowMinutes),
    holdOrder: holdOrder === true,
    isActive: isActive !== false,
    storeId: Number(storeId),
    version: existing ? Number(existing.version ?? 1) + 1 : 1,
  };
  // the previous version is kept so it can be restored while PLT-004 is held by WF-ENG
  if (existing) {
    await repository('RiskRuleVersion').insertAsync({
      ruleId: existing.id,
      version: existing.version ?? 1,
      snapshot: {
        name: existing.name,
        type: existing.type,
        action: existing.action,
        threshold: existing.threshold,
        windowMinutes: existing.windowMinutes,
        holdOrder: existing.holdOrder,
        isActive: existing.isActive,
      },
      replacedOnUtc: new Date().toISOString(),
    });
  }
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: new Date().toISOString() });

  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-018',
    entity: 'RiskRule',
    entityId: saved.id,
    actor,
    storeId,
    before: existing
      ? {
        name: existing.name, type: existing.type, action: existing.action, threshold: existing.threshold, isActive: existing.isActive,
      }
      : null,
    after: {
      name: saved.name, type: saved.type, action: saved.action, threshold: saved.threshold, isActive: saved.isActive,
    },
    note: existing ? 'a risk rule was changed' : 'a risk rule was created',
  });
  return {
    ok: true,
    rule: saved,
    version: saved.version,
    previousVersionKept: Boolean(existing),
    controlledConfiguration: CONTROLLED_CONFIGURATION,
  };
}

export async function setRuleActiveAsync({
  id, isActive, actor = 'risk', storeId = 1,
}) {
  const rule = await ruleRepo().getByIdAsync(Number(id));
  if (!rule) return { ok: false, message: 'no such risk rule' };
  return saveRuleAsync({
    id: rule.id,
    name: rule.name,
    type: rule.type,
    action: rule.action,
    threshold: rule.threshold,
    windowMinutes: rule.windowMinutes,
    holdOrder: rule.holdOrder,
    isActive: isActive === true,
    actor,
    storeId,
  });
}

export async function restoreVersionAsync({ ruleId, version, actor = 'risk', storeId = 1 }) {
  const kept = await repository('RiskRuleVersion').getOneAsync(
    (v) => Number(v.ruleId) === Number(ruleId) && Number(v.version) === Number(version),
  );
  if (!kept) return { ok: false, message: 'that version was not kept' };
  return saveRuleAsync({
    id: ruleId, ...kept.snapshot, actor, storeId,
  });
}

export async function rulesAsync({ storeId = 1, onlyActive = false } = {}) {
  const rows = await ruleRepo().getAllAsync((r) => Number(r.storeId ?? 1) === Number(storeId));
  return rows
    .filter((r) => (onlyActive ? r.isActive !== false : true))
    .slice()
    .reverse();
}

/* ======================================================= the flags and the queue ======= */

async function raiseFlagAsync({
  rule, subjectType, subjectId, transactionId = null, orderNumber = null, score = null,
  modelVersion = null, reasons = [], storeId = 1,
}) {
  const flag = await flagRepo().insertAsync({
    ruleId: rule.id,
    ruleName: rule.name,
    ruleType: rule.type,
    action: rule.action,
    subjectType,
    subjectId: String(subjectId),
    transactionId,
    orderNumber,
    score,
    modelVersion,
    reasons,
    status: 'Open',
    storeId,
    createdOnUtc: new Date().toISOString(),
  });
  // AC-PAY-018-01-06: the module event; the CRM-010 consumer only enqueues, and SEC-005 exports
  // RiskFlag rows with its own scheduled task rather than as an event consumer
  await publishAsync('Risk.Flagged', {
    flagId: flag.id,
    subjectType,
    subjectId: String(subjectId),
    rule: { id: rule.id, name: rule.name, type: rule.type, action: rule.action },
    consumersOnlyEnqueue: true,
  });
  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-018',
    entity: 'RiskFlag',
    entityId: flag.id,
    actor: 'system',
    storeId,
    after: {
      rule: rule.name, subjectType, subjectId: String(subjectId), action: rule.action,
    },
    note: `risk rule ${rule.name} fired`,
  });
  return flag;
}

export async function flagsAsync({ storeId = 1, status = null } = {}) {
  const rows = await flagRepo().getAllAsync((f) => Number(f.storeId ?? 1) === Number(storeId));
  return rows
    .filter((f) => (status === null ? true : f.status === status))
    .slice()
    .reverse();
}

export async function reviewFlagAsync({
  flagId, decision = 'cleared', note = null, actor = 'risk', storeId = 1,
}) {
  const flag = await flagRepo().getByIdAsync(Number(flagId));
  if (!flag) return { ok: false, message: 'no such risk flag' };
  const saved = await flagRepo().updateAsync({
    ...flag,
    status: decision === 'confirmed' ? 'Confirmed' : 'Cleared',
    reviewNote: note,
    reviewedBy: actor,
    reviewedOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-018',
    entity: 'RiskFlag',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: flag.status },
    after: { status: saved.status },
    note: note ?? 'a risk flag was reviewed',
  });
  return { ok: true, flag: saved };
}

/* ========================================================== the rules themselves ======= */

/** AC-PAY-018-01-01: more than N payment attempts per M minutes, by this customer. */
async function velocityHitAsync({ rule, customer, now }) {
  if (!customer) return null;
  const windowMs = Number(rule.windowMinutes ?? 0) * 60000;
  const since = now - (windowMs || 0);
  const attempts = await repository('PaymentTransaction').getAllAsync(
    (t) => Number(t.customerId ?? 0) === Number(customer.id)
      && Date.parse(t.createdOnUtc ?? 0) >= since,
  );
  return attempts.length > Number(rule.threshold ?? 0)
    ? { attempts: attempts.length, windowMinutes: rule.windowMinutes, threshold: rule.threshold }
    : null;
}

/** AC-PAY-018-01-02: more accounts than allowed on one device identifier. */
async function deviceHitAsync({ rule, deviceId }) {
  if (!deviceId) return null;
  const sessions = await repository('DeviceSighting').getAllAsync(
    (d) => String(d.deviceId) === String(deviceId),
  );
  const accounts = [...new Set(sessions.map((d) => Number(d.customerId)).filter(Boolean))];
  return accounts.length > Number(rule.threshold ?? 0)
    ? { accounts, accountsSeen: accounts.length, threshold: rule.threshold }
    : null;
}

/**
 * AC-PAY-018-01-05 and 01-07: the AI-006 fraud score. The threshold lives only on this rule. If
 * the scoring service does not answer in time the rule does not fire, every other rule is
 * evaluated as usual, the payment continues and the missing score is logged.
 */
async function modelScoreHitAsync({
  rule, customer, transactionId, storeId,
}) {
  // AC-AI-006-01-01 and AC-PAY-018-01-07: PAY-018 asks for the score through IC-AI-03 Score,
  // which PRD-AI-006 registers. PAY owns the threshold, the flag and the block (BR-PAY-090).
  const scorer = providers('IC-AI-03')[0] ?? null;
  if (!scorer) {
    await repository('Log').insertAsync({
      level: 'Information',
      shortMessage: 'No fraud-scoring service answered, so the model-score rule did not fire',
      fullMessage: `rule ${rule.name}: no IC-AI-03 provider is registered, so PRD-AI-006 produced no score; every other active rule was evaluated (AC-PAY-018-01-07)`,
      feature: 'PRD-PAY-018',
      createdOnUtc: new Date().toISOString(),
    });
    return { skipped: true };
  }
  let answer = null;
  try {
    answer = await scorer.fn({
      operation: 'Score', customer, transactionId, amount: rule.amount ?? null, storeId,
    });
  } catch {
    answer = null;
  }
  if (!answer || answer.timedOut === true || answer.unavailable === true
    || answer.score === undefined || answer.score === null) {
    await repository('Log').insertAsync({
      level: 'Information',
      shortMessage: 'The fraud-scoring service did not answer in time',
      fullMessage: `rule ${rule.name}: no score, so the rule did not fire and the payment continued (AC-AI-006-01-02)`,
      feature: 'PRD-PAY-018',
      createdOnUtc: new Date().toISOString(),
    });
    return { skipped: true, timedOut: true };
  }
  return Number(answer.score) > Number(rule.threshold ?? 0)
    ? {
      score: Number(answer.score),
      modelVersion: answer.modelVersion ?? null,
      reasons: answer.reasons ?? [],
      threshold: rule.threshold,
    }
    : null;
}

/* ============================== AC-PAY-018-03-01 / 03-02 the account restriction ======= */

/**
 * The SEL-013 list, read where it lives. An entry of type Block with scope checkout or all, and
 * Active, is an account restriction; PAY keeps no copy.
 */
export async function restrictionForAsync({
  customer = null, email = null, phone = null, ipAddress = null, deviceId = null,
}) {
  // SEL-013 owns the lists, so PAY asks it rather than reading its table (AC-SEL-013-02-01)
  const { matchAsync, SCOPE } = await import('../../product-sel/services/lists.js');
  const verdict = await matchAsync({
    customerId: customer?.id ?? null,
    email: email ?? customer?.email ?? null,
    phone: phone ?? customer?.phone ?? null,
    ipAddress,
    deviceId,
    scope: SCOPE.checkout,
  });
  return verdict.blocked
    ? {
      restricted: true,
      entryId: verdict.blockEntry.id,
      owner: 'PRD-SEL-013',
      payKeepsNoCopy: true,
      messageKey: 'Pay.CheckoutRestricted',
      message: resource('Pay.CheckoutRestricted'),
      reasonShownToShopper: false,
    }
    : { restricted: false, owner: 'PRD-SEL-013', payKeepsNoCopy: true, watched: verdict.watch };
}

/* ====================================== IC-PAY-03: the risk placement validator ======== */

/**
 * A Flag rule lets placement continue and the flag is written after the order exists, so the
 * validator leaves what it found for the Confirm phase of the same checkout.
 */
const pendingFlags = new Map();
const flagKey = (customer, session) => `risk-${customer?.id ?? session?.sessionId ?? 'guest'}`;

export function rememberFlags(key, flags) {
  if (!flags.length) pendingFlags.delete(key);
  else pendingFlags.set(key, flags);
  return { remembered: flags.length };
}

export function takeFlags(key) {
  const flags = pendingFlags.get(key) ?? [];
  pendingFlags.delete(key);
  return flags;
}

export function clearPendingFlags() { pendingFlags.clear(); }

/**
 * AC-PAY-018-01-03: every active rule is evaluated before payment. A Block rule stops placement
 * with Pay.CheckoutRestricted and no order is placed; a Flag rule lets placement continue and
 * the flag is written after the order exists.
 */
export async function riskValidatorAsync({
  storeId = 1, customer = null, deviceId = null, ipAddress = null, paymentMethodSystemName = null,
  cart = [], total = null, session = null,
}) {
  // the SEL-013 restriction first: it blocks the checkout whatever the rules say
  const restriction = await restrictionForAsync({
    customer, ipAddress, deviceId: deviceId ?? session?.deviceId ?? null,
  });
  if (restriction.restricted) {
    return {
      ok: false,
      check: 'fraud signals',
      messageKey: 'Pay.CheckoutRestricted',
      message: restriction.message,
      restriction,
      citation: 'AC-PAY-018-03-01 / AC-PAY-018-03-02',
    };
  }

  const rules = await rulesAsync({ storeId, onlyActive: true });
  const now = Date.now();
  const hits = [];
  for (const rule of rules) {
    let hit = null;
    if (rule.type === RULE_TYPE.velocity) hit = await velocityHitAsync({ rule, customer, now });
    else if (rule.type === RULE_TYPE.device) {
      hit = await deviceHitAsync({ rule, deviceId: deviceId ?? session?.deviceId ?? null });
    } else if (rule.type === RULE_TYPE.modelScore) {
      const answer = await modelScoreHitAsync({
        rule, customer, transactionId: null, storeId,
      });
      hit = answer?.skipped ? null : answer;
    }
    if (hit) hits.push({ rule, hit });
  }

  const blocking = hits.find(({ rule }) => rule.action === RULE_ACTION.block) ?? null;
  if (blocking) {
    await raiseFlagAsync({
      rule: blocking.rule,
      subjectType: FLAG_SUBJECT.customer,
      subjectId: customer?.id ?? session?.sessionId ?? 'guest',
      score: blocking.hit.score ?? null,
      modelVersion: blocking.hit.modelVersion ?? null,
      reasons: blocking.hit.reasons ?? [],
      storeId,
    });
    return {
      ok: false,
      check: 'fraud signals',
      messageKey: 'Pay.CheckoutRestricted',
      message: resource('Pay.CheckoutRestricted'),
      blockedBy: { rule: blocking.rule.name, type: blocking.rule.type, ...blocking.hit },
      citation: 'AC-PAY-018-01-03 / BR-PAY-090',
    };
  }

  // the flags are written after the order exists, so they carry the order
  const flagsToWrite = hits.map(({ rule, hit }) => ({ ruleId: rule.id, hit }));
  rememberFlags(flagKey(customer, session), flagsToWrite);
  return {
    ok: true,
    flagsToWrite,
    rulesEvaluated: rules.length,
  };
}

/** The Confirm participant's half: the flags of this checkout, written against the order. */
export async function writeRememberedFlagsAsync({ order, customer = null, session = null, storeId = 1 }) {
  const key = flagKey(customer ?? (order.customerId ? { id: order.customerId } : null), session);
  const flags = takeFlags(key);
  if (!flags.length) return { ok: true, flags: [], holds: [] };
  return recordPlacementFlagsAsync({ order, flagsToWrite: flags, storeId });
}

/**
 * The flags a Flag rule leaves after placement, and the ORD-010 hold a rule may ask for
 * (AC-PAY-018-01-04).
 */
export async function recordPlacementFlagsAsync({
  order, flagsToWrite = [], storeId = 1,
}) {
  const written = [];
  const holds = [];
  for (const entry of flagsToWrite) {
    const rule = await ruleRepo().getByIdAsync(Number(entry.ruleId));
    if (!rule) continue;
    const flag = await raiseFlagAsync({
      rule,
      subjectType: FLAG_SUBJECT.transaction,
      subjectId: order.orderNumber,
      orderNumber: order.orderNumber,
      score: entry.hit?.score ?? null,
      modelVersion: entry.hit?.modelVersion ?? null,
      reasons: entry.hit?.reasons ?? [],
      storeId,
    });
    written.push(flag);
    if (rule.holdOrder === true) {
      const holders = providers(ORD_HOLD_CONTRACT);
      const reason = `risk rule ${rule.name}`;
      if (!holders.length) {
        await repository('Log').insertAsync({
          level: 'Warning',
          shortMessage: 'No hold service answered the risk rule',
          fullMessage: `the rule ${rule.name} asked for a hold on ${order.orderNumber}; ORD-010 owns holds and is not installed`,
          feature: 'PRD-PAY-018',
          createdOnUtc: new Date().toISOString(),
        });
        holds.push({ asked: true, placed: false, owner: 'PRD-ORD-010', reason });
        continue;
      }
      for (const holder of holders) {
        const result = await holder.fn({
          order, reason, source: 'risk rule', storeId,
        });
        holds.push({
          asked: true,
          placed: result?.ok !== false,
          owner: 'PRD-ORD-010',
          reason,
          blocksShipmentThrough: 'the ORD-010 shipment guard (IC-ORD-11)',
          hold: result?.hold ?? null,
        });
      }
    }
  }
  return { ok: true, flags: written, holds };
}

/** Registers the PAY risk validator with the CHK-003 placement host (IC-PAY-03 = IC-CHK-02). */
export function registerRiskValidator() {
  return registerProvider('IC-CHK-02', {
    area: 'PAY',
    feature: 'PRD-PAY-018',
    name: 'payment and order risk controls (BR-PAY-090)',
    order: 20,
    fn: riskValidatorAsync,
  });
}

export async function riskViewAsync({ storeId = 1 } = {}) {
  return {
    rules: await rulesAsync({ storeId }),
    flags: await flagsAsync({ storeId }),
    types: Object.values(RULE_TYPE),
    actions: Object.values(RULE_ACTION),
    controlledConfiguration: CONTROLLED_CONFIGURATION,
    listOwner: 'PRD-SEL-013 (PAY keeps no copy of the block list)',
    scoringService: providers('IC-AI-03').length ? 'registered' : 'not registered (PRD-AI-006, IC-AI-03)',
  };
}
