// API client. One session id per browser so the cart and the signed-in customer are per visitor.

const SESSION_KEY = 'nop-prototype-session';

function sessionId() {
  try {
    let id = localStorage.getItem(SESSION_KEY);
    if (!id) {
      id = `s-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return 'default';
  }
}

/*
 * Refusals seen since the page was opened.
 *
 * A read the signed-in person's permission does not allow answers with a reason, not with data, and
 * the screen is then empty. An empty list and a list the reader may not see look identical, so a
 * page that shows only the empty list tells them the shop has no discounts when the truth is that
 * they may not see the discounts. Every refusal that passes through this client is recorded here
 * with the permission it names, and the page shell says so at the top. The permission names are the
 * server's own, never invented on this side.
 */
const refusals = new Map();
const refusalListeners = new Set();

// Each refusal is stamped with the screen it happened on. A screen starts its own reads before the
// shell around it has finished mounting, so a shell that cleared the list on arrival would wipe the
// refusals of the screen it is about to describe. Stamping removes the race: nothing is ever
// cleared, and a screen is shown only its own refusals.
function here() {
  try { return window.location.pathname; } catch { return ''; }
}

function noteRefusal(data) {
  if (data?.denied !== true) return;
  const path = here();
  const key = `${path}|${data.permission ?? data.message ?? 'refused'}`;
  if (refusals.has(key)) return;
  refusals.set(key, { path, permission: data.permission ?? null, message: data.message ?? null });
  for (const fn of refusalListeners) fn(refusalsNow(path));
}

/** The refusals recorded on one screen, oldest first; with no path, every one recorded. */
export function refusalsNow(path = null) {
  const all = [...refusals.values()];
  return path === null ? all : all.filter((r) => r.path === path);
}

/** Forget them. Nothing in the shell needs this; it is here for a test that starts clean. */
export function clearRefusals() {
  if (refusals.size === 0) return;
  refusals.clear();
  for (const fn of refusalListeners) fn([]);
}

/** Watch the list. Returns the function that stops watching. */
export function onRefusals(fn) {
  refusalListeners.add(fn);
  return () => refusalListeners.delete(fn);
}

async function call(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-session': sessionId(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  // A refusal reaches the caller either as a failed request or as an answer that says so; both are
  // recorded, so the page can say what the reader is short of whichever way it arrived.
  noteRefusal(data);
  if (!res.ok) {
    const err = new Error(data?.message ?? `${method} ${path} failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const api = {
  get: (path) => call('GET', path),
  post: (path, body) => call('POST', path, body ?? {}),
  patch: (path, body) => call('PATCH', path, body ?? {}),
  del: (path) => call('DELETE', path),
};

export const qs = (params) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '' || v === false) continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
};

/**
 * PRD-SRC-023: a GET with a client-side timeout. The caller gives the timeout the shop set; with
 * none set the request waits for the browser, because the specification states no value and the
 * prototype keeps no hidden default. A timeout rejects with err.timeout === true, and an offline
 * browser rejects with err.offline === true, so the caller can show the right message and keep
 * what the shopper typed.
 */
export async function timedGet(path, { timeoutMs = null } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const err = new Error('the browser is offline');
    err.offline = true;
    throw err;
  }
  if (!timeoutMs) return api.get(path);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(timeoutMs));
  try {
    const res = await fetch(`/api${path}`, {
      headers: { 'content-type': 'application/json', 'x-session': sessionId() },
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
    if (!res.ok) {
      const err = new Error(data?.message ?? `GET ${path} failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      const slow = new Error('the request took longer than the timeout the shop set');
      slow.timeout = true;
      throw slow;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A read whose answer may be a refusal. The server answers a read the caller's permission does not
 * allow with a reason, not with data, and a reason is not a list: a screen that mapped over it took
 * the whole page down. This returns a value shaped like the fallback the caller asked for, with the
 * reason carried on it, so the screen renders, the grid shows its empty line and the page can say
 * why. `denied` is true on anything that came back from a failed read; `message` is the server's
 * own reason, never invented here.
 */
export function readOr(path, fallback) {
  return api.get(path).catch((err) => {
    const reason = { denied: true, status: err.status ?? null, message: err.message };
    if (Array.isArray(fallback)) return Object.assign([], reason);
    if (fallback && typeof fallback === 'object') return { ...fallback, ...reason };
    return reason;
  });
}

/**
 * The list inside an answer that may instead be a refusal. A read the caller's permission does not
 * allow answers with `{ ok: false, denied: true, message }` and the HTTP status of any other
 * answer, because that is the shape the specification gives a refused service call: nothing saved,
 * nothing changed, a reason. A screen that reads a list out of it must therefore ask, not assume.
 * `key` names the list inside an object answer, e.g. asList(answer, 'members').
 */
export function asList(answer, key = null) {
  if (Array.isArray(answer)) return answer;
  if (answer && typeof answer === 'object' && key && Array.isArray(answer[key])) return answer[key];
  return [];
}

/** True when an answer is a refusal rather than data, so a screen can say why it is empty. */
export function isRefused(answer) {
  return answer?.denied === true || (answer && answer.ok === false && typeof answer.message === 'string');
}
