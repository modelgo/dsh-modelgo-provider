/**
 * "Allow this application for this call" (lib/voice-gate.js): which applications it is offered for, and which steps in
 * an allowed one go ahead without a question. An application is told by its bundle identifier as DSH's desktop tool
 * reports it for the handle a step is sent to, never by a name a model gives.
 *
 * Both lists lean one way: what is not known to be a plain step is asked about each time.
 */

/** Never offered. Beginnings of bundle identifiers, in lower case; each also covers what follows after a dot or a dash. */
const EXCLUDED = [
  // Chat, calls and meetings.
  'com.tencent.xinwechat', 'com.tencent.qq', 'com.tencent.weworkmac', 'com.tencent.meeting', 'com.tencent.tencentmeeting', 'com.electron.lark', 'com.larksuite', 'com.bytedance.macos.feishu', 'com.bytedance.lark', 'com.alibaba.dingtalkmac', 'com.alibaba.alitalk', 'com.taobao.aliworkbench',
  'com.tinyspeck.slackmacgap', 'com.microsoft.teams', 'com.microsoft.teams2', 'com.microsoft.skypeforbusiness', 'com.skype.skype', 'com.hnc.discord', 'ru.keepcoder.telegram', 'org.telegram', 'com.tdesktop.telegram', 'net.whatsapp', 'desktop.whatsapp', 'com.apple.mobilesms', 'com.apple.ichat', 'com.apple.messages', 'com.apple.facetime',
  'org.whispersystems.signal-desktop', 'jp.naver.line', 'com.linecorp', 'com.kakao', 'us.zoom', 'com.viber', 'com.facebook', 'com.meta', 'mattermost', 'im.riot', 'io.element', 'com.cisco.webex', 'cisco-systems.spark', 'com.webex', 'com.google.chat', 'chat.rocket', 'com.wechat', 'com.openai', 'com.anthropic',
  // Mail.
  'com.apple.mail', 'com.microsoft.outlook', 'com.readdle.smartemail', 'com.readdle.sparkdesktop', 'it.bloop.airmail2', 'it.bloop.airmail', 'org.mozilla.thunderbird', 'com.tencent.foxmail', 'com.superhuman', 'com.mimestream', 'io.canarymail', 'ch.protonmail', 'com.netease.macmail', 'com.freron.mailmate', 'com.postbox-inc.postbox',
  // Paying, banks, shops.
  'com.alipay', 'com.apple.passbook', 'com.apple.wallet', 'com.apple.appstore', 'com.ledger', 'io.trezor', 'com.paypal', 'com.stripe', 'com.coinbase', 'com.binance', 'exodusmovement.exodus', 'com.valvesoftware.steam', 'com.epicgames',
  // Passwords and keys.
  'com.1password', 'com.agilebits', 'com.bitwarden', 'com.lastpass', 'com.dashlane', 'org.keepassxc', 'com.markmcguill.strongbox', 'in.sinew.enpass-desktop', 'com.apple.passwords', 'com.apple.keychainaccess', 'com.nordpass', 'me.proton.pass', 'com.authy',
  // Terminals, editors, and what runs scripts.
  'com.apple.terminal', 'com.googlecode.iterm2', 'dev.warp', 'net.kovidgoyal.kitty', 'org.alacritty', 'io.alacritty', 'com.github.wez.wezterm', 'com.mitchellh.ghostty', 'co.zeit.hyper', 'org.tabby', 'com.termius', 'com.panic', 'com.microsoft.vscode', 'com.microsoft.vscodeinsiders', 'com.visualstudio', 'com.vscodium', 'com.todesktop.230313mzl4w4u92', 'com.exafunction.windsurf', 'com.trae', 'com.bytedance.trae',
  'com.jetbrains', 'com.google.android.studio', 'com.apple.dt', 'com.sublimetext', 'dev.zed', 'com.macromates', 'com.barebones.bbedit', 'org.vim', 'org.gnu.emacs', 'com.neovide', 'com.coteditor', 'com.github.atom', 'com.stablyai.orca', 'com.apple.scripteditor2', 'com.apple.automator', 'com.apple.shortcuts', 'com.apple.console', 'com.docker', 'com.postmanlabs', 'com.tinyapp.tableplus',
  // The system itself, and the windows it asks for a password in.
  'com.apple.systempreferences', 'com.apple.systemsettings', 'com.apple.preferences', 'com.apple.preference', 'com.apple.securityagent', 'com.apple.localauthentication', 'com.apple.authenticationservices', 'com.apple.usernotificationcenter', 'com.apple.notificationcenterui', 'com.apple.controlcenter', 'com.apple.coreservicesuiagent', 'com.apple.coreservices', 'com.apple.installer', 'com.apple.loginwindow', 'com.apple.dock', 'com.apple.spotlight', 'com.apple.systemuiserver', 'com.apple.diskutility', 'com.apple.activitymonitor', 'com.apple.migrateassistant', 'com.apple.bootcampassistant', 'com.apple.backup',
  // Whole other computers in a window.
  'com.apple.screensharing', 'com.apple.remotedesktop', 'com.apple.screencontinuity', 'com.microsoft.rdc', 'com.parallels', 'com.vmware', 'com.utmapp', 'org.virtualbox', 'com.teamviewer', 'com.philandro.anydesk', 'com.realvnc', 'com.carriez.rustdesk',
  // Browsers: any site may be in them. Their installed web apps begin alike.
  'com.apple.safari', 'com.apple.safaritechnologypreview', 'com.google.chrome', 'org.chromium', 'com.microsoft.edgemac', 'org.mozilla', 'com.brave', 'company.thebrowser', 'com.operasoftware', 'com.vivaldi', 'com.kagi', 'com.duckduckgo', 'org.torproject', 'ai.perplexity', 'net.imput.helium', 'app.zen-browser', 'com.sigmaos', 'com.tencent.qqbrowser', 'com.quark', 'com.sogou', 'com.qihoo', 'com.360', 'com.naver.whale', 'ru.yandex.desktop.yandex-browser',
  // DSH, and its helper for the desktop.
  'com.deepseek',
];
/** What an identifier or a name often says about an application no list has. It only ever takes the offer away. */
const EXCLUDED_WORDS = /(bank|wallet|alipay|payment|paypal|mail|messenger|messages?|chat|whatsapp|telegram|password|passkey|keychain|authenticator|vault|terminal|console|shell|browser|chrome|firefox|safari|webkit|crypto|trading|remote ?desktop|deepseek|harness|electron$|银行|支付|钱包|邮件|邮箱|信箱|微信|聊天|密码|终端|浏览器|證券|证券|銀行|メール|パスワード|ブラウザ|은행|결제|메일|비밀번호|브라우저)/i;

/** Whether the user may be offered to allow an application for the call. Without an identifier it is not known which one it is. */
export function mayAllow({ id, name } = {}) {
  if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || !id.includes('.')) return false;
  const low = id.toLowerCase();
  if (EXCLUDED.some((known) => low === known || (low.startsWith(known) && /[.-]/.test(low[known.length])))) return false;
  return !EXCLUDED_WORDS.test(low) && !EXCLUDED_WORDS.test(plain(name));
}

/** As it is read, not as it is written: full-width letters, invisible characters and `sendMessage`, `send_message`. */
const plain = (text) => String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/[_\-.]+/g, ' ');

/** Sending, deleting, paying, ordering, submitting, publishing, granting, in the languages of this plugin and the commonest others. */
const RISKY = new RegExp([
  '发送|发出|寄出|送出|傳送|發送|发布|發佈|發布|发表|發表|投稿|公开|分享|共享|转发|轉寄|回复|回覆|群发|删除|刪除|移除|清空|清除|抹掉|卸载|解除安裝|废纸篓|垃圾桶|回收站|丢弃|捨棄|放弃更改|覆盖|覆蓋|替换|取代|还原|重置|重設|恢复出厂|付款|支付|付费|结账|結帳|购买|購買|买入|卖出|下单|订购|訂購|订阅|訂閱|充值|提现|打赏|转账|轉帳|汇款|匯款|提交|送交|申请|报名|授权|授權|允许|允許|同意|批准|信任|退出登录|注销|登出|安装|安裝|邀请|呼叫|拨打',
  '送信|送る|転送|返信|公開|投稿|共有|削除|消去|ゴミ箱|破棄|上書き|置き換え|リセット|支払|購入|注文|決済|振込|送金|申し込|提出|許可|承認|同意|ログアウト|インストール|招待|発信',
  '보내기|전송|전달|답장|게시|공유|삭제|지우기|제거|비우기|휴지통|버리기|덮어쓰|초기화|결제|구매|주문|송금|이체|구독|제출|신청|허용|승인|동의|로그아웃|설치|초대|전화',
  'отправ|удалить|купить|оплат|опублик|разреш',
].join('|') + '|\\b(send|sent|sending|resend|submit|post|reply|forward|publish|share|sharing|delete|remove|erase|discard|trash|bin|empty|clear|wipe|overwrite|replace|revert|reset|uninstall|install|pay|payment|purchase|buy|sell|checkout|check out|order|transfer|donate|subscribe|unsubscribe|withdraw|deposit|apply|register|sign up|sign out|log out|authori[sz]e|allow|grant|approve|accept|agree|trust|permit|invite|call|dial|destroy|kill|terminate|merge|push|deploy|release|upload|paperplane|arrow up|senden|löschen|kaufen|bezahlen|zahlen|absenden|bestellen|erlauben|envoyer|supprimer|acheter|payer|publier|autoriser|enviar|eliminar|borrar|comprar|pagar|publicar|permitir|excluir|apagar|autorizar|invia|elimina|acquista|paga|pubblica)\\b', 'iu');
/** Names that say nothing about what happens: it is in the text beside them, which is not looked at. */
const MUTE = /^(ok|okay|yes|no|y|n|confirm|continue|proceed|next|done|finish|go|start|run|execute|apply|save|close|button|menu item|image|icon|group|untitled|options?|好|好的|是|否|确定|確定|确认|確認|继续|繼續|下一步|完成|开始|開始|执行|執行|运行|應用|应用|保存|儲存|知道了|关闭|關閉|按钮|按鈕|图标|图像|はい|いいえ|続ける|次へ|完了|開始|実行|適用|保存|閉じる|確定|예|아니요|아니오|네|확인|계속|다음|완료|시작|실행|적용|저장|닫기)$/iu;

/**
 * What one row of the accessibility tree calls its element: its title or description, else its help or the hint in an
 * empty field. A value names only what is there to be read or written: "1" beside a box says that it is ticked.
 */
export function nameOf(row) {
  const quoted = '"((?:[^"\\\\]|\\\\.)*)"';
  const own = new RegExp(`^\\S+(?: (?:subrole=\\S+|disabled|focused|(?:expanded|selected|valueWritable|selectionWritable)(?:=\\w+)?))* ${quoted}`).exec(row)?.[1];
  const said = Object.fromEntries([...row.matchAll(new RegExp(` (= |[a-z]+=)${quoted}`, 'gi'))].map(([, key, text]) => [key.trim().replace(/(.)=$/, '$1'), text]));
  const value = /^AX(StaticText|Heading|TextField|TextArea|SearchField|ComboBox)\b/.test(row) ? said['='] : undefined;
  return (own || said.description || said.help || said.placeholder || value || '').replace(/\\u\{[0-9a-f]+\}|\\[nrt0]/gi, ' ').replace(/\\(.)/g, '$1').trim();
}

/** Whether a row names its element in words, and the words are of nothing that has to be asked about. */
export function harmlessElement(row) {
  if (typeof row !== 'string') return false;
  const name = plain(nameOf(row)).trim();
  // A glyph is no name.
  if (!/[\p{L}\p{N}]/u.test(name)) return false;
  const bare = name.replace(/[\s.…:：!！?？()（）]+$/u, '');
  if (MUTE.test(bare)) return false;
  // All of the row: its address, its help and its own actions too.
  return !RISKY.test(plain(row.replace(/\\[nrt]/g, ' ')));
}
export const soundsRisky = (text) => RISKY.test(plain(text));

/** Keys that move about or stand for a character. The space bar is none of them: it presses the button that has the focus. */
const KEYS = /^(tab|esc|escape|up|down|left|right|arrow_?(up|down|left|right)|(up|down|left|right)_?arrow|home|end|page_?up|page_?down|kp_\d|[\p{L}\p{N}])$/iu;
/**
 * Command with these keys, and nothing else held: C copies and A selects, which changes nothing; F opens a search field.
 * Not X or V (they change the text), Z (it changes something back), S (it writes a file), W and Q (they close), N, O, P.
 */
const SHORTCUTS = /^[caf]$/i;
/** Default press, and what only shows or moves. Confirm, Delete and an application's own actions are not here. */
const ACTIONS = /^(AX)?(Press|Pick|ShowMenu|ScrollToVisible|Cancel|Raise|Increment|Decrement)$/;

/**
 * Whether a step in an allowed application goes ahead without a question.
 * @param step.row - what the tree has for the element the step is for: undefined without one, or when it may be out of date.
 * @param step.held - whether a key or a mouse button is being held down, which changes what everything else means.
 */
export function plainStep({ method, params = {}, row, held = false }) {
  // System input goes to whatever is in front, not to the application the step names.
  if (held || params.useSystemInput) return method === 'sendKeyEvent' && params.direction === 'up' && !params.useSystemInput;
  const modifiers = Array.isArray(params.modifiers) ? params.modifiers.map((name) => String(name).toLowerCase()) : params.modifiers === undefined ? [] : ['?'];
  switch (method) {
    case 'click': return params.x === undefined && params.y === undefined && !modifiers.length && harmlessElement(row);
    case 'invoke': return harmlessElement(row);
    case 'performAction': return ACTIONS.test(String(params.action)) && (params.argument ?? null) === null && harmlessElement(row);
    // Text is let through or asked about before it comes to this; here it is a box ticked or a slider moved.
    case 'setValue': return ['boolean', 'number'].includes(typeof params.value) && harmlessElement(row);
    case 'pressKey': {
      const key = String(params.key);
      const others = modifiers.filter((name) => name !== 'shift');
      if (!others.length) return KEYS.test(key);
      return modifiers.length === 1 && /^(command|cmd)$/.test(modifiers[0]) && SHORTCUTS.test(key);
    }
    case 'sendKeyEvent': return params.direction === 'up';
    // A drag has places and no names; a mouse button goes down wherever the pointer is.
    default: return false;
  }
}
