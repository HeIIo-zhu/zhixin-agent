/**
 * LLM 集成测试：用假 OpenAI 兼容服务器真实检验客户端。
 * 没有 API Key 也能验证「调用路径是否真的能work」—— 这正是集成代码最容易写错的地方。
 */
import { test, assert, eq, includes, approx } from './harness.js';
import { createFakeOpenAI } from './fake-openai.mjs';
import { createLLMClient, LLMError, backoffDelay } from '../src/llm/client.js';
import { parseJSONLoose } from '../src/domain/schema.js';
import { analyzeMessage } from '../src/service/analysis.js';
import { SYSTEM_PROMPT, buildUserPrompt } from '../src/llm/prompt.js';

async function withServer(opts, fn) {
  const fake = createFakeOpenAI(opts);
  const { baseUrl } = await fake.listen();
  try { return await fn({ fake, baseUrl }); }
  finally { await fake.close(); }
}

const clientFor = (baseUrl, extra = {}) => createLLMClient({
  baseUrl, apiKey: 'fake-key', model: 'fake-model', timeoutMs: 3000, maxRetries: 2, ...extra
});

test('LLM 客户端：正常返回并在请求中带上鉴权与模型名', async () => {
  await withServer({}, async ({ fake, baseUrl }) => {
    const r = await clientFor(baseUrl).chat({ messages: [{ role: 'user', content: 'hi' }] });
    eq(fake.calls.length, 1, '上游应收到 1 次请求');
    eq(fake.state.lastAuth, 'Bearer fake-key', '鉴权头必须正确');
    eq(fake.calls[0].body.model, 'fake-model', '模型名必须透传');
    includes(r.content, 'emotion', '应返回内容');
    eq(r.usage.total_tokens, 220, 'usage 应被解析');
  });
});

test('LLM 客户端：429 后按退避重试并最终成功', async () => {
  await withServer({ failTimes: 2 }, async ({ fake, baseUrl }) => {
    const retries = [];
    const r = await clientFor(baseUrl, { onRetry: i => retries.push(i) }).chat({ messages: [{ role: 'user', content: 'hi' }] });
    eq(fake.calls.length, 3, '应为 1 次失败 + 2 次重试');
    eq(retries.length, 2, '重试钩子应触发 2 次');
    eq(retries[0].status, 429, '应识别为 429');
    includes(r.content, 'emotion', '最终应成功');
  });
});

test('LLM 客户端：超出重试上限后抛出可识别的错误', async () => {
  await withServer({ failTimes: 99 }, async ({ fake, baseUrl }) => {
    let err = null;
    try { await clientFor(baseUrl, { maxRetries: 1 }).chat({ messages: [{ role: 'user', content: 'hi' }] }); }
    catch (e) { err = e; }
    assert(err instanceof LLMError, '应抛出 LLMError');
    eq(err.status, 429);
    eq(err.retryable, true);
    eq(err.attempts, 2, '应为 1 次原始 + 1 次重试');
    eq(fake.calls.length, 2);
  });
});

test('LLM 客户端：400 参数错误不重试（避免无效重试放大故障）', async () => {
  await withServer({ mode: 'http400' }, async ({ fake, baseUrl }) => {
    const retries = [];
    let err = null;
    try { await clientFor(baseUrl, { onRetry: i => retries.push(i) }).chat({ messages: [{ role: 'user', content: 'hi' }] }); }
    catch (e) { err = e; }
    eq(err.status, 400);
    eq(err.retryable, false, '400 必须标记为不可重试');
    eq(retries.length, 0, '不应发生重试');
    eq(fake.calls.length, 1, '只允许一次请求');
  });
});

test('LLM 客户端：超时被中止并标记为可重试', async () => {
  await withServer({ delayMs: 400 }, async ({ baseUrl }) => {
    let err = null;
    const t0 = Date.now();
    try { await clientFor(baseUrl, { timeoutMs: 120, maxRetries: 0 }).chat({ messages: [{ role: 'user', content: 'hi' }] }); }
    catch (e) { err = e; }
    assert(err instanceof LLMError, '应抛出 LLMError');
    includes(err.message, '超时');
    eq(err.retryable, true);
    assert(Date.now() - t0 < 900, '应在超时后立刻返回，而不是等到上游响应');
  });
});

test('LLM 客户端：连接失败被归类为可重试网络错误', async () => {
  const client = createLLMClient({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'm', timeoutMs: 800, maxRetries: 0 });
  let err = null;
  try { await client.chat({ messages: [{ role: 'user', content: 'hi' }] }); } catch (e) { err = e; }
  assert(err instanceof LLMError, '应抛出 LLMError');
  eq(err.retryable, true);
});

test('LLM 客户端：SSE 流式逐块产出', async () => {
  await withServer({ mode: 'stream' }, async ({ baseUrl }) => {
    let acc = '';
    for await (const delta of clientFor(baseUrl).chatStream({ messages: [{ role: 'user', content: 'hi' }] })) acc += delta;
    const parsed = parseJSONLoose(acc);
    eq(parsed.emotion.label, '焦虑', '拼接后的流内容应可解析');
    eq(parsed.emotion.level, '高');
  });
});

test('退避函数：有界且带抖动', () => {
  for (let i = 0; i < 8; i++) {
    const d = backoffDelay(i);
    assert(d > 0, '退避必须为正');
    assert(d <= 8000, '退避不得超过上限');
  }
  const samples = new Set(Array.from({ length: 20 }, () => backoffDelay(3)));
  assert(samples.size > 1, '必须带抖动，避免同时重试打垮上游');
});

/* ---------------- 与规范化打通 ---------------- */
test('analyzeMessage：注入真实客户端时走通「调用→解析→规范化」全链路', async () => {
  await withServer({}, async ({ baseUrl }) => {
    const r = await analyzeMessage('面霜用了红肿发痒，要退款', {
      customer: { name: '林晓雅', level: 'VIP', skinType: '敏感肌', tags: [] },
      order: { orderId: 'O2025091801', productName: '面霜', status: '已签收', batchNo: 'B1' },
      tickets: [], sessions: []
    }, { client: clientFor(baseUrl), provider: 'qwen', stats: {} });

    eq(r.analysis.provider, 'qwen', '应使用注入的底座');
    eq(r.analysis.degraded, false, '不应降级');
    eq(r.analysis.emotion.label, '焦虑', '模型标签应被采纳');
    eq(r.analysis.emotion.level, '高');
    eq(r.analysis.coreIssue, '产品过敏要求退款', '应采纳模型抽取的核心问题');
    eq(r.analysis.llmEmpathy.length > 0, true, '应带回模型共情话术');
    eq(r.analysis.usage.total_tokens, 220, '应保留 usage');
    assert(r.knowledge.length > 0, '应有关联知识');
    assert(r.replies.length >= 2, '应生成话术');
    eq(r.replies[0].text.includes('非常抱歉给您带来困扰'), true, '话术优先采用模型版本');
  });
});

test('analyzeMessage：模型返回代码块包裹的 JSON 也能解析', async () => {
  await withServer({ mode: 'fenced' }, async ({ baseUrl }) => {
    const r = await analyzeMessage('再不处理我曝光你们', {}, { client: clientFor(baseUrl), provider: 'qwen', stats: {} });
    eq(r.analysis.emotion.label, '愤怒', '应解析出围栏内的 JSON');
    eq(r.analysis.confidence, 0.92, '置信度 92 应归一化为 0.92');
    eq(r.analysis.risks[0].type, '舆情投诉', '风险别名「舆情」应归一化');
  });
});

test('analyzeMessage：模型输出垃圾时整体降级但不报错', async () => {
  await withServer({ mode: 'malformed-json' }, async ({ baseUrl }) => {
    const r = await analyzeMessage('我要退款', {}, { client: clientFor(baseUrl), provider: 'qwen', stats: {} });
    eq(r.analysis.provider, 'qwen', '仍标注实际使用的底座');
    eq(r.analysis.degraded, false, '规范化失败不等于降级（规则结果已兜底）');
    assert(r.analysis.emotion && r.analysis.intent, '必须返回结构完整结果');
    assert(r.analysis.normalizedIssues.length > 0, '必须记录解析问题');
  });
});

test('analyzeMessage：模型标签全非法时回落规则结果', async () => {
  await withServer({ mode: 'unknown-labels' }, async ({ baseUrl }) => {
    const r = await analyzeMessage('我要退款', {}, { client: clientFor(baseUrl), provider: 'qwen', stats: {} });
    includes(['平静', '不满', '失望', '焦虑', '待确认', '疑惑', '催促'], r.analysis.emotion.label, '应回落到白名单内的标签');
    assert(r.analysis.normalizedIssues.some(i => i.includes('白名单')), '必须记录白名单违规');
  });
});

test('analyzeMessage：上游持续失败 → 标记降级并回落规则引擎', async () => {
  await withServer({ mode: 'http500' }, async ({ baseUrl }) => {
    const r = await analyzeMessage('我要发小红书曝光', {}, {
      client: clientFor(baseUrl, { maxRetries: 0 }), provider: 'qwen', stats: {}
    });
    eq(r.analysis.provider, 'rules', '应回落规则引擎');
    eq(r.analysis.degraded, true, '必须标记为降级');
    eq(r.analysis.attemptedProvider, 'qwen', '必须记录曾尝试的底座');
    eq(r.analysis.errorCode, 500, '必须记录上游状态码');
    assert(r.analysis.degradedReason.length > 0, '必须记录降级原因');
    assert(r.analysis.risks.length > 0, '降级后风险识别仍须可用');
    assert(r.replies.length >= 2, '降级后话术仍须生成');
  });
});

test('提示词：包含全部白名单标签与跨源上下文', () => {
  includes(SYSTEM_PROMPT, '愤怒');
  includes(SYSTEM_PROMPT, '申请退款');
  includes(SYSTEM_PROMPT, '舆情投诉');
  const p = buildUserPrompt({
    text: '要退款',
    customer: { name: '林晓雅', level: 'VIP', skinType: '敏感肌', tags: ['易过敏'], historySummary: '曾2次过敏' },
    order: { orderId: 'O1', productName: '面霜', status: '已签收', batchNo: 'B1' },
    tickets: [{ type: '退款', status: '待处理' }],
    sessions: [{}]
  });
  includes(p, '林晓雅');
  includes(p, '敏感肌');
  includes(p, 'O1');
  includes(p, '退款(待处理)');
  includes(p, '要退款');
});

test('降级路径不依赖网络：空注入直接走规则', async () => {
  const r = await analyzeMessage('快递三天没动了', {}, {});
  eq(r.analysis.provider, 'rules', '不注入客户端且无 key 时应走规则');
  assert(r.analysis.emotion.label, '仍返回完整分析');
});
