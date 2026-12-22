# Changelog

## 1.0.0

- Diff review anchored to added lines, whole-file scan, and git modes
  (working tree, staged, arbitrary range).
- 24 built-in rules across JavaScript/TypeScript, Python, Java/Kotlin, Go,
  Rust, PHP, Ruby and C#, each with severity, confidence and a concrete fix;
  custom rules from JSON; per-line suppression comments.
- Deterministic file selection (lockfiles, binaries, vendored, generated
  and minified files skipped with reasons) and bundling of related files.
- Agent delegation pack with coverage checklist, and finding validation that
  rejects position drift, duplicates and unreviewed files.
- Optional OpenAI-compatible model review through the same validation gate.
- Output as text, Markdown, JSON, SARIF 2.1.0 or GitHub annotations; CI
  fail gate by severity.
- Local web studio (127.0.0.1) and MCP stdio server with 5 tools.
