// nopCommerce administration - batch G of PRD-SRC section 11.1:
//
//   Popular search terms report (native); analytics plugin configuration   SRC-021   Native
//
// The report is the native one: the SearchTerm rows the search path writes, counted by keyword.
// The configuration panels are the two bundled widgets. The measurement key is written here and
// never read back: the server returns only whether one is set.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { AdminPage } from '../../ui/nop/shells.jsx';
import {
  Alert, Badge, Breadcrumb, Button, Citation, Field, Grid, Input, Panel, Spinner,
} from '../../ui/nop/kit.jsx';

const crumb = (...items) => (
  <Breadcrumb items={[{ label: 'Dashboard', to: '/admin' }, { label: 'Reports' }, ...items]} />
);

export function AdminSearchTerms() {
  const [report, setReport] = useState(null);
  const [configuration, setConfiguration] = useState(null);
  const [notice, setNotice] = useState(null);
  const [googleId, setGoogleId] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [pixelId, setPixelId] = useState('');

  const load = useCallback(() => {
    api.get('/search/analytics/search-terms')
      .then(setReport)
      .catch((err) => setReport({ denied: err.status === 403, message: err.message }));
    api.get('/search/analytics/configuration')
      .then(setConfiguration)
      .catch(() => setConfiguration(null));
  }, []);
  useEffect(load, [load]);

  const saveGoogle = async () => {
    const res = await api.post('/search/analytics/google', {
      googleId: googleId === '' ? null : googleId,
      apiSecret: apiSecret === '' ? null : apiSecret,
    }).catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    setApiSecret('');
    setNotice(res?.ok === true
      ? {
        tone: 'success',
        text: 'The analytics property has been saved. The measurement key is stored as a secret and is never shown again or written into a configuration pack.',
      }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const savePixel = async () => {
    const res = await api.post('/search/analytics/pixel', { pixelId })
      .catch((err) => ({ ok: false, message: err.body?.message ?? err.message }));
    setNotice(res?.ok === true
      ? { tone: 'success', text: 'The pixel has been saved.' }
      : { tone: 'warning', text: res?.message ?? 'Nothing was changed.' });
    load();
  };

  const ga = configuration?.googleAnalytics;
  const fb = configuration?.facebookPixel;

  return (
    <AdminPage title="Popular search terms">
      {crumb({ label: 'Popular search terms' })}
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {report === null ? <Spinner /> : null}
      {report?.denied === true ? (
        <Alert tone="warning">This report is for the people who manage the shop settings.</Alert>
      ) : null}

      {report?.terms ? (
        <Panel title={`Search terms (${report.terms.length})`} subtitle="What shoppers searched for, most searched first.">
          <Grid
            columns={[
              { header: 'Term', render: (row) => row.keyword },
              { header: 'Searches', render: (row) => row.count },
            ]}
            rows={report.terms}
            empty="Nobody has searched yet."
          />
          <Citation>
            The rows are the search records the storefront writes, counted for this store. A term a
            shopper removed from their own recent searches is still counted here.
          </Citation>
        </Panel>
      ) : null}

      {configuration ? (
        <>
          <Panel title="Google Analytics" subtitle="The bundled widget that sends page and e-commerce events.">
            <div className="flex flex-wrap items-center gap-3 mb-4 text-[13px]">
              <Badge tone={ga.configured ? 'success' : 'default'}>
                {ga.configured ? 'configured' : 'not configured'}
              </Badge>
              {ga.configured && <span className="text-nop-muted">{ga.googleId}</span>}
              <Badge tone={ga.enableEcommerce ? 'success' : 'default'}>
                {ga.enableEcommerce ? 'e-commerce events on' : 'e-commerce events off'}
              </Badge>
              <Badge tone={ga.measurementKeySet ? 'success' : 'warning'}>
                {ga.measurementKeySet ? 'measurement key set' : 'no measurement key'}
              </Badge>
              <Badge tone={configuration.consent.analytics ? 'success' : 'warning'}>
                {configuration.consent.analytics ? 'this visitor accepted analytics' : 'this visitor has not accepted analytics'}
              </Badge>
            </div>
            <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto] items-end">
              <Field label="Measurement id">
                <Input aria-label="Measurement id" value={googleId} onChange={(e) => setGoogleId(e.target.value)} placeholder="G-XXXXXXXXXX" />
              </Field>
              <Field label="Measurement key" hint="Stored as a secret: never shown again and never written into a configuration pack.">
                <Input aria-label="Measurement key" type="password" value={apiSecret} onChange={(e) => setApiSecret(e.target.value)} />
              </Field>
              <Button onClick={saveGoogle}>Save</Button>
            </div>
            <Citation>
              Sending the order events from the server is switched on elsewhere, where the data
              protection profile of the country decides whether it is allowed at all.
            </Citation>
          </Panel>

          <Panel title="Facebook Pixel" subtitle="The bundled widget that sends page events.">
            <div className="flex flex-wrap items-center gap-3 mb-4 text-[13px]">
              <Badge tone={fb.configured ? 'success' : 'default'}>
                {fb.configured ? 'configured' : 'not configured'}
              </Badge>
              {fb.pixelId && <span className="text-nop-muted">{fb.pixelId}</span>}
              <Badge tone={configuration.consent.marketing ? 'success' : 'warning'}>
                {configuration.consent.marketing ? 'this visitor accepted marketing' : 'this visitor has not accepted marketing'}
              </Badge>
            </div>
            <div className="grid gap-4 md:grid-cols-[1fr_auto] items-end">
              <Field label="Pixel id">
                <Input aria-label="Pixel id" value={pixelId} onChange={(e) => setPixelId(e.target.value)} />
              </Field>
              <Button onClick={savePixel}>Save</Button>
            </div>
          </Panel>

          <Panel title="Scripts this visitor loads">
            <Grid
              columns={[
                { header: 'Widget', render: (row) => row.widget },
                { header: 'Cookie category', render: (row) => row.category },
                { header: 'Loaded', render: (row) => (row.loaded ? <Badge tone="success">yes</Badge> : <Badge tone="default">no</Badge>) },
              ]}
              rows={[
                ...(configuration.scripts ?? []).map((x) => ({ ...x, loaded: true })),
                ...(configuration.withheld ?? []).map((x) => ({ ...x, loaded: false })),
              ]}
              empty="Neither widget is configured, so no script is loaded."
            />
            <Citation>
              A script is loaded only when the visitor has accepted the cookie category it needs.
            </Citation>
          </Panel>
        </>
      ) : null}
    </AdminPage>
  );
}

export default AdminSearchTerms;
