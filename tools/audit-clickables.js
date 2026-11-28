#!/usr/bin/env node
/* 审计「看起来能点、其实点不了」的元素。
 *
 * 做法：真实浏览器里遍历所有像按钮/可点控件的东西（button、.btn、.pill、.chip、.tab、
 * .quick、.seg、.link 以及 role=button），检查它到底有没有绑定 React 的 onClick。
 * 没有 onClick 的 —— 就是用户点半天没反应的那类。
 *
 * 用法：node tools/audit-clickables.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9357;
const HTTP_PORT = 8155;
const PROFILE = path.join(ROOT, '.diag-profile');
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

const SCAN = `(function () {
  var cand = document.querySelectorAll(
    'button, [role=button], .btn, .pill, .chip, .tab, .quick, .seg, .link, .act, .card-hd .link'
  );
  var out = [];
  Array.prototype.forEach.call(cand, function (el) {
    var key = Object.keys(el).filter(function (k) { return k.indexOf('__reactProps') === 0; })[0];
    var props = key ? el[key] : null;
    var cls = String(el.className || '');
    var text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 34);
    var tag = el.tagName.toLowerCase();
    var hasClick = !!(props && props.onClick);
    var disabled = !!el.disabled || (props && props.disabled === true);
    var looksClickable = /btn|pill|tab|quick|seg|link|act/.test(cls) || tag === 'button' || el.getAttribute('role') === 'button';
    // onClick 是否只是空转（没有 dispatch / 状态变更 / 回调调用）
    var src = hasClick ? String(props.onClick) : '';
    var noop = hasClick && /=>\\s*\\{\\s*\\}/.test(src);
    if (looksClickable) out.push({ tag: tag, cls: cls, text: text, hasClick: hasClick, disabled: disabled, noop: noop, src: src.slice(0, 70) });
  });
  return out;
})()`;

(async () => {
  const browser = findBrowser();
  const children = [];
  process.on('exit', () => children.forEach(c => { try { c.kill(); } catch (e) {} }));

  const indexBuf = fs.readFileSync(path.join(ROOT, 'index.html'));
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(indexBuf);
  }).listen(HTTP_PORT, '127.0.0.1');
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
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      target = list.find(x => x.type === 'page') || null;
    } catch (e) { last = e.message; }
    if (!target) await sleep(400);
  }
  if (!target) throw new Error('CDP 未就绪: ' + last);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('WS 失败'))); });
  let seq = 0; const pend = new Map();
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (m, p) => new Promise(res => { const i = ++seq; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('页面内异常: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200));
    return r.result && r.result.result && r.result.result.value;
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
  for (let i = 0; i < 60; i++) { await sleep(700); if ((await ev('typeof ZX')) === 'object') break; }

  const clickByText = t => ev(`(function(){ var b = Array.from(document.querySelectorAll('button,.pill,.tab')).find(function(x){ return x.textContent.indexOf(${JSON.stringify(t)}) >= 0; }); if (b) { b.click(); return 'ok'; } return 'miss'; })()`);

  const views = [
    ['顾客端', '顾客输入'],
    ['客服插件', '客服工作台'],
    ['主管看板', '风险预警']
  ];

  const seen = new Map();
  for (const [label, tabText] of views) {
    const hit = await clickByText(tabText);
    await sleep(900);
    const rows = await ev(SCAN);
    console.log('\n【' + label + '】（切换：' + hit + '，可点控件 ' + rows.length + ' 个）');
    rows.forEach(r => {
      if (r.hasClick && !r.noop) return;
      const sig = r.cls + '|' + r.text;
      if (seen.has(sig)) return;
      seen.set(sig, true);
      console.log('  ✗ ' + (r.tag + '.' + r.cls).padEnd(26) + ' 「' + r.text + '」' +
        (r.noop ? '  onClick 是空函数' : '  没有 onClick') + (r.disabled ? '（当前 disabled）' : ''));
    });
  }

  console.log('\n共发现可疑「点了没反应」控件：' + seen.size + ' 个');
  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  process.exit(0);
})().catch(e => { console.error('审计失败:', e.message); process.exit(1); });
