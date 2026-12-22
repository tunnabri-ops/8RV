'use strict';

const http = require('node:http');
const { reviewDiff, reviewFiles } = require('./review');
const { delegatePack, validateFindings } = require('./delegate');
const { RULES } = require('./rules');

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>8RV — code review studio</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;background:#0f1115;color:#e8eaf0}
main{max-width:980px;margin:0 auto;padding:24px}
h1{font-size:22px} p{color:#a7adbb}
textarea{width:100%;height:280px;background:#171a21;color:#e8eaf0;border:1px solid #2a2f3a;border-radius:8px;padding:12px;font-family:ui-monospace,monospace;font-size:13px;box-sizing:border-box}
button{background:#4f7cff;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer;margin:12px 8px 12px 0}
select,input{background:#171a21;color:#e8eaf0;border:1px solid #2a2f3a;border-radius:8px;padding:9px}
table{width:100%;border-collapse:collapse;margin-top:16px;font-size:14px}
td,th{border-bottom:1px solid #2a2f3a;padding:8px;text-align:left;vertical-align:top}
code{color:#9ec1ff}.critical{color:#ff6b6b}.major{color:#ffa94d}.minor{color:#ffd43b}.info{color:#74c0fc}
#summary{font-size:17px;margin-top:8px}
</style></head><body><main>
<h1>8RV — code review studio</h1>
<p>Paste a unified diff (or one file of code) and review it locally. Nothing leaves this machine.</p>
<select id="mode"><option value="diff">Unified diff</option><option value="code">Single file</option></select>
<input id="path" value="src/app.js" size="24" aria-label="file path for single-file mode">
<textarea id="input" spellcheck="false" placeholder="diff --git a/src/app.js b/src/app.js&#10;..."></textarea>
<button id="run">Review</button><button id="pack">Delegation pack (JSON)</button>
<div id="summary"></div><div id="out"></div>
<script>
const $=id=>document.getElementById(id);
function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
async function post(url,body){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return r.json()}
$('run').onclick=async()=>{
  const body=$('mode').value==='diff'?{diff:$('input').value}:{code:$('input').value,path:$('path').value};
  const r=await post('/api/review',body);
  if(r.error){$('summary').textContent=r.error;return}
  $('summary').textContent='Score '+r.score+'/100 · '+r.verdict+' · '+r.findings.length+' finding(s)';
  $('out').innerHTML=r.findings.length?'<table><tr><th>Severity</th><th>Location</th><th>Finding</th></tr>'+
    r.findings.map(f=>'<tr><td class="'+f.severity+'">'+f.severity+'</td><td><code>'+esc(f.file)+':'+f.line+'</code><br><code>'+esc(f.ruleId)+'</code></td><td>'+esc(f.message)+(f.fix?'<br><em>Fix: '+esc(f.fix)+'</em>':'')+'</td></tr>').join('')+'</table>'
    :'<p>No findings.</p>';
};
$('pack').onclick=async()=>{
  const r=await post('/api/delegate',{diff:$('input').value});
  $('summary').textContent='Delegation pack — hand this JSON to your coding agent:';
  $('out').innerHTML='<textarea readonly>'+esc(JSON.stringify(r,null,2))+'</textarea>';
};
</script></main></body></html>`;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5_000_000) reject(new Error('body too large')); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function createServer() {
  return http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (req.method === 'GET' && req.url === '/') return send(200, PAGE, 'text/html; charset=utf-8');
      if (req.method === 'GET' && req.url === '/api/rules') {
        return send(200, RULES.map((r) => ({
          id: r.id, severity: r.severity, langs: r.langs, confidence: r.confidence,
          message: r.message, fix: r.fix,
        })));
      }
      if (req.method === 'POST' && req.url.startsWith('/api/')) {
        const body = JSON.parse(await readBody(req) || '{}');
        if (req.url === '/api/review') {
          if (typeof body.diff === 'string') return send(200, reviewDiff(body.diff, body.options || {}));
          if (typeof body.code === 'string') {
            return send(200, reviewFiles([{ path: body.path || 'code.js', content: body.code }], body.options || {}));
          }
          return send(400, { error: 'provide diff, or code + path' });
        }
        if (req.url === '/api/delegate') return send(200, delegatePack(body.diff || ''));
        if (req.url === '/api/validate') return send(200, validateFindings(body.diff || '', body.findings));
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(400, { error: e.message });
    }
  });
}

function serve(port = 8378) {
  const server = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`8RV studio at http://127.0.0.1:${port} (local only)`);
  });
  return server;
}

module.exports = { createServer, serve };
