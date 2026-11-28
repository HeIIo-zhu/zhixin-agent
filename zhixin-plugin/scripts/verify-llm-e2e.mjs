#!/usr/bin/env node
/**
 * 真实大模型端到端验证 —— 跑通并留档。
 *
 * 与 probe-llm.mjs 的区别：探针只确认"能不能连"，本脚本验证"接进去以后效果如何"：
 *   ① 连通性 + 延迟
 *   ② 用**真实分析链路**（analyzeMessage）跑多条样例，覆盖高危/平静/重复退款等类型
 *   ③ 对比「模型结果」与「规则引擎结果」，看模型是否真的带来增益
 *   ④ 把原始返回、耗时、token 消耗、规范化修正项写成 Markdown 报告留档
 *
 * 用法：
 *   $env:DEEPSEEK_API_KEY="sk-..."; node scripts/verify-llm-e2e.mjs deepseek
 *   $env:DASHSCOPE_API_KEY="sk-..."; node scripts/verify-llm-e2e.mjs qwen
 *   node scripts/verify-llm-e2e.mjs            # 自动选择已配置的底座
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLLMClient, diagnoseError } from '../src/llm/client.js';
import { PROVIDER_PRESETS, config, resolveProvider } from '../src/config.js';
import { analyzeMessage } from '../src/service/analysis.js';
import { analyzeWithRules } from '../src/domain/rules.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs');

/** 覆盖不同情绪/意图/风险类型的样例 */
const CASES = [
  {
    id: 'A-高危舆情',
    text: '我上周买的面霜用了之后脸上红肿发痒，要退款，再拖我就发小红书曝光了',
    ctx: {
      customer: { name: '林晓雅', level: 'VIP', skinType: '敏感肌', tags: ['易过敏', '小红书KOC'], historySummary: '曾2次因过敏申请售后' },
      order: { orderId: 'O2025091801', productName: '臻白焕亮面霜 50g', status: '已签收', batchNo: 'B20250812' },
      tickets: [{ type: '退款', status: '待处理' }], sessions: [{}]
    },
    stats: { ticketCount: 1, refundCount: 1, sessionCount: 1 }
  },
  {
    id: 'B-重复退款',
    text: '第三次了！这修复面霜还是过敏，我要退款，你们到底行不行',
    ctx: {
      customer: { name: '王梦洁', level: '普通会员', skinType: '混合肌', tags: ['频繁退款'], historySummary: '近90天3次退款' },
      order: { orderId: 'O2025100801', productName: '修复面霜 50g', status: '已签收', batchNo: 'B20250920' },
      tickets: [{ type: '退款', status: '待处理' }, { type: '退款', status: '已闭环' }, { type: '退款', status: '已闭环' }],
      sessions: [{}]
    },
    stats: { ticketCount: 3, refundCount: 3, sessionCount: 1 }
  },
  {
    id: 'C-平静咨询',
    text: '你好，我是干皮敏感肌，想问问你们这款抗老精华适合我吗？',
    ctx: {
      customer: { name: '陈静怡', level: '新客', skinType: '干皮敏感肌', tags: ['护肤新手'], historySummary: '首次咨询抗老精华' },
      order: { orderId: 'O2025101101', productName: '抗老紧致精华 30ml', status: '已签收', batchNo: 'B20250928' },
      tickets: [], sessions: []
    },
    stats: { ticketCount: 0, refundCount: 0, sessionCount: 0 }
  },
  {
    id: 'D-隐性愤怒',
    text: '你们这是什么服务态度？我不想再听你说抱歉了',
    ctx: {
      customer: { name: '赵一凡', level: '白银会员', skinType: '油皮', tags: ['时间敏感', '微博活跃'], historySummary: '曾因物流问题微博投诉1次' },
      order: { orderId: 'O2025101001', productName: '控油水乳套装', status: '运输中', batchNo: 'B20250915' },
      tickets: [{ type: '物流催办', status: '待处理' }], sessions: [{}, {}]
    },
    stats: { ticketCount: 1, refundCount: 0, sessionCount: 2 }
  }
];

const want = process.argv[2];
const provider = want || resolveProvider();

if (provider === 'rules') {
  console.error('\n  ✗ 没有可用的底座。请先设置环境变量：');
  console.error('      $env:DEEPSEEK_API_KEY="sk-..."');
  console.error('      $env:DASHSCOPE_API_KEY="sk-..."\n');
  process.exit(2);
}

const preset = PROVIDER_PRESETS[provider];
if (!preset || !preset.apiKey) {
  console.error(`\n  ✗ 底座「${provider}」未配置 API Key\n`);
  process.exit(2);
}

const client = createLLMClient({
  baseUrl: preset.baseUrl, apiKey: preset.apiKey, model: preset.model,
  timeoutMs: config.llm.timeoutMs, maxRetries: config.llm.maxRetries
});

const line = '─'.repeat(72);
console.log('');
console.log('  知心 · 真实大模型端到端验证');
console.log('  ' + line);
console.log('  底座      : ' + provider);
console.log('  baseUrl   : ' + preset.baseUrl);
console.log('  model     : ' + preset.model);
console.log('  超时/重试 : ' + config.llm.timeoutMs + 'ms / ' + config.llm.maxRetries + ' 次');
console.log('  ' + line);
console.log('  样例数    : ' + CASES.length + ' 条（覆盖高危舆情 / 重复退款 / 平静咨询 / 隐性愤怒）');

// ① 连通性
let probe = null;
try {
  probe = await client.probe();
  console.log(`  连通性    : ✓ ${probe.latencyMs}ms  模型=${probe.model}  回复=${JSON.stringify(probe.content)}`);
} catch (e) {
  console.log(`  连通性    : ✗ HTTP ${e.status || '-'} ${e.message.slice(0, 200)}`);
  console.log(`  建议      : ${diagnoseError(e)}`);
  process.exit(1);
}

// ② 逐条真实分析
const results = [];
let totalIn = 0, totalOut = 0, degraded = 0;

for (const c of CASES) {
  const t0 = Date.now();
  let r;
  try {
    r = await analyzeMessage(c.text, c.ctx, { stats: c.stats, client, provider });
  } catch (e) {
    console.log(`\n  [${c.id}] ✗ 异常：${e.message}`);
    results.push({ ...c, error: e.message });
    continue;
  }
  const wallMs = Date.now() - t0;
  const a = r.analysis;
  if (a.degraded) degraded++;
  const u = a.usage || {};
  totalIn += u.prompt_tokens || 0;
  totalOut += u.completion_tokens || 0;

  const ruleOnly = analyzeWithRules(c.text, { stats: c.stats });
  results.push({ ...c, r, wallMs, ruleOnly });

  console.log(`\n  [${c.id}] ${c.text.slice(0, 34)}…`);
  console.log(`    模型   : ${a.provider}${a.degraded ? ' (降级!)' : ''}  ${a.latencyMs || wallMs}ms  tokens ${u.prompt_tokens ?? '-'}/${u.completion_tokens ?? '-'}`);
  console.log(`    情绪   : ${a.emotion.emoji || ''}${a.emotion.label}（${a.emotion.level}）  source=${a.emotion.source || '-'} 置信度=${a.confidence}`);
  console.log(`    意图   : ${a.intent.label}（${Math.round((a.intent.confidence || 0) * 100)}%）  核心问题：${a.coreIssue}`);
  console.log(`    风险   : ${(a.risks || []).map(x => x.type + '(' + x.level + ')').join('、') || '无'}`);
  console.log(`    知识   : ${r.knowledge.map(k => k.title).slice(0, 2).join(' / ')}`);
  console.log(`    话术   : ${r.replies.length} 条`);
  if (a.normalizedIssues && a.normalizedIssues.length) {
    console.log(`    ⚠ 规范化修正 ${a.normalizedIssues.length} 处：${a.normalizedIssues.join('；')}`);
  }
  if (a.degraded) console.log(`    ⚠ 降级原因：${a.degradedReason}`);
}

const ok = results.filter(x => !x.error && x.r && !x.r.analysis.degraded).length;

// ③ 写报告
fs.mkdirSync(OUT, { recursive: true });
const stamp = new Date().toISOString();
const md = [];
md.push(`# 真实大模型端到端验证报告\n`);
md.push(`> 由 \`scripts/verify-llm-e2e.mjs\` 自动生成 · ${stamp}\n`);
md.push(`| 项 | 值 |`);
md.push(`|---|---|`);
md.push(`| 底座 | \`${provider}\` |`);
md.push(`| Base URL | \`${preset.baseUrl}\` |`);
md.push(`| 模型 | \`${preset.model}\` |`);
md.push(`| 连通性 | ${probe.latencyMs}ms |`);
md.push(`| 样例数 | ${CASES.length} |`);
md.push(`| 成功（未降级） | ${ok} / ${CASES.length} |`);
md.push(`| 累计 tokens | 输入 ${totalIn} / 输出 ${totalOut} |`);
md.push(`| 超时 / 重试上限 | ${config.llm.timeoutMs}ms / ${config.llm.maxRetries} |`);
md.push('');
md.push(`## 逐条结果\n`);

for (const x of results) {
  md.push(`### ${x.id}`);
  md.push('');
  md.push('**输入**');
  md.push('```');
  md.push(x.text);
  md.push('```');
  if (x.error) { md.push(`**异常**：${x.error}\n`); continue; }
  const a = x.r.analysis;
  md.push(`**模型结果**（${a.provider}${a.degraded ? ' · 已降级' : ''} · ${a.latencyMs || x.wallMs}ms · tokens ${a.usage?.prompt_tokens ?? '-'}/${a.usage?.completion_tokens ?? '-'}）`);
  md.push('');
  md.push(`| 字段 | 模型输出 | 规则引擎输出 |`);
  md.push(`|---|---|---|`);
  md.push(`| 情绪 | ${a.emotion.emoji || ''}${a.emotion.label}（${a.emotion.level}） | ${x.ruleOnly.emotion.emoji}${x.ruleOnly.emotion.label}（${x.ruleOnly.emotion.level}） |`);
  md.push(`| 意图 | ${a.intent.label} | ${x.ruleOnly.intent.label} |`);
  md.push(`| 核心问题 | ${a.coreIssue} | ${x.ruleOnly.coreIssue} |`);
  md.push(`| 风险 | ${(a.risks || []).map(r => r.type).join('、') || '无'} | ${x.ruleOnly.risks.map(r => r.type).join('、') || '无'} |`);
  md.push('');
  md.push(`- 判定来源：\`${a.emotion.source || '-'}\`　置信度：${a.confidence}`);
  if (a.emotion.reason) md.push(`- 情绪依据：${a.emotion.reason}`);
  if (a.normalizedIssues?.length) md.push(`- ⚠ 规范化修正：${a.normalizedIssues.join('；')}`);
  if (a.degraded) md.push(`- ⚠ 降级原因：${a.degradedReason}（HTTP ${a.errorCode || '-'}）`);
  md.push('');
  md.push(`**知识检索**：${x.r.knowledge.map(k => `${k.title}(${k.score})`).join('、') || '无'}`);
  md.push('');
  md.push(`**推荐话术**`);
  for (const s of x.r.replies) md.push(`- **${s.tag}**：${s.text}`);
  md.push('');
  if (a.llmEmpathy || a.llmSuggestion) {
    md.push(`**模型起草的原始话术**`);
    if (a.llmEmpathy) md.push(`- 共情：${a.llmEmpathy}`);
    if (a.llmSuggestion) md.push(`- 建议：${a.llmSuggestion}`);
    md.push('');
  }
  md.push('---\n');
}

const file = path.join(OUT, `llm-verification-${provider}.md`);
fs.writeFileSync(file, md.join('\n'), 'utf8');

console.log('\n  ' + line);
console.log(`  成功（未降级）: ${ok} / ${CASES.length}`);
console.log(`  累计 tokens   : 输入 ${totalIn} / 输出 ${totalOut}`);
console.log(`  报告已写入    : ${path.relative(ROOT, file)}`);
console.log('  ' + line + '\n');

process.exit(ok === CASES.length ? 0 : 1);
