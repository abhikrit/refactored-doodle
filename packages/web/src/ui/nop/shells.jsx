// The four surfaces, each reproducing its nopCommerce shell:
//   Storefront   - the DefaultClean theme: header links, search, category menu, footer columns
//   Admin        - the nopCommerce administration area: dark nav tree, canvas, panels, breadcrumb
//   Seller portal- the vendor-scoped admin area (SEL-008)
//   Outlet/agent - the assisted-service counter screens (IAM-026, CHK-013, PAY-034, LOG-012)
//
// The administration area is authenticated: an unauthenticated request to it is sent to the
// storefront login with a ReturnUrl, as nopCommerce does.

import React, { useEffect, useState } from 'react';
import {
  Link, NavLink, Navigate, useLocation,
} from 'react-router-dom';
import { useProduct, money } from '../../lib/store.jsx';
import { api, onRefusals, refusalsNow } from '../../lib/api.js';
import { ChatWidget } from '../../surfaces/storefront/ai.jsx';
import { SearchBox } from './search-box.jsx';
import {
  Badge, Button, ProductPicture, Spinner,
} from './kit.jsx';
import { CookieBanner } from '../../surfaces/storefront/cookies.jsx';
import { PrototypeDefaults } from './screen-row.jsx';

/* ------------------------------------------------------------- storefront --- */

const SURFACES = [
  { to: '/', label: 'Storefront', hint: 'DefaultClean theme' },
  { to: '/admin', label: 'Administration', hint: 'nopCommerce admin area' },
  { to: '/seller', label: 'Seller portal', hint: 'vendor-scoped' },
  { to: '/outlet', label: 'Outlet / agent', hint: 'assisted service' },
  { to: '/explorer', label: 'Product explorer', hint: '434 features, 274 screens, roles, trace' },
];


/* ------------------------------------------------------------- storefront ---- */

/** PRD-TRK-009: what staff, or a quiet tracking source, put at the top of every page. */
function ServiceBanners() {
  const [banners, setBanners] = useState([]);
  const [dismissed, setDismissed] = useState([]);
  const { pathname } = useLocation();

  useEffect(() => {
    let live = true;
    api.get('/tracking-hub/banners/active')
      .then((r) => live && setBanners(r.banners ?? []))
      .catch(() => {});
    return () => { live = false; };
  }, [pathname]);

  const showing = banners.filter((b) => !dismissed.includes(b.id));
  if (showing.length === 0) return null;
  return (
    <div className="bg-amber-50 border-b border-amber-200">
      {showing.map((banner) => (
        <div key={banner.id} className="mx-auto max-w-[1280px] px-4 py-2 flex items-start gap-3">
          <p className="text-[13px] text-amber-900 flex-1">{banner.text}</p>
          <button
            type="button"
            className="text-[12px] text-amber-900/70 hover:text-amber-900"
            onClick={() => setDismissed((d) => [...d, banner.id])}
          >
            Hide
          </button>
        </div>
      ))}
    </div>
  );
}

/** PRD-TRK-008: the bell and its list, in the header links. */
function NotificationBell() {
  const { customer } = useProduct();
  const { pathname } = useLocation();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState([]);

  const refresh = async () => {
    if (!customer) return;
    const count = await api.get('/tracking-hub/feed/count').catch(() => null);
    setUnread(count?.unread ?? 0);
  };

  useEffect(() => { refresh(); }, [customer?.id, pathname]);

  const openList = async () => {
    setOpen((o) => !o);
    if (open) return;
    const feed = await api.get('/tracking-hub/feed').catch(() => null);
    setRows(feed?.notifications ?? []);
  };

  if (!customer) return null;
  return (
    <div className="relative">
      <button type="button" onClick={openList} className="relative text-store-text hover:underline" aria-label="Notifications">
        <span aria-hidden>Updates</span>
        {unread > 0 && (
          <span className="absolute -top-2 -right-3 min-w-[16px] h-4 px-1 rounded-full brand-bg text-white text-[10px] leading-4 text-center">
            {unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-6 z-50 w-[min(22rem,calc(100vw-2rem))] bg-white border border-nop-border rounded-sm shadow-lg">
          <div className="px-3 py-2 border-b border-nop-border text-[13px] font-semibold">Your updates</div>
          <div className="max-h-[60vh] overflow-y-auto">
            {rows.length === 0 && <p className="px-3 py-3 text-[12.5px] text-nop-muted">Nothing new.</p>}
            {rows.map((row) => (
              <div key={row.id} className={`px-3 py-2 border-b border-gray-100 ${row.status === 'Unread' ? 'bg-sky-50/60' : ''}`}>
                <p className="text-[12.5px] text-store-text">{row.text}</p>
                <div className="mt-1 flex items-center gap-3">
                  <span className="text-[11.5px] text-nop-muted">{new Date(row.at).toLocaleString('en-GB')}</span>
                  {row.link && (
                    <Link
                      to={row.link}
                      className="text-[11.5px] underline"
                      onClick={async () => {
                        await api.post(`/tracking-hub/feed/${row.id}/open`, {});
                        setOpen(false);
                        refresh();
                      }}
                    >
                      Open
                    </Link>
                  )}
                  <button
                    type="button"
                    className="text-[11.5px] text-nop-muted hover:text-store-text"
                    onClick={async () => {
                      await api.post(`/tracking-hub/feed/${row.id}/clear`, {});
                      setRows((r) => r.filter((x) => x.id !== row.id));
                      refresh();
                    }}
                  >
                    Clear
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The native mini shopping cart flyout of DefaultClean, on the header's cart link: the lines, the
 * sub-total and the two buttons. shoppingcartsettings.minishoppingcartenabled turns it off, and
 * the link alone remains (PRD-CHK-001).
 */
function MiniCart({ cart, currency }) {
  const [open, setOpen] = useState(false);
  const enabled = cart?.miniCartEnabled === true && cart?.miniCart;
  const lines = cart?.items ?? [];
  return (
    <div
      className="relative shrink-0"
      onMouseEnter={() => enabled && setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <Link
        to="/cart"
        className="flex items-center gap-2 border border-store-border px-3 py-2 hover:bg-gray-50"
        onClick={() => setOpen(false)}
        aria-haspopup={enabled ? 'true' : undefined}
        aria-expanded={enabled ? open : undefined}
      >
        <span className="text-[13px] font-medium">Shopping cart</span>
        <Badge tone="blue">{cart?.itemCount ?? 0}</Badge>
        {cart?.subtotal > 0 && <span className="hidden sm:inline text-[12px] text-nop-muted">{money(cart.subtotal, currency)}</span>}
      </Link>
      {enabled && open && (
        <div className="absolute right-0 top-full z-50 w-80 border border-store-border bg-white shadow-lg" role="dialog" aria-label="Mini shopping cart">
          {lines.length === 0 ? (
            <p className="p-4 text-[13px] text-nop-muted">You have no items in your shopping cart.</p>
          ) : (
            <>
              <p className="px-4 pt-3 text-[12.5px] text-nop-muted">
                There {cart.itemCount === 1 ? 'is 1 item' : `are ${cart.itemCount} items`} in your cart.
              </p>
              <ul className="max-h-72 overflow-auto divide-y divide-gray-100 px-4">
                {lines.map((item) => (
                  <li key={item.id} className="flex gap-2 py-2.5">
                    <div className="w-10 shrink-0">
                      <ProductPicture picture={item.product?.picture} name={item.product?.name} size="sm" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <Link to={`/product/${item.productId}`} className="block truncate text-[13px] font-medium hover:brand-text" onClick={() => setOpen(false)}>
                        {item.product?.name}
                      </Link>
                      <div className="text-[12px] text-nop-muted">
                        {item.quantity} × {money(item.unitPrice, currency)}
                        {item.fulfilment === 'pickup' ? ' · collection' : ''}
                      </div>
                    </div>
                    <div className="text-[12.5px] font-medium whitespace-nowrap">{money(item.subtotal, currency)}</div>
                  </li>
                ))}
              </ul>
              <div className="border-t border-nop-border px-4 py-3">
                <div className="flex justify-between text-[13px]">
                  <span className="text-nop-muted">Sub-total</span>
                  <span className="font-semibold">{money(cart.miniCart.subtotal, currency)}</span>
                </div>
                {cart.savedForLater?.length > 0 && (
                  <p className="mt-1 text-[12px] text-nop-muted">
                    {cart.savedForLater.length} item{cart.savedForLater.length === 1 ? '' : 's'} in {cart.savedForLaterName}.
                  </p>
                )}
                <div className="mt-3 flex gap-2">
                  <Button as="link" to="/cart" size="sm" onClick={() => setOpen(false)}>View cart</Button>
                  <Button as="link" to="/checkout" size="sm" variant="brand" onClick={() => setOpen(false)}>Checkout</Button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * PRD-PLT-018 the accessibility toggle (AC-PLT-018-02-01). High contrast and larger text are the
 * two choices the chapter names, by their locale resource keys Plt.Accessibility.HighContrast and
 * Plt.Accessibility.LargerText.
 */
function AccessibilityToggle() {
  const [state, setState] = useState(null);

  const apply = (styles) => {
    const root = document.documentElement;
    for (const cls of ['plt-high-contrast', 'plt-larger-text']) root.classList.remove(cls);
    for (const cls of styles ?? []) root.classList.add(cls);
  };

  useEffect(() => {
    api.get('/platform/accessibility/toggle').then((out) => {
      setState(out);
      apply(out?.styles);
    }).catch(() => {});
  }, []);

  const set = async (field, on) => {
    const out = await api.post('/platform/accessibility/choice', { [field]: on });
    const next = await api.get('/platform/accessibility/toggle');
    setState(next);
    apply(out?.styles ?? next?.styles);
  };

  const optionOf = (key) => (state?.options ?? []).find((o) => o.key === key) ?? null;
  const contrast = optionOf('Plt.Accessibility.HighContrast');
  const larger = optionOf('Plt.Accessibility.LargerText');

  return (
    <div className="flex items-center gap-2" role="group" aria-label="Accessibility">
      <button
        type="button"
        aria-pressed={contrast?.on === true}
        className={`border border-nop-border rounded-sm px-1.5 py-0.5 text-[12px] ${contrast?.on ? 'bg-nop-ink text-white' : ''}`}
        onClick={() => set('highContrast', !(contrast?.on === true))}
      >
        {contrast?.text ?? 'High contrast'}
      </button>
      <button
        type="button"
        aria-pressed={larger?.on === true}
        className={`border border-nop-border rounded-sm px-1.5 py-0.5 text-[12px] ${larger?.on ? 'bg-nop-ink text-white' : ''}`}
        onClick={() => set('largerText', !(larger?.on === true))}
      >
        {larger?.text ?? 'Larger text'}
      </button>
    </div>
  );
}

export function StorefrontShell({ children }) {
  const {
    content, cart, customer, entities, settings, refreshCustomer,
  } = useProduct();
  const [categories, setCategories] = useState([]);
  const currency = (entities.currencies ?? []).find((c) => c.primary) ?? (entities.currencies ?? [])[0];

  useEffect(() => { api.get('/catalogue/categories/tree').then(setCategories).catch(() => {}); }, [content?.clientName]);

  const languages = (entities.languages ?? []).filter((l) => l.published);

  return (
    <div className="min-h-full flex flex-col bg-white">
      <ServiceBanners />
      {/* .header-upper - border-bottom 1px solid #ddd */}
      <div className="border-b border-store-border text-[12px] text-store-text">
        <div className="mx-auto max-w-[1280px] px-4 py-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="hidden md:inline">{content?.tagline}</span>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1 min-w-0">
            {/* PRD-PLT-018: the accessibility toggle. The choice is kept for the customer
                (GenericAttribute) or for the browser session of a guest, and every page uses the
                style until it is switched off. */}
            <AccessibilityToggle />
            {/* PAY-023: the choice is kept for the shopper, and the payment step shows the rate
                and the amount that will actually be charged before they pay */}
            {currency && (
              <select
                aria-label="Currency selector"
                className="border border-nop-border rounded-sm px-1.5 py-0.5 text-[12px]"
                defaultValue={currency.code}
                onChange={(e) => { api.post('/payments/currency', { code: e.target.value }).catch(() => {}); }}
              >
                {(entities.currencies ?? []).map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
              </select>
            )}
            {languages.length > 1 && (
              <select aria-label="Language selector" className="border border-nop-border rounded-sm px-1.5 py-0.5 text-[12px]" defaultValue={languages[0].culture}>
                {languages.map((l) => <option key={l.culture} value={l.culture}>{l.name}</option>)}
              </select>
            )}
            {customer ? (
              <>
                {/* widget zone header_links_after: the PRD-TRK-008 bell */}
                <NotificationBell />
                <Link to="/account" className="hover:text-nop-blue">My account</Link>
                <button
                  type="button"
                  className="hover:text-nop-blue"
                  onClick={async () => { await api.post('/identity/sign-out'); refreshCustomer(); }}
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <Link to="/register" className="hover:text-nop-blue">Register</Link>
                <Link to="/login" className="hover:text-nop-blue">Log in</Link>
              </>
            )}
            <Link to="/account/wishlist" className="hover:text-nop-blue">Wishlist</Link>
          </div>
        </div>
      </div>

      {/* .header-lower - padding 35px 0 in the theme; tightened for a 1280 canvas */}
      <div className="border-b border-store-border">
        <div className="mx-auto max-w-[1280px] px-4 py-5 flex flex-wrap items-center gap-x-4 gap-y-3">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <span className="size-9 rounded-sm grid place-items-center font-bold text-white brand-bg">
              {(content?.brand?.logoText ?? 'NC').slice(0, 2).toUpperCase()}
            </span>
            <span className="text-[17px] font-semibold text-nop-ink leading-tight">
              {settings('storeinformationsettings.storename', 'Store')}
            </span>
          </Link>

          <SearchBox categories={categories} currency={currency?.code} />

          <MiniCart cart={cart} currency={currency?.code} />
        </div>
      </div>

      {/* category menu */}
      <nav aria-label="Categories" className="brand-bg">
        <div className="mx-auto max-w-[1280px] px-4 flex items-center gap-1 overflow-x-auto max-w-full">
          {categories.map((c) => (
            <Link
              key={c.id}
              to={`/category/${c.id}`}
              className="px-3 py-2.5 text-[13px] font-medium uppercase tracking-wide whitespace-nowrap hover:bg-black/15"
            >
              {c.name}
            </Link>
          ))}
          <Link to="/order-status" className="sm:ml-auto px-3 py-2.5 text-[13px] whitespace-nowrap hover:bg-black/15">Track an order</Link>
        </div>
      </nav>

      <main className="flex-1 mx-auto max-w-[1280px] w-full px-4 py-6">
        <PrototypeDefaults />
        {children}
      </main>
      <CookieBanner />

      <footer className="border-t border-store-border mt-8 bg-store-panel">
        <div className="mx-auto max-w-[1280px] px-4 py-8 grid gap-6 md:grid-cols-4 text-[13px]">
          <div>
            <h3 className="font-semibold mb-2 text-gray-800">Information</h3>
            <ul className="space-y-1 text-nop-muted">
              <li>Shipping and returns</li>
              <li>Privacy notice</li>
              <li>Conditions of use</li>
              <li>About us</li>
            </ul>
          </div>
          <div>
            <h3 className="font-semibold mb-2 text-gray-800">Customer service</h3>
            <ul className="space-y-1 text-nop-muted">
              {/* CRM-009, CRM-001 and CRM-007: the native contact page, the ticket form and the
                  help centre */}
              <li><Link to="/support/contact" className="hover:text-nop-blue">Contact us</Link></li>
              <li><Link to="/support/ask" className="hover:text-nop-blue">Ask us something</Link></li>
              <li><Link to="/support/help-centre" className="hover:text-nop-blue">Help centre</Link></li>
              <li><Link to="/order-status" className="hover:text-nop-blue">Order status</Link></li>
              <li>Returns</li>
              {/* SEL-001: the way in to the apply-for-vendor page */}
              <li><Link to="/apply-to-sell" className="hover:text-nop-blue">Sell with us</Link></li>
            </ul>
          </div>
          <div>
            <h3 className="font-semibold mb-2 text-gray-800">My account</h3>
            <ul className="space-y-1 text-nop-muted">
              <li><Link to="/account" className="hover:text-nop-blue">My account</Link></li>
              <li><Link to="/account/orders" className="hover:text-nop-blue">Orders</Link></li>
              <li><Link to="/account/addresses" className="hover:text-nop-blue">Addresses</Link></li>
            </ul>
          </div>
          <div>
            <h3 className="font-semibold mb-2 text-gray-800">Newsletter</h3>
            <div className="flex">
              <input aria-label="Newsletter e-mail" placeholder="Enter your email here..." className="w-full border border-nop-border rounded-l-sm px-2.5 py-1.5 text-[13px]" />
              <button type="button" className="border border-nop-border border-l-0 rounded-r-sm px-3 text-[13px] bg-white">Subscribe</button>
            </div>
            <p className="text-[11.5px] text-nop-muted mt-2">
              We send one e-mail a month. You can unsubscribe at any time.
            </p>
          </div>
        </div>
        <div className="border-t border-nop-border">
          <div className="mx-auto max-w-[1280px] px-4 py-3 text-[11.5px] text-nop-muted flex flex-wrap gap-x-4 gap-y-1">
            <span>{`\u00a9 ${new Date().getFullYear()} ${content?.clientName ?? ''}. All rights reserved.`}</span>
          </div>
        </div>
      </footer>
      <HelpWidget />
      {/* PRD-AI-003: the assistant sits in the native widget zone at the end of the page, and
          renders only where PLT-022 says the feature is on for this store */}
      <ChatWidget />
    </div>
  );
}

/**
 * The help widget: the tips of this page and the guided tour for the kind of user who is signed
 * in. The tour starts once by itself; afterwards it can be replayed from here.
 */
function HelpWidget() {
  const { customer } = useProduct();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(null);
  const [tour, setTour] = useState(null);
  const [replayLabel, setReplayLabel] = useState('Replay the tour');
  // the cookie bar sits across the foot of the page; the help button sits above it while it shows
  const [cookieBarHeight, setCookieBarHeight] = useState(0);

  useEffect(() => {
    const measure = () => {
      const bar = document.querySelector('[data-cookie-bar]');
      setCookieBarHeight(bar ? bar.getBoundingClientRect().height : 0);
    };
    measure();
    const timer = setInterval(measure, 500);
    window.addEventListener('resize', measure);
    return () => { clearInterval(timer); window.removeEventListener('resize', measure); };
  }, [pathname]);

  const offset = { bottom: `${cookieBarHeight + 16}px` };

  const role = (customer?.roles ?? []).some((r) => ['Administrators', 'PlatformTeam', 'Support', 'Operations'].includes(r))
    ? 'staff'
    : ((customer?.roles ?? []).includes('Vendors') ? 'seller' : 'buyer');

  useEffect(() => {
    let live = true;
    api.get(`/platform/help/tips?route=${encodeURIComponent(pathname)}&role=${role}`)
      .then((r) => live && setHelp(r))
      .catch(() => live && setHelp(null));
    return () => { live = false; };
  }, [pathname, role]);

  useEffect(() => {
    if (!customer) return undefined;
    let live = true;
    api.get(`/platform/help/tour?role=${role}&customerId=${customer.id}`)
      .then((r) => {
        if (!live || !r?.tour) return;
        setReplayLabel(r.replayLabel ?? 'Replay the tour');
        if (r.startsNow) { setTour(r.tour); setOpen(true); }
      })
      .catch(() => {});
    return () => { live = false; };
  }, [customer?.id, role]);

  const replay = async () => {
    if (!customer) return;
    try {
      const r = await api.get(`/platform/help/tour?role=${role}&customerId=${customer.id}`);
      if (r?.tour) {
        const played = await api.post('/platform/help/tour/replay', { tourId: r.tour.id, customerId: customer.id });
        setTour(played.tour ?? r.tour);
        setOpen(true);
      }
    } catch { /* the page stands without the tour */ }
  };

  const skip = async () => {
    setTour(null);
    setOpen(false);
    if (!customer || !tour) return;
    try { await api.post('/platform/help/tour/finish', { tourId: tour.id, customerId: customer.id, status: 'Skipped' }); } catch { /* nothing to do */ }
  };

  const tips = help?.tips ?? [];
  if (tips.length === 0 && !tour) {
    return (
      <div className="fixed right-4 z-[60]" style={offset}>
        <button
          type="button"
          onClick={replay}
          className="rounded-full size-10 bg-store-text text-white text-[15px] font-semibold shadow-lg"
          title={replayLabel}
          aria-label={replayLabel}
        >
          ?
        </button>
      </div>
    );
  }

  return (
    <div className="fixed right-4 z-[60] w-[min(22rem,calc(100vw-2rem))]" style={offset}>
      {open && (
        <div className="mb-2 bg-white border border-nop-border rounded-sm shadow-lg">
          <div className="px-3 py-2 border-b border-nop-border flex items-center justify-between">
            <span className="text-[13px] font-semibold">{tour ? tour.name : 'Help for this page'}</span>
            <button type="button" onClick={() => (tour ? skip() : setOpen(false))} className="text-nop-muted text-[12px]">Close</button>
          </div>
          <div className="p-3 space-y-2 max-h-[60vh] overflow-y-auto">
            {tour
              ? (tour.steps ?? []).map((step, i) => (
                <p key={step.target ?? i} className="text-[12.5px] text-store-text">
                  <span className="font-semibold">{`${i + 1}. `}</span>
                  {step.text}
                </p>
              ))
              : tips.map((tip) => (
                <div key={tip.id}>
                  <p className="text-[13px] font-semibold text-store-text">{tip.title}</p>
                  <p className="text-[12.5px] text-nop-muted">{tip.body}</p>
                  {tip.materialLink?.reference && <p className="text-[11.5px] text-nop-muted mt-0.5">{`More: ${tip.materialLink.reference}`}</p>}
                </div>
              ))}
          </div>
          <div className="px-3 py-2 border-t border-nop-border flex gap-2">
            {tour
              ? <Button size="sm" onClick={skip}>Skip</Button>
              : <Button size="sm" onClick={replay}>{replayLabel}</Button>}
          </div>
        </div>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="rounded-full size-10 bg-store-text text-white text-[15px] font-semibold shadow-lg"
          title="Help for this page"
          aria-label="Help for this page"
        >
          ?
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ admin ---- */

const ADMIN_NAV = [
  { label: 'Dashboard', to: '/admin' },
  { label: 'Administration console', to: '/admin/console' },
  {
    label: 'Catalog',
    children: [
      { label: 'Products', to: '/admin/catalog/products' },
      { label: 'Categories', to: '/admin/catalog/categories' },
      { label: 'Category requirements', to: '/admin/catalog/category-requirements' },
      { label: 'Listings to review', to: '/admin/catalog/listings-to-review' },
      { label: 'Review queues', to: '/admin/catalog/review-queues' },
      { label: 'Price lists', to: '/admin/catalog/price-lists' },
      { label: 'Units of measure', to: '/admin/catalog/units-of-measure' },
      { label: 'Company assortments', to: '/admin/catalog/company-assortments' },
      { label: 'Bundles and templates', to: '/admin/catalog/bundles' },
      { label: 'Listing policy', to: '/admin/catalog/listing-policy' },
      { label: 'Category proposals', to: '/admin/catalog/category-proposals' },
      { label: 'Questions and answers', to: '/admin/catalog/questions' },
      { label: 'Product reviews', to: '/admin/catalog/product-reviews' },
      // INV: stock, its corrections, goods in, moves, counts and batches
      { label: 'Stock', to: '/admin/catalog/stock' },
      { label: 'Stock adjustments', to: '/admin/catalog/stock-adjustments' },
      { label: 'Goods in', to: '/admin/catalog/goods-in' },
      { label: 'Moves and counts', to: '/admin/catalog/moves-and-counts' },
      { label: 'Batches and serial numbers', to: '/admin/catalog/batches' },
      { label: 'Compliance and certificates', to: '/admin/catalog/compliance' },
      { label: 'Import and export', to: '/admin/catalog/import-export' },
      { label: 'New listing (guided)', to: '/admin/catalog/new-listing' },
      { label: 'Bulk edit', to: '/admin/catalog/bulk-edit' },
    ],
  },
  {
    label: 'Promotions',
    children: [
      { label: 'Promoted placements', to: '/admin/promotions/placements' },
      { label: 'Seller badges', to: '/admin/promotions/seller-badges' },
      // MKT: discounts, loyalty, the newsletter, pop-ups and the partner programme
      { label: 'Discounts', to: '/admin/promotions/discounts' },
      { label: 'Gift cards and reward points', to: '/admin/promotions/gift-cards' },
      { label: 'Newsletter and campaigns', to: '/admin/promotions/newsletter' },
      { label: 'Pop-ups', to: '/admin/promotions/popups' },
      { label: 'Partners and referrals', to: '/admin/promotions/partners' },
      { label: 'Subsidy schemes', to: '/admin/promotions/subsidy-schemes' },
    ],
  },
  {
    label: 'Sales',
    children: [
      { label: 'Orders', to: '/admin/sales/orders' },
      { label: 'Shipments', to: '/admin/sales/shipments' },
      { label: 'Fulfilment', to: '/admin/fulfilment' },
      { label: 'Delivery operations', to: '/admin/delivery-operations' },
      { label: 'Logistics tasks and rounds', to: '/admin/logistics-tasks' },
      { label: 'My round (courier)', to: '/field/round' },
      { label: 'Payments', to: '/admin/sales/payments' },
      { label: 'Checkout exceptions', to: '/admin/sales/checkout-exceptions' },
      { label: 'Service orders', to: '/admin/sales/service-orders' },
      { label: 'Order changes waiting for approval', to: '/admin/sales/order-changes' },
      { label: 'Holds, service levels and subscriptions', to: '/admin/sales/holds' },
      { label: 'Offers, requests, deals and schemes', to: '/admin/sales/programmes' },
      { label: 'Contracts', to: '/admin/sales/contracts' },
      { label: 'Letters and guarantees', to: '/admin/sales/letters-and-guarantees' },
      { label: 'Documents', to: '/admin/sales/documents' },
      { label: 'Export papers', to: '/admin/sales/export-papers' },
      { label: 'Waiting for payment', to: '/admin/sales/unpaid-orders' },
      { label: 'Posting to the accounts system', to: '/admin/sales/accounts-posting' },
      { label: 'e-Government applications', to: '/admin/sales/egov-applications' },
      { label: 'e-Government counter', to: '/admin/sales/egov-counter' },
      { label: 'Returns', to: '/admin/sales/returns' },
      { label: 'Cases', to: '/admin/sales/cases' },
      { label: 'Orders placed at a counter', to: '/admin/sales/assisted-orders' },
      { label: 'Outlet payments', to: '/admin/outlet/payments' },
      { label: 'Reconciliation', to: '/admin/sales/reconciliation' },
      { label: 'Refund approvals', to: '/admin/sales/refund-approvals' },
      { label: 'Chargebacks', to: '/admin/sales/chargebacks' },
      { label: 'Payments console', to: '/admin/sales/payments-console' },
      { label: 'Tax and tax reports', to: '/admin/sales/tax' },
      { label: 'Disbursement batches', to: '/admin/sales/disbursements' },
      { label: 'Letters of credit and escrow', to: '/admin/sales/trade-finance' },
      { label: 'E-invoicing submissions', to: '/admin/sales/e-invoicing' },
      { label: 'Accounts receivable', to: '/admin/sales/receivables' },
      { label: 'My payments (seller)', to: '/admin/sales/my-payments' },
      { label: 'Seller settlements', to: '/admin/sales/settlements' },
      { label: 'Commission invoices', to: '/admin/sales/commission-invoices' },
    ],
  },
  {
    label: 'Customers',
    children: [
      { label: 'Customers', to: '/admin/customers' },
      { label: 'Seller applications', to: '/admin/customers/seller-applications' },
      { label: 'Seller documents', to: '/admin/customers/seller-documents' },
      { label: 'Seller verification', to: '/admin/customers/seller-verification' },
      { label: 'Payout account approvals', to: '/admin/customers/payout-account-approvals' },
      { label: 'Seller blacklist', to: '/admin/customers/seller-blacklist' },
      { label: 'Seller performance', to: '/admin/customers/seller-performance' },
      { label: 'Seller ratings', to: '/admin/customers/seller-ratings' },
      { label: 'Supplier panels', to: '/admin/customers/supplier-panels' },
      { label: 'Participant import', to: '/admin/customers/participant-import' },
      { label: 'Block, watch and allow lists', to: '/admin/customers/platform-lists' },
      // PRD-CHN section 11.1: the agents who sell on the shop's behalf
      { label: 'Agent networks', to: '/admin/customers/agent-networks' },
      // PRD-AI section 11.1: what the reading and identity services found
      { label: 'Document checks', to: '/admin/customers/document-checks' },
      // CRM: the support, complaint, fraud, feedback and account-manager pages
      { label: 'Support tickets', to: '/admin/customers/support-tickets' },
      { label: 'Customer at a glance', to: '/admin/customers/at-a-glance' },
      { label: 'Complaints', to: '/admin/customers/complaints' },
      { label: 'Fraud referrals', to: '/admin/customers/fraud-referrals' },
      { label: 'Feedback', to: '/admin/customers/feedback' },
      { label: 'Account managers', to: '/admin/customers/account-managers' },
      { label: 'Customer groups', to: '/admin/customers/groups' },
      { label: 'Agency users and services', to: '/admin/customers/egov-agency' },
      { label: 'Customer roles', to: '/admin/customers/roles' },
      { label: 'Sellers', to: '/admin/customers/vendors' },
      { label: 'Sessions and sign-in security', to: '/admin/customers/security' },
      { label: 'Access governance', to: '/admin/customers/access' },
      { label: 'Privacy requests', to: '/admin/customers/privacy' },
      { label: 'Business accounts', to: '/admin/customers/business' },
      { label: 'Credit accounts', to: '/admin/customers/credit-accounts' },
    ],
  },
  {
    label: 'Configuration',
    children: [
      { label: 'Settings', to: '/admin/configuration/settings' },
      { label: 'Configuration packs', to: '/admin/configuration/packs' },
      { label: 'Order stages and reasons', to: '/admin/configuration/order-stages' },
      { label: 'Order numbers and cancellation', to: '/admin/configuration/order-numbers' },
      { label: 'Invoices', to: '/admin/configuration/invoices' },
      { label: 'Support', to: '/admin/configuration/support' },
      { label: 'Warehouses', to: '/admin/configuration/warehouses' },
      { label: 'Document requirements', to: '/admin/configuration/document-requirements' },
      { label: 'Return and case rules', to: '/admin/configuration/return-rules' },
      { label: 'Change sets', to: '/admin/configuration/change-sets' },
      { label: 'Feature registry', to: '/admin/configuration/feature-registry' },
      { label: 'Product feeds', to: '/admin/configuration/feeds' },
      { label: 'Synonyms and boosting rules', to: '/admin/configuration/search-relevance' },
      { label: 'Coverage areas and outlets', to: '/admin/configuration/coverage-and-outlets' },
      { label: 'Delivery fees and standards', to: '/admin/configuration/delivery-fees' },
      { label: 'Catalogue API', to: '/admin/configuration/catalogue-api' },
      { label: 'Product codes', to: '/admin/configuration/sku-patterns' },
      { label: 'Seller requirements', to: '/admin/configuration/seller-requirements' },
      { label: 'Seller tiers and types', to: '/admin/configuration/seller-tiers' },
      { label: 'Marketplace rules', to: '/admin/configuration/marketplace-rules' },
      { label: 'Commission and fees', to: '/admin/configuration/commission' },
      { label: 'Seller staff and fulfilment', to: '/admin/configuration/seller-staff' },
      { label: 'Stores', to: '/admin/configuration/stores' },
      { label: 'Languages', to: '/admin/configuration/languages' },
      { label: 'Currencies', to: '/admin/configuration/currencies' },
      { label: 'Countries', to: '/admin/configuration/countries' },
      { label: 'E-mail accounts', to: '/admin/configuration/email-accounts' },
      { label: 'Fiscal calendar', to: '/admin/configuration/fiscal-calendar' },
      { label: 'Translation management', to: '/admin/configuration/translation' },
      { label: 'Financial partners', to: '/admin/configuration/finance-partners' },
      { label: 'Service policies', to: '/admin/configuration/service-policies' },
      { label: 'Data extracts', to: '/admin/configuration/extracts' },
      { label: 'Reporting connections', to: '/admin/configuration/reporting-connections' },
      // PRD-CHN section 11.1: the channel screens
      { label: 'SMS', to: '/admin/configuration/sms' },
      { label: 'Channel accounts', to: '/admin/configuration/channel-accounts' },
      { label: 'Phone menus', to: '/admin/configuration/phone-menus' },
      { label: 'Installable website', to: '/admin/configuration/installable-website' },
      // PRD-AI section 11.1: the AI screens
      { label: 'The assistant', to: '/admin/configuration/assistant' },
      { label: 'Translations waiting', to: '/admin/configuration/translation-approvals' },
      { label: 'Payment methods', to: '/admin/configuration/payment-methods' },
      { label: 'Payment methods and routing rules', to: '/admin/configuration/payment-routing' },
      { label: 'Fee schedules', to: '/admin/configuration/fee-schedules' },
      { label: 'Risk rules', to: '/admin/configuration/risk-rules' },
      { label: 'Shipping methods', to: '/admin/configuration/shipping-methods' },
      { label: 'Delivery windows', to: '/admin/configuration/delivery-windows' },
      { label: 'Cart restriction rules', to: '/admin/configuration/cart-rules' },
      { label: 'Checkout notices', to: '/admin/configuration/checkout-notices' },
      { label: 'Access control list', to: '/admin/configuration/acl' },
      { label: 'Retention rules and runs', to: '/admin/configuration/retention' },
      { label: 'Tracking sources and events', to: '/admin/configuration/tracking' },
      { label: 'Widgets', to: '/admin/configuration/widgets' },
      { label: 'Workflows', to: '/admin/configuration/workflows' },
      { label: 'Business rules', to: '/admin/configuration/rules' },
      { label: 'Transaction types', to: '/admin/configuration/transaction-types' },
      { label: 'Eligibility and quotas', to: '/admin/configuration/eligibility' },
      { label: 'Upload policy', to: '/admin/configuration/upload-policy' },
      { label: 'Template library', to: '/admin/configuration/templates' },
      // INT: the API clients, the notifications we send out, the connections and the console
      { label: 'API clients', to: '/admin/configuration/api-clients' },
      { label: 'Notifications to other systems', to: '/admin/configuration/notifications-out' },
      { label: 'Connections to other systems', to: '/admin/configuration/connections' },
      { label: 'Integration console', to: '/admin/configuration/integration-console' },
      { label: 'Search engines and tags', to: '/admin/configuration/search-engines' },
    ],
  },
  {
    label: 'Content management',
    children: [
      { label: 'Help tips and tours', to: '/admin/content/help' },
      { label: 'Public figures', to: '/admin/content/public-figures' },
      { label: 'Message templates', to: '/admin/content/message-templates' },
      { label: 'Notification definitions', to: '/admin/content/notifications' },
      { label: 'Locale resources', to: '/admin/content/locale-resources' },
      { label: 'Document templates', to: '/admin/content/document-templates' },
      { label: 'Ready-made answers', to: '/admin/content/ready-made-answers' },
      { label: 'Content approval', to: '/admin/content/approval' },
    ],
  },
  {
    label: 'Operations',
    children: [
      { label: 'Console', to: '/admin/operations' },
      { label: 'Track and trace', to: '/admin/operations/track-and-trace' },
      { label: 'Notices and banners', to: '/admin/operations/notices' },
      { label: 'Approvals', to: '/admin/operations/approvals' },
      { label: 'Exceptions', to: '/admin/operations/exceptions' },
      { label: 'Alerts', to: '/admin/operations/alerts' },
    ],
  },
  {
    label: 'System',
    children: [
      { label: 'Schedule tasks', to: '/admin/system/schedule-tasks' },
      { label: 'Log', to: '/admin/system/log' },
      { label: 'Maintenance', to: '/admin/system/maintenance' },
      { label: 'Extension register', to: '/admin/system/extension-register' },
      { label: 'Audit trail', to: '/admin/system/audit-trail' },
      // PRD-AI section 11.1: every AI feature, what it sends and who owns it
      { label: 'AI use register', to: '/admin/system/ai-register' },
      { label: 'Notification log', to: '/admin/system/notification-log' },
      { label: 'Stock sync', to: '/admin/system/stock-sync' },
      { label: 'Messages to other systems', to: '/admin/system/outbound-messages' },
      { label: 'Data protection', to: '/admin/system/data-protection' },
      { label: 'Breach cases', to: '/admin/system/breaches' },
      { label: 'Security operations', to: '/admin/system/security-operations' },
      { label: 'Document review and exports', to: '/admin/system/document-review' },
      { label: 'Instance profile', to: '/admin/system/instance' },
      { label: 'Upgrade runs', to: '/admin/system/upgrade-runs' },
      { label: 'Migration runs', to: '/admin/system/migration-runs' },
      { label: 'Monitoring and backups', to: '/admin/system/monitoring' },
      { label: 'Hosting profile', to: '/admin/system/hosting' },
      { label: 'Accessibility audit', to: '/admin/system/accessibility' },
    ],
  },
  {
    label: 'Reports',
    children: [
      { label: 'Service reports', to: '/admin/reports/service-reports' },
      { label: 'Fast and slow movers', to: '/admin/reports/movers' },
      { label: 'KPI catalogue', to: '/admin/reports/kpi-catalogue' },
      { label: 'Advertising spend', to: '/admin/reports/ad-spend' },
      { label: 'Operator metrics', to: '/admin/reports/operator-metrics' },
      { label: 'Catalogue analytics', to: '/admin/reports/catalogue-analytics' },
      { label: 'Popular search terms', to: '/admin/reports/search-terms' },
      { label: 'Delivery performance', to: '/admin/reports/delivery-performance' },
      { label: 'Returns and disputes', to: '/admin/reports/returns' },
      { label: 'Support', to: '/admin/reports/support' },
      { label: 'Inventory', to: '/admin/reports/inventory' },
      { label: 'Submissions to government', to: '/admin/reports/government-submissions' },
      { label: 'e-Government fees', to: '/admin/reports/egov-remittance' },
    ],
  },
  { label: 'Plugins', to: '/admin/plugins' },
];


/**
 * The signed-in staff account, and a way to sign in as another one.
 *
 * nopCommerce shows the account and a Logout link in the admin navbar. The picker beside it is
 * a convenience of this build: every console area is gated by the permission of the signed-in
 * role, so the picker is how a reviewer sees the gate work without a second browser.
 */
function StaffAccount() {
  const { customer, refreshCustomer } = useProduct();
  const [staff, setStaff] = useState([]);

  useEffect(() => {
    api.get('/identity/customers')
      .then((all) => setStaff(all.filter((c) => !(c.roles ?? []).includes('Registered'))))
      .catch(() => setStaff([]));
  }, []);

  const signInAs = async (email) => {
    if (!email) await api.post('/identity/sign-out');
    else await api.post('/identity/sign-in', { email, password: 'demo' });
    await refreshCustomer();
  };

  return (
    <label className="flex items-center gap-1.5">
      <span className="text-nop-muted hidden lg:inline">Signed in as</span>
      <select
        className="border border-nop-border bg-white px-1.5 py-1 text-[12.5px] max-w-[18rem]"
        value={customer?.email ?? ''}
        onChange={(e) => signInAs(e.target.value)}
        aria-label="Signed in as"
        title="Each console area is gated by the permissions of the signed-in role"
      >
        <option value="">not signed in</option>
        {staff.map((c) => (
          <option key={c.id} value={c.email}>
            {c.email}
            {' - '}
            {(c.roles ?? []).join(', ') || 'no role'}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The administration area is authenticated: Security.AccessAdminPanel.
 * nopCommerce has no administrator login page of its own - an unauthenticated request to /Admin
 * is sent to the storefront login with ReturnUrl, and a signed-in customer without the
 * permission gets Access denied. Both are reproduced here, once, for every admin route.
 */
function AdminGate({ children }) {
  const { customer } = useProduct();
  const { pathname, search } = useLocation();
  const [state, setState] = useState({ loading: true, canOpenAdmin: false });

  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    api.get('/admin-console/console')
      .then((r) => live && setState({ loading: false, canOpenAdmin: r.canOpenAdmin === true }))
      .catch(() => live && setState({ loading: false, canOpenAdmin: false }));
    return () => { live = false; };
  }, [customer?.id]);

  if (state.loading) return <div className="p-10"><Spinner label="Checking permissions" /></div>;
  if (state.canOpenAdmin) return children;
  if (!customer) return <Navigate to={`/login?returnUrl=${encodeURIComponent(pathname + search)}`} replace />;

  return (
    <div className="nop-admin min-h-screen bg-nop-canvas p-6">
      <div className="max-w-2xl mx-auto bg-white border border-nop-border">
        <div className="bg-nop-red text-white px-4 py-2.5 text-[15px] font-semibold">Access denied</div>
        <div className="p-4 space-y-3 text-[13.5px] text-nop-ink">
          <p>
            You are signed in as
            {' '}
            <span className="font-mono">{customer.email}</span>
            {' '}
            (
            {(customer.roles ?? []).join(', ') || 'no role'}
            ), which does not hold
            {' '}
            <span className="font-mono">Security.AccessAdminPanel</span>
            .
          </p>
          <p className="text-nop-muted">
            Sign in as an account that holds it - admin@example.com opens all eight console areas,
            catalogue@example.com only Products.
          </p>
          <div className="flex gap-2">
            <Button as="link" to={`/login?returnUrl=${encodeURIComponent(pathname + search)}`} variant="brand">Sign in as another user</Button>
            <Button as="link" to="/">Public store</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AdminShell({ children, breadcrumb }) {
  const { content, client } = useProduct();
  const { pathname } = useLocation();
  const [openGroups, setOpenGroups] = useState(() => ADMIN_NAV
    .filter((g) => g.children?.some((c) => pathname.startsWith(c.to)))
    .map((g) => g.label));

  const toggle = (label) => setOpenGroups((g) => (g.includes(label) ? g.filter((x) => x !== label) : [...g, label]));

  return (
    <AdminGate>
      <div className="nop-admin min-h-screen flex bg-nop-canvas">
      <aside className="w-60 shrink-0 bg-nop-sidebar text-gray-300 hidden md:flex md:flex-col">
        <div className="px-4 py-3 bg-nop-sidebar-dark">
          <div className="text-white font-semibold text-[14px]">nopCommerce</div>
          <div className="text-[11.5px] text-gray-400">administration</div>
        </div>
        <div className="px-4 py-3 border-b border-black/20 text-[12px]">
          <div className="text-gray-400">Store</div>
          <div className="text-white">{content?.clientName ?? client}</div>
        </div>
        <nav className="py-2 overflow-y-auto flex-1 text-[13px]">
          {ADMIN_NAV.map((g) => (g.children ? (
            <div key={g.label}>
              <button
                type="button"
                onClick={() => toggle(g.label)}
                className="w-full text-left px-4 py-2 hover:bg-nop-sidebar-hover flex items-center justify-between"
              >
                <span>{g.label}</span>
                <span className="text-gray-500 text-[11px]">{openGroups.includes(g.label) ? '▾' : '▸'}</span>
              </button>
              {openGroups.includes(g.label) && (
                <div className="bg-nop-sidebar-dark/60">
                  {g.children.map((c) => (
                    <NavLink
                      key={c.to}
                      to={c.to}
                      className={({ isActive }) => `block pl-8 pr-3 py-1.5 text-[12.5px] ${
                        isActive ? 'bg-nop-blue text-white' : 'hover:bg-nop-sidebar-hover'}`}
                    >
                      {c.label}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <NavLink
              key={g.to}
              to={g.to}
              end={g.to === '/admin'}
              className={({ isActive }) => `block px-4 py-2 ${isActive ? 'bg-nop-blue text-white' : 'hover:bg-nop-sidebar-hover'}`}
            >
              {g.label}
            </NavLink>
          )))}
        </nav>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-nop-border px-4 py-2 flex items-center gap-3">
          <div className="min-w-0">
            {breadcrumb}
          </div>
          <div className="ml-auto flex items-center gap-3 text-[12.5px]">
            <Button as="link" to="/" size="sm">Public store</Button>
            <StaffAccount />
          </div>
        </header>
        <main className="flex-1 p-4 min-w-0">{children}</main>
        </div>
      </div>
    </AdminGate>
  );
}

/**
 * What the reader is short of on this page.
 *
 * A screen whose reads were refused shows empty lists, and an empty list reads as "there is
 * nothing here" when the truth is "you may not see this". This watches the refusals the API client
 * recorded while the page loaded and names the permissions, so no page quietly passes a refusal off
 * as an absence. The permission names come from the server; nothing here invents one.
 */
function RefusedReads() {
  const { pathname } = useLocation();
  const [seen, setSeen] = useState(() => refusalsNow(pathname));

  useEffect(() => {
    setSeen(refusalsNow(pathname));
    return onRefusals(() => setSeen(refusalsNow(pathname)));
  }, [pathname]);

  if (seen.length === 0) return null;
  const named = seen.map((r) => r.permission).filter(Boolean);
  return (
    <div
      data-refused-reads={String(seen.length)}
      className="mb-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900"
    >
      <b>You are not seeing everything on this page.</b>{' '}
      {named.length > 0
        ? `Some of it is only shown to someone who holds ${named.length === 1 ? 'the permission' : 'the permissions'} ${named.join(', ')}. Anything you cannot see is left out, not empty.`
        : 'Some of it was refused, so what is missing is left out rather than empty.'}
    </div>
  );
}

export function AdminPage({
  title, intro, breadcrumb, actions, children, screen = null,
}) {
  return (
    <AdminShell breadcrumb={breadcrumb}>
      <div className="flex flex-wrap items-start gap-3 justify-between mb-4">
        <div className="min-w-0">
          <h1 className="text-[20px] font-semibold text-nop-ink">{title}</h1>
          {intro && <p className="text-[13px] text-nop-muted mt-1 max-w-3xl">{intro}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      <RefusedReads />
      <PrototypeDefaults screen={screen} />
      <div className="space-y-4">{children}</div>
    </AdminShell>
  );
}
