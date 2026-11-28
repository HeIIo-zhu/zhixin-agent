#!/usr/bin/env node
/**
 * 插件嵌入验收：在真实浏览器里把插件嵌进「第三方宿主页」并断言 Shadow DOM 行为。
 *
 * 这些是 Node 单测无法覆盖的：
 *   · Custom Element 是否真的升级并挂载 Shadow DOM
 *   · 样式是否双向隔离（宿主 CSS 不进插件、插件 CSS 不出插件）
 *   · 跨 Shadow 边界的事件契约（采用话术 → 宿主输入框）
 *   · 真实 fetch 到后端、真实渲染
 *
 * 用法：node tests/browser-embed.mjs
 * 注意：Windows 沙箱禁止 Chromium 命名管道 IPC，需在非受限环境运行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTDIR = path.join(ROOT, 'docs', 'screenshots');
const APP_PORT = Number(process.env.APP_PORT || 8790);
const CDP_PORT = Number(process.env.CDP_PORT || 9334);
const PROFILE = path.join(ROOT, '.browser-profile');
const TOKEN = 'browser-test-token';
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
      if (t?.webSocketDebuggerUrl) return t;
      last = 'no page target';
    } catch (e) { last = e.message; }
    await sleep(300);
  }
  throw new Error('CDP 端点未就绪: ' + last);
}

(async () => {
  fs.mkdirSync(OUTDIR, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const browser = findBrowser();
  console.log('浏览器: ' + browser);

  const children = [];
  const shutdown = () => children.forEach(c => { try { c.kill(); } catch {} });
  process.on('exit', shutdown);

  const srv = spawn(process.execPath, [path.join(ROOT, 'src', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(APP_PORT), ZHIXIN_TOKEN: TOKEN, ZHIXIN_ALLOWED_ORIGINS: '*' },
    stdio: 'ignore'
  });
  children.push(srv);

  // 等待服务就绪
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(`http://127.0.0.1:${APP_PORT}/api/v1/health`)).ok) break; } catch {}
    await sleep(300);
  }

  const chr = spawn(browser, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*', '--no-sandbox',
    `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', '--window-size=1440,980', 'about:blank'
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
    } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
      const t = m.params.entry.text + (m.params.entry.url || '');
      if (!/favicon/.test(t)) errors.push('[log] ' + t);
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false });

  const url = `http://127.0.0.1:${APP_PORT}/examples/host-workbench.html?token=${TOKEN}&api=${encodeURIComponent(`http://127.0.0.1:${APP_PORT}`)}`;
  await send('Page.navigate', { url });

  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval 异常: ' + (r.exceptionDetails.text || ''));
    return r.result?.value;
  };
  const dv = async (expr) => JSON.parse(await ev('JSON.stringify(' + expr + ')'));

  let pass = 0, fail = 0;
  const ok = (cond, label, extra) => {
    if (cond) { pass++; console.log('  \u2713 ' + label + (extra ? '  \u2192 ' + extra : '')); }
    else { fail++; console.log('  \u2717 ' + label + (extra ? '  \u2192 ' + extra : '')); }
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const p = path.join(OUTDIR, name);
    fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
    console.log('     📷 ' + name + ' (' + Math.round(fs.statSync(p).size / 1024) + ' KB)');
  };

  // 等待插件就绪
  let ready = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      ready = await ev("(()=>{const e=document.querySelector('zhixin-assist');return !!(e&&e.shadowRoot&&e.shadowRoot.querySelector('.body'))})()");
      if (ready) break;
    } catch {}
  }

  console.log('\n【1】宿主页面与插件挂载');
  ok(await ev("!!document.querySelector('zhixin-assist')") === true, '宿主页面中存在 <zhixin-assist> 标签');
  ok(ready === true, 'Custom Element 已升级并挂载 Shadow DOM');
  ok(await ev("customElements.get('zhixin-assist') !== undefined") === true, '自定义元素已注册');

  console.log('\n【2】样式隔离（Shadow DOM 的核心价值）');
  const iso = await dv(`(()=>{
    const el = document.querySelector('zhixin-assist');
    const hostStyles = document.querySelectorAll('head style').length;
    const srStyles = el.shadowRoot.querySelectorAll('style').length;
    const hostBtn = document.querySelector('#sendAgent');
    const shadowBtn = el.shadowRoot.querySelector('button');
    return {
      hostStyles, srStyles,
      hostBtnRadius: getComputedStyle(hostBtn).borderRadius,
      shadowBtnRadius: shadowBtn ? getComputedStyle(shadowBtn).borderRadius : null,
      shadowHasZxToken: el.shadowRoot.querySelector('style').textContent.includes('--zx-ink'),
      headHasZxToken: Array.from(document.querySelectorAll('head style')).some(s => s.textContent.includes('--zx-ink'))
    };
  })()`);
  ok(iso.srStyles >= 1, '插件样式位于 Shadow DOM 内', 'shadow <style> = ' + iso.srStyles);
  ok(iso.shadowHasZxToken === true, '插件样式表在内部分部生效');
  ok(iso.headHasZxToken === false, '插件样式未泄漏到宿主页面 head');

  console.log('\n【3】真实分析结果渲染');
  await sleep(1500);
  const rendered = await dv(`(()=>{
    const sr = document.querySelector('zhixin-assist').shadowRoot;
    return {
      core: sr.querySelector('.core .v')?.textContent ?? '',
      chips: Array.from(sr.querySelectorAll('.core .chip')).map(e=>e.textContent.trim()),
      replies: sr.querySelectorAll('.sug').length,
      knowledge: sr.querySelectorAll('.kb').length,
      timeline: sr.querySelectorAll('.tl .i').length,
      popover: !!sr.querySelector('.pop'),
      riskNotice: sr.querySelector('.notice')?.textContent?.trim().slice(0,60) ?? '',
      headerText: sr.querySelector('.hd')?.textContent?.trim() ?? ''
    };
  })()`);
  ok(rendered.headerText.includes('知心'), '插件标题已渲染', rendered.headerText.slice(0, 24));
  ok(rendered.core.length > 0, '已渲染用户核心问题', rendered.core);
  ok(rendered.replies >= 2, '已渲染推荐话术', rendered.replies + ' 条');
  ok(rendered.knowledge >= 1, '已渲染知识条目', rendered.knowledge + ' 条');
  ok(rendered.timeline >= 3, '已渲染用户全轨迹', rendered.timeline + ' 条');
  ok(rendered.popover === true, '高预警自动弹出安抚浮层');
  await shot('plugin-01-embedded.png');

  console.log('\n【4】跨 Shadow 边界的事件契约');
  const before = await ev("document.getElementById('replyBox').value");
  ok(before === '', '宿主回复框初始为空');
  const clicked = await ev(`(()=>{
    const sr = document.querySelector('zhixin-assist').shadowRoot;
    const btns = Array.from(sr.querySelectorAll('button'));
    const target = btns.find(b => b.textContent.includes('采用') && !b.disabled);
    if (!target) return 'NOT_FOUND';
    target.click();
    return 'OK';
  })()`);
  ok(clicked === 'OK', '点击插件内「采用」按钮');
  await sleep(600);
  const after = await ev("document.getElementById('replyBox').value");
  ok(after.length > 10, '宿主输入框收到了 AI 起草的话术（事件穿透 Shadow 边界）', JSON.stringify(after).slice(0, 60) + '…');

  console.log('\n【5】宿主与插件互不干扰');
  const isolated = await dv(`(()=>{
    const hostBtns = document.querySelectorAll('#list .item').length;
    const el = document.querySelector('zhixin-assist');
    return { hostList: hostBtns, pluginTag: el.tagName.toLowerCase(), hostBubbles: document.querySelectorAll('.msg').length };
  })()`);
  ok(isolated.hostList >= 4, '宿主自身 UI 正常渲染', isolated.hostList + ' 个会话');
  ok(isolated.pluginTag === 'zhixin-assist', '插件以自定义标签形式存在');

  console.log('\n【6】运行时错误');
  ok(errors.length === 0, '无 console.error / 未捕获异常', errors.slice(0, 3).join(' | ') || '0 条');

  await shot('plugin-02-after-adopt.png');

  console.log('\n' + '='.repeat(56));
  console.log(fail === 0 ? `  ✅ 插件嵌入验收通过（${pass} 项）` : `  ❌ 失败 ${fail} 项 / 共 ${pass + fail} 项`);
  console.log('  截图：' + OUTDIR);
  console.log('='.repeat(56) + '\n');

  ws.close();
  shutdown();
  await sleep(1200);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL: ' + e.message); process.exit(2); });
