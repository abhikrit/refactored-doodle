// Product.EGV - e-Government and service catalogue (the e-Government pack).
//
// Spec: docs/prd/modules/PRD-EGV.md. 7 features, 57 acceptance criteria, all 7 held by FG-06 and
// T-MISS (and EGV-002 and EGV-007 also by WF-ENG): the prototype builds the PRD's Proposed option
// and labels it.
//
// EGV owns no override and no action filter (decision SINGLE-FILTER and OVR-REG): it is a
// provider to the CHK-003 cart host (IC-CHK-01), the ORD-010 shipment-guard host (IC-ORD-11), the
// SEC-002 download filter (IC-SEC-05) and the TRK-005 engine (IC-TRK-05), and it registers its
// upload context with ADM-008 (IC-ADM-08). It owns IC-EGV-01 and IC-EGV-02.

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { onStoreReset } from '../../core/repository.js';
import {
  saveServiceAsync, changeFeeAsync, setRequiredDocumentsAsync, requiredDocumentsAsync,
  setPublishedAsync, searchServicesAsync, servicePageAsync, serviceConfigAsync,
  assignWorkflowAsync, registerCartRule, adminServicesAsync, surfaceAsync, featureEnabledAsync,
  WF_HELD_LABEL,
} from './services/catalogue.js';
import {
  createApplicationsForOrderAsync, onOrderPaidAsync, onOrderCancelledAsync,
  runFeeReconciliationTaskAsync, uploadDocumentAsync, decideDocumentAsync,
  requestResubmissionAsync, approveAsync, rejectAsync, recordIssueAsync, applicationAsync,
  myApplicationsAsync, applicationQueueAsync, applicationsAsync, documentsAsync,
  applicationHistoryAsync, moduleEventsAsync, registerDownloadRule, registerShipmentGuardProvider, registerOrderKind,
  registerUploadContext, startCaseAsync, APPLICATION_STATE, DOCUMENT_STATE, UPLOAD_CONTEXT,
} from './services/applications.js';
import {
  freeSlotsAsync, bookAppointmentAsync, changeAppointmentAsync, runReminderTaskAsync,
  remindersAsync, checkInAsync, appointmentAsync,
} from './services/appointments.js';
import {
  deliveryOptionsAsync, handOverForDeliveryAsync, trackingAsync, markReadyForCollectionAsync,
  confirmDeliveryAsync,
} from './services/delivery.js';
import {
  registerAgencyConnectors, createRemittanceLineAsync, runFeeNotificationTaskAsync,
  feeNotificationsAsync, createBatchAsync, recordRemittanceAsync, recordConfirmationAsync,
  onRefundCompletedAsync, saveReportFormatAsync, reportFormatsAsync, remittanceReportAsync,
  linesAsync, batchesAsync, LINE_STATE, lockKeyFor,
} from './services/remittance.js';
import {
  createAgencyAsync, saveAgencyUserAsync, deactivateAgencyUserAsync, agencyUsersAsync,
  nativeProductEditAsync, agenciesAsync, registerIdentityConnectors, serviceReadinessAsync,
  verifyOrRegisterAsync, applyPriorityListAsync, ASSIGNABLE_ROLES, IDENTITY_RESULTS,
} from './services/agencies.js';
import { declareEgvKeys, registerEgvPackValidation, keyCatalogueAsync } from './services/keys.js';
import { ensureAgencyGrantsAsync, agencyRolePackAsync } from './services/role-pack.js';
import { registerEventCodes } from './services/notify.js';

let agencyGrantsApplied = false;

export default definePlugin({
  area: 'EGV',
  startupOrder: 3600,
  async install(ctx) {
    const mocks = ctx.mocks ?? {};

    // the hosts of other modules EGV plugs into
    registerCartRule();                 // IC-CHK-01, CHK-003 owns the cart
    registerDownloadRule();             // IC-SEC-05, SEC-002 owns the one download filter
    registerShipmentGuardProvider();    // IC-ORD-11, ORD-010 owns the shipment seam
    registerOrderKind();                // IC-TRK-05, TRK-005 decides what is sent
    await registerUploadContext();      // IC-ADM-08, ADM-008 owns the upload policy

    // the contracts EGV owns, behind mocks (P-3): no agency or identity system is named
    registerAgencyConnectors(mocks);    // IC-EGV-01
    registerIdentityConnectors(mocks);  // IC-EGV-02

    // PRD-EGV section 4: the native permissions the agency roles need are declared here and
    // mapped to them by the IAM-007 role pack (BR-IAM-053). An officer never receives
    // Catalog.ProductsCreateEditDelete, so the officer cannot edit a service natively
    // (AC-EGV-006-02-04), and an agency administrator never receives
    // Customers.CustomersCreateEditDelete.
    await ensureAgencyGrantsAsync();
    // the pack loader re-seeds after the plugins install, so the role pack is applied again on the
    // first EGV request as well as here
    onStoreReset(() => { agencyGrantsApplied = false; });

    // the key catalogue (BR-EGV-015) and the event codes (BR-EGV-016)
    declareEgvKeys();
    registerEgvPackValidation();
    registerEventCodes();

    // the consumers. BR-EGV-003 and L1 section 6.2 principle 8: a consumer only enqueues or
    // notifies, and its exception is swallowed, so a scheduled task repairs any miss.
    const consumer = (eventName, name, fn) => ctx.events.subscribe(eventName, {
      area: 'EGV', feature: 'PRD-EGV-002', name, fn,
    });
    consumer('OrderPlacedEvent', 'create the applications of an e-Government order', async (payload) => {
      await createApplicationsForOrderAsync({
        orderId: payload?.orderId ?? payload?.order?.id, storeId: payload?.storeId ?? 1,
      });
    });
    consumer('OrderPaidEvent', 'the fee is paid, so the application goes to review', async (payload) => {
      await onOrderPaidAsync({ orderId: payload?.orderId ?? payload?.order?.id, storeId: payload?.storeId ?? 1 });
    });
    consumer('OrderStatusChangedEvent', 'an order cancelled before the fee cancels the application', async (payload) => {
      if ((payload?.orderStatus ?? payload?.status) === 'Cancelled') {
        await onOrderCancelledAsync({ orderId: payload?.orderId ?? payload?.order?.id, storeId: payload?.storeId ?? 1 });
      }
    });
    consumer('OrderRefundedEvent', 'a refund reverses or recovers the remittance line', async (payload) => {
      for (const orderItemId of payload?.orderItemIds ?? [payload?.orderItemId].filter(Boolean)) {
        // eslint-disable-next-line no-await-in-loop
        await onRefundCompletedAsync({ orderItemId, amount: payload?.amount ?? null, storeId: payload?.storeId ?? 1 });
      }
    });
    consumer('ShipmentDeliveredEvent', 'a delivered document closes the application', async (payload) => {
      await confirmDeliveryAsync({
        shipmentId: payload?.shipmentId,
        identityCheck: payload?.identityCheck ?? null,
        customer: payload?.actor ?? null,
        storeId: payload?.storeId ?? 1,
      });
    });

    const r = Router();
    // BR-IAM-053: the role pack is applied before the first EGV request of a fresh store
    r.use(async (req, res, next) => {
      try {
        if (!agencyGrantsApplied) {
          await ensureAgencyGrantsAsync();
          agencyGrantsApplied = true;
        }
      } catch { /* a missing permission never takes the shop down */ }
      return next();
    });
    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };

    /* ------------------------------------------- PRD-EGV-001 the service catalogue -------- */
    r.get('/services', send((req) => searchServicesAsync({
      q: req.query.q ?? null,
      categoryId: req.query.categoryId ?? null,
      storeId: req.storeId,
    })));
    r.get('/services/admin', send((req) => adminServicesAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/services/:id', send((req) => servicePageAsync({ productId: Number(req.params.id), storeId: req.storeId })));
    r.get('/services/:id/documents', send((req) => requiredDocumentsAsync(Number(req.params.id))));
    r.get('/services/:id/config', send((req) => serviceConfigAsync(Number(req.params.id))));
    r.post('/services', send((req) => saveServiceAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/services/:id/fee', send((req) => changeFeeAsync({
      productId: Number(req.params.id), fee: req.body?.fee, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/services/:id/documents', send((req) => setRequiredDocumentsAsync({
      productId: Number(req.params.id), requiredDocuments: req.body?.requiredDocuments ?? [], customer: req.actor, storeId: req.storeId,
    })));
    r.post('/services/:id/published', send((req) => setPublishedAsync({
      productId: Number(req.params.id), published: req.body?.published, customer: req.actor,
    })));
    r.post('/services/:id/workflow', send((req) => assignWorkflowAsync({
      productId: Number(req.params.id), ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/surface', send((req) => surfaceAsync({ storeId: req.storeId, customer: req.actor })));
    r.get('/keys', send(() => keyCatalogueAsync()));

    /* ----------------------------------------------- PRD-EGV-002 the applications --------- */
    r.post('/applications/from-order', send((req) => createApplicationsForOrderAsync({
      orderId: req.body?.orderId, storeId: req.storeId,
    })));
    r.post('/applications/order-paid', send((req) => onOrderPaidAsync({
      orderId: req.body?.orderId, storeId: req.storeId,
    })));
    r.post('/applications/order-cancelled', send((req) => onOrderCancelledAsync({
      orderId: req.body?.orderId, storeId: req.storeId,
    })));
    r.post('/applications/reconcile-fees', send((req) => runFeeReconciliationTaskAsync({ storeId: req.storeId })));
    r.get('/applications/mine', send((req) => myApplicationsAsync({ customer: req.actor, storeId: req.storeId })));
    r.get('/applications/queue', send((req) => applicationQueueAsync({
      customer: req.actor, status: req.query.status ?? null, storeId: req.storeId,
    })));
    r.get('/applications/:id', send((req) => applicationAsync({
      applicationId: Number(req.params.id), customer: req.actor, storeId: req.storeId,
    })));
    r.get('/applications/:id/history', send((req) => applicationHistoryAsync(Number(req.params.id))));
    r.get('/applications/:id/documents', send((req) => documentsAsync(Number(req.params.id))));
    r.get('/module-events', send((req) => moduleEventsAsync(req.query.event ?? null)));
    r.post('/applications/:id/upload', send((req) => uploadDocumentAsync({
      applicationId: Number(req.params.id),
      productId: req.body?.productId ?? null,
      productAttributeMappingId: req.body?.productAttributeMappingId,
      fileName: req.body?.fileName,
      contentType: req.body?.contentType ?? null,
      bytes: Buffer.from(req.body?.contentBase64 ?? '', 'base64'),
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.post('/documents/:id/decide', send((req) => decideDocumentAsync({
      documentId: Number(req.params.id), decision: req.body?.decision, reason: req.body?.reason ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/applications/:id/request-resubmission', send((req) => requestResubmissionAsync({
      applicationId: Number(req.params.id), documentId: req.body?.documentId, reason: req.body?.reason, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/applications/:id/approve', send((req) => approveAsync({
      applicationId: Number(req.params.id), rowVersion: req.body?.rowVersion ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/applications/:id/reject', send((req) => rejectAsync({
      applicationId: Number(req.params.id), reason: req.body?.reason, rowVersion: req.body?.rowVersion ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/applications/:id/issue', send((req) => recordIssueAsync({
      applicationId: Number(req.params.id), issuedReference: req.body?.issuedReference, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/applications/:id/start-case', send((req) => startCaseAsync({ applicationId: Number(req.params.id) })));
    r.get('/states', send(() => ({
      application: APPLICATION_STATE, document: DOCUMENT_STATE, line: LINE_STATE, uploadContext: UPLOAD_CONTEXT, label: WF_HELD_LABEL,
    })));

    /* ------------------------------------------------- PRD-EGV-003 the appointments ------- */
    r.get('/appointments/slots', send((req) => freeSlotsAsync({
      productId: Number(req.query.productId), storeId: req.storeId,
    })));
    r.post('/appointments/book', send((req) => bookAppointmentAsync({
      applicationId: req.body?.applicationId, slotId: req.body?.slotId ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/appointments/change', send((req) => changeAppointmentAsync({
      applicationId: req.body?.applicationId, newSlotId: req.body?.newSlotId ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/appointments/check-in', send((req) => checkInAsync({
      applicationId: req.body?.applicationId, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/appointments/run-reminders', send((req) => runReminderTaskAsync({
      storeId: req.storeId, nowUtc: req.body?.nowUtc ?? null,
    })));
    r.get('/appointments/reminders', send(() => remindersAsync()));
    r.get('/appointments/:id', send((req) => appointmentAsync({
      applicationId: Number(req.params.id), customer: req.actor, storeId: req.storeId,
    })));

    /* ---------------------------------------------- PRD-EGV-004 document delivery --------- */
    r.get('/delivery/options', send((req) => deliveryOptionsAsync({
      productId: Number(req.query.productId), storeId: req.storeId,
    })));
    r.post('/delivery/hand-over', send((req) => handOverForDeliveryAsync({
      applicationId: req.body?.applicationId,
      trackingNumber: req.body?.trackingNumber ?? null,
      carrier: req.body?.carrier ?? null,
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.get('/delivery/tracking', send((req) => trackingAsync({
      applicationId: Number(req.query.applicationId), customer: req.actor, storeId: req.storeId,
    })));
    r.post('/delivery/ready-for-collection', send((req) => markReadyForCollectionAsync({
      shipmentId: req.body?.shipmentId, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/delivery/confirm', send((req) => confirmDeliveryAsync({
      shipmentId: req.body?.shipmentId, identityCheck: req.body?.identityCheck ?? null, customer: req.actor, storeId: req.storeId,
    })));

    /* ---------------------------------------------- PRD-EGV-005 fee collection ------------ */
    r.get('/remittance/lines', send((req) => linesAsync({
      vendorId: req.query.vendorId ?? null, status: req.query.status ?? null,
    })));
    r.get('/remittance/batches', send((req) => batchesAsync({ vendorId: req.query.vendorId ?? null })));
    r.post('/remittance/lines', send((req) => createRemittanceLineAsync({
      applicationId: req.body?.applicationId, storeId: req.storeId,
    })));
    r.post('/remittance/batches', send((req) => createBatchAsync({
      vendorId: req.body?.vendorId,
      periodFrom: req.body?.periodFrom ?? null,
      periodTo: req.body?.periodTo ?? null,
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.post('/remittance/batches/:id/remit', send((req) => recordRemittanceAsync({
      batchId: Number(req.params.id), paymentReference: req.body?.paymentReference, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/remittance/batches/:id/confirm', send((req) => recordConfirmationAsync({
      batchId: Number(req.params.id), source: req.body?.source ?? 'manual', signature: req.body?.signature ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/remittance/refund-completed', send((req) => onRefundCompletedAsync({
      orderItemId: req.body?.orderItemId, amount: req.body?.amount ?? null, storeId: req.storeId,
    })));
    r.post('/remittance/notifications/run', send((req) => runFeeNotificationTaskAsync({
      storeId: req.storeId, maxAttempts: req.body?.maxAttempts ?? null,
    })));
    r.get('/remittance/notifications', send(() => feeNotificationsAsync()));
    r.get('/remittance/formats', send(() => reportFormatsAsync()));
    r.post('/remittance/formats', send((req) => saveReportFormatAsync({ ...req.body, customer: req.actor })));
    r.get('/remittance/report', send((req) => remittanceReportAsync({
      vendorId: req.query.vendorId ?? null,
      periodFrom: req.query.periodFrom ?? null,
      periodTo: req.query.periodTo ?? null,
      send: req.query.send === 'true',
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.get('/remittance/lock', send((req) => ({
      lockKey: lockKeyFor(req.query.vendorId ?? '{VendorId}'), states: LINE_STATE,
    })));

    /* ---------------------------------------------- PRD-EGV-006 agency administration ----- */
    r.get('/agencies', send(() => agenciesAsync()));
    r.post('/agencies', send((req) => createAgencyAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/agencies/users', send((req) => agencyUsersAsync({ customer: req.actor, storeId: req.storeId })));
    r.post('/agencies/users', send((req) => saveAgencyUserAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/agencies/users/deactivate', send((req) => deactivateAgencyUserAsync({
      customerId: req.body?.customerId, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/agencies/roles', send(() => ({ assignableRoles: ASSIGNABLE_ROLES })));
    r.get('/agencies/native-product-edit', send((req) => nativeProductEditAsync({ customer: req.actor })));
    r.get('/agencies/role-pack', send(() => agencyRolePackAsync()));

    /* ---------------------------------------------- PRD-EGV-007 digital ID workflows ------ */
    r.get('/identity/readiness', send((req) => serviceReadinessAsync({
      productId: Number(req.query.productId), storeId: req.storeId,
    })));
    r.post('/identity/verify', send((req) => verifyOrRegisterAsync({
      applicationId: req.body?.applicationId,
      identityData: req.body?.identityData ?? {},
      systemName: req.body?.systemName ?? null,
      storeId: req.storeId,
    })));
    r.post('/identity/priority-list', send((req) => applyPriorityListAsync({
      services: req.body?.services ?? null, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/identity/results', send(() => ({ values: IDENTITY_RESULTS, valuesFrom: 'IC-IAM-02' })));

    ctx.addRouter('/api/egov', r);

    const egvFeatures = ['PRD-EGV-001', 'PRD-EGV-002', 'PRD-EGV-003', 'PRD-EGV-004', 'PRD-EGV-005', 'PRD-EGV-006', 'PRD-EGV-007'];
    ctx.declare({
      built: true,
      owns: egvFeatures,
      builtFeatures: egvFeatures,
      heldBy: ['FG-06', 'T-MISS', 'WF-ENG'],
      label: WF_HELD_LABEL,
      note: 'the e-Government service catalogue, applications with their documents and decisions, appointments on CAT-027 bookings, document delivery on the native shipment, fee collection and remittance to the agencies, agency administration and the digital ID workflows - every feature held by FG-06 and T-MISS, built as the PRD\'s Proposed option',
    });
  },
});
