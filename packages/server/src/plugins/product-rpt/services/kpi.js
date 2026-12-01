// PRD-RPT-002 KPI framework and executive dashboards (held by PAID-STUB: the BI platform is a
// licensed external system the source does not name, KG-17, so it is a mock behind IC-RPT-03).
//
// BR-RPT-010: every KPI shown in the BI platform comes from ONE active KPI catalogue definition
// (code, formula, unit); a change creates a new version with an effective date; the same definition
// is used by every dashboard (RPT-002, RPT-010 and the LOG-018 dashboard).
// BR-RPT-012: a dashboard that groups by financial period takes its boundaries from the PLT-012
// fiscal-calendar service where PLT-012 is delivered; until then calendar periods are used and the
// report says so.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { dataDictionaryAsync, denied } from './extracts.js';

const now = () => new Date().toISOString();
const kpiRepo = () => repository('KpiDefinition');
const valueRepo = () => repository('KpiValue');
const orderRepo = () => repository('Order');
const customerRepo = () => repository('Customer');
const vendorRepo = () => repository('Vendor');

export const KPI_MANAGE = 'Analytics.Core.KpiCatalogue.CreateEditDelete';
export const HELD_LABEL = 'Prototype default - decision PAID-STUB pending';

/** SM-RPT-03. */
export const KPI_STATE = {
  Draft: 'Draft', Active: 'Active', Superseded: 'Superseded', Retired: 'Retired',
};

/* ======================================================= the catalogue ================= */

export const kpisAsync = ({ status = null, owner = null } = {}) => kpiRepo()
  .getAllAsync((k) => (status === null || k.status === status)
    && (owner === null || k.owner === owner));

/** The fields a formula may use: the data dictionary, nothing else. */
async function formulaFieldsAsync() {
  const dictionary = await dataDictionaryAsync({});
  return new Set((dictionary.fields ?? []).map((f) => f.name));
}

const FORMULA_TOKENS = /[A-Za-z_][A-Za-z0-9_.]*/g;
const FUNCTIONS = new Set(['sum', 'count', 'avg', 'min', 'max', 'distinct', 'nullif']);

/**
 * AC-RPT-002-02-02: a KPI is stored as Draft and checked against the data dictionary; an unknown
 * field is refused with Rpt.KpiFormulaInvalid.
 */
export async function saveKpiAsync({
  kpiId = null, code, name, description = null, formula, unit, owner,
  target = null, dimensions = [], effectiveFromUtc = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(KPI_MANAGE, customer)) return denied(KPI_MANAGE);
  if (!code || !name || !formula || !unit || !owner) {
    return { ok: false, message: 'a KPI has a code, a name, a formula, a unit and an owner' };
  }
  const known = await formulaFieldsAsync();
  const used = [...String(formula).matchAll(FORMULA_TOKENS)].map((m) => m[0]);
  const unknown = used.filter((token) => !FUNCTIONS.has(token.toLowerCase()) && !known.has(token));
  if (unknown.length > 0) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Rpt.KpiFormulaInvalid',
      message: resource('Rpt.KpiFormulaInvalid'),
      unknownFields: unknown,
      checkedAgainst: 'the RPT-003 data dictionary',
      nothingSaved: true,
    };
  }
  const existing = kpiId === null ? null : await kpiRepo().getByIdAsync(Number(kpiId));
  const siblings = await kpiRepo().getAllAsync((k) => k.code === code);
  const saved = await kpiRepo().insertAsync({
    code,
    name,
    description,
    formula,
    unit,
    owner,
    target,
    dimensions,
    version: siblings.length + 1,
    status: KPI_STATE.Draft,
    effectiveFromUtc: effectiveFromUtc ? new Date(effectiveFromUtc).toISOString() : now(),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    kpi: saved,
    status: KPI_STATE.Draft,
    stateModel: 'SM-RPT-03',
    version: saved.version,
    rule: 'BR-RPT-010',
  };
}

/**
 * SM-RPT-03: activation exports the definition to the BI platform through IC-RPT-03 and is audited
 * (AUD-RPT-003). AC-RPT-002-02-03: the previous active version becomes Superseded and stays for
 * earlier periods.
 */
export async function activateKpiAsync({ kpiId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(KPI_MANAGE, customer)) return denied(KPI_MANAGE);
  const kpi = await kpiRepo().getByIdAsync(Number(kpiId));
  if (!kpi) return { ok: false, message: 'no such KPI' };
  if (kpi.status !== KPI_STATE.Draft) {
    return {
      ok: false, refused: true, from: kpi.status, stateModel: 'SM-RPT-03', nothingChanged: true,
    };
  }
  const previous = await kpiRepo().getOneAsync((k) => k.code === kpi.code
    && k.status === KPI_STATE.Active);
  if (previous) {
    await kpiRepo().updateAsync({
      ...previous, status: KPI_STATE.Superseded, supersededOnUtc: now(), supersededBy: kpi.id,
    });
  }
  const saved = await kpiRepo().updateAsync({
    ...kpi, status: KPI_STATE.Active, activatedOnUtc: now(),
  });
  const exported = await exportCatalogueAsync({ storeId });
  await auditAsync({
    event: 'AUD-RPT-003',
    area: 'RPT',
    feature: 'PRD-RPT-002',
    entity: 'KpiDefinition',
    entityId: saved.id,
    storeId,
    before: previous ? { version: previous.version, formula: previous.formula, status: KPI_STATE.Active } : null,
    after: {
      version: saved.version, formula: saved.formula, status: KPI_STATE.Active, effectiveFromUtc: saved.effectiveFromUtc,
    },
  });
  return {
    ok: true,
    kpi: saved,
    supersededVersion: previous?.version ?? null,
    previousKeptForEarlierPeriods: previous !== null && previous !== undefined,
    exported,
    contract: 'IC-RPT-03',
    noCodeChange: true,
    rule: 'BR-RPT-010',
  };
}

export async function retireKpiAsync({ kpiId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(KPI_MANAGE, customer)) return denied(KPI_MANAGE);
  const kpi = await kpiRepo().getByIdAsync(Number(kpiId));
  if (!kpi) return { ok: false, message: 'no such KPI' };
  if (kpi.status !== KPI_STATE.Active) {
    return {
      ok: false, refused: true, from: kpi.status, stateModel: 'SM-RPT-03', nothingChanged: true,
    };
  }
  const saved = await kpiRepo().updateAsync({ ...kpi, status: KPI_STATE.Retired, retiredOnUtc: now() });
  return {
    ok: true, kpi: saved, removedFromNewDashboards: true, stateModel: 'SM-RPT-03',
  };
}

/**
 * The end of a moment given as a date or a timestamp. A report's period end is usually a date, and
 * a date on its own is midnight, which would put anything created later that day out of force; the
 * whole of the last day belongs to the period.
 */
export function endOfMoment(at) {
  if (!at) return new Date();
  const text = String(at);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T23:59:59.999Z`) : new Date(text);
}

/** The version of a KPI that governs a period: the active one, else the superseded one in force. */
export async function kpiInForceAsync({ code, at = null }) {
  const when = endOfMoment(at);
  const rows = (await kpiRepo().getAllAsync((k) => k.code === code
    && new Date(k.effectiveFromUtc) <= when
    && [KPI_STATE.Active, KPI_STATE.Superseded].includes(k.status)))
    .sort((a, b) => new Date(b.effectiveFromUtc) - new Date(a.effectiveFromUtc));
  return rows[0] ?? null;
}

/** IC-RPT-03: the active definitions, in the format of the chosen BI platform (not stated). */
export async function exportCatalogueAsync({ storeId = 1 } = {}) {
  const active = await kpisAsync({ status: KPI_STATE.Active });
  const [bi] = providers('IC-RPT-03');
  if (!bi?.fn) {
    return {
      ok: false,
      message: 'no BI platform is connected, so the catalogue was not exported',
      definitions: active.length,
    };
  }
  const answer = await bi.fn({
    operation: 'ImportKpiCatalogue',
    definitions: active.map((k) => ({
      code: k.code, name: k.name, formula: k.formula, unit: k.unit, owner: k.owner, target: k.target, dimensions: k.dimensions, version: k.version,
    })),
    storeId,
  });
  return {
    ok: answer?.ok === true,
    definitions: active.length,
    payloadFormat: answer?.format ?? 'the format of the chosen BI platform (not stated in source)',
    contract: 'IC-RPT-03',
  };
}

/**
 * AC-RPT-002-02-01 (LOG-018): the logistics KPI definitions of BR-LOG-120 are loaded into the
 * catalogue as Draft entries owned by LOG-018 when the logistics pack is applied, and once
 * activated they are the only definitions RPT-010 and the LOG-018 dashboard use.
 */
export async function loadLogisticsKpisAsync({ customer = null, storeId = 1 }) {
  if (!await authorizeAsync(KPI_MANAGE, customer)) return denied(KPI_MANAGE);
  // PRD-LOG-018 writes its BR-LOG-120 definitions as Draft rows owned by itself and hands them to
  // whichever module hosts the catalogue; the source names no contract id for that, so RPT adopts
  // the rows LOG-018 owns and registers the host LOG-018 pushes to (registerCatalogueHost below).
  const { installKpiDefinitionsAsync } = await import('../../product-log/services/fleet.js');
  const written = await installKpiDefinitionsAsync({ storeId });
  const loaded = [];
  for (const definition of written.definitions ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const adopted = await adoptDefinitionAsync({ definition, owner: 'LOG-018', storeId });
    loaded.push(adopted);
  }
  return {
    ok: true,
    loaded,
    owner: 'LOG-018',
    asDraft: true,
    writtenBy: 'PRD-LOG-018 (BR-LOG-120)',
    onceActiveTheOnlyDefinitions: ['PRD-RPT-010', 'the PRD-LOG-018 dashboard'],
    rule: 'BR-RPT-010',
  };
}

/** One definition another module owns, adopted into the catalogue as a Draft entry. */
async function adoptDefinitionAsync({ definition, owner, storeId }) {
  const existing = await kpiRepo().getOneAsync((k) => k.code === definition.code
    && Number(k.storeId ?? 1) === Number(storeId)
    && k.catalogueEntry === true);
  const row = {
    code: definition.code,
    name: definition.name,
    description: definition.description ?? null,
    formula: definition.formula ?? null,
    unit: definition.unit ?? null,
    owner,
    dimensions: definition.dimensions ?? [],
    catalogueEntry: true,
    storeId: Number(storeId),
  };
  if (existing) {
    const saved = await kpiRepo().updateAsync({ ...existing, ...row });
    return {
      code: saved.code, kpiId: saved.id, status: saved.status, alreadyInCatalogue: true,
    };
  }
  const saved = await kpiRepo().insertAsync({
    ...row,
    version: 1,
    status: KPI_STATE.Draft,
    effectiveFromUtc: now(),
    createdOnUtc: now(),
  });
  return { code: saved.code, kpiId: saved.id, status: KPI_STATE.Draft };
}

/**
 * The catalogue host another module hands its own definitions to. PRD-LOG-018 looks for exactly
 * this name, because the source gives the hand-over no contract id.
 */
export function registerCatalogueHost() {
  return registerProvider('PRD-RPT-002 KPI catalogue', {
    area: 'RPT',
    feature: 'PRD-RPT-002',
    name: 'LoadDefinitions: adopt the KPI definitions another module owns',
    fn: async ({
      operation = 'LoadDefinitions', definitions = [], owner = null, storeId = 1,
    }) => {
      if (operation !== 'LoadDefinitions') {
        return { ok: false, message: `the KPI catalogue has no operation ${operation}` };
      }
      const loaded = [];
      for (const definition of definitions) {
        // eslint-disable-next-line no-await-in-loop
        loaded.push(await adoptDefinitionAsync({
          definition, owner: owner ?? definition.owner ?? 'unknown', storeId,
        }));
      }
      return {
        ok: true, loaded, asDraft: true, rule: 'BR-RPT-010',
      };
    },
  });
}

/* ======================================================= the periods =================== */

/**
 * BR-RPT-012: the period boundaries come from the PLT-012 fiscal calendar where PLT-012 is
 * delivered; until then they are calendar periods and the report says so.
 */
export async function periodsAsync({
  from, to, groupBy = 'month', storeId = 1,
}) {
  // PRD-PLT-012 owns the fiscal calendar and the source names no contract id for reading it, so
  // RPT calls that service. Where the client has not configured a fiscal-year start, PLT says so
  // and the P1 fallback below uses calendar periods and states that it did (BR-RPT-012).
  const { fiscalPeriodsAsync } = await import('../../product-plt/services/regional.js');
  const fiscal = await fiscalPeriodsAsync({
    fromUtc: new Date(from).toISOString(),
    toUtc: new Date(to).toISOString(),
    granularity: groupBy === 'month' ? 'month' : groupBy,
    storeId,
  }).catch(() => null);
  if (fiscal?.ok === true && (fiscal.periods ?? []).length > 0) {
    return {
      ok: true,
      periods: fiscal.periods.map((p) => ({
        label: p.label, from: String(p.from ?? p.startUtc).slice(0, 10), to: String(p.to ?? p.endUtc).slice(0, 10),
      })),
      source: 'the PRD-PLT-012 fiscal-calendar service',
      calendarPeriodsUsed: false,
      rule: 'BR-RPT-012',
    };
  }
  // the P1 fallback: calendar year, quarter and month, stated as such
  const periods = [];
  const start = new Date(from);
  const end = new Date(to);
  if (groupBy === 'year') {
    for (let y = start.getUTCFullYear(); y <= end.getUTCFullYear(); y += 1) {
      periods.push({ label: String(y), from: `${y}-01-01`, to: `${y}-12-31` });
    }
  } else if (groupBy === 'quarter') {
    for (let y = start.getUTCFullYear(); y <= end.getUTCFullYear(); y += 1) {
      for (let q = 1; q <= 4; q += 1) {
        const firstMonth = (q - 1) * 3 + 1;
        periods.push({
          label: `${y} Q${q}`,
          from: `${y}-${String(firstMonth).padStart(2, '0')}-01`,
          to: new Date(Date.UTC(y, firstMonth + 2, 0)).toISOString().slice(0, 10),
        });
      }
    }
  } else {
    const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    while (cursor <= end) {
      const y = cursor.getUTCFullYear();
      const m = cursor.getUTCMonth();
      periods.push({
        label: `${y}-${String(m + 1).padStart(2, '0')}`,
        from: new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10),
        to: new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10),
      });
      cursor.setUTCMonth(m + 1);
    }
  }
  return {
    ok: true,
    periods: periods.filter((p) => p.to >= String(from).slice(0, 10) && p.from <= String(to).slice(0, 10)),
    source: 'the calendar',
    calendarPeriodsUsed: true,
    statedInReport: 'calendar periods are used, because PRD-PLT-012 is not delivered',
    rule: 'BR-RPT-012',
  };
}

/**
 * The GA4 visit counts, read from the warehouse view the GA4 dataset loads into. Two things must
 * both be true for the source to count as connected: MKT-010 has a Google Analytics id, and the
 * warehouse holds that view.
 */
export async function ga4VisitsAsync({ from, to, storeId = 1 }) {
  const googleId = await getSettingAsync('googleanalyticssettings.googleid', storeId, null);
  if (!googleId) {
    return {
      connected: false,
      why: 'no Google Analytics id is configured (PRD-MKT-010), so no visit data reaches the warehouse',
    };
  }
  const [warehouse] = providers('IC-RPT-01');
  if (!warehouse?.fn) {
    return { connected: false, why: 'the warehouse is not reachable, so the visit view cannot be read' };
  }
  const answer = await warehouse.fn({
    operation: 'ReadView', view: 'GoogleAnalytics4Visits', from, to, storeId,
  });
  if (answer?.ok !== true || answer.rows === undefined || answer.rows === null) {
    return {
      connected: false,
      why: 'the Google Analytics 4 dataset is not loaded into the warehouse',
    };
  }
  return {
    connected: true,
    visits: (answer.rows ?? []).reduce((sum, r) => sum + Number(r.visits ?? 0), 0),
  };
}

/* ======================================================= the executive dashboard ======= */

/** The six executive figures of AC-RPT-002-01-01, each by its catalogue definition. */
const EXECUTIVE_CODES = [
  'EXEC.REGISTRATIONS', 'EXEC.ACTIVEBUYERS', 'EXEC.ACTIVESELLERS', 'EXEC.GMV', 'EXEC.ORDERS', 'EXEC.CONVERSIONRATE',
];

async function measureAsync({ code, from, to, storeId }) {
  const orders = await orderRepo().getAllAsync((o) => Number(o.storeId ?? 1) === Number(storeId)
    && String(o.createdOnUtc ?? '') >= String(from)
    && String(o.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`
    && o.orderStatus !== 'Cancelled');
  switch (code) {
    case 'EXEC.REGISTRATIONS': {
      const rows = await customerRepo().getAllAsync((c) => String(c.createdOnUtc ?? '') >= String(from)
        && String(c.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`);
      return { value: rows.length, unit: 'customers' };
    }
    case 'EXEC.ACTIVEBUYERS':
      return { value: new Set(orders.map((o) => Number(o.customerId))).size, unit: 'customers' };
    case 'EXEC.ACTIVESELLERS': {
      const vendors = new Set();
      for (const order of orders) {
        // eslint-disable-next-line no-await-in-loop
        const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
        for (const item of items) {
          // eslint-disable-next-line no-await-in-loop
          const product = await repository('Product').getByIdAsync(Number(item.productId));
          if (product?.vendorId) vendors.add(Number(product.vendorId));
        }
      }
      return { value: vendors.size, unit: 'sellers' };
    }
    case 'EXEC.GMV':
      return {
        value: Number(orders.reduce((sum, o) => sum + Number(o.total ?? o.orderTotal ?? 0), 0).toFixed(2)),
        unit: 'the primary store currency',
      };
    case 'EXEC.ORDERS':
      return { value: orders.length, unit: 'orders' };
    case 'EXEC.CONVERSIONRATE': {
      // AC-RPT-002-01-02: nopCommerce stores no visit counts. The conversion rate needs visits
      // from the Google Analytics 4 data MKT-010 collects, loaded into the warehouse; where that
      // source is not connected the KPI is shown as not available, never estimated.
      const visits = await ga4VisitsAsync({ from, to, storeId });
      if (visits.connected !== true) {
        return {
          value: null,
          unit: 'per cent',
          notAvailable: true,
          why: visits.why,
          visitSource: 'Google Analytics 4 (PRD-MKT-010) loaded into the warehouse',
        };
      }
      return {
        value: visits.visits === 0 ? 0 : Number(((orders.length / visits.visits) * 100).toFixed(2)),
        unit: 'per cent',
        visits: visits.visits,
        visitSource: 'Google Analytics 4 (PRD-MKT-010) loaded into the warehouse',
      };
    }
    default:
      return { value: null, unit: null, notAvailable: true, why: 'no measure is defined for that code' };
  }
}

/**
 * AC-RPT-002-01-01 and 01-03: the executive dashboard. Each KPI is shown as text (value, unit,
 * period and code) and as a graphic (a series over the period), and every figure comes from its
 * active catalogue definition - a code with no active definition is not shown as a number.
 */
export async function executiveDashboardAsync({
  from, to, groupBy = 'month', storeId = 1,
}) {
  const period = await periodsAsync({
    from, to, groupBy, storeId,
  });
  const cards = [];
  for (const code of EXECUTIVE_CODES) {
    // eslint-disable-next-line no-await-in-loop
    const definition = await kpiInForceAsync({ code, at: to });
    if (!definition || definition.status !== KPI_STATE.Active) {
      cards.push({
        code,
        definition: null,
        shown: false,
        why: 'no active KPI catalogue definition, so the figure is not shown (BR-RPT-010)',
      });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const measured = await measureAsync({
      code, from, to, storeId,
    });
    const series = [];
    for (const slice of period.periods) {
      // eslint-disable-next-line no-await-in-loop
      const point = await measureAsync({
        code, from: slice.from, to: slice.to, storeId,
      });
      series.push({ label: slice.label, value: point.value });
    }
    cards.push({
      code,
      definition: {
        name: definition.name, formula: definition.formula, unit: definition.unit, version: definition.version, owner: definition.owner,
      },
      shown: measured.notAvailable !== true,
      // as text
      text: measured.notAvailable === true
        ? `${definition.name}: not available`
        : `${definition.name}: ${measured.value} ${measured.unit} (${from} to ${to}, ${code})`,
      value: measured.value,
      unit: measured.unit,
      notAvailable: measured.notAvailable === true,
      why: measured.why ?? null,
      // where a figure rests on another source, say which and what it gave
      visits: measured.visits,
      visitSource: measured.visitSource ?? null,
      // and as a graphic
      chart: { kind: 'line', points: series },
      exportableAsTable: true,
      exportOwner: 'PRD-RPT-004',
    });
    // keep the values so a later period can be reported from the version then in force
    // eslint-disable-next-line no-await-in-loop
    await valueRepo().insertAsync({
      code,
      kpiId: definition.id,
      version: definition.version,
      from: String(from),
      to: String(to),
      value: measured.value,
      unit: measured.unit,
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
  }
  return {
    ok: true,
    from,
    to,
    groupBy,
    period,
    cards,
    everyFigureFromACatalogueDefinition: true,
    rule: 'BR-RPT-010',
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}

/* ======================================================= the BI platform behaviour ===== */

/**
 * AC-RPT-002-04-01: a drill-down walks the configured dimensions to the record list, and an order
 * record links to its admin order page by id.
 */
export async function drillDownAsync({
  code, path = [], from, to, storeId = 1,
}) {
  const definition = await kpiInForceAsync({ code, at: to });
  if (!definition) return { ok: false, message: 'no KPI definition with that code' };
  const dimensions = definition.dimensions ?? [];
  const next = dimensions[path.length] ?? null;
  if (next !== null) {
    return {
      ok: true,
      code,
      at: path,
      nextDimension: next,
      dimensions,
      records: null,
      drillsIn: 'the BI platform',
    };
  }
  const orders = await orderRepo().getAllAsync((o) => Number(o.storeId ?? 1) === Number(storeId)
    && String(o.createdOnUtc ?? '') >= String(from)
    && String(o.createdOnUtc ?? '') <= `${String(to)}T23:59:59.999Z`);
  return {
    ok: true,
    code,
    at: path,
    nextDimension: null,
    dimensions,
    records: orders.map((o) => ({
      orderId: o.id,
      orderNumber: o.orderNumber,
      total: Number(o.total ?? o.orderTotal ?? 0),
      // each order record links to its nopCommerce admin order page by id
      adminLink: `/admin/sales/orders/${o.id}`,
    })),
  };
}

/**
 * AC-RPT-002-03-01: the monthly report is generated from the KPI values of the month that ended
 * and delivered as configured (RPT-004). The template's sections and KPIs are configured in the BI
 * platform and the source does not state them.
 */
export async function monthlyReportAsync({ month, storeId = 1 }) {
  const from = `${month}-01`;
  const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
    .toISOString().slice(0, 10);
  const dashboard = await executiveDashboardAsync({
    from, to, groupBy: 'month', storeId,
  });
  const [bi] = providers('IC-RPT-03');
  const template = bi?.fn
    ? await bi.fn({ operation: 'GetMonthlyTemplate', storeId })
    : null;
  return {
    ok: true,
    month,
    from,
    to,
    sections: template?.sections ?? null,
    templateConfiguredIn: 'the BI platform',
    templateContentNotStatedInSource: template?.sections === undefined || template?.sections === null,
    values: dashboard.cards.map((c) => ({
      code: c.code, value: c.value, unit: c.unit, shown: c.shown,
    })),
    deliveredBy: 'PRD-RPT-004',
    held: { decision: 'PAID-STUB', label: HELD_LABEL },
  };
}
