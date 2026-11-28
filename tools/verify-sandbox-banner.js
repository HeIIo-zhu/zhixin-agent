#!/usr/bin/env node
/* 验证「沙箱/内嵌预览」场景 —— 精确复刻预览面板的条件：
 * 宿主页用 <iframe sandbox="allow-scripts">（无 allow-same-origin）加载 index.html，
 * 此时 framed 文档是不透明源，localStorage 直接抛 SecurityError。
 * 断言：① 应用能启动  ② 沙箱提示条出现且文案完整  ③ ZX.envState() 如实上报  ④ 正常环境不显示提示条 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9347;
const HTTP_PORT = 8145;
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

async function listTargets() {
  return (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
}

function connectWs(url) {
  return new Promise(async (res, rej) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => res(ws));
    ws.addEventListener('error', () => rej(new Error('WS 失败: ' + url)));
  });
}

/* 在一条已连接的 ws 上做 CDP 调用的最小封装 */
function cdp(ws) {
  let seq = 0; const pend = new Map(); const contexts = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.executionContextCreated') contexts.push(m.params.context);
  });
  return {
    contexts,
    send: (m, p) => new Promise(res => { const i = ++seq; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); })
  };
}

(async () => {
  const browser = findBrowser();
  console.log('浏览器: ' + browser);
  const children = [];
  process.on('exit', () => children.forEach(c => { try { c.kill(); } catch (e) {} }));

  const indexBuf = fs.readFileSync(path.join(ROOT, 'index.html'));
  const hostHtml = `<!doctype html><html><body style="margin:0">
    <iframe id="f" sandbox="allow-scripts" src="http://127.0.0.1:${HTTP_PORT}/index.html"
      style="width:1400px;height:900px;border:1px solid #ccc"></iframe></body></html>`;
  const srv = http.createServer((req, res) => {
    if (req.url === '/host') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(hostHtml); }
    if (req.url === '/index.html' || req.url === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(indexBuf); }
    res.statusCode = 404; res.end('nf');
  }).listen(HTTP_PORT, '127.0.0.1');
  children.push(srv);

  fs.mkdirSync(PROFILE, { recursive: true });
  const cp = spawn(browser, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
    '--no-sandbox', `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', '--window-size=1440,960', 'about:blank'
  ], { stdio: 'ignore' });
  children.push(cp);

  let target = null, last = '';
  for (let i = 0; i < 50 && !target; i++) {
    try {
      const list = await listTargets();
      target = list.find(x => x.type === 'page') || null;
    } catch (e) { last = e.message; }
    if (!target) await sleep(400);
  }
  if (!target) throw new Error('CDP 未就绪: ' + last);

  const ws = await connectWs(target.webSocketDebuggerUrl);
  const c = cdp(ws);
  await c.send('Page.enable'); await c.send('Runtime.enable');

  let fail = 0;
  const ok = (cond, label, extra) => {
    console.log((cond ? '  ✓ ' : '  ✗ ') + label + (extra !== undefined ? '  → ' + extra : ''));
    if (!cond) fail++;
  };
  const waitZX = async () => {
    for (let i = 0; i < 40; i++) {
      await sleep(800);
      const ctx = c.contexts.filter(x => x.auxData && x.auxData.isDefault).pop();
      if (!ctx) continue;
      const r = await c.send('Runtime.evaluate', { returnByValue: true, expression: 'typeof ZX' });
      if (r.result && r.result.result && r.result.result.value === 'object') return true;
    }
    return false;
  };

  /* ---- ① 正常环境：直接打开 index.html（http 来源、非 iframe）---- */
  console.log('\n【① 正常环境：浏览器直接打开 index.html】');
  await c.send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });
  if (!await waitZX()) { console.log('  ✗ ZX 未就绪（Babel 编译超时）'); fail++; }
  else {
    const r = await c.send('Runtime.evaluate', { returnByValue: true,
      expression: `({ env: ZX.envState(), banner: document.body.innerText.indexOf('沙箱/内嵌预览') >= 0, mounted: !!document.querySelector('.topbar') })` });
    const v = r.result && r.result.result && r.result.result.value;
    ok(v && v.mounted === true, '应用正常挂载');
    ok(v && v.env.storageOk === true, 'localStorage 正常 → envState.storageOk=true');
    ok(v && v.env.inFrame === false, '非 iframe → envState.inFrame=false');
    ok(v && v.banner === false, '★正常环境不显示沙箱提示条');
  }

  /* ---- ② 沙箱环境：宿主页以 sandbox iframe（无 allow-same-origin）内嵌 index.html ---- */
  console.log('\n【② 沙箱环境：sandbox iframe 内嵌（复刻预览面板）】');
  await c.send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/host' });
  let frameEval = null;
  for (let i = 0; i < 40 && !frameEval; i++) {
    await sleep(800);
    // 路径 A：iframe 是独立 target
    try {
      const list = await listTargets();
      const t = list.find(x => x.type !== 'page' && /index\.html/.test(x.url));
      if (t && t.webSocketDebuggerUrl) {
        const ws2 = await connectWs(t.webSocketDebuggerUrl);
        const c2 = cdp(ws2);
        await c2.send('Runtime.enable');
        const r = await c2.send('Runtime.evaluate', { returnByValue: true, expression: 'typeof ZX' });
        if (r.result && r.result.result && r.result.result.value === 'object') {
          frameEval = expr => c2.send('Runtime.evaluate', { returnByValue: true, expression: expr }).then(x => { ws2.close(); return x; });
          break;
        }
        ws2.close();
      }
    } catch (e) { /* 下一轮再试 */ }
    // 路径 B：iframe 上下文出现在页面 target 的非默认 context
    const sub = c.contexts.filter(x => !(x.auxData && x.auxData.isDefault)).pop();
    if (sub) {
      const r = await c.send('Runtime.evaluate', { contextId: sub.id, returnByValue: true, expression: 'typeof ZX' });
      if (r.result && r.result.result && r.result.result.value === 'object') {
        frameEval = expr => c.send('Runtime.evaluate', { contextId: sub.id, returnByValue: true, expression: expr });
        break;
      }
    }
  }

  if (!frameEval) { console.log('  ✗ 沙箱 iframe 内 ZX 未就绪（30s+）'); fail++; }
  else {
    const r = await frameEval(`(function(){
      var el = Array.prototype.filter.call(document.querySelectorAll('div'), function(d){ return d.textContent.indexOf('沙箱/内嵌预览') >= 0; })[0];
      return { env: ZX.envState(), banner: el ? el.innerText.slice(0, 260) : '', bodyHas: document.body.innerText.indexOf('沙箱/内嵌预览') >= 0, mounted: !!document.querySelector('.topbar') };
    })()`);
    const v = r.result && r.result.result && r.result.result.value;
    ok(v && v.mounted === true, '沙箱内应用正常挂载（allow-scripts 生效）');
    ok(v && v.env.storageOk === false, '★沙箱内 envState.storageOk=false（如实上报）', v && String(v.env.storageReason).slice(0, 70));
    ok(v && v.env.inFrame === true, '沙箱内 inFrame=true');
    ok(v && v.bodyHas === true, '★沙箱提示条出现');
    ok(/配置（Key）不会保存/.test(v && v.banner || ''), '提示条写明后果（配置不会保存）');
    ok(/双击打开|node server\.js/.test(v && v.banner || ''), '提示条给出正确打开方式');
  }

  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  console.log('\n' + (fail ? `❌ ${fail} 项不符` : '✅ 全部符合预期'));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('验证失败:', e.message); process.exit(1); });
