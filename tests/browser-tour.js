#!/usr/bin/env node
/**
 * 知心 · 数据共情者 —— 真实浏览器验收工具（零依赖，仅需 Node 18+ 与本机 Chrome/Edge）
 *
 * 做四件自动化自检做不到的事：
 *   ① 真实渲染：在无头浏览器里加载页面，捕获 console.error 与未捕获异常
 *   ② 真实交互：注入顾客消息、点击按钮与 Tab，跑完整演示动线
 *   ③ 真实度量：读取 DOM 断言（浮层是否弹出、是否被裁切、是否横向溢出）
 *   ④ 真实截图：逐屏输出 PNG，人工可复核
 *
 * 用法：
 *     node tests/browser-tour.js
 *     node tests/browser-tour.js --out=docs/screenshots --w=1680 --h=1000
 *
 * 备注：Windows 沙箱环境禁止 Chromium 的命名管道 IPC，需在非受限环境下运行。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUTDIR = path.resolve(ROOT, (process.argv.find(a => a.startsWith('--out=')) || '--out=docs/screenshots').slice(6));
const VIEW_W = Number((process.argv.find(a => a.startsWith('--w=')) || '--w=1680').slice(4));
const VIEW_H = Number((process.argv.find(a => a.startsWith('--h=')) || '--h=1000').slice(4));
const APP_PORT = Number(process.env.APP_PORT || 8130);
const CDP_PORT = Number(process.env.CDP_PORT || 9333);
const PROFILE = path.join(ROOT, '.browser-profile');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- 寻找浏览器 ---------------- */
function findBrowser() {
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) {} }
  throw new Error('未找到 Chrome / Edge，请设置环境变量 CHROME_PATH 指向浏览器可执行文件');
}

/* ---------------- CDP 会话 ---------------- */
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

(async () => {
  fs.mkdirSync(OUTDIR, { recursive: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  const browser = findBrowser();
  console.log('浏览器: ' + browser);

  const children = [];
  const shutdown = () => children.forEach(c => { try { c.kill(); } catch (e) {} });
  // 安全网：任何退出路径都尝试回收子进程
  process.on('exit', shutdown);
  async function removeProfile() {
    for (let i = 0; i < 6; i++) {
      try { fs.rmSync(PROFILE, { recursive: true, force: true }); return true; }
      catch (e) { await sleep(700); }   // Chrome 仍持有文件句柄时重试
    }
    return false;
  }

  // 1. 启动本地服务
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(APP_PORT) }), stdio: 'ignore', detached: false
  });
  children.push(srv);
  await sleep(1500);

  // 2. 启动无头浏览器
  const chr = spawn(browser, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
    '--no-sandbox', `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', `--window-size=${VIEW_W},${VIEW_H}`, 'about:blank'
  ], { stdio: 'ignore' });
  children.push(chr);

  const URL_ = `http://127.0.0.1:${APP_PORT}/index.html`;
  const target = await findTarget(30000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const errors = [], warns = [];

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
    } else if (m.method === 'Runtime.consoleAPICalled') {
      const text = (m.params.args || []).map(a => a.value !== undefined ? a.value : (a.description || a.type)).join(' ');
      if (m.params.type === 'error') errors.push('[console.error] ' + text);
      else if (m.params.type === 'warning') warns.push(text);
    } else if (m.method === 'Log.entryAdded') {
      const e = m.params.entry;
      if (e.level === 'error' && !/favicon/.test(e.text + (e.url || ''))) errors.push('[log] ' + e.text);
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: VIEW_W, height: VIEW_H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ });

  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval 异常: ' + (r.exceptionDetails.text || ''));
    return r.result ? r.result.value : undefined;
  };

  let pass = 0, fail = 0;
  const ok = (cond, label, extra) => {
    if (cond) { pass++; console.log('  \u2713 ' + label + (extra ? '  \u2192 ' + extra : '')); }
    else { fail++; console.log('  \u2717 ' + label + (extra ? '  \u2192 ' + extra : '')); }
  };

  // 等待 React 挂载
  let mounted = false, waited = 0;
  while (!mounted && waited < 30000) {
    await sleep(500); waited += 500;
    try { mounted = (await ev("!!document.querySelector('#root .app')")) === true; } catch (e) {}
  }
  console.log('\n【1】页面加载');
  ok(mounted, 'React 在浏览器中挂载成功', waited + 'ms');

  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const p = path.join(OUTDIR, name);
    fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
    console.log('     📷 ' + name + ' (' + Math.round(fs.statSync(p).size / 1024) + ' KB)');
  };
  const clickText = async (text) => ev(`(function(){
    var t = ${JSON.stringify(text)};
    var els = Array.from(document.querySelectorAll('button,.tab,.pill,.quick,.sess'));
    var el = els.find(function(b){ return b.textContent.indexOf(t) >= 0 && b.offsetParent !== null; });
    if (!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true;
  })()`);
  const dv = async (expr) => JSON.parse(await ev('JSON.stringify(' + expr + ')'));

  await sleep(900);

  console.log('\n【2】顾客端：输入高危消息并触发 Agent 工作流');
  await ev(`(function(){
    var el = document.querySelector('textarea');
    var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, '我上周买的面霜用了之后脸上红肿发痒，要退款，再拖我就发小红书曝光了');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(400);
  ok(await clickText('发送'), '点击「发送」');
  await sleep(6500);

  const cust = await dv(`({
    bubbles: document.querySelectorAll('.bubble').length,
    wfSteps: document.querySelectorAll('.wf-item').length,
    transferCard: document.querySelectorAll('.syscard.transfer').length,
    fits: document.body.scrollWidth <= window.innerWidth + 2
  })`);
  ok(cust.wfSteps === 5, 'Agent 工作流五步全部渲染', 'steps=' + cust.wfSteps);
  ok(cust.transferCard >= 1, '高预警自动生成转接卡片');
  ok(cust.fits, '页面无横向溢出');
  await shot('01-customer.png');

  console.log('\n【3】多模态：预置皮肤状态照');
  ok(await clickText('皮肤状态照'), '点击「📷 皮肤状态照」');
  await sleep(3000);
  const vis = await dv(`({
    imgCards: document.querySelectorAll('.syscard img').length,
    chips: Array.from(document.querySelectorAll('.syscard .chip')).map(function(e){return e.textContent.trim()})
  })`);
  ok(vis.imgCards >= 1, 'canvas 生成的图片在页面中渲染');
  ok(vis.chips.join('').indexOf('红斑') >= 0, '识别信号标签已展示', vis.chips.slice(0, 4).join(' / '));
  await shot('02-vision.png');

  console.log('\n【4】客服工作台：高预警安抚浮层');
  ok(await clickText('客服工作台'), '切换到客服工作台');
  await sleep(2500);
  const geo = await dv(`(function(){
    var pop = document.querySelector('.popover');
    if (!pop) return { absent: true };
    var body = pop.querySelector('.pop-body'), foot = pop.querySelector('.pop-foot');
    var pr = pop.getBoundingClientRect(), fr = foot ? foot.getBoundingClientRect() : null;
    return {
      present: true,
      bodyClipped: body ? body.scrollHeight > body.clientHeight + 1 : null,
      footInsidePopover: fr ? fr.bottom <= pr.bottom + 1 : false,
      footButtons: Array.from(foot ? foot.querySelectorAll('button') : []).map(function(b){return b.textContent.trim()}),
      wording: (pop.textContent.match(/预警等级：.|已达高预警|高级预警/) || [''])[0]
    };
  })()`);
  ok(geo.present === true, '顾客情绪=高预警时浮层自动弹出');
  ok(geo.bodyClipped === false, '浮层内容无裁切（滚动区未溢出）');
  ok(geo.footInsidePopover === true, '操作按钮固定在浮层内可见');
  ok((geo.footButtons || []).length >= 3, '浮层含安抚与转人工操作', (geo.footButtons || []).join(' / '));
  ok(!/高级预警/.test(geo.wording || ''), '文案无「高级预警」歧义', geo.wording);
  ok(await ev("!!document.querySelector('.assist-hd')"), '插件面板已渲染');
  const visionBlock = await ev("Array.from(document.querySelectorAll('.assist-hd')).some(function(e){return e.textContent.indexOf('多模态证据')>=0})");
  ok(visionBlock === true, '识别结果回传客服插件「多模态证据」块');
  await shot('03-agent-popover.png');

  await clickText('稍后处理');
  await sleep(1400);
  await shot('04-agent-plugin.png');

  console.log('\n【5】风险预警跟踪看板');
  ok(await clickText('风险预警'), '切换到主管看板');
  await sleep(2000);
  const sup = await dv(`({ riskCards: document.querySelectorAll('.risk-card').length, metrics: document.querySelectorAll('.metric').length })`);
  ok(sup.riskCards >= 4, '风险卡片已渲染', 'cards=' + sup.riskCards);

  // 回归：risk_advance 的 reducer 曾读 a.id 而调用方把 ID 放在 payload 里，导致「推进」按钮点击空转
  const readFirstCard = () => dv(`(function(){
    var cards = document.querySelectorAll('.risk-card');
    for (var i = 0; i < cards.length; i++) {
      var b = Array.prototype.find.call(cards[i].querySelectorAll('button'), function (x) {
        return x.textContent.indexOf('推进') >= 0 && !x.disabled;
      });
      if (b) return b.textContent.replace(/\\s+/g, ' ').trim() + ' ‖ ' + cards[i].innerText.split('\\n').slice(0, 3).join(' / ');
    }
    return 'NO_BTN';
  })()`);
  const advBefore = await readFirstCard();
  ok(advBefore !== 'NO_BTN', '找到可点击的「推进」按钮', advBefore.slice(0, 60));
  await dv(`(function(){
    var cards = document.querySelectorAll('.risk-card');
    for (var i = 0; i < cards.length; i++) {
      var b = Array.prototype.find.call(cards[i].querySelectorAll('button'), function (x) {
        return x.textContent.indexOf('推进') >= 0 && !x.disabled;
      });
      if (b) { b.click(); return true; }
    }
    return false;
  })()`);
  await sleep(1200);
  const advAfter = await readFirstCard();
  ok(advBefore !== advAfter, '★点击「推进」后卡片真的推进（按钮文案/状态变化）', advBefore.slice(0, 40) + '  →  ' + advAfter.slice(0, 40));

  await shot('05-supervisor.png');

  console.log('\n【6】量化评估面板');
  ok(await clickText('跑一遍内置样例集'), '点击「跑一遍内置样例集」');
  await sleep(2500);
  const evl = await dv(`({ metrics: document.querySelectorAll('.metric').length, tables: document.querySelectorAll('table.tb').length })`);
  ok(evl.metrics >= 8, '评估指标卡渲染', 'metrics=' + evl.metrics);
  ok(evl.tables >= 2, '评估明细表 + 成本表渲染', 'tables=' + evl.tables);
  await shot('06-eval.png');

  console.log('\n【7】赛题对照面板');
  ok(await clickText('赛题对照'), '打开「🎯 赛题对照」');
  await sleep(1500);
  await shot('07-competition-map.png');
  await clickText('关闭');
  await sleep(600);

  console.log('\n【8】Key 配置弹窗与连接探针');
  ok(await clickText('Key 配置'), '打开「⚙️ Key 配置」');
  await sleep(1200);
  const cfgUi = await dv(`(()=>{
    const inputs = document.querySelectorAll('.modal input');
    const btns = Array.from(document.querySelectorAll('.modal button')).map(b => b.textContent.trim());
    const full = document.querySelector('.modal')?.textContent || '';
    return {
      hasModal: !!document.querySelector('.modal'),
      inputs: inputs.length,
      hasProbe: btns.some(t => t.indexOf('测试连接') >= 0),
      hasBaseUrl: btns.length > 0,
      hasAIReply: /AI 主观回复/.test(full),
      hasPromptBox: !!document.querySelector('.modal textarea'),
      hasResetPrompt: btns.some(t => t.indexOf('恢复默认提示词') >= 0),
      text: full.slice(0, 400)
    };
  })()`);
  ok(cfgUi.hasModal === true, '配置弹窗已渲染');
  ok(cfgUi.inputs >= 4, 'Key 与地址输入框齐备', cfgUi.inputs + ' 个输入框');
  ok(cfgUi.hasProbe === true, '「测试连接」按钮已渲染');
  ok(/DASHSCOPE_API_KEY/.test(cfgUi.text) && /DEEPSEEK_API_KEY/.test(cfgUi.text), '两个 Key 的环境变量名都有说明');
  ok(/代理/.test(cfgUi.text), '包含代理模式说明');
  ok(cfgUi.hasAIReply === true, '「AI 主观回复」开关已渲染');
  ok(cfgUi.hasPromptBox === true, '提示词编辑框（textarea）已渲染');
  ok(cfgUi.hasResetPrompt === true, '「恢复默认提示词」按钮已渲染');
  await shot('08-settings-probe.png');

  // 真实点击探针：未配置 Key 时应给出可读提示，而不是抛异常
  ok(await clickText('测试连接'), '点击「测试连接」');
  await sleep(2500);
  const probeOut = await dv(`(()=>{
    const m = document.querySelector('.modal');
    const t = m ? m.textContent : '';
    return { failed: /连接失败/.test(t), hinted: /建议/.test(t), noKey: /未填写|未配置/.test(t) };
  })()`);
  ok(probeOut.failed === true, '未配置 Key 时给出「连接失败」而非静默或崩溃');
  ok(probeOut.hinted === true, '失败时给出可执行的排查建议');
  await shot('09-probe-result.png');

  // 勾选「经本地代理」时必须当场告知能否连上 —— 用户曾因这条误导文案勾了代理，
  // 之后每次打开都弹「连不上本地代理」，却不知道要先跑 node server.js。
  {
    const labelOk = await ev(`document.querySelector('.modal').textContent.indexOf('规避 CORS') < 0`);
    ok(labelOk === true, '已移除误导性的「推荐，规避 CORS」文案（实测直连并无 CORS 障碍）');

    const setBase = await ev(`(function(){
      var ins = Array.from(document.querySelectorAll('.modal input'));
      var el = ins.find(function(i){ return i.type !== 'password' && /localhost|127\\.0\\.0\\.1|:8000/.test(i.value); });
      if (!el) return 'NO_INPUT';
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, 'http://127.0.0.1:59999');   // 该端口没有任何服务
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    })()`);
    ok(setBase !== 'NO_INPUT', '把代理地址指向一个空端口', String(setBase));
    await sleep(500);
    const ticked = await ev(`(function(){
      /* 按标签文本定位「代理」复选框 —— 不用"第一个 checkbox"，
         否则前面新增任何复选框都会把它顶掉（曾因 AI 主观回复开关而误点）。 */
      var lbl = Array.from(document.querySelectorAll('.modal label')).find(function(l){ return /server\\.js\\s*代理/.test(l.textContent); });
      var cb = lbl ? lbl.querySelector('input[type=checkbox]') : null;
      if (!cb) return false; cb.click(); return true;
    })()`);
    ok(ticked === true, '勾选「经本地 server.js 代理调用」');
    await sleep(2500);
    const pre = await dv(`(function(){
      var t = (document.querySelector('.modal') || {}).textContent || '';
      return { told: /连不上/.test(t), howto: /node server\\.js/.test(t), fallback: /直连/.test(t) };
    })()`);
    ok(pre.told === true, '★勾选当下就提示「连不上」，不必等保存后才发现');
    ok(pre.howto === true, '提示里给出可执行的解决办法（运行 node server.js）');
    ok(pre.fallback === true, '提示里给出替代路径（取消勾选改用浏览器直连）');
    await shot('09b-proxy-precheck.png');

    // 一键出路：把「勾了代理但没起服务」这个最常见的坑变成一次点击
    const fixBtn = await ev(`(function(){
      var b = Array.from(document.querySelectorAll('.modal button')).find(function(x){ return /改用浏览器直连/.test(x.textContent); });
      if (!b) return 'NO_BTN'; b.click(); return 'ok';
    })()`);
    ok(fixBtn === 'ok', '★失败提示里提供「取消勾选代理，改用浏览器直连并保存」一键出路');
    await sleep(1000);
    const afterFix = await ev(`(function(){
      var s = null; try { s = JSON.parse(localStorage.getItem('zhixin.config.v1') || '{}'); } catch (e) { return { err: String(e) }; }
      return { useProxy: s.useProxy, modalOpen: !!document.querySelector('.modal') };
    })()`);
    ok(afterFix && afterFix.useProxy === false, '点击后代理已取消并保存', afterFix && ('useProxy=' + afterFix.useProxy));
    ok(afterFix && afterFix.modalOpen === false, '保存后弹窗自动关闭');

    // 重新打开弹窗继续后面的自检步骤
    await clickText('Key 配置');
    await sleep(1200);

    console.log('\n【8b】环境自检报告（排查「连接失败」的事实来源）');
    // 先切到 DeepSeek 底座：自检会对目标接口发一次无鉴权 POST，
    // 该接口确定返回 401 且放行跨域，结果稳定可断言（不引入额外噪声）
    const pickedDS = await ev(`(function(){
      var b = Array.from(document.querySelectorAll('.modal button')).find(function(x){ return /DeepSeek（备选）/.test(x.textContent); });
      if (!b) return 'NO_BTN'; b.click(); return 'ok';
    })()`);
    ok(pickedDS === 'ok', '底座切到 DeepSeek（供自检定向探测）');
    await sleep(300);
    const clickedSc = await ev(`(function(){
      var b = Array.from(document.querySelectorAll('.modal button')).find(function(x){ return /环境自检/.test(x.textContent); });
      if (!b) return 'NO_BTN'; b.click(); return 'ok';
    })()`);
    ok(clickedSc === 'ok', '设置面板提供「🩺 环境自检」按钮');
    await sleep(3500);
    /* 精确取「自检报告」那个只读 textarea —— 不能用"第一个 textarea"，
       因为设置面板里还有「AI 主观回复提示词」编辑框，且它在 DOM 中更靠前。 */
    const rep = await ev(`(function(){ var t = document.querySelector('.modal textarea[readonly]'); return t ? t.value : ''; })()`);
    ok(typeof rep === 'string' && rep.length > 80, '点击后输出可复制的自检报告', (rep || '').split('\n')[0] || '空');
    ok(/协议：http:/.test(rep), '报告如实记录页面来源协议（浏览器验收走 http 服务）');
    ok(/localStorage：可用/.test(rep), '报告检查 localStorage 可用性（配置能否保存）');
    ok(/网络层探测/.test(rep), '报告包含网络层探测（区分「网络不通」与「CORS 拦截」的判据）');
    ok(/✅ 可达/.test(rep), '对照站点探测为可达（本机联网正常）');
    ok(/探测接口：https:\/\/api\.deepseek\.com\/v1\/chat\/completions/.test(rep), '★探测地址带上完整路径（不被 origin 截断）');
    ok(/无鉴权 POST[\s\S]*HTTP 401/.test(rep), '★无鉴权 POST 拿到真实状态码 401（链路完全打通，非 Failed to fetch）');
    await shot('09c-selfcheck.png');
  }

  await clickText('关闭');
  await sleep(600);

  console.log('\n【9】填入 Key 后底座自动切换（回归：填了 Key 却仍是规则）');
  // 顶栏 backendLabel 白 chip 已删；底座状态改由「Qwen/DeepSeek/规则」pill 的选中态表达
  const readBasePill = () => ev(`(function(){
    var p = Array.prototype.find.call(document.querySelectorAll('.topbar .pill'), function (x) {
      return /(^|\\s)on(\\s|$)/.test(x.className) && /Qwen|DeepSeek|规则/.test(x.textContent);
    });
    return p ? p.textContent.replace(/\\s+/g, ' ').trim() : '';
  })()`);
  const beforeBadge = await readBasePill();
  await clickText('Key 配置');
  await sleep(1200);
  const typed = await ev(`(function(){
    const inputs = document.querySelectorAll('.modal input');
    const el = inputs[1];                       // [0]=Qwen Key, [1]=DeepSeek Key
    if (!el) return 'NO_INPUT';
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, 'sk-test-bbbbbbbbbbbbbbbbbbbbbbbb');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.value.slice(0, 10);
  })()`);
  ok(typed !== 'NO_INPUT', '在「DeepSeek API Key」框填入 Key', typed + '…');
  await sleep(400);
  ok(await clickText('保存配置'), '点击「保存配置」');
  await sleep(4000);
  const afterBadge = await readBasePill();
  ok(beforeBadge.trim() !== afterBadge.trim(), '顶栏底座 pill 选中态发生变化', beforeBadge.trim() + '  →  ' + afterBadge.trim());
  ok(/DeepSeek/.test(afterBadge), '★底座自动切到 DeepSeek（修复前会一直停在规则兜底）', afterBadge.trim());
  const persisted = await ev(`JSON.parse(localStorage.getItem('zhixin.config.v1')||'{}').modelBase || '?'`);
  ok(persisted === 'deepseek', '配置已持久化到 localStorage', 'modelBase=' + persisted);
  await shot('10-base-switch.png');
  await ev(`localStorage.removeItem('zhixin.config.v1')`);

  console.log('\n【10】一键演示：跟随场景 + 多轮真实语料回放');
  {
    // 读「🎬 演示 SCx（N 轮）」按钮文案（演示进行中会被替换成「演示中…」，此处只取静止态）
    const readDemoBtn = () => ev(`(function(){
      var list = Array.from(document.querySelectorAll('.topbar .pill'));
      var b = list.find(function(x){ return x.textContent.indexOf('演示 ') >= 0 || x.textContent.indexOf('演示中') >= 0; });
      return b ? b.textContent.replace(/\\s+/g, ' ').trim() : '';
    })()`);

    const btn1 = await readDemoBtn();
    ok(/SC1/.test(btn1) && /4 轮/.test(btn1), '演示按钮显示当前场景与演示轮数', btn1);

    ok(await clickText('SC3'), '手动切到 SC3 物流停滞');
    await sleep(1300);
    const btn3 = await readDemoBtn();
    ok(/SC3/.test(btn3) && /4 轮/.test(btn3), '★演示按钮跟随手动选择的场景（不再固定 SC1）', btn3);

    // 场景下拉已删（与场景 pill 组重复）；场景入口收敛为「演示场景 pill 组 + 演示按钮」
    const scenePills = await dv(`Array.prototype.filter.call(document.querySelectorAll('.topbar .pill'), function (x) { return /^SC\\d/.test(x.textContent.trim()); }).length`);
    ok(scenePills === 7, '顶栏场景 pill 含全部 7 个场景', scenePills + ' 个');
    ok((await dv(`document.querySelectorAll('.topbar select').length`)) === 0, '顶栏不再有重复的场景下拉');

    ok(await clickText('演示 SC3'), '点击「🎬 演示 SC3」');
    let demoDone = false, w = 0;
    /* 录屏要求：顾客的话要「逐字打进输入框」再发送，而不是瞬间出现。
       演示进行中持续采样输入框长度，只要出现非空值即证明有打字过程。 */
    const partialLens = [];
    while (!demoDone && w < 60000) {
      await sleep(400); w += 400;
      const ta = await ev(`(function(){ var t=document.querySelector('textarea'); return t ? t.value.length : -1; })()`);
      if (ta > 0) partialLens.push(ta);
      if (/演示 SC3/.test(await readDemoBtn())) demoDone = true;
    }
    ok(demoDone, '演示跑完并自动复位', Math.round(w / 1000) + 's');
    ok(partialLens.length > 0, '顾客输入框出现逐字打字过程（录屏关键）',
      '采样到 ' + partialLens.length + ' 次非空输入，长度 ' + (partialLens.length ? Math.min.apply(null, partialLens) + '→' + Math.max.apply(null, partialLens) : '—'));

    // 演示终点在主管看板，切回顾客端核对「多轮真实语料」是否逐轮上屏
    await clickText('顾客端');
    await sleep(1200);
    const demoCust = await dv(`({
      bubbles: Array.from(document.querySelectorAll('.bubble')).map(function(b){ return b.textContent.replace(/\\s+/g,'').trim(); }),
      overflow: document.body.scrollWidth > window.innerWidth + 2
    })`);
    const joined = demoCust.bubbles.join(' | ');
    ok(demoCust.bubbles.length >= 4, '演示产生了多轮顾客消息（非单条）', '气泡数=' + demoCust.bubbles.length);
    // 第 2、3 轮是种子消息之外的语料 —— 只回放一句的旧实现不可能出现
    ok(/等你们核实又要好几天/.test(joined), '★第 2 轮真实语料已回放（旧实现只发一句，做不到）');
    ok(/最晚后天必须给我说法/.test(joined), '★第 3 轮真实语料已回放');
    ok(!demoCust.overflow, '演示后页面无横向溢出');
    await shot('10-demo-scene3.png');
  }

  console.log('\n【11】运行时错误');
  // 两处是测试**故意**制造的失败，不算缺陷：
  //   · 步骤 9 填无效 Key → 上游 401
  //   · 步骤 8 把代理指向 127.0.0.1:59999（空端口）→ 连接被拒
  const intentional = errors.filter(e => /401|ERR_CONNECTION_REFUSED/.test(e)).length;
  if (intentional) console.log('     （预期内 ' + intentional + ' 条：步骤 9 故意用无效 Key / 步骤 8 故意指向空端口）');
  const realErrors = errors.filter(e => !/401|ERR_CONNECTION_REFUSED/.test(e));
  ok(realErrors.length === 0, '无 console.error / 未捕获异常（已排除故意触发的 401）', realErrors.slice(0, 3).join(' | ') || '0 条');
  if (warns.length) console.log('     （非致命警告 ' + warns.length + ' 条，如 CDN 开发模式提示）');

  console.log('\n' + '='.repeat(52));
  console.log(fail === 0 ? '  ✅ 浏览器验收通过（' + pass + ' 项）' : '  ❌ 浏览器验收失败 ' + fail + ' 项 / 共 ' + (pass + fail) + ' 项');
  console.log('  截图输出：' + OUTDIR);
  console.log('='.repeat(52) + '\n');

  ws.close();
  shutdown();
  await sleep(1500);
  const cleaned = await removeProfile();
  console.log('  临时浏览器目录已清理：' + (cleaned ? '是' : '否（可手动删除 ' + PROFILE + '）'));
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL: ' + e.message); process.exit(2); });
