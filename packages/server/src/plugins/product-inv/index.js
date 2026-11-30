// Product.INV - Inventory and warehouses
// Spec: docs/prd/modules/PRD-INV.md (wave 2 Catalogue)
// 13 features, 110 acceptance criteria, 1 held by an open decision.
//
// Session 0 scaffold: the plugin installs, declares what it owns and reports its features and
// screens to the host. Behaviour is built in the per-module sessions (handoff section 5.3).

import { definePlugin } from '../../core/plugin-host.js';
import { registerWarehouseContract, warehousesAsync } from './services/warehouses.js';

export default definePlugin({
  area: 'INV',
  startupOrder: 3100,
  async install(ctx) {
    // IC-INV-05 (PRD-INV-002): the read-only warehouse register PRD-SRC-004 and PRD-LOG ask for.
    // The INV features themselves are built in the INV session.
    registerWarehouseContract();
    const r = (await import('express')).Router();
    r.get('/warehouses', async (req, res, next) => {
      try { res.json({ warehouses: await warehousesAsync({ storeId: req.storeId }) }); } catch (err) { next(err); }
    });
    ctx.addRouter('/api/inventory', r);
    ctx.declare({
      built: false,
      note: 'scaffold plus the IC-INV-05 warehouse register other modules read - built in wave 2 (Catalogue)',
      features: ctx.features.length,
      screens: ctx.screens.length,
    });
  },
});
