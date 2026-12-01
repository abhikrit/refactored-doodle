// nopCommerce administration - batch A of PRD-LOG section 11.1 (Admin - configuration):
//
//   Coverage areas                         LOG-004   New (Configuration.ManageShippingSettings)
//   Outlet extensions and closures         LOG-003   New
//
// The outlet itself is the native pickup point; this screen edits what nopCommerce has no field
// for (capacity flag, accepts-returns flag, storage days and charge, closures, the warehouse that
// supplies it) and shows the coverage areas that decide which outlet and which service level a
// shopper is offered.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Configuration' }, ...items]} />
);
const day = (value) => (value ? String(value).slice(0, 10) : '-');

export function AdminCoverageAndOutlets() {
  const [areas, setAreas] = useState(null);
  const [outlets, setOutlets] = useState(null);
  const [methods, setMethods] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [notice, setNotice] = useState(null);

  // the coverage-area form
  const [county, setCounty] = useState('');
  const [pattern, setPattern] = useState('');
  const [locationType, setLocationType] = useState('');
  const [areaMethods, setAreaMethods] = useState([]);
  const [areaOutlets, setAreaOutlets] = useState([]);

  // the outlet panels
  const [chosen, setChosen] = useState('');
  const [closureFrom, setClosureFrom] = useState('');
  const [closureTo, setClosureTo] = useState('');
  const [closureReason, setClosureReason] = useState('');
  const [warehouse, setWarehouse] = useState('');

  // the check panel
  const [checkDistrict, setCheckDistrict] = useState('');
  const [check, setCheck] = useState(null);

  const load = useCallback(() => {
    api.get('/logistics/service-areas')
      .then((d) => setAreas(d.areas ?? []))
      .catch((err) => setAreas({ denied: err.status === 403 }));
    api.get('/logistics/outlets/admin')
      .then((d) => setOutlets(d.outlets ?? []))
      .catch(() => setOutlets([]));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    api.get('/logistics/methods').then((d) => setMethods(d ?? [])).catch(() => setMethods([]));
    api.get('/inventory/warehouses')
      .then((d) => setWarehouses(d.warehouses ?? d ?? []))
      .catch(() => setWarehouses([]));
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const addArea = async () => {
    const res = await api.post('/logistics/service-areas', {
      county: county || null,
      postalCodePattern: pattern || null,
      locationType: locationType || null,
      allowedShippingMethodIds: areaMethods.map(Number),
      servingStorePickupPointIds: areaOutlets.map(Number),
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    if (res?.ok === true) { setCounty(''); setPattern(''); }
    say(res, 'The coverage area has been saved.');
  };

  const flag = async (outlet, field, value) => {
    const res = await api.post(`/logistics/outlets/${outlet.id}/extension`, { [field]: value })
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    const text = field === 'isFull'
      ? (value ? 'The outlet will not be offered while it is full.' : 'The outlet can take parcels again.')
      : (value ? 'The outlet is offered for returns.' : 'The outlet is no longer offered for returns.');
    if (res?.ordersToFollowUp?.length > 0) {
      setNotice({
        tone: 'warning',
        text: `${text} ${res.ordersToFollowUp.length} order(s) already placed for this outlet need operations to follow up.`,
      });
      load();
      return;
    }
    say(res, text);
  };

  const addClosure = async () => {
    const res = await api.post(`/logistics/outlets/${chosen}/closures`, {
      fromUtc: closureFrom ? new Date(closureFrom).toISOString() : null,
      toUtc: closureTo ? new Date(closureTo).toISOString() : null,
      reason: closureReason,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    if (res?.ok === true) { setClosureReason(''); setClosureFrom(''); setClosureTo(''); }
    say(res, res?.openEnded
      ? 'The outlet is closed with no end date, so it is no longer offered. Orders already placed keep it.'
      : 'The outlet will not be offered for parcels arriving in that period.');
  };

  const endClosure = async (closure) => {
    const res = await api.post(`/logistics/closures/${closure.id}/end`, {})
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, 'The closure has ended.');
  };

  const link = async () => {
    const res = await api.post(`/logistics/outlets/${chosen}/warehouse`, { warehouseId: warehouse })
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, 'The outlet is linked to the warehouse that supplies it.');
  };

  const runCheck = async () => {
    const answer = await api.post('/logistics/delivery-step', {
      address: { county: checkDistrict },
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setCheck(answer);
  };

  return (
    <AdminPage
      title="Coverage areas and outlets"
      intro="Which service levels and which outlets are offered where, and the outlet details nopCommerce has no field for."
    >
      {crumb({ label: 'Coverage areas and outlets' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {areas === null ? <Spinner /> : null}
      {areas?.denied === true ? (
        <Alert tone="warning">This screen is for the people who manage shipping settings.</Alert>
      ) : null}

      {Array.isArray(areas) ? (
        <Panel title={`Coverage areas (${areas.length})`}>
          <Grid
            columns={[
              { header: 'District', render: (row) => row.county ?? '-' },
              { header: 'Postal pattern', render: (row) => row.postalCodePattern ?? '-' },
              {
                header: 'Location',
                render: (row) => (row.locationType
                  ? <Badge tone={row.locationType === 'rural' ? 'amber' : 'info'}>{row.locationType}</Badge>
                  : '-'),
              },
              {
                header: 'Service levels allowed',
                render: (row) => ((row.allowedShippingMethodIds ?? []).length === 0
                  ? 'all'
                  : row.allowedShippingMethodIds
                    .map((id) => methods.find((x) => Number(x.id) === Number(id))?.name ?? `#${id}`)
                    .join(', ')),
              },
              {
                header: 'Outlets serving it',
                render: (row) => ((row.servingStorePickupPointIds ?? []).length === 0
                  ? 'any'
                  : row.servingStorePickupPointIds
                    .map((id) => (outlets ?? []).find((o) => Number(o.id) === Number(id))?.name ?? `#${id}`)
                    .join(', ')),
              },
            ]}
            rows={areas}
            empty="No coverage area is set up, so nothing is narrowed yet."
          />
          <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
            <Field label="District">
              <Input aria-label="District" value={county} onChange={(e) => setCounty(e.target.value)} />
            </Field>
            <Field label="Postal-code pattern" hint="For example 3* for every code starting with 3.">
              <Input aria-label="Postal-code pattern" value={pattern} onChange={(e) => setPattern(e.target.value)} />
            </Field>
            <Field label="Location type" hint="Rural or urban; the source of this classification is still being decided.">
              <Select aria-label="Location type" value={locationType} onChange={(e) => setLocationType(e.target.value)}>
                <option value="">Not stated</option>
                <option value="rural">rural</option>
                <option value="urban">urban</option>
              </Select>
            </Field>
            <Field label="Service levels allowed" hint="Nothing chosen means every level.">
              <select
                multiple
                aria-label="Service levels allowed"
                value={areaMethods}
                onChange={(e) => setAreaMethods([...e.target.selectedOptions].map((o) => o.value))}
                className="w-full border border-nop-border rounded-sm px-2 py-1 text-[13px] h-24 bg-white"
              >
                {methods.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </Field>
            <Field label="Outlets serving it" hint="Nothing chosen means any outlet.">
              <select
                multiple
                aria-label="Outlets serving it"
                value={areaOutlets}
                onChange={(e) => setAreaOutlets([...e.target.selectedOptions].map((o) => o.value))}
                className="w-full border border-nop-border rounded-sm px-2 py-1 text-[13px] h-24 bg-white"
              >
                {(outlets ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </Field>
            <Button onClick={addArea}>Add coverage area</Button>
          </div>
          <Citation>
            A shopper is offered a service level only where their address is in an area that allows
            it, and an outlet only where that outlet serves the area.
          </Citation>
        </Panel>
      ) : null}

      {Array.isArray(outlets) ? (
        <>
          <Panel title={`Outlets (${outlets.length})`}>
            <Grid
              columns={[
                { header: 'Outlet', render: (row) => row.name },
                { header: 'District', render: (row) => row.county ?? row.city ?? '-' },
                { header: 'Opening hours', render: (row) => row.openingHours ?? '-' },
                { header: 'Fee', render: (row) => (row.pickupFee ?? 0) },
                {
                  header: 'Takes parcels',
                  render: (row) => (row.isFull
                    ? <Badge tone="danger">full</Badge>
                    : <Badge tone="success">yes</Badge>),
                },
                {
                  header: 'Returns',
                  render: (row) => (row.acceptsReturns
                    ? <Badge tone="success">accepted</Badge>
                    : <Badge tone="default">no</Badge>),
                },
                {
                  header: 'Closed now',
                  render: (row) => (row.closedNow ? <Badge tone="danger">closed</Badge> : '-'),
                },
                {
                  header: 'Warehouse',
                  render: (row) => (row.warehouseId
                    ? (warehouses.find((w) => Number(w.id) === Number(row.warehouseId))?.name ?? `#${row.warehouseId}`)
                    : '-'),
                },
                {
                  header: '',
                  render: (row) => (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => flag(row, 'isFull', !row.isFull)}>
                        {row.isFull ? 'Can take parcels' : 'Mark full'}
                      </Button>
                      <Button variant="secondary" onClick={() => flag(row, 'acceptsReturns', !row.acceptsReturns)}>
                        {row.acceptsReturns ? 'Stop returns' : 'Accept returns'}
                      </Button>
                    </div>
                  ),
                },
              ]}
              rows={outlets}
              empty="No outlet is set up."
            />
          </Panel>

          <Panel title="Closures and the warehouse that supplies an outlet">
            <div className="grid gap-4 md:grid-cols-4 items-end">
              <Field label="Outlet" required>
                <Select aria-label="Outlet" value={chosen} onChange={(e) => setChosen(e.target.value)}>
                  <option value="">Choose an outlet</option>
                  {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </Select>
              </Field>
              <Field label="Closed from">
                <Input aria-label="Closed from" type="date" value={closureFrom} onChange={(e) => setClosureFrom(e.target.value)} />
              </Field>
              <Field label="Closed until" hint="Leave empty for a closure with no end date.">
                <Input aria-label="Closed until" type="date" value={closureTo} onChange={(e) => setClosureTo(e.target.value)} />
              </Field>
              <Field label="Reason" required>
                <Input aria-label="Reason" value={closureReason} onChange={(e) => setClosureReason(e.target.value)} />
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap gap-3 items-end">
              <Button onClick={addClosure} disabled={!chosen}>Add closure</Button>
              <div className="w-56">
                <Field label="Supplied by warehouse">
                  <Select aria-label="Supplied by warehouse" value={warehouse} onChange={(e) => setWarehouse(e.target.value)}>
                    <option value="">Choose a warehouse</option>
                    {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </Select>
                </Field>
              </div>
              <Button variant="secondary" onClick={link} disabled={!chosen || !warehouse}>Link warehouse</Button>
            </div>
            {outlets.some((o) => (o.closures ?? []).length > 0) && (
              <div className="mt-4">
                <Grid
                  columns={[
                    { header: 'Outlet', render: (row) => row.outletName },
                    { header: 'From', render: (row) => day(row.fromUtc) },
                    { header: 'Until', render: (row) => (row.toUtc ? day(row.toUtc) : 'no end date') },
                    { header: 'Reason', render: (row) => row.reason },
                    {
                      header: '',
                      render: (row) => (row.toUtc ? null : (
                        <Button variant="secondary" onClick={() => endClosure(row)}>End closure</Button>
                      )),
                    },
                  ]}
                  rows={outlets.flatMap((o) => (o.closures ?? []).map((c) => ({ ...c, outletName: o.name })))}
                  empty=""
                />
              </div>
            )}
            <Citation>
              An outlet that closes keeps its orders: nothing is deleted, and the outlet is simply
              not offered while the closure lasts.
            </Citation>
          </Panel>

          <Panel title="What a shopper in a district is offered">
            <div className="grid gap-4 md:grid-cols-[1fr_auto] items-end">
              <Field label="District">
                <Input aria-label="Check district" value={checkDistrict} onChange={(e) => setCheckDistrict(e.target.value)} />
              </Field>
              <Button onClick={runCheck}>Check</Button>
            </div>
            {check && (
              <div className="mt-4 space-y-3">
                {check.stopped ? (
                  <Alert tone="warning">{check.message?.text}</Alert>
                ) : (
                  <>
                    <p className="text-[13px]">
                      {`${check.methods.length} service level(s) and ${check.outlets.length} outlet(s) are offered.`}
                    </p>
                    <Grid
                      columns={[
                        { header: 'Offered', render: (row) => row.name },
                        { header: 'Kind', render: (row) => row.kind },
                      ]}
                      rows={[
                        ...check.methods.map((x) => ({ ...x, kind: 'delivery' })),
                        ...check.outlets.map((x) => ({ ...x, kind: 'collection' })),
                      ]}
                      empty=""
                    />
                  </>
                )}
                {(check.refused ?? []).length > 0 && (
                  <Grid
                    columns={[
                      { header: 'Not offered', render: (row) => row.name },
                      { header: 'Why', render: (row) => (row.reasons ?? []).join('; ') },
                    ]}
                    rows={check.refused}
                    empty=""
                  />
                )}
              </div>
            )}
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

export default AdminCoverageAndOutlets;
