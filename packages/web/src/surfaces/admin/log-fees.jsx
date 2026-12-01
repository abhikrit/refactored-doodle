// nopCommerce administration - batches B and C of PRD-LOG section 11.1 (Admin - configuration):
//
//   Fee tables           LOG-002   New (Configuration.ManageShippingSettings)
//   Delivery standards   LOG-005   New
//
// A fee table is versioned with an effective date: a new date is a new version, and an order keeps
// the version it was quoted with. The service level's cut-off, handling time and calendar are not
// edited here - they belong to the order module, which is their one source.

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
const WEEKDAYS = [['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['0', 'Sun']];

export function AdminDeliveryFees() {
  const [data, setData] = useState(null);
  const [standards, setStandards] = useState(null);
  const [methods, setMethods] = useState([]);
  const [areas, setAreas] = useState([]);
  const [notice, setNotice] = useState(null);

  // the fee-table form
  const [method, setMethod] = useState('');
  const [basis, setBasis] = useState('zone');
  const [from, setFrom] = useState('');
  const [baseFee, setBaseFee] = useState('');
  const [perKg, setPerKg] = useState('');
  const [rural, setRural] = useState('');
  const [pickup, setPickup] = useState('');

  // the standard form
  const [stdMethod, setStdMethod] = useState('');
  const [stdArea, setStdArea] = useState('');
  const [transitMin, setTransitMin] = useState('');
  const [transitMax, setTransitMax] = useState('');
  const [departures, setDepartures] = useState([]);

  // the label and S10 panel
  const [symbology, setSymbology] = useState('');
  const [printerLanguage, setPrinterLanguage] = useState('');
  const [series, setSeries] = useState([]);
  const [indicator, setIndicator] = useState('');
  const [country, setCountry] = useState('');
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');

  // the quote panel
  const [checkDistrict, setCheckDistrict] = useState('');
  const [checkWeight, setCheckWeight] = useState('5');
  const [checkSubtotal, setCheckSubtotal] = useState('100');
  const [check, setCheck] = useState(null);

  const load = useCallback(() => {
    api.get('/logistics/fee-tables')
      .then(setData)
      .catch((err) => setData({ denied: err.status === 403 }));
    api.get('/logistics/delivery-standards')
      .then(setStandards)
      .catch(() => setStandards({ standards: [], serviceLevels: [] }));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    api.get('/logistics/methods').then((d) => setMethods(d ?? [])).catch(() => setMethods([]));
    api.get('/logistics/service-areas').then((d) => setAreas(d.areas ?? [])).catch(() => setAreas([]));
    api.get('/logistics/s10-series').then((d) => setSeries(d.series ?? [])).catch(() => setSeries([]));
    api.get('/logistics/label-symbology')
      .then((d) => setSymbology(d.symbology ?? ''))
      .catch(() => setSymbology(''));
  }, []);

  const say = (res, done) => {
    setNotice(res?.ok === true
      ? { tone: 'success', text: done }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const addTable = async () => {
    const components = [];
    if (baseFee !== '') components.push({ type: 'base', amount: Number(baseFee) });
    if (perKg !== '') components.push({ type: 'weight band', from: 0, to: 1000, rate: Number(perKg) });
    if (rural !== '') components.push({ type: 'location type', locationType: 'rural', amount: Number(rural) });
    if (pickup !== '') components.push({ type: 'pickup', amount: Number(pickup) });
    const res = await api.post('/logistics/fee-tables', {
      shippingMethodId: method === '' ? null : Number(method),
      basis,
      effectiveFromUtc: from ? new Date(from).toISOString() : null,
      components,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, `Saved as version ${res?.version ?? 1}. Orders already quoted keep the version they used.`);
  };

  const addStandard = async () => {
    const res = await api.post('/logistics/delivery-standards', {
      shippingMethodId: stdMethod === '' ? null : Number(stdMethod),
      serviceAreaId: stdArea === '' ? null : Number(stdArea),
      transitMin: transitMin === '' ? null : Number(transitMin),
      transitMax: transitMax === '' ? null : Number(transitMax),
      departureWeekdays: departures.length > 0 ? departures.map(Number) : null,
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    say(res, 'The delivery standard has been saved. The cut-off, the handling time and the working calendar stay with the order module.');
  };

  const saveLabelSettings = async () => {
    const results = [];
    for (const [key, value] of [
      ['log.labelsymbology', symbology],
      ['log.printerlanguage', printerLanguage],
    ]) {
      if (value === '') continue;
      // eslint-disable-next-line no-await-in-loop
      results.push(await api.post('/platform/change-control/settings', { key, value, storeId: 1 })
        .catch((err) => ({ ok: false, message: err.data?.message ?? err.message })));
    }
    say(results.every((r) => r?.ok !== false) ? { ok: true } : results.find((r) => r?.ok === false),
      'The label settings have been saved.');
  };

  const addSeries = async () => {
    const res = await api.post('/logistics/s10-series', {
      serviceIndicator: indicator,
      countryCode: country,
      rangeFrom: rangeFrom === '' ? null : Number(rangeFrom),
      rangeTo: rangeTo === '' ? null : Number(rangeTo),
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    if (res?.ok === true) {
      const list = await api.get('/logistics/s10-series').catch(() => ({ series: [] }));
      setSeries(list.series ?? []);
    }
    say(res, 'The S10 series has been saved.');
  };

  const runCheck = async () => {
    const answer = await api.post('/logistics/shipping-options', {
      address: { county: checkDistrict },
      weightKg: Number(checkWeight || 0),
      subtotal: Number(checkSubtotal || 0),
    }).catch((err) => ({ ok: false, message: err.data?.message ?? err.message }));
    setCheck(answer);
  };

  return (
    <AdminPage
      title="Delivery fees and standards"
      intro="The fee tables the delivery step quotes from, their versions, the partner revenue share and the transit standards behind the expected delivery dates."
    >
      {crumb({ label: 'Delivery fees and standards' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {data === null ? <Spinner /> : null}
      {data?.denied === true ? (
        <Alert tone="warning">This screen is for the people who manage shipping settings.</Alert>
      ) : null}

      {data?.tables ? (
        <>
          <Panel title={`Fee tables (${data.tables.length})`} subtitle={data.rateMethod?.note ?? undefined}>
            <Grid
              columns={[
                {
                  header: 'Service level',
                  render: (row) => (methods.find((m) => Number(m.id) === Number(row.shippingMethodId))?.name
                    ?? `#${row.shippingMethodId}`),
                },
                { header: 'Basis', render: (row) => row.basis },
                { header: 'Version', render: (row) => row.version },
                { header: 'In force from', render: (row) => day(row.effectiveFromUtc) },
                { header: 'From the tariff sync', render: (row) => row.externalKey ?? '-' },
                {
                  header: 'Components',
                  render: (row) => (row.components ?? [])
                    .map((c) => `${c.type}${c.rate ? ` ${c.rate}/unit` : ''}${c.amount ? ` ${c.amount}` : ''}`)
                    .join(' + '),
                },
              ]}
              rows={data.tables}
              empty="No fee table is set up, so no delivery fee can be quoted."
            />
            <div className="grid gap-4 md:grid-cols-4 items-end mt-4">
              <Field label="Service level" required>
                <Select aria-label="Service level" value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="">Choose a service level</option>
                  {methods.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              </Field>
              <Field label="Basis">
                <Select aria-label="Basis" value={basis} onChange={(e) => setBasis(e.target.value)}>
                  <option value="zone">zone</option>
                  <option value="distance">distance</option>
                </Select>
              </Field>
              <Field label="In force from" hint="A new date is a new version.">
                <Input aria-label="In force from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label="Base fee">
                <Input aria-label="Base fee" type="number" step="0.01" value={baseFee} onChange={(e) => setBaseFee(e.target.value)} />
              </Field>
              <Field label="Per kilogram">
                <Input aria-label="Per kilogram" type="number" step="0.01" value={perKg} onChange={(e) => setPerKg(e.target.value)} />
              </Field>
              <Field label="Rural surcharge">
                <Input aria-label="Rural surcharge" type="number" step="0.01" value={rural} onChange={(e) => setRural(e.target.value)} />
              </Field>
              <Field label="Collection fee">
                <Input aria-label="Collection fee" type="number" step="0.01" value={pickup} onChange={(e) => setPickup(e.target.value)} />
              </Field>
              <Button onClick={addTable}>Add fee table version</Button>
            </div>
            <Citation>
              The fee is the sum of the components that apply, each rounded to the smallest unit of
              the currency. A collection uses the collection fee and the outlet's own fee only.
            </Citation>
          </Panel>

          <Panel title={`Partner revenue share (${(data.partnerShareRules ?? []).length})`}>
            <Grid
              columns={[
                { header: 'Partner', render: (row) => `#${row.partnerId}` },
                {
                  header: 'Service level',
                  render: (row) => (methods.find((m) => Number(m.id) === Number(row.shippingMethodId))?.name
                    ?? `#${row.shippingMethodId}`),
                },
                { header: 'Share', render: (row) => (row.basis === 'percent' ? `${row.value}%` : row.value) },
                { header: 'Version', render: (row) => row.version },
                { header: 'In force from', render: (row) => day(row.effectiveFromUtc) },
              ]}
              rows={data.partnerShareRules ?? []}
              empty="No revenue-share rule is set up; a shipment assigned to a partner is then listed below."
            />
          </Panel>

          <Panel title={`Configuration exceptions (${(data.exceptions ?? []).length})`}>
            <Grid
              columns={[
                { header: 'What happened', render: (row) => row.kind },
                { header: 'When', render: (row) => (row.atUtc ? new Date(row.atUtc).toLocaleString() : '-') },
                {
                  header: 'Where',
                  render: (row) => [row.district, row.externalKey, row.shipmentId ? `shipment ${row.shipmentId}` : null,
                    row.orderId ? `order ${row.orderId}` : null].filter(Boolean).join(', ') || '-',
                },
              ]}
              rows={data.exceptions ?? []}
              empty="Nothing needs attention."
            />
          </Panel>
        </>
      ) : null}

      {standards?.standards ? (
        <Panel title={`Delivery standards (${standards.standards.length})`}>
          <Grid
            columns={[
              {
                header: 'Service level',
                render: (row) => (methods.find((m) => Number(m.id) === Number(row.shippingMethodId))?.name
                  ?? `#${row.shippingMethodId}`),
              },
              {
                header: 'Destination area',
                render: (row) => (row.serviceAreaId
                  ? (areas.find((a) => Number(a.id) === Number(row.serviceAreaId))?.county ?? `#${row.serviceAreaId}`)
                  : 'any'),
              },
              { header: 'Transit days', render: (row) => `${row.transitMin} to ${row.transitMax}` },
              {
                header: 'Departs on',
                render: (row) => ((row.departureWeekdays ?? []).length === 0
                  ? 'every working day'
                  : row.departureWeekdays.map((d) => WEEKDAYS.find(([v]) => Number(v) === Number(d))?.[1] ?? d).join(', ')),
              },
            ]}
            rows={standards.standards}
            empty="No delivery standard is set up, so the expected date falls back to the transit days of the rate."
          />
          <div className="grid gap-4 md:grid-cols-5 items-end mt-4">
            <Field label="Service level" required>
              <Select aria-label="Standard service level" value={stdMethod} onChange={(e) => setStdMethod(e.target.value)}>
                <option value="">Choose a service level</option>
                {methods.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            </Field>
            <Field label="Destination area">
              <Select aria-label="Destination area" value={stdArea} onChange={(e) => setStdArea(e.target.value)}>
                <option value="">Any area</option>
                {areas.filter((a) => a.county).map((a) => <option key={a.id} value={a.id}>{a.county}</option>)}
              </Select>
            </Field>
            <Field label="Transit days, least" required>
              <Input aria-label="Transit days, least" type="number" value={transitMin} onChange={(e) => setTransitMin(e.target.value)} />
            </Field>
            <Field label="Transit days, most" required>
              <Input aria-label="Transit days, most" type="number" value={transitMax} onChange={(e) => setTransitMax(e.target.value)} />
            </Field>
            <Field label="Departs on" hint="Nothing chosen means every working day.">
              <select
                multiple
                aria-label="Departs on"
                value={departures}
                onChange={(e) => setDepartures([...e.target.selectedOptions].map((o) => o.value))}
                className="w-full border border-nop-border rounded-sm px-2 py-1 text-[13px] h-24 bg-white"
              >
                {WEEKDAYS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            <Button onClick={addStandard}>Add delivery standard</Button>
          </div>
          <Citation>
            The cut-off time, the handling time and the working-day calendar of each service level
            are kept with the order module, which is their one source. This screen keeps none of
            them.
          </Citation>
          {(standards.serviceLevels ?? []).length > 0 && (
            <div className="mt-4">
              <Grid
                columns={[
                  {
                    header: 'Service level',
                    render: (row) => (methods.find((m) => Number(m.id) === Number(row.shippingMethodId))?.name
                      ?? `#${row.shippingMethodId}`),
                  },
                  { header: 'Cut-off', render: (row) => row.cutOffTime ?? '-' },
                  { header: 'Handling days', render: (row) => row.handlingTimeDays ?? '-' },
                  { header: 'Collection deadline (days)', render: (row) => row.pickupDeadlineDays ?? '-' },
                  {
                    header: 'Working days',
                    render: (row) => ((row.workingWeekdays ?? []).length === 0
                      ? 'not stated'
                      : row.workingWeekdays.map((d) => WEEKDAYS.find(([v]) => Number(v) === Number(d))?.[1] ?? d).join(', ')),
                  },
                ]}
                rows={standards.serviceLevels}
                empty=""
              />
            </div>
          )}
        </Panel>
      ) : null}

      <Panel title="Labels and postal identifiers">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="Barcode symbology" hint="No symbology is stated in the specification.">
            <Select aria-label="Barcode symbology" value={symbology} onChange={(e) => setSymbology(e.target.value)}>
              <option value="">Not stated</option>
              <option value="Code128">Code128</option>
              <option value="Code39">Code39</option>
              <option value="QR">QR</option>
              <option value="DataMatrix">DataMatrix</option>
            </Select>
          </Field>
          <Field label="Printer language" hint="ZPL for Zebra-type printers.">
            <Input aria-label="Printer language" value={printerLanguage} onChange={(e) => setPrinterLanguage(e.target.value)} />
          </Field>
          <Button onClick={saveLabelSettings}>Save label settings</Button>
          <div />
          <Field label="Service indicator">
            <Input aria-label="Service indicator" value={indicator} onChange={(e) => setIndicator(e.target.value)} placeholder="RA" />
          </Field>
          <Field label="Country code">
            <Input aria-label="Country code" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="MW" />
          </Field>
          <Field label="Serial from">
            <Input aria-label="Serial from" type="number" value={rangeFrom} onChange={(e) => setRangeFrom(e.target.value)} />
          </Field>
          <Field label="Serial to">
            <Input aria-label="Serial to" type="number" value={rangeTo} onChange={(e) => setRangeTo(e.target.value)} />
          </Field>
          <Button onClick={addSeries}>Add S10 series</Button>
        </div>
        {(series ?? []).length > 0 && (
          <div className="mt-4">
            <Grid
              columns={[
                { header: 'Series', render: (row) => `${row.serviceIndicator}${row.countryCode}` },
                { header: 'From', render: (row) => row.rangeFrom },
                { header: 'To', render: (row) => row.rangeTo },
                { header: 'Next serial', render: (row) => row.nextSerial },
                {
                  header: 'State',
                  render: (row) => (Number(row.nextSerial) > Number(row.rangeTo)
                    ? <Badge tone="danger">exhausted</Badge>
                    : <Badge tone="success">in use</Badge>),
                },
              ]}
              rows={series}
              empty=""
            />
          </div>
        )}
        <Citation>
          An international postal parcel takes the next serial of its series, with its check digit,
          and that identifier is the barcode on the label.
        </Citation>
      </Panel>

      <Panel title="What a shopper would be quoted">
        <div className="grid gap-4 md:grid-cols-4 items-end">
          <Field label="District">
            <Input aria-label="Quote district" value={checkDistrict} onChange={(e) => setCheckDistrict(e.target.value)} />
          </Field>
          <Field label="Weight (kg)">
            <Input aria-label="Quote weight" type="number" step="0.01" value={checkWeight} onChange={(e) => setCheckWeight(e.target.value)} />
          </Field>
          <Field label="Order value">
            <Input aria-label="Quote order value" type="number" step="0.01" value={checkSubtotal} onChange={(e) => setCheckSubtotal(e.target.value)} />
          </Field>
          <Button onClick={runCheck}>Quote</Button>
        </div>
        {check && (
          <div className="mt-4">
            {check.stopped ? <Alert tone="warning">{check.message?.text}</Alert> : (
              <Grid
                columns={[
                  { header: 'Service level', render: (row) => row.name },
                  { header: 'Fee', render: (row) => row.fee },
                  {
                    header: 'Made of',
                    render: (row) => (row.components ?? []).map((c) => `${c.label} ${c.amount}`).join(' + '),
                  },
                  { header: 'Version', render: (row) => row.feeTableVersion ?? '-' },
                  {
                    header: 'Expected',
                    render: (row) => (row.earliest ? `${row.earliest} to ${row.latest}` : 'not available'),
                  },
                  {
                    header: 'Free delivery',
                    render: (row) => (row.freeDelivery ? <Badge tone="success">yes</Badge> : '-'),
                  },
                ]}
                rows={check.options ?? []}
                empty="No service level is offered for that district."
              />
            )}
          </div>
        )}
      </Panel>
    </AdminPage>
  );
}

export default AdminDeliveryFees;
