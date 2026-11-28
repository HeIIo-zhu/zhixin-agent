#!/usr/bin/env node
/* 死按钮审计：真的逐个点，看界面有没有变化。
 *
 * 静态看「有没有绑 onClick」不够 —— 绑了也可能点了毫无反应（空转、前提不满足、
 * 效果落在看不见的地方）。这里对每个可见且未禁用的按钮：
 *   1) 记录界面指纹（文本长度 + 各类容器数量 + 输入框内容 + 消息条数 + 弹层数量）
 *   2) 真实点击
 *   3) 等 1.3 秒后再取指纹，完全一致 = 点了没反应
 * 每点一个就尝试复位（关闭弹层 / 切回原视图），避免相互影响。
 *
 * 用法：node tools/audit-dead-buttons.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9359;
const HTTP_PORT = 8157;
/* 每次运行用独立 profile：共用 profile 时若上一次的浏览器进程没退干净，
   新实例会「把参数转发给旧实例然后自己退出」，CDP 端口永远起不来 ——
   表现为莫名其妙的 CDP 未就绪。独立目录可彻底避免。 */
const PROFILE = path.join(ROOT, '.diag-profile-audit' + process.pid);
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

/* 页面内工具：指纹 + 按钮登记 */
const HELPERS = `window.__audit = {
  fp: function () {
    var t = document.body.innerText || '';
    var inputs = Array.prototype.map.call(document.querySelectorAll('input,textarea,select'), function (i) { return i.value || ''; }).join('|');
    return [t.length, t.length ? t.split('\\n').length : 0, inputs.length,
      document.querySelectorAll('.modal').length,
      document.querySelectorAll('.card').length,
      document.querySelectorAll('.toast').length,
      document.querySelectorAll('.msg,.bubble,.chat-item').length,
      (t.match(/[\\u4e00-\\u9fa5]/g) || []).length].join(',');
  },
  tag: function () {
    var els = Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
      return b.offsetParent !== null && !b.disabled;
    });
    els.forEach(function (b, i) { b.setAttribute('data-audit-id', String(i)); });
    return els.map(function (b, i) {
      return { id: i, text: (b.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 30), cls: String(b.className || '') };
    });
  },
  click: function (i) {
    var b = document.querySelector('[data-audit-id="' + i + '"]');
    if (!b) return 'gone';
    b.click(); return 'ok';
  },
  reset: function (viewText) {
    var close = Array.prototype.find.call(document.querySelectorAll('.modal button, .mask button'), function (x) { return /关闭|取消/.test(x.textContent); });
    if (close) close.click();
    var tab = Array.prototype.find.call(document.querySelectorAll('button,.tab'), function (x) { return (x.textContent || '').indexOf(viewText) >= 0 && /tab/.test(String(x.className)); });
    if (tab) tab.click();
    return (close ? 'closed' : '') + (tab ? '+view' : '');
  }
};`;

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
    if (r.result && r.result.exceptionDetails) throw new Error('页面内异常: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 160));
    return r.result && r.result.result && r.result.result.value;
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
  for (let i = 0; i < 60; i++) { await sleep(700); if ((await ev('typeof ZX')) === 'object') break; }
  await sleep(1200);
  await ev(HELPERS);

  const switchView = async (tabText) => {
    await ev(`(function(){ var b = Array.prototype.find.call(document.querySelectorAll('.tab,button'), function(x){ return (x.textContent||'').indexOf(${JSON.stringify(tabText)}) >= 0 && /tab|视图/.test(String(x.className)); }); if (b) b.click(); return !!b; })()`);
    await sleep(900);
  };

  const views = [['顾客端', '顾客输入'], ['客服插件', '客服工作台'], ['主管看板', '风险预警']];
  let dead = 0;
  for (const [label, tabText] of views) {
    await switchView(tabText);
    const buttons = await ev('window.__audit.tag()');
    console.log('\n【' + label + '】可见按钮 ' + buttons.length + ' 个');
    for (const b of buttons) {
      const before = await ev('window.__audit.fp()');
      const hit = await ev(`window.__audit.click(${b.id})`);
      await sleep(1300);
      const after = await ev('window.__audit.fp()');
      if (hit !== 'ok') { console.log('  · [' + b.text + '] 已不在页面（元素被移除，跳过）'); continue; }
      if (before === after) {
        dead++;
        console.log('  ✗ 点了没反应：[' + b.text + ']  class="' + b.cls + '"');
      }
      await ev(`window.__audit.reset(${JSON.stringify(tabText)})`);
      await sleep(500);
      // 元素集合可能已变（视图切换/重渲染），重新登记
      await ev('window.__audit.tag()');
    }
  }

  console.log('\n=== 点了确实没反应的按钮：' + dead + ' 个 ===');
  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('审计失败:', e.message); process.exit(1); });
