// PRD-PLT-027 Data consistency safeguards.
//
// Spec: docs/prd/modules/PRD-PLT.md section 7.27; BR-PLT-080 (idempotency keys), BR-PLT-081
// (optimistic concurrency), IC-PLT-07, messages Plt.IdempotencyKeyRequired and
// Plt.ConcurrencyConflict; L1 section 6.3 (the row-version columns are a registered core
// modification).
//
// Two halves: a row-version check on the key tables, and the idempotency middleware every
// state-changing API write passes through. Concurrency runs under ILocker key 'plt-idem-{key}'.

import { createHash } from 'node:crypto';
import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync } from '../../../core/locker.js';
import { resource } from '../../../core/messages.js';
import { registerProvider } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const recordRepo = () => plainRepository('IdempotencyRecord');

export const IDEMPOTENCY_CONTRACT = 'IC-PLT-07';
export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const lockKeyFor = (key) => `plt-idem-${key}`;

/** AC-PLT-027-02-04: the state-changing methods the middleware covers on every INT API route. */
export const STATE_CHANGING_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * The tables that carry a row version. "Tables not stated in source" (section 9), so the list is
 * a setting with no hidden default; the entities registered here are the ones a module declares.
 */
const rowVersioned = new Map();

export function registerRowVersionedEntity({
  entity, owningModule, note = null,
}) {
  rowVersioned.set(entity, { entity, owningModule, note });
  return rowVersioned.get(entity);
}

export const rowVersionedEntitiesAsync = async () => ({
  ok: true,
  entities: [...rowVersioned.values()],
  coreModification: 'PRD-PLT-027 (L1 section 6.3): a RowVersion column on the key core tables',
  _notStatedInSource: 'which core tables carry RowVersion is not stated in source (PRD-PLT section 9)',
});

export const hashOfBody = (body) => createHash('sha256')
  .update(JSON.stringify(body ?? null))
  .digest('hex');

/* ----------------------------------------------- BR-PLT-081 optimistic concurrency --------- */

/** Read a row and the version the caller must send back unchanged. */
export async function readForUpdateAsync({ entity, entityId }) {
  const row = await repository(entity).getByIdAsync(entityId);
  if (!row) return { ok: false, message: `no ${entity} ${entityId}` };
  const rowVersion = row.rowVersion ?? 1;
  if (row.rowVersion === undefined) {
    await repository(entity).updateAsync({ ...row, rowVersion });
  }
  return {
    ok: true, entity, entityId: row.id, rowVersion, values: { ...row, rowVersion },
  };
}

/**
 * AC-PLT-027-01-01, BR-PLT-081: the first save succeeds; the second matches no row because the
 * version changed, the user sees Plt.ConcurrencyConflict with the current values, and nothing of
 * the second save is written.
 */
export async function updateWithVersionAsync({
  entity, entityId, rowVersion, values = {}, actor = null,
}) {
  const repo = repository(entity);
  const current = await repo.getByIdAsync(entityId);
  if (!current) return { ok: false, message: `no ${entity} ${entityId}` };
  const currentVersion = current.rowVersion ?? 1;
  if (Number(rowVersion) !== Number(currentVersion)) {
    return {
      ok: false,
      conflict: true,
      rowsAffected: 0,
      messageKey: 'Plt.ConcurrencyConflict',
      message: resource('Plt.ConcurrencyConflict'),
      expectedRowVersion: Number(rowVersion),
      currentRowVersion: Number(currentVersion),
      currentValues: { ...current },
      written: false,
      rule: 'BR-PLT-081',
    };
  }
  const saved = await repo.updateAsync({
    ...current, ...values, rowVersion: Number(currentVersion) + 1, updatedBy: actor?.email ?? null,
  });
  return {
    ok: true,
    rowsAffected: 1,
    entity,
    entityId: saved.id,
    rowVersion: saved.rowVersion,
    values: { ...saved },
    rule: 'BR-PLT-081',
  };
}

/* --------------------------------------------- BR-PLT-080 idempotency keys ----------------- */

export function registerIdempotencyContract() {
  return registerProvider(IDEMPOTENCY_CONTRACT, {
    owner: 'Product.PLT',
    feature: 'PRD-PLT-027',
    operations: ['Idempotent request'],
    header: IDEMPOTENCY_HEADER,
    runAsync: async (request) => idempotentAsync(request),
  });
}

const retentionAsync = async (storeId) => getSettingAsync('plt.idempotency.keyretentionhours', storeId ?? 0, null);

export async function idempotencyRecordAsync({ key, customerId = null, route = null }) {
  return recordRepo().getOneAsync((r) => r.key === key
    && String(r.customerId ?? '') === String(customerId ?? '')
    && (route ? r.route === route : true));
}

/**
 * AC-PLT-027-02-01 to 02-03, BR-PLT-080: the key is scoped by customer and route; the first
 * response is stored and replayed inside the retention period; a reused key with a different body
 * is refused and nothing is executed; two requests with the same key are serialised under
 * ILocker key 'plt-idem-{key}', and the second returns the stored response.
 */
export async function idempotentAsync({
  key, customerId = null, route, method = 'POST', body = null, storeId = 1, execute,
}) {
  if (!key) {
    return {
      ok: false,
      refused: true,
      status: 400,
      messageKey: 'Plt.IdempotencyKeyRequired',
      message: resource('Plt.IdempotencyKeyRequired'),
      executed: false,
      rule: 'BR-PLT-080',
    };
  }
  const requestHash = hashOfBody(body);
  const retentionHours = await retentionAsync(0);
  return withLockAsync(lockKeyFor(key), async () => {
    const existing = await idempotencyRecordAsync({ key, customerId, route });
    if (existing) {
      const expired = existing.expiresOnUtc !== null && existing.expiresOnUtc !== undefined
        && new Date(existing.expiresOnUtc).getTime() < Date.now();
      if (!expired && existing.requestHash !== requestHash) {
        return {
          ok: false,
          refused: true,
          keyReused: true,
          status: 409,
          message: 'This idempotency key was used for a different request body, so it is refused as a key reuse and nothing is executed.',
          executed: false,
          rule: 'BR-PLT-080',
        };
      }
      if (!expired) {
        return {
          ok: true,
          replayed: true,
          executed: false,
          status: existing.responseStatus,
          body: existing.responseBody,
          key,
          lockKey: lockKeyFor(key),
          storedOnUtc: existing.createdOnUtc,
          rule: 'BR-PLT-080',
        };
      }
    }
    const answer = await execute();
    const status = answer?.status ?? 200;
    const responseBody = answer?.body ?? answer ?? null;
    const row = existing
      ? await recordRepo().updateAsync({
        ...existing,
        requestHash,
        responseStatus: status,
        responseBody,
        createdOnUtc: now(),
        expiresOnUtc: retentionHours === null ? null : new Date(Date.now() + Number(retentionHours) * 3600000).toISOString(),
      })
      : await recordRepo().insertAsync({
        key,
        customerId,
        route,
        method,
        requestHash,
        responseStatus: status,
        responseBody,
        createdOnUtc: now(),
        expiresOnUtc: retentionHours === null ? null : new Date(Date.now() + Number(retentionHours) * 3600000).toISOString(),
      });
    return {
      ok: true,
      replayed: false,
      executed: true,
      status,
      body: responseBody,
      key,
      lockKey: lockKeyFor(key),
      record: row,
      retentionHours,
      ...(retentionHours === null
        ? { _notStatedInSource: 'plt.idempotency.keyretentionhours - PRD-PLT section 10.2 states the key retention period is a global setting and gives no value' }
        : {}),
      rule: 'BR-PLT-080',
    };
  });
}

/**
 * AC-PLT-027-02-04: a state-changing public API call with no idempotency key header is refused
 * with HTTP 400 and Plt.IdempotencyKeyRequired, and nothing is executed. The middleware covers
 * every IC-INT-01 route.
 */
export async function apiWriteAsync({
  method = 'POST', route, headers = {}, customerId = null, body = null, storeId = 1, execute,
}) {
  if (!STATE_CHANGING_METHODS.includes(String(method).toUpperCase())) {
    const answer = await execute();
    return {
      ok: true, status: answer?.status ?? 200, body: answer?.body ?? answer ?? null, idempotencyRequired: false, executed: true,
    };
  }
  const key = headers[IDEMPOTENCY_HEADER] ?? headers[IDEMPOTENCY_HEADER.toUpperCase()] ?? null;
  if (!key) {
    return {
      ok: false,
      status: 400,
      refused: true,
      messageKey: 'Plt.IdempotencyKeyRequired',
      message: resource('Plt.IdempotencyKeyRequired'),
      executed: false,
      header: IDEMPOTENCY_HEADER,
      covers: 'every IC-INT-01 API route',
      rule: 'BR-PLT-080',
    };
  }
  return idempotentAsync({
    key, customerId, route, method, body, storeId, execute,
  });
}

export const idempotencyRecordsAsync = () => recordRepo().getAllAsync();
