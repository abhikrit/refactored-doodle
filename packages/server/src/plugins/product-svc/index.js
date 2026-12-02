// Product.SVC - Services commerce: the booking, delivery and completion of services, plus the
// electronically delivered goods of SVC-007.
//
// Spec: docs/prd/modules/PRD-SVC.md. 12 features, 89 acceptance criteria; 8 held by PO-REC-v8 and
// FG-06, so the prototype builds the PRD's Proposed option and labels it.
//
// SVC owns no override (OVR-REG): the rental availability check and the quote guard are providers
// to the one CHK-003 IShoppingCartService override (IC-CHK-01, BR-CHK-015), the download rule is a
// provider to the one SEC-002 filter (IC-SEC-05, SINGLE-FILTER) and the order kind is a provider
// to the TRK-005 engine (IC-TRK-05). Bookings and slot capacity are written only through
// IC-CAT-07 (BR-SVC-011); the stage set and its transitions come from ORD-002 through IC-ORD-10
// (BR-ORD-014); refunds are RET-005 triggers (IC-RET-04) and SVC never calls PAY-016. SVC owns
// IC-SVC-01 and IC-SVC-02.

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import {
  declareSvcKeys, registerSvcPackValidation, keyCatalogueAsync, notStatedInSource,
} from './services/keys.js';
import { registerEventCodes, SVC_EVENT_CODES } from './services/notify.js';
import {
  savePricingAsync, priceLineAsync, productPageAsync, quantityWarningAsync, requestQuoteAsync,
  registerQuoteGuard, quotedUnitPriceAsync, pricingAsync, featureEnabledAsync,
  PRICING_MODEL, TIME_UNIT,
} from './services/pricing.js';
import {
  saveResourceAsync, saveQualificationAsync, saveScheduleAsync, resourcesAsync,
  qualificationsAsync, schedulesAsync, eligibleResourcesAsync, generateSlotsAsync,
  regenerateAfterChangeAsync, runQualificationTaskAsync, registerAvailabilityContract,
  serviceProviderCheckAsync, RESOURCE_TYPE,
  RESOURCES_VIEW, RESOURCES_MANAGE, BOOKINGS_VIEW, BOOKINGS_MANAGE, POLICIES_MANAGE,
  VOUCHERS_REDEEM, REPORTS_VIEW,
} from './services/resources.js';
import {
  savePolicyAsync, policyInForceAsync, policiesAsync, cancellationQuoteAsync, rescheduleAsync,
  cancelByCustomerAsync, cancelByProviderAsync, recordCustomerNoShowAsync,
  confirmProviderNoShowAsync, storefrontCancelAsync, extensionAsync, POLICY_TYPE, OUTCOME,
} from './services/bookings.js';
import {
  savePaymentPlanAsync, planForServiceAsync, unitPriceForCartLineAsync,
  confirmStepPriceCheckAsync, openPlanAsync, recordDepositPaidAsync, startBalancePaymentAsync,
  recordBalancePaidAsync, runBalanceOverdueTaskAsync, settleDepositAsync, cancelUnpaidPlanAsync,
  outstandingAsync, plansAsync, planAsync, PLAN_TYPE, PLAN_STATE, PART,
} from './services/plans.js';
import {
  openStagesForOrderAsync, confirmLineAsync, startLineAsync, completeLineAsync, acceptLineAsync,
  runSignOffTaskAsync, reportNotDeliveredAsync, decideFailedAsync, decideReworkAsync,
  nativeStatusVersusStageAsync, returnOfferAsync, serviceLinesForOrderAsync, stagesAsync,
  stageAsync, stageSetAsync, registerOrderKind, serviceStageForLineAsync, moduleEventsAsync,
  moveStageAsync, STAGE, ALLOWED,
} from './services/stages.js';
import {
  locationStepAsync, shippingStepSkippedAsync, confirmLocationAsync, providerViewAsync,
  slotsForLocationAsync, saveAllowedTypesAsync, allowedTypesAsync, locationsAsync, LOCATION_TYPE,
} from './services/location.js';
import {
  downloadAllowedAsync, acceptUserAgreementAsync, recordDownloadAsync, activateDownloadAsync,
  attachLicenceAsync, licenceAllowedAsync, downloadablePageAsync, registerDownloadRule,
  ACTIVATION,
} from './services/downloads.js';
import {
  rentalPriceAsync, rentalDateWarnings, saveCapacityAsync, availabilityAsync, registerRentalCheck,
  holdRentalAsync, convertHoldAsync, releaseHoldAsync, runRentalHoldExpiryTaskAsync, holdsAsync,
  capacitiesAsync, totalUnitsAsync, HOLD_STATE,
} from './services/rental.js';
import {
  enqueueIssueAsync, runIssueTaskAsync, validateVoucherAsync, redeemVoucherAsync,
  registerVoucherContract, myVouchersAsync, runVoucherExpiryTaskAsync, cancelOnRefundAsync,
  vouchersAsync, redemptionsAsync, saveVoucherRuleAsync, voucherRuleAsync, jobsAsync,
  VOUCHER_STATE, validCodeFormat,
} from './services/vouchers.js';
import {
  saveReminderRuleAsync, reminderRuleAsync, runReminderTaskAsync, runFeedbackTaskAsync,
  remindersSentAsync, LOG_TYPE,
} from './services/reminders.js';
import {
  saveTargetsAsync, targetsForLineAsync, startClocksAsync, stopClockAsync, runSlaTaskAsync,
  promisedTimesAsync, clocksAsync, escalationsAsync, CLOCK_STATE, CLOCK_TYPE, START_POINT,
} from './services/sla.js';
import {
  bookingsReportAsync, utilisationReportAsync, completionReportAsync, slaReportAsync,
  noShowReportAsync,
} from './services/reports.js';

const SVC_FEATURES = [
  'PRD-SVC-001', 'PRD-SVC-002', 'PRD-SVC-003', 'PRD-SVC-004', 'PRD-SVC-005', 'PRD-SVC-006',
  'PRD-SVC-007', 'PRD-SVC-008', 'PRD-SVC-009', 'PRD-SVC-010', 'PRD-SVC-011', 'PRD-SVC-012',
];
const HELD = {
  'PRD-SVC-001': ['PO-REC-v8'],
  'PRD-SVC-003': ['FG-06', 'PO-REC-v8'],
  'PRD-SVC-004': ['FG-06', 'PO-REC-v8'],
  'PRD-SVC-006': ['PO-REC-v8'],
  'PRD-SVC-007': ['PO-REC-v8'],
  'PRD-SVC-009': ['PO-REC-v8'],
  'PRD-SVC-010': ['PO-REC-v8'],
  'PRD-SVC-012': ['FG-06', 'PO-REC-v8'],
};

export default definePlugin({
  area: 'SVC',
  startupOrder: 3600,
  async install(ctx) {
    /* ---------------------------------------- the hosts of other modules SVC plugs into -- */
    registerQuoteGuard();        // IC-CHK-01: a price-on-request service needs a quote
    registerRentalCheck();       // IC-CHK-01: a rental item must be free for every day
    registerDownloadRule();      // IC-SEC-05: SEC-002 owns the one download filter
    registerOrderKind();         // IC-TRK-05: TRK-005 decides what is sent

    /* ---------------------------------------- the contracts SVC owns --------------------- */
    registerAvailabilityContract({ serviceStageAsync: serviceStageForLineAsync }); // IC-SVC-01
    registerVoucherContract();   // IC-SVC-02

    /* ---------------------------------------- the key catalogue (BR-SVC-101) ------------- */
    declareSvcKeys();
    registerSvcPackValidation();

    /* ---------------------------------------- the event codes (BR-SVC-102) --------------- */
    registerEventCodes();

    /* ---------------------------------------- the consumers ------------------------------ */
    // L1 section 6.2 principle 8: a consumer only notifies or enqueues, and its exception is
    // swallowed, so every money-moving step runs in a service and a task repairs a miss.
    const consumer = (eventName, feature, name, fn) => ctx.events.subscribe(eventName, {
      area: 'SVC', feature, name, fn,
    });
    consumer('OrderPlacedEvent', 'PRD-SVC-005', 'open the service stages and the SLA clocks of a service order', async (payload) => {
      const orderId = payload?.orderId ?? payload?.order?.id;
      const storeId = payload?.storeId ?? 1;
      const opened = await openStagesForOrderAsync({ orderId, storeId });
      for (const record of opened.stages ?? []) {
        // eslint-disable-next-line no-await-in-loop
        await startClocksAsync({ orderItemId: record.orderItemId, storeId });
      }
    });
    consumer('OrderPaidEvent', 'PRD-SVC-009', 'enqueue the voucher issue and update the payment plan', async (payload) => {
      const orderId = payload?.orderId ?? payload?.order?.id;
      const storeId = payload?.storeId ?? 1;
      await enqueueIssueAsync({ orderId, storeId });
      const { repository } = await import('../../core/repository.js');
      const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(orderId));
      for (const item of items) {
        // eslint-disable-next-line no-await-in-loop
        const booking = await repository('Booking').getOneAsync((b) => Number(b.orderItemId ?? 0) === Number(item.id));
        if (!booking) continue;
        // eslint-disable-next-line no-await-in-loop
        const plan = await planAsync(booking.id);
        if (!plan) continue;
        if (plan.status === PLAN_STATE.DepositDue) {
          // eslint-disable-next-line no-await-in-loop
          await recordDepositPaidAsync({ bookingId: booking.id, orderId, storeId });
        } else if ([PLAN_STATE.BalanceDue, PLAN_STATE.BalanceOverdue].includes(plan.status)) {
          // eslint-disable-next-line no-await-in-loop
          await recordBalancePaidAsync({ bookingId: booking.id, orderId, storeId });
        }
      }
    });
    consumer('OrderStatusChangedEvent', 'PRD-SVC-004', 'a cancelled order releases the booking capacity', async (payload) => {
      if ((payload?.orderStatus ?? payload?.status) !== 'Cancelled') return;
      const orderId = payload?.orderId ?? payload?.order?.id;
      const storeId = payload?.storeId ?? 1;
      const { repository } = await import('../../core/repository.js');
      const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(orderId));
      for (const item of items) {
        // eslint-disable-next-line no-await-in-loop
        const booking = await repository('Booking').getOneAsync((b) => Number(b.orderItemId ?? 0) === Number(item.id));
        if (booking) {
          // eslint-disable-next-line no-await-in-loop
          await cancelUnpaidPlanAsync({ bookingId: booking.id, storeId });
        }
      }
    });
    consumer('OrderRefundedEvent', 'PRD-SVC-009', 'a refund cancels the unredeemed vouchers of the line', async (payload) => {
      await cancelOnRefundAsync({
        orderId: payload?.orderId ?? payload?.order?.id,
        orderItemId: payload?.orderItemId ?? null,
        storeId: payload?.storeId ?? 1,
      });
    });
    consumer('Service.StageChanged', 'PRD-SVC-011', 'a stage reached stops its SLA clock', async (payload) => {
      await stopClockAsync({
        orderItemId: payload?.orderItemId, stage: payload?.to, storeId: payload?.storeId ?? 1,
      });
    });

    const r = Router();
    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };

    /* ------------------------------------------- PRD-SVC-001 pricing models -------------- */
    r.get('/pricing', send((req) => pricingAsync({ productId: req.query.productId ?? null })));
    r.post('/pricing', send((req) => savePricingAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/product-page', send((req) => productPageAsync({ productId: Number(req.query.productId), storeId: req.storeId })));
    r.get('/price-line', send((req) => priceLineAsync({
      productId: Number(req.query.productId),
      slotStart: req.query.slotStart ?? null,
      slotEnd: req.query.slotEnd ?? null,
      quantity: req.query.quantity ?? 1,
      storeId: req.storeId,
    })));
    r.get('/quantity-warning', send((req) => quantityWarningAsync({
      productId: Number(req.query.productId), quantity: Number(req.query.quantity), storeId: req.storeId,
    })));
    r.post('/quote', send((req) => requestQuoteAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/quoted-price', send((req) => quotedUnitPriceAsync({
      quoteId: req.query.quoteId ?? null, productId: req.query.productId ?? null, storeId: req.storeId,
    })));

    /* ------------------------------------------- PRD-SVC-002 resources ------------------- */
    r.get('/resources', send((req) => resourcesAsync({
      vendorId: req.query.vendorId ?? req.actor?.vendorId ?? null,
      productId: req.query.productId ?? null,
    })));
    r.get('/resources/mine', send(async (req) => {
      const check = await serviceProviderCheckAsync(req.actor, req.storeId);
      if (check.ok !== true) return check;
      return { ok: true, resources: await resourcesAsync({ vendorId: check.vendorId }) };
    }));
    r.post('/resources', send((req) => saveResourceAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/resources/qualification', send((req) => saveQualificationAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/resources/:id/qualifications', send((req) => qualificationsAsync(req.params.id)));
    r.post('/resources/schedule', send(async (req) => {
      const saved = await saveScheduleAsync({ ...req.body, customer: req.actor, storeId: req.storeId });
      if (saved.ok !== true) return saved;
      const regenerated = await regenerateAfterChangeAsync({
        resourceId: req.body.resourceId, customer: req.actor, storeId: req.storeId,
      });
      return { ...saved, regenerated };
    }));
    r.get('/resources/:id/schedule', send((req) => schedulesAsync(req.params.id)));
    r.get('/resources/eligible', send((req) => eligibleResourcesAsync({
      productId: Number(req.query.productId),
      start: req.query.start ?? null,
      end: req.query.end ?? null,
      areaId: req.query.areaId ?? null,
      storeId: req.storeId,
    })));
    r.post('/resources/generate-slots', send((req) => generateSlotsAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/tasks/qualifications', send((req) => runQualificationTaskAsync({ storeId: req.storeId })));

    /* ------------------------------------------- PRD-SVC-003 changes and no-shows -------- */
    r.get('/policies', send((req) => policiesAsync({
      productId: req.query.productId ?? null, type: req.query.type ?? null,
    })));
    r.post('/policies', send((req) => savePolicyAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/policies/in-force', send((req) => policyInForceAsync({
      productId: req.query.productId ?? null, type: req.query.type, at: req.query.at ?? null, storeId: req.storeId,
    })));
    r.get('/bookings/:id/cancellation-quote', send((req) => cancellationQuoteAsync({
      bookingId: req.params.id, at: req.query.at ?? null, storeId: req.storeId,
    })));
    r.get('/bookings/:id/extension', send((req) => extensionAsync(req.params.id)));
    r.post('/bookings/reschedule', send((req) => rescheduleAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/bookings/cancel', send((req) => cancelByCustomerAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/bookings/cancel-by-provider', send((req) => cancelByProviderAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/bookings/no-show-customer', send((req) => recordCustomerNoShowAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/bookings/no-show-provider', send((req) => confirmProviderNoShowAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/orders/:id/storefront-cancel', send((req) => storefrontCancelAsync({
      orderId: req.params.id, confirmed: req.body?.confirmed === true, customer: req.actor, storeId: req.storeId,
    })));

    /* ------------------------------------------- PRD-SVC-004 deposits ------------------- */
    r.post('/plans/policy', send((req) => savePaymentPlanAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/plans/for-service', send((req) => planForServiceAsync({
      productId: Number(req.query.productId), storeId: req.storeId,
    })));
    r.get('/plans', send((req) => plansAsync({
      bookingId: req.query.bookingId ?? null, status: req.query.status ?? null,
    })));
    r.post('/plans/open', send((req) => openPlanAsync({ ...req.body, storeId: req.storeId })));
    r.post('/plans/cart-price', send((req) => unitPriceForCartLineAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/plans/confirm-check', send((req) => confirmStepPriceCheckAsync({
      cartItemIds: req.body?.cartItemIds ?? [],
      customerId: req.actor?.id ?? null,
      sessionId: req.sessionId,
      storeId: req.storeId,
    })));
    r.post('/plans/pay-balance', send((req) => startBalancePaymentAsync({
      bookingId: req.body?.bookingId, customer: req.actor, sessionId: req.sessionId, storeId: req.storeId,
    })));
    r.post('/plans/balance-paid', send((req) => recordBalancePaidAsync({ ...req.body, storeId: req.storeId })));
    r.post('/plans/settle-deposit', send((req) => settleDepositAsync({ ...req.body, storeId: req.storeId })));
    r.post('/tasks/balance-overdue', send((req) => runBalanceOverdueTaskAsync({ storeId: req.storeId })));
    r.get('/plans/outstanding', send((req) => outstandingAsync({ storeId: req.storeId })));

    /* ------------------------------------------- PRD-SVC-005 lifecycle ------------------ */
    r.get('/stages', send((req) => stagesAsync({
      orderId: req.query.orderId ?? null,
      stage: req.query.stage ?? null,
      vendorId: req.query.vendorId ?? req.actor?.vendorId ?? null,
    })));
    r.get('/stages/set', send((req) => stageSetAsync({ productId: req.query.productId ?? null, storeId: req.storeId })));
    r.get('/stages/:orderItemId', send((req) => stageAsync(req.params.orderItemId)));
    r.post('/orders/:id/open-stages', send((req) => openStagesForOrderAsync({ orderId: req.params.id, storeId: req.storeId })));
    r.post('/stages/confirm', send((req) => confirmLineAsync({
      orderItemId: req.body?.orderItemId,
      scheduledForUtc: req.body?.scheduledForUtc ?? null,
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.post('/stages/start', send((req) => startLineAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/stages/complete', send((req) => completeLineAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/stages/accept', send((req) => acceptLineAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/stages/not-delivered', send((req) => reportNotDeliveredAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/stages/failed', send((req) => decideFailedAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/stages/rework', send((req) => decideReworkAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/tasks/sign-off', send((req) => runSignOffTaskAsync({ storeId: req.storeId })));
    r.get('/orders/:id/native-versus-stage', send((req) => nativeStatusVersusStageAsync({ orderId: req.params.id, storeId: req.storeId })));
    r.get('/orders/:id/service-lines', send((req) => serviceLinesForOrderAsync({
      orderId: req.params.id, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/return-offer', send((req) => returnOfferAsync({ orderItemId: Number(req.query.orderItemId), storeId: req.storeId })));
    r.get('/events', send((req) => moduleEventsAsync({ name: req.query.name ?? null })));

    /* ------------------------------------------- PRD-SVC-006 location ------------------- */
    r.get('/location/step', send((req) => locationStepAsync({ productId: Number(req.query.productId), storeId: req.storeId })));
    r.get('/location/allowed-types', send((req) => allowedTypesAsync({ productId: Number(req.query.productId), storeId: req.storeId })));
    r.post('/location/allowed-types', send((req) => saveAllowedTypesAsync({ ...req.body, storeId: req.storeId })));
    r.get('/location/shipping-step', send((req) => shippingStepSkippedAsync({
      customerId: req.actor?.id ?? null, sessionId: req.sessionId, storeId: req.storeId,
    })));
    r.post('/location/confirm', send((req) => confirmLocationAsync({ ...req.body, storeId: req.storeId })));
    r.get('/location/:bookingId/provider-view', send((req) => providerViewAsync({ bookingId: req.params.bookingId })));
    r.get('/location/slots', send((req) => slotsForLocationAsync({
      productId: Number(req.query.productId),
      areaId: req.query.areaId ?? null,
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      storeId: req.storeId,
    })));
    r.get('/locations', send((req) => locationsAsync({ bookingId: req.query.bookingId ?? null })));

    /* ------------------------------------------- PRD-SVC-007 downloads ----------------- */
    r.get('/downloads/allowed', send((req) => downloadAllowedAsync({
      orderItemId: Number(req.query.orderItemId),
      requesterCustomerId: req.actor?.id ?? null,
      storeId: req.storeId,
    })));
    r.post('/downloads/agreement', send((req) => acceptUserAgreementAsync({ ...req.body, customer: req.actor })));
    r.post('/downloads/record', send((req) => recordDownloadAsync({
      orderItemId: req.body?.orderItemId, requesterCustomerId: req.actor?.id ?? null, storeId: req.storeId,
    })));
    r.post('/downloads/activate', send((req) => activateDownloadAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/downloads/licence', send((req) => attachLicenceAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/downloads/licence-allowed', send((req) => licenceAllowedAsync({
      orderItemId: Number(req.query.orderItemId), requesterCustomerId: req.actor?.id ?? null, storeId: req.storeId,
    })));
    r.get('/downloads/mine', send((req) => downloadablePageAsync({ customer: req.actor, storeId: req.storeId })));

    /* ------------------------------------------- PRD-SVC-008 rental ------------------- */
    r.get('/rental/price', send((req) => rentalPriceAsync({
      productId: Number(req.query.productId),
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      storeId: req.storeId,
    })));
    r.get('/rental/date-warnings', send((req) => rentalDateWarnings({
      startDate: req.query.startDate ?? null, endDate: req.query.endDate ?? null,
    })));
    r.post('/rental/capacity', send((req) => saveCapacityAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/rental/capacities', send((req) => capacitiesAsync({ vendorId: req.query.vendorId ?? req.actor?.vendorId ?? null })));
    r.get('/rental/availability', send((req) => availabilityAsync({
      productId: Number(req.query.productId),
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      excludeCustomerId: req.actor?.id ?? null,
      storeId: req.storeId,
    })));
    r.post('/rental/hold', send((req) => holdRentalAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/rental/hold/convert', send((req) => convertHoldAsync({ ...req.body })));
    r.post('/rental/hold/release', send((req) => releaseHoldAsync({ ...req.body })));
    r.post('/tasks/rental-holds', send((req) => runRentalHoldExpiryTaskAsync({ storeId: req.storeId })));
    r.get('/rental/holds', send((req) => holdsAsync({
      productId: req.query.productId ?? null, status: req.query.status ?? null,
    })));

    /* ------------------------------------------- PRD-SVC-009 vouchers ----------------- */
    r.post('/vouchers/rule', send((req) => saveVoucherRuleAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/vouchers/rule', send((req) => voucherRuleAsync({ productId: Number(req.query.productId), storeId: req.storeId })));
    r.post('/vouchers/enqueue-issue', send((req) => enqueueIssueAsync({ orderId: req.body?.orderId, storeId: req.storeId })));
    r.post('/tasks/voucher-issue', send((req) => runIssueTaskAsync({ storeId: req.storeId })));
    r.post('/vouchers/validate', send((req) => validateVoucherAsync({
      code: req.body?.code, customer: req.actor, outlet: req.body?.outlet ?? null, storeId: req.storeId,
    })));
    r.post('/vouchers/redeem', send((req) => redeemVoucherAsync({
      code: req.body?.code, customer: req.actor, outlet: req.body?.outlet ?? null, storeId: req.storeId,
    })));
    r.get('/vouchers/mine', send((req) => myVouchersAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/vouchers', send((req) => vouchersAsync({
      vendorId: req.query.vendorId ?? req.actor?.vendorId ?? null, status: req.query.status ?? null,
    })));
    r.get('/vouchers/redemptions', send((req) => redemptionsAsync({ voucherId: req.query.voucherId ?? null })));
    r.post('/tasks/voucher-expiry', send((req) => runVoucherExpiryTaskAsync({ storeId: req.storeId })));
    r.get('/jobs', send((req) => jobsAsync(req.query.kind ?? null)));

    /* ------------------------------------------- PRD-SVC-010 reminders --------------- */
    r.post('/reminders/rule', send((req) => saveReminderRuleAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/reminders/rule', send((req) => reminderRuleAsync({ productId: Number(req.query.productId), storeId: req.storeId })));
    r.post('/tasks/reminders', send((req) => runReminderTaskAsync({ storeId: req.storeId })));
    r.post('/tasks/feedback', send((req) => runFeedbackTaskAsync({ storeId: req.storeId })));
    r.get('/reminders/sent', send((req) => remindersSentAsync({
      bookingId: req.query.bookingId ?? null, type: req.query.type ?? null,
    })));

    /* ------------------------------------------- PRD-SVC-011 service levels --------- */
    r.post('/sla/targets', send((req) => saveTargetsAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/sla/targets', send((req) => targetsForLineAsync({
      orderItemId: Number(req.query.orderItemId), storeId: req.storeId,
    })));
    r.post('/sla/start', send((req) => startClocksAsync({ orderItemId: req.body?.orderItemId, storeId: req.storeId })));
    r.get('/sla/clocks', send((req) => clocksAsync({
      orderItemId: req.query.orderItemId ?? null, status: req.query.status ?? null,
    })));
    r.get('/sla/escalations', send((req) => escalationsAsync({ clockId: req.query.clockId ?? null })));
    r.post('/tasks/sla', send((req) => runSlaTaskAsync({ storeId: req.storeId })));
    r.get('/sla/promised', send((req) => promisedTimesAsync({
      productId: req.query.productId ?? null,
      orderItemId: req.query.orderItemId ?? null,
      storeId: req.storeId,
    })));

    /* ------------------------------------------- PRD-SVC-012 reports --------------- */
    r.get('/reports/bookings', send((req) => bookingsReportAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/reports/utilisation', send((req) => utilisationReportAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/reports/completion', send((req) => completionReportAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/reports/sla', send((req) => slaReportAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/reports/no-shows', send((req) => noShowReportAsync({
      from: req.query.from ?? null, to: req.query.to ?? null, customer: req.actor, storeId: req.storeId,
    })));

    /* ------------------------------------------- the module's own facts -------------- */
    r.get('/keys', send(() => keyCatalogueAsync()));
    r.get('/states', send(() => ({
      ok: true,
      'SM-SVC-01': { stages: Object.values(STAGE), allowed: ALLOWED },
      'SM-SVC-02': { outcomes: Object.values(OUTCOME) },
      'SM-SVC-03': { states: Object.values(PLAN_STATE), plans: Object.values(PLAN_TYPE) },
      'SM-SVC-04': { states: Object.values(VOUCHER_STATE) },
      'SM-SVC-05': { states: Object.values(CLOCK_STATE), types: Object.values(CLOCK_TYPE) },
      'SM-SVC-06': { states: Object.values(HOLD_STATE) },
      pricingModels: Object.values(PRICING_MODEL),
      timeUnits: Object.values(TIME_UNIT),
      resourceTypes: Object.values(RESOURCE_TYPE),
      locationTypes: Object.values(LOCATION_TYPE),
      policyTypes: Object.values(POLICY_TYPE),
      parts: Object.values(PART),
      activation: Object.values(ACTIVATION),
      startPoints: Object.values(START_POINT),
      eventCodes: SVC_EVENT_CODES.map((e) => e.code),
      notStatedInSource: notStatedInSource(),
    })));

    ctx.addRouter('/api/services', r);

    ctx.declare({
      built: true,
      owns: SVC_FEATURES,
      builtFeatures: SVC_FEATURES,
      heldBy: ['PO-REC-v8', 'FG-06'],
      heldFeatures: HELD,
      label: 'Prototype default - decision PO-REC-v8 pending',
      note: 'services sold the way services are delivered: pricing by time or unit or on request, resources with qualifications and hours that decide which slots exist, reschedules and no-shows under a versioned policy, deposits and balances as separate orders, a line lifecycle with customer sign-off, the place a service happens, native downloads, rental availability, vouchers with a check character, reminders and feedback, SLA clocks with escalation, and five reports',
    });
  },
});
