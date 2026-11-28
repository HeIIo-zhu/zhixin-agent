#!/usr/bin/env node
/* 验证 probeLLM 的网络层差分诊断：
 *   ① 靶子 = https://www.baidu.com（可达、无 CORS 头）        → 应判 cors
 *   ② 靶子 = http://127.0.0.1:59999（无监听）                 → 应判 network
 * 在真实无头浏览器里调用页面内的 ZX.probeLLM 完成。 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CDP_PORT = 9343;
const HTTP_PORT = 8141;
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

  // 等待 CDP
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

  await send('Page.enable'); await send('Runtime.enable');

  /* 等页面里的引擎就绪再求值 —— 固定 sleep 在机器忙/首次拉 CDN 时会不够，
     表现为「所有断言都拿到 undefined」，把脚本自身的时序问题误判成功能缺陷。 */
  const waitZX = async (ms) => {
    const deadline = Date.now() + (ms || 60000);
    for (;;) {
      const r = await send('Runtime.evaluate', { expression: 'typeof ZX', returnByValue: true });
      if (r.result && r.result.result && r.result.result.value === 'object') return true;
      if (Date.now() > deadline) return false;
      await sleep(600);
    }
  };

  await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP_PORT + '/' });
  if (!await waitZX(90000)) { console.error('❌ 引擎未就绪：index.html 未能在 90s 内启动（检查 CDN 可达性）'); process.exit(1); }

  const run = async (base) => {
    const expr = `ZX.probeLLM({ modelBase: 'deepseek', deepseekBase: '${base}', deepseekKey: 'sk-diag', useProxy: false })`;
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) {
      const d = r.result.exceptionDetails;
      throw new Error('页面内求值异常：' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
    }
    const v = r.result && r.result.result && r.result.result.value;
    return v;
  };

  let fail = 0;
  console.log('\n【① 可达但无 CORS 头】靶子 https://www.baidu.com/v1');
  const a = await run('https://www.baidu.com/v1');
  const aOk = a && a.diag && a.diag.verdict === 'cors';
  console.log('  verdict:', a && a.diag && a.diag.verdict, '|', a && a.diag && a.diag.text);
  console.log('  hint:', a && a.hint);
  if (!aOk) fail++;

  console.log('\n【② 网络不可达】靶子 http://127.0.0.1:59999/v1');
  const b = await run('http://127.0.0.1:59999/v1');
  const bOk = b && b.diag && b.diag.verdict === 'network';
  console.log('  verdict:', b && b.diag && b.diag.verdict, '|', b && b.diag && b.diag.text);
  console.log('  hint:', b && b.hint);
  if (!bOk) fail++;

  console.log('\n【③ 正常上游】靶子 https://api.deepseek.com/v1（假 Key → 401，不走诊断分支）');
  const c = await run('https://api.deepseek.com/v1');
  const cOk = c && c.ok === false && c.status === 401 && !c.diag;
  console.log('  status:', c && c.status, '| diag:', c && c.diag ? '有（不应有）' : '无');
  if (!cOk) fail++;

  /* ④ 用户的实际用法：双击打开（file:// 来源）跑「环境自检」 */
  console.log('\n【④ file:// 来源下的环境自检报告】');
  await send('Page.navigate', { url: 'file:///' + ROOT.replace(/\\/g, '/') + '/index.html' });
  if (!await waitZX(90000)) { console.error('❌ file:// 下引擎未就绪（90s）'); process.exit(1); }
  const r4 = await send('Runtime.evaluate', {
    expression: `ZX.selfCheck({ modelBase:'deepseek', deepseekBase:'https://api.deepseek.com/v1', qwenBase:'https://dashscope.aliyuncs.com/compatible-mode/v1', deepseekKey:'sk-diag-1234567890', qwenKey:'', useProxy:false, proxyBase:'http://localhost:8000', deepseekModel:'deepseek-chat', qwenModel:'qwen-plus' })`,
    awaitPromise: true, returnByValue: true
  });
  if (r4.result && r4.result.exceptionDetails) {
    const d = r4.result.exceptionDetails;
    console.error('  页面内异常：' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
    fail++;
  }
  const rep = r4.result && r4.result.result && r4.result.result.value;
  console.log(String(rep).split('\n').map(l => '  ' + l).join('\n'));
  const must = ['协议：file:', 'localStorage：可用', '网络层探测 https://api.deepseek.com：✅ 可达', '探测接口：https://api.deepseek.com/v1/chat/completions', '无鉴权 POST：HTTP 401'];
  let repFail = 0;
  must.forEach(m => { const hit = typeof rep === 'string' && rep.indexOf(m) >= 0; if (!hit) { console.log('  ✗ 报告缺少：' + m); repFail++; } });
  const dOk = typeof rep === 'string' && /=> 可判定：Key 之外的链路无问题/.test(rep);
  if (!dOk) { console.log('  ✗ 报告未给出「链路打通」结论'); repFail++; }
  fail += repFail;
  console.log('  报告断言：' + (repFail ? repFail + ' 项不符合' : '全部符合'));

  ws.close(); cp.kill(); srv.close();
  for (let i = 0; i < 6; i++) { try { fs.rmSync(PROFILE, { recursive: true, force: true }); break; } catch (e) { await sleep(600); } }
  console.log('\n' + (fail ? `❌ ${fail} 项不符` : '✅ 全部符合预期'));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('验证失败:', e.message); process.exit(1); });
