#!/usr/bin/env node
/* 布局诊断：页面能不能滚到底？底部按钮是不是被裁在可视区外？ */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9365, HTTP_PORT = 8160;
const PROFILE = path.join(ROOT, '.diag-profile-layout' + process.pid);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function findBrowser() {
  const c = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'];
  for (const x of c) { try { if (fs.existsSync(x)) return x; } catch (e) {} }
  throw new Error('未找到浏览器');
}
(async () => {
  const browser = findBrowser();
  const kids = [];
  process.on('exit', () => kids.forEach(c => { try { c.kill(); } catch (e) {} }));
  const buf = fs.readFileSync(path.join(ROOT, 'index.html'));
  const srv = http.createServer((q, s) => { s.setHeader('Content-Type', 'text/html; charset=utf-8'); s.end(buf); }).listen(HTTP_PORT, '127.0.0.1');
  kids.push(srv);
  fs.mkdirSync(PROFILE, { recursive: true });
  const cp = spawn(browser, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
    '--no-sandbox', `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', '--window-size=1680,1000', 'about:blank'], { stdio: 'ignore' });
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
  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
  for (let i = 0; i < 60; i++) { await sleep(700); if ((await ev('typeof ZX')) === 'object') break; }
  await sleep(1500);

  const report = await ev(`(function(){
    var d = document.documentElement, b = document.body;
    var out = {
      viewport: [innerWidth, innerHeight],
      docScroll: [d.scrollWidth, d.scrollHeight],
      bodyScroll: [b.scrollWidth, b.scrollHeight],
      htmlOverflowY: getComputedStyle(d).overflowY,
      bodyOverflowY: getComputedStyle(b).overflowY,
      canScroll: d.scrollHeight > innerHeight,
      buttons: []
    };
    /* 底部按钮的可达性 */
    var btns = document.querySelectorAll('button');
    for (var i=0;i<btns.length;i++){
      var x = btns[i];
      if (x.offsetParent === null && x.offsetWidth === 0) continue;
      var r = x.getBoundingClientRect();
      var txt = (x.innerText||'').replace(/\\s+/g,' ').trim().slice(0,20);
      if (!txt) continue;
      if (r.top > innerHeight - 5 || r.bottom > innerHeight + 2) {
        out.buttons.push({ text: txt, top: Math.round(r.top), bottom: Math.round(r.bottom), cls: String(x.className||'').slice(0,36), inViewport: false });
      }
    }
    /* 滚到底后再看一遍 */
    d.scrollTop = d.scrollHeight;
    b.scrollTop = b.scrollHeight;
    out.afterScrollTop = d.scrollTop;
    return out;
  })()`);
  console.log(JSON.stringify(report, null, 2));
  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
