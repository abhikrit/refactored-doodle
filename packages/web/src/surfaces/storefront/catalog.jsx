// Storefront catalogue screens - the DefaultClean pages, extended where the PRD extends them.
//   Home              CAT-001, SRC-007, SRC-015
//   Category / Search CAT-001, SRC-001, SRC-003, SRC-005, SRC-006, SRC-018
//   Product details   CAT-002, CAT-004, CAT-012, CAT-013, CAT-016, CAT-020, CAT-029, CAT-031, CAT-041

import React, { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { api, qs } from '../../lib/api.js';
import { useProduct, money } from '../../lib/store.jsx';
import {
  Alert, Badge, Button, KeyValue, Panel, ProductPicture, Spinner, Tabs,
} from '../../ui/nop/kit.jsx';

function useCurrency() {
  const { entities } = useProduct();
  const c = (entities.currencies ?? []).find((x) => x.primary) ?? (entities.currencies ?? [])[0];
  return c?.code ?? 'USD';
}

/* --------------------------------------------------------------- product box -- */

export function ProductBox({ product, onAdd, view = 'grid' }) {
  const currency = useCurrency();
  const price = product.callForPrice ? 'Call for price' : money(product.finalPrice, product.currency ?? currency);
  if (view === 'list') {
    return (
      <article className="flex gap-4 border border-store-border p-3 bg-white">
        <Link to={`/product/${product.id}`} className="w-28 shrink-0"><ProductPicture picture={product.picture} name={product.name} /></Link>
        <div className="min-w-0 flex-1">
          <Link to={`/product/${product.id}`} className="text-[17px] leading-[1.2] brand-text hover:underline">{product.name}</Link>
          <p className="text-[12.5px] text-nop-muted mt-1 line-clamp-2">{product.shortDescription}</p>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            {product.vendor && <Badge tone="slate">{product.vendor.name}</Badge>}
            {product.pickupOnly && <Badge tone="amber">Pickup only</Badge>}
            {product.placeholder && <Badge tone="red">Placeholder</Badge>}
            {!product.inStock && <Badge tone="red">Out of stock</Badge>}
          </div>
        </div>
        <div className="w-44 shrink-0 text-right">
          <div className="text-[16px] text-store-text">{price}</div>
          {product.oldPrice > 0 && <div className="text-[12px] text-nop-muted line-through">{money(product.oldPrice, product.currency ?? currency)}</div>}
          <div className="mt-2 flex flex-col gap-1.5">
            <Button variant="brand" onClick={() => onAdd?.(product)} disabled={product.callForPrice}>
              {product.callForPrice ? 'Request a quote' : 'Add to cart'}
            </Button>
            <Button as="link" to={`/product/${product.id}`} size="sm">Details</Button>
          </div>
        </div>
      </article>
    );
  }
  return (
    <article className="border border-store-border bg-white flex flex-col hover:shadow-sm transition">
      <Link to={`/product/${product.id}`} className="p-3 pb-0"><ProductPicture picture={product.picture} name={product.name} /></Link>
      <div className="p-3 flex-1 flex flex-col">
        <Link to={`/product/${product.id}`} className="font-medium text-[13.5px] leading-snug text-nop-ink hover:brand-text line-clamp-2">
          {product.name}
        </Link>
        <p className="text-[12px] text-nop-muted mt-1 line-clamp-2 flex-1">{product.shortDescription}</p>
        <div className="flex flex-wrap gap-1.5 mt-2">
          {product.vendor && <Badge tone="slate">{product.vendor.name}</Badge>}
          {product.pickupOnly && <Badge tone="amber">Pickup only</Badge>}
          {product.placeholder && <Badge tone="red">Placeholder</Badge>}
        </div>
        <div className="mt-3 flex items-end justify-between gap-2">
          <div>
            <div className="text-[16px] text-store-text">{price}</div>
            {product.priceParts?.applied === 'price-list' && <div className="text-[11px] text-emerald-700">Your price list</div>}
            {product.oldPrice > 0 && <div className="text-[11.5px] text-nop-muted line-through">{money(product.oldPrice, product.currency ?? currency)}</div>}
          </div>
          <Button variant="brand" size="sm" onClick={() => onAdd?.(product)} disabled={product.callForPrice}>
            {product.callForPrice ? 'Quote' : 'Add to cart'}
          </Button>
        </div>
      </div>
    </article>
  );
}

/* --------------------------------------------------------------------- home --- */

export function Home() {
  const { content, settings, refreshCart } = useProduct();
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);

  useEffect(() => { api.get('/search?pageSize=8&sort=position').then(setData).catch(() => {}); }, [content?.clientName]);

  const add = async (p) => {
    const res = await api.post('/checkout-area/cart/items', { productId: p.id, quantity: 1 });
    await refreshCart();
    setNotice(res.ok ? `${p.name} was added to your shopping cart.` : res.warnings.join(' '));
  };

  return (
    <div className="space-y-6">
      {notice && <Alert tone="success">{notice}</Alert>}
      <section className="rounded-sm overflow-hidden border border-nop-border">
        <div className="brand-bg px-6 py-10 md:px-10 md:py-14">
          <h1 className="text-2xl md:text-3xl font-semibold max-w-2xl leading-snug">
            {settings('storeinformationsettings.storename', 'Store')}
          </h1>
          <p className="mt-2 max-w-2xl text-[14px] opacity-95">{content?.tagline}</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button as="link" to="/search" variant="default">Browse the catalogue</Button>
            <Button as="link" to="/order-status" variant="default">Track an order</Button>
          </div>
        </div>
      </section>

      <div>
        <h2 className="nop-page-title">Featured products</h2>
        {!data ? <Spinner /> : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {data.items.map((p) => <ProductBox key={p.id} product={p} onAdd={add} />)}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------- category and search -- */

export function ProductList({ mode = 'search' }) {
  const { categoryId } = useParams();
  const [params, setParams] = useSearchParams();
  const { refreshCart, content } = useProduct();
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  const [view, setView] = useState('grid');
  const [categories, setCategories] = useState([]);
  const [vendors, setVendors] = useState([]);

  const query = useMemo(() => ({
    q: params.get('q') ?? '',
    categoryId: mode === 'category' ? categoryId : params.get('categoryId'),
    vendorId: params.get('vendorId'),
    minPrice: params.get('minPrice'),
    maxPrice: params.get('maxPrice'),
    inStockOnly: params.get('inStockOnly') === 'true',
    pickupOnly: params.get('pickupOnly') === 'true',
    sort: params.get('sort') ?? 'relevance',
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 12),
  }), [params, categoryId, mode]);

  useEffect(() => {
    setData(null);
    api.get(`/search${qs(query)}`).then(setData).catch(() => {});
  }, [query, content?.clientName]);
  useEffect(() => {
    api.get('/catalogue/categories').then(setCategories).catch(() => {});
    api.get('/catalogue/vendors').then(setVendors).catch(() => {});
  }, [content?.clientName]);

  const setParam = (key, value) => {
    const next = new URLSearchParams(params);
    if (value === null || value === '' || value === false) next.delete(key);
    else next.set(key, String(value));
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  const add = async (p) => {
    const res = await api.post('/checkout-area/cart/items', { productId: p.id, quantity: 1 });
    await refreshCart();
    setNotice(res.ok ? `${p.name} was added to your shopping cart.` : res.warnings.join(' '));
  };

  const category = categories.find((c) => String(c.id) === String(query.categoryId));
  const title = mode === 'category' ? (category?.name ?? 'Category') : (query.q ? `Search: ${query.q}` : 'All products');

  return (
    <div className="grid gap-6 lg:grid-cols-[250px_1fr]">
      {/* left column: category navigation + filters (DefaultClean) */}
      <aside className="space-y-4">
        <Panel title="Categories" bodyClass="p-0">
          <ul className="divide-y divide-gray-100 text-[13px]">
            {categories.filter((c) => !c.parentCategoryId).map((c) => (
              <li key={c.id}>
                <Link to={`/category/${c.id}`} className={`block px-3 py-2 hover:bg-gray-50 ${String(c.id) === String(query.categoryId) ? 'brand-text font-medium' : ''}`}>
                  {c.name}
                </Link>
                {categories.filter((s) => s.parentCategoryId === c.id).map((s) => (
                  <Link key={s.id} to={`/category/${s.id}`} className={`block pl-6 pr-3 py-1.5 text-[12.5px] hover:bg-gray-50 ${String(s.id) === String(query.categoryId) ? 'brand-text font-medium' : 'text-nop-muted'}`}>
                    {s.name}
                  </Link>
                ))}
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Filter by" bodyClass="p-3 space-y-3">
          <div>
            <div className="text-[12px] font-semibold text-gray-700 mb-1.5">Seller</div>
            <select
              className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
              value={query.vendorId ?? ''}
              onChange={(e) => setParam('vendorId', e.target.value)}
            >
              <option value="">All sellers</option>
              {(data?.facets.vendors ?? vendors.map((v) => ({ id: v.id, name: v.name, count: '' }))).map((v) => (
                <option key={v.id} value={v.id}>{v.name}{v.count !== '' ? ` (${v.count})` : ''}</option>
              ))}
            </select>
          </div>
          {data?.facets.priceRange && (
            <div>
              <div className="text-[12px] font-semibold text-gray-700 mb-1.5">Price</div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  placeholder={String(Math.floor(data.facets.priceRange.min))}
                  defaultValue={query.minPrice ?? ''}
                  onBlur={(e) => setParam('minPrice', e.target.value)}
                  className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                  aria-label="Minimum price"
                />
                <span className="text-nop-muted">–</span>
                <input
                  type="number"
                  placeholder={String(Math.ceil(data.facets.priceRange.max))}
                  defaultValue={query.maxPrice ?? ''}
                  onBlur={(e) => setParam('maxPrice', e.target.value)}
                  className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                  aria-label="Maximum price"
                />
              </div>
            </div>
          )}
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={query.inStockOnly} onChange={(e) => setParam('inStockOnly', e.target.checked)} className="size-4" />
            In stock only {data && <span className="text-nop-muted">({data.facets.inStock})</span>}
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={query.pickupOnly} onChange={(e) => setParam('pickupOnly', e.target.checked)} className="size-4" />
            Available for pickup only {data && <span className="text-nop-muted">({data.facets.pickupOnly})</span>}
          </label>
</Panel>
      </aside>

      <div>
        {notice && <div className="mb-3"><Alert tone="success">{notice}</Alert></div>}
        <div className="nop-page-title flex flex-wrap items-end gap-3 justify-between">
          <h1 className="text-[30px] font-normal leading-tight text-store-dark">{title}</h1>
          <div className="flex items-center gap-2 text-[12.5px]">
            <span className="text-nop-muted">Sort by</span>
            <select
              className="border border-nop-border rounded-sm px-2 py-1.5"
              value={query.sort}
              onChange={(e) => setParam('sort', e.target.value)}
              aria-label="Sort by"
            >
              {(data?.sortOptions ?? []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <span className="text-nop-muted ml-2">Display</span>
            <select
              className="border border-nop-border rounded-sm px-2 py-1.5"
              value={query.pageSize}
              onChange={(e) => setParam('pageSize', e.target.value)}
              aria-label="Products per page"
            >
              {[6, 12, 24].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <div className="ml-2 flex border border-nop-border rounded-sm overflow-hidden">
              {['grid', 'list'].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  className={`px-2 py-1.5 ${view === v ? 'bg-nop-blue text-white' : 'bg-white'}`}
                >
                  {v === 'grid' ? 'Grid' : 'List'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {category?.description && <p className="text-[13px] text-nop-muted mb-4">{category.description}</p>}

        {!data ? <Spinner /> : data.items.length === 0 ? (
          <Alert tone="info">No products were found that match the selection.</Alert>
        ) : (
          <>
            <p className="text-[12.5px] text-nop-muted mb-3">{data.total} product{data.total === 1 ? '' : 's'}</p>
            <div className={view === 'grid' ? 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3'}>
              {data.items.map((p) => <ProductBox key={p.id} product={p} onAdd={add} view={view} />)}
            </div>
            {data.pages > 1 && (
              <nav className="flex items-center gap-1 mt-5" aria-label="Pagination">
                {Array.from({ length: data.pages }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setParam('page', n)}
                    className={`size-8 border rounded-sm text-[13px] ${n === data.page ? 'bg-nop-blue text-white border-nop-blue' : 'border-nop-border bg-white'}`}
                  >
                    {n}
                  </button>
                ))}
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- product details --- */

export function ProductDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { refreshCart, content } = useProduct();
  const [product, setProduct] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [notice, setNotice] = useState(null);
  const [tab, setTab] = useState('description');
  const [vacation, setVacation] = useState(null);
  // CAT-016 media and CAT-004 the options a shopper picks
  const [media, setMedia] = useState(null);
  const [options, setOptions] = useState(null);
  const [chosen, setChosen] = useState({});
  const [adjusted, setAdjusted] = useState(null);
  const [frame, setFrame] = useState(0);
  const [specs, setSpecs] = useState(null);
  const [quoteView, setQuoteView] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [slots, setSlots] = useState(null);
  const [chosenSlot, setChosenSlot] = useState('');
  const [promise, setPromise] = useState(null);
  const [report, setReport] = useState({ open: false, reasonCode: 'Counterfeit', text: '' });
  const currency = useCurrency();

  useEffect(() => {
    setProduct(null);
    api.get(`/catalogue/products/${id}?quantity=${quantity}`).then(setProduct).catch(() => {});
  }, [id, quantity, content?.clientName]);

  useEffect(() => {
    setMedia(null);
    setOptions(null);
    setChosen({});
    setAdjusted(null);
    setFrame(0);
    api.get(`/catalogue/products/${id}/media`).then(setMedia).catch(() => {});
    api.get(`/catalogue/product-attributes/${id}`).then(setOptions).catch(() => {});
    api.get(`/catalogue/products/${id}/specifications`).then(setSpecs).catch(() => {});
    api.get(`/catalogue/products/${id}/call-for-price`).then(setQuoteView).catch(() => {});
    Promise.all([
      api.get(`/catalogue/products/${id}/returnability`).catch(() => null),
      api.get(`/catalogue/products/${id}/availability`).catch(() => null),
    ]).then(([returnability, availability]) => setPolicy({ returnability, availability }));
    api.get(`/catalogue/products/${id}/slots`).then(setSlots).catch(() => setSlots(null));
    api.get(`/catalogue/products/${id}/delivery-promise`).then(setPromise).catch(() => setPromise(null));
  }, [id]);

  // the turnable view: the pictures rotate in sequence
  useEffect(() => {
    if (!media?.spin?.frames) return undefined;
    const timer = setInterval(() => setFrame((f) => (f + 1) % media.spin.frames), 900);
    return () => clearInterval(timer);
  }, [media?.spin?.frames]);

  // SEL-019: where the seller is away and the shop lets a paused page be seen, the notice goes in
  // the widget zone productdetails_top
  useEffect(() => {
    setVacation(null);
    if (!product?.vendor?.id) return;
    api.get(`/sellers/${product.vendor.id}/vacation-notice?surface=product`)
      .then(setVacation)
      .catch(() => {});
  }, [product?.vendor?.id]);

  if (!product) return <Spinner />;

  // CAT-021: a shopper may report a listing, and is told it has been received
  const sendReport = async () => {
    const res = await api.post(`/catalogue/products/${id}/report`, {
      reasonCode: report.reasonCode, text: report.text,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true ? res.message : res.message ?? 'The report was not sent.');
    setReport({ open: false, reasonCode: 'Counterfeit', text: '' });
  };

  // CAT-013: what a call-for-price page offers, and the request itself
  const askForQuote = async () => {
    if (quoteView?.requestQuoteButton?.asksToSignIn) {
      navigate(`/login?returnUrl=/product/${id}`);
      return;
    }
    const res = await api.post(`/catalogue/products/${id}/request-quote`, { quantity })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? res.message
      : res.message ?? 'A quote cannot be requested for this product.');
  };

  // SEC-002 owns who may have a file: the link asks it, and the answer is what the shopper is told
  const download = async (brochure) => {
    const res = await api.post('/security/downloads/access', {
      downloadGuid: brochure.downloadGuid, area: 'storefront',
    }).catch((err) => ({ allowed: false, message: err.message }));
    setNotice(res.allowed === true
      ? `${brochure.title} is ready to download.`
      : res.message ?? `${brochure.title} cannot be downloaded here.`);
  };

  const choose = async (mappingId, valueId) => {
    const next = { ...chosen, [mappingId]: valueId };
    setChosen(next);
    const ids = Object.values(next).filter((v) => v !== '').map(Number);
    if (ids.length === 0) { setAdjusted(null); return; }
    const res = await api.post(`/catalogue/products/${id}/price-with-attributes`, { chosenValueIds: ids })
      .catch(() => null);
    setAdjusted(res?.ok === true ? res : null);
  };

  const add = async () => {
    const res = await api.post('/checkout-area/cart/items', { productId: product.id, quantity });
    await refreshCart();
    if (res.ok) navigate('/cart');
    else setNotice(res.warnings.join(' '));
  };

  const tabs = [
    { id: 'description', label: 'Description' },
    {
      id: 'specifications',
      label: 'Specifications',
      count: (specs?.specifications ?? []).length || Object.keys(product.specifications ?? {}).length,
    },
    { id: 'delivery', label: 'Delivery' },
    { id: 'reviews', label: 'Reviews' },
  ];

  return (
    <div className="space-y-6">
      {notice && <Alert tone="warning">{notice}</Alert>}
      {/* widget zone productdetails_top */}
      {vacation?.show && (
        <Alert tone="info" title="This seller is away">{vacation.notice.text}</Alert>
      )}
      <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5">
        <Link to="/" className="hover:brand-text">Home</Link>
        {product.categories.map((c) => (
          <React.Fragment key={c.id}>
            <span className="text-gray-300">/</span>
            <Link to={`/category/${c.id}`} className="hover:brand-text">{c.name}</Link>
          </React.Fragment>
        ))}
        <span className="text-gray-300">/</span>
        <span className="text-gray-700">{product.name}</span>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr]">
        <div className="max-w-md space-y-3">
          <ProductPicture picture={product.picture} name={product.name} size="lg" />
          {(media?.pictures ?? []).length > 1 && (
            <div className="flex flex-wrap gap-2">
              {media.pictures.map((p) => (
                <span
                  key={p.pictureId}
                  title={p.altAttribute ?? p.filename}
                  className="h-14 w-14 border border-nop-border bg-nop-head flex items-center justify-center text-[10px] text-nop-muted text-center px-1 overflow-hidden"
                >
                  {p.filename}
                </span>
              ))}
            </div>
          )}
          {media?.zoomEnabled && (
            <p className="text-[11.5px] text-nop-muted">Click a picture to see it full size over the page.</p>
          )}
          {/* widget zone productdetails_after_pictures */}
          {media?.spin && (
            <div className="border border-nop-border p-3">
              <p className="text-[12.5px] font-medium mb-2">Turn it round</p>
              <div className="h-40 bg-nop-head flex items-center justify-center text-[12px] text-nop-muted">
                {`View ${frame + 1} of ${media.spin.frames}`}
              </div>
            </div>
          )}
          {media?.object3d && (
            <div className="border border-nop-border p-3">
              <p className="text-[12.5px] font-medium mb-2">In three dimensions</p>
              <div className="h-40 bg-nop-head flex items-center justify-center text-[12px] text-nop-muted text-center px-3">
                {media.object3d.altText ?? media.object3d.fileName}
              </div>
              <p className="text-[11.5px] text-nop-muted mt-2">
                {[
                  media.object3d.viewer.cameraControl ? 'turn it yourself' : null,
                  media.object3d.viewer.zoom ? 'zoom in' : null,
                  media.object3d.viewer.autoRotate ? 'it turns by itself' : null,
                ].filter(Boolean).join(', ') || 'a still view'}
              </p>
            </div>
          )}
          {(media?.videos ?? []).length > 0 && (
            <div className="border border-nop-border p-3">
              <p className="text-[12.5px] font-medium mb-2">Watch it</p>
              {media.videos.map((v) => (
                <div
                  key={v.videoId}
                  className="bg-nop-head flex items-center justify-center text-[12px] text-nop-muted"
                  style={{ width: v.width ? `${Math.min(Number(v.width), 320)}px` : '100%', height: v.height ? `${Math.min(Number(v.height), 200)}px` : '160px' }}
                >
                  Video
                </div>
              ))}
            </div>
          )}
          {(media?.brochures ?? []).length > 0 && (
            <div className="border border-nop-border p-3">
              <p className="text-[12.5px] font-medium mb-2">Read more</p>
              <ul className="text-[13px] space-y-1">
                {media.brochures.map((b) => (
                  <li key={b.downloadId}>
                    <button
                      type="button"
                      className="underline hover:brand-text text-left"
                      onClick={() => download(b)}
                    >
                      {b.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div>
          <h1 className="text-[22px] font-semibold leading-snug">{product.name}</h1>
          <p className="text-[13.5px] text-nop-muted mt-2">{product.shortDescription}</p>

          {product.placeholder && (
            <div className="mt-3"><Alert tone="warning" title="Client content not supplied">{product.placeholder}</Alert></div>
          )}

          <div className="mt-4 border-y border-nop-border py-3 space-y-1.5 text-[13px]">
            <div className="flex gap-2"><span className="text-nop-muted w-28">SKU</span><span className="font-mono text-[12.5px]">{product.sku}</span></div>
            <div className="flex gap-2">
              <span className="text-nop-muted w-28">Availability</span>
              <span className={product.inStock ? 'text-emerald-700' : 'text-nop-red'}>
                {product.inStock ? `In stock (${product.stockQuantity} ${product.unit})` : 'Out of stock'}
              </span>
            </div>
            {product.vendor && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">Sold by</span>
                <span>
                  <Link to={`/vendor/${product.vendor.id}`} className="hover:brand-text underline">
                    {product.vendor.name}
                  </Link>
                  {product.vendor.rating ? ` · ${product.vendor.rating}/5` : ''}
                </span>
              </div>
            )}
            {product.packSize && <div className="flex gap-2"><span className="text-nop-muted w-28">Pack size</span><span>{product.packSize}</span></div>}
            {promise?.deliveryPromise && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">Delivery</span>
                <span>{promise.deliveryPromise.text}</span>
              </div>
            )}
            {!promise?.deliveryPromise && promise?.nativeDeliveryDate && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">Delivery</span>
                <span>{promise.nativeDeliveryDate}</span>
              </div>
            )}
            {promise?.pickup && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">Collection</span>
                <Badge tone="green">{promise.pickup.text}</Badge>
              </div>
            )}
            {policy?.returnability?.notReturnable && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">Returns</span>
                <Badge tone="amber">{policy.returnability.label?.text ?? 'This item cannot be returned.'}</Badge>
              </div>
            )}
            {policy?.availability?.preOrder && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">On sale from</span>
                <span>{new Date(policy.availability.availableFrom).toLocaleDateString()}</span>
              </div>
            )}
            {policy?.availability && policy.availability.added === false && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">Availability</span>
                <Badge tone="red">Not available at the moment</Badge>
              </div>
            )}
            {product.pickupOnly && (
              <div className="flex gap-2"><span className="text-nop-muted w-28">Fulfilment</span><Badge tone="amber">Collection at an outlet only</Badge></div>
            )}
          </div>

          <div className="mt-4">
            {product.callForPrice ? (
              <div>
                <div className="text-[20px] font-semibold">Call for price</div>
                {/* widget zone productdetails_add_info */}
                <Button
                  variant="brand"
                  size="lg"
                  className="mt-3"
                  onClick={askForQuote}
                  disabled={quoteView !== null && quoteView.requestQuoteButton === null}
                >
                  {quoteView?.requestQuoteButton?.asksToSignIn
                    ? 'Sign in to request a quote'
                    : (quoteView?.requestQuoteButton?.label ?? 'Request a quote')}
                </Button>
                <p className="text-[11.5px] text-nop-muted mt-2">
                  This product has no price on the page: tell us how much you need and we answer with a price.
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-end gap-3">
                  <div className="text-[26px] font-semibold">{money(product.finalPrice, product.currency ?? currency)}</div>
                  {product.oldPrice > 0 && <div className="text-[15px] text-nop-muted line-through">{money(product.oldPrice, product.currency ?? currency)}</div>}
                  <span className="text-[12.5px] text-nop-muted pb-1">per {product.unit}</span>
                </div>
                {product.priceParts?.applied !== 'base' && (
                  <div className="mt-1.5 text-[12px]">
                    {product.priceParts.priceList && <Badge tone="green">Price list: {product.priceParts.priceList.name}</Badge>}
                    {product.priceParts.tierPrice && <Badge tone="blue">Tier price from {product.priceParts.tierPrice.quantity} {product.unit}</Badge>}
                    {product.priceParts.note && <p className="text-[11.5px] text-nop-muted mt-1">{product.priceParts.note}</p>}
                  </div>
                )}
                {(product.tierPrices ?? []).length > 0 && (
                  <table className="mt-3 text-[12.5px] border border-nop-border">
                    <thead><tr className="bg-nop-head"><th className="text-left px-2 py-1 font-medium">Quantity</th><th className="text-left px-2 py-1 font-medium">Unit price</th></tr></thead>
                    <tbody>
                      {product.tierPrices.map((t) => (
                        <tr key={t.quantity} className="border-t border-nop-border">
                          <td className="px-2 py-1">{t.quantity}+</td>
                          <td className="px-2 py-1">{money(t.price, product.currency ?? currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {(options?.attributes ?? []).length > 0 && (
                  <div className="mt-4 space-y-3">
                    {options.attributes.map((a) => (
                      <label key={a.mappingId} className="block text-[12.5px]">
                        <span className="block text-nop-muted mb-1">
                          {a.name}
                          {a.isRequired ? ' *' : ''}
                        </span>
                        <select
                          value={chosen[a.mappingId] ?? ''}
                          onChange={(e) => choose(a.mappingId, e.target.value)}
                          className="border border-nop-border rounded-sm px-2 py-2 text-[14px] min-w-56"
                        >
                          <option value="">Please select</option>
                          {a.values.map((v) => (
                            <option key={v.valueId} value={v.valueId}>
                              {v.name}
                              {v.priceAdjustment
                                ? ` (${v.priceAdjustment > 0 ? '+' : ''}${v.priceAdjustmentUsePercentage ? `${v.priceAdjustment}%` : money(v.priceAdjustment, product.currency ?? currency)})`
                                : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                    {adjusted && (
                      <p className="text-[13px]">
                        <span className="font-semibold">{money(adjusted.price, product.currency ?? currency)}</span>
                        <span className="text-nop-muted">
                          {` with what you chose - ${adjusted.weight} to carry`}
                        </span>
                      </p>
                    )}
                  </div>
                )}
                {(slots?.free ?? []).length > 0 && (
                  <div className="mt-4">
                    <label className="block text-[12.5px]">
                      <span className="block text-nop-muted mb-1">Choose a time</span>
                      <select
                        value={chosenSlot}
                        onChange={(e) => setChosenSlot(e.target.value)}
                        className="border border-nop-border rounded-sm px-2 py-2 text-[14px] min-w-72"
                      >
                        <option value="">when would suit you?</option>
                        {slots.free.map((slot) => (
                          <option key={slot.slotId} value={slot.slotId}>
                            {`${new Date(slot.start).toLocaleString()}${slot.outlet ? ` at ${slot.outlet}` : ''} - ${slot.placesLeft} left`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="text-[11.5px] text-nop-muted mt-1">
                      Your time is held while you check out, and goes back if you do not finish.
                    </p>
                  </div>
                )}
                <div className="mt-4 flex items-end gap-3">
                  <label className="text-[12.5px]">
                    <span className="block text-nop-muted mb-1">Quantity</span>
                    <input
                      type="number"
                      min={product.orderMinimumQuantity}
                      max={product.orderMaximumQuantity}
                      value={quantity}
                      onChange={(e) => setQuantity(Math.max(1, Number(e.target.value)))}
                      className="w-24 border border-nop-border rounded-sm px-2 py-2 text-[14px]"
                    />
                  </label>
                  <Button variant="brand" size="lg" onClick={add}>Add to cart</Button>
                  <Button size="lg" disabled title="The wish list is not switched on in this shop">Add to wishlist</Button>
                </div>
                <p className="text-[11.5px] text-nop-muted mt-2">
                  Minimum {product.orderMinimumQuantity}, maximum {product.orderMaximumQuantity} per order.
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="text-[12.5px]">
        {report.open ? (
          <div className="border border-nop-border bg-white p-3 space-y-2 max-w-xl">
            <p className="font-medium">Tell us what is wrong with this listing</p>
            <label className="block">
              <span className="block text-nop-muted mb-1">What is wrong</span>
              <select
                value={report.reasonCode}
                onChange={(e) => setReport({ ...report, reasonCode: e.target.value })}
                className="border border-nop-border rounded-sm px-2 py-1.5"
              >
                <option value="Counterfeit">It is not genuine</option>
                <option value="Misleading">The description is wrong</option>
                <option value="Prohibited">It should not be sold here</option>
                <option value="Other">Something else</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-nop-muted mb-1">Anything else we should know</span>
              <textarea
                rows={3}
                value={report.text}
                onChange={(e) => setReport({ ...report, text: e.target.value })}
                className="w-full border border-nop-border rounded-sm px-2 py-1.5"
              />
            </label>
            <div className="flex gap-2">
              <Button size="sm" variant="brand" onClick={sendReport}>Send it</Button>
              <Button size="sm" onClick={() => setReport({ ...report, open: false })}>Cancel</Button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="text-nop-muted underline hover:brand-text"
            onClick={() => setReport({ ...report, open: true })}
          >
            Report this listing
          </button>
        )}
      </div>

      <div>
        <Tabs tabs={tabs} active={tab} onChange={setTab} />
        <div className="border border-t-0 border-nop-border bg-white p-4 text-[13px]">
          {tab === 'description' && (
            <div className="space-y-2">
              <p>{product.fullDescription || product.shortDescription || 'No description was supplied.'}</p>
              {product.origin && <p className="text-nop-muted">Origin: {product.origin}</p>}
            </div>
          )}
          {tab === 'specifications' && (
            (specs?.specifications ?? []).filter((x) => x.showOnProductPage !== false).length
              ? (
                <KeyValue
                  rows={specs.specifications
                    .filter((x) => x.showOnProductPage !== false)
                    .map((x) => [x.name, x.value])}
                />
              )
              : (Object.keys(product.specifications ?? {}).length
                ? <KeyValue rows={Object.entries(product.specifications)} />
                : <p className="text-nop-muted">No specification attributes were supplied.</p>)
          )}
          {tab === 'delivery' && (
            <div className="space-y-2">
              <p>
                {product.isShipEnabled
                  ? 'Delivery and collection options, fees and the expected delivery date are shown at checkout.'
                  : 'This is a service or a digital item: it is not shipped.'}
              </p>
              {(promise?.estimate ?? []).length > 0 && (
                <ul className="list-disc pl-5">
                  {promise.estimate.map((option) => (
                    <li key={option.name}>
                      {`${option.name}${option.fee === null ? '' : ` - ${money(option.fee, product.currency ?? currency)}`}`}
                    </li>
                  ))}
                </ul>
              )}
              {promise?.returnsSummary && (
                <p>
                  <a className="underline hover:brand-text" href={promise.returnsSummary.url}>
                    {promise.returnsSummary.title}
                  </a>
                </p>
              )}
              {promise?.disputeSummary && (
                <p>
                  <a className="underline hover:brand-text" href={promise.disputeSummary.url}>
                    {promise.disputeSummary.title}
                  </a>
                </p>
              )}
              {promise?.notReturnable && <p>{promise.notReturnable.text}</p>}
            </div>
          )}
          {tab === 'reviews' && (
            <div className="space-y-2">
              <p className="text-nop-muted">No reviews yet.</p>
</div>
          )}
        </div>
      </div>
    </div>
  );
}
