/**
 * Whether a program the main model wrote (DSH's `run_code` and `cua_run_code`) can do anything but call tools, whose
 * calls lib/voice-gate.js sees one by one. By default DSH runs such programs with all of Node.js: `import`, `process`,
 * files and network; and what a word search would find can be put together from pieces, as in
 * `setTimeout['con' + 'structor']('return process')()`. So this reads the program token by token, and what it does not
 * recognise as plain counts as reaching further: the user is asked.
 */
import { builtinModules } from 'node:module';

/** Of the names a program finds without declaring them, those that lead nowhere. */
const SAFE = new Set(['Array', 'Boolean', 'Date', 'Error', 'Infinity', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'Set', 'String', 'BigInt', 'RegExp', 'RangeError', 'TypeError', 'SyntaxError', 'URL', 'URLSearchParams', 'console', 'clearInterval', 'clearTimeout', 'setInterval', 'setTimeout', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'structuredClone', 'undefined', 'atob', 'btoa', 'TextEncoder', 'TextDecoder', 'Intl', 'performance', 'Symbol', 'WeakMap', 'WeakSet', 'ArrayBuffer', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Float32Array', 'Float64Array', 'Buffer', 'Blob', 'AbortController', 'AbortSignal', 'queueMicrotask', 'crypto',
  // Modules by these names are at hand in some ways to run a program. They reach nothing, and the names are common ones.
  'path', 'url', 'events', 'constants', 'stream', 'timers', 'os', 'assert', 'querystring', 'test']);
const NAMED = new Set([...Object.getOwnPropertyNames(globalThis), ...builtinModules, 'process', 'require', 'module', 'exports', '__filename', '__dirname', 'global', 'globalThis', 'window', 'self', 'fetch', 'eval', 'Function', 'WebSocket', 'EventSource', 'Worker', 'Deno', 'Bun', 'import', 'this', 'with', 'arguments', 'debugger', 'super']);
/** What leads from any value to the maker of functions, by whatever name it is reached. */
const DEEP = /constructor|__proto__|prototype|__define|__lookup|mainModule|getBuiltinModule|callee|caller|prepareStackTrace|getThis|getFunction/;
/** Of `Object`, what cannot fetch a hidden property by a name put together. */
const OF_OBJECT = new Set(['keys', 'values', 'entries', 'fromEntries', 'assign', 'freeze', 'is', 'hasOwn']);
/** After these a `/` begins a pattern, and a `[` a list. */
const BEFORE_VALUE = new Set(['return', 'typeof', 'case', 'in', 'await', 'new', 'void', 'delete', 'throw', 'else', 'do', 'const', 'let', 'var', 'default', 'extends']);

/** @returns the tokens `{ kind, text }`, or undefined where it cannot be told what is code and what is text. */
function tokens(code) {
  const found = [];
  /** For each open brace: whether it belongs to a `${` in a template. */
  const braces = [];
  let at = 0;
  const template = () => {
    for (const from = at; at < code.length; at += 1) {
      if (code[at] === '\\') { at += 1; continue; }
      if (code[at] === '`') { found.push({ kind: 'text', text: code.slice(from, at) }); at += 1; return true; }
      if (code[at] === '$' && code[at + 1] === '{') { found.push({ kind: 'text', text: code.slice(from, at) }, { kind: 'sign', text: '(' }); at += 2; braces.push(true); return true; }
    }
    return false;
  };
  while (at < code.length) {
    const rest = code.slice(at, at + 4);
    const char = code[at];
    if (/\s/.test(char)) { at += 1; continue; }
    if (rest.startsWith('//')) { while (at < code.length && !/[\n\r\u2028\u2029]/.test(code[at])) at += 1; continue; }
    if (rest.startsWith('/*')) { const end = code.indexOf('*/', at + 2); if (end < 0) return undefined; at = end + 2; continue; }
    // Comments of another kind, which only some ways to run a program know.
    if (rest.startsWith('<!--') || rest.startsWith('-->')) return undefined;
    const before = found.at(-1);
    if (char === '"' || char === "'") {
      let text = '';
      for (at += 1; code[at] !== char; at += 1) {
        if (at >= code.length || code[at] === '\n' || code[at] === '\r') return undefined;
        if (code[at] === '\\') { text += '\\'; at += 1; }
        text += code[at];
      }
      at += 1;
      found.push({ kind: 'text', text });
      continue;
    }
    if (char === '`') { at += 1; if (!template()) return undefined; continue; }
    if (char === '}' && braces.length && braces.pop()) { at += 1; found.push({ kind: 'sign', text: ')' }); if (!template()) return undefined; continue; }
    if (char === '/') {
      const sign = before?.text;
      if (before && before.kind === 'sign' && [')', '}', '++', '--'].includes(sign)) return undefined;
      if (before?.kind === 'word' && ['of', 'yield', 'async', 'get', 'set', 'static'].includes(sign)) return undefined;
      if (!before || (before.kind === 'sign' && sign !== ']') || (before.kind === 'word' && BEFORE_VALUE.has(sign) && !before.member)) {
        let list = false;
        for (at += 1; list || code[at] !== '/'; at += 1) {
          if (at >= code.length || /[\n\r\u2028\u2029]/.test(code[at])) return undefined;
          if (code[at] === '\\') at += 1; else if (code[at] === '[') list = true; else if (code[at] === ']') list = false;
        }
        at += 1;
        while (/[a-z]/.test(code[at] ?? '')) at += 1;
        found.push({ kind: 'text', text: '' });
        continue;
      }
    }
    const word = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/u.exec(code.slice(at, at + 200))?.[0];
    if (word) { at += word.length; found.push({ kind: 'word', text: word, member: before?.kind === 'sign' && (before.text === '.' || before.text === '?.') }); continue; }
    const number = /^(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)n?/.exec(code.slice(at, at + 60))?.[0];
    if (number) { at += number.length; found.push({ kind: 'number', text: number }); continue; }
    if (rest.startsWith('++') || rest.startsWith('--') || (rest.startsWith('?.') && !/\d/.test(rest[2] ?? '')) || rest.startsWith('=>')) { found.push({ kind: 'sign', text: rest.slice(0, 2) }); at += 2; continue; }
    if (rest.startsWith('...')) { found.push({ kind: 'sign', text: '...' }); at += 3; continue; }
    // A backslash here writes a name in another way; `#` and `@` are nothing a plain program has.
    if (!/[(){}[\].,;:?!=<>+\-*/%&|^~]/.test(char)) return undefined;
    if (char === '{') braces.push(false);
    at += 1;
    found.push({ kind: 'sign', text: char });
  }
  return found;
}

/** Whether a program may do more than call tools and work with what they answered. When in doubt, yes. */
export function reachesFurther(code) {
  if (typeof code !== 'string') return true;
  const all = tokens(code);
  if (!all) return true;
  const closing = (from) => { let depth = 0; for (let i = from; i < all.length; i += 1) { if (all[i].kind !== 'sign') continue; if (all[i].text === '[') depth += 1; else if (all[i].text === ']') { depth -= 1; if (!depth) return i; } } return -1; };
  return all.some(({ kind, text, member }, i) => {
    const next = all[i + 1];
    // A name with a backslash in it may be another than it looks.
    if (kind === 'text') return DEEP.test(text) || (text.includes('\\') && (all[i - 1]?.text === '[' || next?.text === ':'));
    if (kind === 'word') {
      if (DEEP.test(text)) return true;
      if (member) return false;
      if (text === 'Object') return !(next?.text === '.' && OF_OBJECT.has(all[i + 2]?.text));
      if (!NAMED.has(text) || SAFE.has(text)) return false;
      // `{ process: … }` is only a label.
      return !(next?.text === ':' && ['{', ','].includes(all[i - 1]?.text));
    }
    if (kind !== 'sign' || text !== '[') return false;
    const end = closing(i);
    if (end < 0) return true;
    const before = all[i - 1];
    // `!` and `>` may end what TypeScript adds to a value.
    const list = !before || (before.kind === 'sign' && ![')', ']', '}', '?.', '!', '>'].includes(before.text)) || (before.kind === 'word' && !before.member && (BEFORE_VALUE.has(before.text) || before.text === 'of'));
    // A list of values. A name put together, `{ ['a' + 'b']: … }`, is followed by what it names.
    if (list) return [':', '('].includes(all[end + 1]?.text);
    // Taking something out by a name: only by one that is written there whole, or by a number.
    const inside = all.slice(i + 1, end);
    return !(!inside.length || (inside.length === 1 && (inside[0].kind === 'number' || inside[0].kind === 'text')));
  });
}
