/**
 * The floating bar of a voice call: while another application is in front, a small card in a corner of the screen says
 * what the call is at, stops the task and turns the microphone off and on. macOS draws it from a fixed script
 * (lib/voice-bar-script.js); here is what it is told, what it may say back, and how long it lives.
 *
 * Told are words of this file and the number of a step, and nothing else: no title, no word of a model, no name of a
 * file, an application or a website. Heard are `stop`, `mic-off` and `mic-on`. There is no way to allow anything from it.
 * `mic-on` is only passed on to the window with the call, which turns its microphone on itself.
 */
import { spawn } from 'node:child_process';
import { BAR_SCRIPT } from './voice-bar-script.js';

/** zh, en, ja, ko. The width is fixed: scripts/smoke-bar.mjs measures that each fits. */
const WORDS = Object.freeze({
  connecting: ['正在连接', 'Connecting', '接続中', '연결 중'],
  reconnecting: ['连接断了，正在重连', 'Connection lost, reconnecting', '接続が切れました。再接続中', '연결이 끊겨 다시 연결하는 중'],
  lost: ['语音断了，任务还在做', 'Voice lost, task still running', '音声は切断、作業は継続中', '음성은 끊겼고 작업은 계속됨'],
  needsYou: ['请回 DSH 点确认', 'Go back to DSH to confirm', 'DSH に戻って確認してください', 'DSH로 돌아가 확인하세요'],
  stopping: ['正在停止…', 'Stopping…', '停止しています…', '중지하는 중…'],
  stuck: ['还没停下，请回 DSH 停止', 'Not stopped yet, stop it in DSH', '未停止です。DSH で停止を', '아직 안 멈춤. DSH에서 중지하세요'],
  speaking: ['正在回答', 'Answering', '回答中', '답변 중'],
  announcing: ['正在播报结果', 'Telling the result', '結果をお知らせ中', '결과를 알리는 중'],
  hearing: ['正在听你说', 'Hearing you', 'お話を聞いています', '말씀을 듣는 중'],
  queued: ['在排队，主模型还在忙', 'Queued, main model is busy', '順番待ちです', '대기 중입니다'],
  working: ['正在操作电脑', 'Using the computer', 'パソコンを操作中', '컴퓨터를 조작하는 중'],
  step: [(n) => `正在操作电脑，第 ${n} 步`, (n) => `Using the computer, step ${n}`, (n) => `パソコンを操作中：ステップ ${n}`, (n) => `컴퓨터를 조작하는 중, ${n}단계`],
  finished: ['已结束，回 DSH 看结果', 'Ended, see the result in DSH', '終了。結果は DSH で確認', '끝났습니다. DSH에서 결과 확인'],
  failed: ['没有做完，回 DSH 看原因', 'Not done, see why in DSH', '未完了。理由は DSH で確認', '완료되지 않음. DSH에서 확인'],
  background: ['后台还有任务在跑', 'Still running in the background', 'バックグラウンドで実行中', '백그라운드에서 실행 중'],
  listening: ['正在听', 'Listening', '聞いています', '듣는 중'],
  deaf: ['没有在听', 'Not listening', '聞いていません', '듣고 있지 않음'],
  micOn: ['麦克风已打开', 'Microphone on', 'マイクはオン', '마이크 켜짐'],
  micOff: ['麦克风已关闭', 'Microphone off', 'マイクはオフ', '마이크 꺼짐'],
  opening: ['正在打开麦克风', 'Microphone starting', 'マイクを準備中', '마이크 켜는 중'],
  stop: ['停止', 'Stop', '停止', '중지'],
});
const LANGS = ['zh', 'en', 'ja', 'ko'];
/** What the program may say, and what a word of it must have besides: a number, for some. */
const SAYS = Object.freeze({ ready: undefined, stop: undefined, 'mic-off': undefined, 'mic-on': 'turn', home: 'pid' });
/** From the start of the program to its first word. */
export const READY_MS = 8_000;
/** After it was told to end. */
export const GONE_MS = 1_000;
/** So many programs per call at most: the first and one more. */
export const STARTS = 2;
/** More than this without an end of a line is not from the script. */
const MAX_LINE = 1_000;

/** All words of a language, for checks of their width. */
export const barWords = (lang) => { const at = Math.max(0, LANGS.indexOf(lang)); return Object.fromEntries(Object.entries(WORDS).map(([key, words]) => [key, typeof words[at] === 'function' ? words[at](999) : words[at]])); };

/** Which line a call's state is, as a key of the words, and its tone. `seen`: the user has been back since the task ended. */
export function barState(view, seen = false) {
  const { phase, task = {} } = view;
  const open = task.open === true;
  // First what only the user can do.
  if (task.stopping === 'stuck') return ['stuck', 'ask'];
  if (task.stopping) return ['stopping', 'wait'];
  if (task.state === 'waiting') return ['needsYou', 'ask'];
  if (phase === 'connecting') return ['connecting', 'wait'];
  if (phase === 'reconnecting') return ['reconnecting', 'wait'];
  if (view.problem) return ['lost', 'wait'];
  if (phase === 'speaking' || phase === 'announcing') return [phase, 'wait'];
  if (phase === 'hearing' && view.mic && !view.muted && !view.opening) return ['hearing', 'hear'];
  if (open) return task.state === 'queued' ? ['queued', 'wait'] : [Number.isInteger(task.step) && task.step > 0 ? 'step' : 'working', 'work'];
  if (!seen && task.state === 'failed') return ['failed', 'ask'];
  if (!seen && task.state === 'finished') return [task.more ? 'background' : 'finished', 'work'];
  if (!view.mic || view.muted) return ['deaf', 'wait'];
  return view.opening ? ['opening', 'wait'] : ['listening', 'hear'];
}

/** What the script is told: only words from above. */
export function barMessage(view, lang, seen) {
  const at = LANGS.includes(lang) ? LANGS.indexOf(lang) : 1;
  const [key, tone] = barState(view, seen);
  const words = WORDS[key][at];
  // While it is being turned on the switch is on already, so that a press turns it off; but it does not say that it is.
  const mic = view.mic === true && view.muted !== true;
  const opening = mic && view.opening === true;
  return {
    text: typeof words === 'function' ? words(Math.min(999, view.task.step)) : words, tone, mic, opening, turn: Number.isInteger(view.turn) ? view.turn : 0,
    micText: WORDS[opening ? 'opening' : mic ? 'micOn' : 'micOff'][at], stopText: WORDS.stop[at],
    // As with the stop key: where nothing is under way there is nothing to stop.
    canStop: view.task?.open === true || view.phase === 'speaking' || view.phase === 'announcing',
  };
}

/** The program, a part of macOS: always the same script, nothing of DSH's environment, where keys may be, and no shell. */
export function startBar() {
  const { HOME, USER, TMPDIR } = process.env;
  return spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', BAR_SCRIPT], { cwd: '/', stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', HOME, USER, TMPDIR } });
}

/** ASCII only, so that a piece of a line never ends inside a letter. */
const lineOf = (message) => `${JSON.stringify(message).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

/** The bar of one call. Whatever happens to it, the call goes on. */
export class VoiceBar {
  /**
   * @param options.start - starts the program ({@link startBar}).
   * @param options.view - `()`: the call's state now.
   * @param options.act - `(action, turn)`: the user pressed `stop`, `mic-off` or `mic-on`; `turn`: the microphone's switch as the bar showed it then.
   * @param options.lost - it is gone and will not be started again.
   */
  constructor({ start, view, act, lang, lost = () => {}, log = () => {}, timers = globalThis }) {
    Object.assign(this, { start, view, act, lang, lost, log, timers, starts: 0, over: false, ready: false });
    /** Of the window with the call. Until the page has said so it counts as in front. */
    this.away = false;
    this.hidden = false;
    /** When the page saw that, by the clock of this computer. The script needs it to know which application the window belongs to. */
    this.at = 0;
    /** The application that window belongs to, once a program has seen it: the one after it need not find out again. */
    this.home = undefined;
    /** After a stop there is nothing to show until there is something new. */
    this.stopped = false;
    this.seen = true;
    this.open();
  }

  open() {
    if (this.over || this.child) return;
    if (this.starts >= STARTS) { this.lost(); return; }
    this.starts += 1;
    this.ready = false;
    this.said = undefined;
    let child;
    try { child = this.start(); } catch (error) { this.log(`voice: no floating bar: ${error?.code ?? 'FAILED'}`); this.open(); return; }
    this.child = child;
    let rest = '';
    const gone = (why) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.ready = false;
      this.timers.clearTimeout(this.readyTimer);
      child.kill('SIGKILL');
      if (this.over) return;
      this.log(`voice: the floating bar is gone (${why})`);
      this.open();
    };
    this.gone = gone;
    this.readyTimer = this.timers.setTimeout(() => gone('no answer'), READY_MS);
    this.readyTimer?.unref?.();
    child.once('error', (error) => gone(error?.code ?? 'error'));
    child.once('exit', (code, signal) => gone(`exit ${signal ?? code}`));
    child.stdin.on('error', () => gone('closed'));
    child.stdout.on('error', () => gone('closed'));
    child.stdout.on('data', (data) => {
      if (this.child !== child) return;
      const lines = (rest + data).split('\n');
      rest = lines.pop();
      for (const line of [...lines, rest]) if (line.length > MAX_LINE) { gone('not its words'); return; }
      // What one line leads to may be the end of this program: the lines after it are nobody's then.
      for (const line of lines) if (this.child === child) this.hear(line);
    });
    // It says no more, though it may still be there.
    for (const end of ['end', 'close']) child.stdout.once(end, () => { if (!this.over) gone('silent'); });
  }

  hear(line) {
    let one;
    try { one = JSON.parse(line); } catch { return; }
    const word = one?.do;
    if (typeof word !== 'string' || !Object.hasOwn(SAYS, word)) return;
    const more = SAYS[word];
    if (Object.keys(one).join() !== (more ? `do,${more}` : 'do') || (more && !(Number.isSafeInteger(one[more]) && one[more] >= 0))) return;
    if (word === 'ready' && !this.ready) { this.ready = true; this.timers.clearTimeout(this.readyTimer); this.tell(); return; }
    if (!this.ready || this.over || word === 'ready') return;
    if (word === 'home') { this.home = one.pid; return; }
    // With no task it was an answer that was cut off: the talk goes on, and so does the bar.
    if (word === 'stop' && this.view().task?.open) this.stopped = true;
    try { this.act(word, one.turn); } catch (error) { this.log(`voice: ${word} from the floating bar: ${error?.message}`); }
    this.tell();
  }

  /** The page says whether its window was in front `at` that time, and whether it could be seen at all. */
  front({ focused, hidden, at }) {
    // One that was held up on its way is not news.
    if (at < this.at) return;
    this.at = at;
    this.away = !focused;
    this.hidden = hidden;
    if (focused) { this.stopped = false; this.seen = true; }
    this.tell();
  }

  /** The call's state may have changed. */
  tell() {
    if (this.over || !this.ready) return;
    const view = this.view();
    const { task } = view;
    // Something new was given to do, or a task was stopped, whoever stopped it.
    if (task.open && !this.wasOpen) { this.stopped = false; this.seen = false; }
    if (!task.open && this.wasOpen && task.state === 'stopped') this.stopped = true;
    this.wasOpen = task.open;
    if (view.phase === 'hearing' && !task.open) this.seen = true;
    // A stop that did not work is not over.
    const show = !this.stopped || Boolean(task.stopping) || (task.open && task.state === 'waiting');
    const line = lineOf({ show, away: this.away, hidden: this.hidden, at: this.at, ...(this.home ? { home: this.home } : {}), ...barMessage(view, this.lang, this.seen) });
    if (line === this.said) return;
    this.said = line;
    // It reads no more: it hangs.
    if (this.child.stdin.writableLength > 64 * 1024) { this.gone('hangs'); return; }
    this.child.stdin.write(line);
  }

  /** The end of its input ends it; if not, it is ended. */
  close() {
    if (this.over) return;
    this.over = true;
    this.timers.clearTimeout(this.readyTimer);
    const { child } = this;
    if (!child) return;
    const timer = this.timers.setTimeout(() => child.kill('SIGKILL'), GONE_MS);
    timer?.unref?.();
    child.once('exit', () => this.timers.clearTimeout(timer));
    try { child.stdin.end(); } catch { child.kill('SIGKILL'); }
  }
}
