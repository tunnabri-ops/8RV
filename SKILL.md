---
name: 8rv-code-review
description: Review a git diff or whole files with deterministic rules and position-verified findings. Use when asked to review code, check a change before committing, produce a PR review comment, or validate another agent's review findings.
---

# 8RV code review

8RV is a zero-dependency Node.js tool. Deterministic code selects files,
bundles related ones, matches rules by language, and verifies finding
positions; judgement comes from its rules or from you.

## Review a change

```sh
node bin/8rv.js review --git                 # uncommitted vs HEAD
node bin/8rv.js review --git main...HEAD --format md
node bin/8rv.js scan src/                    # whole files
```

Exit code 1 means a finding met `--fail-on` (default `critical`).

## Review it yourself, with guardrails

1. `node bin/8rv.js delegate --git > pack.json`
2. Work through every bundle in the pack. Account for every path in
   `coverage` in your `coveredFiles`.
3. Report only defects on added lines, using the exact added-line numbers
   given per file. Severity: critical = exploitable/data loss, major =
   likely bug, minor = maintainability, info = note.
4. Write findings JSON matching `outputSchema`, then run
   `node bin/8rv.js validate --diff <diff> --findings findings.json`.
   Fix or drop anything it rejects — a rejected position means the finding
   points outside the change.

## Rules

- Never report a line that is not an added line in diff mode.
- Prefer precision: a short list of real defects over many guesses.
- Secret values are redacted in 8RV output; keep them redacted in yours.
- Suppress a false positive in code with `// 8rv-ignore <rule-id>` or
  `8rv-ignore-next-line`, with a reason in the same comment.
