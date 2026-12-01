// The storefront search box: the native box of DefaultClean, with the suggestions of PRD-SRC-002,
// the keyboard and screen-reader behaviour of PRD-SRC-022 and the weak-connection behaviour of
// PRD-SRC-023.
//
// PRD-SRC-022: the box is a combobox. The arrow keys move through the suggestions, Enter opens
// the one chosen or the results page, Escape closes the list, every control carries a label that
// comes from the server's label list rather than from this view, and the number of suggestions is
// announced in a polite live region.
// PRD-SRC-023: the suggestion request has the timeout and the retry limit the shop set. On a
// timeout the box says so and offers a retry, and what the shopper typed is kept. When the
// browser says it is offline, the search is held and sent once when it says it is online again.
// A suggestion request that fails never stops Enter from opening the results page.

import React, {
  useCallback, useEffect, useRef, useState,
} from 'react';
import { Link } from 'react-router-dom';
import { api, timedGet } from '../../lib/api.js';
import { money } from '../../lib/store.jsx';

const LIST_ID = 'storefront-search-suggestions';
const optionId = (index) => `${LIST_ID}-option-${index}`;

export function SearchBox({ categories = [], currency = null }) {
  const [term, setTerm] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [suggestState, setSuggestState] = useState(null);
  const [boxCategory, setBoxCategory] = useState('');
  const [searchBoxCategories, setSearchBoxCategories] = useState(false);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  // PRD-SRC-023
  const [labels, setLabels] = useState(null);
  const [resilience, setResilience] = useState(null);
  const [notice, setNotice] = useState(null);
  const retries = useRef(0);
  const pendingSearch = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    api.get('/search/accessibility/labels').then((d) => setLabels(d.labels ?? null)).catch(() => setLabels(null));
    api.get('/search/resilience').then(setResilience).catch(() => setResilience(null));
    api.get('/search/form')
      .then((form) => setSearchBoxCategories(form?.advanced?.searchByCategoryName === true))
      .catch(() => setSearchBoxCategories(false));
  }, []);

  const label = (key, fallback) => labels?.[key]?.text ?? fallback;
  const timeoutMs = resilience?.timeoutMs ?? null;
  const retryLimit = resilience?.retryLimit ?? null;

  const askForSuggestions = useCallback(async (value, { automatic = false } = {}) => {
    const typed = String(value ?? '').trim();
    if (typed === '') { setSuggestions([]); setSuggestState(null); setOpen(false); return; }
    const scope = boxCategory ? `&categoryId=${encodeURIComponent(boxCategory)}` : '';
    try {
      const answer = await timedGet(`/search/suggest?q=${encodeURIComponent(typed)}${scope}`, { timeoutMs });
      setSuggestState(answer);
      setSuggestions(answer.items ?? []);
      setOpen((answer.items ?? []).length > 0);
      setActive(-1);
      setNotice(null);
      retries.current = 0;
    } catch (err) {
      // the typed text is never lost: only the list is dropped
      setSuggestions([]);
      setSuggestState(null);
      setOpen(false);
      if (err.offline === true) {
        setNotice({ kind: 'offline', text: resilience?.messages?.offline?.text ?? 'You are offline.' });
        return;
      }
      if (err.timeout === true) {
        const limitReached = retryLimit !== null && retries.current >= Number(retryLimit);
        setNotice({
          kind: 'slow',
          text: resilience?.messages?.slow?.text ?? 'The search is taking longer than usual. Try again.',
          noMoreAutomaticRetries: limitReached,
        });
        if (!limitReached && automatic === false) {
          retries.current += 1;
          await askForSuggestions(typed, { automatic: true });
        }
        return;
      }
      setNotice(null);
    }
  }, [boxCategory, timeoutMs, retryLimit, resilience]);

  useEffect(() => {
    if (term.trim() === '') { setSuggestions([]); setSuggestState(null); setOpen(false); return undefined; }
    const t = setTimeout(() => { askForSuggestions(term); }, 180);
    return () => clearTimeout(t);
  }, [term, askForSuggestions]);

  const resultsUrl = (value = term) => {
    const scope = boxCategory ? `&categoryId=${encodeURIComponent(boxCategory)}` : '';
    return `/search?q=${encodeURIComponent(value)}${scope}`;
  };

  const go = () => { window.location.assign(resultsUrl()); };

  // AC-SRC-023-01-02: offline, the search waits and is sent once when the browser is back
  useEffect(() => {
    const onOnline = () => {
      if (pendingSearch.current === null) return;
      const held = pendingSearch.current;
      pendingSearch.current = null;
      setNotice(null);
      window.location.assign(held);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  const submit = (event) => {
    event?.preventDefault?.();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      pendingSearch.current = resultsUrl();
      setNotice({
        kind: 'offline',
        text: resilience?.messages?.offline?.text ?? 'You are offline. We will search again when your connection returns.',
      });
      return;
    }
    go();
  };

  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActive((i) => (i + 1) % suggestions.length);
      return;
    }
    if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
      return;
    }
    if (event.key === 'Escape') {
      setOpen(false);
      setActive(-1);
      return;
    }
    if (event.key === 'Enter') {
      // AC-SRC-023-01-04: with no suggestions - or none that loaded - Enter still searches
      if (open && active >= 0 && suggestions[active]) {
        event.preventDefault();
        window.location.assign(`/product/${suggestions[active].id}`);
        return;
      }
      submit(event);
    }
  };

  const announcement = labels?.suggestionsAvailable?.text
    ? String(labels.suggestionsAvailable.text).replace('{count}', String(suggestions.length))
    : `${suggestions.length} suggestions available`;

  return (
    <div className="relative flex-1 min-w-[12rem] max-w-xl mx-auto order-last w-full sm:order-none sm:w-auto">
      <form onSubmit={submit} className="flex" role="search">
        {searchBoxCategories && (
          <select
            value={boxCategory}
            onChange={(e) => setBoxCategory(e.target.value)}
            aria-label={label('searchCategory', 'Search in category')}
            className="border border-store-border border-r-0 px-2 h-9 text-[12.5px] bg-white max-w-[9rem] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-store-accent"
          >
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <input
          ref={inputRef}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={label('searchBox', 'Search store')}
          aria-label={label('searchBox', 'Search store')}
          role="combobox"
          aria-expanded={open && suggestions.length > 0}
          aria-controls={LIST_ID}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
          className="w-full border border-store-border px-3 py-2 h-9 text-[13px] focus:border-store-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-store-accent"
        />
        <button
          type="submit"
          aria-label={label('searchButton', 'Search')}
          className="brand-bg px-5 h-9 text-[13px] font-medium uppercase tracking-wide focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-store-accent"
        >
          {label('searchButton', 'Search')}
        </button>
      </form>

      {/* PRD-SRC-022: the number of suggestions is announced, politely */}
      <span aria-live="polite" className="sr-only" data-testid="suggestion-announcement">
        {open && suggestions.length > 0 ? announcement : ''}
      </span>

      {/* PRD-SRC-023: what happened, and a way to try again, with the typed text kept */}
      {notice && (
        <div
          role="status"
          className="absolute z-40 left-0 right-0 top-full bg-white border border-nop-border border-t-0 px-3 py-2 text-[12.5px] flex items-center gap-3"
        >
          <span className="text-nop-ink flex-1">{notice.text}</span>
          <button
            type="button"
            onClick={() => { setNotice(null); retries.current = 0; askForSuggestions(term); }}
            className="underline brand-text"
          >
            Try again
          </button>
        </div>
      )}

      {open && suggestions.length > 0 && (
        <ul
          id={LIST_ID}
          role="listbox"
          aria-label={label('suggestions', 'Search suggestions')}
          className="absolute z-40 left-0 right-0 bg-white border border-nop-border border-t-0 shadow-lg max-h-80 overflow-auto"
        >
          {suggestions.map((s, index) => (
            <li
              key={s.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className={index === active ? 'bg-gray-100' : undefined}
            >
              <Link
                to={`/product/${s.id}`}
                onClick={() => { setTerm(''); setSuggestions([]); setOpen(false); }}
                className="flex items-center gap-2 px-3 py-2 hover:bg-gray-50 text-[13px]"
                tabIndex={-1}
              >
                <span className="text-gray-700 flex-1 truncate">{s.name}</span>
                <span className="text-nop-muted text-[12px]">{s.price == null ? 'Call for price' : money(s.price, currency)}</span>
              </Link>
            </li>
          ))}
          {suggestState?.linkToAllResults && (
            <li className="border-t border-nop-border">
              <Link
                to={resultsUrl()}
                onClick={() => { setSuggestions([]); setSuggestState(null); setOpen(false); }}
                className="block px-3 py-2 text-[12.5px] brand-text hover:bg-gray-50"
              >
                {`${suggestState.linkToAllResults.label} (${suggestState.linkToAllResults.total})`}
              </Link>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export default SearchBox;
