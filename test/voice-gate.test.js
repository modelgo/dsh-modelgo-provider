import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VoiceGate, readsOnly } from '../lib/voice-gate.js';
import { noteFor } from '../lib/voice-words.js';
import { startPlugin } from './support/host.js';

const allow = async () => ({ kind: 'allow' });

/** A DSH with one conversation, a subagent of it, and a user who answers what `answers` says, in turn. */
function dsh({ answers = [], lang = 'zh', ask = true } = {}) {
  const it = { asked: [], ids: 0 };
  const agents = new Map([['s1', { id: 's1', session: { id: 's1', header: {} } }], ['kid', { id: 'kid', session: { id: 'kid', header: { origin: 'subagent', parentSession: 's1' } } }]]);
  const gate = new VoiceGate({
    agent: (id) => agents.get(id), isRoot: (agent) => agent.session.header.origin !== 'subagent', lang: () => lang,
    ask: ask ? async (request) => {
      const [question] = request.questions;
      it.asked.push({ ...question, agent: request.agent.id, labels: question.options.map(({ label }) => label) });
      const answer = answers.shift();
      if (answer === undefined) throw new Error('nobody there');
      return { answers: [{ id: question.id, selected: [], ...(typeof answer === 'number' ? { selected: [question.options.at(answer).label] } : answer) }] };
    } : undefined,
  });
  it.gate = gate;
  it.log = (type, data, id = 's1') => gate.sessionEvent(agents.get(id).session, { type, data });
  it.turn = (rpcId, id = 's1', kind = 'user') => { it.log('turn/start', { turn: 1 }, id); if (rpcId) it.log('user/message', { source: { kind, rpcId } }, id); };
  it.voice = () => it.turn('modelgo-voice/c1/1');
  it.exec = (name, args, more = {}) => { it.ids += 1; return { name, arguments: args, callId: `t${it.ids}`, rootCallId: more.root ?? `t${it.ids}`, agent: agents.get(more.agent ?? 's1'), signal: more.signal ?? new AbortController().signal }; };
  it.run = async (name, args, more = {}) => (await gate.preExecute(it.exec(name, args, more), more.next ?? allow)).kind;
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
  it.gate.result({ name: 'cua', agent: program.agent }, { value: { appHandle: 'h1', tree: '1 window "Drafts"\n  17 button "Open"\n  18 button "Send"' } });
  await cua('typeText', { appHandle: 'h1', text: '王老师您好' });
  await cua('screenshot', { appHandle: 'h1' });
  assert.equal(it.asked.length, 0);
  await cua('invoke', { appHandle: 'h1', elementId: '17' });
  assert.match(it.asked[0].question, /“Mail”里点击/);
  assert.match(it.asked[0].detail, /button "Open"[\s\S]*Open the draft/);
  await cua('click', { appHandle: 'h1', elementId: '17' });
  assert.equal(it.asked.length, 1, 'allowed in Mail for this task');
  await cua('click', { appHandle: 'h1', elementId: '18' });
  assert.match(it.asked[1].detail, /button "Send"/);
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

test('commands that only read, and those that only look like it', () => {
  for (const command of ['ls -la', 'cat a.txt | grep x', 'git log --oneline -5', 'find . -name "*.js"', 'cd src && rg foo 2>/dev/null', 'ls; pwd']) assert.equal(readsOnly(command), true, command);
  for (const command of ['cat a > b', 'find . -delete', 'find . -exec rm x ;', 'echo $(rm x)', 'echo `rm x`', 'ls & rm x', 'git push', 'git log --output=x', 'FOO=1 ls', 'ls\nrm x', 'rg --pre ./x y', 'sort -o a b', 'curl example.com', 'bash -c ls', undefined]) assert.equal(readsOnly(command), false, String(command));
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
