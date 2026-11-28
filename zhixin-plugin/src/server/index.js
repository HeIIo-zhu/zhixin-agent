#!/usr/bin/env node
/**
 * 知心 · 客服智能接待辅助插件 —— HTTP 服务
 *
 * 零依赖（仅 Node 内置模块）。提供：
 *   · REST API：会话 / 消息 / 分析 / 业务动作 / 风险卡片 / 指标 / 评测
 *   · 静态资源：插件分发文件与宿主示例页
 *   · 鉴权、限流、CORS、结构化审计
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// node:sqlite 目前标记为实验特性，屏蔽其启动告警（不影响功能）
const _emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (String(warning).includes('SQLite is an experimental feature')) return;
  return _emitWarning.call(process, warning, ...rest);
};

import { config, providerSummary, TOKEN_WAS_GENERATED, resolveProvider, PROVIDER_PRESETS } from '../config.js';
import * as store from '../store/db.js';
import { initAdapter, adapter } from '../adapters/index.js';
import { buildContext, buildTimeline, timelineCoverage } from '../service/context.js';
import { analyzeMessage, toRiskCards, recordMetrics, getMetrics, resetMetrics, buildReplies, getClient } from '../service/analysis.js';
import { diagnoseError } from '../llm/client.js';
import { retrieve, stats as kbStats } from '../retrieval/index.js';
import { isAuthorized, corsHeaders } from './auth.js';
import * as rateLimit from './ratelimit.js';
import { runEvaluation } from '../eval/index.js';

const ROOT = config.root;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8'
};

/* ---------------- HTTP 工具 ---------------- */
function sendJSON(res, code, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Zhixin-Version': config.version,
    ...extraHeaders
  });
  res.end(body);
}

function sendError(res, code, error, message, details) {
  sendJSON(res, code, { error, message, ...(details ? { details } : {}) });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0, overflowed = false;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > config.bodyLimitBytes) {
        // 不 destroy socket：否则客户端会在读到 413 之前先收到连接重置
        if (!overflowed) {
          overflowed = true;
          reject(Object.assign(new Error('请求体超过上限'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        }
        return; // 继续排空但不累积
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (overflowed) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400, code: 'BAD_JSON' })); }
    });
    req.on('error', e => { if (!overflowed) reject(e); });
  });
}

/**
 * 静态资源：**仅**暴露插件分发目录与宿主示例目录。
 * 不做白名单就会把 package.json、src/、var/zhixin.db 一并暴露到公网 —— 这是真实漏洞，不是理论风险。
 */
const STATIC_ALLOW = ['/examples/', '/dist/'];
function serveStatic(req, res, pathname) {
  const isRoot = pathname === '/' || pathname === '';
  const allowed = isRoot || STATIC_ALLOW.some(prefix => pathname.startsWith(prefix));
  if (!allowed) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404 Not Found（静态资源仅限 /examples/ 与 /dist/）');
  }

  const rel = isRoot ? '/examples/host-workbench.html' : decodeURIComponent(pathname);
  const target = path.normalize(path.join(ROOT, rel));
  const rootPrefix = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  if (target !== ROOT && !target.startsWith(rootPrefix)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('403 Forbidden');
  }
  fs.stat(target, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found: ' + rel);
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': /\.(html|js)$/.test(target) ? 'no-cache' : 'public, max-age=300'
    });
    fs.createReadStream(target).pipe(res);
  });
}

/* ---------------- 业务路由 ---------------- */
async function ensureSession({ sessionId, customerId, source, agentName, channel }) {
  if (!customerId) throw Object.assign(new Error('缺少 customerId'), { status: 400, code: 'MISSING_CUSTOMER' });
  const customer = await adapter().getCustomer(customerId);
  if (!customer) throw Object.assign(new Error(`顾客 ${customerId} 不存在`), { status: 404, code: 'CUSTOMER_NOT_FOUND' });
  const id = sessionId || `S${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6)}`;
  return store.upsertSession({ id, customerId, source: source || '顾客自助', agentName, channel });
}

/** 组装插件所需的完整辅助载荷 */
async function assistPayload(sessionId) {
  const session = store.getSession(sessionId);
  if (!session) throw Object.assign(new Error(`会话 ${sessionId} 不存在`), { status: 404, code: 'SESSION_NOT_FOUND' });
  const ctx = await buildContext({ customerId: session.customerId, sessionId, orderId: null });
  const analysis = store.getLatestAnalysis(sessionId);
  const coverage = timelineCoverage(ctx.timeline, ctx);
  const risks = store.listRiskCards({ limit: 200 }).filter(r => r.sessionId === sessionId);
  return {
    session,
    customer: ctx.customer,
    order: ctx.order,
    orders: ctx.orders,
    tickets: ctx.tickets,
    stats: ctx.stats,
    messages: ctx.liveMessages,
    timeline: ctx.timeline,
    timelineCoverage: coverage,
    analysis,
    knowledge: analysis ? retrieve(ctx.liveMessages.filter(m => m.role === 'customer').map(m => m.content).join(' '), analysis) : [],
    replies: analysis ? buildReplies(analysis, ctx.promptContext) : [],
    risks
  };
}

async function analyzeAndPersist({ sessionId, text, role = 'customer', persist = true, actor = 'plugin' }) {
  const session = store.getSession(sessionId);
  if (!session) throw Object.assign(new Error(`会话 ${sessionId} 不存在`), { status: 404, code: 'SESSION_NOT_FOUND' });

  let message = null;
  if (persist) {
    message = store.addMessage({ sessionId, role, content: text, meta: { actor } });
  }

  const ctx = await buildContext({ customerId: session.customerId, sessionId });
  const { analysis, knowledge, replies, llmMeta } = await analyzeMessage(text, ctx.promptContext, { stats: ctx.stats });
  const analysisId = store.saveAnalysis({ sessionId, messageId: message?.id ?? null, sourceText: text, analysis });
  recordMetrics({ provider: analysis.provider, degraded: analysis.degraded, latencyMs: analysis.latencyMs || 0 });

  const cards = toRiskCards(analysis, ctx, { sessionId, customerId: session.customerId });
  const created = cards.filter(c => {
    const dup = store.listRiskCards({ limit: 200 })
      .some(r => r.sessionId === c.sessionId && r.type === c.type && r.status !== '已闭环');
    if (dup) return false;
    store.upsertRiskCard(c);
    return true;
  });

  store.audit({ actor, action: 'analyze', target: sessionId,
    payload: { provider: analysis.provider, degraded: analysis.degraded, risks: cards.map(c => c.type) } });

  return { message, analysis, analysisId, knowledge, replies, llmMeta, risksCreated: created };
}

const ROUTES = [];
const route = (method, pattern, handler) => ROUTES.push({ method, pattern, handler });

route('GET', /^\/api\/v1\/health$/, async () => ({
  ok: true, service: 'zhixin-plugin', version: config.version,
  uptimeSec: Math.round(process.uptime()),
  provider: providerSummary(),
  adapter: await adapter().describe(),
  knowledge: kbStats(),
  db: { path: config.dbPath },
  rateLimit: config.rateLimit
}));

route('GET', /^\/api\/v1\/version$/, async () => ({
  version: config.version, node: process.version,
  taxonomy: (await import('../domain/taxonomy.js')).TAXONOMY_VERSION,
  prompt: (await import('../llm/prompt.js')).PROMPT_VERSION
}));

route('GET', /^\/api\/v1\/sessions$/, async (_m, _b, url) => ({
  sessions: store.listSessions({ status: url.searchParams.get('status') || undefined,
    limit: Number(url.searchParams.get('limit') || 50) })
}));

route('POST', /^\/api\/v1\/sessions$/, async (_m, body) => {
  const session = await ensureSession(body);
  store.audit({ actor: body.actor || 'plugin', action: 'session.create', target: session.id, payload: body });
  return { session };
});

route('GET', /^\/api\/v1\/sessions\/([^/]+)$/, async m => {
  const session = store.getSession(m[1]);
  if (!session) throw Object.assign(new Error('会话不存在'), { status: 404, code: 'SESSION_NOT_FOUND' });
  return { session };
});

route('GET', /^\/api\/v1\/sessions\/([^/]+)\/context$/, async m => assistPayload(m[1]));

route('GET', /^\/api\/v1\/sessions\/([^/]+)\/messages$/, async m => ({
  messages: store.listMessages(m[1], Number(200))
}));

route('POST', /^\/api\/v1\/sessions\/([^/]+)\/messages$/, async (m, body) => {
  if (!body.content) throw Object.assign(new Error('缺少 content'), { status: 400, code: 'MISSING_CONTENT' });
  if (!store.getSession(m[1])) throw Object.assign(new Error('会话不存在'), { status: 404, code: 'SESSION_NOT_FOUND' });
  const message = store.addMessage({ sessionId: m[1], role: body.role || 'customer', content: String(body.content),
    meta: body.meta || null });
  store.audit({ actor: body.actor || 'host', action: 'message.add', target: m[1], payload: { role: message.role } });
  return { message };
});

/** 核心：分析一条顾客消息，返回完整辅助载荷 */
route('POST', /^\/api\/v1\/sessions\/([^/]+)\/analyze$/, async (m, body) => {
  const text = String(body.text ?? '').trim();
  if (!text) throw Object.assign(new Error('缺少 text'), { status: 400, code: 'MISSING_TEXT' });
  if (text.length > 2000) throw Object.assign(new Error('text 超过 2000 字'), { status: 400, code: 'TEXT_TOO_LONG' });
  const r = await analyzeAndPersist({ sessionId: m[1], text, role: body.role || 'customer',
    persist: body.persist !== false, actor: body.actor || 'plugin' });
  const payload = await assistPayload(m[1]);
  return { ...payload, message: r.message, knowledge: r.knowledge, replies: r.replies, llmMeta: r.llmMeta };
});

/** 转人工：标记会话来源、生成/提升风险卡片 */
route('POST', /^\/api\/v1\/sessions\/([^/]+)\/transfer$/, async (m, body) => {
  const session = store.getSession(m[1]);
  if (!session) throw Object.assign(new Error('会话不存在'), { status: 404, code: 'SESSION_NOT_FOUND' });
  const updated = store.upsertSession({ ...session, source: '转人工', status: 'active' });
  const entry = store.addMessage({ sessionId: m[1], role: 'system', content: body?.note || '已转接人工客服',
    meta: { kind: 'transfer', by: body?.actor || 'plugin', auto: !!body?.auto } });
  store.audit({ actor: body?.actor || 'plugin', action: 'session.transfer', target: m[1], payload: { auto: !!body?.auto } });
  return { session: updated, message: entry };
});

/** 业务动作：退款 / 建单 / 物流查询 / 转人工 */
route('POST', /^\/api\/v1\/sessions\/([^/]+)\/actions$/, async (m, body) => {
  const session = store.getSession(m[1]);
  if (!session) throw Object.assign(new Error('会话不存在'), { status: 404, code: 'SESSION_NOT_FOUND' });
  const ctx = await buildContext({ customerId: session.customerId, sessionId: m[1] });
  const ad = adapter();
  const action = String(body.action || '');
  let result;

  switch (action) {
    case 'refund': {
      const orderId = body.orderId || ctx.order?.orderId;
      result = await ad.initiateRefund({ orderId, reason: body.reason || ctx.analysis?.coreIssue || '', sessionId: m[1] });
      break;
    }
    case 'ticket': {
      const ticket = await ad.createTicket({
        customerId: session.customerId, orderId: body.orderId || ctx.order?.orderId,
        type: body.type || '咨询', reason: body.reason || '', priority: body.priority || '中', sessionId: m[1]
      });
      result = ticket;
      if (ticket.ok) {
        // 建单也走一次重复退款风控，保持与 Demo 一致的风控口径
        const stats = await ad.getCustomerStats(session.customerId);
        if (body.type === '退款' && stats.refundCount >= 2) {
          store.upsertRiskCard({
            id: `RC-${m[1]}-refund-${Date.now().toString(36)}`, sessionId: m[1], customerId: session.customerId,
            customerName: ctx.customer?.name, type: '重复退款', level: '高',
            title: `${ctx.customer?.name || '顾客'} 疑似重复退款`,
            detail: `自助动作触发风控：累计退款工单 ${stats.refundCount} 单`, status: '待处理', step: 1, sources: ['ticket']
          });
        }
      }
      break;
    }
    case 'logistics': {
      result = await ctx.order ? await ad.trackLogistics(body.orderId || ctx.order.orderId) : { ok: false, message: '无关联订单' };
      break;
    }
    default:
      throw Object.assign(new Error(`不支持的动作「${action}」`), { status: 400, code: 'UNKNOWN_ACTION' });
  }

  store.audit({ actor: body.actor || 'plugin', action: 'action.' + action, target: m[1], payload: { result: result?.ok, ref: result?.refundId || result?.ticketId } });
  return { action, result, context: { order: ctx.order, customer: ctx.customer } };
});

route('GET', /^\/api\/v1\/risk-cards$/, async (_m, _b, url) => ({
  cards: store.listRiskCards({ status: url.searchParams.get('status') || undefined,
    type: url.searchParams.get('type') || undefined, limit: Number(url.searchParams.get('limit') || 100) }),
  summary: store.riskSummary()
}));

route('GET', /^\/api\/v1\/risk-cards\/summary$/, async () => store.riskSummary());

route('PATCH', /^\/api\/v1\/risk-cards\/([^/]+)$/, async (m, body) => {
  const card = store.updateRiskCard(m[1], { status: body.status, step: body.step !== undefined ? Number(body.step) : undefined });
  if (!card) throw Object.assign(new Error('风险卡片不存在'), { status: 404, code: 'CARD_NOT_FOUND' });
  store.audit({ actor: body.actor || 'supervisor', action: 'risk.update', target: m[1], payload: { status: card.status, step: card.step } });
  return { card };
});

route('GET', /^\/api\/v1\/knowledge\/search$/, async (_m, _b, url) => {
  const q = url.searchParams.get('q') || '';
  const analysis = { coreIssue: q, intent: { label: '' }, emotion: { label: '' }, risks: [] };
  return { query: q, results: retrieve(q, analysis, { topK: Number(url.searchParams.get('topK') || 3) }) };
});

route('GET', /^\/api\/v1\/metrics$/, async () => ({ runtime: getMetrics(), db: store.analysisStats(), risks: store.riskSummary() }));

route('GET', /^\/api\/v1\/audit$/, async (_m, _b, url) => ({ entries: store.listAudit(Number(url.searchParams.get('limit') || 100)) }));

route('POST', /^\/api\/v1\/evaluate$/, async (_m, body) => {
  const result = await runEvaluation({ provider: resolveProvider() });
  store.saveEvaluation({ dataset: result.dataset, provider: result.provider, metrics: result.metrics });
  return result;
});

route('POST', /^\/api\/v1\/probe$/, async (_m, body) => {
  const provider = body.provider || resolveProvider();
  if (provider === 'rules') {
    return { provider: 'rules', ok: true, rulesOnly: true, message: '当前使用规则引擎，无需连接测试' };
  }
  const preset = PROVIDER_PRESETS[provider];
  if (!preset) throw Object.assign(new Error(`未知底座「${provider}」`), { status: 400, code: 'UNKNOWN_PROVIDER' });
  const envName = provider === 'qwen' ? 'DASHSCOPE_API_KEY' : 'DEEPSEEK_API_KEY';
  if (!preset.apiKey) {
    return { provider, ok: false, hasKey: false, baseUrl: preset.baseUrl, model: preset.model,
      message: `服务端未读到 ${envName}`,
      hint: `在启动服务的终端里设置环境变量后重启：$env:${envName}="sk-..."` };
  }
  try {
    const p = await getClient(provider).probe();
    store.audit({ actor: body.actor || 'ui', action: 'probe.ok', target: provider, payload: { latencyMs: p.latencyMs } });
    return { provider, ok: true, hasKey: true, baseUrl: preset.baseUrl, model: p.model,
      latencyMs: p.latencyMs, content: p.content, usage: p.usage };
  } catch (e) {
    store.audit({ actor: body.actor || 'ui', action: 'probe.fail', target: provider, payload: { status: e.status || 0 } });
    return { provider, ok: false, hasKey: true, baseUrl: preset.baseUrl, model: preset.model,
      status: e.status || 0, message: String(e.message).slice(0, 300), hint: diagnoseError(e) };
  }
});

route('POST', /^\/api\/v1\/metrics\/reset$/, async (_m, body) => {
  if (!body.confirm) throw Object.assign(new Error('需要 confirm=true'), { status: 400, code: 'CONFIRM_REQUIRED' });
  resetMetrics();
  return { ok: true };
});

/* ---------------- 服务器 ---------------- */
export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      const cors = corsHeaders(req);
      if (!cors) return sendError(res, 403, 'ORIGIN_NOT_ALLOWED', '该来源未被允许访问');
      res.writeHead(204, cors); return res.end();
    }

    const cors = corsHeaders(req) || {};
    if (req.headers.origin && !corsHeaders(req)) {
      return sendError(res, 403, 'ORIGIN_NOT_ALLOWED', '该来源未被允许访问');
    }
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

    // 限流（按 token/来源维度）
    const rlKey = (req.headers['x-zhixin-token'] || req.headers.authorization || req.socket.remoteAddress || 'anon') + ':' + (req.headers.origin || '-');
    const rl = rateLimit.hit(rlKey);
    res.setHeader('X-RateLimit-Limit', rl.limit);
    res.setHeader('X-RateLimit-Remaining', rl.remaining);
    if (!rl.allowed) {
      res.setHeader('Retry-After', Math.ceil(rl.resetMs / 1000));
      return sendError(res, 429, 'RATE_LIMITED', '请求过于频繁，请稍后再试');
    }

    // 鉴权
    if (!isAuthorized(req, pathname)) {
      return sendError(res, 401, 'UNAUTHORIZED', '缺少或错误的访问令牌（Authorization: Bearer <token>）');
    }

    if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);

    const match = ROUTES.find(r => r.method === req.method && r.pattern.test(pathname));
    if (!match) {
      const allowed = ROUTES.filter(r => r.pattern.test(pathname)).map(r => r.method);
      if (allowed.length) return sendError(res, 405, 'METHOD_NOT_ALLOWED', '方法不被允许', { allowed });
      return sendError(res, 404, 'NOT_FOUND', '接口不存在：' + pathname);
    }

    const m = match.pattern.exec(pathname);
    let body = {};
    if (['POST', 'PATCH', 'PUT'].includes(req.method)) {
      try { body = await readBody(req); }
      catch (e) { return sendError(res, e.status || 400, e.code || 'BAD_REQUEST', e.message); }
    }

    try {
      const data = await match.handler(m, body, url, req);
      sendJSON(res, 200, data);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error('[zhixin] 未处理异常', e);
      sendError(res, status, e.code || 'INTERNAL_ERROR', e.message || '服务内部错误');
    }
  });
}

export async function start({ port = config.port, host = config.host } = {}) {
  store.openDb(config.dbPath);
  initAdapter(config);
  rateLimit.startSweeper();
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return server;
}

/* 直接运行 */
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const server = await start();
  const addr = server.address();
  const base = `http://${addr.address === '::' ? '127.0.0.1' : addr.address}:${addr.port}`;
  const prov = providerSummary();
  console.log('');
  console.log('  知心 · 客服智能接待辅助插件');
  console.log('  ────────────────────────────────────────────────');
  console.log('  服务地址   : ' + base);
  console.log('  宿主示例   : ' + base + '/examples/host-workbench.html');
  console.log('  插件分发   : ' + base + '/dist/zhixin-plugin.js');
  console.log('  健康检查   : ' + base + '/api/v1/health');
  console.log('  分析底座   : ' + prov.active + (prov.active === 'rules' ? '（未配置 API Key，已降级为规则引擎）' : '（' + PROVIDER_PRESETS[prov.active]?.model + '）'));
  console.log('  知识库     : ' + kbStats().documents + ' 篇 / ' + kbStats().terms + ' 词项');
  if (TOKEN_WAS_GENERATED) {
    console.log('  ────────────────────────────────────────────────');
    console.log('  访问令牌（本次启动自动生成，请复制使用）:');
    console.log('  ZHIXIN_TOKEN=' + config.token);
  }
  console.log('  ────────────────────────────────────────────────');
  console.log('  按 Ctrl+C 停止');
  console.log('');

  const shutdown = async () => {
    console.log('\n[zhixin] 正在关闭…');
    server.close();
    rateLimit.stopSweeper();
    store.closeDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
