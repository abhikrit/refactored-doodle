// nopCommerce administration - batch I of PRD-LOG section 11.1:
//
//   Admin - operations: logistics tasks and seller pickups; drop-off acceptance; route lists
//   Admin - reports: logistics KPI dashboard
//   Mobile / field: route list, attempts, proof of delivery
//
// The field page is the courier's own round: it is laid out for a phone (one column, large
// targets) but it is the same page the admin shell serves, because the app itself is external and
// still being decided. The KPI dashboard reads the three figures of the delivery rule.

import React, { useCallback, useEffect, useState } from 'react';
import { api, qs } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Select, Spinner,
} from '../../ui/nop/kit.jsx';

const when = (value) => (value ? new Date(value).toLocaleString() : '-');
const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, ...items]} />
);

const taskTone = {
  Created: 'default', Scheduled: 'info', Completed: 'success', NotDone: 'warning', Cancelled: 'default',
};
const pickupTone = {
  Scheduled: 'info', Collected: 'success', Missed: 'warning', Cancelled: 'default',
};
const stopTone = {
  Assigned: 'default', OutForDelivery: 'info', Delivered: 'success', Failed: 'danger',
};

/* ============================================ the operations panels ============== */

export function AdminLogisticsTasks() {
  const [tasks, setTasks] = useState(null);
  const [pickups, setPickups] = useState(null);
  const [routes, setRoutes] = useState(null);
  const [lists, setLists] = useState(null);
  const [notice, setNotice] = useState(null);

  // the task panel
  const [legShipment, setLegShipment] = useState('');
  const [atSeller, setAtSeller] = useState('no');

  // the pickup panel
  const [vendorId, setVendorId] = useState('');
  const [pickupDate, setPickupDate] = useState('');
  const [fromTime, setFromTime] = useState('');
  const [toTime, setToTime] = useState('');

  // the drop-off panel
  const [dropCode, setDropCode] = useState('');
  const [dropWeight, setDropWeight] = useState('');
  const [attempts, setAttempts] = useState(null);

  // the hub panel
  const [hubCode, setHubCode] = useState('');
  const [hubList, setHubList] = useState('');

  // the route panel
  const [courierId, setCourierId] = useState('');
  const [routeDate, setRouteDate] = useState('');
  const [routeShipments, setRouteShipments] = useState('');

  const load = useCallback(() => {
    api.get('/logistics/logistics-tasks').then(setTasks).catch(() => setTasks({ tasks: [] }));
    api.get('/logistics/seller-pickups').then(setPickups).catch(() => setPickups({ pickups: [] }));
    api.get('/logistics/hub-routes').then(setRoutes).catch(() => setRoutes({ routes: [] }));
    api.get('/logistics/route-lists').then(setLists).catch(() => setLists({ lists: [] }));
    api.get('/logistics/drop-off/attempts').then(setAttempts).catch(() => setAttempts({ attempts: [] }));
  }, []);
  useEffect(load, [load]);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : {
        tone: 'warning',
        text: res?.message ?? res?.reason ?? 'Nothing was changed.',
      });
    load();
  };
  const call = (path, bodyData) => api.post(path, bodyData)
    .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));

  return (
    <AdminPage
      title="Logistics tasks and rounds"
      intro="The legs each parcel still has to travel, the collections booked from sellers, what outlets accepted over the counter, the hub hand-overs and the day's rounds."
    >
      {crumb({ label: 'Operations' }, { label: 'Logistics tasks and rounds' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {tasks === null ? <Spinner /> : null}

      <Panel
        title={`Logistics tasks (${(tasks?.tasks ?? []).length})`}
        subtitle="A task is only completed by the scan or confirmation that belongs to it."
      >
        <Grid
          columns={[
            { header: 'Parcel', render: (row) => (row.shipmentId ?? row.returnShipmentId ?? '-') },
            { header: 'Leg', render: (row) => row.type },
            { header: 'Order', render: (row) => row.sequence },
            {
              header: 'State',
              render: (row) => <Badge tone={taskTone[row.status] ?? 'default'}>{row.status}</Badge>,
            },
            { header: 'Completed by', render: (row) => (row.completedByEvent ?? '-') },
            { header: 'Due on', render: (row) => (row.dueOn ?? '-') },
            { header: 'Resource', render: (row) => (row.resource ?? '-') },
            { header: 'Reason', render: (row) => (row.reasonCode ?? '-') },
          ]}
          rows={tasks?.tasks ?? []}
          empty="No parcel has an open leg."
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="Parcel" required>
            <Input aria-label="Leg shipment" value={legShipment} onChange={(e) => setLegShipment(e.target.value)} />
          </Field>
          <Field label="The parcel is at the seller">
            <Select aria-label="The parcel is at the seller" value={atSeller} onChange={(e) => setAtSeller(e.target.value)}>
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </Select>
          </Field>
          <Button onClick={async () => say(
            await call('/logistics/logistics-tasks', {
              shipmentId: Number(legShipment), atSeller: atSeller === 'yes',
            }),
            'The legs of that parcel are created.',
          )}
          >
            Create the legs
          </Button>
        </div>
        <Citation>
          Collect, sort, dispatch and then deliver or hand over at an outlet. A return handed in at
          the wrong outlet gets an onward leg against its return reference.
        </Citation>
      </Panel>

      <Panel title={`Collections from sellers (${(pickups?.pickups ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Seller', render: (row) => row.vendorName },
            { header: 'Date', render: (row) => row.date },
            { header: 'Window', render: (row) => [row.from, row.to].filter(Boolean).join(' - ') || '-' },
            { header: 'Where', render: (row) => (row.collectionAddress?.addressLine1 ?? row.collectionAddress?.city ?? '-') },
            {
              header: 'State',
              render: (row) => <Badge tone={pickupTone[row.status] ?? 'default'}>{row.status}</Badge>,
            },
            { header: 'Parcels', render: (row) => (row.shipmentIds ?? []).length },
            { header: 'Reason', render: (row) => (row.reasonCode ?? '-') },
            {
              header: '',
              render: (row) => (row.status === 'Scheduled' ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={async () => say(
                      await call(`/logistics/seller-pickups/${row.id}/collected`, {
                        shipmentIds: (row.expected ?? []).map(Number),
                      }),
                      'The collection is recorded.',
                    )}
                  >
                    Collected
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={async () => say(
                      await call(`/logistics/seller-pickups/${row.id}/missed`, { reasonCode: 'nothing to collect' }),
                      'The visit is recorded as missed and can be booked again.',
                    )}
                  >
                    Nothing collected
                  </Button>
                </div>
              ) : null),
            },
          ]}
          rows={pickups?.pickups ?? []}
          empty="No collection is booked."
        />
        <div className="grid gap-4 md:grid-cols-5 items-end mt-4">
          <Field label="Seller" required>
            <Input aria-label="Pickup seller" value={vendorId} onChange={(e) => setVendorId(e.target.value)} />
          </Field>
          <Field label="Date" required>
            <Input aria-label="Pickup date" type="date" value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
          </Field>
          <Field label="From">
            <Input aria-label="Pickup from" value={fromTime} onChange={(e) => setFromTime(e.target.value)} />
          </Field>
          <Field label="Until">
            <Input aria-label="Pickup until" value={toTime} onChange={(e) => setToTime(e.target.value)} />
          </Field>
          <Button onClick={async () => say(
            await call('/logistics/seller-pickups', {
              vendorId: Number(vendorId), date: pickupDate, from: fromTime || null, to: toTime || null,
            }),
            'The collection is booked and the seller has been told.',
          )}
          >
            Book a collection
          </Button>
        </div>
        <Citation>
          The address is the seller location that asked to be collected from, and the seller is
          told the date and the window.
        </Citation>
      </Panel>

      <Panel
        title="Parcels dropped off at the counter"
        subtitle="A parcel that is not expected is refused, and the attempt is kept."
      >
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Parcel label" required>
            <Input aria-label="Drop-off code" value={dropCode} onChange={(e) => setDropCode(e.target.value)} />
          </Field>
          <Field label="Weight on the scale">
            <Input aria-label="Drop-off weight" type="number" step="0.01" value={dropWeight} onChange={(e) => setDropWeight(e.target.value)} />
          </Field>
          <Button onClick={async () => {
            const res = await call('/logistics/drop-off/accept', {
              code: dropCode, weightKg: dropWeight === '' ? null : Number(dropWeight),
            });
            say(res, res?.weight?.flagged
              ? 'The parcel is accepted. The weight differs from the one declared, so it is flagged.'
              : 'The parcel is accepted and the seller has a receipt.');
          }}
          >
            Accept the parcel
          </Button>
        </div>
        <Grid
          className="mt-4"
          columns={[
            { header: 'Label', render: (row) => row.code },
            { header: 'Parcel', render: (row) => (row.shipmentId ?? '-') },
            {
              header: 'Outcome',
              render: (row) => (
                <Badge tone={row.outcome === 'accepted' ? 'success' : 'danger'}>{row.outcome}</Badge>
              ),
            },
            { header: 'Declared', render: (row) => (row.declaredWeightKg ?? '-') },
            { header: 'On the scale', render: (row) => (row.capturedWeightKg ?? '-') },
            { header: 'Difference', render: (row) => (row.weightDifferenceKg ?? '-') },
            { header: 'Flagged', render: (row) => (row.weightFlagged ? 'yes' : '-') },
            { header: 'Staff', render: (row) => (row.staff ?? '-') },
            { header: 'When', render: (row) => when(row.atUtc) },
          ]}
          rows={attempts?.attempts ?? []}
          empty="Nothing has been dropped off."
        />
      </Panel>

      <Panel title={`Hub routes (${(routes?.routes ?? []).length})`} subtitle="The hubs a parcel is expected to pass, in order.">
        <Grid
          columns={[
            { header: 'Route', render: (row) => row.code },
            { header: 'Name', render: (row) => (row.name ?? '-') },
            { header: 'Hubs', render: (row) => (row.hubs ?? []).join(' → ') },
            {
              header: '',
              render: (row) => (
                <Button
                  variant="secondary"
                  onClick={async () => {
                    const res = await api.get(`/logistics/hub-routes/${row.code}/missed-scans`)
                      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
                    setNotice(res?.ok === true
                      ? {
                        tone: (res.flagged ?? []).length > 0 ? 'warning' : 'success',
                        text: (res.flagged ?? []).length > 0
                          ? `${res.flagged.length} parcel(s) missed a hand-over scan and are waiting for review.`
                          : 'Every parcel on this route was scanned at each hub.',
                      }
                      : { tone: 'warning', text: res?.message ?? 'That route could not be checked.' });
                  }}
                >
                  Check for missed scans
                </Button>
              ),
            },
          ]}
          rows={routes?.routes ?? []}
          empty="No hub route is configured."
        />
        <div className="grid gap-4 md:grid-cols-3 items-end mt-4">
          <Field label="Route" required>
            <Input aria-label="Hub route code" value={hubCode} onChange={(e) => setHubCode(e.target.value)} />
          </Field>
          <Field label="Hubs in order">
            <Input aria-label="Hubs in order" value={hubList} onChange={(e) => setHubList(e.target.value)} />
          </Field>
          <Button onClick={async () => say(
            await call('/logistics/hub-routes', {
              code: hubCode,
              hubs: hubList.split(',').map((h) => h.trim()).filter(Boolean),
            }),
            'The hub route is saved.',
          )}
          >
            Save the route
          </Button>
        </div>
        <Citation>
          A scan that names a hub no route knows is not applied: it waits with the other events
          that need a person to look at them.
        </Citation>
      </Panel>

      <Panel title={`Rounds (${(lists?.lists ?? []).length})`}>
        <Grid
          columns={[
            { header: 'Round', render: (row) => row.id },
            { header: 'Courier', render: (row) => (row.courierName || row.courierId) },
            { header: 'Date', render: (row) => row.date },
            { header: 'Made', render: (row) => when(row.createdOnUtc) },
          ]}
          rows={lists?.lists ?? []}
          empty="No round has been planned."
        />
        <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
          <Field label="Courier" required>
            <Input aria-label="Round courier" value={courierId} onChange={(e) => setCourierId(e.target.value)} />
          </Field>
          <Field label="Date" required>
            <Input aria-label="Round date" type="date" value={routeDate} onChange={(e) => setRouteDate(e.target.value)} />
          </Field>
          <Field label="Parcels">
            <Input aria-label="Round parcels" value={routeShipments} onChange={(e) => setRouteShipments(e.target.value)} />
          </Field>
          <Button onClick={async () => say(
            await call('/logistics/route-lists', {
              courierId: Number(courierId),
              date: routeDate,
              shipmentIds: routeShipments.split(',').map((s) => Number(s.trim())).filter(Boolean),
            }),
            'The round is planned and every stop is assigned.',
          )}
          >
            Plan the round
          </Button>
        </div>
        <Citation>
          With no routing service of our own the stops are put in postal-code and street order;
          operations can give any order instead.
        </Citation>
      </Panel>
    </AdminPage>
  );
}

/* ============================================ the courier's own page ============ */

/**
 * The courier's own page. Section 11.1 calls this a mobile or field page, not an admin screen, so
 * it is served on its own in one column with large targets, outside the administration shell: a
 * courier holds no admin access. The app itself is external and still being decided.
 */
export function FieldRound() {
  const [listId, setListId] = useState('');
  const [round, setRound] = useState(null);
  const [notice, setNotice] = useState(null);
  const [recipient, setRecipient] = useState('');
  const [reason, setReason] = useState('');

  const open = async (id) => {
    const res = await api.get(`/logistics/route-lists/${id}`)
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setRound(res);
    if (res?.ok !== true) setNotice({ tone: 'warning', text: res?.message ?? 'That round could not be opened.' });
    else setNotice(null);
  };

  const act = async (path, bodyData, done) => {
    const res = await api.post(path, bodyData)
      .catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    if (round?.list?.id) await open(round.list.id);
  };

  return (
    <div className="min-h-screen bg-nop-bg">
      <header className="bg-nop-panel border-b border-nop-border px-4 py-3">
        <h1 className="text-[17px] font-semibold">My round</h1>
        <p className="text-[12.5px] text-nop-muted mt-0.5">
          The parcels on this round, in the order they are to be delivered.
        </p>
      </header>
      <main className="p-4 max-w-2xl mx-auto space-y-4">
        {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

        <Panel title="Open a round">
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] items-end">
            <Field label="Round" required>
              <Input aria-label="Round" value={listId} onChange={(e) => setListId(e.target.value)} />
            </Field>
            <Button onClick={() => open(Number(listId))}>Open</Button>
          </div>
        </Panel>

        {round?.ok === true ? (
          <Panel
            title={`${round.list.date} \u00b7 ${round.items.length} stop(s)`}
            subtitle={round.list.courierName ? `Courier: ${round.list.courierName}` : null}
          >
            <div className="mb-4">
              <Button onClick={() => act(`/logistics/route-lists/${round.list.id}/start`, {}, 'The round has started and every buyer has been told.')}>
                Start the round
              </Button>
            </div>
            <Grid
              columns={[
                { header: 'Stop', render: (row) => row.sequence },
                { header: 'Order', render: (row) => (row.orderNumber ?? '-') },
                { header: 'Parcel', render: (row) => row.shipmentId },
                {
                  header: 'State',
                  render: (row) => <Badge tone={stopTone[row.status] ?? 'default'}>{row.status}</Badge>,
                },
                { header: 'Reason', render: (row) => (row.reasonCode ?? '-') },
                {
                  header: '',
                  render: (row) => (row.status === 'OutForDelivery' ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => act(
                          `/logistics/route-items/${row.id}/delivered`,
                          { method: 'courier confirmation', recipientName: recipient || null },
                          'Delivered, with the proof stored.',
                        )}
                      >
                        Delivered
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => act(
                          `/logistics/route-items/${row.id}/failed`,
                          { reasonCode: reason || 'not at home' },
                          'The attempt is recorded and the buyer can choose another time.',
                        )}
                      >
                        Could not deliver
                      </Button>
                    </div>
                  ) : null),
                },
              ]}
              rows={round.items}
              empty="This round has no stops."
            />
            <div className="grid gap-3 sm:grid-cols-2 items-end mt-4">
              <Field label="Who took it">
                <Input aria-label="Who took it" value={recipient} onChange={(e) => setRecipient(e.target.value)} />
              </Field>
              <Field label="Why it could not be delivered">
                <Input aria-label="Why it could not be delivered" value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
            </div>
            <Citation>
              A round belongs to one courier. The proof is stored with the delivery, and the
              delivery itself is recorded once.
            </Citation>
          </Panel>
        ) : null}
      </main>
    </div>
  );
}

/* ============================================ the KPI dashboard ================= */

export function AdminLogisticsKpis() {
  const [board, setBoard] = useState(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [carrier, setCarrier] = useState('');
  const [area, setArea] = useState('');
  const [serviceLevel, setServiceLevel] = useState('');

  const load = useCallback(() => {
    api.get(`/logistics/kpis${qs({
      from, to, carrier, area, serviceLevel,
    })}`)
      .then(setBoard)
      .catch((err) => setBoard({ ok: false, denied: err.status === 403 }));
  }, [from, to, carrier, area, serviceLevel]);
  useEffect(load, [load]);

  const figure = (title, value, unit, detail) => (
    <div className="rounded border border-nop-border p-4">
      <div className="text-[12.5px] text-nop-muted">{title}</div>
      <div className="text-2xl font-semibold mt-1">
        {value === null || value === undefined ? 'no data' : `${value}${unit ?? ''}`}
      </div>
      <div className="text-[11.5px] text-nop-muted mt-1">{detail}</div>
    </div>
  );

  return (
    <AdminPage
      title="Delivery performance"
      intro="How much arrived when it was promised, how much arrived at all, and how long it took."
    >
      {crumb({ label: 'Reports' }, { label: 'Delivery performance' })}
      {board === null ? <Spinner /> : null}
      {board?.denied === true ? (
        <Alert tone="warning">This dashboard is for logistics staff.</Alert>
      ) : null}

      {board?.ok === true ? (
        <>
          <Panel title="The period and the filters">
            <div className="grid gap-4 md:grid-cols-5 items-end">
              <Field label="From">
                <Input aria-label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label="Until">
                <Input aria-label="Until" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </Field>
              <Field label="Carrier">
                <Input aria-label="Carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} />
              </Field>
              <Field label="Service level">
                <Input aria-label="Service level" value={serviceLevel} onChange={(e) => setServiceLevel(e.target.value)} />
              </Field>
              <Field label="Area">
                <Input aria-label="Area" value={area} onChange={(e) => setArea(e.target.value)} />
              </Field>
            </div>
          </Panel>

          <Panel title={`${board.shipments} parcel(s) in the period`}>
            <div className="grid gap-4 md:grid-cols-3">
              {figure(
                'Arrived when promised',
                board.onTimeRate.value,
                '%',
                `${board.onTimeRate.onTime} of ${board.onTimeRate.delivered} parcels with a promise`,
              )}
              {figure(
                'Arrived at all',
                board.deliverySuccessRate.value,
                '%',
                `${board.deliverySuccessRate.succeeded} of ${board.deliverySuccessRate.ended} parcels that ended`,
              )}
              {figure(
                'Time on the road',
                board.averageTransitTime.value,
                ' days',
                `${board.averageTransitTime.counted} parcel(s) counted`,
              )}
            </div>
            <Citation>
              {board.catalogueHostInstalled
                ? 'The figures use the definitions of the active catalogue, so this page and the reports agree.'
                : 'The analytics module is not part of this prototype, so the figures use the definitions written for its catalogue. This page and the reports will agree once it is in place.'}
            </Citation>
          </Panel>

          {[['By carrier', board.byCarrier], ['By service level', board.byServiceLevel], ['By area', board.byArea]]
            .map(([title, rows]) => (
              <Panel key={title} title={title}>
                <Grid
                  columns={[
                    { header: title.replace('By ', ''), render: (row) => row.value },
                    { header: 'Delivered', render: (row) => row.delivered },
                    { header: 'With a promise', render: (row) => row.promised },
                    { header: 'On time', render: (row) => row.onTime },
                    {
                      header: 'On-time rate',
                      render: (row) => (row.onTimeRate === null ? 'no data' : `${row.onTimeRate}%`),
                    },
                  ]}
                  rows={rows}
                  empty="Nothing in this period."
                />
              </Panel>
            ))}

          <Panel title="How each figure is worked out">
            <Grid
              columns={[
                { header: 'Figure', render: (row) => row.name },
                { header: 'Worked out as', render: (row) => row.formula },
                { header: 'Unit', render: (row) => row.unit },
                { header: 'State', render: (row) => <Badge tone="default">{row.status ?? 'Draft'}</Badge> },
              ]}
              rows={board.definitions ?? []}
              empty="No definition is loaded."
            />
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

export default AdminLogisticsTasks;
