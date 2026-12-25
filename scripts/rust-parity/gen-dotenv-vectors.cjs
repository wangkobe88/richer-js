#!/usr/bin/env node
// Generates rust/crates/richer-core/tests/fixtures/dotenv_vectors.json from
// the real Node `dotenv@16.6.1` package (the JS production oracle).
//
// Zero network / zero DB. The dotenv package must already exist locally:
//   DOTENV_PKG=/path/to/node_modules/dotenv node scripts/rust-parity/gen-dotenv-vectors.cjs
// or it is discovered from repo node_modules / ~/.npm/_npx/*/node_modules/dotenv.
// The script refuses any version other than 16.6.1 and is deterministic.

const fs = require('fs');
const path = require('path');
const os = require('os');

const EXPECTED_VERSION = '16.6.1';
const repoRoot = path.resolve(__dirname, '..', '..');

function readVersion(pkgDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
  } catch (_) {
    return null;
  }
}

function findDotenv() {
  const candidates = [];
  if (process.env.DOTENV_PKG) candidates.push(process.env.DOTENV_PKG);
  candidates.push(path.join(repoRoot, 'node_modules', 'dotenv'));
  try {
    candidates.push(require.resolve('dotenv'));
  } catch (_) {}
  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  try {
    for (const d of fs.readdirSync(npxRoot)) {
      candidates.push(path.join(npxRoot, d, 'node_modules', 'dotenv'));
    }
  } catch (_) {}
  for (const dir of candidates) {
    const v = readVersion(dir);
    if (v === EXPECTED_VERSION) return { dir, version: v };
  }
  const seen = candidates.map((d) => `${d}:${readVersion(d)}`).join(', ');
  throw new Error(`dotenv@${EXPECTED_VERSION} not found locally (searched: ${seen})`);
}

const { dir: dotenvDir, version } = findDotenv();
const dotenv = require(dotenvDir);

function parseCase(name, input) {
  const parsed = dotenv.parse(input);
  return { name, input, expected: parsed };
}

// ── explicit semantic coverage (synthetic values only; no real secrets) ──
const explicit = [];
function add(name, input) {
  explicit.push(parseCase(name, input));
}

add('empty_input', '');
add('blank_lines', '\n\n  \n\t\n');
add('comment_only', '# comment line\n   # indented comment\n');
add('simple_and_equal', 'SIMPLE=value\nA=a=b=c\nTRAILING_EQ=value=\n');
add('spaces_around_key_eq', ' A = 1 \n  B\t=\t2\t\n\nC=3\n');
add('empty_values', 'EMPTY=\nEMPTY_SPACE=   \nVALUE_TAB_ONLY=\t\n');
add('unquoted_spacing', 'UNQUOTED_SPACE=  trimmed?  \n');
add('double_quotes', 'DQ="hello world"\nQUOTED_INNER_SPACE="  padded  "\nEMPTY_DQ=""\n');
add('single_quotes', "SQ='single value'\nEMPTY_SQ=''\n");
add('backtick_quotes', 'BT=`x y`\nEMPTY_BT=``\nBT_HASH=`a#b`\n');
add('quote_mixed', 'QUOTE_MIXED="a\'b"\nQUOTE_MIXED2=\'a"b\'\nDQ_INNER_SQ="it\'s # ok"\nSQ_INNER_DQ=\'say "hi" # ok\'\n');
add('inline_comment_in_unquoted', 'INLINE_COMMENT=abc # trailing comment\nHASH_NO_SPACE=abc#def\nA=abc   # c\n');
add('hash_leading_and_empty', 'HASH_LEADING=#comment\nCOMMENT_ONLY_EMPTY= #comment\nHASH_AFTER_EQ=#\nHASH_AFTER_EQ_SPACE=   #c\nHASH_VALUE=# "x"\n');
add('hash_in_quotes_kept', 'A="a#b"\nB=\'a#b\'\nC=`a#b`\nD="x # y" # real\n');
add('comment_after_quotes', 'A="hello" # tail\nB=\'hello\' # tail\nC="x"#c\nD= \'z\'  # t\n');
add('quotes_trailing_junk', 'A="x" junk\nB=\'x\' junk\nC="x"#y\nD="x" junk # c\n');
add('unclosed_quotes', 'UNCLOSED="unclosed\nUNCLOSED_SQ=\'unclosed\nUNCLOSED_BT=`unclosed\nB=2\n');
add('quote_only_values', 'A="\nB=\'\nC=`\nD=""\nE=\'\'\nF=``\n');
add('double_quote_escapes', 'ESC_QUOTE="a\\"b"\nC="a\\nb"\nD="a\\rb"\nE="a\\tb"\nB="a\\\\b"\n');
add('double_quote_escaped_backslash_n', 'A="a\\\\nb"\nB="a\\\\\\nb"\nC="a\\n\\rb"\n');
add('double_quote_unmatched_backslash', 'A="abc\\"\nB="abc\\\\"\n');
add('single_backtick_escapes', "A='a\\'b'\nB='a\\\\b'\nC='a\\nb'\nD=`a\\`b`\nE=`a\\nb`\n");
add('single_escape_close_backtrack', "A='a\\' # c\nB=2\n");
add('backtick_escape_close_backtrack', 'A=`a\\` # c\nB=2\n');
add('multiline_double', 'MULTI="line1\nline2"\nAFTER=3\n');
add('multiline_single', "MULTI='line1\nline2'\nAFTER=3\n");
add('multiline_backtick', 'MULTI=`line1\nline2`\nAFTER=3\n');
// QA N-a: quoted values containing CR / CRLF (and lone CR line separators)
// lock pre-parse `\r\n?` -> `\n` normalization; disabling it leaves raw CR
// inside quoted values. Without these vectors `dotenv_parity` stayed green
// when CR normalization was removed.
add('multiline_double_crlf', 'MULTI="a\r\nb"\r\nAFTER=3\r\n');
add('multiline_double_cr_lf', 'MULTI="a\rb"\nAFTER=3\n');
add('multiline_single_crlf', "MULTI='a\r\nb'\r\nAFTER=3\r\n");
add('multiline_single_cr_lf', "MULTI='a\rb'\nAFTER=3\n");
add('multiline_backtick_crlf', 'MULTI=`a\r\nb`\r\nAFTER=3\r\n');
add('multiline_backtick_cr', 'MULTI=`a\rb`\rAFTER=3\r');
add('quoted_crlf_comment_junk', 'A="x\r\ny" # c\r\nB="p\rq" junk\rC=3\r');
add('quoted_escaped_cr_lf_no_expand_single', 'A="a\\r\\nb"\r\nB=\'a\\r\\nb\'\r\nC="a\rb"\r\n');
add('multiline_crlf_empty', 'A="\r\n"\r\nB=2\r\n');
add('multiline_comment_after', 'A="l1\nl2" # tail\nB=3\n');
add('multiline_junk_fallback', 'A="l1\nl2" junk\nB=3\n');
add('multiline_with_hash', 'A="l1#x\nl2"\nB=2\n');
add('multiline_empty', 'A="\n"\nB=2\n');
add('export_prefix', 'export EXPORT_KEY=from_export\nexport\tTAB_KEY=2\nexport  TWO_SPACE=3\nexport: COLON_KEY\n');
add('export_edge_names', 'exported=5\nexportA=1\nexport=6\nexport =1\nexport\nNL_KEY=7\n');
add('colon_separator', 'COLON_SEP: colon_value\nD:\tval\nTAB_COLON:\tv\nMULTI: a: b\n');
add('colon_edge', 'B:val\nC : val\nA:B=1\nA:\n v\n');
add('colon_across_line_fails', 'A\n: v\nB=2\n');
add('key_newline_equals', 'A\n=1\nB\n\n=2\n');
add('key_equals_across_comment_fails', 'A # c\n=1\nB\n# c\n=2\n');
add('key_equals_after_comment_line', 'A\n# c\n=1\n');
add('export_newline_equals', 'export\n=1\nANOTHER=2\n');
add('newline_after_eq_quoted_ok', 'A=\n"x"\nB=2\n');
add('newline_after_eq_quoted_junk', 'A=\n"x" junk\nB=2\n');
add('newline_after_eq_plain', 'A=\nB=2\n');
add('duplicate_last_wins', 'DUP=first\nDUP=second\nDUP=third\nOTHER=1\n');
add('crlf_and_cr', 'A=1\r\nB=2\rC=3\r\n\r\nD=4\r');
add('crlf_with_quotes', 'A="x"\r\nB=1 # c\r\nC=2\r');
add('utf8_bom', '\uFEFFBOM_FIRST=bom_value\r\nSECOND=2\r\n');
add('bom_after_export_and_double', '\uFEFFexport \uFEFFBOM_EXPORT=1\n\uFEFF\uFEFFDOUBLE_BOM=2\n');
add('bom_mid_value', 'A=\uFEFF1\nB=\uFEFF 2\nC= \uFEFFval\uFEFF\n');
add('nbsp_and_unicode_ws', 'A=\u00a01\nB=\u00a0#c\nC=a\u00a0b\nD=a\u00a0\n');
add('line_separator_u2028', 'A=1\u2028B=2\nC="x\u2028y"\nD="z"\u2028E=3\n');
add('paragraph_separator_u2029', 'A=a\u2029b\n#c\u2029D=4\n');
add('key_special_chars', 'A.B-C_d=1\n1=one\n.a=dotstart\n-a=dashstart\n_d=under\n..--__=ok\n');
add('invalid_keys_and_lines', '=NO_KEY\n: colon\nNO_EQUALS\nключ=1\nA:B=1\nB=2\n');
add('proto_key_ignored', '__proto__=x\nconstructor=y\ntoString=z\n');
add('javascript_proto_key_ignored', '__proto__=evil\nAFTER=ok\n');
add('trailing_junk_after_quote_newline', 'A="x"   \nB=2\n');
add('quote_next_line_not_key', 'A="x"\n"b"=2\n"y"\nB=2\n');
add('empty_quotes_per_line', 'A=""\n""\nB=2\n');
add('quote_triple', 'A="""\nB="a"b"c"\nC="a"b"\n');
add('quote_strip_newline_internal', 'A="a"\n"b"\n');
add('quote_strip_u2028_line', 'P=BB \'xA_\u2028" B"\n');
add('quote_strip_u2029_multi', 'A=\'\'hello.=\'\'\u2029 A1:\n');
add('quote_strip_u2028_escaped', 'A.=xx\u2028"\\\\" #c\n');
add('quote_strip_multiline_edges', 'A="a"\n"b"x\nB=2\n');
add('quote_strip_multiple_segments', 'x\u2028"a"\u2029\'b\'\n');
add('quote_strip_greedy_span', 'Q=x\u2028"a"\n"b"\nB=2\n');
add('quoted_with_comment_then_lines', 'A="x"   \n# c\nB=2\n');
add('unquoted_comment_then_lines', 'A=x   \n# c\nB=2\n');
add('semicolon_not_separator', 'A=1;B=2\n');
add('dollar_not_expanded', 'A=$FOO\nB=${BAR}\n');
add('colon_in_value_and_eq', 'A=1:2\nA_COLON: b=c\n');
add('export_after_text', 'A=1 export B=2\n');
add('multiple_assignments_one_line', 'A=1 B=2\n');
add('hash_after_quote_nospace', 'A="x"#c\nB=2\n');
add('hash_inside_multiline_comment', 'A="x # y" # real\nB="x\\" # y" # real\n');
add('only_export', 'export =1\n');
add('export_double', 'export  export A=1\n');
add('export_colon_sep_only', 'export: val\n');
add('equals_after_ws_newline', 'A\n\n=1\nB\n  =2\n');
add('comment_no_trailing_newline', 'A=1 # end');
add('comment_inside_value_cr', 'A=1 # c\rB=2\n');
add('backslash_before_hash', 'A=a\\#b\n');
add('b1_synthetic_encryption_key', 'ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAA#\nOTHER=ok\n');
add('b1_synthetic_encryption_key_spaced', 'ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAA # comment\n');
add('b2_inline_comment', 'INLINE_COMMENT=abc # trailing comment\n');
add('b2_hash_no_space', 'HASH_NO_SPACE=abc#def\n');
add('b2_comment_only_empty', 'COMMENT_ONLY_EMPTY= #comment\n');
add('b2_hash_leading', 'HASH_LEADING=#comment\n');
add('b2_quoted_trailing', 'QUOTED_TRAILING="hello" # tail\n');
add('b2_export', 'export EXPORT_KEY=from_export\n');
add('b2_colon', 'COLON_SEP: colon_value\n');
add('b2_unclosed', 'UNCLOSED="unclosed\n');
add('b2_multiline', 'MULTI="line1\nline2"\n');
add('b2_bom', '\uFEFFBOM_FIRST=bom_value\n');
add('qa_fixture_shape', [
  '# comment line',
  '   # indented comment',
  'SIMPLE=value',
  'DUP=first',
  'DUP=second',
  'SPACED = spaced_value',
  'EMPTY=',
  'EMPTY_SPACE=   ',
  'QUOTED_DOUBLE="hello world"',
  "QUOTED_SINGLE='single value'",
  'QUOTED_INNER_SPACE="  padded  "',
  'UNQUOTED_SPACE=  trimmed?  ',
  'QUOTE_MIXED="a\'b"',
  'QUOTE_MIXED2=\'a"b\'',
  'export EXPORT_KEY=from_export',
  'INLINE_COMMENT=abc # trailing comment',
  'HASH_NO_SPACE=abc#def',
  'COLON_SEP: colon_value',
  'A_MULTI=a=b=c',
  'NO_EQUALS',
  '=NO_KEY',
  'LOWER_case=lower',
  'DOT.KEY=dot',
  'DASH-KEY=dash',
  'ESC_QUOTE="a\\"b"',
  'UNCLOSED="unclosed',
  'TRAILING_EQ=value=',
  'COMMENT_ONLY_EMPTY= #comment',
  'HASH_LEADING=#comment',
  'QUOTED_TRAILING="hello" # tail',
  'MULTI="line1',
  'line2"',
].join('\n') + '\n');

// ── populate (fill-missing) vectors ──
const populateCases = [];
function addPopulate(name, existing, input) {
  const env = JSON.parse(JSON.stringify(existing));
  dotenv.populate(env, dotenv.parse(input), { override: false });
  populateCases.push({ name, existing, input, expected: env });
}
addPopulate('fill_missing_process_env_wins', { PROC_DUP: 'proc_wins', ONLY_PROC: 'proc_only' }, 'PROC_DUP=file_last\nONLY_IN_FILE=file_second\nONLY_IN_FILE=second_wins\nDUP=a\nDUP=b\n');
addPopulate('fill_missing_b1_synthetic', { ENCRYPTION_KEY: 'process-wins' }, 'ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAA#\nNEW=1\n');
addPopulate('fill_missing_empty_existing_value_wins', { EMPTY: '', KEEP: 'x' }, 'EMPTY=filled?\nKEEP=no\nADD=\'quoted # value\' # c\n');
addPopulate('fill_missing_duplicate_last_in_file', {}, 'DUP=first\nDUP=second\n');
addPopulate('fill_missing_absent_gets_empty', {}, 'EMPTY=\nNOEQ\n');

// ── deterministic fuzz (reproducible PRNG + token grammar) ──
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const tokens = [
  '\n', '\r\n', '\r', ' ', '\t', '\u00a0', '\uFEFF', '\u2028', '\u2029',
  '#', '"', "'", '`', '\\', '=', ':', 'export', 'export ', 'export\t', 'export\n',
  'A', 'B', 'a1', 'KEY', 'k_1', '1', '.', '-', '_', 'x', 'hello', '中文',
  '\\n', '\\r', '\\"', "\\'", '\\`', '\\\\', '=1', ': v', ' #c', '#c', '="x"',
  '=""', "=''", '``', ': ', '  ', 'q"', "q'", 'q`',
];
const fuzz = [];
const rnd = mulberry32(0x5eed1606);
for (let i = 0; i < 400; i++) {
  const n = Math.floor(rnd() * 10);
  let s = '';
  for (let j = 0; j < n; j++) {
    s += tokens[Math.floor(rnd() * tokens.length)];
  }
  fuzz.push(parseCase(`fuzz_${String(i).padStart(3, '0')}`, s));
}
// short random raw-char strings over the regex-significant alphabet
const alphabet = ['A', 'B', 'a', '1', '.', '=', ':', '"', "'", '`', '\\', '#', ' ', '\t', '\n', '\r', 'e', 'x', 'p', 'o', 'r', 't'];
for (let i = 0; i < 150; i++) {
  const n = 1 + Math.floor(rnd() * 16);
  let s = '';
  for (let j = 0; j < n; j++) s += alphabet[Math.floor(rnd() * alphabet.length)];
  fuzz.push(parseCase(`fuzz_chars_${String(i).padStart(3, '0')}`, s));
}

// ── raw file-byte cases (QA N-d): Node `fs.readFileSync(path, 'utf8')` decodes
// bytes with UTF-8 replacement (invalid sequences -> U+FFFD) before parse().
// All byte sequences below are synthetic (no real secrets). Rust tests write
// `bytesHex` verbatim to a temp file and compare the loaded map to `expected`.
const fileByteCases = [];
function addFileBytes(name, bytes) {
  const buf = Buffer.from(bytes);
  // Mirrors fs.readFileSync(path, 'utf8'): Buffer#toString('utf8') (does NOT
  // strip a leading UTF-8 BOM; TextDecoder with default ignoreBOM would).
  const text = buf.toString('utf8');
  fileByteCases.push({
    name,
    bytesHex: buf.toString('hex'),
    expected: dotenv.parse(text),
  });
}
addFileBytes('utf8_bom_crlf', [
  0xef, 0xbb, 0xbf, ...Buffer.from('A=1\r\nB=2\r\n'),
]);
addFileBytes('utf8_bom_only', [0xef, 0xbb, 0xbf]);
addFileBytes('invalid_ff_in_double_quotes', [
  ...Buffer.from('A="'), 0xff, ...Buffer.from('"\n'),
]);
addFileBytes('truncated_e2_before_quote', [
  ...Buffer.from('A="'), 0xe2, 0x82, ...Buffer.from('"\n'),
]);
addFileBytes('truncated_e2_then_ascii', [
  ...Buffer.from('A='), 0xe2, 0x82, 0x41, 0x0a,
]);
addFileBytes('truncated_e2_at_eof', [
  ...Buffer.from('A='), 0xe2, 0x82,
]);
addFileBytes('overlong_c0_af', [
  ...Buffer.from('A='), 0xc0, 0xaf, 0x0a,
]);
addFileBytes('surrogate_ed_a0_80', [
  ...Buffer.from('A='), 0xed, 0xa0, 0x80, 0x0a,
]);
addFileBytes('invalid_continuation_80_81', [
  ...Buffer.from('A='), 0x80, 0x81, 0x0a,
]);
addFileBytes('mixed_valid_invalid_double_quotes', [
  ...Buffer.from('A="A'), 0xf0, 0x9f, 0x98, 0x80,
  0xe2, 0x82, 0x42, 0xff, ...Buffer.from('"\n'),
]);
addFileBytes('invalid_unquoted_before_hash', [
  ...Buffer.from('A='), 0xff, ...Buffer.from('#c\n'),
]);
addFileBytes('invalid_bytes_in_comment', [
  ...Buffer.from('# '), 0xff, 0xfe, ...Buffer.from('\nA=1\n'),
]);
addFileBytes('invalid_bytes_plus_quoted_multiline_crlf', [
  ...Buffer.from('MULTI="x'), 0xff, ...Buffer.from('y\r\nz"\r\nAFTER=3\r\n'),
]);

const fixture = {
  oracle: { package: 'dotenv', version, generator: 'scripts/rust-parity/gen-dotenv-vectors.cjs' },
  cases: explicit.concat(fuzz),
  populate_cases: populateCases,
  file_byte_cases: fileByteCases,
};

const outPath = path.join(repoRoot, 'rust', 'crates', 'richer-core', 'tests', 'fixtures', 'dotenv_vectors.json');
const rendered = JSON.stringify(fixture, null, 2) + '\n';
const check = process.argv.includes('--check');
if (check) {
  const existing = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
  if (existing !== rendered) {
    console.error(`fixture mismatch: ${path.relative(repoRoot, outPath)} is stale (re-run without --check)`);
    process.exit(1);
  }
  console.log('fixture matches generator output');
} else {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, rendered, 'utf8');
}
console.log(`dotenv oracle version ${version} (${dotenvDir})`);
console.log(`wrote ${fixture.cases.length} parse cases + ${fixture.populate_cases.length} populate cases + ${fixture.file_byte_cases.length} file-byte cases -> ${path.relative(repoRoot, outPath)}`);
