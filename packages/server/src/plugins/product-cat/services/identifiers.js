// PRD-CAT-003 identifier patterns.
//
// BR-CAT-004: SKUs are unique across products and attribute combinations. An insert with an empty
// SKU takes the next number from the active pattern, read and advanced under ILocker key
// 'cat-sku-{PatternId}'; where the lock is not obtained after the configured retries the insert is
// refused with Cat.SkuGenerationBusy. Sequence numbers are never reused, so a deleted product
// leaves its number behind.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync } from '../../../core/locker.js';

const now = () => new Date().toISOString();
const patternRepo = () => repository('SkuPattern');

export const skuLockKey = (patternId) => `cat-sku-${patternId}`;

/** The tokens a pattern may use. The chapter proposes these three and no others. */
export const SKU_TOKEN = {
  prefix: '{prefix}',
  year: '{year}',
  sequence: '{sequence}',
};

export const patternsAsync = ({ storeId = 1 } = {}) => patternRepo()
  .getAllAsync((p) => Number(p.storeId) === Number(storeId));

export const activePatternAsync = async ({ storeId = 1 } = {}) => (await patternsAsync({ storeId }))
  .find((p) => p.isActive === true) ?? null;

/**
 * AC-CAT-003-01-05: the pattern itself. A change is audited and leaves the codes already given
 * alone.
 */
export async function savePatternAsync({
  id = null, prefix = '', includeYear = true, sequenceDigits = 5, isActive = true,
  actor = 'catalogue staff', storeId = 1,
}) {
  if (Number(sequenceDigits) < 1) return { ok: false, message: 'a sequence has at least one digit' };
  const existing = id ? await patternRepo().getByIdAsync(Number(id)) : null;
  const row = {
    prefix,
    includeYear: includeYear === true,
    sequenceDigits: Number(sequenceDigits),
    isActive: isActive === true,
    sequence: existing?.sequence ?? 0,
    storeId: Number(storeId),
  };
  if (row.isActive === true) {
    for (const other of await patternsAsync({ storeId })) {
      if (existing && Number(other.id) === Number(existing.id)) continue;
      if (other.isActive !== true) continue;
      // eslint-disable-next-line no-await-in-loop
      await patternRepo().updateAsync({ ...other, isActive: false });
    }
  }
  const saved = existing
    ? await patternRepo().updateAsync({ ...existing, ...row })
    : await patternRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-013',
    area: 'CAT',
    feature: 'PRD-CAT-003',
    entity: 'SkuPattern',
    entityId: saved.id,
    actor,
    storeId,
    before: existing
      ? { prefix: existing.prefix, includeYear: existing.includeYear, sequenceDigits: existing.sequenceDigits }
      : null,
    after: { prefix: saved.prefix, includeYear: saved.includeYear, sequenceDigits: saved.sequenceDigits },
    note: 'the codes already given are not changed',
  });
  return { ok: true, pattern: saved, existingCodesUnchanged: true };
}

export const formatSku = (pattern, sequence) => [
  pattern.prefix ? String(pattern.prefix) : null,
  pattern.includeYear === true ? String(new Date().getUTCFullYear()) : null,
  String(sequence).padStart(Number(pattern.sequenceDigits ?? 5), '0'),
].filter(Boolean).join('-');

/** AC-CAT-003-01-02: a code already on a product or on an attribute combination is in use. */
export async function skuInUseAsync({ sku, exceptProductId = null, exceptCombinationId = null }) {
  if (!sku) return { inUse: false };
  const product = await repository('Product').getOneAsync((p) => String(p.sku ?? '').toLowerCase() === String(sku).toLowerCase()
    && p.deleted !== true
    && (exceptProductId === null || Number(p.id) !== Number(exceptProductId)));
  if (product) return { inUse: true, usedBy: `product ${product.id}`, productId: product.id };
  const combination = await repository('ProductAttributeCombination')
    .getOneAsync((c) => String(c.sku ?? '').toLowerCase() === String(sku).toLowerCase()
      && (exceptCombinationId === null || Number(c.id) !== Number(exceptCombinationId)));
  if (combination) {
    return { inUse: true, usedBy: `attribute combination ${combination.id}`, combinationId: combination.id };
  }
  return { inUse: false };
}

/**
 * AC-CAT-003-01-01 to 01-04: the next code of the active pattern. The sequence is read and
 * advanced inside the lock, so two inserts at the same moment never take the same number, and a
 * number is never given twice even when its product is deleted.
 */
export async function generateSkuAsync({
  storeId = 1, lockBusy = false,
}) {
  const pattern = await activePatternAsync({ storeId });
  if (!pattern) {
    return {
      ok: true,
      sku: null,
      noPattern: true,
      note: 'no SKU pattern is active, so the product keeps the empty code it was saved with',
    };
  }
  if (lockBusy === true) {
    // the caller is telling us the lock could not be obtained after the configured retries
    const retries = await getSettingAsync('cat.sku.lockretries', storeId);
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.SkuGenerationBusy',
      message: resource('Cat.SkuGenerationBusy'),
      lockKey: skuLockKey(pattern.id),
      retries: retries ?? null,
      retriesStated: retries !== undefined && retries !== null,
    };
  }
  return withLockAsync(skuLockKey(pattern.id), async () => {
    // the sequence is read inside the lock, so two inserts at the same moment never share a number
    const current = await patternRepo().getByIdAsync(Number(pattern.id));
    let candidate = null;
    let sequence = Number(current?.sequence ?? pattern.sequence ?? 0);
    // the next free number: a code already in use takes the next one (AC-CAT-003-01-02)
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      sequence += 1;
      candidate = formatSku(current ?? pattern, sequence);
      // eslint-disable-next-line no-await-in-loop
      const inUse = await skuInUseAsync({ sku: candidate });
      if (!inUse.inUse) break;
      candidate = null;
    }
    if (candidate === null) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Cat.SkuGenerationBusy',
        message: resource('Cat.SkuGenerationBusy'),
        note: 'the pattern could not produce a free code',
      };
    }
    await patternRepo().updateAsync({ ...(current ?? pattern), sequence, lastUsedOnUtc: now() });
    return {
      ok: true,
      sku: candidate,
      sequence,
      patternId: pattern.id,
      lockKey: skuLockKey(pattern.id),
      neverReused: true,
    };
  });
}

/** The admin screen: the patterns, the next code each would give, and what is in use. */
export async function identifierViewAsync({ storeId = 1 } = {}) {
  const patterns = await patternsAsync({ storeId });
  return {
    ok: true,
    patterns: patterns.map((p) => ({
      ...p,
      nextSku: formatSku(p, Number(p.sequence ?? 0) + 1),
    })),
    active: await activePatternAsync({ storeId }),
    tokens: Object.values(SKU_TOKEN),
    lockRetries: await getSettingAsync('cat.sku.lockretries', storeId) ?? null,
    rule: 'BR-CAT-004',
  };
}
