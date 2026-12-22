'use strict';

// The hybrid half: deterministic code decides which files are in scope, how
// they bundle, which rules apply, and whether a reported position is real.
// A model (yours, via your agent or any OpenAI-compatible endpoint) does the
// judgement. Findings that point at lines outside the change are rejected —
// position drift is the classic failure of agent reviews.

const { parseDiff, skipReason, bundleFiles, SEVERITIES } = require('./review');
const { RULES, languageOf } = require('./rules');

function rulesFor(path) {
  const lang = languageOf(path);
  return RULES.filter((r) => r.langs.includes('*') || r.langs.includes(lang))
    .map((r) => ({ id: r.id, severity: r.severity, message: r.message }));
}

// Build a self-contained review pack an agent can work through bundle by
// bundle, with a coverage checklist so no file is silently skipped.
function delegatePack(diffText, options = {}) {
  const files = parseDiff(diffText);
  const inScope = [];
  const skipped = [];
  for (const f of files) {
    const reason = skipReason(f);
    if (reason) skipped.push({ path: f.path, reason });
    else inScope.push(f);
  }
  const bundles = bundleFiles(inScope).map((b) => ({
    key: b.key,
    files: b.files.map((path) => {
      const f = inScope.find((x) => x.path === path);
      return {
        path,
        language: languageOf(path),
        addedLines: f.added,
        removedLines: f.removed,
        rules: rulesFor(path),
      };
    }),
  }));
  return {
    tool: '8RV',
    version: 1,
    instructions: [
      'Review every bundle. Do not skip a file: the coverage list must account for each one.',
      'Report only defects you can point to on an added line. The line number must be one of the addedLines numbers given for that file.',
      'Severity: critical = exploitable or data loss; major = likely bug or security weakness; minor = maintainability; info = note.',
      'Prefer precision over volume: a short list of real defects beats a long list of guesses.',
      'Return JSON only, matching outputSchema. Then validate it with: 8rv validate --diff <diff> --findings <file>',
    ],
    outputSchema: {
      findings: [{
        file: 'path exactly as given',
        line: 'an added-line number in that file',
        severity: 'critical|major|minor|info',
        ruleId: 'a rule id from the file rules, or "agent" for a judgement call',
        message: 'what is wrong and why it matters',
        fix: 'the concrete change to make',
        confidence: '0..1',
      }],
      coveredFiles: ['every in-scope path you actually reviewed'],
    },
    coverage: inScope.map((f) => f.path),
    skipped,
    bundles,
    focus: options.focus || null,
  };
}

// Validate agent/model findings against the diff. Returns accepted findings
// (normalised, deduped) and rejected ones with the reason.
function validateFindings(diffText, input, options = {}) {
  const files = parseDiff(diffText);
  const addedByPath = new Map(
    files.filter((f) => !skipReason(f)).map((f) => [f.path, new Set(f.added.map((a) => a.line))]),
  );
  const list = Array.isArray(input) ? input : (input && input.findings) || null;
  if (!list) throw new Error('findings must be an array or an object with a findings array');
  const minConfidence = typeof options.minConfidence === 'number' ? options.minConfidence : 0;
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  for (const raw of list) {
    const f = raw && typeof raw === 'object' ? raw : {};
    const reject = (reason) => rejected.push({ finding: raw, reason });
    if (!f.file || typeof f.file !== 'string') { reject('missing file'); continue; }
    if (!addedByPath.has(f.file)) { reject(`file not in review scope: ${f.file}`); continue; }
    if (!Number.isInteger(f.line)) { reject('line must be an integer'); continue; }
    if (!addedByPath.get(f.file).has(f.line)) {
      reject(`line ${f.line} is not an added line in ${f.file} (position drift)`);
      continue;
    }
    if (!SEVERITIES.includes(f.severity)) { reject(`severity must be one of ${SEVERITIES.join('|')}`); continue; }
    if (!f.message || String(f.message).trim().length < 8) { reject('message is missing or too short'); continue; }
    const confidence = typeof f.confidence === 'number' ? f.confidence : 0.7;
    if (confidence < minConfidence) { reject(`confidence ${confidence} below ${minConfidence}`); continue; }
    const key = `${f.file}|${f.line}|${String(f.message).trim().toLowerCase()}`;
    if (seen.has(key)) { reject('duplicate'); continue; }
    seen.add(key);
    accepted.push({
      ruleId: typeof f.ruleId === 'string' && f.ruleId ? f.ruleId : 'agent',
      severity: f.severity, file: f.file, line: f.line, column: 1,
      snippet: '', confidence, source: 'agent',
      message: String(f.message).trim(), fix: f.fix ? String(f.fix).trim() : '',
    });
  }
  const covered = Array.isArray(input && input.coveredFiles) ? input.coveredFiles : null;
  const coverage = files.filter((f) => !skipReason(f)).map((f) => f.path);
  const uncovered = covered ? coverage.filter((p) => !covered.includes(p)) : null;
  return { accepted, rejected, coverage, uncovered };
}

// Optional: ask any OpenAI-compatible endpoint to review the pack, then run
// its answer through the same position validation. The key comes from the
// environment named by options.apiKeyEnv (default OPENAI_API_KEY) and is
// never stored or printed.
async function modelReview(diffText, options = {}) {
  const baseUrl = (options.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = options.model;
  if (!model) throw new Error('model is required (e.g. --model gpt-4o-mini, or a local model name)');
  const keyEnv = options.apiKeyEnv || 'OPENAI_API_KEY';
  const key = process.env[keyEnv];
  const pack = delegatePack(diffText, options);
  const fetchFn = options.fetch || globalThis.fetch;
  if (!fetchFn) throw new Error('fetch is not available; Node 18+ is required');
  const res = await fetchFn(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: 'system', content: 'You are a precise code reviewer. Reply with JSON only.' },
        { role: 'user', content: JSON.stringify(pack) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`model endpoint returned HTTP ${res.status}`);
  const data = await res.json();
  const text = data && data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content : '';
  let parsed;
  try {
    parsed = JSON.parse(String(text).replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new Error('model did not return valid JSON findings');
  }
  return { ...validateFindings(diffText, parsed, options), model, pack };
}

module.exports = { delegatePack, validateFindings, modelReview, rulesFor };
