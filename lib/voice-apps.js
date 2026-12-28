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
  'com.bytedance.ee.lark', 'com.weibo', 'com.sina.weibo', 'com.xingin', 'com.xiaohongshu', 'com.atebits', 'com.twitter', 'com.reddit', 'com.discord', 'com.alibaba.tongyi',
  // Social networks and communities, in their desktop applications and those for iPad, which run on a Mac under the same identifier.
  'com.zhihu', 'com.ss.iphone', 'com.bytedance.douyin', 'com.jiangjia.gif', 'com.kuaishou', 'com.douban.frodo', 'com.bilibili', 'tv.danmaku', 'com.ruguoapp.jike', 'com.baidu.tieba', 'com.wemomo', 'com.soulapp', 'com.yaymedialabs',
  'com.zhiliaoapp', 'com.burbn', 'com.toyopagroup', 'com.linkedin', 'com.tumblr', 'com.quora', 'xyz.blueskyweb', 'jcsalterego.sky', 'org.joinmastodon', 'com.tapbots.ivory', 'com.jonny.supermona', 'com.jonny.mona', 'com.thomasricouard.icecubesapp', 'com.soapboxsoftware.indigo', 'social.whalebird', 'com.sindresorhus.caprine', 'com.thinktimecreations.grids', 'com.codeux.apps.textual', 'com.jandi',
  // Mail.
  'com.apple.mail', 'com.microsoft.outlook', 'com.readdle.smartemail', 'com.readdle.sparkdesktop', 'it.bloop.airmail2', 'it.bloop.airmail', 'org.mozilla.thunderbird', 'com.tencent.foxmail', 'com.superhuman', 'com.mimestream', 'io.canarymail', 'ch.protonmail', 'com.netease.macmail', 'com.freron.mailmate', 'com.postbox-inc.postbox',
  // Paying, banks, shops.
  'com.alipay', 'com.apple.passbook', 'com.apple.wallet', 'com.apple.appstore', 'com.ledger', 'io.trezor', 'com.paypal', 'com.stripe', 'com.coinbase', 'com.binance', 'exodusmovement.exodus', 'com.valvesoftware.steam', 'com.epicgames',
  'com.taobao', 'com.tmall', 'com.jd', 'com.jingdong', 'com.xunmeng', 'com.amazon', 'com.ebay', 'com.meituan',
  // Brokers.
  'cn.futu', 'com.futu', 'com.futunn', 'cn.com.10jqka', 'com.eastmoney', 'com.robinhood', 'com.tradingview', 'com.install4j.5889-6375-8446-2021', 'com.tigerbrokers', 'com.longbridge',
  // Passwords and keys.
  'com.1password', 'com.agilebits', 'com.bitwarden', 'com.lastpass', 'com.dashlane', 'org.keepassxc', 'com.markmcguill.strongbox', 'in.sinew.enpass-desktop', 'com.apple.passwords', 'com.apple.keychainaccess', 'com.nordpass', 'me.proton.pass', 'com.authy',
  // Terminals, editors, and what runs scripts.
  'com.apple.terminal', 'com.googlecode.iterm2', 'dev.warp', 'net.kovidgoyal.kitty', 'org.alacritty', 'io.alacritty', 'com.github.wez.wezterm', 'com.mitchellh.ghostty', 'co.zeit.hyper', 'org.tabby', 'com.termius', 'com.panic', 'com.microsoft.vscode', 'com.microsoft.vscodeinsiders', 'com.visualstudio', 'com.vscodium', 'com.todesktop.230313mzl4w4u92', 'com.exafunction.windsurf', 'com.trae', 'com.bytedance.trae',
  'com.jetbrains', 'com.google.android.studio', 'com.apple.dt', 'com.sublimetext', 'dev.zed', 'com.macromates', 'com.barebones.bbedit', 'org.vim', 'org.gnu.emacs', 'com.neovide', 'com.coteditor', 'com.github.atom', 'com.stablyai.orca', 'com.apple.scripteditor2', 'com.apple.automator', 'com.apple.shortcuts', 'com.apple.console', 'com.docker', 'com.postmanlabs', 'com.tinyapp.tableplus',
  'com.google.antigravity', 'com.kiro', 'dev.kiro', 'cn.trae', 'com.qoder', 'com.anysphere', 'dev.zcode', 'com.t3tools', 'com.cmuxterm', 'sh.paseo', 'dev.kdrag0n',
  // What pushes, merges and deletes in repositories.
  'com.github.githubclient', 'com.github.stormbreaker', 'com.github.copilotforxcode', 'com.fournova', 'com.torusknot', 'com.danpristupov.fork', 'com.axosoft.gitkraken', 'com.sublimemerge', 'co.gitup', 'com.syntevo', 'com.gitbutler', 'com.tobysuggate.gitfiend', 'com.bytieful', 'com.gitahead', 'com.sourcegit', 'com.zennaware.cornerstone', 'garden.lemon.retcon', 'com.appliedphasor.working-copy',
  // Launchers, and what presses keys or runs steps by itself.
  'com.raycast', 'com.runningwithcrayons', 'com.stairways', 'org.hammerspoon', 'com.hegenberg', 'org.pqrs', 'com.noodlesoft', 'dev.launchbar', 'at.obdev.launchbar', 'com.blacktree', 'com.pilotmoon.popclip', 'com.smileonmymac',
  // Databases, and what tries out interfaces.
  'com.navicat', 'com.prect', 'org.jkiss.dbeaver', 'com.sequel-ace', 'com.sequelpro', 'com.mongodb', 'com.redis', 'org.redislabs', 'me.qii404', 'io.beekeeperstudio', 'com.sqlitebrowser', 'net.sourceforge.sqlitebrowser', 'org.pgadmin', 'com.oracle', 'at.eggerapps.postico',
  'com.insomnia', 'com.usebruno', 'com.luckymarmot', 'io.httpie', 'app.yaak', 'com.xk72', 'com.proxyman', 'org.wireshark',
  // The system itself, and the windows it asks for a password in.
  'com.apple.systempreferences', 'com.apple.systemsettings', 'com.apple.preferences', 'com.apple.preference', 'com.apple.securityagent', 'com.apple.localauthentication', 'com.apple.authenticationservices', 'com.apple.usernotificationcenter', 'com.apple.notificationcenterui', 'com.apple.controlcenter', 'com.apple.coreservicesuiagent', 'com.apple.coreservices', 'com.apple.installer', 'com.apple.loginwindow', 'com.apple.dock', 'com.apple.spotlight', 'com.apple.systemuiserver', 'com.apple.diskutility', 'com.apple.activitymonitor', 'com.apple.migrateassistant', 'com.apple.bootcampassistant', 'com.apple.backup',
  // Whole other computers in a window.
  'com.apple.screensharing', 'com.apple.remotedesktop', 'com.apple.screencontinuity', 'com.microsoft.rdc', 'com.parallels', 'com.vmware', 'com.utmapp', 'org.virtualbox', 'com.teamviewer', 'com.philandro.anydesk', 'com.realvnc', 'com.carriez.rustdesk',
  'com.netease.uuremote', 'com.youqu', 'com.todesk', 'com.oray', 'com.splashtop', 'com.nomachine', 'com.p5sys', 'tv.parsec', 'com.lemonmojo', 'com.nulana',
  // What removes applications, or has all of the network go through it.
  'net.freemacsoft', 'com.macpaw.cleanmymac', 'com.adguard', 'com.nssurge',
  // Browsers: any site may be in them. Their installed web apps begin alike.
  'com.apple.safari', 'com.apple.safaritechnologypreview', 'com.google.chrome', 'org.chromium', 'com.microsoft.edgemac', 'org.mozilla', 'com.brave', 'company.thebrowser', 'com.operasoftware', 'com.vivaldi', 'com.kagi', 'com.duckduckgo', 'org.torproject', 'ai.perplexity', 'net.imput.helium', 'app.zen-browser', 'com.sigmaos', 'com.tencent.qqbrowser', 'com.quark', 'com.sogou', 'com.qihoo', 'com.360', 'com.naver.whale', 'ru.yandex.desktop.yandex-browser',
  // DSH, and its helper for the desktop.
  'com.deepseek',
];
/** What an identifier or a name often says about an application no list has, kind by kind. It only ever takes the offer away. */
const EXCLUDED_WORDS = new RegExp([
  // Chat and mail, paying, passwords, terminals, browsers, DSH.
  'mail|messenger|messages?|chat|whatsapp|telegram|discord|slack|\\blark\\b|feishu|dingtalk|邮件|邮箱|信箱|微信|聊天|飞书|钉钉|微博|小红书|知乎|抖音|快手|豆瓣|哔哩哔哩|贴吧|陌陌|探探|tik ?tok|instagram|\\bthreads\\b|bluesky|mastodon|snapchat|linked ?in\\b|tumblr|reddit|facebook|twitter|メール|チャット|메일|채팅',
  'bank|wallet|alipay|payment|paypal|crypto|银行|支付|钱包|銀行|錢包|決済|은행|결제|지갑',
  'password|passkey|keychain|authenticator|vault|密码|密碼|パスワード|비밀번호',
  'terminal|console|shell|终端|終端|ターミナル|터미널|browser|chrome|firefox|safari|webkit|浏览器|瀏覽器|ブラウザ|브라우저|deepseek|harness|electron$',
  // Remote control.
  '\\bremote\\b|remote ?desktop|\\bvnc\\b|\\brdp\\b|todesk|远程|遠端|遙控|向日葵|リモート|원격',
  // Repositories. Not "github" anywhere: many an application of another kind has it in its identifier.
  '\\bgit\\b|\\bgit ?(hub|lab)( desktop)?$|gitee|bitbucket|source ?tree|代码托管|コード管理',
  // Editors, launchers, automation.
  '\\bcode\\b|\\bide\\b|vscode|xcode|\\bcursor\\b|(code|script) ?editor|代码|代碼|编程|コードエディタ|코드',
  'raycast|\\balfred\\b|launcher|automat|\\bmacros?\\b|\\bscript|hotkey|快捷指令|自动化|自動化|启动器|脚本|スクリプト|ランチャー|매크로|자동화',
  // Brokers and shops.
  'trading|trader|broker|\\bstocks?\\b|futures|invest|robinhood|证券|證券|股票|炒股|券商|基金|期货|期貨|牛牛|同花顺|东方财富|証券|株式|株価|증권|주식',
  '\\bshop|\\bstore\\b|\\bmall\\b|taobao|tmall|\\bjd\\b|pinduoduo|\\bamazon\\b|\\bebay\\b|购物|購物|商城|淘宝|天猫|京东|拼多多|外卖|ショッピング|通販|쇼핑',
  // Databases and interfaces.
  'database|sql|mongo(db)?\\b|\\bredis|navicat|dbeaver|数据库|資料庫|データベース|데이터베이스|\\bapi\\b|postman|insomnia|http client|接口调试',
].join('|'), 'iu');

/** Whether the user may be offered to allow an application for the call. Without an identifier it is not known which one it is. */
export function mayAllow({ id, name } = {}) {
  if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || !id.includes('.')) return false;
  const low = id.toLowerCase();
  if (EXCLUDED.some((known) => low === known || (low.startsWith(known) && /[.-]/.test(low[known.length])))) return false;
  return ![low, plain(id), plain(name)].some((text) => EXCLUDED_WORDS.test(text));
}

const CJK = '[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}]';
const BETWEEN = new RegExp(`(?<=${CJK})[^\\p{L}\\p{N}\\p{M}]+(?=${CJK})`, 'gu');
/**
 * As it is read, not as it is written: full-width letters, invisible characters, `sendMessage` and `send_message`, a
 * space some toolkits put between the two characters of a button (`删 除`), and `S e n d`.
 */
const plain = (text) => String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[‘’ʼ′`´]/gu, "'")
  .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/[_\-.]+/g, ' ').replace(BETWEEN, '')
  .replace(/(?<![\p{L}\p{N}'])\p{L}(?:\s+\p{L}(?![\p{L}\p{N}'])){2,}/gu, (letters) => letters.replace(/\s+/g, ''));
/** A letter of another script than those the words below are in, an accent, or a look-alike: what it says is not known here. */
const STRANGE = new RegExp(`(?![A-Za-z]|${CJK})[\\p{L}\\p{M}]`, 'u');

/** Every form of an English verb: "delete, deletes, deleted, deleting". */
const forms = (verbs) => verbs.split(' ').flatMap((verb) => [verb, `${verb}s`, `${verb}es`, `${verb}ed`, `${verb}ing`,
  ...(verb.endsWith('e') ? [`${verb.slice(0, -1)}ing`, `${verb}d`, `${verb.slice(0, -1)}ion`, `${verb.slice(0, -1)}ions`] : []),
  ...(verb.endsWith('y') ? [`${verb.slice(0, -1)}ies`, `${verb.slice(0, -1)}ied`] : []),
  ...(/[^aeiou][aeiou][bdglmnpt]$/.test(verb) ? [`${verb}${verb.at(-1)}ed`, `${verb}${verb.at(-1)}ing`] : [])]).join('|');
/**
 * Sending, deleting, throwing away, paying, ordering, submitting, publishing, granting, leaving, closing and shutting
 * out, in the languages of this plugin. No list of such words is ever complete. Compared with text that went through
 * `plain`: nothing between two Chinese, Japanese or Korean characters is left in it, so none is written here.
 */
const RISKY = new RegExp([
  // Telling others.
  '发送|发出|寄出|送|發送|发布|發佈|發布|发表|發表|发(消息|信息|短信|私信|邮件|信|帖|贴|文|言|微博|动态|朋友圈|说说|红包|弹幕|给|到|图|视频|语音|评论|货|起)|發(訊息|消息|信|文|帖|言|給|到)|投稿|公开|公開|分享|共享|转发|轉發|轉寄|回复|回覆|群发|群發|评论|評論|留言|跟帖|推文|私信|点赞|點讚|关注|關注|投票|上传|上傳|上架|推送|部署|合并|合併|呼叫|拨打|撥打|打电话|打電話|邀请|邀請',
  // Taking away and throwing away.
  '删|刪|移除|清空|清除|清理|抹掉|抹除|擦除|销毁|銷毀|卸载|卸載|解除安裝|废纸篓|垃圾桶|垃圾箱|回收站|丢弃|丟棄|舍弃|捨棄|放弃|放棄|(不|别|別|勿|未|没有|不要|不用)(保存|存储|儲存|存檔|存档)|覆盖|覆蓋|替换|取代|还原|還原|复原|復原|恢复|恢復|重置|重設|撤销|撤銷|撤消|撤除|撤回|撤掉|撤单|撤單|抛弃|拋棄|重做|粘贴|貼上|贴上|剪切|剪下|格式化|推出|重启|重新启动|重新啟動|关机|關機',
  // Paying and ordering.
  '转出|轉出|转入|轉入|划转|劃轉|划款|划扣|放款|贷款|貸款|借款|代扣|扣款|扣费|扣費|扣除|收款|退款|退费|退費|退货|退貨|报销|報銷|报账|付款|支付|付费|付費|付钱|代付|预付|缴费|繳費|缴纳|繳納|缴款|繳款|还款|還款|结账|結帳|结算|結算|买|買|购|購|卖|賣|售|下单|下單|订|訂|预约|預約|预定|預定|抢|搶|秒杀|拍下|竞拍|出价|出價|收货|收貨|充值|儲值|提现|提款|打款|打赏|赞助|贊助|捐|转账|轉帳|汇款|匯款|理财|赎回|开仓|平仓|下注|投注|兑换|兌換|领取|領取|开通|開通|续费|續費|续期|续约|升级|升級|租',
  // Granting and committing.
  '提交|送交|申请|申請|报名|報名|授权|授權|允许|允許|同意|批准|信任|签署|簽署|签名|签约|安装|安裝|审批|審批|审核|審核|核准|核销|核銷|驳回|駁回|退回|拒绝|拒絕|拒收|回绝|回絕|否决|否決|作废|作廢|吊销|吊銷',
  // Leaving, closing, shutting out.
  '退出|退群|离开|離開|解散|踢出|移出|注销|註銷|登出|销户|停用|禁用|冻结|凍結|解绑|解綁|解除绑定|关闭.{0,4}[账帐]|關閉.{0,4}[帳賬]|归档|歸檔|封存|拉黑|黑名单|黑名單|屏蔽|封锁|封鎖|举报|檢舉|檢擧',
  '返信|共有|コメント|ツイート|ポスト|つぶや|書き込|おくる|いいね|フォロー|アップロード|発信|通話|招待',
  '削除|消去|消す|けす|ゴミ箱|破棄|保存しない|保存せず|上書き|置き換え|リセット|復元|初期化|フォーマット|切り取|カット|貼り付|ペースト|取り消|取消[しすせさ]|取りけ[しすせ]|とりけ[しすせ]|撤回|元に戻|アンインストール|再起動',
  '支払|払う|取引|決済|会計|レジ|予約|注文|落札|入札|課金|寄付|振込|入金|出金|送金|レンタル|アップグレード|受け取|引き換|申し?込|引き?落|口座振替|振り?替|払い?戻|返金|返品|貸付|借入|精算|却下|否認|拒否|差し?戻|棄却|辞退|取り?下げ|失効|剥奪|決裁|稟議|審査|提出|許可|承認|インストール|サインイン',
  '退会|脱退|抜ける|終了|解約|閉鎖|無効|停止|ログアウト|サインアウト|アーカイブ|ブロック|ブラックリスト|通報',
  '보내|보냄|부치|발송|송신|송부|발신|전송|전달|답장|게시|공유|댓글|트윗|올리기|업로드|발행|팔로우|좋아요|전화|초대',
  '삭제|지우|제거|비우기|휴지통|버리|덮어쓰|초기화|저장(안|하지)|잘라내|오려두|붙여넣|실행취소|되돌리|복원|포맷|재시동|다시시작',
  '결제|지불|납입|구매|구입|주문|송금|이체|입금|출금|구독|예약|예매|대여|렌탈|환불|충전|갱신|업그레이드|후원|기부|입찰|제출|신청|허용|승인|동의|설치|서명',
  '나가기|나감|탈퇴|종료|해지|해산|비활성|사용중지|차단|보관(?!함)|아카이브|신고|정지|로그아웃',
  '거절|거부|반려|기각|부결|철회|(?<!조)회수|박탈|결재|심사|환급|반품|인출|자동이체|대출|상환|청구|납부|정산',
  // A price is on the button that pays it.
  '\\p{Sc}',
  // Not of this plugin's languages: a button with these is asked about for its letters already, the word in a sentence is not.
  'отправ|удалить|купить|оплат|опублик|разреш',
].join('|') + `|\\b(${forms('send resend submit post repost reply forward publish unpublish share delete remove erase discard trash empty clear wipe overwrite replace revert reset restore uninstall install reinstall pay purchase buy sell order reorder preorder transfer donate subscribe unsubscribe withdraw deposit apply register enroll authorize authorise grant approve accept agree trust permit invite call dial destroy kill terminate merge push deploy release upload archive unarchive block unblock blacklist leave quit exit kick ban disband deactivate disable disconnect unlink upgrade downgrade renew reserve rent lease bid bet redeem claim tweet retweet comment broadcast paste cut undo redo eject sign restart reboot vote follow unfollow pledge refund reject revoke rescind retract recall annul nullify unsend dispatch decline deny disapprove reimburse remit repay debit charge suspend expel veto void')}|`
  + `${['sent', 'bin', 'bought', 'sold', 'paid', 'payments?', 'deletion', 'submission', 'withdrawal', 'rejections?', 'revocations?', 'approvals?', 'denials?', 'refusals?', 'chargebacks?', 'direct debit', 'wire (money|funds|transfer)', 'cash ?out', 'pay ?outs?', 'check ?out', 'pre order', 'allow(s|ed|ing)?', 'reservations?', 'subscriptions?', 'bookings?', 'book (now|it|this|a|an|the|your|my|tickets?|flights?|hotels?|rooms?|tables?)', 'log ?(out|off)', 'shut ?down', "(do not|don ?'?t|never|without|not) sav(e|ing)", 'report (this|abuse|spam|user|a|an|the|it|post|to)', 'cancel .{0,40}(subscription|order|plan|membership|account|booking)', 'clos(e|ing) .{0,40}account', 'format (disk|volume|drive|card)', 'paperplane', 'arrow up', 'message (all|everyone|them|him|her)', 'copied to trash', 'senden|löschen|kaufen|bezahlen|zahlen|absenden|bestellen|erlauben|envoyer|supprimer|acheter|payer|publier|autoriser|enviar|eliminar|borrar|comprar|pagar|publicar|permitir|excluir|apagar|autorizar|invia|elimina|rimuovi|acquista|paga|pubblica|verwijderen|verzenden|betalen|skicka|radera|betala|sil|sat[iı]n al|hapus|kirim|bayar|usu[nń]|wy[sś]lij'].join('|')})\\b`, 'iu');
/** Of a button these are asked about too. What a program says of itself has them all the time: "add a note and confirm that it is there". */
const RISKY_NAME = new RegExp(`确认|確認|确定|確定|更新|通过|通過|不予|アップデート|업데이트|\\b(${forms('confirm update')})\\b`, 'iu');
/** Names that say nothing about what happens, which is in the text beside them, or that mean a deed only when they stand alone. */
const MUTE = /^(ok|okay|yes|no|y|n|confirm|continue|proceed|next|done|finish|go|start|run|execute|apply|save|close|button|menu item|image|icon|group|untitled|options?|message|book|report|like|format|tip|place|add|好|好的|是|否|继续|繼續|下一步|完成|开始|開始|执行|執行|运行|應用|应用|保存|儲存|知道了|关闭|關閉|按钮|按鈕|图标|图像|决定|決定|立即(?:体验|體驗|开始|開始)|马上(?:体验|开始)|继续吧|好(?:吧|了|呀|啊)|可以|行|没问题|はい|いいえ|続ける|続行|続く|つづける|次へ|次|次へ進む|進む|完了|開始|実行|適用|閉じる|了解|わかりました|よい|よろしい|예|아니요|아니오|네|확인|계속|계속하기|다음|다음으로|완료|시작|실행|적용|저장|닫기|결정|진행|진행하기|좋아|좋습니다|sure|yeah|yep|got it|go ahead|let'? ?s go|next step|continue anyway|complete|(?:ok|okay|yes|好|好的|是|はい|네|예) (?:ok|continue|proceed|go|next|继续|繼續|下一步|続ける|次へ|계속|다음))$/iu;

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

/** Whether anything can be read that the element is called. A glyph is no name. */
export const hasName = (row) => typeof row === 'string' && /[\p{L}\p{N}]/u.test(plain(nameOf(row)));

/**
 * Whether something looks like a deed that is asked about each time. One rule for both choices, "for this task" and "for this call".
 * @param text - words about the step. @param row - what the tree has for its element: all of it counts, its address and its help too, and its name has to be in letters known here.
 */
export function soundsRisky(text, row) {
  if (RISKY.test(plain(text))) return true;
  if (typeof row !== 'string') return false;
  const name = plain(nameOf(row));
  return STRANGE.test(name) || RISKY_NAME.test(name) || RISKY.test(plain(row.replace(/\\[nrt]/g, ' ')));
}

/** Between the parts of what a program says it does. */
const PARTS = /([，,、。；;！!？?\n]+|并且?|並且?|然后|然後|接着|接著|随后|之后|之後|以后|再|后|後|\b(?:and|then|after|before)\b|そして|それから|てから|また|그리고|한 ?(?:뒤|후|다음)|하고)/iu;
/** Things people write down that they mean to do. Not "pay", "send" or "delete": those stay what they are. */
const TO_GET = '(?:购买|購買|买|買|购|購|预订|預訂|预定|預定|预约|預約|订|訂|租|\\b(?:buy|purchase|order|book|reserve|rent)(?:s|ing)?\\b(?: (?:a|an|the|my|tickets?|flights?|hotels?|rooms?|tables?)\\b)?|購入|予約|注文|買|구매|구입|주문|예약|예매)';
/** Then such a word is about buying here, whatever is written down beside it. */
const SHOPS = /购物车|購物車|下单|下單|订单|訂單|买单|買單|订阅|訂閱|数量|數量|地址|金额|金額|价格|價格|卡号|卡號|商品|立即|点击|點擊|点按|按下|按钮|按鈕|选择|選擇|信息|資訊|资料|資料|姓名|乘客|旅客|证件|證件|护照|護照|身份证|手机号|日期|会员|會員|信用卡|[订訂购購买買]票?[人单單表]|\b(?:items?|cart|basket|checkout|orders|quantity|address|amount|price|card|now|click(?:s|ing)?|press(?:es|ing)?|tap(?:s|ping)?|button|select(?:s|ing)?|shop|store|passengers?|guests?|seats?|form|passport|membership)\b|\border (?:form|details?|number|page)\b|カート|数量|住所|金額|価格|商品|今すぐ|クリック|ボタン|選択|氏名|乗客|座席|会員|장바구니|수량|주소|금액|가격|상품|바로|클릭|버튼|선택|이름|승객|좌석|회원/iu;
const NOTE = '(?:备忘[录錄]?|備忘[录錄]?|笔记|筆記|便[签箋笺]|提醒(?:事[项項])?|待[办辦](?:事[项項])?)';
const EN_NOTE = '(?:notes?|memos?|reminders?|to-?dos?(?: (?:list|item))?)';
/** What may stand between "write down" and the thing to buy. */
const LEAD = '[\\s:"“「『]*(?:(?:一[条條个個则則]|要|去|想|得|记得|記得|别忘了|我|自己|[今明后後]天|下?周[一二三四五六日天末]|下午|上午|晚上)[\\s:]*)*';
const EN_LEAD = "[\\s:\"“]*(?:(?:i (?:need|have|want) to|remember to|don't forget to|to|for|that says|saying|tomorrow|today)[\\s:]*)*";
/**
 * It is written down, in so many words, that something is to be bought: "write: buy milk", "a reminder to order
 * flowers", "メモに牛乳を買うと書く". Only there. "Add", "new" or "追加" alone say nothing: a passenger is added to a booking too.
 */
const WRITTEN = [
  `(?:[写寫记記][上下]|[写寫记記](?=一[条條个個则則]))(?:了|来|來)?${LEAD}`,
  `(?:[写寫记記加建设設]|添加|新增|创建|創建)(?:一?[条條个個则則])?(?:新的?)?${NOTE}${LEAD}`,
  `${NOTE}[^点點按进進打开開]{0,6}(?:[写寫记記加建]|添加|新增)(?:上|下|一[条條个個则則])${LEAD}`,
  `${NOTE}(?:我|自己|:)${LEAD}`,
  `\\b(?:writ(?:e|es|ing)|jot(?:s|ting)?|not(?:e|es|ing))(?: down)?(?: that)?(?: (?!to\\b)|:|\\s*["“])(?:i (?:need|have|want) to |tomorrow )?["“]?`,
  `\\b(?:add|creat|mak|set|writ|leav|jot)(?:e|s|es|ing|ting)?(?: down)?(?: up)?(?: (?:a|an|the|my|new|another))* ${EN_NOTE}${EN_LEAD}`,
].map((before) => new RegExp(`(${before})${TO_GET}`, 'iu')).concat([
  // Written into it, with the verb behind: nothing else comes between the thing and "write".
  `((?:メモ|ノート|リマインダー|備忘録|やること|タスク)(?:帳|リスト|アプリ)?(?:に|へ)[^にへで]{0,16}?)${TO_GET}(?=[うを]?(?:こと)?[」』"”]?(?:と|を)?(?:書|記入|追加|入力|記録|残))`,
  `((?:메모|노트|미리 ?알림|할 ?일)(?:장|앱|목록)?에(?!서)[^에]{0,16}?)${TO_GET}(?=(?:하기|를|을)?["”」』]?(?:라고|이라고)? ?(?:추가|적|쓰|써|입력|기록|남기))`,
  `(\\b(?:add|put)(?:s|ting|ing)? ["“]?)${TO_GET}(?=[^,]{0,40}\\b(?:to|in|on) (?:(?:my|the|a) )?${EN_NOTE}\\b)`,
].map((pattern) => new RegExp(pattern, 'iu')));
/** Words in quotation marks that are written or typed: "type “book a flight”". Not the name of what is pressed: "press “Buy”". */
const OPEN = '["“「『]';
const QUOTED = [
  `((?:[写寫填]|[写寫记記][上下入]|[输輸录錄]入|(?:加|建|添加|新增)(?:一?[条條个個则則])?${NOTE})[^,，。;；\\n"“「『点點按击擊选選开開进進找后後再]{0,16}${OPEN})([^"”」』]{0,200})`,
  `(\\b(?:writ(?:e|es|ing)|typ(?:e|es|ing)|jot(?:s|ting)?)(?: (?!click|press|tap|hit|choos|select|open|then|and|buy|order)[\\w']+){0,5}:? ?${OPEN})([^"”]{0,200})`,
  `(${OPEN})([^"”」』]{0,200})(?=["”」』] ?(?:[写寫记記][进進到入在上下]|(?:と|を)?(?:書|入力|記入|メモに)|(?:이?라고|을|를)? ?(?:적|쓰|써|입력|메모에)|(?:in)?to (?:my |the |a )?${EN_NOTE}\\b))`,
  `((?:メモ|ノート|リマインダー)(?:に|へ)${OPEN})([^」』"”]{0,200})(?=["”」』](?:と|を)追加)`,
].map((pattern) => new RegExp(pattern, 'giu'));
const GET = new RegExp(TO_GET, 'giu');
/** A plan without the words of buying in what it only writes down. */
function outsideNotes(plan) {
  const all = plan.normalize('NFKC');
  if (SHOPS.test(all)) return all;
  const quoted = QUOTED.reduce((text, pattern) => text.replace(pattern, (_, before, words) => `${before}${words.replace(GET, ' … ')}`), all);
  // Every part of it by itself, and in each one thing: "write a note, then buy" says buying outside of what is written.
  return quoted.split(PARTS).map((part) => { const pattern = WRITTEN.find((one) => one.test(part)); return pattern ? part.replace(pattern, '$1 … ') : part; }).join('');
}
/**
 * Whether what a program says it is for sounds like such a deed. A word of buying in what it only writes down, "write
 * 'buy milk' in the note", is none: the buttons it presses are looked at one by one, by their own names.
 */
export const planRisky = (plan) => { const all = String(plan ?? ''); return soundsRisky(all) && soundsRisky(outsideNotes(all)); };
/** Whether there is such a word in it, and only in what it writes down. Then a button that may be more than writing is asked about, whichever choice was made. */
export const planNotes = (plan) => { const all = String(plan ?? ''); return soundsRisky(all) && !soundsRisky(outsideNotes(all)); };

/** Words of going ahead anywhere in a name: "立即体验", "Continue to the next step". Beside a plan that speaks of buying they may be the purchase. */
const GOES_ON = /重试|重試|再试|再試|もう一度|再試行|다시|继续|繼續|下一步|完成|确[认定]|確[認定]|决定|決定|立即|立刻|马上|馬上|执行|執行|运行|好的|开始|開始|同意|知道了|続|次へ|進む|進める|完了|確定|実行|今すぐ|了解|はい|계속|다음|완료|확인|실행|시작|결정|진행|바로|좋아|좋습|\b(?:ok|okay|yes|yeah|sure|confirm|retry|again|continue|proceed|next|done|finish|complete|go|start|run|execute|apply|book|now|get|got it|place|agree)\b/iu;

/** Whether a row names its element in words, and the words are of nothing that has to be asked about. `noted`: the plan speaks of buying in what it writes down. */
export function harmlessElement(row, noted = false) {
  if (typeof row !== 'string') return false;
  if (!hasName(row) || soundsRisky(undefined, row)) return false;
  const name = plain(nameOf(row)).trim();
  // "Continue →", "继续 >", "OK!": signs around a word do not make it say more.
  const bare = name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ');
  return !MUTE.test(bare) && !(noted && GOES_ON.test(name));
}

/** Keys that only move about. No letters and digits: many an application archives, deletes or answers "yes" by one of them. Nor the space bar: it presses the button that has the focus. */
const KEYS = /^(tab|esc|escape|up|down|left|right|arrow_?(up|down|left|right)|(up|down|left|right)_?arrow|home|end|page_?up|page_?down)$/i;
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
export function plainStep({ method, params = {}, row, held = false, noted = false }) {
  // System input goes to whatever is in front, not to the application the step names.
  if (held || params.useSystemInput) return method === 'sendKeyEvent' && params.direction === 'up' && !params.useSystemInput;
  const modifiers = Array.isArray(params.modifiers) ? params.modifiers.map((name) => String(name).toLowerCase()) : params.modifiers === undefined ? [] : ['?'];
  switch (method) {
    case 'click': return params.x === undefined && params.y === undefined && !modifiers.length && harmlessElement(row, noted);
    case 'invoke': return harmlessElement(row, noted);
    case 'performAction': return ACTIONS.test(String(params.action)) && (params.argument ?? null) === null && harmlessElement(row, noted);
    // Text is let through or asked about before it comes to this; here it is a box ticked or a slider moved.
    case 'setValue': return ['boolean', 'number'].includes(typeof params.value) && harmlessElement(row, noted);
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
