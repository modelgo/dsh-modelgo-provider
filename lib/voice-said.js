/**
 * What a sentence says about "when" and "how much", worked out from the user's own words before a small thing is done
 * (lib/voice-quick.js). The voice model's arguments play no part here: whatever it passes on, "in ten minutes" is not
 * now, and "by twenty" is not "to twenty". About "when" there is one rule: a time anywhere in the sentence, whatever it
 * belongs to, and the user is asked. A word too many here costs one question; a word missing does something too early.
 */
/** "10 分钟" and "10分钟" are the same. */
const flat = (said) => String(said ?? '').normalize('NFKC').replaceAll('’', "'").replace(/(?<=\d)[^\S\n]+(?=\p{scx=Han})/gu, '');
const re = (parts, flags = 'iu') => new RegExp(parts.join('|'), flags);

// ------------------------------------------------------------ when
/** What was, a greeting, and names: no time in these. */
const NO_TIME = re([
  '今天(?:早上|上午)|昨[天晚日夜]|上个?個?(?:周|週|星期|礼拜|禮拜)[一二三四五六日天末]?|[刚剛]才|[早晚]上好|[上中下]午好|明日方舟|今朝|さっき|어제|어젯밤|아까|지난 ?\\S+|좋은 ?아침',
  '\\b(?:this morning|yesterday|last (?:night|[a-z]+day)|good (?:morning|afternoon|evening|night)|after effects|at once|once (?:more|again))\\b',
], 'giu');
const ZH = '[\\d零〇一二两兩俩三四五六七八九十半几幾数數何][\\d零〇一二两兩三四五六七八九十百半]*';
const EN = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|half|quarter|few|couple|several|some|another)';
const EN_UNIT = '(?:min(?:ute)?s?|hours?|hrs?|days?|nights?|weeks?|weekends?|months?|years?)';
const KO = '(?:\\d+|[일이삼사오육칠팔구십백]+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉)?|스무|스물\\S{1,2}|서른|마흔|쉰|몇)';
/** Days and parts of a day: when something is to be done, or what is asked about ("tomorrow's weather"). */
const DATE = [
  `大?[后後]天|明(?:[天早晚日年]|[儿兒])|今[晚夜]|当晚|當晚|(?<!一)下{1,2}一?[个個]?(?:周|週|星期|礼拜|禮拜|月|年)[一二三四五六日天末]?|[这這本](?:周|週|星期|礼拜|禮拜)|(?:周|週|星期|礼拜|禮拜)[一二三四五六日天末几幾]|[后後]年|[早晚]上|早晨|清晨|凌晨|傍晚|黄昏|[上中]午|(?<!一)下午(?!茶)|[深半午]夜|夜[里裡晚]|[月年][初底]|${ZH}(?:年|月)(?:${ZH}[日号號])?`,
  `\\b(?:tomorrow|tmrw?|tonight|(?:next|this|every) (?:day|week|month|year)|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends?|mornings?|afternoons?|evenings?|nights?|midnight|noon|january|february|april|june|july|august|september|october|november|december)\\b`,
  'あした|明後日|あさって|明朝|明晩|今晩|来[週月年]|夕方|午[前後]|(?:朝|夜|昼)(?=[\\p{scx=Hiragana}、\\s休])|週末|[月火水木金土日]曜',
  '내일|모레|글피|오늘 ?(?:밤|저녁)|다음 ?(?:주|달|해)|이번 ?주|내년|내달|저녁|아침|점심|밤에|새벽|오전|오후|주말|[월화수목금토일]요일',
];
/** Any time, or any word for "later". */
const TIME = re([
  ...DATE,
  // Chinese and what Japanese writes the same way: a number and a unit, a clock, "later", "after", "when", "wait".
  `(?!十分(?![钟鐘之以后後内內再])|半分(?![钟鐘]))${ZH}[个個]?半?(?:分(?!之(?![后後])|[点點百])|[钟鐘][头頭]|小?[时時](?![代尚])|刻|秒|天|日|周|週|星期|礼拜|禮拜|月|年|[号號](?![线線楼樓店门門]))`,
  `(?<![\\d加减減升降大小高低])(?!一[点點])${ZH}[点點](?!\\s*(?:com|cn|net|org|io|ai|dev|app|co|gov|edu|jp|kr|uk|me|tv)\\b)|(?<![大小高低快慢响響轻輕重多少好静靜亮暗声聲强強弱调調有这這那么麼加减減升降上下再])一[点點](?![点點儿兒也都])|\\d{1,2}:\\d{2}`,
  '(?<![高中初同平相均上头頭])等(?![级級于於同式差号號距高比])|待[会會我]|[过過](?:[会會阵陣]|一?[会會阵陣])|一[会會陣阵]|[会會][儿兒]|片刻|(?:晚|迟|遲)一?[点點些]|稍[后後晚候]|回[头頭](?!看)|改[天日]|哪天|(?<!一)下一?[次回]|[到届屆定准準按][时時](?!器)|到[点點]|有空|[将將][来來]|不久|每[天日周週月年晚早]',
  '(?<![然最背幕皇太王售落前先向0零])[后後](?![台臺面端来來宫宮视視果悔门門缀綴盾备備勤期退方边邊援羿街浪厨廚輩藤ろ])|[之以]前|前に|[るたの]前|[会會班饭飯觉覺睡课課]前|[时時]候|[到完了会會班饭飯课課觉覺家][时時](?![间間代])|\\p{scx=Han}完(?![美整善全成结結颜顏蛋])|(?<!一)下[班课課]|放[学學]|散[会會]|起床|到家|[到好完]了?(?:再|就)|了再(?=[打开開搜查启啟静靜关關切])|再[说說]',
  // English.
  `\\b(?:${EN}[ -]?(?:of |an? |more |or so )?)+(?:${EN_UNIT}|sec(?:ond)?s?|moments?)\\b|\\ban? (?:${EN_UNIT})\\b|\\b(?:in|after|within|for|wait|give (?:it|me)) (?:just |about |around |the |next |an? |little |short |few |couple |of )*(?:while|bit|moments?|sec(?:ond)?s?|jiffy)\\b|\\bin (?:a )?\\d+ ?[smh]\\b|\\bin (?:\\d{1,2}|five|ten|fifteen|twenty|thirty)$`,
  "\\b(?:later|after|afterwards?|before|when|whenever|once|until|till|soon(?! as possible)|shortly|eventually|some ?(?:day|time)|not (?:yet|now)|from now|next time|another time|wait for|the (?:moment|minute|second) (?:i|we|you|he|she|it|they|the|my)|while (?:i|we|you))\\b",
  "(?<!\\b(?:set|put|keep) (?:the |my )?(?:it|volume|sound|level) |^(?:the )?volume )\\bat (?:about |around )?(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|quarter)\\b(?! ?(?:%|percent|points?))|\\d ?(?:am|pm|a\\.m|p\\.m)\\b|\\bo'?clock\\b",
  // Japanese.
  'あと(?![、,])|(?<!い)のち|[後后]ほど|しばらく|(?:少し|ちょっと)(?:し(?:て|た)|待)|そのうち|今度|次回|いつか|まもなく|もうすぐ|毎[日週朝晩月]|翌|(?<!よかっ|でき|出来)(?:たら(?![こい])|んだら)|[てで]から|までに|[るくう]まで|まで待|[るたのい](?:とき|時(?![計代間]))|(?<!同)時に|次第',
  // Korean. One syllable is a word of its own as often as a number, so what may follow the unit is written out.
  `나중|이따|있다가|조금 ?(?:뒤|후|있)|잠[시깐] ?(?:뒤|후|있|만? ?기다|만 ?있)|${KO} ?(?:분(?![석위류야])|초(?![대기록보안])|시간|시(?=\\s|$|에|쯤|가|반|정각|까지|부터|이|[,.])|주(?:일|간| ?뒤| ?후)|달(?![라러력리])|개월|년)|\\d+ ?일|하루|이틀|사흘|나흘|열흘|뒤(?!로)|후(?:에|엔|\\s|,|$)|다음 ?번|다음에(?!서)|(?:끝나|마치|오|가|(?<!가능)하|되|나|먹으)면|(?<!어)때(?!문)|전에|기 ?전|기다[렸리려]|고 ?나서|끝나고|마치고|퇴근|좀 ?(?:있다|뒤)|자마자|곧(?!바로|장)|언젠가|매[일주달]`,
]);
const strip = (text, pattern) => text.replace(new RegExp(pattern.source, 'giu'), ' ');
/** Whether anything in what was said is a time or "later", whatever it belongs to. "First" is an order, "now" is no later. */
export const timed = (said) => TIME.test(strip(flat(said), NO_TIME));

/** This very moment, and nothing else: "at once" may be at once tomorrow. */
const NOW = '(?:现在|現在|\\b(?:right )?now\\b|いますぐ|今すぐ|今(?![日天年朝晩夜晚週周月度後后回])|지금(?: ?(?:바로|당장))?)';
const POLITE = '(?:请|請|帮我|幫我|给我|給我|麻烦|please|\\s)*';
/** Between "now" and the search. */
const FILL = '(?:请|請|帮我|幫我|给我|給我|麻烦|please|就|先|\\s)*';
const FIND = '(?:搜索?|(?<![检檢调調审審抽])查(?:一下|询|詢)?|\\b(?:search|google|look up|look for|find me)\\b|検索|調べ|ググ|探し|검색|찾아|알아봐)';
/** More than one thing, or a second part. */
const MORE_THAN_ONE = /[，,。;；!！?？、:：\n]|\.(?=\s)|然[后後]|接[着著]|[并並和跟及与與再]|[还還]有|[顺順]便|另外|同[时時]|\b(?:and|then|also|plus|or)\b|そして|それから|それと|ついでに|また|그리고|하고|이랑|또/iu;
/** "Three days' …" says how long something is and never when: days, weeks, months and years right before 的, and a thing after it that is not itself a time. */
const LASTING = `(?<![过過再等隔第每到前后後内內头頭\\d零〇一二两兩俩三四五六七八九十百半几幾数數何])${ZH}(?:天|日|[周週]|[个個]?(?:星期|礼拜|禮拜|月)|年)的(?=\\p{scx=Han})(?![时時]|[之以]?[前后後内內]|今|明|昨|第|早|晚|上午|下午|中午|[最这這那])`;
/**
 * The only sentence with a time that is done at once: one search that begins with "now", and besides that nothing but
 * dates after it, or how long something lasts. "现在搜一下明天北京的天气", "现在搜一下三天的行程". Anything less plain is asked about.
 */
export function searchNow(said) {
  const text = strip(flat(said), NO_TIME).trim().replace(/[\s.。!！?？]+$/u, '').replace(/^((?:please )?(?:right )?now),/iu, '$1');
  const date = `(?:${DATE.join('|')})`;
  return !MORE_THAN_ONE.test(text)
    && [...text.matchAll(new RegExp(FIND, 'giu'))].length === 1
    // Japanese and Korean, and Chinese with 把, name first what is searched for. "월요일에" and "月曜日に" are when.
    && re([`^${POLITE}${NOW}${FILL}${FIND}`, `^${POLITE}${NOW}${FILL}把${date}`, `^(?!现|現|right|now)${NOW}\\s*${date}(?<!에)(?!에|に)`, `^${POLITE}(?:search|google|look up|look for) (?:right )?now\\b`]).test(text)
    && !TIME.test(strip(strip(strip(text, { source: NOW }), { source: LASTING }), { source: date }));
}
/** Whether "now" is among some words. */
export const saysNow = (words) => new RegExp(NOW, 'iu').test(flat(words));

// ------------------------------------------------------------ how much
const HAN = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const SINO = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const ONES = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** Korean's own numbers, which people use as well. */
const NATIVE = { 열: 10, 스물: 20, 스무: 20, 서른: 30, 마흔: 40, 쉰: 50, 예순: 60, 일흔: 70, 여든: 80, 아흔: 90 };
const NATIVE_ONES = { 하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 넷: 4, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9 };
const any = (words) => Object.keys(words).join('|');
/** All of a number, as far as it goes: what is read of it is the whole or nothing. */
const NUMBER = new RegExp([
  '\\d+(?:[.,]\\d+)*',
  '[零〇一二两兩三四五六七八九十百]+(?![分]之|分[点點])',
  `(?<![가-힣])[${any(SINO).replaceAll('|', '')}십백]+(?=\\s|$|%|퍼|프로|포인트|만큼|정도|으?로|까지|[올내높낮키줄더씩])`,
  `(?<![가-힣])(?:${any(NATIVE)})(?:${any(NATIVE_ONES)})?(?=\\s|$|%|퍼|프로|포인트|만큼|정도|으?로|까지)`,
  `\\b(?:(?:a|one) hundred(?:(?: and)?[ -](?:${any(TENS)}|${any(TEENS)}|${any(ONES)}))*|(?:${any(TENS)})(?:[ -](?:${any(ONES)}))?|${any(TEENS)}|${any(ONES)})\\b`,
].join('|'), 'gu');

/** What a number in words is worth; NaN when it is not one that can be read for sure ("二三十", "2.5"). */
function worth(word) {
  if (/^\d+$/.test(word)) return Number(word);
  if (/^[a-z]/.test(word)) {
    const small = { ...ONES, ...TEENS, ...TENS };
    let sum = 0;
    for (const one of word.replace(/^(a|one) hundred/, '100').split(/[ -]+(?:and )?/)) sum += one === '100' ? 100 : small[one] ?? NaN;
    return sum;
  }
  const [, native, more] = new RegExp(`^(${any(NATIVE)})(${any(NATIVE_ONES)})?$`, 'u').exec(word) ?? [];
  if (native) return NATIVE[native] + (more ? NATIVE_ONES[more] : 0);
  for (const [digits, ten, hundred] of [[HAN, '十', '百'], [SINO, '십', '백']]) {
    const d = `[${Object.keys(digits).join('')}]`;
    const found = new RegExp(`^(?:(${d})?(${hundred})(?:[零〇](?=${d}$))?)?(?:(${d})?(${ten}))?(${d})?$`, 'u').exec(word);
    if (!found) continue;
    const [, hundreds, isHundred, tens, isTen, ones] = found;
    // "一百二" is 120 to one and 102 to another.
    if (isHundred && !isTen && ones && !/[零〇]/.test(word)) return NaN;
    return (isHundred ? (hundreds ? digits[hundreds] : 1) * 100 : 0) + (isTen ? (tens ? digits[tens] : 1) * 10 : 0) + (ones ? digits[ones] : 0);
  }
  return NaN;
}

const PERCENT = /^\s*(?:%|[个個]?百分[点點]|percent(?:age points?)?|points?|パーセント|ポイント|퍼센트|프로|포인트)/u;
/** After a number these count something else: grids, steps, times. How much that is nobody has said. */
const OTHER = /^\s*(?:(?:下(?!げ)|[格档檔级級倍声聲点點段度分秒次成来來多几幾个個余餘])|notch|steps?|clicks?|times|levels?|x\b|단계|칸|배|번|つ|回)/u;
/** "A bit", "once", "together": no number at all. */
const NONE = /^一(?=[点點些下格档檔级級声聲会會起直样樣次段度定切个個回つ半])/u;
const TO_BEFORE = /(?:到|至|成|为|為|设置?|設置?|定[在为為]|\b(?:to|at)|=|就)\s*(?:了|大概|大约|大約|差不多|约|約|about|around)?\s*(?:百分之)?\s*$/u;
const TO_AFTER = /^\s*(?:%|パーセント|퍼센트|프로|percent)?\s*(?:に|まで|으?로|까지)/u;
const FROM_BEFORE = /(?:从|從|\bfrom)\s*(?:百分之)?\s*$/u;
const FROM_AFTER = /^\s*(?:%|パーセント|퍼센트|프로)?\s*(?:から|에서)/u;
const BY_BEFORE = /(?:(?:[加升大高减減降小低]|增加|增大)了?|\b(?:up|raise|increase|louder|higher|boost|down|lower|decrease|reduce|quieter|softer|by)(?: (?:the|it|this|my|volume|sound))*(?: by)?)\s*(?:大概|大约|大約|差不多|about|around)?\s*(?:百分之)?\s*$/u;
const BY_AFTER = /^\s*(?:%|[个個]?百分[点點]|percent(?:age points?)?|points?|パーセント|ポイント|퍼센트|프로|포인트)?\s*(?:だけ|ほど|くらい|ぐらい|만큼|정도|씩)?\s*(?:louder|higher|up|quieter|softer|lower|down|(?:더|좀)?\s*(?:上げ|大きく|アップ|올|높|키|크게|下げ|小さく|ダウン|내|낮|줄|작게))/u;
const MOST = /最大|最高|\b(?:max(?:imum)?|full)\b|최대|최고/u;
const LEAST = /最小|最低|\bmin(?:imum)?\b|최소|최저/u;
const HALF = /一半|\bhalf\b|半分|절반/u;

/**
 * The one number that was said about the volume. Without `way` a number is where it is to go.
 * @param way - `up` or `down` when they said one of them.
 * @returns `{}` when no number was said, `{ to }`, `{ by }`, or `{ unclear: true }`: a number was said, and it cannot be told what it asks for.
 */
export function amount(said, way) {
  const text = flat(said).toLowerCase();
  const found = [];
  for (const { 0: word, index } of text.matchAll(NUMBER)) {
    const [before, after] = [text.slice(0, index), text.slice(index + word.length)];
    if (NONE.test(text.slice(index)) || /^十分(?!之|[钟鐘])/u.test(text.slice(index)) || (/^one$/.test(word) && !PERCENT.test(after)) || /第\s*$/u.test(before)) continue;
    // One Korean syllable is a word of its own as often as a number.
    if (/^[일이삼사오육칠팔구]$/u.test(word) && !PERCENT.test(after) && !/^만큼/u.test(after)) continue;
    if (FROM_BEFORE.test(before) || FROM_AFTER.test(after)) continue;
    const value = worth(word);
    if (!Number.isInteger(value) || value > 100 || (OTHER.test(after) && !PERCENT.test(after))) return { unclear: true };
    const to = TO_BEFORE.test(before) || TO_AFTER.test(after);
    // "Louder, 30": to it, or by it?
    if (!to && way && !BY_BEFORE.test(before) && !BY_AFTER.test(after)) return { unclear: true };
    found.push(to || !way ? { to: value } : { by: value });
  }
  if (!found.length) {
    // "Half as loud" and "up by half" are not "half": only with a "to" is it a place to go.
    for (const [pattern, to] of [[MOST, 100], [LEAST, 0], [HALF, 50]]) if (pattern.test(text)) found.push(to === 50 && way && !TO_BEFORE.test(text.slice(0, pattern.exec(text).index)) ? { half: true } : { to, about: true });
  }
  if (found.length > 1 || found[0]?.half) return { unclear: true };
  return found[0] ?? {};
}
