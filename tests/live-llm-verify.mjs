#!/usr/bin/env node
/**
 * Demo × 真实大模型 · 浏览器端到端验证
 *
 * 这是"接入真实 AI 大模型"的最终证据：在真实浏览器里打开 Demo，
 * 走本地代理调用真实 DeepSeek / Qwen，验证分析结果确实来自大模型而非规则引擎。
 *
 * 用法：
 *   $env:DEEPSEEK_API_KEY="sk-..."; node tests/live-llm-verify.mjs
 *   $env:DASHSCOPE_API_KEY="sk-..."; node tests/live-llm-verify.mjs
 *
 * 注意：Windows 沙箱禁止 Chromium 命名管道 IPC，需在非受限环境下运行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTDIR = path.join(ROOT, 'docs', 'screenshots');
const APP_PORT = Number(process.env.APP_PORT || 8145);
const CDP_PORT = Number(process.env.CDP_PORT || 9336);
const PROFILE = path.join(ROOT, '.browser-profile');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const KEY_QWEN = process.env.DASHSCOPE_API_KEY || '';
const KEY_DEEPSEEK = process.env.DEEPSEEK_API_KEY || '';
const expected = KEY_QWEN ? 'Qwen' : (KEY_DEEPSEEK ? 'DeepSeek' : null);
if (!expected) {
  console.error('\n  ✗ 未提供 DASHSCOPE_API_KEY 或 DEEPSEEK_API_KEY\n');
  process.exit(2);
}

function findBrowser() {
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium'
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch {} }
  throw new Error('未找到 Chrome / Edge');
}

async function findTarget(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const t = list.find(x => x.type === 'page');
      if (t && t.webSocketDebuggerUrl) return t;
      last = 'no page target';
    } catch (e) { last = e.message; }
    await sleep(300);
  }
  throw new Error('CDP 端点未就绪: ' + last);
}

let pass = 0, fail = 0;
const ok = (c, l, e) => { c ? (pass++, console.log('  \u2713 ' + l + (e ? '  \u2192 ' + e : ''))) : (fail++, console.log('  \u2717 ' + l + (e ? '  \u2192 ' + e : ''))); };

fs.mkdirSync(OUTDIR, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });
const browser = findBrowser();
console.log('浏览器: ' + browser);
console.log('期望底座: ' + expected);

const children = [];
const shutdown = () => children.forEach(c => { try { c.kill(); } catch {} });
process.on('exit', shutdown);

// ① 启动 Demo 的 server.js（带 Key）
const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  env: { ...process.env, PORT: String(APP_PORT), DEEPSEEK_API_KEY: KEY_DEEPSEEK, DASHSCOPE_API_KEY: KEY_QWEN },
  stdio: 'ignore'
});
children.push(srv);
for (let i = 0; i < 40; i++) {
  try { if ((await fetch(`http://127.0.0.1:${APP_PORT}/api/health`)).ok) break; } catch {}
  await sleep(300);
}
const health = await (await fetch(`http://127.0.0.1:${APP_PORT}/api/health`)).json();
ok(health.upstream.qwen === !!KEY_QWEN, 'server.js 读到了 Qwen Key', String(health.upstream.qwen));
ok(health.upstream.deepseek === !!KEY_DEEPSEEK, 'server.js 读到了 DeepSeek Key', String(health.upstream.deepseek));

// ② 启动浏览器
const chr = spawn(browser, [
  '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*', '--no-sandbox',
  `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-gpu', '--window-size=1680,1000', 'about:blank'
], { stdio: 'ignore' });
children.push(chr);

const target = await findTarget(30000);
const ws = new WebSocket(target.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const errors = [];
const send = (method, params) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params: params || {} }));
});
await new Promise((res, rej) => {
  ws.addEventListener('open', res);
  ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败')));
});
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    if (m.error) p.rej(new Error(m.method + ' ' + JSON.stringify(m.error))); else p.res(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails || {};
    errors.push('未捕获异常: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
  } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    errors.push('[console.error] ' + (m.params.args || []).map(a => a.value ?? a.description ?? '').join(' '));
  }
});

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 1000, deviceScaleFactor: 1, mobile: false });

// ③ 预置配置：走代理 + 选中底座（在页面脚本执行前注入 localStorage）
const seedCfg = {
  modelBase: expected === 'Qwen' ? 'qwen' : 'deepseek',
  qwenKey: '', deepseekKey: '',
  useProxy: true, proxyBase: `http://127.0.0.1:${APP_PORT}`
};
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `try{localStorage.setItem('zhixin.config.v1', ${JSON.stringify(JSON.stringify(seedCfg))});}catch(e){}`
});

const url = `http://127.0.0.1:${APP_PORT}/index.html`;
await send('Page.navigate', { url });

const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('eval 异常: ' + (r.exceptionDetails.text || ''));
  return r.result?.value;
};
const dv = async (expr) => JSON.parse(await ev('JSON.stringify(' + expr + ')'));

let mounted = false, waited = 0;
while (!mounted && waited < 40000) {
  await sleep(500); waited += 500;
  try { mounted = (await ev("!!document.querySelector('#root .app')")) === true; } catch {}
}
console.log('\n【1】页面与配置');
ok(mounted, 'React 挂载', waited + 'ms');
await sleep(3500);   // 等代理探测完成

const cfgState = await dv(`(()=>{
  const t = document.querySelector('.topbar')?.textContent || '';
  return {
    badge: Array.from(document.querySelectorAll('.topbar .chip')).map(e=>e.textContent.trim()).join(' | '),
    proxyDetected: /Qwen 在线|DeepSeek 在线/.test(t),
    stillRules: /规则兜底/.test(t)
  };
})()`);
ok(cfgState.proxyDetected === true, '代理探测成功并自动选中可用底座', cfgState.badge);
ok(cfgState.stillRules === false, '未停留在「规则兜底」', cfgState.badge);

console.log('\n【2】真实大模型分析');
await ev(`(()=>{
  const el = document.querySelector('textarea');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, '我上周买的面霜用了之后脸上红肿发痒，要退款，再拖我就发小红书曝光了');
  el.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
await sleep(400);
await ev(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='发送');if(b)b.click();return !!b})()`);
await sleep(12000);   // 真实模型调用 + 工作流五步

const live = await dv(`(()=>{
  const wf = Array.from(document.querySelectorAll('.wf-item')).map(e=>e.textContent.trim().slice(0,140));
  const body = document.body.textContent;
  const modelStep = wf.find(t => t.indexOf('底座') >= 0) || '';
  const syncStep = wf.find(t => t.indexOf('同步客服端') >= 0) || '';
  return {
    wfCount: wf.length,
    backendLine: modelStep,
    syncLine: syncStep,
    usedModel: /底座\\s*(DeepSeek|Qwen)/.test(modelStep),
    usedRules: /规则兜底/.test(modelStep),
    hasEmotion: /(愤怒|焦虑|不满|失望|委屈|催促)/.test(body),
    hasCoreIssue: /产品过敏|面霜过敏|要求退款/.test(body)
  };
})()`);
ok(live.wfCount === 5, 'Agent 工作流五步完成', 'steps=' + live.wfCount);
ok(live.usedRules === false, '分析未走规则兜底');
ok(live.usedModel === true, `分析由真实大模型完成（${expected}）`, live.backendLine.slice(0, 70));
ok(live.hasEmotion === true, '返回了情绪判定');
ok(live.hasCoreIssue === true, '返回了核心问题');

// 事实校验回归：林晓雅只有 1 单退款工单，模型不得凭空输出「重复退款」
ok(!/重复退款/.test(live.syncLine), '事实校验生效：未出现无依据的「重复退款」', live.syncLine.replace(/^.*看板[：:]\s*/, '').slice(0, 60) || '（无风险）');
ok(!/重复进线/.test(live.syncLine), '事实校验生效：未出现无依据的「重复进线」');
ok(/舆情投诉/.test(live.syncLine), '有依据的风险（舆情投诉）被保留');

const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
const shotPath = path.join(OUTDIR, `live-llm-${expected.toLowerCase()}.png`);
fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
console.log('     📷 ' + path.basename(shotPath));

console.log('\n【3】运行时错误');
ok(errors.filter(e => !/favicon/.test(e)).length === 0, '无 console.error / 未捕获异常',
  errors.filter(e => !/favicon/.test(e)).slice(0, 2).join(' | ') || '0 条');

console.log('\n' + '='.repeat(56));
console.log(fail === 0 ? `  ✅ Demo × 真实大模型（${expected}）端到端验证通过（${pass} 项）` : `  ❌ 失败 ${fail} 项 / 共 ${pass + fail} 项`);
console.log('='.repeat(56) + '\n');

ws.close();
shutdown();
await sleep(1500);
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
process.exit(fail === 0 ? 0 : 1);
