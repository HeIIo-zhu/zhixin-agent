#!/usr/bin/env node
/**
 * 验证 Token 成本按「当前生效底座」取价，并接入真实 usage 计量。
 *   node tools/verify-cost-by-backend.js
 */
'use strict';
const fs = require('fs'), vm = require('vm'), http = require('http'), path = require('path'), { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const engine = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].find(b => b[1].trim() === '')[2];

let pass = 0, fail = 0;
const ok = (c, l, e) => { c ? (pass++, console.log('  ✓ ' + l + (e ? '  → ' + e : ''))) : (fail++, console.log('  ✗ ' + l + (e ? '  → ' + e : ''))); };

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

// 假上游：返回固定 usage，便于验证计量累加
const up = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c);
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      usage: { prompt_tokens: 1200, completion_tokens: 340 },
      choices: [{ message: { content: '{"emotion":{"label":"愤怒","level":"高"},"intent":{"label":"申请退款"},"risks":[],"core_issue":"x"}' } }]
    }));
  });
});

up.listen(0, async () => {
  const upPort = up.address().port;
  const proxy = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: '8251', DEEPSEEK_API_KEY: 'sk-fake', DASHSCOPE_API_KEY: '', DEEPSEEK_BASE: `http://127.0.0.1:${upPort}/v1` })
  });
  await new Promise(r => setTimeout(r, 1200));

  console.log('\n【1】价格表按底座区分');
  ok(!!ZX.PRICING.qwen && !!ZX.PRICING.deepseek && !!ZX.PRICING.rules, '三种底座各有独立价格表');
  ok(ZX.PRICING.deepseek.p1.inPrice !== ZX.PRICING.qwen.p1.inPrice, 'DeepSeek 与 Qwen 单价不同',
    `ds=${ZX.PRICING.deepseek.p1.inPrice} vs qwen=${ZX.PRICING.qwen.p1.inPrice}`);
  ok(ZX.PRICING.deepseek.p1.model.indexOf('deepseek') >= 0, 'DeepSeek 模型名不再是 qwen',
    ZX.PRICING.deepseek.p1.model);
  ok(ZX.PRICING.qwen.p2.model.indexOf('qwen') >= 0, 'Qwen 档模型名正确', ZX.PRICING.qwen.p2.model);

  console.log('\n【2】切换底座 → 成本自动换算');
  ZX.setConfig({ useProxy: true, proxyBase: 'http://127.0.0.1:8251', modelBase: 'qwen', qwenKey: '', deepseekKey: '' });
  await ZX.checkProxy();
  ok(ZX.activeBackend() === 'deepseek', '只有 DeepSeek Key → 生效底座 DeepSeek');
  const cDS = ZX.costReport();
  ok(cDS.backend === 'deepseek', '成本表跟随底座 → deepseek', 'backend=' + cDS.backend);
  ok(/DeepSeek/.test(cDS.pricingLabel), '标签显示为 DeepSeek', cDS.pricingLabel);

  ZX.setConfig({ modelBase: 'rules' });
  const cR = ZX.costReport();
  ok(cR.backend === 'rules', '选规则 → 成本表跟随 → rules');
  ok(cR.p1.perSession === 0, '规则引擎成本为 0（无 API 调用）', '$' + cR.p1.perSession);

  console.log('\n【3】两底座成本差异是真实存在的（不是同一个数）');
  ZX.setConfig({ modelBase: 'deepseek' });
  const ds = ZX.costReport();
  ZX.setConfig({ useProxy: false, qwenKey: 'sk-x', modelBase: 'qwen' });
  const qw = ZX.costReport();
  ok(qw.backend === 'qwen', '切到 Qwen → 成本表跟随');
  ok(Math.abs(ds.p2.perSession - qw.p2.perSession) > 1e-6, '两底座单会话成本不同',
    `DS $${ds.p2.perSession.toFixed(6)} vs QW $${qw.p2.perSession.toFixed(6)}`);
  const ratio = qw.p2.perSession / ds.p2.perSession;
  // 官方定价：deepseek-chat $0.14 / $0.28 每百万 token，qwen-max $0.345 / $1.377 —— 即 DeepSeek 反而更便宜
  ok(ratio > 2 && ratio < 6, 'qwen-max 明显贵于 deepseek-chat（符合官方定价）', ratio.toFixed(2) + ' 倍');
  // 单位守卫：两个底座的单会话成本都必须 < $0.01，否则说明单价口径错位（历史缺陷：放大 1000 倍）
  ok(ds.p2.perSession < 0.01 && qw.p2.perSession < 0.01, '单会话成本量级合理（单位未错位）',
    `DS $${ds.p2.perSession.toFixed(6)} vs QW $${qw.p2.perSession.toFixed(6)}`);

  console.log('\n【4】真实 usage 计量');
  ZX.setConfig({ useProxy: true, proxyBase: 'http://127.0.0.1:8251', modelBase: 'deepseek' });
  await ZX.checkProxy();
  ZX.resetUsage();
  ok(ZX.actualSpend().calls === 0, '初始调用数为 0');
  await ZX.analyze('你们太过分了，我要退款', {});
  await ZX.analyze('这也太坑了吧', {});
  const sp = ZX.actualSpend();
  ok(sp.calls === 2, '累加 2 次真实调用', 'calls=' + sp.calls);
  ok(sp.promptTokens === 2400 && sp.completionTokens === 680, 'token 累加正确',
    `in=${sp.promptTokens} out=${sp.completionTokens}`);
  ok(sp.backend === 'deepseek', '按 deepseek 计价底座折算', sp.backend);
  const expectUsd = 2400 / 1e6 * ZX.PRICING.deepseek.p1.inPrice + 680 / 1e6 * ZX.PRICING.deepseek.p1.outPrice;
  ok(Math.abs(sp.usd - expectUsd) < 1e-9, '花费按 DeepSeek 单价计算（非 Qwen）',
    `$${sp.usd.toFixed(6)} 期望 $${expectUsd.toFixed(6)}`);
  const wrongUsd = 2400 / 1e6 * ZX.PRICING.qwen.p1.inPrice + 680 / 1e6 * ZX.PRICING.qwen.p1.outPrice;
  ok(Math.abs(sp.usd - wrongUsd) > 1e-9, '若仍按 Qwen 计价会得出不同结果（证明确实切换了）',
    `Qwen 算法 $${wrongUsd.toFixed(6)}`);

  const rep = ZX.costReport();
  ok(rep.actual.calls === 2, '成本报告内嵌实测数据', 'calls=' + rep.actual.calls);

  proxy.kill(); up.close();
  console.log('\n' + (fail ? `❌ ${fail} 项失败 / 共 ${pass + fail} 项` : `✅ 全部通过：${pass} 项`));
  process.exit(fail ? 1 : 0);
});