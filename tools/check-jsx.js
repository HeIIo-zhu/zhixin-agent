#!/usr/bin/env node
/**
 * 用浏览器真实编译 index.html 里的 Babel 块，抓出 JSX 语法错误。
 * 引擎层 `new Function` 检查抓不到 JSX 问题，必须走这一步。
 *   node tools/check-jsx.js
 */
'use strict';
const fs = require('fs'), http = require('http'), path = require('path'), { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const blocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
const appBlock = blocks.find(b => /text\/babel/.test(b[1]));
if (!appBlock) { console.log('未找到 Babel 块'); process.exit(1); }

// 只保留 babel CDN + 待检代码，其他都去掉，减少干扰
const testHtml = `<!DOCTYPE html><html><head><meta charset="utf-8">
<script src="https://unpkg.com/@babel/standalone@7/babel.min.js"></script>
</head><body>
<script type="text/babel" data-presets="react">
${appBlock[2]}
</script>
<div id="out">PENDING</div>
<script>
window.__done = false;
try {
  if (typeof Babel === 'undefined') { document.getElementById('out').textContent = 'BABEL_LOAD_FAILED'; }
  else {
    var r = Babel.transform(document.querySelector('script[type="text/babel"]').textContent, { presets: ['react'] });
    document.getElementById('out').textContent = r.code ? 'COMPILE_OK' : 'COMPILE_EMPTY';
  }
} catch (e) {
  document.getElementById('out').textContent = 'COMPILE_ERROR: ' + (e && e.message ? e.message : e);
}
window.__done = true;
</script></body></html>`;

const PORT = 8399;
const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(testHtml);
});
srv.listen(PORT, async () => {
  const prof = path.join(ROOT, '.jsx-profile');
  const bin = process.env.CHROME_PATH
    || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
  const br = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--user-data-dir=' + prof, '--virtual-time-budget=15000',
    '--dump-dom', 'http://127.0.0.1:' + PORT + '/'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  br.stdout.on('data', d => out += d);
  br.stderr.on('data', d => err += d);
  br.on('close', () => {
    const m = out.match(/<div id="out">([\s\S]*?)<\/div>/);
    const res2 = m ? m[1].trim() : '(未找到结果)';
    console.log('编译结果:', res2);
    if (/COMPILE_ERROR|BABEL_LOAD_FAILED/.test(res2)) {
      const lm = res2.match(/line (\d+)/);
      if (lm) {
        const ln = Number(lm[1]);
        const lines = appBlock[2].split('\n');
        console.log('\n--- 错误附近（第', ln, '行）---');
        for (let i = Math.max(0, ln - 6); i < Math.min(lines.length, ln + 4); i++)
          console.log((i + 1) + ': ' + lines[i]);
      }
      console.log('\n--- 浏览器 stderr ---');
      console.log(err.split('\n').slice(0, 8).join('\n'));
    }
    try { srv.close(); } catch (e) {}
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) {}
    process.exit(/COMPILE_OK/.test(res2) ? 0 : 1);
  });
});