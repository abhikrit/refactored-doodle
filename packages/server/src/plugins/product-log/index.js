// Product.LOG - Shipping, logistics and fulfilment
// Spec: docs/prd/modules/PRD-LOG.md (wave 4 Fulfil)
// LOG-002 owns the fee engine (the active shipping rate method); LOG-012 owns the handover step,
// which calls CHK-012 for the pickup code (IC-CHK-09). LOG-011/022/023/024/032 are held by FG-06.

import { Router } from 'express';
import { mockRegistry } from '@product/mocks';
import { definePlugin } from '../../core/plugin-host.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { estimateAsync } from './services/estimates.js';
import {
  shippingMethodsAsync, pickupPointsAsync, createShipmentAsync, dispatchShipmentAsync, handoverAsync, shipmentsAsync,
} from './services/logistics.js';
import {
  registerDeliveryDataContract, writeDeliveryWindowAsync, deliveryWindowAsync, outletsAsync,
} from './services/delivery-data.js';
import {
  saveServiceAreaAsync, serviceAreasAsync, areaForAddressAsync, saveSellerCoverageAsync,
  sellerCoverageAsync, saveProductDeliveryOptionAsync, productDeliveryOptionAsync,
  serviceLevelsForAsync, isServiceableAsync, deliveryStepAsync,
} from './services/coverage.js';
import {
  saveOutletAsync, saveOutletExtensionAsync, addClosureAsync, endClosureAsync, linkWarehouseAsync,
  outletsForAsync, recordOrderOutletAsync, orderOutletAsync, ordersForOutletAsync, allOutletsAsync,
} from './services/outlets.js';
import {
  saveDeliveryStandardAsync, deliveryStandardsAsync, edtAsync, storePromiseAsync, orderQuoteAsync,
  runDeliveryWindowTaskAsync,
} from './services/edt.js';
import {
  saveServiceLevelAsync, serviceLevelsAsync,
} from '../product-ord/services/service-levels.js';
import {
  saveFeeTableAsync, feeTablesAsync, feeComponentsAsync, quoteFeeAsync, tableInForceAsync,
  applyTariffRowsAsync, savePartnerShareRuleAsync, recordPartnerShareAsync, partnerShareRulesAsync,
  shipmentSharesAsync, configurationExceptionsAsync, storeQuoteOnOrderAsync,
} from './services/fees.js';
import {
  shippingOptionsAsync, storeChosenOptionAsync, activeRateMethodsAsync,
} from './services/shipping-options.js';
import {
  allocateOrderAsync, overrideAllocationAsync, tasksAsync, pickListAsync, saveShelfLocationAsync,
  startPickAsync, confirmPickAsync, confirmPackAsync, stageAsync, dispatchAsync,
  markReadyAtOutletAsync, manifestAsync, sellerBatchListsAsync, enabledStepsAsync,
  registerFulfilmentContract, modelForLineAsync, routeLineAsync,
} from './services/fulfilment.js';
import {
  createShipmentForItemsAsync, unshippedItemsAsync, shipAsync, correctShipmentDateAsync,
  shipmentsOfOrderAsync, packingSlipAsync, registerShipmentFilters,
} from './services/shipments.js';
import {
  saveProofMethodsAsync, proofMethodsAsync, recordProofAsync, deliverWithProofAsync,
  registerDeliveredFilter, handOverAtOutletAsync, issueDeliveryOtpAsync, verifyDeliveryOtpAsync,
  proofSummaryAsync, registerProofUploadsAsync, proofRecordsAsync,
} from './services/proof.js';
import {
  recordFailedAttemptAsync, rescheduleAsync, returnToSenderAsync, recordIncidentAsync,
  runEscalationTaskAsync, resolveExceptionAsync, exceptionsAsync, reasonCodesAsync,
  recordCollectedCashAsync, recordRemittanceAsync, resolveRemittanceAsync,
  importPartnerRemittanceAsync, remittancesAsync,
} from './services/exceptions.js';
import {
  validateAddressAsync, saveCoordinatesAsync, coordinatesAsync, copyCoordinatesToOrderAsync,
  geocodingJobsAsync, saveS10SeriesAsync, s10SeriesAsync, nextS10Async, saveReferenceAsync,
  referencesAsync, findByReferenceAsync, registerS10Filter, isValidS10,
} from './services/addresses.js';
import {
  labelAsync, sellerLabelsAsync, returnLabelAsync, symbologyAsync,
} from './services/labels.js';
import {
  requestAddressChangeAsync, registerAddressFilter, parcelAtOutletAsync, holdingChargeAsync,
  recordHoldingChargeAsync, handOverCheckAsync, runUncollectedTaskAsync, outletParcelsAsync,
  draftDeclarationAsync, submitDeclarationAsync, customsGateAsync, submitIpsEventsAsync,
  runGmsExchangeAsync, dutyForOrderAsync, declarationsAsync, eligibleCarriersAsync,
  setCarrierHandlingAsync, telemetryReadingAsync, hazardDocumentGateAsync,
  registerHoldingChargeProvider,
} from './services/holding.js';
import {
  createLegTasksAsync, scheduleTaskAsync, completeTaskOnEventAsync, taskNotDoneAsync,
  tasksAsync as logisticsTasksAsync,
  scheduleSellerPickupAsync, recordSellerPickupAsync, missSellerPickupAsync,
  rescheduleSellerPickupAsync, sellerPickupsAsync, operationalStageAsync, dropOffListAsync,
  acceptDropOffAsync, dropOffAttemptsAsync, saveHubRouteAsync, hubRoutesAsync,
  receiveHubScansAsync, missedScanReviewAsync, createRouteListAsync, routeListAsync,
  routeListsAsync, startRoundAsync, deliverRouteItemAsync, failRouteItemAsync,
  registerTaskContracts, registerEventCodesAsync as registerLogEventCodesAsync,
} from './services/tasks.js';
import {
  submitPodAsync, registerPodIntakeContract, installKpiDefinitionsAsync, kpiDefinitionsAsync,
  kpiDashboardAsync,
} from './services/fleet.js';
import {
  installCarriersAsync, carriersAsync, capabilityOfAsync, saveCarrierRuleAsync, carrierRulesAsync,
  assignCarrierAsync, reassignCarrierAsync, bookCarrierAsync, cancelBookingAsync, bookingsAsync,
  uploadCarrierLabelAsync, carrierCallbackAsync, runCarrierPollTaskAsync, shipmentTrackerAsync,
  markCarrierUpdatesUnavailableAsync, recordManualMilestoneAsync, partnerJobListAsync,
} from './services/carriers.js';

export default definePlugin({
  area: 'LOG',
  startupOrder: 3300,
  async install(ctx) {
    // IC-CHK-03: LOG-005 supplies the delivery estimate CHK-014 shows (BR-LOG-030). CHK
    // calculates no date of its own.
    ctx.providers.registerProvider('IC-CHK-03', {
      area: 'LOG',
      feature: 'PRD-LOG-005',
      name: 'delivery estimate',
      fn: estimateAsync,
    });

    // IC-LOG-06 (PRD-LOG-003 and PRD-LOG-005): the outlets with their warehouses, the
    // precomputed delivery window and the serviceability other modules read
    registerDeliveryDataContract();

    // AC-IAM-025-01-01: LOG owns the deliveries, so it reports the ones waiting for the customer.
    ctx.providers.registerProvider('PRD-IAM-025 waiting items', {
      name: 'deliveries to confirm',
      area: 'LOG',
      feature: 'PRD-LOG-012',
      fn: async ({ customerId }) => {
        const orders = await ctx.repository('Order').getAllAsync((o) => o.customerId === customerId);
        const numbers = orders.map((o) => o.orderNumber);
        const codes = await ctx.repository('PickupCode').getAllAsync((p) => p.status === 'Issued');
        const waiting = codes.filter((c) => numbers.includes(c.orderNumber));
        return {
          items: waiting.map((c) => ({
            what: 'a parcel to collect', reference: c.orderNumber, target: `/order/details/${c.orderNumber}`, since: c.createdOnUtc,
          })),
        };
      },
    });

    ctx.providers.claimOverride('IShippingService', {
      owner: 'Product.LOG',
      feature: 'PRD-LOG-002',
      startupOrder: 3300,
      note: 'Delivery fee rules and the rate method (LOG-001, LOG-002).',
    });
    // IC-LOG-07 (PRD-LOG-008 and PRD-LOG-009): the fulfilment service every path goes through -
    // the LOG screens, the ADM-002 workflow steps and the ADM-007 console, which also reads
    // GetOperationalStage and derives no stage of its own (AC-ADM-007-02-01, BR-LOG-170).
    registerFulfilmentContract();
    // BR-LOG-160: the action filter on the native shipment date fields
    registerShipmentFilters();
    // AC-LOG-012-02-02: the filter on the native set-as-delivered action, and the two LOG upload
    // contexts with the download rule that guards proof media (BR-LOG-082)
    registerDeliveredFilter();
    await registerProofUploadsAsync();
    // AC-LOG-020-02-01: the filter that validates an S10 identifier typed into the native
    // tracking-number fields (BR-LOG-160)
    registerS10Filter();
    // AC-LOG-021-01-01: every carrier adapter declares what it can do when it is installed
    await installCarriersAsync({ storeId: 1 });
    // AC-LOG-017-01-04: the filter on the native order-address edit while a booking is active
    registerAddressFilter();
    registerHoldingChargeProvider();

    // PRD-LOG-011 and PRD-LOG-022: the event codes LOG sends through PRD-TRK-005 (IC-TRK-04),
    // the onward-task seam PRD-RET-003 asks for, the own-fleet intake (IC-LOG-04) and the
    // BR-LOG-120 KPI definitions PRD-RPT-002 adopts
    await registerLogEventCodesAsync();
    registerTaskContracts();
    registerPodIntakeContract();
    await installKpiDefinitionsAsync({ storeId: 1 });

    // PRD-LOG-016: the cross-border systems are external, so each is a mock behind its own
    // contract (P-3): the customs declaration system, the monitoring exchange and the duty lookup
    // IC-LOG-02 holds the customs declaration system and the monitoring exchange; the duty
    // lookup has no contract of its own in the kit, so it is registered under its feature.
    for (const [contract, mock, operation, method] of [
      ['IC-LOG-02', 'Customs.CDS', 'SubmitCustomsDeclaration', 'submitDeclarationAsync'],
      ['IC-LOG-02', 'Post.GMS', 'ExchangeData', 'exchangeAsync'],
      ['PRD-LOG-016 duty lookup', 'Customs.Duty', 'GetDuty', 'dutyAsync'],
    ]) {
      ctx.providers.registerProvider(contract, {
        area: 'LOG',
        feature: 'PRD-LOG-016',
        name: `${mock} (mock)`,
        systemName: mock,
        operations: [operation],
        fn: async (args) => {
          if (args.operation !== operation) {
            return { ok: false, message: `${mock} has no operation ${args.operation}` };
          }
          const adapter = mockRegistry[mock];
          if (!adapter) return { ok: false, message: `${mock} is not installed` };
          const answer = await adapter[method](args);
          return { ok: true, ...answer };
        },
      });
    }
    const r = Router();
    r.get('/methods', async (req, res, next) => {
      try { res.json(await shippingMethodsAsync()); } catch (err) { next(err); }
    });
    r.get('/pickup-points', async (req, res, next) => {
      try { res.json(await pickupPointsAsync()); } catch (err) { next(err); }
    });
    r.get('/shipments', async (req, res, next) => {
      try { res.json(await shipmentsAsync()); } catch (err) { next(err); }
    });
    r.post('/shipments', async (req, res, next) => {
      try {
        res.json(await createShipmentAsync({ orderNumber: req.body.orderNumber, carrier: req.body.carrier ?? null, actor: req.actorEmail ?? 'logistics' }));
      } catch (err) { next(err); }
    });
    r.post('/shipments/:trackingNumber/dispatch', async (req, res, next) => {
      try {
        res.json(await dispatchShipmentAsync({ trackingNumber: req.params.trackingNumber, actor: req.actorEmail ?? 'logistics' }));
      } catch (err) { next(err); }
    });
    r.post('/handover', async (req, res, next) => {
      try { res.json(await handoverAsync({ ...req.body, actor: req.actorEmail ?? 'agent' })); } catch (err) { next(err); }
    });
    // IC-LOG-06 read and write of the PRD-LOG-005 delivery-window cache, which PRD-SRC-018 reads
    r.get('/delivery-window/:productId', async (req, res, next) => {
      try {
        res.json({
          ok: true,
          window: await deliveryWindowAsync({
            productId: req.params.productId,
            district: req.query.district ?? null,
            storeId: req.storeId,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/delivery-window', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const { authorizeAsync } = await import('../../core/permissions.js');
        if (!await authorizeAsync('Configuration.ManageSettings', customer)
          && !await authorizeAsync('Logistics.Core.Shipments.CreateEditDelete', customer)) {
          return res.status(403).json({ denied: true, permission: 'Configuration.ManageSettings' });
        }
        const saved = await writeDeliveryWindowAsync({ ...req.body, storeId: req.storeId });
        return res.json({ ok: true, window: saved });
      } catch (err) { return next(err); }
    });
    r.get('/outlets', async (req, res, next) => {
      try {
        res.json({
          outlets: await outletsAsync({
            storeId: req.storeId, district: req.query.district ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    /* -- PRD-LOG-004 the coverage areas and serviceability ----------------------------- */
    const body = (req) => ({ ...req.body, storeId: req.storeId });
    r.get('/service-areas', async (req, res, next) => {
      try { res.json({ areas: await serviceAreasAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });
    r.post('/service-areas', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveServiceAreaAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/service-areas/for-address', async (req, res, next) => {
      try {
        res.json({
          area: await areaForAddressAsync({
            address: {
              countryId: req.query.countryId ?? null,
              stateProvinceId: req.query.stateProvinceId ?? null,
              county: req.query.county ?? req.query.district ?? null,
              postalCode: req.query.postalCode ?? null,
            },
            storeId: req.storeId,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/seller-coverage', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveSellerCoverageAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/seller-coverage/:vendorId', async (req, res, next) => {
      try { res.json({ coverage: await sellerCoverageAsync(req.params.vendorId) }); } catch (err) { next(err); }
    });
    r.post('/product-delivery-options', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveProductDeliveryOptionAsync({ ...req.body, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/product-delivery-options/:productId', async (req, res, next) => {
      try {
        res.json({ option: await productDeliveryOptionAsync(req.params.productId) });
      } catch (err) { next(err); }
    });
    r.post('/delivery-step', async (req, res, next) => {
      try { res.json(await deliveryStepAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/serviceable', async (req, res, next) => {
      try { res.json(await isServiceableAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/service-levels', async (req, res, next) => {
      try { res.json(await serviceLevelsForAsync(body(req))); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-003 the outlets -------------------------------------------------------- */
    r.get('/outlets/admin', async (req, res, next) => {
      try { res.json({ outlets: await allOutletsAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });
    r.post('/outlets', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveOutletAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/outlets/:id/extension', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveOutletExtensionAsync({
          ...body(req), pickupPointId: req.params.id, customer,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/outlets/:id/closures', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await addClosureAsync({ ...body(req), pickupPointId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/closures/:id/end', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await endClosureAsync({ ...body(req), closureId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/outlets/:id/warehouse', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await linkWarehouseAsync({
          ...body(req), pickupPointId: req.params.id, customer,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/outlets/for', async (req, res, next) => {
      try { res.json(await outletsForAsync(body(req))); } catch (err) { next(err); }
    });
    r.get('/outlets/:id/orders', async (req, res, next) => {
      try { res.json({ orders: await ordersForOutletAsync({ pickupPointId: req.params.id }) }); } catch (err) { next(err); }
    });
    r.post('/order-outlet', async (req, res, next) => {
      try { res.json(await recordOrderOutletAsync(body(req))); } catch (err) { next(err); }
    });
    r.get('/order-outlet/:orderId', async (req, res, next) => {
      try { res.json({ orderOutlet: await orderOutletAsync(req.params.orderId) }); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-005 the delivery standards and the estimate --------------------------- */
    r.get('/delivery-standards', async (req, res, next) => {
      try {
        res.json({
          standards: await deliveryStandardsAsync({ storeId: req.storeId }),
          serviceLevels: await serviceLevelsAsync({ storeId: req.storeId }),
        });
      } catch (err) { next(err); }
    });
    r.post('/delivery-standards', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveDeliveryStandardAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/service-levels/save', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveServiceLevelAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/estimate', async (req, res, next) => {
      try { res.json(await edtAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/order-promise', async (req, res, next) => {
      try { res.json(await storePromiseAsync(body(req))); } catch (err) { next(err); }
    });
    r.get('/order-promise/:orderId', async (req, res, next) => {
      try { res.json({ quote: await orderQuoteAsync(req.params.orderId) }); } catch (err) { next(err); }
    });
    r.post('/delivery-window-task', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const { authorizeAsync } = await import('../../core/permissions.js');
        if (!await authorizeAsync('Configuration.ManageShippingSettings', customer)) {
          return res.status(403).json({ denied: true, permission: 'Configuration.ManageShippingSettings' });
        }
        return res.json(await runDeliveryWindowTaskAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });

    /* -- PRD-LOG-002 the fee tables and the partner share ------------------------------ */
    r.get('/fee-tables', async (req, res, next) => {
      try {
        const tables = await feeTablesAsync({ storeId: req.storeId });
        const out = [];
        for (const table of tables) {
          // eslint-disable-next-line no-await-in-loop
          out.push({ ...table, components: await feeComponentsAsync(table.id) });
        }
        res.json({
          tables: out,
          partnerShareRules: await partnerShareRulesAsync({ storeId: req.storeId }),
          exceptions: await configurationExceptionsAsync({ storeId: req.storeId }),
          rateMethod: await activeRateMethodsAsync(req.storeId),
        });
      } catch (err) { next(err); }
    });
    r.post('/fee-tables', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveFeeTableAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/fee-tables/in-force', async (req, res, next) => {
      try {
        res.json({
          table: await tableInForceAsync({
            shippingMethodId: req.query.shippingMethodId,
            at: req.query.at ?? new Date(),
            storeId: req.storeId,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/quote-fee', async (req, res, next) => {
      try { res.json(await quoteFeeAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/tariff-rows', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await applyTariffRowsAsync({ ...body(req), customer }));
      } catch (err) { next(err); }
    });
    r.post('/partner-share-rules', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await savePartnerShareRuleAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/partner-share', async (req, res, next) => {
      try { res.json(await recordPartnerShareAsync(body(req))); } catch (err) { next(err); }
    });
    r.get('/shipments/:id/partner-share', async (req, res, next) => {
      try { res.json({ shares: await shipmentSharesAsync(req.params.id) }); } catch (err) { next(err); }
    });
    r.get('/configuration-exceptions', async (req, res, next) => {
      try {
        res.json({ exceptions: await configurationExceptionsAsync({ storeId: req.storeId }) });
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-001 the delivery step ------------------------------------------------- */
    r.post('/shipping-options', async (req, res, next) => {
      try { res.json(await shippingOptionsAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/order-quote', async (req, res, next) => {
      try { res.json(await storeChosenOptionAsync(body(req))); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-008 the allocation ---------------------------------------------------- */
    r.get('/tasks', async (req, res, next) => {
      try {
        res.json({
          tasks: await tasksAsync({
            storeId: req.storeId,
            status: req.query.status ?? null,
            orderId: req.query.orderId ?? null,
          }),
          steps: await enabledStepsAsync(req.storeId),
        });
      } catch (err) { next(err); }
    });
    r.post('/allocate', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await allocateOrderAsync({
          ...body(req), actor: customer?.email ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.post('/tasks/:id/override', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await overrideAllocationAsync({ ...body(req), taskId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/line-model', async (req, res, next) => {
      try { res.json(await modelForLineAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/route-line', async (req, res, next) => {
      try { res.json(await routeLineAsync(body(req))); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-009 the warehouse steps ----------------------------------------------- */
    r.post('/pick-list', async (req, res, next) => {
      try { res.json(await pickListAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/shelf-locations', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveShelfLocationAsync({ ...req.body, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    for (const [path, fn] of [
      ['start-pick', startPickAsync],
      ['confirm-pick', confirmPickAsync],
      ['confirm-pack', confirmPackAsync],
      ['stage', stageAsync],
      ['dispatch', dispatchAsync],
      ['ready-at-outlet', markReadyAtOutletAsync],
    ]) {
      r.post(`/tasks/:id/${path}`, async (req, res, next) => {
        try {
          const customer = await currentCustomerAsync(req.sessionId);
          const out = await fn({ ...body(req), taskId: req.params.id, customer });
          res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
        } catch (err) { next(err); }
      });
    }
    r.get('/manifest', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await manifestAsync({
          operatorId: req.query.operatorId ?? null,
          date: req.query.date ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.post('/seller-batch-lists', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await sellerBatchListsAsync({ ...body(req), customer }));
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-010 the shipments ----------------------------------------------------- */
    r.get('/orders/:orderId/unshipped', async (req, res, next) => {
      try { res.json(await unshippedItemsAsync({ orderId: req.params.orderId })); } catch (err) { next(err); }
    });
    r.post('/shipments/create', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await createShipmentForItemsAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/action', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await shipAsync({
          shipmentId: req.params.id, action: req.body?.action ?? 'Ship', customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/correct-date', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await correctShipmentDateAsync({
          ...body(req), shipmentId: req.params.id, customer,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/my-shipments/:orderNumber', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await shipmentsOfOrderAsync({ orderNumber: req.params.orderNumber, customer });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/shipments/:id/packing-slip', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await packingSlipAsync({ shipmentId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 404)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-012 the proof of delivery --------------------------------------------- */
    r.get('/proof-methods', async (req, res, next) => {
      try { res.json({ proofMethods: await proofMethodsAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });
    r.post('/proof-methods', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveProofMethodsAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/proof', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordProofAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/deliver', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await deliverWithProofAsync({
          shipmentId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/outlet-handover', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await handOverAtOutletAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/otp', async (req, res, next) => {
      try { res.json(await issueDeliveryOtpAsync({ shipmentId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/shipments/:id/otp/verify', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await verifyDeliveryOtpAsync({
          shipmentId: req.params.id, code: req.body?.code, actor: customer?.email ?? null, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/proof/:shipmentId', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await proofSummaryAsync({ shipmentId: req.params.shipmentId, customer }));
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-013 the delivery exceptions ------------------------------------------- */
    r.get('/exceptions', async (req, res, next) => {
      try {
        res.json({
          exceptions: await exceptionsAsync({ storeId: req.storeId, status: req.query.status ?? null }),
          reasonCodes: await reasonCodesAsync(req.storeId),
        });
      } catch (err) { next(err); }
    });
    r.post('/attempts/failed', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordFailedAttemptAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/exceptions/:id/reschedule', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await rescheduleAsync({ ...body(req), exceptionId: req.params.id, customer });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/exceptions/:id/return-to-sender', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await returnToSenderAsync({ exceptionId: req.params.id, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/incidents', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordIncidentAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/exceptions/:id/resolve', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await resolveExceptionAsync({ ...body(req), exceptionId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/escalation-task', async (req, res, next) => {
      try { res.json(await runEscalationTaskAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-014 the cash collected on delivery ------------------------------------ */
    r.get('/remittances', async (req, res, next) => {
      try {
        res.json({
          remittances: await remittancesAsync({ storeId: req.storeId, status: req.query.status ?? null }),
        });
      } catch (err) { next(err); }
    });
    r.post('/collected-cash', async (req, res, next) => {
      try { res.json(await recordCollectedCashAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/remittances/record', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordRemittanceAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/remittances/resolve', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await resolveRemittanceAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/remittances/import', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await importPartnerRemittanceAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-015 the addresses ----------------------------------------------------- */
    r.post('/addresses/validate', async (req, res, next) => {
      try { res.json(await validateAddressAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/addresses/coordinates', async (req, res, next) => {
      try { res.json(await saveCoordinatesAsync(body(req))); } catch (err) { next(err); }
    });
    r.get('/addresses/:addressId/coordinates', async (req, res, next) => {
      try { res.json({ geo: await coordinatesAsync(req.params.addressId) }); } catch (err) { next(err); }
    });
    r.post('/orders/:orderId/copy-coordinates', async (req, res, next) => {
      try {
        res.json(await copyCoordinatesToOrderAsync({
          orderId: req.params.orderId, addressId: req.body?.addressId ?? null, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/geocoding-jobs', async (req, res, next) => {
      try { res.json({ jobs: await geocodingJobsAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-020 the S10 identifiers ----------------------------------------------- */
    r.get('/s10-series', async (req, res, next) => {
      try { res.json({ series: await s10SeriesAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });
    r.post('/s10-series', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveS10SeriesAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/s10', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await nextS10Async({ ...body(req), actor: customer?.email ?? null });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/s10/validate', (req, res) => res.json(isValidS10(req.query.value)));
    r.post('/shipments/:id/references', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveReferenceAsync({
          ...body(req), shipmentId: req.params.id, actor: customer?.email ?? null,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/shipments/:id/references', async (req, res, next) => {
      try { res.json({ references: await referencesAsync(req.params.id) }); } catch (err) { next(err); }
    });
    r.get('/references/find', async (req, res, next) => {
      try {
        const out = await findByReferenceAsync({ value: req.query.value });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-007 the labels -------------------------------------------------------- */
    r.get('/shipments/:id/label', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await labelAsync({
          shipmentId: req.params.id,
          format: req.query.format ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/seller-labels', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await sellerLabelsAsync({ ...body(req), customer }));
      } catch (err) { next(err); }
    });
    r.post('/return-label', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await returnLabelAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/label-symbology', async (req, res, next) => {
      try { res.json(await symbologyAsync(req.storeId)); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-021 and the carrier adapters ------------------------------------------ */
    r.get('/carriers', async (req, res, next) => {
      try {
        const rows = await carriersAsync({ storeId: req.storeId });
        const out = [];
        for (const row of rows) {
          // eslint-disable-next-line no-await-in-loop
          const capability = await capabilityOfAsync(row.systemName);
          // PRD-LOG-019: the special-handling flags the carrier rule reads (BR-LOG-040)
          out.push({
            ...capability,
            isColdChain: row.isColdChain === true,
            hazardClasses: row.hazardClasses ?? [],
          });
        }
        res.json({ carriers: out, rules: await carrierRulesAsync({ storeId: req.storeId }) });
      } catch (err) { next(err); }
    });
    r.post('/carrier-rules', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveCarrierRuleAsync({ ...body(req), customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/assign-carrier', async (req, res, next) => {
      try {
        res.json(await assignCarrierAsync({ ...body(req), shipmentId: req.params.id }));
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/reassign-carrier', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await reassignCarrierAsync({ ...body(req), shipmentId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/book', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await bookCarrierAsync({ ...body(req), shipmentId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/bookings/:id/cancel', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await cancelBookingAsync({ ...body(req), bookingId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/bookings', async (req, res, next) => {
      try {
        res.json({
          bookings: await bookingsAsync({
            shipmentId: req.query.shipmentId ?? null, storeId: req.storeId,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/carrier-callback/:carrier', async (req, res, next) => {
      try {
        const out = await carrierCallbackAsync({
          carrierSystemName: req.params.carrier,
          credentials: req.headers['x-carrier-token'] ?? req.body?.credentials ?? null,
          events: req.body?.events ?? [],
          sourceIp: req.ip ?? null,
          storeId: req.storeId,
        });
        res.status(out.status ?? (out.ok ? 200 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/carrier-poll-task', async (req, res, next) => {
      try { res.json(await runCarrierPollTaskAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/shipments/:id/tracker', async (req, res, next) => {
      try { res.json(await shipmentTrackerAsync({ shipmentId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/shipments/:id/carrier-updates-unavailable', async (req, res, next) => {
      try {
        res.json(await markCarrierUpdatesUnavailableAsync({
          shipmentId: req.params.id, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/manual-milestone', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordManualMilestoneAsync({
          ...body(req), shipmentId: req.params.id, actor: customer?.email ?? null,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/partner-job-list/:carrier', async (req, res, next) => {
      try {
        res.json(await partnerJobListAsync({
          carrierSystemName: req.params.carrier, date: req.query.date ?? null, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/carrier-label', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await uploadCarrierLabelAsync({
          shipmentId: req.body?.shipmentId,
          fileName: req.body?.fileName,
          contentType: req.body?.contentType ?? null,
          bytes: Buffer.from(String(req.body?.base64 ?? ''), 'base64'),
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-017 the changes and the holding charge -------------------------------- */
    r.post('/orders/:orderId/address-change', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await requestAddressChangeAsync({
          ...body(req), orderId: req.params.orderId, customer,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/parcels/at-outlet', async (req, res, next) => {
      try { res.json(await parcelAtOutletAsync(body(req))); } catch (err) { next(err); }
    });
    r.get('/parcels', async (req, res, next) => {
      try {
        const parcels = await outletParcelsAsync({
          storeId: req.storeId, status: req.query.status ?? null,
        });
        // the charge is what has accrued by now, so the counter reads one figure (BR-LOG-111)
        const rows = [];
        for (const parcel of parcels) {
          // eslint-disable-next-line no-await-in-loop
          const due = await holdingChargeAsync({ shipmentId: parcel.shipmentId, storeId: req.storeId });
          rows.push({
            ...parcel,
            accrued: due.accrued ?? 0,
            chargeable: due.chargeable === true,
            daysAtOutlet: due.daysAtOutlet ?? null,
            message: due.message ?? null,
            termsStated: due.terms?.stated ?? null,
            label: due.label,
          });
        }
        res.json({ parcels: rows });
      } catch (err) { next(err); }
    });
    r.get('/shipments/:id/holding-charge', async (req, res, next) => {
      try {
        const out = await holdingChargeAsync({ shipmentId: req.params.id, storeId: req.storeId });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/holding-charge', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordHoldingChargeAsync({
          ...body(req), shipmentId: req.params.id, customer,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/shipments/:id/hand-over-check', async (req, res, next) => {
      try { res.json(await handOverCheckAsync({ shipmentId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/uncollected-task', async (req, res, next) => {
      try { res.json(await runUncollectedTaskAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-016 the cross-border shipping ----------------------------------------- */
    r.get('/declarations', async (req, res, next) => {
      try {
        res.json({ declarations: await declarationsAsync({ storeId: req.storeId }) });
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/declaration', async (req, res, next) => {
      try {
        const out = await draftDeclarationAsync({ shipmentId: req.params.id, storeId: req.storeId });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.post('/declarations/:id/submit', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await submitDeclarationAsync({
          declarationId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/shipments/:id/customs-gate', async (req, res, next) => {
      try { res.json(await customsGateAsync({ shipmentId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/ips-events', async (req, res, next) => {
      try { res.json(await submitIpsEventsAsync({ events: req.body?.events ?? [], storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/gms-exchange', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await runGmsExchangeAsync({ customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/orders/:orderId/duty', async (req, res, next) => {
      try { res.json(await dutyForOrderAsync({ orderId: req.params.orderId, storeId: req.storeId })); } catch (err) { next(err); }
    });

    /* -- PRD-LOG-019 the specialised logistics ----------------------------------------- */
    r.post('/eligible-carriers', async (req, res, next) => {
      try { res.json(await eligibleCarriersAsync(body(req))); } catch (err) { next(err); }
    });
    r.post('/carriers/:systemName/handling', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await setCarrierHandlingAsync({
          ...body(req), systemName: req.params.systemName, customer,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/shipments/:id/telemetry', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await telemetryReadingAsync({
          ...body(req), shipmentId: req.params.id, customer,
        }));
      } catch (err) { next(err); }
    });
    r.get('/shipments/:id/hazard-gate', async (req, res, next) => {
      try { res.json(await hazardDocumentGateAsync({ shipmentId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });


    /* -- PRD-LOG-011 the logistics tasks and the seller pickups ------------------------ */
    r.get('/logistics-tasks', async (req, res, next) => {
      try {
        res.json({
          tasks: await logisticsTasksAsync({
            storeId: req.storeId, status: req.query.status ?? null, type: req.query.type ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/logistics-tasks', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await createLegTasksAsync({ ...body(req), customer, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.post('/logistics-tasks/:id/schedule', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await scheduleTaskAsync({ ...body(req), taskId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/logistics-tasks/:id/not-done', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await taskNotDoneAsync({ ...body(req), taskId: req.params.id, customer });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/logistics-tasks/complete-on-event', async (req, res, next) => {
      try { res.json(await completeTaskOnEventAsync({ ...body(req), storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/seller-pickups', async (req, res, next) => {
      try {
        res.json({
          pickups: await sellerPickupsAsync({
            storeId: req.storeId,
            vendorId: req.query.vendorId ?? null,
            status: req.query.status ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/seller-pickups', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await scheduleSellerPickupAsync({ ...body(req), customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/seller-pickups/:id/collected', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recordSellerPickupAsync({
          ...body(req), pickupId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/seller-pickups/:id/missed', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await missSellerPickupAsync({
          ...body(req), pickupId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/seller-pickups/:id/reschedule', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await rescheduleSellerPickupAsync({
          ...body(req), pickupId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/shipments/:id/operational-stage', async (req, res, next) => {
      try {
        const shipment = await ctx.repository('Shipment').getByIdAsync(Number(req.params.id));
        res.json(await operationalStageAsync({ shipment, storeId: req.storeId }));
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-022 the drop-off at an outlet ----------------------------------------- */
    r.get('/drop-off-list', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const vendorId = req.query.vendorId ?? customer?.vendorId ?? null;
        if (!vendorId) { res.status(400).json({ ok: false, message: 'which seller?' }); return; }
        res.json(await dropOffListAsync({ vendorId, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.post('/drop-off/accept', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await acceptDropOffAsync({ ...body(req), customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/drop-off/attempts', async (req, res, next) => {
      try {
        res.json({
          attempts: await dropOffAttemptsAsync({
            storeId: req.storeId, outcome: req.query.outcome ?? null,
          }),
        });
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-023 the hub hand-over scans ------------------------------------------- */
    r.get('/hub-routes', async (req, res, next) => {
      try { res.json({ routes: await hubRoutesAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });
    r.post('/hub-routes', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveHubRouteAsync({ ...body(req), customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/hub-scans', async (req, res, next) => {
      try { res.json(await receiveHubScansAsync({ ...body(req), storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/hub-routes/:code/missed-scans', async (req, res, next) => {
      try {
        const out = await missedScanReviewAsync({ routeCode: req.params.code, storeId: req.storeId });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-024 the courier route list -------------------------------------------- */
    r.get('/route-lists', async (req, res, next) => {
      try {
        res.json({
          lists: await routeListsAsync({
            storeId: req.storeId,
            courierId: req.query.courierId ?? null,
            date: req.query.date ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/route-lists', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await createRouteListAsync({ ...body(req), customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/route-lists/:id', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await routeListAsync({ listId: req.params.id, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 404)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/route-lists/:id/start', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await startRoundAsync({ listId: req.params.id, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/route-items/:id/delivered', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await deliverRouteItemAsync({
          ...body(req), itemId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/route-items/:id/failed', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await failRouteItemAsync({
          ...body(req), itemId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-LOG-032 the own-fleet intake and PRD-LOG-018 the KPIs --------------------- */
    r.post('/proof-of-delivery/intake', async (req, res, next) => {
      try {
        const out = await submitPodAsync({ ...body(req), storeId: req.storeId });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/kpis', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await kpiDashboardAsync({
          from: req.query.from ?? null,
          to: req.query.to ?? null,
          serviceLevel: req.query.serviceLevel ?? null,
          carrier: req.query.carrier ?? null,
          area: req.query.area ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.get('/kpi-definitions', async (req, res, next) => {
      try { res.json({ definitions: await kpiDefinitionsAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });

    ctx.addRouter('/api/logistics', r);
    ctx.declare({
      built: true,
      owns: ['PRD-LOG-001', 'PRD-LOG-002', 'PRD-LOG-003', 'PRD-LOG-004', 'PRD-LOG-005', 'PRD-LOG-010', 'PRD-LOG-012'],
      note: 'the coverage areas and outlets (LOG-003, LOG-004), the estimate engine (LOG-005), the fee tables and the delivery step (LOG-001, LOG-002); the shipment and handover paths of LOG-010 and LOG-012 are built in their own batches',
    });
  },
});
