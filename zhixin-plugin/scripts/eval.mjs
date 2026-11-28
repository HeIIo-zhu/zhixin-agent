#!/usr/bin/env node
/**
 * 评测脚本：打印指标报告与逐类明细。
 * 用法：node scripts/eval.mjs [rules|qwen|deepseek]
 */
import { runEvaluation, formatReport } from '../src/eval/index.js';
import { providerSummary } from '../src/config.js';

const provider = process.argv[2] || 'rules';

console.log('');
console.log('  知心插件 · 分析质量评测');
console.log('  ' + '─'.repeat(64));

if (provider !== 'rules') {
  const s = providerSummary();
  const has = s.available.find(x => x.provider === provider)?.hasKey;
  if (!has) {
    console.error(`  ✗ 未配置 ${provider} 的 API Key，无法评测该底座。请设置环境变量后重试。`);
    console.error('    可用底座：' + s.available.map(x => `${x.provider}${x.hasKey ? '(已配置)' : ''}`).join(', '));
    process.exit(2);
  }
}

const result = await runEvaluation({ provider });

console.log('');
console.log(formatReport(result));
console.log('');
console.log('  ' + '─'.repeat(64));
console.log('  说明：' + (result.datasetNote || ''));

console.log('');
console.log('  逐类情绪指标（precision / recall / F1 / support）');
console.log('  ' + '─'.repeat(64));
const rows = Object.entries(result.emotionMetrics).sort((a, b) => b[1].support - a[1].support);
const pct = v => (v * 100).toFixed(0).padStart(3) + '%';
for (const [label, m] of rows) {
  console.log(`  ${label.padEnd(4, '　')}  P ${pct(m.precision)}   R ${pct(m.recall)}   F1 ${pct(m.f1)}   n=${m.support}`);
}

console.log('');
console.log('  意图指标');
console.log('  ' + '─'.repeat(64));
for (const [label, m] of Object.entries(result.intentMetrics).sort((a, b) => b[1].support - a[1].support)) {
  console.log(`  ${label.padEnd(6, '　')}  P ${pct(m.precision)}   R ${pct(m.recall)}   F1 ${pct(m.f1)}   n=${m.support}`);
}

console.log('');
console.log('  三级预警混淆矩阵（行=金标，列=预测）');
console.log('  ' + '─'.repeat(64));
const levels = ['低', '中', '高'];
console.log('         ' + levels.map(l => l.padStart(6)).join(''));
for (const g of levels) {
  console.log(`  金标${g}  ` + levels.map(p => String(result.levelConfusion[g][p]).padStart(6)).join(''));
}

const wrong = result.rows.filter(r => !r.emotionHit || !r.intentHit || !r.levelHit);
if (wrong.length) {
  console.log('');
  console.log(`  未完全命中的样例（${wrong.length} 条）`);
  console.log('  ' + '─'.repeat(64));
  for (const r of wrong) {
    const flags = [
      r.emotionHit ? null : `情绪 ${r.goldEmotion}→${r.predEmotion}`,
      r.intentHit ? null : `意图 ${r.goldIntent}→${r.predIntent}`,
      r.levelHit ? null : `预警 ${r.goldLevel}→${r.predLevel}`
    ].filter(Boolean).join('；');
    console.log(`  ${r.id}  ${r.text}`);
    console.log(`       ${flags}`);
  }
}
console.log('');
