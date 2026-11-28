#!/usr/bin/env node
/**
 * 验证「填入 DeepSeek Key 后是否真正切到 DeepSeek」。
 * 用假 OpenAI 服务器模拟 DeepSeek 端点，验证浏览器→代理→上游整条链路。
 *   node tools/verify-backend-switch.js
 */
'use strict';
const fs = require('fs'), vm = require('vm'), http = require('http'), path = require('path');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const blocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
const engine = blocks.find(b => b[1].trim() === '')[2];

let pass = 0, fail = 0;
const ok = (c, l, e) => { c ? (pass++, console.log('  ✓ ' + l + (e ? '  → ' + e : ''))) : (fail++, console.log('  ✗ ' + l + (e ? '  → ' + e : ''))); };

// ---- 假 DeepSeek：校验是否真的带了 DeepSeek 的模型名与 Key ----
let seen = null;
const fakeUpstream = http.createServer((req, res) => {
  let b = '';
  req.on('data', c => b += c);
  req.on('end', () => {
    let p = {}; try { p = JSON.parse(b || '{}'); } catch (e) {}
    seen = { model: p.model, auth: req.headers.authorization || '', msg: p.messages };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: '{"emotion":{"label":"愤怒","level":"高"},"intent":{"label":"申请退款"},"risks":[],"core_issue":"假上游返回"}' } }]
    }));
  });
});

fakeUpstream.listen(0, async () => {
  const upPort = fakeUpstream.address().port;

  // ---- 起代理，注入假 DeepSeek 上游 ----
  const proxy = require('child_process').spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: '8231',
      DEEPSEEK_API_KEY: 'sk-fake-deepseek-key',
      DASHSCOPE_API_KEY: '',
      DEEPSEEK_BASE: `http://127.0.0.1:${upPort}/v1`
    })
  });
  await new Promise(r => setTimeout(r, 1200));

  // ---- 加载引擎，模拟前端 ----
  const fakeCanvas = { width: 0, height: 0, getContext: () => ({ fillRect(){}, beginPath(){}, arc(){}, fill(){}, stroke(){}, moveTo(){}, lineTo(){}, closePath(){}, fillText(){}, createRadialGradient:()=>({addColorStop(){}}) }), toDataURL: () => 'x' };
  const sb = {
    console, setTimeout, clearTimeout, Date, Math, JSON, Promise, Object, Array, String, Number, RegExp, Error, isNaN, parseInt, parseFloat,
    window: { addEventListener() {} },
    localStorage: { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = v; } },
    document: { getElementById: () => null, createElement: () => fakeCanvas },
    fetch: globalThis.fetch
  };
  const ctx = vm.createContext(sb);
  new vm.Script(engine, { filename: 'engine.js' }).runInContext(ctx);
  const ZX = sb.window.ZX;

  console.log('\n【1】代理健康检查应识别出 DeepSeek');
  const h = await (await fetch('http://127.0.0.1:8231/api/health')).json();
  ok(h.upstream.deepseek === true, '代理报告已配置 DeepSeek', JSON.stringify(h.upstream));
  ok(h.upstream.qwen === false, '代理报告未配置 Qwen');

  console.log('\n【2】前端只填 DeepSeek Key → 应自动切底座');
  ZX.setConfig({ deepseekKey: 'sk-fake-deepseek-key', useProxy: true, modelBase: 'qwen', proxyBase: 'http://127.0.0.1:8231' });
  // 真实前端在挂载时会调用 checkProxy；这里显式模拟一次，验证探测后的纠正
  const ps = await ZX.checkProxy();
  ok(ps.deepseek === true && ps.qwen === false, '代理探测到 DeepSeek 可用', JSON.stringify(ps));
  const back = ZX.activeBackend();
  ok(back === 'deepseek', '选了 Qwen 但只有 DeepSeek Key → 生效底座为 DeepSeek', '实际=' + back);

  console.log('\n【3】真实走一次分析（应打到 DeepSeek 上游）');
  const a = await ZX.analyze('你们也太过分了，我要退款', {});
  ok(seen !== null, '请求确实到达上游');
  ok(seen && seen.model === 'deepseek-chat', '使用了 DeepSeek 模型名', seen && seen.model);
  ok(seen && seen.auth.indexOf('Bearer') === 0, '带上了 Authorization 头');
  ok(a.backend === 'deepseek', '分析结果标记底座为 deepseek', 'backend=' + a.backend);
  ok(a.degraded !== true, '未发生降级', 'degraded=' + a.degraded);

  console.log('\n【4】探针应报告成功');
  const pr = await ZX.probeLLM({ useProxy: true, proxyBase: 'http://127.0.0.1:8231', modelBase: 'deepseek', deepseekKey: '', qwenKey: '' });
  ok(!!pr, '探针返回结果', JSON.stringify(pr).slice(0, 160));

  console.log('\n【5】显式选「规则」应被尊重');
  ZX.setConfig({ modelBase: 'rules' });
  ok(ZX.activeBackend() === 'rules', '显式选择规则 → 生效底座为规则');

  console.log('\n【6】直连模式（不走代理）：只填 DeepSeek Key 也应生效');
  ZX.setConfig({ useProxy: false, deepseekKey: 'sk-fake-deepseek-key', qwenKey: '', modelBase: 'qwen' });
  ok(ZX.getConfig().modelBase === 'deepseek', '直连：只填 DeepSeek Key → 底座自动纠正为 DeepSeek',
    'modelBase=' + ZX.getConfig().modelBase);
  ok(ZX.activeBackend() === 'deepseek', '直连：生效底座为 DeepSeek', '实际=' + ZX.activeBackend());

  console.log('\n【7】直连真实调用（绕过代理，直打上游）');
  ZX.setConfig({ useProxy: false, deepseekBase: `http://127.0.0.1:${upPort}/v1` });
  seen = null;
  const a2 = await ZX.analyze('我要退款，太过分了', {});
  ok(seen !== null && seen.model === 'deepseek-chat', '直连请求打到 DeepSeek 模型', seen && seen.model);
  ok(a2.backend === 'deepseek', '直连分析结果标记 deepseek', 'backend=' + a2.backend);

  console.log('\n【8】上游 401 时应降级但保留错误原因（可排查）');
  const broken = http.createServer((req, res) => { res.writeHead(401); res.end('{"error":"invalid api key"}'); });
  await new Promise(r => broken.listen(0, r));
  ZX.setConfig({ useProxy: false, deepseekBase: `http://127.0.0.1:${broken.address().port}/v1` });
  const a3 = await ZX.analyze('测试', {});
  ok(a3.backend === 'rules-fallback', '失败时降级为规则兜底', 'backend=' + a3.backend);
  ok(!!a3.error && /401/.test(a3.error), '降级结果保留可排查的错误原因', String(a3.error).slice(0, 60));
  broken.close();

  proxy.kill();
  fakeUpstream.close();
  console.log('\n' + (fail ? `❌ ${fail} 项失败 / 共 ${pass + fail} 项` : `✅ 全部通过：${pass} 项`));
  process.exit(fail ? 1 : 0);
});