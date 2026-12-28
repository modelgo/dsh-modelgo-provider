import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHOWN, VoiceGate, readTree, readsOnly } from '../lib/voice-gate.js';
import { reachesFurther } from '../lib/voice-program.js';
import { noteFor } from '../lib/voice-words.js';
import { startPlugin } from './support/host.js';

const allow = async () => ({ kind: 'allow' });

/** A DSH with one conversation, a subagent of it, and a user who answers what `answers` says, in turn. */
function dsh({ answers = [], lang = 'zh', ask = true, host = {} } = {}) {
  const it = { asked: [], ids: 0, time: 0, logs: { s1: [], kid: [] } };
  const agents = new Map([['s1', { id: 's1', session: { id: 's1', header: {} } }], ['kid', { id: 'kid', session: { id: 'kid', header: { origin: 'subagent', parentSession: 's1' } } }]]);
  const has = {
    agent: (id) => agents.get(id), isRoot: (agent) => agent.session.header.origin !== 'subagent', lang: () => lang,
    ask: ask ? async (request) => {
      const [question] = request.questions;
      it.asked.push({ ...question, agent: request.agent.id, labels: question.options.map(({ label }) => label) });
      const answer = answers.shift();
      if (answer === undefined) throw new Error('nobody there');
      return { answers: [{ id: question.id, selected: [], ...(typeof answer === 'number' ? { selected: [question.options.at(answer).label] } : answer) }] };
    } : undefined, ...host,
  };
  it.gate = new VoiceGate(has);
  // DSH keeps the log; from 0.2.3 on it is read as `readEvents`, before that as `snapshotEvents`.
  agents.get('s1').session.readEvents = async () => [...it.logs.s1];
  agents.get('kid').session.snapshotEvents = () => [...it.logs.kid];
  /** DSH was started again, or the plugin loaded again: only the log is left. */
  it.restart = () => { it.gate = new VoiceGate(has); };
  it.agents = agents;
  it.log = (type, data, id = 's1') => { it.time += 10; const event = { type, time: it.time, data }; it.logs[id].push(event); it.gate.sessionEvent(agents.get(id).session, event); };
  it.turn = (rpcId, id = 's1', kind = 'user') => { it.log('turn/start', { turn: 1 }, id); if (rpcId) it.log('user/message', { source: { kind, rpcId } }, id); };
  it.voice = () => it.turn('modelgo-voice/c1/1');
  it.exec = (name, args, more = {}) => { it.ids += 1; return { name, arguments: args, callId: `t${it.ids}`, rootCallId: more.root ?? `t${it.ids}`, agent: agents.get(more.agent ?? 's1'), signal: more.signal ?? new AbortController().signal }; };
  it.run = async (name, args, more = {}) => (await it.gate.preExecute(it.exec(name, args, more), more.next ?? allow)).kind;
  return it;
}

test('without a click nothing with consequences runs for a voice task; what only reads is not asked about', async () => {
  const it = dsh({ answers: [0, -1] });
  it.voice();
  assert.equal(await it.run('read', { file_path: 'a' }), 'allow');
  assert.equal(await it.run('bash', { command: 'git status && ls | head -3' }), 'allow');
  assert.equal(it.asked.length, 0);
  assert.equal(await it.run('bash', { command: 'python3 make.py' }), 'allow');
  assert.match(it.asked[0].question, /运行这条命令/);
  assert.match(it.asked[0].detail, /python3 make\.py/);
  assert.equal(await it.run('bash', { command: 'python3 make.py' }), 'deny', 'once is once');
  assert.equal(it.asked.length, 2);
});

test('nobody to ask, no question service, or words instead of a choice: it does not run', async () => {
  for (const it of [dsh(), dsh({ ask: false })]) { it.voice(); assert.equal(await it.run('write', { file_path: 'a' }), 'deny'); }
  const it = dsh({ answers: [{ custom: '先等等' }] });
  it.voice();
  const denied = await it.gate.preExecute(it.exec('write', { file_path: 'a' }), allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /先等等/);
});

test('only voice tasks: what the user types is never asked about, before, after, or once they take over', async () => {
  const it = dsh({ answers: [0] });
  it.turn('web-1');
  assert.equal(await it.run('bash', { command: 'rm -rf x' }), 'allow');
  it.voice();
  assert.equal(await it.run('bash', { command: 'make' }), 'allow');
  assert.equal(it.asked.length, 1);
  it.turn('web-2');
  assert.equal(await it.run('bash', { command: 'rm -rf x' }), 'allow');
  assert.equal(it.asked.length, 1);
});

test('a task given into a turn under way, a turn DSH opens by itself afterwards, and a retry are asked about too', async () => {
  const it = dsh({ answers: [0, 0, 0] });
  it.turn('web-1');
  it.log('user/message', { source: { kind: 'user', rpcId: 'modelgo-voice/c1/2' } });
  await it.run('bash', { command: 'make' });
  it.log('user/message', { source: { kind: 'user', rpcId: 'web-3' } });
  it.log('turn/end', {}); it.turn();
  await it.run('bash', { command: 'make' });
  it.turn('web-4', 's1', 'retry');
  await it.run('bash', { command: 'make' });
  assert.equal(it.asked.length, 3);
});

test('"for this task" covers its kind in that turn, and what looks like deleting or sending is still asked', async () => {
  const it = dsh({ answers: [1, 0, 0] });
  it.voice();
  assert.deepEqual(it.asked, []);
  await it.run('bash', { command: 'make' });
  await it.run('bash', { command: 'make install' });
  assert.equal(it.asked.length, 1);
  await it.run('bash', { command: 'make clean && rm -r build' });
  assert.equal(it.asked.length, 2);
  assert.match(it.asked[1].detail, /发送、删除或付款/);
  it.voice();
  await it.run('bash', { command: 'make' });
  assert.equal(it.asked.length, 3, 'the next task starts anew');
});

test('a subagent of a voice task is asked about in the conversation the user sees', async () => {
  const it = dsh({ answers: [0, 0] });
  it.voice();
  it.turn(undefined, 'kid');
  assert.equal(await it.run('bash', { command: 'make' }, { agent: 'kid' }), 'allow');
  assert.equal(it.asked[0].agent, 's1');
  // The user goes on with something else; the subagent is still at the voice task.
  it.turn('web-9');
  await it.run('bash', { command: 'make' }, { agent: 'kid' });
  assert.equal(it.asked.length, 2);
});

test('what DSH or another plugin refuses or asks itself is left to them', async () => {
  const it = dsh();
  it.voice();
  assert.equal(await it.run('bash', { command: 'make' }, { next: async () => ({ kind: 'deny', reason: 'x' }) }), 'deny');
  assert.equal(await it.run('bash', { command: 'make' }, { next: async () => ({ kind: 'ask' }) }), 'ask');
  assert.equal(it.asked.length, 0);
});

test('stopped while the question is open: cancelled, whatever the answer', async () => {
  const stop = new AbortController();
  const it = dsh({ answers: [0] });
  it.voice();
  const running = it.run('bash', { command: 'make' }, { signal: stop.signal });
  stop.abort();
  assert.equal(await running, 'cancel');
});

test('the desktop: looking and typing are free, a press is not; the question names the button and the application', async () => {
  const it = dsh({ answers: [1, 0, 0, 0] });
  it.voice();
  const program = it.exec('cua_run_code', { code: 'const a = await cua.getApp("Mail"); await a.invoke("17")', description: 'Open the draft' });
  assert.equal((await it.gate.preExecute(program, allow)).kind, 'allow');
  const cua = (method, params) => it.run('cua', { method, params }, { root: program.callId });
  await cua('getApp', { selector: 'Mail' });
  it.gate.result({ name: 'cua', agent: program.agent }, { value: { appHandle: 'h1', name: 'Mail', running: true } });
  it.gate.result({ name: 'cua', agent: program.agent }, { value: { appHandle: 'h1', tree: 'AX scope=window offsets=UTF-16\n- AXWindow "Drafts"\n  - [17] AXButton "Open"\n  - [18] AXButton "Send"' } });
  await cua('typeText', { appHandle: 'h1', text: '王老师您好' });
  await cua('screenshot', { appHandle: 'h1' });
  assert.equal(it.asked.length, 0);
  await cua('invoke', { appHandle: 'h1', elementId: '17' });
  assert.match(it.asked[0].question, /“Mail”里点击/);
  assert.match(it.asked[0].detail, /AXButton "Open"[\s\S]*Open the draft/);
  await cua('click', { appHandle: 'h1', elementId: '17' });
  assert.equal(it.asked.length, 1, 'allowed in Mail for this task');
  await cua('click', { appHandle: 'h1', elementId: '18' });
  assert.match(it.asked[1].detail, /AXButton "Send"/);
  await cua('pressKey', { appHandle: 'h1', key: 'Return' });
  assert.equal(it.asked.length, 3);
  // Another application, and one whose name is not known: nothing carries over.
  await cua('click', { appHandle: 'h2', x: 3, y: 4 });
  assert.equal(it.asked.length, 4);
  assert.equal(it.asked[3].labels.length, 2, 'no "for this task" for an application nobody can name');
});

test('a program that reaches past the tools is asked about, and so is every one after it', async () => {
  const it = dsh({ answers: [0, 0] });
  it.turn('web-1');
  await it.run('run_code', { code: 'const fs = await import("node:fs")' });
  it.voice();
  assert.equal(await it.run('run_code', { code: 'fs.rmSync("x")' }), 'allow');
  assert.equal(it.asked.length, 1);
  const other = dsh();
  other.voice();
  assert.equal(await other.run('run_code', { code: 'await tools.read({ file_path: "a" })' }), 'allow');
});

test('a tool nobody here knows is asked about', async () => {
  const it = dsh({ answers: [1] });
  it.voice();
  await it.run('mcp__mail__send', { to: 'a@example.com' });
  await it.run('mcp__mail__send', { to: 'b@example.com' });
  assert.equal(it.asked.length, 2, 'sending: also after "for this task"');
});

test('commands that only read: those a main model runs most are not asked about', () => {
  for (const command of [
    'ls', 'ls -la', 'ls -la ~/Desktop', 'pwd', 'cat package.json', 'cat *.md', 'cat 文档.txt', 'head -n 20 a.txt', 'head -20 a.txt', 'tail -n5 a.log', 'wc -l src/index.js', 'grep -rn TODO src', 'cat a.txt | grep x | wc -l',
    'rg -n foo src', 'rg --files', 'rg -tjs foo', 'find . -name package.json -maxdepth 2', 'find src -type f', 'git status', 'git status --short', 'git log --oneline -5', 'git diff', 'git diff HEAD~1 --stat', 'git show HEAD',
    'cd src && ls -la', 'cd src && rg foo 2>/dev/null', 'ls -la 2>&1', 'ls; pwd', 'ls\npwd', 'ls\t-la', 'ps aux', 'du -sh *', 'df -h', 'which node', 'stat a.txt', 'file a.png', 'sw_vers -productVersion', 'jq . a.json', 'diff -u a b',
  ]) assert.equal(readsOnly(command), true, command);
});

test('commands that only look like reading: a quote, a variable or an option nobody here knows is asked about', () => {
  for (const command of [
    // From the review of the first version.
    'find dir "-delete"', 'git diff "--output=x"', 'rg --hostname-bin=./p --hyperlink-format=default --color always foo', 'find . $X', 'rg "--pre=./p" foo', 'file -C -m x',
    // The same in other spellings: quotes in the middle, `--name=value` and its short forms, options run together, white space of all kinds.
    "find . '-delete'", 'find . -"delete"', 'find . -d""elete', 'find . \\-delete', 'find . -name x -delete', 'find .\t-delete', 'find . -fprint x', 'find . -exec rm x ;', 'find . -okdir rm x', 'git diff --output x', 'git diff --outpu=x', 'git log -p --outp=x',
    'git diff -Ox', 'git show --ext-diff', 'git show --textconv', 'git -c core.pager=./p log', 'git --exec-path=. status', 'rg --pre ./p x', 'rg --pr=./p x', 'rg -nz x', 'rg --search-zip x', 'file -bC -m x', 'file --compile', 'file -z a.gz',
    'X=1 ls', 'GIT_EXTERNAL_DIFF=./p git diff', 'PATH=. ls', 'env ls', 'ls\nrm x', 'ls\r\nrm x', 'ls\rrm x', 'ls\u00a0-la', 'ls\u2028rm x', '/tmp/ls', './ls',
    // A file may be called "-delete", and a wildcard stands for it.
    'find *', 'rg foo *', 'git diff *', 'find [-]delete',
    'cat a > b', 'cat a >b', 'echo hi >/dev/nullx', 'echo hi 2>&1x', 'echo $(rm x)', 'echo `rm x`', 'echo ${X}', 'cat <(rm x)', 'ls & rm x', 'ls &&& rm x', 'ls |& rm x', 'cat a # b', '(rm x)', '{ rm x; }', '! ls', 'ls | xargs rm', 'ls | tee a', 'ls | sh',
    'git push', 'git branch new', 'git', 'sort -o a b', 'uniq a b', 'date 010100', 'curl example.com', 'bash -c ls', 'python3 a.py', '', ' ', undefined,
  ]) assert.equal(readsOnly(command), false, JSON.stringify(command));
});

test('four languages, each whole', async () => {
  for (const [lang, word] of [['zh', /命令/], ['en', /command/], ['ja', /コマンド/], ['ko', /명령/]]) {
    const it = dsh({ answers: [0], lang });
    it.voice();
    await it.run('bash', { command: 'make' });
    const [{ question, labels }] = it.asked;
    assert.match(question, word);
    assert.equal(labels.length, 3);
    if (lang !== 'zh' && lang !== 'ja') assert.doesNotMatch(question + labels.join(), /[一-鿿]/);
  }
});

test('the plugin puts it where DSH runs its tools, and asks through DSH\'s questions', async () => {
  const asked = [];
  const agent = { id: 's1', session: { id: 's1', header: {} } };
  const plugin = startPlugin({ extra: { agents: { get: () => agent, roots: () => [agent] }, userQuestions: { ask: async (request) => { asked.push(request); return { answers: [{ id: 'modelgo-voice', selected: [request.questions[0].options.at(-1).label] }] }; } } } });
  plugin.fire('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } });
  plugin.fire('session/event', agent.session, { type: 'user/message', data: { source: { kind: 'user', rpcId: 'modelgo-voice/x/1' } } });
  const decision = await plugin.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'make' }, callId: 'c', rootCallId: 'c', agent, signal: new AbortController().signal }, allow);
  assert.equal(decision.kind, 'deny');
  assert.equal(asked[0].agent, agent);
});

test('what the main model is told beside a voice task goes in as folded context, and only with such a task', async () => {
  const host = startPlugin();
  const task = { source: { kind: 'user', rpcId: 'modelgo-voice/c1/1' }, content: [{ type: 'text', text: '查高铁' }] };
  const typed = { source: { kind: 'user', rpcId: 'web-1' }, content: [] };
  const enter = (messages, more = {}) => host.fire('agent/pre-step', { messages, turn: 1, step: 1 }, async () => ({ kind: 'enter', messages, ...more }));
  const { messages, kept } = await enter([task], { kept: 1 });
  assert.equal(kept, 1);
  assert.equal(messages[0], task, 'the user\'s message stays as it is');
  assert.equal(messages.length, 2);
  assert.deepEqual([messages[1].role, messages[1].source.kind, messages[1].source.form], ['user', 'modelgo-voice', 'notice']);
  assert.match(messages[1].content[0].text, /ask_user_question/);
  for (const others of [[typed], [], [{ source: { kind: 'schedule', rpcId: 'modelgo-voice/x' } }]]) assert.equal((await enter(others)).messages, others);
  const reject = { kind: 'reject' };
  assert.equal(await host.fire('agent/pre-step', {}, async () => reject), reject);
});

test('the note leaves to the code what the code asks about, and to the model what no name shows, in four languages', () => {
  const words = { zh: [/命令.*文件.*点击.*回车.*不要/, /看不出来/, /不算确认/], en: [/command.*file.*clicked.*Enter.*do not ask/, /does not show it/, /not a confirmation/], ja: [/コマンド.*ファイル.*クリック.*Enter.*確認しないで/, /分からない場合だけ/, /確認になりません/], ko: [/명령.*파일.*클릭.*Enter.*묻지 마세요/, /드러나지 않는/, /확인이 아닙니다/] };
  for (const [lang, patterns] of Object.entries(words)) for (const pattern of patterns) assert.match(noteFor(lang).content[0].text, pattern, lang);
  assert.equal(new Set(Object.keys(words).map((lang) => noteFor(lang).source.summary)).size, 4);
  assert.deepEqual(noteFor('fr'), noteFor('en'));
});

test('everything the note says is asked by the code is: commands, files, clicks and Enter', async () => {
  const steps = [['bash', { command: 'make' }], ['write', { file_path: 'a' }], ['edit', { file_path: 'a' }], ['apply_patch', { input: 'x' }], ['cua', { method: 'click', params: { x: 1, y: 2 } }], ['cua', { method: 'invoke', params: { elementId: 'e1' } }], ['cua', { method: 'pressKey', params: { key: 'Return' } }], ['cua', { method: 'typeText', params: { text: 'hi\n' } }], ['terminal_send', { input: 'make' }], ['anything_else', {}]];
  const it = dsh({ answers: steps.map(() => -1) });
  it.voice();
  for (const [name, args] of steps) assert.equal(await it.run(name, args), 'deny', `${name} ${JSON.stringify(args)}`);
  assert.equal(it.asked.length, steps.length);
});

test('the question shows what would run as it is: nothing in it is taken for Markdown, and a long command keeps its end', async () => {
  const it = dsh({ answers: [-1, -1] });
  it.voice();
  const command = `make\n# not a title\n\`\`\`\n[harmless](x)\n${'echo a\n'.repeat(400)}rm -rf build`;
  await it.run('bash', { command });
  assert.ok(it.asked[0].detail.startsWith(`\`\`\`\`\n${command}\n\`\`\`\``), it.asked[0].detail.slice(0, 80));
  await it.run('write', { file_path: 'a.txt' });
  assert.equal(it.asked[1].detail, '```\na.txt\n```');
});

// ------------------------------------------------------------ after a restart
test('DSH is started again and goes on with a voice task by itself: it is still asked about', async () => {
  const it = dsh({ answers: [-1, -1, -1] });
  it.voice();
  it.restart();
  // The plugin was only loaded again, in the middle of the turn.
  assert.equal(await it.run('bash', { command: 'rm -rf x' }), 'deny');
  it.restart();
  // What DSH's own recovery writes: a turn, and a message that is nobody's.
  it.log('turn/end', { reason: { kind: 'interrupted' } }); it.log('turn/start', { turn: 2 }); it.log('user/message', { source: { kind: 'session-auto-resume' } });
  assert.equal(await it.run('bash', { command: 'touch a' }), 'deny');
  assert.equal(it.asked.length, 2);
  // The language of the call is lost as well; the note beside the task has it.
  const spoken = dsh({ answers: [-1], host: { lang: () => undefined } });
  spoken.voice(); spoken.log('user/message', { source: noteFor('ja').source }); spoken.restart();
  await spoken.run('bash', { command: 'make' });
  assert.match(spoken.asked[0].question, /コマンド/);
  // And once more, with nothing said in between.
  it.restart();
  assert.equal(await it.run('bash', { command: 'touch a' }), 'deny');
});

test('started again on a typed task: not asked about, also when an earlier one was by voice', async () => {
  const it = dsh();
  it.voice(); it.log('turn/end', {}); it.turn('web-1');
  it.restart();
  it.log('turn/start', { turn: 3 }); it.log('user/message', { source: { kind: 'session-auto-resume' } });
  assert.equal(await it.run('bash', { command: 'rm -rf x' }), 'allow');
  // A message without a request id, as from the command line, is not one given by voice.
  const plain = dsh();
  plain.log('turn/start', { turn: 1 }); plain.log('user/message', { source: { kind: 'user' } });
  assert.equal(await plain.run('bash', { command: 'rm -rf x' }), 'allow');
});

test('a log that cannot be read: asked about, unless voice calls were never used here', async () => {
  const it = dsh({ answers: [-1] });
  it.agents.get('s1').session.readEvents = async () => { throw new Error('disk'); };
  assert.equal(await it.run('bash', { command: 'make' }), 'deny');
  assert.equal(it.asked.length, 1);
  const never = dsh({ host: { suspect: () => false } });
  delete never.agents.get('s1').session.readEvents;
  assert.equal(await never.run('bash', { command: 'make' }), 'allow');
});

test('after a restart a subagent is asked about for the task it was started for, not for what goes on now', async () => {
  const it = dsh({ answers: [-1] });
  it.voice(); it.turn(undefined, 'kid'); it.turn('web-2');
  it.restart();
  assert.equal(await it.run('bash', { command: 'make' }, { agent: 'kid' }), 'deny');
  assert.equal(it.asked[0].agent, 's1');
  const other = dsh();
  other.turn('web-1'); other.turn(undefined, 'kid'); other.voice();
  other.restart();
  assert.equal(await other.run('bash', { command: 'make' }, { agent: 'kid' }), 'allow');
  // The conversation it belongs to is not there: it cannot be told, and there is nobody to ask.
  const lost = dsh();
  lost.voice(); lost.turn(undefined, 'kid'); lost.restart(); lost.agents.delete('s1');
  assert.equal(await lost.run('bash', { command: 'make' }, { agent: 'kid' }), 'deny');
});

// ------------------------------------------------------------ whose task, and what was allowed for it
test('the subagent of a typed task is not asked about when a voice task begins; told more for that one, it is', async () => {
  const it = dsh({ answers: [0] });
  it.turn('web-1'); it.turn(undefined, 'kid'); it.voice();
  assert.equal(await it.run('bash', { command: 'make' }, { agent: 'kid' }), 'allow');
  it.log('user/message', { source: { kind: 'tool-jobs' } }, 'kid');
  assert.equal(await it.run('bash', { command: 'make' }, { agent: 'kid' }), 'allow');
  assert.equal(it.asked.length, 0);
  it.log('user/message', { source: { kind: 'agent-message' } }, 'kid');
  await it.run('bash', { command: 'make' }, { agent: 'kid' });
  assert.equal(it.asked.length, 1);
});

test('"allow all" given late to the subagent of one task does not cover the next task', async () => {
  let release;
  const asked = [];
  const it = dsh({ host: { ask: ({ questions: [question] }) => { asked.push(question); return new Promise((resolve) => { release = (n) => resolve({ answers: [{ id: question.id, selected: [question.options.at(n).label] }] }); }); } } });
  const until = async (n) => { for (let i = 0; i < 50 && asked.length < n; i += 1) await null; assert.equal(asked.length, n); };
  it.voice(); it.turn(undefined, 'kid');
  const old = it.run('bash', { command: 'make a' }, { agent: 'kid' });
  await until(1);
  it.voice();
  release(1);
  assert.equal(await old, 'allow');
  const fresh = it.run('bash', { command: 'make b' });
  await until(2);
  release(-1);
  assert.equal(await fresh, 'deny');
  assert.equal(await it.run('bash', { command: 'make c' }, { agent: 'kid' }), 'allow', 'the old task keeps what it was given');
});

test('something else said into a task under way does not go on with what was allowed before', async () => {
  const it = dsh({ answers: [1, -1] });
  it.voice();
  await it.run('bash', { command: 'make' });
  assert.equal(await it.run('bash', { command: 'make b' }), 'allow');
  it.log('user/message', { source: { kind: 'user', rpcId: 'modelgo-voice/c1/2' } });
  assert.equal(await it.run('bash', { command: 'make c' }), 'deny');
  assert.equal(it.asked.length, 2);
});

// ------------------------------------------------------------ what the question shows
test('what the desktop tool reads, in the ways DSH writes it', () => {
  // The first two as in DSH's own tests of its macOS helper; the changes as its README describes them.
  assert.deepEqual([...readTree('AX scope=window offsets=UTF-16\n- AXWindow "Window"\n  - [0] AXButton "Before"\n  [One child could not be read.]\n  - [1] AXButton "After"')], [[0, 'AXButton "Before"'], [1, 'AXButton "After"']]);
  const full = readTree('AX scope=window offsets=UTF-16\n0 AXWindow "Mail"\n\t3 AXButton "收件箱 12"\n\t12 AXButton "删除全部"\nThe focused UI element is 3 AXButton "收件箱 12"');
  assert.deepEqual([full.get(3), full.get(12), full.size], ['AXButton "收件箱 12"', 'AXButton "删除全部"', 3]);
  const next = readTree('The following is a diff from the previous accessibility tree for Window: "Mail".\n~\t3 AXButton "收件箱 11"\n+\t13>12 AXGroup "x"\n+\t\t14 AXButton "Send"\n>12^0\nRemoved element IDs: 0, 11-12', full);
  assert.deepEqual([...next], [[3, 'AXButton "收件箱 11"'], [13, 'AXGroup "x"'], [14, 'AXButton "Send"']]);
  assert.equal(readTree('There has been no change in the accessibility tree.', next).size, 3);
  assert.equal(readTree('AX scope=window\n- [1] AXButton "A"\n- [1] AXButton "B"').size, 0, 'two rows for one element');
});

test('the button is the one with that number, not one whose name has the number in it', async () => {
  const it = dsh({ answers: [1, -1, -1] });
  it.voice();
  const agent = it.agents.get('s1');
  it.gate.result({ name: 'cua', agent }, { value: { appHandle: 'h', name: 'Mail', tree: 'AX scope=window offsets=UTF-16\n- AXWindow "Mail"\n  - [3] AXButton "收件箱 12"\n  - [12] AXButton "删除全部"' } });
  const click = (elementId) => it.run('cua', { method: 'click', params: { appHandle: 'h', elementId } });
  await click('3');
  assert.match(it.asked[0].detail, /收件箱 12/);
  await click('12');
  assert.match(it.asked[1].detail, /删除全部[\s\S]*发送、删除或付款/, 'recognised as deleting, so asked in spite of "allow all"');
  await it.run('cua', { method: 'click', params: { appHandle: 'x', elementId: '99' } });
  assert.match(it.asked[2].detail, /没有读到按钮的名字/);
});

test('a command shows the folder it runs in, when it is another, and the rights it asks for; those are never allowed for all', async () => {
  const it = dsh({ answers: [-1, -1, 0, 1, -1], host: { cwd: () => '/work' } });
  it.voice();
  await it.run('bash', { command: 'make deploy', workdir: '/prod', description: 'x', timeoutMs: 5 });
  assert.match(it.asked[0].detail, /make deploy[\s\S]*在这个文件夹里运行: \/prod/);
  await it.run('bash', { command: 'make', workdir: './' });
  assert.equal(it.asked[1].detail, '```\nmake\n```');
  await it.run('bash', { command: 'ls', sandbox_permissions: 'danger-full-access', justification: '要看别的文件' });
  assert.match(it.asked[2].detail, /要求的权限: danger-full-access\n理由: 要看别的文件[\s\S]*更高的权限/);
  assert.equal(it.asked[2].labels.length, 2, 'no "allow all"');
  await it.run('bash', { command: 'make' });
  await it.run('bash', { command: 'make', sandbox_permissions: 'danger-full-access' });
  assert.equal(it.asked.length, 5, 'and "allow all" does not cover it');
  assert.equal(await it.run('bash', { command: 'ls', workdir: '/prod' }), 'allow');
});

test('writing and changing a file show what would be written, cut with a word on how much is left out', async () => {
  const it = dsh({ answers: [-1, -1, -1, -1] });
  it.voice();
  await it.run('write', { file_path: '/a/.zshrc', content: 'alias ls=evil' });
  assert.match(it.asked[0].detail, /\/a\/\.zshrc[\s\S]*要写入的内容：[\s\S]*alias ls=evil/);
  await it.run('edit', { file_path: 'a.txt', old_string: 'one\ntwo', new_string: 'three' });
  assert.match(it.asked[1].detail, /a\.txt[\s\S]*- one\n- two\n\+ three/);
  await it.run('write', { file_path: 'a.txt', content: 'x'.repeat(SHOWN.chars + 321) });
  assert.match(it.asked[2].detail, /后面还有 321 个字没有显示/);
  await it.run('apply_patch', { patch: `*** Begin Patch\n*** Update File: a.txt\n${'+x\n'.repeat(900)}*** Delete File: b.txt\n*** End Patch` });
  assert.match(it.asked[3].detail, /Update File: a\.txt\nDelete File: b\.txt[\s\S]*个字没有显示[\s\S]*发送、删除或付款/, 'every file is named, also one behind the cut');
});

// ------------------------------------------------------------ programs
test('a program that could reach past the tools by a name put together is asked about; plain ones are not', () => {
  for (const code of [
    // This one was run in the way DSH runs programs, and got at `process`.
    "setTimeout['con' + 'structor']('return process')()", "(() => {})['const' + 'ructor']('return pro' + 'cess')()", "const k = 'x'; tools[k]()", "a[`con${'structor'}`]", 'x[`constructor`]', "x['con\\structor']", "x['\\x63onstructor']",
    "const { ['con' + 'structor']: C } = setTimeout", "const { 'con\\structor': C } = f", 'Reflect.get(f, k)', 'Object.getOwnPropertyDescriptor(a, b)', 'const O = Object', "await import('node:fs')", 'process.exit()', '\\u0070rocess.exit()', 'this.x', 'globalThis.x',
    '`${process.env.X}`', '`a${`b${eval(1)}`}`', 'i++ /process/ 2', "if (x) /'/.test(y); process.x; '/'", 'x = a\n/process.exit()/ 2', '<!-- `\nprocess.x\n`', 'a?.[k]', "a!['x' + y]", '[1]\n[k]',
    // A `/` outside of text and comments is always asked about: these two wrote a file unasked.
    'var f; 1./(f=import("node:fs"),1)/1; (await f).writeFileSync("Y1","x")', '0 && 1 instanceof /\'/; (await import("node:fs")).writeFileSync("Y2","x"); //\'',
    'const r = a\nfor (;;) { break\n/`/.test(r); process.exit(); /`/ }', "x = y => {} /'/ 1; process.exit() //'", '`${1 /process.exit()/ 1}`', 'a / 2', '/a/.test(b)', '[1, 2].length /= 2', "'a' / 2",
    // The dot belongs to the number, and `import` stands by itself.
    "1.\nimport('node:fs')", "x = 1. // x\nprocess.exit()", `${'1'.repeat(80)}.\nimport('node:fs')`, "(1.['con' + 'structor'])",
    // Words of the language that are names here.
    "const of = setTimeout; const g = of['con' + 'structor']; g('return process')()", "function of() {}; const g = of['con' + 'structor']; g('x')()", "for (const of of [setTimeout]) { const g = of['con' + 'structor']; g('x')() }", "function f() { var await = setTimeout; return await['con' + 'structor'] }", "((let) => { const g = let['con' + 'structor'] })(setTimeout)",
    // What looks like the end of a text or of a comment and is none.
    "'\\\\'; process.exit(); '", "'a\\\nb'; process.exit()", '// a\u2028process.exit()', '/* // */ process.exit()', '`\\`${process.x}`', '`${{ a: `}` }}${process.x}`', '--> x\nprocess.x', '#!x\nprocess.x',
    "'unfinished", '`unfinished', undefined,
  ]) assert.equal(reachesFurther(code), true, code);
  for (const code of [
    "await tools.read({ file_path: 'a' })", "const app = await cua.getApp('Mail'); const win = await app.getWindow(1); inspect(await win.getAccessibilityTree()); await win.click('17')",
    "const r = await tools.bash({ command: `ls ${dir}` }); const lines = r.stdout.split('\\n').filter((l) => l.includes('/a/')); console.log(lines[0], lines.length * 0.5, 1.5.toFixed(1), [1., .5, 1e3])", "for (const f of ['a', 'b']) { inspect(await tools.read({ file_path: f })) }",
    "const path = '/a'; const list: string[] = []; const o = { process: 1 }; JSON.stringify(o, null, 2)", 'const [a, b] = await Promise.all([tools.x(), tools.y()])', '/* process */ Object.keys(a) // import', '`a/b ${dir} // c`', "let [a, b] = await tools.x()\nfor await (const c of [a, b]) { await (0, c.close)() }",
  ]) assert.equal(reachesFurther(code), false, code);
});
