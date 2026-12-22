# 8RV

**Code review where the positions are guaranteed, not guessed.**

General-purpose agents reviewing code have three classic failure modes: they
skip files in large changes, they report issues on lines that do not exist,
and their quality swings with the prompt. 8RV splits the job the way it
should be split:

- **Deterministic code** decides which files are in scope (lockfiles,
  binaries, vendored and generated files are skipped with a stated reason),
  bundles related files together (implementation + its test, locale
  siblings), matches review rules to each file's language, and verifies that
  every reported finding points at a real added line.
- **Judgement** comes from 24 built-in rules across JavaScript/TypeScript,
  Python, Java/Kotlin, Go, Rust, PHP, Ruby and C# — or from your own coding
  agent, or any OpenAI-compatible model endpoint, whose findings pass
  through the same position validation before you see them.

Zero dependencies. Node.js 18+. Everything runs locally; no code leaves your
machine unless you explicitly configure a model endpoint.

Inspired by [alibaba/open-code-review](https://github.com/alibaba/open-code-review).
8RV is an independent implementation of the same idea at a smaller scale; no
code or text was copied.

## Quick start

```sh
git clone https://github.com/tunnabri-ops/8RV.git
cd 8RV
node bin/8rv.js demo          # review the bundled example diff
node --test                   # run the test suite
```

Review your own work:

```sh
node bin/8rv.js review --git            # uncommitted changes vs HEAD
node bin/8rv.js review --staged         # staged changes
node bin/8rv.js review --git main...HEAD
node bin/8rv.js review --diff change.diff --format md     # PR-comment Markdown
git diff | node bin/8rv.js review --format sarif > results.sarif
node bin/8rv.js scan src/               # whole files, no git needed
```

Exit code is `1` when a finding meets `--fail-on` (default `critical`), so
it drops straight into CI. `--format github` emits workflow annotations.

## What it checks

24 built-in rules, each with a severity, a confidence, and a concrete fix:
hard-coded secrets (redacted in output), SQL built by string interpolation,
`innerHTML` XSS, `eval`, shell-command concatenation, unsafe
deserialisation, weak randomness/hashing for security values, TLS
verification switched off, null-dereference chains, `Optional.get()`,
shared mutable statics (thread safety), mutable default arguments, empty
catch blocks, ignored Go errors, Rust `unwrap`, `async` in `forEach`,
loose equality, debug leftovers, added TODOs, and more. Plus whole-change
signals: source changed with no test change, and very large changes.

Every finding is anchored to an added line in diff mode — code you did not
touch is never flagged. Suppress a finding where it is wrong:

```js
console.log('boot'); // 8rv-ignore debug-leftover
// 8rv-ignore-next-line code-eval
eval(trustedTemplate);
```

Add your team's rules as JSON (see `examples/rules.json`):

```sh
node bin/8rv.js review --git --rules examples/rules.json
```

## Let your agent review, with guardrails

```sh
node bin/8rv.js delegate --git > pack.json
```

The pack bundles related files, attaches the rules that apply to each file,
and carries a coverage checklist: every in-scope file must be accounted
for. Hand it to Claude Code, Codex, Cursor or any agent, then validate what
comes back:

```sh
node bin/8rv.js validate --diff change.diff --findings findings.json
```

Findings pointing at lines outside the change (position drift), duplicates,
bad severities and unreviewed files are rejected with reasons. Or call a
model directly — any OpenAI-compatible endpoint, including a local one:

```sh
OPENAI_API_KEY=... node bin/8rv.js model --diff change.diff --model gpt-4o-mini
node bin/8rv.js model --diff change.diff --model llama3.1 --base-url http://127.0.0.1:11434/v1
```

The key is read from the environment (`--api-key-env` to rename it) and is
never stored or printed.

## Studio and MCP

```sh
node bin/8rv.js serve     # http://127.0.0.1:8378 — paste a diff, get findings
node bin/8rv.js mcp       # MCP stdio server: review_diff, scan_code,
                          # delegate_pack, validate_findings, list_rules
```

## Honest limits

- Rules are line patterns with stated confidence, not a compiler or a dataflow
  analyser. They catch the common shapes of each defect and will miss
  indirect ones; treat a finding as "look here", with the fix as a starting
  point.
- Diff mode only sees added lines, so a defect created by *removing* a guard
  in another file is out of scope. Use `scan` for whole-file audits.
- The model path is only as good as the model; 8RV guarantees positions,
  coverage accounting and de-duplication, not judgement.
- No repository hosting integration: it produces text/Markdown/JSON/SARIF/
  GitHub annotations for you or your CI to post.

## Layout

```
bin/8rv.js        CLI
src/rules.js      built-in rules + custom rule compiler
src/review.js     diff parsing, file selection, bundling, scoring
src/delegate.js   agent pack, finding validation, model endpoint
src/format.js     text / Markdown / SARIF / GitHub annotations
src/server.js     local web studio
src/mcp.js        MCP stdio server
examples/         a bad diff, a clean file, custom rules
test/             node --test suite
```

MIT licensed.
