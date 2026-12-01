// Browser tests for PRD-PLT-017 (responsive storefront) and PRD-PLT-018 (accessibility), named by
// AC ID. These two features are about what a real browser does at a real viewport width, so they
// are proved here and nowhere else.
//
// AC-PLT-018-01-01 runs a genuine automated WCAG 2.1 AA check: axe-core 4.14.1 is injected into
// the page and run with the wcag2a, wcag2aa, wcag21a and wcag21aa rule tags, which is the tool the
// criterion asks for. The keyboard part of the manual check is exercised here too.

import {
  test, describe, before, after,
} from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const BASE = process.env.PROTOTYPE_URL ?? 'http://localhost:4000';
const SHOTS = 'trace/screens';

let chromium = null;
let devices = null;
try {
  ({ chromium, devices } = require('playwright'));
} catch {
  try {
    ({ chromium, devices } = require('/opt/node-tools/node_modules/playwright/index.js'));
  } catch { chromium = null; }
}

let axeSource = null;
try {
  axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
} catch { axeSource = null; }

let reachable = false;
try {
  const res = await fetch(`${BASE}/api/meta`);
  reachable = res.ok;
} catch { reachable = false; }

const skip = !chromium
  ? 'playwright is not installed'
  : !reachable
    ? `nothing is serving ${BASE} - run npm run dev first`
    : false;

let browser;
before(async () => {
  if (skip) return;
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); });

/** The viewport widths of the PRD-PLT-017 test plan. */
const VIEWPORTS = [
  { width: 360, height: 760, label: 'phone' },
  { width: 768, height: 1024, label: 'tablet' },
  { width: 1280, height: 900, label: 'desktop' },
];

/** The storefront pages the test plan walks. */
const STOREFRONT_PAGES = ['/', '/category/1', '/search?q=tea', '/cart', '/login', '/register', '/account'];

async function pageAtAsync({ width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  return { context, page };
}

const overflowAsync = (page) => page.evaluate(() => ({
  documentWidth: Math.max(
    document.documentElement.scrollWidth,
    document.body ? document.body.scrollWidth : 0,
  ),
  viewportWidth: window.innerWidth,
  hasHorizontalScrollbar: document.documentElement.scrollWidth > window.innerWidth + 1,
}));

describe('PRD-PLT-017 and PRD-PLT-018 in the browser', { skip }, () => {
  test('AC-PLT-017-01-01', async () => {
    // "at each viewport width of the test plan (Proposed: 360, 768 and 1280 CSS pixels) no
    //  horizontal scroll bar appears (document width not greater than viewport width) and every
    //  menu entry, button and form field present at desktop width can be reached and used"
    const desktop = await pageAtAsync(VIEWPORTS[2]);
    let desktopControls = [];
    try {
      await desktop.page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
      await desktop.page.waitForTimeout(400);
      desktopControls = await desktop.page.evaluate(() => [...document.querySelectorAll('a[href], button, input, select, textarea')]
        .map((el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('href') || el.tagName).trim())
        .filter((label) => label.length > 0 && label.length < 60));
    } finally { await desktop.context.close(); }
    assert.ok(desktopControls.length > 10, 'the desktop width offers menu entries, buttons and fields');

    for (const viewport of VIEWPORTS) {
      const { context, page } = await pageAtAsync(viewport);
      try {
        for (const path of STOREFRONT_PAGES) {
          // eslint-disable-next-line no-await-in-loop
          await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
          // eslint-disable-next-line no-await-in-loop
          await page.waitForTimeout(300);
          // eslint-disable-next-line no-await-in-loop
          const overflow = await overflowAsync(page);
          assert.equal(
            overflow.hasHorizontalScrollbar,
            false,
            `${path} at ${viewport.width}px: document width ${overflow.documentWidth} must not exceed the viewport ${overflow.viewportWidth}`,
          );
        }
        // every control of the desktop width is reachable at this width too
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(300);
        const hereControls = await page.evaluate(() => [...document.querySelectorAll('a[href], button, input, select, textarea')]
          .map((el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('href') || el.tagName).trim())
          .filter((label) => label.length > 0 && label.length < 60));
        const missing = desktopControls.filter((label) => !hereControls.includes(label));
        assert.deepEqual(missing, [], `${viewport.width}px is missing controls present at desktop width`);
        const usable = await page.evaluate(() => {
          const el = document.querySelector('input[type="search"], input[name="q"], input');
          if (!el) return 'no field';
          el.focus();
          return document.activeElement === el ? 'usable' : 'not focusable';
        });
        assert.equal(usable, 'usable', `a form field can be used at ${viewport.width}px`);
        await page.screenshot({ path: `${SHOTS}/plt-017-${viewport.width}.png`, fullPage: false });
      } finally { await context.close(); }
    }
  });

  test('AC-PLT-017-01-02', async () => {
    // "a shopper browses, searches, adds to cart and checks out, then each step completes in the
    //  mobile browser" - the current Android and iOS default browsers
    const emulated = [
      { name: 'Pixel 5', device: devices?.['Pixel 5'] ?? null },
      { name: 'iPhone 13', device: devices?.['iPhone 13'] ?? null },
    ].filter((d) => d.device);
    assert.ok(emulated.length === 2, 'playwright knows both phone profiles');

    for (const { name, device } of emulated) {
      // eslint-disable-next-line no-await-in-loop
      const context = await browser.newContext({ ...device });
      // eslint-disable-next-line no-await-in-loop
      const page = await context.newPage();
      try {
        // browse
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(400);
        assert.equal((await overflowAsync(page)).hasHorizontalScrollbar, false, `${name}: the home page fits`);

        // search, for a word the seeded catalogue of this client really holds
        const term = await page.evaluate(async () => {
          const session = localStorage.getItem('nop-prototype-session') ?? 'default';
          const res = await fetch('/api/catalogue/products?pageSize=5', { headers: { 'x-session': session } });
          const body = await res.json();
          const list = body.products ?? body.items ?? body;
          const first = Array.isArray(list) ? list[0] : null;
          return first ? String(first.name ?? '').split(' ')[0] : null;
        });
        assert.ok(term, `${name}: the catalogue has a product to search for`);
        await page.goto(`${BASE}/search?q=${encodeURIComponent(term)}`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(700);
        const results = await page.locator('a[href*="/product/"]').count();
        assert.ok(results > 0, `${name}: the search for "${term}" returns products`);

        // add to cart, through the storefront API the page itself uses
        const added = await page.evaluate(async () => {
          const session = localStorage.getItem('nop-prototype-session') ?? 'default';
          const products = await (await fetch('/api/catalogue/products?pageSize=5', { headers: { 'x-session': session } })).json();
          const list = products.products ?? products.items ?? products;
          const first = Array.isArray(list) ? list[0] : null;
          if (!first) return { ok: false, reason: 'no product' };
          const res = await fetch('/api/cart/items', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-session': session },
            body: JSON.stringify({ productId: first.id, quantity: 1 }),
          });
          return res.json();
        });
        assert.notEqual(added.ok, false, `${name}: the item went into the cart - ${JSON.stringify(added).slice(0, 200)}`);

        await page.goto(`${BASE}/cart`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(400);
        assert.equal((await overflowAsync(page)).hasHorizontalScrollbar, false, `${name}: the cart fits`);

        // check out: the checkout page opens and the first step is usable on the phone
        await page.goto(`${BASE}/checkout`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(600);
        const overflow = await overflowAsync(page);
        assert.equal(overflow.hasHorizontalScrollbar, false, `${name}: the checkout fits`);
        const interactive = await page.locator('button, input, select, a[href]').count();
        assert.ok(interactive > 0, `${name}: the checkout step is usable`);
        await page.screenshot({ path: `${SHOTS}/plt-017-${name.replace(/\s+/g, '-').toLowerCase()}.png` });
      } finally { await context.close(); }
    }
  });

  test('AC-PLT-017-01-03', async () => {
    // "at a 360 px wide viewport, when each storefront page is opened, then content and controls
    //  fit the width"
    const { context, page } = await pageAtAsync({ width: 360, height: 760 });
    try {
      for (const path of STOREFRONT_PAGES) {
        // eslint-disable-next-line no-await-in-loop
        await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(300);
        // eslint-disable-next-line no-await-in-loop
        const wide = await page.evaluate(() => {
          const viewport = window.innerWidth;
          const scrollable = (el) => {
            for (let node = el; node && node !== document.body; node = node.parentElement) {
              const style = window.getComputedStyle(node);
              if (style.overflowX === 'auto' || style.overflowX === 'scroll') return true;
              if (style.position === 'fixed' || style.position === 'absolute') return true;
            }
            return false;
          };
          const out = [];
          for (const el of document.querySelectorAll('body *')) {
            const box = el.getBoundingClientRect();
            if (box.width === 0 && box.height === 0) continue;
            if (box.right > viewport + 1 || box.left < -1) {
              // content inside a horizontally scrollable region is reachable by design
              if (scrollable(el)) continue;
              out.push(`${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(' ')[0]}` : ''} right=${Math.round(box.right)}`);
            }
          }
          return out.slice(0, 6);
        });
        assert.deepEqual(wide, [], `${path} at 360px: content and controls must fit the width`);
      }
      await page.screenshot({ path: `${SHOTS}/plt-017-360-fit.png`, fullPage: true });
    } finally { await context.close(); }
  });

  test('AC-PLT-018-01-01', async () => {
    // "when it is checked with an automated WCAG 2.1 AA tool and a manual keyboard and
    //  screen-reader check, then no level A or AA failure remains open at the end of the Increment"
    assert.ok(axeSource, 'axe-core is installed as the automated WCAG 2.1 AA tool');
    const { context, page } = await pageAtAsync({ width: 1280, height: 1000 });
    try {
      const screens = ['/', '/cart', '/login', '/register'];
      const allViolations = [];
      for (const path of screens) {
        // eslint-disable-next-line no-await-in-loop
        await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(400);
        // eslint-disable-next-line no-await-in-loop
        await page.addScriptTag({ content: axeSource });
        // eslint-disable-next-line no-await-in-loop
        const result = await page.evaluate(async () => {
          const out = await window.axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
            resultTypes: ['violations'],
          });
          return out.violations.map((v) => ({
            id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help,
          }));
        });
        for (const violation of result) allViolations.push({ path, ...violation });
      }
      assert.deepEqual(
        allViolations,
        [],
        `the automated WCAG 2.1 AA check found level A or AA failures: ${JSON.stringify(allViolations, null, 1)}`,
      );

      // the keyboard half of the manual check: the first controls are reachable by Tab and the
      // focused element is always visible
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(300);
      const reached = [];
      for (let i = 0; i < 12; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await page.keyboard.press('Tab');
        // eslint-disable-next-line no-await-in-loop
        const focused = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const box = el.getBoundingClientRect();
          return {
            tag: el.tagName.toLowerCase(),
            name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40),
            visible: box.width > 0 && box.height > 0,
          };
        });
        if (focused) reached.push(focused);
      }
      assert.ok(reached.length >= 8, 'the keyboard reaches the storefront controls');
      assert.deepEqual(reached.filter((r) => !r.visible), [], 'every focused control is visible');
      assert.deepEqual(reached.filter((r) => r.name.length === 0), [], 'every focused control has an accessible name');
    } finally { await context.close(); }
  });

  test('AC-PLT-018-02-01', async () => {
    // "when a shopper switches on high contrast (Plt.Accessibility.HighContrast) or larger text
    //  (Plt.Accessibility.LargerText), then all pages use the high-contrast or larger-text style
    //  until switched off; the choice is kept for the customer (GenericAttribute) or the browser
    //  session for guests"
    const { context, page } = await pageAtAsync({ width: 1280, height: 1000 });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      const contrast = page.getByRole('button', { name: 'High contrast' });
      const larger = page.getByRole('button', { name: 'Larger text' });
      assert.equal(await contrast.count(), 1, 'the toggle is on the storefront');
      assert.equal(await larger.count(), 1);

      const baseFont = await page.evaluate(() => window.getComputedStyle(document.documentElement).fontSize);
      await contrast.click();
      await page.waitForTimeout(400);
      assert.ok(await page.evaluate(() => document.documentElement.classList.contains('plt-high-contrast')),
        'high contrast is on');
      await larger.click();
      await page.waitForTimeout(400);
      assert.ok(await page.evaluate(() => document.documentElement.classList.contains('plt-larger-text')),
        'larger text is on');
      const largerFont = await page.evaluate(() => window.getComputedStyle(document.documentElement).fontSize);
      assert.notEqual(largerFont, baseFont, 'the text really is larger');
      await page.screenshot({ path: `${SHOTS}/plt-018-high-contrast.png` });

      // all pages use the style, and it survives a reload, because it is kept for the session
      for (const path of ['/cart', '/login', '/']) {
        // eslint-disable-next-line no-await-in-loop
        await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(400);
        // eslint-disable-next-line no-await-in-loop
        const classes = await page.evaluate(() => [...document.documentElement.classList]);
        assert.ok(classes.includes('plt-high-contrast'), `${path} uses the high-contrast style`);
        assert.ok(classes.includes('plt-larger-text'), `${path} uses the larger-text style`);
      }

      // the choice is kept where the chapter says, and switching off restores the plain style
      const kept = await page.evaluate(async () => {
        const session = localStorage.getItem('nop-prototype-session') ?? 'default';
        const res = await fetch('/api/platform/accessibility/choice', { headers: { 'x-session': session } });
        return res.json();
      });
      assert.ok(['GenericAttribute', 'the browser session'].includes(kept.keptIn), kept.keptIn);
      assert.equal(kept.choice.highContrast, true);
      assert.equal(kept.choice.largerText, true);

      await page.getByRole('button', { name: 'High contrast' }).click();
      await page.waitForTimeout(400);
      await page.getByRole('button', { name: 'Larger text' }).click();
      await page.waitForTimeout(400);
      const after = await page.evaluate(() => [...document.documentElement.classList]);
      assert.equal(after.includes('plt-high-contrast'), false, 'switched off again');
      assert.equal(after.includes('plt-larger-text'), false);
    } finally { await context.close(); }
  });
});
