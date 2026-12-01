// PRD-SRC-024 Search API for channels (on hold: PAID-STUB). A channel system - USSD, SMS or a
// kiosk - calls one search endpoint and gets back the same products the storefront would show.
//
// Decision PAID-STUB: the bundled Misc.WebApi.Frontend plugin of 5.00.1 is a stub whose
// configure page only links to the paid Web API plugin, so nothing in the kit answers a REST
// search. Under P-2 this is the minimal in-house equivalent behind the same seam, labelled.
// Decision API-GW: the clients, their tokens, scopes and rate limits belong to PRD-INT-001.
// This module asks that host through IC-INT-01 and, while it is not installed, uses the
// PRD-CAT-011 stand-in registry, so there is one client registry and one scope catalogue.
//
// BR-SRC-090: the API returns only what the storefront search would return for the same store
// and language; every call carries a valid token with scope search.read; calls above the
// per-client rate limit are refused (BR-INT-002, BR-INT-004).

import {
  API_SCOPES, authenticateAsync, withinRateLimitAsync, recordCallAsync,
} from '../../product-cat/services/trade-api.js';
import { searchAsync } from './engine.js';

export const SRC_024_LABEL = 'Prototype default - decisions PAID-STUB and API-GW pending';
export const SEARCH_SCOPE = API_SCOPES.search;

/** A result in the full format: what AC-SRC-024-01-01 names, and nothing else. */
const fullResult = (item) => ({
  id: Number(item.id),
  name: item.name,
  price: item.callForPrice === true ? null : item.finalPrice ?? item.price,
  currency: item.currency ?? null,
  availability: item.stockAvailability
    ?? (item.inStock === true ? 'In stock' : 'Out of stock'),
  url: `/product/${item.id}`,
});

/**
 * AC-SRC-024-01-04: the compact format for an SMS or USSD screen - the id, a shortened name and
 * the price. The width is not stated in the specification, so the caller gives it and the
 * answer says what it used.
 */
const compactResult = (item, width) => ({
  id: Number(item.id),
  name: width === null ? item.name : String(item.name).slice(0, width),
  price: item.callForPrice === true ? null : item.finalPrice ?? item.price,
});

/**
 * AC-SRC-024-01-01 to 01-04: one channel search call.
 *
 * The caller gives the token, the keywords, the page, the page size and the language. Nothing
 * about eligibility, the provider or the store scope is decided here: the call goes through the
 * same searchAsync the storefront uses.
 */
export async function channelSearchAsync({
  token = null, keywords = '', page = 1, pageSize = 10, languageId = null,
  format = 'full', nameWidth = null, storeId = 1, at = new Date(),
}) {
  const auth = await authenticateAsync({ token, scope: SEARCH_SCOPE, storeId });
  if (auth.ok !== true) {
    await recordCallAsync({
      client: auth.client ?? null,
      resource: 'search',
      status: auth.status ?? 401,
      message: auth.message,
      storeId,
      at,
    });
    return {
      ok: false,
      status: auth.status ?? 401,
      message: auth.message,
      results: [],
      scope: SEARCH_SCOPE,
      rule: 'BR-INT-002',
      label: SRC_024_LABEL,
    };
  }
  const limit = await withinRateLimitAsync({ client: auth.client, at });
  if (limit.within !== true) {
    await recordCallAsync({
      client: auth.client, resource: 'search', status: 429, message: 'rate limit', storeId, at,
    });
    return {
      ok: false,
      status: 429,
      message: `the client is above its rate limit of ${limit.limit} calls per ${limit.windowSeconds} seconds`,
      results: [],
      rateLimit: limit,
      rule: 'BR-INT-004',
      label: SRC_024_LABEL,
    };
  }

  const answer = await searchAsync({
    q: keywords,
    page: Number(page),
    pageSize: Number(pageSize),
    languageId,
    storeId,
    customer: null,
    searchPage: true,
  });
  if (answer.ok !== true) {
    await recordCallAsync({
      client: auth.client, resource: 'search', status: 400, message: answer.message, storeId, at,
    });
    return {
      ok: false,
      status: 400,
      message: answer.message,
      messageKey: answer.messageKey ?? null,
      results: [],
      label: SRC_024_LABEL,
    };
  }
  const width = nameWidth === null || nameWidth === '' ? null : Number(nameWidth);
  const results = answer.items.map((item) => (format === 'compact'
    ? compactResult(item, width)
    : fullResult(item)));
  await recordCallAsync({
    client: auth.client, resource: 'search', status: 200, storeId, at,
  });
  return {
    ok: true,
    status: 200,
    format: format === 'compact' ? 'compact' : 'full',
    nameWidth: format === 'compact' ? width : null,
    results,
    total: answer.total,
    page: answer.page,
    pageSize: answer.pageSize,
    pages: answer.pages,
    sameAsStorefront: true,
    through: answer.through,
    searchPath: answer.path,
    client: { id: auth.client?.id ?? null, name: auth.client?.name ?? null },
    authenticatedBy: auth.by,
    scope: SEARCH_SCOPE,
    rateLimit: limit,
    rule: 'BR-SRC-090',
    label: SRC_024_LABEL,
  };
}
