'use strict';

// Minimal MCP stdio server (newline-delimited JSON-RPC 2.0), no dependencies.

const readline = require('node:readline');
const { reviewDiff, reviewFiles } = require('./review');
const { delegatePack, validateFindings } = require('./delegate');
const { RULES } = require('./rules');

const TOOLS = [
  {
    name: 'review_diff',
    description: 'Review a unified diff with deterministic rules. Findings are anchored to added lines only.',
    inputSchema: {
      type: 'object', required: ['diff'],
      properties: { diff: { type: 'string' }, minConfidence: { type: 'number' } },
    },
  },
  {
    name: 'scan_code',
    description: 'Review whole files: [{path, content}].',
    inputSchema: {
      type: 'object', required: ['files'],
      properties: { files: { type: 'array', items: { type: 'object' } } },
    },
  },
  {
    name: 'delegate_pack',
    description: 'Build a bundled review pack with coverage checklist for an agent to review, then validate its findings.',
    inputSchema: {
      type: 'object', required: ['diff'],
      properties: { diff: { type: 'string' }, focus: { type: 'string' } },
    },
  },
  {
    name: 'validate_findings',
    description: 'Validate agent findings against a diff; rejects position drift, duplicates and bad severities.',
    inputSchema: {
      type: 'object', required: ['diff', 'findings'],
      properties: { diff: { type: 'string' }, findings: { type: 'object' } },
    },
  },
  {
    name: 'list_rules',
    description: 'List the built-in review rules.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function callTool(name, args = {}) {
  switch (name) {
    case 'review_diff': return reviewDiff(args.diff || '', { minConfidence: args.minConfidence });
    case 'scan_code': return reviewFiles(args.files || []);
    case 'delegate_pack': return delegatePack(args.diff || '', { focus: args.focus });
    case 'validate_findings': return validateFindings(args.diff || '', args.findings);
    case 'list_rules': return RULES.map((r) => ({
      id: r.id, severity: r.severity, langs: r.langs, message: r.message, fix: r.fix,
    }));
    default: throw new Error(`unknown tool: ${name}`);
  }
}

function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: '8rv', version: '1.0.0' },
      },
    };
  }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    try {
      const out = callTool(params.name, params.arguments || {});
      return {
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] },
      };
    } catch (e) {
      return {
        jsonrpc: '2.0', id,
        result: { isError: true, content: [{ type: 'text', text: e.message }] },
      };
    }
  }
  if (id === undefined) return null; // notification
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
}

function serveMcp(input = process.stdin, output = process.stdout) {
  const rl = readline.createInterface({ input });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const res = handle(msg);
    if (res) output.write(`${JSON.stringify(res)}\n`);
  });
  return rl;
}

module.exports = { TOOLS, callTool, handle, serveMcp };
