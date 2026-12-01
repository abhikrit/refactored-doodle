// Product.LOG - Shipping, logistics and fulfilment
// Spec: docs/prd/modules/PRD-LOG.md (wave 4 Fulfil)
// LOG-002 owns the fee engine (the active shipping rate method); LOG-012 owns the handover step,
// which calls CHK-012 for the pickup code (IC-CHK-09). LOG-011/022/023/024/032 are held by FG-06.

import { Router } from 'express';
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
    // IC-LOG-07 GetOperationalStage (BR-LOG-170): LOG supplies the stage of an open shipment.
    // The ADM-007 operations console reads it and derives no stage of its own (AC-ADM-007-02-01).
    ctx.providers.registerProvider('IC-LOG-07', {
      name: 'shipment operational stage',
      area: 'LOG',
      feature: 'PRD-LOG-011',
      fn: async ({ shipment }) => {
        if (!shipment || shipment.deliveredDateUtc) return { stage: null };
        if (shipment.shippedDateUtc) return { stage: 'OutForLastMile' };
        if (shipment.readyForPickupDateUtc) return { stage: 'AwaitingDispatch' };
        return { stage: 'AwaitingSorting' };
      },
    });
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

    ctx.addRouter('/api/logistics', r);
    ctx.declare({
      built: true,
      owns: ['PRD-LOG-001', 'PRD-LOG-002', 'PRD-LOG-003', 'PRD-LOG-004', 'PRD-LOG-005', 'PRD-LOG-010', 'PRD-LOG-012'],
      note: 'the coverage areas and outlets (LOG-003, LOG-004), the estimate engine (LOG-005), the fee tables and the delivery step (LOG-001, LOG-002); the shipment and handover paths of LOG-010 and LOG-012 are built in their own batches',
    });
  },
});
