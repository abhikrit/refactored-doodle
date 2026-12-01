// Storefront catalogue screens - the DefaultClean pages, extended where the PRD extends them.
//   Home              CAT-001, SRC-007, SRC-015
//   Category / Search CAT-001, SRC-001, SRC-003, SRC-005, SRC-006, SRC-018
//   Product details   CAT-002, CAT-004, CAT-012, CAT-013, CAT-016, CAT-020, CAT-029, CAT-031, CAT-041
//   Tag page          SRC-001
//   Comparison page   SRC-013
//   Services area     SRC-020
//   Producer, topic   CAT-020

import React, {
  useCallback, useEffect, useMemo, useState,
} from 'react';
import { Link, useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { api, qs, timedGet } from '../../lib/api.js';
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

export function ProductBox({
  product, onAdd, view = 'grid', promise = null, onCompare = null, onQuickView = null,
  onWishlist = null, badges = [],
}) {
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
            {/* widget zone productbox_addinfo_before - PRD-SRC-017 */}
            {badges.map((b) => <Badge key={`b-${b.id}`} tone="blue">{b.name}</Badge>)}
            {product.pickupOnly && <Badge tone="amber">Pickup only</Badge>}
            {product.placeholder && <Badge tone="red">Placeholder</Badge>}
            {!product.inStock && <Badge tone="red">Out of stock</Badge>}
          </div>
          {/* widget zone productbox_addinfo_middle - PRD-SRC-018 */}
          {promise?.deliveryText && (
            <p className="text-[12px] text-nop-muted mt-1.5">{promise.deliveryText}</p>
          )}
          {promise?.pickup && (
            <p className="text-[12px] text-emerald-700 mt-0.5">{promise.pickup.message}</p>
          )}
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
          {/* widget zone productbox_addinfo_before - PRD-SRC-017 */}
          {badges.map((b) => <Badge key={`b-${b.id}`} tone="blue">{b.name}</Badge>)}
          {product.pickupOnly && <Badge tone="amber">Pickup only</Badge>}
          {product.placeholder && <Badge tone="red">Placeholder</Badge>}
        </div>
        {/* widget zone productbox_addinfo_middle - PRD-SRC-018 */}
        {promise?.deliveryText && (
          <p className="text-[12px] text-nop-muted mt-1.5">{promise.deliveryText}</p>
        )}
        {promise?.pickup && (
          <p className="text-[12px] text-emerald-700 mt-0.5">{promise.pickup.message}</p>
        )}
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px]">
          {onQuickView && (
            <button type="button" onClick={() => onQuickView(product)} className="underline text-nop-muted hover:brand-text">
              Quick view
            </button>
          )}
          {onWishlist && (
            <button type="button" onClick={() => onWishlist(product)} className="underline text-nop-muted hover:brand-text">
              Add to wishlist
            </button>
          )}
          {onCompare && (
            <button type="button" onClick={() => onCompare(product)} className="underline text-nop-muted hover:brand-text">
              Add to compare list
            </button>
          )}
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
  // PRD-SRC-007 the slider and the dated banners, PRD-SRC-015 the bestsellers and trending,
  // PRD-SRC-008 the new arrivals and recently viewed
  const [slider, setSlider] = useState(null);
  const [banners, setBanners] = useState([]);
  const [bestsellers, setBestsellers] = useState([]);
  const [trending, setTrending] = useState([]);
  const [newArrivals, setNewArrivals] = useState([]);
  const [recentlyViewed, setRecentlyViewed] = useState([]);
  // PRD-SRC-017 the seller badges on the cards and the featured-seller block
  const [cardBadges, setCardBadges] = useState({});
  const [featuredSellers, setFeaturedSellers] = useState([]);

  useEffect(() => { api.get('/search?pageSize=8&sort=position').then(setData).catch(() => {}); }, [content?.clientName]);
  useEffect(() => {
    api.get('/search/slider').then(setSlider).catch(() => setSlider(null));
    api.get('/search/placements?kind=banner')
      .then((d) => setBanners(d.showing ?? []))
      .catch(() => setBanners([]));
    api.get('/search/popular/bestsellers')
      .then((d) => setBestsellers(d.items ?? []))
      .catch(() => setBestsellers([]));
    api.get('/search/popular/trending')
      .then((d) => setTrending(d.items ?? []))
      .catch(() => setTrending([]));
    api.get('/search/blocks/new-products')
      .then((d) => setNewArrivals(d.items ?? []))
      .catch(() => setNewArrivals([]));
    api.get('/search/featured-sellers')
      .then((d) => setFeaturedSellers(d.showing ?? []))
      .catch(() => setFeaturedSellers([]));
    let seen = [];
    try {
      seen = JSON.parse(localStorage.getItem('nop-recently-viewed') ?? '[]');
    } catch { seen = []; }
    if (seen.length > 0) {
      api.get(`/search/blocks/recently-viewed?recentlyViewed=${seen.join(',')}`)
        .then((d) => setRecentlyViewed(d.items ?? []))
        .catch(() => setRecentlyViewed([]));
    }
  }, [content?.clientName]);

  // the badges of every card on the page, read in one call
  const shown = [
    ...(data?.items ?? []), ...bestsellers, ...trending, ...newArrivals, ...recentlyViewed,
  ].map((p) => p.id);
  const key = shown.join(',');
  useEffect(() => {
    if (key === '') { setCardBadges({}); return; }
    api.get(`/search/card-badges?productIds=${key}`)
      .then((d) => setCardBadges(Object.fromEntries((d.cards ?? []).map((c) => [String(c.productId), c.badges ?? []]))))
      .catch(() => setCardBadges({}));
  }, [key]);

  const add = async (p) => {
    const res = await api.post('/checkout-area/cart/items', { productId: p.id, quantity: 1 });
    await refreshCart();
    setNotice(res.ok ? `${p.name} was added to your shopping cart.` : res.warnings.join(' '));
  };

  const block = (title, rows) => (rows.length === 0 ? null : (
    <div>
      <h2 className="nop-page-title">{title}</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {rows.map((p) => (
          <ProductBox
            key={`${title}-${p.id}`}
            product={p}
            onAdd={add}
            badges={cardBadges[String(p.id)] ?? []}
          />
        ))}
      </div>
    </div>
  ));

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

      {/* widget zone home_page_top - the bundled Swiper slider and the dated banners */}
      {(slider?.slides ?? []).length > 0 && (
        <section className="border border-nop-border bg-white p-3">
          <div className="flex gap-3 overflow-x-auto">
            {slider.slides.map((slide) => (
              <div key={slide.id} className="min-w-[14rem] border border-nop-border bg-nop-head p-4">
                <div className="text-[13px] font-medium">{slide.title}</div>
                <div className="text-[11.5px] text-nop-muted mt-1">
                  {slide.pictureId ? `Picture ${slide.pictureId}` : 'No picture'}
                </div>
              </div>
            ))}
          </div>
          <p className="text-[11.5px] text-nop-muted mt-2">
            {slider.autoplay
              ? `The slides rotate every ${Math.round((slider.autoplayDelayMs ?? 0) / 1000)} seconds.`
              : 'The slides do not rotate by themselves.'}
          </p>
        </section>
      )}
      {banners.length > 0 && (
        <section className="space-y-2">
          {banners.map((banner) => (
            <div key={banner.id} className="border border-nop-border bg-nop-head px-4 py-3 text-[13px]">
              {banner.url
                ? <Link to={banner.url} className="brand-text hover:underline">{banner.title}</Link>
                : banner.title}
            </div>
          ))}
        </section>
      )}

      <div>
        <h2 className="nop-page-title">Featured products</h2>
        {!data ? <Spinner /> : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {data.items.map((p) => (
              <ProductBox key={p.id} product={p} onAdd={add} badges={cardBadges[String(p.id)] ?? []} />
            ))}
          </div>
        )}
      </div>

      {/* PRD-SRC-017: the featured sellers, inside their dates and active */}
      {featuredSellers.length > 0 && (
        <section>
          <h2 className="nop-page-title">Featured sellers</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {featuredSellers.map((seller) => (
              <div key={seller.id} className="border border-store-border bg-white p-3" data-featured-seller={seller.vendorId}>
                <Link to={`/vendor/${seller.vendorId}`} className="text-[14px] brand-text hover:underline">
                  {seller.name}
                </Link>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {(seller.badges ?? []).map((b) => <Badge key={b.id} tone="blue">{b.name}</Badge>)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {block('Bestsellers', bestsellers)}
      {block('Trending now', trending)}
      {block('New arrivals', newArrivals)}
      {block('Recently viewed products', recentlyViewed)}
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
  // PRD-SRC-001: what the advanced form offers is the shop's own configuration
  const [form, setForm] = useState(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // PRD-SRC-004 the location mode, PRD-SRC-018 the promise on each card, PRD-SRC-013 comparison
  const [districts, setDistricts] = useState(null);
  const [outlets, setOutlets] = useState([]);
  const [promises, setPromises] = useState({});
  // PRD-SRC-023 the weak-connection behaviour of the results request
  const [resilience, setResilience] = useState(null);
  const [slow, setSlow] = useState(null);
  const [attempt, setAttempt] = useState(0);
  // PRD-SRC-017 the seller badges in the productbox_addinfo_before zone of each card
  const [cardBadges, setCardBadges] = useState({});
  // PRD-SRC-027 the quick view, PRD-SRC-010 the wish list, PRD-SRC-011 the saved search
  const [quickView, setQuickView] = useState(null);
  const currency = useCurrency();

  const query = useMemo(() => ({
    q: params.get('q') ?? '',
    categoryId: mode === 'category' ? categoryId : params.get('categoryId'),
    includeSubcategories: params.get('includeSubcategories') !== 'false',
    vendorId: params.get('vendorId'),
    manufacturerId: params.get('manufacturerId'),
    minPrice: params.get('minPrice'),
    maxPrice: params.get('maxPrice'),
    inStockOnly: params.get('inStockOnly') === 'true',
    pickupOnly: params.get('pickupOnly') === 'true',
    searchDescriptions: params.get('searchDescriptions') === 'true',
    searchTags: params.get('searchTags') === 'true',
    specificationOptionIds: params.get('specificationOptionIds') ?? '',
    sort: params.get('sort') ?? 'position',
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 12),
    searchPage: mode === 'search',
  }), [params, categoryId, mode]);

  useEffect(() => {
    setData(null);
    // PRD-SRC-006: a category page carries its trail, its subcategories, its featured block and
    // the view mode the shop allows; the search page is the search itself
    // A category page is the same search, narrowed to the category: it carries the filters the
    // shopper set as well as the paging, or the price range, the brand, the seller, the stock and
    // collection switches and the attribute facets would change nothing on it.
    const url = mode === 'category' && query.categoryId
      ? `/search/categories/${query.categoryId}/page${qs({
        page: query.page,
        pageSize: query.pageSize,
        sort: query.sort,
        viewMode: view,
        q: query.q,
        vendorId: query.vendorId,
        manufacturerId: query.manufacturerId,
        minPrice: query.minPrice,
        maxPrice: query.maxPrice,
        inStockOnly: query.inStockOnly ? 'true' : null,
        pickupOnly: query.pickupOnly ? 'true' : null,
        district: query.district,
        deliveryOption: query.deliveryOption,
        radiusKm: query.radiusKm,
        latitude: query.latitude,
        longitude: query.longitude,
        outletId: query.outletId,
        searchDescriptions: query.searchDescriptions ? 'true' : null,
        searchTags: query.searchTags ? 'true' : null,
        specificationOptionIds: query.specificationOptionIds || null,
      })}`
      : `/search${qs(query)}`;
    // PRD-SRC-023: the request carries the timeout the shop set; on a timeout or an offline
    // browser the page says so and offers a retry, and the words in the box stay as they are
    timedGet(url, { timeoutMs: resilience?.timeoutMs ?? null })
      .then((answer) => { setData(answer); setSlow(null); })
      .catch((err) => {
        if (err.timeout === true || err.offline === true) {
          setSlow({
            kind: err.offline === true ? 'offline' : 'slow',
            text: err.offline === true
              ? (resilience?.messages?.offline?.text ?? 'You are offline. We will search again when your connection returns.')
              : (resilience?.messages?.slow?.text ?? 'The search is taking longer than usual. Try again.'),
            noMoreAutomaticRetries: resilience?.retryLimit !== null
              && resilience?.retryLimit !== undefined
              && attempt >= Number(resilience.retryLimit),
          });
        }
      });
  }, [query, view, mode, content?.clientName, resilience, attempt]);
  useEffect(() => {
    api.get('/search/resilience').then(setResilience).catch(() => setResilience(null));
  }, []);
  // AC-SRC-023-01-02: held while the browser is offline, sent once when it is back
  useEffect(() => {
    if (slow?.kind !== 'offline') return undefined;
    const onOnline = () => setAttempt((n) => n + 1);
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [slow]);
  useEffect(() => {
    api.get('/catalogue/categories').then(setCategories).catch(() => {});
    api.get('/catalogue/vendors').then(setVendors).catch(() => {});
    api.get('/search/form').then(setForm).catch(() => setForm(null));
    api.get('/search/districts').then(setDistricts).catch(() => setDistricts(null));
  }, [content?.clientName]);
  useEffect(() => {
    const district = params.get('district');
    api.get(`/search/outlets${district ? `?district=${encodeURIComponent(district)}` : ''}`)
      .then((d) => setOutlets(d.outlets ?? []))
      .catch(() => setOutlets([]));
  }, [params]);
  useEffect(() => {
    const rows = data?.items ?? [];
    if (rows.length === 0) { setPromises({}); return; }
    const district = params.get('district');
    api.get(`/search/card-promise?productIds=${rows.map((p) => p.id).join(',')}${district ? `&district=${encodeURIComponent(district)}` : ''}`)
      .then((d) => setPromises(Object.fromEntries((d.cards ?? []).map((c) => [String(c.productId), c]))))
      .catch(() => setPromises({}));
    api.get(`/search/card-badges?productIds=${rows.map((p) => p.id).join(',')}`)
      .then((d) => setCardBadges(Object.fromEntries((d.cards ?? []).map((c) => [String(c.productId), c.badges ?? []]))))
      .catch(() => setCardBadges({}));
  }, [data, params]);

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

  const openQuickView = async (p) => {
    const res = await api.get(`/search/products/${p.id}/quick-view`).catch(() => null);
    setQuickView(res?.ok === true ? res : null);
  };

  const wishlist = async (p) => {
    const res = await api.post('/search/wishlist', { productId: p.id })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? `${p.name} was saved to your wishlist.`
      : (res.enabled === false ? 'The wishlist is switched off in this shop.' : (res.message ?? 'It was not saved.')));
  };

  const saveThisSearch = async () => {
    const res = await api.post('/search/saved-searches', {
      name: query.q ? `Search: ${query.q}` : 'Saved search',
      query: {
        q: query.q,
        categoryId: query.categoryId,
        vendorId: query.vendorId,
        manufacturerId: query.manufacturerId,
        minPrice: query.minPrice,
        maxPrice: query.maxPrice,
        inStockOnly: query.inStockOnly,
      },
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? 'This search was saved. We will tell you when new products match it.'
      : (res.message ?? 'The search was not saved.'));
  };

  const compare = async (p) => {
    const res = await api.post('/search/compare', { productId: p.id })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? `${p.name} was added to your comparison list (${res.items.length} of ${res.maximum}).`
      : (res.enabled === false ? 'Comparing products is switched off in this shop.' : res.message));
  };

  const category = categories.find((c) => String(c.id) === String(query.categoryId));
  const title = mode === 'category' ? (category?.name ?? 'Category') : (query.q ? `Search: ${query.q}` : 'All products');

  return (
    <div className="grid gap-6 lg:grid-cols-[250px_1fr]">
      {/* left column: category navigation + filters (DefaultClean) */}
      <aside className="space-y-4 min-w-0">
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
          <div className={data && data.facets?.sellerFacetEnabled !== true ? 'hidden' : ''}>
            <div className="text-[12px] font-semibold text-gray-700 mb-1.5">Seller</div>
            <select
              className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
              value={query.vendorId ?? ''}
              onChange={(e) => setParam('vendorId', e.target.value)}
              aria-label="Seller"
            >
              <option value="">All sellers</option>
              {(data?.facets?.vendors ?? vendors.map((v) => ({ id: v.id, name: v.name, count: '' }))).map((v) => (
                <option key={v.id} value={v.id}>{v.name}{v.count !== '' ? ` (${v.count})` : ''}</option>
              ))}
            </select>
          </div>
          {(data?.facets?.manufacturers ?? []).length > 0 && (
            <div>
              <div className="text-[12px] font-semibold text-gray-700 mb-1.5">Brand</div>
              <select
                className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                value={query.manufacturerId ?? ''}
                onChange={(e) => setParam('manufacturerId', e.target.value)}
                aria-label="Brand"
              >
                <option value="">All brands</option>
                {data.facets.manufacturers.map((b) => (
                  <option key={b.id} value={b.id}>{`${b.name} (${b.count})`}</option>
                ))}
              </select>
            </div>
          )}
          {data?.facets?.price && (
            <div>
              <div className="text-[12px] font-semibold text-gray-700 mb-1.5">Price</div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  placeholder={String(Math.floor(data.facets.price.min))}
                  defaultValue={query.minPrice ?? ''}
                  onBlur={(e) => setParam('minPrice', e.target.value)}
                  className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                  aria-label="Minimum price"
                />
                <span className="text-nop-muted">–</span>
                <input
                  type="number"
                  placeholder={String(Math.ceil(data.facets.price.max))}
                  defaultValue={query.maxPrice ?? ''}
                  onBlur={(e) => setParam('maxPrice', e.target.value)}
                  className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                  aria-label="Maximum price"
                />
              </div>
            </div>
          )}
          {(data?.facets?.specifications ?? []).map((spec) => (
            <div key={spec.key}>
              <div className="text-[12px] font-semibold text-gray-700 mb-1.5">{spec.key}</div>
              <ul className="space-y-1">
                {spec.values.map((value) => {
                  const picked = (params.get(`spec.${spec.key}`) ?? '') === String(value.value);
                  return (
                    <li key={value.value}>
                      <label className="flex items-center gap-2 text-[13px]">
                        <input
                          type="checkbox"
                          className="size-4"
                          checked={picked}
                          onChange={(e) => setParam(`spec.${spec.key}`, e.target.checked ? value.value : '')}
                        />
                        {`${value.value} (${value.count})`}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {data?.facets?.inStockFacetEnabled === true && (
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={query.inStockOnly} onChange={(e) => setParam('inStockOnly', e.target.checked)} className="size-4" />
              In stock only
              {data?.facets?.inStock && <span className="text-nop-muted">{` (${data.facets.inStock.count})`}</span>}
            </label>
          )}
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={query.pickupOnly} onChange={(e) => setParam('pickupOnly', e.target.checked)} className="size-4" />
            Available for pickup only
          </label>
</Panel>

        {/* PRD-SRC-004: where the shopper is, and what they can collect near them */}
        {data?.facets?.locationFacetEnabled === true && (
          <Panel title="Where you are" bodyClass="p-3 space-y-3">
            <div>
              <div className="text-[12px] font-semibold text-gray-700 mb-1.5">District</div>
              <select
                aria-label="District"
                className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                value={params.get('district') ?? ''}
                onChange={(e) => setParam('district', e.target.value)}
              >
                <option value="">Anywhere</option>
                {(districts?.districts ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            <div>
              <div className="text-[12px] font-semibold text-gray-700 mb-1.5">Delivery option</div>
              <select
                aria-label="Delivery option"
                className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                value={params.get('deliveryOption') ?? ''}
                onChange={(e) => setParam('deliveryOption', e.target.value)}
              >
                <option value="">Any way</option>
                <option value="delivery">Delivered to me</option>
                <option value="pickup">Collected at an outlet</option>
              </select>
            </div>
            <div>
              <div className="text-[12px] font-semibold text-gray-700 mb-1.5">Collect at</div>
              <select
                aria-label="Collect at"
                className="w-full border border-nop-border rounded-sm px-2 py-1.5 text-[13px]"
                value={params.get('outletId') ?? ''}
                onChange={(e) => setParam('outletId', e.target.value)}
              >
                <option value="">Any outlet</option>
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>{`${o.name}${o.district ? ` - ${o.district}` : ''}`}</option>
                ))}
              </select>
              {(params.get('outletId') ?? '') !== '' && (() => {
                const chosen = outlets.find((o) => String(o.id) === params.get('outletId'));
                return chosen?.openingHours
                  ? <p className="text-[11.5px] text-nop-muted mt-1">{chosen.openingHours}</p>
                  : null;
              })()}
            </div>
            {districts?.addressFieldStated === false && (
              <p className="text-[11.5px] text-nop-muted">{districts.note}</p>
            )}
          </Panel>
        )}
      </aside>

      <div className="min-w-0">
        {notice && <div className="mb-3"><Alert tone="success">{notice}</Alert></div>}
        <div className="nop-page-title flex flex-wrap items-end gap-3 justify-between">
          <h1 className="text-[30px] font-normal leading-tight text-store-dark">{title}</h1>
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="text-nop-muted">Sort by</span>
            <select
              className="border border-nop-border rounded-sm px-2 py-1.5"
              value={query.sort}
              onChange={(e) => setParam('sort', e.target.value)}
              aria-label="Sort by"
            >
              {(data?.sortOptions ?? []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <span className="text-nop-muted sm:ml-2">Display</span>
            <select
              className="border border-nop-border rounded-sm px-2 py-1.5"
              value={query.pageSize}
              onChange={(e) => setParam('pageSize', e.target.value)}
              aria-label="Products per page"
            >
              {(data?.pageSizeOptions ?? [6, 12, 24]).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <div className={`sm:ml-2 flex border border-nop-border rounded-sm overflow-hidden${data && data.mayChangeViewMode === false ? ' hidden' : ''}`}>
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

        {(data?.breadcrumb?.items ?? []).length > 0 && (
          <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5 mb-3">
            {data.breadcrumb.items.map((item, index) => (
              <React.Fragment key={`${item.id ?? 'home'}-${item.name}`}>
                {index > 0 && <span className="text-gray-300">/</span>}
                {item.id === null
                  ? <Link to="/" className="hover:brand-text">{item.name}</Link>
                  : (index === data.breadcrumb.items.length - 1
                    ? <span className="text-gray-700">{item.name}</span>
                    : <Link to={`/category/${item.id}`} className="hover:brand-text">{item.name}</Link>)}
              </React.Fragment>
            ))}
          </div>
        )}

        {(data?.category?.description ?? category?.description) && (
          <p className="text-[13px] text-nop-muted mb-4">
            {data?.category?.description ?? category?.description}
          </p>
        )}

        {(data?.subcategories ?? []).length > 0 && (
          <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {data.subcategories.map((sub) => (
              <Link
                key={sub.id}
                to={`/category/${sub.id}`}
                className="border border-nop-border bg-white p-3 text-center hover:shadow-sm"
              >
                <div className="h-20 bg-nop-head flex items-center justify-center text-[11px] text-nop-muted">
                  {sub.pictureId ? `Picture ${sub.pictureId}` : 'No picture'}
                </div>
                <div className="mt-2 text-[13px] font-medium">{sub.name}</div>
              </Link>
            ))}
          </div>
        )}

        {(data?.featured ?? []).length > 0 && (
          <div className="mb-6">
            <h2 className="text-[18px] font-normal text-store-dark mb-3">Featured products</h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {data.featured.map((p) => <ProductBox key={`featured-${p.id}`} product={p} onAdd={add} />)}
            </div>
          </div>
        )}

        {mode === 'search' && (
          <div className="mb-4 border border-nop-border bg-nop-head">
            <button
              type="button"
              className="w-full text-left px-3 py-2 text-[13px] font-medium"
              onClick={() => setAdvancedOpen(!advancedOpen)}
            >
              {advancedOpen ? 'Hide advanced search' : 'Advanced search'}
            </button>
            {advancedOpen && (
              <div className="bg-white border-t border-nop-border p-3 grid gap-3 sm:grid-cols-2 text-[13px]">
                <label className="block">
                  <span className="block text-[12px] font-semibold text-gray-700 mb-1">Category</span>
                  <select
                    className="w-full border border-nop-border rounded-sm px-2 py-1.5"
                    value={query.categoryId ?? ''}
                    onChange={(e) => setParam('categoryId', e.target.value)}
                  >
                    <option value="">All categories</option>
                    {(form?.advanced?.category?.options ?? categories).map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-end gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={query.includeSubcategories}
                    onChange={(e) => setParam('includeSubcategories', e.target.checked ? '' : 'false')}
                  />
                  <span>Include subcategories</span>
                </label>
                {form?.advanced?.manufacturer?.offered && (
                  <label className="block">
                    <span className="block text-[12px] font-semibold text-gray-700 mb-1">Brand</span>
                    <select
                      className="w-full border border-nop-border rounded-sm px-2 py-1.5"
                      value={query.manufacturerId ?? ''}
                      onChange={(e) => setParam('manufacturerId', e.target.value)}
                    >
                      <option value="">All brands</option>
                      {form.advanced.manufacturer.options.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                {form?.advanced?.vendor?.offered && (
                  <label className="block">
                    <span className="block text-[12px] font-semibold text-gray-700 mb-1">Seller</span>
                    <select
                      className="w-full border border-nop-border rounded-sm px-2 py-1.5"
                      value={query.vendorId ?? ''}
                      onChange={(e) => setParam('vendorId', e.target.value)}
                    >
                      <option value="">All sellers</option>
                      {form.advanced.vendor.options.map((v) => (
                        <option key={v.id} value={v.id}>{v.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="flex items-end gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={query.searchDescriptions}
                    onChange={(e) => setParam('searchDescriptions', e.target.checked)}
                  />
                  <span>Search in product descriptions</span>
                </label>
                <label className="flex items-end gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={query.searchTags}
                    onChange={(e) => setParam('searchTags', e.target.checked)}
                  />
                  <span>Search in product tags</span>
                </label>
              </div>
            )}
          </div>
        )}

        {data?.searched === false ? (
          <Alert tone="warning">{data.message}</Alert>
        ) : null}

        {mode === 'search' && query.q !== '' && (
          <p className="mb-3">
            <button type="button" onClick={saveThisSearch} className="text-[12.5px] underline text-nop-muted hover:brand-text">
              Save this search and tell me about new matches
            </button>
          </p>
        )}

        {quickView && (
          <div className="mb-4 border border-nop-border bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-[16px] font-medium">{quickView.product.name}</h2>
              <button type="button" onClick={() => setQuickView(null)} className="text-[12px] underline text-nop-muted">
                Close
              </button>
            </div>
            <p className="text-[13px] text-gray-700 mt-1">{quickView.product.shortDescription}</p>
            <p className="text-[13px] mt-2">
              {quickView.product.callForPrice ? 'Call for price' : money(quickView.product.price, currency)}
              {quickView.product.stockAvailability ? ` - ${quickView.product.stockAvailability}` : ''}
            </p>
            <div className="mt-3 flex gap-2">
              <Button variant="brand" size="sm" onClick={() => add({ id: quickView.product.id, name: quickView.product.name })}>
                Add to cart
              </Button>
              <Button as="link" size="sm" to={`/product/${quickView.product.id}`}>Full details</Button>
            </div>
            <p className="text-[11.5px] text-nop-muted mt-2">{quickView.label}</p>
          </div>
        )}

        {slow && (
          <div role="status" className="border border-nop-border bg-nop-head px-3 py-2 mb-3 text-[13px] flex items-center gap-3">
            <span className="flex-1">{slow.text}</span>
            <button
              type="button"
              className="underline brand-text"
              onClick={() => { setSlow(null); setAttempt((n) => n + 1); }}
            >
              Try again
            </button>
          </div>
        )}
        {!data && slow ? null : !data ? <Spinner /> : data.searched === false ? null : data.items.length === 0 ? (
          <Alert tone="info">No products were found that match the selection.</Alert>
        ) : (
          <>
            <p className="text-[12.5px] text-nop-muted mb-3">{data.total} product{data.total === 1 ? '' : 's'}</p>
            <div className={view === 'grid' ? 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3'}>
              {data.items.map((p) => (
                <ProductBox
                  key={p.id}
                  product={p}
                  onAdd={add}
                  view={view}
                  promise={promises[String(p.id)] ?? null}
                  badges={cardBadges[String(p.id)] ?? []}
                  onCompare={compare}
                  onQuickView={openQuickView}
                  onWishlist={wishlist}
                />
              ))}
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
  const [tags, setTags] = useState([]);
  // PRD-SRC-008 and PRD-SRC-009: what else to show, and the view this page records
  const [neighbours, setNeighbours] = useState(null);
  const [estimate, setEstimate] = useState(null);
  const [estimateForm, setEstimateForm] = useState({ countryId: '', postcode: '' });
  const [friend, setFriend] = useState({ to: '', message: '', open: false });
  const [related, setRelated] = useState([]);
  const [alsoBought, setAlsoBought] = useState([]);
  const [recommended, setRecommended] = useState(null);
  const [ribbons, setRibbons] = useState([]);
  // PRD-SRC-017 the badges of the seller of this product
  const [sellerBadges, setSellerBadges] = useState([]);
  // CAT-018 the questions, CAT-029 the reviews and CAT-020 where the product comes from
  const [questions, setQuestions] = useState(null);
  const [question, setQuestion] = useState('');
  const [questionNotice, setQuestionNotice] = useState(null);
  const [reviews, setReviews] = useState(null);
  const [review, setReview] = useState({ title: '', reviewText: '', rating: 5 });
  const [reviewNotice, setReviewNotice] = useState(null);
  const [provenance, setProvenance] = useState(null);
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
    api.get(`/search/products/${id}/tags`).then((d) => setTags(d.tags ?? [])).catch(() => setTags([]));
    api.get(`/search/blocks/related?productId=${id}`).then((d) => setRelated(d.items ?? [])).catch(() => setRelated([]));
    api.get(`/search/blocks/also-purchased?productId=${id}`).then((d) => setAlsoBought(d.items ?? [])).catch(() => setAlsoBought([]));
    api.get(`/search/recommendations?surface=product-page&productId=${id}`).then(setRecommended).catch(() => setRecommended(null));
    api.get(`/search/products/${id}/ribbons`).then((d) => setRibbons(d.ribbons ?? [])).catch(() => setRibbons([]));
    api.get(`/search/products/${id}/badges`).then((d) => setSellerBadges(d.badges ?? [])).catch(() => setSellerBadges([]));
    api.get(`/search/products/${id}/neighbours`).then(setNeighbours).catch(() => setNeighbours(null));
    api.get(`/search/products/${id}/estimate`).then(setEstimate).catch(() => setEstimate(null));
    // the recently viewed list the native storefront keeps in a cookie
    try {
      const seen = JSON.parse(localStorage.getItem('nop-recently-viewed') ?? '[]')
        .filter((x) => String(x) !== String(id));
      localStorage.setItem('nop-recently-viewed', JSON.stringify([Number(id), ...seen].slice(0, 10)));
    } catch { /* a browser that keeps nothing simply shows no recently viewed block */ }
    // PRD-SRC-009: the view event, sent only where the shopper consented
    api.post('/search/behaviour-events', { kind: 'view', productId: Number(id) }).catch(() => {});
    api.get(`/catalogue/products/${id}/questions`).then(setQuestions).catch(() => setQuestions(null));
    api.get(`/catalogue/products/${id}/reviews`).then(setReviews).catch(() => setReviews(null));
    api.get(`/catalogue/products/${id}/provenance`).then(setProvenance).catch(() => setProvenance(null));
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
    // PRD-SRC-009: the cart event, sent only where the shopper consented
    api.post('/search/behaviour-events', { kind: 'add-to-cart', productId: Number(id) }).catch(() => {});
    if (res.ok) navigate('/cart');
    else setNotice(res.warnings.join(' '));
  };

  const buyNow = async () => {
    const res = await api.post(`/search/products/${id}/buy-now`, { quantity })
      .catch((err) => ({ ok: false, message: err.message }));
    await refreshCart();
    if (res.ok === true) navigate(res.next ?? '/checkout');
    else setNotice((res.warnings ?? [res.message]).join(' '));
  };

  const watch = async () => {
    const res = await api.post('/search/watches', { productId: Number(id) })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? (res.already === true
        ? 'You are already watching this product.'
        : 'We will tell you when the price drops.')
      : (res.message ?? 'The watch was not saved.'));
  };

  const notifyWhenBack = async () => {
    const res = await api.post('/search/back-in-stock', { productId: Number(id) })
      .catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true
      ? 'We will tell you when it is back in stock.'
      : (res.message ?? 'That is not available for this product.'));
  };

  const sendToFriend = async () => {
    const res = await api.post('/search/email-a-friend', {
      productId: Number(id), to: friend.to, message: friend.message,
    }).catch((err) => ({ ok: false, message: err.message }));
    setNotice(res.ok === true ? 'The product has been sent.' : (res.message ?? 'It was not sent.'));
    if (res.ok === true) setFriend({ to: '', message: '', open: false });
  };

  const runEstimate = async () => {
    const res = await api.get(`/search/products/${id}/estimate?countryId=${encodeURIComponent(estimateForm.countryId)}&postcode=${encodeURIComponent(estimateForm.postcode)}`)
      .catch(() => null);
    setEstimate(res);
  };

  /** The blocks under the page add one of their own products to the cart. */
  const addToCart = async (other) => {
    const res = await api.post('/checkout-area/cart/items', { productId: other.id, quantity: 1 });
    await refreshCart();
    setNotice(res.ok ? `${other.name} was added to your shopping cart.` : (res.warnings ?? []).join(' '));
  };

  const askQuestion = async () => {
    const res = await api.post(`/catalogue/products/${id}/questions`, { text: question })
      .catch((err) => ({ ok: false, message: err.message }));
    setQuestionNotice(res.ok === true
      ? { tone: 'success', text: res.message }
      : { tone: 'warning', text: res.message ?? 'The question was not sent.' });
    if (res.ok === true) {
      setQuestion('');
      api.get(`/catalogue/products/${id}/questions`).then(setQuestions).catch(() => {});
    }
  };

  const writeReview = async () => {
    const res = await api.post(`/catalogue/products/${id}/reviews`, review)
      .catch((err) => ({ ok: false, message: err.message }));
    setReviewNotice(res.ok === true
      ? {
        tone: 'success',
        text: res.waitsForApproval === true
          ? 'Thank you. Your review will appear once it has been read.'
          : 'Thank you for your review.',
      }
      : { tone: 'warning', text: res.message ?? 'The review was not saved.' });
    if (res.ok === true) {
      setReview({ title: '', reviewText: '', rating: 5 });
      api.get(`/catalogue/products/${id}/reviews`).then(setReviews).catch(() => {});
    }
  };

  const markHelpful = async (reviewId, helpful) => {
    const res = await api.post(`/catalogue/reviews/${reviewId}/helpful`, { helpful })
      .catch((err) => ({ ok: false, message: err.message }));
    setReviewNotice(res.ok === true
      ? { tone: 'info', text: 'Thank you.' }
      : { tone: 'warning', text: res.message ?? 'That was not counted.' });
    api.get(`/catalogue/products/${id}/reviews`).then(setReviews).catch(() => {});
  };

  const tabs = [
    { id: 'description', label: 'Description' },
    {
      id: 'specifications',
      label: 'Specifications',
      count: (specs?.specifications ?? []).length || Object.keys(product.specifications ?? {}).length,
    },
    { id: 'delivery', label: 'Delivery' },
    { id: 'reviews', label: 'Reviews', count: (reviews?.reviews ?? []).length },
    { id: 'questions', label: 'Questions', count: (questions?.questions ?? []).length },
    ...(provenance?.producer || provenance?.story || (provenance?.documents ?? []).length > 0
      ? [{ id: 'origin', label: 'Where it comes from' }]
      : []),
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
          {ribbons.length > 0 && (
            <div className="flex gap-1.5">
              {ribbons.map((ribbon) => (
                <Badge key={ribbon.kind} tone={ribbon.kind === 'Sale' ? 'red' : 'green'}>{ribbon.label}</Badge>
              ))}
            </div>
          )}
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

        {/* the native DefaultClean product page calls this column the overview: it is the product's
            own name, price and buy buttons, as against the related and recommended blocks further
            down the page, which carry other products' buttons */}
        <div className="overview" data-product-overview={product.id}>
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
                {product.stockAvailability
                  ? `${product.stockAvailability}${product.inStock ? ` (${product.stockQuantity} ${product.unit})` : ''}`
                  : (product.inStock ? `In stock (${product.stockQuantity} ${product.unit})` : 'Out of stock')}
              </span>
            </div>
            {neighbours?.ok === true && (neighbours.previous || neighbours.next) && (
              <div className="flex gap-3 text-[12.5px]">
                {neighbours.previous && (
                  <Link to={neighbours.previous.url} className="underline hover:brand-text">
                    {`< ${neighbours.previous.name}`}
                  </Link>
                )}
                {neighbours.next && (
                  <Link to={neighbours.next.url} className="underline hover:brand-text ml-auto">
                    {`${neighbours.next.name} >`}
                  </Link>
                )}
              </div>
            )}
            {product.vendor && (
              <div className="flex gap-2">
                <span className="text-nop-muted w-28">Sold by</span>
                <span>
                  <Link to={`/vendor/${product.vendor.id}`} className="hover:brand-text underline">
                    {product.vendor.name}
                  </Link>
                  {product.vendor.rating ? ` · ${product.vendor.rating}/5` : ''}
                  {/* widget zone productbox_addinfo_before - PRD-SRC-017 */}
                  {sellerBadges.map((b) => (
                    <Badge key={`sb-${b.id}`} tone="blue">{b.name}</Badge>
                  ))}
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
                  <Button size="lg" onClick={buyNow}>Buy now</Button>
                  <Button
                    size="lg"
                    onClick={async () => {
                      const res = await api.post('/search/wishlist', { productId: Number(id) })
                        .catch((err) => ({ ok: false, message: err.message }));
                      setNotice(res.ok === true
                        ? 'The product was saved to your wishlist.'
                        : (res.enabled === false
                          ? 'The wishlist is switched off in this shop.'
                          : (res.message ?? 'It was not saved.')));
                    }}
                  >
                    Add to wishlist
                  </Button>
                </div>
                <p className="text-[11.5px] text-nop-muted mt-2">
                  Minimum {product.orderMinimumQuantity}, maximum {product.orderMaximumQuantity} per order.
                </p>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
                  <button type="button" onClick={watch} className="underline text-nop-muted hover:brand-text">
                    Tell me when the price drops
                  </button>
                  {product.inStock !== true && (
                    <button type="button" onClick={notifyWhenBack} className="underline text-nop-muted hover:brand-text">
                      Tell me when it is back in stock
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFriend({ ...friend, open: !friend.open })}
                    className="underline text-nop-muted hover:brand-text"
                  >
                    Email a friend
                  </button>
                </div>
                {friend.open && (
                  <div className="mt-2 space-y-2 max-w-sm">
                    <input
                      className="w-full border border-nop-border px-2 py-1.5 text-[13px]"
                      placeholder="Their e-mail address"
                      aria-label="Their e-mail address"
                      value={friend.to}
                      onChange={(e) => setFriend({ ...friend, to: e.target.value })}
                    />
                    <textarea
                      className="w-full border border-nop-border px-2 py-1.5 text-[13px]"
                      rows={2}
                      placeholder="A message (optional)"
                      aria-label="A message to your friend"
                      value={friend.message}
                      onChange={(e) => setFriend({ ...friend, message: e.target.value })}
                    />
                    <Button size="sm" onClick={sendToFriend} disabled={!friend.to}>Send</Button>
                  </div>
                )}
                {estimate?.offered === true && (
                  <div className="mt-3 border-t border-nop-border pt-3 max-w-sm">
                    <h3 className="text-[13px] font-medium mb-1.5">What will delivery cost?</h3>
                    <div className="flex gap-2">
                      <input
                        className="w-full border border-nop-border px-2 py-1.5 text-[13px]"
                        placeholder="Postcode"
                        aria-label="Postcode"
                        value={estimateForm.postcode}
                        onChange={(e) => setEstimateForm({ ...estimateForm, postcode: e.target.value })}
                      />
                      <Button size="sm" onClick={runEstimate}>Estimate</Button>
                    </div>
                    {(estimate.options ?? []).length > 0 ? (
                      <ul className="mt-2 text-[12.5px] list-disc pl-5">
                        {estimate.options.map((option) => (
                          <li key={option.name ?? option.method}>
                            {`${option.name ?? option.method}${option.fee === undefined || option.fee === null ? '' : ` - ${option.fee}`}`}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      estimate.note && <p className="mt-2 text-[11.5px] text-nop-muted">{estimate.note}</p>
                    )}
                  </div>
                )}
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
            <div className="space-y-4">
              {reviewNotice && <Alert tone={reviewNotice.tone}>{reviewNotice.text}</Alert>}
              {(reviews?.reviews ?? []).length === 0 ? (
                <p className="text-nop-muted">No reviews yet.</p>
              ) : (
                <div className="space-y-3">
                  {reviews.reviews.map((row) => (
                    <div key={row.id} className="border border-nop-border p-3 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-amber-500" aria-label={`${row.rating} of 5`}>
                          {'\u2605'.repeat(Number(row.rating))}
                          <span className="text-gray-300">{'\u2605'.repeat(5 - Number(row.rating))}</span>
                        </span>
                        <strong className="text-[13px]">{row.title}</strong>
                      </div>
                      <p className="text-[13px] text-gray-700">{row.reviewText}</p>
                      {row.replyText && (
                        <p className="text-[12.5px] text-nop-muted border-l-2 border-nop-border pl-2">
                          {row.replyText}
                        </p>
                      )}
                      <div className="flex items-center gap-3 text-[12px] text-nop-muted">
                        <span>Was this helpful?</span>
                        <button type="button" className="underline hover:brand-text" onClick={() => markHelpful(row.id, true)}>
                          {`Yes (${row.helpfulYesTotal ?? 0})`}
                        </button>
                        <button type="button" className="underline hover:brand-text" onClick={() => markHelpful(row.id, false)}>
                          {`No (${row.helpfulNoTotal ?? 0})`}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="border-t border-nop-border pt-3 space-y-2">
                <h3 className="text-[14px] font-semibold">Write your own review</h3>
                <label className="block text-[13px]">
                  Rating
                  <select
                    aria-label="Rating"
                    className="ml-2 border border-nop-border px-2 py-1 text-[13px]"
                    value={review.rating}
                    onChange={(e) => setReview({ ...review, rating: Number(e.target.value) })}
                  >
                    {[5, 4, 3, 2, 1].map((r) => <option key={r} value={r}>{`${r} of 5`}</option>)}
                  </select>
                </label>
                <input
                  className="w-full border border-nop-border px-2 py-1 text-[13px]"
                  placeholder="Review title"
                  value={review.title}
                  onChange={(e) => setReview({ ...review, title: e.target.value })}
                />
                <textarea
                  className="w-full border border-nop-border px-2 py-1 text-[13px]"
                  rows={3}
                  placeholder="What did you think of it?"
                  value={review.reviewText}
                  onChange={(e) => setReview({ ...review, reviewText: e.target.value })}
                />
                <Button onClick={writeReview} disabled={!review.title || !review.reviewText}>
                  Submit review
                </Button>
              </div>
            </div>
          )}
          {tab === 'description' && tags.length > 0 && (
            <p className="mt-4 text-[12.5px] text-nop-muted">
              {'Tags: '}
              {tags.map((tag, index) => (
                <React.Fragment key={tag.id}>
                  {index > 0 ? ', ' : ''}
                  <Link className="underline hover:brand-text" to={`/tag/${tag.id}`}>{tag.name}</Link>
                </React.Fragment>
              ))}
            </p>
          )}
          {tab === 'questions' && (
            <div className="space-y-4">
              {questionNotice && <Alert tone={questionNotice.tone}>{questionNotice.text}</Alert>}
              {(questions?.questions ?? []).length === 0 ? (
                <p className="text-nop-muted">No questions have been answered yet.</p>
              ) : (
                <div className="space-y-3">
                  {questions.questions.map((row) => (
                    <div key={row.id} className="border border-nop-border p-3 space-y-1">
                      <p className="text-[13px] font-semibold">{row.text}</p>
                      {(row.answers ?? []).length === 0 ? (
                        <p className="text-[12.5px] text-nop-muted">Not answered yet.</p>
                      ) : row.answers.map((answer) => (
                        <p key={answer.id} className="text-[13px] text-gray-700 border-l-2 border-nop-border pl-2">
                          {answer.text}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              <div className="border-t border-nop-border pt-3 space-y-2">
                <h3 className="text-[14px] font-semibold">Ask a question</h3>
                <textarea
                  className="w-full border border-nop-border px-2 py-1 text-[13px]"
                  rows={3}
                  placeholder="What would you like to know?"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
                <Button onClick={askQuestion} disabled={!question}>Send question</Button>
                <p className="text-[12px] text-nop-muted">
                  Questions and answers are read before they appear here.
                </p>
              </div>
            </div>
          )}
          {tab === 'origin' && (
            <div className="space-y-3 text-[13px]">
              {provenance?.producer && (
                <div className="space-y-1">
                  <h3 className="text-[14px] font-semibold">
                    <Link className="underline hover:brand-text" to={provenance.producer.link}>
                      {provenance.producer.name}
                    </Link>
                  </h3>
                  {provenance.producer.description && <p className="text-gray-700">{provenance.producer.description}</p>}
                  {(provenance.producer.products ?? []).length > 0 && (
                    <p className="text-nop-muted">
                      {'Also from this producer: '}
                      {provenance.producer.products.map((other, index) => (
                        <React.Fragment key={other.id}>
                          {index > 0 ? ', ' : ''}
                          <Link className="underline hover:brand-text" to={`/product/${other.id}`}>{other.name}</Link>
                        </React.Fragment>
                      ))}
                    </p>
                  )}
                </div>
              )}
              {provenance?.origin && <p>{`Made in ${provenance.origin}.`}</p>}
              {provenance?.story && (
                <p>
                  <a className="underline hover:brand-text" href={provenance.story.url}>
                    {provenance.story.title}
                  </a>
                </p>
              )}
              {(provenance?.documents ?? []).length > 0 && (
                <div>
                  <h3 className="text-[14px] font-semibold">Proof of origin</h3>
                  <ul className="list-disc pl-5">
                    {provenance.documents.map((doc) => (
                      <li key={doc.id}>
                        <a className="underline hover:brand-text" href={`/api/downloads/${doc.downloadId}`}>
                          {doc.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* widget zones productdetails_bottom - PRD-SRC-008 and PRD-SRC-009 */}
      {related.length > 0 && (
        <section>
          <h2 className="nop-page-title">Related products</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {related.map((p) => <ProductBox key={`related-${p.id}`} product={p} onAdd={addToCart} />)}
          </div>
        </section>
      )}
      {alsoBought.length > 0 && (
        <section>
          <h2 className="nop-page-title">Customers who bought this item also bought</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {alsoBought.map((p) => <ProductBox key={`also-${p.id}`} product={p} onAdd={addToCart} />)}
          </div>
        </section>
      )}
      {(recommended?.items ?? []).length > 0 && (
        <section>
          <h2 className="nop-page-title">
            {recommended.personalised === true ? 'Recommended for you' : 'You may also like'}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {recommended.items.map((p) => <ProductBox key={`rec-${p.id}`} product={p} onAdd={addToCart} />)}
          </div>
          {recommended.personalised !== true && recommended.why && (
            <p className="text-[11.5px] text-nop-muted mt-1">{recommended.why}</p>
          )}
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------- */
/* PRD-CAT-020: the producer page and the story page the product links to. Both are the
   native DefaultClean pages - Manufacturer and Topic.                                   */

export function ProducerPage() {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const currency = useCurrency();
  useEffect(() => {
    setData(null);
    api.get(`/catalogue/manufacturers/${id}`).then(setData).catch(() => setData({ ok: false }));
  }, [id]);

  if (data === null) return <Spinner />;
  if (data.ok !== true) return <Alert tone="warning">This producer page is not available.</Alert>;
  return (
    <div className="space-y-6">
      <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5">
        <Link to="/" className="hover:brand-text">Home</Link>
        <span className="text-gray-300">/</span>
        <span className="text-gray-700">{data.producer.name}</span>
      </div>
      <h1 className="text-[22px] font-semibold">{data.producer.name}</h1>
      {data.producer.description && <p className="text-[13.5px] text-gray-700 max-w-3xl">{data.producer.description}</p>}
      {data.story && (
        <p className="text-[13px]">
          <Link className="underline hover:brand-text" to={data.story.url}>{data.story.title}</Link>
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {data.products.map((product) => (
          <ProductBox key={product.id} product={{ ...product, currency }} />
        ))}
      </div>
      {data.products.length === 0 && <p className="text-nop-muted">Nothing from this producer is on sale just now.</p>}
    </div>
  );
}

export function TopicPage() {
  const { systemName } = useParams();
  const [data, setData] = useState(null);
  useEffect(() => {
    setData(null);
    api.get(`/catalogue/topics/${systemName}`).then(setData).catch(() => setData({ ok: false }));
  }, [systemName]);

  if (data === null) return <Spinner />;
  if (data.ok !== true) return <Alert tone="warning">This page is not available.</Alert>;
  return (
    <div className="space-y-4">
      <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5">
        <Link to="/" className="hover:brand-text">Home</Link>
        <span className="text-gray-300">/</span>
        <span className="text-gray-700">{data.topic.title}</span>
      </div>
      <h1 className="text-[22px] font-semibold">{data.topic.title}</h1>
      <p className="text-[13.5px] text-gray-700 max-w-3xl whitespace-pre-line">{data.topic.body}</p>
      {data.topic.placeholder && (
        <Alert tone="info">The client has not supplied the text for this page yet.</Alert>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------- */
/* PRD-SRC-001: the tag page. Native DefaultClean lists the products that carry one tag,
   with paging and, where the setting allows it, a price filter.                           */

export function TagPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { refreshCart } = useProduct();
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  const page = Number(params.get('page') ?? 1);

  useEffect(() => {
    setData(null);
    api.get(`/search/tags/${encodeURIComponent(id)}?page=${page}`)
      .then(setData)
      .catch(() => setData({ ok: false }));
  }, [id, page]);

  const add = async (p) => {
    const res = await api.post('/checkout-area/cart/items', { productId: p.id, quantity: 1 });
    await refreshCart();
    setNotice(res.ok ? `${p.name} was added to your shopping cart.` : res.warnings.join(' '));
  };

  if (data === null) return <Spinner />;
  if (data.ok !== true) return <Alert tone="warning">This tag page is not available.</Alert>;
  return (
    <div className="space-y-4">
      {notice && <Alert tone="success">{notice}</Alert>}
      <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5">
        <Link to="/" className="hover:brand-text">Home</Link>
        <span className="text-gray-300">/</span>
        <span className="text-gray-700">{`Products tagged with "${data.tag.name}"`}</span>
      </div>
      <h1 className="text-[30px] font-normal leading-tight text-store-dark">
        {`Products tagged with "${data.tag.name}"`}
      </h1>
      {data.priceFilter && (
        <p className="text-[12.5px] text-nop-muted">
          {`Prices from ${data.priceFilter.min} to ${data.priceFilter.max}`}
        </p>
      )}
      <p className="text-[12.5px] text-nop-muted">{`${data.total} product${data.total === 1 ? '' : 's'}`}</p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {data.items.map((p) => <ProductBox key={p.id} product={p} onAdd={add} />)}
      </div>
      {data.pages > 1 && (
        <nav className="flex items-center gap-1 mt-5" aria-label="Pagination">
          {Array.from({ length: data.pages }, (_, i) => i + 1).map((nth) => (
            <button
              key={nth}
              type="button"
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set('page', String(nth));
                setParams(next);
              }}
              className={`size-8 border rounded-sm text-[13px] ${nth === data.page ? 'bg-nop-blue text-white border-nop-blue' : 'border-nop-border bg-white'}`}
            >
              {nth}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------- */
/* PRD-SRC-013 the comparison page and PRD-SRC-020 the services area.                     */

export function ComparePage() {
  const [data, setData] = useState(null);
  const { refreshCart } = useProduct();
  const [notice, setNotice] = useState(null);
  const currency = useCurrency();

  const load = useCallback(() => {
    api.get('/search/compare').then(setData).catch(() => setData({ ok: false }));
  }, []);
  useEffect(load, [load]);

  const remove = async (productId) => {
    await api.del(`/search/compare/${productId}`).catch(() => null);
    load();
  };

  const add = async (p) => {
    const res = await api.post('/checkout-area/cart/items', { productId: p.productId, quantity: 1 });
    await refreshCart();
    setNotice(res.ok ? `${p.name} was added to your shopping cart.` : (res.warnings ?? []).join(' '));
  };

  if (data === null) return <Spinner />;
  if (data.enabled === false) {
    return <Alert tone="info">Comparing products is switched off in this shop.</Alert>;
  }
  return (
    <div className="space-y-4">
      {notice && <Alert tone="success">{notice}</Alert>}
      <h1 className="text-[30px] font-normal leading-tight text-store-dark">Compare products</h1>
      {data.columns.length === 0 ? (
        <Alert tone="info">You have not added anything to your comparison list yet.</Alert>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <tbody>
              <tr>
                <th className="text-left p-2 w-40 align-top text-nop-muted font-normal">Product</th>
                {data.columns.map((c) => (
                  <td key={c.productId} className="p-2 align-top border-l border-nop-border">
                    <Link to={`/product/${c.productId}`} className="brand-text hover:underline">{c.name}</Link>
                    <div className="mt-1">
                      <button type="button" onClick={() => remove(c.productId)} className="text-[11.5px] underline text-nop-muted">
                        Remove
                      </button>
                    </div>
                  </td>
                ))}
              </tr>
              <tr className="bg-nop-head">
                <th className="text-left p-2 align-top text-nop-muted font-normal">Price</th>
                {data.columns.map((c) => (
                  <td key={c.productId} className="p-2 align-top border-l border-nop-border">
                    {c.callForPrice ? 'Call for price' : money(c.price, currency)}
                  </td>
                ))}
              </tr>
              {data.shortDescriptionShown && (
                <tr>
                  <th className="text-left p-2 align-top text-nop-muted font-normal">Short description</th>
                  {data.columns.map((c) => (
                    <td key={c.productId} className="p-2 align-top border-l border-nop-border">{c.shortDescription}</td>
                  ))}
                </tr>
              )}
              {data.fullDescriptionShown && (
                <tr className="bg-nop-head">
                  <th className="text-left p-2 align-top text-nop-muted font-normal">Full description</th>
                  {data.columns.map((c) => (
                    <td key={c.productId} className="p-2 align-top border-l border-nop-border">{c.fullDescription}</td>
                  ))}
                </tr>
              )}
              {data.attributeNames.map((name, index) => (
                <tr key={name} className={index % 2 === 0 ? '' : 'bg-nop-head'}>
                  <th className="text-left p-2 align-top text-nop-muted font-normal">{name}</th>
                  {data.columns.map((c) => (
                    <td key={c.productId} className="p-2 align-top border-l border-nop-border">
                      {c.specifications[name] ?? '-'}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <th className="text-left p-2 align-top" />
                {data.columns.map((c) => (
                  <td key={c.productId} className="p-2 align-top border-l border-nop-border">
                    <Button variant="brand" size="sm" onClick={() => add(c)} disabled={c.callForPrice}>
                      {c.callForPrice ? 'Quote' : 'Add to cart'}
                    </Button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ServicesAreaPage() {
  const [data, setData] = useState(null);
  useEffect(() => {
    api.get('/search/services-area').then(setData).catch(() => setData({ ok: false }));
  }, []);

  if (data === null) return <Spinner />;
  if (data.ok !== true) return <Alert tone="warning">This area is not available.</Alert>;
  if (data.configured !== true) {
    return (
      <div className="space-y-3">
        <h1 className="text-[30px] font-normal leading-tight text-store-dark">Services</h1>
        <Alert tone="info">{data.note}</Alert>
        <p className="text-[12.5px] text-nop-muted">{data.label}</p>
      </div>
    );
  }
  if (data.shown !== true) {
    return <Alert tone="warning">{data.reason}</Alert>;
  }
  return (
    <div className="space-y-5">
      <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5">
        <Link to="/" className="hover:brand-text">Home</Link>
        <span className="text-gray-300">/</span>
        <span className="text-gray-700">{data.root.name}</span>
      </div>
      <h1 className="text-[30px] font-normal leading-tight text-store-dark">{data.root.name}</h1>
      {data.root.description && <p className="text-[13.5px] text-gray-700 max-w-3xl">{data.root.description}</p>}
      {data.landingPage && (
        <p className="text-[13px]">
          <Link className="underline hover:brand-text" to={data.landingPage.url}>{data.landingPage.title}</Link>
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {data.categories.map((c) => (
          <Link key={c.id} to={`/category/${c.id}`} className="border border-nop-border bg-white p-4 hover:shadow-sm">
            <div className="text-[15px] font-medium">{c.name}</div>
            {c.description && <p className="text-[12.5px] text-nop-muted mt-1">{c.description}</p>}
          </Link>
        ))}
      </div>
      <p className="text-[12px] text-nop-muted">{data.label}</p>
    </div>
  );
}
