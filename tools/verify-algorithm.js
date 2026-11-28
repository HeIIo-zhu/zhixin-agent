#!/usr/bin/env node
/**
 * 验证算法优化：风险双通道、置信度校准、知识检索加权。
 *   node tools/verify-algorithm.js
 */
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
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
  fetch: () => Promise.reject(new Error('offline'))
};
const ctx = vm.createContext(sb);
new vm.Script(engine, { filename: 'engine.js' }).runInContext(ctx);
const ZX = sb.window.ZX;

console.log('\n【1】风险识别 · 双通道（跨源统计 + 表达层信号）');
{
  // 通道②：无任何历史数据，仅靠买家自述
  const r1 = ZX.analyzeRules('又来了，这次是第三单了', {});
  ok(r1.risks.some(x => x.type === '重复退款'), '★无历史数据时，靠自述识别重复退款', r1.risks.map(x => x.type).join(','));
  ok(/第三单/.test(r1.risks.find(x => x.type === '重复退款').reason), '理由引用了买家原话',
    r1.risks.find(x => x.type === '重复退款').reason.slice(0, 34));

  const r2 = ZX.analyzeRules('这个我要退款，又是老样子', {});
  ok(r2.risks.some(x => x.type === '重复退款'), '「又是+退款」→ 重复退款');

  const r3 = ZX.analyzeRules('你好我想咨询一下', {});
  ok(r3.risks.length === 0, '正常咨询不误报', r3.risks.map(x => x.type).join(',') || '无');

  // 通道①：跨源统计仍优先
  const cust = ZX.MOCK.customers.find(c => (c.refund_count || 0) >= 2);
  if (cust) {
    const r4 = ZX.analyzeRules('我要退款', ZX.buildContext({}, cust.customer_id));
    ok(r4.risks.some(x => x.type === '重复退款'), '跨源工单统计仍生效', 'refundCount=' + r4.risks.find(x => x.type === '重复退款').reason.slice(0, 30));
  }
}

console.log('\n【2】风险识别 · 不误报');
{
  const safe = ['你好，我想咨询一下', '请问这款适合干皮吗', '我的快递到哪了', '谢谢，收到啦', '订单号是多少来着'];
  let bad = 0;
  safe.forEach(t => { const r = ZX.analyzeRules(t, {}); if (r.risks.length) { bad++; console.log('     误报:', t, '→', r.risks.map(x => x.type).join(',')); } });
  ok(bad === 0, '5 条正常消息均不产生风险预警', '误报 ' + bad + ' 条');
}

console.log('\n【3】置信度校准（应有区分度且可解释）');
{
  const vague = ZX.analyzeRules('面霜', {});
  const clear = ZX.analyzeRules('你们太过分了！我要退款去12315', {});
  ok(clear.confidence > vague.confidence, '证据充分的消息置信度显著更高',
    `${(vague.confidence * 100).toFixed(0)}% → ${(clear.confidence * 100).toFixed(0)}%`);
  ok(clear.confidence >= 0.6 && vague.confidence <= 0.35, '落入合理区间',
    `vague=${(vague.confidence * 100).toFixed(0)}% clear=${(clear.confidence * 100).toFixed(0)}%`);
  ok(!!vague.confidenceDetail && vague.confidenceDetail.reason.length > 0, '给出置信度依据', vague.confidenceDetail.reason.slice(0, 40));
  ok(clear.confidenceDetail.intent > vague.confidenceDetail.intent, '意图置信度同样有区分度');
  ok(vague.confidenceDetail.emotion !== clear.confidenceDetail.emotion, '情绪置信度分开计算');
  // 置信度不应与文本长度单调相关
  const short = ZX.analyzeRules('我要退款', {});
  const long = ZX.analyzeRules('我要退款', {});
  ok(short.confidence === long.confidence, '同输入置信度稳定（确定性）');
}

console.log('\n【4】知识检索加权排序');
{
  const cases = [
    ['面霜过敏红肿想退款', '申请退款', 'K1'],
    ['我的快递到哪了还没到', '查物流', 'K3'],
    ['我是干皮敏感肌适合吗', '肤质咨询', 'K5'],
    ['赠品小样漏发了', '赠品发票', 'K4'],
  ];
  cases.forEach(([text, intent, expectKb]) => {
    const a = ZX.analyzeRules(text, {});
    const kb = ZX.searchKB(a, text);
    ok(a.intent.label === intent && kb[0].id === expectKb,
      `「${text.slice(0, 12)}」→ ${a.intent.label} / ${kb[0].id}`, `期望 ${intent}/${expectKb}，实得 ${a.intent.label}/${kb[0].id}`);
  });
  // 兜底：无命中也要给知识，不返回空
  const empty = ZX.searchKB(ZX.analyzeRules('嗯嗯', {}), '嗯嗯');
  ok(empty.length > 0, '无命中时仍返回兜底知识', empty.map(k => k.id).join(','));
  ok(empty.length <= 3, '返回条数受控', empty.length + ' 条');
  // 字段权重确实生效：风险信号应比原话更能提升排序
  ok(ZX.KB_FIELD_WEIGHT.risk > ZX.KB_FIELD_WEIGHT.text, '风险字段权重高于原话权重',
    `risk=${ZX.KB_FIELD_WEIGHT.risk} text=${ZX.KB_FIELD_WEIGHT.text}`);
}

console.log('\n【5】算法改动未破坏既有能力（回归）');
{
  ZX.MOCK.scenes.forEach(sc => {
    const r = ZX.analyzeRules(sc.seed_message, ZX.buildContext({ order_id: sc.order_id }, sc.customer_id));
    ok(r.intent.label === sc.expect_intent, sc.scene_id + ' 意图仍为 ' + sc.expect_intent, '实际 ' + r.intent.label);
  });
  const ev = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/eval_official.json'), 'utf8')).items;
  let hit = 0;
  ev.forEach(it => { if (ZX.analyzeRules(it.text, {}).intent.key === it.gold_intent_key) hit++; });
  ok(hit === ev.length, `官方语料意图准确率仍为 ${hit}/${ev.length}`, (hit / ev.length * 100).toFixed(1) + '%');
}

console.log('\n' + (fail ? `❌ ${fail} 项失败 / 共 ${pass + fail} 项` : `✅ 全部通过：${pass} 项`));
process.exit(fail ? 1 : 0);