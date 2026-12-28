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
/** How long the look-up of a website's name may take. The call says nothing meanwhile. */
export const LOOKUP_MS = 1_500;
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
// Also site-local addresses, which are no longer given out, NAT64 inside one's own network, and 6to4, which no public website uses any more.
for (const [from, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['64:ff9b:1::', 48], ['2002::', 16]]) PRIVATE.addSubnet(from, bits, 'ipv6');
/** NAT64: a network without IPv4 gives every public website such an address, with its IPv4 address in the last 32 bits. That one counts. */
const NAT64 = new net.BlockList();
NAT64.addSubnet('64:ff9b::', 96, 'ipv6');
function inNat64(address) {
  const [high, low] = new URL(`http://[${address.replace(/%.*$/, '')}]`).hostname.slice(1, -1).split(':').slice(-2).map((part) => parseInt(part || '0', 16));
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}
/** Whether an address is this computer's or its own network's. 198.18.0.0/15 is not among them: proxies answer with it for public names. */
export function isPrivate(address) {
  const kind = net.isIP(address);
  if (kind === 6 && NAT64.check(address, 'ipv6')) return isPrivate(inNat64(address));
  return !kind || PRIVATE.check(address, kind === 6 ? 'ipv6' : 'ipv4');
}

/** Second parts of a country's own names, as in bbc.co.uk; and the endings a person need not say. */
const SECOND = /^(com|net|org|gov|edu|ac|co|or|ne|go|re)$/;
const ENDINGS = new Set(['com', 'cn', 'com.cn', 'net', 'org', 'gov.cn', 'edu.cn', 'org.cn', 'net.cn', 'io', 'ai', 'dev', 'app', 'tv', 'me', 'jp', 'co.jp', 'or.jp', 'ne.jp', 'kr', 'co.kr', 'go.kr', 'or.kr', 'co.uk', 'org.uk', 'edu', 'gov', 'tw', 'com.tw', 'hk', 'com.hk']);
/** Endings that are met most. Any other is looked up: a list of all would be long, and old soon. */
const COMMON = new Set(('com net org edu gov mil int info biz name pro mobi asia app dev page blog shop store online site website space tech cloud live news media studio design art music video games wiki xyz top vip club link work team group world today life fun icu '
  + 'cn hk mo tw jp kr sg my th vn id ph in au nz us ca mx br ar cl uk ie de fr it es pt nl be lu ch at se no dk fi is pl cz hu ro gr tr ru ua za ae sa il eu io ai tv me co cc gg to ly fm im sh so la').split(' '));
/** Whether a website's name ends as names on the internet do: true, false, or undefined where that has to be looked up. */
export function knownEnding(host) {
  const labels = host.split('.');
  // "co.uk" is itself an ending, and nobody's website.
  if (labels.length === 2 && labels[1].length === 2 && SECOND.test(labels[0])) return false;
  return COMMON.has(labels.at(-1)) || undefined;
}
/** What people say for some websites that has none of its address in it. Kept short: anything else is the main model's. */
const SITES = {
  'baidu.com': ['百度'], 'zhihu.com': ['知乎'], 'bilibili.com': ['B站', '哔哩哔哩'], 'taobao.com': ['淘宝'], 'tmall.com': ['天猫'], 'jd.com': ['京东'], 'weibo.com': ['微博'], 'douyin.com': ['抖音'], 'xiaohongshu.com': ['小红书'], 'douban.com': ['豆瓣'],
  'qq.com': ['腾讯网'], '163.com': ['网易'], 'sina.com.cn': ['新浪'], 'sohu.com': ['搜狐'], 'ctrip.com': ['携程'], 'google.com': ['谷歌', 'グーグル', '구글'], 'bing.com': ['必应'], 'youtube.com': ['油管', 'ユーチューブ', '유튜브'], 'x.com': ['推特', 'Twitter', 'ツイッター', '트위터'],
  'wikipedia.org': ['维基百科', 'ウィキペディア', '위키백과'], 'amazon.com': ['亚马逊'], 'amazon.co.jp': ['アマゾン'], 'rakuten.co.jp': ['楽天'], 'yahoo.co.jp': ['ヤフー'], 'naver.com': ['네이버'], 'coupang.com': ['쿠팡'],
};
/** The words in Latin letters and the numbers in what was said, and whether some of them, one after the other, make up `name`: "git hub" is github, "monarch" is not arc. */
const wordsOf = (said) => said.normalize('NFKC').toLowerCase().match(/[a-z\d]+/g) ?? [];
function saysWord(said, name) {
  const words = wordsOf(said);
  return words.some((_, from) => { let all = ''; for (let i = from; i < words.length && all.length < name.length; i += 1) all += words[i]; return all === name; });
}
/** Whether a website is the one they named. Nothing they did not say may be in its name: looking it up already sends it out. */
export function saysSite(said, host) {
  const labels = host.replace(/^www\./, '').split('.');
  const known = SITES[labels.join('.')];
  if (known?.some((name) => (/^[\w ]+$/.test(name) ? saysWord(said, sound(name)) : sound(said).includes(sound(name))))) return true;
  const ending = labels.splice(labels.length > 2 && labels.at(-1).length === 2 && SECOND.test(labels.at(-2)) ? -2 : -1).join('.');
  return (ENDINGS.has(ending) || saysWord(said, ending.replaceAll('.', ''))) && labels.length > 0 && labels.every((label) => saysWord(said, label.replaceAll('-', '')));
}

/**
 * The words to search for, as they were said: one piece of the sentence. What the voice model puts between the words does
 * not count, nor do words from elsewhere. @returns undefined when it is not in the sentence like that.
 */
export function saidPiece(said, words) {
  const text = said.normalize('NFKC');
  const given = words.normalize('NFKC').trim();
  const inside = (from, to) => !(/[a-z\d]/i.test(text[from - 1] ?? '') && /[a-z\d]/i.test(text[from])) && !(/[a-z\d]/i.test(text[to - 1]) && /[a-z\d]/i.test(text[to] ?? ''));
  const wanted = sound(given);
  if (!wanted) return undefined;
  const exact = text.toLowerCase().indexOf(given.toLowerCase());
  if (exact >= 0 && text.length === text.toLowerCase().length && inside(exact, exact + given.length)) return text.slice(exact, exact + given.length);
  // Letter by letter, with the place of each in what was said.
  let letters = '';
  const at = [];
  for (let i = 0; i < text.length;) { const one = String.fromCodePoint(text.codePointAt(i)); for (const unit of sound(one)) { for (let k = 0; k < unit.length; k += 1) at.push([i, i + one.length]); letters += unit; } i += one.length; }
  for (let from = letters.indexOf(wanted); from >= 0; from = letters.indexOf(wanted, from + 1)) {
    const [start, end] = [at[from][0], at[from + wanted.length - 1][1]];
    if (inside(start, end)) return text.slice(start, end);
  }
  return undefined;
}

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
/** Words by which a person asks for such a thing. Without one in what they said, the voice model has made it up. No single characters that are in half of all sentences. */
const SAID = {
  open: /打开|打開|开一下|开个|开启|開啟|启动|啟動|切换|切換|切到|换到|回到|访问|訪問|进入|進入|\b(open|launch|start|switch|visit|go (back )?to|bring up|pull up|take me to)\b|開い|開け|開く|ひらい|起動|切り替え|見せて|に行って|열어|열고|켜|실행|전환|이동|들어가/iu,
  search: /搜|(?<![检檢调調审審抽])查(一下|查|下)|(帮我|幫我|给我|請|请|^)查(?![看收])|查询|查詢|百度一下|谷歌一下|找一下|\b(search|google|look up|look for|find me)\b|検索|調べ|ググ|探して|검색|찾아|알아봐/iu,
};
/** They say not to do it. "能不能" and "要不要" ask, "别的" and "特别" are other words. */
const NOT = /(?<![特区區分级級个個识識类類辨告性])[别別](?![的处處人墅名致])|(?<!要)不要|(?<!用)不用|不必|不许|不准|不想|不得|(?<!能)不能|(?<!可)不可以|先不|不打开|不打開|禁止|取消|停止|不急|甭|勿|算了|没必要|沒必要|\b(don ?'?t|do not|not|never|no need|cancel|stop|can'?t|cannot|won'?t|without)\b|ないで|しない|なくて|やめ|キャンセル|だめ|いらない|지\s?(마|말|않)|말고|취소|필요\s?없|그만/iu;
/** They mean another time than now, or after something else. */
const LATER = new RegExp([
  '[等待]一?[会會阵陣]|过(一?会|一阵|几分|半|[\\d一二两三四五六七八九十]+个?(分|小时|钟|天))|過(一?會|幾分)|[等待][^，,。]{1,16}(再|才|就|的?(时候|時候)|[后後])',
  '(一会|一會|回头|回頭|晚些|晚一?[点點些]|稍[后後晚]|迟点|遲點|迟些|改天|改日|下次|下回|明天|明早|明晚|[后後]天|今晚|下周|下午|晚上|到时候|到時候)[^，,。]{0,12}(再|才|帮|幫|给我|給我|打开|打開|开|搜|查|启动|調|调)|(分钟|分鐘|小时|小時|秒|秒钟|秒鐘|天)[之以]?[后後]',
  '(?<![大小高低快响轻輕声聲])[\\d一二两三四五六七八九十]+[点點](半|[\\d一二三四五六七八九十]+分?)?[钟鐘]?(的?时候|再|准时|準時)',
  '\\b(later|in (a|an|one|two|three|five|ten|half|\\d+)( \\w+)? ?(while|bit|moments?|seconds?|minutes?|mins?|hours?|days?)|after (i|we|you|he|she|it|this|that|the|my|lunch|dinner|work|breakfast)|(when|once) (i|we|you|he|she|it|this|that|the)|at (\\d+ ?(am|pm|a\\.m|p\\.m|o\'clock)|\\d+:\\d+|noon|midnight)|not (yet|now)|tomorrow|tonight|next (time|week))\\b',
  '(あと|後)で|のちほど|後ほど|後程|しばらくし|(少し|ちょっと)し(て|た)|そのうち|今度|[分秒日]後|時間後|時(半|\\d+分)?に|(?<!よか)(し|っ|ん|い)たら|(?<!で)きたら|(た|る)(後|あと)|明日|明後日|今夜',
  '나중에|이따|있다가|조금 ?(뒤|후|있)|잠시 ?(뒤|후)|잠깐 ?(뒤|후)|(분|초|시간|일) ?(뒤|후|있다)|\\d+ ?시에|내일|모레|오늘 ?밤|다음에|(끝나|마치)면|끝난 ?(뒤|후|다음)|은 ?(뒤에|후에)',
].join('|'), 'iu');
const later = (said) => LATER.test(said.normalize('NFKC'));
const says = (kind, said) => SAID[kind].test(said.normalize('NFKC')) && !NOT.test(said.normalize('NFKC').replaceAll('’', "'"));
/** An answer to "with which engine?", and nothing more. */
const PICK = /^(那就|那|就)?(用|选|選)?(必应|百度|谷歌|google|bing|baidu)(搜索|搜|吧|的|就行|就好|好了|で|で検索|로|으로)*$/iu;

/** A number from 0 to 100 in figures or in words. */
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const ENGLISH = { five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, 'a hundred': 100, 'one hundred': 100 };
function numberOf(word) {
  if (/^\d+$/.test(word)) return Number(word);
  if (word in ENGLISH) return ENGLISH[word];
  if (/^[一일]?[百백]$/u.test(word)) return 100;
  const [, tens, ones] = /^([^十십]?)[十십]([^十십]?)$/u.exec(word) ?? [];
  if (tens === undefined) return DIGITS[word];
  return (tens ? DIGITS[tens] : 1) * 10 + (ones ? DIGITS[ones] : 0);
}
const N = `(\\d+|[一二两兩三四五六七八九]?十[一二三四五六七八九]?|[일이삼사오육칠팔구]?십[일이삼사오육칠팔구]?|${Object.keys(ENGLISH).join('|')}|[一二两兩三四五六七八九])`;
const UNIT = '\\s*(?:%|个?百分点|個?百分點|percent|points?|パーセント|ポイント|퍼센트|프로)?';
/** "Up by so much", not "up to so much". What counts something else than percent (点, 些, 格 …) is not read as a number. */
const BY = [
  ['up', `(?:增加|增大|提高|提升|调高|調高|调大|調大|升高|加大|大声|大聲|加|升|大|高)了?(?:百分之)?\\s*${N}(?![\\d点點些下格档檔级級声聲半倍个個])`],
  ['down', `(?:减少|減少|减小|減小|降低|调低|調低|调小|調小|小声|小聲|减|減|降|小|低)了?(?:百分之)?\\s*${N}(?![\\d点點些下格档檔级級声聲半倍个個])`],
  ['up', `\\b(?:up|raise|increase|louder|higher|boost)\\b(?: (?:the|it|volume|sound))*(?: by)? ${N}\\b`], ['down', `\\b(?:down|lower|decrease|reduce|quieter|softer)\\b(?: (?:the|it|volume|sound))*(?: by)? ${N}\\b`],
  ['up', `\\b${N}${UNIT} (?:louder|higher|up)\\b`], ['down', `\\b${N}${UNIT} (?:quieter|softer|lower|down)\\b`],
  ['up', `${N}${UNIT}(?:だけ|ほど|くらい|ぐらい|만큼|정도)?\\s*(?:더\\s*)?(?:上げ|大きく|アップ|올려|올리|높여|높이|키워|키우|크게)`], ['down', `${N}${UNIT}(?:だけ|ほど|くらい|ぐらい|만큼|정도)?\\s*(?:더\\s*)?(?:下げ|小さく|ダウン|내려|내리|낮춰|낮추|줄여|줄이|작게)`],
].map(([way, pattern]) => [way, new RegExp(pattern, 'u')]);

/** What was said about the volume: which way it may go, and by how much. Undefined says that it is not about this, or not clear. */
function wayOf(said) {
  const text = said.normalize('NFKC').toLowerCase().replaceAll('’', "'");
  const ways = new Set();
  // First what has a "not" in it and means something to be done.
  let rest = text;
  const take = (pattern, ...all) => { const left = rest.replace(pattern, ' '); if (left !== rest) { rest = left; for (const way of all) ways.add(way); } };
  take(/(取消|解除|关闭|關閉|关掉|不要|别|別)静音|(取消|解除|不要)靜音|\b(unmute|turn (the )?(sound|volume) (back )?on)\b|(恢复|打开|打開|开)(声音|聲音)|ミュートを?(解除|やめ)|음소거\s?(해제|취소|풀)/gu, 'unmute');
  take(/听不(清|见|到)|聽不(清|見|到)|(声音|聲音|音量|也|有点)?太(小|轻|輕)|\b(can'?t hear|too (quiet|low|soft))\b|聞こえな|聞こえませ|聞こえづら|안\s?들려|너무\s?(작|조용)/gu, 'up');
  take(/[别別不]要?(这么|这样|那么|那样|太|這麼|那麼)(小声|小聲|轻|輕)/gu, 'up');
  take(/[别別不]要?(这么|这样|那么|那样|太|這麼|那麼)(大声|大聲|响|響|吵)|太(大|响|響|吵|高)|吵死|\btoo loud\b|うるさ|시끄/gu, 'down', 'mute');
  take(/[别別不]要?(出声|出聲|吵|说话|說話)|(关|關)(掉|闭|閉|了)?(声音|聲音)|(声音|聲音)(给我)?(关|關)|\bturn off (the )?(sound|volume)\b|\bsilence\b/gu, 'mute');
  if (NOT.test(rest)) return ways.size ? undefined : { ways };
  take(/大声|大聲|大一?[点點些]|更大|再大|开大|開大|放大|拧大|响一?[点點些]|響一?[點些]|调大|調大|加大|增大|调高|調高|高一?[点點些]|提高|提升|升高|增强|增強|\b(louder|up|raise|increase|higher|boost)\b|大きく|大きめ|上げ|アップ|크게|키워|키우|높여|높이|올려|올리/gu, 'up');
  take(/小声|小聲|小一?[点點些]|更小|再小|开小|開小|拧小|轻一?[点點些]|輕一?[點些]|调小|調小|减小|減小|调低|調低|低一?[点點些]|降低|减弱|減弱|\b(quieter|softer|down|lower|decrease|reduce)\b|小さく|小さめ|下げ|ダウン|작게|줄여|줄이|낮춰|낮추|내려|내리/gu, 'down');
  take(/安静|安靜|\bquiet\b|静かに|조용/gu, 'down', 'mute');
  take(/静音|靜音|\bmute\b|ミュート|消音|음소거|무음/gu, 'mute');
  const by = BY.map(([way, pattern]) => [way, numberOf(pattern.exec(text)?.[1] ?? '')]).find(([, much]) => much !== undefined);
  // "Add 10" alone may be about anything.
  const bare = Boolean(by) && !ways.size;
  if (by) ways.add(by[0]);
  const numbers = text.match(/\d+/g)?.map(Number) ?? [];
  const value = numbers.length > 0 || /[零〇二两兩三四五六七八九十百半]|一百|百分之|最大|最小|最高|最低|\b(max(imum)?|min(imum)?|full|half|percent|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\b|절반|최대|최소|[일이삼사오육칠팔구]?십|백/u.test(text);
  return { ways, numbers, value, by: by?.[1], bare };
}
const ABOUT_VOLUME = /音量|声音|聲音|\b(volume|sound)\b|ボリューム|音を|音が|볼륨|소리/iu;
/** "A bit more" is about what was said before it. */
const MORE = /^(再|还要|還要|more|again|もう|もっと|더|조금 더)/iu;

const no = (status, say, more) => ({ output: { status, done: false, say }, ...more });
const yes = (say, did) => ({ output: { status: 'done', done: true, say }, did: { ...did, ok: true } });
/** It was wanted, and is not any more: nothing is told of it. */
class Gone extends Error {}
const HAND_OVER = '没有做。这件事请调用 delegate_task 交给主模型。';
const NOT_NOW = '没有做：用户说的是晚一点再做，不是现在，这里不能定时。告诉用户还没有做，到时候再说一声就行；用户要的是现在做，就请用户再说一遍。';

export class QuickActions {
  /** @param host - `run(program, args)`, `lookup(host)` (its addresses), `ending(last)` (whether there are names that end so), `lookupMs`, all optional. */
  constructor({ run = runProgram, lookup = async (host) => (await dns.lookup(host, { all: true })).map(({ address }) => address), ending = async (last) => (await dns.resolveNs(last)).length > 0, lookupMs = LOOKUP_MS } = {}) { Object.assign(this, { run, lookup, ending, lookupMs }); }

  /** The list is read once and again when a name is not in it: something may have been installed since. */
  async list(again = false, run = this.run) {
    if (!again && this.apps) return this.apps;
    const { code, stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', LIST]);
    if (code !== 0) throw new Error('the list of applications could not be read');
    this.apps = JSON.parse(stdout).filter(({ path, id, names }) => typeof path === 'string' && /^\/.+\.app$/.test(path) && typeof id === 'string' && Array.isArray(names) && names.length);
    return this.apps;
  }

  /**
   * @param args - from the voice model.
   * @param heard - what the user said, this sentence last.
   * @param still - whether it is still wanted: looked at right before each program that is started and before a name is looked up.
   * @returns `{ output, did }`: the answer to the voice model, and what there is to show; `gone` when it was not wanted any more.
   */
  async act(name, args, heard, still = () => true) {
    const given = args && typeof args === 'object' ? args : {};
    const wanted = (work) => (...all) => { if (!still()) throw new Gone(); return work(...all); };
    const go = { run: wanted((...all) => this.run(...all)), lookup: wanted((host) => this.lookup(host)), ending: wanted((last) => this.ending(last)) };
    try {
      if (name === 'open_app') return await this.app(given, heard, go);
      if (name === 'open_website') return await this.website(given, heard, go);
      if (name === 'set_volume') return await this.volume(given, heard, go);
    } catch (error) {
      if (error instanceof Gone) return { ...no('not_done', '没有做：用户已经不需要了。'), gone: true };
      /* anything else is said as a failure */
    }
    return no('failed', '没有做成，请如实告诉用户。', { did: { kind: { open_app: 'app', open_website: 'site' }[name] ?? 'volume', ok: false, why: 'failed' } });
  }

  async app({ name }, heard, { run }) {
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[/\\\n]|\.\./.test(name)) return no('not_done', '没有听清是哪个应用，什么都没有打开。请用户再说一遍。');
    const now = heard.at(-1) ?? '';
    // Asked for in this sentence, whose "it" may be from before; or this one answers which was meant.
    const source = says('open', now) ? heard.join(' ') : says('open', heard.at(-2) ?? '') && !NOT.test(now) ? now : '';
    if (!source) return no('not_done', HAND_OVER);
    if (later(says('open', now) ? now : `${heard.at(-2)}，${now}`)) return no('not_done', NOT_NOW);
    const asked = name.trim();
    let found = findApp(await this.list(false, run), asked);
    if (!found.app && !found.near) found = findApp(await this.list(true, run), asked);
    const said = (one) => (/^[a-z\d]{1,3}$/.test(one) ? saysWord(source, one) : sound(source).includes(one));
    const did = { kind: 'app', name: asked };
    if (!found.app && !found.near) return said(sound(asked)) ? no('no_such_app', `这台电脑上没有找到叫“${asked}”的应用，没有打开。告诉用户没找到，请用户说准确的名字。`, { did: { ...did, ok: false, why: 'unknown' } }) : no('not_done', HAND_OVER);
    if (found.near) {
      // Two of one name go by what their files are called. Their identifiers and places stay here.
      const own = (app) => app.names[1] ?? app.names[0];
      const names = [...new Set(found.near.map((app) => (found.near.some((other) => other !== app && own(other) === own(app)) ? app.path.replace(/^.*\/|\.app$/g, '') : own(app))))];
      if (names.length < 2 && found.near.length > 1) return no('which_one', `没有打开。有 ${found.near.length} 个应用都叫“${names[0]}”，分不清是哪一个。请用户自己在电脑上打开。`, { did: { ...did, ok: false, why: 'which' } });
      return no('which_one', `没有打开。名字没有完全对上，相近的有：${names.join('、')}。问用户是哪一个，不要自己选。`, { did: { ...did, ok: false, why: 'which' } });
    }
    const { app } = found;
    // The voice model may only pass on a name the user said.
    if (!namesOf(app).some(said)) return no('not_done', HAND_OVER);
    const shown = app.names[1] ?? app.names[0];
    did.name = shown;
    // Downloaded and never opened: macOS would put its own question about it to the user.
    const mark = await run('/usr/bin/xattr', ['-p', 'com.apple.quarantine', app.path]);
    if (mark.code === 0 && !(parseInt(mark.stdout, 16) & 0x40)) return no('never_opened', `没有打开。“${shown}”是下载来的，还没有打开过，系统会先问用户。请用户自己打开一次，以后就可以用语音打开。`, { did: { ...did, ok: false, why: 'first' } });
    const { code } = await run('/usr/bin/open', ['-a', app.path]);
    return code === 0 ? yes(`已经打开“${shown}”。`, did) : no('failed', `没有打开“${shown}”，系统报告失败。请如实告诉用户。`, { did: { ...did, ok: false, why: 'failed' } });
  }

  async website({ address, search, engine }, heard, { run, lookup, ending }) {
    const now = heard.at(-1) ?? '';
    if (typeof search === 'string' && search.trim()) {
      const base = Object.hasOwn(ENGINES, engine ?? 'bing') ? ENGINES[engine ?? 'bing'] : undefined;
      if (address || !base) return no('not_done', HAND_OVER);
      const before = heard.at(-2) ?? '';
      const source = says('search', now) ? now : PICK.test(sound(now)) && says('search', before) ? before : '';
      if (!source) return no('not_done', HAND_OVER);
      // A search leaves this computer: it holds a piece of this sentence, and nothing the voice model adds.
      const words = search.length <= 200 ? saidPiece(source, search) : undefined;
      if (!words) return no('not_done', '没有搜索。搜索词和用户这句话对不上：只能是其中连续的一段原话，不能添加、跳过或改写。这句话不能再搜一次。现在调用 delegate_task，把用户的原话交给主模型；或者请用户只说要搜的词，再说一遍。');
      // "Tomorrow's weather" is what they search for; "tomorrow, search for the weather" is not now.
      if (later(source.normalize('NFKC').replace(words, ' … ')) || (source !== now && later(now))) return no('not_done', NOT_NOW);
      return this.browse(run, `${base}${encodeURIComponent(words)}`, { kind: 'search', name: words }, `已经在浏览器里搜索“${words}”。你看不到结果，不要编造结果。`);
    }
    if (!says('open', now) && !(says('open', heard.at(-2) ?? '') && !NOT.test(now))) return no('not_done', HAND_OVER);
    if (later(says('open', now) ? now : `${heard.at(-2)}，${now}`)) return no('not_done', NOT_NOW);
    const page = frontPage(address);
    const refused = no('not_done', '没有打开。这里只能打开公开网站的首页。其他地址请调用 delegate_task 交给主模型。', { did: { kind: 'site', name: String(address ?? '').slice(0, 80), ok: false, why: 'address' } });
    if (!page) return refused;
    const { hostname } = new URL(page);
    if (!saysSite(now, hostname)) return no('not_done', '没有打开：这个网址和用户这句话对不上。请调用 delegate_task 把用户的原话交给主模型。');
    const did = { kind: 'site', name: hostname };
    const last = hostname.split('.').at(-1);
    // Misheard, "github.con" may be somebody's trap one day. Not known is no.
    if (!(knownEnding(hostname) ?? await this.soon(ending(last), false))) return no('not_done', `没有打开：不能确认“.${last}”是真实的域名后缀，可能听错了。问用户网址是什么，不要自己猜，也不要换一个后缀再试。`, { did: { ...did, ok: false, why: 'ending' } });
    const addresses = await this.soon(lookup(hostname), []); // without an answer the browser says so itself
    if (!addresses) return no('failed', `没有打开 ${hostname}：查这个网站的地址太久没有结果，可能是网络问题。请如实告诉用户。`, { did: { ...did, ok: false, why: 'slow' } });
    if (addresses.some(isPrivate)) return { ...refused, did: { ...did, ok: false, why: 'address' } };
    return this.browse(run, page, did, `已经在浏览器里打开 ${hostname} 的首页。你看不到页面内容。`);
  }

  /** What a look-up answers; `failed` when it fails, and undefined when it takes too long. */
  async soon(looking, failed) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, this.lookupMs); });
    try { return await Promise.race([Promise.resolve(looking).catch((error) => { if (error instanceof Gone) throw error; return failed; }), late]); } finally { clearTimeout(timer); }
  }

  async browse(run, url, did, say) {
    const { code } = await run('/usr/bin/open', [url]);
    return code === 0 ? yes(say, did) : no('failed', '浏览器没有打开，系统报告失败。请如实告诉用户。', { did: { ...did, ok: false, why: 'failed' } });
  }

  async sound(run, wanted) {
    const { code, stdout } = await run('/usr/bin/osascript', ['-e', VOLUME, String(wanted)]);
    const [, level, muted] = /^(\d+) (true|false)\s*$/.exec(stdout) ?? [];
    return code === 0 && level !== undefined ? { level: Number(level), muted: muted === 'true' } : undefined;
  }

  async volume({ action, level }, heard, { run }) {
    const now = heard.at(-1) ?? '';
    let said = wayOf(now);
    if (said && !said.ways.size && !said.value && MORE.test(now.trim())) said = wayOf(heard.at(-2) ?? '');
    const about = said?.bare ? ABOUT_VOLUME.test(`${heard.at(-2) ?? ''} ${now}`) || wayOf(heard.at(-2) ?? '')?.ways.size : said?.ways.size || ABOUT_VOLUME.test(now);
    if (!about) return no('not_done', HAND_OVER);
    if (later(now)) return no('not_done', NOT_NOW);
    const unclear = no('not_done', '没有听清要怎么调，音量没有变。请用户再说一遍。');
    if (!['up', 'down', 'set', 'mute', 'unmute'].includes(action) || (action === 'set' && !(Number.isFinite(level) && level >= 0 && level <= 100))) return unclear;
    const { ways, value, by, numbers = [] } = said ?? { ways: new Set() };
    // Both ways, or a way they did not say.
    if (ways.has('up') && ways.has('down')) return unclear;
    // "Up by 20" is what they said, whether the voice model took it for a step or for a value.
    const way = by !== undefined && ['up', 'down', 'set'].includes(action) ? [...ways].find((one) => one === 'up' || one === 'down') : undefined;
    if (way ? action !== 'set' && action !== way : action === 'set' ? !(value || ways.has('up') || ways.has('down')) || (numbers.length && !numbers.includes(Math.round(level))) : !ways.has(action)) return unclear;
    const before = await this.sound(run, 'read');
    const did = { kind: 'volume', ok: false, why: 'device' };
    const stuck = no('failed', '音量没有调成：现在的播放设备不支持在电脑上调音量，请用户在设备上调。', { did });
    if (!before) return stuck;
    const goal = action === 'set' && !way ? Math.round(level) : Math.min(100, Math.max(0, before.level + ((way ?? action) === 'up' ? 1 : -1) * (by ?? STEP)));
    if (action === 'set' && !way && ((ways.has('up') && goal < before.level && !before.muted) || (ways.has('down') && goal > before.level))) return unclear;
    // Setting a value would turn the sound on again; quieter than silent there is nothing.
    if (before.muted && ways.has('down') && (action === 'down' || action === 'set')) return yes('现在是静音，保持静音，没有再调。', { kind: 'volume', level: before.level, muted: true });
    const after = await this.sound(run, action === 'mute' || action === 'unmute' ? action : goal);
    // As it is now, not as it was told to be.
    const right = after && (action === 'mute' ? after.muted : action === 'unmute' ? !after.muted : Math.abs(after.level - goal) <= 3);
    if (!right) return stuck;
    return yes(after.muted ? '已经静音。' : `音量现在是 ${after.level}%。`, { kind: 'volume', level: after.level, muted: after.muted });
  }
}
