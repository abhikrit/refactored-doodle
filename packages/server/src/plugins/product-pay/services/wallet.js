// PAY-009 wallet and store credit: a balance the shopper holds in the shop, tops up and spends.
//
// Held by FG-06, PAY-DIRECT / LIC-01 and WAL-01. WAL-01 is the one that changes the code: the
// spend model is either
//   (a) the wallet as a payment method, whole order only, or
//   (b) a partial spend applied as an order-total deduction, supplied by a PAY provider to the
//       CAT-042 IOrderTotalCalculationService override (PAY overrides nothing itself, OVR-REG).
// The register carries no Proposed option for WAL-01, and the PRD writes AC-PAY-009-01-03 for
// both, so the prototype builds both and the client chooses with pay.wallet.spendmodel. The key
// has no default: with nothing set the wallet is not offered as a way to pay and the screens say
// which decision is open.
//
// BR-PAY-040 is the rule the whole ledger exists for: the balance never goes below zero and every
// change is a ledger entry with a reference. Reservations at placement take
// ILocker 'pay-wallet-{WalletId}', so two orders cannot spend the same balance.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { withLockAsync } from '../../../core/locker.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { markOrderAsPaidAsync } from '../../product-chk/services/order-processing.js';
import { attemptsForOrderAsync, transitionAsync, TX } from './transactions.js';

const walletRepo = () => repository('Wallet');
const ledgerRepo = () => repository('WalletLedgerEntry');

export const WALLET_SYSTEM_NAME = 'Payments.Wallet';

export const WALLET_HOLD = {
  decisions: ['FG-06', 'PAY-DIRECT / LIC-01', 'WAL-01'],
  label: 'Prototype default - decisions FG-06, PAY-DIRECT / LIC-01, WAL-01 pending',
};

/** The two spend models of WAL-01, by the letters the decision uses. */
export const SPEND_MODEL = { a: 'a', b: 'b' };

export const LEDGER_TYPE = {
  TopUp: 'TopUp', Spend: 'Spend', Refund: 'Refund', Adjustment: 'Adjustment',
};

export const walletLockKey = (walletId) => `pay-wallet-${walletId}`;

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/** Whether the client runs a wallet at all, and which spend model (WAL-01). */
export async function walletSettingsAsync(storeId = 1) {
  const enabled = await getSettingAsync('pay.wallet.enabled', storeId, null);
  const model = await getSettingAsync('pay.wallet.spendmodel', storeId, null);
  return {
    enabled: enabled === true,
    spendModel: model === SPEND_MODEL.a || model === SPEND_MODEL.b ? model : null,
    keys: ['pay.wallet.enabled', 'pay.wallet.spendmodel'],
    notStatedInSource: enabled === null || model === null,
    decision: 'WAL-01',
    hold: WALLET_HOLD,
  };
}

export async function walletForAsync({ customerId, currencyCode = null, storeId = 1 }) {
  const existing = await walletRepo().getOneAsync((w) => Number(w.customerId) === Number(customerId));
  if (existing) return existing;
  return walletRepo().insertAsync({
    customerId: Number(customerId),
    balance: 0,
    heldAmount: 0,
    currencyCode,
    storeId: Number(storeId),
    createdOnUtc: new Date().toISOString(),
  });
}

async function writeEntryAsync({
  wallet, type, amount, orderId = null, reference, actor, storeId = 1,
}) {
  const entry = await ledgerRepo().insertAsync({
    walletId: wallet.id,
    customerId: wallet.customerId,
    type,
    amount: money(amount),
    orderId: orderId === null ? null : Number(orderId),
    reference,
    balanceAfter: money(wallet.balance),
    createdOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-001',
    area: 'PAY',
    feature: 'PRD-PAY-009',
    entity: 'WalletLedgerEntry',
    entityId: entry.id,
    actor: actor ?? 'system',
    storeId,
    after: {
      type, amount: entry.amount, reference, balanceAfter: entry.balanceAfter,
    },
    note: 'BR-PAY-040: every change to a wallet is a ledger entry with a reference',
  });
  return entry;
}

/**
 * AC-PAY-009-01-01: a top-up is paid through an active payment method and the balance rises only
 * after that payment is Successful. The caller (the storefront) hands in the transaction it
 * created; a transaction that has not succeeded adds nothing.
 */
export async function topUpAsync({
  customerId, amount, transactionId = null, reference = null, actor = 'shopper', storeId = 1,
}) {
  if (money(amount) <= 0) return { ok: false, message: 'a top-up needs an amount' };
  const settings = await walletSettingsAsync(storeId);
  if (!settings.enabled) {
    return { ok: false, message: 'the wallet is not enabled for this client', setting: settings.keys[0] };
  }
  const transaction = transactionId
    ? await repository('PaymentTransaction').getByIdAsync(Number(transactionId))
    : null;
  const wallet = await walletForAsync({ customerId, storeId });
  if (!transaction || transaction.status !== TX.Successful) {
    return {
      ok: false,
      credited: false,
      balance: money(wallet.balance),
      transactionStatus: transaction?.status ?? null,
      message: 'the balance rises only when the top-up payment is Successful',
      rule: 'AC-PAY-009-01-01',
    };
  }
  return withLockAsync(walletLockKey(wallet.id), async () => {
    const fresh = await walletRepo().getByIdAsync(Number(wallet.id));
    const already = await ledgerRepo().getOneAsync(
      (e) => e.type === LEDGER_TYPE.TopUp && e.reference === (reference ?? `transaction ${transaction.id}`),
    );
    if (already) {
      return {
        ok: true, duplicate: true, balance: money(fresh.balance), entry: already,
      };
    }
    const saved = await walletRepo().updateAsync({
      ...fresh, balance: money(Number(fresh.balance) + money(amount)),
    });
    const entry = await writeEntryAsync({
      wallet: saved,
      type: LEDGER_TYPE.TopUp,
      amount,
      reference: reference ?? `transaction ${transaction.id}`,
      actor,
      storeId,
    });
    return {
      ok: true, balance: saved.balance, entry, creditedAfterPayment: true,
    };
  });
}

/**
 * AC-PAY-009-01-01, the first half: the top-up is paid through an active payment method. The
 * attempt is an ordinary PAY transaction, so every rail, idempotency rule and callback of the
 * module applies; the balance itself moves only when that transaction is Successful, which the
 * settle pass below does.
 */
export async function startTopUpAsync({
  customerId, amount, systemName, data = {}, storeId = 1, actor = 'shopper',
}) {
  const settings = await walletSettingsAsync(storeId);
  if (!settings.enabled) {
    return { ok: false, message: 'the wallet is not enabled for this client', setting: 'pay.wallet.enabled' };
  }
  if (money(amount) <= 0) return { ok: false, message: 'a top-up needs an amount' };
  const customer = await repository('Customer').getByIdAsync(Number(customerId));
  const wallet = await walletForAsync({ customerId, storeId });
  const { methodsForCheckoutAsync } = await import('./routing.js');
  const offered = await methodsForCheckoutAsync({ storeId, customer, total: money(amount) });
  const method = offered.available.find((m) => m.systemName === systemName) ?? null;
  if (!method) {
    return {
      ok: false,
      message: `${systemName} is not an active payment method for this store`,
      activeSystemNames: offered.activeSystemNames,
    };
  }
  if (systemName === WALLET_SYSTEM_NAME) {
    return { ok: false, message: 'a wallet cannot be topped up from itself' };
  }
  const { beginAttemptAsync } = await import('./transactions.js');
  const attempt = await beginAttemptAsync({
    systemName,
    amount: money(amount),
    currency: wallet.currencyCode ?? method.currency ?? null,
    checkoutReference: `wallet-top-up-${wallet.id}-${Date.now()}`,
    customer,
    storeId,
    data,
  });
  if (attempt.ok === false) return { ok: false, message: attempt.message };
  const row = await repository('WalletTopUp').insertAsync({
    walletId: wallet.id,
    customerId: Number(customerId),
    amount: money(amount),
    transactionId: attempt.transactionId,
    methodSystemName: systemName,
    credited: false,
    storeId: Number(storeId),
    createdOnUtc: new Date().toISOString(),
  });
  return {
    ok: true,
    topUp: row,
    transactionId: attempt.transactionId,
    transactionStatus: attempt.status,
    providerRef: attempt.providerRef,
    customerAction: attempt.customerAction ?? null,
    balanceRisesWhen: 'the top-up payment is Successful (AC-PAY-009-01-01)',
    actor,
  };
}

/** The pass that credits the top-ups whose payment has succeeded, and only those. */
export async function settleTopUpsAsync({ storeId = 1, actor = 'system' } = {}) {
  const pending = await repository('WalletTopUp').getAllAsync((t) => t.credited !== true);
  const credited = [];
  const waiting = [];
  for (const row of pending) {
    const result = await topUpAsync({
      customerId: row.customerId,
      amount: row.amount,
      transactionId: row.transactionId,
      reference: `top-up ${row.id}`,
      actor,
      storeId,
    });
    if (result.ok === true) {
      await repository('WalletTopUp').updateAsync({ ...row, credited: true, creditedOnUtc: new Date().toISOString() });
      credited.push({ topUpId: row.id, amount: row.amount, balance: result.balance });
    } else {
      waiting.push({ topUpId: row.id, transactionStatus: result.transactionStatus ?? null });
    }
  }
  return { ok: true, credited, waiting };
}

/** The balance a shopper may spend: what is there, less what placement is holding. */
export async function availableAsync({ customerId, storeId = 1 }) {
  const wallet = await walletForAsync({ customerId, storeId });
  return {
    walletId: wallet.id,
    balance: money(wallet.balance),
    held: money(wallet.heldAmount),
    available: money(Number(wallet.balance) - Number(wallet.heldAmount)),
    currencyCode: wallet.currencyCode,
  };
}

/**
 * AC-PAY-009-02-01: the balance and the ledger entries on My account.
 */
export async function walletViewAsync({ customerId, storeId = 1 }) {
  const settings = await walletSettingsAsync(storeId);
  const wallet = await walletForAsync({ customerId, storeId });
  const entries = (await ledgerRepo().getAllAsync((e) => Number(e.walletId) === Number(wallet.id)))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  return {
    ok: true,
    enabled: settings.enabled,
    spendModel: settings.spendModel,
    balance: money(wallet.balance),
    held: money(wallet.heldAmount),
    available: money(Number(wallet.balance) - Number(wallet.heldAmount)),
    currencyCode: wallet.currencyCode,
    entries,
    hold: WALLET_HOLD,
  };
}

/**
 * AC-PAY-009-01-02 (model (a)) and AC-PAY-009-01-03: whether the wallet can pay this order.
 * Under (a) a balance below the total means the wallet is not offered and the shopper is told
 * Pay.WalletInsufficient; under (b) whatever is there is deducted and the rest is paid another
 * way.
 */
export async function spendPlanAsync({
  customerId, total, storeId = 1,
}) {
  const settings = await walletSettingsAsync(storeId);
  const funds = await availableAsync({ customerId, storeId });
  if (!settings.enabled) {
    return {
      ok: false, enabled: false, message: 'the wallet is not enabled for this client', hold: WALLET_HOLD,
    };
  }
  if (settings.spendModel === null) {
    return {
      ok: false,
      enabled: true,
      spendModel: null,
      message: 'the spend model is undecided (WAL-01), so the wallet is not offered as a way to pay',
      decision: 'WAL-01',
      hold: WALLET_HOLD,
    };
  }
  if (settings.spendModel === SPEND_MODEL.a) {
    const enough = funds.available >= money(total);
    return {
      ok: enough,
      spendModel: SPEND_MODEL.a,
      wholeOrderOnly: true,
      deduction: enough ? money(total) : 0,
      remainderToPay: enough ? 0 : money(total),
      available: funds.available,
      messageKey: enough ? null : 'Pay.WalletInsufficient',
      message: enough ? null : resource('Pay.WalletInsufficient'),
      hold: WALLET_HOLD,
    };
  }
  const deduction = Math.min(funds.available, money(total));
  return {
    ok: deduction > 0,
    spendModel: SPEND_MODEL.b,
    wholeOrderOnly: false,
    deduction: money(deduction),
    remainderToPay: money(money(total) - deduction),
    available: funds.available,
    appliedThrough: 'a PAY deduction provider to the CAT-042 IOrderTotalCalculationService override (IC-CAT-06)',
    payOverridesNothing: true,
    messageKey: deduction > 0 ? null : 'Pay.WalletInsufficient',
    message: deduction > 0 ? null : resource('Pay.WalletInsufficient'),
    hold: WALLET_HOLD,
  };
}

/**
 * AC-PAY-009-01-04 / IC-CAT-06: the three operations the CAT-042 placement participant calls.
 * Reserve holds the balance under 'pay-wallet-{WalletId}' (a shortfall refuses placement with
 * Pay.WalletInsufficient); Confirm writes one Spend entry with the saved OrderId; Release drops
 * the hold. The deduction calculation itself writes nothing (BR-PAY-040).
 */
export async function walletDeductionProviderAsync({
  operation, customerId = null, amount = null, orderId = null, reservationId = null,
  total = null, storeId = 1, actor = 'placement',
}) {
  const settings = await walletSettingsAsync(storeId);
  if (!settings.enabled || settings.spendModel !== SPEND_MODEL.b) {
    return { ok: true, applies: false, reason: 'spend model (b) is not the configured model' };
  }
  if (operation === 'Adjust') {
    // the calculation only: nothing is written (BR-PAY-040)
    const plan = await spendPlanAsync({ customerId, total, storeId });
    return {
      ok: true,
      applies: plan.deduction > 0,
      adjustment: -money(plan.deduction),
      label: 'Wallet balance',
      wrote: 'nothing',
      contract: 'IC-CAT-06',
    };
  }
  const wallet = await walletForAsync({ customerId, storeId });
  if (operation === 'Reserve') {
    return withLockAsync(walletLockKey(wallet.id), async () => {
      const fresh = await walletRepo().getByIdAsync(Number(wallet.id));
      const available = money(Number(fresh.balance) - Number(fresh.heldAmount));
      const wanted = money(amount);
      if (wanted > available) {
        return {
          ok: false,
          messageKey: 'Pay.WalletInsufficient',
          message: resource('Pay.WalletInsufficient'),
          available,
          wanted,
          rule: 'BR-PAY-040',
        };
      }
      const saved = await walletRepo().updateAsync({
        ...fresh, heldAmount: money(Number(fresh.heldAmount) + wanted),
      });
      return {
        ok: true,
        reservation: { walletId: saved.id, amount: wanted, customerId: saved.customerId },
        held: saved.heldAmount,
        lockKey: walletLockKey(saved.id),
      };
    });
  }
  if (operation === 'Confirm') {
    return withLockAsync(walletLockKey(wallet.id), async () => {
      const fresh = await walletRepo().getByIdAsync(Number(wallet.id));
      const spent = money(amount);
      const order = orderId ? await repository('Order').getByIdAsync(Number(orderId)) : null;
      const saved = await walletRepo().updateAsync({
        ...fresh,
        balance: money(Number(fresh.balance) - spent),
        heldAmount: money(Math.max(0, Number(fresh.heldAmount) - spent)),
      });
      const entry = await writeEntryAsync({
        wallet: saved,
        type: LEDGER_TYPE.Spend,
        amount: spent,
        orderId: order?.id ?? orderId,
        reference: order ? `order ${order.orderNumber}` : `order ${orderId}`,
        actor,
        storeId,
      });
      return {
        ok: true, entry, balance: saved.balance, entries: 1, contract: 'IC-CAT-06',
      };
    });
  }
  if (operation === 'Release') {
    return withLockAsync(walletLockKey(wallet.id), async () => {
      const fresh = await walletRepo().getByIdAsync(Number(wallet.id));
      const saved = await walletRepo().updateAsync({
        ...fresh, heldAmount: money(Math.max(0, Number(fresh.heldAmount) - money(amount))),
      });
      return { ok: true, held: saved.heldAmount, released: money(amount) };
    });
  }
  return { ok: false, message: `IC-CAT-06 has no operation ${operation}` };
}

/** PAY registers its deduction provider with the CAT-042 host; it overrides nothing itself. */
export function registerWalletDeductionProvider() {
  return registerProvider('IC-CAT-06', {
    area: 'PAY',
    feature: 'PRD-PAY-009',
    name: 'wallet deduction (WAL-01 option (b))',
    lockKey: ({ customerId }) => (customerId ? `pay-wallet-customer-${customerId}` : null),
    fn: walletDeductionProviderAsync,
  });
}

/**
 * AC-PAY-009-01-02 (model (a)): the wallet pays the whole order. The balance is debited once, the
 * order is marked paid through the host and the ledger records the debit.
 */
export async function payOrderFromWalletAsync({
  orderNumber = null, orderId = null, actor = 'shopper', storeId = 1,
}) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const settings = await walletSettingsAsync(storeId);
  if (settings.spendModel !== SPEND_MODEL.a) {
    return {
      ok: false,
      message: 'paying a whole order from the wallet is spend model (a); this client is not on it',
      spendModel: settings.spendModel,
      decision: 'WAL-01',
    };
  }
  const wallet = await walletForAsync({ customerId: order.customerId, storeId });
  return withLockAsync(walletLockKey(wallet.id), async () => {
    const fresh = await walletRepo().getByIdAsync(Number(wallet.id));
    const total = money(order.total);
    const available = money(Number(fresh.balance) - Number(fresh.heldAmount));
    // the order may already have been paid from this wallet: that is a no-op, not a shortfall
    const spentAlready = await ledgerRepo().getOneAsync(
      (e) => e.type === LEDGER_TYPE.Spend && Number(e.orderId) === Number(order.id),
    );
    if (spentAlready) {
      return {
        ok: true, duplicate: true, debitedOnce: true, balance: money(fresh.balance), entry: spentAlready,
      };
    }
    if (available < total) {
      return {
        ok: false,
        messageKey: 'Pay.WalletInsufficient',
        message: resource('Pay.WalletInsufficient'),
        available,
        rule: 'BR-PAY-040',
      };
    }
    const saved = await walletRepo().updateAsync({ ...fresh, balance: money(Number(fresh.balance) - total) });
    const entry = await writeEntryAsync({
      wallet: saved,
      type: LEDGER_TYPE.Spend,
      amount: total,
      orderId: order.id,
      reference: `order ${order.orderNumber}`,
      actor,
      storeId,
    });
    const attempts = await attemptsForOrderAsync(order);
    const transaction = attempts[0] ?? null;
    if (transaction && transaction.status !== TX.Successful) {
      await transitionAsync({
        transactionId: transaction.id,
        to: TX.Successful,
        reason: 'the order was paid from the wallet balance',
        actor,
        storeId,
      });
    } else {
      await markOrderAsPaidAsync({
        orderId: order.id,
        note: 'the order was paid from the wallet balance (PAY-009)',
        actor,
        feature: 'PRD-PAY-009',
        storeId,
      });
    }
    const after = await repository('Order').getByIdAsync(Number(order.id));
    return {
      ok: true,
      balance: saved.balance,
      entry,
      debitedOnce: true,
      orderPaymentStatus: after.paymentStatus,
      hold: WALLET_HOLD,
    };
  });
}

/**
 * AC-PAY-009-03-01: a refund the shopper asked to have in the wallet. The wallet is credited, the
 * ledger records the order reference, and the native refund is recorded offline (by PAY-016,
 * which owns the refund itself; this is the wallet half).
 */
export async function creditRefundAsync({
  customerId, amount, orderId = null, orderNumber = null, refundId = null, actor = 'finance',
  storeId = 1,
}) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : (orderNumber ? await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber) : null);
  const wallet = await walletForAsync({ customerId: customerId ?? order?.customerId, storeId });
  return withLockAsync(walletLockKey(wallet.id), async () => {
    const fresh = await walletRepo().getByIdAsync(Number(wallet.id));
    const reference = refundId ? `refund ${refundId}` : `order ${order?.orderNumber ?? orderNumber}`;
    const already = await ledgerRepo().getOneAsync(
      (e) => e.type === LEDGER_TYPE.Refund && e.reference === reference,
    );
    if (already) return { ok: true, duplicate: true, balance: money(fresh.balance), entry: already };
    const saved = await walletRepo().updateAsync({
      ...fresh, balance: money(Number(fresh.balance) + money(amount)),
    });
    const entry = await writeEntryAsync({
      wallet: saved,
      type: LEDGER_TYPE.Refund,
      amount,
      orderId: order?.id ?? null,
      reference,
      actor,
      storeId,
    });
    return {
      ok: true,
      balance: saved.balance,
      entry,
      orderReference: order?.orderNumber ?? orderNumber ?? null,
      nativeRefundRecorded: 'offline, by PAY-016 through IOrderProcessingService',
      hold: WALLET_HOLD,
    };
  });
}

/**
 * AC-PAY-009-01-05 / IC-PAY-10 GetWalletDeduction: what was deducted from an order, for wallet
 * reconciliation (PAY-019, RPT). Documents and order totals read the CAT-042 record instead -
 * PAY registers no document token for it, and native Order has no field for it.
 */
export async function walletDeductionAsync({ orderId = null, orderNumber = null }) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const entries = await ledgerRepo().getAllAsync(
    (e) => e.type === LEDGER_TYPE.Spend && Number(e.orderId) === Number(order.id),
  );
  const adjustments = [];
  for (const provider of providers('IC-CAT-06')) {
    if (provider.feature === 'PRD-PAY-009') continue;
    adjustments.push(provider.feature);
  }
  return {
    ok: true,
    orderNumber: order.orderNumber,
    amount: money(entries.reduce((sum, e) => sum + Number(e.amount ?? 0), 0)),
    ledgerReferences: entries.map((e) => ({ entryId: e.id, reference: e.reference })),
    contract: 'IC-PAY-10',
    forWalletReconciliationOnly: true,
    documentsAndTotalsReadInstead: 'the CAT-042 record (IC-CAT-06 GetOrderAdjustments; token %Order.TotalAdjustments%)',
    payRegistersNoDocumentToken: true,
    nativeOrderHasNoField: true,
    otherAdjustmentProviders: adjustments,
    hold: WALLET_HOLD,
  };
}
