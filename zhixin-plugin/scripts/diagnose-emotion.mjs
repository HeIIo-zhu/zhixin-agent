#!/usr/bin/env node
/**
 * 情绪判定诊断工具 —— 用真实语料检验规则引擎，暴露误判。
 *
 * 用法：node scripts/diagnose-emotion.mjs
 * 语料：src/eval/emotion-corpus.json（与 tests/unit-emotion.test.js 共用同一份，避免口径漂移）
 *
 * 用途：调整词典或权重后用它做回归，确认"改好了 A 却没弄坏 B"。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectEmotion, analyzePolarity, extractSignals } from '../src/domain/rules.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'eval', 'emotion-corpus.json'), 'utf8'));

const NEGATIVE = new Set(['愤怒', '不满', '委屈', '失望', '催促', '焦虑', '无力']);

let negOk = 0, negTotal = 0, calmOk = 0, calmTotal = 0;
const fails = [];

console.log('');
console.log('  情绪判定诊断 —— 规则引擎');
console.log('  语料：' + CORPUS.name + '@' + CORPUS.version + '（' + CORPUS.rows.length + ' 条）');
console.log('  ' + '─'.repeat(78));
console.log('  ' + '语料'.padEnd(30, '　') + '判定结果');
console.log('  ' + '─'.repeat(78));

for (const row of CORPUS.rows) {
  const e = detectEmotion(row.text);
  const sig = extractSignals(row.text);
  const p = analyzePolarity(row.text);
  const isNeg = NEGATIVE.has(e.label);
  let ok;
  if (row.expect === 'negative') { negTotal++; ok = isNeg; if (ok) negOk++; }
  else { calmTotal++; ok = !isNeg; if (ok) calmOk++; }
  if (!ok) fails.push({ ...row, got: e.label, level: e.level });

  const mark = ok ? '  ' : '✗ ';
  const reason = [
    sig.escalated.length ? '舆情' : '', sig.strongNegative.length ? '强负面' : '',
    sig.repeat.length ? '重复' : '', sig.harm.length ? '损伤' : '',
    p.damage.length ? '损毁' : '', p.sarcasm.length ? '讽刺' : '',
    p.complaint.length ? '抱怨' : '', p.demand.length ? '施压' : '',
    p.giveUpThreat.length ? '威胁' : '', p.punctRage ? '标点' : ''
  ].filter(Boolean).join('/') || '无';

  console.log(mark + row.text.padEnd(28, '　').slice(0, 28) + '  →  ' +
    (e.label + '（' + e.level + '）').padEnd(12, '　') +
    ' 极性' + String(p.score).padStart(4) + '  ' + reason);
}

const pct = (a, b) => (b ? (a / b * 100).toFixed(1) : '—') + '%';
console.log('  ' + '─'.repeat(78));
console.log(`  负面识别率（该生气要生气）  : ${negOk}/${negTotal} = ${pct(negOk, negTotal)}`);
console.log(`  平和保持率（不该生气别误伤）: ${calmOk}/${calmTotal} = ${pct(calmOk, calmTotal)}`);
console.log('');

if (fails.length) {
  console.log('  误判明细：');
  for (const f of fails) {
    console.log(`    [${f.expect === 'negative' ? '应判负面' : '应判平和'}] 「${f.text}」 → 判成了 ${f.got}（${f.level}）`);
  }
  console.log('');
  process.exit(1);
}
