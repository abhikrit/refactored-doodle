// PRD-CAT-023 listing version history and autosave.
//
// BR-CAT-014: every save of a product writes a version snapshot - the product fields, the
// localized values, the category and specification mappings, the tier prices and the picture
// references - whatever path saved it (form, import, API, restore). Restoring writes a new
// version and is subject to the lifecycle rules. Autosave writes only to a per-user draft buffer
// and never to the product.
// BR-CAT-019: a save by someone who opened the form before another person saved it is refused
// with Cat.EditConflict, as the ModelReceivedEvent veto does on Edit [POST].

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';

const now = () => new Date().toISOString();
const versionRepo = () => repository('ProductVersion');
const bufferRepo = () => repository('ProductDraftBuffer');
const productRepo = () => repository('Product');

/** Where a version came from. */
export const VERSION_SOURCE = {
  form: 'form',
  import: 'import',
  api: 'api',
  restore: 'restore',
  wizard: 'wizard',
  bulkEdit: 'bulk edit',
};

/** The fields of the product record a snapshot keeps. */
export const SNAPSHOT_FIELDS = [
  'name', 'shortDescription', 'fullDescription', 'sku', 'gtin', 'price', 'oldPrice',
  'stockQuantity', 'manageInventoryMethod', 'weightKg', 'length', 'width', 'height',
  'published', 'callForPrice', 'metaTitle', 'metaDescription', 'metaKeywords', 'seName',
  'orderMinimumQuantity', 'orderMaximumQuantity', 'vendorId', 'taxCategoryId',
];

async function snapshotAsync(product) {
  const productId = Number(product.id);
  const fields = {};
  for (const field of SNAPSHOT_FIELDS) fields[field] = product[field] ?? null;
  const specifications = (await repository('ProductSpecificationAttribute')
    .getAllAsync((s) => Number(s.productId) === productId))
    .map((s) => ({
      specificationAttributeId: s.specificationAttributeId,
      optionId: s.specificationAttributeOptionId ?? s.optionId ?? null,
      customValue: s.customValue ?? null,
      allowFiltering: s.allowFiltering === true,
    }));
  // tier prices live on the product record in this prototype, as the seed writes them, and in a
  // TierPrice row where one exists; both go into the snapshot
  const tierRows = await repository('TierPrice')
    .getAllAsync((t) => Number(t.productId) === productId);
  const tierPrices = [...(product.tierPrices ?? []), ...tierRows].map((t) => ({
    quantity: t.quantity,
    price: t.price,
    customerRole: t.customerRole ?? null,
    customerRoleId: t.customerRoleId ?? null,
    storeId: t.storeId ?? null,
    startDateTimeUtc: t.startDateTimeUtc ?? null,
    endDateTimeUtc: t.endDateTimeUtc ?? null,
  }));
  const pictures = (await repository('ProductPicture')
    .getAllAsync((p) => Number(p.productId) === productId))
    .map((p) => ({ pictureId: p.pictureId, displayOrder: p.displayOrder ?? 0 }));
  return {
    fields,
    localized: product.localized ?? {},
    categoryIds: (product.categoryIds ?? []).map(Number),
    specifications,
    tierPrices,
    pictures,
  };
}

/**
 * AC-CAT-023-01-01: the version a save writes. The CAT-002 host calls this on every insert and
 * update, so no path escapes it.
 */
export async function writeVersionAsync({
  product, source = VERSION_SOURCE.form, actor = 'catalogue staff', storeId = 1, note = null,
}) {
  if (!product?.id) return { ok: false, message: 'a version belongs to a saved product' };
  const previous = await versionsAsync({ productId: product.id });
  const version = await versionRepo().insertAsync({
    productId: Number(product.id),
    version: previous.length + 1,
    source,
    createdBy: actor,
    createdOnUtc: now(),
    snapshot: await snapshotAsync(product),
    note,
    storeId: Number(storeId),
  });
  return {
    ok: true, version, number: version.version, source, rule: 'BR-CAT-014',
  };
}

export const versionsAsync = ({ productId }) => versionRepo()
  .getAllAsync((v) => Number(v.productId) === Number(productId))
  .then((rows) => rows.sort((a, b) => Number(a.version) - Number(b.version)));

export async function versionListAsync({ productId }) {
  const versions = await versionsAsync({ productId });
  return {
    ok: true,
    versions: versions.map((v) => ({
      id: v.id,
      version: v.version,
      source: v.source,
      createdBy: v.createdBy,
      createdOnUtc: v.createdOnUtc,
      name: v.snapshot?.fields?.name ?? null,
    })),
    latest: versions[versions.length - 1]?.version ?? 0,
  };
}

const flatten = (snapshot) => {
  const flat = {};
  for (const [key, value] of Object.entries(snapshot?.fields ?? {})) flat[key] = value;
  flat.categories = (snapshot?.categoryIds ?? []).join(', ');
  flat.pictures = (snapshot?.pictures ?? []).map((p) => p.pictureId).join(', ');
  flat['tier prices'] = (snapshot?.tierPrices ?? [])
    .map((t) => `${t.quantity}+ at ${t.price}`).join('; ');
  flat.specifications = (snapshot?.specifications ?? [])
    .map((s) => `${s.specificationAttributeId}:${s.optionId ?? s.customValue ?? ''}`).join('; ');
  for (const [languageId, values] of Object.entries(snapshot?.localized ?? {})) {
    for (const [field, value] of Object.entries(values ?? {})) {
      flat[`${field} (language ${languageId})`] = value;
    }
  }
  return flat;
};

/** AC-CAT-023-01-02: what changed between two versions, with the old and the new value. */
export async function compareVersionsAsync({ productId, from, to }) {
  const versions = await versionsAsync({ productId });
  const left = versions.find((v) => Number(v.version) === Number(from));
  const right = versions.find((v) => Number(v.version) === Number(to));
  if (!left || !right) return { ok: false, message: 'one of those versions does not exist' };
  const a = flatten(left.snapshot);
  const b = flatten(right.snapshot);
  const changes = [];
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])]) {
    const before = a[key] ?? null;
    const after = b[key] ?? null;
    if (String(before ?? '') === String(after ?? '')) continue;
    changes.push({ field: key, before, after });
  }
  return {
    ok: true,
    from: left.version,
    to: right.version,
    changes: changes.sort((x, y) => x.field.localeCompare(y.field)),
    unchanged: Object.keys(b).length - changes.length,
  };
}

/**
 * AC-CAT-023-01-03: a restore writes a new version with the values of N. Published is never set
 * by a restore (BR-CAT-005) and the lifecycle rule on an edit in review still applies
 * (BR-CAT-008); the restore is audited (AUD-CAT-007).
 */
export async function restoreVersionAsync({
  productId, version, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Listings.Manage', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Listings.Manage',
      message: 'Access denied: Misc.Catalogue.Listings.Manage is required.',
      nothingChanged: true,
    };
  }
  const by = actor ?? customer?.email ?? 'administrator';
  const versions = await versionsAsync({ productId });
  const wanted = versions.find((v) => Number(v.version) === Number(version));
  if (!wanted) return { ok: false, message: `there is no version ${version} of this listing` };
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };

  const { updateProductAsync } = await import('./products.js');
  const changes = { ...wanted.snapshot.fields };
  // a restore never publishes: the lifecycle decides that, and only from state Published
  delete changes.published;
  delete changes.sku;
  delete changes.vendorId;
  const saved = await updateProductAsync({
    product: productId,
    changes: { ...changes, localized: wanted.snapshot.localized ?? {}, categoryIds: wanted.snapshot.categoryIds ?? [] },
    customer,
    actor: by,
    storeId,
    path: 'restore',
    source: VERSION_SOURCE.restore,
  });
  if (saved.ok !== true) return { ...saved, restored: false };
  const written = await versionsAsync({ productId });
  await auditAsync({
    event: 'AUD-CAT-007',
    area: 'CAT',
    feature: 'PRD-CAT-023',
    entity: 'ProductVersion',
    entityId: written[written.length - 1]?.id ?? wanted.id,
    actor: by,
    storeId,
    before: { version: wanted.version },
    after: { fromVersion: wanted.version, newVersion: written[written.length - 1]?.version ?? null },
  });
  return {
    ok: true,
    restored: true,
    fromVersion: wanted.version,
    newVersion: written[written.length - 1]?.version ?? null,
    published: (await productRepo().getByIdAsync(Number(productId))).published === true,
    state: saved.state ?? null,
    rule: 'BR-CAT-014',
  };
}

/* ============================================== the draft buffer =================== */

/**
 * AC-CAT-023-02-01: autosave writes the form values to a buffer for this user and product. The
 * live product is not touched.
 */
export async function autosaveAsync({
  productId, values = {}, customer = null, actor = null, storeId = 1,
}) {
  const by = actor ?? customer?.email ?? 'anonymous';
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const existing = await bufferRepo().getOneAsync((b) => Number(b.productId) === Number(productId)
    && String(b.owner).toLowerCase() === String(by).toLowerCase());
  const row = {
    productId: Number(productId),
    owner: by,
    values,
    savedOnUtc: now(),
    storeId: Number(storeId),
  };
  const buffer = existing
    ? await bufferRepo().updateAsync({ ...existing, ...row })
    : await bufferRepo().insertAsync(row);
  const interval = await getSettingAsync('cat.autosave.intervalseconds', storeId);
  return {
    ok: true,
    buffer,
    productChanged: false,
    intervalSeconds: interval ?? null,
    intervalStated: interval !== undefined && interval !== null,
    note: interval === undefined || interval === null
      ? 'how often the form autosaves is a client value with no default (cat.autosave.intervalseconds)'
      : null,
    rule: 'BR-CAT-014',
  };
}

/** AC-CAT-023-02-02: what the user is offered when they come back. */
export async function draftBufferAsync({ productId, customer = null, actor = null }) {
  const by = actor ?? customer?.email ?? 'anonymous';
  const buffer = await bufferRepo().getOneAsync((b) => Number(b.productId) === Number(productId)
    && String(b.owner).toLowerCase() === String(by).toLowerCase());
  if (!buffer) return { ok: true, buffer: null, offer: null };
  return {
    ok: true,
    buffer,
    offer: ['restore', 'discard'],
    savedOnUtc: buffer.savedOnUtc,
    fields: Object.keys(buffer.values ?? {}),
  };
}

export async function resolveDraftBufferAsync({
  productId, choice, customer = null, actor = null, storeId = 1,
}) {
  const by = actor ?? customer?.email ?? 'anonymous';
  const buffer = await bufferRepo().getOneAsync((b) => Number(b.productId) === Number(productId)
    && String(b.owner).toLowerCase() === String(by).toLowerCase());
  if (!buffer) return { ok: false, message: 'there is no draft for this listing' };
  if (choice === 'discard') {
    await bufferRepo().deleteAsync(buffer);
    return { ok: true, discarded: true, restored: false };
  }
  if (choice !== 'restore') return { ok: false, message: 'a draft is restored or discarded' };
  const { updateProductAsync } = await import('./products.js');
  const saved = await updateProductAsync({
    product: productId,
    changes: { ...buffer.values, published: undefined },
    customer,
    actor: by,
    storeId,
    path: 'draft restore',
    source: VERSION_SOURCE.form,
  });
  if (saved.ok !== true) return { ...saved, restored: false };
  await bufferRepo().deleteAsync(buffer);
  return {
    ok: true, restored: true, discarded: false, product: saved.product,
  };
}

/**
 * AC-CAT-023-02-03: the edit conflict. The form carries the time it was opened; a product saved
 * by someone else since then refuses this save with Cat.EditConflict and changes nothing.
 */
export async function editConflictAsync({ productId, openedOnUtc, actor = null }) {
  if (!openedOnUtc) return { conflict: false, checked: false };
  const versions = await versionsAsync({ productId });
  const since = versions.filter((v) => String(v.createdOnUtc) > String(openedOnUtc)
    && String(v.createdBy).toLowerCase() !== String(actor ?? '').toLowerCase());
  if (since.length === 0) return { conflict: false, checked: true };
  const last = since[since.length - 1];
  return {
    conflict: true,
    checked: true,
    messageKey: 'Cat.EditConflict',
    message: resource('Cat.EditConflict'),
    savedBy: last.createdBy,
    savedOnUtc: last.createdOnUtc,
    version: last.version,
    rule: 'BR-CAT-019',
  };
}
