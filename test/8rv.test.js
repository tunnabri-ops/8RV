'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { parseDiff, reviewDiff, reviewFiles, bundleFiles, redact } = require('../src/review');
const { delegatePack, validateFindings, modelReview } = require('../src/delegate');
const { toMarkdown, toSarif, toGithubAnnotations } = require('../src/format');
const { compileCustomRules, languageOf } = require('../src/rules');
const { createServer } = require('../src/server');
const { handle } = require('../src/mcp');
const { parseArgs, gate } = require('../bin/8rv');

const BAD = fs.readFileSync(path.join(__dirname, '..', 'examples', 'bad.diff'), 'utf8');
const CLEAN = fs.readFileSync(path.join(__dirname, '..', 'examples', 'clean.js'), 'utf8');

function diffFor(file, lines, start = 1) {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -0,0 +${start},${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    '',
  ].join('\n');
}

test('parseDiff anchors added lines to new-file numbers', () => {
  const files = parseDiff(BAD);
  const users = files.find((f) => f.path === 'src/users.js');
  assert.deepStrictEqual(users.added.map((a) => a.line), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.strictEqual(users.removed, 0);
});

test('review finds the planted defects at the right lines', () => {
  const r = reviewDiff(BAD);
  const by = Object.fromEntries(r.findings.map((f) => [f.ruleId, f]));
  assert.strictEqual(by['hardcoded-secret'].line, 2);
  assert.strictEqual(by['hardcoded-secret'].severity, 'critical');
  assert.strictEqual(by['sql-string-build'].line, 5);
  assert.strictEqual(by['xss-inner-html'].line, 7);
  assert.strictEqual(by['debug-leftover'].line, 8);
  assert.strictEqual(by['todo-added'].severity, 'info');
  assert.strictEqual(r.verdict, 'request-changes');
  assert.ok(r.score < 60);
});

test('secret values are redacted from snippets', () => {
  const r = reviewDiff(BAD);
  const f = r.findings.find((x) => x.ruleId === 'hardcoded-secret');
  assert.ok(!f.snippet.includes('sk-live'));
  assert.ok(redact('token = "abcdefghijklmnop"').includes('redacted'));
});

test('lockfiles and binaries are skipped with reasons', () => {
  const r = reviewDiff(BAD);
  assert.deepStrictEqual(r.skipped, [{ path: 'package-lock.json', reason: 'lockfile' }]);
  const bin = reviewDiff(diffFor('logo.png', ['not really code eval(x)']));
  assert.strictEqual(bin.skipped[0].reason, 'binary');
  assert.strictEqual(bin.findings.length, 0);
});

test('clean code scans clean', () => {
  const r = reviewFiles([{ path: 'src/clean.js', content: CLEAN }]);
  assert.strictEqual(r.findings.length, 0);
  assert.strictEqual(r.score, 100);
  assert.strictEqual(r.verdict, 'approve');
});

test('only added lines are reviewed in diff mode', () => {
  const diff = [
    'diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js',
    '@@ -1,2 +1,2 @@', ' eval(oldCode);', '+const x = 1;', '',
  ].join('\n');
  const r = reviewDiff(diff);
  assert.ok(!r.findings.some((f) => f.ruleId === 'code-eval'));
});

test('suppression comments work per rule and for next line', () => {
  const diff = diffFor('a.js', [
    'console.log("x"); // 8rv-ignore debug-leftover',
    '// 8rv-ignore-next-line code-eval',
    'eval(code);',
    'eval(other);',
  ]);
  const r = reviewDiff(diff);
  assert.ok(!r.findings.some((f) => f.ruleId === 'debug-leftover'));
  const evals = r.findings.filter((f) => f.ruleId === 'code-eval');
  assert.strictEqual(evals.length, 1);
  assert.strictEqual(evals[0].line, 4);
});

test('multi-language rules: python, java, go, rust', () => {
  const py = reviewFiles([{ path: 'a.py', content: 'def f(items=[]):\n    try:\n        pass\n    except:\n        pass\n' }]);
  assert.ok(py.findings.some((f) => f.ruleId === 'mutable-default-arg'));
  assert.ok(py.findings.some((f) => f.ruleId === 'bare-except'));
  const java = reviewFiles([{ path: 'A.java', content: 'class A { static HashMap<String,String> cache = new HashMap<>(); String s = opt.get().name(); }\n' }]);
  assert.ok(java.findings.some((f) => f.ruleId === 'shared-mutable-static'));
  assert.ok(java.findings.some((f) => f.ruleId === 'optional-get'));
  const go = reviewFiles([{ path: 'a.go', content: 'package a\nfunc f() {\n\t_ = doThing()\n}\n' }]);
  assert.ok(go.findings.some((f) => f.ruleId === 'go-ignored-error'));
  const rs = reviewFiles([{ path: 'a.rs', content: 'fn f() { let x = v.unwrap(); }\n' }]);
  assert.ok(rs.findings.some((f) => f.ruleId === 'rust-unwrap'));
  const rsTest = reviewFiles([{ path: 'tests/a.rs', content: 'fn f() { let x = v.unwrap(); }\n' }]);
  assert.ok(!rsTest.findings.some((f) => f.ruleId === 'rust-unwrap'));
});

test('custom rules compile, apply, and reject bad input', () => {
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'rules.json'), 'utf8'));
  const r = reviewDiff(BAD, { customRules: rules });
  const f = r.findings.find((x) => x.ruleId === 'no-direct-db-in-handler');
  assert.ok(f);
  assert.strictEqual(f.source, 'custom');
  assert.throws(() => compileCustomRules([{ id: 'Bad Id', pattern: 'x' }]), /lowercase-kebab/);
  assert.throws(() => compileCustomRules([{ id: 'ok', pattern: '(' }]), /invalid pattern/);
  assert.throws(() => compileCustomRules([{ id: 'ok', pattern: 'x', severity: 'huge' }]), /severity/);
});

test('coverage finding when source changes without tests', () => {
  const lines = Array.from({ length: 25 }, (_, i) => `const v${i} = ${i};`);
  const r = reviewDiff(diffFor('src/big.js', lines));
  assert.ok(r.findings.some((f) => f.ruleId === 'no-test-change'));
  const withTest = reviewDiff(diffFor('src/big.js', lines) + diffFor('test/big.test.js', ['// test']));
  assert.ok(!withTest.findings.some((f) => f.ruleId === 'no-test-change'));
});

test('related files bundle together', () => {
  const files = parseDiff(
    diffFor('src/users.js', ['const a = 1;'])
    + diffFor('src/users.test.js', ['// t'])
    + diffFor('i18n/messages_en.json', ['{}'])
    + diffFor('i18n/messages_bn.json', ['{}']),
  );
  const bundles = bundleFiles(files);
  assert.strictEqual(bundles.length, 2);
  assert.deepStrictEqual(bundles.find((b) => b.key === 'src/users').files.sort(),
    ['src/users.js', 'src/users.test.js']);
});

test('delegate pack carries coverage, bundles and matched rules', () => {
  const pack = delegatePack(BAD, { focus: 'security' });
  assert.deepStrictEqual(pack.coverage, ['src/users.js']);
  assert.strictEqual(pack.skipped[0].reason, 'lockfile');
  assert.strictEqual(pack.bundles[0].files[0].language, 'javascript');
  assert.ok(pack.bundles[0].files[0].rules.some((r) => r.id === 'sql-string-build'));
  assert.ok(pack.outputSchema.findings[0].line.includes('added-line'));
});

test('validateFindings accepts real positions, rejects drift and duplicates', () => {
  const out = validateFindings(BAD, {
    coveredFiles: ['src/users.js'],
    findings: [
      { file: 'src/users.js', line: 5, severity: 'critical', message: 'SQL injection via name parameter', confidence: 0.95 },
      { file: 'src/users.js', line: 99, severity: 'major', message: 'Imagined line far away' },
      { file: 'src/other.js', line: 1, severity: 'major', message: 'File not in this change' },
      { file: 'src/users.js', line: 5, severity: 'critical', message: 'SQL injection via name parameter' },
      { file: 'src/users.js', line: 6, severity: 'huge', message: 'Bad severity value here' },
    ],
  });
  assert.strictEqual(out.accepted.length, 1);
  assert.strictEqual(out.accepted[0].source, 'agent');
  assert.strictEqual(out.rejected.length, 4);
  assert.ok(out.rejected.some((r) => /position drift/.test(r.reason)));
  assert.deepStrictEqual(out.uncovered, []);
});

test('uncovered files are reported', () => {
  const out = validateFindings(BAD, { coveredFiles: [], findings: [] });
  assert.deepStrictEqual(out.uncovered, ['src/users.js']);
});

test('modelReview validates model output through the same gate', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      assert.strictEqual(parsed.model, 'test-model');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          coveredFiles: ['src/users.js'],
          findings: [
            { file: 'src/users.js', line: 2, severity: 'critical', message: 'Hard-coded API key committed', fix: 'Rotate and use env' },
            { file: 'src/users.js', line: 500, severity: 'major', message: 'Drifted position from the model' },
          ],
        }) } }],
      }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const out = await modelReview(BAD, {
      model: 'test-model',
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    });
    assert.strictEqual(out.accepted.length, 1);
    assert.strictEqual(out.rejected.length, 1);
  } finally {
    server.close();
  }
});

test('formats: markdown table, SARIF, GitHub annotations', () => {
  const r = reviewDiff(BAD);
  const md = toMarkdown(r);
  assert.ok(md.includes('## 8RV code review'));
  assert.ok(md.includes('src/users.js:2'));
  const sarif = toSarif(r);
  assert.strictEqual(sarif.version, '2.1.0');
  assert.ok(sarif.runs[0].results.length >= 5);
  assert.strictEqual(sarif.runs[0].results[0].level, 'error');
  const ann = toGithubAnnotations(r);
  assert.ok(ann.includes('::error file=src/users.js,line=2'));
});

test('language detection', () => {
  assert.strictEqual(languageOf('a/b.tsx'), 'typescript');
  assert.strictEqual(languageOf('x.py'), 'python');
  assert.strictEqual(languageOf('Makefile'), 'other');
});

test('CLI arg parsing and fail gate', () => {
  const args = parseArgs(['review', '--diff', 'x.diff', '--fail-on', 'major', '--staged']);
  assert.strictEqual(args.diff, 'x.diff');
  assert.strictEqual(args.staged, true);
  const r = reviewDiff(BAD);
  assert.strictEqual(gate(r, {}), 1);
  assert.strictEqual(gate(reviewFiles([{ path: 'c.js', content: CLEAN }]), {}), 0);
  assert.throws(() => gate(r, { 'fail-on': 'nope' }), /fail-on/);
});

test('studio API reviews diffs and serves rules', async () => {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await (await fetch(`${base}/`)).text();
    assert.ok(page.includes('8RV — code review studio'));
    const rules = await (await fetch(`${base}/api/rules`)).json();
    assert.ok(rules.length >= 20);
    const res = await fetch(`${base}/api/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diff: BAD }),
    });
    const body = await res.json();
    assert.strictEqual(body.verdict, 'request-changes');
    const bad = await fetch(`${base}/api/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.strictEqual(bad.status, 400);
  } finally {
    server.close();
  }
});

test('MCP tools list and call', () => {
  const list = handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.strictEqual(list.result.tools.length, 5);
  const call = handle({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'review_diff', arguments: { diff: BAD } },
  });
  const out = JSON.parse(call.result.content[0].text);
  assert.strictEqual(out.verdict, 'request-changes');
  const init = handle({ jsonrpc: '2.0', id: 3, method: 'initialize' });
  assert.strictEqual(init.result.serverInfo.name, '8rv');
});
