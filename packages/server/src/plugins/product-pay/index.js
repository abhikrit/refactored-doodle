// Product.PAY - Payments, tax, settlement and reconciliation
// Spec: docs/prd/modules/PRD-PAY.md
//
// Batch A builds the spine: PAY-024 the connector SDK (IC-PAY-01), PAY-001 the method framework
// and routing rules (BR-PAY-001, BR-PAY-002), PAY-011 the transaction lifecycle (SM-PAY-01,
// BR-PAY-010) and PAY-012 idempotency (BR-PAY-012). Every rail is a mock (P-3). PAY owns
// IPaymentService; the native order PaymentStatus is written only by the CHK-003
// IOrderProcessingService host (OVR-REG).

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { mockRegistry } from '@product/mocks';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { authorizeAsync } from '../../core/permissions.js';
import { resource } from '../../core/messages.js';
import { registerActionFilter, runActionFilters } from '../../core/providers.js';
import { registerPlacementParticipant } from '../product-chk/services/validation.js';
import { registerEventCodeAsync } from '../product-trk/services/notifications.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import {
  registerConnector, connectorsRegistered, payoutConnectors, checkoutConnectors, verifyCallbackAsync,
  saveCredentialAsync, allSecretKeyNames, secretKeyNamesFor, callAsync, METHOD_TYPE, RECURRING_TYPE,
  OPERATIONS,
} from './services/connector.js';
import {
  methodsForCheckoutAsync, methodAdminListAsync, saveRuleAsync, setRuleActiveAsync, rulesAsync,
  setMethodActiveAsync, registerRoutingValidator, locationTypeAsync, registerMethodAvailability,
} from './services/routing.js';
import {
  linkSubOrderAsync, applyCallbackAsync, retryAsync, paymentStatusAsync, transactionsAsync,
  exceptionsAsync, unlinkedSharesAsync, hasSuccessfulOrAuthorizedTransactionAsync,
  postProcessPaymentAsync, SM_PAY_01, NATIVE_PAYMENT_STATUS,
} from './services/transactions.js';
import { confirmPushAsync, markPaidOfflineAsync } from './services/payments.js';
import {
  registerCardGatewayAsync, startCardPaymentAsync, cardCallbackAsync, captureCardPaymentAsync,
  refundCardPaymentAsync, cardStorageCheckAsync, cardFrameworkViewAsync, paypalPaymentAsync,
  paypalRefundAsync, cardGateways,
} from './services/cards.js';
import {
  registerMobileMoneyProviderAsync, mobileMoneyProviders, requestPaymentAsync, qrPaymentAsync,
  providerCallbackAsync, runStatusQueryTaskAsync, recordReversalAsync, refundToWalletAsync,
  waitingStateAsync, waitSettingsAsync,
} from './services/mobile-money.js';
import {
  bankAccountsAsync, issueInstructionsAsync, importStatementAsync, fetchStatementAsync,
  bankNotificationAsync, unpaidTimeoutOwnerAsync, nativeReminderStateAsync,
  reconciliationLinesAsync, awaitingFundsAsync,
} from './services/bank-transfer.js';
import {
  codRulesAsync, codMethodAvailabilityAsync, issueOutletReferenceAsync, takeCashAtOutletAsync,
  reconcileOutletCashAsync, codInstructionsAsync, confirmCodCollectionAsync, matchInstrumentAsync,
  awaitingCashAsync, receiptsAsync, COD_SYSTEM_NAME,
} from './services/cash.js';
import { openShiftAsync, closeShiftAsync, shiftsAsync } from './services/shifts.js';
import { refundsAsync, SM_PAY_02 } from './services/refunds.js';
import {
  saveScheduleAsync, schedulesAsync, feeForAsync, recordOrderFeeAsync, orderFeeLinesAsync,
  feeTaxableAsync, FEE_SCOPE, FEE_BASIS,
} from './services/fees.js';
import {
  runReconciliationAsync, resolveExceptionAsync, reconciliationViewAsync, generateDailyFileAsync,
  dailyFilesAsync, dailyFileContentAsync, compareSettlementBatchesAsync, RECONCILIATION_CLASS,
} from './services/reconciliation.js';
import {
  requestRefundAsync, approveRefundAsync, rejectRefundAsync, approvalQueueAsync,
  refundsForCustomerAsync, nativeActionFilterAsync, proportionalAdjustmentAsync,
  approvalThresholdAsync, NATIVE_PAYMENT_ACTIONS,
} from './services/refunds.js';
import {
  openCaseAsync, recordOutcomeAsync, remindDeadlinesAsync, chargebackViewAsync, casesAsync,
} from './services/chargebacks.js';
import {
  saveRuleAsync as saveRiskRuleAsync, setRuleActiveAsync as setRiskRuleActiveAsync,
  restoreVersionAsync, rulesAsync as riskRulesAsync, flagsAsync, reviewFlagAsync, riskViewAsync,
  registerRiskValidator, writeRememberedFlagsAsync, restrictionForAsync,
} from './services/risk.js';
import {
  registerPayEventCodes, payEventCodesRegistered, sendReceiptAsync, receiptDeliveriesAsync,
  PAY_MESSAGE_TEMPLATE,
} from './services/receipts.js';
import {
  taxSettingsAsync, saveCategoryAsync, categoriesAsync, saveRateAsync, ratesAsync,
  calculateOrderTaxAsync, saveTaxRuleAsync, taxRulesAsync, applyCommissionTaxAsync, taxReportAsync,
  TAX_RULE_SCOPE,
} from './services/tax.js';
import {
  consoleAsync, exceptionsViewAsync, manualActionAsync, interventionsAsync,
  EXCEPTION_QUEUE_DECISION,
} from './services/console.js';
import {
  uploadBatchAsync, revalidateBatchAsync, approveBatchAsync, sendBatchAsync,
  disbursementViewAsync, batchesAsync,
} from './services/disbursements.js';
import {
  printReceiptAsync, cashUpViewAsync, reviewShiftAsync, RECEIPT_FORMAT, PHASE_HOLD,
} from './services/shifts.js';
import { runShiftReconciliationAsync } from './services/reconciliation.js';
import {
  registerProofContextAsync, markPaidBySellerAsync, buyerConfirmsAsync, buyerContestsAsync,
  offlinePaymentStateAsync, HOLDS as OFFLINE_HOLDS,
} from './services/offline-direct.js';
import {
  openLetterOfCreditAsync, recordLcDecisionAsync, expireLettersOfCreditAsync,
  registerLcShipmentGuard, tradeFinanceViewAsync, tradeFinanceAvailabilityAsync,
  openEscrowAsync, escrowStateAsync, releaseEscrowStageAsync, runReleaseTaskAsync,
  enqueueReleaseAsync, enqueueWithdrawnListingAsync, runWithdrawnListingTaskAsync,
  openEscrowDisputeAsync, escrowStagesSettingAsync, LC_SYSTEM_NAME, ESCROW_SYSTEM_NAME,
  ESCROW_HOLD, STAGE_TRIGGER,
} from './services/trade-finance.js';
import {
  walletViewAsync, walletSettingsAsync, spendPlanAsync, payOrderFromWalletAsync,
  walletDeductionAsync, registerWalletDeductionProvider, topUpAsync, walletForAsync,
  startTopUpAsync, settleTopUpsAsync, availableAsync,
  WALLET_SYSTEM_NAME, WALLET_HOLD, SPEND_MODEL,
} from './services/wallet.js';
import {
  createSplitsForOrderAsync, splitsForOrderAsync, eligibleSplitsAsync, setSettlementBatchAsync,
  enqueueSplitAsync, runSplitTaskAsync,
} from './services/splits.js';
import {
  connectSellerAccountAsync, sellerAccountsAsync, directAvailabilityAsync, directPaymentViewAsync,
  recordSellerRefundAsync, contestSellerRefundAsync, postPaymentPlanAsync,
  directPaymentSettingAsync, resolveAccountForOrderAsync, DIRECT_SYSTEM_NAME, DIRECT_HOLD,
} from './services/direct-payment.js';
import {
  currencyViewAsync, chooseCurrencyAsync, settlementPlanAsync, recordCurrencyAsync,
  currenciesAsync, CURRENCY_HOLD,
} from './services/currency.js';
import {
  postReceivableAsync, allocatePaymentAsync, agingReportAsync, statementAsync,
  registerReceivablesProvider, receivablesViewAsync, RECEIVABLE_HOLD,
} from './services/receivables.js';
import { companyOfCustomerAsync } from '../product-iam/services/companies.js';
import {
  fiscalAdapterAsync, enqueueSubmissionAsync, runFiscalTaskAsync, queueCreditNoteAsync,
  submitFiscalAsync, fiscalTokensAsync, registerFiscalTokenProvider, submissionsViewAsync,
  invoiceIsFinalAsync, saveFiscalCredentialAsync, fiscalSecretKeyNames, DOCUMENT_TYPE,
  FISCAL_HOLD,
} from './services/fiscal.js';

/**
 * AC-PAY-024-01-01: each adapter declares its PaymentMethodType, its RecurringPaymentType and a
 * capability flag per operation. The flags below follow what each mock rail can actually do: an
 * offline rail has no provider callback, status query, reversal or refund API, so those come back
 * NotSupported and the console offers the manual path (AC-PAY-024-01-02).
 */
async function registerPaymentConnectors() {
  const registered = [];
  for (const adapter of Object.values(mockRegistry)) {
    if (adapter.category !== 'payment') continue;

    // a card gateway is registered by the PAY-002 framework, which has SEC-003 review it first
    // (BR-SEC-003) and declares it Redirection, because the shop never sees a card (BR-PAY-011)
    if (adapter.kind === 'card') {
      const card = await registerCardGatewayAsync({
        systemName: adapter.systemName,
        name: adapter.name,
        feature: adapter.feature,
        country: adapter.country,
        tokenisation: adapter.tokenisation === true,
        threeDSecure: adapter.threeDSecure === true,
        supportsGroupPayment: adapter.supportsGroupPayment === true,
      });
      if (card.ok) registered.push(card.connector);
      continue;
    }

    // a mobile-money rail is registered by the PAY-004 framework (AC-PAY-004-05-01)
    if (adapter.kind === 'mobile-money') {
      const wallet = await registerMobileMoneyProviderAsync({
        systemName: adapter.systemName,
        name: adapter.name,
        feature: adapter.feature,
        country: adapter.country,
        supportsQr: adapter.supportsQr === true,
        supportsGroupPayment: adapter.supportsGroupPayment === true,
      });
      if (wallet.ok) registered.push(wallet.connector);
      continue;
    }

    const offline = adapter.kind === 'offline';
    const methodType = adapter.kind === 'wallet' ? METHOD_TYPE.Redirection : METHOD_TYPE.Standard;
    registered.push(registerConnector({
      systemName: adapter.systemName,
      name: adapter.name,
      feature: adapter.feature,
      methodType,
      // AC-PAY-024-01-05: a mobile-money or card adapter holds its own provider token, so it can
      // charge a recurring order with no stored card data; an offline rail cannot.
      recurringPaymentType: offline || methodType === METHOD_TYPE.Redirection
        ? RECURRING_TYPE.NotSupported
        : RECURRING_TYPE.Manual,
      supportsGroupPayment: adapter.supportsGroupPayment === true,
      implementsPaymentMethod: true,
      capabilities: {
        InitiatePayment: true,
        HandleCallback: !offline,
        QueryStatus: !offline,
        Reverse: !offline,
        Refund: !offline && adapter.supportsRefund !== false,
        GetStatement: false,
        Payout: false,
      },
      secretKeys: ['apikey'],
      operations: {
        InitiatePayment: (args) => adapter.processPaymentAsync(args),
        HandleCallback: (args) => adapter.confirmPushAsync(args),
        QueryStatus: async ({ providerRef }) => ({ ok: true, providerRef, status: 'unchanged' }),
        Reverse: (args) => adapter.refundAsync(args),
        Refund: (args) => adapter.refundAsync(args),
      },
    }));
  }

  // A payout-only adapter: the Malawi payments switch settles money out, implements no
  // IPaymentMethod and so appears only in the payout registry (AC-PAY-024-01-01).
  const switchAdapter = mockRegistry.MANEPS;
  if (switchAdapter) {
    registered.push(registerConnector({
      systemName: switchAdapter.systemName,
      name: switchAdapter.name,
      feature: switchAdapter.feature,
      methodType: METHOD_TYPE.Unknown,
      implementsPaymentMethod: false,
      capabilities: { Payout: true },
      secretKeys: ['apikey'],
      operations: { Payout: (args) => switchAdapter.settleAsync(args) },
    }));
  }
  const statements = mockRegistry['Bank.Statements'];
  if (statements) {
    registered.push(registerConnector({
      systemName: statements.systemName,
      name: statements.name,
      feature: statements.feature,
      methodType: METHOD_TYPE.Unknown,
      implementsPaymentMethod: false,
      capabilities: { GetStatement: true },
      secretKeys: ['apikey'],
      operations: { GetStatement: (args) => statements.fetchStatementAsync(args) },
    }));
  }
  return registered;
}

export default definePlugin({
  area: 'PAY',
  startupOrder: 3210,
  async install(ctx) {
    ctx.providers.claimOverride('IPaymentService', {
      owner: 'Product.PAY',
      feature: 'PRD-PAY-001',
      startupOrder: 3210,
      note: 'Payment method offer and routing rules (PAY-001, PAY-024). Order payment status is written only by the CHK-003 IOrderProcessingService host (BR-PAY-010).',
    });

    const connectors = await registerPaymentConnectors();

    // BR-PAY-022: cash on delivery needs every item, every seller and the delivery area to allow
    // it. That is PAY-008's rule about its own method, registered with the PAY-001 framework.
    registerMethodAvailability({
      feature: 'PRD-PAY-008',
      systemNames: [COD_SYSTEM_NAME],
      name: 'cash on delivery is allowed for every item, seller and area (BR-PAY-022)',
      fn: codMethodAvailabilityAsync,
    });

    // IC-PAY-03, consumed by CHK-003 as IC-CHK-02: the routing check runs again on the final
    // cart before payment (AC-PAY-001-03-03).
    registerRoutingValidator();

    // IC-CHK-06 Confirm only (BR-PAY-014): one payment is taken for the checkout and each
    // sub-order is linked to that group transaction as it is saved (AC-PAY-011-04-07).
    registerPlacementParticipant({
      area: 'PAY',
      feature: 'PRD-PAY-011',
      name: 'group payment link',
      lockKey: () => null,
      fn: async ({ phase, order, storeId }) => {
        if (phase !== 'Confirm' || !order) return { ok: true };
        const linked = await linkSubOrderAsync({ order, storeId });
        // PAY-015: the fee charged on the order is stored per line with the schedule version in
        // force when it was placed, so a later partial refund can reduce it in proportion
        const fee = await feeForAsync({
          methodSystemName: order.paymentMethodSystemName,
          amount: order.subtotal ?? 0,
          at: order.placedOnUtc ?? null,
          storeId,
          isCod: order.paymentMethodSystemName === 'Payments.CashOnDelivery',
        });
        const feeLines = await recordOrderFeeAsync({
          order, fee: order.paymentFee ?? 0, version: fee.version, scheduleId: fee.scheduleId, storeId,
        });
        // PAY-018: a rule that flags writes its flag now that the order exists, and asks ORD-010
        // for a hold where the rule says so
        const flagged = await writeRememberedFlagsAsync({ order, storeId });
        return {
          ...linked,
          feeLines: feeLines.lines?.length ?? 0,
          riskFlags: flagged.flags?.length ?? 0,
          holdsAsked: flagged.holds?.length ?? 0,
        };
      },
    });

    // AC-PAY-013-01-04 / BR-PAY-160: every PAY event code of section 13 is registered with
    // TRK-005 through IC-TRK-04 at installation, each with the default text of the message key
    // of the same name. PAY sends no e-mail and no SMS itself.
    const eventCodes = registerPayEventCodes();

    // PAY-013: the receipt. A consumer only notifies, and swallows its own errors (CLAUDE.md).
    ctx.events.subscribe('OrderPaidEvent', {
      area: 'PAY',
      feature: 'PRD-PAY-013',
      name: 'payment receipt (through TRK-005)',
      fn: async ({ order }) => {
        try {
          const { messageGateways } = await import('@product/mocks');
          await sendReceiptAsync({ order, storeId: order?.storeId ?? 1, gateways: messageGateways });
        } catch { /* a consumer never breaks the action that raised the event */ }
      },
    });

    // PAY-018: the second PAY placement validator (IC-PAY-03, consumed as IC-CHK-02), after
    // routing: a Block rule stops placement, a Flag rule lets it through.
    registerRiskValidator();

    // PAY-036: the upload context the proof of an offline payment is checked against, registered
    // with ADM-008 at installation (IC-ADM-08 RegisterUploadContext, own endpoint)
    await registerProofContextAsync();

    // PAY-006 / BR-PAY-030: the LC check is one guard provider of the ORD-010 shipment host
    // (IC-ORD-11). PAY registers no shipment override and no AddShipment filter of its own.
    registerLcShipmentGuard();

    // AC-PAY-006-03-01: letter of credit and escrow are listed only for a bulk buyer
    registerMethodAvailability({
      feature: 'PRD-PAY-006',
      systemNames: [LC_SYSTEM_NAME, ESCROW_SYSTEM_NAME],
      name: 'trade finance is for bulk buyers only',
      fn: tradeFinanceAvailabilityAsync,
    });

    // AC-PAY-006-01-01: the LC record is opened as the order is saved, through the CHK-003
    // placement participant (IC-CHK-06 Confirm), not from an event consumer.
    registerPlacementParticipant({
      area: 'PAY',
      feature: 'PRD-PAY-006',
      name: 'letter of credit record',
      lockKey: () => null,
      fn: async ({ phase, order }) => {
        if (phase !== 'Confirm' || order?.paymentMethodSystemName !== LC_SYSTEM_NAME) return { ok: true };
        const attempts = await ctx.repository('PaymentTransaction')
          .getAllAsync((t) => Number(t.orderId) === Number(order.id));
        const instrument = attempts.map((t) => t.instrument).find(Boolean) ?? {};
        await openLetterOfCreditAsync({
          orderId: order.id,
          issuingBank: instrument.issuingBank ?? null,
          lcNumber: instrument.lcNumber ?? null,
          expiryDate: instrument.expiryDate ?? null,
          amount: instrument.amount ?? null,
          actor: 'storefront placement',
          storeId: order.storeId ?? 1,
        });
        return { ok: true };
      },
    });

    // PAY-009 / AC-PAY-009-01-04: the wallet deduction of spend model (b) is a provider to the
    // CAT-042 order-total host (IC-CAT-06). PAY overrides no total calculation of its own, and it
    // registers no IC-CHK-06 participant for the wallet, so the balance is reserved once.
    registerWalletDeductionProvider();

    // AC-PAY-009-01-03: under spend model (a) the wallet is a payment method and is offered only
    // when the balance covers the whole order; under (b) it is not a payment method at all.
    registerMethodAvailability({
      feature: 'PRD-PAY-009',
      systemNames: [WALLET_SYSTEM_NAME],
      name: 'the wallet balance covers the order (WAL-01)',
      fn: async ({ customer, total, storeId }) => {
        const settings = await walletSettingsAsync(storeId);
        if (!settings.enabled) {
          return {
            available: false,
            reason: 'wallet-off',
            explanation: 'This shop does not offer a wallet.',
            citation: 'AC-PAY-009-01-01 (pay.wallet.enabled is not set)',
          };
        }
        if (settings.spendModel === null) {
          return {
            available: false,
            reason: 'wallet-spend-model-undecided',
            explanation: 'Paying from the wallet is not switched on yet.',
            citation: 'AC-PAY-009-01-03 (decision WAL-01 is open; the spend model is not stated in source)',
          };
        }
        if (settings.spendModel === SPEND_MODEL.b) {
          return {
            available: false,
            reason: 'wallet-is-a-deduction',
            explanation: 'Your wallet balance is taken off the order total instead of being a way to pay.',
            citation: 'AC-PAY-009-01-03 option (b) (the deduction goes through the CAT-042 host, IC-CAT-06)',
          };
        }
        if (!customer) {
          return {
            available: false,
            reason: 'wallet-needs-sign-in',
            explanation: 'Sign in to pay from your wallet.',
            citation: 'AC-PAY-009-02-01',
          };
        }
        const funds = await availableAsync({ customerId: customer.id, storeId });
        if (total !== null && total !== undefined && funds.available < Number(total)) {
          return {
            available: false,
            reason: 'wallet-insufficient',
            explanation: resource('Pay.WalletInsufficient'),
            citation: 'AC-PAY-009-01-03 option (a) (whole-order payment only)',
          };
        }
        return { available: true };
      },
    });

    // PAY-035 / AC-PAY-035-01-03: direct payment needs the model switched on, a single seller in
    // the cart and a connected account for that seller.
    registerMethodAvailability({
      feature: 'PRD-PAY-035',
      systemNames: [DIRECT_SYSTEM_NAME],
      name: 'direct payment to the seller',
      fn: directAvailabilityAsync,
    });

    // PAY-033 / IC-PAY-08: the one entry point CHK-016, SEL-025 and FIN-002 all come through
    registerReceivablesProvider();

    // AC-PAY-033-01-01: an on-account invoice raises a receivable at issue. The consumer only
    // enqueues nothing of its own - posting a receivable is a record, not a payment - so it is
    // written here as the invoice event arrives (BR-PAY-130).
    ctx.events.subscribe('Invoice.Issued', {
      area: 'PAY',
      feature: 'PRD-PAY-033',
      name: 'raise the receivable for an on-account invoice',
      fn: async (payload) => {
        try {
          const order = payload?.order?.id
            ? await ctx.repository('Order').getByIdAsync(Number(payload.order.id))
            : (payload?.orderNumber
              ? await ctx.repository('Order').getOneAsync((o) => o.orderNumber === payload.orderNumber)
              : null);
          if (!order || order.paymentMethodSystemName !== 'Payments.OnAccount') return;
          const company = order.customerId
            ? await companyOfCustomerAsync({ customerId: order.customerId }).catch(() => null)
            : null;
          await postReceivableAsync({
            invoiceId: payload?.invoice?.id ?? payload?.invoiceId ?? payload?.documentId,
            amount: order.total,
            debtorType: company?.hasCompany ? 'Company' : 'Customer',
            customerId: order.customerId ?? null,
            companyId: company?.companyId ?? null,
            orderId: order.id,
            orderNumber: order.orderNumber,
            currencyCode: order.currency ?? null,
            issuedOn: payload?.issuedOn ?? null,
            actor: 'PRD-ORD-009 invoice',
            storeId: order.storeId ?? 1,
          });
        } catch { /* a consumer never breaks the action that raised the event */ }
      },
    });

    // AC-PAY-025-02-01 / IC-DOC-02: the fiscal number and QR are printed by DOC-001 through this
    // token provider. PAY never overrides IPdfService (BR-DOC-001, OVR-REG).
    registerFiscalTokenProvider();

    // AC-PAY-025-01-01: the ORD event Invoice.Issued (IC-ORD-04). The consumer only enqueues the
    // submission; the PAY task sends it through the country adapter.
    ctx.events.subscribe('Invoice.Issued', {
      area: 'PAY',
      feature: 'PRD-PAY-025',
      name: 'enqueue the fiscal submission',
      fn: async (payload) => {
        try {
          await enqueueSubmissionAsync({
            documentType: DOCUMENT_TYPE.Invoice,
            documentId: payload?.invoice?.id ?? payload?.invoiceId ?? payload?.documentId,
            orderId: payload?.order?.id ?? payload?.orderId ?? null,
            orderNumber: payload?.order?.orderNumber ?? payload?.orderNumber ?? null,
            storeId: payload?.storeId ?? 1,
          });
        } catch { /* a consumer never breaks the action that raised the event */ }
      },
    });

    // AC-PAY-025-03-01: a completed refund's credit note goes the same way
    ctx.events.subscribe('Refund.Completed', {
      area: 'PAY',
      feature: 'PRD-PAY-025',
      name: 'enqueue the credit note',
      fn: async (payload) => {
        try {
          if (!payload?.orderNumber && !payload?.orderId) return;
          await queueCreditNoteAsync({
            refundId: payload.refundId ?? payload.id,
            orderId: payload.orderId ?? null,
            orderNumber: payload.orderNumber ?? null,
            storeId: payload.storeId ?? 1,
          });
        } catch { /* swallowed on purpose */ }
      },
    });

    // AC-PAY-023-01-01: the order keeps the customer currency and the rate that applied
    registerPlacementParticipant({
      area: 'PAY',
      feature: 'PRD-PAY-023',
      name: 'customer currency and rate',
      lockKey: () => null,
      fn: async ({ phase, order, sessionId = null }) => {
        if (phase !== 'Confirm' || !order?.id) return { ok: true };
        await recordCurrencyAsync({
          orderId: order.id,
          systemName: order.paymentMethodSystemName,
          sessionId,
          customerId: order.customerId ?? null,
          storeId: order.storeId ?? 1,
        });
        return { ok: true };
      },
    });

    // AC-PAY-010-01-01: the splits of a paid order. The consumer only enqueues; the task writes
    // the split records, asking SEL-016 for the rule versions in force (IC-SEL-02).
    ctx.events.subscribe('OrderPaidEvent', {
      area: 'PAY',
      feature: 'PRD-PAY-010',
      name: 'enqueue the payment split',
      fn: async ({ order }) => {
        try {
          if (!order?.id) return;
          await enqueueSplitAsync({ orderId: order.id, orderNumber: order.orderNumber });
        } catch { /* a consumer never breaks the action that raised the event */ }
      },
    });

    // AC-PAY-007-01-01: an escrow order funds the escrow account and is marked Authorized. The
    // agreement is opened as the order is saved, with the stages the client configured.
    registerPlacementParticipant({
      area: 'PAY',
      feature: 'PRD-PAY-007',
      name: 'escrow agreement and stages',
      lockKey: () => null,
      fn: async ({ phase, order }) => {
        if (phase !== 'Confirm' || order?.paymentMethodSystemName !== ESCROW_SYSTEM_NAME) return { ok: true };
        const configured = await escrowStagesSettingAsync(order.storeId ?? 1);
        if (!configured.stages) return { ok: true, escrow: 'no stages are configured for this client (pay.escrow.stages)' };
        await openEscrowAsync({
          orderId: order.id,
          stages: configured.stages,
          actor: 'storefront placement',
          storeId: order.storeId ?? 1,
        });
        return { ok: true };
      },
    });

    // AC-PAY-007-02-01: the escrow consumers only enqueue a release job; the scheduled task
    // releases. AC-PAY-007-02-06: a withdrawn listing is listed for finance, never acted on.
    for (const [eventName, trigger] of [
      ['ShipmentSentEvent', STAGE_TRIGGER.Sent],
      ['ShipmentDeliveredEvent', STAGE_TRIGGER.Delivered],
      ['OrderAcceptedEvent', STAGE_TRIGGER.Accepted],
    ]) {
      ctx.events.subscribe(eventName, {
        area: 'PAY',
        feature: 'PRD-PAY-007',
        name: `enqueue the ${trigger.toLowerCase()} escrow release`,
        fn: async (payload) => {
          try {
            const orderId = payload?.order?.id ?? payload?.orderId ?? null;
            if (orderId === null) return;
            await enqueueReleaseAsync({ orderId, trigger, source: eventName });
          } catch { /* a consumer never breaks the action that raised the event */ }
        },
      });
    }
    ctx.events.subscribe('Listing.Withdrawn', {
      area: 'PAY',
      feature: 'PRD-PAY-007',
      name: 'list escrow-held orders with the withdrawn product',
      fn: async (payload) => {
        try {
          await enqueueWithdrawnListingAsync({
            productId: payload?.productId ?? payload?.product?.id,
            reason: payload?.reason ?? null,
          });
        } catch { /* swallowed on purpose */ }
      },
    });

    // BR-PAY-082: the native admin payment buttons are intercepted by a PAY action filter
    for (const action of Object.keys(NATIVE_PAYMENT_ACTIONS)) {
      registerActionFilter(`Nop.Web.Admin OrderController.${action}`, {
        owner: 'Product.PAY',
        feature: 'PRD-PAY-016',
        order: 10,
        singleOwner: true,
        rule: 'BR-PAY-082',
        note: `${action}: routed to the PAY flow, with a reason, the PAY permission and approval`,
        fn: (context) => nativeActionFilterAsync({ action, ...context }),
      });
    }

    // BR-PAY-111: every PAY key is in the key catalogue. BR-PAY-110: a key that holds a
    // credential is flagged secret, so the pack loader refuses it (AC-PAY-024-02-02).
    // BR-PAY-170 / AC-PAY-011-01-02: the native pending-order reminder and the native automatic
    // cancellation are turned off for every pack unless the client pack states otherwise.
    declareSettingKeys({
      owner: 'Product.PAY',
      prefixes: ['pay.'],
      keys: [
        'paymentsettings.activepaymentmethodsystemnames',
        'paymentsettings.allowrepostingpayments',
        'paymentsettings.regenerateorderguidinterval',
        'remindersettings.pendingordersenabled',
        'ordersettings.autocancelenabled',
        'ordersettings.autocanceldelay',
        'ordersettings.autocancelignoredpaymentmethods',
      ],
      secretKeys: [...allSecretKeyNames(), ...fiscalSecretKeyNames()],
      packDefaults: {
        'remindersettings.pendingordersenabled': {
          value: false,
          rule: 'BR-PAY-170 / AC-PAY-011-01-02',
          reason: 'no native reminder e-mail goes to an order that is pending by design; the payment-pending message is Pay.Status.Pending through TRK-005',
        },
        'ordersettings.autocancelenabled': {
          value: false,
          rule: 'BR-PAY-170 / AC-PAY-011-01-02',
          reason: 'the unpaid-order timeout per payment method is INV-004 (decision INV-HOLD), so the native automatic cancellation stays off',
        },
      },
    });

    /* ---- routes ----------------------------------------------------------------------- */
    const r = Router();
    const me = (req) => currentCustomerAsync(req.sessionId);
    const messageGatewaysAsync = async () => (await import('@product/mocks')).messageGateways;
    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };
    const gate = (permission) => async (req, res, next) => {
      try {
        const customer = await me(req);
        if (!await authorizeAsync(permission, customer)) {
          return res.status(403).json({ ok: false, permission, message: `Access denied: ${permission} is required.` });
        }
        req.customer = customer;
        return next();
      } catch (err) { return next(err); }
    };

    /* -- PRD-PAY-001 the payment step --------------------------------------------------- */
    r.get('/methods', send(async (req) => {
      // the payment step is about the basket in front of the shopper: the cart decides the
      // seller rules (BR-PAY-022, AC-PAY-035-01-03) as much as the store and the role do
      const customer = await me(req);
      const { getCartAsync } = await import('../product-chk/services/cart.js');
      const { methodContextAsync } = await import('../product-chk/services/checkout.js');
      const cart = await getCartAsync({ sessionId: req.sessionId, customer, storeId: req.storeId })
        .catch(() => null);
      const context = cart
        ? await methodContextAsync({
          cart,
          customer,
          storeId: req.storeId,
          total: req.query.total ? Number(req.query.total) : null,
        })
        : {
          storeId: req.storeId,
          customer,
          total: req.query.total ? Number(req.query.total) : null,
        };
      return methodsForCheckoutAsync({
        ...context,
        multiSeller: req.query.multiSeller === 'true' ? true : context.multiSeller,
        fulfilment: req.query.fulfilment ?? context.fulfilment ?? null,
      });
    }));

    /* -- PRD-PAY-011 the status and retry page ------------------------------------------ */
    r.get('/status/:orderNumber', send(async (req) => paymentStatusAsync({
      orderNumber: req.params.orderNumber, storeId: req.storeId, customer: await me(req),
    })));
    r.post('/retry', send(async (req) => retryAsync({
      orderNumber: req.body?.orderNumber,
      storeId: req.storeId,
      data: req.body?.paymentData ?? {},
      customer: await me(req),
    })));

    /* -- PRD-PAY-024 the provider callback route ---------------------------------------- */
    // One route per adapter, as IC-PAY-01 states: the SDK verifies the callback, then the rail's
    // own framework applies it (cards: PAY-002; mobile money: PAY-004).
    r.post('/callbacks/:systemName', send(async (req) => {
      const systemName = req.params.systemName;
      const adapter = mockRegistry[systemName] ?? null;
      const common = {
        systemName,
        providerRef: req.body?.providerRef,
        signature: req.get('x-signature') ?? req.body?.signature ?? null,
        token: req.get('x-callback-token') ?? req.body?.token ?? null,
        ip: req.ip ?? null,
        storeId: req.storeId,
      };
      if (adapter?.kind === 'card' || adapter?.kind === 'wallet') {
        return cardCallbackAsync({ ...common, outcome: req.body?.outcome ?? 'success', payload: req.body ?? {} });
      }
      if (adapter?.kind === 'mobile-money') {
        return providerCallbackAsync({ ...common, accept: req.body?.accept !== false });
      }
      const verification = await verifyCallbackAsync({ ...common, payload: req.body ?? {} });
      if (!verification.verified) {
        return { ok: false, verified: false, reason: verification.reason, nothingChanged: true };
      }
      return applyCallbackAsync({
        providerRef: req.body?.providerRef,
        status: req.body?.status ?? 'Paid',
        verified: true,
        storeId: req.storeId,
      });
    }));

    /* -- PRD-PAY-002 cards, PRD-PAY-031 / PRD-PAY-032 the client gateways --------------- */
    r.get('/cards/gateways', send(() => cardGateways()));
    r.post('/cards/start', send(async (req) => startCardPaymentAsync({
      systemName: req.body?.systemName,
      amount: req.body?.amount,
      currency: req.body?.currency,
      checkoutReference: req.body?.checkoutReference ?? null,
      orderGuid: req.body?.orderGuid ?? null,
      orderId: req.body?.orderId ?? null,
      customer: await me(req),
      storeId: req.storeId,
      data: req.body?.paymentData ?? {},
    })));
    r.post('/cards/:orderNumber/capture', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => captureCardPaymentAsync({
      orderNumber: req.params.orderNumber,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/cards/:orderNumber/refund', gate('Payments.Core.Refunds.Request'), send((req) => refundCardPaymentAsync({
      orderNumber: req.params.orderNumber,
      amount: req.body?.amount ?? null,
      reason: req.body?.reason ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/admin/cards', gate('Configuration.ManageSettings'), send((req) => cardFrameworkViewAsync({ storeId: req.storeId })));
    r.get('/admin/card-storage', gate('Payments.Core.Transactions.View'), send(() => cardStorageCheckAsync()));

    /* -- PRD-PAY-003 PayPal (held by K-08) ---------------------------------------------- */
    r.post('/paypal/start', send(async (req) => paypalPaymentAsync({
      amount: req.body?.amount,
      currency: req.body?.currency,
      checkoutReference: req.body?.checkoutReference ?? null,
      orderId: req.body?.orderId ?? null,
      customer: await me(req),
      storeId: req.storeId,
    })));
    r.post('/paypal/:orderNumber/refund', gate('Payments.Core.Refunds.Request'), send((req) => paypalRefundAsync({
      orderNumber: req.params.orderNumber,
      amount: req.body?.amount ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));

    /* -- PRD-PAY-004 mobile money, PRD-PAY-028 / 029 / 030 the rails -------------------- */
    r.get('/mobile/providers', send(() => mobileMoneyProviders()));
    r.get('/mobile/settings', send((req) => waitSettingsAsync(req.storeId)));
    r.post('/mobile/request', send(async (req) => requestPaymentAsync({
      systemName: req.body?.systemName,
      phone: req.body?.phone,
      amount: req.body?.amount,
      currency: req.body?.currency,
      checkoutReference: req.body?.checkoutReference ?? null,
      orderId: req.body?.orderId ?? null,
      orderGuid: req.body?.orderGuid ?? null,
      customer: await me(req),
      storeId: req.storeId,
    })));
    r.get('/mobile/waiting/:providerRef', send((req) => waitingStateAsync({
      providerRef: req.params.providerRef, storeId: req.storeId,
    })));
    r.post('/mobile/qr', send((req) => qrPaymentAsync({
      transactionId: req.body?.transactionId, storeId: req.storeId,
    })));
    r.post('/mobile/status-query', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => runStatusQueryTaskAsync({
      storeId: req.storeId, reportAs: req.body?.reportAs ?? null,
    })));
    r.post('/mobile/reversal', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => recordReversalAsync({
      providerRef: req.body?.providerRef,
      amount: req.body?.amount ?? null,
      reason: req.body?.reason ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/mobile/:orderNumber/refund', gate('Payments.Core.Refunds.Request'), send((req) => refundToWalletAsync({
      orderNumber: req.params.orderNumber,
      amount: req.body?.amount ?? null,
      reason: req.body?.reason ?? null,
      completeNow: req.body?.completeNow !== false,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));

    /* -- PRD-PAY-005 bank transfer ------------------------------------------------------ */
    r.get('/bank/instructions/:orderNumber', send((req) => issueInstructionsAsync({
      orderNumber: req.params.orderNumber, storeId: req.storeId,
    })));
    r.post('/bank/notification', send((req) => bankNotificationAsync({
      reference: req.body?.reference,
      amount: req.body?.amount,
      currency: req.body?.currency ?? null,
      scope: req.get('x-api-scope') ?? req.body?.scope ?? null,
      caller: req.body?.caller ?? 'bank',
      storeId: req.storeId,
    })));
    r.get('/admin/bank/accounts', gate('Configuration.ManageSettings'), send((req) => bankAccountsAsync({ storeId: req.storeId })));
    r.get('/admin/bank/awaiting', gate('Payments.Core.Transactions.View'), send((req) => awaitingFundsAsync({ storeId: req.storeId })));
    r.get('/admin/bank/timeout-owner', gate('Payments.Core.Transactions.View'), send((req) => unpaidTimeoutOwnerAsync({
      systemName: req.query.systemName ?? 'Payments.BankTransfer', storeId: req.storeId,
    })));
    r.get('/admin/bank/native-reminders', gate('Payments.Core.Transactions.View'), send((req) => nativeReminderStateAsync({ storeId: req.storeId })));
    r.post('/admin/bank/statement', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => importStatementAsync({
      lines: req.body?.lines ?? [],
      source: req.body?.source ?? 'upload',
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/bank/fetch-statement', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => fetchStatementAsync({
      date: req.body?.date ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/admin/reconciliation-lines', gate('Payments.Core.Transactions.View'), send((req) => reconciliationLinesAsync({
      onlyExceptions: req.query.exceptions === 'true',
    })));

    /* -- PRD-PAY-008 cash on delivery and cash at an outlet ----------------------------- */
    r.get('/cash/instructions/:orderNumber', send(async (req) => {
      const order = await ctx.repository('Order').getOneAsync((o) => o.orderNumber === req.params.orderNumber);
      return (order?.paymentMethodSystemName === COD_SYSTEM_NAME)
        ? codInstructionsAsync({ orderNumber: req.params.orderNumber })
        : issueOutletReferenceAsync({ orderNumber: req.params.orderNumber, storeId: req.storeId });
    }));
    r.get('/admin/cod-rules', gate('Configuration.ManageSettings'), send((req) => codRulesAsync({ storeId: req.storeId })));
    r.get('/outlet/awaiting', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => awaitingCashAsync({ storeId: req.storeId })));
    r.get('/outlet/receipts', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => receiptsAsync({
      outletId: req.query.outletId ?? null,
    })));
    r.post('/outlet/take-cash', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => takeCashAtOutletAsync({
      reference: req.body?.reference,
      outletId: req.body?.outletId,
      staffId: req.body?.staffId ?? req.customer?.id,
      staffName: req.body?.staffName ?? `${req.customer?.firstName ?? ''} ${req.customer?.lastName ?? ''}`.trim(),
      amount: req.body?.amount ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'agent',
      storeId: req.storeId,
    })));
    r.get('/outlet/shifts', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => shiftsAsync({
      outletId: req.query.outletId ?? null, status: req.query.status ?? null,
    })));
    r.post('/outlet/shifts', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => openShiftAsync({
      outletId: req.body?.outletId,
      staffId: req.body?.staffId ?? req.customer?.id,
      staffName: req.body?.staffName ?? `${req.customer?.firstName ?? ''} ${req.customer?.lastName ?? ''}`.trim(),
      storeId: req.storeId,
    })));
    r.post('/outlet/shifts/:id/close', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => closeShiftAsync({
      shiftId: req.params.id,
      countedCash: req.body?.countedCash,
      actor: req.actorEmail ?? req.customer?.email ?? 'agent',
      storeId: req.storeId,
    })));
    r.post('/outlet/reconcile', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => reconcileOutletCashAsync({
      outletId: req.body?.outletId ?? null, storeId: req.storeId,
    })));
    r.post('/cod/collected', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => confirmCodCollectionAsync({
      orderNumber: req.body?.orderNumber,
      proofOfDeliveryId: req.body?.proofOfDeliveryId ?? null,
      collectedAmount: req.body?.collectedAmount ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'courier',
      storeId: req.storeId,
    })));
    r.post('/instruments/match', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => matchInstrumentAsync({
      orderNumber: req.body?.orderNumber,
      instrument: req.body?.instrument ?? 'cheque',
      reference: req.body?.reference,
      amount: req.body?.amount,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));

    /* -- PRD-PAY-013 receipts ----------------------------------------------------------- */
    r.get('/receipts/event-codes', gate('Payments.Core.Transactions.View'), send(() => ({
      codes: payEventCodesRegistered(),
      template: PAY_MESSAGE_TEMPLATE,
      registered: eventCodes.registered,
      rule: 'BR-PAY-160',
    })));
    r.get('/receipts/:orderNumber', gate('Payments.Core.Transactions.View'), send((req) => receiptDeliveriesAsync({
      orderNumber: req.params.orderNumber,
    })));

    /* -- PRD-PAY-015 fee schedules ------------------------------------------------------ */
    // the schedules are read by anyone who may see payments (Administrators, Finance, Risk) and
    // changed only by the role that owns fees
    r.get('/admin/fee-schedules', gate('Payments.Core.Transactions.View'), send(async (req) => ({
      schedules: await schedulesAsync({ storeId: req.storeId }),
      scopes: Object.values(FEE_SCOPE),
      bases: Object.values(FEE_BASIS),
      feeTaxable: await feeTaxableAsync(req.storeId),
      taxabilityKey: 'taxsettings.paymentmethodadditionalfeeistaxable',
    })));
    r.post('/admin/fee-schedules', gate('Payments.Core.Fees.CreateEditDelete'), send((req) => saveScheduleAsync({
      ...req.body,
      storeId: req.storeId,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
    })));
    r.get('/admin/fee-preview', gate('Payments.Core.Transactions.View'), send((req) => feeForAsync({
      methodSystemName: req.query.systemName,
      amount: Number(req.query.amount ?? 0),
      locationType: req.query.locationType ?? null,
      serviceLevel: req.query.serviceLevel ?? null,
      isCod: req.query.systemName === 'Payments.CashOnDelivery',
      storeId: req.storeId,
    })));
    r.get('/admin/fee-lines/:orderId', gate('Payments.Core.Transactions.View'), send((req) => orderFeeLinesAsync(req.params.orderId)));

    /* -- PRD-PAY-014 reconciliation ----------------------------------------------------- */
    r.get('/admin/reconciliation', gate('Payments.Core.Transactions.View'), send((req) => reconciliationViewAsync({
      runId: req.query.runId ?? null,
      cls: req.query.class ?? null,
      onlyOpen: req.query.open === 'true',
      storeId: req.storeId,
    })));
    r.post('/admin/reconciliation/run', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => runReconciliationAsync({
      provider: req.body?.provider ?? 'Bank.Statements',
      lines: req.body?.lines ?? null,
      statementDate: req.body?.statementDate ?? null,
      source: req.body?.source ?? 'upload',
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/reconciliation/lines/:id/resolve', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => resolveExceptionAsync({
      lineId: req.params.id,
      note: req.body?.note,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/reconciliation/daily-file', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => generateDailyFileAsync({
      date: req.body?.date ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/admin/reconciliation/daily-files', gate('Payments.Core.Transactions.View'), send((req) => dailyFilesAsync({ storeId: req.storeId })));
    r.get('/admin/reconciliation/daily-files/:id', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => dailyFileContentAsync(req.params.id)));
    r.post('/admin/reconciliation/settlements', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => compareSettlementBatchesAsync({ storeId: req.storeId })));

    /* -- PRD-PAY-016 refunds ------------------------------------------------------------ */
    r.get('/refunds', gate('Payments.Core.Transactions.View'), send((req) => refundsAsync({
      orderNumber: req.query.orderNumber ?? null,
    })));
    r.get('/refunds/state-model', gate('Payments.Core.Transactions.View'), send(() => SM_PAY_02));
    r.post('/refunds/request', gate('Payments.Core.Refunds.Request'), send((req) => requestRefundAsync({
      ...req.body,
      caller: req.body?.caller ?? 'PAY',
      requestedBy: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/refunds/approval-queue', gate('Payments.Core.Refunds.Approve'), send((req) => approvalQueueAsync({ storeId: req.storeId })));
    r.get('/refunds/threshold', gate('Payments.Core.Transactions.View'), send((req) => approvalThresholdAsync(req.storeId)));
    r.post('/refunds/:id/approve', gate('Payments.Core.Refunds.Approve'), send((req) => approveRefundAsync({
      refundId: req.params.id,
      approver: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/refunds/:id/reject', gate('Payments.Core.Refunds.Approve'), send((req) => rejectRefundAsync({
      refundId: req.params.id,
      approver: req.actorEmail ?? req.customer?.email ?? 'finance',
      reason: req.body?.reason ?? null,
      storeId: req.storeId,
    })));
    r.get('/refunds/adjustment/:orderId', gate('Payments.Core.Transactions.View'), send((req) => proportionalAdjustmentAsync({
      orderId: req.params.orderId,
      lines: req.body?.lines ?? [],
    })));
    // the shopper's own view of a refund: status and how long it should take
    r.get('/my/refunds/:orderNumber', send(async (req) => refundsForCustomerAsync({
      orderNumber: req.params.orderNumber, customer: await me(req), storeId: req.storeId,
    })));
    // BR-PAY-082: a native admin payment button, as the action filter sees it
    r.post('/native-action', send(async (req) => {
      const customer = await me(req);
      return runActionFilters(`Nop.Web.Admin OrderController.${req.body?.action}`, {
        customer,
        reason: req.body?.reason ?? null,
        orderNumber: req.body?.orderNumber ?? null,
        amount: req.body?.amount ?? null,
        storeId: req.storeId,
      });
    }));

    /* -- PRD-PAY-017 chargebacks -------------------------------------------------------- */
    r.get('/admin/chargebacks', gate('Payments.Core.Transactions.View'), send((req) => chargebackViewAsync({ storeId: req.storeId })));
    r.post('/admin/chargebacks', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => openCaseAsync({
      ...req.body,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/chargebacks/:id/outcome', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => recordOutcomeAsync({
      chargebackId: req.params.id,
      outcome: req.body?.outcome,
      note: req.body?.note ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/chargebacks/remind', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => remindDeadlinesAsync({ storeId: req.storeId })));

    /* -- PRD-PAY-018 risk rules and the review queue ------------------------------------ */
    r.get('/admin/risk', gate('Payments.Core.Transactions.View'), send((req) => riskViewAsync({ storeId: req.storeId })));
    r.post('/admin/risk/rules', gate('Payments.Core.Risk.CreateEditDelete'), send((req) => saveRiskRuleAsync({
      ...req.body,
      actor: req.actorEmail ?? req.customer?.email ?? 'risk',
      storeId: req.storeId,
    })));
    r.post('/admin/risk/rules/:id/active', gate('Payments.Core.Risk.CreateEditDelete'), send((req) => setRiskRuleActiveAsync({
      id: req.params.id,
      isActive: req.body?.isActive === true,
      actor: req.actorEmail ?? req.customer?.email ?? 'risk',
      storeId: req.storeId,
    })));
    r.post('/admin/risk/rules/:id/restore', gate('Payments.Core.Risk.CreateEditDelete'), send((req) => restoreVersionAsync({
      ruleId: req.params.id,
      version: req.body?.version,
      actor: req.actorEmail ?? req.customer?.email ?? 'risk',
      storeId: req.storeId,
    })));
    r.get('/admin/risk/flags', gate('Payments.Core.Transactions.View'), send((req) => flagsAsync({
      storeId: req.storeId, status: req.query.status ?? null,
    })));
    r.post('/admin/risk/flags/:id/review', gate('Payments.Core.Risk.CreateEditDelete'), send((req) => reviewFlagAsync({
      flagId: req.params.id,
      decision: req.body?.decision ?? 'cleared',
      note: req.body?.note ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'risk',
      storeId: req.storeId,
    })));
    r.get('/admin/risk/restriction', gate('Payments.Core.Transactions.View'), send(async (req) => restrictionForAsync({
      customer: await me(req),
      email: req.query.email ?? null,
      phone: req.query.phone ?? null,
      ipAddress: req.query.ip ?? null,
      deviceId: req.query.deviceId ?? null,
    })));
    // the mobile-money handset confirmation the prototype's waiting page posts
    r.post('/callback', send((req) => confirmPushAsync({
      providerRef: req.body?.providerRef, accept: req.body?.accept !== false, storeId: req.storeId,
    })));

    /* -- the admin console -------------------------------------------------------------- */
    r.get('/transactions', gate('Payments.Core.Transactions.View'), send((req) => transactionsAsync({ storeId: req.storeId })));
    r.get('/exceptions', gate('Payments.Core.Transactions.View'), send(async () => ({
      exceptions: await exceptionsAsync(),
      unlinkedShares: await unlinkedSharesAsync(),
    })));
    r.post('/mark-paid', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => markPaidOfflineAsync({
      orderNumber: req.body.orderNumber,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      note: req.body.note,
      storeId: req.storeId,
    })));
    r.get('/admin/methods', gate('Configuration.ManageSettings'), send((req) => methodAdminListAsync({ storeId: req.storeId })));
    r.post('/admin/methods/:systemName/active', gate('Configuration.ManageSettings'), send((req) => setMethodActiveAsync({
      systemName: req.params.systemName,
      active: req.body?.active === true,
      storeId: req.storeId,
      actor: req.actorEmail ?? req.customer?.email ?? 'administrator',
    })));
    r.get('/admin/routing-rules', gate('Configuration.ManageSettings'), send((req) => rulesAsync({ storeId: req.storeId })));
    r.post('/admin/routing-rules', gate('Configuration.ManageSettings'), send((req) => saveRuleAsync({
      ...req.body, storeId: req.storeId, actor: req.actorEmail ?? req.customer?.email ?? 'administrator',
    })));
    r.post('/admin/routing-rules/:id/active', gate('Configuration.ManageSettings'), send((req) => setRuleActiveAsync({
      id: req.params.id,
      isActive: req.body?.isActive === true,
      actor: req.actorEmail ?? req.customer?.email ?? 'administrator',
    })));
    r.get('/admin/connectors', gate('Configuration.ManageSettings'), send(async () => ({
      connectors: connectorsRegistered().map((c) => ({ ...c, secretKeyNames: secretKeyNamesFor(c.systemName) })),
      checkout: checkoutConnectors().map((c) => c.systemName),
      payoutRegistry: payoutConnectors().map((c) => c.systemName),
      operations: OPERATIONS,
      stateModel: SM_PAY_01,
      nativeMapping: NATIVE_PAYMENT_STATUS,
    })));
    r.post('/admin/credentials', gate('Configuration.ManageSettings'), send((req) => saveCredentialAsync({
      systemName: req.body?.systemName,
      key: req.body?.key,
      value: req.body?.value,
      storeId: req.storeId,
      actor: req.actorEmail ?? req.customer?.email ?? 'administrator',
    })));
    r.get('/admin/location-type', gate('Configuration.ManageSettings'), send((req) => locationTypeAsync({
      pickupPointId: req.query.pickupPointId ?? null,
    })));
    r.get('/admin/order-check/:orderId', gate('Payments.Core.Transactions.View'), send((req) => hasSuccessfulOrAuthorizedTransactionAsync(req.params.orderId)));
    r.get('/admin/post-process/:orderNumber', gate('Payments.Core.Transactions.View'), send((req) => postProcessPaymentAsync({
      orderNumber: req.params.orderNumber, storeId: req.storeId,
    })));

    /* -- PRD-PAY-019 the operations console --------------------------------------------- */
    r.get('/admin/console', gate('Payments.Core.Transactions.View'), send((req) => consoleAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      method: req.query.method ?? null,
      status: req.query.status ?? null,
      orderNumber: req.query.orderNumber ?? null,
      providerRef: req.query.providerRef ?? null,
      storeId: req.storeId,
    })));
    r.get('/admin/console/exceptions', gate('Payments.Core.Transactions.View'), send((req) => exceptionsViewAsync({ storeId: req.storeId })));
    r.get('/admin/console/interventions', gate('Payments.Core.Transactions.View'), send((req) => interventionsAsync({ storeId: req.storeId })));
    r.post('/admin/console/action', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => manualActionAsync({
      action: req.body?.action,
      transactionId: req.body?.transactionId ?? null,
      orderNumber: req.body?.orderNumber ?? null,
      reason: req.body?.reason ?? null,
      evidence: req.body?.evidence ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));

    /* -- PRD-PAY-020 tax, PRD-PAY-021 tax on fees and the report ------------------------ */
    r.get('/admin/tax', gate('Payments.Core.Tax.View'), send(async (req) => ({
      settings: await taxSettingsAsync(req.storeId),
      categories: await categoriesAsync(),
      rates: await ratesAsync({ storeId: req.storeId }),
      rules: await taxRulesAsync({ storeId: req.storeId }),
      scopes: Object.values(TAX_RULE_SCOPE),
      provider: 'the bundled fixed / by-country-state-zip provider',
    })));
    r.post('/admin/tax/categories', gate('Payments.Core.Tax.View'), send((req) => saveCategoryAsync({
      ...req.body, actor: req.actorEmail ?? req.customer?.email ?? 'finance', storeId: req.storeId,
    })));
    r.post('/admin/tax/rates', gate('Payments.Core.Tax.View'), send((req) => saveRateAsync({
      ...req.body, actor: req.actorEmail ?? req.customer?.email ?? 'finance', storeId: req.storeId,
    })));
    r.post('/admin/tax/rules', gate('Payments.Core.Tax.View'), send((req) => saveTaxRuleAsync({
      ...req.body, actor: req.actorEmail ?? req.customer?.email ?? 'finance', storeId: req.storeId,
    })));
    r.post('/admin/tax/commission', gate('Payments.Core.Tax.View'), send((req) => applyCommissionTaxAsync({
      splitId: req.body?.splitId,
      at: req.body?.at ?? null,
      countryCode: req.body?.countryCode ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/admin/tax/report', gate('Payments.Core.Tax.View'), send((req) => taxReportAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      format: req.query.format ?? null,
      storeId: req.storeId,
    })));
    r.get('/tax/quote', send(async (req) => calculateOrderTaxAsync({
      lines: [{ subtotal: Number(req.query.amount ?? 0) }],
      storeId: req.storeId,
    })));

    /* -- PRD-PAY-022 bulk disbursements (P3) -------------------------------------------- */
    r.get('/admin/disbursements', gate('Payments.Core.Transactions.View'), send((req) => disbursementViewAsync({ storeId: req.storeId })));
    r.post('/admin/disbursements', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => uploadBatchAsync({
      name: req.body?.name ?? null,
      rows: req.body?.rows ?? [],
      createdBy: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/disbursements/:id/revalidate', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => revalidateBatchAsync({
      batchId: req.params.id,
      rows: req.body?.rows ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/disbursements/:id/approve', gate('Payments.Core.Disbursement.Approve'), send((req) => approveBatchAsync({
      batchId: req.params.id,
      approver: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/disbursements/:id/send', gate('Payments.Core.Disbursement.Approve'), send((req) => sendBatchAsync({
      batchId: req.params.id,
      systemName: req.body?.systemName ?? null,
      failure: req.body?.failure ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/admin/disbursements/batches', gate('Payments.Core.Transactions.View'), send((req) => batchesAsync({ storeId: req.storeId })));

    /* -- PRD-PAY-034 the counter receipt and the cash-up -------------------------------- */
    r.get('/outlet/cash-up', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => cashUpViewAsync({
      outletId: req.query.outletId ?? null, storeId: req.storeId,
    })));
    r.post('/outlet/receipts/print', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => printReceiptAsync({
      orderNumber: req.body?.orderNumber,
      outletId: req.body?.outletId ?? null,
      staffId: req.body?.staffId ?? req.customer?.id,
      staffName: req.body?.staffName ?? null,
      reprint: req.body?.reprint === true,
      storeId: req.storeId,
    })));
    r.post('/outlet/shifts/:id/review', gate('Payments.Core.CashUp.CreateEditDelete'), send((req) => reviewShiftAsync({
      shiftId: req.params.id,
      note: req.body?.note ?? null,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/outlet/shifts/:id/reconcile', gate('Payments.Core.Reconciliation.CreateEditDelete'), send((req) => runShiftReconciliationAsync({
      shiftId: req.params.id,
      actor: req.actorEmail ?? req.customer?.email ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/outlet/receipt-format', send(() => ({ ...RECEIPT_FORMAT, hold: PHASE_HOLD })));

    /* -- PRD-PAY-036 offline direct payment --------------------------------------------- */
    r.get('/offline/:orderNumber', send((req) => offlinePaymentStateAsync({ orderNumber: req.params.orderNumber })));
    r.post('/offline/mark-paid', send(async (req) => {
      const customer = await me(req);
      return markPaidBySellerAsync({
        orderNumber: req.body?.orderNumber,
        vendorId: req.body?.vendorId ?? customer?.vendorId ?? null,
        fileName: req.body?.fileName ?? null,
        contentType: req.body?.contentType ?? null,
        bytes: Buffer.from(String(req.body?.fileContent ?? ''), 'utf8'),
        reference: req.body?.reference ?? null,
        note: req.body?.note ?? null,
        actor: req.actorEmail ?? customer?.email ?? 'seller',
        storeId: req.storeId,
        antivirus: ctx.mocks?.['Antivirus.Engine'] ?? null,
      });
    }));
    r.post('/offline/confirm', send(async (req) => buyerConfirmsAsync({
      orderNumber: req.body?.orderNumber, customer: await me(req), storeId: req.storeId,
    })));
    r.post('/offline/contest', send(async (req) => buyerContestsAsync({
      orderNumber: req.body?.orderNumber,
      statement: req.body?.statement ?? null,
      customer: await me(req),
      storeId: req.storeId,
    })));

    /* -- PRD-PAY-006 letters of credit, PRD-PAY-007 escrow ------------------------------- */
    r.get('/admin/trade-finance', gate('Payments.Core.TradeFinance.CreateEditDelete'), send((req) => tradeFinanceViewAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/trade-finance/lc', gate('Payments.Core.TradeFinance.CreateEditDelete'), send(async (req) => openLetterOfCreditAsync({
      orderNumber: req.body?.orderNumber,
      issuingBank: req.body?.issuingBank ?? null,
      lcNumber: req.body?.lcNumber ?? null,
      amount: req.body?.amount ?? null,
      expiryDate: req.body?.expiryDate ?? null,
      documents: req.body?.documents ?? [],
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/trade-finance/lc/:id/decision', gate('Payments.Core.TradeFinance.CreateEditDelete'), send(async (req) => recordLcDecisionAsync({
      letterOfCreditId: req.params.id,
      decision: req.body?.decision,
      note: req.body?.note ?? null,
      documents: req.body?.documents ?? null,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/trade-finance/lc/expire', gate('Payments.Core.TradeFinance.CreateEditDelete'), send(async (req) => expireLettersOfCreditAsync({
      onDate: req.body?.onDate ?? null,
      actor: req.actorEmail ?? 'system',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/escrow', gate('Payments.Core.TradeFinance.CreateEditDelete'), send((req) => openEscrowAsync({
      orderNumber: req.body?.orderNumber,
      providerReference: req.body?.providerReference ?? null,
      stages: req.body?.stages ?? [],
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/escrow/:orderNumber', send((req) => escrowStateAsync({ orderNumber: req.params.orderNumber })));
    r.post('/admin/escrow/release', gate('Payments.Core.TradeFinance.CreateEditDelete'), send(async (req) => releaseEscrowStageAsync({
      orderNumber: req.body?.orderNumber,
      stage: req.body?.stage ?? null,
      caseReference: req.body?.caseReference ?? null,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/escrow/run-release-task', gate('Payments.Core.TradeFinance.CreateEditDelete'), send(async (req) => runReleaseTaskAsync({
      actor: req.actorEmail ?? 'system',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/escrow/run-withdrawn-listing-task', gate('Payments.Core.TradeFinance.CreateEditDelete'), send(() => runWithdrawnListingTaskAsync()));
    r.post('/escrow/:orderNumber/dispute', send(async (req) => openEscrowDisputeAsync({
      orderNumber: req.params.orderNumber,
      raisedBy: (await me(req))?.email ?? 'buyer',
      statement: req.body?.statement ?? null,
      storeId: req.storeId,
    })));

    /* -- PRD-PAY-009 the wallet ---------------------------------------------------------- */
    r.get('/wallet', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in to see your wallet' };
      return walletViewAsync({ customerId: customer.id, storeId: req.storeId });
    }));
    r.post('/wallet/top-up', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in to top up' };
      return startTopUpAsync({
        customerId: customer.id,
        amount: req.body?.amount,
        systemName: req.body?.paymentMethodSystemName,
        data: req.body?.paymentData ?? {},
        storeId: req.storeId,
      });
    }));
    r.get('/wallet/spend-plan', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in first' };
      return spendPlanAsync({
        customerId: customer.id, total: Number(req.query.total ?? 0), storeId: req.storeId,
      });
    }));
    r.post('/wallet/pay', send(async (req) => payOrderFromWalletAsync({
      orderNumber: req.body?.orderNumber,
      actor: (await me(req))?.email ?? 'shopper',
      storeId: req.storeId,
    })));
    r.get('/wallet/deduction/:orderNumber', gate('Payments.Core.Transactions.View'), send((req) => walletDeductionAsync({
      orderNumber: req.params.orderNumber,
    })));

    /* -- PRD-PAY-010 split payments ------------------------------------------------------ */
    r.get('/splits/:orderNumber', send(async (req) => {
      const customer = await me(req);
      const vendorId = customer?.vendorId ?? null;
      const staff = await authorizeAsync('Payments.Core.Transactions.View', customer);
      if (!staff && vendorId === null) {
        return { ok: false, message: 'Access denied: Payments.Core.Transactions.View is required.' };
      }
      return splitsForOrderAsync({
        orderNumber: req.params.orderNumber, vendorId: staff ? null : vendorId,
      });
    }));
    r.post('/admin/splits/create', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => createSplitsForOrderAsync({
      orderNumber: req.body?.orderNumber,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/splits/run-task', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => runSplitTaskAsync({
      actor: req.actorEmail ?? 'system',
      storeId: req.storeId,
    })));
    r.get('/admin/splits/eligible', gate('Payments.Core.Transactions.View'), send((req) => eligibleSplitsAsync({
      vendorId: req.query.vendorId ?? null,
    })));

    /* -- PRD-PAY-035 direct payment to the seller ---------------------------------------- */
    r.get('/seller/direct-payment', send(async (req) => {
      const customer = await me(req);
      const staff = await authorizeAsync('Payments.Core.Transactions.View', customer);
      if (!staff && !customer?.vendorId) {
        return { ok: false, message: 'Access denied: this is a seller page.' };
      }
      return directPaymentViewAsync({
        vendorId: staff && req.query.vendorId ? Number(req.query.vendorId) : customer?.vendorId ?? null,
        storeId: req.storeId,
      });
    }));
    r.post('/seller/direct-payment/account', send(async (req) => {
      const customer = await me(req);
      const staff = await authorizeAsync('Configuration.ManagePaymentMethods', customer);
      const vendorId = customer?.vendorId ?? (staff ? req.body?.vendorId : null);
      if (!vendorId) return { ok: false, message: 'Access denied: this is a seller page.' };
      return connectSellerAccountAsync({
        vendorId,
        adapterId: req.body?.adapterId,
        accountIdentifier: req.body?.accountIdentifier,
        credential: req.body?.credential ?? null,
        isActive: req.body?.isActive !== false,
        actor: customer?.email ?? 'seller',
        storeId: req.storeId,
      });
    }));
    r.post('/seller/direct-payment/refund', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'Access denied: this is a seller page.' };
      return recordSellerRefundAsync({
        orderNumber: req.body?.orderNumber,
        amount: req.body?.amount ?? null,
        reference: req.body?.reference ?? null,
        reason: req.body?.reason ?? null,
        vendorId: customer.vendorId,
        actor: customer.email,
        storeId: req.storeId,
      });
    }));
    r.post('/direct-payment/contest', send(async (req) => contestSellerRefundAsync({
      orderNumber: req.body?.orderNumber,
      statement: req.body?.statement ?? null,
      raisedBy: (await me(req))?.email ?? 'buyer',
      storeId: req.storeId,
    })));
    r.get('/direct-payment/plan/:orderNumber', gate('Payments.Core.Transactions.View'), send((req) => postPaymentPlanAsync({
      orderNumber: req.params.orderNumber,
    })));

    /* -- PRD-PAY-023 multi-currency settlement ------------------------------------------- */
    r.get('/currency', send(async (req) => {
      const customer = await me(req);
      return currencyViewAsync({
        sessionId: req.sessionId,
        customerId: customer?.id ?? null,
        systemName: req.query.paymentMethodSystemName ?? null,
        amount: req.query.amount ? Number(req.query.amount) : null,
        storeId: req.storeId,
      });
    }));
    r.post('/currency', send(async (req) => {
      const customer = await me(req);
      return chooseCurrencyAsync({
        sessionId: req.sessionId,
        customerId: customer?.id ?? null,
        code: req.body?.code,
        storeId: req.storeId,
      });
    }));
    r.get('/currency/plan', send(async (req) => {
      const customer = await me(req);
      return settlementPlanAsync({
        systemName: req.query.paymentMethodSystemName,
        amount: Number(req.query.amount ?? 0),
        sessionId: req.sessionId,
        customerId: customer?.id ?? null,
        storeId: req.storeId,
      });
    }));

    /* -- PRD-PAY-025 to PRD-PAY-027 fiscal e-invoicing ----------------------------------- */
    r.get('/admin/fiscal', gate('Payments.Core.Tax.View'), send((req) => submissionsViewAsync({
      storeId: req.storeId, status: req.query.status ?? null,
    })));
    r.post('/admin/fiscal/queue', gate('Payments.Core.Tax.View'), send((req) => enqueueSubmissionAsync({
      documentType: req.body?.documentType ?? 'Invoice',
      documentId: req.body?.documentId,
      orderNumber: req.body?.orderNumber ?? null,
      orderId: req.body?.orderId ?? null,
      source: 'the e-invoicing screen',
      storeId: req.storeId,
    })));
    r.post('/admin/fiscal/run-task', gate('Payments.Core.Tax.View'), send(async (req) => runFiscalTaskAsync({
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
      submissionId: req.body?.submissionId ?? null,
      gateways: await messageGatewaysAsync(),
    })));
    r.get('/admin/fiscal/tokens/:documentId', gate('Payments.Core.Tax.View'), send((req) => fiscalTokensAsync({
      documentId: req.params.documentId,
    })));
    r.post('/admin/fiscal/credential', gate('Configuration.ManagePaymentMethods'), send((req) => saveFiscalCredentialAsync({
      adapterName: req.body?.adapterName,
      key: req.body?.key ?? 'apikey',
      value: req.body?.value,
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.get('/fiscal/final/:orderNumber', send((req) => invoiceIsFinalAsync({ orderNumber: req.params.orderNumber })));

    /* -- PRD-PAY-033 accounts receivable ------------------------------------------------- */
    r.get('/admin/receivables', gate('Payments.Core.Transactions.View'), send((req) => receivablesViewAsync({
      storeId: req.storeId,
    })));
    r.get('/admin/receivables/aging', gate('Payments.Core.Transactions.View'), send((req) => agingReportAsync({
      storeId: req.storeId, asAt: req.query.asAt ?? null,
    })));
    r.post('/admin/receivables', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => postReceivableAsync({
      invoiceId: req.body?.invoiceId,
      amount: req.body?.amount,
      debtorType: req.body?.debtorType ?? 'Company',
      debtorId: req.body?.debtorId ?? null,
      customerId: req.body?.customerId ?? null,
      companyId: req.body?.companyId ?? null,
      vendorId: req.body?.vendorId ?? null,
      orderNumber: req.body?.orderNumber ?? null,
      currencyCode: req.body?.currencyCode ?? null,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/receivables/allocate', gate('Payments.Core.Transactions.CreateEditDelete'), send((req) => allocatePaymentAsync({
      paymentId: req.body?.paymentId ?? null,
      paymentReference: req.body?.paymentReference ?? null,
      allocations: req.body?.allocations ?? [],
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/my/statement', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in to see your statement' };
      const company = await companyOfCustomerAsync({ customerId: customer.id }).catch(() => null);
      return statementAsync({
        customerId: customer.id,
        companyId: company?.companyId ?? null,
        vendorId: customer.vendorId ?? null,
        storeId: req.storeId,
      });
    }));

    ctx.addRouter('/api/payments', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-PAY-001', 'PRD-PAY-002', 'PRD-PAY-003', 'PRD-PAY-004', 'PRD-PAY-005', 'PRD-PAY-006',
        'PRD-PAY-007', 'PRD-PAY-008', 'PRD-PAY-009', 'PRD-PAY-010', 'PRD-PAY-011', 'PRD-PAY-012',
        'PRD-PAY-013', 'PRD-PAY-014', 'PRD-PAY-015', 'PRD-PAY-016', 'PRD-PAY-017', 'PRD-PAY-018',
        'PRD-PAY-019', 'PRD-PAY-020', 'PRD-PAY-021', 'PRD-PAY-022', 'PRD-PAY-023', 'PRD-PAY-024',
        'PRD-PAY-025', 'PRD-PAY-026', 'PRD-PAY-027', 'PRD-PAY-028', 'PRD-PAY-029', 'PRD-PAY-030',
        'PRD-PAY-031', 'PRD-PAY-032', 'PRD-PAY-033', 'PRD-PAY-034', 'PRD-PAY-035', 'PRD-PAY-036',
      ],
      heldWithPrototypeDefault: [
        'PRD-PAY-003', 'PRD-PAY-007', 'PRD-PAY-009', 'PRD-PAY-010', 'PRD-PAY-023', 'PRD-PAY-025',
        'PRD-PAY-026', 'PRD-PAY-027', 'PRD-PAY-031', 'PRD-PAY-032', 'PRD-PAY-033', 'PRD-PAY-034',
        'PRD-PAY-035', 'PRD-PAY-036',
      ],
      note: `All 36 PAY features: ${connectors.length} payment connectors through IC-PAY-01, the lifecycle and idempotency, every rail, receipts, reconciliation, fees, refunds, chargebacks, risk, the operations console, tax and tax reporting, disbursements, the counter, trade finance (letters of credit and escrow), the wallet, payment splits, multi-currency settlement, fiscal e-invoicing with its two country adapters, accounts receivable and both direct-payment flows. A payment exception is listed in the PAY console only while ${EXCEPTION_QUEUE_DECISION.decision} is open; the counter receipt and cash-up carry ${PHASE_HOLD.decision}; escrow, the wallet, splits and direct payment carry ${DIRECT_HOLD.decisions.join(', ')}, WAL-01 and FG-06; the fiscal framework carries ${FISCAL_HOLD.decisions.join(', ')}; receivables carry ${RECEIVABLE_HOLD.decision}; multi-currency carries ${CURRENCY_HOLD.decision}; the offline-direct flow carries ${OFFLINE_HOLDS.decisions.join(', ')}`,
    });
    // the operations not supported by any installed adapter, so the console shows the manual path
    const unsupported = await callAsync('Payments.CashAtOutlet', 'GetStatement', {});
    return { connectors: connectors.length, manualPathExample: unsupported.manualPath ?? null };
  },
});
