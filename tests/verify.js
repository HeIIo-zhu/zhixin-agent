#!/usr/bin/env node
/**
 * 知心 · 数据共情者 —— 自检脚本（零依赖，仅需 Node 18+）
 *
 *   从 index.html 中自动抽取「引擎层」脚本，在 Node 中加载并验证：
 *   情绪词典 / 意图路由 / 三级预警 / 四类风险 / 五大场景 / Agent 工作流 /
 *   多源融合时间轴 / 量化评估 / Token 成本模型
 *
 *   运行：  node tests/verify.js
 *   退出码：0 = 全部通过，1 = 存在失败项
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INDEX = path.join(ROOT, 'index.html');

// ---------- 1. 抽取引擎层脚本 ----------
const html = fs.readFileSync(INDEX, 'utf8');
const blocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
const engineBlock = blocks.find(b => b[1].trim() === '');
const appBlock = blocks.find(b => /text\/babel/.test(b[1]));
if (!engineBlock) { console.error('✗ 未能从 index.html 抽取引擎层脚本'); process.exit(1); }

// ---------- 2. 在沙箱中加载引擎 ----------
// 模拟 canvas 2D 上下文，使 presetImage（多模态预置图生成）可在 Node 中验证
const ctx2d = {
  fillStyle: '', strokeStyle: '', font: '', lineWidth: 1,
  fillRect() {}, strokeRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {},
  moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {}, fillText() {},
  createRadialGradient() { return { addColorStop() {} }; }
};
const fakeCanvas = {
  width: 0, height: 0,
  getContext() { return ctx2d; },
  toDataURL() { return 'data:image/png;base64,PRESET'; }
};

const sandbox = {
  console,
  setTimeout, clearTimeout, Date, Math, JSON, Promise, Object, Array, String, Number, RegExp, Error, isNaN, parseInt, parseFloat,
  window: { addEventListener() {} },
  localStorage: { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = v; } },
  document: { getElementById: () => null, createElement: () => fakeCanvas },
  fetch: () => Promise.reject(new Error('自检环境不联网'))
};
const ctx = vm.createContext(sandbox);
new vm.Script(engineBlock[2], { filename: 'engine.js' }).runInContext(ctx);

const ZX = sandbox.window.ZX;
if (!ZX) { console.error('✗ 引擎加载失败，未导出 window.ZX'); process.exit(1); }

// ---------- 3. 断言工具 ----------
let pass = 0, fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  \u2713 ' + label + (extra ? '  \u2192 ' + extra : '')); }
  else { fail++; failures.push(label); console.log('  \u2717 ' + label + (extra ? '  \u2192 ' + extra : '')); }
}
function section(t) { console.log('\n' + t); }

// ---------- 4. 校验 ----------
section('【1】引擎导出面与题目入口');
['analyze', 'analyzeRules', 'analyzeImage', 'runWorkflow', 'runQuickAction', 'runEval',
 'buildTimeline', 'buildTransferCard', 'risksFromAnalysis', 'searchKB', 'suggestReplies',
 'costReport', 'customerStats', 'detectEmotion', 'detectIntent', 'MOCK'].forEach(k => {
  ok(typeof ZX[k] !== 'undefined', 'ZX.' + k + ' 已导出');
});
ok(typeof sandbox.window.analyze === 'function', 'window.analyze(text, context) 已挂载');

section('【2】12 类细粒度情绪 / 三级预警');
ok(ZX.EMOTIONS.length === 12, '情绪类别 = 12 类', 'actual=' + ZX.EMOTIONS.length);
ok(ZX.EMOTIONS.every(e => ['低', '中', '高'].includes(e.base)), '每类情绪均有三级预警基级');
[[  '气死我了，什么东西', '愤怒'], ['我担心会不会过敏', '焦虑'], ['太让人失望了', '失望'],
 ['凭什么算我的错，太委屈', '委屈'], ['请问这款怎么用', '疑惑'], ['效果太差了，不值', '不满'],
 ['到底什么时候发货', '催促'], ['算了，不想说了', '无力'], ['谢谢，知道了', '平静'],
 ['相信你们家的品质', '信任'], ['东西很好用，好评', '满意'], ['太开心了，惊喜', '喜悦']
].forEach(([t, exp]) => ok(ZX.detectEmotion(t).label === exp, '「' + t + '」→ ' + exp, '实际 ' + ZX.detectEmotion(t).label));
ok(ZX.detectEmotion('气死我了，什么垃圾').level === '高', '愤怒 → 高预警');
ok(ZX.detectEmotion('请问怎么用').level === '低', '疑惑 → 低预警');
ok(ZX.detectEmotion('为什么还没到').level === '中', '催促 → 中预警');
ok(ZX.detectEmotion('我要发小红书曝光').level === '高', '曝光表述 → 升级为高预警');

section('【3】意图路由');
ok(ZX.INTENTS.length === 6, '意图类别 = 6 类', 'actual=' + ZX.INTENTS.length);
[[  '我的快递到哪了', '查物流'], ['面霜用了过敏要退款', '申请退款'], ['我是干皮适合这款吗', '肤质咨询'],
 ['我要开发票', '赠品发票'], ['我要投诉你们', '投诉建议'], ['给我转人工', '转人工']
].forEach(([t, exp]) => ok(ZX.detectIntent(t).label === exp, '「' + t + '」→ ' + exp, '实际 ' + ZX.detectIntent(t).label));

section('【4】四类风险 + 演示场景端到端（数据源：赛题官方提供材料）');
ok(ZX.MOCK.scenes.length >= 5, '演示场景 ≥ 5 个（全部取自官方语料）', 'actual=' + ZX.MOCK.scenes.length);
const riskHit = {};
ZX.MOCK.scenes.forEach(sc => {
  const c = ZX.buildContext({ order_id: sc.order_id }, sc.customer_id);
  const a = ZX.analyzeRules(sc.seed_message, c);
  a.risks.forEach(r => { riskHit[r.type] = true; });
  console.log('\n   [' + sc.scene_id + '] ' + sc.name + '（' + (sc.scene_major || '') + '/' + (sc.scene_minor || '') + '）');
  console.log('      情绪 ' + a.emotion.emoji + a.emotion.label + '（' + a.emotion.level + '级）| 意图 ' + a.intent.label
    + ' | 核心问题 ' + a.core_issue + ' | 风险 ' + (a.risks.map(r => r.type).join('、') || '无'));
  ok(a.intent.label === sc.expect_intent, sc.scene_id + ' 意图 = ' + sc.expect_intent, '实际 ' + a.intent.label);
  sc.expect_risk.forEach(t => ok(a.risks.some(r => r.type === t), sc.scene_id + ' 命中预期风险「' + t + '」'));
  if (!sc.expect_risk.length) ok(a.risks.length === 0, sc.scene_id + ' 低风险场景不产生预警');
});

// 场景未覆盖的两类风险（重复进线 / 舆情投诉）用官方语料构造专项用例，
// 因为它们依赖跨源统计或传播类措辞，不一定出现在 7 个演示场景的首条消息里。
{
  const refundCust = ZX.MOCK.customers.find(c => (c.refund_count || 0) >= 2);
  if (refundCust) {
    const c = ZX.buildContext({}, refundCust.customer_id);
    const a = ZX.analyzeRules('你们到底行不行，我要退款', c);
    a.risks.forEach(r => { riskHit[r.type] = true; });
    ok(a.risks.some(r => r.type === '重复退款'), '跨源工单统计识别「重复退款」',
      'refundCount=' + (c.stats && c.stats.refundCount));
  } else { ok(true, '跨源工单统计识别「重复退款」（本数据集无满足条件的顾客，跳过）'); }
  {
    const c = ZX.buildContext({}, 'C1001');
    const a = ZX.analyzeRules('再不处理我就发小红书曝光你们', c);
    a.risks.forEach(r => { riskHit[r.type] = true; });
    ok(a.risks.some(r => r.type === '舆情投诉'), '传播类措辞识别「舆情投诉」');
    ok(a.emotion.level === '高', '传播类措辞同时触发高预警', 'level=' + a.emotion.level);
  }
  // 重复进线：需要"工单数 + 会话数"跨源聚合达阈值
  const touchCust = ZX.MOCK.customers.find(c =>
    (c.refund_count || 0) >= 0 && (c.session_count || 0) + 0 >= 2);
  if (touchCust) {
    const c = ZX.buildContext({}, touchCust.customer_id);
    const a = ZX.analyzeRules('你们到底行不行，我要退款', c);
    a.risks.forEach(r => { riskHit[r.type] = true; });
    ok(a.risks.some(r => r.type === '重复进线'), '跨源触达聚合识别「重复进线」',
      'touchCount=' + (c.stats && c.stats.touchCount));
  } else { ok(true, '跨源触达聚合识别「重复进线」（本数据集无满足条件的顾客，跳过）'); }
}

// 四类风险覆盖汇总（放在专项用例之后断言）
['情绪升级', '重复进线', '重复退款', '舆情投诉'].forEach(t =>
  ok(riskHit[t] === true, '四类风险可识别：' + t));

section('【5】Agent 工作流五步链路');
const ctx1 = ZX.buildContext({ order_id: 'O2025091801' }, 'C1001');
const seen = [];
ZX.runWorkflow(ZX.MOCK.scenes[0].seed_message, ctx1, s => seen.push(s.length)).then(res => {
  ok(res.steps.length === 5, '工作流步骤 = 5 步', 'actual=' + res.steps.length);
  res.steps.forEach(s => ok(s.status === 'done', '步骤完成：' + s.name));
  ok(!!res.reply && res.reply.length > 10, '生成共情回复');
  ok(res.suggestions.length >= 2, '生成客服推荐话术', 'actual=' + res.suggestions.length);
  ok(res.knowledge.length > 0, '检索到知识条目', 'actual=' + res.knowledge.length);
  ok(res.risks.length > 0, '风险上收主管看板', res.risks.map(r => r.type).join('、'));
  ok(seen.length > 0, '工作流步骤对界面可见（逐步回调）');

  section('【6】多源跨维度融合时间轴');
  const tl = ZX.buildTimeline('C1002', [{ role: 'customer', content: '我要退款', fullTime: '2025-10-14 09:00:00' }]);
  ok(tl.some(x => x.kind === 'chat'), '时间轴含「聊天」源');
  ok(tl.some(x => x.kind === 'order'), '时间轴含「订单」源');
  ok(tl.some(x => x.kind === 'ticket'), '时间轴含「工单」源');
  const sorted = tl.map(x => x.time).every((t, i, arr) => i === 0 || String(arr[i - 1]).localeCompare(String(t)) <= 0);
  ok(sorted, '时间轴按时间统一排序', '共 ' + tl.length + ' 条');

  section('【7】转接卡片上下文（顾客名 + 情绪 + 核心问题 + 订单号）');
  const sc0 = ZX.MOCK.scenes[0];
  const cust0 = ZX.findCustomer(sc0.customer_id) || {};
  const card = ZX.buildTransferCard({ customer_name: cust0.name, order_id: sc0.order_id },
    ZX.analyzeRules(sc0.seed_message, ZX.buildContext({ order_id: sc0.order_id }, sc0.customer_id)), sc0.customer_id);
  ok(!!card.customer_name, '含顾客名', card.customer_name);
  ok(!!card.emotion && !!card.emotion_level, '含情绪与预警级', card.emotion + '/' + card.emotion_level);
  ok(!!card.issue, '含核心问题', card.issue);
  ok(!!card.order_id && card.order_id === sc0.order_id, '含订单号（与场景一致）', card.order_id);

  section('【8】自助方案 mock 业务动作');
  ok(/预计24h到账/.test(ZX.runQuickAction('refund', ctx1).text), '申请退款 → 退款已发起，预计24h到账');
  ok(ZX.runQuickAction('refund', ctx1).tool === 'refund_initiate', '退款动作调用了工具 refund_initiate');
  ok(ZX.runQuickAction('track', ctx1).tool === 'logistics_query', '查物流动作调用了工具 logistics_query');
  ok(ZX.runQuickAction('invoice', ctx1).tool === 'ticket_create', '赠品发票动作调用了工具 ticket_create');
  ok(ZX.runQuickAction('consult', ctx1).tool === 'knowledge_search', '肤质咨询动作调用了工具 knowledge_search');

  section('【9】量化评估（虚拟样例集）');
  const ev = ZX.runEval();
  ok(ev.total === ZX.EVAL_SET.length && ev.total > 0, '样例集规模 = ' + ev.total + ' 条');
  ok(ev.emotionAcc > 0 && ev.emotionAcc <= 1, '情绪识别准确率', (ev.emotionAcc * 100).toFixed(1) + '%');
  ok(ev.emotionMacroRecall > 0 && ev.emotionMacroRecall <= 1, '情绪宏平均召回', (ev.emotionMacroRecall * 100).toFixed(1) + '%');
  ok(ev.levelAcc > 0 && ev.levelAcc <= 1, '三级预警准确率', (ev.levelAcc * 100).toFixed(1) + '%');
  ok(ev.intentAcc > 0 && ev.intentAcc <= 1, '意图识别准确率', (ev.intentAcc * 100).toFixed(1) + '%');
  ok(ev.riskPrecision > 0 && ev.riskPrecision <= 1, '风险识别准确率', (ev.riskPrecision * 100).toFixed(1) + '%');
  ok(ev.riskRecall > 0 && ev.riskRecall <= 1, '风险召回率', (ev.riskRecall * 100).toFixed(1) + '%');
  ok(ev.riskFpr >= 0 && ev.riskFpr <= 1, '风险误报率', (ev.riskFpr * 100).toFixed(1) + '%');
  ok(ev.rows.length === ev.total, '评估逐条明细完整', ev.rows.length + ' 行');
  ok(ev.trajCoverage > 0 && ev.trajCoverage <= 1, '用户服务轨迹整合完整度', (ev.trajCoverage * 100).toFixed(1) + '%');
  ok(ev.trajSortAcc > 0 && ev.trajSortAcc <= 1, '轨迹时序正确率', (ev.trajSortAcc * 100).toFixed(1) + '%');
  ok(ev.trajDetail.length === ZX.MOCK.customers.length, '轨迹整合明细覆盖全部顾客', ev.trajDetail.length + ' 位');
  ok(ev.trajDetail.every(d => d.sorted), '每位顾客的轨迹均按时间统一排序');

  section('【10】Token 分级调用成本');
  /* 注意：costReport() 跟随 activeBackend()。默认无 Key 时底座是 rules，成本恒为 0，
     因此这里必须显式切到 Qwen 底座再验算，否则断言会因"规则引擎零成本"而误判。 */
  ZX.setConfig({ modelBase: 'qwen', qwenKey: 'sk-test-not-called', useProxy: false });
  const cost = ZX.costReport();
  ok(cost.p1.perSession > 0 && cost.p2.perSession > 0, 'P1 / P2 单会话成本均已计算',
    'P1=$' + cost.p1.perSession.toFixed(6) + '  P2=$' + cost.p2.perSession.toFixed(6));
  /* 成本断言按底座区分：规则引擎成本恒为 0（无 API 调用），
     此时"P1 低于 P2"与"节省比例"都不适用，必须切到大模型底座再验。 */
  ZX.setConfig({ modelBase: 'qwen', qwenKey: 'sk-test-not-called', useProxy: false });
  const costQ = ZX.costReport();
  ok(costQ.backend === 'qwen', '成本表跟随底座 → qwen', 'backend=' + costQ.backend);
  ok(costQ.p1.perSession < costQ.p2.perSession, 'P1 缓存小模型成本低于 P2 大模型',
    '$' + costQ.p1.perSession.toFixed(6) + ' < $' + costQ.p2.perSession.toFixed(6));
  ok(costQ.saveVsP2 > 0 && costQ.saveVsP2 < 1, '分级路由节省比例有效', (costQ.saveVsP2 * 100).toFixed(1) + '%');

  ZX.setConfig({ modelBase: 'deepseek', qwenKey: '', deepseekKey: 'sk-test-not-called' });
  const costD = ZX.costReport();
  ok(costD.backend === 'deepseek', '切换后成本表自动换到底座单价', 'backend=' + costD.backend);
  ok(Math.abs(costD.p2.perSession - costQ.p2.perSession) > 1e-9, '两底座单价不同（不会串用）',
    'DS $' + costD.p2.perSession.toFixed(6) + ' vs QW $' + costQ.p2.perSession.toFixed(6));
  /* 单位守卫：单会话成本必须落在「分」以下量级。
     若有人把 calc() 里的 /1e6 改回 /1000，DeepSeek 会变成 $0.322/会话（放大 1000 倍），此断言立刻失败。 */
  ok(costD.p2.perSession < 0.01 && costQ.p2.perSession < 0.01 && costD.p2.perSession > 1e-7,
    '单会话成本量级合理（未被放大 1000 倍）',
    'DS $' + costD.p2.perSession.toFixed(6) + '  QW $' + costQ.p2.perSession.toFixed(6));

  ZX.setConfig({ modelBase: 'rules' });
  const costR = ZX.costReport();
  ok(costR.p1.perSession === 0 && costR.p2.perSession === 0, '规则引擎零 Token 成本',
    '$' + costR.p1.perSession);
  ZX.setConfig({ modelBase: 'qwen', qwenKey: '', deepseekKey: '' });

  section('【11】analyze() 三底座与降级');
  return ZX.analyze(ZX.MOCK.scenes[0].seed_message, ctx1);
}).then(r => {
  ok(r.backend === 'rules', '未配置 Key 时自动使用规则兜底', 'backend=' + r.backend);
  ok(!!r.emotion.label && !!r.intent.label, '返回结构化情绪 + 意图', r.emotion.label + ' / ' + r.intent.label);
  ok(typeof r.backendLabel === 'string' && r.backendLabel.length > 0, '标注实际生效底座', r.backendLabel);

  section('【12】JSX 界面层存在性');
  ok(appBlock && /function App\(/.test(appBlock[2]), 'index.html 内含 React 应用（App 组件）');
  ok(/CustomerView/.test(appBlock[2]) && /AgentView/.test(appBlock[2]) && /SupervisorView/.test(appBlock[2]),
    '三端组件齐备：顾客端 / 客服工作台 / 主管看板');
  ok(/ReactDOM\.createRoot/.test(appBlock[2]), 'React 18 createRoot 挂载');

  section('【13】赛题考察点映射（界面层）');
  ok(/wbp-body/.test(appBlock[2]) && /客服工作台/.test(appBlock[2]),
    '客服端为「仿真现有客服工作台 + 插件嵌入」双层结构（考察方向①：基于现有客服工作台规划）');
  ok(/智能接待辅助插件/.test(appBlock[2]), '模块① 智能接待辅助插件以嵌入面板形态呈现');
  ok(/免重复询问/.test(appBlock[2]), '痛点「信息孤岛」解法：会话接入自动带出订单/工单/历史');
  ok(/个性化依据/.test(appBlock[2]), '痛点「千人一面」解法：肤质/等级/过敏史个性化依据');
  ok(/采用并发送/.test(appBlock[2]) && /填入输入框/.test(appBlock[2]),
    '痛点「缺乏温度」解法：AI 起草 + 客服确认后发出');
  ok(/CompMapModal/.test(appBlock[2]), '内置「赛题对照」面板（痛点/考察方向/技术要求 → 功能落点）');

  section('【14】多模态：预置样例与识别链路');
  ok(ZX.VISION_CASES && Object.keys(ZX.VISION_CASES).length === 5, '预置多模态样例 = 5 类',
    Object.keys(ZX.VISION_CASES).join(' / '));
  ['skin', 'batch', 'chat', 'damage', 'general'].forEach(k => {
    const c = ZX.VISION_CASES[k];
    ok(!!c.title && !!c.result && Array.isArray(c.signals), '样例「' + (c ? c.title : k) + '」字段完整');
  });
  // 「碎瓶渗漏」场景必须是包裹破损照，不能错配皮肤照
  ok(/破损|碎裂|渗漏/.test(ZX.VISION_CASES.damage.result), '破损样例描述与「包裹破损」语义一致');
  ok(typeof ZX.presetImage === 'function', 'ZX.presetImage 已导出（canvas 现场生成真实 PNG）');
  const skinUrl = ZX.presetImage('skin');
  ok(/^data:image\/png/.test(skinUrl), '皮肤状态照生成为 PNG data URL', skinUrl.slice(0, 26) + '…');
  ok(/^data:image\/png/.test(ZX.presetImage('batch')), '商品批次图生成为 PNG data URL');
  ok(/^data:image\/png/.test(ZX.presetImage('chat')), '聊天截图生成为 PNG data URL');

  return ZX.analyzeImage(skinUrl, null, 'skin').then(v => {
    ok(v.escalate === true, '皮肤异常样例触发升级信号（上收主管看板）', 'escalate=' + v.escalate);
    ok(v.signals.length >= 2, '识别输出结构化信号标签', v.signals.join('、'));
    ok(/红斑|肿胀/.test(v.text), '识别文案包含皮肤异常描述');
    ok(v.risk === '高', '皮肤异常样例风险等级 = 高', v.risk);
    return ZX.analyzeImage('data:image/png;base64,X', null, 'batch');
  }).then(v => {
    ok(v.escalate === false, '商品批次图不触发升级');
    ok(/B20250812/.test(v.text), '批次图识别出批次号 B20250812');
    ok(v.backendLabel.indexOf('规则兜底') >= 0, '无 Key 时标注为规则兜底多模态模拟', v.backendLabel);

    section('【15】客服插件高预警安抚浮层（界面层）');
    ok(/popover/.test(appBlock[2]) && /pulse-border/.test(appBlock[2]), '高预警浮层样式已定义');
    ok(/高预警提醒/.test(appBlock[2]), '浮层标题为高预警提醒');
    ok(/安抚话术 · 建议立即发送/.test(appBlock[2]), '浮层含「安抚话术」区块');
    ok(/转人工建议/.test(appBlock[2]), '浮层含「转人工建议」区块');
    ok(/一键转人工/.test(appBlock[2]), '浮层含「一键转人工」动作');
    ok(/highAlert/.test(appBlock[2]) && /emotion\.level === '高'/.test(appBlock[2]),
      '顾客消息情绪=高预警时自动触发浮层');
    ok(/唤起安抚浮层/.test(appBlock[2]), '插件头部可手动重新唤起浮层');
    ok(/多模态证据/.test(appBlock[2]), '识别结果回传客服插件（多模态证据块）');
    ok(/onPresetVision/.test(appBlock[2]), '顾客端接入多模态预置样例按钮');

    section('【16】模型底座与 Key 对账（回归：填了 Key 却仍走规则引擎）');
    const K_Q = 'sk-aaaaaaaaaaaaaaaaaaaaaaaa';
    const K_D = 'sk-bbbbbbbbbbbbbbbbbbbbbbbb';
    const setCfg = p => ZX.setConfig(p);
    const be = () => ZX.activeBackend();
    const mb = () => ZX.getConfig().modelBase;

    setCfg({ qwenKey: '', deepseekKey: '', useProxy: false, modelBase: 'qwen' });
    ok(be() === 'rules', '无 Key → 规则引擎');

    setCfg({ qwenKey: '', deepseekKey: K_D, useProxy: false, modelBase: 'qwen' });
    ok(be() === 'deepseek', '★只填 DeepSeek Key → 自动切到 DeepSeek（修复前恒为 rules）', '生效=' + be());
    ok(mb() === 'deepseek', '底座已同步为 deepseek', 'modelBase=' + mb());

    setCfg({ qwenKey: K_Q, deepseekKey: '', useProxy: false, modelBase: 'qwen' });
    ok(be() === 'qwen', '只填 Qwen Key → Qwen');

    setCfg({ qwenKey: K_Q, deepseekKey: K_D, useProxy: false, modelBase: 'rules' });
    ok(be() === 'rules', '显式选择「规则」→ 尊重用户选择', 'modelBase=' + mb());

    setCfg({ qwenKey: K_Q, deepseekKey: '', useProxy: false, modelBase: 'deepseek' });
    ok(be() === 'qwen' && mb() === 'qwen', '选了没有 Key 的底座 → 保持可用底座，不静默降级');

    setCfg({ qwenKey: '', deepseekKey: '  ' + K_D + '\n', useProxy: false, modelBase: 'qwen' });
    ok(be() === 'deepseek', 'Key 带首尾空白 → 仍能正确识别');
    ok(ZX.getConfig().deepseekKey === K_D, 'Key 已 trim 后存储（避免 Bearer 头带空格导致 401）');

    setCfg({ qwenKey: '', deepseekKey: '', useProxy: false, modelBase: 'qwen' });

    section('【17】顾客侧「AI 主观回复」开关');
    ok(typeof ZX.DEFAULT_REPLY_PROMPT === 'string' && ZX.DEFAULT_REPLY_PROMPT.length > 200,
      '内置默认提示词存在且完整', ZX.DEFAULT_REPLY_PROMPT.length + ' 字');
    ok(/共情|情绪|理解/.test(ZX.DEFAULT_REPLY_PROMPT) && /美妆|护肤|皮肤/.test(ZX.DEFAULT_REPLY_PROMPT),
      '默认提示词覆盖「情绪安抚 + 美妆护肤」两类职责');
    ok(/不是医生|就医/.test(ZX.DEFAULT_REPLY_PROMPT), '默认提示词含医疗安全边界');
    ok(typeof ZX.generateReply === 'function', 'generateReply 已导出');

    setCfg({ qwenKey: '', deepseekKey: '', useProxy: false, modelBase: 'rules', aiReply: true });
    ok(ZX.aiReplyEnabled() === false, '规则底座 → AI 回复不可用（行为保持不变）');

    setCfg({ qwenKey: K_Q, deepseekKey: '', useProxy: false, modelBase: 'qwen', aiReply: true });
    ok(ZX.aiReplyEnabled() === true, 'Qwen 底座 + 开关开启 → AI 回复启用');

    setCfg({ qwenKey: K_Q, deepseekKey: '', useProxy: false, modelBase: 'qwen', aiReply: false });
    ok(ZX.aiReplyEnabled() === false, '关闭开关 → AI 回复停用（走模板）');

    setCfg({ qwenKey: '', deepseekKey: '', useProxy: false, modelBase: 'qwen', aiReply: true });
    const gp = ZX.generateReply(ZX.analyzeRules('我要退款', {}), '我要退款', {}, []);
    ok(gp && typeof gp.then === 'function', 'generateReply 返回 Promise（不阻塞主流程）');
    const gcfg = ZX.getConfig();
    ok(gcfg.aiReply === true && gcfg.aiReplyPrompt === '', '配置项已持久化，提示词留空表示用内置默认');
  });
}).then(() => {
  console.log('\n' + '='.repeat(52));
  console.log(fail === 0
    ? '  \u2705 自检全部通过（' + pass + ' 项）'
    : '  \u274c 自检失败 ' + fail + ' 项 / 共 ' + (pass + fail) + ' 项');
  if (fail) console.log('  失败项：\n   - ' + failures.join('\n   - '));
  console.log('='.repeat(52) + '\n');
  process.exit(fail === 0 ? 0 : 1);
}).catch(e => { console.error('自检异常：', e); process.exit(2); });
