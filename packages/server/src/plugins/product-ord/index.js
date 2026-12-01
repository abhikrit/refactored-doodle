// Product.ORD - Orders and B2B transactions
// Spec: docs/prd/modules/PRD-ORD.md (wave 3 Buy)
// ORD-002 owns the configurable stage model; only the transitions in the state model are allowed.

import { Router } from 'express';
import { definePlugin } from '../../core/plugin-host.js';
import { registerPlacementParticipant } from '../product-chk/services/validation.js';
import {
  ordersAsync, orderAsync, advanceStageAsync,
} from './services/orders.js';
import {
  stageModelAsync, saveStageModelAsync, changeStageAsync, autoAdvanceAsync, stageHistoryAsync,
  stageExceptionsAsync, runStageExceptionTaskAsync, registerStatusChangeFilter,
  customerStageAsync, registerOrdEventCodesAsync, recordAcceptanceAsync,
  runAcceptanceWindowTaskAsync, confirmIfRuleMetAsync, operationalStageForOrderAsync,
  validateLineTransitionAsync, registerLineStageContract, completeWithoutShipmentAsync,
  ensureStageModelAsync, CONFIRMATION_RULES, registerStageConsumers,
} from './services/stages.js';
import {
  reasonCodesAsync, saveReasonCodeAsync, recordInterventionAsync, decideInterventionAsync,
  interventionsAsync, deleteOrderNoteAsync, orderAuditAsync, snapshotsAsync,
  registerOrderEditFilter, GUARDED_ACTIONS,
} from './services/interventions.js';
import {
  cancellationStateAsync, cancelByBuyerAsync, rejectBySellerAsync, runSellerDeadlineTaskAsync,
  rejectionRouteAsync, nativeAutoCancelPositionAsync, saveMaskAsync, orderNumberForAsync,
  validateMask, MASK_TOKENS,
} from './services/cancellation.js';
import {
  orderListAsync, exportOrdersAsync, currentCartsAsync, orderViewAsync, printOrderAsync,
} from './services/console.js';
import {
  createOfferAsync, submitOfferAsync, decideOfferAsync, runOfferTaskAsync, offersAsync,
  respondToOfferAsync, linkOfferOrderAsync, saveRequestTypeAsync, requestTypesAsync,
  submitRequisitionAsync, decideRequisitionAsync, requisitionsAsync, createGroupDealAsync,
  pledgeAsync, runGroupDealTaskAsync, groupDealsAsync, pledgesAsync, registerGroupPriceProvider,
  saveSchemeAsync, applyToSchemeAsync, approveApplicationAsync, schemesAsync, applicationsAsync,
  saveIncotermAsync, incotermsAsync, chooseIncotermAsync, shippingForIncotermAsync,
} from './services/programmes.js';
import {
  createRequestFromCartAsync, inviteSellersAsync, sellerRequestsAsync, askQuestionAsync,
  answerQuestionAsync, submitQuoteAsync, quoteChainAsync, createRequestForProductAsync,
  registerQuoteRequestContract, bundledPluginSettingsAsync, compareQuotesAsync, counterOfferAsync,
  acceptCounterOfferAsync, declineQuoteAsync, acceptQuoteAsync, linkOrderToQuoteAsync,
  runQuoteExpiryTaskAsync, quotesAsync, requestsAsync, negotiationRoundsAsync,
  registerRfqUploadsAsync,
} from './services/rfq.js';
import {
  placeHoldAsync, releaseHoldAsync, holdsAsync, activeHoldAsync, registerHoldGuards,
  registerRiskHoldProvider, closeHoldsForCancelledOrderAsync, createRecurringPaymentAsync,
  runRecurringTaskAsync, recurringPaymentsAsync, recurringHistoryAsync, nextPaymentNoticeAsync,
} from './services/holds.js';
import {
  saveServiceLevelAsync, serviceLevelsAsync, clockStartAsync, storeDueTimeAsync,
  runServiceLevelTaskAsync, publishedServiceLevelsAsync,
} from './services/service-levels.js';
import {
  sellerDashboardAsync, acceptTaskAsync, packTaskAsync, handOverTaskAsync, sellerNoticesAsync,
  batchPrintAsync, proposePartialSupplyAsync, decidePartialSupplyAsync, runPartialSupplyTaskAsync,
  proposalsAsync, proposalLinesAsync, reorderAsync, sampleStateAsync, sampleLimitCheckAsync,
  registerSampleCartCheck,
} from './services/seller-orders.js';
import {
  invoiceFieldsAsync, invoiceTokensAsync, registerInvoiceTokenProvider, issueInvoiceAsync,
  enqueueInvoiceJobAsync, runInvoiceTaskAsync, consolidatedReceiptAsync,
  issueCheckoutInvoicesAsync, invoicesAsync, draftContractAsync, sendForReviewAsync,
  reviewQueueAsync, reviewContractAsync, contractsAsync, contractVersionsAsync,
  saveContractTemplateAsync, contractTemplatesAsync, signingSecretKeyNames,
  saveSigningCredentialAsync, signingAdapterConfiguredAsync, registerSigningAdapter,
  sendForSigningAsync, recordSignatureAsync, handleSignatureCallbackAsync, signaturesAsync,
  proposeAmendmentAsync, decideAmendmentAsync, compareVersionsAsync, searchContractsAsync,
  exportContractAsync, issueLetterAsync, acceptLetterAsync, runLetterTaskAsync, lettersAsync,
  recordSecurityAsync, runSecurityTaskAsync, releaseSecurityAsync, invokeSecurityAsync,
  securitiesAsync, saveScheduleLineAsync, saveMilestoneAsync, milestonesAsync,
  completeContractAsync, runCallOffTaskAsync, drawdownAsync, completeMilestoneAsync,
  contractOrdersAsync, callOffLinesAsync, issueProformaAsync, useProformaAsync,
  linkProformaToLetterOfCreditAsync, quotePdfAsync,
} from './services/contracts.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { shipmentGuardsRegistered } from './services/shipment-guard.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';

export default definePlugin({
  area: 'ORD',
  startupOrder: 3220,
  async install(ctx) {
    // IC-CHK-06 Confirm only (IC-ORD-09): the seller's task list for a sub-order is created by
    // this participant as the sub-order is saved, not by an event consumer (BR-CHK-006).
    // PRD-ORD-005 is not built in this wave - the workflow behind the task waits for WF-ENG;
    // this is the task row the CHK-004 split needs (AC-CHK-004-02-01).
    registerPlacementParticipant({
      area: 'ORD',
      feature: 'PRD-ORD-005',
      name: 'seller task list',
      lockKey: () => null,
      fn: async ({ phase, order }) => {
        if (phase !== 'Confirm' || !order?.vendorId) return { ok: true };
        const existing = await ctx.repository('SellerTask')
          .getOneAsync((t) => Number(t.orderId) === Number(order.id));
        if (existing) return { ok: true };
        const task = await ctx.repository('SellerTask').insertAsync({
          orderId: order.id,
          orderNumber: order.orderNumber,
          vendorId: order.vendorId,
          state: 'New',
          createdBy: 'PRD-CHK-004 split placement',
          createdOnUtc: new Date().toISOString(),
          prototypeDefault: 'Prototype default - decision WF-ENG pending',
        });
        return { ok: true, task: task.id };
      },
    });

    ctx.providers.claimOverride('IOrderService', {
      owner: 'Product.ORD',
      feature: 'PRD-ORD-001',
      startupOrder: 3220,
      note: 'Order console read model and the stage model (ORD-001, ORD-002).',
    });
    // BR-ORD-055: ORD-010 owns the only IShipmentService.InsertShipmentAsync override and calls
    // every registered guard provider (IC-ORD-11) in registration order, refusing the insert on
    // the first refusal. Only the host seam is built in this wave: the ORD-010 hold itself, its
    // release and the shipment status guards (IC-CHK-07) are not built, so PRD-ORD-010 is not
    // claimed as built.
    ctx.providers.claimOverride('IShipmentService', {
      owner: 'Product.ORD',
      feature: 'PRD-ORD-010',
      startupOrder: 3000,
      note: 'Shipment-guard host: calls the IC-ORD-11 providers and refuses the insert on the first refusal (BR-ORD-055).',
    });
    // PRD-ORD-002: the event codes ORD sends through PRD-TRK-005 (IC-TRK-04), the filters on the
    // native order actions (BR-ORD-020) and the line-stage contract (IC-ORD-10)
    await registerOrdEventCodesAsync();
    registerOrderEditFilter();
    registerStatusChangeFilter();
    registerLineStageContract();
    // BR-ORD-012: the auto-advance consumers of the native events
    registerStageConsumers();
    // AC-ORD-027-02-01: the sample limit is a cart check of the PRD-CHK-003 owner (IC-CHK-01)
    registerSampleCartCheck();
    // AC-ORD-010-01-02: the hold check, with the shipment-guard host and the order-action owner
    registerHoldGuards();
    registerRiskHoldProvider();
    // PRD-ORD-012: the request a product page starts (IC-ORD-08), the ORD upload context and the
    // download rule the one filter asks
    registerQuoteRequestContract();
    await registerRfqUploadsAsync();
    // AC-ORD-023-01-02: the group price reaches the cart through the catalogue's price seam
    registerGroupPriceProvider();
    // PRD-ORD-009 and PRD-ORD-025: the ORD tokens PRD-DOC-001 prints (IC-ORD-07 through
    // IC-DOC-02), and the e-signature adapter of PRD-ORD-017 (IC-ORD-06) over its mock
    registerInvoiceTokenProvider();
    registerSigningAdapter(ctx.mocks ?? null);
    // BR-PLT-013 / CFG-01: every signing credential is declared secret, so a configuration pack
    // that states one is refused and an export omits it
    declareSettingKeys({
      owner: 'Product.ORD',
      prefixes: ['ord.'],
      keys: [
        'ordersettings.attachpdfinvoicetoorderplacedemail',
        'ordersettings.attachpdfinvoicetoorderpaidemail',
        'ordersettings.attachpdfinvoicetoordercompletedemail',
        'rfqsettings.allowcustomergeneratequotepdf',
      ],
      secretKeys: signingSecretKeyNames(),
    });
    // BR-ORD-012: a paid, dispatched or completed order enqueues its invoice job
    for (const [event, point] of [
      ['OrderPlacedEvent', 'OrderPlaced'],
      ['OrderPaidEvent', 'OrderPaid'],
      ['OrderStatusChangedEvent:Complete', 'OrderCompleted'],
    ]) {
      ctx.events.subscribe(event, {
        area: 'ORD',
        feature: 'PRD-ORD-009',
        name: `enqueue the invoice job at ${point}`,
        // a consumer only enqueues (CLAUDE.md): the scheduled task issues the invoice
        fn: async (payload) => {
          await enqueueInvoiceJobAsync({
            orderId: payload?.orderId ?? payload?.order?.id,
            event: point,
            storeId: payload?.storeId ?? 1,
          });
        },
      });
    }

    const r = Router();
    r.get('/stages', async (req, res, next) => {
      try {
        const model = await stageModelAsync({ storeId: req.storeId ?? 1 });
        res.json({
          stages: model.stages,
          transitions: model.transitions,
          confirmationRules: CONFIRMATION_RULES,
          fromPack: true,
        });
      } catch (err) { next(err); }
    });
    r.post('/stages', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveStageModelAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1, source: 'the administration screen',
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/stage-exceptions', async (req, res, next) => {
      try {
        res.json({ exceptions: await stageExceptionsAsync({ storeId: req.storeId ?? 1 }) });
      } catch (err) { next(err); }
    });
    r.post('/stage-exceptions/retry', async (req, res, next) => {
      try { res.json(await runStageExceptionTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/reason-codes', async (req, res, next) => {
      try { res.json({ codes: await reasonCodesAsync({ storeId: req.storeId ?? 1 }) }); } catch (err) { next(err); }
    });
    r.post('/reason-codes', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveReasonCodeAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/interventions', async (req, res, next) => {
      try {
        res.json({
          interventions: await interventionsAsync({
            storeId: req.storeId ?? 1, status: req.query.status ?? null,
          }),
          guardedActions: GUARDED_ACTIONS,
        });
      } catch (err) { next(err); }
    });
    r.post('/interventions/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await decideInterventionAsync({
          ...(req.body ?? {}), interventionId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/native-action', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const filters = ctx.providers.providers('BR-ORD-020 action filter');
        const answers = [];
        for (const filter of filters) {
          // eslint-disable-next-line no-await-in-loop
          answers.push(await filter.fn({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 }));
        }
        const refused = answers.find((a) => a.allowed === false);
        res.status(refused ? 400 : 200).json(refused ?? answers[0] ?? { allowed: true });
      } catch (err) { next(err); }
    });
    r.get('/:orderNumber/stage', async (req, res, next) => {
      try {
        res.json(await customerStageAsync({
          orderNumber: req.params.orderNumber, storeId: req.storeId ?? 1,
        }) ?? { shown: false });
      } catch (err) { next(err); }
    });
    r.get('/:orderNumber/history', async (req, res, next) => {
      try {
        const order = await orderAsync(req.params.orderNumber);
        if (!order) { res.status(404).json({ message: 'order not found' }); return; }
        res.json({
          history: await stageHistoryAsync(order.id),
          interventions: await interventionsAsync({ orderId: order.id, storeId: req.storeId ?? 1 }),
          audit: await orderAuditAsync({ orderId: order.id }),
          snapshots: await snapshotsAsync(order.id),
        });
      } catch (err) { next(err); }
    });
    r.post('/:orderNumber/change-stage', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await changeStageAsync({
          ...(req.body ?? {}),
          orderNumber: req.params.orderNumber,
          customer,
          storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/:orderNumber/accept', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordAcceptanceAsync({
          orderNumber: req.params.orderNumber,
          acceptedBy: customer?.email ?? 'buyer',
          customer,
          storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/acceptance-window-task', async (req, res, next) => {
      try { res.json(await runAcceptanceWindowTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.post('/notes/:id/delete', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await deleteOrderNoteAsync({
          ...(req.body ?? {}), noteId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/shipment-guards', (req, res) => res.json({
      ok: true,
      host: 'PRD-ORD-010',
      contract: 'IC-ORD-11',
      rule: 'BR-ORD-055',
      failClosed: true,
      guards: shipmentGuardsRegistered(),
    }));
    r.get('/', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const mine = req.query.mine === 'true';
        // the native HasAccessToOrderAsync: a vendor user sees only the sub-orders that hold
        // their own products (AC-CHK-004-02-01)
        const vendorScope = customer?.vendorId ?? null;
        res.json(await ordersAsync({
          customerId: mine && customer ? customer.id : req.query.customerId,
          vendorId: vendorScope ?? req.query.vendorId,
          checkoutReference: req.query.checkoutReference,
          stage: req.query.stage,
        }));
      } catch (err) { next(err); }
    });
    r.get('/cancellation-settings', async (req, res, next) => {
      try {
        res.json({
          nativeAutoCancel: await nativeAutoCancelPositionAsync({ storeId: req.storeId ?? 1 }),
          maskTokens: [...MASK_TOKENS, '{ID:n}'],
        });
      } catch (err) { next(err); }
    });
    r.post('/number-masks', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveMaskAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/number-preview', async (req, res, next) => {
      try {
        res.json(await orderNumberForAsync({
          sequence: Number(req.query.sequence ?? 123),
          orderType: req.query.orderType ?? null,
          storeId: req.storeId ?? 1,
        }));
      } catch (err) { next(err); }
    });
    r.get('/partial-supply', async (req, res, next) => {
      try {
        const rows = await proposalsAsync({
          storeId: req.storeId ?? 1, status: req.query.status ?? null,
        });
        const out = [];
        for (const row of rows) {
          // eslint-disable-next-line no-await-in-loop
          out.push({ ...row, lines: await proposalLinesAsync(row.id) });
        }
        res.json({ proposals: out });
      } catch (err) { next(err); }
    });
    r.post('/:orderNumber/advance', async (req, res, next) => {
      try {
        res.json(await advanceStageAsync({
          orderNumber: req.params.orderNumber, to: req.body.to, actor: req.actorEmail ?? 'admin', reason: req.body.reason ?? '',
        }));
      } catch (err) { next(err); }
    });
    /* -- PRD-ORD-001 the console ------------------------------------------------------- */
    r.get('/console/list', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await orderListAsync({ ...req.query, customer });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.get('/console/export', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await exportOrdersAsync({ ...req.query, customer });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.get('/console/current-carts', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await currentCartsAsync({ customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.get('/console/:orderNumber', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await orderViewAsync({
          orderNumber: req.params.orderNumber, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 404)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/console/:orderNumber/print', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await printOrderAsync({
          orderNumber: req.params.orderNumber, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 404)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-ORD-004 cancellation and PRD-ORD-007 numbering ---------------------------- */
    r.get('/:orderNumber/cancellation', async (req, res, next) => {
      try {
        res.json(await cancellationStateAsync({
          orderNumber: req.params.orderNumber, storeId: req.storeId ?? 1,
        }));
      } catch (err) { next(err); }
    });
    r.post('/:orderNumber/cancel', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await cancelByBuyerAsync({
          ...(req.body ?? {}),
          orderNumber: req.params.orderNumber,
          customer,
          storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/:orderNumber/seller-reject', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await rejectBySellerAsync({
          ...(req.body ?? {}),
          orderNumber: req.params.orderNumber,
          customer,
          storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/seller-deadline-task', async (req, res, next) => {
      try { res.json(await runSellerDeadlineTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.post('/:orderNumber/rejection-route', async (req, res, next) => {
      try {
        res.json(await rejectionRouteAsync({
          ...(req.body ?? {}), orderNumber: req.params.orderNumber, storeId: req.storeId ?? 1,
        }));
      } catch (err) { next(err); }
    });
    r.post('/validate-mask', async (req, res, next) => {
      try {
        const out = validateMask(req.body?.mask);
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-ORD-005 the seller dashboard ---------------------------------------------- */
    r.get('/seller/dashboard', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await sellerDashboardAsync({ customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    for (const [path, fn] of [['accept', acceptTaskAsync], ['pack', packTaskAsync], ['hand-over', handOverTaskAsync]]) {
      r.post(`/seller/tasks/:id/${path}`, async (req, res, next) => {
        try {
          const customer = await currentCustomerAsync(req.sessionId);
          const out = await fn({
            ...(req.body ?? {}), taskId: req.params.id, customer, storeId: req.storeId ?? 1,
          });
          res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
        } catch (err) { next(err); }
      });
    }
    r.post('/seller/batch-print', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await batchPrintAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/seller/notices/:orderId', async (req, res, next) => {
      try {
        res.json(await sellerNoticesAsync({
          orderId: req.params.orderId, event: req.query.event ?? 'OrderPlaced', storeId: req.storeId ?? 1,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-ORD-006 partial supply ---------------------------------------------------- */
    r.post('/seller/tasks/:id/partial-supply', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await proposePartialSupplyAsync({
          ...(req.body ?? {}), taskId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/partial-supply/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await decidePartialSupplyAsync({
          ...(req.body ?? {}), proposalId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/partial-supply-task', async (req, res, next) => {
      try { res.json(await runPartialSupplyTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });

    /* -- PRD-ORD-008 reorder and PRD-ORD-027 samples ----------------------------------- */
    r.post('/:orderNumber/reorder', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await reorderAsync({
          orderNumber: req.params.orderNumber,
          customer: customer ? { ...customer, sessionId: req.sessionId } : null,
          storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/samples/:productId', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const state = await sampleStateAsync({
          productId: req.params.productId, storeId: req.storeId ?? 1,
        });
        const limit = await sampleLimitCheckAsync({
          customer, productId: req.params.productId, quantity: 1, storeId: req.storeId ?? 1,
        });
        res.json({ ...state, limit });
      } catch (err) { next(err); }
    });

    /* -- PRD-ORD-010 holds, PRD-ORD-011 service levels, PRD-ORD-028 recurring --------- */
    r.get('/holds', async (req, res, next) => {
      try {
        res.json({
          holds: await holdsAsync({
            storeId: req.storeId ?? 1,
            status: req.query.status ?? null,
            orderId: req.query.orderId ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/holds', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await placeHoldAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/holds/:id/release', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await releaseHoldAsync({
          ...(req.body ?? {}), holdId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/service-levels', async (req, res, next) => {
      try { res.json(await publishedServiceLevelsAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.post('/service-levels', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveServiceLevelAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/service-level-task', async (req, res, next) => {
      try { res.json(await runServiceLevelTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.post('/orders-due-time/:orderId', async (req, res, next) => {
      try { res.json(await storeDueTimeAsync({ orderId: req.params.orderId, storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/recurring', async (req, res, next) => {
      try {
        const rows = await recurringPaymentsAsync({ storeId: req.storeId ?? 1 });
        const out = [];
        for (const row of rows) {
          // eslint-disable-next-line no-await-in-loop
          out.push({ ...row, history: await recurringHistoryAsync(row.id) });
        }
        res.json({ recurringPayments: out });
      } catch (err) { next(err); }
    });
    r.post('/recurring-task', async (req, res, next) => {
      try { res.json(await runRecurringTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });


    /* -- PRD-ORD-012 requests for a quote and PRD-ORD-013 the negotiation -------------- */
    r.get('/rfq/settings', async (req, res, next) => {
      try { res.json(await bundledPluginSettingsAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/rfq/requests', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json({
          requests: await requestsAsync({
            storeId: req.storeId ?? 1,
            customerId: req.query.mine === 'true' ? (customer?.id ?? -1) : null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/rfq/requests', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await createRequestFromCartAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/requests/for-product', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await createRequestForProductAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/rfq/seller', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await sellerRequestsAsync({ customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/requests/:id/questions', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await askQuestionAsync({
          ...(req.body ?? {}), requestQuoteId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/questions/:id/answer', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await answerQuestionAsync({
          ...(req.body ?? {}), questionId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/requests/:id/quotes', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await submitQuoteAsync({
          ...(req.body ?? {}), requestQuoteId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/rfq/requests/:id/compare', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await compareQuotesAsync({
          requestQuoteId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/rfq/quotes', async (req, res, next) => {
      try {
        res.json({
          quotes: await quotesAsync({
            storeId: req.storeId ?? 1, requestQuoteId: req.query.requestQuoteId ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.get('/rfq/quotes/:id/rounds', async (req, res, next) => {
      try { res.json({ rounds: await negotiationRoundsAsync(req.params.id) }); } catch (err) { next(err); }
    });
    r.post('/rfq/quotes/:id/counter', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await counterOfferAsync({
          ...(req.body ?? {}), quoteId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/quotes/:id/take-counter', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await acceptCounterOfferAsync({
          quoteId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/quotes/:id/accept', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await acceptQuoteAsync({
          ...(req.body ?? {}),
          quoteId: req.params.id,
          customer,
          sessionId: req.sessionId,
          storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/quotes/:id/decline', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await declineQuoteAsync({
          ...(req.body ?? {}), quoteId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/rfq/quotes/:id/link-order', async (req, res, next) => {
      try {
        const out = await linkOrderToQuoteAsync({
          ...(req.body ?? {}), quoteId: req.params.id, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/rfq/chain', async (req, res, next) => {
      try {
        res.json(await quoteChainAsync({
          quoteId: req.query.quoteId ?? null,
          orderId: req.query.orderId ?? null,
          requestQuoteId: req.query.requestQuoteId ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.post('/rfq/expiry-task', async (req, res, next) => {
      try { res.json(await runQuoteExpiryTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.post('/rfq/requests/:id/invite', async (req, res, next) => {
      try {
        res.json(await inviteSellersAsync({ requestQuoteId: req.params.id, storeId: req.storeId ?? 1 }));
      } catch (err) { next(err); }
    });

    /* -- PRD-ORD-014 offers, 015 requisitions, 023 deals, 024 schemes, 026 Incoterms -- */
    r.get('/offers', async (req, res, next) => {
      try {
        res.json({ offers: await offersAsync({ storeId: req.storeId ?? 1, status: req.query.status ?? null }) });
      } catch (err) { next(err); }
    });
    r.post('/offers', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await createOfferAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/offers/:id/submit', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await submitOfferAsync({ offerId: req.params.id, customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/offers/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await decideOfferAsync({
          ...(req.body ?? {}), offerId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/offers/:id/respond', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await respondToOfferAsync({
          ...(req.body ?? {}), offerId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/offer-task', async (req, res, next) => {
      try { res.json(await runOfferTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/request-types', async (req, res, next) => {
      try { res.json({ types: await requestTypesAsync({ storeId: req.storeId ?? 1 }) }); } catch (err) { next(err); }
    });
    r.post('/request-types', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveRequestTypeAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/requisitions', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json({
          requisitions: await requisitionsAsync({
            storeId: req.storeId ?? 1,
            customerId: req.query.mine === 'true' ? (customer?.id ?? -1) : null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/requisitions', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await submitRequisitionAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/requisitions/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await decideRequisitionAsync({
          ...(req.body ?? {}), requisitionId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/group-deals', async (req, res, next) => {
      try {
        const deals = await groupDealsAsync({ storeId: req.storeId ?? 1 });
        const out = [];
        for (const deal of deals) {
          // eslint-disable-next-line no-await-in-loop
          out.push({ ...deal, pledges: (await pledgesAsync(deal.id)).length });
        }
        res.json({ deals: out });
      } catch (err) { next(err); }
    });
    r.post('/group-deals', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await createGroupDealAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/group-deals/:id/pledge', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await pledgeAsync({
          ...(req.body ?? {}), dealId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/group-deal-task', async (req, res, next) => {
      try { res.json(await runGroupDealTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/schemes', async (req, res, next) => {
      try {
        res.json({
          schemes: await schemesAsync({ storeId: req.storeId ?? 1 }),
          applications: await applicationsAsync({
            storeId: req.storeId ?? 1, status: req.query.status ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/schemes', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveSchemeAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/schemes/apply', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await applyToSchemeAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/scheme-applications/:id/approve', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await approveApplicationAsync({
          applicationId: req.params.id, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/incoterms', async (req, res, next) => {
      try { res.json({ incoterms: await incotermsAsync({ storeId: req.storeId ?? 1 }) }); } catch (err) { next(err); }
    });
    r.post('/incoterms', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveIncotermAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/incoterms/choose', async (req, res, next) => {
      try {
        const out = await chooseIncotermAsync({ ...(req.body ?? {}), storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/incoterms/:code/shipping', async (req, res, next) => {
      try {
        const out = await shippingForIncotermAsync({ code: req.params.code, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    // ---- PRD-ORD-009 the invoices, PRD-ORD-025 the proforma ------------------------------
    r.get('/invoice-fields', async (req, res, next) => {
      try { res.json(await invoiceFieldsAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/invoices', async (req, res, next) => {
      try {
        res.json({
          invoices: await invoicesAsync({
            storeId: req.storeId ?? 1,
            orderId: req.query.orderId ? Number(req.query.orderId) : null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/invoices/issue', async (req, res, next) => {
      try {
        const out = await issueInvoiceAsync({ ...(req.body ?? {}), storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/invoices/run-task', async (req, res, next) => {
      try { res.json(await runInvoiceTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.post('/invoices/checkout', async (req, res, next) => {
      try {
        const out = await issueCheckoutInvoicesAsync({
          ...(req.body ?? {}), storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/invoice-tokens/:orderId', async (req, res, next) => {
      try {
        const out = await invoiceTokensAsync({
          orderId: req.params.orderId, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/consolidated-receipt/:reference', async (req, res, next) => {
      try {
        const out = await consolidatedReceiptAsync({
          checkoutReference: req.params.reference, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.post('/proformas', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await issueProformaAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/proformas/use', async (req, res, next) => {
      try {
        const out = await useProformaAsync({ ...(req.body ?? {}), storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/proformas/letter-of-credit', async (req, res, next) => {
      try {
        const out = await linkProformaToLetterOfCreditAsync({
          ...(req.body ?? {}), storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/quote-pdf/:quoteId', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await quotePdfAsync({
          quoteId: req.params.quoteId, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    // ---- PRD-ORD-016 to ORD-022 the contracts --------------------------------------------
    r.get('/contracts', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await searchContractsAsync({
          party: req.query.party ?? null,
          valueFrom: req.query.valueFrom ?? null,
          valueTo: req.query.valueTo ?? null,
          dateFrom: req.query.dateFrom ?? null,
          dateTo: req.query.dateTo ?? null,
          termsText: req.query.termsText ?? null,
          status: req.query.status ?? null,
          type: req.query.type ?? null,
          customer,
          storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await draftContractAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/contract-templates', async (req, res, next) => {
      try {
        res.json({
          templates: await contractTemplatesAsync({
            storeId: req.storeId ?? 1, documentType: req.query.documentType ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/contract-templates', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveContractTemplateAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/contract-review-queue', async (req, res, next) => {
      try { res.json({ contracts: await reviewQueueAsync({ storeId: req.storeId ?? 1 }) }); } catch (err) { next(err); }
    });
    r.post('/contracts/review', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = (req.body ?? {}).send === true
          ? await sendForReviewAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 })
          : await reviewContractAsync({ ...(req.body ?? {}), customer, storeId: req.storeId ?? 1 });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/signing', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await sendForSigningAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/signing-callback', async (req, res, next) => {
      try {
        const out = await handleSignatureCallbackAsync({
          ...(req.body ?? {}), storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/signing-credential', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveSigningCredentialAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/contracts/signing-adapter', async (req, res, next) => {
      try { res.json(await signingAdapterConfiguredAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.post('/contracts/amendments', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await proposeAmendmentAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/amendments/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await decideAmendmentAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/contracts/:contractId/versions', async (req, res, next) => {
      try {
        res.json({
          versions: await contractVersionsAsync(req.params.contractId),
          signatures: await signaturesAsync(req.params.contractId),
          milestones: await milestonesAsync(req.params.contractId),
          callOffLines: await callOffLinesAsync(req.params.contractId),
        });
      } catch (err) { next(err); }
    });
    r.get('/contracts/:contractId/compare', async (req, res, next) => {
      try {
        const out = await compareVersionsAsync({
          contractId: req.params.contractId, from: req.query.from, to: req.query.to,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/contracts/:contractId/export', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await exportContractAsync({
          contractId: req.params.contractId, customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 404)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/schedule', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveScheduleLineAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/milestones', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveMilestoneAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/milestones/complete', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await completeMilestoneAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/complete', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await completeContractAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/drawdown', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await drawdownAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/contracts/call-off-task', async (req, res, next) => {
      try { res.json(await runCallOffTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/contract-orders', async (req, res, next) => {
      try { res.json(await contractOrdersAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    // ---- PRD-ORD-020 the letters, PRD-ORD-021 the securities ------------------------------
    r.get('/letters', async (req, res, next) => {
      try { res.json({ letters: await lettersAsync({ storeId: req.storeId ?? 1 }) }); } catch (err) { next(err); }
    });
    r.post('/letters', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await issueLetterAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/letters/accept', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await acceptLetterAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/letters/run-task', async (req, res, next) => {
      try { res.json(await runLetterTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });
    r.get('/securities', async (req, res, next) => {
      try { res.json({ securities: await securitiesAsync({ storeId: req.storeId ?? 1 }) }); } catch (err) { next(err); }
    });
    r.post('/securities', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordSecurityAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/securities/release', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await releaseSecurityAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/securities/invoke', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await invokeSecurityAsync({
          ...(req.body ?? {}), customer, storeId: req.storeId ?? 1,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/securities/run-task', async (req, res, next) => {
      try { res.json(await runSecurityTaskAsync({ storeId: req.storeId ?? 1 })); } catch (err) { next(err); }
    });

    // declared last: a one-segment GET must not be captured by this parameterised route
    r.get('/:orderNumber', async (req, res, next) => {
      try {
        const order = await orderAsync(req.params.orderNumber);
        if (!order) return res.status(404).json({ message: 'order not found' });
        return res.json(order);
      } catch (err) { return next(err); }
    });

    ctx.addRouter('/api/orders', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-ORD-001', 'PRD-ORD-002', 'PRD-ORD-003', 'PRD-ORD-004', 'PRD-ORD-005', 'PRD-ORD-006',
        'PRD-ORD-007', 'PRD-ORD-008', 'PRD-ORD-010', 'PRD-ORD-011', 'PRD-ORD-012',
        'PRD-ORD-013', 'PRD-ORD-014', 'PRD-ORD-015', 'PRD-ORD-023', 'PRD-ORD-024',
        'PRD-ORD-026', 'PRD-ORD-027', 'PRD-ORD-028',
        'PRD-ORD-009', 'PRD-ORD-016', 'PRD-ORD-017', 'PRD-ORD-018', 'PRD-ORD-019',
        'PRD-ORD-020', 'PRD-ORD-021', 'PRD-ORD-022', 'PRD-ORD-025',
      ],
      note: 'the order console, the configurable stage model from the pack, interventions with reason codes, the cancellation rules and order numbering',
    });
  },
});
