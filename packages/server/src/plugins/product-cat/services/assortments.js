// PRD-CAT-040 company-specific assortment, and PRD-CAT-013 the call-for-price flag with its
// request for a quote.
//
// CAT-040 uses the native access control list: a system customer role per company
// (CompanyAssortment-{CompanyId}, the pattern BR-IAM-050 leaves to CAT) is added to the ACL of the
// listed products, and the native ACL then filters the catalogue, the search and the product
// pages. CAT registers with IAM as a membership provider (IC-IAM-07), so joining or leaving a
// company adds or removes the role inside the same save.
// BR-CAT-017: a request for a quote is created by ORD through IC-ORD-08; CAT writes no quote table
// and never touches the cart.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const assortmentRepo = () => repository('CompanyAssortment');
const aclRepo = () => repository('AclRecord');
const roleRepo = () => repository('CustomerRole');
const productRepo = () => repository('Product');

export const assortmentRoleName = (companyId) => `CompanyAssortment-${companyId}`;

/* ============================================== CAT-040 the assortments ========== */

/**
 * AC-CAT-040-01-01 and 01-02: the allow-list of a company, applied through the native ACL. The
 * company's own system role is created if it is not there, the listed products are marked
 * SubjectToAcl and the role is added to their ACL.
 */
export async function saveAssortmentAsync({
  companyId, productIds = [], customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Pricing.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Pricing.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Pricing.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const company = await repository('Company').getByIdAsync(Number(companyId));
  if (!company) return { ok: false, message: 'no such company' };
  const by = actor ?? customer?.email ?? 'sales staff';
  const roleName = assortmentRoleName(company.id);
  let role = await roleRepo().getOneAsync((r) => r.systemName === roleName);
  if (!role) {
    role = await roleRepo().insertAsync({
      name: `Assortment of ${company.name}`,
      systemName: roleName,
      active: true,
      isSystemRole: true,
      createdBy: 'PRD-CAT-040',
      createdOnUtc: now(),
    });
  }
  const existing = await assortmentRepo().getOneAsync((a) => Number(a.companyId) === Number(companyId)
    && Number(a.storeId) === Number(storeId));
  const row = {
    companyId: Number(companyId),
    companyName: company.name,
    roleSystemName: roleName,
    productIds: productIds.map(Number),
    storeId: Number(storeId),
  };
  const assortment = existing
    ? await assortmentRepo().updateAsync({ ...existing, ...row, changedBy: by, changedOnUtc: now() })
    : await assortmentRepo().insertAsync({ ...row, createdBy: by, createdOnUtc: now() });

  // the ACL rows the native filter reads: the role is added to the listed products and taken off
  // the ones that left the list
  const before = (existing?.productIds ?? []).map(Number);
  for (const productId of before.filter((id) => !row.productIds.includes(id))) {
    // eslint-disable-next-line no-await-in-loop
    const acl = await aclRepo().getOneAsync((a) => a.entityName === 'Product'
      && Number(a.entityId) === Number(productId) && a.customerRoleSystemName === roleName);
    // eslint-disable-next-line no-await-in-loop
    if (acl) await aclRepo().deleteAsync(acl);
    // eslint-disable-next-line no-await-in-loop
    const stillLimited = await aclRepo().getAllAsync((a) => a.entityName === 'Product'
      && Number(a.entityId) === Number(productId));
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(productId));
    // eslint-disable-next-line no-await-in-loop
    if (product && stillLimited.length === 0) {
      await productRepo().updateAsync({
        ...product, subjectToAcl: false, limitedToCustomerRoles: [],
      });
    }
  }
  const written = [];
  for (const productId of row.productIds) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(productId));
    if (!product) continue;
    // eslint-disable-next-line no-await-in-loop
    const acl = await aclRepo().getOneAsync((a) => a.entityName === 'Product'
      && Number(a.entityId) === Number(productId) && a.customerRoleSystemName === roleName);
    // eslint-disable-next-line no-await-in-loop
    if (!acl) {
      written.push(await aclRepo().insertAsync({
        entityName: 'Product',
        entityId: Number(productId),
        customerRoleSystemName: roleName,
        createdOnUtc: now(),
      }));
    }
    // eslint-disable-next-line no-await-in-loop
    const roles = await aclRepo().getAllAsync((a) => a.entityName === 'Product'
      && Number(a.entityId) === Number(productId));
    // eslint-disable-next-line no-await-in-loop
    await productRepo().updateAsync({
      ...product,
      subjectToAcl: true,
      limitedToCustomerRoles: [...new Set(roles.map((a) => a.customerRoleSystemName))],
    });
  }
  // every member of the company carries the role, so the ACL covers them from now on
  const members = await repository('CompanyMember')
    .getAllAsync((m) => Number(m.companyId) === Number(companyId));
  for (const member of members) {
    // eslint-disable-next-line no-await-in-loop
    await addRoleToCustomerAsync({ customerId: member.customerId, roleSystemName: roleName });
  }
  await auditAsync({
    event: 'AUD-CAT-003',
    area: 'CAT',
    feature: 'PRD-CAT-040',
    entity: 'CompanyAssortment',
    entityId: assortment.id,
    actor: by,
    storeId,
    before: existing ? { productIds: before } : null,
    after: { productIds: row.productIds, role: roleName },
  });
  return {
    ok: true,
    assortment,
    role: roleName,
    roleCreated: role.createdBy === 'PRD-CAT-040',
    aclRows: written.length,
    members: members.length,
    filteredBy: 'the native access control list',
  };
}

export const assortmentsAsync = ({ storeId = 1 } = {}) => assortmentRepo()
  .getAllAsync((a) => Number(a.storeId) === Number(storeId));

async function addRoleToCustomerAsync({ customerId, roleSystemName }) {
  const customer = await repository('Customer').getByIdAsync(Number(customerId));
  if (!customer) return null;
  const roles = customer.roles ?? [];
  if (roles.includes(roleSystemName)) return customer;
  return repository('Customer').updateAsync({
    ...customer, roles: [...roles, roleSystemName],
  });
}

async function removeRoleFromCustomerAsync({ customerId, roleSystemName }) {
  const customer = await repository('Customer').getByIdAsync(Number(customerId));
  if (!customer) return null;
  return repository('Customer').updateAsync({
    ...customer, roles: (customer.roles ?? []).filter((r) => r !== roleSystemName),
  });
}

/**
 * AC-CAT-040-01-01 and 01-03: what a buyer may see. A product in an assortment is visible only to
 * the companies whose assortment lists it; a product in no assortment follows the normal rules.
 */
export async function visibleToAsync({ product, customer = null }) {
  const acl = await aclRepo().getAllAsync((a) => a.entityName === 'Product'
    && Number(a.entityId) === Number(product.id));
  const assortmentRoles = acl
    .map((a) => a.customerRoleSystemName)
    .filter((r) => String(r).startsWith('CompanyAssortment-'));
  if (assortmentRoles.length === 0) {
    return {
      visible: product.subjectToAcl !== true
        || (product.limitedToCustomerRoles ?? []).some((r) => (customer?.roles ?? []).includes(r)),
      inAssortment: false,
      why: 'this product is in no company assortment, so the normal rules apply',
    };
  }
  const roles = (customer?.roles ?? []).map(String);
  const allowed = assortmentRoles.some((r) => roles.includes(r));
  return {
    visible: allowed,
    inAssortment: true,
    assortmentRoles,
    why: allowed
      ? 'the buyer is in a company whose assortment lists this product'
      : 'this product is limited to the companies whose assortment lists it',
    filteredBy: 'the native access control list',
  };
}

export async function assortmentCatalogueAsync({ customer = null, storeId = 1 }) {
  const products = await productRepo().getAllAsync((p) => p.deleted !== true
    && Number(p.storeId ?? storeId) === Number(storeId));
  const shown = [];
  const hidden = [];
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await visibleToAsync({ product, customer });
    (answer.visible ? shown : hidden).push({
      id: product.id, name: product.name, why: answer.why, inAssortment: answer.inAssortment,
    });
  }
  return { ok: true, shown, hidden };
}

/**
 * AC-CAT-040-01-04: CAT is a membership provider of IAM-022 (IC-IAM-07 OnMembershipChanged). A
 * customer joining or leaving a company gains or loses the assortment role inside the same save;
 * if CAT fails, IAM does not save the change.
 */
export function registerMembershipProvider() {
  return registerProvider('IC-IAM-07', {
    area: 'CAT',
    feature: 'PRD-CAT-040',
    name: 'company assortment role',
    fn: async ({
      change, companyId, customerId, storeId = 1,
    }) => {
      const assortment = await assortmentRepo().getOneAsync((a) => Number(a.companyId) === Number(companyId));
      if (!assortment) {
        return { ok: true, changed: false, note: 'this company has no assortment, so there is no role to change' };
      }
      const roleSystemName = assortment.roleSystemName;
      if (change === 'removed') {
        await removeRoleFromCustomerAsync({ customerId, roleSystemName });
        return {
          ok: true, changed: true, role: roleSystemName, removed: true, storeId,
        };
      }
      await addRoleToCustomerAsync({ customerId, roleSystemName });
      return {
        ok: true, changed: true, role: roleSystemName, added: true, mappedThrough: 'ICustomerService', storeId,
      };
    },
  });
}

/* ============================================== CAT-013 call for price =========== */

/**
 * AC-CAT-013-01-01 and 01-02: what a call-for-price product page offers - no price, no add to
 * cart, and the request-a-quote button in the widget zone the chapter names.
 */
export async function callForPriceViewAsync({
  productId, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (product.callForPrice !== true) {
    return {
      ok: true,
      callForPrice: false,
      priceShown: true,
      addToCartOffered: true,
      requestQuoteButton: null,
      note: 'the native cart-level request for a quote, where the shop has it, is unchanged',
    };
  }
  const rfqInstalled = providers('IC-ORD-08').length > 0;
  const rfqEnabled = await getSettingAsync('rfqsettings.enabled', storeId);
  const mayRequest = await authorizeAsync('Misc.RFQ.AccessRFQ.PublicStore.AccessRFQ', customer);
  const signedIn = Boolean(customer?.id);
  return {
    ok: true,
    callForPrice: true,
    priceShown: false,
    addToCartOffered: false,
    nativeWarning: 'Products.CallForPrice',
    requestQuoteButton: {
      messageKey: 'Cat.RequestQuote',
      label: resource('Cat.RequestQuote'),
      widgetZone: 'productdetails_add_info',
      asksToSignIn: !signedIn || mayRequest !== true,
      enabled: signedIn && mayRequest === true,
    },
    quoteHost: {
      installed: rfqInstalled,
      enabled: rfqEnabled === true,
      settingStated: rfqEnabled !== undefined && rfqEnabled !== null,
      owner: 'PRD-ORD-012',
    },
    rule: 'BR-CAT-017',
  };
}

/**
 * AC-CAT-013-02-01 and 02-02: the request itself goes to ORD through IC-ORD-08. CAT writes no
 * quote table and does not read or change the cart; a refusal shows Cat.QuoteRequestRefused.
 */
export async function requestQuoteAsync({
  productId, quantity = 1, attributesXml = null, notes = null, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const [host] = providers('IC-ORD-08');
  if (!host) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.QuoteRequestRefused',
      message: resource('Cat.QuoteRequestRefused'),
      hostInstalled: false,
      owner: 'PRD-ORD-012',
      note: 'the request service of PRD-ORD-012 is not installed in this wave, so no request can be created',
      cartTouched: false,
      rule: 'BR-CAT-017',
    };
  }
  let answer;
  try {
    answer = await host.fn({
      operation: 'RequestQuote',
      customer,
      storeId,
      productId: Number(productId),
      quantity: Number(quantity),
      attributesXml,
      notes,
    });
  } catch (err) {
    answer = { ok: false, message: err.message };
  }
  if (!answer || answer.ok !== true) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.QuoteRequestRefused',
      message: resource('Cat.QuoteRequestRefused'),
      refusedBy: 'PRD-ORD-012',
      reason: answer?.message ?? null,
      cartTouched: false,
      rule: 'BR-CAT-017',
    };
  }
  return {
    ok: true,
    messageKey: 'Cat.QuoteRequested',
    message: resource('Cat.QuoteRequested'),
    requestId: answer.requestId ?? answer.id ?? null,
    status: answer.status ?? 'Submitted',
    contract: 'IC-ORD-08',
    cartTouched: false,
    tablesWritten: 'none in CAT',
    rule: 'BR-CAT-017',
  };
}

/**
 * AC-CAT-013-02-03: a cart line that came from an accepted quote carries the quoted price, and the
 * call-for-price warning is not raised for it.
 */
export async function quoteCartLineAsync({
  productId, quotedPrice, quoteItemId = null, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const { finalPriceAsync } = await import('./pricing.js');
  const priced = await finalPriceAsync({
    product, customer, quantity: 1, storeId, quotedPrice,
  });
  return {
    ok: true,
    warnings: [],
    callForPriceWarningRaised: false,
    linkedToQuoteItem: quoteItemId,
    price: priced.price,
    priceFrom: priced.parts.applied,
    native: 'GetShoppingCartItemUnitPriceEvent, handled by the quote plugin, answers before the price calculation',
    rule: 'BR-CAT-017',
  };
}
