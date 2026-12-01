// Storefront - unified search results (PRD-SRC-025, section 11.1 "Unified search results").
// One box, four groups: products, the buyer's own orders, their own requests and quotes, and
// their own account records. A guest is shown products only, and nothing here ever shows another
// customer's record.

import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { Alert, Spinner } from '../../ui/nop/kit.jsx';
import { useProduct } from '../../lib/store.jsx';

export function UnifiedSearchPage() {
  const [params, setParams] = useSearchParams();
  const { content } = useProduct();
  const [term, setTerm] = useState(params.get('q') ?? '');
  const [data, setData] = useState(null);

  const q = params.get('q') ?? '';
  useEffect(() => {
    setData(null);
    api.get(`/search/unified?q=${encodeURIComponent(q)}`)
      .then(setData)
      .catch(() => setData({ ok: false }));
  }, [q, content?.clientName]);

  return (
    <div className="space-y-5">
      <div className="text-[12.5px] text-nop-muted flex items-center gap-1.5">
        <Link to="/" className="hover:brand-text">Home</Link>
        <span className="text-gray-300">/</span>
        <span className="text-gray-700">Search everything</span>
      </div>
      <h1 className="text-[22px] font-semibold">Search everything</h1>

      <form
        role="search"
        className="flex max-w-xl"
        onSubmit={(e) => { e.preventDefault(); setParams(term ? { q: term } : {}); }}
      >
        <input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          aria-label="Search your orders, quotes, records and the catalogue"
          placeholder="Search your orders, quotes, records and the catalogue"
          className="w-full border border-store-border px-3 py-2 h-9 text-[13px] focus:border-store-accent"
        />
        <button type="submit" className="brand-bg px-5 h-9 text-[13px] font-medium uppercase tracking-wide">
          Search
        </button>
      </form>

      {data === null ? <Spinner /> : null}
      {data?.ok === false ? <Alert tone="warning">This search is not available.</Alert> : null}
      {data?.signedIn === false && (
        <Alert tone="info">
          You are shown products only. Sign in to search your own orders, quotes and records.
        </Alert>
      )}

      {(data?.groups ?? []).map((group) => (
        <section key={group.key} data-group={group.key} className="border border-store-border bg-white">
          <header className="flex items-center justify-between border-b border-store-border px-3 py-2">
            <h2 className="text-[14px] font-medium">
              {group.title}
              <span className="text-nop-muted font-normal">{` (${group.total})`}</span>
            </h2>
            <Link to={group.page} className="text-[12.5px] brand-text hover:underline">
              {`Go to ${group.title.toLowerCase()}`}
            </Link>
          </header>
          {group.notOffered ? (
            <p className="px-3 py-2 text-[12.5px] text-nop-muted">{group.notOffered}</p>
          ) : group.items.length === 0 ? (
            <p className="px-3 py-2 text-[12.5px] text-nop-muted">Nothing here matches what you searched.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {group.items.map((item) => (
                <li key={`${group.key}-${item.id}`} className="px-3 py-2 text-[13px] flex items-center gap-3">
                  <Link to={item.url} className="flex-1 brand-text hover:underline">{item.title}</Link>
                  {item.detail && <span className="text-nop-muted text-[12px]">{item.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

export default UnifiedSearchPage;
