#!/usr/bin/env node
/**
 * 真实底座 · HTTP 端到端验证
 *
 * 与 verify-llm-e2e.mjs 的区别：那个验证「分析库」，这个验证「服务端完整链路」——
 *   HTTP → 鉴权 → 适配器 → 跨源上下文 → 分析服务 → 真实大模型 → 规范化 → SQLite 落库 → 指标
 *
 * 用法：
 *   $env:DEEPSEEK_API_KEY="sk-..."; node scripts/verify-llm-http.mjs
 *   $env:DASHSCOPE_API_KEY="sk-..."; node scripts/verify-llm-http.mjs
 */
const KEY_QWEN = process.env.DASHSCOPE_API_KEY || '';
const KEY_DEEPSEEK = process.env.DEEPSEEK_API_KEY || '';
const provider = KEY_QWEN ? 'qwen' : KEY_DEEPSEEK ? 'deepseek' : null;

if (!provider) {
  console.error('\n  ✗ 未提供 DASHSCOPE_API_KEY 或 DEEPSEEK_API_KEY，无法验证真实底座\n');
  process.exit(2);
}

process.env.ZHIXIN_PROVIDER = provider;
process.env.ZHIXIN_DB_PATH = process.env.ZHIXIN_DB_PATH || 'var/verify-live.db';

const { start } = await import('../src/server/index.js');
const { config } = await import('../src/config.js');
const store = await import('../src/store/db.js');

const line = '─'.repeat(72);
let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  \u2713 ' + label + (extra ? '  \u2192 ' + extra : '')); }
  else { fail++; console.log('  \u2717 ' + label + (extra ? '  \u2192 ' + extra : '')); }
};

const server = await start({ port: 0, host: '127.0.0.1' });
const base = `http://127.0.0.1:${server.address().port}`;
const api = (p, { method = 'GET', body } = {}) => fetch(base + p, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token },
  body: body ? JSON.stringify(body) : undefined
});

console.log('');
console.log('  知心 · 真实底座 HTTP 端到端验证');
console.log('  ' + line);
console.log('  底座   : ' + provider);
console.log('  服务   : ' + base);
console.log('  数据库 : ' + config.dbPath);
console.log('  ' + line);

try {
  // ① 探针接口
  const pr = await api('/api/v1/probe', { method: 'POST', body: { provider } });
  const probe = await pr.json();
  ok(pr.status === 200 && probe.ok === true, 'POST /api/v1/probe 连通', `${probe.latencyMs}ms · ${probe.model}`);
  if (!probe.ok) console.log('      失败详情：' + JSON.stringify(probe).slice(0, 300));

  // ② 完整分析链路
  const sess = (await (await api('/api/v1/sessions', { method: 'POST', body: { customerId: 'C1001' } })).json()).session;
  ok(!!sess.id, '创建会话', sess.id);

  const ar = await api(`/api/v1/sessions/${sess.id}/analyze`, {
    method: 'POST',
    body: { text: '我上周买的面霜用了之后脸上红肿发痒，要退款，再拖我就发小红书曝光了' }
  });
  const payload = await ar.json();
  ok(ar.status === 200, 'POST /analyze 返回 200');
  ok(payload.analysis.provider === provider, '使用真实底座而非规则引擎', payload.analysis.provider);
  ok(payload.analysis.degraded === false, '未降级', payload.analysis.degradedReason || '—');
  ok(!!payload.analysis.emotion?.label, '返回情绪标签', `${payload.analysis.emotion.emoji}${payload.analysis.emotion.label}(${payload.analysis.emotion.level})`);
  ok(!!payload.analysis.coreIssue, '返回核心问题', payload.analysis.coreIssue);
  ok(payload.analysis.risks.length > 0, '识别出风险', payload.analysis.risks.map(r => r.type).join('、'));
  ok(payload.knowledge.length > 0, 'BM25 命中知识', payload.knowledge.map(k => k.title).slice(0, 2).join(' / '));
  ok(payload.replies.length >= 2, '生成话术', payload.replies.length + ' 条');
  ok(payload.timeline.length > 0, '构建统一时间轴', payload.timeline.length + ' 条');
  console.log(`      耗时 ${payload.analysis.latencyMs}ms · tokens ${payload.analysis.usage?.prompt_tokens ?? '-'}/${payload.analysis.usage?.completion_tokens ?? '-'}`);

  // ③ 落库与读回
  const ctx = await (await api(`/api/v1/sessions/${sess.id}/context`)).json();
  ok(ctx.analysis?.provider === provider, '分析结果已落库并可读回');

  // ④ 业务动作仍可用
  const rr = await (await api(`/api/v1/sessions/${sess.id}/actions`, { method: 'POST', body: { action: 'refund' } })).json();
  ok(rr.result?.ok === true, '适配器业务动作（退款）可用', rr.result?.refundId);

  // ⑤ 指标
  const m = (await (await api('/api/v1/metrics')).json()).runtime;
  ok(m.degradationRate === 0, '降级率为 0', `${m.analyzed} 次分析 / 平均 ${m.avgLatencyMs}ms`);
} finally {
  await new Promise(r => server.close(r));
  store.closeDb();
}

console.log('  ' + line);
console.log(fail === 0 ? `  ✅ HTTP 端到端验证通过（${pass} 项）` : `  ❌ 失败 ${fail} 项 / 共 ${pass + fail} 项`);
console.log('  ' + line + '\n');
process.exit(fail === 0 ? 0 : 1);
