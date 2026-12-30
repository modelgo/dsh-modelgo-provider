/**
 * The page's words, language by language: nothing left out, and nothing left in another language. The tests beside this
 * one (client.test.js) compare the names at the top of each block; these look at every word below them, and at the words
 * of a voice call, which come in four languages.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { page } from './support/voice-page.js';

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
/** A table of words as client.js writes it. The names it uses from around it stand for themselves: only the words matter here. */
const read = (literal) => new Function('around', `with (around) return (${literal})`)(new Proxy({}, {
  has: (_, name) => typeof name === 'string' && !(name in globalThis),
  get: (_, name) => (name === Symbol.unscopables ? undefined : name),
}));
/** `const NAME = {…}` and every `Object.assign(NAME, {…})`, as one table. */
const table = (name) => {
  const parts = [...source.matchAll(new RegExp(`(?:const ${name} = |Object\\.assign\\(${name}, )(\\{\\n[\\s\\S]*?\\n    \\})\\)?;`, 'g'))].map(([, literal]) => read(literal));
  assert.ok(parts.length, `client.js has no table ${name} any more`);
  return Object.assign({}, ...parts);
};
const kind = (value) => (Array.isArray(value) ? 'list' : typeof value);
/** Every word of a table by its place in it: a text, or the source of what writes one. */
const words = (value, at = []) => (['object', 'list'].includes(kind(value)) && value ? Object.entries(value).flatMap(([name, one]) => words(one, [...at, name])) : [[at.join('.'), value]]);
const FOREIGN = { zh: /[ぁ-んァ-ヶ가-힣]/, en: /[ぁ-んァ-ヶ가-힣一-龥]/, ja: /[가-힣]/, ko: /[ぁ-んァ-ヶ一-龥]/ };
const VOICE = table('VOICE');

test('every word of the page is there in Chinese and in English, however deep in its table, and none is left in the other language', () => {
  const [zh, en] = [new Map(words(table('ZH'))), new Map(words(table('EN')))];
  assert.ok(zh.size > 900, `only ${zh.size} words were found`);
  assert.deepEqual([...zh.keys()].filter((name) => !en.has(name)), [], 'missing in English');
  assert.deepEqual([...en.keys()].filter((name) => !zh.has(name)), [], 'missing in Chinese');
  for (const [name, word] of zh) assert.equal(kind(en.get(name)), kind(word), name);
  for (const [name, word] of en) assert.doesNotMatch(String(word), FOREIGN.en, name);
});

test('a voice call has every word it shows in four languages; Japanese and Korean may leave out only what the page shows in Chinese or English', () => {
  // The section on the plugin's page (VoiceSection) and the line that leads to it, never on the bar of a call.
  const section = ['about', 'quick', 'quickAbout', 'bar', 'barAbout', 'hint', 'hintGo', 'tips', 'turnOn', 'today', 'estimate', 'uncounted', 'noSession', 'where', 'needNew', 'needSecure'];
  const all = new Map(words(VOICE.zh));
  assert.ok(all.size > 60, `only ${all.size} words were found`);
  for (const [lang, left] of [['en', []], ['ja', section], ['ko', section]]) {
    const own = new Map(words(VOICE[lang]));
    assert.deepEqual([...all.keys()].filter((name) => !own.has(name)), left, `missing in ${lang}`);
    assert.deepEqual([...own.keys()].filter((name) => !all.has(name)), [], `only in ${lang}`);
    for (const [name, word] of own) {
      assert.equal(kind(word), kind(all.get(name)), `${lang} ${name}`);
      assert.ok(String(word).trim() && !FOREIGN[lang].test(String(word)), `${lang} ${name}: ${word}`);
    }
  }
});

test('why a call did not start is said in the page\'s language, each reason in words of its own', async () => {
  const codes = Object.keys(VOICE.zh.why);
  assert.ok(codes.includes('NO_FUNDS') && codes.includes('HOST'));
  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const said = new Map();
    for (const code of codes) {
      const it = await page({ lang });
      it.refuse = code;
      await it.start();
      const [line] = it.bar.find((node) => node.props.className === 'mgo-voice-why').map((node) => node.children.flat(Infinity).join(''));
      assert.ok(line?.trim() && !FOREIGN[lang].test(line), `${lang} ${code}: ${line}`);
      said.set(code, line);
    }
    // A reason without words falls back to the general one, which tells the user nothing they can act on.
    for (const [code, line] of said) if (code !== 'HOST') assert.equal(line === said.get('HOST'), VOICE.zh.why[code] === VOICE.zh.why.HOST, `${lang} ${code}: ${line}`);
    const button = (await page({ lang })).button.find((node) => node.type === 'button')[0];
    assert.equal(button.props.title, VOICE[lang].startIn, lang);
    assert.equal(button.props['aria-label'], button.props.title, lang);
  }
});
