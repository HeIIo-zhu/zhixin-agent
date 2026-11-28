#!/usr/bin/env node
/**
 * 开发诊断脚本：把官方语料逐条喂给引擎，打印判定结果与差距。
 * 仅用于改造规则引擎时定位问题，不参与交付验收。
 *   node tools/diagnose.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const blocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
const engineBlock = blocks.find(b => b[1].trim() === '');

const ctx2d = {
  fillStyle: '', strokeStyle: '', font: '', lineWidth: 1,
  fillRect() {}, strokeRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {},
  moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {}, fillText() {},
  createRadialGradient() { return { addColorStop() {} }; }
};
const fakeCanvas = { width: 0, height: 0, getContext() { return ctx2d; }, toDataURL() { return 'data:image/png;base64,P'; } };
const sandbox = {
  console, setTimeout, clearTimeout, Date, Math, JSON, Promise, Object, Array, String, Number, RegExp, Error, isNaN, parseInt, parseFloat,
  window: { addEventListener() {} },
  localStorage: { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = v; } },
  document: { getElementById: () => null, createElement: () => fakeCanvas },
  fetch: () => Promise.reject(new Error('offline'))
};
const ctx = vm.createContext(sandbox);
new vm.Script(engineBlock[2], { filename: 'engine.js' }).runInContext(ctx);
const ZX = sandbox.window.ZX;

console.log('=== 场景判定 ===');
ZX.MOCK.scenes.forEach(s => {
  const stats = ZX.customerStats(s.customer_id);
  const r = ZX.analyzeRules(s.seed_message, { stats });
  const gotRisk = r.risks.map(x => x.type);
  const intentHit = r.intent.label === s.expect_intent;
  const riskHit = (s.expect_risk || []).every(t => gotRisk.includes(t));
  console.log('%s %s  intent %s(%s)  risk %s(%s)',
    intentHit && riskHit ? '✓' : '✗', s.scene_id,
    r.intent.label, s.expect_intent,
    gotRisk.join(',') || '无', (s.expect_risk || []).join(','));
  console.log('    %s', s.seed_message.slice(0, 54));
  console.log('    emo=%s/%s stats=%s', r.emotion.label, r.emotion.level, JSON.stringify(stats));
});

console.log('\n=== 意图词典覆盖诊断（官方买家消息抽样） ===');
const evalItems = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/eval_official.json'), 'utf8')).items;
let hit = 0;
const miss = {};
evalItems.forEach(it => {
  const r = ZX.analyzeRules(it.text, {});
  if (r.intent.key === it.gold_intent_key) hit++;
  else miss[it.gold_intent] = (miss[it.gold_intent] || 0) + 1;
});
console.log('意图命中 %d/%d = %s%%', hit, evalItems.length, (hit / evalItems.length * 100).toFixed(1));
console.log('未命中按金标分布:', JSON.stringify(miss));
console.log('\n未命中样例：');
evalItems.filter(it => ZX.analyzeRules(it.text, {}).intent.key !== it.gold_intent_key)
  .slice(0, 18)
  .forEach(it => {
    const r = ZX.analyzeRules(it.text, {});
    console.log('  gold=%-6s got=%-6s | %s', it.gold_intent, r.intent.label, it.text.slice(0, 46));
  });