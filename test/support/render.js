/**
 * Lays out what browser.js mounted in a real Chrome and measures it: the one
 * thing the fake React cannot tell is whether two texts end up on top of each
 * other. No dependency: it runs the Chrome already on the machine, headless,
 * with a home and a profile of its own.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runChrome, startChrome } from '../../scripts/chrome.mjs';

const PLACES = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'],
};
/** The Chrome to use: CHROME_PATH, or where it is normally installed. */
export const chromePath = () => [process.env.CHROME_PATH, ...(PLACES[process.platform] ?? [])].find((file) => file && fs.existsSync(file));

const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const attribute = (name, value) => {
  if (name === 'style') return ` style="${esc(Object.entries(value).map(([key, v]) => `${key.startsWith('--') ? key : kebab(key)}:${typeof v === 'number' && /width|height|size|gap|margin|padding|top|left|right|bottom/i.test(key) ? `${v}px` : v}`).join(';'))}"`;
  const html = { className: 'class', htmlFor: 'for' }[name] ?? (/^(stroke|fill|clip|stop)[A-Z]/.test(name) ? kebab(name) : name);
  // As React writes them: aria-* says "true" or "false" in words; any other true attribute is bare, a false one left out.
  return ` ${html}="${value === true && !name.startsWith('aria-') ? '' : esc(value)}"`;
};
/** The mounted tree as HTML. */
export const toHtml = (node) => {
  if (Array.isArray(node)) return node.map(toHtml).join('');
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return esc(node);
  if (typeof node.type !== 'string') return toHtml(node.children);
  const { dangerouslySetInnerHTML: raw, children, key, ref, ...props } = node.props;
  const attributes = Object.entries(props).filter(([name, value]) => value != null && (value !== false || name.startsWith('aria-')) && typeof value !== 'function').map(([name, value]) => attribute(name, value)).join('');
  return ['input', 'img', 'br'].includes(node.type) ? `<${node.type}${attributes}>` : `<${node.type}${attributes}>${raw?.__html ?? toHtml(node.children)}</${node.type}>`;
};

/**
 * The page's styles as they apply in one situation. Headless Chrome has no
 * pointer to hover with, and whether it claims to have one differs by machine,
 * so the hover rules are switched on or off in the text.
 */
const inSituation = (css, situation) => {
  const swap = (text, from, to) => { if (!text.includes(from)) throw new Error(`client.js has no "${from}" any more; test/support/render.js relies on it`); return text.replaceAll(from, to); };
  const touch = situation === 'touch';
  const media = swap(swap(css, '@media (hover:none)', touch ? '@media all' : '@media not all'), '@media (hover:hover)', touch ? '@media not all' : '@media all');
  return situation === 'hover' ? swap(media, '.mgo-item:not(:hover)', '.mgo-item:not(*)') : media;
};

/** Runs in Chrome: every model row at every width, what covers what and what is cut off. */
const measure = (widths) => {
  const out = [];
  for (const root of document.querySelectorAll('[data-case]')) {
    for (const width of widths) {
      root.style.width = `${width}px`;
      for (const row of root.querySelectorAll('.mgo-item')) {
        const name = row.querySelector('.mgo-name');
        const edge = row.getBoundingClientRect();
        const boxes = [];
        const add = (label, element, rect) => {
          const box = { label, element, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
          // Only the part that shows: a cut-off name covers nothing.
          for (let up = element; up && up !== row; up = up.parentElement) {
            if (getComputedStyle(up).overflowX === 'visible') continue;
            const clip = up.getBoundingClientRect();
            Object.assign(box, { left: Math.max(box.left, clip.left), top: Math.max(box.top, clip.top), right: Math.min(box.right, clip.right), bottom: Math.min(box.bottom, clip.bottom) });
          }
          if (box.right - box.left > 0 && box.bottom - box.top > 0) boxes.push(box);
        };
        const shows = (element) => { for (let up = element; up && up !== row; up = up.parentElement) if (getComputedStyle(up).opacity === '0') return false; return true; };
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          if (!text.data.trim() || text.parentElement.closest('svg') || !shows(text.parentElement)) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          for (const rect of range.getClientRects()) add(text.data.trim(), text.parentElement, rect);
        }
        for (const element of row.querySelectorAll('.mgo-tag,.mgo-peak-chip,.mgo-peak-now,.mgo-disc,.mgo-btn,.mgo-rename,.mgo-switch,.mgo-logo')) if (shows(element)) add(`[${element.className}]`, element, element.getBoundingClientRect());
        const covered = [];
        boxes.forEach((a, i) => {
          if (a.right > edge.right + 1 || a.left < edge.left - 1 || a.bottom > edge.bottom + 1) covered.push(`${a.label} sticks out of the row`);
          for (const b of boxes.slice(i + 1)) {
            if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
            const [x, y] = [Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)];
            if (x > 1 && y > 1.5) covered.push(`${a.label} × ${b.label}`);
          }
        });
        // The tallest strip of the row with nothing to see in it, from edge to edge.
        let [blank, seen] = [0, edge.top];
        for (const box of boxes.toSorted((a, b) => a.top - b.top)) { blank = Math.max(blank, box.top - seen); seen = Math.max(seen, box.bottom); }
        blank = Math.max(blank, edge.bottom - seen);
        const label = name.lastElementChild;
        const struck = Boolean(row.querySelector('.mgo-pcell .mgo-was'));
        const go = row.querySelector('.mgo-go');
        const goBox = go?.getBoundingClientRect();
        const context = Boolean(row.querySelector('.mgo-context').getBoundingClientRect().width);
        // A button on a line of its own, against the start of the price line under it.
        const facts = row.querySelector('.mgo-facts').getBoundingClientRect();
        const wrapped = goBox.top >= name.getBoundingClientRect().bottom - 1 ? Math.min(goBox.left, row.querySelector('.mgo-rename').getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1 ? row.querySelector('.mgo-rename').getBoundingClientRect().left : Infinity) - facts.left : 0;
        const pencil = row.querySelector('.mgo-rename').getBoundingClientRect();
        // Side by side or on two lines, the room between Rename and New chat.
        const apart = Math.max(goBox.left - pencil.right, goBox.top - pencil.bottom);
        const reachable = Boolean(goBox?.width) && shows(go) && getComputedStyle(go).pointerEvents !== 'none' && goBox.right <= edge.right + 1;
        out.push({ case: root.dataset.case, width, id: name.title, height: edge.height, blank, context, wrapped, reachable, pencil: [pencil.width, pencil.height, apart], covered: [...new Set(covered)], name: [label.clientWidth, label.scrollWidth], stacked: getComputedStyle(row.querySelector('.mgo-facts')).display === 'flex', struck, priceLine: row.querySelector('.mgo-now')?.getBoundingClientRect().height });
      }
    }
  }
  document.body.textContent = '';
  document.body.append(Object.assign(document.createElement('pre'), { id: 'measured', textContent: encodeURIComponent(JSON.stringify(out)) }));
};

/** The document the rows are measured in: `cases` maps a name to the HTML of a mounted page. */
export const documentOf = (css, cases, situation, dark) => `<!doctype html><meta charset="utf-8"><style>body{margin:16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Noto Sans CJK SC",sans-serif;background:${dark ? '#151517' : '#fff'}}${inSituation(css, situation)}*{transition:none!important;animation:none!important}</style><body${dark ? ' data-ds-dark-theme' : ''}>${Object.entries(cases).map(([name, html]) => `<div data-case="${esc(name)}"><div class="mgo-page" data-mgo-panel>${html}</div></div>`).join('')}`;

/** Runs in Chrome: a whole page at every width, which texts lie on each other and what is wider than the page. */
const measureArea = (widths, dark) => {
  const out = [];
  /** Made of several lines on purpose: a title with a description under it. */
  const several = '#mgo-check-toggle';
  /** A text's colour and what is painted behind it, as [r, g, b], whatever notation the styles use. */
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const colours = (el) => {
    if (!el) return undefined;
    const grounds = [];
    for (let up = el; up; up = up.parentElement) grounds.unshift(getComputedStyle(up).backgroundColor);
    const paint = (list) => { pen.fillStyle = '#fff'; pen.fillRect(0, 0, 1, 1); for (const colour of list) { pen.fillStyle = colour; pen.fillRect(0, 0, 1, 1); } return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    return { ink: paint([...grounds, getComputedStyle(el).color]), ground: paint(grounds) };
  };
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (el) => { const { ink, ground } = colours(el); const [a, b] = [light(ink), light(ground)].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05); };
  for (const root of document.querySelectorAll('[data-case]')) {
    for (const width of widths) {
      root.style.width = `${width}px`;
      const edge = root.getBoundingClientRect();
      const boxes = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const element = text.parentElement;
        if (!text.data.trim() || element.closest('svg,.mgo-vh,.mgo-hover-tip,style') || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        for (const rect of range.getClientRects()) {
          const box = { label: text.data.trim(), element, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
          // Only the part that shows: scrolled or cut-off text covers nothing.
          for (let up = element; up && up !== root; up = up.parentElement) {
            if (getComputedStyle(up).overflowX === 'visible') continue;
            const clip = up.getBoundingClientRect();
            Object.assign(box, { left: Math.max(box.left, clip.left), top: Math.max(box.top, clip.top), right: Math.min(box.right, clip.right), bottom: Math.min(box.bottom, clip.bottom) });
          }
          if (box.right - box.left > 0 && box.bottom - box.top > 0) boxes.push(box);
        }
      }
      const covered = new Set();
      boxes.forEach((a, i) => {
        if (a.right > edge.right + 1 || a.left < edge.left - 1) covered.add(`${a.label} sticks out of the page`);
        for (const b of boxes.slice(i + 1)) {
          if (a.element === b.element) continue;
          const [x, y] = [Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)];
          if (x > 1 && y > 3) covered.add(`${a.label} × ${b.label}`);
        }
      });
      const promo = [...root.querySelectorAll('.mgo-promo li')].map((item) => {
        const { fontSize, fontWeight, color } = getComputedStyle(item);
        return { fontSize, fontWeight, color };
      });
      const rect = (selector) => root.querySelector(selector)?.getBoundingClientRect();
      const activity = rect('.mgo-box-activity'), trend = rect('.mgo-box-chart'), mix = rect('.mgo-mix');
      const aligned = (a, b) => Math.abs(a - b) < 0.5; // Fractional grid tracks can round to subpixels.
      const day = rect('.mgo-heat .mgo-heat-day[tabindex]');
      const cell = day && { width: day.width, height: day.height, shown: [...root.querySelectorAll('.mgo-heat-week')].filter((el) => el.checkVisibility()).length };
      const charts = activity && trend && mix ? {
        square: day && day.width > 0 && Math.abs(day.width - day.height) < 1,
        full: activity.bottom <= trend.top && aligned(activity.left, trend.left) && aligned(activity.right, mix.right),
        paired: aligned(trend.top, mix.top) && trend.right <= mix.left,
        stacked: trend.bottom <= mix.top && aligned(trend.width, mix.width),
      } : undefined;
      const recommendations = [...root.querySelectorAll('.mgo-use-footer')].map((footer) => {
        const price = footer.querySelector('.mgo-now')?.getBoundingClientRect();
        const badge = footer.querySelector('.mgo-rate')?.getBoundingClientRect();
        const button = footer.querySelector('button')?.getBoundingClientRect();
        return { top: button?.top, inline: price && button && price.right <= button.left &&
          (!badge || (price.right <= badge.left && badge.right <= button.left && aligned(price.top + price.bottom, badge.top + badge.bottom))) &&
          price.top >= button.top && price.bottom <= button.bottom && button.right <= footer.getBoundingClientRect().right + 1 };
      });
      // How many lines the text in an element takes, however narrow the page, and the buttons that take more than one.
      const lines = (el) => { const found = []; for (const { element, top, bottom } of boxes) if (el.contains(element) && !found.some((one) => Math.min(one.bottom, bottom) - Math.max(one.top, top) > 3)) found.push({ top, bottom }); return found.length; };
      const broken = [...root.querySelectorAll('button,a.mgo-btn,[role=tab]')].filter((el) => !el.matches(several) && lines(el) > 1).map((el) => el.textContent.trim());
      // The plugin's name: its lines, and how far the middle of each button beside it is from its own, in px.
      const name = root.querySelector('.mgo-brand h3');
      const middle = (el) => { const { top, bottom } = el.getBoundingClientRect(); return (top + bottom) / 2; };
      const header = name && { lines: lines(name), apart: [...root.querySelectorAll('.mgo-hero-head .mgo-btn')].map((el) => Math.round(Math.abs(middle(el) - middle(name)))) };
      out.push({ case: root.dataset.case, width, charts, cell, recommendations, broken, header, ...(dark ? { faint: [...new Set(boxes.map((box) => box.element))].filter((el) => !el.closest(':disabled') && contrast(el) < 3).map((el) => `${el.textContent.trim().slice(0, 40)} ${contrast(el).toFixed(2)}`) } : {}), texts: boxes.map((box) => box.label), covered: [...covered],
        cut: [...root.querySelectorAll('.mgo-ellipsis')].filter((el) => el.checkVisibility() && el.scrollWidth > el.clientWidth + 1).map((el) => `${el.textContent} ${el.clientWidth}/${el.scrollWidth}`), promo,
        figures: [...root.querySelectorAll('.mgo-usage-tiles .mgo-big')].map((el) => parseFloat(getComputedStyle(el.querySelector('.mgo-amt') ?? el).fontSize)),
        first: colours(root.querySelector('.mgo-usage-tiles .mgo-big .mgo-amt') ?? root.querySelector('.mgo-usage-tiles .mgo-big')) });
    }
  }
  document.body.textContent = '';
  document.body.append(Object.assign(document.createElement('pre'), { id: 'measured', textContent: encodeURIComponent(JSON.stringify(out)) }));
};

/** Runs in Chrome: where the parts of each recommendation card stand. */
const measureUse = (widths) => {
  const out = [];
  for (const root of document.querySelectorAll('[data-case]')) {
    for (const width of widths) {
      root.style.width = `${width}px`;
      const plain = (rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
      // The text itself: its element may be wider or taller.
      const text = (el) => { const range = document.createRange(); range.selectNodeContents([...el.childNodes].find((node) => node.nodeType === 3 && node.data.trim())); return plain(range.getBoundingClientRect()); };
      const cards = [...root.querySelectorAll('.mgo-use-item')].map((card) => {
        const box = (selector) => { const el = card.querySelector(selector); return el ? plain(el.getBoundingClientRect()) : undefined; };
        const [style, outer, id] = [getComputedStyle(card), card.getBoundingClientRect(), card.querySelector('.mgo-use-name b')];
        const inside = { left: outer.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft), right: outer.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight) };
        return { card: plain(outer), inside, id: { ...box('.mgo-use-name b'), text: id.textContent, title: id.title, cut: id.scrollWidth > id.clientWidth, dots: getComputedStyle(id).textOverflow === 'ellipsis' }, position: box('.mgo-use-pos'), name: box('.mgo-use-name'), figures: box('.mgo-use-metrics'), footer: box('.mgo-use-footer'), unit: text(card.querySelector('.mgo-use-unit')), price: text(card.querySelector('.mgo-now')), button: box('.mgo-btn'), badge: box('.mgo-rate') };
      });
      out.push({ case: root.dataset.case, width, cards });
    }
  }
  document.body.textContent = '';
  document.body.append(Object.assign(document.createElement('pre'), { id: 'measured', textContent: encodeURIComponent(JSON.stringify(out)) }));
};

/** The recommendation cards at every width: [{ case, width, cards }], each card's parts as { left, right, top, bottom }; `inside`: the card without its border and padding; `id`: the model's name, `cut` where it has no room; `badge` only where there is one. */
export const measureCards = (chrome, options) => run(chrome, measureUse, options);
/** Every model row of every case at every width: [{ case, width, id, height, blank, context, wrapped, covered, name: [shown, full], stacked, struck, reachable, pencil: [width, height, room to New chat] }]. */
export const measureRows = (chrome, options) => run(chrome, measure, options);
/** Every case, a whole page, at every width: [{ case, width, texts, covered, broken, header, cut, lead, promo, figures, first }]. `first`: the first figure's colours. `dark` draws DSH's dark theme, and adds `faint`: the texts too close in colour to what is behind them. */
export const measurePages = (chrome, options) => run(chrome, measureArea, options);

/**
 * A page in a Chrome that is really pointed at, typed in and touched: `use({ evaluate, move, click, tap, tab, rested })`.
 * It has the styles and the markup, not the page's scripts. Focus is as in a window in front, so `:focus-visible` is Chrome's own.
 */
async function withPage(chrome, { css, html, width, body }, use) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modelgo-page-'));
  const file = path.join(dir, 'page.html');
  // As the styles are written: this Chrome has a mouse, so nothing is swapped but what a machine may say about it.
  // `body`: the whole of the page, for what is not inside the settings panel.
  fs.writeFileSync(file, body === undefined ? `${documentOf(css, { page: html }, 'rest')}<style>[data-case]{width:${width}px;padding-top:200px}</style>` : `${documentOf(css, {}, 'rest')}${body}`);
  const { child, close } = startChrome(chrome, ['--remote-debugging-pipe', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const waiting = new Map();
  const gone = new Promise((done) => { child.once('close', done); child.once('error', done); });
  const fail = (error) => { for (const { reject } of waiting.values()) reject(error); waiting.clear(); };
  void gone.then(() => fail(new Error('Chrome is gone')));
  const timer = setTimeout(() => { fail(new Error('Chrome did not answer')); void close(); }, 60_000);
  child.stdio[3].on('error', () => {});
  let rest = '';
  child.stdio[4].setEncoding('utf8').on('data', (data) => {
    const messages = (rest + data).split('\0');
    rest = messages.pop();
    for (const message of messages.map((text) => JSON.parse(text))) {
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(new Error(message.error.message)); else call?.resolve(message.result);
    }
  });
  let id = 0;
  let sessionId;
  const send = (method, params = {}) => new Promise((resolve, reject) => { id += 1; waiting.set(id, { resolve, reject }); child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`); });
  const evaluate = async (expression) => { const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true }); if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text); return result.value; };
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await send('Emulation.setDeviceMetricsOverride', { width: width + 32, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Page.navigate', { url: `file://${file}` });
    for (const until = Date.now() + 20_000; !(await evaluate(`location.protocol === 'file:' && document.readyState === 'complete'`));) {
      if (Date.now() > until) throw new Error('the page did not load');
      await new Promise((done) => setTimeout(done, 20));
    }
    const move = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    return await use({
      evaluate, move,
      async click(x, y) {
        await move(x, y);
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      },
      // A finger down and up, not Input.synthesizeTapGesture: on Linux that one clicks nothing, not even a plain button.
      async tap(x, y) {
        await send('Emulation.setTouchEmulationEnabled', { enabled: true });
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await send('Emulation.setTouchEmulationEnabled', { enabled: false });
      },
      async tab() { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); },
      /** Nothing pointed at, nothing focused. */
      async rested() { await evaluate('document.activeElement.blur()'); await move(1, 1); },
    });
  } finally {
    clearTimeout(timer);
    try { await close(); } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
}

/** What follows a click or a tap may still be on its way: `ask` until it says yes, for a while. */
const soon = async (ask) => { for (const until = Date.now() + 3000; Date.now() < until;) { if (await ask()) return true; await new Promise((done) => setTimeout(done, 25)); } return ask(); };
/** In the page: the note of an element (`.mgo-hover-tip`) is there to read. */
const noteShows = (el) => `(() => { const tip = ${el}.querySelector('.mgo-hover-tip'); const box = tip?.getBoundingClientRect(); return Boolean(box?.width && box.height && tip.checkVisibility({ opacityProperty: true, visibilityProperty: true })); })()`;
/** In the page: the middle of an element, scrolled into view. */
const middle = (el) => `(() => { const el = ${el}; el.scrollIntoView({ block: 'center' }); const box = el.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; })()`;

/** How far down a page some elements end, one case at a time: [{ name, width, bottoms: { [selector]: px } }]. `selectors`: by case. */
export const measureFirstView = (chrome, { css, cases, widths, selectors }) => withPage(chrome, {
  css, width: Math.max(...widths), body: Object.entries(cases).map(([name, html]) => `<div data-case="${esc(name)}" hidden>${html}</div>`).join(''),
}, async ({ evaluate }) => {
  const out = [];
  for (const name of Object.keys(cases)) for (const width of widths) {
    out.push({ name, width, bottoms: await evaluate(`(() => {
      for (const one of document.querySelectorAll('[data-case]')) { one.hidden = one.dataset.case !== ${JSON.stringify(name)}; one.style.width = '${width}px'; }
      const root = document.querySelector('[data-case]:not([hidden])');
      return Object.fromEntries(${JSON.stringify(selectors[name])}.map((selector) => { const box = root.querySelector(selector)?.getBoundingClientRect(); return [selector, box?.height ? Math.round(box.bottom - root.getBoundingClientRect().top) : -1]; }));
    })()`) });
  }
  return out;
});

/** Which notes a reader gets to see, pointing at each element of `selector`, reaching it with Tab and tapping it: [{ text, before, hover, key, tap }]. */
export const measureTips = (chrome, { selector, ...page }) => withPage(chrome, page, async ({ evaluate, move, tap, tab, rested }) => {
  const out = [];
  for (let i = 0, count = await evaluate(`document.querySelectorAll('${selector}').length`); i < count; i += 1) {
    const el = `document.querySelectorAll('${selector}')[${i}]`;
    const sees = () => evaluate(noteShows(el));
    const [x, y] = await evaluate(middle(el));
    await rested();
    const seen = { text: await evaluate(`${el}.querySelector('.mgo-hover-tip')?.textContent ?? ''`), before: await sees() };
    await move(x, y);
    seen.hover = await sees();
    await rested();
    // From just before it, one Tab.
    await evaluate(`(() => { const from = document.createElement('span'); from.tabIndex = -1; ${el}.before(from); from.focus(); })()`);
    await tab();
    seen.key = (await evaluate(`document.activeElement === ${el}`)) && await sees();
    await rested();
    await tap(x, y);
    seen.tap = await soon(sees);
    out.push(seen);
  }
  return out;
});

/**
 * How far the note of each activity square (its `::after`) stands from the panel's sides, at every width, pointed at and
 * reached from the keyboard, and from the keyboard with `label` for its words: [{ page, width, by, day, left, right }], negative when it sticks out.
 */
export const measureDays = (chrome, { css, cases, widths, label }) => withPage(chrome, { css, width: Math.max(...widths), body: Object.entries(cases).map(([name, html]) => `<div data-case="${esc(name)}" hidden style="padding-top:120px"><div class="mgo-page" data-mgo-panel>${html}</div></div>`).join('') }, async ({ evaluate, move, tab, rested }) => {
  const out = [];
  await evaluate(`window.look = (el, by) => {
    const note = getComputedStyle(el, '::after'), cell = el.getBoundingClientRect(), panel = el.closest('.mgo-page').getBoundingClientRect();
    const px = (name) => parseFloat(note[name]) || 0;
    const wide = px('width') + (note.boxSizing === 'border-box' ? 0 : px('paddingLeft') + px('paddingRight'));
    const from = cell.left + px('left') + new DOMMatrix(note.transform === 'none' ? '' : note.transform).e;
    return { shown: note.content !== 'none' && el.matches(by === 'pointer' ? ':hover' : ':focus-visible'), day: el.getAttribute('aria-label'), left: from - panel.left, right: panel.right - from - wide };
  }`);
  for (const page of Object.keys(cases)) for (const width of widths) {
    const count = await evaluate(`(() => { for (const root of document.querySelectorAll('[data-case]')) { root.hidden = root.dataset.case !== ${JSON.stringify(page)}; root.style.width = '${width}px'; }
      window.days = [...document.querySelectorAll('[data-case]:not([hidden]) .mgo-heat-day[tabindex]')].filter((el) => el.checkVisibility()); days[0].scrollIntoView({ block: 'center' }); return days.length; })()`);
    for (const own of [true, false]) {
      // A move of the pointer takes Chrome a frame, and both ways share one rule: the longer words are looked at with the keys alone.
      if (!own) await evaluate(`days.forEach((el) => el.setAttribute('aria-label', ${JSON.stringify(label)}))`);
      await rested();
      const at = await evaluate('days.map((el) => { const box = el.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; })');
      for (let i = 0; own && i < count; i += 1) {
        await move(...at[i]);
        out.push({ page, width, by: 'pointer', ...await evaluate(`look(days[${i}], 'pointer')`) });
      }
      await rested();
      // A key first, so that what is focused next shows its focus.
      await tab();
      out.push(...(await evaluate(`days.map((el) => { el.focus({ preventScroll: true }); return look(el, 'keys'); })`)).map((one) => ({ page, width, by: 'keys', ...one })));
    }
  }
  return out;
});

/** client.js's own code for where a note goes, to run in a page that has only its markup. */
const placing = () => {
  const source = fs.readFileSync(new URL('../../client.js', import.meta.url), 'utf8').match(/^ {4}const seenAround = [\s\S]*?^ {4}function placeTip\([\s\S]*?^ {4}\}$/m)?.[0];
  if (!source) throw new Error('client.js has no seenAround and placeTip any more; test/support/render.js relies on them');
  return source;
};

/**
 * The note at `selector` when pointed at, in a box that scrolls under a header, as DSH shows the session tab:
 * [{ case, width, head, height, shows, above, below, left, right }], the last four the room left between the note and
 * what cuts it off (less than 0: that much is missing). `frames`: `[header height, box height]`.
 */
export const measureNotes = (chrome, { css, cases, widths, frames, selector }) => withPage(chrome, {
  css, width: Math.max(...widths),
  body: Object.entries(cases).map(([name, html]) => `<div data-frame="${esc(name)}" style="position:absolute;left:0;display:none">${html}</div>`).join(''),
}, async ({ evaluate, move, rested }) => {
  await evaluate(`(() => { ${placing()}; for (const el of document.querySelectorAll('.mgo-saving-info')) el.addEventListener('mouseenter', placeTip); })()`);
  const out = [];
  for (const name of Object.keys(cases)) for (const width of widths) for (const [head, height] of frames) {
    await rested();
    const el = `document.querySelector('[data-frame=${JSON.stringify(name)}] ${selector}')`;
    const [x, y] = await evaluate(`(() => {
      for (const frame of document.querySelectorAll('[data-frame]')) frame.style.display = 'none';
      Object.assign(${el}.closest('[data-frame]').style, { display: 'block', top: '${head}px', width: '${width}px', height: '${height}px' });
      const box = ${el}.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; })()`);
    await move(x, y);
    out.push({ case: name, width, head, height, shows: await evaluate(noteShows(el)), ...await evaluate(`(() => {
      const note = ${el}.querySelector('.mgo-hover-tip').getBoundingClientRect();
      const frame = ${el}.closest('[data-frame]').firstElementChild.getBoundingClientRect();
      return { above: note.top - frame.top, below: frame.bottom - note.bottom, left: note.left - frame.left, right: frame.right - note.right }; })()`) });
  }
  return out;
});

/** Tab through every model row, nothing pointed at: what it stops at, whether that shows then, and whether the row keeps its height: [{ id, stop, shows, ring, still }]. */
export const measureKeys = (chrome, page) => withPage(chrome, page, async ({ evaluate, tab, rested }) => {
  await rested();
  await evaluate(`(() => { window.heights = new Map([...document.querySelectorAll('.mgo-item')].map((row) => [row, row.getBoundingClientRect().height])); const from = document.createElement('span'); from.tabIndex = -1; document.querySelector('.mgo-item').before(from); from.focus(); })()`);
  const out = [];
  for (let n = 0; n < 200; n += 1) {
    await tab();
    const at = await evaluate(`(() => { const el = document.activeElement; const row = el.closest('.mgo-item'); if (!row) return null; const box = el.getBoundingClientRect();
      return { id: row.querySelector('.mgo-name').title, stop: ['mgo-rename', 'mgo-go', 'mgo-tag-btn', 'mgo-vis', 'mgo-rate', 'mgo-switch'].find((name) => el.classList.contains(name)), shows: box.width > 0 && getComputedStyle(el).opacity === '1', ring: el.matches(':focus-visible'), still: row.getBoundingClientRect().height === window.heights.get(row) }; })()`);
    if (!at) break;
    out.push(at);
  }
  return out;
});

/**
 * Pressing parts of the image models' rows, with the mouse and with a finger. `badges`: after pressing each discount
 * badge, [{ how, note, chosen, asked }]: its note shows, the model chosen, how many times a choice was made (each is
 * saved). `rows`: the same after pressing a row at its name, its price, its padding and, where it has a badge, beside that.
 */
export const measurePicks = (chrome, page) => withPage(chrome, page, async ({ evaluate, click, tap, rested }) => {
  await evaluate(`window.asked = 0; document.addEventListener('change', () => { window.asked += 1; }, true)`);
  const state = () => evaluate(`({ chosen: document.querySelector('.mgo-art-list input:checked')?.value ?? '', asked: window.asked })`);
  const fresh = async () => { await rested(); await evaluate(`window.asked = 0; for (const input of document.querySelectorAll('.mgo-art-list input')) input.checked = false`); };
  const [badges, rows] = [[], []];
  for (const [how, press] of [['mouse', click], ['finger', tap]]) {
    for (let i = 0, count = await evaluate(`document.querySelectorAll('.mgo-art-list .mgo-rate').length`); i < count; i += 1) {
      const el = `document.querySelectorAll('.mgo-art-list .mgo-rate')[${i}]`;
      await fresh();
      await press(...await evaluate(middle(el)));
      const note = await soon(() => evaluate(noteShows(el)));
      // A choice would come with the same click; give a late one time to be seen.
      await new Promise((done) => setTimeout(done, 100));
      badges.push({ how, note, ...await state() });
    }
    for (let i = 0, count = await evaluate(`document.querySelectorAll('.mgo-art-list .mgo-pick').length`); i < count; i += 1) {
      const row = `document.querySelectorAll('.mgo-art-list .mgo-pick')[${i}]`;
      const places = {
        name: middle(`${row}.querySelector('.mgo-art-id>span')`), price: middle(`${row}.querySelector('.mgo-pick-price')`),
        // The left edge, inside the row's padding.
        edge: `(() => { ${row}.scrollIntoView({ block: 'center' }); const box = ${row}.getBoundingClientRect(); return [box.left + 5, box.top + box.height / 2]; })()`,
      };
      // Chrome takes a finger a few pixels off a badge as meant for it, so a finger goes a little further.
      if (await evaluate(`Boolean(${row}.querySelector('.mgo-rate'))`)) for (const off of [how === 'mouse' ? 6 : 12, 60]) places[`${off}px right of the badge`] = `(() => { ${row}.scrollIntoView({ block: 'center' }); const box = ${row}.querySelector('.mgo-rate').getBoundingClientRect(); return [Math.min(box.right + ${off}, ${row}.getBoundingClientRect().right - 5), box.top + box.height / 2]; })()`;
      for (const [place, where] of Object.entries(places)) {
        await fresh();
        await press(...await evaluate(where));
        const id = await evaluate(`${row}.querySelector('input').value`);
        await soon(async () => (await state()).asked > 0);
        rows.push({ how, place, id, ...await state() });
      }
    }
  }
  return { badges, rows };
});

async function run(chrome, measure, { css, cases, widths, situation, dark }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modelgo-page-'));
  try {
    const page = path.join(dir, 'page.html');
    fs.writeFileSync(page, `${documentOf(css, cases, situation, dark)}<script>(${measure})(${JSON.stringify(widths)}, ${dark === true})</script>`);
    const { stdout, stderr, error } = await runChrome(chrome, ['--window-size=1300,1000', '--dump-dom', `file://${page}`]);
    const measured = stdout.match(/<pre id="measured">([^<]*)<\/pre>/);
    if (!measured) throw new Error(`Chrome measured nothing: ${error?.message ?? ''}\n${stderr.slice(-2000)}`);
    return JSON.parse(decodeURIComponent(measured[1]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
