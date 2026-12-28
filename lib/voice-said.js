/**
 * What a sentence says about "when" and "how much", worked out from the user's own words before a small thing is done
 * (lib/voice-quick.js). The voice model's arguments play no part here: whatever it passes on, "in ten minutes" is not
 * now, and "by twenty" is not "to twenty". Patterns never know every way to say it, so there are three answers and not
 * two: yes, no, and "ask the user".
 */
/** "10 分钟" and "10分钟" are the same. */
const flat = (said) => String(said ?? '').normalize('NFKC').replaceAll('’', "'").replace(/(?<=\d)[^\S\n]+(?=\p{scx=Han})/gu, '');
const re = (parts, flags = 'iu') => new RegExp(parts.join('|'), flags);

// ------------------------------------------------------------ when
const ZH = '[\\d一二两兩三四五六七八九十百半几幾]+';
const EN = '(?:\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|half|few|couple|several|some|another|about|around|the|next|of|little|short|more)';
const EN_UNIT = '(?:while|bit|moments?|sec(?:ond)?s?|min(?:ute)?s?|hours?|hrs?|days?|weeks?|months?|years?)';
const KO = '(?:\\d+|[일이삼사오육칠팔구십백]+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|서른|마흔|몇)';
/** Not now, whatever else is in the sentence. */
const DELAY = re([
  // Chinese.
  '稍?[等待]一?[会會阵陣下](?:[儿兒])?|稍等|一[会會](?:[儿兒])?|[过過](?:一?[会會阵陣]|' + ZH + '个?個?半?(?:分|小[时時]|[钟鐘]|刻|秒|天|周|星期|月|年))',
  `${ZH}[个個]?半?(?:分[钟鐘]?|小[时時]|[钟鐘][头頭]|刻[钟鐘]|秒[钟鐘]?|天|周|星期|礼拜|月|年)(?:左右)?(?:[之以]?[后後]|[过過][后後去])`,
  `[等待]${ZH}[个個]?半?(?:分|小[时時]|[钟鐘]|刻|秒|天)`,
  '[等待][^，,。]{1,16}(?:再|才|就|的?[时時]候|[后後]|完|好了|了)',
  '(?:晚|迟|遲)一?(?:[点點]|些)|稍[后後晚候]|回[头頭](?!看)|改[天日]|下[次回]|到[时時]候|[过過][后後]|以[后後]|今[后後]',
  '(?<![\\p{L}\\d]|\\d[.:])(?![一半几幾][点點])' + ZH + '[点點](?!$|[点點些])|(?<![\\p{L}\\d])一[点點](?=静音|靜音|打开|打開|搜|查|启动|啟動)|(?:上午|下午|晚上|早上|中午|凌晨|傍晚|今晚|明早|明晚|在|等)' + ZH + '[点點]|(?<![大小高低快响轻輕声聲调調加减減到])' + ZH + '[点點](?:半|整|[钟鐘]|[\\d一二三四五六七八九十]+分|的?[时時]候|再|准[时時]|準時)|\\d{1,2}:\\d{2}',
  // English.
  `\\b(?:in|after|within|wait(?: for)?|give (?:it|me)) (?:${EN}[ -])*${EN_UNIT}\\b|\\b(?:${EN}[ -])+${EN_UNIT} from now\\b|\\blater\\b(?! than)|\\bnot (?:yet|now)\\b`,
  "\\bafter (?!effects)[a-z']+|\\b(?:when|once|until|till|as soon as|before) (?:i|we|you|he|she|it|this|that|the|my)\\b|\\bat (?:\\d+ ?(?:am|pm|a\\.m|p\\.m|o'clock)|\\d+:\\d+|noon|midnight)",
  // Japanese.
  '(?:あと|後)で|のちほど|[後后]ほど|後程|しばらく|(?:少し|ちょっと)(?:し(?:て|た)|待|後|あと)|そのうち|今度|[\\d一二三四五六七八九十百半数]+(?:分|秒|時間|日|週間|か月)半?(?:ほど|くらい|ぐらい)?(?:[後后]|あと|のち|し(?:て|た)|[経立た]っ|過ぎ|待)|[分秒日間][後后]|(?<!よか)(?:し|っ|ん|い)たら|(?<!で)きたら|[たる](?:[後后]|あと)|(?<!開い|開け|検索し|調べ|起動し|上げ|下げ)てから|(?<!同)時(?:半|\\d+分)?(?:に|になったら)',
  // Korean.
  `나중에|이따|있다가|조금 ?(?:뒤|후|있)|잠[시깐] ?(?:뒤|후|있|만? ?기다|만 ?있)|${KO} ?(?:분|초|시간|일|주일?|달|개월)(?:쯤|정도|만)? ?(?:뒤|후|있|지나|이따|기다|되면|넘)|(?:분|초|시간|일) ?(?:뒤|후)|${KO} ?시(?: ?반| ?${KO} ?분)?(?:에|쯤|가)|다음에|(?:끝나|마치|오|가|(?<!가능)하|되)면|끝난 ?(?:뒤|후|다음)|은 ?(?:뒤에|후에)|기다렸다`,
]);
/** Another day or another part of the day: when it is to be done, or what is asked about ("tomorrow's weather"). */
const DAY = re([
  '(?:大?[后後]天|明[天早晚日](?!方舟)|今晚|下个?個?(?:周|星期|礼拜|月)|周末|(?:上午|下午|晚上|早上|中午|凌晨|傍晚|夜里|睡前)(?!好))',
  '\\b(?:tomorrow|tonight|next (?:time|week|month|year)|(?:this|in the) (?:morning|afternoon|evening)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)\\b',
  '明日(?!方舟)|あした|明後日|あさって|今夜|今晩|来週|夕方|午後に|朝に|夜に',
  '내일|모레|오늘 ?(?:밤|저녁)|다음 ?주|저녁에|밤에|아침에|오후에|오전에',
]);
/** What was, or a greeting. */
const PAST = /今天(早上|上午)|昨[天晚日]|刚才|剛才|\b(this morning|yesterday|good (morning|afternoon|evening|night))\b|昨日|今朝|さっき|어제|아까/giu;
const AT_ONCE = /现在|現在|马上|馬上|立刻|立即|先|这就|\b(now|right away|immediately|first)\b|今すぐ|すぐ|まず|지금|바로|당장|먼저/iu;
/** Words that only hold a sentence together: with these alone beside it, a time has nothing else to belong to. */
const FILL = /帮我|幫我|给我|給我|麻烦|请|請|记得|記得|再|吧|啊|呢|的?[时時]候|左右|那|你|我|就|要|\b(please|and|then|so|ok|okay|hey|about|just|at|on|can|could|you)\b|お願い|ください|に|は|ね|よ|좀|요|에|[\s\p{P}]+/giu;

/** Between the things one sentence asks for: signs, and words. A word ties what is before it to a time after it: "open A and B later". */
const CUT = /([，,。;；!！?？、\n]+|\.(?=\s|$)|然[后後]|接[着著]|[随隨][后後]|并且?|並且?|\b(?:and then|and|then)\b|そして|それから|그리고|하고)/iu;

/** Whatever is asked for on a date: "tomorrow's weather" needs no "of" to be one thing. */
const DATED = /天气|天氣|气温|氣溫|预报|預報|下雨|新闻|新聞|比赛|比賽|赛程|賽程|节日|節日|限行|\b(weather|forecast|temperature|rain|news|match|game|games|schedule|holiday)\b|天気|気温|予報|雨|ニュース|試合|날씨|기온|예보|비가|뉴스|경기|일정/iu;
const FIND = /搜索?|(?<![检檢调調审審抽])查(?:一下|询|詢)?|百度|谷歌|找一下|\b(?:search|google|look up|look for|find me)\b|検索|調べ|ググ|探し|검색|찾아|알아봐/iu;
/** Search first, then what for; the other way round in Japanese and Korean, and in "把明天的天气搜一下". */
const NOTHING_AFTER = /^(?:一下|一?[搜查]|下|吧|看看?|看一下|给我|給我|好吗|好嗎|[\s\p{P}]|して|し|て|ください|お願い|ね|よ|해|봐|줘|주세요|줄래|요|좀|please)*$/iu;

const marks = (text, pattern) => [...text.matchAll(new RegExp(pattern.source, 'giu'))].map((found) => ({ from: found.index, to: found.index + found[0].length }));

/** Of one part with a search in it: `now` when the time belongs to what is searched for, `later`, or `ask`. */
function searchTime(text, delays, days) {
  const verb = FIND.exec(text);
  if (!verb) return 'ask';
  const [start, end] = [verb.index, verb.index + verb[0].length];
  const rest = text.slice(end);
  const front = NOTHING_AFTER.test(rest) || /[\p{scx=Hiragana}\p{scx=Hangul}]/u.test(verb[0] + rest);
  let time = 'now';
  const worse = (found) => { if (found === 'later' || time === 'now') time = found; };
  for (const [all, delay] of [[delays, true], [days, false]]) for (const { from, to } of all) {
    const after = text.slice(to);
    const next = after.trimStart();
    if (from >= end) {
      // "Search tomorrow for …", "search for … in ten minutes": before all of it or after all of it. In between it is what they look for.
      const between = text.slice(end, from).replace(/\bfor\b/giu, '').replace(FILL, '');
      if (!between && /^for\b/i.test(next)) worse('later');
      else if (!after.replace(FILL, '') && (delay || !between || !DATED.test(text.slice(end)))) worse('ask');
    } else if (front && /^(?:的(?![时時]候)|の|'s\b)/iu.test(next)) continue;
    else if (front && !delay && DATED.test(text.slice(to, start)) && !/[前后後再就]|[时時]候|前に|전에/u.test(text.slice(to, start))) continue;
    else if (front) worse(delay ? 'later' : text.slice(to, start).replace(FILL, '') ? 'ask' : 'later');
    else worse('later');
  }
  return time;
}

/**
 * The parts of a sentence, and whether each is meant now, later, or cannot be told.
 * @param kinds - from a part to the kinds of small things it asks for: `['open']`, `['search']`, `['volume']`.
 * @returns `{ now, put, unsure }`: the parts that are meant now, with `text` and what each `does`; whether something is put off; whether for some of it that cannot be told.
 */
export function timing(said, kinds) {
  const pieces = flat(said).replace(PAST, ' ').split(CUT);
  const parts = [];
  for (let i = 0; i < pieces.length; i += 2) if (pieces[i].trim()) parts.push({ text: pieces[i], word: /[\p{L}]/u.test(pieces[i - 1] ?? '') });
  for (const part of parts) {
    // "Tomorrow's" is about a thing and not about when.
    const of = (found) => !/^\s*(?:的(?![时時]候)|の|'s\b)/iu.test(part.text.slice(found.to));
    const [delays, days] = [marks(part.text, DELAY), marks(part.text, DAY)];
    part.does = kinds(part.text);
    const search = part.does.includes('search');
    const timed = search ? delays.length + days.length > 0 : delays.length > 0 || days.some(of);
    part.once = AT_ONCE.test(part.text) && !delays.length;
    if (!timed) part.time = 'now';
    else if (!part.does.length) {
      part.time = 'wait';
      part.alone = !part.text.replace(new RegExp(DELAY.source, 'giu'), '').replace(new RegExp(DAY.source, 'giu'), '').replace(FILL, '') || /^\s*(?:请|請|那|你)?[等待]|^\s*(?:when|once|after|until|as soon as|before)\b/iu.test(part.text);
    } else if (search) part.time = searchTime(part.text, delays, days);
    else part.time = part.does.length > 1 ? 'ask' : 'later';
    if (search && part.time !== 'now' && part.does.length > 1) part.time = 'ask';
    part.ends = timed && !part.text.slice(Math.max(...[...delays, ...days].map(({ to }) => to))).replace(FILL, '');
  }
  const acts = parts.filter(({ does }) => does.length);
  for (const [i, part] of parts.entries()) {
    if (part.time === 'wait') {
      const next = parts.slice(i + 1).find(({ does }) => does.length);
      const last = parts.slice(0, i).findLast(({ does }) => does.length);
      if (next && next.time === 'now' && !next.once) next.time = part.alone && !last ? 'later' : 'ask';
      // Said after it, it may be about what was said before.
      if (last && last.time === 'now') last.time = 'ask';
    } else if (part.time !== 'now' && part.does.length) {
      const at = acts.indexOf(part);
      // "Later A, B": whether B is later too was not said.
      const next = acts[at + 1];
      if (next?.time === 'now' && !next.once) next.time = 'ask';
      // "A and B later".
      if (part.word && part.ends && acts[at - 1]?.time === 'now') acts[at - 1].time = 'ask';
    }
  }
  const now = parts.filter(({ time }) => time === 'now');
  return {
    now,
    put: parts.some(({ time }) => time === 'later' || time === 'ask' || time === 'wait'),
    unsure: parts.some(({ time }) => time === 'ask'),
  };
}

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
