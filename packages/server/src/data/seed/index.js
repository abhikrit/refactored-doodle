// Synthetic seed data - decision P-5 of the handoff section 4.
//
// "Synthetic data only; client content not supplied (T-MISS) shown as placeholders."
//
// Entity names follow nopCommerce 5.00.1: Customer, CustomerRole, PermissionRecord, Category,
// Product, Vendor, StorePickupPoint, ShippingMethod, Currency, Language, PriceList, Order,
// OrderItem, Shipment, ShipmentItem. Everything a client source does not state is either absent
// or marked as a placeholder - no client data, no real names, no real prices.

import { repository, resetStore } from '../../core/repository.js';
import { withAuditContextAsync } from '../../core/audit-context.js';
import {
  addRoleAsync, addPermissionAsync, grantAsync,
} from '../../core/permissions.js';
import { registry } from '@product/shared';
import { ktdaCatalogue } from './catalogue-ktda.js';
import { mpcCatalogue } from './catalogue-mpc.js';
import { seedAdmAsync } from './adm.js';

// The product role catalogue, BR-IAM-050. System names are the ones the permission tables use.
const ROLES = [
  { name: 'Administrators', systemName: 'Administrators', isSystemRole: true },
  { name: 'Registered', systemName: 'Registered', isSystemRole: true },
  { name: 'Guests', systemName: 'Guests', isSystemRole: true },
  { name: 'Vendors', systemName: 'Vendors', isSystemRole: true },
  { name: 'Platform team', systemName: 'PlatformTeam' },
  { name: 'Client administrator', systemName: 'ClientAdministrator' },
  { name: 'Catalogue staff', systemName: 'Catalogue' },
  { name: 'Finance', systemName: 'Finance' },
  { name: 'Logistics', systemName: 'Logistics' },
  { name: 'Warehouse', systemName: 'Warehouse' },
  { name: 'Support', systemName: 'Support' },
  { name: 'Compliance', systemName: 'Compliance' },
  { name: 'Operations', systemName: 'Operations' },
  { name: 'Agent', systemName: 'Agent' },
  // the PAY chapter's own staff role: risk rules and the review queue are Risk's (section 4)
  { name: 'Risk', systemName: 'Risk' },
  { name: 'Auditor', systemName: 'Auditor' },
  { name: 'Business buyer', systemName: 'BusinessBuyer' },
  { name: 'Company approver', systemName: 'CompanyApprover' },
  { name: 'Bulk buyer', systemName: 'BulkBuyer' },
];

async function seedSecurityAsync() {
  for (const role of ROLES) await addRoleAsync(role);
  // BR-IAM-050: every role of the product catalogue exists, created by IAM at installation and at
  // every start; the pack loader resets the store after the plugins install, so it is seeded here
  const { ensureProductRolesAsync } = await import('../../plugins/product-iam/services/access.js');
  await ensureProductRolesAsync();

  // A chapter's permission cell lists several names at once, with the native view/edit split
  // after a slash and a second settings class after a semicolon:
  //   "Promotions.SubscribersView / SubscribersCreateEditDelete / SubscribersImportExport;
  //    Promotions.SubscriptionTypeView / SubscriptionTypeCreateEditDelete"
  // A fragment with no class of its own carries the class of the last fragment that had one, and
  // the prose a cell ends with ("... (bundled Misc.News plugin, Plugins/...)", "- the names were
  // removed in 5.00") is not a permission name at all.
  // Permissions come from the module chapters' section 4 permission tables (304 rows),
  // so the ACL screen shows the real 5.00.1 system names, not invented ones.
  const seen = new Set();
  // a chapter cell can carry a note after the name - "... (native, bundled Misc.RFQ)" - which is
  // prose about where the permission comes from, never part of its system name
  const nameOf = (value) => String(value).replace(/\s*\([^)]*\)\s*$/, '').trim();
  for (const p of registry.permissions) {
    for (const raw of permissionNames(p.systemName)) {
      const systemName = nameOf(raw);
      if (seen.has(systemName)) continue;
      seen.add(systemName);
      await addPermissionAsync({
        systemName,
        name: systemName,
        category: p.category || 'Configuration',
        area: p.area,
        native: p.native,
        allows: p.allows,
        defaultRoles: p.defaultRoles,
        note: raw === systemName ? null : raw.slice(systemName.length).trim(),
      });
    }
  }

  // AC-ADM-001-01-01 gates the Maintenance area on its native permission. System.ManageMaintenance
  // is a real 5.00.1 permission but it is not in the ADM chapter's permission table, so it is added
  // here and flagged rather than left out, which would leave the area ungated.
  await addPermissionAsync({
    systemName: 'System.ManageMaintenance',
    name: 'System.ManageMaintenance',
    category: 'System',
    area: 'ADM',
    native: true,
    allows: 'Open System > Maintenance and run maintenance actions',
    defaultRoles: ['Administrators'],
    notInChapterTable: 'native 5.00.1 permission; AC-ADM-001-01-01 names the Maintenance area but the ADM chapter permission table does not list it',
  });
  await grantAsync('System.ManageMaintenance', 'Administrators');

  // Customers.ActivityLogDelete is the native 5.00.1 permission AC-IAM-012-01-03 names, and the
  // IAM chapter permission table does not list it either; it is added and flagged rather than
  // left out, which would leave the activity-log clear ungated.
  // Configuration.ManageCountries is the native 5.00.1 permission of the countries and regions
  // screen, which PRD-PLT section 11.1 lists as native for PLT-009 while the PLT permission table
  // does not name it; added and flagged, rather than leaving the region import ungated.
  await addPermissionAsync({
    systemName: 'Configuration.ManageCountries',
    name: 'Configuration.ManageCountries',
    category: 'Configuration',
    area: 'PLT',
    native: true,
    allows: 'Edit countries and import the regions or districts of a country (PLT-009)',
    defaultRoles: ['Administrators'],
    notInChapterTable: 'native 5.00.1 permission of a screen PRD-PLT section 11.1 lists as native; the PLT chapter permission table does not list it',
  });
  await grantAsync('Configuration.ManageCountries', 'Administrators');

  // The native 5.00.1 price-list permissions (StandardPermission.cs:76-78). The CAT chapter names
  // them in its section 4 prose rather than in its permission table, so they are added and
  // flagged here; without them the price-list pages of CAT-039 would be ungated.
  for (const [systemName, allows] of [
    ['Catalog.PriceListsView', 'Open Catalog > Price lists and read the lists'],
    ['Catalog.PriceListsCreateEditDelete', 'Create, change and delete price lists, their products and the customers or roles they are for'],
    ['Catalog.PriceListsImportExport', 'Export price lists to Excel and import a price-list workbook'],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    await addPermissionAsync({
      systemName,
      name: systemName,
      category: 'Catalog',
      area: 'CAT',
      native: true,
      allows,
      defaultRoles: ['Administrators'],
      notInChapterTable: 'native 5.00.1 permission named in the PRD-CAT section 4 prose and in the basis of AC-CAT-039-01-07 and AC-CAT-039-01-12; the CAT chapter permission table does not list it',
    });
    // eslint-disable-next-line no-await-in-loop
    await grantAsync(systemName, 'Administrators');
  }

  // Promotions.ManageReminders is the native 5.00 permission of the admin Reminders page, which
  // AC-MKT-012-01-06 names; the MKT chapter permission table does not list it, so it is added and
  // flagged rather than leaving the abandoned-cart switch ungated.
  await addPermissionAsync({
    systemName: 'Promotions.ManageReminders',
    name: 'Promotions.ManageReminders',
    category: 'Promotions',
    area: 'MKT',
    native: true,
    allows: 'Open the admin Reminders page and change the abandoned-cart switch or a follow-up template (MKT-012)',
    defaultRoles: ['Administrators', 'Marketing'],
    notInChapterTable: 'native 5.00 permission named by AC-MKT-012-01-06; the MKT chapter permission table does not list it',
  });
  await grantAsync('Promotions.ManageReminders', 'Administrators');
  await grantAsync('Promotions.ManageReminders', 'Marketing');

  await addPermissionAsync({
    systemName: 'Customers.ActivityLogDelete',
    name: 'Customers.ActivityLogDelete',
    category: 'Customers',
    area: 'IAM',
    native: true,
    allows: 'Clear the native customer activity log',
    defaultRoles: ['Administrators'],
    notInChapterTable: 'native 5.00.1 permission named by AC-IAM-012-01-03; the IAM chapter permission table does not list it',
  });
  await grantAsync('Customers.ActivityLogDelete', 'Administrators');

  // Security.AccessAdminPanel: "Administrators, Vendors and roles granted by IAM-007" (ADM
  // chapter section 4). The staff roles below are the IAM-007 grant for this prototype; Auditor
  // is deliberately left out, because SEC-010 gives an auditor a read-only surface of its own.
  // Vendors are named in that same sentence, and native nopCommerce does let a vendor into the
  // admin area with a restricted view: the seller portal of PAY section 11.1 is those pages.
  // The native admin payment actions stay blocked for them (BR-PAY-082).
  // Marketing is in the list because the SRC chapter gives that role the merchandising, badge
  // and campaign permissions, which are admin screens (Search.Core.Merchandising.CreateEditDelete,
  // Search.Core.Badges.CreateEditDelete).
  // SupportManager, ContentApprover and AccountManager are the CRM and MKT roles: the support
  // dashboards and the complaint matrix (CRM section 4), the content approval queue (MKT-008) and
  // the admin customer page an account manager acts from (CRM-015) are all admin screens.
  // Stock and Quality are the INV chapter's roles: the stock, adjustment, receiving, transfer,
  // count, lot and analytics pages of INV section 11.1 are all admin screens.
  for (const role of ['Vendors', 'Catalogue', 'Finance', 'Logistics', 'Warehouse', 'Support', 'SupportManager', 'ContentApprover', 'Content', 'AccountManager', 'Compliance', 'Agent', 'Risk', 'PlatformTeam', 'Operations', 'PrivacyOfficer', 'SecurityOfficer', 'Procurement', 'Marketing', 'Stock', 'Quality']) {
    try { await grantAsync('Security.AccessAdminPanel', role); } catch { /* role not seeded */ }
  }
  // "Administration.Core.Approvals.Act: Administrators and the roles named on approval steps"
  // (ADM chapter section 4). The roles named on the seeded chains are these, so they are granted
  // here rather than left ungranted, which would empty every approval queue (AC-ADM-006-01-01).
  for (const role of ['Finance', 'Compliance', 'Catalogue', 'Operations']) {
    try { await grantAsync('Administration.Core.Approvals.Act', role); } catch { /* role not seeded */ }
  }

  // "Misc.Catalogue.Promotions.CreateEditDelete / Misc.Catalogue.Feeds.CreateEditDelete:
  // Administrators" (CAT chapter section 4), while section 13 and US-CAT-033-02 put the work with
  // marketing staff. The grant below is the IAM-007 configuration for this prototype, the same
  // pattern as the Catalogue grant beneath it; the chapter's default role is unchanged.
  for (const p3 of ['Misc.Catalogue.Promotions.CreateEditDelete', 'Misc.Catalogue.Feeds.CreateEditDelete']) {
    try { await grantAsync(p3, 'Marketing'); } catch { /* permission not in the chapter tables */ }
  }
  // the compliance role maintains the regulatory metadata and certificates of CAT-019; section 4
  // gives the permission to Administrators and the role table names compliance staff as the people
  // who do the work, so the role is granted here (IAM-007 configuration, chapter default unchanged)
  try {
    await grantAsync('Misc.Catalogue.Compliance.CreateEditDelete', 'Compliance');
  } catch { /* permission not in the chapter tables */ }

  // the catalogue role runs the bulk edit (AC-ADM-001-02-01)
  for (const p2 of ['Catalog.ProductsView', 'Catalog.ProductsCreateEditDelete']) {
    try { await grantAsync(p2, 'Catalogue'); } catch { /* permission not in the chapter tables */ }
  }

  const roleBySpokenName = {
    administrators: 'Administrators',
    administrator: 'Administrators',
    vendors: 'Vendors',
    vendor: 'Vendors',
    registered: 'Registered',
    guests: 'Guests',
    finance: 'Finance',
    'finance staff': 'Finance',
    agent: 'Agent',
    agents: 'Agent',
    logistics: 'Logistics',
    warehouse: 'Warehouse',
    support: 'Support',
    compliance: 'Compliance',
    operations: 'Operations',
    'operations staff': 'Operations',
    'platform operator': 'PlatformTeam',
    platformoperator: 'PlatformTeam',
    catalogue: 'Catalogue',
    auditor: 'Auditor',
    auditors: 'Auditor',
    'platform team': 'PlatformTeam',
    platform: 'PlatformTeam',
    // the rest of the BR-IAM-050 product role catalogue, as the chapter tables name them
    accountmanager: 'AccountManager',
    'account manager': 'AccountManager',
    securityofficer: 'SecurityOfficer',
    'security officer': 'SecurityOfficer',
    privacyofficer: 'PrivacyOfficer',
    'privacy officer': 'PrivacyOfficer',
    supportmanager: 'SupportManager',
    'support manager': 'SupportManager',
    operationsmanager: 'OperationsManager',
    'operations manager': 'OperationsManager',
    tradebuyer: 'TradeBuyer',
    'trade buyer': 'TradeBuyer',
    risk: 'Risk',
    stock: 'Stock',
    quality: 'Quality',
    courier: 'Courier',
    marketing: 'Marketing',
    content: 'Content',
    contentapprover: 'ContentApprover',
    'content approver': 'ContentApprover',
    analyst: 'Analyst',
    procurement: 'Procurement',
    programme: 'Programme',
    agencyofficer: 'AgencyOfficer',
    'agency officer': 'AgencyOfficer',
    agencyadmin: 'AgencyAdmin',
    'agency administrator': 'AgencyAdmin',
    logisticsops: 'LogisticsOps',
    'logistics operations': 'LogisticsOps',
  };
  for (const p of registry.permissions) {
    // a permission named by two chapters takes the default roles of both: each chapter's
    // section 4 table is a source of truth for the roles it names
    for (const systemName of permissionNames(p.systemName)) {
      for (const spoken of p.defaultRoles) {
        const target = roleBySpokenName[spoken.trim().toLowerCase()];
        if (!target) continue;
        try {
          await grantAsync(systemName, target);
        } catch { /* a permission named in two modules is granted once */ }
      }
    }
  }
}

async function seedPackEntitiesAsync(report) {
  const { entities = {}, content = {} } = report;
  for (const lang of entities.languages ?? []) {
    await repository('Language').insertAsync({
      ...lang, limitedToStores: [], published: lang.published !== false,
    });
  }
  for (const cur of entities.currencies ?? []) {
    await repository('Currency').insertAsync({ ...cur, published: true });
  }
  for (const m of entities.shippingMethods ?? []) {
    await repository('ShippingMethod').insertAsync(m);
  }
  for (const p of entities.pickupPoints ?? []) {
    await repository('StorePickupPoint').insertAsync({
      ...p,
      // LOG-003 outlet extensions: capacity and closures (new entities in the real build)
      acceptsReturns: true,
      capacityParcels: 150,
      openNow: true,
      closedDays: p.closedDays ?? [],
      closedDates: p.closedDates ?? [],
      excludedProductIds: p.excludedProductIds ?? [],
      excludedCategoryIds: p.excludedCategoryIds ?? [],
    });
  }
  // PRD-INV-002 warehouses with their district and coordinates, and the PRD-LOG-003 link from
  // each outlet to the warehouse that serves it. Both are synthetic (P-5): no source states them.
  for (const w of entities.warehouses ?? []) {
    const warehouse = await repository('Warehouse').insertAsync({
      name: w.name,
      code: w.code,
      district: w.district,
      city: w.city,
      latitude: w.latitude,
      longitude: w.longitude,
      storeId: 1,
      synthetic: true,
    });
    // BR-INV-010: the code and the coordinates live in the WarehouseExtension row, which is
    // what IC-INV-05 reads
    await repository('WarehouseExtension').insertAsync({
      warehouseId: warehouse.id,
      code: w.code,
      latitude: w.latitude,
      longitude: w.longitude,
      facilityType: w.facilityType ?? 'Warehouse',
      storeId: 1,
      synthetic: true,
    });
    const outlet = w.servesOutlet
      ? await repository('StorePickupPoint').getOneAsync((p2) => p2.name === w.servesOutlet)
      : null;
    if (outlet) {
      await repository('PickupPointWarehouse').insertAsync({
        pickupPointId: outlet.id, warehouseId: warehouse.id, synthetic: true,
      });
      await repository('StorePickupPoint').updateAsync({ ...outlet, district: w.district });
    }
  }

  // PRD-LOG-002 fee tables, PRD-ORD-011 service levels, PRD-LOG-004 coverage areas and
  // PRD-LOG-005 delivery standards. Every amount, cut-off and transit day comes from the client
  // pack's deliveryFees block, which says plainly that no client value is stated in the
  // specification and that these are synthetic (P-5). Nothing here is a default in code.
  const fees = entities.deliveryFees ?? null;
  if (fees) {
    const methods = await repository('ShippingMethod').getAllAsync(() => true);
    const outlets = await repository('StorePickupPoint').getAllAsync(() => true);
    const areasByCounty = new Map();
    for (const district of fees.districts ?? []) {
      const serving = outlets
        .filter((o) => String(o.district ?? o.city ?? '').toLowerCase() === String(district.county).toLowerCase())
        .map((o) => o.id);
      const area = await repository('ServiceArea').insertAsync({
        countryId: null,
        stateProvinceId: null,
        county: district.county,
        postalCodePattern: null,
        locationType: district.locationType,
        allowedShippingMethodIds: methods.map((m2) => m2.id),
        servingStorePickupPointIds: serving,
        storeId: 1,
        synthetic: true,
      });
      areasByCounty.set(district.county, area);
    }
    for (const method of methods) {
      const isPickup = /pickup|collect/i.test(String(method.name));
      await repository('ServiceLevel').insertAsync({
        shippingMethodId: method.id,
        serviceCode: null,
        cutOffTime: fees.cutOffTime ?? null,
        handlingTimeDays: Number(fees.handlingTimeDays ?? 0),
        pickupDeadlineDays: Number(fees.pickupDeadlineDays ?? 0),
        escalationRoles: ['LogisticsOps'],
        workingWeekdays: fees.workingWeekdays ?? null,
        holidays: [],
        storeId: 1,
        synthetic: true,
      });
      const table = await repository('DeliveryFeeTable').insertAsync({
        shippingMethodId: method.id,
        basis: 'zone',
        version: 1,
        effectiveFromUtc: '2026-01-01T00:00:00.000Z',
        externalKey: null,
        storeId: 1,
        synthetic: true,
      });
      const components = isPickup
        ? [{ type: 'pickup', amount: Number(fees.pickupFee ?? 0) }]
        : [
          { type: 'base', amount: Number(fees.baseFee ?? 0) },
          { type: 'weight band', from: 0, to: 1000, rate: Number(fees.perKg ?? 0) },
          { type: 'location type', locationType: 'rural', amount: Number(fees.ruralSurcharge ?? 0) },
          { type: 'pickup', amount: Number(fees.pickupFee ?? 0) },
        ];
      for (const component of components) {
        await repository('DeliveryFeeComponent').insertAsync({
          feeTableId: table.id,
          type: component.type,
          from: component.from ?? null,
          to: component.to ?? null,
          amount: component.amount ?? null,
          rate: component.rate ?? null,
          serviceAreaId: null,
          locationType: component.locationType ?? null,
          storePickupPointId: null,
          storeId: 1,
          synthetic: true,
        });
      }
      const transit = Number(method.transitDays ?? 0);
      if (transit > 0) {
        for (const area of areasByCounty.values()) {
          await repository('DeliveryStandard').insertAsync({
            originId: null,
            serviceAreaId: area.id,
            shippingMethodId: method.id,
            transitMin: transit,
            transitMax: transit + Number(method.transitDaysSpread ?? 1),
            departureWeekdays: null,
            storeId: 1,
            synthetic: true,
          });
        }
      }
    }
  }

  // CHK-006 delivery windows and CHK-007 address attributes come from the pack layers that own
  // them (CHK section 10.2): windows per client, address attributes per country then client.
  // PRD-INV-005: the adjustment reason codes, which the INV chapter puts in the global pack
  for (const reason of entities.inventory?.adjustmentReasons ?? []) {
    await repository('StockAdjustmentReason').insertAsync({
      code: reason.code,
      name: reason.name ?? reason.code,
      direction: reason.direction ?? 'both',
      requiresNote: reason.requiresNote === true,
      storeId: 1,
    });
  }
  for (const w of entities.deliveryWindows ?? []) {
    await repository('DeliverySlotDefinition').insertAsync({ ...w, storeId: w.storeId ?? 1 });
  }
  for (const a of entities.addressAttributes ?? []) {
    await repository('AddressAttribute').insertAsync({ ...a, isActive: a.isActive !== false });
  }
  for (const a of entities.checkoutAttributes ?? []) {
    await repository('CheckoutAttribute').insertAsync({ ...a, isActive: a.isActive !== false });
  }
  for (const s of content.storefronts ?? []) {
    await repository('Store').insertAsync({
      ...s, sslEnabled: true, companyName: content.clientName,
    });
  }
}

async function seedCustomersAsync(clientId) {
  const common = [
    {
      email: 'buyer@example.com',
      firstName: 'Amina',
      lastName: 'Otieno',
      roles: ['Registered'],
      phone: '+254700000001',
      password: 'demo',
      addresses: [{
        firstName: 'Amina', lastName: 'Otieno', addressLine1: '12 Moi Avenue', city: 'Nairobi', county: 'Nairobi', country: 'Kenya', zip: '00100', phone: '+254700000001', landmark: 'Opposite the city market',
      }],
    },
    {
      // AC-PAY-006-03-01: letter of credit and escrow are offered only to a bulk buyer, and the
      // KTDA pack names the BulkBuyer role, so the synthetic data has someone in it (P-5)
      email: 'export.buyer@example.com',
      firstName: 'Noor',
      lastName: 'Al-Hassan',
      roles: ['Registered', 'BulkBuyer', 'TradeBuyer'],
      phone: '+254700000009',
      password: 'demo',
      company: 'Gulf Tea Importers LLC',
      addresses: [{
        firstName: 'Noor', lastName: 'Al-Hassan', addressLine1: '9 Corniche Road', city: 'Dubai', county: 'Dubai', country: 'Kenya', zip: '00100', phone: '+254700000009', landmark: 'Port district',
      }],
    },
    {
      email: 'company.buyer@example.com',
      firstName: 'Daniel',
      lastName: 'Phiri',
      roles: ['Registered', 'BusinessBuyer'],
      phone: '+265880000002',
      password: 'demo',
      company: 'Phiri Wholesale Ltd',
      creditLimit: 500000,
      addresses: [{
        firstName: 'Daniel', lastName: 'Phiri', addressLine1: 'Plot 44, Area 4', city: 'Lilongwe', county: 'Lilongwe', country: 'Malawi', phone: '+265880000002', landmark: 'Next to the Area 4 filling station',
      }],
    },
    {
      email: 'approver@example.com', firstName: 'Grace', lastName: 'Banda', roles: ['Registered', 'CompanyApprover'], phone: '+265880000003', password: 'demo', company: 'Phiri Wholesale Ltd',
    },
    // IAM-007: not every staff member is an Administrator. Each role carries only the
    // permissions its chapter grants it, which is what AC-ADM-001-01-01 is about - an area whose
    // native permission the user lacks is denied.
    { email: 'admin@example.com', firstName: 'Platform', lastName: 'Administrator', roles: ['Administrators', 'PlatformTeam'], password: 'demo' },
    // a second administrator: AC-ADM-011-04-01 needs an approver other than the author, and
    // BR-ADM-030 keeps one user to one step of an item, so the role needs two people in it
    { email: 'config.approver@example.com', firstName: 'Configuration', lastName: 'Approver', roles: ['Administrators'], password: 'demo' },
    // BR-PLT-020: a High-impact configuration change needs two approvers, neither of them the
    // requester, so the role needs a third person in it
    { email: 'config.approver2@example.com', firstName: 'Second', lastName: 'Approver', roles: ['Administrators'], password: 'demo' },
    { email: 'catalogue@example.com', firstName: 'Catalogue', lastName: 'Manager', roles: ['Catalogue'], password: 'demo' },
    {
      email: 'finance@example.com', firstName: 'Finance', lastName: 'Officer', roles: ['Finance'], password: 'demo', authorityLimits: { approval: 500000 },
    },
    // BR-PAY-080: a disbursement batch is approved by someone other than the person who uploaded
    // it, and Payments.Core.Disbursement.Approve is a Finance permission, so the role needs two
    // people in it (AC-PAY-022-01-02)
    {
      email: 'finance.approver@example.com', firstName: 'Finance', lastName: 'Approver', roles: ['Finance'], password: 'demo', authorityLimits: { approval: 500000 },
    },
    // LogisticsOps is the product catalogue role the TRK and LOG chapters grant their
    // permissions to (BR-IAM-050); Logistics is the staff group the console screens read
    { email: 'logistics@example.com', firstName: 'Logistics', lastName: 'Officer', roles: ['Logistics', 'LogisticsOps'], password: 'demo' },
    // PRD-LOG-024: a route list belongs to one courier, and a courier sees no other's round
    { email: 'courier.one@example.com', firstName: 'Yamikani', lastName: 'Phiri', roles: ['Courier'], password: 'demo' },
    { email: 'courier.two@example.com', firstName: 'Thoko', lastName: 'Nyirenda', roles: ['Courier'], password: 'demo' },
    { email: 'support@example.com', firstName: 'Support', lastName: 'Agent', roles: ['Support'], password: 'demo' },
    // PRD-RET-008: external escalation and the case file belong to a support manager
    { email: 'support.manager@example.com', firstName: 'Support', lastName: 'Manager', roles: ['SupportManager'], password: 'demo' },
    { email: 'auditor@example.com', firstName: 'External', lastName: 'Auditor', roles: ['Auditor'], password: 'demo' },
    {
      email: 'operations@example.com', firstName: 'Operations', lastName: 'Supervisor', roles: ['Operations'], password: 'demo', authorityLimits: { approval: 250000 },
    },
    {
      email: 'compliance@example.com', firstName: 'Compliance', lastName: 'Officer', roles: ['Compliance'], password: 'demo', authorityLimits: { approval: 1000000 },
    },
    // the SEC chapter's own roles: the privacy officer holds the data-protection permissions and
    // the security officer the sign-in and audit ones
    { email: 'privacy@example.com', firstName: 'Privacy', lastName: 'Officer', roles: ['PrivacyOfficer'], password: 'demo' },
    // the PAY chapter's risk staff: risk rules, thresholds and the review queue
    { email: 'risk@example.com', firstName: 'Risk', lastName: 'Analyst', roles: ['Risk'], password: 'demo' },
    // the SEL chapter's procurement staff: the approved supplier panels are theirs alone
    // (section 4: Marketplace.Core.Panels.CreateEditDelete, default role Procurement)
    { email: 'procurement@example.com', firstName: 'Procurement', lastName: 'Officer', roles: ['Procurement'], password: 'demo' },
    // a seller signs in to the admin area, where the Vendors role scopes what they see
    {
      email: 'seller@example.com', firstName: 'Seller', lastName: 'Account', roles: ['Registered', 'Vendors'], password: 'demo', vendorName: 'Chikondi Crafts',
    },
    { email: 'security@example.com', firstName: 'Security', lastName: 'Officer', roles: ['SecurityOfficer'], password: 'demo' },
    // the CAT chapter's marketing staff: they decide promoted placements and run the feeds
    // (section 13 names them as the recipient of a failed feed run)
    { email: 'marketing@example.com', firstName: 'Marketing', lastName: 'Officer', roles: ['Marketing'], password: 'demo' },
    // PRD-ORD-023 and PRD-ORD-024: the officer who runs group deals and the scheme programmes
    { email: 'programme@example.com', firstName: 'Programme', lastName: 'Officer', roles: ['Programme'], password: 'demo' },
    // the INV chapter's own roles (section 4): stock staff plan counts and approve adjustments,
    // warehouse staff receive, transfer and count, and quality staff decide a batch
    { email: 'stock@example.com', firstName: 'Stock', lastName: 'Controller', roles: ['Stock'], password: 'demo' },
    { email: 'warehouse@example.com', firstName: 'Warehouse', lastName: 'Operative', roles: ['Warehouse'], password: 'demo' },
    { email: 'quality@example.com', firstName: 'Quality', lastName: 'Officer', roles: ['Quality'], password: 'demo' },
    // PRD-EGV section 4: agency users are customers with Customer.VendorId set to their agency
    // vendor. Two agencies, so BR-EGV-011 ("only users of their own agency") can be shown.
    {
      email: 'agency.admin@example.com', firstName: 'Agency', lastName: 'Administrator', roles: ['AgencyAdmin'], password: 'demo', vendorName: 'Registrar General',
    },
    {
      email: 'agency.officer@example.com', firstName: 'Agency', lastName: 'Officer', roles: ['AgencyOfficer'], password: 'demo', vendorName: 'Registrar General',
    },
    {
      email: 'agency.admin2@example.com', firstName: 'Second agency', lastName: 'Administrator', roles: ['AgencyAdmin'], password: 'demo', vendorName: 'Road Traffic Directorate',
    },
    // the MKT chapter's own roles (section 4): content staff write the pages, the approver
    // decides a revision, and a second approver is needed because nobody approves their own
    { email: 'content@example.com', firstName: 'Content', lastName: 'Editor', roles: ['Content'], password: 'demo' },
    { email: 'content.approver@example.com', firstName: 'Content', lastName: 'Approver', roles: ['ContentApprover'], password: 'demo' },
    { email: 'marketing2@example.com', firstName: 'Marketing', lastName: 'Assistant', roles: ['Marketing'], password: 'demo' },
  ];
  const clientSpecific = clientId === 'MPC'
    ? [{
      email: 'agent.lilongwe@example.com', firstName: 'Tadala', lastName: 'Mvula', roles: ['Administrators', 'Agent'], password: 'demo', outlet: 'Lilongwe Post Office',
    }]
    : [{
      email: 'depot.nairobi@example.com', firstName: 'Joseph', lastName: 'Kariuki', roles: ['Logistics'], password: 'demo', outlet: 'KTDA Nairobi Depot',
    }];

  const { newSalt, hashPassword } = await import('../../plugins/product-iam/services/passwords.js');
  for (const c of [...common, ...clientSpecific]) {
    const { password, vendorName, ...rest } = c;
    if (vendorName) rest.vendorName = vendorName;
    const customer = await repository('Customer').insertAsync({
      ...rest, password: null, active: true, deleted: false, isSystemAccount: false, synthetic: true,
    });
    // BR-SEC-001: the password is a salted SHA-512 hash in CustomerPassword, never a clear value
    if (password) {
      const passwordSalt = newSalt();
      await repository('CustomerPassword').insertAsync({
        customerId: customer.id,
        passwordFormat: 'Hashed',
        hashedPasswordFormat: 'SHA512',
        passwordSalt,
        password: hashPassword(password, passwordSalt),
        createdOnUtc: new Date().toISOString(),
      });
    }
  }
}


/**
 * The permission system names a chapter's section 4 cell lists. A fragment after a slash keeps
 * the settings class of the fragment before it (the native view / create-edit-delete split), a
 * semicolon starts a new class, and the prose a cell carries is not a name.
 */
export function permissionNames(cell) {
  const text = String(cell ?? '')
    // the prose tail a cell can end with, after an em dash
    .replace(/\s+[—-]\s+the\s.*$/i, '')
    // "(bundled Misc.News plugin, Plugins/Nop.Plugin.Misc.News/NewsDefaults.cs:139-140)"
    .replace(/\([^)]*\)/g, ' ');
  const out = [];
  let currentClass = null;
  /* eslint-disable no-restricted-syntax */
  for (const group of text.split(';')) {
    // the class carries across a semicolon too, until a fragment names one of its own
    for (const piece of group.split('/')) {
      const name = piece.trim();
      if (!name) continue;
      // a name is <Class>.<Property> or a bare property that inherits the class before it
      if (!/^[A-Za-z][A-Za-z0-9.]*$/.test(name)) continue;
      if (name.includes('.')) {
        currentClass = name.slice(0, name.lastIndexOf('.'));
        out.push(name);
        continue;
      }
      if (!currentClass) continue;
      out.push(`${currentClass}.${name}`);
    }
  }
  return out;
}

export async function seedAsync({ clientId, report }) {
  return withAuditContextAsync({ installing: true, actor: 'installation', actorRole: 'System' }, () => seedInnerAsync({ clientId, report }));
}

async function seedInnerAsync({ clientId, report }) {
  await resetStore();
  await seedSecurityAsync();
  await seedPackEntitiesAsync(report);
  await seedCustomersAsync(clientId);

  // The native Country rows the address book and PRD-IAM-024 need. BR-IAM-121 requires
  // Country.SubjectToVat to be reviewed for every country rather than left at a default, so each
  // row below carries the reviewed value for the countries these two clients trade in.
  for (const c of [
    { name: 'Malawi', twoLetterIsoCode: 'MW', threeLetterIsoCode: 'MWI', subjectToVat: true },
    { name: 'Kenya', twoLetterIsoCode: 'KE', threeLetterIsoCode: 'KEN', subjectToVat: true },
    { name: 'South Africa', twoLetterIsoCode: 'ZA', threeLetterIsoCode: 'ZAF', subjectToVat: true },
    { name: 'Zambia', twoLetterIsoCode: 'ZM', threeLetterIsoCode: 'ZMB', subjectToVat: true },
  ]) {
    await repository('Country').insertAsync({
      ...c, published: true, allowsBilling: true, allowsShipping: true, subjectToVatReviewedBy: 'BR-IAM-121',
    });
  }

  // The regions or districts of the pack's own country (PRD-PLT-009 imports more later). They
  // are inserted after the countries so that each row names the country it belongs to.
  const countryLayer = (report.chain ?? []).find((p) => p.layer === 'country');
  const packCountry = countryLayer
    ? await repository('Country').getOneAsync((c) => c.twoLetterIsoCode === String(countryLayer.id).toUpperCase())
    : null;
  for (const state of report.entities?.statesProvinces ?? []) {
    await repository('StateProvince').insertAsync({
      name: state, countryId: packCountry?.id ?? null, published: true,
    });
  }

  // The native Topic rows the storefront pages and the CHK-009 checkout notices point at. The
  // client texts were not supplied (T-MISS), so each body says so rather than inventing policy.
  for (const topic of [
    { systemName: 'ConditionsOfUse', title: 'Conditions of use' },
    { systemName: 'PrivacyInfo', title: 'Privacy notice' },
    { systemName: 'ShippingInfo', title: 'Shipping and returns' },
    { systemName: 'AboutUs', title: 'About us' },
    { systemName: 'ReturnsAndRefunds', title: 'Returns and refunds policy' },
    { systemName: 'ETransactionsNotice', title: 'Your rights when buying online' },
  ]) {
    await repository('Topic').insertAsync({
      ...topic,
      body: `${topic.title}: the client text has not been supplied, so this page is a placeholder.`,
      published: true,
      includeInFooterColumn1: true,
      placeholder: true,
      storeId: 1,
    });
  }

  // PRD-IAM-016 and PRD-IAM-017: the policy versions MKT-008 supplies through IC-MKT-03, the
  // native GdprConsent rows and the quotes and return requests of the bundled Misc.RFQ plugin.
  for (const v of [
    {
      policySystemName: 'ConditionsOfUse', versionNo: 1, reacceptanceRequired: false, published: true, effectiveFromUtc: '2025-01-01T00:00:00.000Z',
    },
    {
      policySystemName: 'PrivacyPolicy', versionNo: 1, reacceptanceRequired: false, published: true, effectiveFromUtc: '2025-01-01T00:00:00.000Z',
    },
    {
      policySystemName: 'VendorTermsOfService', versionNo: 1, reacceptanceRequired: false, published: true, effectiveFromUtc: '2025-01-01T00:00:00.000Z',
    },
  ]) await repository('PolicyVersion').insertAsync({ ...v, storeId: 1, suppliedBy: 'PRD-MKT-008' });

  for (const c of [
    {
      systemName: 'MarketingConsent', message: 'I agree to receive offers and news', isRequired: false, displayOnCustomerInfoPage: true, isMarketing: true, displayOrder: 1,
    },
    {
      systemName: 'PersonalisationConsent', message: 'I agree to personalised recommendations', isRequired: false, displayOnCustomerInfoPage: true, isMarketing: false, displayOrder: 2,
    },
    {
      systemName: 'ServiceTermsConsent', message: 'I accept the conditions of use', isRequired: true, displayOnCustomerInfoPage: true, isMarketing: false, displayOrder: 3,
    },
  ]) await repository('GdprConsent').insertAsync(c);

  // PRD-ADM-001: the console's own data - scheduled tasks, the system log and page widgets.
  // Names and intervals are the nopCommerce 5.00.1 defaults; ScheduleTask has no store scope.
  for (const t of [
    { name: 'Send emails', seconds: 60, type: 'Nop.Services.Messages.QueuedMessagesSendTask' },
    { name: 'Keep alive', seconds: 300, type: 'Nop.Services.Common.KeepAliveTask' },
    { name: 'Delete guests', seconds: 600, type: 'Nop.Services.Customers.DeleteGuestsTask' },
    { name: 'Clear cache', seconds: 600, type: 'Nop.Services.Caching.ClearCacheTask' },
    { name: 'Clear log', seconds: 3600, type: 'Nop.Services.Logging.ClearLogTask' },
    { name: 'Update currency exchange rates', seconds: 3600, type: 'Nop.Services.Directory.UpdateExchangeRateTask' },
    { name: 'Pack loader: apply pending configuration pack', seconds: 1800, type: 'Product.PLT.ApplyPackTask', productTask: 'PRD-PLT-003' },
    { name: 'Tracking: poll carrier events', seconds: 900, type: 'Product.TRK.PollCarrierEventsTask', productTask: 'PRD-TRK-002' },
  ]) {
    await repository('ScheduleTask').insertAsync({
      ...t,
      enabled: true,
      stopOnError: false,
      lastStartUtc: null,
      lastEndUtc: null,
      lastSuccessUtc: null,
      lastError: null,
      synthetic: true,
    });
  }
  for (const l of [
    { logLevel: 'Information', shortMessage: 'Application started', fullMessage: 'The prototype started and applied the client configuration pack.' },
    { logLevel: 'Information', shortMessage: 'Configuration pack applied', fullMessage: 'The configuration layers were merged in order: global, country, vertical, client, store.' },
    { logLevel: 'Warning', shortMessage: 'Mock adapter not configured for a real sandbox', fullMessage: 'Every external system is a mock (decision P-3).' },
    { logLevel: 'Error', shortMessage: 'Payment callback for an unknown reference', fullMessage: 'A callback arrived for a provider reference with no transaction. Synthetic sample.' },
  ]) {
    await repository('Log').insertAsync({ ...l, ipAddress: '127.0.0.1', pageUrl: '/', customerId: null, createdOnUtc: new Date().toISOString(), synthetic: true });
  }
  for (const w of [
    { systemName: 'Widgets.NivoSlider', friendlyName: 'Nivo slider', widgetZones: ['home_page_top'], displayOrder: 1, isActive: true },
    { systemName: 'Product.MKT.PolicyNotice', friendlyName: 'Policy notice (MKT-008)', widgetZones: ['checkout_confirm_bottom'], displayOrder: 2, isActive: true, feature: 'PRD-MKT-008' },
    { systemName: 'Product.CRM.CustomerBlock', friendlyName: 'Support block on the customer page (CRM-003)', widgetZones: ['admin_customer_details_block'], displayOrder: 3, isActive: true, feature: 'PRD-CRM-003' },
    { systemName: 'Product.TRK.OrderTracking', friendlyName: 'Tracking on the order page (TRK-001)', widgetZones: ['orderdetails_page_overview'], displayOrder: 4, isActive: false, feature: 'PRD-TRK-001' },
  ]) {
    await repository('Widget').insertAsync({ ...w, synthetic: true });
  }

  const catalogue = clientId === 'KTDA' ? ktdaCatalogue : mpcCatalogue;
  for (const vendor of catalogue.vendors) {
    await repository('Vendor').insertAsync({ ...vendor, active: true, synthetic: true });
  }
  // a seller account is linked to its vendor record, which the catalogue seeds after the people
  const vendorRows = await repository('Vendor').getAllAsync();
  for (const staff of await repository('Customer').getAllAsync((c) => c.vendorName && !c.vendorId)) {
    const vendor = vendorRows.find((v) => v.name === staff.vendorName) ?? vendorRows[0];
    if (vendor) await repository('Customer').updateAsync({ ...staff, vendorId: vendor.id });
  }
  // PRD-CAT-020: the producer records and their story pages, and the product mapped to its producer
  for (const producer of catalogue.producers ?? []) {
    await repository('Manufacturer').insertAsync({
      id: producer.id,
      name: producer.name,
      description: producer.description,
      storyTopicSystemName: producer.storyTopicSystemName,
      published: true,
      displayOrder: 1,
      synthetic: true,
    });
    await repository('Topic').insertAsync({
      systemName: producer.storyTopicSystemName,
      title: producer.storyTitle,
      body: `${producer.storyTitle}: the client text has not been supplied, so this page is a placeholder.`,
      published: true,
      placeholder: true,
      storeId: 1,
    });
  }
  for (const category of catalogue.categories) {
    await repository('Category').insertAsync({ ...category, published: true, synthetic: true });
  }
  for (const product of catalogue.products) {
    const producer = (catalogue.producers ?? [])
      .find((pr) => Number(pr.forVendorId) === Number(product.vendorId));
    await repository('Product').insertAsync({
      ...product,
      manufacturerId: product.manufacturerId ?? producer?.id ?? null,
      published: true,
      synthetic: true,
      stockQuantity: product.stockQuantity ?? 120,
      manageInventoryMethod: product.manageInventoryMethod ?? 'ManageStock',
    });
  }
  // PRD-INV-002 / PRD-SRC-004: where the stock of each product sits. Spread across the
  // warehouses of the client, so the district and nearby-pickup filters have something to read.
  // Synthetic (P-5).
  const warehouseRows = await repository('Warehouse').getAllAsync(() => true);
  if (warehouseRows.length > 0) {
    let index = 0;
    for (const product of catalogue.products) {
      const warehouse = warehouseRows[index % warehouseRows.length];
      index += 1;
      const stored = await repository('Product').getByIdAsync(Number(product.id));
      if (!stored) continue;
      await repository('Product').updateAsync({ ...stored, useMultipleWarehouses: true });
      await repository('ProductWarehouseInventory').insertAsync({
        productId: product.id,
        warehouseId: warehouse.id,
        stockQuantity: stored.stockQuantity ?? 120,
        reservedQuantity: 0,
        synthetic: true,
      });
    }
  }

  // PRD-SRC-001: synthetic product tags, so the tag pages and the tag search have something to
  // show. No client tag list was supplied (P-5).
  const TAGS = clientId === 'KTDA'
    ? { 11: ['retail pack'], 12: ['bulk'], 111: ['black tea'], 112: ['green tea'], 113: ['speciality'] }
    : { 21: ['local'], 211: ['coffee'], 22: ['postal'], 23: ['services'] };
  for (const product of catalogue.products) {
    const wanted = [...new Set((product.categoryIds ?? []).flatMap((id) => TAGS[id] ?? []))];
    for (const name of wanted) {
      // eslint-disable-next-line no-await-in-loop
      const existing = await repository('ProductTag')
        .getOneAsync((t) => String(t.name).toLowerCase() === name.toLowerCase());
      // eslint-disable-next-line no-await-in-loop
      const tag = existing ?? await repository('ProductTag').insertAsync({
        name, synthetic: true, createdOnUtc: new Date().toISOString(),
      });
      // eslint-disable-next-line no-await-in-loop
      await repository('ProductProductTagMapping').insertAsync({
        productId: product.id, productTagId: tag.id,
      });
    }
  }
  for (const priceList of catalogue.priceLists ?? []) {
    await repository('PriceList').insertAsync({ ...priceList, synthetic: true });
  }

  // PRD-ADM-002 to PRD-ADM-012: rule sets, transaction types, eligibility, approval chains,
  // workflow definitions, exceptions, alert rules and the template library. Last, because the
  // quota and the template analytics are seeded against the catalogue above.
  const adm = await seedAdmAsync({ clientId });

  // PRD-ORD-002 and PRD-ORD-003: the order stage model and the reason codes are configuration
  // (the pack row "Order status model and reason codes"), so they are installed from the pack the
  // platform applied, never written in code.
  const stageModel = report.entities?.orderStages ?? null;
  if (stageModel) {
    const { saveStageModelAsync } = await import('../../plugins/product-ord/services/stages.js');
    await saveStageModelAsync({
      stages: stageModel.stages ?? [],
      confirmationRule: stageModel.confirmationRule ?? null,
      acceptanceEnabled: stageModel.acceptanceEnabled ?? null,
      acceptanceWindowDays: stageModel.acceptanceWindowDays ?? null,
      snapshotStages: stageModel.snapshotStages ?? null,
      storeId: 1,
      system: true,
    });
  }
  // PRD-ORD-015, PRD-ORD-024 and PRD-ORD-026: the request types, the schemes and the Incoterm
  // list are configuration, so they come from the applied pack
  const programmes = await import('../../plugins/product-ord/services/programmes.js');
  for (const type of report.entities?.requestTypes?.types ?? []) {
    await programmes.saveRequestTypeAsync({ ...type, storeId: 1, system: true });
  }
  for (const scheme of report.entities?.schemes?.schemes ?? []) {
    await programmes.saveSchemeAsync({ ...scheme, storeId: 1, system: true });
  }
  for (const term of report.entities?.incoterms?.terms ?? []) {
    await programmes.saveIncotermAsync({ ...term, storeId: 1, system: true });
  }

  // PRD-ORD-016, ORD-020 and ORD-025: the document templates belong to PRD-DOC-001 and are
  // configuration, so they come from the applied pack (one set per business model).
  const contracts = await import('../../plugins/product-ord/services/contracts.js');
  for (const template of report.entities?.documentTemplates?.templates ?? []) {
    // eslint-disable-next-line no-await-in-loop
    await contracts.saveContractTemplateAsync({ ...template, storeId: 1, system: true });
  }

  // PRD-RET-001 to 008: the return reasons and actions, the eligibility rules, the shipping
  // models and destinations, the fee rules, the issue types, the service levels and the
  // escalation matrix are configuration, so they come from the applied pack.
  const retBlock = report.entities?.returns ?? null;
  if (retBlock) {
    const ret = {
      eligibility: await import('../../plugins/product-ret/services/eligibility.js'),
      fees: await import('../../plugins/product-ret/services/fees.js'),
      logistics: await import('../../plugins/product-ret/services/logistics.js'),
      cases: await import('../../plugins/product-ret/services/cases.js'),
    };
    for (const reason of retBlock.reasons ?? []) {
      await repository('ReturnRequestReason').insertAsync({ ...reason, storeId: 1 });
    }
    for (const action of retBlock.actions ?? []) {
      await repository('ReturnRequestAction').insertAsync({ ...action, storeId: 1 });
    }
    for (const rule of retBlock.rules ?? []) {
      await ret.eligibility.saveRuleAsync({ ...rule, storeId: 1, system: true });
    }
    for (const model of retBlock.shippingModels ?? []) {
      await ret.logistics.saveShippingModelAsync({ ...model, storeId: 1, system: true });
    }
    for (const rule of retBlock.destinationRules ?? []) {
      await ret.logistics.saveDestinationRuleAsync({ ...rule, storeId: 1, system: true });
    }
    for (const rule of retBlock.feeRules ?? []) {
      await ret.fees.saveFeeRuleAsync({ ...rule, storeId: 1, system: true });
    }
    for (const type of retBlock.issueTypes ?? []) {
      await ret.cases.saveIssueTypeAsync({ ...type, storeId: 1, system: true });
    }
    for (const policy of retBlock.slaPolicies ?? []) {
      await ret.cases.saveSlaPolicyAsync({ ...policy, storeId: 1, system: true });
    }
    for (const level of retBlock.escalationLevels ?? []) {
      await ret.cases.saveEscalationLevelAsync({ ...level, storeId: 1, system: true });
    }
    for (const rule of retBlock.triageRules ?? []) {
      await ret.cases.saveTriageRuleAsync({ ...rule, storeId: 1, system: true });
    }
  }

  const reasonBlock = report.entities?.reasonCodes ?? null;
  if (reasonBlock) {
    const { saveReasonCodeAsync } = await import('../../plugins/product-ord/services/interventions.js');
    for (const code of reasonBlock.codes ?? []) {
      // eslint-disable-next-line no-await-in-loop
      await saveReasonCodeAsync({ ...code, storeId: 1, system: true });
    }
    const { saveSettingAsync } = await import('../../core/settings.js');
    await saveSettingAsync('ord.interventionsneedingapproval', reasonBlock.interventionsNeedingApproval ?? [], 1);
  }

  return {
    clientId,
    counts: {
      vendors: catalogue.vendors.length,
      categories: catalogue.categories.length,
      products: catalogue.products.length,
      priceLists: (catalogue.priceLists ?? []).length,
      customers: (await repository('Customer').getAllAsync()).length,
      roles: (await repository('CustomerRole').getAllAsync()).length,
      permissions: (await repository('PermissionRecord').getAllAsync()).length,
      pickupPoints: (await repository('StorePickupPoint').getAllAsync()).length,
      languages: (await repository('Language').getAllAsync()).length,
      currencies: (await repository('Currency').getAllAsync()).length,
      scheduleTasks: (await repository('ScheduleTask').getAllAsync()).length,
      logEntries: (await repository('Log').getAllAsync()).length,
      widgets: (await repository('Widget').getAllAsync()).length,
      orderStages: (await repository('OrderStageDefinition').getAllAsync()).length,
      reasonCodes: (await repository('ReasonCode').getAllAsync()).length,
      requestTypes: (await repository('RequestType').getAllAsync()).length,
      incoterms: (await repository('Incoterm').getAllAsync()).length,
      documentTemplates: (await repository('DocumentTemplate').getAllAsync()).length,
      returnReasons: (await repository('ReturnRequestReason').getAllAsync()).length,
      returnShippingModels: (await repository('ReturnShippingModel').getAllAsync()).length,
      issueTypes: (await repository('IssueType').getAllAsync()).length,
      ...adm,
    },
    placeholders: catalogue.placeholders ?? [],
  };
}
