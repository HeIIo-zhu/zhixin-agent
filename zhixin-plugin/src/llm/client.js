/**
 * OpenAI 兼容 LLM 客户端（零依赖）。
 *
 * 真实可用性要求这里必须处理的事：
 *   · 超时（AbortController，而非靠上游自觉）
 *   · 可重试错误分类：仅对 408/409/425/429/5xx 重试，4xx 参数错误立即失败
 *   · 指数退避 + 抖动，并尊重上游 Retry-After
 *   · SSE 流式解析（真实按 chunk 产出，不是假打字机）
 *   · 错误对象携带 status / retryable / attempts，便于上层决定是否降级
 *
 * DashScope（Qwen）与 DeepSeek 都提供 OpenAI 兼容端点，因此同一客户端复用。
 */

export class LLMError extends Error {
  constructor(message, { status = 0, retryable = false, attempts = 1, cause } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.retryable = retryable;
    this.attempts = attempts;
    if (cause) this.cause = cause;
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 指数退避 + 全抖动；base=400ms，上限 8s */
export function backoffDelay(attempt, base = 400, cap = 8000) {
  const exp = Math.min(cap, base * 2 ** attempt);
  return Math.round(exp / 2 + Math.random() * (exp / 2));
}

/**
 * 把上游错误翻译成可执行的排查建议。
 * 真实接入时 90% 的问题集中在下面这几类，给出具体动作比抛原始报错有用得多。
 */
export function diagnoseError(err) {
  const msg = String((err && err.message) || err || '');
  const status = (err && err.status) || 0;
  if (status === 401) return 'Key 无效或未启用。到控制台确认 Key 状态，注意不要有多余空格或引号。';
  if (status === 402 || status === 403) return '权限不足或余额不足。检查账户额度与是否开通了该模型。';
  if (status === 404) return '接口地址或模型名不对。baseUrl 需为 OpenAI 兼容端点（DeepSeek: https://api.deepseek.com/v1；DashScope: https://dashscope.aliyuncs.com/compatible-mode/v1）。';
  if (status === 429) return '触发限流或配额用尽。稍后重试，或检查账户限额。';
  if (/超时/.test(msg)) return '网络可达但响应超时。可调大 ZHIXIN_LLM_TIMEOUT_MS。';
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return 'DNS 解析失败。检查网络与代理设置。';
  if (/ECONNREFUSED|ECONNRESET|fetch failed|网络错误/.test(msg)) return '连接被拒绝或中断。检查代理、防火墙，或是否需要走公司代理。';
  if (/response_format/i.test(msg)) return '上游不支持 JSON 模式；客户端已自动降级重试，通常不影响使用。';
  if (/未配置/.test(msg)) return '服务端未读到该底座的 Key。请在启动服务的终端里设置环境变量后重启。';
  return '请查看完整错误信息进一步定位。';
}

function parseRetryAfter(headerValue) {
  if (!headerValue) return null;
  const secs = Number(headerValue);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(headerValue);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

/**
 * @param {object} opts
 * @param {string} opts.baseUrl  形如 https://dashscope.aliyuncs.com/compatible-mode/v1
 * @param {string} opts.apiKey
 * @param {string} opts.model
 * @param {number} [opts.timeoutMs=20000]
 * @param {number} [opts.maxRetries=2]
 * @param {Function} [opts.fetchImpl] 便于测试注入
 * @param {Function} [opts.onRetry]  (info) => void  重试观测钩子
 */
export function createLLMClient(opts = {}) {
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  const apiKey = opts.apiKey || '';
  const model = opts.model || '';
  const timeoutMs = opts.timeoutMs ?? 20000;
  const maxRetries = opts.maxRetries ?? 2;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const onRetry = opts.onRetry || (() => {});

  async function once(body, { stream, signal }) {
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
    const forward = () => ac.abort();
    if (signal) {
      if (signal.aborted) ac.abort();
      else signal.addEventListener('abort', forward, { once: true });
    }
    try {
      const res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify({ ...body, model, stream: !!stream }),
        signal: ac.signal
      });
      return res;
    } catch (e) {
      // 网络错误 / 超时都视为可重试
      if (timedOut) throw new LLMError(`请求超时（${timeoutMs}ms）`, { retryable: true, cause: e });
      throw new LLMError(`网络错误：${e.message}`, { retryable: true, cause: e });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', forward);
    }
  }

  async function withRetry(fn) {
    let attempt = 0;
    for (;;) {
      try {
        return await fn(attempt);
      } catch (e) {
        const retryable = e instanceof LLMError ? e.retryable : false;
        if (!retryable || attempt >= maxRetries) {
          if (e instanceof LLMError) e.attempts = attempt + 1;
          throw e;
        }
        const wait = e.retryAfterMs ?? backoffDelay(attempt);
        onRetry({ attempt: attempt + 1, waitMs: wait, status: e.status || 0, message: e.message });
        await sleep(wait);
        attempt++;
      }
    }
  }

  async function readError(res) {
    const text = await res.text().catch(() => '');
    const retryable = RETRYABLE_STATUS.has(res.status);
    const err = new LLMError(`上游 HTTP ${res.status}：${text.slice(0, 300)}`, { status: res.status, retryable });
    err.retryAfterMs = parseRetryAfter(res.headers?.get?.('retry-after'));
    return err;
  }

  /** 非流式对话 */
  async function chat({ messages, temperature = 0.2, jsonMode = false, maxTokens, signal, extra } = {}) {
    const baseBody = {
      messages, temperature,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...extra
    };
    const run = (withJson) => withRetry(async () => {
      const body = withJson ? { ...baseBody, response_format: { type: 'json_object' } } : baseBody;
      const res = await once(body, { stream: false, signal });
      if (!res.ok) throw await readError(res);
      const data = await res.json();
      const choice = data?.choices?.[0];
      return {
        content: choice?.message?.content ?? '',
        usage: data?.usage || null,
        model: data?.model || model,
        finishReason: choice?.finish_reason || null,
        raw: data
      };
    });

    if (!jsonMode) return run(false);
    try {
      return await run(true);
    } catch (e) {
      // 部分 OpenAI 兼容实现不支持 response_format，会返回 400。
      // 这时去掉该参数重试一次，而不是让整条分析链路失败。
      if (e.status === 400 && /response_format|json_object|json mode/i.test(e.message)) {
        onRetry({ attempt: 0, waitMs: 0, status: 400, message: '上游不支持 response_format，已改为纯提示词约束重试' });
        return run(false);
      }
      throw e;
    }
  }

  /** 连接探针：一次最小请求，用于验证 Key / 网络 / 模型名是否正确 */
  async function probe({ timeoutMs: probeTimeout = 15000 } = {}) {
    const t0 = Date.now();
    const r = await chat({
      messages: [
        { role: 'system', content: '你是连通性测试助手，只回复「正常」两个字。' },
        { role: 'user', content: '请回复：正常' }
      ],
      temperature: 0,
      maxTokens: 16,
      signal: undefined
    });
    return { ok: true, latencyMs: Date.now() - t0, model: r.model, content: r.content.trim(), usage: r.usage };
  }

  /** SSE 流式对话：逐块产出增量文本 */
  async function* chatStream({ messages, temperature = 0.2, signal, extra } = {}) {
    const res = await withRetry(async () => {
      const r = await once({ messages, temperature, ...extra }, { stream: true, signal });
      if (!r.ok) throw await readError(r);
      return r;
    });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n');
        buffer = parts.pop() ?? '';
        for (const line of parts) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') return;
          try {
            const json = JSON.parse(payload);
            const delta = json?.choices?.[0]?.delta?.content;
            if (delta) yield delta;
          } catch { /* 忽略心跳等非 JSON 行 */ }
        }
      }
    } finally {
      reader.releaseLock?.();
    }
  }

  return {
    chat,
    chatStream,
    probe,
    get model() { return model; },
    get configured() { return Boolean(baseUrl && model); },
    describe() { return { baseUrl, model, hasKey: Boolean(apiKey), timeoutMs, maxRetries }; }
  };
}
