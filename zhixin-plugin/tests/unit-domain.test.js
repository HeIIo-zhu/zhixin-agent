/** 领域层：12 类情绪 / 三级预警 / 6 类意图 / 4 类风险 / 模型输出规范化 */
import { test, assert, eq, includes, notIncludes, deepEq } from './harness.js';
import {
  LEVELS, detectEmotion, detectIntent, detectRisks, analyzeWithRules, extractCoreIssue, extractSignals,
  validateRisksAgainstStats
} from '../src/domain/rules.js';
import { parseJSONLoose, normalizeAnalysis } from '../src/domain/schema.js';
import { EMOTIONS, EMOTION_LABELS, INTENT_LABELS, TAXONOMY_VERSION } from '../src/domain/taxonomy.js';

test('分类体系：12 类情绪且每类都有三级预警基级', () => {
  eq(EMOTIONS.length, 12, '情绪类别数');
  for (const e of EMOTIONS) {
    assert(LEVELS.includes(e.base), `${e.label} 的 base 必须是 低/中/高`);
    assert(e.words.length > 0, `${e.label} 必须有关键词`);
    assert(typeof e.weight === 'number' && e.weight > 0, `${e.label} 必须有权重`);
  }
  eq(TAXONOMY_VERSION.split('.').length, 3, '版本号语义化');
});

test('12 类情绪逐类可识别', () => {
  const cases = [
    ['气死我了，什么东西', '愤怒'], ['我担心会不会过敏', '焦虑'], ['太让人失望了', '失望'],
    ['凭什么算我的错，太委屈', '委屈'], ['请问这款怎么用', '疑惑'], ['效果太差了，不值', '不满'],
    ['到底什么时候发货', '催促'], ['算了，不想说了', '无力'], ['谢谢，知道了', '平静'],
    ['相信你们家的品质', '信任'], ['东西很好用，好评', '满意'], ['太开心了，惊喜', '喜悦']
  ];
  for (const [text, expected] of cases) {
    eq(detectEmotion(text).label, expected, `「${text}」`);
  }
});

test('三级预警：类别与等级解耦', () => {
  eq(detectEmotion('气死我了，什么垃圾').level, '高', '愤怒 → 高');
  eq(detectEmotion('请问怎么用').level, '低', '疑惑 → 低');
  eq(detectEmotion('为什么还没到').level, '中', '催促 → 中');
  eq(detectEmotion('算了，随便吧').level, '中', '无力 → 中');
  eq(detectEmotion('我要发小红书曝光').level, '高', '舆情传播 → 高');
});

test('领域增强：描述实际损伤但无情绪词的消息不应被判为平静', () => {
  const r = detectEmotion('面霜用了红肿发痒，要退款');
  eq(r.label, '焦虑', '皮肤损伤 → 焦虑');
  eq(r.level, '高', '实际损伤 → 高');
  const hypo = detectEmotion('我担心用了会不会过敏');
  eq(hypo.level, '中', '假设性健康顾虑 → 中，不得直接判高');
});

test('等级升级信号可解释', () => {
  const r = detectEmotion('第三次了！还是过敏，我要退款');
  eq(r.level, '高', '重复抱怨 → 高');
  assert(r.reason.length > 0, '必须给出升级原因');
  includes(r.reason, '重复抱怨');
});

test('6 类意图路由', () => {
  eq(INTENT_LABELS.length, 6, '意图类别数');
  const cases = [
    ['我的快递到哪了', '查物流'], ['面霜用了过敏要退款', '申请退款'], ['我是干皮适合这款吗', '肤质咨询'],
    ['我要开发票', '赠品发票'], ['我要投诉你们', '投诉建议'], ['给我转人工', '转人工']
  ];
  for (const [text, expected] of cases) eq(detectIntent(text).label, expected, `「${text}」`);
  eq(detectIntent('随便说点什么').label, '其他咨询', '未命中 → 其他咨询');
});

test('核心问题抽取', () => {
  eq(extractCoreIssue('面霜用了红肿发痒要退款', detectIntent('退款')), '产品过敏，要求退款');
  eq(extractCoreIssue('快递停滞三天', detectIntent('物流没更新')), '物流停滞，催办时效');
});

test('四类风险：舆情 / 情绪升级 / 重复退款 / 重复进线', () => {
  const s1 = analyzeWithRules('我要发小红书曝光你们', { stats: {} }).risks.map(r => r.type);
  includes(s1, '舆情投诉');

  const s2 = analyzeWithRules('气死我了', { stats: {} }).risks.map(r => r.type);
  includes(s2, '情绪升级');

  const s3 = analyzeWithRules('我要退款', { stats: { refundCount: 3, ticketCount: 3, sessionCount: 1 } }).risks.map(r => r.type);
  includes(s3, '重复退款');

  const s4 = analyzeWithRules('我要退款', { stats: { refundCount: 0, ticketCount: 1, sessionCount: 2 } }).risks.map(r => r.type);
  includes(s4, '重复进线');
});

test('风险阈值边界正确', () => {
  const at = analyzeWithRules('退款', { stats: { refundCount: 2, ticketCount: 0, sessionCount: 0 } }).risks.map(r => r.type);
  includes(at, '重复退款', '恰好 2 单应触发');
  const below = analyzeWithRules('退款', { stats: { refundCount: 1, ticketCount: 0, sessionCount: 0 } }).risks.map(r => r.type);
  notIncludes(below, '重复退款', '1 单不应触发');

  const touch2 = analyzeWithRules('退款', { stats: { ticketCount: 1, sessionCount: 1 } }).risks.map(r => r.type);
  notIncludes(touch2, '重复进线', '触达 2 次不触发');
  const touch3 = analyzeWithRules('退款', { stats: { ticketCount: 2, sessionCount: 1 } }).risks.map(r => r.type);
  includes(touch3, '重复进线', '触达 3 次触发');
});

test('信号抽取：假设语气被正确识别', () => {
  const a = extractSignals('我担心用了会不会过敏');
  assert(a.hypothetical, '应识别为假设语气');
  includes(a.harm, '过敏');
  const b = extractSignals('用了之后红肿发痒');
  assert(!b.hypothetical, '非假设语气');
});

/* ---------------- 模型输出规范化 ---------------- */
test('parseJSONLoose：剥离代码块与前后缀文字', () => {
  deepEq(parseJSONLoose('```json\n{"a":1}\n```'), { a: 1 });
  deepEq(parseJSONLoose('好的，结果如下：{"a":{"b":2}} 以上。'), { a: { b: 2 } });
  eq(parseJSONLoose('完全没有 JSON'), null);
  eq(parseJSONLoose(''), null);
  eq(parseJSONLoose(null), null);
});

test('parseJSONLoose：字符串内的花括号不破坏配平', () => {
  deepEq(parseJSONLoose('{"s":"包含 } 括号","n":2}'), { s: '包含 } 括号', n: 2 });
});

test('normalizeAnalysis：白名单外标签回落规则结果', () => {
  const fallback = analyzeWithRules('我要退款', { stats: {} });
  const { analysis, issues } = normalizeAnalysis({ emotion: { label: '恼羞成怒', level: '极高' }, intent: { label: '要钱' } }, fallback);
  eq(analysis.emotion.label, fallback.emotion.label, '非法情绪标签回落');
  eq(analysis.intent.label, fallback.intent.label, '非法意图标签回落');
  assert(issues.length >= 2, '问题必须被记录');
  includes(issues.join('|'), '白名单');
});

test('normalizeAnalysis：近义标签映射到标准标签', () => {
  const fallback = analyzeWithRules('你好', { stats: {} });
  const { analysis } = normalizeAnalysis({ emotion: { label: '生气', level: '高' }, intent: { label: '退钱' } }, fallback);
  eq(analysis.emotion.label, '愤怒', '生气 → 愤怒');
  eq(analysis.emotion.level, '高');
});

test('normalizeAnalysis：复合标签取首个命中项', () => {
  const fallback = analyzeWithRules('你好', { stats: {} });
  const { analysis } = normalizeAnalysis({ emotion: { label: '愤怒/不满' } }, fallback);
  includes(['愤怒', '不满'], analysis.emotion.label, '复合标签应取白名单项');
});

test('normalizeAnalysis：置信度 95 归一化为 0.95', () => {
  const fallback = analyzeWithRules('你好', { stats: {} });
  const { analysis } = normalizeAnalysis({ emotion: { label: '焦虑', level: '高', confidence: 95 } }, fallback);
  eq(analysis.confidence, 0.95);
});

test('normalizeAnalysis：越界置信度被夹紧', () => {
  const fallback = analyzeWithRules('你好', { stats: {} });
  eq(normalizeAnalysis({ emotion: { label: '焦虑' }, confidence: 500 }, fallback).analysis.confidence, 1);
  eq(normalizeAnalysis({ emotion: { label: '焦虑' }, confidence: -3 }, fallback).analysis.confidence, 0);
});

test('normalizeAnalysis：风险类型别名映射，全非法则回落规则', () => {
  const fallback = analyzeWithRules('要曝光你们', { stats: {} });
  const good = normalizeAnalysis({ risks: [{ type: '舆情', level: '高', reason: 'x' }] }, fallback).analysis;
  eq(good.risks[0].type, '舆情投诉', '舆情 → 舆情投诉');

  const bad = normalizeAnalysis({ risks: [{ type: '炸锅了' }] }, fallback).analysis;
  deepEq(bad.risks.map(r => r.type), fallback.risks.map(r => r.type), '全非法 → 回落规则风险');
});

test('normalizeAnalysis：垃圾输入不抛异常且整体回落', () => {
  const fallback = analyzeWithRules('我要退款', { stats: {} });
  for (const garbage of [null, undefined, 'string', 42, [], { emotion: 'not-an-object' }]) {
    const { analysis } = normalizeAnalysis(garbage, fallback);
    assert(analysis.emotion && analysis.intent, '必须返回结构完整的结果');
  }
});

test('normalizeAnalysis：无 risks 字段时保留规则风险', () => {
  const fallback = analyzeWithRules('我要发小红书曝光', { stats: {} });
  const { analysis } = normalizeAnalysis({ emotion: { label: '愤怒', level: '高' } }, fallback);
  assert(analysis.risks.length > 0, '不应清空规则算出的风险');
});

/* ---------------- 事实校验：模型不得凭空产生跨源统计类风险 ---------------- */
test('事实校验：退款不足 2 单时剔除模型输出的「重复退款」', () => {
  const { kept, dropped } = validateRisksAgainstStats(
    [{ type: '重复退款', level: '高' }, { type: '舆情投诉', level: '高' }],
    { refundCount: 1, ticketCount: 1, sessionCount: 1 }
  );
  deepEq(kept.map(r => r.type), ['舆情投诉'], '只保留有依据的风险');
  eq(dropped.length, 1);
  eq(dropped[0].type, '重复退款');
  includes(dropped[0].reason, '未达阈值');
});

test('事实校验：达到阈值时保留「重复退款」', () => {
  const { kept, dropped } = validateRisksAgainstStats(
    [{ type: '重复退款', level: '高' }],
    { refundCount: 2, ticketCount: 2, sessionCount: 1 }
  );
  eq(kept.length, 1);
  eq(dropped.length, 0);
});

test('事实校验：触达不足 3 次时剔除模型输出的「重复进线」', () => {
  const { kept, dropped } = validateRisksAgainstStats(
    [{ type: '重复进线', level: '中' }],
    { refundCount: 0, ticketCount: 1, sessionCount: 1 }
  );
  eq(kept.length, 0);
  eq(dropped[0].type, '重复进线');

  const pass = validateRisksAgainstStats([{ type: '重复进线', level: '中' }],
    { refundCount: 0, ticketCount: 2, sessionCount: 1 });
  eq(pass.kept.length, 1, '触达 3 次应保留');
});

test('事实校验：文本类风险（舆情/情绪升级）不受统计约束', () => {
  const { kept, dropped } = validateRisksAgainstStats(
    [{ type: '舆情投诉', level: '高' }, { type: '情绪升级', level: '高' }],
    { refundCount: 0, ticketCount: 0, sessionCount: 0 }
  );
  eq(kept.length, 2, '文本类风险应全部保留');
  eq(dropped.length, 0);
});

test('事实校验：空 stats 与空 risks 不抛异常', () => {
  eq(validateRisksAgainstStats([], {}).kept.length, 0);
  eq(validateRisksAgainstStats(null, null).kept.length, 0);
  eq(validateRisksAgainstStats([{ type: '重复退款' }], {}).kept.length, 0, '无统计时不应放行跨源风险');
});
