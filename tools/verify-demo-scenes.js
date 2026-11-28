#!/usr/bin/env node
/**
 * 验证一键演示的多场景支持：
 *   ① 每个场景都有可用的演示素材（种子消息 + 多模态配置）
 *   ② 演示不再硬编码 SC1 —— 必须跟随当前场景
 *   ③ 低危场景不硬演"高预警闭环"
 *   node tools/verify-demo-scenes.js
 */
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const engine = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].find(b => b[1].trim() === '')[2];

let pass = 0, fail = 0;
const ok = (c, l, e) => { c ? (pass++, console.log('  ✓ ' + l + (e ? '  → ' + e : ''))) : (fail++, console.log('  ✗ ' + l + (e ? '  → ' + e : ''))); };

/* 假 canvas：既让 presetImage 能跑通，又记录下 fillText 的文字，
   这样能证明「包裹破损照」走的是它自己的绘制分支，而不是回落到聊天截图分支。 */
const DRAW_TEXT = [];
const makeCtx = () => ({
  fillRect(){}, beginPath(){}, arc(){}, ellipse(){}, fill(){}, stroke(){}, moveTo(){}, lineTo(){}, closePath(){},
  fillText(t){ DRAW_TEXT.push(String(t)); },
  createRadialGradient: () => ({ addColorStop(){} })
});
const makeCanvas = () => ({ width: 0, height: 0, getContext: makeCtx, toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(256) });
const sb = {
  console, setTimeout, clearTimeout, Date, Math, JSON, Promise, Object, Array, String, Number, RegExp, Error, isNaN, parseInt, parseFloat,
  window: { addEventListener() {} },
  localStorage: { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = v; } },
  document: { getElementById: () => null, createElement: makeCanvas },
  fetch: () => Promise.reject(new Error('offline'))
};
const ctx = vm.createContext(sb);
new vm.Script(engine, { filename: 'engine.js' }).runInContext(ctx);
const ZX = sb.window.ZX;
const app = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].find(b => /text\/babel/.test(b[1]))[2];

console.log('\n【1】场景演示素材完整性');
{
  const scenes = ZX.MOCK.scenes;
  ok(scenes.length >= 7, '场景数量充足', scenes.length + ' 个');
  const noSeed = scenes.filter(s => !s.seed_message || s.seed_message.length < 5);
  ok(noSeed.length === 0, '每个场景都有可用的种子消息（真实语料）', noSeed.map(s => s.scene_id).join(',') || '全部具备');

  const visionSet = new Set(ZX.VISION_CASES ? Object.keys(ZX.VISION_CASES) : []);
  const badVision = scenes.filter(s => s.vision_kind && !visionSet.has(s.vision_kind));
  ok(badVision.length === 0, 'vision_kind 均为已知类型', badVision.map(s => s.scene_id + ':' + s.vision_kind).join(',') || '全部有效');
  console.log('     各场景配置：');
  scenes.forEach(s => console.log('       ' + s.scene_id + ' ' + s.name.padEnd(18) + ' → ' + (s.vision_kind || '（无多模态）')));
}

console.log('\n【1b】每个场景都有「一键演示内容」（demo_script）');
{
  /* 官方语料全文索引：用来证明演示脚本里每一句都是赛题真实会话原话，而不是自己编的台词 */
  const corpus = new Set();
  (ZX.MOCK.chatLogs || []).forEach(sess => (sess.messages || []).forEach(m => {
    const t = String(m.content || '').trim();
    if (t) corpus.add(t);
  }));
  ok(corpus.size > 100, '官方语料索引可用', corpus.size + ' 条原文');

  const scenes = ZX.MOCK.scenes;
  const visionSet = new Set(Object.keys(ZX.VISION_CASES || {}));
  const missing = scenes.filter(s => !Array.isArray(s.demo_script) || s.demo_script.length < 3);
  ok(missing.length === 0, '★每个场景都定义了多轮演示脚本（≥3 轮）',
    missing.length ? '缺失：' + missing.map(s => s.scene_id).join(',') : scenes.map(s => s.scene_id + '×' + s.demo_script.length).join(' '));

  const notCorpus = [];
  const badRole = [];
  const badVisionStep = [];
  scenes.forEach(s => {
    (s.demo_script || []).forEach(st => {
      const t = String(st.text || '').trim();
      if (!corpus.has(t)) notCorpus.push(s.scene_id + ':' + t.slice(0, 14));
      if (st.role !== 'customer') badRole.push(s.scene_id);
      if (st.vision && !visionSet.has(st.vision)) badVisionStep.push(s.scene_id + ':' + st.vision);
    });
  });
  ok(notCorpus.length === 0, '★演示脚本逐字取自官方语料（无自拟台词）',
    notCorpus.length ? notCorpus.join(' | ') : '全部命中官方原文');
  ok(badRole.length === 0, '演示脚本仅回放顾客轮次（客服话术由引擎现场生成）', badRole.join(',') || '全部为 customer');
  ok(badVisionStep.length === 0, '脚本内 vision 标记均为已知证据类型', badVisionStep.join(',') || '全部有效');

  const noNote = scenes.filter(s => !s.demo_note || s.demo_note.length < 10);
  ok(noNote.length === 0, '每个场景都有演示动线说明（demo_note）', noNote.map(s => s.scene_id).join(',') || '全部具备');

  console.log('     演示脚本明细：');
  scenes.forEach(s => {
    const v = (s.demo_script || []).filter(x => x.vision).map(x => x.vision);
    console.log('       ' + s.scene_id + ' ' + String(s.demo_script.length) + ' 轮'
      + '  多模态=' + (v.join(',') || '无')
      + '  首轮「' + String(s.demo_script[0].text).slice(0, 16) + '…」');
  });

  // 多模态必须挂在「顾客说发图了」的那一轮，而不是无脑挂第一轮
  const sc7 = scenes.find(s => s.scene_id === 'SC7');
  const sc7v = sc7.demo_script.findIndex(st => st.vision);
  ok(sc7v > 0 && /照片发你了/.test(sc7.demo_script[sc7v].text),
    'SC7 破损照挂在「照片发你了」那一轮（语义对齐）',
    '第 ' + (sc7v + 1) + ' 轮：' + sc7.demo_script[sc7v].text.slice(0, 18) + '…');
  // 纯咨询场景不该硬塞多模态
  const sc6 = scenes.find(s => s.scene_id === 'SC6');
  ok(!sc6.demo_script.some(st => st.vision) && !sc6.vision_kind,
    'SC6 纯咨询场景不含多模态证据');
  // 碎瓶场景不该配皮肤照
  ok(sc7.vision_kind === 'damage', 'SC7 用「包裹破损照」而非皮肤照', 'vision_kind=' + sc7.vision_kind);
}

console.log('\n【2】演示逻辑不再硬编码 SC1');
{
  /* 旧代码：dispatch({ type: 'scene', payload: 'SC1' }) 会覆盖用户选择。
     注意：源码注释里保留了一句说明「早先 `dispatch({type:'scene', payload:'SC1'})` 写死」，
     所以匹配前必须先剥掉注释，否则会把说明文字误判成残留代码。 */
  const appNoComment = app.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  ok(!/type:\s*'scene'\s*,\s*payload:\s*'SC1'/.test(appNoComment),
    '★已移除强制切换 SC1 的代码（注释已剥离后再匹配）');
  ok(/stateRef\.current\.scene\s*&&\s*stateRef\.current\.scene\.scene_id/.test(app),
    '从当前 state.scene.scene_id 读取场景（跟随手动选择）');
  ok(!/state\.sceneId/.test(app), '未使用不存在的 state.sceneId 字段');
  ok(/o\.sceneId/.test(app), '支持通过参数指定场景（下拉选择器）');
  ok(/scene\.demo_script\s*&&\s*scene\.demo_script\.length/.test(app), '★优先回放场景自己的 demo_script');
  ok(/for \(let i = 0; i < script\.length; i\+\+\)/.test(app), '★按脚本逐轮循环回放（多轮对话）');
  ok(/scene\.seed_message\s*\|\|\s*DEMO_TEXT/.test(app), '脚本缺失时回退到种子消息（演示不中断）');
  ok(!/await handleSend\(DEMO_TEXT\)/.test(app), '不再无条件发送写死的 DEMO_TEXT');
  ok(/step\.vision/.test(app), '多模态按脚本轮次触发（而非固定挂第一轮）');
}

console.log('\n【3】多模态按场景匹配');
{
  ok(/scene\.vision_kind/.test(app), '从场景读取 vision_kind（脚本缺失时的回退依据）');
  ok(!/handlePresetVision\('skin'\)\s*;\s*\/\/\s*多模态/.test(app), '不再固定用 skin 图');
  // 纯咨询场景（SC6）无多模态：脚本里没有任何 vision 标记，且无 vision_kind
  const sc6 = ZX.MOCK.scenes.find(s => s.scene_id === 'SC6');
  ok(!sc6.demo_script.some(st => st.vision) && !sc6.vision_kind,
    'SC6 纯咨询：跳过多模态环节（不硬塞图）');
  // 皮肤照应配给"不良反应"，不应配给"物流"
  const sc1 = ZX.MOCK.scenes.find(s => s.scene_id === 'SC1');
  const sc3 = ZX.MOCK.scenes.find(s => s.scene_id === 'SC3');
  ok(sc1.vision_kind === 'skin' && sc3.vision_kind === 'chat',
    '不同场景配不同证据（SC1皮肤照 / SC3聊天截图）',
    `SC1=${sc1.vision_kind} SC3=${sc3.vision_kind}`);
  // 新增的包裹破损证据必须真的能画出来，且走的是它自己的绘制分支
  DRAW_TEXT.length = 0;
  const dm = ZX.presetImage('damage');
  const dmTexts = DRAW_TEXT.slice();
  DRAW_TEXT.length = 0;
  ZX.presetImage('chat');
  const chatTexts = DRAW_TEXT.slice();
  ok(typeof dm === 'string' && dm.length > 20, '包裹破损证据可现场生成', 'dataURL 长度 ' + String(dm).length);
  ok(dmTexts.some(t => /破损|拆箱/.test(t)) && !chatTexts.some(t => /破损|拆箱/.test(t)),
    '破损照走独立绘制分支（未回落到聊天截图）', dmTexts.join(' / ') || '（无文字）');
}

console.log('\n【4】低危场景不硬演闭环');
{
  ok(/liveRisks\[0\]\s*\|\|\s*null/.test(app), '只对真实产生的风险演闭环');
  ok(/top \? '' : '（该场景无风险预警，未演闭环）'/.test(app), '无风险时给出明确说明');
  // SC6 成分咨询无风险，验证规则引擎确实不产风险
  const r6 = ZX.analyzeRules(ZX.MOCK.scenes.find(s => s.scene_id === 'SC6').seed_message, {});
  ok(r6.risks.length === 0, 'SC6 成分咨询确实无风险预警',
    'risks=' + (r6.risks.map(x => x.type).join(',') || '无'));
}

console.log('\n【5】每个场景的种子消息都能被正确分析（演示前提）');
{
  let allOk = true;
  ZX.MOCK.scenes.forEach(s => {
    const a = ZX.analyzeRules(s.seed_message, ZX.buildContext({}, s.customer_id));
    const okIntent = a.intent.label === s.expect_intent;
    if (!okIntent) allOk = false;
    console.log('       ' + (okIntent ? '✓' : '✗') + ' ' + s.scene_id + ' 意图=' + a.intent.label
      + (okIntent ? '' : '（期望 ' + s.expect_intent + '）')
      + ' 情绪=' + a.emotion.label + ' 风险=' + (a.risks.map(x => x.type).join(',') || '无'));
  });
  ok(allOk, '全部 7 个场景意图判定正确');
}

console.log('\n【6】端到端：把每个场景的整段演示脚本逐轮喂给引擎');
{
  let allOk = true; const notes = [];
  ZX.MOCK.scenes.forEach(s => {
    const ctx = ZX.buildContext({}, s.customer_id);
    const riskTypes = new Set(), emoLevels = [];
    let firstIntent = null;
    s.demo_script.forEach((st, i) => {
      const a = ZX.analyzeRules(st.text, ctx);
      if (i === 0) firstIntent = a.intent.label;
      a.risks.forEach(r => riskTypes.add(r.type));
      emoLevels.push(a.emotion.level);
      if (!a.intent || !a.intent.label) { allOk = false; notes.push(s.scene_id + ' 第' + (i + 1) + '轮缺意图'); }
      if (!a.emotion || !a.emotion.label) { allOk = false; notes.push(s.scene_id + ' 第' + (i + 1) + '轮缺情绪'); }
      if (typeof a.core_issue !== 'string' || !a.core_issue.length) { allOk = false; notes.push(s.scene_id + ' 第' + (i + 1) + '轮缺核心诉求'); }
    });
    const expectRisk = (s.expect_risk || []).length > 0, gotRisk = riskTypes.size > 0;
    if (expectRisk !== gotRisk) {
      allOk = false;
      notes.push(s.scene_id + ' 风险不符合预期（期望 ' + (expectRisk ? '有' : '无') + '，实际 ' + (gotRisk ? '有' : '无') + '）');
    }
    console.log('       ' + s.scene_id
      + '  首轮意图=' + firstIntent
      + '  全脚本风险={' + ([...riskTypes].join(',') || '无') + '}'
      + '  各轮情绪档=' + emoLevels.join('/'));
  });
  ok(allOk, '★7 个场景的演示脚本每一轮都能被引擎正确消化', notes.join(' | ') || '全部通过');
  // 首轮必须命中原定意图（演示开场不能跑偏）
  const badFirst = ZX.MOCK.scenes.filter(s => {
    const a = ZX.analyzeRules(s.demo_script[0].text, ZX.buildContext({}, s.customer_id));
    return a.intent.label !== s.expect_intent;
  });
  ok(badFirst.length === 0, '每个场景演示首轮意图均符合预期', badFirst.map(s => s.scene_id + '→' + ZX.analyzeRules(s.demo_script[0].text, ZX.buildContext({}, s.customer_id)).intent.label).join(',') || '7/7 命中');
}

console.log('\n' + (fail ? `❌ ${fail} 项失败 / 共 ${pass + fail} 项` : `✅ 全部通过：${pass} 项`));
process.exit(fail ? 1 : 0);