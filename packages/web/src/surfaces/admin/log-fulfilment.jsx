// nopCommerce administration - batch D of PRD-LOG section 11.1 (Admin - fulfilment):
//
//   Allocation queue; pick lists; pack confirmation; staging; dispatch; manifests
//   LOG-008, LOG-009   New (Logistics.Core.Fulfilment.*)
//
// Every step goes through the one fulfilment service, so a step the client runs cannot be
// skipped, a pack is confirmed only when the items match, and the shipment itself is created and
// shipped through the order-processing service, never by this screen.

import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Fulfilment' }, ...items]} />
);

const stateTone = {
  Allocated: 'default',
  Picking: 'info',
  Picked: 'info',
  Packed: 'warning',
  Staged: 'warning',
  Dispatched: 'success',
  Cancelled: 'danger',
};

export function AdminFulfilment() {
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [pickList, setPickList] = useState(null);
  const [staging, setStaging] = useState('');
  const [carrier, setCarrier] = useState('');
  const [tracking, setTracking] = useState('');
  const [manifest, setManifest] = useState(null);
  const [operator, setOperator] = useState('');
  const [carriers, setCarriers] = useState([]);

  // PRD-LOG-019: the special-handling flags of a carrier
  const [handlingCarrier, setHandlingCarrier] = useState('');
  const [hazardClasses, setHazardClasses] = useState('');
  const [bookShipment, setBookShipment] = useState('');
  const [bookCarrier, setBookCarrier] = useState('');

  const load = useCallback(() => {
    api.get('/logistics/tasks')
      .then(setData)
      .catch((err) => setData({ denied: err.status === 403 }));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    api.get('/logistics/carriers')
      .then((d) => setCarriers(d.carriers ?? []))
      .catch(() => setCarriers([]));
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : {
        tone: 'warning',
        text: res?.message ?? (res?.denied ? 'You do not have the permission for this step.' : 'Nothing was changed.'),
      });
    load();
  };

  const step = async (task, path, payload, done) => {
    const res = await api.post(`/logistics/tasks/${task.id}/${path}`, payload ?? {})
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, done);
  };

  const openPickList = async (task) => {
    setChosen(task);
    const list = await api.post('/logistics/pick-list', { taskIds: [task.id] })
      .catch(() => ({ lines: [] }));
    setPickList(list);
  };

  const confirmPack = async (task) => {
    const list = pickList ?? await api.post('/logistics/pick-list', { taskIds: [task.id] });
    const res = await api.post(`/logistics/tasks/${task.id}/confirm-pack`, {
      items: (list.lines ?? []).map((l) => ({ orderItemId: l.orderItemId, quantity: l.quantity })),
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, 'The package is confirmed packed.');
  };

  const book = async () => {
    const res = await api.post(`/logistics/shipments/${bookShipment}/book`, {
      carrierSystemName: bookCarrier,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, res?.alreadyBooked
      ? 'That parcel already has an active booking with this carrier.'
      : `Booked. The carrier reference is ${res?.trackingNumber ?? ''}.`);
  };

  const saveHandling = async (isColdChain) => {
    const res = await api.post(`/logistics/carriers/${handlingCarrier}/handling`, {
      isColdChain,
      hazardClasses: hazardClasses
        ? hazardClasses.split(',').map((c) => c.trim()).filter(Boolean)
        : null,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, 'The handling this carrier is certified for is saved.');
  };

  const pollCarriers = async () => {
    const res = await api.post('/logistics/carrier-poll-task', {})
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, `${(res?.polled ?? []).length} parcel(s) were asked after.`);
  };

  const showManifest = async () => {
    const answer = await api.get(`/logistics/manifest${operator ? `?operatorId=${encodeURIComponent(operator)}` : ''}`)
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setManifest(answer);
  };

  return (
    <AdminPage
      title="Fulfilment"
      intro="What is waiting to be picked, packed, staged and dispatched, and the manifest of what left today."
    >
      {crumb({ label: 'Fulfilment' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}
      {data?.denied === true ? (
        <Alert tone="warning">This screen is for warehouse and logistics staff.</Alert>
      ) : null}

      {data?.tasks ? (
        <>
          <Panel
            title={`Allocation queue (${data.tasks.length})`}
            subtitle={data.steps?.note ?? `The steps this client runs: ${(data.steps?.steps ?? []).join(' → ')}`}
          >
            <Grid
              columns={[
                {
                  header: 'Order',
                  render: (row) => (
                    <Link className="text-sky-700 hover:underline" to={`/admin/sales/orders/${row.orderNumber}`}>
                      {row.orderNumber}
                    </Link>
                  ),
                },
                { header: 'Lines', render: (row) => (row.orderItemIds ?? []).length },
                { header: 'Model', render: (row) => row.model },
                {
                  header: 'Party',
                  render: (row) => (row.partyId ? `seller ${row.partyId}` : (row.warehouseId ? `warehouse ${row.warehouseId}` : 'the client')),
                },
                {
                  header: 'State',
                  render: (row) => <Badge tone={stateTone[row.status] ?? 'default'}>{row.status}</Badge>,
                },
                {
                  header: 'Needs a decision',
                  render: (row) => (row.needsManualAllocation
                    ? <Badge tone="warning">allocate by hand</Badge>
                    : '-'),
                },
                {
                  header: '',
                  render: (row) => (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => openPickList(row)}>Pick list</Button>
                      {row.status === 'Allocated' && (
                        <Button onClick={() => step(row, 'start-pick', {}, 'Picking has started.')}>Start picking</Button>
                      )}
                      {row.status === 'Picking' && (
                        <Button onClick={() => step(row, 'confirm-pick', {}, 'The items are picked.')}>Picked</Button>
                      )}
                      {row.status === 'Picked' && (
                        <Button onClick={() => confirmPack(row)}>Confirm pack</Button>
                      )}
                      {row.status === 'Packed' && (
                        <Button variant="secondary" onClick={() => setChosen(row)}>Stage or dispatch</Button>
                      )}
                      {row.status === 'Staged' && (
                        <Button variant="secondary" onClick={() => setChosen(row)}>Dispatch</Button>
                      )}
                    </div>
                  ),
                },
              ]}
              rows={data.tasks}
              empty="Nothing is waiting: a task appears here when an order is paid, or placed for cash on delivery."
            />
          </Panel>

          {pickList && chosen ? (
            <Panel title={`Pick list for ${chosen.orderNumber}`} subtitle={`${pickList.missing ?? 0} line(s) have no shelf location`}>
              <Grid
                columns={[
                  { header: 'Product', render: (row) => row.productName },
                  { header: 'Code', render: (row) => row.sku },
                  { header: 'Quantity', render: (row) => row.quantity },
                  {
                    header: 'Location',
                    render: (row) => (row.locationMissing
                      ? <Badge tone="warning">missing</Badge>
                      : row.location.text),
                  },
                ]}
                rows={pickList.lines ?? []}
                empty="Nothing to pick."
              />
              <Citation>
                The lines are in walking order: zone, aisle, rack, shelf and bin. A line with no
                location is listed last.
              </Citation>
            </Panel>
          ) : null}

          {chosen && ['Packed', 'Staged'].includes(chosen.status) ? (
            <Panel title={`Stage and dispatch ${chosen.orderNumber}`}>
              <div className="grid gap-4 md:grid-cols-4 items-end">
                <Field label="Staging location">
                  <Input aria-label="Staging location" value={staging} onChange={(e) => setStaging(e.target.value)} />
                </Field>
                <Button
                  variant="secondary"
                  onClick={() => step(chosen, 'stage', { stagingLocation: staging }, 'The parcel is staged.')}
                >
                  Move to staging
                </Button>
                <Field label="Carrier or route">
                  <Input aria-label="Carrier or route" value={carrier} onChange={(e) => setCarrier(e.target.value)} />
                </Field>
                <Field label="Tracking reference">
                  <Input aria-label="Tracking reference" value={tracking} onChange={(e) => setTracking(e.target.value)} />
                </Field>
              </div>
              <div className="mt-3">
                <Button
                  onClick={() => step(
                    chosen,
                    'dispatch',
                    { carrier, trackingNumber: tracking },
                    'The parcel is dispatched and the shipment is on its way.',
                  )}
                >
                  Confirm dispatch
                </Button>
              </div>
              <Citation>
                Dispatch needs a carrier or a route and a tracking reference. The shipment itself is
                created and shipped through the order-processing service, so every guard runs.
              </Citation>
            </Panel>
          ) : null}

          <Panel title="Carriers and bookings">
            <Grid
              columns={[
                { header: 'Carrier', render: (row) => row.systemName },
                { header: 'Can do', render: (row) => (row.capabilities ?? []).join(', ') || 'nothing through an API' },
                { header: 'Not supported', render: (row) => (row.notSupported ?? []).join(', ') || '-' },
                { header: 'Service levels', render: (row) => (row.serviceLevels ?? []).join(', ') },
                { header: 'Labels', render: (row) => (row.labelFormats ?? []).join(', ') || 'from our own template' },
                {
                  header: 'Events',
                  render: (row) => (row.callbacks
                    ? <Badge tone="success">pushed</Badge>
                    : ((row.capabilities ?? []).includes('Track')
                      ? <Badge tone="info">polled</Badge>
                      : <Badge tone="warning">not available</Badge>)),
                },
                {
                  header: 'Cold chain',
                  render: (row) => (row.isColdChain ? <Badge tone="info">capable</Badge> : '-'),
                },
                {
                  header: 'Hazard classes',
                  render: (row) => ((row.hazardClasses ?? []).join(', ') || '-'),
                },
              ]}
              rows={carriers}
              empty="No carrier adapter is installed."
            />
            <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
              <Field label="Shipment" required>
                <Input aria-label="Booking shipment" value={bookShipment} onChange={(e) => setBookShipment(e.target.value)} />
              </Field>
              <Field label="Carrier" required>
                <Select aria-label="Booking carrier" value={bookCarrier} onChange={(e) => setBookCarrier(e.target.value)}>
                  <option value="">Choose a carrier</option>
                  {carriers.map((c) => <option key={c.systemName} value={c.systemName}>{c.systemName}</option>)}
                </Select>
              </Field>
              <Button onClick={book}>Book the carrier</Button>
              <Button variant="secondary" onClick={pollCarriers}>Poll the carriers now</Button>
            </div>
            <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
              <Field label="Carrier">
                <Select aria-label="Handling carrier" value={handlingCarrier} onChange={(e) => setHandlingCarrier(e.target.value)}>
                  <option value="">Choose a carrier</option>
                  {carriers.map((c) => <option key={c.systemName} value={c.systemName}>{c.systemName}</option>)}
                </Select>
              </Field>
              <Field label="Hazard classes it is certified for">
                <Input
                  aria-label="Hazard classes"
                  value={hazardClasses}
                  onChange={(e) => setHazardClasses(e.target.value)}
                />
              </Field>
              <Button variant="secondary" onClick={() => saveHandling(true)}>Cold-chain capable</Button>
              <Button variant="secondary" onClick={() => saveHandling(false)}>Not cold-chain capable</Button>
            </div>
            <Citation>
              A chilled or a hazardous item may only go with a carrier flagged for it, and a
              hazardous parcel waits for its documents before it is dispatched.
            </Citation>
            <Citation>
              An operation a carrier does not support is answered plainly, and the screen offers the
              manual path instead: enter the waybill, or upload the carrier label.
            </Citation>
          </Panel>

          <Panel title="Dispatch manifest">
            <div className="grid gap-4 md:grid-cols-[1fr_auto] items-end">
              <Field label="Transport operator" hint="Leave empty for every operator.">
                <Input aria-label="Transport operator" value={operator} onChange={(e) => setOperator(e.target.value)} />
              </Field>
              <Button onClick={showManifest}>Show today’s manifest</Button>
            </div>
            {manifest?.ok === true ? (
              <div className="mt-4">
                <p className="text-[13px] mb-2">
                  {`${manifest.totals.parcels} parcel(s), ${manifest.totals.weightKg} kg, ${manifest.date}`}
                </p>
                <Grid
                  columns={[
                    { header: 'Tracking number', render: (row) => row.trackingNumber },
                    { header: 'Order', render: (row) => row.orderNumber },
                    { header: 'Destination', render: (row) => row.destination || '-' },
                    { header: 'Weight', render: (row) => row.weightKg ?? '-' },
                    { header: 'Carrier', render: (row) => row.carrier ?? '-' },
                  ]}
                  rows={manifest.parcels}
                  empty="Nothing left today."
                />
              </div>
            ) : manifest ? <Alert tone="warning">{manifest.message ?? 'The manifest is not available.'}</Alert> : null}
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

export default AdminFulfilment;
