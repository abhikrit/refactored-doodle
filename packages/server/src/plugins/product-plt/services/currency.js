// PRD-PLT-010 Currencies and exchange rates, PRD-PLT-024 Exchange-rate provider framework.
//
// Spec: docs/prd/modules/PRD-PLT.md sections 7.10 and 7.24; BR-PLT-070; IC-PLT-06; AUD-PLT-001.
//
// Native pieces: the Currency entity (Rate, DisplayLocale, CustomFormatting, RoundingTypeId),
// CurrencySettings.PrimaryStoreCurrencyId / PrimaryExchangeRateCurrencyId / AutoUpdateEnabled /
// ActiveExchangeRateProviderSystemName, the IExchangeRateProvider contract and the native
// UpdateExchangeRateTask. PAY-023 owns what a rail settles in (held by C-FX); this feature owns
// display, the primary currencies, manual rates and the provider framework.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { sendAsync } from '../../../core/messages.js';

const now = () => new Date().toISOString();
const currencyRepo = () => repository('Currency');
const logRepo = () => plainRepository('SystemLogEntry');
const rateRunRepo = () => plainRepository('ExchangeRateRun');

export const MANAGE_CURRENCIES = 'Configuration.ManageCurrencies';

/**
 * The native RoundingType enum of the pinned 5.00.1 baseline
 * (Libraries/Nop.Core/Domain/Directory/RoundingType.cs). Which value a client uses is not stated
 * in source, so no value is a hidden default.
 */
export const ROUNDING_TYPES = [
  'Rounding001', 'Rounding005Up', 'Rounding005Down', 'Rounding01Up', 'Rounding01Down',
  'Rounding05', 'Rounding1', 'Rounding1Up',
];

/** The task the native scheduler runs when CurrencySettings.AutoUpdateEnabled is on. */
export const UPDATE_RATE_TASK = 'UpdateExchangeRateTask';
export const RATE_PROVIDER_CONTRACT = 'IC-PLT-06';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** Round a value the way the native RoundingType does. */
export function roundByType(value, roundingType) {
  const amount = Number(value ?? 0);
  switch (roundingType) {
    case 'Rounding001': return Number(amount.toFixed(2));
    case 'Rounding005Up': return Math.ceil(amount * 20) / 20;
    case 'Rounding005Down': return Math.floor(amount * 20) / 20;
    case 'Rounding01Up': return Math.ceil(amount * 10) / 10;
    case 'Rounding01Down': return Math.floor(amount * 10) / 10;
    case 'Rounding05': return Math.round(amount * 2) / 2;
    case 'Rounding1': return Math.round(amount);
    case 'Rounding1Up': return Math.ceil(amount);
    default: return Number(amount.toFixed(2));
  }
}

/**
 * AC-PLT-010-01-01: prices and totals are shown in the currency the shopper selected, formatted
 * by Currency.DisplayLocale or CustomFormatting and rounded by Currency.RoundingType.
 */
export async function formatAsync({
  amount, currencyCode, storeId = 1,
}) {
  const currency = await currencyRepo().getOneAsync(
    (c) => c.code === currencyCode && c.published !== false,
  );
  if (!currency) return { ok: false, message: `no published currency ${currencyCode}` };
  const primary = await primaryStoreCurrencyAsync({ storeId });
  const rate = Number(currency.rate ?? 1);
  const converted = Number(amount ?? 0) * (primary?.code === currency.code ? 1 : rate);
  const roundingType = currency.roundingType ?? null;
  const rounded = roundByType(converted, roundingType ?? 'Rounding001');
  let text;
  let formattedBy;
  if (currency.customFormatting) {
    text = String(currency.customFormatting).replace('{0}', rounded.toFixed(2));
    formattedBy = 'Currency.CustomFormatting';
  } else if (currency.displayLocale) {
    text = new Intl.NumberFormat(currency.displayLocale, { style: 'currency', currency: currency.code }).format(rounded);
    formattedBy = 'Currency.DisplayLocale';
  } else {
    text = `${currency.code} ${rounded.toFixed(2)}`;
    formattedBy = 'the currency code, because neither Currency.DisplayLocale nor CustomFormatting is set';
  }
  return {
    ok: true,
    currencyCode: currency.code,
    amountInPrimary: Number(amount ?? 0),
    rate,
    converted: Number(converted.toFixed(6)),
    rounded,
    roundingType,
    text,
    formattedBy,
    ...(currency.displayLocale || currency.customFormatting
      ? {}
      : { _notStatedInSource: `Currency.DisplayLocale and Currency.CustomFormatting for ${currency.code} are not stated in source; the pack states them per client` }),
    ...(roundingType ? {} : { roundingTypeNotStated: ROUNDING_TYPES }),
  };
}

export const publishedCurrenciesAsync = async ({ storeId = 1 } = {}) => (await currencyRepo()
  .getAllAsync((c) => c.published !== false))
  .map((c) => ({
    code: c.code,
    name: c.name,
    symbol: c.symbol ?? null,
    rate: Number(c.rate ?? 1),
    displayLocale: c.displayLocale ?? null,
    customFormatting: c.customFormatting ?? null,
    roundingType: c.roundingType ?? null,
    primary: c.primary === true,
    storeId,
  }));

async function currencyByIdOrCodeAsync(idOrCode) {
  const all = await currencyRepo().getAllAsync();
  return all.find((c) => String(c.id) === String(idOrCode) || c.code === idOrCode) ?? null;
}

/** CurrencySettings.PrimaryStoreCurrencyId (AC-PLT-010-02-01 and 02-02). */
export async function primaryStoreCurrencyAsync({ storeId = 1 } = {}) {
  const id = await getSettingAsync('currencysettings.primarystorecurrencyid', storeId, null);
  const byId = id === null ? null : await currencyByIdOrCodeAsync(id);
  return byId ?? (await currencyRepo().getAllAsync((c) => c.primary === true))[0] ?? null;
}

/** CurrencySettings.PrimaryExchangeRateCurrencyId. */
export async function primaryExchangeRateCurrencyAsync({ storeId = 1 } = {}) {
  const id = await getSettingAsync('currencysettings.primaryexchangeratecurrencyid', storeId, null);
  const byId = id === null ? null : await currencyByIdOrCodeAsync(id);
  return byId ?? await primaryStoreCurrencyAsync({ storeId });
}

/** AC-PLT-010-02-02: the primary store currency is the base of every report and order total. */
export async function setPrimaryCurrenciesAsync({
  storeCurrency = undefined, exchangeRateCurrency = undefined, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_CURRENCIES, customer)) return denied(MANAGE_CURRENCIES);
  const out = {};
  for (const [key, value] of [
    ['currencysettings.primarystorecurrencyid', storeCurrency],
    ['currencysettings.primaryexchangeratecurrencyid', exchangeRateCurrency],
  ]) {
    if (value === undefined) continue;
    const currency = await currencyByIdOrCodeAsync(value);
    if (!currency) return { ok: false, message: `no currency ${value}` };
    await saveSettingAsync(key, currency.id, storeId, 'primary currency');
    out[key] = currency.code;
  }
  const store = await primaryStoreCurrencyAsync({ storeId });
  const exchange = await primaryExchangeRateCurrencyAsync({ storeId });
  return {
    ok: true,
    set: out,
    primaryStoreCurrency: store?.code ?? null,
    primaryExchangeRateCurrency: exchange?.code ?? null,
    reportsAndOrderTotalsBase: store?.code ?? null,
    settlementCurrencyOfEachPaymentMethod: 'held by C-FX (PAY-023)',
  };
}

/**
 * AC-PLT-010-02-01: an order placed in another currency stores its amounts in the primary store
 * currency, with the customer currency and Order.CurrencyRate.
 */
export async function orderCurrencyAsync({
  orderTotalInCustomerCurrency, customerCurrencyCode, storeId = 1,
}) {
  const primary = await primaryStoreCurrencyAsync({ storeId });
  const customerCurrency = await currencyRepo().getOneAsync((c) => c.code === customerCurrencyCode);
  if (!primary || !customerCurrency) return { ok: false, message: 'the primary store currency and the customer currency are required' };
  const rate = Number(customerCurrency.rate ?? 1);
  const inPrimary = primary.code === customerCurrency.code
    ? Number(orderTotalInCustomerCurrency)
    : Number(orderTotalInCustomerCurrency) / rate;
  return {
    ok: true,
    orderTotal: Number(inPrimary.toFixed(2)),
    storedIn: primary.code,
    customerCurrencyCode: customerCurrency.code,
    currencyRate: rate,
    fields: { OrderTotal: 'the primary store currency', CustomerCurrencyCode: customerCurrency.code, CurrencyRate: rate },
  };
}

/** AC-PLT-010-01-02: a rate edited by hand applies to prices shown after the save. */
export async function setRateAsync({
  code, rate, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_CURRENCIES, customer)) return denied(MANAGE_CURRENCIES);
  const currency = await currencyRepo().getOneAsync((c) => c.code === code);
  if (!currency) return { ok: false, message: `no currency ${code}` };
  if (!(Number(rate) > 0)) return { ok: false, message: 'a rate is greater than zero' };
  const before = Number(currency.rate ?? 1);
  const saved = await currencyRepo().updateAsync({ ...currency, rate: Number(rate), rateUpdatedOnUtc: now() });
  await auditAsync({
    event: 'AUD-PLT-001',
    area: 'PLT',
    feature: 'PRD-PLT-010',
    entity: 'Currency',
    entityId: currency.id,
    actor: customer?.email ?? null,
    before: { rate: before },
    after: { rate: Number(rate) },
    storeId,
    note: 'rate maintained by hand',
  });
  return {
    ok: true,
    currency: { code: saved.code, rate: Number(saved.rate) },
    appliesTo: 'prices shown after the save',
    automaticRates: 'PRD-PLT-024',
  };
}

export async function saveCurrencyAsync({
  code, name = null, symbol = null, rate = 1, displayLocale = null, customFormatting = null,
  roundingType = null, published = true, primary = false, customer = null,
}) {
  if (!await authorizeAsync(MANAGE_CURRENCIES, customer)) return denied(MANAGE_CURRENCIES);
  if (roundingType !== null && !ROUNDING_TYPES.includes(roundingType)) {
    return { ok: false, message: `the rounding type is one of ${ROUNDING_TYPES.join(', ')}` };
  }
  const existing = await currencyRepo().getOneAsync((c) => c.code === code);
  const row = {
    code, name: name ?? code, symbol, rate: Number(rate), displayLocale, customFormatting, roundingType, published, primary,
  };
  const saved = existing
    ? await currencyRepo().updateAsync({ ...existing, ...row })
    : await currencyRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, currency: saved };
}

/* ------------------------------------- PRD-PLT-024 the rate-provider framework ------------- */

/** IC-PLT-06: a PLT rate-provider plugin implementing the native IExchangeRateProvider. */
export function registerRateProvider({
  systemName, feature = 'PRD-PLT-024', getCurrencyLiveRatesAsync, external = false,
}) {
  return registerProvider(RATE_PROVIDER_CONTRACT, {
    owner: 'Product.PLT',
    systemName,
    feature,
    external,
    interfaceName: 'IExchangeRateProvider',
    getCurrencyLiveRatesAsync,
  });
}

/** The rate-provider plugins installed in this instance. */
export const rateProvidersAsync = async () => providers(RATE_PROVIDER_CONTRACT).map((p) => ({
  systemName: p.systemName,
  interfaceName: p.interfaceName ?? 'IExchangeRateProvider',
  external: p.external === true,
}));

/** The provider CurrencySettings.ActiveExchangeRateProviderSystemName selects. */
export async function activeRateProviderAsync({ storeId = 1 } = {}) {
  const systemName = await getSettingAsync('currencysettings.activeexchangerateprovidersystemname', storeId, null);
  const provider = providers(RATE_PROVIDER_CONTRACT)
    .find((p) => p.systemName === systemName) ?? null;
  return { systemName, provider, installed: Boolean(provider) };
}

export async function selectRateProviderAsync({
  systemName, autoUpdate = undefined, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MANAGE_CURRENCIES, customer)) return denied(MANAGE_CURRENCIES);
  const provider = providers(RATE_PROVIDER_CONTRACT).find((p) => p.systemName === systemName) ?? null;
  if (!provider) return { ok: false, message: `no rate-provider plugin ${systemName} is installed` };
  await saveSettingAsync('currencysettings.activeexchangerateprovidersystemname', systemName, storeId, 'rate provider');
  if (autoUpdate !== undefined) {
    await saveSettingAsync('currencysettings.autoupdateenabled', autoUpdate === true, storeId, 'rate provider');
  }
  return {
    ok: true,
    systemName,
    autoUpdateEnabled: await getSettingAsync('currencysettings.autoupdateenabled', storeId, false),
    task: UPDATE_RATE_TASK,
  };
}

/**
 * AC-PLT-024-01-01: the native UpdateExchangeRateTask asks the selected provider for rates
 * relative to the primary exchange-rate currency and updates Currency.Rate for each matching
 * currency. AC-PLT-024-01-02: when the source is unavailable no rate changes and the error goes
 * to the system log. AC-PLT-024-01-03: a rate outside the tolerance is left out of the result and
 * the deviation is logged for finance staff (BR-PLT-070).
 */
export async function runUpdateExchangeRateTaskAsync({ storeId = 1, customer = null } = {}) {
  const autoUpdate = await getSettingAsync('currencysettings.autoupdateenabled', storeId, false);
  const { systemName, provider } = await activeRateProviderAsync({ storeId });
  const base = await primaryExchangeRateCurrencyAsync({ storeId });
  if (autoUpdate !== true) {
    return {
      ok: false, ran: false, reason: 'CurrencySettings.AutoUpdateEnabled is off', task: UPDATE_RATE_TASK,
    };
  }
  if (!provider) {
    return {
      ok: false, ran: false, reason: `no rate-provider plugin is selected or installed (${systemName ?? 'none'})`, task: UPDATE_RATE_TASK,
    };
  }
  const tolerance = await getSettingAsync('plt.rateprovider.tolerance', storeId, null);
  const currencies = await currencyRepo().getAllAsync((c) => c.published !== false);
  const before = Object.fromEntries(currencies.map((c) => [c.code, Number(c.rate ?? 1)]));

  let rates;
  try {
    rates = await provider.getCurrencyLiveRatesAsync({ primaryExchangeRateCurrencyCode: base?.code ?? null });
  } catch (err) {
    const log = await logRepo().insertAsync({
      level: 'Error',
      shortMessage: `${systemName}: the exchange-rate source is unavailable`,
      fullMessage: err.message,
      source: 'UpdateExchangeRateTask',
      createdOnUtc: now(),
    });
    const run = await rateRunRepo().insertAsync({
      task: UPDATE_RATE_TASK,
      provider: systemName,
      status: 'Failed',
      error: err.message,
      updated: [],
      leftOut: [],
      ranOnUtc: now(),
    });
    return {
      ok: false,
      ran: true,
      failed: true,
      ratesChanged: 0,
      ratesAfter: before,
      systemLogEntry: log,
      run,
      message: 'No rate was changed and the error was written to the system log.',
    };
  }

  const updated = [];
  const leftOut = [];
  for (const entry of rates ?? []) {
    const currency = currencies.find((c) => c.code === entry.currencyCode);
    if (!currency) continue;
    const current = Number(currency.rate ?? 1);
    const next = Number(entry.rate);
    const movement = current === 0 ? null : Math.abs((next - current) / current);
    if (tolerance !== null && movement !== null && movement > Number(tolerance)) {
      // BR-PLT-070: the provider leaves the rate out of its result, so it is not applied.
      leftOut.push({
        currencyCode: entry.currencyCode,
        currentRate: current,
        sourceRate: next,
        movement: Number((movement * 100).toFixed(2)),
        tolerancePercent: Number(tolerance) * 100,
      });
      continue;
    }
    await currencyRepo().updateAsync({ ...currency, rate: next, rateUpdatedOnUtc: now() });
    updated.push({ currencyCode: entry.currencyCode, from: current, to: next });
  }

  for (const deviation of leftOut) {
    await logRepo().insertAsync({
      level: 'Warning',
      shortMessage: `${deviation.currencyCode}: the source rate moved ${deviation.movement}% and was not applied`,
      fullMessage: `tolerance ${deviation.tolerancePercent}% (plt.rateprovider.tolerance); current ${deviation.currentRate}, source ${deviation.sourceRate}`,
      source: 'UpdateExchangeRateTask',
      forRole: 'Finance',
      createdOnUtc: now(),
    });
    // BR-PLT-096: the finance staff are told through TRK-005.
    await sendAsync({
      event: 'Platform.RateNotApplied',
      to: 'finance staff',
      tokens: { currency: deviation.currencyCode, movement: deviation.movement },
      storeId,
      feature: 'PRD-PLT-024',
    });
  }

  const run = await rateRunRepo().insertAsync({
    task: UPDATE_RATE_TASK,
    provider: systemName,
    base: base?.code ?? null,
    status: 'Completed',
    updated,
    leftOut,
    ranOnUtc: now(),
  });
  return {
    ok: true,
    ran: true,
    base: base?.code ?? null,
    provider: systemName,
    updated,
    leftOut,
    tolerance,
    ...(tolerance === null
      ? { _notStatedInSource: 'plt.rateprovider.tolerance - BR-PLT-070 states the tolerance is configured and gives no default' }
      : {}),
    run,
    eventCode: leftOut.length > 0 ? 'Platform.RateNotApplied' : null,
  };
}

export const exchangeRateRunsAsync = () => rateRunRepo().getAllAsync();
export const systemLogAsync = (source = null) => logRepo()
  .getAllAsync((r) => (source ? r.source === source : true));
