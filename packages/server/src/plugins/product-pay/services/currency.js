// PAY-023 multi-currency settlement: the shopper pays in their own currency while the client's
// books stay in one. Held by C-FX, the open question of what KTDA's rails actually settle in.
//
// What this feature owns is the charge: which currency the provider is asked for, at what rate,
// with what conversion fee, and what the shopper is told before they pay. The catalogue price in
// another currency is not this feature's - CAT-039 and CAT-042 own per-currency price lists
// (PRICE-500) - and the rates themselves come from the native rate provider, which the pack
// maintains as Currency rows.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';

const choiceRepo = () => repository('CustomerCurrencyChoice');

export const CURRENCY_HOLD = {
  decision: 'C-FX',
  label: 'Prototype default - decision C-FX pending',
  note: 'what each rail settles in is not stated in source: KTDA prices in USD (REQ-KTDA-LOC-002) while M-Pesa settles in KES',
};

const money = (value, places = 2) => Number(Number(value ?? 0).toFixed(places));

/** The currencies the pack maintains, with the native rate against the primary one. */
export async function currenciesAsync({ storeId = 1 } = {}) {
  const rows = await repository('Currency').getAllAsync((c) => c.published !== false);
  const primary = rows.find((c) => c.primary === true) ?? rows[0] ?? null;
  return {
    currencies: rows.map((c) => ({
      code: c.code,
      name: c.name,
      symbol: c.symbol ?? null,
      rate: Number(c.rate ?? 1),
      primary: c.primary === true,
    })),
    primary: primary
      ? {
        code: primary.code, name: primary.name, symbol: primary.symbol ?? null, rate: Number(primary.rate ?? 1),
      }
      : null,
    provider: 'the native rate provider (the bundled ECB plugin in 5.00); the pack maintains the rows',
    storeId,
  };
}

/** What the shopper chose in the currency selector, kept for their session. */
export async function chosenCurrencyAsync({ sessionId = null, customerId = null, storeId = 1 }) {
  const row = await choiceRepo().getOneAsync(
    (c) => (sessionId && c.sessionId === sessionId) || (customerId && Number(c.customerId) === Number(customerId)),
  );
  const { primary } = await currenciesAsync({ storeId });
  return {
    code: row?.code ?? primary?.code ?? null,
    chosen: Boolean(row),
    primaryCode: primary?.code ?? null,
  };
}

export async function chooseCurrencyAsync({
  sessionId = null, customerId = null, code, storeId = 1,
}) {
  const { currencies } = await currenciesAsync({ storeId });
  const currency = currencies.find((c) => c.code === code);
  if (!currency) return { ok: false, message: `${code} is not an active currency for this store` };
  const existing = await choiceRepo().getOneAsync(
    (c) => (sessionId && c.sessionId === sessionId) || (customerId && Number(c.customerId) === Number(customerId)),
  );
  const row = existing
    ? await choiceRepo().updateAsync({ ...existing, code })
    : await choiceRepo().insertAsync({
      sessionId,
      customerId: customerId === null ? null : Number(customerId),
      code,
      storeId: Number(storeId),
      createdOnUtc: new Date().toISOString(),
    });
  return { ok: true, code: row.code, currency };
}

/** The conversion fee the client charges, if any. Neither source states one, so it has no default. */
export async function conversionFeeAsync(storeId = 1) {
  const value = await getSettingAsync('pay.currency.conversionfee', storeId, null);
  return {
    percentage: value === null || value === undefined ? null : Number(value),
    key: 'pay.currency.conversionfee',
    notStatedInSource: value === null || value === undefined,
  };
}

/**
 * What each rail settles in. This is exactly what C-FX is open about, so the key has no default:
 * with nothing stated the charge is made in the store's base currency and the shopper is shown
 * the converted amount (AC-PAY-023-02-01, the PRD's Proposed option).
 */
export async function settlementCurrencyAsync({ systemName, storeId = 1 }) {
  const map = await getSettingAsync('pay.currency.settlement', storeId, null) ?? {};
  const stated = map[systemName] ?? null;
  return {
    code: stated,
    key: 'pay.currency.settlement',
    notStatedInSource: stated === null,
    decision: 'C-FX',
  };
}

/**
 * AC-PAY-023-01-02 and AC-PAY-023-02-01: the charge, the rate and the fee, worked out before the
 * shopper pays. A rail that can charge in the customer's currency does; a rail that settles only
 * in the base currency is charged in it and the shopper sees the converted amount.
 */
export async function settlementPlanAsync({
  systemName, amount, customerCurrencyCode = null, sessionId = null, customerId = null, storeId = 1,
}) {
  const { currencies, primary, provider } = await currenciesAsync({ storeId });
  const chosen = customerCurrencyCode
    ?? (await chosenCurrencyAsync({ sessionId, customerId, storeId })).code;
  const customer = currencies.find((c) => c.code === chosen) ?? primary;
  if (!customer || !primary) {
    return { ok: false, message: 'this store has no active currency' };
  }
  const { mockRegistry } = await import('@product/mocks');
  const adapter = mockRegistry[systemName] ?? null;
  const settlement = await settlementCurrencyAsync({ systemName, storeId });
  const fee = await conversionFeeAsync(storeId);

  // the rate of the Currency row is the number of customer-currency units per base unit
  const rate = Number(customer.rate ?? 1);
  const inCustomer = money(Number(amount));
  const inBase = money(rate === 0 ? Number(amount) : Number(amount) / rate);

  // a rail charges in the customer's currency only where the client has said it settles in it
  const chargeInCustomer = settlement.code !== null && settlement.code === customer.code;
  const chargeCurrency = chargeInCustomer ? customer.code : primary.code;
  const chargeAmount = chargeInCustomer ? inCustomer : inBase;
  const conversionFee = fee.percentage === null
    ? null
    : money(chargeAmount * Number(fee.percentage));

  return {
    ok: true,
    customerCurrency: { code: customer.code, symbol: customer.symbol, rate },
    baseCurrency: { code: primary.code, symbol: primary.symbol },
    amountInCustomerCurrency: inCustomer,
    amountInBaseCurrency: inBase,
    charge: {
      currencyCode: chargeCurrency,
      amount: chargeAmount,
      inCustomerCurrency: chargeInCustomer,
    },
    conversionFee,
    conversionFeeStated: !fee.notStatedInSource,
    conversionFeeKey: fee.key,
    disclosedBeforePayment: {
      rate,
      rateText: `1 ${primary.code} = ${rate} ${customer.code}`,
      convertedAmount: chargeInCustomer ? inCustomer : inBase,
      conversionFee,
    },
    settlement,
    rateProvider: provider,
    multiCurrencyCharging: chargeInCustomer,
    adapter: adapter?.systemName ?? null,
    hold: settlement.notStatedInSource ? CURRENCY_HOLD : null,
  };
}

/**
 * AC-PAY-023-01-01: the order stores the customer currency and the rate. PAY writes them onto the
 * order and its transaction as the order is saved (the CHK-003 placement participant), so a
 * later report, refund or reconciliation reads the rate that applied at the time.
 */
export async function recordCurrencyAsync({
  orderId, systemName = null, sessionId = null, customerId = null, storeId = 1, actor = 'placement',
}) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const plan = await settlementPlanAsync({
    systemName: systemName ?? order.paymentMethodSystemName,
    amount: order.total,
    sessionId,
    customerId: customerId ?? order.customerId,
    storeId,
  });
  if (plan.ok !== true) return plan;
  const saved = await repository('Order').updateAsync({
    ...order,
    customerCurrencyCode: plan.customerCurrency.code,
    currencyRate: plan.customerCurrency.rate,
    baseCurrencyCode: plan.baseCurrency.code,
    chargeCurrencyCode: plan.charge.currencyCode,
    chargeAmount: plan.charge.amount,
  });
  const attempts = await repository('PaymentTransaction')
    .getAllAsync((t) => Number(t.orderId) === Number(order.id));
  for (const attempt of attempts) {
    await repository('PaymentTransaction').updateAsync({
      ...attempt,
      customerCurrencyCode: plan.customerCurrency.code,
      exchangeRate: plan.customerCurrency.rate,
      currencyCode: plan.charge.currencyCode,
    });
  }
  await auditAsync({
    event: 'AUD-PAY-001',
    area: 'PAY',
    feature: 'PRD-PAY-023',
    entity: 'Order',
    entityId: order.id,
    actor,
    storeId,
    after: {
      customerCurrencyCode: plan.customerCurrency.code,
      currencyRate: plan.customerCurrency.rate,
      chargeCurrencyCode: plan.charge.currencyCode,
    },
    note: 'the customer currency and the rate that applied were recorded with the order (PAY-023)',
  });
  return {
    ok: true,
    order: saved,
    plan,
    transactions: attempts.length,
    hold: plan.hold,
  };
}

/** What the payment step shows about currency, and what the admin currency screen reads. */
export async function currencyViewAsync({
  sessionId = null, customerId = null, systemName = null, amount = null, storeId = 1,
}) {
  const { currencies, primary, provider } = await currenciesAsync({ storeId });
  const chosen = await chosenCurrencyAsync({ sessionId, customerId, storeId });
  const plan = systemName && amount !== null
    ? await settlementPlanAsync({
      systemName, amount, sessionId, customerId, storeId,
    })
    : null;
  return {
    ok: true,
    currencies,
    primary,
    chosen: chosen.code,
    rateProvider: provider,
    plan,
    catalogueOwner: 'CAT-039 and CAT-042 own per-currency catalogue prices (PRICE-500); PAY-023 owns the charge',
    hold: CURRENCY_HOLD,
  };
}
