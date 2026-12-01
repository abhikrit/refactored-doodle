// PRD-EGV section 4: the native permissions the agency roles need are declared by this plugin and
// mapped to the roles by the IAM-007 role pack (BR-IAM-053).
//
// An officer never receives Catalog.ProductsCreateEditDelete, so an officer cannot edit a service
// on the native page (AC-EGV-006-02-04), and an agency administrator never receives
// Customers.CustomersCreateEditDelete: agency users are managed only on the EGV page, which forces
// VendorId to the administrator's own agency (BR-EGV-011).

import { repository } from '../../../core/repository.js';
import { grantAsync } from '../../../core/permissions.js';

export const AGENCY_NATIVE_GRANTS = [
  ['Security.AccessAdminPanel', ['AgencyAdmin', 'AgencyOfficer']],
  ['Catalog.ProductsView', ['AgencyAdmin', 'AgencyOfficer']],
  ['Catalog.ProductsCreateEditDelete', ['AgencyAdmin']],
  ['Orders.OrdersView', ['AgencyAdmin', 'AgencyOfficer']],
  ['Orders.ShipmentsView', ['AgencyOfficer']],
  ['Orders.ShipmentsCreateEditDelete', ['AgencyOfficer']],
];

export const NEVER_GRANTED = [
  ['Catalog.ProductsCreateEditDelete', 'AgencyOfficer'],
  ['Customers.CustomersCreateEditDelete', 'AgencyAdmin'],
];

/**
 * Idempotent, and lazy because the pack loader re-seeds the store after the plugins install: the
 * role pack is applied again the first time an EGV route is used.
 */
export async function ensureAgencyGrantsAsync() {
  const mappings = repository('PermissionRecordCustomerRoleMapping');
  const applied = [];
  for (const [permission, roles] of AGENCY_NATIVE_GRANTS) {
    for (const role of roles) {
      // eslint-disable-next-line no-await-in-loop
      const existing = await mappings.getOneAsync(
        (m) => m.systemName === permission && m.roleSystemName === role,
      );
      if (existing) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        await grantAsync(permission, role);
        applied.push(`${permission} -> ${role}`);
      } catch { /* the permission or the role is not in this instance */ }
    }
  }
  return { ok: true, applied, rule: 'BR-IAM-053' };
}

export async function agencyRolePackAsync() {
  const mappings = await repository('PermissionRecordCustomerRoleMapping')
    .getAllAsync((m) => ['AgencyAdmin', 'AgencyOfficer'].includes(m.roleSystemName));
  return {
    ok: true,
    grants: mappings.map((m) => ({ permission: m.systemName, role: m.roleSystemName })),
    declared: AGENCY_NATIVE_GRANTS.flatMap(([permission, roles]) => roles.map((role) => ({ permission, role }))),
    neverGranted: NEVER_GRANTED.map(([permission, role]) => ({ permission, role })),
    appliedBy: 'the IAM-007 role pack (BR-IAM-053)',
  };
}
