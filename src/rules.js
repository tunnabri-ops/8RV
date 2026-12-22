'use strict';

// Built-in review rules. Each rule is a line pattern with the languages it
// applies to, a severity, and a concrete fix. Patterns are deliberately
// conservative: a finding is a prompt to look, with a confidence attached,
// not a proof of a defect.

const LANG_BY_EXT = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript',
  py: 'python', rb: 'ruby', php: 'php', java: 'java', kt: 'kotlin',
  go: 'go', rs: 'rust', cs: 'csharp', cpp: 'cpp', cc: 'cpp', c: 'c',
  h: 'c', hpp: 'cpp', swift: 'swift', scala: 'scala', sh: 'shell',
  bash: 'shell', zsh: 'shell', sql: 'sql', html: 'html', vue: 'vue',
  svelte: 'svelte', yml: 'yaml', yaml: 'yaml', json: 'json', toml: 'toml',
};

function languageOf(path) {
  const base = String(path).split('/').pop() || '';
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
  return LANG_BY_EXT[ext] || 'other';
}

const JS = ['javascript', 'typescript', 'vue', 'svelte'];
const ALL = ['*'];

// severity: critical | major | minor | info
const RULES = [
  {
    id: 'hardcoded-secret', severity: 'critical', langs: ALL, confidence: 0.85,
    pattern: /\b\w*(api[_-]?key|secret|password|passwd|access[_-]?token|private[_-]?key)\w*\s*[:=]\s*['"][^'"]{8,}['"]/i,
    message: 'A credential-looking value is hard-coded in source.',
    fix: 'Move it to an environment variable or secret store, and rotate the exposed value.',
    skipIf: /process\.env|os\.environ|getenv|example|placeholder|changeme|your[-_]/i,
  },
  {
    id: 'sql-string-build', severity: 'critical',
    langs: [...JS, 'python', 'php', 'java', 'ruby', 'go', 'csharp'], confidence: 0.8,
    pattern: /"[^"]*\b(SELECT\s+[^"]*\sFROM|INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM)\b[^"]*"\s*\+|'[^']*\b(SELECT\s+[^']*\sFROM|INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM)\b[^']*'\s*\+|`[^`]*\b(SELECT\s+[^`]*\sFROM|INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM)\b[^`]*\$\{|f['"][^'"]*\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b[^'"]*\{/i,
    message: 'SQL is built by string interpolation or concatenation.',
    fix: 'Use parameterised queries / bound parameters instead of building the SQL text.',
  },
  {
    id: 'xss-inner-html', severity: 'major', langs: [...JS, 'html'], confidence: 0.75,
    pattern: /\.innerHTML\s*=(?!=)|document\.write\s*\(|dangerouslySetInnerHTML/,
    message: 'HTML is injected without an obvious sanitiser (XSS risk if any part is user-controlled).',
    fix: 'Use textContent, or sanitise with a vetted sanitiser before assigning HTML.',
    skipIf: /DOMPurify|sanitize|escapeHtml/i,
  },
  {
    id: 'code-eval', severity: 'major', langs: [...JS, 'python', 'php', 'ruby'], confidence: 0.85,
    pattern: /(^|[^\w.])(eval|exec)\s*\(|new Function\s*\(/,
    message: 'Dynamic code evaluation can execute attacker-controlled input.',
    fix: 'Replace eval/exec with a parser or an explicit dispatch table.',
  },
  {
    id: 'shell-concat', severity: 'critical', langs: [...JS, 'python', 'php', 'ruby', 'go'], confidence: 0.8,
    pattern: /\b(exec|execSync|system|popen|shell_exec|passthru)\s*\([^)]*(\+|\$\{|%s|format\s*\()/,
    message: 'A shell command is built from interpolated values (command injection risk).',
    fix: 'Call the program with an argv array and no shell, validating each argument.',
  },
  {
    id: 'unsafe-deserialize', severity: 'major', langs: ['python', 'php', 'ruby', 'java'], confidence: 0.85,
    pattern: /pickle\.loads?\s*\(|yaml\.load\s*\((?![^)]*SafeLoader)|unserialize\s*\(|Marshal\.load\s*\(|readObject\s*\(/,
    message: 'Unsafe deserialisation of untrusted data can lead to code execution.',
    fix: 'Use a safe loader (yaml.safe_load) or a data-only format such as JSON.',
  },
  {
    id: 'weak-random-security', severity: 'major', langs: [...JS, 'python', 'java', 'php'], confidence: 0.65,
    pattern: /(Math\.random|random\.random|rand\s*\()\s*[^;\n]*(token|password|secret|session|otp|code)|(token|password|secret|session|otp)\w*\s*[:=][^;\n]*(Math\.random|random\.random)/i,
    message: 'A non-cryptographic random source appears to feed a security value.',
    fix: 'Use a CSPRNG (crypto.randomBytes / secrets module / SecureRandom).',
  },
  {
    id: 'weak-hash-password', severity: 'major', langs: ALL, confidence: 0.7,
    pattern: /\b(md5|sha1)\b[^;\n]*(password|passwd|credential)|(password|passwd)[^;\n]*\b(md5|sha1)\b/i,
    message: 'A fast hash (MD5/SHA-1) appears to be used for passwords.',
    fix: 'Hash passwords with bcrypt, scrypt or Argon2id with a per-user salt.',
  },
  {
    id: 'null-deref-chain', severity: 'major', langs: JS, confidence: 0.6,
    pattern: /\.(find|querySelector|getElementById|match|exec)\s*\([^)]*\)\s*\.\w/,
    message: 'The result of a lookup that can return null/undefined is dereferenced directly.',
    fix: 'Check for null/undefined first, or use optional chaining with a fallback.',
  },
  {
    id: 'optional-get', severity: 'major', langs: ['java', 'kotlin'], confidence: 0.7,
    pattern: /\.get\s*\(\s*\)\s*\./,
    message: 'Optional.get() without a presence check throws when the value is absent (NPE-style failure).',
    fix: 'Use orElse / orElseThrow with a clear error, or map over the Optional.',
  },
  {
    id: 'map-get-deref', severity: 'minor', langs: ['java', 'kotlin', 'csharp'], confidence: 0.55,
    pattern: /\.get\s*\([^)]*\)\s*\.\w+\s*\(/,
    message: 'Map.get() can return null; the result is dereferenced immediately.',
    fix: 'Check for null, or use getOrDefault / computeIfAbsent.',
  },
  {
    id: 'shared-mutable-static', severity: 'major', langs: ['java', 'csharp', 'kotlin', 'scala'], confidence: 0.65,
    pattern: /\bstatic\b[^;\n]*\b(HashMap|ArrayList|HashSet|Dictionary|List|Map)\b[^;\n]*=/,
    message: 'A shared mutable static collection is a thread-safety hazard under concurrent access.',
    fix: 'Use a concurrent collection, synchronise access, or make the state instance-scoped.',
    skipIf: /Concurrent|CopyOnWrite|synchronized|Immutable|unmodifiable/i,
  },
  {
    id: 'mutable-default-arg', severity: 'major', langs: ['python'], confidence: 0.9,
    pattern: /def\s+\w+\s*\([^)]*=\s*(\[\]|\{\}|set\(\))/,
    message: 'A mutable default argument is shared across every call.',
    fix: 'Default to None and create the list/dict inside the function.',
  },
  {
    id: 'bare-except', severity: 'minor', langs: ['python'], confidence: 0.85,
    pattern: /^\s*except\s*:/,
    message: 'A bare except catches everything, including KeyboardInterrupt and SystemExit.',
    fix: 'Catch the specific exception types you can handle.',
  },
  {
    id: 'empty-catch', severity: 'minor', langs: [...JS, 'java', 'csharp', 'php', 'kotlin', 'scala'], confidence: 0.85,
    pattern: /catch\s*(\([^)]*\))?\s*\{\s*\}/,
    message: 'An empty catch block silently swallows failures.',
    fix: 'Log with context, rethrow, or handle the specific failure; comment if ignoring is deliberate.',
  },
  {
    id: 'go-ignored-error', severity: 'minor', langs: ['go'], confidence: 0.7,
    pattern: /^\s*(_\s*,\s*)*_\s*:?=\s*\w+\s*\(/,
    message: 'A return value (often an error) is assigned to _ and ignored.',
    fix: 'Check the error, or comment why ignoring it is safe here.',
  },
  {
    id: 'rust-unwrap', severity: 'minor', langs: ['rust'], confidence: 0.6,
    pattern: /\.(unwrap|expect)\s*\(/,
    message: 'unwrap/expect panics on None/Err; in production paths this crashes the process.',
    fix: 'Propagate with ? or handle the error case explicitly.',
    skipInTests: true,
  },
  {
    id: 'async-foreach', severity: 'major', langs: JS, confidence: 0.85,
    pattern: /\.forEach\s*\(\s*async\b/,
    message: 'async callbacks in forEach are not awaited; errors are lost and ordering is not guaranteed.',
    fix: 'Use for...of with await, or Promise.all over map.',
  },
  {
    id: 'loose-equality', severity: 'minor', langs: JS, confidence: 0.7,
    pattern: /[^=!<>]==(?!=)|!=(?!=)/,
    message: 'Loose equality coerces types and hides bugs.',
    fix: 'Use === / !== (the one common exception is == null for null-or-undefined).',
    skipIf: /==\s*null|!=\s*null|null\s*==|null\s*!=/,
  },
  {
    id: 'debug-leftover', severity: 'minor', langs: [...JS, 'python', 'ruby', 'php'], confidence: 0.8,
    pattern: /^\s*(console\.(log|debug|trace)|debugger\b|print\s*\(|pdb\.set_trace|binding\.pry|var_dump\s*\()/,
    message: 'Debug output left in the change.',
    fix: 'Remove it, or route it through the project logger at debug level.',
    skipInTests: true,
  },
  {
    id: 'todo-added', severity: 'info', langs: ALL, confidence: 0.95,
    pattern: /\b(TODO|FIXME|XXX|HACK)\b/,
    message: 'A TODO/FIXME marker is being added.',
    fix: 'Link a tracked issue, or resolve it before merging.',
  },
  {
    id: 'tls-verify-off', severity: 'critical', langs: ALL, confidence: 0.9,
    pattern: /rejectUnauthorized\s*:\s*false|verify\s*=\s*False|InsecureSkipVerify\s*:\s*true|CURLOPT_SSL_VERIFYPEER\s*,\s*(false|0)/,
    message: 'TLS certificate verification is disabled.',
    fix: 'Keep verification on; pin or add the correct CA instead.',
  },
  {
    id: 'cors-wildcard-credentials', severity: 'major', langs: ALL, confidence: 0.7,
    pattern: /Access-Control-Allow-Origin['"]?\s*[:=]\s*['"]\*['"]|origin\s*:\s*['"]\*['"][^;\n]*credentials|credentials\s*:\s*true[^;\n]*origin\s*:\s*['"]\*['"]/,
    message: 'A wildcard CORS origin combined with credentials exposes authenticated responses.',
    fix: 'Allow-list the exact origins that may send credentialed requests.',
  },
  {
    id: 'sleep-in-test-or-retry', severity: 'info', langs: ALL, confidence: 0.5,
    pattern: /\b(setTimeout|sleep|Thread\.sleep|time\.sleep)\s*\(\s*[1-9]\d{3,}/,
    message: 'A long fixed sleep usually signals a race being papered over.',
    fix: 'Wait on a condition/event with a timeout instead of sleeping a fixed duration.',
  },
];

function compileCustomRules(list) {
  if (!Array.isArray(list)) throw new Error('custom rules must be an array');
  return list.map((r, i) => {
    if (!r || typeof r !== 'object') throw new Error(`custom rule ${i}: not an object`);
    if (!r.id || !/^[a-z0-9][a-z0-9-]*$/.test(r.id)) throw new Error(`custom rule ${i}: id must be lowercase-kebab`);
    if (!r.pattern) throw new Error(`custom rule ${r.id}: pattern is required`);
    let pattern;
    try { pattern = new RegExp(r.pattern, r.flags || ''); }
    catch (e) { throw new Error(`custom rule ${r.id}: invalid pattern: ${e.message}`); }
    const severity = r.severity || 'minor';
    if (!['critical', 'major', 'minor', 'info'].includes(severity)) {
      throw new Error(`custom rule ${r.id}: severity must be critical|major|minor|info`);
    }
    return {
      id: r.id, severity, langs: Array.isArray(r.langs) && r.langs.length ? r.langs : ['*'],
      pattern, message: r.message || `Matches custom rule ${r.id}.`,
      fix: r.fix || '', confidence: typeof r.confidence === 'number' ? r.confidence : 0.7,
      custom: true,
    };
  });
}

module.exports = { RULES, LANG_BY_EXT, languageOf, compileCustomRules };
