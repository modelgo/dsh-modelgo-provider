/**
 * Before the main model does something that has consequences for a task given by voice, the user clicks. This is the
 * plugin's own rule, enforced where DSH runs its tools (`tools/pre-execute`), and does not rely on what a model was
 * told: without a click the tool does not run. It covers the turn a voice task opened, what follows from it without a
 * word of the user's own, and the subagents of both; everything else in DSH stays as it is, and no setting is touched.
 *
 * What cannot do harm is let through by name; whatever is not known to be harmless is asked about. The user may allow
 * the rest of one kind for this task (for the desktop: in this one application). Then only what looks like sending,
 * deleting or paying is asked again, and that is recognised by words and patterns, which can miss.
 *
 * An application may also be allowed for the call: by the user's click, for the application DSH's desktop tool holds
 * behind the handle a step is sent to, until that call is over (lib/voice-apps.js says for which, and what is still
 * asked about in it each time). It is kept here in memory and nowhere else.
 *
 * What is known here is lost when DSH restarts or the plugin is loaded again. Then the session's own log says whose task
 * it was; where that cannot be read, the user is asked.
 *
 * DSH's question service asks, not its approvals: in the "full access" mode those refuse everything without asking.
 */
import path from 'node:path';
import { hasName, mayAllow, plainStep, planNotes, planRisky, soundsRisky } from './voice-apps.js';
import { readsOnly } from './voice-command.js';
import { reachesFurther } from './voice-program.js';
import { langOfNote } from './voice-words.js';

export { readsOnly };
const PREFIX = 'modelgo-voice/';
/** Whether a message is a task given by voice. */
export const isVoiceTask = (message) => message?.source?.kind === 'user' && typeof message.source.rpcId === 'string' && message.source.rpcId.startsWith(PREFIX);

/** Tools that read, plan, or start agents whose own calls come by here too. */
const FREE = new Set([
  'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'present', 'working_directory', 'cordis_inspect',
  'ask_user_question', 'exit_plan_mode', 'todo_write', 'get_goal', 'create_goal', 'update_goal',
  'job_list', 'job_output', 'job_kill', 'list_agents', 'list_subagent_models', 'wait_agent', 'interrupt_agent', 'send_message', 'subagent', 'subagent_fork',
  'schedule_list', 'schedule_view',
]);
/** What the desktop tool does to look, and to get ready; words typed into a field do nothing until something is pressed. */
const FREE_DESKTOP = new Set([
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState', 'listActions', 'getActionSchema', 'getHeldInputs', 'releaseHeldInputs',
  'applicationIcons', 'permissionStatus', 'screenshot', 'launchApp', 'activate', 'show', 'scroll', 'mouseMove', 'selectText',
]);
/** Of all it does, what leaves an application as it was: names read before still hold after these. */
const STILL = new Set(['getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState', 'listActions', 'getActionSchema', 'getHeldInputs', 'applicationIcons', 'permissionStatus', 'screenshot']);
/** What holds a key or a mouse button down, and lets go of it. */
const HOLDS = new Set(['sendKeyEvent', 'toggleMouse']);
/**
 * Why DSH refuses to press before it has pressed anything: read in its desktop tool, which looks at all of this first.
 * After any other failure (a time limit, a lost connection, a stop) it may be down. These are the values DSH sends, not
 * the names of its constants; scripts/smoke-voice.mjs looks each up in the DSH it is run with.
 */
export const NOT_PRESSED = new Set(['INVALID_ARGUMENT', 'INVALID_REQUEST', 'UNSUPPORTED', 'PERMISSION_DENIED', 'FOREGROUND_REQUIRED', 'INPUT_BUSY', 'APP_ACCESS_REQUIRED', 'ABORTED_BEFORE_DISPATCH']);
/** What DSH writes into a session once its desktop helper has confirmed that all the session held was let go. */
const RELEASED = 'cua-inputs-released';
/** DSH's other names for the keys that change what others do. */
const SAME_KEY = { cmd: 'command', option: 'alt', control: 'ctrl' };
/** What is held, and where: a key by the application, a mouse button by its window too, and by whose hand. */
const heldAs = (sessionId, method, params) => {
  const key = String(params?.key ?? '').toLowerCase();
  return JSON.stringify([sessionId, params?.appHandle, method, ...(method === 'toggleMouse' ? [params?.windowId, params?.mouseButton] : [SAME_KEY[key] ?? key])]);
};
/** How long names that were read hold: an application changes by itself too. */
const READ_MS = 2 * 60_000;
const KEPT = 200;
const FILES = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor']);
const SHELLS = new Set(['bash', 'pwsh', 'bash_persistent', 'pwsh_persistent']);
/** Programs whose calls to other tools come by here one by one; only what they reach past those tools is asked about. */
const PROGRAMS = new Set(['run_code', 'cua_run_code']);

const RISKY_COMMAND = /\b(rm|rmdir|unlink|trash|shred|truncate|dd|diskutil|mkfs\w*|sudo|kill|killall|pkill|shutdown|reboot|launchctl|osascript|mail|sendmail|mutt|msmtp|ssh|scp|sftp|rsync)\b|-delete\b|\bgit\s+(\S+\s+)*?(push|reset|clean|restore|checkout|rebase|branch\s+-D|stash\s+(drop|clear))\b|\b(publish|unpublish)\b|\bgh\s+\w+\s+(create|merge|close|delete|comment|edit|review)\b|\bgh\s+api\b|\bcurl\b.*\s(-X|--request|-d|--data\S*|-F|--form|-T|--upload-file|--json)|\bwget\b.*--(post|method|body)|\b(kubectl|terraform|docker|helm)\b.*\b(delete|destroy|apply|rm|rmi|prune|uninstall)\b|\b(drop|delete\s+from|truncate)\s+(table|database|\w+)\b|\bmailto:/i;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cut = (text, most) => { const all = String(text ?? '').trim(); return all.length > most ? `${all.slice(0, most)}…` : all; };
/** DSH reads a question's detail as Markdown: what is asked about is shown as it is, in a block nothing in it can close. */
const asIs = (what) => { const all = String(what ?? '').trim(); if (!all) return ''; const fence = '`'.repeat(Math.max(2, ...(all.match(/`+/g) ?? []).map((run) => run.length)) + 1); return `${fence}\n${all}\n${fence}`; };
/** How much of what would be written is shown. */
export const SHOWN = Object.freeze({ chars: 1500, lines: 30, command: 8000 });
/** The beginning, and how many characters are left out after it. */
function begin(whole, chars, lines = Infinity) {
  let end = Math.min(whole.length, chars);
  for (let i = 0, n = 0; i < end; i += 1) if (whole[i] === '\n') { n += 1; if (n === lines) end = i; }
  // Not in the middle of a character.
  if (end < whole.length && /[\ud800-\udbff]/.test(whole[end - 1])) end -= 1;
  return { part: whole.slice(0, end), left: whole.length - end };
}
/** An application's name in a question: one line, and not so long that it hides what follows it. */
const called = (name) => cut(String(name).replace(/[\p{C}\s]+/gu, ' '), 40);
/** The oldest go first. */
const keep = (map, most = KEPT) => { while (map.size > most) map.delete(map.keys().next().value); };
const text = (value) => { try { return typeof value === 'string' ? value : JSON.stringify(value, null, 1) ?? ''; } catch { return ''; } };

const WORDS = {
  zh: {
    header: '语音任务', bash: '要运行这条命令吗？', files: '要改动这个文件吗？', program: '要运行这段程序吗？', other: (tool) => `要使用工具“${tool}”吗？`, desktop: (what, app) => `要在“${app}”里${what}吗？`, click: '点击', key: (key) => `按下 ${key} `, type: '输入文字', drag: '拖动', act: '执行操作',
    once: '只允许这一次', onceAbout: '下一步再问', all: { bash: '这个任务里的命令都允许', files: '这个任务里改文件都允许', program: '这个任务里的程序都允许', other: '这个任务里都允许用它', desktop: (app) => `这个任务里在“${app}”中都允许` },
    app: (name) => `这次通话里，允许操作“${name}”`, appAbout: (id) => `通话结束就失效。看得出是发送、删除、付款的，认不出的按钮、按位置点击、回车和快捷键仍然每次都问；不保证都认得出（${id}）`, still: '这个应用在这次通话里已经允许过，但这一步要单独确认。', allAbout: '看得出是发送、删除、付款的仍会问，不保证都认得出', no: '不允许', noAbout: '不做这一步', again: '看起来是发送、删除或付款一类的操作。', unknown: '这个应用', unseen: '（没有读到按钮的名字，请看屏幕确认）', why: '它说要做：',
    cut: (n) => `后面还有 ${n} 个字没有显示。`, writes: '要写入的内容：', changes: '要做的改动（- 是删掉的，+ 是加上的）：', given: '同时指定了：', raised: '它要求比平时更高的权限，这一次要单独确认。', names: { workdir: '在这个文件夹里运行', sandbox_permissions: '要求的权限', justification: '理由', host: '在这台机器上运行' },
  },
  en: {
    header: 'Voice task', bash: 'Run this command?', files: 'Change this file?', program: 'Run this program?', other: (tool) => `Use the tool "${tool}"?`, desktop: (what, app) => `${what} in "${app}"?`, click: 'Click', key: (key) => `Press ${key}`, type: 'Type text', drag: 'Drag', act: 'Perform an action',
    once: 'Allow this once', onceAbout: 'Ask again for the next step', all: { bash: 'Allow commands for this task', files: 'Allow file changes for this task', program: 'Allow programs for this task', other: 'Allow it for this task', desktop: (app) => `Allow all in "${app}" for this task` },
    app: (name) => `Allow working in "${name}" for this call`, appAbout: (id) => `Ends with the call. Still asks before sending, deleting, paying, unclear buttons, clicks by position, Enter and shortcuts; not all of it can be recognised (${id})`, still: 'This app is allowed for this call, but this step is confirmed separately.', allAbout: 'Still asks before sending, deleting or paying, if recognised', no: 'Do not allow', noAbout: 'Leave this step out', again: 'This looks like sending, deleting or paying.', unknown: 'this app', unseen: '(The name of the button could not be read: please look at the screen)', why: 'It says it wants to: ',
    cut: (n) => `${n} more characters are not shown.`, writes: 'What would be written:', changes: 'The change (- is removed, + is added):', given: 'Also given:', raised: 'It asks for more rights than usual, so this is confirmed separately.', names: { workdir: 'runs in this folder', sandbox_permissions: 'rights asked for', justification: 'reason given', host: 'runs on this machine' },
  },
  ja: {
    header: '音声タスク', bash: 'このコマンドを実行しますか？', files: 'このファイルを変更しますか？', program: 'このプログラムを実行しますか？', other: (tool) => `ツール「${tool}」を使いますか？`, desktop: (what, app) => `「${app}」で${what}を行いますか？`, click: 'クリック', key: (key) => `${key} キーの入力`, type: '文字の入力', drag: 'ドラッグ', act: '操作',
    once: '今回だけ許可', onceAbout: '次の操作でまた確認します', all: { bash: 'このタスクのコマンドをすべて許可', files: 'このタスクのファイル変更をすべて許可', program: 'このタスクのプログラムをすべて許可', other: 'このタスクでは常に許可', desktop: (app) => `このタスクでは「${app}」での操作をすべて許可` },
    app: (name) => `この通話中は「${name}」の操作を許可`, appAbout: (id) => `通話が終わると無効。送信・削除・支払い、不明なボタン、位置クリック、Enter、ショートカットは毎回確認。すべては見分けられません（${id}）`, still: 'このアプリはこの通話中は許可されていますが、この操作は個別に確認します。', allAbout: '送信・削除・支払いは、分かる範囲で確認', no: '許可しない', noAbout: 'この操作は行いません', again: '送信・削除・支払いにあたる操作のようです。', unknown: 'このアプリ', unseen: '（ボタンの名前を読み取れませんでした。画面でご確認ください）', why: '目的：',
    cut: (n) => `あと ${n} 文字は表示していません。`, writes: '書き込む内容：', changes: '変更内容（- は削除、+ は追加）：', given: 'あわせて指定されたもの：', raised: '通常より高い権限を求めているため、個別に確認します。', names: { workdir: '実行するフォルダー', sandbox_permissions: '求めている権限', justification: '理由', host: '実行するマシン' },
  },
  ko: {
    header: '음성 작업', bash: '이 명령을 실행할까요?', files: '이 파일을 변경할까요?', program: '이 프로그램을 실행할까요?', other: (tool) => `도구 "${tool}"을(를) 사용할까요?`, desktop: (what, app) => `"${app}"에서 ${what} 작업을 할까요?`, click: '클릭', key: (key) => `${key} 키 입력`, type: '텍스트 입력', drag: '드래그', act: '조작',
    once: '이번만 허용', onceAbout: '다음 단계에서 다시 묻습니다', all: { bash: '이 작업의 명령을 모두 허용', files: '이 작업의 파일 변경을 모두 허용', program: '이 작업의 프로그램을 모두 허용', other: '이 작업에서 계속 허용', desktop: (app) => `이 작업에서 "${app}" 조작을 모두 허용` },
    app: (name) => `이 통화 동안 "${name}" 조작 허용`, appAbout: (id) => `통화가 끝나면 무효. 전송·삭제·결제, 알 수 없는 버튼, 위치 클릭, Enter, 단축키는 매번 확인합니다. 모두 알아보지는 못합니다(${id})`, still: '이 앱은 이 통화 동안 허용되었지만 이 단계는 따로 확인합니다.', allAbout: '전송·삭제·결제는 알아볼 수 있으면 다시 확인', no: '허용 안 함', noAbout: '이 단계를 하지 않습니다', again: '전송, 삭제 또는 결제로 보이는 조작입니다.', unknown: '이 앱', unseen: '(버튼 이름을 읽지 못했습니다. 화면에서 확인해 주세요)', why: '하려는 일: ',
    cut: (n) => `이후 ${n}자는 표시하지 않았습니다.`, writes: '쓸 내용:', changes: '변경 내용(-는 삭제, +는 추가):', given: '함께 지정된 항목:', raised: '평소보다 높은 권한을 요구하므로 따로 확인합니다.', names: { workdir: '실행할 폴더', sandbox_permissions: '요구하는 권한', justification: '이유', host: '실행할 컴퓨터' },
  },
};

/** What the main model reads in place of a result. */
const REFUSED = 'The user did not allow this step of the voice task. Do not try to reach the same effect another way. Go on without it, or stop and say plainly what was not done.';
const NOBODY = 'This step of a voice task needs the user\'s click, and there was no DSH window to ask in. It was not carried out. Stop and say so.';

/** What DSH tells an agent by itself, not on anybody's behalf. */
const NOTICES = new Set(['tool-jobs', 'subagent-settled', 'session-auto-resume']);

/** Whose task a session was at, from its log: the user's last words decide, as they do while it happens. */
export function taskOf(events, until = Infinity) {
  let voice = false;
  let opening = false;
  for (const { type, time, data } of events) {
    if (time > until) break;
    if (type === 'turn/start') opening = true;
    else if (type === 'user/message' && typeof data?.source?.rpcId === 'string') {
      if (data.source.rpcId.startsWith(PREFIX)) voice = true; else if (opening && data.source.kind === 'user') voice = false;
      opening = false;
    }
  }
  return voice;
}

/**
 * The names in what the desktop tool read, by element: DSH writes `- [12] AXButton "Send"`, or `12 AXButton "Send"` in a
 * numbered reading, of which later ones may bring the changes only: `~12 …` anew, `+13>12 …` added, and a list of what is gone.
 */
export function readTree(tree, before) {
  const lines = tree.split('\n');
  const changes = /^(The following is a diff|There has been no change)/.test(lines[0]);
  const names = new Map(changes ? before : undefined);
  const twice = new Set();
  for (const line of lines) {
    const gone = changes && /^Removed element IDs: ([\d, -]+)$/.exec(line)?.[1];
    if (gone) {
      for (const range of gone.split(',')) { const [from, to = from] = range.trim().split('-').map(Number); for (const id of [...names.keys()]) if (id >= from && id <= to) names.delete(id); }
      continue;
    }
    const [, listed, plain, body] = (changes ? /^[~+]\t*(?:\[(\d+)\]|(\d+)(?:[\^>]\w+)?) (.+)$/ : /^\s*(?:- \[(\d+)\]|(\d+)) (.+)$/).exec(line) ?? [];
    if (body === undefined) continue;
    const id = Number(listed ?? plain);
    if (!changes && names.has(id)) twice.add(id);
    names.set(id, body.trim());
  }
  // Two rows for one element: which is meant cannot be told.
  for (const id of twice) names.delete(id);
  return names;
}

export class VoiceGate {
  /**
   * @param host - `agent(sessionId)`, `isRoot(agent)`, `ask(request)` (DSH's `userQuestions.ask`; undefined without it),
   *   `lang()` of the last call (undefined before the first), `cwd(agent)` (where its commands run; optional), `suspect()` (whether a voice task is
   *   possible here at all; without voice calls ever used, a log that cannot be read is no reason to ask; optional),
   *   `callId()` (the call that is open now; undefined without one, and then no application is allowed for it; optional).
   */
  constructor(host) {
    this.host = host;
    this.sessions = new Map();
    this.tasks = 0;
    /**
     * What the desktop tool holds behind its handles, `{ name, id }`; what was read there, by window; and how often
     * something was done there since. It has one helper for all conversations, so there is one of each here.
     */
    this.apps = new Map();
    this.trees = new Map();
    this.moves = new Map();
    this.reads = new Map();
    /**
     * Keys and mouse buttons held down, whoever did it, with the session that did it (`by`) and the calls that pressed
     * (`calls`: whether each has been answered): they change what everything else means. DSH keeps them down when a
     * turn ends as it should, and lets go when a program fails; where it does not say so they count as held.
     */
    this.held = new Map();
    /** The words of DSH's that something was let go, by their identifiers: each counts once, when it is first written. */
    this.releases = new Set();
    /** The applications the user allowed for a call. */
    this.allowed = { call: undefined, apps: new Set() };
  }

  of(sessionId) {
    let state = this.sessions.get(sessionId);
    if (!state) {
      // `voice` counts once it is `known`. `task`: the number of what the session is at; an "allow all" is for that one.
      state = { voice: false, known: false, task: this.next(), opening: false, call: undefined, grants: new Set(), selected: new Set(), plans: new Map(), past: false, line: Promise.resolve() };
      this.sessions.set(sessionId, state);
      // Sessions of a long-running DSH: the oldest is forgotten, never one with a voice task.
      if (this.sessions.size > 200) for (const [id, old] of this.sessions) if (!old.voice && id !== sessionId) { this.sessions.delete(id); break; }
    }
    return state;
  }

  next() { this.tasks += 1; return this.tasks; }

  /** Whose task a session works on: a subagent's calls belong to the conversation that started it. */
  rootOf(agent) {
    let at = agent;
    for (let i = 0; i < 20 && at && !this.host.isRoot(at); i += 1) at = this.parentOf(at);
    return at;
  }

  parentOf(agent) { return this.host.agent(agent.session?.header?.parentSession); }

  // ------------------------------------------------------------ from the session's log
  sessionEvent(session, event) {
    // Only a turn that is stopped or breaks lets go of what it held down.
    if (session?.id && event?.type === 'turn/end' && ['aborted', 'error'].includes(event.data?.reason?.kind)) this.letGo(session.id);
    if (session?.id && event?.type === 'agent/inbox/spliced') this.released(session.id, event.data?.inserted);
    if (!session?.id || (event?.type !== 'turn/start' && event?.type !== 'user/message')) return;
    const state = this.of(session.id);
    const agent = this.host.agent(session.id);
    if (agent && !this.host.isRoot(agent)) {
      // A subagent works on what the one that started it was at when it was told to: not on what that one does later.
      const parent = this.parentOf(agent);
      const from = parent && parent !== agent ? this.of(parent.session.id) : undefined;
      if (event.type === 'turn/start') {
        state.known = Boolean(from?.known);
        if (from) Object.assign(state, { voice: from.voice, task: from.task, call: from.call });
      } else if (from?.known && from.voice && !NOTICES.has(event.data?.source?.kind)) Object.assign(state, { voice: true, known: true, task: from.task, call: from.call });
      return;
    }
    if (event.type === 'turn/start') {
      state.opening = true;
      state.task = this.next();
      return;
    }
    const source = event.data?.source;
    if (typeof source?.rpcId !== 'string') return;
    // Each thing asked for by voice is a task of its own, also in the middle of another.
    if (source.rpcId.startsWith(PREFIX)) Object.assign(state, { voice: true, known: true, task: this.next(), call: source.rpcId.slice(PREFIX.length).split('/')[0] });
    // Only the user's own words open an ordinary turn again; a retry or a reminder goes on with what was.
    else if (state.opening && source.kind === 'user') Object.assign(state, { voice: false, known: true });
    state.opening = false;
  }

  /** The log of an agent's session as it is now. */
  async log({ session }) {
    const events = typeof session.readEvents === 'function' ? await session.readEvents() : session.snapshotEvents?.();
    if (!Array.isArray(events)) throw new Error('no log');
    return events;
  }

  /** Whether an agent was at a voice task at a time. @throws where that cannot be told. */
  async wasVoice(agent, until = Infinity, depth = 0) {
    const events = await this.log(agent);
    if (this.host.isRoot(agent)) return taskOf(events, until);
    const parent = this.parentOf(agent);
    if (!parent || parent === agent || depth > 20) throw new Error('no parent');
    let start = -1;
    events.forEach(({ type, time }, i) => { if (type === 'turn/start' && !(time > until)) start = i; });
    if (start < 0) throw new Error('no turn');
    // When it was told what to do, and each time it was told more.
    const told = events.slice(start).filter(({ type, time, data }) => !(time > until) && (type === 'turn/start' || (type === 'user/message' && !NOTICES.has(data?.source?.kind))));
    for (const { time } of told) if (await this.wasVoice(parent, time, depth + 1)) return true;
    return false;
  }

  /** After a restart or a new load of the plugin nothing is known: the log is read, once. */
  async recover(agent, state) {
    let voice;
    try { voice = await this.wasVoice(agent); } catch { voice = this.host.suspect?.() ?? true; }
    // No call has told the language yet; the note that went to the main model with the task was in it.
    if (voice && !this.host.lang()) {
      const root = this.rootOf(agent);
      const events = root ? await this.log(root).catch(() => []) : [];
      this.lang = events.map(({ type, data }) => (type === 'user/message' ? langOfNote(data?.source) : undefined)).findLast(Boolean) ?? this.lang;
    }
    // Something may have been said meanwhile; that is newer.
    if (!state.known) Object.assign(state, { voice, known: true });
  }

  /** What the desktop tool answered: which application a handle is, and names for what is asked about later. */
  result(exec, result) {
    const sessionId = exec?.agent?.session?.id;
    if (exec?.name !== 'cua' || !sessionId) return;
    const { method, params } = isRecord(exec.arguments) ? exec.arguments : {};
    // Done only now: what was read while it was being done is no longer how things are.
    if (method !== undefined && !STILL.has(method)) this.moved(params?.appHandle);
    if (HOLDS.has(method) && params?.direction !== 'up') this.pressed(heldAs(sessionId, method, params), exec.callId, result);
    if (result && !result.isError) {
      if (method === 'releaseHeldInputs') this.letGo(sessionId);
      if (HOLDS.has(method) && params?.direction === 'up') this.held.delete(heldAs(sessionId, method, params));
    }
    const read = `${sessionId} ${exec.callId}`;
    const before = this.reads.get(read);
    this.reads.delete(read);
    const { value } = result ?? {};
    const handle = value?.appHandle;
    if (typeof handle !== 'string') return;
    if (typeof value.name === 'string') { this.apps.set(handle, { name: value.name, id: typeof value.bundleId === 'string' ? value.bundleId : undefined }); keep(this.apps); }
    const state = this.sessions.get(sessionId);
    // Whether it was selected for a voice task: what is allowed for a task is for an application of that task.
    if (typeof value.name === 'string' && state) { if (state.voice) state.selected.add(handle); else state.selected.delete(handle); keep(state.selected); }
    if (typeof value.tree !== 'string') return;
    const windows = this.trees.get(handle) ?? new Map();
    const window = value.windowId ?? '';
    const last = windows.get(window);
    windows.delete(window);
    // Of a conversation that is not at a voice task no names are kept, and later changes to them mean nothing here.
    if (state?.voice) windows.set(window, { names: readTree(value.tree, last?.names), snapshot: value.snapshotId, at: Date.now(), moves: before ?? this.moves.get(handle) ?? 0 });
    keep(windows, 20);
    this.trees.set(handle, windows);
    keep(this.trees);
  }

  /** A session holds nothing any more. */
  letGo(sessionId) { for (const [what, { by }] of this.held) if (by === sessionId) this.held.delete(what); }

  /** DSH says that it let go of all a session held. What is still being pressed waits for that, and is pressed after it. */
  released(sessionId, messages) {
    for (const { id, source } of Array.isArray(messages) ? messages : []) {
      if (source?.kind !== RELEASED || id === undefined || this.releases.has(id)) continue;
      this.releases.add(id);
      if (this.releases.size > KEPT) this.releases.delete(this.releases.values().next().value);
      for (const [what, { by, calls }] of this.held) {
        if (by !== sessionId) continue;
        for (const [call, answered] of calls) if (answered) calls.delete(call);
        if (!calls.size) this.held.delete(what);
      }
    }
  }

  /** A press was answered. Refused before it was made, it holds nothing; one made before it still does. */
  pressed(what, callId, result) {
    const calls = this.held.get(what)?.calls;
    if (!calls?.has(callId)) return;
    if (result?.isError && NOT_PRESSED.has(result.error?.info?.code)) { calls.delete(callId); if (!calls.size) this.held.delete(what); } else calls.set(callId, true);
  }

  /** Something was done in an application; without a handle, it may have been in any. */
  moved(handle) {
    for (const one of typeof handle === 'string' ? [handle] : this.apps.keys()) this.moves.set(one, (this.moves.get(one) ?? 0) + 1);
    keep(this.moves);
  }

  /** What is known of the element a step is for. `fresh`: read just now from the very state the step names, with nothing done there since. */
  element({ appHandle, windowId, snapshotId, elementId, target }) {
    const id = String(elementId ?? (typeof target === 'string' ? target : ''));
    const windows = this.trees.get(appHandle);
    if (!/^\d+$/.test(id) || !windows) return {};
    const read = [...windows.values()].find(({ snapshot }) => snapshot !== undefined && snapshot === snapshotId);
    const tree = read ?? (snapshotId === undefined ? windows.get(windowId ?? '') ?? [...windows.values()].at(-1) : undefined);
    return { label: tree?.names.get(Number(id)), fresh: Boolean(read) && read.moves === (this.moves.get(appHandle) ?? 0) && Date.now() - read.at <= READ_MS };
  }

  /** A step of the desktop tool goes ahead. */
  goes(exec) {
    const { method, params } = isRecord(exec.arguments) ? exec.arguments : {};
    const sessionId = exec.agent.session.id;
    if (method === 'getState') { this.reads.set(`${sessionId} ${exec.callId}`, this.moves.get(params?.appHandle) ?? 0); keep(this.reads); }
    if (STILL.has(method)) return;
    this.moved(params?.appHandle);
    // Let go only once DSH says so (`result`): it refuses what is held elsewhere.
    if (HOLDS.has(method) && params?.direction !== 'up') {
      const what = heldAs(sessionId, method, params);
      if (!this.held.has(what)) this.held.set(what, { by: sessionId, calls: new Map() });
      this.held.get(what).calls.set(exec.callId, false);
    }
  }

  // ------------------------------------------------------------ before a tool runs
  /** `next()`: what DSH and its other plugins say. Only what they allow is looked at; what they ask or refuse is theirs. */
  async preExecute(exec, next) {
    const sessionId = exec?.agent?.session?.id;
    if (!sessionId) return next();
    const own = this.of(sessionId);
    if (!own.known) await this.recover(exec.agent, own);
    // A module that was once imported stays within reach of the programs after it, whoever asked for it.
    const program = PROGRAMS.has(exec.name);
    if (program) {
      const code = text(exec.arguments?.code);
      own.past ||= reachesFurther(code);
      own.plans.set(exec.callId, cut(exec.arguments?.description, 200));
      if (own.plans.size > 20) own.plans.delete(own.plans.keys().next().value);
    }
    const decision = await next();
    if (decision?.kind !== 'allow') return decision;
    const step = own.voice ? this.step(exec, own) : undefined;
    if (!step) { if (exec.name === 'cua') this.goes(exec); return decision; }
    const root = this.rootOf(exec.agent);
    if (!root) return { kind: 'deny', reason: NOBODY };
    const state = this.of(root.session.id);
    if (step.grant) step.grant = `${own.task} ${step.grant}`;
    // One question at a time: the answer to the first may settle the second.
    const turn = state.line.then(async () => {
      const said = await this.decide(exec, root, state, step, decision);
      if (said.kind === 'allow' && exec.name === 'cua') this.goes(exec);
      return said;
    });
    state.line = turn.catch(() => {});
    return turn;
  }

  /** What there is to ask about; undefined when nothing. */
  step(exec, own) {
    const { name } = exec;
    const args = isRecord(exec.arguments) ? exec.arguments : {};
    if (FREE.has(name)) return undefined;
    if (SHELLS.has(name)) {
      const command = text(args.command);
      const cwd = this.host.cwd?.(exec.agent);
      const given = Object.entries(args).filter(([key, value]) => value !== undefined && value !== null && !['command', 'description', 'timeoutMs', 'timeout', 'run_in_background'].includes(key) && !(key === 'workdir' && cwd && path.resolve(cwd, String(value)) === path.resolve(cwd)));
      const raised = given.some(([key]) => key === 'sandbox_permissions');
      if (readsOnly(command) && given.every(([key]) => key === 'workdir')) return undefined;
      // More rights are never part of "allow all commands".
      return { kind: 'bash', grant: raised ? undefined : 'bash', detail: command, given, raised, risky: RISKY_COMMAND.test(command) };
    }
    if (FILES.has(name)) return this.files(args);
    if (PROGRAMS.has(name)) return own.past ? { kind: 'program', grant: 'program', detail: text(args.code), risky: RISKY_COMMAND.test(text(args.code)) } : undefined;
    if (name === 'cua') {
      if (FREE_DESKTOP.has(args.method)) return undefined;
      return this.desktop(args, own, own.plans.get(exec.rootCallId));
    }
    return { kind: 'other', tool: name, grant: `tool ${name}`, detail: text(args), risky: soundsRisky(`${name} ${text(args)}`) };
  }

  /** Which file, and what would become of it. */
  files(args) {
    const patch = args.patch ?? args.input;
    const step = { kind: 'files', grant: 'files', risky: false };
    if (patch !== undefined) {
      const files = [...text(patch).matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): .*$/gm)].map(([line]) => line.slice(4));
      return { ...step, detail: files.join('\n'), changes: text(patch), risky: files.some((file) => file.startsWith('Delete')) };
    }
    const file = args.file_path ?? args.path;
    const before = args.old_string ?? args.old_str;
    const after = args.new_string ?? args.new_str;
    const writes = args.content ?? args.file_text;
    if (file === undefined || (before === undefined && after === undefined && writes === undefined)) return { ...step, detail: file !== undefined && Object.keys(args).length === 1 ? text(file) : text(args) };
    const lines = (sign, what) => (text(what) ? text(what).split('\n').map((line) => `${sign} ${line}`) : []);
    return { ...step, detail: text(file), ...(typeof writes === 'string' ? { writes } : { changes: [...lines('-', before), ...lines('+', after)].join('\n') }) };
  }

  /** A step of the desktop tool. What it goes to is what the tool holds behind the handle, not what a model calls it. */
  desktop({ method, params }, own, plan) {
    const given = isRecord(params) ? params : {};
    const typed = typeof given.text === 'string' ? given.text : typeof given.value === 'string' ? given.value : undefined;
    // Words in a field have no effect yet; a line break in them may be the "send" of a chat.
    if ((method === 'typeText' || method === 'paste' || method === 'setValue') && typed !== undefined && !/[\r\n]/.test(typed) && !this.held.size) return undefined;
    const { label } = this.element(given);
    const app = this.apps.get(given.appHandle);
    const key = typeof given.key === 'string' ? given.key : undefined;
    const sends = /^(return|enter|kp_?enter|numpad_?enter|delete|forward_?delete)$/i.test(key ?? '') || typed !== undefined;
    // What has no name that can be read cannot be told from "Delete": it is asked about each time.
    const nameless = (given.elementId !== undefined || typeof given.target === 'string') && !hasName(label);
    return {
      kind: 'desktop', method, params: given, call: own.call, app: app?.name, key, typed, plan, label,
      grant: app === undefined || nameless || !own.selected.has(given.appHandle) ? undefined : `desktop ${app.id ?? app.name}`,
      risky: sends || planRisky(plan) || soundsRisky(given.action, label),
      // Where it goes to something without a name, any word of the program's counts: "buy" may be the button.
      blind: !hasName(label) && soundsRisky(plan),
      // It writes "buy milk" down. Whatever may be more than that is asked about, also when everything is allowed for the task.
      noted: planNotes(plan),
    };
  }

  /**
   * How a step stands to "allow this application for this call", worked out at the moment it would run: the application
   * may be another by now, its names may have been read long ago, and the call may be over.
   * @returns `offer` the application it can be allowed for; `allowed` when it is, `passes` when nothing about this step has to be asked.
   */
  inCall({ kind, method, params, call, plan }) {
    const now = this.host.callId?.();
    const app = kind === 'desktop' ? this.apps.get(params.appHandle) : undefined;
    if (!app || now === undefined || call !== now || !mayAllow(app)) return {};
    if (this.allowed.call !== now || !this.allowed.apps.has(app.id)) return { offer: { ...app, call: now } };
    return { allowed: true, passes: !planRisky(plan) && !soundsRisky(params.action) && this.plain({ method, params, plan }) };
  }

  /** Whether a step is one of the harmless ones, by what was read of its element just now. */
  plain({ method, params, plan }) {
    const { label, fresh } = this.element(params);
    return plainStep({ method, params, row: fresh ? label : undefined, held: this.held.size > 0, noted: planNotes(plan) });
  }

  request(step, w, { offer, allowed } = {}) {
    const app = step.app === undefined ? w.unknown : called(step.app);
    const what = step.key ? w.key(step.key) : step.typed !== undefined ? w.type : { click: w.click, invoke: w.click, drag: w.drag }[step.method] ?? w.act;
    const lines = step.kind === 'desktop'
      ? [step.label ? asIs(cut(step.label, 160)) : step.typed !== undefined ? asIs(cut(step.typed, 400)) : step.key ? '' : w.unseen, step.plan ? `${w.why}${step.plan}` : '']
      : this.shown(step, w);
    const all = step.grant && (step.kind === 'desktop' ? w.all.desktop(app) : w.all[step.kind]);
    const forCall = offer && w.app(called(offer.name));
    return {
      all, forCall,
      question: {
        id: 'modelgo-voice', header: w.header, multiSelect: false,
        question: step.kind === 'desktop' ? w.desktop(what, app) : step.kind === 'other' ? w.other(step.tool) : w[step.kind],
        detail: [...lines, step.risky || step.blind || step.noted ? w.again : allowed ? w.still : ''].filter(Boolean).join('\n\n'),
        options: [{ label: w.once, description: w.onceAbout }, ...(forCall ? [{ label: forCall, description: w.appAbout(offer.id) }] : []), ...(all ? [{ label: all, description: w.allAbout }] : []), { label: w.no, description: w.noAbout }],
      },
    };
  }

  /** What a command, a program or a change to a file is, long ones with a word on how much is left out. */
  shown({ detail, writes, changes, given = [], raised }, w) {
    const some = (whole, chars, lines) => { const { part, left } = begin(whole, chars, lines); return [asIs(part), left ? w.cut(left) : '']; };
    return [
      ...some(detail, SHOWN.command),
      ...(writes === undefined ? [] : [w.writes, ...some(writes, SHOWN.chars, SHOWN.lines)]),
      ...(changes ? [w.changes, ...some(changes, SHOWN.chars, SHOWN.lines)] : []),
      ...(given.length ? [w.given, asIs(given.map(([key, value]) => `${w.names[key] ?? key}: ${cut(text(value), 400)}`).join('\n'))] : []),
      raised ? w.raised : '',
    ];
  }

  async decide(exec, root, state, step, decision) {
    if (exec.signal?.aborted) return { kind: 'cancel' };
    if (!step.risky && !step.blind && step.grant && state.grants.has(step.grant) && (!step.noted || this.plain(step))) return decision;
    const inCall = this.inCall(step);
    if (!step.risky && inCall.passes) return decision;
    if (!this.host.ask) return { kind: 'deny', reason: NOBODY };
    const w = WORDS[this.host.lang() ?? this.lang] ?? WORDS.en;
    const { question, all, forCall } = this.request(step, w, inCall);
    let answer;
    try {
      const { answers } = await this.host.ask({ agent: root, questions: [question], ...(exec.signal ? { signal: exec.signal } : {}) });
      answer = answers?.find?.(({ id }) => id === question.id);
    } catch {
      return exec.signal?.aborted ? { kind: 'cancel' } : { kind: 'deny', reason: NOBODY };
    }
    if (exec.signal?.aborted) return { kind: 'cancel' };
    const chosen = answer?.selected?.length === 1 && !answer.custom ? answer.selected[0] : undefined;
    if (all && chosen === all) { state.grants.add(step.grant); if (state.grants.size > 100) state.grants.delete(state.grants.values().next().value); return decision; }
    if (forCall && chosen === forCall) {
      const { call, id } = inCall.offer;
      // Another call by now, or none: the click was for that one, and allows this step.
      if (this.host.callId?.() === call) { if (this.allowed.call !== call) this.allowed = { call, apps: new Set() }; this.allowed.apps.add(id); }
      return decision;
    }
    if (chosen === w.once) return decision;
    // Words instead of a choice are not a yes; the main model gets them to act on.
    return { kind: 'deny', reason: answer?.custom ? `${REFUSED} The user wrote: ${cut(answer.custom, 500)}` : REFUSED };
  }
}
