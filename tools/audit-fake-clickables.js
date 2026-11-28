#!/usr/bin/env node
/* 假可点元素审计：看起来能点、实际点不动的元素。
 *
 * 判定标准（两条同时成立才算「假」）：
 *   A. 看起来能点 —— 是 <button>，或计算样式 cursor 为 pointer，或带 tab/chip/lnk 等可点类名
 *   B. 实际点不动 —— React 事件系统上没有 onClick 处理器（含 <a> 无 href 的情况）
 *
 * 这类元素是最伤人的：用户点了没反应，还以为页面坏了。
 *
 * 用法：node tools/audit-fake-clickables.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9361;
const HTTP_PORT = 8158;
const PROFILE = path.join(ROOT, '.diag-profile-audit-fake' + process.pid);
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

/* 页面内扫描：返回所有「看起来能点」的元素及其真实处理器情况 */
const SCAN = `(function () {
  var out = [];
  var all = document.querySelectorAll('button, a, [role="button"], div, span, label, li');
  var seen = {};
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (el.offsetParent === null && el.tagName !== 'BUTTON') continue;   // 不可见
    if (el.closest('.wbp-rail')) continue;                                // 左侧装饰导航单独看
    var cs = window.getComputedStyle(el);
    var tag = el.tagName.toLowerCase();
    var cls = String(el.className || '');
    if (cls.indexOf('wbp-rail') >= 0) continue;

    var isBtn = tag === 'button';
    var pointer = cs.cursor === 'pointer';
    /* 长得像可点控件的类名 */
    var looksLikeCtl = /(^|\\s)(tab|chip|pill|lnk|quick|btn|wbp-tab|metric|seg|tag-btn)(\\s|$)/.test(cls);
    if (!isBtn && !pointer && !looksLikeCtl) continue;
    if (isBtn === false && el.children.length > 2 && looksLikeCtl === false && pointer === false) continue;

    var looks = isBtn || pointer || looksLikeCtl;
    if (!looks) continue;

    /* React 17+ 事件挂载在 root 容器上，但 props 仍逐元素保留在 __reactProps$xxx 上 */
    var key = Object.keys(el).find(function (k) { return k.indexOf('__reactProps$') === 0; });
    var props = key ? el[key] : null;
    var hasClick = !!(props && typeof props.onClick === 'function');

    /* 也认原生 onclick / 无 href 的 <a> */
    if (!hasClick && el.getAttribute && el.getAttribute('onclick')) hasClick = true;

    var outer = document.querySelectorAll('button, a, [role="button"], div, span, label, li');
    /* 父级可以是点击代理（事件冒泡）：逐级向上找可见父级的 onClick */
    var delegated = false;
    var p = el.parentElement;
    while (p) {
      var pk = Object.keys(p).find(function (k) { return k.indexOf('__reactProps$') === 0; });
      if (pk && p[pk] && typeof p[pk].onClick === 'function') { delegated = true; break; }
      p = p.parentElement;
    }

    var txt = (el.innerText || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 26);
    if (!txt) continue;
    var sig = cls + '||' + txt;
    if (seen[sig]) continue;
    seen[sig] = 1;

    out.push({
      tag: tag, cls: cls.slice(0, 48), text: txt,
      cursor: cs.cursor, isBtn: isBtn, looksLikeCtl: looksLikeCtl,
      hasClick: hasClick, delegated: delegated,
      disabled: isBtn ? !!el.disabled : false,
      href: tag === 'a' ? (el.getAttribute('href') || '') : ''
    });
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
    return r.result && r.result.result && r.result.result.value;
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
  for (let i = 0; i < 60; i++) { await sleep(700); if ((await ev('typeof ZX')) === 'object') break; }
  await sleep(1500);

  /* 三个视图依次扫 */
  const views = [['顾客端', '顾客输入'], ['客服插件', '客服工作台'], ['主管看板', '风险预警']];
  const switchView = async (tabText) => {
    await ev(`(function(){ var b = Array.prototype.find.call(document.querySelectorAll('.tab,button'), function(x){ return (x.textContent||'').indexOf(${JSON.stringify(tabText)}) >= 0 && /tab|视图/.test(String(x.className)); }); if (b) b.click(); return !!b; })()`);
    await sleep(1000);
  };

  let total = 0, fake = 0;
  const fakeList = [];
  for (const [label, tabText] of views) {
    await switchView(tabText);
    const items = await ev(SCAN);
    console.log('\n【' + label + '】看起来能点的元素：' + (items ? items.length : 0) + ' 个');
    for (const it of items || []) {
      total++;
      /* 「假」= 不是 disabled，但既没有自己的 onClick，也没有父级代理 */
      if (!it.disabled && !it.hasClick && !it.delegated && !it.href) {
        fake++; fakeList.push(label + ' | ' + it.text);
        console.log('  ✗ [' + it.text + ']  <' + it.tag + '>  class="' + it.cls + '"  cursor=' + it.cursor);
      }
    }
  }

  console.log('\n=== 扫描 ' + total + ' 个可点元素，其中「看着能点其实点不动」= ' + fake + ' 个 ===');
  if (fakeList.length) { console.log('\n清单：'); fakeList.forEach(x => console.log('  · ' + x)); }

  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('审计失败:', e.message); process.exit(1); });
