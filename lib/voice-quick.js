/**
 * Small things a voice call does by itself, without the main model: open an application, open a website or search,
 * change the volume. Only on a Mac, and only while DSH and the window with the call are on that same Mac.
 *
 * Each is one fixed program of the system with a list of arguments, never a command line. What it may be given is
 * narrow: an application from the list of those installed here, the front page of a public website, a search for what
 * the user said, a number. Everything else is the main model's, whose steps the user clicks for (lib/voice-gate.js).
 * That the user has just said it is seen to by the call (lib/voice-call.js); that they said this, here.
 *
 * Nothing here needs a permission macOS would ask the user for. That is why there is no play or pause: media keys need
 * Accessibility, and telling a player what to do needs Automation.
 */
import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';

const RUN_MS = 10_000;
/** Starts a program and tells how it ended. No shell; and nothing of DSH's environment, where keys may be. */
export const runProgram = (program, args) => new Promise((resolve) => {
  const { HOME, USER, TMPDIR } = process.env;
  execFile(program, args, { timeout: RUN_MS, maxBuffer: 8 << 20, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', HOME, USER, TMPDIR } }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: String(stdout), stderr: String(stderr) });
  });
});

// ------------------------------------------------------------ is it this computer
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;
/** Programs a person looks at DSH with. Anything else that is connected may be passing the window on to another computer. */
const WINDOWS = /\/(Safari[^/]*|Google Chrome[^/]*|Chromium[^/]*|Microsoft Edge[^/]*|Firefox[^/]*|Brave Browser[^/]*|Arc|Dia|Zen|Opera[^/]*|Vivaldi|Orion|DuckDuckGo|[^/]*(DeepSeek|DSH|Harness)[^/]*)\.app\/Contents\/|\/com\.apple\.WebKit\.Networking\.xpc\//i;

/** What can be known without looking: DSH runs on a Mac, not in a remote login, and takes calls from this computer only. */
export function maybeHere({ platform = process.platform, env = process.env, server, remote }) {
  return platform === 'darwin' && !env.SSH_CONNECTION && !env.SSH_TTY && !env.SSH_CLIENT
    && remote === false && LOOPBACK.test(String(server?.host)) && Number.isInteger(server?.port) && server.port > 0;
}

/** Whether the request came for this computer by its own name, and was not passed on. DSH puts a name of its own in the request's address: what the browser asked for is in its headers. */
export function askedHere(request) {
  if (!request) return false;
  if (['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'via', 'cf-connecting-ip'].some((name) => request.headers.has(name))) return false;
  const [host, origin] = [request.headers.get('host'), request.headers.get('origin')];
  try { return host !== null && LOOPBACK.test(new URL(`http://${host}`).hostname) && (origin === null || LOOPBACK.test(new URL(origin).hostname)); } catch { return false; }
}

/** Whether all that is connected to DSH now is a browser or DSH's own window on this computer. Not sure is no. */
export async function onlyWindows(run, port) {
  const { code, stdout } = await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-Fpn']);
  if (code !== 0) return false;
  const portOf = (address) => Number(/:(\d+)$/.exec(address)?.[1]);
  const served = new Set();
  const clients = new Map();
  let pid;
  for (const line of stdout.split('\n')) {
    if (line[0] === 'p') pid = line.slice(1);
    if (line[0] !== 'n') continue;
    const [from, to] = line.slice(1).split('->');
    if (!to) continue;
    if (portOf(from) === port) served.add(portOf(to)); else if (portOf(to) === port) clients.set(portOf(from), pid);
  }
  // One whose other end cannot be seen belongs to nobody known.
  if (!served.size || [...served].some((other) => !clients.has(other))) return false;
  const pids = [...new Set(clients.values())];
  const { code: found, stdout: names } = await run('/bin/ps', ['-ww', '-o', 'pid=,comm=', '-p', pids.join(',')]);
  if (found !== 0) return false;
  const programs = new Map(names.split('\n').map((line) => /^\s*(\d+)\s+(.+)$/.exec(line)?.slice(1)).filter(Boolean));
  return pids.every((id) => id === String(process.pid) || WINDOWS.test(programs.get(id) ?? ''));
}

// ------------------------------------------------------------ applications
/** What is installed, with the names it has in each language of the system. Reads files, and asks no application anything. */
const LIST = `function run() {
  ObjC.import('Foundation');
  const files = $.NSFileManager.defaultManager;
  const text = (value) => { const found = ObjC.unwrap(value); return typeof found === 'string' ? found : undefined; };
  const folders = ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', ObjC.unwrap($.NSHomeDirectory()) + '/Applications'];
  const paths = ['/System/Library/CoreServices/Finder.app'];
  for (const folder of folders) for (const name of ObjC.deepUnwrap(files.contentsOfDirectoryAtPathError($(folder), null)) || []) if (/\\.app$/.test(name)) paths.push(folder + '/' + name);
  const keys = ['CFBundleDisplayName', 'CFBundleName'];
  return JSON.stringify(paths.map((path) => {
    const bundle = $.NSBundle.bundleWithPath($(path));
    const names = [path.replace(/^.*\\//, '').replace(/\\.app$/, ''), text(files.displayNameAtPath($(path)))];
    let id;
    if (!bundle.isNil()) {
      id = text(bundle.bundleIdentifier);
      for (const key of keys) names.push(text(bundle.objectForInfoDictionaryKey($(key))));
      const resources = text(bundle.resourcePath);
      const table = $.NSDictionary.dictionaryWithContentsOfFile($(resources + '/InfoPlist.loctable'));
      for (const lang of ['zh_CN', 'zh-Hans', 'zh_TW', 'zh-Hant', 'en', 'ja', 'ko']) {
        const strings = table.isNil() ? $.NSDictionary.dictionaryWithContentsOfFile($(resources + '/' + lang + '.lproj/InfoPlist.strings')) : table.objectForKey($(lang));
        if (!strings.isNil()) for (const key of keys) names.push(text(strings.objectForKey($(key))));
      }
    }
    return { path, id, names: names.filter((name, i) => name && names.indexOf(name) === i) };
  }));
}`;
/** What people call some of them, which is written nowhere in them. */
const NICKNAMES = {
  'com.google.chrome': ['谷歌浏览器', '谷歌', '크롬', 'クローム'], 'org.mozilla.firefox': ['火狐', '火狐浏览器'], 'com.apple.safari': ['苹果浏览器'], 'com.microsoft.edgemac': ['Edge 浏览器'],
  'com.microsoft.vscode': ['VS Code', 'VSCode'], 'com.apple.systempreferences': ['系统偏好设置', '系统设置', '设置', 'Settings'], 'com.apple.music': ['苹果音乐'], 'com.apple.appstore': ['应用商店'], 'com.apple.calculator': ['计算机'],
};

/** As it sounds: letters and numbers of any script, without case, spaces and signs. */
export const sound = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** How many letters apart two short words are, up to `most`. */
function apart(a, b, most) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) { const next = [i]; for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
}
/** All that an application may be called by. */
function namesOf({ id, names }) {
  const all = [...names, ...(NICKNAMES[String(id).toLowerCase()] ?? [])];
  for (const name of names) { const bare = name.replace(/^(google|microsoft|apple|adobe|腾讯|网易|阿里)\s*/i, ''); if (bare !== name && sound(bare).length > 1) all.push(bare); }
  return [...new Set(all.map(sound).filter(Boolean))];
}

/** Which installed application a name means. @returns `{ app }`, `{ near }` (what it may have meant) or `{}`. */
export function findApp(apps, name) {
  const said = sound(name.replace(/\.app$/i, ''));
  if (!said) return {};
  const all = apps.map((app) => ({ app, names: namesOf(app) }));
  const same = all.filter(({ names }) => names.includes(said)).map(({ app }) => app);
  if (same.length === 1) return { app: same[0] };
  // Two of one name: copies of one application, or two applications.
  if (same.length) return { near: same };
  const near = all.filter(({ names }) => names.some((one) => (said.length > 1 && one.includes(said)) || (one.length > 1 && said.includes(one)) || (said.length > 3 && apart(one, said, 2) <= (said.length > 6 ? 2 : 1))));
  return near.length ? { near: near.slice(0, 4).map(({ app }) => app) } : {};
}

// ------------------------------------------------------------ websites
const ENGINES = { bing: 'https://www.bing.com/search?q=', google: 'https://www.google.com/search?q=', baidu: 'https://www.baidu.com/s?wd=' };
const INSIDE = /\.(local|localhost|internal|intranet|lan|home|corp|private|test|example|invalid|onion|arpa)$/i;

/** The front page of a public website; undefined for anything more or less than that. */
export function frontPage(address) {
  const given = String(address ?? '').trim();
  if (!given || given.length > 120 || !/^[a-z\d]/i.test(given) || /[\s\\@%]/.test(given)) return undefined;
  if (/^[a-z][a-z\d+.-]*:/i.test(given) && !/^https?:\/\/[^/]/i.test(given)) return undefined;
  let url;
  try { url = new URL(/^https?:/i.test(given) ? given : `https://${given}`); } catch { return undefined; }
  const host = url.hostname.toLowerCase();
  if (url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/') return undefined;
  if (net.isIP(host.replace(/^\[|\]$/g, '')) || !/^([a-z\d]([a-z\d-]*[a-z\d])?\.){1,3}[a-z]{2,}$/.test(host) || INSIDE.test(host)) return undefined;
  // Letters of other scripts that look like Latin ones.
  if (host.split('.').some((label) => label.startsWith('xn--'))) return undefined;
  return `${url.protocol}//${host}/`;
}

const PRIVATE = new net.BlockList();
for (const [from, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(from, bits, 'ipv4');
for (const [from, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(from, bits, 'ipv6');
/** Whether an address is this computer's or its own network's. 198.18.0.0/15 is not among them: proxies answer with it for public names. */
export const isPrivate = (address) => { const kind = net.isIP(address); return !kind || PRIVATE.check(address, kind === 6 ? 'ipv6' : 'ipv4'); };

// ------------------------------------------------------------ volume
const VOLUME = `on run argv
  set wanted to item 1 of argv
  if wanted is "mute" then
    set volume with output muted
  else if wanted is "unmute" then
    set volume without output muted
  else if wanted is not "read" then
    set volume output volume (wanted as integer)
    if (wanted as integer) > 0 then set volume without output muted
  end if
  set now to get volume settings
  return ((output volume of now) as text) & " " & ((output muted of now) as text)
end run`;
export const STEP = 10;

// ------------------------------------------------------------ what was said
/** Words by which a person means such a thing. Without one in what they said, the voice model has made it up. */
const SAID = {
  open: /打开|开一下|开个|開啟|打開|启动|啟動|切换|切換|切到|换到|回到|去|上|进|看|访问|搜|查|找|逛|\b(open|launch|start|switch|go|visit|show|bring|search|look|find|google)\b|開い|開け|ひらい|起動|切り替え|見せ|検索|調べ|探し|行っ|열어|켜|실행|전환|이동|검색|찾아|들어가|보여/iu,
  volume: /音量|声音|聲音|大声|小声|大聲|小聲|静音|靜音|太响|太吵|吵|响一点|轻一点|出声|别出声|外放|\b(volume|sound|louder|quieter|loud|quiet|mute|unmute|turn (it|that|this) (up|down)|softer|silence)\b|ボリューム|音を|音が|ミュート|うるさ|静かに|大きく|小さく|볼륨|소리|음소거|크게|작게|조용|시끄/iu,
};

/** Opening is named, and not to be done. */
const NOT = /(别|不要|不用|不必|別|勿)(再|去)?(打开|开|開|打開|启动|啟動|搜|切|访问)|\b(don'?t|do not|never) (open|launch|start|switch|go|search)\b|開かないで|開けないで|열지 ?마/iu;
/** Whether they asked for it: just now, or a moment before, when they were asked back which one. */
const wants = (kind, heard) => SAID[kind].test(heard.slice(-2).join(' ')) && !NOT.test(heard.at(-1) ?? '');

const no = (status, say, more) => ({ output: { status, done: false, say }, ...more });
const yes = (say, did) => ({ output: { status: 'done', done: true, say }, did: { ...did, ok: true } });
const HAND_OVER = '没有做。这件事请调用 delegate_task 交给主模型。';

export class QuickActions {
  /** @param host - `run(program, args)`, `lookup(host)` (its addresses), both optional. */
  constructor({ run = runProgram, lookup = async (host) => (await dns.lookup(host, { all: true })).map(({ address }) => address) } = {}) { Object.assign(this, { run, lookup }); }

  /** The list is read once and again when a name is not in it: something may have been installed since. */
  async list(again = false) {
    if (!again && this.apps) return this.apps;
    const { code, stdout } = await this.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', LIST]);
    if (code !== 0) throw new Error('the list of applications could not be read');
    this.apps = JSON.parse(stdout).filter(({ path, id, names }) => typeof path === 'string' && /^\/.+\.app$/.test(path) && typeof id === 'string' && Array.isArray(names) && names.length);
    return this.apps;
  }

  /**
   * @param args - from the voice model.
   * @param heard - what the user said, the newest last.
   * @returns `{ output, did }`: the answer to the voice model, and what there is to show.
   */
  async act(name, args, heard) {
    const given = args && typeof args === 'object' ? args : {};
    try {
      if (name === 'open_app') return await this.app(given, heard);
      if (name === 'open_website') return await this.website(given, heard);
      if (name === 'set_volume') return await this.volume(given, heard);
    } catch { /* said as a failure */ }
    return no('failed', '没有做成，请如实告诉用户。', { did: { kind: { open_app: 'app', open_website: 'site' }[name] ?? 'volume', ok: false, why: 'failed' } });
  }

  async app({ name }, heard) {
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[/\\\n]|\.\./.test(name)) return no('not_done', '没有听清是哪个应用，什么都没有打开。请用户再说一遍。');
    if (!wants('open', heard)) return no('not_done', HAND_OVER);
    const asked = name.trim();
    let found = findApp(await this.list(), asked);
    if (!found.app && !found.near) found = findApp(await this.list(true), asked);
    const said = sound(heard.join(' '));
    const did = { kind: 'app', name: asked };
    if (!found.app && !found.near) return said.includes(sound(asked)) ? no('no_such_app', `这台电脑上没有找到叫“${asked}”的应用，没有打开。告诉用户没找到，请用户说准确的名字。`, { did: { ...did, ok: false, why: 'unknown' } }) : no('not_done', HAND_OVER);
    if (found.near) {
      const names = found.near.map((app) => { const own = app.names[1] ?? app.names[0]; return found.near.some((other) => other !== app && (other.names[1] ?? other.names[0]) === own) ? `${own}（${app.id}）` : own; });
      return no('which_one', `没有打开。名字没有完全对上，相近的有：${names.join('、')}。问用户是哪一个，不要自己选。`, { did: { ...did, ok: false, why: 'which' } });
    }
    const { app } = found;
    // The voice model may only pass on a name the user said.
    if (!namesOf(app).some((one) => said.includes(one))) return no('not_done', HAND_OVER);
    const shown = app.names[1] ?? app.names[0];
    did.name = shown;
    // Downloaded and never opened: macOS would put its own question about it to the user.
    const mark = await this.run('/usr/bin/xattr', ['-p', 'com.apple.quarantine', app.path]);
    if (mark.code === 0 && !(parseInt(mark.stdout, 16) & 0x40)) return no('never_opened', `没有打开。“${shown}”是下载来的，还没有打开过，系统会先问用户。请用户自己打开一次，以后就可以用语音打开。`, { did: { ...did, ok: false, why: 'first' } });
    const { code } = await this.run('/usr/bin/open', ['-a', app.path]);
    return code === 0 ? yes(`已经打开“${shown}”。`, did) : no('failed', `没有打开“${shown}”，系统报告失败。请如实告诉用户。`, { did: { ...did, ok: false, why: 'failed' } });
  }

  async website({ address, search, engine }, heard) {
    if (!wants('open', heard)) return no('not_done', HAND_OVER);
    if (typeof search === 'string' && search.trim()) {
      if (address) return no('not_done', HAND_OVER);
      const words = search.trim().split(/\s+/);
      const said = sound(heard.join(' '));
      // A search leaves this computer: it may hold what the user said, and nothing the voice model adds.
      if (search.length > 200 || !words.some((word) => sound(word)) || !words.every((word) => said.includes(sound(word)))) return no('not_done', '没有搜索。搜索词只能用用户的原话，不能添加或改写。可以用原话再试，或调用 delegate_task 交给主模型。');
      const base = Object.hasOwn(ENGINES, engine ?? 'bing') ? ENGINES[engine ?? 'bing'] : undefined;
      if (!base) return no('not_done', HAND_OVER);
      return this.browse(`${base}${encodeURIComponent(words.join(' '))}`, { kind: 'search', name: words.join(' ') }, `已经在浏览器里搜索“${words.join(' ')}”。你看不到结果，不要编造结果。`);
    }
    const page = frontPage(address);
    const refused = no('not_done', '没有打开。这里只能打开公开网站的首页。其他地址请调用 delegate_task 交给主模型。', { did: { kind: 'site', name: String(address ?? '').slice(0, 80), ok: false, why: 'address' } });
    if (!page) return refused;
    const { hostname } = new URL(page);
    const did = { kind: 'site', name: hostname };
    let addresses = [];
    // Without an answer the browser says so itself.
    try { addresses = await this.lookup(hostname); } catch { /* as if there were none */ }
    if (addresses.some(isPrivate)) return { ...refused, did: { ...did, ok: false, why: 'address' } };
    return this.browse(page, did, `已经在浏览器里打开 ${hostname} 的首页。你看不到页面内容。`);
  }

  async browse(url, did, say) {
    const { code } = await this.run('/usr/bin/open', [url]);
    return code === 0 ? yes(say, did) : no('failed', '浏览器没有打开，系统报告失败。请如实告诉用户。', { did: { ...did, ok: false, why: 'failed' } });
  }

  async sound(wanted) {
    const { code, stdout } = await this.run('/usr/bin/osascript', ['-e', VOLUME, String(wanted)]);
    const [, level, muted] = /^(\d+) (true|false)\s*$/.exec(stdout) ?? [];
    return code === 0 && level !== undefined ? { level: Number(level), muted: muted === 'true' } : undefined;
  }

  async volume({ action, level }, heard) {
    if (!wants('volume', heard)) return no('not_done', HAND_OVER);
    if (!['up', 'down', 'set', 'mute', 'unmute'].includes(action) || (action === 'set' && !(Number.isFinite(level) && level >= 0 && level <= 100))) return no('not_done', '没有听清要调到多少，音量没有变。请用户再说一遍。');
    const before = await this.sound('read');
    const did = { kind: 'volume', ok: false, why: 'device' };
    const stuck = no('failed', '音量没有调成：现在的播放设备不支持在电脑上调音量，请用户在设备上调。', { did });
    if (!before) return stuck;
    const goal = action === 'set' ? Math.round(level) : Math.min(100, Math.max(0, before.level + (action === 'up' ? STEP : -STEP)));
    const after = await this.sound(action === 'mute' || action === 'unmute' ? action : goal);
    // As it is now, not as it was told to be.
    const right = after && (action === 'mute' ? after.muted : action === 'unmute' ? !after.muted : Math.abs(after.level - goal) <= 3);
    if (!right) return stuck;
    return yes(after.muted ? '已经静音。' : `音量现在是 ${after.level}%。`, { kind: 'volume', level: after.level, muted: after.muted });
  }
}
