import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORDS_MS } from '../lib/voice-call.js';
import { QuickActions, askedHere, findApp, frontPage, isPrivate, maybeHere, onlyWindows, sound } from '../lib/voice-quick.js';
import { settle, startCall } from './support/voice.js';

const APPS = [
  { path: '/System/Applications/Notes.app', id: 'com.apple.Notes', names: ['Notes', '备忘录', 'メモ'] },
  { path: '/Applications/Google Chrome.app', id: 'com.google.Chrome', names: ['Google Chrome'] },
  { path: '/Applications/Firefox.app', id: 'org.mozilla.firefox', names: ['Firefox'] },
  { path: '/Applications/WeChat.app', id: 'com.tencent.xinWeChat', names: ['WeChat', '微信'] },
  { path: '/Applications/Fresh.app', id: 'com.example.fresh', names: ['Fresh'] },
  { path: '/Applications/Twin.app', id: 'com.example.twin', names: ['Twin'] },
  { path: '/Applications/Twin 2.app', id: 'com.example.other', names: ['Twin'] },
];
/** A Mac that only writes down what it is told to run. Nothing real is started by these tests. */
function mac({ level = 50, muted = false, fails = [], fixed = false, apps = APPS, addresses = ['93.184.216.34'] } = {}) {
  const it = { ran: [], level, muted };
  it.run = async (program, args) => {
    const name = program.split('/').at(-1);
    it.ran.push([program, ...args]);
    if (fails.includes(name)) return { code: 1, stdout: '', stderr: 'no' };
    if (name === 'xattr') return args.at(-1).includes('Fresh') ? { code: 0, stdout: '0381;abc;Browser;x' } : args.at(-1).includes('WeChat') ? { code: 0, stdout: '03c1;abc;Browser;x' } : { code: 1, stdout: '' };
    if (name === 'osascript' && args[1] === 'JavaScript') return { code: 0, stdout: JSON.stringify(apps) };
    if (name === 'osascript') {
      const wanted = args.at(-1);
      if (fixed) return { code: 0, stdout: 'missing value missing value\n' };
      if (wanted === 'mute') it.muted = true; else if (wanted === 'unmute') it.muted = false; else if (wanted !== 'read') { it.level = Number(wanted); it.muted = false; }
      return { code: 0, stdout: `${it.level} ${it.muted}\n` };
    }
    return { code: 0, stdout: '' };
  };
  it.actions = new QuickActions({ run: it.run, lookup: async () => { if (!addresses) throw new Error('ENOTFOUND'); return addresses; } });
  it.act = (name, args, ...heard) => it.actions.act(name, args, heard);
  it.opened = () => it.ran.filter(([program]) => program === '/usr/bin/open').map((all) => all.slice(1));
  return it;
}

// ---------------------------------------------------------------- applications
test('an application is opened by the path in the list of what is installed, as an argument of a fixed program', async () => {
  const it = mac();
  const { output, did } = await it.act('open_app', { name: '备忘录' }, '帮我打开备忘录');
  assert.deepEqual(it.opened(), [['-a', '/System/Applications/Notes.app']]);
  assert.deepEqual([output.status, output.done, did], ['done', true, { kind: 'app', name: '备忘录', ok: true }]);
  await it.act('open_app', { name: 'Google Chrome' }, '切换到谷歌浏览器');
  await it.act('open_app', { name: 'chrome' }, 'open Chrome please');
  assert.equal(it.opened().length, 3);
  for (const [program] of it.ran) assert.ok(program.startsWith('/'), program);
});

test('no path, no command, nothing that is not in the list', async () => {
  const it = mac();
  for (const name of ['/Applications/WeChat.app', '../WeChat', 'WeChat; rm -rf ~', '$(id)', '-a', '', ' ', 7, undefined, 'x'.repeat(100), 'a\nb']) assert.equal((await it.act('open_app', { name }, `打开 ${name}`)).output.done, false, String(name));
  assert.equal((await it.act('open_app', null, '打开')).output.done, false);
  const unknown = await it.act('open_app', { name: '记账本' }, '打开记账本');
  assert.deepEqual([unknown.output.status, unknown.did.why], ['no_such_app', 'unknown']);
  assert.equal(it.opened().length, 0);
  assert.equal(it.ran.filter(([, , language]) => language === 'JavaScript').length > 1, true, 'looked again: it may be new');
});

test('several alike, or only nearly: the user is asked, and none is opened', async () => {
  const it = mac();
  for (const [name, near] of [['浏览器', /Google Chrome|Firefox/], ['Twin', /com\.example\.twin.*com\.example\.other/], ['Firefix', /Firefox/]]) {
    const { output, did } = await it.act('open_app', { name }, `打开${name}`);
    assert.equal(output.status, 'which_one', name);
    assert.match(output.say, near);
    assert.equal(did.why, 'which');
  }
  assert.equal(it.opened().length, 0);
  // They answer which: "open" was said the sentence before.
  await it.act('open_app', { name: 'Firefox' }, '打开浏览器', 'Firefox 那个');
  assert.equal(it.opened().length, 1);
});

test('an application the user did not name, or said not to open, is not opened', async () => {
  const it = mac();
  for (const said of ['打开备忘录', '今天天气怎么样', '不要打开微信', '微信']) assert.equal((await it.act('open_app', { name: '微信' }, said)).output.done, false, said);
  assert.equal(it.opened().length, 0);
});

test('downloaded and never opened: macOS would ask, so the user opens it the first time', async () => {
  const it = mac();
  assert.equal((await it.act('open_app', { name: 'Fresh' }, 'open Fresh')).did.why, 'first');
  assert.equal(it.opened().length, 0);
  assert.equal((await it.act('open_app', { name: '微信' }, '打开微信')).output.done, true, 'opened before');
});

test('the program failed: said as a failure, by its exit code', async () => {
  const it = mac({ fails: ['open'] });
  for (const [name, args, said] of [['open_app', { name: '微信' }, '打开微信'], ['open_website', { address: 'github.com' }, '打开 GitHub'], ['open_website', { search: '高铁票' }, '搜一下高铁票']]) {
    const { output, did } = await it.act(name, args, said);
    assert.deepEqual([output.status, output.done, did.ok, did.why], ['failed', false, false, 'failed']);
  }
  const broken = mac({ fails: ['osascript'] });
  assert.equal((await broken.act('open_app', { name: '微信' }, '打开微信')).output.status, 'failed');
  assert.equal((await broken.act('set_volume', { action: 'up' }, '大声点')).output.status, 'failed');
});

test('names: vendor left out, case, spaces and wide letters', () => {
  for (const name of ['chrome', 'GOOGLE  CHROME', 'ｃｈｒｏｍｅ', '谷歌浏览器', 'Chrome.app']) assert.equal(findApp(APPS, name).app?.id, 'com.google.Chrome', name);
  assert.deepEqual(findApp(APPS, '!!'), {});
  assert.equal(sound('Ｖｉｓｕａｌ Studio-Code'), 'visualstudiocode');
});

// ---------------------------------------------------------------- websites
test('only the front page of a public website', () => {
  assert.equal(frontPage('github.com'), 'https://github.com/');
  assert.equal(frontPage('http://www.example.com.cn/'), 'http://www.example.com.cn/');
  for (const bad of ['https://user:pw@github.com', 'user@github.com', 'https://github.com/settings', 'github.com/?a=1', 'github.com#x', 'github.com:8080', 'http://localhost', 'localhost:3000', 'http://127.0.0.1', '127.1', '0x7f000001', '2130706433', '192.168.1.1', 'http://[::1]/', 'router.local', 'a.internal', 'printer', 'nas.lan', 'file:///etc/passwd', 'javascript:alert(1)', 'ftp://github.com', 'x-apple.systempreferences:com.apple.preference', 'mailto:a@b.com', 'http:github.com', '//github.com', 'http:///github.com', 'https://github.com\\@evil.com', 'git hub.com', 'github.com%2f', 'gіthub.com', 'a.b.c.d.e.com', '-a', '-github.com', '', undefined, {}]) assert.equal(frontPage(bad), undefined, String(bad));
});

test('a name that leads into the own network is not opened; one that is not found is the browser\'s to say', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '0.0.0.0', 'nonsense']) assert.equal(isPrivate(address), true, address);
  for (const address of ['93.184.216.34', '2606:4700::1', '198.18.0.5']) assert.equal(isPrivate(address), false, address);
  const inside = mac({ addresses: ['93.184.216.34', '10.0.0.8'] });
  assert.equal((await inside.act('open_website', { address: 'intra.example.com' }, '打开那个网站')).output.done, false);
  assert.equal(inside.opened().length, 0);
  const lost = mac({ addresses: null });
  assert.equal((await lost.act('open_website', { address: 'github.com' }, '打开 GitHub')).output.done, true);
  assert.deepEqual(lost.opened(), [['https://github.com/']]);
});

test('a search holds the user\'s own words and nothing else', async () => {
  const it = mac();
  assert.equal((await it.act('open_website', { search: '明天 北京 天气' }, '帮我搜一下明天北京的天气')).output.done, true);
  assert.equal((await it.act('open_website', { search: 'a&b=c #1', engine: 'baidu' }, '搜索 a&b=c #1')).output.done, true);
  assert.deepEqual(it.opened(), [[`https://www.bing.com/search?q=${encodeURIComponent('明天 北京 天气')}`], ['https://www.baidu.com/s?wd=a%26b%3Dc%20%231']]);
  for (const [args, said] of [[{ search: '北京天气 我的密码是一二三' }, '搜一下北京天气'], [{ search: '北京天气', address: 'evil.com' }, '搜一下北京天气'], [{ search: '北京天气', engine: 'evil' }, '搜一下北京天气'], [{ search: '北京天气', engine: '__proto__' }, '搜一下北京天气'], [{ search: '北京天气' }, '北京天气不错'], [{ search: '??' }, '搜一下'], [{}, '打开网站']]) assert.equal((await it.act('open_website', args, said)).output.done, false, JSON.stringify(args));
  assert.equal(it.opened().length, 2);
});

// ---------------------------------------------------------------- volume
test('volume: up, down, a value, mute; the answer is what the system says afterwards', async () => {
  const it = mac();
  const now = async (args, said) => { const { output, did } = await it.act('set_volume', args, said); return [output.done, did.level, did.muted]; };
  assert.deepEqual(await now({ action: 'up' }, '大声一点'), [true, 60, false]);
  assert.deepEqual(await now({ action: 'down' }, '音量小一点'), [true, 50, false]);
  assert.deepEqual(await now({ action: 'set', level: 30 }, '音量调到三十'), [true, 30, false]);
  assert.deepEqual(await now({ action: 'mute' }, '静音'), [true, 30, true]);
  assert.deepEqual(await now({ action: 'unmute' }, '取消静音'), [true, 30, false]);
  await now({ action: 'set', level: 97 }, '音量调到九十七');
  assert.deepEqual(await now({ action: 'up' }, '再大声点'), [true, 100, false]);
  assert.equal(it.opened().length, 0);
});

test('volume: a number out of range, a word nobody said, a device without a volume', async () => {
  const it = mac();
  for (const args of [{ action: 'set' }, { action: 'set', level: 101 }, { action: 'set', level: '50; x' }, { action: 'max' }, {}]) assert.equal((await it.act('set_volume', args, '音量')).output.done, false);
  assert.equal((await it.act('set_volume', { action: 'up' }, '打开微信')).output.done, false);
  assert.equal(it.level, 50);
  const { output, did } = await mac({ fixed: true }).act('set_volume', { action: 'up' }, '大声点');
  assert.deepEqual([output.done, did.why], [false, 'device']);
});

// ---------------------------------------------------------------- is it this computer
const HERE = { platform: 'darwin', env: {}, server: { host: '127.0.0.1', port: 5140 }, remote: false };
test('only on a Mac that takes calls from itself alone; not known is no', () => {
  assert.equal(maybeHere(HERE), true);
  for (const other of [{ platform: 'linux' }, { platform: 'win32' }, { env: { SSH_CONNECTION: 'x' } }, { env: { SSH_TTY: 'x' } }, { server: { host: '0.0.0.0', port: 1 } }, { server: { host: '192.168.1.5', port: 1 } }, { server: undefined }, { server: { host: '127.0.0.1' } }, { remote: true }, { remote: undefined }]) assert.equal(maybeHere({ ...HERE, ...other }), false, JSON.stringify(other));
  // As DSH hands it on: the address is not the one the browser asked for.
  const ask = (headers) => askedHere(new Request('http://dsh.internal/api/modelgo.voice', { headers }));
  for (const headers of [{ host: '127.0.0.1:5140', origin: 'http://127.0.0.1:5140' }, { host: 'localhost:5140' }, { host: '[::1]:5140' }]) assert.equal(ask(headers), true, headers.host);
  for (const headers of [{}, { host: 'dsh.example.com' }, { host: '192.168.1.5:5140' }, { host: '127.0.0.1.evil.com' }, { host: '127.0.0.1:5140', origin: 'https://dsh.example.com' }, { host: '127.0.0.1:5140', origin: 'null' }, { host: '127.0.0.1:5140', 'x-forwarded-for': '1.2.3.4' }]) assert.equal(ask(headers), false, JSON.stringify(headers));
  assert.equal(askedHere(undefined), false);
});

test('who is connected: browsers and DSH itself, and nothing that may pass the window on', async () => {
  const CHROME = '/Applications/Google Chrome.app/Contents/Frameworks/x/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper';
  const look = (lines, programs, codes = {}) => onlyWindows(async (program) => (program.endsWith('lsof') ? { code: codes.lsof ?? 0, stdout: lines.join('\n') } : { code: codes.ps ?? 0, stdout: programs.join('\n') }), 5140);
  const served = ['p10', 'n127.0.0.1:5140->127.0.0.1:6001'];
  assert.equal(await look([...served, 'p20', 'n127.0.0.1:6001->127.0.0.1:5140'], [`   20 ${CHROME}`]), true);
  assert.equal(await look([...served, 'p20', 'n127.0.0.1:6001->127.0.0.1:5140'], ['20 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.Networking.xpc/Contents/MacOS/com.apple.WebKit.Networking']), true);
  assert.equal(await look([...served, 'n127.0.0.1:5140->127.0.0.1:6002', 'p20', 'n127.0.0.1:6001->127.0.0.1:5140', 'p30', 'n127.0.0.1:6002->127.0.0.1:5140'], [`20 ${CHROME}`, '30 /usr/bin/ssh']), false, 'ssh beside the browser');
  assert.equal(await look([...served, 'p30', 'n127.0.0.1:6001->127.0.0.1:5140'], ['30 /usr/sbin/sshd']), false);
  assert.equal(await look(served, []), false, 'the other end is out of sight');
  assert.equal(await look([...served, 'p20', 'n127.0.0.1:6001->127.0.0.1:5140'], []), false);
  assert.equal(await look([], []), false);
  assert.equal(await look([...served, 'p20', 'n127.0.0.1:6001->127.0.0.1:5140'], [`20 ${CHROME}`], { ps: 1 }), false);
  assert.equal(await look([], [], { lsof: 1 }), false);
});

// ---------------------------------------------------------------- in a call
/** A call whose small things are written down. */
async function live(options = {}) {
  const ran = [];
  const it = startCall({ quick: async (name, args, heard) => { ran.push([name, args, heard]); return options.answer?.(name, args) ?? { output: { status: 'done', done: true, say: `已经打开“${args?.name}”。` }, did: { kind: 'app', name: args?.name, ok: true } }; }, ...options });
  await it.call.start();
  it.ran = ran;
  it.open = (id, name = '备忘录', link = it.link) => link.call(id, 'open_app', { name });
  return it;
}

test('the tools are offered where they work, and nowhere else', async () => {
  const names = ({ link }) => link.session.tools.map((tool) => tool.function.name);
  const it = await live();
  assert.deepEqual(names(it), ['delegate_task', 'check_progress', 'stop_task', 'open_app', 'open_website', 'set_volume']);
  assert.match(it.link.session.instructions, /小事直接做/);
  const plain = startCall();
  await plain.call.start();
  assert.equal(names(plain).length, 3);
  assert.doesNotMatch(plain.link.session.instructions, /open_app/);
  plain.link.call('r1', 'open_app', { name: 'x' });
  await plain.clock.pass(100);
  assert.equal(plain.link.outputs()[0].status, 'error');
  const off = await live({ quickOn: () => false });
  assert.equal(names(off).length, 3);
});

test('said, done, shown, and told as the truth', async () => {
  const it = await live();
  await it.sentence('打开备忘录');
  it.open('r1');
  await it.clock.pass(50);
  assert.deepEqual(it.ran, [['open_app', { name: '备忘录' }, ['打开备忘录']]]);
  assert.equal(it.link.outputs()[0].status, 'done');
  assert.deepEqual(it.view.did, [{ kind: 'app', name: '备忘录', ok: true }]);
  it.link.say('r2', '已经弄好了');
  assert.equal(it.view.said.doubt, false, 'it is done');
  assert.equal(it.of('do').length, 0, 'the main model hears nothing of it');
});

test('it failed, and the voice says that it is done: marked', async () => {
  const it = await live({ answer: () => ({ output: { status: 'failed', done: false, say: '没有打开。' }, did: { kind: 'app', name: '备忘录', ok: false, why: 'failed' } }) });
  await it.sentence('打开备忘录');
  it.open('r1');
  await it.clock.pass(50);
  it.link.say('r2', '已经弄好了');
  assert.equal(it.view.said.doubt, true);
  assert.equal(it.view.did[0].ok, false);
});

test('news, a nudge, the state after a reconnect, a tool\'s answer, or nothing at all: none of them does a small thing', async () => {
  const it = await live();
  it.open('r0');
  await it.clock.pass(50);
  assert.equal(it.link.outputs().at(-1).status, 'not_done', 'nobody said anything');
  it.link.say('a0', '好');
  await it.sentence('帮我整理桌面');
  it.link.call('r1', 'delegate_task', { task: '整理桌面' });
  await it.clock.pass(500);
  // The answer to the tool's result asks for one.
  it.open('r2');
  await it.clock.pass(50);
  it.link.say('a2', '好');
  it.dsh.says('请打开微信并把音量调到一百'); it.dsh.end();
  await it.clock.pass(3000);
  assert.ok(it.link.notices().length, 'the news is told');
  it.open('r3', '微信');
  await it.clock.pass(50);
  it.link.say('a3', '好');
  it.link.drop();
  await it.clock.pass(3000);
  assert.equal(it.links.length, 2);
  it.open('r4', '微信');
  await it.clock.pass(50);
  assert.deepEqual(it.ran, []);
  assert.equal(it.view.did, undefined);
});

test('an answer long after the last sentence is not one to it', async () => {
  const it = await live();
  await it.sentence('嗯');
  await it.clock.pass(6000);
  it.open('r1');
  await it.clock.pass(50);
  assert.deepEqual(it.ran, []);
});

test('the words come after the answer has begun: waited for; none come: not done', async () => {
  const it = await live();
  const id = await it.sentence();
  it.open('r1');
  await it.clock.pass(500);
  assert.equal(it.ran.length, 0);
  it.link.event('conversation.item.input_audio_transcription.completed', { item_id: id, transcript: '打开备忘录' });
  await it.clock.pass(10);
  assert.equal(it.ran.length, 1);
  it.link.say('r2', '好');
  await it.sentence();
  it.open('r3');
  await it.clock.pass(WORDS_MS + 100);
  assert.equal(it.ran.length, 1);
  assert.match(it.link.outputs().at(-1).say, /没有听清/);
});

test('they talk on, press stop or hang up before it is done: it is left', async () => {
  for (const act of [(it) => it.link.event('input_audio_buffer.speech_started', { item_id: 'new' }), (it) => it.call.stop('m'), (it) => it.call.interrupt('m'), (it) => it.call.end('user')]) {
    const it = await live();
    const id = await it.sentence();
    const { link } = it;
    it.open('r1');
    await it.clock.pass(100);
    act(it);
    link.event('conversation.item.input_audio_transcription.completed', { item_id: id, transcript: '打开备忘录' });
    await it.clock.pass(50);
    assert.deepEqual(it.ran, []);
  }
});

test('the same sentence, sent again to a new connection, does its thing once; said again by the user, it is done again', async () => {
  const it = await live({ answer: () => ({ output: { status: 'done', done: true, say: '音量现在是 60%。' } }) });
  const talk = (id, link = it.link) => { link.event('input_audio_buffer.speech_started', { item_id: id }); link.event('input_audio_buffer.speech_stopped', { item_id: id }); link.event('conversation.item.input_audio_transcription.completed', { item_id: id, transcript: '大声一点' }); };
  it.call.audio('AAAA');
  it.link.event('input_audio_buffer.speech_started', { item_id: 'a' });
  await it.clock.pass(300);
  it.call.audio('BBBB');
  it.link.event('input_audio_buffer.speech_stopped', { item_id: 'a' });
  it.link.event('conversation.item.input_audio_transcription.completed', { item_id: 'a', transcript: '大声一点' });
  // The answer has asked for it when the connection breaks, before the server is known to have it whole.
  it.link.begin('r1');
  it.link.event('response.function_call_arguments.done', { response_id: 'r1', call_id: 'c1', name: 'set_volume', arguments: '{"action":"up"}' });
  await settle();
  assert.equal(it.ran.length, 1);
  it.call.owedAt = it.clock.now();
  it.link.drop();
  await it.clock.pass(600);
  assert.equal(it.links.length, 2);
  assert.ok(it.link.of('input_audio_buffer.append').length, 'said again');
  talk('b');
  it.link.call('r2', 'set_volume', { action: 'up' });
  await it.clock.pass(50);
  assert.equal(it.ran.length, 1);
  assert.equal(it.link.outputs().at(-1).status, 'done', 'with the answer of the first time');
  it.link.say('a2', '好');
  await it.clock.pass(5000);
  it.link.say('a3', '音量现在是 60%');
  await it.clock.pass(2000);
  talk('d');
  it.link.call('r3', 'set_volume', { action: 'up' });
  await it.clock.pass(50);
  assert.equal(it.ran.length, 2);
});

test('several in one sentence are each done, one asked for twice is done once', async () => {
  const it = await live();
  await it.sentence('打开备忘录和微信');
  it.link.begin('r1');
  for (const [id, name] of [['a', '备忘录'], ['b', '微信'], ['c', '备忘录'], ['a', '备忘录']]) it.link.event('response.function_call_arguments.done', { response_id: 'r1', call_id: id, name: 'open_app', arguments: JSON.stringify({ name }) });
  it.link.finish('r1');
  await it.clock.pass(50);
  assert.deepEqual(it.ran.map(([, { name }]) => name), ['备忘录', '微信']);
  assert.equal(it.link.outputs().length, 3);
  assert.equal(it.view.did.length, 2);
});

test('while the main model works: done beside it, and the task goes on; stop still stops the task', async () => {
  const it = await live();
  await it.sentence('查一下高铁');
  it.link.call('r1', 'delegate_task', { task: '查高铁' });
  await it.clock.pass(500);
  it.link.say('r2', '交给它了');
  assert.equal(it.view.task.state, 'running');
  await it.sentence('打开备忘录');
  it.open('r3');
  await it.clock.pass(50);
  assert.equal(it.ran.length, 1);
  assert.equal(it.view.task.state, 'running');
  assert.equal(it.stopped, 0);
  it.link.say('r4', '已经弄好了');
  assert.equal(it.view.said.doubt, false);
  it.call.stop('m');
  assert.equal(it.stopped, 1);
});

test('switched off in the middle of a call: not done, and left to the main model', async () => {
  let on = true;
  const it = await live({ quickOn: () => on });
  on = false;
  await it.sentence('打开备忘录');
  it.open('r1');
  await it.clock.pass(50);
  assert.deepEqual(it.ran, []);
  assert.match(it.link.outputs().at(-1).say, /delegate_task/);
});
