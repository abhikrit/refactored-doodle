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
