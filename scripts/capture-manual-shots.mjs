// Captures one screenshot per page of the prototype, in the order the demonstration manual
// follows, signed in as the person who demonstrates that page. Writes JPEGs to disk and a
// capture log; it never prints image data.
//
// Run: node capture.mjs            (needs the prototype serving http://127.0.0.1:4000)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pw = require('/opt/node-tools/node_modules/playwright/index.js');
const { chromium } = pw;

const BASE = process.env.PROTOTYPE_URL ?? 'http://127.0.0.1:4000';
const OUT = process.env.OUT ?? './manual-shots';
const SHOTS = `${OUT}/shots`;
mkdirSync(SHOTS, { recursive: true });

const plan = JSON.parse(readFileSync(process.env.PLAN ?? '/tmp/claude-0/manual-plan.json', 'utf8'));
const logins = JSON.parse(readFileSync('trace/test-logins.json', 'utf8'));
const passwordOf = Object.fromEntries(logins.map((l) => [l.email, l.password ?? 'demo']));

const log = [];
const note = (m) => { console.log(m); };

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(15000);

const SESSION = 'manual-demo';
const fixSession = () => page.evaluate((s) => localStorage.setItem('nop-prototype-session', s), SESSION).catch(() => {});

const api = (path, init) => page.evaluate(async ([p, i, s]) => {
  const headers = { 'content-type': 'application/json', 'x-session': s, 'x-store-id': '1' };
  const res = await fetch(p, { ...(i ?? {}), headers });
  const text = await res.text();
  try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text }; }
}, [path, init, SESSION]);

// ---------------------------------------------------------------- phase A: the demonstration order
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await fixSession();
await api('/api/platform/packs/apply', { method: 'POST', body: JSON.stringify({ clientId: 'MPC', storeId: 1 }) });
await page.reload({ waitUntil: 'networkidle' });
await fixSession();

async function signIn(email) {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await fixSession();
  if ((await page.locator('#login-email').count()) === 0) {
    // already signed in as somebody: sign out first
    const out = page.getByRole('button', { name: 'Log out' }).or(page.getByRole('link', { name: 'Log out' }));
    if (await out.count()) { await out.first().click().catch(() => {}); await page.waitForTimeout(500); }
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await fixSession();
  }
  if ((await page.locator('#login-email').count()) === 0) return false;
  await page.fill('#login-email', email);
  await page.fill('#login-password', passwordOf[email] ?? 'demo');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForTimeout(1200);
  await fixSession();
  return true;
}

const linesInCart = async () => {
  const r = await api('/api/checkout-area/cart');
  return (r.body?.items ?? []).length;
};

let orderNumber = null;
let trackingNumber = null;
let journeyPack = 'MPC';
let journeyNote = '';

if (process.env.ORDER_NUMBER) {
  // a delta run: the demonstration order already exists, so it is reused rather than placing another
  orderNumber = process.env.ORDER_NUMBER;
  trackingNumber = process.env.TRACKING_NUMBER ?? null;
  note(`reusing order ${orderNumber} / ${trackingNumber}`);
} else try {
  await signIn('buyer@example.com');
  await page.goto(`${BASE}/search?pageSize=24`, { waitUntil: 'networkidle' });
  const cards = page.locator('article');
  const count = await cards.count();
  const sellers = new Set();
  let lines = await linesInCart();
  for (let i = 0; i < count && sellers.size < 2; i += 1) {
    const card = cards.nth(i);
    const label = await card.innerText();
    const seller = label.split('\n').find((l) => /Factory|Ltd|Store|Growers|Crafts|Post|Co-?operative|Workshop/i.test(l));
    if (!seller || sellers.has(seller)) continue;
    const button = card.getByRole('button', { name: 'Add to cart' });
    if ((await button.count()) === 0) continue;
    await button.click();
    await page.waitForTimeout(350);
    const now = await linesInCart();
    if (now <= lines) continue;
    lines = now;
    sellers.add(seller);
  }
  note(`cart: ${lines} line(s) from ${sellers.size} seller(s)`);

  await page.goto(`${BASE}/cart`, { waitUntil: 'networkidle' });
  const fulfilment = page.locator('select[aria-label^="Fulfilment for"]');
  if ((await fulfilment.count()) > 1) {
    await fulfilment.nth(1).selectOption('pickup').catch(() => {});
    await page.waitForTimeout(500);
    const outlet = page.locator('select[aria-label^="Outlet for"]').first();
    if (await outlet.count()) {
      const options = await outlet.locator('option').all();
      if (options.length > 1) {
        await outlet.selectOption(await options[1].getAttribute('value')).catch(() => {});
        await page.waitForTimeout(400);
      }
    }
  }

  await page.getByRole('button', { name: 'Checkout' }).click();
  await page.waitForURL('**/checkout', { timeout: 15000 });
  await page.waitForTimeout(600);
  for (const [label, value] of [['First name', 'Amina'], ['Last name', 'Otieno'], ['E-mail', 'buyer@example.com'],
    ['Phone', '265991000001'], ['Street address', '12 Kenyatta Drive'], ['City / town', 'Lilongwe']]) {
    const field = page.getByLabel(label, { exact: false }).first();
    if (await field.count()) await field.fill(value).catch(() => {});
  }
  const country = page.getByLabel('Country', { exact: false }).first();
  if (await country.count()) {
    const options = await country.locator('option').all();
    if (options.length > 1) await country.selectOption(await options[1].getAttribute('value')).catch(() => {});
  }
  const next = page.getByRole('button', { name: 'Continue' });
  for (let i = 0; i < 6; i += 1) {
    if (await page.getByRole('button', { name: 'Confirm order' }).count()) break;
    const money = page.locator('label', { hasText: /Mpamba|Airtel|M-Pesa/ }).first();
    if (await money.count()) { await money.click().catch(() => {}); await page.waitForTimeout(300); }
    await next.click().catch(() => {});
    await page.waitForTimeout(400);
  }
  const phone = page.getByLabel('Mobile money number', { exact: false });
  if (await phone.count()) await phone.fill('265991000001').catch(() => {});
  for (let i = 0; i < 3; i += 1) {
    if (await page.getByRole('button', { name: 'Confirm order' }).count()) break;
    await next.click().catch(() => {});
    await page.waitForTimeout(400);
  }
  for (const box of await page.locator('input[type="checkbox"]').all()) await box.check().catch(() => {});
  await page.getByRole('button', { name: 'Confirm order' }).click();
  await page.waitForTimeout(1000);
  const confirmPin = page.getByRole('button', { name: 'Enter PIN and confirm' });
  if (await confirmPin.count()) { await confirmPin.click(); }
  await page.waitForURL('**/order-completed', { timeout: 15000 });
  await page.waitForTimeout(500);

  const orders = await api('/api/orders');
  orderNumber = (orders.body ?? [])[0]?.orderNumber ?? null;
  note(`order placed: ${orderNumber}`);
} catch (e) {
  journeyNote = `the demonstration order could not be placed on the Malawi Post pack: ${String(e).split('\n')[0]}`;
  note(journeyNote);
}

// dispatch it, so the tracking pages have something real to show
if (orderNumber && !process.env.ORDER_NUMBER) {
  try {
    await signIn('admin@example.com');
    const existing = await api('/api/logistics/shipments');
    let shipment = (existing.body ?? []).find((s) => s.orderNumber === orderNumber);
    if (!shipment) {
      const created = await api('/api/logistics/shipments', { method: 'POST', body: JSON.stringify({ orderNumber }) });
      shipment = created.body?.shipment ?? created.body;
    }
    trackingNumber = shipment?.trackingNumber ?? null;
    note(`shipment: ${trackingNumber}`);
  } catch (e) { note(`no shipment: ${String(e).split('\n')[0]}`); }
}

// ---------------------------------------------------------------- the sample records pages need
const prod = await api('/api/catalogue/products?take=1');
const cats = await api('/api/catalogue/categories');
const mans = await api('/api/catalogue/manufacturers');
const sell = await api('/api/sellers');
const PARAM = {
  id: { product: prod.body?.[0]?.id ?? null, manufacturer: mans.body?.manufacturers?.[0]?.id ?? null, vendor: sell.body?.[0]?.id ?? null },
  categoryId: cats.body?.[0]?.id ?? null,
  systemName: mans.body?.manufacturers?.find((m) => m.storyTopicSystemName)?.storyTopicSystemName ?? null,
  orderNumber,
  trackingNumber,
};
note(`sample records: ${JSON.stringify(PARAM)}`);

function resolve(route) {
  if (route === '*') return { skip: 'the catch-all route, not a page of its own' };
  let out = route;
  const missing = [];
  for (const m of [...route.matchAll(/:([a-zA-Z]+)/g)]) {
    const name = m[1];
    let value = null;
    if (name === 'id') {
      value = route.startsWith('/product/') || route.startsWith('/admin/catalog/products/') ? PARAM.id.product
        : route.startsWith('/manufacturer/') ? PARAM.id.manufacturer
          : route.startsWith('/vendor/') ? PARAM.id.vendor : null;
      if (route.startsWith('/tag/')) value = null;
    } else if (name === 'categoryId') value = PARAM.categoryId;
    else if (name === 'systemName') value = PARAM.systemName;
    else if (name === 'orderNumber') value = PARAM.orderNumber;
    else if (name === 'trackingNumber') value = PARAM.trackingNumber;
    if (!value) { missing.push(name); continue; }
    out = out.replace(`:${name}`, encodeURIComponent(value));
  }
  if (missing.length) {
    return { skip: `the prototype holds no sample record to put in ${missing.map((n) => `:${n}`).join(' and ')}` };
  }
  return { url: out };
}

// ---------------------------------------------------------------- phase B: every page, in order
const order = [...new Set(plan.map((p) => p.email))];
let shot = 0;
for (const email of order) {
  const mine = plan.filter((p) => p.email === email);
  const ok = await signIn(email);
  note(`\n=== ${email} (${mine.length} pages) signed in: ${ok}`);
  for (const p of mine) {
    shot += 1;
    const r = resolve(p.route);
    const file = `${String(p.order).padStart(3, '0')}-${p.route.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'home'}.jpg`;
    if (r.skip) {
      log.push({ order: p.order, route: p.route, email, shot: null, status: 'not captured', why: r.skip });
      continue;
    }
    try {
      const res = await page.goto(`${BASE}${r.url}`, { waitUntil: 'networkidle', timeout: 20000 });
      await page.waitForTimeout(450);
      await page.screenshot({ path: `${SHOTS}/${file}`, fullPage: true, type: 'jpeg', quality: 68 });
      const body = await page.locator('body').innerText().catch(() => '');
      log.push({
        order: p.order, route: p.route, url: r.url, email, shot: `shots/${file}`,
        status: res?.status() ?? null,
        chars: body.replace(/\s+/g, ' ').trim().length,
        refused: /not allowed|no permission|sign in to/i.test(body) ? true : undefined,
      });
    } catch (e) {
      log.push({ order: p.order, route: p.route, url: r.url, email, shot: null, status: 'error', why: String(e).split('\n')[0] });
    }
    if (shot % 40 === 0) note(`  ... ${shot} of ${plan.length}`);
  }
}

writeFileSync(`${OUT}/capture-log.json`, JSON.stringify({
  base: BASE, pack: journeyPack, journeyNote, orderNumber, trackingNumber, sampleRecords: PARAM, pages: log,
}, null, 1));

const captured = log.filter((l) => l.shot).length;
note(`\ncaptured ${captured} of ${plan.length}; not captured ${log.filter((l) => !l.shot).length}`);
await browser.close();
