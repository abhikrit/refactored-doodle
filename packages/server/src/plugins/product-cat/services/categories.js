// PRD-CAT-001 category taxonomy.
//
// BR-CAT-001: a category is shown to a shopper only if it is published, allowed by the ACL for one
// of the shopper's roles and mapped to the current store. The flags are the native ones
// (Category.Published, SubjectToAcl with AclRecord, LimitedToStores with StoreMapping), and
// catalogsettings.ignoreacl / ignorestorelimitations switch the two checks off, as in 5.00.1.
//
// Implementation in the chapter is "Configuration - None": the tree, its localized names and its
// slugs are native. This service is the native behaviour of those screens, not a second taxonomy.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';

const now = () => new Date().toISOString();
const categoryRepo = () => repository('Category');

/** The native slug maker: lower case, words joined by hyphens, nothing else kept. */
export const seNameOf = (value) => String(value ?? '')
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[^a-z0-9\s-]/g, '')
  .trim()
  .replace(/\s+/g, '-')
  .replace(/-+/g, '-');

/**
 * Native ValidateSeNameAsync: a slug already taken by another entity gets a number after it, so
 * two categories with the same name do not fight over one address.
 */
export async function validateSeNameAsync({
  name, entityName = 'Category', entityId = null,
}) {
  const wanted = seNameOf(name);
  if (!wanted) return { seName: '', unique: true };
  const taken = await repository('UrlRecord').getAllAsync((r) => r.slug?.startsWith(wanted));
  const clash = taken.filter((r) => !(r.entityName === entityName && Number(r.entityId) === Number(entityId)));
  if (clash.length === 0) return { seName: wanted, unique: true };
  let suffix = 2;
  while (clash.some((r) => r.slug === `${wanted}-${suffix}`)) suffix += 1;
  return { seName: `${wanted}-${suffix}`, unique: false, wanted };
}

async function writeUrlRecordAsync({
  entityName, entityId, slug, languageId = 0,
}) {
  const existing = await repository('UrlRecord').getOneAsync((r) => r.entityName === entityName
    && Number(r.entityId) === Number(entityId) && Number(r.languageId ?? 0) === Number(languageId));
  if (existing) {
    return repository('UrlRecord').updateAsync({ ...existing, slug, isActive: true });
  }
  return repository('UrlRecord').insertAsync({
    entityName, entityId: Number(entityId), slug, languageId: Number(languageId), isActive: true,
  });
}

/**
 * AC-CAT-001-01-01 and 01-04: a category is created or changed by a holder of
 * Catalog.CategoriesCreateEditDelete and by nobody else; the parent, the localized names, the ACL
 * and the store mapping are saved with it.
 */
export async function saveCategoryAsync({
  id = null, name, parentCategoryId = 0, displayOrder = 0, published = true,
  localizedNames = {}, pictureId = null, subjectToAcl = false, limitedToCustomerRoles = [],
  limitedToStores = [], customer = null, actor = null, storeId = 1,
}) {
  const allowed = await authorizeAsync('Catalog.CategoriesCreateEditDelete', customer);
  if (allowed !== true) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.CategoriesCreateEditDelete',
      message: 'Access denied: Catalog.CategoriesCreateEditDelete is required.',
      nothingChanged: true,
      native: 'CheckPermission',
    };
  }
  if (!name) return { ok: false, message: 'a category carries a name' };
  const existing = id ? await categoryRepo().getByIdAsync(Number(id)) : null;
  const slug = await validateSeNameAsync({ name, entityId: existing?.id ?? null });
  const row = {
    name,
    parentCategoryId: Number(parentCategoryId ?? 0),
    displayOrder: Number(displayOrder ?? 0),
    published: published === true,
    localizedNames,
    pictureId,
    subjectToAcl: subjectToAcl === true,
    limitedToCustomerRoles,
    limitedToStores: limitedToStores.map(Number),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await categoryRepo().updateAsync({ ...existing, ...row })
    : await categoryRepo().insertAsync({ ...row, createdOnUtc: now() });
  await writeUrlRecordAsync({ entityName: 'Category', entityId: saved.id, slug: slug.seName });
  await auditAsync({
    event: 'AUD-CAT-013',
    area: 'CAT',
    feature: 'PRD-CAT-001',
    entity: 'Category',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
    before: existing ? { name: existing.name, published: existing.published } : null,
    after: { name: saved.name, parentCategoryId: saved.parentCategoryId, published: saved.published },
  });
  return {
    ok: true,
    category: saved,
    seName: slug.seName,
    seNameUnique: slug.unique,
    wantedSeName: slug.wanted ?? slug.seName,
  };
}

/** AC-CAT-001-01-02: the name in the shopper's language, or the default name where it is empty. */
export const localizedNameOf = (category, languageId = null) => {
  if (languageId === null || languageId === undefined) return category.name;
  const value = (category.localizedNames ?? {})[String(languageId)];
  return value === undefined || value === null || String(value).trim() === '' ? category.name : value;
};

/** BR-CAT-001, as the native checks do it. */
export async function visibleToAsync({
  category, customer = null, storeId = 1,
}) {
  if (category.published !== true) return { visible: false, why: 'the category is not published' };
  const ignoreAcl = await getSettingAsync('catalogsettings.ignoreacl', storeId);
  const ignoreStores = await getSettingAsync('catalogsettings.ignorestorelimitations', storeId);
  if (category.subjectToAcl === true && ignoreAcl !== true) {
    const allowed = category.limitedToCustomerRoles ?? [];
    const roles = customer?.roles ?? ['Guests'];
    if (allowed.length > 0 && !allowed.some((role) => roles.includes(role))) {
      return { visible: false, why: 'the category is limited to other customer roles' };
    }
  }
  const limited = (category.limitedToStores ?? []).map(Number);
  if (limited.length > 0 && ignoreStores !== true && !limited.includes(Number(storeId))) {
    return { visible: false, why: 'the category belongs to another store' };
  }
  return { visible: true };
}

/** The tree a shopper sees, in display order (AC-CAT-001-02-01 to 02-03). */
export async function categoryTreeForAsync({ customer = null, storeId = 1 } = {}) {
  const all = await categoryRepo().getAllAsync(() => true);
  const visible = [];
  const hidden = [];
  for (const category of all) {
    // eslint-disable-next-line no-await-in-loop
    const verdict = await visibleToAsync({ category, customer, storeId });
    if (verdict.visible) visible.push(category);
    else hidden.push({ id: category.id, name: category.name, why: verdict.why });
  }
  const order = (a, b) => (Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))
    || String(a.name).localeCompare(String(b.name));
  const roots = visible.filter((c) => !c.parentCategoryId).sort(order);
  return {
    ok: true,
    tree: roots.map((root) => ({
      ...root,
      children: visible.filter((c) => Number(c.parentCategoryId) === Number(root.id)).sort(order),
    })),
    visible,
    hidden,
    rule: 'BR-CAT-001',
  };
}

/**
 * AC-CAT-001-03-01: the category page - its subcategories and its published products, in display
 * order.
 */
export async function categoryPageAsync({
  categoryId, customer = null, storeId = 1, languageId = null,
}) {
  const category = await categoryRepo().getByIdAsync(Number(categoryId));
  if (!category) return { ok: false, notFound: true, message: 'no such category' };
  const verdict = await visibleToAsync({ category, customer, storeId });
  if (!verdict.visible) {
    return {
      ok: false, notFound: true, why: verdict.why, rule: 'BR-CAT-001',
    };
  }
  const all = await categoryRepo().getAllAsync(() => true);
  const children = [];
  for (const child of all.filter((c) => Number(c.parentCategoryId) === Number(category.id))) {
    // eslint-disable-next-line no-await-in-loop
    const childVerdict = await visibleToAsync({ category: child, customer, storeId });
    if (childVerdict.visible) children.push(child);
  }
  const products = (await repository('Product').getAllAsync((p) => p.published === true
    && p.deleted !== true
    && (p.categoryIds ?? []).map(Number).includes(Number(category.id))))
    .sort((a, b) => (Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))
      || String(a.name).localeCompare(String(b.name)));
  return {
    ok: true,
    category: { ...category, displayName: localizedNameOf(category, languageId) },
    subcategories: children
      .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))
      .map((c) => ({ ...c, displayName: localizedNameOf(c, languageId) })),
    products,
    orderedBy: 'DisplayOrder',
  };
}

export const categoriesAdminAsync = () => categoryRepo().getAllAsync(() => true);
