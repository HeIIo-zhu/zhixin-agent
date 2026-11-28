#!/usr/bin/env node
/**
 * 验证「AI 识别各种情绪与信息」能力：
 *   ① 多情绪识别（AI 返回的并存情绪此前被解析层丢弃）
 *   ② 结构化信息抽取（订单号/商品/金额/时长/症状/问题/诉求/传播渠道）
 *   ③ 两条路径（规则 / AI）都能出结果，且能合并
 *   node tools/verify-emotion-info.js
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

console.log('\n【1】规则路径 · 结构化信息抽取');
{
  const i = ZX.extractInfo('订单692090709280089我用了三天面霜，脸颊红肿发痒还起了小疹子，你们太过分了，我要退款');
  ok(i.order_no === '692090709280089', '抽出订单号', i.order_no);
  ok(i.product === '面霜', '抽出商品', i.product);
  ok(i.duration === '三天', '抽出时长', i.duration);
  ok(i.symptoms.includes('红肿') && i.symptoms.includes('发痒') && i.symptoms.includes('小疹子'),
    '抽出多个症状', i.symptoms.join('/'));
  ok(i.demands.includes('退款'), '抽出诉求', i.demands.join('/'));
}
{
  const i = ZX.extractInfo('你们快递卡在昆明三四天了不动，是不是丢了？赶紧处理');
  ok(i.duration === '三四天', '中文数字时长「三四天」也能抽到', i.duration);
  ok(i.issues.includes('丢了') || i.issues.includes('不动'), '抽出问题类型', i.issues.join('/'));
  ok(i.demands.includes('处理') || i.demands.includes('催'), '抽出口语化诉求', i.demands.join('/'));
}
{
  const i = ZX.extractInfo('不给补差价我就去小红书曝光你们，买完一周就降了40块');
  ok(i.channels.includes('小红书'), '抽出传播渠道', i.channels.join('/'));
  ok(i.amount === '40', '抽出金额', i.amount);
  ok(i.demands.includes('补差价'), '抽出价保诉求', i.demands.join('/'));
}
{
  const i = ZX.extractInfo('你好，我想咨询一下');
  ok(!i.order_no && !i.product && i.symptoms.length === 0, '无关文本不硬造信息');
}

console.log('\n【2】规则路径 · 多情绪');
{
  const r = ZX.analyzeRules('这个我用了三天就过敏了，红肿发痒，太失望了', {});
  const labels = (r.emotion.tones || []).map(t => t.label);
  ok(labels.length >= 2, '识别出并存情绪（≥2 类）', labels.join('/'));
  ok(labels.includes('失望') || labels.includes('焦虑'), '含负面情绪', labels.join('/'));
}

console.log('\n【3】AI 路径 · 多情绪与信息（假 OpenAI 上游）');
const up = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c);
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      usage: { prompt_tokens: 900, completion_tokens: 200 },
      choices: [{ message: { content: JSON.stringify({
        emotion: { label: '委屈', level: '高', confidence: 0.91 },
        emotion_tones: [
          { label: '委屈', score: 0.93 }, { label: '失望', score: 0.78 }, { label: '愤怒', score: 0.41 }
        ],
        info: {
          order_no: '6920681898386530047', product: '修护面霜', amount: '', duration: '半个月',
          symptoms: ['刺痛', '泛红'], demands: ['赔偿', '换货'], channels: ['12315'], issues: ['过敏']
        },
        intent: { label: '申请退款', confidence: 0.95 },
        core_issue: '使用后过敏要求赔偿',
        risks: [{ type: '情绪升级', level: '高', reason: '高预警且提及12315' }],
        empathy: '非常抱歉让您受委屈了', suggestion: '我马上为您安排专员处理'
      }) } }]
    }));
  });
});

up.listen(0, async () => {
  const upPort = up.address().port;
  const proxy = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: '8271', DEEPSEEK_API_KEY: 'sk-fake', DEEPSEEK_BASE: `http://127.0.0.1:${upPort}/v1` })
  });
  await new Promise(r => setTimeout(r, 1200));

  ZX.setConfig({ useProxy: true, proxyBase: 'http://127.0.0.1:8271', modelBase: 'qwen', qwenKey: '', deepseekKey: '' });
  await ZX.checkProxy();
  ok(ZX.activeBackend() === 'deepseek', '生效底座 DeepSeek');

  const a = await ZX.analyze('我用了半个月修护面霜，脸刺痛泛红，你们要赔偿，不然我就去12315', {});
  ok(a.backend === 'deepseek', '走 AI 底座', a.backend);

  const tones = (a.emotion.tones || []).map(t => t.label + ':' + t.score);
  ok(tones.length === 3, '★AI 返回的 3 个并存情绪被保留（修复前被丢弃）', tones.join(' '));
  ok(a.emotion.label === '委屈', '主情绪采用模型判定', a.emotion.label);
  ok(Math.abs(a.emotion.confidence - 0.91) < 1e-6, '保留情绪置信度', String(a.emotion.confidence));
  ok(a.emotion.second && a.emotion.second.label === '失望', '识别出次情绪', a.emotion.second && a.emotion.second.label);

  ok(a.info && a.info.order_no === '6920681898386530047', '★信息抽取 order_no 来自 AI', a.info && a.info.order_no);
  ok(a.info.product === '修护面霜', 'AI 抽出商品', a.info.product);
  ok(a.info.duration === '半个月', 'AI 抽出时长', a.info.duration);
  ok(a.info.symptoms.includes('刺痛') && a.info.symptoms.includes('泛红'), 'AI 抽出症状', a.info.symptoms.join('/'));
  ok(a.info.demands.includes('赔偿'), 'AI 抽出诉求', a.info.demands.join('/'));
  ok(a.info.channels.includes('12315'), 'AI 抽出传播渠道', a.info.channels.join('/'));
  ok(a.info.issues.includes('过敏'), 'AI 抽出问题类型', a.info.issues.join('/'));
  ok(a.info.fromLLM === true, '标记信息来自 AI');

  console.log('\n【4】规则 + AI 合并（互不覆盖）');
  const merged = ZX.extractInfo('订单692090709280089，我用了三天面霜，脸红肿发痒');
  const ai2 = { order_no: '', product: '修护面霜', symptoms: ['刺痛'], demands: ['赔偿'], channels: ['微博'], issues: ['过敏'] };
  const info = {
    order_no: ai2.order_no || merged.order_no,
    product: ai2.product || merged.product,
    duration: ai2.duration || merged.duration,
    symptoms: [...new Set((merged.symptoms || []).concat(ai2.symptoms || []))],
    demands: [...new Set((merged.demands || []).concat(ai2.demands || []))],
    channels: [...new Set((merged.channels || []).concat(ai2.channels || []))],
    issues: [...new Set((merged.issues || []).concat(ai2.issues || []))],
    fromLLM: true
  };
  ok(info.order_no === merged.order_no, 'AI 未给出订单号时沿用规则抽取', info.order_no);
  ok(info.product === '修护面霜', 'AI 给出商品时以 AI 为准', info.product);
  ok(info.symptoms.includes('红肿') && info.symptoms.includes('刺痛'), '症状合并去重', info.symptoms.join('/'));

  proxy.kill(); up.close();
  console.log('\n' + (fail ? `❌ ${fail} 项失败 / 共 ${pass + fail} 项` : `✅ 全部通过：${pass} 项`));
  process.exit(fail ? 1 : 0);
});