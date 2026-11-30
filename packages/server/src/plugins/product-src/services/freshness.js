// PRD-SRC-026 search performance and freshness.
//
// Without a provider the native search queries the database, so a change is in the next search by
// itself (AC-SRC-026-01-01). With the SRC provider selected the index is behind the database, so
// an entity-event consumer queues the product and the index task applies the queue within the
// interval the client sets; until it runs, the native filters that run after the provider still
// hide anything that is no longer published (BR-SRC-002, BR-CAT-005).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { subscribe } from '../../../core/events.js';
import { LISTING_STATE, listingStateAsync } from '../../product-cat/services/products.js';

const now = () => new Date().toISOString();
const queueRepo = () => repository('SearchIndexQueue');
const indexRepo = () => repository('SearchIndexEntry');

/** One product queued for re-indexing. The consumer only ever writes this row. */
export async function queueForIndexAsync({ productId, reason = 'changed', storeId = 1 }) {
  const existing = await queueRepo().getOneAsync((q) => Number(q.productId) === Number(productId)
    && q.appliedOnUtc === null);
  if (existing) {
    return queueRepo().updateAsync({ ...existing, reason, queuedOnUtc: now() });
  }
  return queueRepo().insertAsync({
    productId: Number(productId),
    reason,
    queuedOnUtc: now(),
    appliedOnUtc: null,
    storeId: Number(storeId),
  });
}

export const indexQueueAsync = ({ pendingOnly = true } = {}) => queueRepo()
  .getAllAsync((q) => pendingOnly !== true || q.appliedOnUtc === null);
export const indexEntriesAsync = () => indexRepo().getAllAsync(() => true);

/**
 * AC-SRC-026-01-02 and 01-03: the consumers. They queue and nothing else, and they swallow their
 * own errors, as every consumer in this product does.
 */
export function registerFreshnessConsumers() {
  const queued = [];
  for (const event of ['EntityInsertedEvent<Product>', 'EntityUpdatedEvent<Product>', 'EntityDeletedEvent<Product>']) {
    subscribe(event, {
      area: 'SRC',
      feature: 'PRD-SRC-026',
      name: 'queue the product for re-indexing',
      fn: async ({ productId, id, storeId = 1 }) => {
        await queueForIndexAsync({
          productId: productId ?? id,
          reason: event.includes('Deleted') ? 'deleted' : (event.includes('Inserted') ? 'created' : 'changed'),
          storeId,
        });
      },
    });
    queued.push(event);
  }
  subscribe('Listing.StateChanged', {
    area: 'SRC',
    feature: 'PRD-SRC-026',
    name: 'queue the product for re-indexing',
    fn: async ({ productId, to }) => {
      await queueForIndexAsync({ productId, reason: `listing ${String(to).toLowerCase()}` });
    },
  });
  return { consumers: [...queued, 'Listing.StateChanged'] };
}

/**
 * The index task. It keeps a product in the index only while its listing state is Published, and
 * reports what it applied and what is still waiting.
 */
export async function runIndexTaskAsync({ storeId = 1 }) {
  const interval = await getSettingAsync('srcsettings.indexintervalseconds', storeId);
  const pending = await indexQueueAsync({ pendingOnly: true });
  const indexed = [];
  const removed = [];
  for (const row of pending) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(row.productId));
    // eslint-disable-next-line no-await-in-loop
    const state = product ? (await listingStateAsync(product.id))?.state ?? null : null;
    const keep = Boolean(product) && product.deleted !== true
      && (state === null ? product.published === true : state === LISTING_STATE.Published);
    // eslint-disable-next-line no-await-in-loop
    const entry = await indexRepo().getOneAsync((e) => Number(e.productId) === Number(row.productId));
    if (keep) {
      const written = {
        productId: Number(row.productId),
        name: product.name,
        indexedOnUtc: now(),
        storeId: Number(storeId),
      };
      // eslint-disable-next-line no-await-in-loop
      if (entry) await indexRepo().updateAsync({ ...entry, ...written });
      // eslint-disable-next-line no-await-in-loop
      else await indexRepo().insertAsync(written);
      indexed.push(Number(row.productId));
    } else if (entry) {
      // eslint-disable-next-line no-await-in-loop
      await indexRepo().deleteAsync(entry);
      removed.push(Number(row.productId));
    }
    // eslint-disable-next-line no-await-in-loop
    await queueRepo().updateAsync({ ...row, appliedOnUtc: now() });
  }
  return {
    ok: true,
    applied: pending.length,
    indexed,
    removed,
    intervalSeconds: interval === undefined || interval === null ? null : Number(interval),
    intervalStated: interval !== undefined && interval !== null,
    note: interval === undefined || interval === null
      ? 'how often the index task runs is a client value with no default (srcsettings.indexintervalseconds)'
      : null,
  };
}

/**
 * AC-SRC-026-01-04: the response-time report. The target itself is an approved NFR value that no
 * source states, so the report says so and shows the measurement either way.
 */
export async function responseTimeReportAsync({
  samples = [], storeId = 1,
}) {
  const target = await getSettingAsync('srcsettings.responsetimetargetms', storeId);
  const sorted = [...samples].map(Number).sort((a, b) => a - b);
  const percentile = (p) => {
    if (sorted.length === 0) return null;
    const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[Math.max(0, index)];
  };
  const p95 = percentile(95);
  return {
    ok: true,
    samples: sorted.length,
    p50: percentile(50),
    p95,
    targetMs: target === undefined || target === null ? null : Number(target),
    targetStated: target !== undefined && target !== null,
    withinTarget: target === undefined || target === null || p95 === null
      ? null
      : p95 <= Number(target),
    nfr: 'NFR-X-009',
    note: target === undefined || target === null
      ? 'the response-time target is an approved NFR value that no source states (srcsettings.responsetimetargetms)'
      : null,
    storeId: Number(storeId),
  };
}

/** A measured search, so the report has something real to read. */
export async function measureSearchAsync({ runs = 5, q = '', storeId = 1 }) {
  const { searchAsync } = await import('./engine.js');
  const samples = [];
  for (let i = 0; i < Number(runs); i += 1) {
    const started = process.hrtime.bigint();
    // eslint-disable-next-line no-await-in-loop
    await searchAsync({ q, pageSize: 12, storeId });
    samples.push(Number((process.hrtime.bigint() - started) / 1000000n));
  }
  return responseTimeReportAsync({ samples, storeId });
}
