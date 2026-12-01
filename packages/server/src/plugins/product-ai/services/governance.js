// PRD-AI-010 AI governance: the disclosure, the AI use log, the AI use register and the bias
// reports, plus the one place every other AI feature asks whether it is on for a store.
//
// BR-AI-010: every conversation starts with the disclosure and every AI-generated item shown to a
// customer carries the label.
// BR-AI-011: every model that scores or ranks people stores its version and its main reasons per
// result and has a bias-report link per monitoring period in the register.
// BR-AI-005: what may be sent to a provider is what the register entry allows and what the
// country profile (SEC-012) permits.
// BR-AI-006: an AI widget, routing or scheduled task acts for a store only where IC-PLT-02
// IsEnabled says the feature is on.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';

const now = () => new Date().toISOString();
const logRepo = () => repository('AiUseLog');
const registerRepo = () => repository('AiUseRegister');
const biasRepo = () => repository('AiBiasReport');

export const GOVERNANCE_VIEW = 'AI.Core.Governance.View';
export const GOVERNANCE_MANAGE = 'AI.Core.Governance.CreateEditDelete';

export const denied = (permission) => ({
  ok: false, denied: true, permission, nothingChanged: true, nothingSaved: true,
});

/** The AI features that score or rank people, which BR-AI-011 asks for a bias report. */
export const SCORING_FEATURES = ['PRD-AI-006', 'PRD-AI-007'];

/**
 * BR-AI-006: is this AI feature on for the store? The answer is PLT-022's, read through IC-PLT-02;
 * AI keeps no feature state of its own.
 */
export async function featureEnabledAsync(featureId, storeId = 1) {
  const [plt] = providers('IC-PLT-02');
  if (plt?.fn) {
    const answer = await plt.fn({ operation: 'IsEnabled', featureId, storeId })
      .catch(() => null);
    if (answer && answer.enabled !== undefined) return answer.enabled === true;
  }
  return await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, storeId, false) === true;
}

/* ======================================================= the AI use log ============== */

export const aiUseLogAsync = ({ feature = null, entityName = null } = {}) => logRepo()
  .getAllAsync((l) => (feature === null || l.feature === feature)
    && (entityName === null || l.entityName === entityName));

/**
 * AC-AI-010-01-02 (AUD-AI-003): content generated or translated by AI and accepted by a person is
 * recorded with feature, user, entity, provider and time. Every AI feature calls this when a
 * person accepts its output - nothing records itself when it is only generated.
 */
export async function logAiUseAsync({
  feature, user = null, entityName = null, entityId = null, provider = null, model = null,
  storeId = 1,
}) {
  const row = await logRepo().insertAsync({
    feature,
    userId: user?.id ?? null,
    userEmail: user?.email ?? null,
    entityName,
    entityId: entityId === null || entityId === undefined ? null : Number(entityId),
    provider,
    model,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-AI-003',
    area: 'AI',
    feature,
    entity: entityName ?? 'AiSuggestion',
    entityId: row.entityId,
    actor: user?.email ?? null,
    storeId,
    after: { provider, model, acceptedBy: user?.email ?? null },
  });
  return { ok: true, entry: row, auditEvent: 'AUD-AI-003' };
}

/* ======================================================= the AI use register ========= */

export const registerEntriesAsync = () => registerRepo().getAllAsync(() => true);

/**
 * AC-AI-010-04-01: an administrator saves a register entry with provider, data categories sent,
 * disclosure text, owner and review date. BR-AI-005 reads the data categories back when a feature
 * is about to send something to a provider.
 */
export async function saveRegisterEntryAsync({
  feature, provider = null, dataCategoriesSent = [], disclosureText = null, owner = null,
  reviewDate = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(GOVERNANCE_MANAGE, customer)) return denied(GOVERNANCE_MANAGE);
  const existing = await registerRepo().getOneAsync((r) => r.feature === feature);
  const row = {
    feature,
    provider,
    dataCategoriesSent,
    disclosureText,
    owner,
    reviewDate,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await registerRepo().updateAsync({ ...existing, ...row, updatedOnUtc: now() })
    : await registerRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-AI-004',
    area: 'AI',
    feature: 'PRD-AI-010',
    entity: 'AiUseRegister',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing ? {
      provider: existing.provider,
      dataCategoriesSent: existing.dataCategoriesSent,
      owner: existing.owner,
      reviewDate: existing.reviewDate,
    } : null,
    after: {
      provider, dataCategoriesSent, owner, reviewDate,
    },
  });
  return { ok: true, entry: saved, auditEvent: 'AUD-AI-004' };
}

/**
 * AC-AI-010-04-01 and 04-02: the register as an administrator reads it. A feature that is enabled
 * but has no entry is shown as incomplete; a scoring or ranking model with no bias report for the
 * current monitoring period is shown as overdue.
 */
export async function registerAsync({
  customer = null, features = null, period = null, storeId = 1,
} = {}) {
  if (!await authorizeAsync(GOVERNANCE_VIEW, customer)) return denied(GOVERNANCE_VIEW);
  const all = features ?? [
    'PRD-AI-001', 'PRD-AI-002', 'PRD-AI-003', 'PRD-AI-004', 'PRD-AI-005',
    'PRD-AI-006', 'PRD-AI-007', 'PRD-AI-008', 'PRD-AI-009', 'PRD-AI-010',
  ];
  const entries = await registerEntriesAsync();
  const reports = await biasRepo().getAllAsync(() => true);
  const thisPeriod = period ?? new Date().toISOString().slice(0, 7);
  const rows = [];
  for (const feature of all) {
    // eslint-disable-next-line no-await-in-loop
    const enabled = await featureEnabledAsync(feature, storeId);
    const entry = entries.find((e) => e.feature === feature) ?? null;
    const scoring = SCORING_FEATURES.includes(feature);
    const report = reports.find((r) => r.feature === feature && r.period === thisPeriod) ?? null;
    rows.push({
      feature,
      enabled,
      provider: entry?.provider ?? null,
      dataCategoriesSent: entry?.dataCategoriesSent ?? [],
      disclosureText: entry?.disclosureText ?? null,
      owner: entry?.owner ?? null,
      reviewDate: entry?.reviewDate ?? null,
      // a feature without an entry is incomplete, whether or not it is on
      incomplete: entry === null
        || !entry.provider || (entry.dataCategoriesSent ?? []).length === 0
        || !entry.owner || !entry.reviewDate,
      scoresOrRanksPeople: scoring,
      biasReportLink: report?.link ?? null,
      biasReportPeriod: report?.period ?? null,
      biasReportOverdue: scoring && enabled && report === null,
    });
  }
  return {
    ok: true,
    period: thisPeriod,
    entries: rows,
    incomplete: rows.filter((r) => r.incomplete).map((r) => r.feature),
    overdue: rows.filter((r) => r.biasReportOverdue).map((r) => r.feature),
    rules: ['BR-AI-005', 'BR-AI-011'],
  };
}

/**
 * AC-AI-010-04-02: the bias report for a monitoring period is produced by the external platform;
 * the register links to it. AI makes no report of its own.
 */
export async function linkBiasReportAsync({
  feature, period, link, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(GOVERNANCE_MANAGE, customer)) return denied(GOVERNANCE_MANAGE);
  if (!SCORING_FEATURES.includes(feature)) {
    return {
      ok: false,
      refused: true,
      message: `a bias report is kept for a model that scores or ranks people: ${SCORING_FEATURES.join(' and ')}`,
      rule: 'BR-AI-011',
      nothingSaved: true,
    };
  }
  const existing = await biasRepo()
    .getOneAsync((r) => r.feature === feature && r.period === period);
  const saved = existing
    ? await biasRepo().updateAsync({ ...existing, link, updatedOnUtc: now() })
    : await biasRepo().insertAsync({
      feature, period, link, createdOnUtc: now(), storeId: Number(storeId),
    });
  await auditAsync({
    event: 'AUD-AI-004',
    area: 'AI',
    feature: 'PRD-AI-010',
    entity: 'AiBiasReport',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    after: { feature, period, link },
  });
  return {
    ok: true, report: saved, producedBy: 'the external platform', rule: 'BR-AI-011',
  };
}

/**
 * BR-AI-005: what a feature may send to a provider. The register entry lists the data categories
 * and the SEC-012 country profile says whether personal data may leave at all; AI decides nothing
 * on its own.
 */
export async function sendingAllowedAsync({
  feature, dataCategory, countryCode = null, storeId = 1,
}) {
  const entry = await registerRepo().getOneAsync((r) => r.feature === feature);
  if (!entry) {
    return {
      allowed: false,
      why: 'that feature has no AI use register entry, so nothing may be sent',
      registerEntryMissing: true,
      rule: 'BR-AI-005',
    };
  }
  const listed = (entry.dataCategoriesSent ?? []).includes(dataCategory);
  if (!listed) {
    return {
      allowed: false,
      why: `the register entry does not list ${dataCategory}`,
      dataCategoriesSent: entry.dataCategoriesSent ?? [],
      rule: 'BR-AI-005',
    };
  }
  // The country profile is PRD-SEC-012's. AI reads it rather than keeping a rule of its own, and
  // every value on it is configuration: where the profile does not say, AI does not decide either.
  const { profileAsync } = await import('../../product-sec/services/privacy-profile.js')
    .catch(() => ({ profileAsync: null }));
  let profile = null;
  if (typeof profileAsync === 'function') {
    profile = await profileAsync({ country: countryCode ?? null, storeId }).catch(() => null);
  }
  // "transferConditions" is the profile value that says when data may leave the country
  const crossBorderStated = profile !== null
    && !(profile.missing ?? []).includes('transferConditions');
  return {
    allowed: true,
    dataCategory,
    dataCategoriesSent: entry.dataCategoriesSent,
    countryProfile: profile === null ? null : {
      country: profile.country,
      transferConditions: profile.transferConditions ?? null,
      stated: crossBorderStated,
      missing: profile.missing ?? [],
    },
    countryProfileOwner: 'PRD-SEC-012',
    countryProfileStated: crossBorderStated,
    rule: 'BR-AI-005',
  };
}

/** BR-AI-010: the label every AI-generated item shown to a customer carries. */
export const generatedLabel = () => ({
  messageKey: 'Ai.GeneratedLabel',
  text: resource('Ai.GeneratedLabel'),
  rule: 'BR-AI-010',
});

/** BR-AI-010 and AC-AI-010-01-01: the disclosure a conversation opens with. */
export const disclosure = () => ({
  messageKey: 'Ai.Disclosure',
  text: resource('Ai.Disclosure'),
  firstMessage: true,
  rule: 'BR-AI-010',
});
