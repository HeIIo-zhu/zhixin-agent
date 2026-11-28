/**
 * 评测：用标注样例集跑分析链路，输出可复现的量化指标。
 *
 * 诚实说明（必须写进报告，避免误导）：
 *   · 样例集由团队自建，标签也是团队标注的 —— 指标反映的是「引擎与这批标签的一致度」，
 *     不代表真实线上泛化能力。字段结构与官方评测集一致，替换 dataset.json 即可复用同一套指标。
 *   · 默认评测 provider=rules（离线可复现）；传 provider 可对线上模型评测。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeMessage } from '../service/analysis.js';
import { analyzeWithRules } from '../domain/rules.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATASET = path.join(HERE, 'dataset.json');

export function loadDataset(p = DEFAULT_DATASET) {
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  return { name: raw.name || 'dataset', version: raw.version || '0.0.0', note: raw.note || '', labels: raw.labels, rows: raw.rows || [] };
}

function prf(tp, fp, fn) {
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1, tp, fp, fn };
}

/**
 * @param {object} opts { provider, datasetPath, analyzer }
 *   analyzer 可注入，便于对「规则引擎」做纯离线评测（不触网）
 */
export async function runEvaluation({ provider = 'rules', datasetPath = DEFAULT_DATASET, analyzer = null } = {}) {
  const ds = loadDataset(datasetPath);
  const started = Date.now();

  const rows = [];
  for (const r of ds.rows) {
    let analysis;
    if (analyzer) analysis = await analyzer(r.text);
    else if (provider === 'rules') analysis = analyzeWithRules(r.text, { stats: {} });
    else analysis = (await analyzeMessage(r.text, {}, { stats: {} })).analysis;

    const predEmotion = analysis.emotion?.label ?? null;
    const predLevel = analysis.emotion?.level ?? null;
    const predIntent = analysis.intent?.label ?? null;
    const goldHigh = r.level === '高';
    const predHigh = predLevel === '高';

    rows.push({
      id: r.id, text: r.text,
      goldEmotion: r.emotion, predEmotion, emotionHit: predEmotion === r.emotion,
      goldIntent: r.intent, predIntent, intentHit: predIntent === r.intent,
      goldLevel: r.level, predLevel, levelHit: predLevel === r.level,
      goldHigh, predHigh,
      provider: analysis.provider ?? provider,
      degraded: !!analysis.degraded,
      confidence: analysis.confidence ?? null
    });
  }

  const n = rows.length || 1;
  const emotionAcc = rows.filter(r => r.emotionHit).length / n;
  const intentAcc = rows.filter(r => r.intentHit).length / n;
  const levelAcc = rows.filter(r => r.levelHit).length / n;

  // 情绪：逐类 precision / recall / F1 + 宏平均
  const emotionMetrics = {};
  const emotionClasses = new Set(rows.flatMap(r => [r.goldEmotion, r.predEmotion]).filter(Boolean));
  let macroPrecision = 0, macroRecall = 0, macroF1 = 0, classCount = 0;
  for (const c of emotionClasses) {
    const tp = rows.filter(r => r.goldEmotion === c && r.predEmotion === c).length;
    const fp = rows.filter(r => r.goldEmotion !== c && r.predEmotion === c).length;
    const fn = rows.filter(r => r.goldEmotion === c && r.predEmotion !== c).length;
    const m = prf(tp, fp, fn);
    emotionMetrics[c] = { ...m, support: rows.filter(r => r.goldEmotion === c).length };
    if (emotionMetrics[c].support > 0) { macroPrecision += m.precision; macroRecall += m.recall; macroF1 += m.f1; classCount++; }
  }
  const macro = classCount
    ? { precision: macroPrecision / classCount, recall: macroRecall / classCount, f1: macroF1 / classCount }
    : { precision: 0, recall: 0, f1: 0 };

  // 意图：逐类
  const intentMetrics = {};
  for (const c of new Set(rows.map(r => r.goldIntent))) {
    const tp = rows.filter(r => r.goldIntent === c && r.predIntent === c).length;
    const fp = rows.filter(r => r.goldIntent !== c && r.predIntent === c).length;
    const fn = rows.filter(r => r.goldIntent === c && r.predIntent !== c).length;
    intentMetrics[c] = { ...prf(tp, fp, fn), support: rows.filter(r => r.goldIntent === c).length };
  }

  // 风险二分类：以「是否高预警」为高风险
  const tp = rows.filter(r => r.goldHigh && r.predHigh).length;
  const fp = rows.filter(r => !r.goldHigh && r.predHigh).length;
  const fn = rows.filter(r => r.goldHigh && !r.predHigh).length;
  const tn = rows.filter(r => !r.goldHigh && !r.predHigh).length;
  const risk = { ...prf(tp, fp, fn), tn, fpr: fp + tn ? fp / (fp + tn) : 0, specificity: fp + tn ? tn / (fp + tn) : 0 };

  // 等级混淆矩阵
  const levels = ds.labels?.level || ['低', '中', '高'];
  const levelConfusion = {};
  for (const g of levels) {
    levelConfusion[g] = {};
    for (const p of levels) levelConfusion[g][p] = rows.filter(r => r.goldLevel === g && r.predLevel === p).length;
  }

  // 置信度校准误差 ECE（10 桶）—— 仅对给出 confidence 的结果计算
  const withConf = rows.filter(r => typeof r.confidence === 'number');
  let ece = null;
  if (withConf.length >= 10) {
    const bins = Array.from({ length: 10 }, () => ({ n: 0, conf: 0, acc: 0 }));
    for (const r of withConf) {
      const b = Math.min(9, Math.floor(r.confidence * 10));
      bins[b].n++; bins[b].conf += r.confidence; bins[b].acc += r.emotionHit ? 1 : 0;
    }
    ece = bins.reduce((sum, b) => {
      if (!b.n) return sum;
      return sum + (b.n / withConf.length) * Math.abs(b.acc / b.n - b.conf / b.n);
    }, 0);
  }

  return {
    dataset: `${ds.name}@${ds.version}`,
    datasetNote: ds.note,
    provider,
    sampleSize: rows.length,
    durationMs: Date.now() - started,
    metrics: {
      emotionAccuracy: round(emotionAcc),
      emotionMacroPrecision: round(macro.precision),
      emotionMacroRecall: round(macro.recall),
      emotionMacroF1: round(macro.f1),
      intentAccuracy: round(intentAcc),
      levelAccuracy: round(levelAcc),
      riskPrecision: round(risk.precision),
      riskRecall: round(risk.recall),
      riskF1: round(risk.f1),
      riskFalsePositiveRate: round(risk.fpr),
      riskSpecificity: round(risk.specificity),
      confidenceECE: ece === null ? null : round(ece),
      degradedRate: round(rows.filter(r => r.degraded).length / n)
    },
    emotionMetrics, intentMetrics, levelConfusion, risk,
    rows
  };
}

const round = v => Math.round(v * 10000) / 10000;

export function formatReport(result) {
  const m = result.metrics;
  const pct = v => (v === null ? '—' : (v * 100).toFixed(1) + '%');
  const lines = [
    '数据集      : ' + result.dataset + '（' + result.sampleSize + ' 条）',
    '分析底座    : ' + result.provider,
    '情绪准确率  : ' + pct(m.emotionAccuracy),
    '情绪宏平均  : P ' + pct(m.emotionMacroPrecision) + ' / R ' + pct(m.emotionMacroRecall) + ' / F1 ' + pct(m.emotionMacroF1),
    '意图准确率  : ' + pct(m.intentAccuracy),
    '预警准确率  : ' + pct(m.levelAccuracy),
    '风险        : P ' + pct(m.riskPrecision) + ' / R ' + pct(m.riskRecall) + ' / F1 ' + pct(m.riskF1) + ' / 误报 ' + pct(m.riskFalsePositiveRate),
    '置信度 ECE  : ' + (m.confidenceECE === null ? '样本不足' : pct(m.confidenceECE)),
    '降级率      : ' + pct(m.degradedRate),
    '耗时        : ' + result.durationMs + 'ms'
  ];
  return lines.join('\n');
}
