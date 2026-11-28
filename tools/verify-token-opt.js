#!/usr/bin/env node
/**
 * 验证 Token 优化：语义缓存、P1 快速通道、prompt 精简。
 *   node tools/verify-token-opt.js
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

console.log('\n【1】Prompt 体积');
{
  const len = ZX.SYS_PROMPT.length;
  ok(len < 800, 'SYS_PROMPT 已压缩', len + ' 字符 ≈ ' + Math.round(len / 1.6) + ' token');
  ok(!/没有则空字符串/.test(ZX.SYS_PROMPT), '去掉了逐字段的冗长空值说明');
  ok(/12类/.test(ZX.SYS_PROMPT), '保留 12 类枚举（必要信息不能删）');
}

console.log('\n【2】寒暄类 P1 快速通道（零 API 调用）');
{
  ok(ZX.isTrivial('你好'), '识别「你好」');
  ok(ZX.isTrivial('在吗？'), '识别「在吗？」');
  ok(ZX.isTrivial('谢谢'), '识别「谢谢」');
  ok(!ZX.isTrivial('我要退款，你们太过分了'), '实质诉求不进快速通道');
  ok(!ZX.isTrivial('你好我要退款'), '含实质内容不进快速通道');
}

console.log('\n【3】缓存归一化（近似问法能命中）');
{
  const a = ZX.normalizeForCache('你好，我想问一下');
  const b = ZX.normalizeForCache('你好我想问一下！！');
  ok(a === b, '标点/空白差异被抹平');
  ok(ZX.normalizeForCache('怎的么样') === ZX.normalizeForCache('怎么样'), '口语等价归一（怎的么样→怎么样）');
  ok(ZX.normalizeForCache('怎么样了') === ZX.normalizeForCache('怎么样'), '语气词归一（了→无）');
  ok(ZX.normalizeForCache('ABC') === ZX.normalizeForCache('abc'), '大小写归一');
}

console.log('\n【4】上下文参与 cacheKey（避免跨顾客串味）');
{
  const k1 = ZX.cacheKey('我要退款', { customerId: 'C1001', stats: { refundCount: 2, ticketCount: 2, sessionCount: 1 } });
  const k2 = ZX.cacheKey('我要退款', { customerId: 'C1002', stats: { refundCount: 0, ticketCount: 0, sessionCount: 0 } });
  ok(k1 !== k2, '不同顾客/不同统计 → 不同缓存键');
  ok(ZX.cacheKey('x', { customerId: 'C1', stats: {} }) === ZX.cacheKey('x', { customerId: 'C1', stats: {} }), '相同上下文 → 相同键');
}

console.log('\n【5】语义缓存真实拦截 API 调用');
let callCount = 0;
const up = http.createServer((req, res) => {
  callCount++;
  let b = ''; req.on('data', c => b += c);
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      usage: { prompt_tokens: 800, completion_tokens: 200 },
      choices: [{ message: { content: JSON.stringify({
        emotion: { label: '不满', level: '中', confidence: 0.9 },
        emotion_tones: [{ label: '不满', score: 0.9 }, { label: '催促', score: 0.6 }],
        intent: { label: '查物流', confidence: 0.9 },
        core_issue: '物流停滞', risks: [], empathy: '抱歉', suggestion: '已为您催办'
      }) } }]
    }));
  });
});

up.listen(0, async () => {
  const upPort = up.address().port;
  const proxy = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: '8281', DEEPSEEK_API_KEY: 'sk-fake', DEEPSEEK_BASE: `http://127.0.0.1:${upPort}/v1` })
  });
  await new Promise(r => setTimeout(r, 1200));

  ZX.setConfig({ useProxy: true, proxyBase: 'http://127.0.0.1:8281', modelBase: 'qwen', qwenKey: '', deepseekKey: '' });
  await ZX.checkProxy();
  ok(ZX.activeBackend() === 'deepseek', '生效底座 DeepSeek');

  const CX = { customerId: 'C1', order: null, stats: { refundCount: 1, ticketCount: 1, sessionCount: 1 }, customer: {} };

  // 寒暄类：不该打到上游
  const before0 = callCount;
  await ZX.analyze('你好', CX);
  await ZX.analyze('谢谢', CX);
  ok(callCount === before0, '★寒暄类完全未触发 API 调用', '上游请求数=' + (callCount - before0));

  // 实质消息第一次 → 真实调用
  const before1 = callCount;
  const a1 = await ZX.analyze('我的快递卡在昆明三四天了', CX);
  ok(callCount === before1 + 1, '首次实质请求打到上游');
  ok(!a1.cached, '首次结果标记为非缓存');

  // 完全相同 → 命中
  const before2 = callCount;
  const a2 = await ZX.analyze('我的快递卡在昆明三四天了', CX);
  ok(callCount === before2, '★完全相同请求未触发 API 调用（缓存命中）');
  ok(a2.cached === true, '结果标记 cached=true');
  ok(a2.backendLabel.indexOf('语义缓存') >= 0, '标签标明缓存命中', a2.backendLabel);
  ok(a2.core_issue === a1.core_issue, '缓存内容与首次一致');

  // 近似写法 → 仍命中
  const before3 = callCount;
  const a3 = await ZX.analyze('我的快递卡在昆明三四天了！！', CX);
  ok(callCount === before3, '★近似写法（加标点）也命中缓存');
  ok(a3.cached === true, '近似写法标记缓存命中');

  // 换顾客 → 不命中
  const before4 = callCount;
  await ZX.analyze('我的快递卡在昆明三四天了', { customerId: 'C2', order: null, stats: {}, customer: {} });
  ok(callCount === before4 + 1, '换顾客后重新调用（不串味）');

  console.log('\n【6】节约统计可见');
  const rep = ZX.costReport();
  ok(rep.opt && typeof rep.opt.hitRate === 'number', '成本报告含命中率', (rep.opt.hitRate * 100).toFixed(1) + '%');
  ok(rep.opt.hits >= 2, '累计命中次数', String(rep.opt.hits));
  ok(rep.opt.trivialSkips >= 2, '累计寒暄跳过次数', String(rep.opt.trivialSkips));
  ok(rep.opt.savedTokens > 0, '累计省下 token', String(rep.opt.savedTokens));
  ok(rep.opt.totalRequests === rep.opt.hits + rep.opt.misses + rep.opt.trivialSkips, '请求数守恒',
    rep.opt.totalRequests + '=' + rep.opt.hits + '+' + rep.opt.misses + '+' + rep.opt.trivialSkips);

  // 清缓存后可再调用
  ZX.cacheClear();
  const before5 = callCount;
  await ZX.analyze('我的快递卡在昆明三四天了', CX);
  ok(callCount === before5 + 1, '清缓存后重新请求上游');

  proxy.kill(); up.close();
  console.log('\n' + (fail ? `❌ ${fail} 项失败 / 共 ${pass + fail} 项` : `✅ 全部通过：${pass} 项`));
  process.exit(fail ? 1 : 0);
});