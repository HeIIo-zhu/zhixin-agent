#!/usr/bin/env node
/* 一次性诊断：复现用户「测试连接 Failed to fetch」
 * 对比 file:// 直开 vs http:// 服务 两种页面来源下，同一个直连 fetch 的真实表现。 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9339;
const HTTP_PORT = 8137;
const PROFILE = path.join(ROOT, '.diag-profile');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function findBrowser() {
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) {} }
  throw new Error('未找到 Chrome / Edge');
}

async function findTarget(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const t = list.find(x => x.type === 'page');
      if (t && t.webSocketDebuggerUrl) return t;
      last = 'no page target: ' + l2s(list);
    } catch (e) { last = e.message + (e.cause ? ' / ' + e.cause.message : ''); }
    await sleep(400);
  }
  throw new Error('CDP 未就绪: ' + last);
}
function l2s(list) { return (list || []).map(x => x.type).join(','); }

async function probeAt(url) {
  const target = await findTarget(20000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('WS 连接失败'))); });
  let seq = 0; const pend = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params) => new Promise(res => { const i = ++seq; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  await sleep(3000);
  const expr = `(async () => {
    try {
      const res = await fetch('https://api.deepseek.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer sk-diag-fake' },
        body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }], max_tokens: 4 })
      });
      const t = await res.text();
      return JSON.stringify({ ok: true, status: res.status, body: t.slice(0, 100) });
    } catch (e) {
      return JSON.stringify({ ok: false, name: e.name, message: e.message });
    }
  })()`;
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  ws.close();
  const v = r && r.result && r.result.result && r.result.result.value;
  if (r && r.result && r.result.exceptionDetails) {
    const d = r.result.exceptionDetails;
    return '（页面内抛异常）' + ((d.exception && (d.exception.description || d.exception.value)) || d.text);
  }
  return v;
}

(async () => {
  const browser = findBrowser();
  console.log('浏览器: ' + browser);
  const children = [];
  process.on('exit', () => children.forEach(c => { try { c.kill(); } catch (e) {} }));

  const srv = http.createServer((req, res) => {
    const p = req.url === '/' ? '/index.html' : req.url;
    try {
      const buf = fs.readFileSync(path.join(ROOT, p.split('?')[0]));
      res.setHeader('Content-Type', p.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream');
      res.end(buf);
    } catch (e) { res.statusCode = 404; res.end('nf'); }
  }).listen(HTTP_PORT, '127.0.0.1');
  children.push(srv);

  fs.mkdirSync(PROFILE, { recursive: true });
  const cp = spawn(browser, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
    '--no-sandbox', `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', '--window-size=1280,900', 'about:blank'
  ], { stdio: 'ignore' });
  children.push(cp);
  await sleep(2000);

  console.log('\n【A】页面来源 = file://（双击 index.html 的方式）');
  console.log('  直连探测结果: ' + await probeAt('file:///' + ROOT.replace(/\\/g, '/') + '/index.html'));

  console.log('\n【B】页面来源 = http://127.0.0.1:' + HTTP_PORT + '（本地静态服务）');
  console.log('  直连探测结果: ' + await probeAt('http://127.0.0.1:' + HTTP_PORT + '/'));

  cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('诊断失败:', e.message); process.exit(1); });
