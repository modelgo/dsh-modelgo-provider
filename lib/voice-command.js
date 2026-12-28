/**
 * Whether a shell command can only read, so that a voice task need not wait for a click (lib/voice-gate.js).
 *
 * This is a list of what is known, not of what is dangerous: plain words, joined by `|`, `&&`, `||`, `;` or a line
 * break, each a program from the list with options from its own list. A quote, `$`, a backslash, a redirection, an
 * option that is not listed, however it is written: the user is asked. Asking once too often is the cheaper mistake.
 */

const words = (text) => new Set(text.split(' ').filter(Boolean));
/**
 * `short`: letters that stand alone and may be run together. `value`: letters after which the rest of the word, or the
 * next word, is a value. `long`: whole names, never abbreviated. `loose`: no option of the program can do more than
 * read, so a file whose name looks like an option does no harm where a wildcard stands for it.
 */
const program = ({ short = '', value = '', long = '', loose = false, number = false } = {}) => ({ short: new Set(short), value: new Set(value), long: words(long), loose, number });

const GREP = program({ short: 'EFGPivwxcloLqsnHhbaIrRzU', value: 'efmABCdD', long: 'extended-regexp fixed-strings basic-regexp perl-regexp regexp file ignore-case no-ignore-case invert-match word-regexp line-regexp count color colour files-without-match files-with-matches max-count only-matching quiet silent no-messages byte-offset with-filename no-filename line-number after-context before-context context text binary-files exclude exclude-dir include recursive dereference-recursive null', loose: true, number: true });
const PROGRAMS = new Map(Object.entries({
  ls: program({ short: 'aAlhtrRSd1FGiksnogpmCxTuUcLHfqQBXvNZ@O', long: 'all almost-all human-readable reverse recursive directory classify color sort time inode size full-time group-directories-first', loose: true }),
  pwd: program({ short: 'LP' }),
  cat: program({ short: 'nbsetuvAET', long: 'number number-nonblank squeeze-blank show-all show-ends show-tabs', loose: true }),
  head: program({ short: 'qv', value: 'nc', long: 'lines bytes quiet verbose', loose: true, number: true }),
  tail: program({ short: 'qvrfF', value: 'ncb', long: 'lines bytes quiet verbose follow', loose: true, number: true }),
  wc: program({ short: 'lwcmL', long: 'lines words bytes chars max-line-length', loose: true }),
  grep: GREP, egrep: GREP, fgrep: GREP,
  rg: program({
    short: 'nNilcwFvSsoUuHhIxaLp0P', value: 'etTgABCmMjEfr', number: false,
    long: 'line-number no-line-number ignore-case case-sensitive smart-case files files-with-matches files-without-match count count-matches word-regexp line-regexp fixed-strings invert-match only-matching multiline multiline-dotall unrestricted with-filename no-filename no-heading heading hidden no-ignore no-ignore-vcs glob iglob type type-not type-list after-context before-context context max-count max-depth max-filesize max-columns json stats sort sortr text follow regexp file trim column vimgrep pcre2 color no-messages null',
  }),
  mdfind: program({ short: '0', long: '' }),
  echo: program({ short: 'neE', loose: true }), printf: program(), whoami: program(), true: program(), sleep: program(),
  uname: program({ short: 'amnprsvio', long: 'all' }), sw_vers: program({ long: 'productName productVersion buildVersion' }), which: program({ short: 'as' }),
  file: program({ short: 'bhiILN0kr', long: 'brief mime mime-type mime-encoding dereference no-dereference no-pad keep-going raw' }),
  stat: program({ short: 'FLlnqrsx', value: 'cft', long: 'format printf dereference file-system terse', loose: true }),
  du: program({ short: 'achHklLmPsx', value: 'dBI', long: 'all human-readable summarize total max-depth apparent-size bytes', loose: true }),
  df: program({ short: 'aghHiklmnPTY', value: 'tB', long: 'human-readable all inodes total type', loose: true }),
  cut: program({ short: 'nsw', value: 'bcdf', long: 'bytes characters delimiter fields only-delimited complement output-delimiter', loose: true }),
  tr: program({ short: 'cCdsut', long: 'complement delete squeeze-repeats truncate-set1' }), nl: program({ short: 'p', value: 'bdfhilnsvw' }),
  diff: program({ short: 'abBcdeiNnpqrstTuwy', value: 'CUIWx', long: 'unified context brief side-by-side recursive new-file ignore-case ignore-all-space ignore-space-change ignore-blank-lines report-identical-files color exclude width stat', number: true }),
  cmp: program({ short: 'blsxz', value: 'in' }),
  jq: program({ short: 'cnrRSseajMC', long: 'compact-output null-input raw-output raw-input sort-keys slurp exit-status join-output ascii-output tab monochrome-output color-output arg argjson args jsonargs' }),
  basename: program({ short: 'a', value: 's' }), dirname: program(), realpath: program({ short: 'emLPqsz' }), readlink: program({ short: 'femnqsvz' }),
  ps: program({ short: 'AaCcdefhjlMmrSTvwXx', value: 'GgOopUuts', loose: true }),
  cd: program({ short: 'LP' }), md5: program({ short: 'nqr' }), shasum: program({ short: 'b', value: 'a', long: 'algorithm binary' }),
}));

/** `find` says everything in single words; those that run, delete or write are not among these. */
const FIND = words('-H -L -P -E -s -x -X -d -O1 -O2 -O3 -name -iname -path -ipath -wholename -regex -iregex -type -xtype -maxdepth -mindepth -depth -size -empty -mtime -mmin -atime -amin -ctime -cmin -newer -anewer -cnewer -mount -xdev -perm -user -group -uid -gid -nouser -nogroup -links -inum -samefile -lname -ilname -not -a -and -o -or -print -print0 -prune -quit -ls -true -false -readable -writable -executable -daystart -follow');
/** `test` compares; it has nothing but such words. */
const TEST = /^-[a-zA-Z]{1,2}$/;

const LOG = 'oneline graph decorate no-decorate all branches tags remotes stat shortstat numstat name-only name-status patch no-patch pretty format abbrev-commit no-abbrev-commit abbrev date since until after before author committer grep max-count skip reverse first-parent merges no-merges follow left-right cherry-pick no-color color unified word-diff ignore-all-space ignore-space-change ignore-blank-lines minimal patience histogram summary raw full-index find-renames topo-order date-order no-ext-diff no-textconv relative';
const GIT = new Map(Object.entries({
  status: program({ short: 'sbvz', value: 'u', long: 'short branch porcelain long verbose untracked-files ignored no-ahead-behind ahead-behind show-stash renames no-renames' }),
  log: program({ short: 'pstzicmr', value: 'nLSGUMCl', long: LOG, number: true }),
  diff: program({ short: 'pstzwbRa', value: 'SGUMCDl', long: `${LOG} cached staged merge-base quiet exit-code check diff-filter ignore-submodules submodule text`, number: true }),
  show: program({ short: 'pstzwbacm', value: 'SGUMCl', long: LOG }),
  'rev-parse': program({ short: 'q', long: 'show-toplevel show-cdup show-prefix git-dir git-common-dir is-inside-work-tree is-bare-repository abbrev-ref short verify quiet symbolic-full-name absolute-git-dir all branches tags' }),
  'ls-files': program({ short: 'cdmostukzv', value: 'xX', long: 'cached deleted modified others ignored stage unmerged killed exclude exclude-standard full-name error-unmatch directory' }),
  blame: program({ short: 'elstwfnpcb', value: 'LMC', long: 'date porcelain line-porcelain show-name show-number show-email root' }),
  describe: program({ long: 'tags all always long abbrev dirty exact-match match exclude candidates contains first-parent' }),
  shortlog: program({ short: 'nsec', value: 'w', long: 'numbered summary email since until all no-merges' }),
}));

/** Whether one word that begins with `-` is known to do no harm. */
function known(word, { short, value, long, number }) {
  if (word === '-' || word === '--') return true;
  if (word.startsWith('--')) return long.has(word.slice(2).split('=', 1)[0]);
  if (number && /^-\d+$/.test(word)) return true;
  if (long.has(word.slice(1))) return true;
  for (const letter of word.slice(1)) {
    if (value.has(letter)) return true;
    if (!short.has(letter)) return false;
  }
  return true;
}

/** Letters and digits of any language, and what names, options and wildcards are made of. Everything else means something to a shell, or may. */
const PLAIN = /^[\p{L}\p{M}\p{N} \t\n|&;_./,:=@%+*?[\]~^-]*$/u;
/** Output thrown away, or errors put with the rest: only as whole words. */
const QUIET = /(?<=^|[ \t])(?:2>&1|[12&]?>[ \t]*\/dev\/null)(?=$|[ \t\n;|])/g;

function reads(part) {
  const [name, ...rest] = part.split(/[ \t]+/).filter(Boolean);
  if (name === undefined) return true;
  // What a wildcard stands for is not known here; a file may be called "-delete".
  const wild = rest.some((word) => /^[*?[]/.test(word));
  const options = rest.filter((word) => word.startsWith('-'));
  if (name === 'find') return !wild && options.every((word) => FIND.has(word) || /^-\d+$/.test(word));
  if (name === 'test') return !wild && options.every((word) => TEST.test(word) || /^-\d+$/.test(word));
  if (name === 'mdfind') return !wild && options.every((word) => ['-name', '-onlyin', '-count', '-0'].includes(word));
  const list = name === 'git' ? GIT.get(rest[0]) : PROGRAMS.get(name);
  if (!list || (wild && !list.loose)) return false;
  return options.every((word) => known(word, list));
}

/** Whether a shell command can only read. Anything it is not sure about is a no. */
export function readsOnly(command) {
  if (typeof command !== 'string') return false;
  const plain = command.replace(QUIET, ' ');
  if (!plain.trim() || !PLAIN.test(plain) || /(^|[^&])&([^&]|$)|&&&/.test(plain)) return false;
  return plain.split(/&&|\|\||[;|\n]/).every(reads);
}
