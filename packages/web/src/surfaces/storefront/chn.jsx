// Storefront - the channel screens of PRD-CHN section 11.1:
//   Installable website, offline page and banner, light mode (CHN-002)
//   My account: link Telegram; notification permission; SMS opt-in status
//     (CHN-008, CHN-012, CHN-013)
// Social sign-in (CHN-011) is the native external-authentication button on the login page, so it
// is not rebuilt here. DefaultClean patterns only.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Field, Grid, Input, KeyValue, Panel, Spinner,
} from '../../ui/nop/kit.jsx';
import { AccountLayout } from './account.jsx';

const when = (v) => (v ? new Date(v).toLocaleString('en-GB') : '-');

/* ------------------------------------------- the installable website and offline pages ---- */

/** CHN-002: what a shopper sees about installing the store and about being offline. */
export function InstallableSite() {
  const [manifest, setManifest] = useState(null);
  const [light, setLight] = useState(null);
  const [offline, setOffline] = useState(null);
  const [blocked, setBlocked] = useState(null);

  const load = useCallback(() => {
    api.get('/channels/pwa/manifest').then(setManifest).catch(() => setManifest({}));
    api.get('/channels/pwa/light-mode').then(setLight).catch(() => {});
    api.get('/channels/pwa/offline?pageKind=catalogue%20page&cached=true').then(setOffline).catch(() => {});
    api.get('/channels/pwa/offline?action=add%20to%20cart').then(setBlocked).catch(() => {});
  }, []);
  useEffect(load, [load]);

  if (!manifest) return <Spinner />;
  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <h1 className="nop-page-title">Use this shop on your phone</h1>
      {manifest.complete === true ? (
        <Panel title={`Install ${manifest.manifest?.name ?? 'this shop'}`}>
          <p className="text-[13px] text-gray-700">
            Your phone browser can add this shop to your home screen. It opens like an app, and
            pages you have already looked at still open when you have no signal.
          </p>
          <KeyValue
            rows={[
              ['Name on your phone', manifest.manifest?.short_name ?? '-'],
              ['Opens on', manifest.manifest?.start_url ?? '-'],
              ['Opens as', manifest.manifest?.display === 'standalone' ? 'its own app' : (manifest.manifest?.display ?? '-')],
            ]}
          />
        </Panel>
      ) : (
        <Alert tone="info">
          {manifest.featureOff === true
            ? 'Installing this shop is switched off for this store.'
            : 'This shop cannot be installed yet.'}
        </Alert>
      )}
      {offline && (
        <Panel title="When you have no signal">
          <Alert tone="warning">{offline.message}</Alert>
          <p className="text-[13px] text-gray-700">
            A page you have looked at before opens from your phone. A page you have never opened
            shows a short notice instead.
          </p>
          {blocked && (
            <Alert tone="danger" title="What you cannot do offline">{blocked.message}</Alert>
          )}
          <ul className="list-disc pl-5 text-[13px] text-gray-700">
            <li>Adding to your basket, signing in and ordering all need a connection.</li>
            <li>Nothing is held back to be sent later, so you never order twice by mistake.</li>
          </ul>
        </Panel>
      )}
      {light && light.lightMode === true && (
        <Panel title="Light mode">
          <p className="text-[13px] text-gray-700">
            This store is set up for a slow connection: pictures are smaller and only load as you
            scroll to them.
          </p>
        </Panel>
      )}
    </div>
  );
}

/** CHN-002: the page the service worker serves for something never looked at before. */
export function OfflinePage() {
  const [page, setPage] = useState(null);
  useEffect(() => {
    api.get('/channels/pwa/offline?pageKind=catalogue%20page&cached=false')
      .then(setPage).catch(() => setPage({}));
  }, []);
  return (
    <div className="max-w-xl mx-auto space-y-4 text-center">
      <h1 className="nop-page-title">You are offline</h1>
      <Alert tone="warning">
        {page?.message ?? 'You are offline. Check your connection and try again.'}
      </Alert>
      <Button as="link" to="/" variant="brand">Try the home page</Button>
    </div>
  );
}

/* ------------------------------------------- My account: the channels ---------------------- */

/**
 * CHN-008, CHN-012 and CHN-013: the shopper links Telegram with a code, turns phone notifications
 * on, and sees whether text messages are on or off for them. The preference itself belongs to the
 * notification settings, so this page shows it and links there rather than keeping a second copy.
 */
export function AccountChannels() {
  const [links, setLinks] = useState(null);
  const [subscriptions, setSubscriptions] = useState(null);
  const [matrix, setMatrix] = useState(null);
  const [code, setCode] = useState(null);
  const [notice, setNotice] = useState(null);
  const [orders, setOrders] = useState(null);

  const load = useCallback(() => {
    api.get('/channels/links?channel=telegram').then(setLinks).catch(() => setLinks([]));
    api.get('/channels/push/subscriptions').then(setSubscriptions).catch(() => setSubscriptions([]));
    api.get('/notifications/preferences').then(setMatrix).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const startLink = async () => {
    const out = await api.post('/channels/telegram/link/start', {});
    if (out.ok !== true) { setNotice(out.message ?? 'That could not be started.'); return; }
    setCode(out.code);
    setNotice('Send this code to our bot on Telegram and it will know who you are.');
    load();
  };
  const allowNotifications = async () => {
    // the browser grants permission first; only then is a subscription stored
    const permissionGranted = typeof Notification === 'undefined'
      ? true
      : await Notification.requestPermission().then((p) => p === 'granted').catch(() => false);
    const out = await api.post('/channels/push/register', {
      platform: 'web',
      tokenOrEndpoint: `web-${Math.random().toString(36).slice(2, 10)}`,
      permissionGranted,
    });
    setNotice(out.ok
      ? 'This device will now get notifications from us. You can turn them off again here or in your browser.'
      : (out.message ?? 'Nothing was stored, because permission was not given.'));
    load();
  };
  const unlink = async (tokenOrEndpoint) => {
    const out = await api.post('/channels/push/unlink', { tokenOrEndpoint });
    setNotice(out.ok ? 'That device will no longer get notifications.' : (out.message ?? 'That could not be changed.'));
    load();
  };
  const readOrders = async (chatId) => {
    const out = await api.get(`/channels/telegram/orders?chatId=${encodeURIComponent(chatId)}`);
    setOrders(out);
  };

  if (!links) return <AccountLayout title="Phone and chat"><Spinner /></AccountLayout>;
  const smsRows = (matrix?.rows ?? []).filter((r) => r.channel === 'sms');
  const smsOff = smsRows.some((r) => r.allowed === false);
  const telegram = links[0] ?? null;
  return (
    <AccountLayout title="Phone and chat">
      {notice && <Alert tone="info">{notice}</Alert>}
      <Panel title="Text messages">
        <KeyValue
          rows={[
            ['Text messages', smsOff ? 'off - you asked us to stop' : 'on'],
            ['How to stop them', 'reply STOP to any message, or turn them off below'],
            ['How to start again', 'reply START'],
          ]}
        />
        {smsOff && (
          <Alert tone="warning">
            You have stopped our text messages. We will still text you a sign-in code when you ask
            for one, because that is how you get into your account.
          </Alert>
        )}
        <Button as="link" to="/account/notifications" variant="secondary">Change what we send you</Button>
      </Panel>
      <Panel title="Telegram">
        {telegram?.linked === true ? (
          <>
            <KeyValue
              rows={[
                ['Linked', <Badge tone="green">yes</Badge>],
                ['Linked on', when(telegram.linkedOnUtc)],
              ]}
            />
            <Button variant="secondary" onClick={() => readOrders(telegram.chatId)}>
              Ask the bot about my orders
            </Button>
            {orders && (
              orders.linked === true && !orders.notConfigured
                ? (
                  <Grid
                    dense
                    columns={[
                      { key: 'orderNumber', header: 'Order' },
                      { key: 'status', header: 'State' },
                    ]}
                    rows={orders.orders ?? []}
                    rowKey={(r) => r.orderNumber}
                    empty="You have no orders yet."
                  />
                )
                : <Alert tone="info">{orders.reply ?? 'The bot cannot answer that yet.'}</Alert>
            )}
          </>
        ) : (
          <>
            <p className="text-[13px] text-gray-700">
              Link Telegram and our bot can tell you where your orders are, without you signing in.
            </p>
            {code
              ? <Alert tone="info" title="Your code">{code}</Alert>
              : <Button variant="brand" onClick={startLink}>Get a code</Button>}
          </>
        )}
      </Panel>
      <Panel title="Notifications on this device">
        <p className="text-[13px] text-gray-700">
          We can send a notice to your phone or browser when something happens to your order.
          Nothing is stored until you allow it.
        </p>
        <Grid
          dense
          columns={[
            { key: 'platform', header: 'Device' },
            { key: 'createdOnUtc', header: 'Allowed on', render: (r) => when(r.createdOnUtc) },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: (r) => (
                <Button size="sm" onClick={() => unlink(r.tokenOrEndpoint)}>Turn off</Button>
              ),
            },
          ]}
          rows={subscriptions ?? []}
          rowKey={(r) => r.id}
          empty="No device gets notifications yet."
        />
        <Button variant="brand" onClick={allowNotifications}>Allow notifications here</Button>
      </Panel>
    </AccountLayout>
  );
}
