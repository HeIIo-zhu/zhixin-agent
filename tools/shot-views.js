#!/usr/bin/env node
/* 三视图截图：用于人工核对界面上「看着能点其实点不动」的元素。 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'var', 'shots');
const CDP_PORT = 9369, HTTP_PORT = 8162;
const PROFILE = path.join(ROOT, '.diag-profile-shot' + process.pid);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function findBrowser() {
  const c = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'];
  for (const x of c) { try { if (fs.existsSync(x)) return x; } catch (e) {} }
  throw new Error('未找到浏览器');
}
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = findBrowser();
  const kids = [];
  process.on('exit', () => kids.forEach(c => { try { c.kill(); } catch (e) {} }));
  const buf = fs.readFileSync(path.join(ROOT, 'index.html'));
  const srv = http.createServer((q, s) => { s.setHeader('Content-Type', 'text/html; charset=utf-8'); s.end(buf); }).listen(HTTP_PORT, '127.0.0.1');
  kids.push(srv);
  fs.mkdirSync(PROFILE, { recursive: true });
  const cp = spawn(browser, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
    '--no-sandbox', `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', '--hide-scrollbars', '--window-size=1680,1050', 'about:blank'], { stdio: 'ignore' });
  kids.push(cp);
  let t = null, last = '';
  for (let i = 0; i < 50 && !t; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); t = l.find(x => x.type === 'page') || null; }
    catch (e) { last = e.message; }
    if (!t) await sleep(400);
  }
  if (!t) throw new Error('CDP 未就绪: ' + last);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', () => j(new Error('WS'))); });
  let seq = 0; const p = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
  const send = (m, q) => new Promise(r => { const i = ++seq; p.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: q || {} })); });
  const ev = async x => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); return r.result && r.result.result && r.result.result.value; };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
  for (let i = 0; i < 60; i++) { await sleep(600); if ((await ev('typeof ZX')) === 'object') break; }
  await sleep(2000);

  const shot = async (name, full) => {
    const r = await send('Page.captureScreenshot', full ? { captureBeyondViewport: true, format: 'png' } : { format: 'png' });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.result.data, 'base64'));
    console.log('  已保存 ' + name + '.png');
  };
  const switchView = async (tabText) => {
    await ev(`(function(){ var b = Array.prototype.find.call(document.querySelectorAll('.tab'), function(x){ return (x.textContent||'').indexOf(${JSON.stringify(tabText)}) >= 0; }); if (b) b.click(); return !!b; })()`);
    await sleep(1200);
  };

  console.log('截图输出：' + OUT);
  await shot('1-顾客端');
  await switchView('客服工作台'); await shot('2-客服插件');
  await switchView('风险预警跟踪'); await shot('3-主管看板');
  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
