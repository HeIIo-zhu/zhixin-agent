#!/usr/bin/env node
/**
 * 大模型接入探针 —— 验证 Key / 网络 / 模型名 / JSON 模式是否真的可用。
 *
 * 用法：
 *   node scripts/probe-llm.mjs                 # 探测所有已配置的底座
 *   node scripts/probe-llm.mjs deepseek        # 只探测指定底座
 *
 * Windows PowerShell 配置示例：
 *   $env:DEEPSEEK_API_KEY="sk-..."
 *   node scripts/probe-llm.mjs
 *
 * 它会做两件事：
 *   ① 连通性探针：一次最小请求，确认鉴权与网络
 *   ② 真实分析：用项目提示词跑一条样例消息，打印原始返回与规范化结果
 */
import { createLLMClient, diagnoseError } from '../src/llm/client.js';
import { PROVIDER_PRESETS, config, resolveProvider } from '../src/config.js';
import { SYSTEM_PROMPT, buildUserPrompt } from '../src/llm/prompt.js';
import { parseJSONLoose, normalizeAnalysis } from '../src/domain/schema.js';
import { analyzeWithRules } from '../src/domain/rules.js';

const hint = diagnoseError;

const SAMPLE = '我上周买的面霜用了之后脸上红肿发痒，要退款，再拖我就发小红书曝光了';
const SAMPLE_CTX = {
  customer: { name: '林晓雅', level: 'VIP', skinType: '敏感肌', tags: ['易过敏', '小红书KOC'], historySummary: '曾2次因过敏申请售后' },
  order: { orderId: 'O2025091801', productName: '臻白焕亮面霜 50g', status: '已签收', batchNo: 'B20250812' },
  tickets: [{ type: '退款', status: '待处理' }],
  sessions: [{}, {}]
};

const only = process.argv[2];
const targets = only ? [only] : config.providerOrder;

const line = '─'.repeat(70);

console.log('');
console.log('  知心 · 大模型接入探针');
console.log('  ' + line);
console.log('  生效底座  : ' + resolveProvider() + '（ZHIXIN_PROVIDER=' + config.provider + '）');
console.log('  超时/重试 : ' + config.llm.timeoutMs + 'ms / ' + config.llm.maxRetries + ' 次');
console.log('  ' + line);

let anyOk = false, anyTried = false;

for (const name of targets) {
  const preset = PROVIDER_PRESETS[name];
  if (!preset) { console.log(`\n  ? 未知底座「${name}」，跳过`); continue; }

  const envName = name === 'qwen' ? 'DASHSCOPE_API_KEY' : 'DEEPSEEK_API_KEY';
  console.log(`\n  【${name}】`);
  console.log(`    baseUrl : ${preset.baseUrl}`);
  console.log(`    model   : ${preset.model}`);

  if (!preset.apiKey) {
    console.log(`    Key     : ✗ 未配置 —— 设置环境变量 ${envName} 后重试`);
    continue;
  }
  anyTried = true;
  console.log(`    Key     : ✓ 已配置（${preset.apiKey.slice(0, 6)}…${preset.apiKey.slice(-4)}，长度 ${preset.apiKey.length}）`);

  const client = createLLMClient({
    baseUrl: preset.baseUrl, apiKey: preset.apiKey, model: preset.model,
    timeoutMs: config.llm.timeoutMs, maxRetries: config.llm.maxRetries,
    onRetry: i => console.log(`      ↻ 第 ${i.attempt} 次重试（HTTP ${i.status || '-'}，等待 ${i.waitMs}ms）`)
  });

  // ① 连通性
  try {
    const p = await client.probe();
    console.log(`    ① 连通性 : ✓ ${p.latencyMs}ms  模型=${p.model}  回复=${JSON.stringify(p.content)}`);
    if (p.usage) console.log(`               tokens: 输入 ${p.usage.prompt_tokens ?? '-'} / 输出 ${p.usage.completion_tokens ?? '-'}`);
    anyOk = true;
  } catch (e) {
    console.log(`    ① 连通性 : ✗ HTTP ${e.status || '-'} ${e.message.slice(0, 160)}`);
    console.log(`       建议   : ${hint(e)}`);
    continue;
  }

  // ② 真实分析 + 规范化
  const t0 = Date.now();
  try {
    const res = await client.chat({
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt({ text: SAMPLE, ...SAMPLE_CTX }) }
      ],
      temperature: 0.2,
      jsonMode: true
    });
    const latency = Date.now() - t0;
    console.log(`    ② 分析   : ✓ ${latency}ms  返回 ${res.content.length} 字`);
    if (res.usage) console.log(`               tokens: 输入 ${res.usage.prompt_tokens ?? '-'} / 输出 ${res.usage.completion_tokens ?? '-'}`);

    const parsed = parseJSONLoose(res.content);
    if (!parsed) {
      console.log('       ⚠ 返回内容无法解析为 JSON，原始输出：');
      console.log('       ' + res.content.slice(0, 300).replace(/\n/g, '\n       '));
      console.log(`       建议   : ${hint(new Error('json parse'))}`);
    } else {
      const { analysis, issues } = normalizeAnalysis(parsed, analyzeWithRules(SAMPLE, { stats: {} }));
      console.log(`       情绪=${analysis.emotion.label}（${analysis.emotion.level}）  意图=${analysis.intent.label}  核心问题=${analysis.coreIssue}`);
      console.log(`       风险=${(analysis.risks || []).map(r => r.type).join('、') || '无'}`);
      console.log(`       话术=${(analysis.llmEmpathy || '').slice(0, 40) || '（未返回）'}`);
      if (issues.length) console.log(`       ⚠ 规范化修正 ${issues.length} 处：${issues.join('；')}`);
    }
  } catch (e) {
    console.log(`    ② 分析   : ✗ HTTP ${e.status || '-'} ${e.message.slice(0, 160)}`);
    console.log(`       建议   : ${hint(e)}`);
  }
}

console.log('\n  ' + line);
if (!anyTried) {
  console.log('  没有可探测的底座。请先设置环境变量：');
  console.log('    DeepSeek : $env:DEEPSEEK_API_KEY="sk-..."');
  console.log('    Qwen     : $env:DASHSCOPE_API_KEY="sk-..."');
  console.log('  项目在没有 Key 时会自动使用规则引擎，功能不受影响。');
  process.exit(2);
}
console.log(anyOk ? '  ✅ 至少一个底座可用' : '  ❌ 所有底座均不可用，请按上面的建议排查');
console.log('  ' + line + '\n');
process.exit(anyOk ? 0 : 1);
