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
 * DSH's question service asks, not its approvals: in the "full access" mode those refuse everything without asking.
 */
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
const FILES = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor']);
const SHELLS = new Set(['bash', 'pwsh', 'bash_persistent', 'pwsh_persistent']);
/** Programs whose calls to other tools come by here one by one; only what they reach past those tools is asked about. */
const PROGRAMS = new Set(['run_code', 'cua_run_code']);
const PAST_THE_TOOLS = /\b(import|require|process|fetch|WebSocket|EventSource|XMLHttpRequest|globalThis|global|constructor|Function|eval|Worker)\b/;

const READS = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'mdfind', 'echo', 'printf', 'whoami', 'uname', 'sw_vers', 'which', 'file', 'stat', 'du', 'df', 'cut', 'tr', 'nl', 'diff', 'cmp', 'jq', 'basename', 'dirname', 'realpath', 'readlink', 'ps', 'cd', 'true', 'test', 'sleep', 'md5', 'shasum']);
const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog']);

/** Whether a shell command can only read. Anything it is not sure about is a no. */
export function readsOnly(command) {
  if (typeof command !== 'string') return false;
  const plain = command.replace(/\s*(2>&1|[12&]?>\s*\/dev\/null)/g, ' ');
  if (/[`<>(){}\\]|\$\(|(^|[^&])&([^&]|$)/.test(plain)) return false;
  return plain.split(/&&|\|\||[;|\n]/).every((part) => {
    const words = part.trim().split(/\s+/);
    const [name, ...rest] = words;
    if (!name) return true;
    if (name === 'git') return GIT_READS.has(rest[0]) && !rest.some((word) => /^(--output|--ext-diff|-o)/.test(word));
    if (!READS.has(name)) return false;
    if (name === 'find') return !rest.some((word) => /^-(exec|ok|delete|fprint|fls)/.test(word));
    if (name === 'rg') return !rest.some((word) => word.startsWith('--pre'));
    return true;
  });
}

const RISKY_COMMAND = /\b(rm|rmdir|unlink|trash|shred|truncate|dd|diskutil|mkfs\w*|sudo|kill|killall|pkill|shutdown|reboot|launchctl|osascript|mail|sendmail|mutt|msmtp|ssh|scp|sftp|rsync)\b|-delete\b|\bgit\s+(\S+\s+)*?(push|reset|clean|restore|checkout|rebase|branch\s+-D|stash\s+(drop|clear))\b|\b(publish|unpublish)\b|\bgh\s+\w+\s+(create|merge|close|delete|comment|edit|review)\b|\bgh\s+api\b|\bcurl\b.*\s(-X|--request|-d|--data\S*|-F|--form|-T|--upload-file|--json)|\bwget\b.*--(post|method|body)|\b(kubectl|terraform|docker|helm)\b.*\b(delete|destroy|apply|rm|rmi|prune|uninstall)\b|\b(drop|delete\s+from|truncate)\s+(table|database|\w+)\b|\bmailto:/i;
const RISKY_WORDS = /发送|发出|寄出|发布|删除|移除|清空|移到废纸篓|付款|支付|购买|下单|提交|转账|汇款|送信|送る|投稿|公開|削除|消去|支払|購入|注文|振込|보내기|전송|게시|삭제|비우기|결제|구매|주문|송금|\b(send|submit|post|publish|share|delete|remove|erase|discard|trash|empty|pay|payment|purchase|buy|checkout|order|transfer|unsubscribe)\b/i;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cut = (text, most) => { const all = String(text ?? '').trim(); return all.length > most ? `${all.slice(0, most)}…` : all; };
/** DSH reads a question's detail as Markdown: what is asked about is shown as it is, in a block nothing in it can close. */
const asIs = (what) => { const all = String(what ?? '').trim(); if (!all) return ''; const fence = '`'.repeat(Math.max(2, ...(all.match(/`+/g) ?? []).map((run) => run.length)) + 1); return `${fence}\n${all}\n${fence}`; };
const text = (value) => { try { return typeof value === 'string' ? value : JSON.stringify(value, null, 1) ?? ''; } catch { return ''; } };

const WORDS = {
  zh: {
    header: '语音任务', bash: '要运行这条命令吗？', files: '要改动这个文件吗？', program: '要运行这段程序吗？', other: (tool) => `要使用工具“${tool}”吗？`, desktop: (what, app) => `要在“${app}”里${what}吗？`, click: '点击', key: (key) => `按下 ${key} `, type: '输入文字', drag: '拖动', act: '执行操作',
    once: '只允许这一次', onceAbout: '下一步再问', all: { bash: '这个任务里的命令都允许', files: '这个任务里改文件都允许', program: '这个任务里的程序都允许', other: '这个任务里都允许用它', desktop: (app) => `这个任务里在“${app}”中都允许` },
    allAbout: '看得出是发送、删除、付款的仍会再问，但不保证都能认出来', no: '不允许', noAbout: '不做这一步', again: '看起来是发送、删除或付款一类的操作。', unknown: '这个应用', unseen: '（没有读到按钮的名字，请看屏幕确认）', why: '它说要做：',
  },
  en: {
    header: 'Voice task', bash: 'Run this command?', files: 'Change this file?', program: 'Run this program?', other: (tool) => `Use the tool "${tool}"?`, desktop: (what, app) => `${what} in "${app}"?`, click: 'Click', key: (key) => `Press ${key}`, type: 'Type text', drag: 'Drag', act: 'Perform an action',
    once: 'Allow this once', onceAbout: 'Ask again for the next step', all: { bash: 'Allow commands for this task', files: 'Allow file changes for this task', program: 'Allow programs for this task', other: 'Allow it for this task', desktop: (app) => `Allow all in "${app}" for this task` },
    allAbout: 'What looks like sending, deleting or paying is still asked about, but not all of it can be recognised', no: 'Do not allow', noAbout: 'Leave this step out', again: 'This looks like sending, deleting or paying.', unknown: 'this app', unseen: '(The name of the button could not be read: please look at the screen)', why: 'It says it wants to: ',
  },
  ja: {
    header: '音声タスク', bash: 'このコマンドを実行しますか？', files: 'このファイルを変更しますか？', program: 'このプログラムを実行しますか？', other: (tool) => `ツール「${tool}」を使いますか？`, desktop: (what, app) => `「${app}」で${what}を行いますか？`, click: 'クリック', key: (key) => `${key} キーの入力`, type: '文字の入力', drag: 'ドラッグ', act: '操作',
    once: '今回だけ許可', onceAbout: '次の操作でまた確認します', all: { bash: 'このタスクのコマンドをすべて許可', files: 'このタスクのファイル変更をすべて許可', program: 'このタスクのプログラムをすべて許可', other: 'このタスクでは常に許可', desktop: (app) => `このタスクでは「${app}」での操作をすべて許可` },
    allAbout: '送信・削除・支払いと分かる操作はその都度確認しますが、すべてを見分けられるとは限りません', no: '許可しない', noAbout: 'この操作は行いません', again: '送信・削除・支払いにあたる操作のようです。', unknown: 'このアプリ', unseen: '（ボタンの名前を読み取れませんでした。画面でご確認ください）', why: '目的：',
  },
  ko: {
    header: '음성 작업', bash: '이 명령을 실행할까요?', files: '이 파일을 변경할까요?', program: '이 프로그램을 실행할까요?', other: (tool) => `도구 "${tool}"을(를) 사용할까요?`, desktop: (what, app) => `"${app}"에서 ${what} 작업을 할까요?`, click: '클릭', key: (key) => `${key} 키 입력`, type: '텍스트 입력', drag: '드래그', act: '조작',
    once: '이번만 허용', onceAbout: '다음 단계에서 다시 묻습니다', all: { bash: '이 작업의 명령을 모두 허용', files: '이 작업의 파일 변경을 모두 허용', program: '이 작업의 프로그램을 모두 허용', other: '이 작업에서 계속 허용', desktop: (app) => `이 작업에서 "${app}" 조작을 모두 허용` },
    allAbout: '전송, 삭제, 결제로 보이는 조작은 계속 묻지만 모두 알아볼 수 있는 것은 아닙니다', no: '허용 안 함', noAbout: '이 단계를 하지 않습니다', again: '전송, 삭제 또는 결제로 보이는 조작입니다.', unknown: '이 앱', unseen: '(버튼 이름을 읽지 못했습니다. 화면에서 확인해 주세요)', why: '하려는 일: ',
  },
};

/** What the main model reads in place of a result. */
const REFUSED = 'The user did not allow this step of the voice task. Do not try to reach the same effect another way. Go on without it, or stop and say plainly what was not done.';
const NOBODY = 'This step of a voice task needs the user\'s click, and there was no DSH window to ask in. It was not carried out. Stop and say so.';

export class VoiceGate {
  /**
   * @param host - `agent(sessionId)`, `isRoot(agent)`, `ask(request)` (DSH's `userQuestions.ask`; undefined without it),
   *   `lang()` of the last call.
   */
  constructor(host) { this.host = host; this.sessions = new Map(); }

  of(sessionId) {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = { voice: false, opening: false, grants: new Set(), apps: new Map(), trees: new Map(), plans: new Map(), past: false, line: Promise.resolve() };
      this.sessions.set(sessionId, state);
      // Sessions of a long-running DSH: the oldest is forgotten, never one with a voice task.
      if (this.sessions.size > 200) for (const [id, old] of this.sessions) if (!old.voice && id !== sessionId) { this.sessions.delete(id); break; }
    }
    return state;
  }

  /** Whose task a session works on: a subagent's calls belong to the conversation that started it. */
  rootOf(agent) {
    let at = agent;
    for (let i = 0; i < 20 && at && !this.host.isRoot(at); i += 1) at = this.host.agent(at.session?.header?.parentSession);
    return at;
  }

  // ------------------------------------------------------------ from the session's log
  sessionEvent(session, event) {
    if (!session?.id) return;
    if (event?.type === 'turn/start') {
      const state = this.of(session.id);
      state.opening = true;
      state.grants.clear();
      const agent = this.host.agent(session.id);
      const root = agent && !this.host.isRoot(agent) ? this.rootOf(agent) : undefined;
      if (root && root !== agent) state.voice = this.of(root.session.id).voice;
    } else if (event?.type === 'user/message') {
      const source = event.data?.source;
      const id = typeof source?.rpcId === 'string' ? source.rpcId : undefined;
      if (id === undefined) return;
      const state = this.of(session.id);
      if (id.startsWith(PREFIX)) state.voice = true;
      // Only the user's own words open an ordinary turn again; a retry or a reminder goes on with what was.
      else if (state.opening && source.kind === 'user') state.voice = false;
      state.opening = false;
    }
  }

  /** What the desktop tool answered: names for what is asked about later. */
  result(exec, result) {
    const sessionId = exec?.agent?.session?.id;
    if (exec?.name !== 'cua' || !sessionId || !this.sessions.get(sessionId)?.voice) return;
    const { value } = result ?? {};
    const state = this.of(sessionId);
    if (typeof value?.appHandle !== 'string') return;
    if (typeof value.name === 'string') state.apps.set(value.appHandle, value.name);
    if (typeof value.tree === 'string') state.trees.set(value.appHandle, value.tree);
  }

  // ------------------------------------------------------------ before a tool runs
  /** `next()`: what DSH and its other plugins say. Only what they allow is looked at; what they ask or refuse is theirs. */
  async preExecute(exec, next) {
    const sessionId = exec?.agent?.session?.id;
    if (!sessionId) return next();
    const own = this.of(sessionId);
    if (!own.voice && !this.host.isRoot(exec.agent)) { const root = this.rootOf(exec.agent); own.voice = Boolean(root && this.of(root.session.id).voice); }
    // A module that was once imported stays within reach of the programs after it, whoever asked for it.
    const program = PROGRAMS.has(exec.name);
    if (program) {
      const code = text(exec.arguments?.code);
      own.past ||= PAST_THE_TOOLS.test(code);
      own.plans.set(exec.callId, cut(exec.arguments?.description, 200));
      if (own.plans.size > 20) own.plans.delete(own.plans.keys().next().value);
    }
    const decision = await next();
    if (!own.voice || decision?.kind !== 'allow') return decision;
    const step = this.step(exec, own);
    if (!step) return decision;
    const root = this.rootOf(exec.agent);
    if (!root) return { kind: 'deny', reason: NOBODY };
    const state = this.of(root.session.id);
    // One question at a time: the answer to the first may settle the second.
    const turn = state.line.then(() => this.decide(exec, root, state, step, decision));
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
      return readsOnly(command) ? undefined : { kind: 'bash', grant: 'bash', detail: command, risky: RISKY_COMMAND.test(command) };
    }
    if (FILES.has(name)) {
      const detail = args.file_path ?? args.path ?? args.patch ?? args.input ?? args;
      return { kind: 'files', grant: 'files', detail: text(detail), risky: /^\*\*\* Delete File/m.test(text(args.patch ?? args.input)) };
    }
    if (PROGRAMS.has(name)) return own.past ? { kind: 'program', grant: 'program', detail: text(args.code), risky: RISKY_COMMAND.test(text(args.code)) } : undefined;
    if (name === 'cua') {
      if (FREE_DESKTOP.has(args.method)) return undefined;
      return this.desktop(args, own, own.plans.get(exec.rootCallId));
    }
    return { kind: 'other', tool: name, grant: `tool ${name}`, detail: text(args), risky: RISKY_WORDS.test(`${name.replaceAll('_', ' ')} ${text(args)}`) };
  }

  desktop({ method, params }, own, plan) {
    const given = isRecord(params) ? params : {};
    const app = own.apps.get(given.appHandle);
    const typed = typeof given.text === 'string' ? given.text : typeof given.value === 'string' ? given.value : undefined;
    // Words in a field have no effect yet; a line break in them may be the "send" of a chat.
    if ((method === 'typeText' || method === 'paste' || method === 'setValue') && typed !== undefined && !/[\r\n]/.test(typed)) return undefined;
    const label = given.elementId === undefined ? undefined : own.trees.get(given.appHandle)?.split('\n').find((line) => line.split(/[^\w.:-]+/).includes(String(given.elementId)))?.trim();
    const key = typeof given.key === 'string' ? given.key : undefined;
    const sends = /^(return|enter|kp_?enter|numpad_?enter|delete|forward_?delete)$/i.test(key ?? '') || typed !== undefined;
    return {
      kind: 'desktop', method, app, key, typed, plan, label,
      grant: app === undefined ? undefined : `desktop ${app}`,
      risky: sends || RISKY_WORDS.test(`${label ?? ''} ${given.action ?? ''} ${plan ?? ''}`),
    };
  }

  request(step, w) {
    const app = step.app ?? w.unknown;
    const what = step.key ? w.key(step.key) : step.typed !== undefined ? w.type : { click: w.click, invoke: w.click, drag: w.drag }[step.method] ?? w.act;
    const lines = step.kind === 'desktop'
      ? [step.label ? asIs(cut(step.label, 160)) : step.typed !== undefined ? asIs(cut(step.typed, 400)) : step.key ? '' : w.unseen, step.plan ? `${w.why}${step.plan}` : '']
      : [asIs(cut(step.detail, 8000))];
    const all = step.grant && (step.kind === 'desktop' ? w.all.desktop(app) : w.all[step.kind]);
    return {
      all,
      question: {
        id: 'modelgo-voice', header: w.header, multiSelect: false,
        question: step.kind === 'desktop' ? w.desktop(what, app) : step.kind === 'other' ? w.other(step.tool) : w[step.kind],
        detail: [...lines, step.risky ? w.again : ''].filter(Boolean).join('\n\n'),
        options: [{ label: w.once, description: w.onceAbout }, ...(all ? [{ label: all, description: w.allAbout }] : []), { label: w.no, description: w.noAbout }],
      },
    };
  }

  async decide(exec, root, state, step, decision) {
    if (exec.signal?.aborted) return { kind: 'cancel' };
    if (!step.risky && step.grant && state.grants.has(step.grant)) return decision;
    if (!this.host.ask) return { kind: 'deny', reason: NOBODY };
    const w = WORDS[this.host.lang()] ?? WORDS.en;
    const { question, all } = this.request(step, w);
    let answer;
    try {
      const { answers } = await this.host.ask({ agent: root, questions: [question], ...(exec.signal ? { signal: exec.signal } : {}) });
      answer = answers?.find?.(({ id }) => id === question.id);
    } catch {
      return exec.signal?.aborted ? { kind: 'cancel' } : { kind: 'deny', reason: NOBODY };
    }
    if (exec.signal?.aborted) return { kind: 'cancel' };
    const chosen = answer?.selected?.length === 1 && !answer.custom ? answer.selected[0] : undefined;
    if (all && chosen === all) { state.grants.add(step.grant); return decision; }
    if (chosen === w.once) return decision;
    // Words instead of a choice are not a yes; the main model gets them to act on.
    return { kind: 'deny', reason: answer?.custom ? `${REFUSED} The user wrote: ${cut(answer.custom, 500)}` : REFUSED };
  }
}
