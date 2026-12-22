'use strict';

const ICON = { critical: '🔴', major: '🟠', minor: '🟡', info: '🔵' };

function summaryLine(r) {
  const c = r.counts;
  return `score ${r.score}/100 · ${r.verdict} · ${c.critical} critical, ${c.major} major, ${c.minor} minor, ${c.info} info`;
}

function toText(r) {
  const out = [`8RV review — ${summaryLine(r)}`, ''];
  if (!r.findings.length) out.push('No findings.');
  for (const f of r.findings) {
    out.push(`${f.file}:${f.line}  [${f.severity}] ${f.ruleId} — ${f.message}`);
    if (f.snippet) out.push(`    ${f.snippet}`);
    if (f.fix) out.push(`    fix: ${f.fix}`);
  }
  if (r.skipped && r.skipped.length) {
    out.push('', `Skipped: ${r.skipped.map((s) => `${s.path} (${s.reason})`).join(', ')}`);
  }
  return out.join('\n');
}

function toMarkdown(r) {
  const out = [
    '## 8RV code review',
    '',
    `**${summaryLine(r)}**`,
    '',
  ];
  if (!r.findings.length) {
    out.push('No findings. ✅');
  } else {
    out.push('| Severity | Location | Rule | Finding |', '|---|---|---|---|');
    for (const f of r.findings) {
      const msg = f.message.replace(/\|/g, '\\|') + (f.fix ? ` _Fix: ${f.fix.replace(/\|/g, '\\|')}_` : '');
      out.push(`| ${ICON[f.severity]} ${f.severity} | \`${f.file}:${f.line}\` | \`${f.ruleId}\` | ${msg} |`);
    }
  }
  if (r.reviewed) out.push('', `Reviewed ${r.reviewed.length} file(s), +${r.addedLines}/-${r.removedLines} lines.`);
  if (r.skipped && r.skipped.length) {
    out.push(`Skipped: ${r.skipped.map((s) => `\`${s.path}\` (${s.reason})`).join(', ')}.`);
  }
  return out.join('\n');
}

function toSarif(r) {
  const level = { critical: 'error', major: 'error', minor: 'warning', info: 'note' };
  const rules = [...new Map(r.findings.map((f) => [f.ruleId, f])).values()].map((f) => ({
    id: f.ruleId,
    name: f.ruleId,
    shortDescription: { text: f.message },
    fullDescription: { text: f.fix || f.message },
    defaultConfiguration: { level: level[f.severity] },
  }));
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: '8RV', version: '1.0.0', informationUri: 'https://github.com/tunnabri-ops/8RV', rules } },
      results: r.findings.map((f) => ({
        ruleId: f.ruleId,
        level: level[f.severity],
        message: { text: f.fix ? `${f.message} Fix: ${f.fix}` : f.message },
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: f.file },
            region: { startLine: f.line, startColumn: f.column || 1 },
          },
        }],
      })),
    }],
  };
}

function toGithubAnnotations(r) {
  const kind = { critical: 'error', major: 'error', minor: 'warning', info: 'notice' };
  const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return r.findings.map((f) =>
    `::${kind[f.severity]} file=${f.file},line=${f.line},col=${f.column || 1},title=8RV ${f.ruleId}::${esc(f.message)}`,
  ).join('\n');
}

function formatResult(r, format) {
  switch (format) {
    case 'json': return JSON.stringify(r, null, 2);
    case 'md': case 'markdown': return toMarkdown(r);
    case 'sarif': return JSON.stringify(toSarif(r), null, 2);
    case 'github': return toGithubAnnotations(r);
    case 'text': default: return toText(r);
  }
}

module.exports = { toText, toMarkdown, toSarif, toGithubAnnotations, formatResult, summaryLine };
