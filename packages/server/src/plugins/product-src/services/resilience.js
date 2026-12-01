// PRD-SRC-023 Low-connectivity resilience: the storefront search keeps the words a shopper
// typed, says what is happening and retries, instead of failing.
//
// BR-SRC-110: search requests on the storefront have a client-side timeout and a retry limit,
// both settings, and the typed text is never lost on failure. The PRD states no value for either
// ("values not stated"), so each is a setting with no hidden default: until the client sets one,
// this service reports that it is not stated and the storefront waits for the browser instead of
// timing out at a number nobody chose.
//
// The two messages are the module's own locale resources (section 11.2): Src.SearchSlow and
// Src.Offline.

import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';

export const TIMEOUT_SETTING = 'srcsettings.lowconnectivitytimeoutseconds';
export const RETRY_SETTING = 'srcsettings.lowconnectivityretries';

/**
 * AC-SRC-023-01-01 to 01-04: what the storefront needs to behave on a weak connection - the
 * timeout, the retry limit and the two messages, with the state of each setting.
 */
export async function resilienceAsync({ storeId = 1 } = {}) {
  const seconds = await getSettingAsync(TIMEOUT_SETTING, storeId);
  const retries = await getSettingAsync(RETRY_SETTING, storeId);
  const timeoutStated = seconds !== undefined && seconds !== null && seconds !== '';
  const retriesStated = retries !== undefined && retries !== null && retries !== '';
  return {
    ok: true,
    timeoutMs: timeoutStated ? Number(seconds) * 1000 : null,
    timeoutSeconds: timeoutStated ? Number(seconds) : null,
    retryLimit: retriesStated ? Number(retries) : null,
    stated: { timeout: timeoutStated, retries: retriesStated },
    settings: { timeout: TIMEOUT_SETTING, retries: RETRY_SETTING },
    note: timeoutStated && retriesStated
      ? null
      : 'the specification states no value for the search timeout or the retry limit, so each is a setting with no default; until the client sets one the storefront waits for the browser',
    messages: {
      slow: { key: 'Src.SearchSlow', text: resource('Src.SearchSlow') },
      offline: { key: 'Src.Offline', text: resource('Src.Offline') },
    },
    behaviour: {
      keepsTypedText: true,
      retryButton: true,
      resendOnceWhenOnline: true,
      suggestionFailureStillSubmits: true,
    },
    rule: 'BR-SRC-110',
  };
}
