/**
 * 负面极性回归测试 —— 守护「生气被误判为平静」这个缺陷。
 *
 * 背景：v1 引擎在一条词典都没命中时直接返回「平静」，把"没有证据"当成了"情绪稳定"。
 * 用真实语料实测，25 条明显生气的消息里只有 4 条被识别（16%）。
 * 本文件把该语料固化为 fixture，任何后续改动都不得让识别率回退。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, assert, eq, includes } from './harness.js';
import { detectEmotion, analyzePolarity, NEGATIVE_THRESHOLD } from '../src/domain/rules.js';
import { UNSURE_EMOTION, POSITIVE_KEYS } from '../src/domain/taxonomy.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'eval', 'emotion-corpus.json'), 'utf8'));
const NEGATIVE = new Set(['愤怒', '不满', '委屈', '失望', '催促', '焦虑', '无力']);

const isNegative = e => NEGATIVE.has(e.label);

test('回归：语料规模与标注完整', () => {
  assert(CORPUS.rows.length >= 35, `语料至少 35 条，实际 ${CORPUS.rows.length}`);
  assert(CORPUS.rows.every(r => r.text && ['negative', 'calm'].includes(r.expect)), '每条都必须有标注');
  const neg = CORPUS.rows.filter(r => r.expect === 'negative').length;
  assert(neg >= 25, `负面语料至少 25 条，实际 ${neg}`);
});

test('回归：明显生气的消息不得被判为平静/待确认（识别率须 100%）', () => {
  const negative = CORPUS.rows.filter(r => r.expect === 'negative');
  const missed = negative.filter(r => {
    const e = detectEmotion(r.text);
    return !isNegative(e);
  });
  assert(missed.length === 0,
    `漏判 ${missed.length}/${negative.length} 条：` +
    missed.map(m => `「${m.text}」→${detectEmotion(m.text).label}`).join('；'));
});

test('回归：真正平和的消息不得被误伤为负面（保持率须 100%）', () => {
  const calm = CORPUS.rows.filter(r => r.expect === 'calm');
  const wrong = calm.filter(r => isNegative(detectEmotion(r.text)));
  assert(wrong.length === 0,
    `误伤 ${wrong.length}/${calm.length} 条：` +
    wrong.map(m => `「${m.text}」→${detectEmotion(m.text).label}`).join('；'));
});

test('回归：漏判方向检查 —— 兜底状态不能是"平静"', () => {
  // 「？？？」这类无词但强烈不满的消息，必须落到负面而不是平静
  const e = detectEmotion('？？？');
  assert(e.label !== '平静', '连续问号不得判为平静');
  includes(['不满', '愤怒'], e.label);
});

test('极性打分：负面表达模式的分数高于阈值', () => {
  for (const t of ['呵呵', '笑死', '？？？', '什么破东西', '给我个说法']) {
    assert(analyzePolarity(t).score >= NEGATIVE_THRESHOLD, `「${t}」的极性分应达阈值，实际 ${analyzePolarity(t).score}`);
  }
});

test('极性打分：正常咨询的分数为零', () => {
  for (const t of ['请问可以开发票吗', '麻烦帮我查一下物流', '谢谢，我知道了', '好的，我等等看']) {
    eq(analyzePolarity(t).score, 0, `「${t}」不应产生负面分`);
  }
});

test('极性打分：礼貌词可以抵扣，但不该无限抵扣', () => {
  const politeOnly = analyzePolarity('请问谢谢麻烦您好的');
  eq(politeOnly.score, 0, '纯礼貌应抵扣到 0');
  const mixed = analyzePolarity('谢谢，但我已经投诉过了，没一点用');
  assert(mixed.score >= NEGATIVE_THRESHOLD, '礼貌 + 抱怨仍应判为负面');
});

test('一致性护栏：正向情绪不得与中/高预警共存', () => {
  // 构造「有曝光威胁（升级信号）」但含礼貌词的消息，不允许输出「平静（高预警）」
  const cases = ['谢谢，不过再拖我就发小红书曝光', '好的，我要投诉到12315'];
  for (const t of cases) {
    const e = detectEmotion(t);
    assert(!(POSITIVE_KEYS.includes(e.key) && e.level !== '低'),
      `「${t}」不得输出 ${e.label}（${e.level}）这种自相矛盾的组合`);
  }
});

test('待确认：仅在没有正负证据时出现，且置信度低', () => {
  const e = detectEmotion('我要退款');
  if (e.label === UNSURE_EMOTION.label) {
    assert(e.confidence <= 0.4, '待确认必须带低置信度');
    eq(e.level, '低');
  }
  // 无论如何不得出现「待确认（高预警）」矛盾组合
  const e2 = detectEmotion('再拖我就曝光你们');
  assert(!(e2.label === '待确认' && e2.level === '高'), '待确认不得配高预警');
});

test('可解释：每个判定都能说明依据', () => {
  const e = detectEmotion('笑死，这就是你们的售后');
  assert(e.source === 'polarity', '应由极性层判定');
  assert(e.reason.length > 0, '必须给出依据');
  includes(e.reason, '负面表达模式');
  assert(typeof e.polarity === 'number' && e.polarity > 0, '应给出极性分数');
});

test('领域缺口回归：破损 / 物流停滞 / 无所谓', () => {
  eq(detectEmotion('包裹破损了，里面的面霜都漏了').label, '不满', '商品损毁应判不满');
  eq(detectEmotion('快递停在中转站两天没动了').label, '催促', '物流停滞应判催促');
  eq(detectEmotion('无所谓了，你们看着办吧').label, '无力', '放弃表达应判无力');
});

test('威胁曝光应判愤怒而非不满', () => {
  const e = detectEmotion('再拖着不处理我就发微博曝光');
  eq(e.label, '愤怒', '公开曝光威胁属于愤怒');
  eq(e.level, '高');
});
