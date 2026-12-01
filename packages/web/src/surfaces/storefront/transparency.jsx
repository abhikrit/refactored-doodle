// Storefront - the public transparency page of PRD-RPT section 11.1 (RPT-007), a new route.
// Totals only, from the latest snapshot, read without signing in. A figure built from too few
// records is held back and says so in its place.

import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { Alert, Panel, Spinner } from '../../ui/nop/kit.jsx';

export function PublicTransparency() {
  const [page, setPage] = useState(null);

  useEffect(() => {
    api.get('/analytics/public/page').then(setPage).catch((e) => setPage({ ok: false, message: e.message }));
  }, []);

  if (!page) return <div className="max-w-4xl mx-auto p-4"><Spinner /></div>;

  return (
    <div className="max-w-4xl mx-auto p-4 space-y-4">
      <h1 className="text-[28px] font-semibold">In numbers</h1>
      <p className="text-[14px] text-nop-muted">
        A few totals about how this service is used. They are totals only: nothing here is about any
        one person, and a figure built from too few records is held back so that it cannot point at
        anybody.
      </p>
      {page.published !== true && (
        <Alert tone="info">{page.why ?? 'These figures are not published yet.'}</Alert>
      )}
      {page.published === true && page.figures.length === 0 && (
        <Alert tone="info">{page.why ?? 'There is nothing to show yet.'}</Alert>
      )}
      {page.published === true && page.figures.length > 0 && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {page.figures.map((figure) => (
              <div key={figure.code} className="border border-gray-200 rounded p-4 bg-white">
                <div className="text-[13px] text-nop-muted">{figure.label}</div>
                {figure.suppressed
                  ? <div className="text-[14px] mt-1">{figure.message}</div>
                  : <div className="text-[30px] font-semibold tabular-nums">{figure.value}</div>}
              </div>
            ))}
          </div>
          <p className="text-[12px] text-nop-muted">
            Last worked out {new Date(page.builtOnUtc).toLocaleString('en-GB')}.
          </p>
        </>
      )}
    </div>
  );
}
