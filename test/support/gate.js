import { VoiceGate } from '../../lib/voice-gate.js';

export const allow = async () => ({ kind: 'allow' });

/** A DSH with one conversation, a subagent of it, and a user who answers what `answers` says, in turn. */
export function dsh({ answers = [], lang = 'zh', ask = true, host = {} } = {}) {
  const it = { asked: [], ids: 0, time: 0, call: 'c1', logs: { s1: [], kid: [] } };
  const agents = new Map([['s1', { id: 's1', session: { id: 's1', header: {} } }], ['kid', { id: 'kid', session: { id: 'kid', header: { origin: 'subagent', parentSession: 's1' } } }]]);
  const has = {
    agent: (id) => agents.get(id), isRoot: (agent) => agent.session.header.origin !== 'subagent', lang: () => lang, callId: () => it.call,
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
  it.voice = (call = 'c1') => it.turn(`modelgo-voice/${call}/1`);
  it.exec = (name, args, more = {}) => { it.ids += 1; return { name, arguments: args, callId: `t${it.ids}`, rootCallId: more.root ?? `t${it.ids}`, agent: agents.get(more.agent ?? 's1'), signal: more.signal ?? new AbortController().signal }; };
  it.run = async (name, args, more = {}) => (await it.gate.preExecute(it.exec(name, args, more), more.next ?? allow)).kind;
  return it;
}
