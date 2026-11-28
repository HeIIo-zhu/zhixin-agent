/**
 * 分析服务：规则引擎 ↔ 大模型 的编排、知识检索、话术生成、风险派生。
 *
 * 关键设计：**大模型失败不是异常路径，而是降级路径**。
 * 任何 LLM 错误都会保留 attemptedProvider 与 degradedReason 落库，
 * 上层永远拿到一个结构完整的分析结果，插件不会因为模型不可用而白屏。
 */
import { analyzeWithRules, validateRisksAgainstStats } from '../domain/rules.js';
import { normalizeAnalysis, parseJSONLoose } from '../domain/schema.js';
import { SYSTEM_PROMPT, buildUserPrompt, PROMPT_VERSION } from '../llm/prompt.js';
import { createLLMClient } from '../llm/client.js';
import { retrieve } from '../retrieval/index.js';
import { config, resolveProvider, PROVIDER_PRESETS } from '../config.js';
import { TAXONOMY_VERSION } from '../domain/taxonomy.js';

const clients = new Map();

export function getClient(provider) {
  if (clients.has(provider)) return clients.get(provider);
  const preset = PROVIDER_PRESETS[provider];
  if (!preset) throw new Error(`未知 provider：${provider}`);
  const client = createLLMClient({
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    model: preset.model,
    timeoutMs: config.llm.timeoutMs,
    maxRetries: config.llm.maxRetries
  });
  clients.set(provider, client);
  return client;
}

const PROVIDER_LABEL = {
  qwen: 'Qwen（通义千问 · 阿里开源）',
  deepseek: 'DeepSeek（备选底座）',
  rules: '规则兜底引擎（确定性）'
};

/**
 * 核心入口：对一条顾客消息做完整分析。
 * @param {string} text
 * @param {object} promptContext  来自 context.buildContext().promptContext
 * @param {object} [opts] { stats, client, provider }
 *   client 可注入（指向任意 OpenAI 兼容端点），使测试无需伪造环境变量即可验证真实调用与降级路径
 */
export async function analyzeMessage(text, promptContext = {}, opts = {}) {
  const rules = analyzeWithRules(text, { stats: opts.stats || {} });
  const injected = opts.client || null;
  const provider = injected ? (opts.provider || 'qwen') : resolveProvider();

  let analysis = { ...rules, provider: 'rules', providerLabel: PROVIDER_LABEL.rules };
  let llmMeta = null;

  if (provider !== 'rules') {
    const started = Date.now();
    try {
      const client = injected || getClient(provider);
      const res = await client.chat({
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt({ text, ...promptContext }) }
        ],
        temperature: 0.2,
        jsonMode: true
      });
      const parsed = parseJSONLoose(res.content);
      const { analysis: normalized, issues } = normalizeAnalysis(parsed, rules);
      analysis = {
        ...normalized,
        provider,
        providerLabel: PROVIDER_LABEL[provider],
        degraded: false,
        degradedReason: null,
        model: res.model,
        usage: res.usage,
        latencyMs: Date.now() - started,
        normalizedIssues: issues
      };
      llmMeta = { ok: true, issues, latencyMs: analysis.latencyMs, usage: res.usage };
    } catch (err) {
      analysis = {
        ...rules,
        provider: 'rules',
        providerLabel: PROVIDER_LABEL.rules,
        degraded: true,
        degradedReason: err.message,
        attemptedProvider: provider,
        errorCode: err.status || 0,
        latencyMs: Date.now() - started
      };
      llmMeta = { ok: false, error: err.message, status: err.status || 0, retryable: !!err.retryable, latencyMs: analysis.latencyMs };
    }
  }

  analysis.taxonomyVersion = TAXONOMY_VERSION;
  analysis.promptVersion = PROMPT_VERSION;

  // 事实校验：跨源统计类风险必须由数据库统计决定，不接受模型推断
  const guard = validateRisksAgainstStats(analysis.risks, opts.stats || {});
  if (guard.dropped.length) {
    analysis.risks = guard.kept;
    analysis.factGuards = guard.dropped;
  }

  const knowledge = retrieve(text, analysis, { topK: 3 });
  const replies = buildReplies(analysis, promptContext);

  return { analysis, knowledge, replies, llmMeta };
}

/* ---------------- 话术生成 ---------------- */
const EMPATHY = {
  anger: '非常抱歉让您这么生气，换作是我也会很难接受。您先别急，这件事我马上为您优先处理。',
  anxiety: '别担心，我已经在为您跟进这件事了，很快给您一个明确的结果。',
  disappointment: '真的很抱歉让您失望了，您的信任对我们很重要，我一定尽力帮您解决。',
  grievance: '您的感受我们特别理解，这件事确实让您受委屈了，我们一定给您一个交代。',
  confusion: '我来帮您把这个问题讲清楚，稍等，我为您查一下。',
  dissatisfaction: '抱歉没能让您满意，您遇到的问题我马上帮您看看怎么解决。',
  urgency: '理解您着急，我这就帮您加急处理，第一时间给您答复。',
  helpless: '别灰心，我来帮您想办法，我们一步步把问题解决掉。',
  calm: '您好，很高兴为您服务，请问有什么可以帮您？',
  trust: '感谢您一直以来的信任，我们一定不辜负。',
  satisfaction: '谢谢您的认可，我们会继续努力为您提供好服务。',
  joy: '太开心能帮到您啦，祝您购物愉快！',
  // 「待确认」不是情绪类别，而是信号不足。这里给客服一句稳妥的开场，避免猜错情绪反而激化。
  unsure: '我先帮您把情况核实清楚，马上给您答复。'
};

const SOLUTION = {
  refund: ctx => `我已核对订单 ${ctx.orderId}，现在为您发起退款，预计24小时原路到账；同时创建售后工单，2小时内售后专员会主动联系您确认情况。`,
  track: ctx => `我已联系承运商核实订单 ${ctx.orderId} 的节点，目前已为您申请加急催办，预计48小时内更新，更新后第一时间同步您。`,
  consult: ctx => `根据您「${ctx.skinType || '当前'}」肤质的情况，我为您整理了成分与用法建议（见右侧知识条目），使用前建议先耳后试用24小时。`,
  invoice: ctx => `您反馈的赠品/发票问题我已登记为工单并分派处理，稍后同步结果；临期赠品可申请等价补偿。`,
  complaint: ctx => `您的反馈我已记录并升级处理，稍后由资深客服跟进，并给出明确的处理时限。`,
  transfer: ctx => `正在为您转接资深客服，请稍候。`,
  other: ctx => `您反馈的问题我已记录，稍后为您核实并给出明确答复。`
};

/**
 * 生成给客服参考的话术（AI 起草、客服确认，不自动发送给顾客）
 */
export function buildReplies(analysis, promptContext = {}) {
  const { emotion, intent, coreIssue, risks = [] } = analysis;
  const order = promptContext.order || {};
  const customer = promptContext.customer || {};
  const ctx = { orderId: order.orderId || '—', skinType: customer.skinType };

  const out = [];
  out.push({
    id: 'empathy', tag: '安抚话术', title: '先承接情绪',
    text: (analysis.llmEmpathy || EMPATHY[emotion.key] || EMPATHY.calm) +
          `关于您反馈的「${coreIssue}」，我这边已经为您优先处理，请放心。`
  });
  out.push({
    id: 'solution', tag: '解决方案', title: '给出明确动作',
    text: analysis.llmSuggestion || (SOLUTION[intent.key] || SOLUTION.other)(ctx)
  });
  if (emotion.level === '高' || risks.length) {
    const list = risks.map(r => r.type).join('、') || '情绪升级';
    out.push({
      id: 'escalate', tag: '升级处置', title: '主管介入 + 舆情防护',
      text: `检测到「${list}」风险，建议由资深客服接管并向主管报备。${customer.name || '顾客'}，我们非常重视您的体验，会在2小时内给出明确答复与补偿方案。`
    });
  }
  return out;
}

/** 把风险判定转成可落库的风险卡片 */
export function toRiskCards(analysis, ctx, { sessionId, customerId }) {
  const customerName = ctx.customer?.name || '';
  return (analysis.risks || []).map((r, i) => ({
    id: `RC-${sessionId}-${Date.now().toString(36)}-${i}`,
    sessionId, customerId, customerName,
    type: r.type,
    level: r.level,
    title: riskTitle(r.type, customerName, analysis.coreIssue),
    detail: r.reason,
    status: '待处理',
    step: r.level === '高' ? 1 : 0,
    sources: [r.source || 'chat']
  }));
}

function riskTitle(type, name, issue) {
  const n = name || '顾客';
  switch (type) {
    case '舆情投诉': return `${n} 提及社交平台曝光风险`;
    case '情绪升级': return `${n} 情绪升级已达高预警`;
    case '重复退款': return `${n} 疑似重复退款`;
    case '重复进线': return `${n} 短期内重复进线`;
    default: return `${n} 风险待确认`;
  }
}

/* ---------------- 运行指标 ---------------- */
const metrics = { analyzed: 0, degraded: 0, byProvider: {}, totalLatencyMs: 0 };

export function recordMetrics({ provider, degraded, latencyMs = 0 }) {
  metrics.analyzed++;
  if (degraded) metrics.degraded++;
  metrics.byProvider[provider] = (metrics.byProvider[provider] || 0) + 1;
  metrics.totalLatencyMs += latencyMs;
}

export function getMetrics() {
  return {
    ...metrics,
    degradationRate: metrics.analyzed ? metrics.degraded / metrics.analyzed : 0,
    avgLatencyMs: metrics.analyzed ? Math.round(metrics.totalLatencyMs / metrics.analyzed) : 0
  };
}

export function resetMetrics() {
  metrics.analyzed = 0; metrics.degraded = 0; metrics.byProvider = {}; metrics.totalLatencyMs = 0;
}

export { EMPATHY, SOLUTION };
