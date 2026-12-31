/**
 * The page's words, language by language: nothing left out, nothing empty, and nothing left in another language. The
 * tests in client.test.js compare the names at the top of each block; these look at every word below them, in the tables
 * as the page has them once it runs, and at the words of a voice call, which come in four languages.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadClient } from './support/browser.js';
import { page } from './support/voice-page.js';

const { ZH, EN, VOICE, CHECKS, ANSWERS, ANSWER_CARD, UNKNOWN } = loadClient({ expose: ['ZH', 'EN', 'VOICE', 'CHECKS', 'ANSWERS', 'ANSWER_CARD', 'UNKNOWN'] }).exposed;
const FOREIGN = { zh: /[ぁ-んァ-ヶ가-힣]/, en: /[ぁ-んァ-ヶ가-힣一-龥]/, ja: /[가-힣]/, ko: /[ぁ-んァ-ヶ一-龥]/ };

const kind = (value) => (Array.isArray(value) ? 'list' : value === null ? 'null' : typeof value);
/** Every word of a table by its place in it. An element of the page inside a text (a link) counts as its own kind. */
const words = (value, at = []) => (['object', 'list'].includes(kind(value)) && !value.props ? Object.entries(value).flatMap(([name, one]) => words(one, [...at, name])) : [[at.join('.'), value]]);
/** Stands for whatever a text is made from: every field of it is itself, and as a number it is `n`. */
const anything = (n) => { const it = new Proxy(() => it, { get: (_, name) => (name === Symbol.toPrimitive ? () => n : name === Symbol.iterator ? function* () { yield it; } : it), apply: () => it }); return it; };
/** What a word says: itself, or what it writes about one thing, several and none; not every such call makes sense to it. */
const says = (word) => {
  if (kind(word) !== 'function') return [word];
  const said = [];
  for (const n of [2, 1, 0]) for (const one of [anything(n), n]) {
    try { said.push(...words(word(...Array.from({ length: Math.max(1, word.length) }, () => one))).map(([, text]) => text)); } catch { /* it wants something else */ }
  }
  return said.filter((text) => kind(text) === 'string');
};
/** The same words in both, each with something to say and none in another language. `left`: names `other` may do without. */
const compare = (all, other, lang, left = []) => {
  const [first, second] = [new Map(words(all)), new Map(words(other))];
  assert.deepEqual([...first.keys()].filter((name) => !second.has(name) && !left.includes(name)), [], `missing in ${lang}`);
  assert.deepEqual([...second.keys()].filter((name) => !first.has(name)), [], `only in ${lang}`);
  for (const [name, word] of second) assert.equal(kind(word), kind(first.get(name)), `${lang} ${name}`);
};
const whole = (table, lang) => {
  for (const [name, word] of words(table)) {
    assert.ok(!['undefined', 'null'].includes(kind(word)), `${lang} ${name} is ${word}`);
    if (kind(word) === 'string') assert.ok(word.trim(), `${lang} ${name} is empty`);
    for (const text of says(word)) if (kind(text) === 'string') assert.doesNotMatch(text, FOREIGN[lang], `${lang} ${name}`);
  }
};

test('every word of the page is there in Chinese and in English, however deep in its table; none is empty or left in the other language', () => {
  assert.ok(words(ZH).length > 900, `only ${words(ZH).length} words were found`);
  compare(ZH, EN, 'en');
  whole(ZH, 'zh');
  whole(EN, 'en');
});

test('the self-check says every result in Chinese and in English', () => {
  assert.ok(words(CHECKS.zh).length > 25);
  compare(CHECKS.zh, CHECKS.en, 'en');
  for (const lang of ['zh', 'en']) whole(CHECKS[lang], lang);
});

test('a voice call has every word it shows in four languages; Japanese and Korean may leave out only what the page shows in Chinese or English', () => {
  // The section on the plugin's page (VoiceSection), the line that leads to it, and the line above the message box in a conversation opened for a call (CallHere); never on the bar of a call.
  const section = ['about', 'quick', 'quickAbout', 'bar', 'barAbout', 'hint', 'hintGo', 'tips', 'turnOn', 'today', 'estimate', 'uncounted', 'noSession', 'where', 'whereNew', 'whereThere', 'opening', 'here', 'noModel', 'needNew', 'needSecure'];
  assert.ok(words(VOICE.zh).length > 60);
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    compare(VOICE.zh, VOICE[lang], lang, ['ja', 'ko'].includes(lang) ? section : []);
    whole(VOICE[lang], lang);
  }
});

test('the comparison of answers says everything in four languages, and its card on the Models tab in the page\'s two', () => {
  assert.ok(words(ANSWERS.zh).length > 80);
  for (const lang of ['zh', 'en', 'ja', 'ko']) { compare(ANSWERS.zh, ANSWERS[lang], lang); whole(ANSWERS[lang], lang); }
  compare(ANSWER_CARD.zh, ANSWER_CARD.en, 'en');
  for (const lang of ['zh', 'en']) whole(ANSWER_CARD[lang], lang);
});

test('calls at an unknown cost, and pictures that were not sent, are told in four languages', () => {
  for (const lang of ['zh', 'en', 'ja', 'ko']) { compare(UNKNOWN.zh, UNKNOWN[lang], lang); whole(UNKNOWN[lang], lang); }
});

test('why a call did not start or stopped working: every reason is shown in the page\'s language with its own words, and no two say the same', async () => {
  const codes = Object.keys(VOICE.zh.why);
  assert.ok(codes.includes('NO_FUNDS') && codes.includes('HOST'));
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const { why, startIn } = VOICE[lang];
    const by = new Map();
    for (const code of codes) by.set(why[code], [...by.get(why[code]) ?? [], code]);
    assert.deepEqual([...by.values()].filter((same) => same.length > 1), [], `${lang}: reasons that read the same`);
    for (const code of codes) {
      const [it, open] = [await page({ lang }), await page({ lang })];
      const shown = ({ bar }) => bar.find((node) => node.props.className === 'mgo-voice-why').map((node) => node.children.flat(Infinity).join(''));
      it.refuse = code;
      await it.start();
      assert.deepEqual(shown(it), [why[code]], `${lang} ${code}: refused`);
      await open.open({ problem: code });
      assert.deepEqual(shown(open), [why[code]], `${lang} ${code}: during a call`);
    }
    const [button] = (await page({ lang })).button.find((node) => node.type === 'button');
    assert.deepEqual([button.props.title, button.props['aria-label']], [startIn, startIn], lang);
  }
});
