/**
 * 假 OpenAI 兼容服务器 —— 用来真实检验 LLM 客户端，而不是假设它写对了。
 *
 * 这台服务器真的走 HTTP：客户端真的发请求、真的解析响应、真的执行重试与超时。
 * 没有 API Key 也能验证集成代码，这是「未配置 key 就无法验证」的正解。
 */
import http from 'node:http';

export function createFakeOpenAI({ mode = 'ok', failTimes = 0, delayMs = 0, model = 'fake-model' } = {}) {
  const state = { calls: [], failuresLeft: failTimes };

  const server = http.createServer(async (req, res) => {
    if (!req.url.endsWith('/chat/completions')) {
      res.writeHead(404).end('not found');
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = null;
    try { body = JSON.parse(raw); } catch { /* 忽略 */ }
    state.calls.push({ headers: req.headers, body, at: Date.now() });

    if (req.headers.authorization) state.lastAuth = req.headers.authorization;

    if (delayMs) await new Promise(r => setTimeout(r, delayMs));

    if (state.failuresLeft > 0) {
      state.failuresLeft--;
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
      res.end(JSON.stringify({ error: { message: 'rate limited' } }));
      return;
    }

    if (mode === 'http400') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid request' } }));
      return;
    }
    if (mode === 'http500') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'server exploded' } }));
      return;
    }
    if (mode === 'malformed-json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '这不是 JSON，只是随便一句话' }, finish_reason: 'stop' }], model }));
      return;
    }
    if (mode === 'fenced') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: '```json\n{"emotion":{"label":"愤怒","level":"高","confidence":92},"intent":{"label":"投诉建议"},"core_issue":"要求投诉","risks":[{"type":"舆情","level":"高","reason":"提及曝光"}]}\n```' }, finish_reason: 'stop' }],
        model, usage: { prompt_tokens: 120, completion_tokens: 60, total_tokens: 180 }
      }));
      return;
    }
    if (mode === 'unknown-labels') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ emotion: { label: '恼羞成怒', level: '极高' }, intent: { label: '要钱' }, risks: [{ type: '炸锅了' }] }) }, finish_reason: 'stop' }],
        model
      }));
      return;
    }
    if (mode === 'stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const chunks = ['{"emotion"', ':{"label":"焦虑"', ',"level":"高"}}'];
      for (const c of chunks) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
        await new Promise(r => setTimeout(r, 15));
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    // 默认：合法 JSON
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            emotion: { label: '焦虑', level: '高', confidence: 0.91 },
            intent: { label: '申请退款', confidence: 0.88 },
            core_issue: '产品过敏要求退款',
            risks: [{ type: '舆情投诉', level: '高', reason: '提及小红书曝光' }],
            empathy: '非常抱歉给您带来困扰，我们马上处理。',
            suggestion: '已为您发起退款，预计24小时到账。'
          })
        }, finish_reason: 'stop'
      }],
      model,
      usage: { prompt_tokens: 150, completion_tokens: 70, total_tokens: 220 }
    }));
  });

  return {
    server,
    state,
    /** 启动并返回 baseUrl（形如 http://127.0.0.1:PORT/v1） */
    async listen() {
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const { port } = server.address();
      return { baseUrl: `http://127.0.0.1:${port}/v1`, port, url: `http://127.0.0.1:${port}` };
    },
    async close() {
      await new Promise(r => server.close(r));
    },
    get calls() { return state.calls; }
  };
}
