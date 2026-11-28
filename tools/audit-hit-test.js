#!/usr/bin/env node
/* 遮挡审计：按钮看得见，却点不动。
 *
 * 「根本点不了」最典型的成因不是没绑事件，而是**被别的元素盖住**：
 * 一个透明/半透明的浮层、一个 position:fixed 的横幅、一个残留的遮罩，
 * 都会让点击落在它身上而不是按钮上 —— 代码里完全看不出来，眼睛也看不到。
 *
 * 判定方法（命中测试 hit-testing）：
 *   1) 取按钮中心点 (cx, cy)
 *   2) 问浏览器 document.elementFromPoint(cx, cy) —— 该坐标最顶层的元素是谁
 *   3) 若返回的不是按钮自身或其子元素 → 被遮挡，点不到
 *   4) 再沿祖先链找 pointer-events:none，那同样点不到
 *
 * 用法：node tools/audit-hit-test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9363;
const HTTP_PORT = 8159;
const PROFILE = path.join(ROOT, '.diag-profile-audit-hit' + process.pid);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function findBrowser() {
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) {} }
  throw new Error('未找到 Chrome / Edge');
}

const HITTEST = `(function () {
  function desc(el) {
    if (!el) return '(null)';
    var c = String(el.className || '').split(' ').slice(0, 3).join('.');
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (c ? '.' + c : '');
  }
  function peDead(el) {           /* 自身或祖先 pointer-events:none */
    var p = el;
    while (p && p !== document.body) {
      if (window.getComputedStyle(p).pointerEvents === 'none') return desc(p);
      p = p.parentElement;
    }
    return null;
  }
  var out = [];
  var btns = document.querySelectorAll('button, [role="button"]');
  for (var i = 0; i < btns.length; i++) {
    var b = btns[i];
    if (b.offsetParent === null && b.offsetWidth === 0) continue;   // 真不可见
    var r = b.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (r.bottom < 0 || r.top > innerHeight) continue;              // 滚动区外，先不算
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;

    var top = document.elementFromPoint(cx, cy);
    var self = (top === b) || (top && b.contains(top));
    var txt = (b.innerText || b.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 26);
    var ped = peDead(b);
    if (!self || ped) {
      out.push({
        text: txt, cls: String(b.className || '').slice(0, 44),
        disabled: !!b.disabled, coveredBy: self ? null : desc(top),
        peNone: ped, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]
      });
    }
  }
  return out;
})()`;

(async () => {
  const browser = findBrowser();
  const children = [];
  process.on('exit', () => children.forEach(c => { try { c.kill(); } catch (e) {} }));

  const indexBuf = fs.readFileSync(path.join(ROOT, 'index.html'));
  const srv = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(indexBuf); }).listen(HTTP_PORT, '127.0.0.1');
  children.push(srv);

  fs.mkdirSync(PROFILE, { recursive: true });
  const cp = spawn(browser, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
    '--no-sandbox', `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', '--window-size=1680,1000', 'about:blank'
  ], { stdio: 'ignore' });
  children.push(cp);

  let target = null, last = '';
  for (let i = 0; i < 50 && !target; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); target = list.find(x => x.type === 'page') || null; }
    catch (e) { last = e.message; }
    if (!target) await sleep(400);
  }
  if (!target) throw new Error('CDP 未就绪: ' + last);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('WS 失败'))); });
  let seq = 0; const pend = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (m, p) => new Promise(res => { const i = ++seq; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('页面内异常: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200));
    return r.result && r.result.result && r.result.result.value;
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
  for (let i = 0; i < 60; i++) { await sleep(700); if ((await ev('typeof ZX')) === 'object') break; }
  await sleep(1500);

  const views = [['顾客端', '顾客输入'], ['客服插件', '客服工作台'], ['主管看板', '风险预警']];
  const switchView = async (tabText) => {
    await ev(`(function(){ var b = Array.prototype.find.call(document.querySelectorAll('.tab,button'), function(x){ return (x.textContent||'').indexOf(${JSON.stringify(tabText)}) >= 0 && /tab|视图/.test(String(x.className)); }); if (b) b.click(); return !!b; })()`);
    await sleep(1100);
  };

  const seen = new Set();
  let n = 0;
  for (const [label, tabText] of views) {
    await switchView(tabText);
    const bad = await ev(HITTEST);
    console.log('\n【' + label + '】被遮挡/点不到的按钮：' + ((bad && bad.length) || 0) + ' 个');
    for (const it of bad || []) {
      n++;
      const key = it.text + '|' + it.cls;
      seen.add(key);
      console.log('  ✗ [' + it.text + ']  ' + it.cls + '  rect=' + JSON.stringify(it.rect));
      if (it.disabled) console.log('        （按钮本身 disabled，属于正常禁用）');
      if (it.coveredBy) console.log('        被盖住 → ' + it.coveredBy);
      if (it.peNone) console.log('        pointer-events:none（自身或祖先 ' + it.peNone + '）');
    }
  }

  console.log('\n=== 合计 ' + n + ' 条，去重 ' + seen.size + ' 条 ===');
  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('审计失败:', e.message); process.exit(1); });
