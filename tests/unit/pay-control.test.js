// Control and reporting: PRD-PAY-019 the operations console (3 ACs), PRD-PAY-020 tax calculation
// (2), PRD-PAY-021 tax on fees and tax reporting (3), PRD-PAY-022 bulk disbursements (4),
// PRD-PAY-034 outlet receipts and cash-up (4) and PRD-PAY-036 offline direct payment (4).
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { registerProvider } from '../../packages/server/src/core/providers.js';
import { saveCredentialAsync } from '../../packages/server/src/plugins/product-pay/services/connector.js';
import {
  attemptsForOrderAsync, transitionAsync, beginAttemptAsync, TX,
} from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import { providerCallbackAsync } from '../../packages/server/src/plugins/product-pay/services/mobile-money.js';
import {
  consoleAsync, exceptionsViewAsync, manualActionAsync, interventionsAsync,
  EXCEPTION_QUEUE_DECISION, MANUAL_ACTIONS,
} from '../../packages/server/src/plugins/product-pay/services/console.js';
import {
  taxSettingsAsync, saveCategoryAsync, saveRateAsync, calculateOrderTaxAsync, rateForAsync,
  saveTaxRuleAsync, taxRuleInForceAsync, applyCommissionTaxAsync, taxReportAsync, TAX_RULE_SCOPE,
} from '../../packages/server/src/plugins/product-pay/services/tax.js';
import {
  uploadBatchAsync, revalidateBatchAsync, approveBatchAsync, sendBatchAsync, retryPolicyAsync,
  batchesAsync, LINE_STATE, BATCH_STATE, SM_PAY_08,
} from '../../packages/server/src/plugins/product-pay/services/disbursements.js';
import {
  openShiftAsync, closeShiftAsync, reviewShiftAsync, printReceiptAsync, cashUpViewAsync,
  shiftsAsync, shiftLinesAsync, RECEIPT_FORMAT, PHASE_HOLD, SHIFT_STATE,
} from '../../packages/server/src/plugins/product-pay/services/shifts.js';
import { runShiftReconciliationAsync, RECONCILIATION_CLASS } from '../../packages/server/src/plugins/product-pay/services/reconciliation.js';
import {
  takeCashAtOutletAsync, issueOutletReferenceAsync, OUTLET_SYSTEM_NAME,
} from '../../packages/server/src/plugins/product-pay/services/cash.js';
import {
  markPaidBySellerAsync, buyerConfirmsAsync, buyerContestsAsync, offlinePaymentStateAsync,
  UPLOAD_CONTEXT, HOLDS as OFFLINE_HOLDS,
} from '../../packages/server/src/plugins/product-pay/services/offline-direct.js';
import { uploadContextsAsync } from '../../packages/server/src/plugins/product-adm/services/uploads.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';
import { mockRegistry } from '@product/mocks';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const MOBILE = 'Payments.TnmMpamba';
const CARD = 'Payments.Card';

let n = 0;
async function signedInAsync(label) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `control-${n}@example.com`, firstName: 'Control', lastName: 'Shopper', roles: ['Registered'], phone: `+2659962${1000 + n}`,
  });
  const sessionId = `${label}-${customer.id}`;
  await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, sessionId);
  clearPlacementInterval(customer.id);
  return { customer, sessionId };
}

async function productAsync() {
  const quotas = await repository('Quota').getAllAsync((q) => q.scope === 'product');
  const reserved = new Set(quotas.map((q) => String(q.refId)));
  const rows = await repository('Product').getAllAsync((p) => p.published === true && !p.deleted
    && p.isShipEnabled !== false && p.vendorId && !reserved.has(String(p.id))
    && !(p.limitedToCustomerRoles?.length > 0));
  return rows[0];
}

async function placedOrderAsync(label, systemName = MOBILE, { pay = false } = {}) {
  const product = await productAsync();
  const { sessionId, customer } = await signedInAsync(label);
  await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, sessionId);
  const placed = await api.post('/api/checkout-area/checkout/confirm', {
    paymentMethodSystemName: systemName,
    termsAccepted: true,
    paymentData: { phone: '265880000001' },
  }, sessionId);
  assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
  const attempts = await attemptsForOrderAsync(order);
  if (pay && systemName === MOBILE) {
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'control-token', storeId: 1 });
    await providerCallbackAsync({
      systemName: MOBILE, providerRef: attempts[0].providerRef, token: 'control-token', storeId: 1,
    });
  }
  return {
    order: await repository('Order').getByIdAsync(order.id),
    transaction: attempts[0],
    items: await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id)),
    customer,
    sessionId,
    product,
  };
}

async function withSettingAsync(key, value, fn, storeId = 1) {
  const before = await getSettingAsync(key, storeId);
  await saveSettingAsync(key, value, storeId);
  try { return await fn(); } finally {
    if (before === undefined) await deleteSettingAsync(key, storeId);
    else await saveSettingAsync(key, before, storeId);
  }
}

/* ============================================== PRD-PAY-019 the operations console ===== */

describe('PRD-PAY-019 one screen for the payments that need looking at', () => {
  test('AC-PAY-019-01-01', async () => {
    // "they see transactions with filters (date, method, status, order, provider reference) and an
    //  exceptions view (Pending beyond the wait time, callback errors, unmatched)"
    const { order, transaction } = await placedOrderAsync('console-list', MOBILE);
    const view = await consoleAsync({ storeId: 1 });
    assert.ok(view.transactions.length >= 1);
    const mine = view.transactions.find((t) => Number(t.id) === Number(transaction.id));
    assert.ok(mine, 'the payment is in the log');
    assert.deepEqual(mine.orderNumbers, [order.orderNumber]);
    assert.ok(view.methods.includes(MOBILE));
    assert.ok(view.statuses.includes(TX.Pending));

    // every filter the criterion names
    assert.ok((await consoleAsync({ method: MOBILE, storeId: 1 })).transactions.every((t) => t.methodSystemName === MOBILE));
    assert.ok((await consoleAsync({ status: TX.Pending, storeId: 1 })).transactions.every((t) => t.status === TX.Pending));
    assert.equal((await consoleAsync({ orderNumber: order.orderNumber, storeId: 1 })).transactions.length, 1);
    assert.equal((await consoleAsync({ providerRef: transaction.providerRef, storeId: 1 })).transactions.length, 1);
    assert.equal((await consoleAsync({ from: '2000-01-01', to: '2000-01-02', storeId: 1 })).transactions.length, 0);

    // the exceptions view
    await withSettingAsync('pay.mobilemoney.waitseconds', 0, async () => {
      const exceptions = await exceptionsViewAsync({ storeId: 1, now: Date.now() + 60000 });
      assert.ok(exceptions.beyondWait.some((e) => Number(e.transactionId) === Number(transaction.id)),
        'a payment still pending beyond the wait time');
      assert.ok(Array.isArray(exceptions.callbackErrors), 'callbacks that were refused');
      assert.ok(Array.isArray(exceptions.unmatched), 'and statement lines nothing matched');
      assert.equal(exceptions.exceptionQueueDecision.decision, 'PAYEX-ADM');
      assert.match(exceptions.exceptionQueueDecision.label, /Prototype default - decision PAYEX-ADM pending/);
    });
  });

  test('AC-PAY-019-01-02', async () => {
    // "when they take a manual action (re-query status, mark paid with evidence, capture, void,
    //  cancel attempt), then a reason is mandatory, the action calls IOrderProcessingService and
    //  is written to the audit trail (AUD-PAY-002)"
    assert.deepEqual(
      Object.keys(MANUAL_ACTIONS).sort(),
      ['cancel-attempt', 'capture', 'mark-paid', 'requery-status', 'void'],
    );
    const { order, transaction } = await placedOrderAsync('console-action', MOBILE);

    const noReason = await manualActionAsync({
      action: 'mark-paid', orderNumber: order.orderNumber, evidence: 'receipt 7781', storeId: 1,
    });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.reasonRequired, true);
    assert.equal(noReason.rule, 'BR-PAY-100');

    const noEvidence = await manualActionAsync({
      action: 'mark-paid', orderNumber: order.orderNumber, reason: 'the shopper paid at the bank', storeId: 1,
    });
    assert.equal(noEvidence.evidenceRequired, true);

    const marked = await manualActionAsync({
      action: 'mark-paid',
      orderNumber: order.orderNumber,
      transactionId: transaction.id,
      reason: 'the shopper paid at the bank and sent the slip',
      evidence: 'bank slip 7781',
      actor: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(marked.ok, true);
    assert.equal(marked.through, 'IOrderProcessingService.MarkOrderAsPaidAsync');
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');
    assert.equal((await repository('PaymentTransaction').getByIdAsync(transaction.id)).status, TX.Successful);

    const trail = await auditTrailAsync({ event: 'AUD-PAY-002' });
    const entry = trail.find((e) => e.after?.action === 'mark-paid' && e.after?.evidence === 'bank slip 7781');
    assert.ok(entry, 'the intervention is on the audit trail');
    assert.equal(entry.actor, 'finance@example.com');
    assert.match(entry.note, /sent the slip/, 'with the reason');

    // re-querying the provider, and an attempt closed so the shopper can start again
    const second = await placedOrderAsync('console-requery', MOBILE);
    const queried = await manualActionAsync({
      action: 'requery-status', transactionId: second.transaction.id, reason: 'the shopper says they paid', storeId: 1,
    });
    assert.equal(queried.ok, true);
    assert.equal(queried.audited, 'AUD-PAY-002');
    const cancelled = await manualActionAsync({
      action: 'cancel-attempt', transactionId: second.transaction.id, reason: 'the shopper will start again', storeId: 1,
    });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.orderStaysPending, true);
    assert.equal((await repository('Order').getByIdAsync(second.order.id)).paymentStatus, 'Pending');

    const history = await interventionsAsync({ storeId: 1 });
    assert.ok(history.some((h) => h.action === 'mark-paid' && h.evidence === 'bank slip 7781'));
  });

  test('AC-PAY-019-01-03', async () => {
    // "the user lacks the permission, then access is denied"
    const denied = await api.get('/api/payments/admin/console', SESSIONS.catalogue);
    assert.equal(denied.ok, false);
    assert.equal(denied.permission, 'Payments.Core.Transactions.View');

    const deniedAction = await api.post('/api/payments/admin/console/action', {
      action: 'mark-paid', orderNumber: 'X', reason: 'because', evidence: 'none',
    }, SESSIONS.catalogue);
    assert.equal(deniedAction.permission, 'Payments.Core.Transactions.CreateEditDelete');

    // the reader may look and the finance role may act
    const allowed = await api.get('/api/payments/admin/console', SESSIONS.finance);
    assert.ok(Array.isArray(allowed.transactions));
    assert.equal(allowed.exceptionQueueDecision.decision, EXCEPTION_QUEUE_DECISION.decision);
  });
});

/* ======================================================= PRD-PAY-020 tax ============== */

describe('PRD-PAY-020 the tax on a sale', () => {
  test('AC-PAY-020-01-01', async () => {
    // "tax categories and rates are configured (native provider) ... tax is computed per line and
    //  shown including or excluding tax per the store setting"
    const category = await saveCategoryAsync({ name: 'Standard goods', storeId: 1 });
    const standard = await saveRateAsync({
      taxCategoryId: category.category.id, countryCode: 'MW', percentage: 16.5, storeId: 1,
    });
    const regional = await saveRateAsync({
      taxCategoryId: category.category.id, countryCode: 'MW', stateProvince: 'Likoma', percentage: 0, storeId: 1,
    });
    try {
      const product = await productAsync();
      await repository('Product').updateAsync({
        ...(await repository('Product').getByIdAsync(product.id)), taxCategoryId: category.category.id,
      });

      const national = await calculateOrderTaxAsync({
        lines: [{ productId: product.id, subtotal: 1000 }],
        shippingAddress: { countryCode: 'MW', stateProvince: 'Lilongwe' },
        storeId: 1,
      });
      assert.equal(national.perLine[0].percentage, 16.5, 'the rate of the category and country');
      assert.equal(national.perLine[0].tax, 165);
      assert.equal(national.total, 165);

      const island = await calculateOrderTaxAsync({
        lines: [{ productId: product.id, subtotal: 1000 }],
        shippingAddress: { countryCode: 'MW', stateProvince: 'Likoma' },
        storeId: 1,
      });
      assert.equal(island.perLine[0].percentage, 0, 'the rate of the region itself wins');

      // prices including tax: the tax is inside the price, not added to it
      await withSettingAsync('taxsettings.pricesincludetax', true, async () => {
        const inclusive = await calculateOrderTaxAsync({
          lines: [{ productId: product.id, subtotal: 1165 }],
          shippingAddress: { countryCode: 'MW' },
          storeId: 1,
        });
        assert.equal(inclusive.perLine[0].pricesIncludeTax, true);
        assert.equal(inclusive.perLine[0].net, 1000);
        assert.equal(inclusive.perLine[0].tax, 165);
      });

      // the native flags decide whether the delivery fee and the payment fee are taxed
      const settings = await taxSettingsAsync(1);
      assert.equal(settings.shippingIsTaxable, false, 'the native default');
      const noFeeTax = await calculateOrderTaxAsync({
        lines: [{ productId: product.id, subtotal: 1000 }],
        deliveryFee: 500,
        paymentFee: 100,
        shippingAddress: { countryCode: 'MW' },
        storeId: 1,
      });
      assert.equal(noFeeTax.shippingTax, 0);
      assert.equal(noFeeTax.paymentFeeTax, 0);
      await withSettingAsync('taxsettings.shippingistaxable', true, async () => {
        await withSettingAsync('taxsettings.shippingtaxclassid', category.category.id, async () => {
          const taxed = await calculateOrderTaxAsync({
            lines: [{ productId: product.id, subtotal: 1000 }],
            deliveryFee: 500,
            shippingAddress: { countryCode: 'MW' },
            storeId: 1,
          });
          assert.equal(taxed.shippingTax, 82.5, 'the delivery fee is taxed in its own tax class');
        });
      });
      await repository('Product').updateAsync({
        ...(await repository('Product').getByIdAsync(product.id)), taxCategoryId: undefined,
      });
    } finally {
      await repository('TaxRate').deleteAsync(standard.rate.id);
      await repository('TaxRate').deleteAsync(regional.rate.id);
      await repository('TaxCategory').deleteAsync(category.category.id);
    }
  });

  test('AC-PAY-020-02-01', async () => {
    // "items, quantities, taxes, payment fees and delivery fees are listed before payment"
    const product = await productAsync();
    const { sessionId } = await signedInAsync('tax-summary');
    await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 2 }, sessionId);
    const summary = await api.get(`/api/checkout-area/checkout/confirm-summary?paymentMethodSystemName=${MOBILE}`, sessionId);
    assert.equal(summary.paymentExecuted, false, 'nothing is paid before the shopper confirms');
    assert.ok(summary.lines.length >= 1, 'the items');
    assert.equal(summary.lines[0].quantity, 2, 'with their quantities');
    assert.equal(typeof summary.tax, 'number', 'the tax');
    assert.equal(typeof summary.paymentFee, 'number', 'the payment fee');
    assert.equal(typeof summary.deliveryFee, 'number', 'and the delivery fee');
    assert.equal(
      Number(summary.total.toFixed(2)),
      Number((summary.subtotal + summary.deliveryFee + summary.paymentFee + (summary.checkoutAttributeFee ?? 0) + summary.tax - (summary.discount ?? 0)).toFixed(2)),
      'and they add up to what the shopper is asked to pay',
    );
  });
});

/* ========================================= PRD-PAY-021 tax on fees and the report ===== */

describe('PRD-PAY-021 tax on the client s own charges', () => {
  test('AC-PAY-021-01-01', async () => {
    // "a tax rule applies to platform commission ... tax on the commission is calculated and
    //  stored with the split"
    const rule = await saveTaxRuleAsync({
      scope: TAX_RULE_SCOPE.commission, percentage: 16.5, actor: 'finance@example.com', storeId: 1,
    });
    const split = await repository('PaymentSplit').insertAsync({
      orderItemId: 0, sellerShare: 800, logisticsFee: 100, platformCommission: 100, commissionTax: 0,
    });
    try {
      const applied = await applyCommissionTaxAsync({ splitId: split.id, storeId: 1 });
      assert.equal(applied.ok, true);
      assert.equal(applied.commissionTax, 16.5);
      assert.equal(applied.percentage, 16.5);
      assert.equal(applied.storedWithTheSplit, true);
      const saved = await repository('PaymentSplit').getByIdAsync(split.id);
      assert.equal(Number(saved.commissionTax), 16.5, 'stored on the split itself');
      assert.equal(Number(saved.commissionTaxRuleVersion), rule.version);
    } finally {
      await repository('PaymentSplit').deleteAsync(split.id);
      await repository('TaxRule').deleteAsync(rule.rule.id);
    }
  });

  test('AC-PAY-021-02-01', async () => {
    // "a period is selected ... totals by tax category, rate and transaction type are produced
    //  and exportable"
    const category = await saveCategoryAsync({ name: 'Report goods', storeId: 1 });
    // a rate for the category wherever the shopper is, so the report does not depend on the
    // seeded addresses of the demonstration data
    const rate = await saveRateAsync({
      taxCategoryId: category.category.id, percentage: 16.5, storeId: 1,
    });
    const rule = await saveTaxRuleAsync({ scope: TAX_RULE_SCOPE.commission, percentage: 16.5, storeId: 1 });
    const split = await repository('PaymentSplit').insertAsync({
      orderItemId: 0, platformCommission: 200, commissionTax: 0,
    });
    try {
      const product = await productAsync();
      await repository('Product').updateAsync({
        ...(await repository('Product').getByIdAsync(product.id)), taxCategoryId: category.category.id,
      });
      await placedOrderAsync('tax-report', MOBILE, { pay: true });
      await applyCommissionTaxAsync({ splitId: split.id, storeId: 1 });

      const today = new Date().toISOString().slice(0, 10);
      const report = await taxReportAsync({ from: today, to: today, storeId: 1 });
      assert.ok(report.orders >= 1, 'the period holds the order that was placed');
      assert.equal(report.ok, true);
      assert.ok(Object.keys(report.byCategory).length >= 1, 'totals by tax category');
      assert.ok(Object.keys(report.byRate).length >= 1, 'by rate');
      assert.ok(report.byType.sale.count >= 1, 'and by transaction type');
      assert.ok(report.byType.commission.tax > 0, 'including the tax on commission');
      assert.ok(report.totalTax > 0);
      assert.equal(report.exportable, true);
      assert.match(report.file, /group,name,net,tax/, 'the file finance files from');
      assert.equal(report.formatNotStatedInSource, true, 'the format is a client value, not stated');

      const asJson = await taxReportAsync({ from: today, to: today, format: 'json', storeId: 1 });
      assert.ok(Array.isArray(JSON.parse(asJson.file)));

      const empty = await taxReportAsync({ from: '2000-01-01', to: '2000-01-02', storeId: 1 });
      assert.equal(empty.orders, 0, 'a period with nothing in it reports nothing');
      await repository('Product').updateAsync({
        ...(await repository('Product').getByIdAsync(product.id)), taxCategoryId: undefined,
      });
    } finally {
      await repository('PaymentSplit').deleteAsync(split.id);
      await repository('TaxRule').deleteAsync(rule.rule.id);
      await repository('TaxRate').deleteAsync(rate.rate.id);
      await repository('TaxCategory').deleteAsync(category.category.id);
    }
  });

  test('AC-PAY-021-03-01', async () => {
    // "a rule has a future effective date ... the old rule applies; the change is audited"
    const current = await saveTaxRuleAsync({
      scope: TAX_RULE_SCOPE.commission,
      percentage: 16.5,
      effectiveFromUtc: new Date(Date.now() - 86400000).toISOString(),
      actor: 'finance@example.com',
      storeId: 1,
    });
    const future = await saveTaxRuleAsync({
      scope: TAX_RULE_SCOPE.commission,
      percentage: 18,
      effectiveFromUtc: new Date(Date.now() + 86400000).toISOString(),
      actor: 'finance@example.com',
      storeId: 1,
    });
    try {
      const now = await taxRuleInForceAsync({ scope: TAX_RULE_SCOPE.commission, storeId: 1 });
      assert.equal(now.percentage, 16.5, 'the old rule applies until the date');
      const later = await taxRuleInForceAsync({
        scope: TAX_RULE_SCOPE.commission, at: new Date(Date.now() + 2 * 86400000).toISOString(), storeId: 1,
      });
      assert.equal(later.percentage, 18);

      const changed = await saveTaxRuleAsync({
        id: current.rule.id, scope: TAX_RULE_SCOPE.commission, percentage: 17, actor: 'finance@example.com', storeId: 1,
      });
      assert.equal(changed.ok, true);
      const trail = await auditTrailAsync({ event: 'AUD-PAY-003', entity: 'TaxRule' });
      const entry = trail.find((e) => Number(e.entityId) === Number(current.rule.id) && e.before);
      assert.ok(entry, 'the change is audited');
      assert.equal(entry.before.percentage, 16.5);
      assert.equal(entry.after.percentage, 17);
      assert.ok(entry.after.effectiveFromUtc);
    } finally {
      await repository('TaxRule').deleteAsync(current.rule.id);
      await repository('TaxRule').deleteAsync(future.rule.id);
    }
  });
});

/* ================================================= PRD-PAY-022 bulk disbursements ===== */

describe('PRD-PAY-022 paying many recipients at once', () => {
  const rows = () => ([
    { recipient: 'Alinafe Phiri', account: '0001', bank: 'Bank one', amount: 12000, currency: 'MWK' },
    { recipient: 'Chikondi Banda', account: '0002', bank: 'Bank one', amount: 8000, currency: 'MWK' },
  ]);

  test('AC-PAY-022-01-01', async () => {
    // "a batch file of recipients is uploaded ... invalid rows are reported; the batch cannot be
    //  approved until fixed"
    const uploaded = await uploadBatchAsync({
      name: 'invalid batch',
      rows: [...rows(), { recipient: 'No Account', amount: 500 }, { recipient: 'Bad Amount', account: '0003', amount: 'lots' }],
      createdBy: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.invalid.length, 2, 'the wrong rows are reported');
    assert.match(uploaded.invalid[0].problems.join(' '), /account is missing/);
    assert.match(uploaded.invalid[1].problems.join(' '), /not a number/);
    assert.equal(uploaded.canBeApproved, false);
    assert.equal(uploaded.batch.status, BATCH_STATE.Invalid);

    const refused = await approveBatchAsync({
      batchId: uploaded.batch.id, approver: 'admin@example.com', storeId: 1,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.invalidRows, 2);
    assert.equal(refused.rule, 'AC-PAY-022-01-01');

    const fixed = await revalidateBatchAsync({
      batchId: uploaded.batch.id, rows: rows(), storeId: 1,
    });
    assert.equal(fixed.canBeApproved, true, 'once the rows are fixed it can be approved');
    assert.equal(fixed.batch.status, BATCH_STATE.Validated);
  });

  test('AC-PAY-022-01-03', async () => {
    // "the recipient's bank offers account verification (INT-008, IC-INT-04 VerifyAccount) ...
    //  each bank account and holder name is checked; a Mismatch is reported as an invalid row;
    //  NotSupported leaves the row valid and records that it was not verified"
    const unverified = await uploadBatchAsync({ rows: rows(), createdBy: 'finance@example.com', storeId: 1 });
    assert.equal(unverified.canBeApproved, true);
    assert.equal(unverified.unverified, 2, 'with no bank adapter nothing is verified');
    assert.equal(unverified.rows[0].verification.checked, false);

    // PRD-INT-008 answers IC-INT-04 now that it is built, so this drives the real adapter: the
    // bank connector is switched on and the mock bank is told which holder it holds
    const { mockRegistry } = await import('../../packages/mocks/src/index.js');
    const { saveConnectorAsync } = await import('../../packages/server/src/plugins/product-int/services/connectors.js');
    const bank = mockRegistry['Bank.Statements'];
    for (const row of rows()) bank.registerAccount(row.account, row.recipient);
    bank.registerAccount('0002', 'Someone Else');
    await saveConnectorAsync({
      systemName: 'Bank.Statements',
      adapterType: 'Bank',
      environment: 'Test',
      endpointUrl: 'https://bank.example/statements',
      isActive: true,
      system: true,
      storeId: 1,
    });

    const mismatched = await uploadBatchAsync({ rows: rows(), createdBy: 'finance@example.com', storeId: 1 });
    const bad = mismatched.rows.find((r) => r.account === '0002');
    assert.equal(bad.valid, false, 'a mismatch is an invalid row');
    assert.equal(bad.verification.result, 'Mismatch');
    assert.match(bad.problems.join(' '), /Someone Else/);
    assert.equal(mismatched.canBeApproved, false);

    // a bank that does not offer verification leaves every row valid and unverified
    await saveConnectorAsync({
      systemName: 'Bank.Statements', adapterType: 'Bank', isActive: false, system: true, storeId: 1,
    });
    await saveConnectorAsync({
      systemName: 'Bank.NoVerification',
      adapterType: 'Bank',
      environment: 'Test',
      endpointUrl: 'https://bank-no-verification.example',
      isActive: true,
      system: true,
      storeId: 1,
    });
    const notSupported = await uploadBatchAsync({ rows: rows(), createdBy: 'finance@example.com', storeId: 1 });
    const row = notSupported.rows.find((r) => r.account === '0002');
    assert.equal(row.valid, true, 'a bank that cannot verify leaves the row valid');
    assert.equal(row.verification.notSupported, true);
    assert.match(row.verification.reason, /stands unverified/);
    await saveConnectorAsync({
      systemName: 'Bank.NoVerification', adapterType: 'Bank', isActive: false, system: true, storeId: 1,
    });
  });

  test('AC-PAY-022-01-02', async () => {
    // "a second authorised person approves it, then payouts are sent through the Payout operation
    //  of the connector SDK (BR-PAY-080)"
    const uploaded = await uploadBatchAsync({ rows: rows(), createdBy: 'finance@example.com', storeId: 1 });
    const own = await approveBatchAsync({
      batchId: uploaded.batch.id, approver: 'finance@example.com', storeId: 1,
    });
    assert.equal(own.ok, false);
    assert.equal(own.segregationOfDuties, true);
    assert.equal(own.rule, 'BR-PAY-080');

    const approved = await approveBatchAsync({
      batchId: uploaded.batch.id, approver: 'admin@example.com', storeId: 1,
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.approvedLines, 2);
    assert.equal(approved.batch.status, BATCH_STATE.Approved);

    const notApprovedYet = await uploadBatchAsync({ rows: rows(), createdBy: 'finance@example.com', storeId: 1 });
    const refused = await sendBatchAsync({ batchId: notApprovedYet.batch.id, storeId: 1 });
    assert.equal(refused.ok, false, 'only an approved batch is sent');

    const sent = await sendBatchAsync({ batchId: uploaded.batch.id, storeId: 1 });
    assert.equal(sent.ok, true);
    assert.match(sent.sentThrough, /Payout operation of the connector SDK/);
    assert.ok(sent.adapter, 'through an adapter of the payout registry');
    assert.equal(sent.succeeded, 2);
    assert.ok(sent.lines.every((l) => l.status === LINE_STATE.Succeeded));
    const trail = await auditTrailAsync({ event: 'AUD-PAY-002', entity: 'DisbursementBatch' });
    assert.ok(trail.some((e) => e.after?.sent === 2));
  });

  test('AC-PAY-022-02-01', async () => {
    // "a payout fails with a transient error ... it is retried up to the configured number; final
    //  status and reason are recorded (SM-PAY-08)"
    const none = await retryPolicyAsync(1);
    assert.equal(none.notStatedInSource, true, 'how many retries is a client value, not stated');

    await withSettingAsync('pay.disbursement.retrycount', 2, async () => {
      const uploaded = await uploadBatchAsync({ rows: rows(), createdBy: 'finance@example.com', storeId: 1 });
      await approveBatchAsync({ batchId: uploaded.batch.id, approver: 'admin@example.com', storeId: 1 });
      const sent = await sendBatchAsync({
        batchId: uploaded.batch.id, failure: 'the provider is temporarily unavailable', storeId: 1,
      });
      assert.equal(sent.retryCount, 2);
      const line = sent.lines[0];
      assert.equal(line.attempts, 3, 'the first try and two retries');
      assert.equal(line.retries, 2);
      assert.equal(line.status, LINE_STATE.Succeeded, 'the last attempt went through');

      const permanent = await uploadBatchAsync({ rows: rows(), createdBy: 'finance@example.com', storeId: 1 });
      await approveBatchAsync({ batchId: permanent.batch.id, approver: 'admin@example.com', storeId: 1 });
      const failed = await sendBatchAsync({
        batchId: permanent.batch.id, failure: 'the account is closed', storeId: 1,
      });
      assert.equal(failed.lines[0].status, LINE_STATE.Failed, 'a permanent failure is not retried');
      assert.equal(failed.lines[0].attempts, 1);
      assert.match(failed.lines[0].reason, /account is closed/, 'and the reason is recorded');
      assert.equal(SM_PAY_08[1].action, 'retry on transient failure');

      const batches = await batchesAsync({ storeId: 1 });
      assert.ok(batches.some((b) => Number(b.id) === Number(permanent.batch.id) && b.failed >= 1));
    });
  });
});

/* ================================== PRD-PAY-034 the counter receipt and the cash-up ==== */

describe('PRD-PAY-034 the counter at the end of the day', () => {
  async function counterOrderAsync(label) {
    const { order } = await placedOrderAsync(label, OUTLET_SYSTEM_NAME);
    const issued = await issueOutletReferenceAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const outlet = (await repository('StorePickupPoint').getAllAsync())[0];
    const staff = await repository('Customer').getOneAsync((c) => c.email === 'agent.lilongwe@example.com');
    return {
      order, reference: issued.reference, outlet, staff,
    };
  }

  test('AC-PAY-034-01-01', async () => {
    // "the agent records the payment method and takes payment ... the transaction stores the
    //  agent identity and method; the 80 mm receipt shows order, amount, method, reference and
    //  agent identity"
    const { order, reference, outlet, staff } = await counterOrderAsync('receipt-80mm');
    await openShiftAsync({
      outletId: outlet.id, staffId: staff.id, staffName: 'Tadala Mvula', storeId: 1,
    });
    const taken = await takeCashAtOutletAsync({
      reference, outletId: outlet.id, staffId: staff.id, staffName: 'Tadala Mvula', amount: order.total, storeId: 1,
    });
    assert.equal(taken.ok, true, taken.message ?? 'the cash was taken');

    const printed = await printReceiptAsync({
      orderNumber: order.orderNumber, outletId: outlet.id, staffId: staff.id, staffName: 'Tadala Mvula', storeId: 1,
    });
    assert.equal(printed.ok, true);
    assert.equal(printed.widthMm, 80, 'the small receipt the counter prints');
    assert.equal(printed.shows.order, order.orderNumber);
    assert.equal(Number(printed.shows.amount), Number(order.total));
    assert.equal(printed.shows.method, OUTLET_SYSTEM_NAME);
    assert.equal(printed.shows.reference, reference);
    assert.equal(printed.shows.agent, 'Tadala Mvula');
    assert.deepEqual(RECEIPT_FORMAT.lines, ['order', 'amount', 'method', 'reference', 'agent']);
    assert.equal(printed.hold.decision, 'PH-INF');
    assert.match(printed.hold.label, /Prototype default - decision PH-INF pending/);

    // an assisted order carries the agent on the transaction itself
    const agent = await createCustomerAsync({
      email: 'counter.agent@example.com', firstName: 'Counter', lastName: 'Agent', roles: ['Agent'], phone: '+265996556677',
    });
    const attempt = await beginAttemptAsync({
      systemName: OUTLET_SYSTEM_NAME,
      amount: 500,
      currency: 'MWK',
      checkoutReference: 'CHK-COUNTER01',
      orderGuid: 'guid-counter-1',
      agentId: agent.id,
      storeId: 1,
    });
    const row = await repository('PaymentTransaction').getByIdAsync(attempt.transactionId);
    assert.equal(Number(row.agentId), Number(agent.id), 'the transaction stores who took the payment');
    assert.equal(row.methodSystemName, OUTLET_SYSTEM_NAME, 'and the method');
  });

  test('AC-PAY-034-02-01', async () => {
    // "staff close it and enter counted cash, then expected cash (from the shift's cash payments)
    //  and counted cash are recorded with the difference; the shift locks (SM-PAY-06)"
    const { order, reference, outlet } = await counterOrderAsync('cash-up-close');
    const staff = await createCustomerAsync({
      email: 'cashup.agent@example.com', firstName: 'Cash', lastName: 'Up', roles: ['Agent'], phone: '+265996667788',
    });
    await openShiftAsync({ outletId: outlet.id, staffId: staff.id, staffName: 'Cash Up', storeId: 1 });
    await takeCashAtOutletAsync({
      reference, outletId: outlet.id, staffId: staff.id, amount: order.total, storeId: 1,
    });
    const open = (await shiftsAsync({ outletId: outlet.id }))
      .find((s) => String(s.staffId) === String(staff.id) && s.status === SHIFT_STATE.Open);

    const closed = await closeShiftAsync({
      shiftId: open.id, countedCash: order.total, actor: 'cashup.agent@example.com', storeId: 1,
    });
    assert.equal(closed.ok, true);
    assert.equal(Number(closed.expectedCash), Number(order.total), 'expected cash comes from the shift payments');
    assert.equal(Number(closed.shift.countedCash), Number(order.total));
    assert.equal(closed.difference, 0);
    assert.equal(closed.locked, true);
    assert.equal(closed.shift.status, SHIFT_STATE.Closed);
    assert.equal(closed.rule, 'BR-PAY-140');

    const again = await closeShiftAsync({ shiftId: open.id, countedCash: 1, storeId: 1 });
    assert.equal(again.ok, false, 'a closed shift cannot be edited');
    assert.equal(again.locked, true);
    assert.equal(again.rule, 'BR-PAY-140');
  });

  test('AC-PAY-034-02-02', async () => {
    // "a difference is not zero ... it is flagged for finance review"
    const { order, reference, outlet } = await counterOrderAsync('cash-up-difference');
    const staff = await createCustomerAsync({
      email: 'short.agent@example.com', firstName: 'Short', lastName: 'Drawer', roles: ['Agent'], phone: '+265996778899',
    });
    await openShiftAsync({ outletId: outlet.id, staffId: staff.id, staffName: 'Short Drawer', storeId: 1 });
    await takeCashAtOutletAsync({
      reference, outletId: outlet.id, staffId: staff.id, amount: order.total, storeId: 1,
    });
    const open = (await shiftsAsync({ outletId: outlet.id }))
      .find((s) => String(s.staffId) === String(staff.id) && s.status === SHIFT_STATE.Open);

    const short = Number((Number(order.total) - 50).toFixed(2));
    const closed = await closeShiftAsync({ shiftId: open.id, countedCash: short, storeId: 1 });
    assert.equal(closed.difference, -50);
    assert.equal(closed.flaggedForReview, true, 'the shift is flagged for finance');
    assert.equal(closed.messageKey, 'Pay.ShiftDifference');
    const sent = await deliveriesAsync({});
    assert.ok(sent.some((d) => d.event === 'Pay.ShiftDifference'), 'and finance is told');

    const view = await cashUpViewAsync({ outletId: outlet.id, storeId: 1 });
    assert.ok(view.flagged >= 1);
    const reviewed = await reviewShiftAsync({
      shiftId: open.id, note: 'a note was miscounted; corrected in the ledger', actor: 'finance@example.com', storeId: 1,
    });
    assert.equal(reviewed.shift.status, SHIFT_STATE.Reviewed);
    const trail = await auditTrailAsync({ event: 'AUD-PAY-002', entity: 'OutletShift' });
    assert.ok(trail.some((e) => e.after?.difference === -50));
  });

  test('AC-PAY-034-02-03', async () => {
    // "a shift is closed ... the shift's cash payments, with their secure references, appear in
    //  PAY-014 reconciliation"
    const { order, reference, outlet } = await counterOrderAsync('cash-up-reconcile');
    const staff = await createCustomerAsync({
      email: 'recon.agent@example.com', firstName: 'Recon', lastName: 'Agent', roles: ['Agent'], phone: '+265996889900',
    });
    await openShiftAsync({ outletId: outlet.id, staffId: staff.id, staffName: 'Recon Agent', storeId: 1 });
    await takeCashAtOutletAsync({
      reference, outletId: outlet.id, staffId: staff.id, amount: order.total, storeId: 1,
    });
    const open = (await shiftsAsync({ outletId: outlet.id }))
      .find((s) => String(s.staffId) === String(staff.id) && s.status === SHIFT_STATE.Open);

    const tooEarly = await runShiftReconciliationAsync({ shiftId: open.id, storeId: 1 });
    assert.equal(tooEarly.ok, false, 'a shift is reconciled once it is closed');

    await closeShiftAsync({ shiftId: open.id, countedCash: order.total, storeId: 1 });
    const reconciled = await runShiftReconciliationAsync({ shiftId: open.id, storeId: 1 });
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.payments, 1);
    assert.equal(reconciled.lines[0].reference, reference, 'with the secure reference it was taken against');
    assert.equal(reconciled.lines[0].class, RECONCILIATION_CLASS.matched);
    assert.equal(reconciled.lines[0].orderNumber, order.orderNumber);
    assert.equal(reconciled.agrees, true);
    assert.equal(reconciled.owners.shift, 'PRD-PAY-034');
    const lines = await repository('ReconciliationLine').getAllAsync((l) => Number(l.shiftId) === Number(open.id));
    assert.equal(lines.length, 1, 'and it is a reconciliation line like any other');
  });
});

/* ====================================== PRD-PAY-036 offline direct payment ============= */

describe('PRD-PAY-036 the buyer paid the seller directly', () => {
  test('AC-PAY-036-01-01', async () => {
    // "the seller marks it paid through the PAY seller endpoint and uploads proof, then the proof
    //  is stored as an OrderNote with DownloadId; the PAY transaction becomes
    //  AwaitingConfirmation; the native order PaymentStatus stays Pending"
    const { order } = await placedOrderAsync('offline-mark', MOBILE);
    const marked = await markPaidBySellerAsync({
      orderNumber: order.orderNumber,
      fileName: 'bank-transfer.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4\n a scan of the transfer'),
      reference: 'TRF-99221',
      note: 'the buyer transferred it to our account',
      actor: 'seller@example.com',
      storeId: 1,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    assert.equal(marked.ok, true, marked.message ?? 'the seller recorded the payment');
    assert.equal(marked.transactionStatus, TX.AwaitingConfirmation);
    assert.equal(marked.orderPaymentStatus, 'Pending', 'the order is not paid on the seller s word');
    assert.equal(marked.staysPending, true);
    assert.ok(marked.downloadId, 'the proof is stored');
    assert.equal(marked.displayToCustomer, true, 'and the buyer can open it');
    const note = await repository('OrderNote').getByIdAsync(marked.orderNoteId);
    assert.equal(Number(note.downloadId), Number(marked.downloadId));
    assert.match(note.servedBy, /GetOrderNoteFile/);
    assert.equal(marked.hold.decisions.length, 3, 'the feature carries its decisions');
  });

  test('AC-PAY-036-01-02', async () => {
    // "the PAY endpoint checks the file through IC-ADM-08 CheckUpload with the upload context
    //  'offline payment proof', which PAY registers at installation ...; a refused file is not
    //  stored and the ADM message key is returned; PAY keeps no type check of its own"
    const contexts = await uploadContextsAsync();
    const context = contexts.find((c) => c.code === UPLOAD_CONTEXT);
    assert.ok(context, 'the context is registered with ADM-008');
    assert.equal(context.owningFeature, 'PRD-PAY-036');
    assert.equal(context.ownEndpoint, true);

    const { order } = await placedOrderAsync('offline-upload', MOBILE);
    const refused = await markPaidBySellerAsync({
      orderNumber: order.orderNumber,
      fileName: 'proof.exe',
      contentType: 'application/octet-stream',
      bytes: Buffer.from('not a receipt'),
      actor: 'seller@example.com',
      storeId: 1,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refusedByUploadCheck, true);
    assert.ok(refused.messageKey, 'the ADM message key is returned');
    assert.equal(refused.stored, false, 'and nothing is stored');
    const state = await offlinePaymentStateAsync({ orderNumber: order.orderNumber });
    assert.equal(state.proofs.length, 0);
    assert.equal(state.transactionStatus, TX.Pending, 'and the transaction did not move');

    const infected = await markPaidBySellerAsync({
      orderNumber: order.orderNumber,
      fileName: 'eicar-proof.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'),
      actor: 'seller@example.com',
      storeId: 1,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    assert.equal(infected.ok, false, 'an infected file is refused by the ADM scan, not by PAY');
    assert.equal(infected.stored, false);
  });

  test('AC-PAY-036-02-01', async () => {
    // "the transaction is AwaitingConfirmation ... the buyer confirms, then the platform calls
    //  MarkOrderAsPaidAsync and the transaction becomes Successful"
    const { order, customer } = await placedOrderAsync('offline-confirm', MOBILE);
    await markPaidBySellerAsync({
      orderNumber: order.orderNumber,
      reference: 'TRF-77001',
      actor: 'seller@example.com',
      storeId: 1,
    });
    const confirmed = await buyerConfirmsAsync({
      orderNumber: order.orderNumber, customer, storeId: 1,
    });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.transactionStatus, TX.Successful);
    assert.equal(confirmed.orderPaymentStatus, 'Paid');
    assert.match(confirmed.through, /MarkOrderAsPaidAsync/);

    // and only the buyer of that order may confirm it
    const other = await signedInAsync('offline-confirm-other');
    const second = await placedOrderAsync('offline-confirm-2', MOBILE);
    await markPaidBySellerAsync({ orderNumber: second.order.orderNumber, actor: 'seller@example.com', storeId: 1 });
    const forbidden = await buyerConfirmsAsync({
      orderNumber: second.order.orderNumber, customer: other.customer, storeId: 1,
    });
    assert.equal(forbidden.forbidden, true);
  });

  test('AC-PAY-036-02-02', async () => {
    // "the buyer contests, then PAY opens a dispute case through RET OpenCase (IC-RET-01, type
    //  PaymentDispute, source PAY-036 and the transaction reference), the transaction returns to
    //  Pending and the order PaymentStatus remains Pending"
    const opened = [];
    registerProvider('IC-RET-01', {
      area: 'RET',
      feature: 'PRD-RET-007',
      name: 'dispute cases (probe)',
      fn: async (request) => {
        const row = await repository('DisputeCase').insertAsync({
          ...request, status: 'Open', createdOnUtc: new Date().toISOString(),
        });
        opened.push(request);
        return { ok: true, case: row };
      },
    });
    const { order, customer } = await placedOrderAsync('offline-contest', MOBILE);
    await markPaidBySellerAsync({
      orderNumber: order.orderNumber, reference: 'TRF-66001', actor: 'seller@example.com', storeId: 1,
    });
    const contested = await buyerContestsAsync({
      orderNumber: order.orderNumber,
      customer,
      statement: 'I never made that transfer',
      storeId: 1,
    });
    assert.equal(contested.ok, true);
    assert.equal(contested.caseOpened, true);
    assert.equal(contested.caseType, 'PaymentDispute');
    assert.match(contested.caseThrough, /IC-RET-01 OpenCase/);
    assert.equal(contested.transactionStatus, TX.Pending, 'the transaction goes back to pending');
    assert.equal(contested.orderPaymentStatus, 'Pending', 'and the order was never marked paid');
    assert.equal(contested.payChangesNoCase, true);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].source, 'PRD-PAY-036');
    assert.ok(opened[0].sourceReference, 'with the transaction reference');
    assert.equal(opened[0].type, 'PaymentDispute');
    assert.equal(OFFLINE_HOLDS.decisions.includes('PAY-DIRECT / LIC-01'), true);
  });
});
