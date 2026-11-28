#!/usr/bin/env node
/* 验证「代理连不上 → 自动降级为浏览器直连」。
 *
 * 背景：用户最容易踩的坑是勾了「经本地 server.js 代理调用」却忘了起 server.js，
 * 此后每次分析都失败/退化成规则引擎 —— 明明前端自己有可用的 Key。
 * 本脚本在真实无头浏览器里断言三条路径：
 *   ① 直连（未勾代理）            → 正常用 Key
 *   ② 勾了代理 + 代理不可用 + 有 Key → 自动改走直连（不退化成规则引擎），并给出降级说明
 *   ③ 勾了代理 + 代理不可用 + 无 Key → 如实退化为规则兜底，但仍提示代理不可用
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9353;
const HTTP_PORT = 8151;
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
    '--disable-extensions', '--disable-gpu', '--window-size=1280,900', 'about:blank'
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
    if (r.result && r.result.exceptionDetails) {
      const d = r.result.exceptionDetails;
      return { __err: (d.exception && (d.exception.description || d.exception.value)) || d.text };
    }
    return r.result && r.result.result && r.result.result.value;
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/index.html' });

  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) { await sleep(800); ready = (await ev('typeof ZX')) === 'object'; }
  let fail = 0;
  const ok = (cond, label, extra) => {
    console.log((cond ? '  ✓ ' : '  ✗ ') + label + (extra !== undefined ? '  → ' + extra : ''));
    if (!cond) fail++;
  };
  if (!ready) { console.log('❌ 引擎未就绪（Babel 编译超时）'); process.exit(1); }

  const DEAD = 'http://127.0.0.1:59999';   // 确定无监听的端口

  console.log('\n【① 直连（未勾代理）+ 有 DeepSeek Key】');
  let r = await ev(`(async () => {
    ZX.setConfig({ useProxy:false, modelBase:'deepseek', deepseekKey:'sk-diag-fake-key-0001', qwenKey:'' });
    await ZX.checkProxy();
    return { backend: ZX.activeBackend(), note: ZX.degradeNote() };
  })()`);
  ok(r && r.backend === 'deepseek', '底座 = deepseek（直连）', r && r.backend);
  ok(r && r.note === '', '无降级说明（本来就走直连）', r && JSON.stringify(r.note));

  console.log('\n【② 勾了代理 + 代理不可用 + 有 Key】← 用户实际踩的坑');
  r = await ev(`(async () => {
    ZX.setConfig({ useProxy:true, proxyBase:'${DEAD}', modelBase:'deepseek', deepseekKey:'sk-diag-fake-key-0001', qwenKey:'' });
    const ps = await ZX.checkProxy();
    return { backend: ZX.activeBackend(), note: ZX.degradeNote(), proxyErr: ps.error };
  })()`);
  ok(r && !!r.proxyErr, '代理确认为不可用（探测到错误）', r && String(r.proxyErr).slice(0, 40));
  ok(r && r.backend === 'deepseek', '★不再退化成规则兜底，而是自动改走直连', r && r.backend);
  ok(r && /已自动改用浏览器直连/.test(r.note), '★给出降级说明（不静默改路由）', r && r.note);

  console.log('\n【③ 同一配置下跑探针：确认真的打到了上游】');
  r = await ev(`ZX.probeLLM({ useProxy:true, proxyBase:'${DEAD}', modelBase:'deepseek', deepseekKey:'sk-diag-fake-key-0001', qwenBase:'https://dashscope.aliyuncs.com/compatible-mode/v1', deepseekBase:'https://api.deepseek.com/v1', qwenModel:'qwen-plus', deepseekModel:'deepseek-chat' })`);
  ok(r && r.viaDirect === true, '探针标记「已改走直连」', r && String(r.message).slice(0, 70));
  ok(r && r.status === 401, '★直连请求真实到达 DeepSeek（假 Key → 401，而非 Failed to fetch）', r && ('status=' + r.status));
  ok(r && /代理不可用/.test(String(r.message)), '失败信息里讲清了代理不可用这一前提');

  console.log('\n【④ 勾了代理 + 代理不可用 + 没有 Key】');
  r = await ev(`(async () => {
    ZX.setConfig({ useProxy:true, proxyBase:'${DEAD}', modelBase:'deepseek', deepseekKey:'', qwenKey:'' });
    await ZX.checkProxy();
    return { backend: ZX.activeBackend(), note: ZX.degradeNote() };
  })()`);
  ok(r && r.backend === 'rules', '确实没有 Key 时如实退化为规则兜底', r && r.backend);
  ok(r && /已自动改用浏览器直连/.test(r.note), '仍提示代理不可用（附降级说明）', r && r.note);

  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  console.log('\n' + (fail ? `❌ ${fail} 项不符` : '✅ 全部符合预期'));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('验证失败:', e.message); process.exit(1); });
