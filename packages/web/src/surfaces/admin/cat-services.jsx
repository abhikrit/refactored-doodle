// nopCommerce administration - batch H of PRD-CAT section 11.1:
//
//   Product edit: service details, slots, location   CAT-026, CAT-027, CAT-028
//   (the product page's own delivery promise is on the storefront, CAT-031)

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Checkbox, Citation, Field, Grid, Input, KeyValue, Panel, Select, Spinner,
  Textarea,
} from '../../ui/nop/kit.jsx';

const day = (value) => (value ? new Date(value).toLocaleString() : '-');

/** CAT-026, CAT-027 and CAT-028 on the product edit page. */
export function ServiceTab({ productId, onChanged }) {
  const [service, setService] = useState(null);
  const [slots, setSlots] = useState(null);
  const [bookings, setBookings] = useState(null);
  const [location, setLocation] = useState(null);
  const [outlets, setOutlets] = useState([]);
  const [notice, setNotice] = useState(null);
  const [slot, setSlot] = useState({
    start: '', hours: 1, capacity: 1, storePickupPointId: '',
  });
  const [point, setPoint] = useState({ latitude: '', longitude: '' });

  const load = useCallback(() => {
    api.get(`/catalogue/services/${productId}`).then(setService).catch(() => setService(null));
    api.get(`/catalogue/products/${productId}/slots?days=60`).then(setSlots).catch(() => setSlots(null));
    api.get(`/catalogue/bookings?productId=${productId}`).then(setBookings).catch(() => setBookings(null));
    api.get(`/catalogue/products/${productId}/location`).then(setLocation).catch(() => setLocation(null));
    api.get('/logistics/pickup-points').then((d) => setOutlets(Array.isArray(d) ? d : (d.points ?? []))).catch(() => setOutlets([]));
  }, [productId]);
  useEffect(load, [load]);

  const addSlot = async () => {
    const start = new Date(slot.start);
    const res = await api.post(`/catalogue/products/${productId}/slots`, {
      slots: [{
        start: start.toISOString(),
        end: new Date(start.getTime() + Number(slot.hours) * 3600000).toISOString(),
        capacity: Number(slot.capacity),
        storePickupPointId: slot.storePickupPointId === '' ? null : Number(slot.storePickupPointId),
      }],
    }).catch((err) => ({ ok: false, message: err.message }));
    if (res.ok !== true || res.written === 0) {
      setNotice({
        tone: 'warning',
        text: res.refused?.[0]?.reason ?? res.message ?? 'The time was not added.',
      });
      load();
      return;
    }
    setNotice({ tone: 'success', text: 'Added. Shoppers can book it now.' });
    setSlot({
      start: '', hours: 1, capacity: 1, storePickupPointId: '',
    });
    load();
    onChanged?.();
  };

  const savePoint = async () => {
    const res = await api.post(`/catalogue/products/${productId}/location`, {
      latitude: point.latitude === '' ? null : Number(point.latitude),
      longitude: point.longitude === '' ? null : Number(point.longitude),
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? { tone: 'success', text: 'Saved.' }
      : { tone: 'warning', text: `${res.message ?? 'The place was not saved.'}${res.why ? ` (${res.why})` : ''}` });
    load();
  };

  const recordOutcome = async (bookingId, outcome) => {
    const res = await api.post(`/catalogue/bookings/${bookingId}/outcome`, { outcome })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? {
        tone: 'success',
        text: res.placeFreed
          ? 'Recorded. The place is free again.'
          : 'Recorded. The place stays taken.',
      }
      : { tone: 'warning', text: res.error ?? res.message ?? 'Nothing was recorded.' });
    load();
  };

  if (!slots) return <Spinner />;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {service?.ok && (
        <Panel title="The service">
          <KeyValue rows={[
            ['What kind', service.serviceType ?? 'not stated'],
            ['How it is delivered', service.deliveryMethod ?? 'not stated'],
            ['Where it is offered', (service.coverageAreas ?? []).join(', ') || 'anywhere'],
            ['Who may do it', (service.qualifications ?? []).join(', ') || 'not stated'],
            ['Price', service.price],
          ]}
          />
          {service.priceModel?.provided === false && (
            <p className="text-[12px] text-nop-muted mt-2">{service.priceModel.note}</p>
          )}
        </Panel>
      )}

      <Panel title="When it can be booked" bodyClass={(slots.slots ?? []).length === 0 ? '' : 'p-0'}>
        {(slots.slots ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">No times yet, so nobody can book.</p>
          : (
            <Grid
              columns={[
                { key: 'start', header: 'Starts', render: (s) => day(s.start) },
                { key: 'end', header: 'Ends', render: (s) => day(s.end) },
                { key: 'outlet', header: 'Where', render: (s) => s.outlet ?? 'at the customer' },
                { key: 'capacity', header: 'Places', align: 'right' },
                { key: 'placesLeft', header: 'Left', align: 'right' },
                {
                  key: 'full',
                  header: 'State',
                  render: (s) => (s.full ? <Badge tone="red">full</Badge> : <Badge tone="green">free</Badge>),
                },
              ]}
              rows={slots.slots}
              rowKey={(s) => s.slotId}
            />
          )}
        {slots.resourceChoice?.asked === false && (
          <p className="px-3 py-2 text-[12px] text-nop-muted">{slots.resourceChoice.note}</p>
        )}
      </Panel>

      <Panel title="Add a time">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Starts" required>
            <Input type="datetime-local" value={slot.start} onChange={(e) => setSlot({ ...slot, start: e.target.value })} />
          </Field>
          <Field label="How many hours" required>
            <Input type="number" step="0.5" value={slot.hours} onChange={(e) => setSlot({ ...slot, hours: e.target.value })} />
          </Field>
          <Field label="How many places" required>
            <Input type="number" value={slot.capacity} onChange={(e) => setSlot({ ...slot, capacity: e.target.value })} />
          </Field>
          <Field label="At which outlet" hint="Leave empty for a visit to the customer.">
            <Select value={slot.storePickupPointId} onChange={(e) => setSlot({ ...slot, storePickupPointId: e.target.value })}>
              <option value="">at the customer</option>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </Field>
        </div>
        <Button variant="brand" onClick={addSlot} disabled={slot.start === ''}>Add the time</Button>
        <Citation className="mt-3">
          A time cannot hold fewer places than the bookings already taken in it, and two shoppers who want the last
          place never both get it.
        </Citation>
      </Panel>

      <Panel title="Bookings" bodyClass={(bookings?.bookings ?? []).length === 0 ? '' : 'p-0'}>
        {(bookings?.bookings ?? []).length === 0
          ? <p className="text-[13px] text-nop-muted">Nobody has booked yet.</p>
          : (
            <Grid
              columns={[
                { key: 'id', header: 'Booking' },
                { key: 'slotId', header: 'Time' },
                {
                  key: 'status',
                  header: 'State',
                  render: (b) => (
                    <Badge tone={b.status === 'Confirmed' ? 'green' : (b.status === 'Held' ? 'amber' : 'slate')}>
                      {b.status}
                    </Badge>
                  ),
                },
                { key: 'outcome', header: 'How it went', render: (b) => b.outcome ?? '-' },
                {
                  key: 'record',
                  header: '',
                  align: 'right',
                  render: (b) => (b.status === 'Confirmed' ? (
                    <span className="flex gap-2 justify-end">
                      <Button size="sm" onClick={() => recordOutcome(b.id, 'Attended')}>They came</Button>
                      <Button size="sm" onClick={() => recordOutcome(b.id, 'NoShowCustomer')}>They did not</Button>
                      <Button size="sm" onClick={() => recordOutcome(b.id, 'CancelledByProvider')}>We cancelled</Button>
                    </span>
                  ) : null),
                },
              ]}
              rows={bookings.bookings}
              rowKey={(b) => b.id}
            />
          )}
      </Panel>

      <Panel title="Where it is">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Latitude" hint="Between -90 and 90.">
            <Input value={point.latitude} onChange={(e) => setPoint({ ...point, latitude: e.target.value })} />
          </Field>
          <Field label="Longitude" hint="Between -180 and 180.">
            <Input value={point.longitude} onChange={(e) => setPoint({ ...point, longitude: e.target.value })} />
          </Field>
        </div>
        <Button onClick={savePoint}>Save the place</Button>
        {location?.location && (
          <KeyValue
            className="mt-3"
            rows={[
              ['Saved as', location.shows],
              ['Shown on a map', location.mapShown ? `yes, with ${location.provider}` : 'no'],
            ]}
          />
        )}
        {location?.providerStated === false && (
          <p className="text-[12px] text-nop-muted mt-2">{location.note}</p>
        )}
      </Panel>
    </div>
  );
}
