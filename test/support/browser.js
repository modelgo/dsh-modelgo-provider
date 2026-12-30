/**
 * Runs client.js without a browser: the DSH module loader, the slots it
 * registers into, and just enough of React to mount a component, click and
 * read what it shows.
 */
import fs from 'node:fs';
import vm from 'node:vm';

const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

/**
 * A small stand-in for the host's per-session fold (uiConversation.binding →
 * target): every Definition of the target runs over the session's events in
 * order, and the target's builder gets the nodes they build. As in DSH
 * (dsh-client-ui-conversation, assembler.ts) one kind and id is started once,
 * a later `start` is an update, an id without a `start` has no state, and a
 * `start` after an `update` of the same id throws; a target has no snapshot
 * until its first subscriber, and that one alone is told. `append` adds events
 * to a session: every subscriber is told, whether its target changed or not. `events` maps a
 * session id to its loaded events; `fold: false` is a host without targets.
 */
const conversationHost = (definitions, viewDefs, events, fold) => {
  const service = { events: { register: (definition) => definitions.push(definition) } };
  if (fold === false) return service;
  service.views = { register: (definition) => viewDefs.push(definition) };
  const sources = new Map();
  service.append = (sessionId, ...more) => {
    const from = events[sessionId].push(...more) - more.length;
    for (const [known, source] of sources) if (known.startsWith(`${sessionId} `)) source.appended(from);
  };
  service.binding = (sessionId) => ({
    target(target) {
      const known = `${sessionId} ${target}`;
      if (sources.has(known)) return sources.get(known);
      const view = viewDefs.find((v) => v.target === target);
      const builder = view.create();
      const nodes = (from = 0) => {
        const contexts = new Map();
        for (const definition of definitions.filter((d) => d.target === target)) {
          for (const [i, event] of (events?.[sessionId] ?? []).entries()) {
            const match = definition.match(event);
            if (!match) continue;
            const key = `${definition.kind}:${match.id}`;
            const context = contexts.get(key) ?? contexts.set(key, { definition, key, kind: definition.kind, id: match.id, started: false, state: undefined, matches: 0 }).get(key);
            if (!context.started && match.role === 'start') {
              if (context.matches) throw new Error(`conversation Context ${key} received an update before its start Match`);
              context.started = true;
              context.state = definition.start({}, { event }, { previous: () => undefined });
            } else if (context.started) context.state = definition.update({ state: context.state }, { event });
            context.matches += 1;
            context.dirty = i >= from;
          }
        }
        return [...contexts.values()].filter((c) => c.dirty).map((c) => c.definition.buildViewNode(c)).filter(Boolean);
      };
      const timeline = { turnOrder: [], turns: new Map() };
      let snapshot;
      const listeners = new Set();
      const source = {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          if (snapshot === undefined) { snapshot = builder.replace({ nodes: nodes(), timeline }); for (const one of listeners) one(); }
          return () => listeners.delete(listener);
        },
        appended(from) {
          if (snapshot === undefined) return;
          snapshot = builder.apply({ upserts: nodes(from), timeline });
          for (const one of listeners) one();
        },
      };
      sources.set(known, source);
      return source;
    },
  });
  return service;
};

export function loadClient({ expose, lang = 'en', services = ['connection', 'uiConversation'], answer = async () => ({ ok: true, value: {} }), discover = async () => ({ ok: true, value: ['a'] }), undeclared = [], titles, sessionList, session, localStorage, workspace, workspaces, events, fold, pluginManager, timers, visibility = 'visible', reducedMotion, dom, elementFor, clock, MutationObserver, credentials, globals, mediaDevices, windowMore, hasFocus = () => true, styles = [] } = {}) {
  let current;
  let keyTurns = 0;
  const hook = (create) => { const i = current.at; current.at += 1; return (current.hooks[i] ??= create()); };
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat(Infinity) } }),
    useState(initial) { const cell = hook(() => ({ value: typeof initial === 'function' ? initial() : initial })); const { page } = current; return [cell.value, (next) => { const was = cell.value; cell.value = typeof next === 'function' ? next(was) : next; if (!Object.is(was, cell.value)) page.changed = true; }]; },
    useRef: (value) => hook(() => ({ current: value })),
    useEffect(run, deps) { const cell = hook(() => ({})); if (!same(cell.deps, deps)) { cell.deps = deps; current.effects.push(() => { cell.undo?.(); cell.undo = run(); }); } },
  };
  const docListeners = {};
  // The page's <style> elements, those it was loaded with (`styles`, their texts) first.
  const sheets = [];
  const addSheet = (el) => { sheets.push(el); el.remove = () => { if (sheets.includes(el)) sheets.splice(sheets.indexOf(el), 1); }; };
  for (const textContent of styles) addSheet({ textContent });
  const document = {
    documentElement: { lang }, baseURI: 'http://dsh.local/', head: { appendChild: addSheet }, querySelectorAll: (selector) => (selector === 'style' ? [...sheets] : []), getElementById: () => null, createElement: () => (dom ? dom.make() : {}),
    // A page body, only when a test gives one ({ body, make }).
    ...(dom ? { body: dom.body } : {}),
    visibilityState: visibility, hasFocus,
    addEventListener: (name, listener) => { (docListeners[name] ??= new Set()).add(listener); },
    removeEventListener: (name, listener) => { docListeners[name]?.delete(listener); },
  };
  const ReactDOM = { createPortal: (child, target) => ({ type: 'portal', props: { target, children: [child] } }) };
  let client;
  const winListeners = {};
  const window = {
    ...windowMore,
    innerWidth: 1000, innerHeight: 800,
    addEventListener: (name, listener) => { (winListeners[name] ??= new Set()).add(listener); },
    removeEventListener: (name, listener) => { winListeners[name]?.delete(listener); },
    __ModuleLoader__: { load: ({ factory }) => { client = factory((name) => name === 'react-dom' ? ReactDOM : React); } },
  };
  let source = fs.readFileSync(new URL('../../client.js', import.meta.url), 'utf8');
  // Names of the module's own, as they are once it has run: handed out just before it answers the loader.
  if (expose) {
    const end = source.lastIndexOf('\n    return {\n');
    if (end < 0) throw new Error('client.js no longer ends its factory with "return {"; `expose` relies on it');
    source = `${source.slice(0, end)}\n    window.exposed = { ${expose.join(', ')} };${source.slice(end)}`;
  }
  vm.runInNewContext(source, {
    window, document, navigator: { language: lang, clipboard: { writeText: async () => {} }, ...(mediaDevices ? { mediaDevices } : {}) }, URL, console,
    // Timers run only when a test brings its own (to watch them); otherwise nothing is scheduled.
    setTimeout: timers?.setTimeout ?? (() => 0), clearTimeout: timers?.clearTimeout ?? (() => {}),
    AbortController, crypto: globalThis.crypto,
    // The page's clock, when a test moves it.
    ...(clock ? { Date: class extends Date { constructor(...args) { if (args.length) super(...args); else super(clock()); } static now() { return clock(); } } } : {}),
    ...(reducedMotion ? { matchMedia: () => reducedMotion } : {}),
    // Only when a test gives one: browsers in private mode may have none.
    ...(localStorage ? { localStorage } : {}),
    // Only when a test drives one.
    ...(MutationObserver ? { MutationObserver } : {}),
    // What else of a browser a test brings (sound, `fetch`).
    ...globals,
  });

  const slots = new Map();
  const remoteListeners = {};
  const ownListeners = {};
  const undos = [];
  const definitions = [];
  const viewDefs = [];
  const calls = [];
  // What the plugin asked of the host's navigation (layout, uiWorkspace), when a test offers them.
  const nav = [];
  const conversation = conversationHost(definitions, viewDefs, events, fold);
  const ctx = {
    // A slot this host does not declare never runs its inject, as in DSH.
    slots: {
      inject: (name, run) => (undeclared.includes(name) ? undefined : run()),
      register: (options, component) => {
        const id = `${options.name}#${options.key ?? options.id}`;
        slots.set(id, { options, component });
        return () => slots.delete(id);
      },
    },
    remote: {
      credentials: { status: async () => ({ ok: true, value: {} }), set: async () => ({ ok: true, value: {} }), unset: async () => ({ ok: true, value: {} }), ...credentials },
      llm: { discoverModels: discover },
      // The host's Session calls, when a test gives them (`selectModel`).
      ...(session ? { session } : {}),
      // The host's plugin manager, when a test gives it (`updateBundle`), and its events.
      ...(pluginManager ? { pluginManager } : {}),
      $on: (name, listener) => { (remoteListeners[name] ??= new Set()).add(listener); return () => remoteListeners[name].delete(listener); },
    },
    connection: { rpc: { call: async (_channel, method, payload, signal) => {
      calls.push({ method, payload: structuredClone(payload) });
      const name = method.replace('modelgo.', '');
      const said = await answer(name, payload, signal);
      // The order of saving the key, as lib/panel.js keeps it, where the test has no word on it.
      if (name !== 'keyTurn' || said?.ok === false || Object.keys(said?.value ?? {}).length) return said;
      return { ok: true, value: payload.step === 'take' ? { turn: keyTurns += 1 } : payload.step === 'store' ? { go: payload.turn === keyTurns } : {} };
    } } },
    uiConversation: conversation,
    layout: { selectPanel: (id) => nav.push(['selectPanel', id]) },
    uiWorkspace: { startSession: (...args) => nav.push(['startSession', ...args]) },
    // The host's public session list, with the titles a test gives.
    sessions: { list: sessionList ?? { getSnapshot: () => ({ ids: Object.keys(titles ?? {}), byId: Object.fromEntries(Object.entries(titles ?? {}).map(([id, row]) => [id, { id, ...(typeof row === 'string' ? { title: row } : row) }])) }), subscribe: () => () => {} } },
    // The host's New Session, when a test gives it (`startSession`).
    ...(workspace ? { uiWorkspace: workspace } : {}),
    // The host's public list of workspaces, when a test gives it (or `initializeDefault`).
    ...(workspaces ? { workspaces } : {}),
    // DSH's own events in the page (`connection/reset`).
    on: (name, listener) => { (ownListeners[name] ??= new Set()).add(listener); return () => ownListeners[name].delete(listener); },
    effect: (run) => { const undo = run(); if (typeof undo === 'function') undos.push(undo); return undo; },
    inject: (names, run) => { if (names.every((name) => services.includes(name) || (name === 'remote.session' && session) || (name === 'remote.pluginManager' && pluginManager) || (name === 'uiWorkspace' && workspace) || (name === 'workspaces' && workspaces))) run(ctx); },
  };
  client.apply(ctx);

  /** Mount one registered component; `html()` is its visible text, `find()` its elements. */
  const mount = (slot, props = {}) => {
    const { options, component } = slots.get(slot);
    const instances = new Map();
    let tree;
    let drawn = new Set();
    let committed = [];
    // Whether a state of this page changed since it was last drawn.
    const own = { changed: false };
    let draws = 0;
    const expand = (node, at) => {
      if (Array.isArray(node)) return node.map((child, i) => expand(child, `${at}/${child?.props?.key ?? i}`));
      if (node == null || typeof node !== 'object') return node;
      if (typeof node.type !== 'function') {
        if (elementFor && node.props.ref && typeof node.props.ref === 'object') node.props.ref.current = elementFor(node);
        return { ...node, children: expand(node.props.children, at) };
      }
      const name = `${at}:${node.type.name}`;
      drawn.add(name);
      const mine = instances.get(name) ?? instances.set(name, { hooks: [], page: own }).get(name);
      [current, mine.at, mine.effects] = [mine, 0, []];
      const out = node.type(node.props);
      const { effects } = mine;
      const expanded = expand(out, name);
      committed.push(...effects);
      return expanded;
    };
    // A component that is no longer drawn is gone, as in React: its effects are undone and its state is forgotten.
    const leave = () => { for (const [name, { hooks }] of instances) if (!drawn.has(name)) { instances.delete(name); for (const cell of hooks) cell.undo?.(); } };
    const render = () => { draws += 1; own.changed = false; drawn = new Set(); tree = expand({ type: component, props: { ...options.inject?.(props.sessionId), ...props } }, ''); leave(); };
    const commit = () => { for (const run of committed.splice(0)) run(); };
    const draw = () => { render(); commit(); };
    const settle = async () => { for (let i = 0; i < 12; i += 1) { draw(); await new Promise((done) => setImmediate(done)); } };
    /** As settle(), but drawn only when a state changed, as in React: what nothing asked to be drawn again stays as it was. */
    const react = async () => { for (let i = 0; i < 12; i += 1) { if (own.changed) draw(); await new Promise((done) => setImmediate(done)); } };
    /** The page is closed: every effect is undone. */
    const unmount = () => { drawn = new Set(); leave(); };
    const walk = (node, visit) => { if (Array.isArray(node)) node.forEach((child) => walk(child, visit)); else if (node && typeof node === 'object') { visit(node); walk(node.children, visit); } };
    const text = (node) => (Array.isArray(node) ? node.map(text).join(' ') : node && typeof node === 'object' ? text(node.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '');
    return {
      settle,
      react,
      // The two halves of a draw, for several components of one page: React renders them all before the effects of any.
      render,
      commit,
      /** How many times it was drawn. */
      draws: () => draws,
      unmount,
      text: () => text(tree).replace(/\s+/g, ' ').trim(),
      find: (test) => { const found = []; walk(tree, (node) => { if (test(node, text(node).trim())) found.push(node); }); return found; },
    };
  };
  /** A host event, as `ctx.remote.$on` delivers it. */
  const emit = (name, payload) => { for (const listener of remoteListeners[name] ?? []) listener(payload); };
  /** An event of DSH's own page, as `ctx.on` delivers it. */
  const emitOwn = (name) => { for (const listener of ownListeners[name] ?? []) listener(); };
  /** The tab comes back into view (`visibilitychange`). */
  const visible = () => { document.visibilityState = 'visible'; for (const listener of docListeners.visibilitychange ?? []) listener(); };
  /** The tab goes out of view. */
  const hidden = () => { document.visibilityState = 'hidden'; for (const listener of docListeners.visibilitychange ?? []) listener(); };
  /** Something the reader does anywhere on the page (`pointerdown`, `keydown`). */
  const onDocument = (name, event) => { for (const listener of [...docListeners[name] ?? []]) listener(event); };
  /** Something that happens to the window (`keydown`, `blur`). */
  const onWindow = (name, event) => { for (const listener of [...winListeners[name] ?? []]) listener(event); };
  /** The window changes size. */
  const resize = (width, height) => { Object.assign(window, { innerWidth: width, innerHeight: height }); for (const listener of [...winListeners.resize ?? []]) listener(); };
  /** How many listeners the page and the window have, by event. */
  const pageListeners = () => Object.fromEntries(Object.entries({ ...docListeners, ...winListeners }).filter(([, set]) => set.size).map(([name, set]) => [name, set.size]));
  /** How many of the plugin's listeners a host event has. */
  const listening = (name) => remoteListeners[name]?.size ?? 0;
  /** The plugin is taken out of the page: what its effects set up is undone. */
  const dispose = () => { for (const undo of undos.splice(0).reverse()) undo(); };
  return { ...(expose ? { exposed: window.exposed } : {}), slots, definitions, append: conversation.append, calls, nav, mount, dispose, emit, emitOwn, sheets, listening, visible, hidden, onDocument, onWindow, resize, pageListeners };
}
