#!/usr/bin/env node
/* 窄屏溢出诊断：顶栏在常见笔记本宽度下会不会把按钮挤出屏幕。
 *
 * 顶栏是一行 nowrap 的胶囊按钮，1658px 下内容宽度已到 1650px —— 几乎顶满。
 * 一旦视口更窄（1366 / 1280 的笔记本很常见），右侧的按钮会被推到视口外，
 * 用户看到的是「按钮在那，但根本点不到」。
 *
 * 用法：node tools/diag-narrow.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9367, HTTP_PORT = 8161;
const PROFILE = path.join(ROOT, '.diag-profile-narrow' + process.pid);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function findBrowser() {
  const c = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'];
  for (const x of c) { try { if (fs.existsSync(x)) return x; } catch (e) {} }
  throw new Error('未找到浏览器');
}
(function () {
  const b = findBrowser();
  process.env.__BROWSER = b;
})();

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

  const check = async (w, h) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
    for (let i = 0; i < 60; i++) { await sleep(500); if ((await ev('typeof ZX')) === 'object') break; }
    await sleep(1200);
    return await ev(`(function(){
      var d = document.documentElement;
      var bar = document.querySelector('.topbar');
      var br = bar ? bar.getBoundingClientRect() : null;
      var out = {
        viewport: [innerWidth, innerHeight],
        docOverflowX: d.scrollWidth - innerWidth,
        topbarOverflowX: bar ? (bar.scrollWidth - bar.clientWidth) : null,
        topbarWrap: bar ? getComputedStyle(bar).flexWrap : null,
        offscreen: []
      };
      var els = document.querySelectorAll('.topbar button, .topbar select, .tabs button');
      for (var i=0;i<els.length;i++){
        var e = els[i];
        if (e.offsetParent === null && e.offsetWidth === 0) continue;
        var r = e.getBoundingClientRect();
        var txt = (e.innerText || e.value || '').replace(/\\s+/g,' ').trim().slice(0,18);
        if (r.right > innerWidth + 1 || r.left < -1) {
          out.offscreen.push({ text: txt, left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) });
        }
      }
      return out;
    })()`);
  };

  for (const [w, h] of [[1920, 1080], [1600, 900], [1440, 900], [1366, 768], [1280, 800]]) {
    const r = await check(w, h);
    console.log('\n──── 视口 ' + w + '×' + h + ' ────');
    console.log('  文档横向溢出: ' + r.docOverflowX + 'px   顶栏内部溢出: ' + r.topbarOverflowX + 'px   换行: ' + r.topbarWrap);
    console.log('  顶栏/标签页被挤出视口的控件: ' + r.offscreen.length + ' 个');
    r.offscreen.forEach(o => console.log('    ✗ [' + o.text + ']  left=' + o.left + ' right=' + o.right));
  }
  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
