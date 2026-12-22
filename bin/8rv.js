#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { reviewDiff, reviewFiles } = require('../src/review');
const { delegatePack, validateFindings, modelReview } = require('../src/delegate');
const { formatResult } = require('../src/format');
const { RULES } = require('../src/rules');

const HELP = `8RV — deterministic code review, with an agent delegation pack

Usage:
  8rv review [--diff file | --git [range] | --staged] [--format text|md|json|sarif|github]
             [--rules rules.json] [--fail-on critical|major|minor] [--min-confidence 0..1]
  8rv scan <path...> [--format ...] [--rules rules.json]
  8rv delegate [--diff file | --git [range]] [--focus "text"]     pack for your coding agent
  8rv validate --diff file --findings findings.json               check agent findings' positions
  8rv model --diff file --model NAME [--base-url URL] [--api-key-env ENV]
  8rv rules                                                        list built-in rules
  8rv serve [--port 8378]                                          local web studio (127.0.0.1)
  8rv mcp                                                          MCP stdio server
  8rv demo

With no --diff/--git, review and delegate read the diff from stdin.
Exit code: 1 when --fail-on is met (default: critical), else 0.`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else { args[key] = next; i += 1; }
    } else args._.push(a);
  }
  return args;
}

function gitDiff(args) {
  const gitArgs = ['diff', '--unified=3', '--no-color'];
  if (args.staged) gitArgs.push('--cached');
  else if (typeof args.git === 'string') gitArgs.push(args.git);
  else gitArgs.push('HEAD');
  return execFileSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function readDiff(args) {
  if (typeof args.diff === 'string') return fs.readFileSync(args.diff, 'utf8');
  if (args.git !== undefined || args.staged) return gitDiff(args);
  return fs.readFileSync(0, 'utf8');
}

function loadOptions(args) {
  const options = {};
  if (typeof args.rules === 'string') options.customRules = JSON.parse(fs.readFileSync(args.rules, 'utf8'));
  if (args['min-confidence'] !== undefined) options.minConfidence = Number(args['min-confidence']);
  if (args['no-coverage']) options.coverage = false;
  return options;
}

function gate(result, args) {
  const failOn = typeof args['fail-on'] === 'string' ? args['fail-on'] : 'critical';
  const order = ['critical', 'major', 'minor', 'info'];
  const limit = order.indexOf(failOn);
  if (limit === -1) throw new Error('--fail-on must be critical|major|minor|info');
  return result.findings.some((f) => order.indexOf(f.severity) <= limit) ? 1 : 0;
}

function collectFiles(targets) {
  const out = [];
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p).sort()) {
        if (name === 'node_modules' || name === '.git') continue;
        walk(path.join(p, name));
      }
    } else if (st.size <= 2_000_000) {
      out.push({ path: p.split(path.sep).join('/'), content: fs.readFileSync(p, 'utf8') });
    }
  };
  for (const t of targets) walk(t);
  return out;
}

async function main(argv) {
  const args = parseArgs(argv);
  const cmd = args._[0] || 'help';
  const format = typeof args.format === 'string' ? args.format : 'text';

  if (cmd === 'help' || cmd === '--help') { console.log(HELP); return 0; }

  if (cmd === 'rules') {
    for (const r of RULES) console.log(`${r.id}  [${r.severity}]  ${r.langs.join(',')}  — ${r.message}`);
    return 0;
  }
  if (cmd === 'review') {
    const result = reviewDiff(readDiff(args), loadOptions(args));
    console.log(formatResult(result, format));
    return gate(result, args);
  }
  if (cmd === 'scan') {
    const targets = args._.slice(1);
    if (!targets.length) throw new Error('scan needs at least one path');
    const result = reviewFiles(collectFiles(targets), loadOptions(args));
    console.log(formatResult(result, format));
    return gate(result, args);
  }
  if (cmd === 'delegate') {
    const pack = delegatePack(readDiff(args), { focus: typeof args.focus === 'string' ? args.focus : null });
    console.log(JSON.stringify(pack, null, 2));
    return 0;
  }
  if (cmd === 'validate') {
    if (typeof args.findings !== 'string') throw new Error('validate needs --findings findings.json');
    const input = JSON.parse(fs.readFileSync(args.findings, 'utf8'));
    const out = validateFindings(readDiff(args), input, loadOptions(args));
    console.log(JSON.stringify(out, null, 2));
    return out.rejected.length ? 1 : 0;
  }
  if (cmd === 'model') {
    const out = await modelReview(readDiff(args), {
      model: typeof args.model === 'string' ? args.model : null,
      baseUrl: typeof args['base-url'] === 'string' ? args['base-url'] : undefined,
      apiKeyEnv: typeof args['api-key-env'] === 'string' ? args['api-key-env'] : undefined,
    });
    console.log(JSON.stringify({ accepted: out.accepted, rejected: out.rejected, uncovered: out.uncovered }, null, 2));
    return out.accepted.some((f) => f.severity === 'critical') ? 1 : 0;
  }
  if (cmd === 'serve') {
    require('../src/server').serve(args.port ? Number(args.port) : 8378);
    return null; // keep running
  }
  if (cmd === 'mcp') {
    require('../src/mcp').serveMcp();
    return null;
  }
  if (cmd === 'demo') {
    const diff = fs.readFileSync(path.join(__dirname, '..', 'examples', 'bad.diff'), 'utf8');
    console.log(formatResult(reviewDiff(diff), 'text'));
    return 0;
  }
  console.error(`unknown command: ${cmd}\n\n${HELP}`);
  return 2;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { if (code !== null) process.exit(code); },
    (e) => { console.error(`8rv: ${e.message}`); process.exit(2); },
  );
}

module.exports = { parseArgs, collectFiles, gate, HELP };
