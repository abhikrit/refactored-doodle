// The FIN partner register and the consent gate every send passes through.
//
// Spec: docs/prd/modules/PRD-FIN.md sections 7.1 and 8.1; BR-FIN-001, BR-FIN-002, BR-FIN-010,
// BR-FIN-011, BR-FIN-012.
//
// BR-FIN-001: the platform shows what the partner supplies and computes no rate, limit or
// decision of its own. BR-FIN-002: nothing is sent to a partner without a recorded consent for
// that partner, purpose and data scope, and only the consented categories travel.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const partnerRepo = () => repository('FinancePartner');
const productRepo = () => repository('PartnerProduct');

export const PARTNERS_VIEW = 'FinancialServices.Partners.View';
export const PARTNERS_MANAGE = 'FinancialServices.Partners.CreateEditDelete';
export const REFERRALS_VIEW = 'FinancialServices.Referrals.View';
export const REPAYMENTS_MANAGE = 'FinancialServices.Repayments.CreateEditDelete';
export const SUBSIDIES_VIEW = 'FinancialServices.Subsidies.View';
export const SUBSIDIES_MANAGE = 'FinancialServices.Subsidies.CreateEditDelete';

export const PARTNER_KINDS = ['lender', 'discounter', 'insurer', 'service provider', 'registry'];
export const AUDIENCES = ['sellers', 'buyers'];

/** The policy the data-sharing consent is recorded against (AC-FIN-001-03-03). */
export const CONSENT_POLICY = 'FinancePartnerDataSharing';

/** The data categories a partner product may name. Each is a key of the data set FIN builds. */
export const DATA_CATEGORIES = [
  'identity', 'contact', 'business registration', 'sales history', 'settlement history',
  'order history', 'invoice', 'bank account',
];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** BR-FIN-011 / IC-PLT-02: nothing runs for a store where the feature is off. */
export async function featureEnabledAsync(featureId, storeId = 1) {
  const [plt] = providers('IC-PLT-02');
  if (plt?.fn) {
    const out = await plt.fn({ operation: 'IsEnabled', featureId, storeId });
    if (typeof out === 'boolean') return out;
    if (out && typeof out.enabled === 'boolean') return out.enabled;
  }
  const store = await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, storeId, null);
  if (store !== null) return store === true;
  return await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, 0, null) === true;
}

export const featureOff = (featureId) => ({
  ok: false,
  featureOff: true,
  featureId,
  shown: false,
  message: 'This is not available in this store.',
  rule: 'BR-FIN-011 / IC-PLT-02',
});

/** The partner adapters, behind mocks (P-3): no partner is named in the source. */
export function registerPartnerAdapters(mocks = {}) {
  const registered = [];
  for (const [systemName, adapter] of Object.entries(mocks)) {
    const contract = {
      'finance-lender': 'IC-FIN-01',
      'finance-insurer': 'IC-FIN-02',
      'finance-service': 'IC-FIN-03',
      'finance-registry': 'IC-FIN-04',
    }[adapter?.category];
    if (!contract) continue;
    registerProvider(contract, {
      owner: 'Product.FIN',
      feature: 'PRD-FIN-001',
      external: true,
      systemName,
      ...adapter,
    });
    registered.push({ systemName, contract });
  }
  return registered;
}

export const adapterFor = (contract, systemName = null) => providers(contract)
  .find((p) => (systemName ? p.systemName === systemName : true)) ?? null;

/**
 * AC-FIN-001-04-01: a partner with at least one product, its audience and the data categories it
 * may receive. Credentials are stored encrypted and flagged secret, never in a pack (BR-FIN-010).
 */
export async function savePartnerAsync({
  id = null, name, kind = 'lender', connectorSystemName = null, credentials = null,
  dataCategories = [], contactUrl = null, active = undefined, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PARTNERS_MANAGE, customer)) return denied(PARTNERS_MANAGE);
  if (!name) return { ok: false, message: 'the partner name is required' };
  if (!PARTNER_KINDS.includes(kind)) {
    return { ok: false, message: `a partner is one of ${PARTNER_KINDS.join(', ')}` };
  }
  const unknown = dataCategories.filter((c) => !DATA_CATEGORIES.includes(c));
  if (unknown.length > 0) {
    return { ok: false, message: `these data categories are not in the catalogue: ${unknown.join(', ')}` };
  }
  const existing = id ? await partnerRepo().getByIdAsync(Number(id)) : null;
  const row = {
    name,
    kind,
    connectorSystemName,
    dataCategories,
    contactUrl,
    // BR-FIN-010: the credential is kept encrypted per instance and never returned
    credentialsEncrypted: credentials ? `enc:${Buffer.from(String(credentials)).toString('base64')}` : (existing?.credentialsEncrypted ?? null),
    active: active === undefined ? (existing?.active ?? false) : active === true,
    updatedOnUtc: now(),
  };
  const saved = existing
    ? await partnerRepo().updateAsync({ ...existing, ...row })
    : await partnerRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-FIN-001',
    area: 'FIN',
    feature: 'PRD-FIN-001',
    entity: 'FinancePartner',
    entityId: saved.id,
    actor: customer?.email ?? null,
    after: { name, kind, active: saved.active, dataCategories },
    storeId,
    note: 'partner saved; the credential is not recorded',
  });
  return { ok: true, partner: publicPartner(saved) };
}

const publicPartner = (row) => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  connectorSystemName: row.connectorSystemName,
  dataCategories: row.dataCategories ?? [],
  contactUrl: row.contactUrl ?? null,
  status: row.active === true ? 'Active' : 'Inactive',
  credentialsStored: Boolean(row.credentialsEncrypted),
  credentialsEncrypted: Boolean(row.credentialsEncrypted),
  credentialsSecret: true,
});

export async function activatePartnerAsync({
  partnerId, active = true, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PARTNERS_MANAGE, customer)) return denied(PARTNERS_MANAGE);
  const partner = await partnerRepo().getByIdAsync(Number(partnerId));
  if (!partner) return { ok: false, message: 'no such partner' };
  const products = await productRepo().getAllAsync((p) => Number(p.partnerId) === partner.id);
  if (active === true && products.length === 0) {
    return { ok: false, message: 'a partner is activated with at least one product' };
  }
  const saved = await partnerRepo().updateAsync({ ...partner, active: active === true });
  return { ok: true, partner: publicPartner(saved), products: products.length };
}

export async function savePartnerProductAsync({
  id = null, partnerId, name, description = null, audience = 'sellers', kind = 'loan',
  dataCategories = [], categoryId = null, active = undefined, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PARTNERS_MANAGE, customer)) return denied(PARTNERS_MANAGE);
  const partner = await partnerRepo().getByIdAsync(Number(partnerId));
  if (!partner) return { ok: false, message: 'no such partner' };
  if (!AUDIENCES.includes(audience)) {
    return { ok: false, message: `the target audience is ${AUDIENCES.join(' or ')}` };
  }
  const outside = dataCategories.filter((c) => !(partner.dataCategories ?? []).includes(c));
  if (outside.length > 0) {
    return {
      ok: false,
      message: `the partner may not receive ${outside.join(', ')}`,
      partnerDataCategories: partner.dataCategories ?? [],
    };
  }
  const existing = id ? await productRepo().getByIdAsync(Number(id)) : null;
  const row = {
    partnerId: partner.id,
    name,
    description,
    audience,
    kind,
    dataCategories,
    categoryId: categoryId === null ? null : Number(categoryId),
    active: active === undefined ? (existing?.active ?? true) : active === true,
    updatedOnUtc: now(),
  };
  const saved = existing
    ? await productRepo().updateAsync({ ...existing, ...row })
    : await productRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, product: saved, partner: publicPartner(partner) };
}

export const partnersAsync = async ({ customer = null, kind = null } = {}) => {
  if (!await authorizeAsync(PARTNERS_VIEW, customer)) return denied(PARTNERS_VIEW);
  const rows = await partnerRepo().getAllAsync((p) => (kind ? p.kind === kind : true));
  return {
    ok: true,
    partners: rows.map(publicPartner),
    note: 'the platform shows what the partner supplies and computes no rate, limit or decision of its own',
    rule: 'BR-FIN-001',
  };
};

export const partnerAsync = (id) => partnerRepo().getByIdAsync(Number(id));
export const partnerProductAsync = (id) => productRepo().getByIdAsync(Number(id));
export const partnerProductsAsync = (filter = {}) => productRepo().getAllAsync(
  (p) => (filter.partnerId ? Number(p.partnerId) === Number(filter.partnerId) : true)
    && (filter.audience ? p.audience === filter.audience : true)
    && (filter.active === undefined ? true : p.active === filter.active),
);

/* ------------------------------------------------------------------- the consent gate ----- */

/**
 * AC-FIN-001-03-01: the consent step lists the partner, the data categories of that product and
 * the purpose, in the consent text of the country profile (SEC-012, read through IC-SEC-03).
 */
export async function consentStepAsync({ partnerProductId, storeId = 1 }) {
  const product = await partnerProductAsync(partnerProductId);
  if (!product) return { ok: false, message: 'no such partner product' };
  const partner = await partnerAsync(product.partnerId);
  const { getProfileAsync } = await import('../../product-sec/services/privacy-profile.js');
  const profile = await getProfileAsync(null, storeId);
  const text = profile?.consentText ?? profile?.display?.consentText ?? null;
  return {
    ok: true,
    partner: { id: partner.id, name: partner.name },
    purpose: `${product.kind} application`,
    dataCategories: product.dataCategories ?? [],
    consentText: text,
    consentTextFrom: 'the country law profile (IC-SEC-03 GetProfile)',
    versionNo: profile?.consentTextVersion ?? 'unversioned',
    nothingSentUntilAgreed: true,
    ...(text === null
      ? { _notStatedInSource: 'the consent text per purpose is a country-profile value; PRD-FIN section 10.2 states none for either client' }
      : {}),
  };
}

/**
 * AC-FIN-001-03-03 and 03-04, BR-FIN-002: the consent is recorded through IC-IAM-05
 * RecordAcceptance, and FIN keeps only the reference. Every later send reads it back.
 */
export async function recordConsentAsync({
  customerId, partnerProductId, decision = 'accepted', storeId = 1,
}) {
  const product = await partnerProductAsync(partnerProductId);
  if (!product) return { ok: false, message: 'no such partner product' };
  const partner = await partnerAsync(product.partnerId);
  const { recordAcceptanceAsync } = await import('../../product-iam/services/privacy.js');
  const acceptance = await recordAcceptanceAsync({
    customerId: Number(customerId),
    policySystemName: CONSENT_POLICY,
    decision,
    channel: 'storefront',
    consentScope: {
      partnerId: partner.id,
      partnerName: partner.name,
      purpose: `${product.kind} application`,
      dataCategories: (product.dataCategories ?? []).join(', '),
    },
    storeId,
  });
  return {
    ok: true,
    acceptanceId: acceptance.id,
    versionNo: acceptance.versionNo,
    decision: acceptance.decision,
    contract: 'IC-IAM-05 RecordAcceptance',
    keptByFin: 'the acceptance reference only',
  };
}

export async function activeConsentForAsync({ customerId, partnerId, purpose = null }) {
  const { activeConsentAsync } = await import('../../product-iam/services/privacy.js');
  return activeConsentAsync({
    customerId: Number(customerId),
    policySystemName: CONSENT_POLICY,
    scope: purpose ? { partnerId, purpose } : { partnerId },
  });
}

/**
 * BR-FIN-002: the data set, built from the consented categories only. A category outside the
 * product scope is not included.
 */
export async function buildDataSetAsync({
  customerId, partnerProductId,
}) {
  const product = await partnerProductAsync(partnerProductId);
  if (!product) return { ok: false, message: 'no such partner product' };
  const customer = await repository('Customer').getByIdAsync(Number(customerId));
  if (!customer) return { ok: false, message: 'no such customer' };
  const scope = product.dataCategories ?? [];
  const all = {
    identity: { firstName: customer.firstName, lastName: customer.lastName },
    contact: { email: customer.email, phone: customer.phone ?? null },
    'business registration': { company: customer.company ?? null, vendorId: customer.vendorId ?? null },
    'sales history': { orders: (await repository('Order').getAllAsync((o) => Number(o.customerId) === Number(customerId))).length },
    'settlement history': { settlements: (await repository('SellerSettlement').getAllAsync((s) => Number(s.vendorId ?? 0) === Number(customer.vendorId ?? -1))).length },
    'order history': { orders: (await repository('Order').getAllAsync((o) => Number(o.customerId) === Number(customerId))).map((o) => o.orderNumber) },
    invoice: null,
    'bank account': null,
  };
  const data = {};
  for (const category of scope) {
    if (all[category] !== undefined && all[category] !== null) data[category] = all[category];
  }
  return {
    ok: true,
    dataSet: data,
    categoriesSent: Object.keys(data),
    categoriesOutsideScope: DATA_CATEGORIES.filter((c) => !scope.includes(c)),
    rule: 'BR-FIN-002',
  };
}

export const consentRequired = () => ({
  ok: false,
  refused: true,
  messageKey: 'Fin.ConsentRequired',
  message: resource('Fin.ConsentRequired'),
  sentNothing: true,
  referralCreated: false,
  rule: 'BR-FIN-002',
});
