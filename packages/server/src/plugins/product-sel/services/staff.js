// PRD-SEL-009 seller staff accounts.
//
// BR-SEL-010: a staff user has Customer.VendorId of the seller and is in the native Vendors role,
// so the native ValidateVendor filter challenges them when the vendor is inactive. Native fact:
// every customer linked to a vendor otherwise shares the same vendor rights, so the per-user
// limits come from a staff profile and are enforced by a SEL global action filter on the admin
// and seller-portal actions. A staff user is never given another admin role, because
// GetCurrentVendorAsync returns null for an inactive vendor and the user would then see
// unscoped data.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerActionFilter } from '../../../core/providers.js';
import { applicationForVendorAsync, APPLICATION_STATE } from './applications.js';
import { sendSelEventAsync } from './notifications.js';

const now = () => new Date().toISOString();
const profileRepo = () => repository('SellerStaffProfile');
const memberRepo = () => repository('SellerStaffMember');

export const MEMBER_STATE = {
  Invited: 'Invited', Active: 'Active', Removed: 'Removed',
};

/**
 * The actions a profile may allow. Each is a subset of the native vendor rights, named by the
 * native permission the action needs, plus the seller-portal actions that are SEL's own.
 */
export const STAFF_ACTION = {
  productsView: 'Catalog.ProductsView',
  productsManage: 'Catalog.ProductsCreateEditDelete',
  ordersView: 'Orders.OrdersView',
  ordersManage: 'Orders.OrdersCreateEditDelete',
  shipmentsManage: 'Orders.ShipmentsCreateEditDelete',
  payoutAccounts: 'Marketplace.Core.SellerPortal.PayoutAccounts',
  staff: 'Marketplace.Core.SellerPortal.Staff',
  terms: 'Marketplace.Core.SellerPortal.Terms',
};

/** Which action each admin and portal target needs, so one filter covers them all. */
export const ACTION_OF_TARGET = {
  'Admin ProductController.List': STAFF_ACTION.productsView,
  'Admin ProductController.Create': STAFF_ACTION.productsManage,
  'Admin ProductController.Edit': STAFF_ACTION.productsManage,
  'Admin OrderController.List': STAFF_ACTION.ordersView,
  'Admin OrderController.Edit': STAFF_ACTION.ordersManage,
  'Admin ShipmentController.Create': STAFF_ACTION.shipmentsManage,
  'Seller portal PayoutAccounts': STAFF_ACTION.payoutAccounts,
  'Seller portal Staff': STAFF_ACTION.staff,
  'Seller portal Terms': STAFF_ACTION.terms,
};

export const profilesAsync = ({ storeId = 1 } = {}) => profileRepo()
  .getAllAsync((p) => Number(p.storeId) === Number(storeId));

/** AC-SEL-009-01-01: the administrator defines the profiles; a seller only chooses one. */
export async function saveProfileAsync({
  id = null, name, allowedActions = [], actor = 'administrator', storeId = 1,
}) {
  if (!name) return { ok: false, message: 'a staff profile carries a name' };
  const unknown = allowedActions.filter((a) => !Object.values(STAFF_ACTION).includes(a));
  if (unknown.length > 0) {
    return {
      ok: false,
      message: `not a seller staff action: ${unknown.join(', ')}`,
      actions: Object.values(STAFF_ACTION),
    };
  }
  const existing = id ? await profileRepo().getByIdAsync(Number(id)) : null;
  const saved = existing
    ? await profileRepo().updateAsync({
      ...existing, name, allowedActions, storeId: Number(storeId),
    })
    : await profileRepo().insertAsync({
      name, allowedActions, storeId: Number(storeId), createdOnUtc: now(),
    });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-009',
    entity: 'SellerStaffProfile',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { name: existing.name, allowedActions: existing.allowedActions } : null,
    after: { name: saved.name, allowedActions: saved.allowedActions },
  });
  return { ok: true, profile: saved };
}

export const membersAsync = ({ vendorId = null, status = null } = {}) => memberRepo()
  .getAllAsync((m) => (vendorId === null || Number(m.vendorId) === Number(vendorId))
    && (status === null || m.status === status));

/**
 * AC-SEL-009-01-01: the seller owner invites a staff user by e-mail and chooses a profile. The
 * invitation is sent through TRK-005; the native admin popup that links a customer to a vendor
 * needs vendor-edit rights the seller does not have, so the link is made on acceptance here.
 */
export async function inviteStaffAsync({
  vendorId, email, profileId, invitedBy = 'seller owner', storeId = 1, gateways = null,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (application?.status !== APPLICATION_STATE.Approved) {
    return { ok: false, message: 'staff are invited once the seller is selling' };
  }
  if (!email) return { ok: false, message: 'an invitation carries an e-mail address' };
  const profile = await profileRepo().getByIdAsync(Number(profileId));
  if (!profile) return { ok: false, message: 'choose one of the staff profiles the administrator has defined' };
  const already = (await membersAsync({ vendorId }))
    .find((m) => String(m.email).toLowerCase() === String(email).toLowerCase()
      && m.status !== MEMBER_STATE.Removed);
  if (already) return { ok: false, message: 'that person is already invited or working for this seller', member: already };
  const member = await memberRepo().insertAsync({
    vendorId: Number(vendorId),
    customerId: null,
    email: String(email).toLowerCase(),
    profileId: Number(profileId),
    status: MEMBER_STATE.Invited,
    invitedBy,
    invitedOnUtc: now(),
    storeId: Number(storeId),
  });
  const told = await sendSelEventAsync({
    code: 'Sel.Core.Invitation',
    to: { email: String(email).toLowerCase() },
    tokens: { seller: application.name ?? '', profile: profile.name },
    storeId,
    gateways,
  });
  await auditAsync({
    event: 'AUD-SEL-009',
    area: 'SEL',
    feature: 'PRD-SEL-009',
    entity: 'SellerStaffMember',
    entityId: member.id,
    actor: invitedBy,
    storeId,
    after: { email: member.email, profile: profile.name, status: member.status },
  });
  return {
    ok: true, member, profile, invitationSent: told?.ok !== false, eventCode: 'Sel.Core.Invitation',
  };
}

/**
 * On acceptance the customer is linked to the seller (Customer.VendorId), added to the Vendors
 * role and to the chosen profile; audited (AUD-SEL-009).
 */
export async function acceptInvitationAsync({
  memberId, customer, storeId = 1,
}) {
  const member = await memberRepo().getByIdAsync(Number(memberId));
  if (!member) return { ok: false, message: 'no such invitation' };
  if (member.status !== MEMBER_STATE.Invited) {
    return { ok: false, message: `this invitation is ${member.status}` };
  }
  if (String(customer?.email ?? '').toLowerCase() !== String(member.email).toLowerCase()) {
    return { ok: false, message: 'the invitation was sent to a different address' };
  }
  const row = await repository('Customer').getByIdAsync(Number(customer.id));
  if (row.vendorId && Number(row.vendorId) !== Number(member.vendorId)) {
    return { ok: false, message: 'this person already works for another seller' };
  }
  await repository('Customer').updateAsync({
    ...row,
    vendorId: Number(member.vendorId),
    roles: [...new Set([...(row.roles ?? []), 'Vendors'])],
  });
  const saved = await memberRepo().updateAsync({
    ...member,
    customerId: Number(customer.id),
    status: MEMBER_STATE.Active,
    acceptedOnUtc: now(),
  });
  const profile = await profileRepo().getByIdAsync(Number(member.profileId));
  await auditAsync({
    event: 'AUD-SEL-009',
    area: 'SEL',
    feature: 'PRD-SEL-009',
    entity: 'SellerStaffMember',
    entityId: saved.id,
    actor: customer.email,
    storeId,
    before: { status: member.status },
    after: {
      status: saved.status, customer: customer.email, profile: profile?.name ?? null, role: 'Vendors',
    },
  });
  return {
    ok: true,
    member: saved,
    profile,
    linkedToSeller: Number(member.vendorId),
    role: 'Vendors',
  };
}

/**
 * AC-SEL-009-01-04: the owner removes a staff user. Customer.VendorId is cleared, the Vendors
 * role and the profile go with it, and the user's sessions lose seller access on the next
 * request, because the check reads the customer record each time.
 */
export async function removeStaffAsync({
  memberId, actor = 'seller owner', storeId = 1,
}) {
  const member = await memberRepo().getByIdAsync(Number(memberId));
  if (!member) return { ok: false, message: 'no such staff member' };
  if (member.status === MEMBER_STATE.Removed) return { ok: false, message: 'that person is already removed' };
  let customer = null;
  if (member.customerId) {
    const row = await repository('Customer').getByIdAsync(Number(member.customerId));
    if (row) {
      customer = await repository('Customer').updateAsync({
        ...row,
        vendorId: null,
        roles: (row.roles ?? []).filter((r) => r !== 'Vendors'),
      });
    }
  }
  const saved = await memberRepo().updateAsync({
    ...member, status: MEMBER_STATE.Removed, removedOnUtc: now(), removedBy: actor,
  });
  await auditAsync({
    event: 'AUD-SEL-009',
    area: 'SEL',
    feature: 'PRD-SEL-009',
    entity: 'SellerStaffMember',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: member.status, customer: member.email },
    after: { status: saved.status, vendorIdCleared: true, roleRemoved: 'Vendors' },
  });
  return {
    ok: true,
    member: saved,
    vendorIdCleared: customer ? customer.vendorId === null : true,
    roleRemoved: 'Vendors',
    sessionsLoseAccessOnNextRequest: true,
  };
}

/* ============================================== the filter (BR-SEL-010) ============== */

/**
 * AC-SEL-009-01-02 and 01-03: what a staff user may do in the admin area and the seller portal.
 * The seller owner is not a staff member and keeps the full vendor rights; a staff user may do
 * only what the profile allows.
 */
export async function staffGateAsync({
  customer, target = null, action = null, storeId = 1,
}) {
  const row = customer?.id ? await repository('Customer').getByIdAsync(Number(customer.id)) : null;
  if (!row?.vendorId) return { ok: true, allowed: true, staff: false, note: 'not a seller user' };
  const member = (await membersAsync({ vendorId: row.vendorId, status: MEMBER_STATE.Active }))
    .find((m) => Number(m.customerId) === Number(row.id)) ?? null;
  if (!member) {
    return {
      ok: true, allowed: true, staff: false, owner: true, note: 'the seller owner keeps the full vendor rights',
    };
  }
  const needed = action ?? ACTION_OF_TARGET[target] ?? null;
  const profile = await profileRepo().getByIdAsync(Number(member.profileId));
  const allowedActions = profile?.allowedActions ?? [];
  if (needed === null) {
    return {
      ok: true, allowed: true, staff: true, profile: profile?.name ?? null, note: 'no limit is set for this action',
    };
  }
  if (allowedActions.includes(needed)) {
    return {
      ok: true, allowed: true, staff: true, profile: profile?.name ?? null, action: needed,
    };
  }
  return {
    ok: false,
    allowed: false,
    staff: true,
    profile: profile?.name ?? null,
    action: needed,
    target,
    messageKey: 'Sel.StaffActionDenied',
    message: resource('Sel.StaffActionDenied'),
    rule: 'BR-SEL-010',
  };
}

/**
 * AC-SEL-009-01-05: the native ValidateVendor filter. A user in the Vendors role whose vendor is
 * inactive is challenged - which is why a suspended seller's staff cannot work, and why a staff
 * user is never given another admin role.
 */
export async function validateVendorAsync({ customer }) {
  const row = customer?.id ? await repository('Customer').getByIdAsync(Number(customer.id)) : null;
  if (!row || !(row.roles ?? []).includes('Vendors')) {
    return { ok: true, challenged: false, note: 'not in the Vendors role' };
  }
  const vendor = row.vendorId ? await repository('Vendor').getByIdAsync(Number(row.vendorId)) : null;
  if (!vendor || vendor.active !== true) {
    return {
      ok: false,
      challenged: true,
      filter: 'ValidateVendorAttribute',
      native: true,
      currentVendor: null,
      message: 'This seller account is not active.',
      rule: 'BR-SEL-010',
    };
  }
  return {
    ok: true, challenged: false, filter: 'ValidateVendorAttribute', currentVendor: vendor.id,
  };
}

/** The staff limits are a global action filter, listed in the ADM extension register. */
export function registerStaffFilter() {
  const registered = [];
  for (const target of Object.keys(ACTION_OF_TARGET)) {
    registered.push(registerActionFilter(target, {
      owner: 'Product.SEL',
      feature: 'PRD-SEL-009',
      order: 500,
      rule: 'BR-SEL-010',
      note: 'seller staff limits: the profile of the user decides, and a refusal is Sel.StaffActionDenied',
      fn: async (context) => {
        const verdict = await staffGateAsync({
          customer: context?.customer ?? null,
          target,
          storeId: context?.storeId ?? 1,
        });
        return verdict.allowed === true
          ? { ok: true }
          : { ok: false, messageKey: verdict.messageKey, message: verdict.message };
      },
    }));
  }
  return registered;
}

/** The seller's own staff page. */
export async function staffPageAsync({ vendorId, storeId = 1 }) {
  const members = await membersAsync({ vendorId });
  const profiles = await profilesAsync({ storeId });
  return {
    ok: true,
    vendorId: Number(vendorId),
    members: members.map((m) => ({
      ...m,
      profileName: profiles.find((p) => Number(p.id) === Number(m.profileId))?.name ?? null,
    })),
    profiles,
    actions: Object.values(STAFF_ACTION),
    rule: 'BR-SEL-010',
    note: 'a staff user works inside the profile you choose; the seller owner keeps the full rights',
  };
}
