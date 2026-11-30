// PRD-SRC-009 personalised recommendations and ranking.
//
// BR-SRC-080: a behaviour event is sent only while the shopper's personalisation consent is given;
// a withdrawal stops it at once and asks the service to delete what it holds.
// BR-SRC-050: a recommended product is shown only if it is eligible.
// IC-SRC-04: at most one recommendation provider, implemented by PRD-AI-007 when the AI pack is
// installed. With none registered nothing leaves the platform and the native blocks answer
// instead - the only fallback the chapter specifies (AC-SRC-009-01-04).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { providers } from '../../../core/providers.js';
import { filterEligibleAsync } from './eligibility.js';
import { viewProductAsync } from '../../product-cat/services/catalogue.js';
import { recommendationBlockAsync, popularListsAsync } from './merchandising.js';

const now = () => new Date().toISOString();
const eventRepo = () => repository('PersonalisationEvent');
const keyRepo = () => repository('PersonalisationKey');

export const PERSONALISATION_CONSENT = 'PersonalisationConsent';

/** The one provider, if a module registered one. */
export function recommendationProvider() {
  return providers('IC-SRC-04')[0] ?? null;
}

/** Has this shopper given the personalisation consent? (native GdprConsent) */
export async function consentGivenAsync({ customer, storeId = 1 }) {
  if (!customer?.id) return false;
  const consent = await repository('GdprConsent')
    .getOneAsync((c) => c.systemName === PERSONALISATION_CONSENT
      || c.name === PERSONALISATION_CONSENT);
  const row = await repository('CustomerConsent')
    .getOneAsync((c) => Number(c.customerId) === Number(customer.id)
      && (c.systemName === PERSONALISATION_CONSENT
        || (consent && Number(c.consentId) === Number(consent.id))));
  return row?.accepted === true && Number(row.storeId ?? storeId) === Number(storeId);
}

/** The pseudonymous key the provider sees instead of the customer (BR-SRC-080). */
export async function pseudonymousKeyAsync({ customer, storeId = 1 }) {
  if (!customer?.id) return null;
  const existing = await keyRepo().getOneAsync((k) => Number(k.customerId) === Number(customer.id));
  if (existing) return existing.key;
  const key = `src-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  await keyRepo().insertAsync({
    customerId: Number(customer.id), key, createdOnUtc: now(), storeId: Number(storeId),
  });
  return key;
}

/**
 * AC-SRC-009-01-01 and 02-01: one behaviour event. Nothing is sent without the consent, and
 * nothing leaves the platform when no provider is registered.
 */
export async function sendBehaviourEventAsync({
  kind, productId = null, customer = null, storeId = 1,
}) {
  const consented = await consentGivenAsync({ customer, storeId });
  if (consented !== true) {
    return {
      ok: true,
      sent: false,
      reason: 'the personalisation consent is not given',
      consent: PERSONALISATION_CONSENT,
      rule: 'BR-SRC-080',
    };
  }
  const provider = recommendationProvider();
  const key = await pseudonymousKeyAsync({ customer, storeId });
  const event = await eventRepo().insertAsync({
    kind,
    productId: productId === null ? null : Number(productId),
    key,
    sentToProvider: Boolean(provider),
    atUtc: now(),
    storeId: Number(storeId),
  });
  if (!provider) {
    return {
      ok: true,
      sent: false,
      recorded: event.id,
      reason: 'no recommendation provider is registered, so nothing left the platform',
      owner: 'PRD-AI-007',
    };
  }
  let answer = null;
  try {
    answer = await provider.fn({
      operation: 'SendEvents',
      events: [{ kind, productId, key }],
      key,
      storeId,
    });
  } catch (err) {
    return {
      ok: true, sent: false, recorded: event.id, providerError: err.message,
    };
  }
  return {
    ok: true,
    sent: true,
    recorded: event.id,
    key,
    carriedPersonalData: false,
    provider: provider.feature,
    answer,
  };
}

export const behaviourEventsAsync = ({ key = null } = {}) => eventRepo()
  .getAllAsync((e) => key === null || e.key === key);

/**
 * AC-SRC-009-01-02 and 01-04: the recommendation widget. The provider's order is kept, products
 * that are not eligible are dropped, and a provider that fails, times out or is missing falls back
 * to the native blocks.
 */
export async function recommendationsAsync({
  surface = 'product-page', productId = null, customer = null, storeId = 1,
  timeoutMs = null, recentlyViewed = [],
}) {
  const provider = recommendationProvider();
  const consented = await consentGivenAsync({ customer, storeId });
  const fallbackAsync = async (why) => {
    const blocks = ['related', 'also-purchased', 'recently-viewed'];
    for (const block of blocks) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await recommendationBlockAsync({
        block, productId, customer, recentlyViewed, storeId,
      });
      if (answer.ok === true && (answer.items ?? []).length > 0) {
        return {
          ok: true,
          personalised: false,
          from: block,
          items: answer.items,
          why,
          rule: 'BR-SRC-050',
        };
      }
    }
    const best = await popularListsAsync({ list: 'bestsellers', customer, storeId });
    return {
      ok: true,
      personalised: false,
      from: 'bestsellers',
      items: best.items ?? [],
      why,
      rule: 'BR-SRC-050',
    };
  };

  if (!provider) return fallbackAsync('no recommendation provider is registered');
  if (consented !== true) return fallbackAsync('the personalisation consent is not given');

  const limit = timeoutMs
    ?? (await getSettingAsync('srcsettings.recommendationtimeoutms', storeId))
    ?? null;
  const key = await pseudonymousKeyAsync({ customer, storeId });
  let answer = null;
  const started = Date.now();
  try {
    const call = provider.fn({
      operation: 'Recommend', key, surface, productId, storeId,
    });
    answer = limit === null
      ? await call
      : await Promise.race([
        call,
        new Promise((resolve) => {
          setTimeout(() => resolve({ timedOut: true }), Number(limit));
        }),
      ]);
  } catch (err) {
    return fallbackAsync(`the recommendation provider failed (${err.message})`);
  }
  if (!answer || answer.timedOut === true) {
    return {
      ...await fallbackAsync('the recommendation provider did not answer in time'),
      timeoutMs: limit === null ? null : Number(limit),
      waitedMs: Date.now() - started,
    };
  }
  const ids = (answer.productIds ?? []).map(Number);
  const rows = [];
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(id);
    if (product) rows.push(product);
  }
  const eligible = await filterEligibleAsync({
    rows, customer, storeId, surface: 'list',
  });
  const items = [];
  for (const product of eligible.rows) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await viewProductAsync(product, { customer, storeId }));
  }
  return {
    ok: true,
    personalised: true,
    from: provider.feature,
    items,
    dropped: eligible.dropped,
    order: ids,
    rule: 'BR-SRC-050',
  };
}

/**
 * AC-SRC-009-01-03: personalised ranking. The search provider asks the recommendation provider
 * for the shopper's ranking and keeps the native relevance order when none is registered.
 */
export async function personalisedOrderAsync({
  productIds, customer = null, storeId = 1,
}) {
  const provider = recommendationProvider();
  const consented = await consentGivenAsync({ customer, storeId });
  const on = await getSettingAsync('srcsettings.personalisedrankingenabled', storeId);
  if (!provider || consented !== true || on !== true) {
    return {
      productIds: productIds.map(Number),
      personalised: false,
      why: !provider
        ? 'no recommendation provider is registered'
        : (consented !== true ? 'the personalisation consent is not given' : 'personalised ranking is off'),
    };
  }
  const key = await pseudonymousKeyAsync({ customer, storeId });
  let ranking = [];
  try {
    const answer = await provider.fn({
      operation: 'Recommend', key, surface: 'search-ranking', storeId,
    });
    ranking = (answer?.productIds ?? []).map(Number);
  } catch {
    return { productIds: productIds.map(Number), personalised: false, why: 'the provider failed' };
  }
  const ranked = ranking.filter((id) => productIds.map(Number).includes(id));
  const rest = productIds.map(Number).filter((id) => !ranked.includes(id));
  return {
    productIds: [...ranked, ...rest], personalised: true, ranking, from: provider.feature,
  };
}

/**
 * AC-SRC-009-02-02 and BR-SRC-140: the withdrawal. Events stop at once and, where a provider is
 * registered, it is asked to delete what it holds against the pseudonymous key.
 */
export async function withdrawConsentAsync({ customer, storeId = 1 }) {
  const consent = await repository('CustomerConsent')
    .getOneAsync((c) => Number(c.customerId) === Number(customer?.id)
      && c.systemName === PERSONALISATION_CONSENT);
  if (consent) {
    await repository('CustomerConsent').updateAsync({
      ...consent, accepted: false, withdrawnOnUtc: now(),
    });
  }
  const key = await keyRepo().getOneAsync((k) => Number(k.customerId) === Number(customer?.id));
  const provider = recommendationProvider();
  let deletion = null;
  if (provider && key) {
    try {
      deletion = await provider.fn({
        operation: 'DeleteSubjectData', key: key.key, storeId,
      });
    } catch (err) {
      deletion = { ok: false, message: err.message };
    }
  }
  return {
    ok: true,
    stopped: true,
    consent: PERSONALISATION_CONSENT,
    deletionRequested: Boolean(provider && key),
    deletion,
    provider: provider?.feature ?? null,
    rule: 'BR-SRC-080',
  };
}
