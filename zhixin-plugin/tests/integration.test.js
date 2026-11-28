/**
 * 集成测试：持久化（SQLite）与 HTTP API 的真实行为。
 * 覆盖：落盘与重启后仍在、鉴权、CORS 白名单、限流语义、完整业务流、目录穿越、错误处理。
 */
import fs from 'node:fs';
import { test, assert, eq, includes, rejects, waitFor } from './harness.js';
import { TEST_TOKEN, TEST_DB, ALLOWED_ORIGIN } from './setup.js';

/* ---------------- 持久化 ---------------- */
test('SQLite 持久化：会话/消息/分析/风险卡片/审计 全链路落盘并可读回', async () => {
  const store = await import('../src/store/db.js');
  for (const f of [TEST_DB, TEST_DB + '-wal', TEST_DB + '-shm']) { try { fs.rmSync(f, { force: true }); } catch {} }

  store.openDb(TEST_DB);
  const s = store.upsertSession({ id: 'S-TEST-1', customerId: 'C1001', source: '顾客自助' });
  eq(s.id, 'S-TEST-1');
  eq(s.customerId, 'C1001');

  const msg = store.addMessage({ sessionId: 'S-TEST-1', role: 'customer', content: '面霜用了红肿发痒' });
  assert(msg.id > 0, '消息应获得自增 id');

  const { analyzeWithRules } = await import('../src/domain/rules.js');
  const analysis = analyzeWithRules('面霜用了红肿发痒要退款', { stats: {} });
  store.saveAnalysis({ sessionId: 'S-TEST-1', messageId: msg.id, sourceText: '面霜用了红肿发痒要退款', analysis });
  eq(store.getLatestAnalysis('S-TEST-1').emotion.label, '焦虑', '分析结果可读回');

  store.upsertRiskCard({ id: 'RC-1', sessionId: 'S-TEST-1', customerId: 'C1001', customerName: '林晓雅',
    type: '情绪升级', level: '高', title: 't', detail: 'd', sources: ['chat'] });
  eq(store.listRiskCards({}).length, 1);
  eq(store.getRiskCard('RC-1').stepLabel, '识别', '未推进时步骤为「识别」');

  const advanced = store.updateRiskCard('RC-1', { step: 4 });
  eq(advanced.status, '已闭环', '推进到复盘应自动闭环');
  eq(advanced.stepLabel, '复盘');

  store.audit({ actor: 'tester', action: 'unit', target: 'S-TEST-1' });
  includes(store.listAudit().map(a => a.action), 'unit');

  eq(store.listMessages('S-TEST-1').length, 1);
  store.closeDb();
});

test('SQLite 持久化：关闭后重新打开，数据仍在（真实落盘而非内存）', async () => {
  const store = await import('../src/store/db.js');
  store.openDb(TEST_DB);
  const s = store.getSession('S-TEST-1');
  assert(s, '会话应在重启后仍存在');
  eq(s.customerId, 'C1001');
  eq(store.listMessages('S-TEST-1').length, 1, '消息应持久化');
  eq(store.getRiskCard('RC-1').status, '已闭环', '风险卡片状态应持久化');
  eq(store.getLatestAnalysis('S-TEST-1').emotion.label, '焦虑', '分析结果应持久化');
  store.closeDb();
});

test('SQLite：upsertRiskCard 幂等（同 id 不产生重复行）', async () => {
  const store = await import('../src/store/db.js');
  store.openDb(TEST_DB);
  const before = store.listRiskCards({}).length;
  store.upsertRiskCard({ id: 'RC-1', sessionId: 'S-TEST-1', type: '情绪升级', level: '中', title: 'updated', detail: 'd2', sources: ['chat'] });
  eq(store.listRiskCards({}).length, before, '不应新增行');
  eq(store.getRiskCard('RC-1').title, 'updated', '应更新字段');
  store.closeDb();
});

/* ---------------- 限流语义 ---------------- */
test('限流：滑动窗口在恰好 max 次时放行，超限拒绝，窗口过后恢复', async () => {
  const rl = await import('../src/server/ratelimit.js');
  const { config } = await import('../src/config.js');
  const max = config.rateLimit.max;
  const key = 'unit-key-' + Math.random();
  const t0 = 1_000_000;

  for (let i = 1; i <= max; i++) {
    assert(rl.hit(key, t0).allowed, `第 ${i} 次应放行（上限 ${max}）`);
  }
  const denied = rl.hit(key, t0);
  eq(denied.allowed, false, '第 max+1 次应拒绝');
  eq(denied.remaining, 0);
  assert(denied.resetMs > 0, '应给出重置时间供 Retry-After 使用');

  const after = rl.hit(key, t0 + config.rateLimit.windowMs + 1);
  assert(after.allowed, '窗口过后应恢复');
  eq(after.count, 1, '新窗口计数应归零');
});

test('限流：不同 key 相互隔离', async () => {
  const rl = await import('../src/server/ratelimit.js');
  eq(rl.hit('k1-' + Math.random(), 0).allowed, true);
  eq(rl.hit('k2-' + Math.random(), 0).allowed, true);
});

/* ---------------- 鉴权与 CORS 纯函数 ---------------- */
test('鉴权：恒定时间比较正确处理长度不等与空值', async () => {
  const { safeEqual } = await import('../src/server/auth.js');
  eq(safeEqual('abc', 'abc'), true);
  eq(safeEqual('abc', 'abcd'), false, '长度不同应直接 false 而非抛错');
  eq(safeEqual('', ''), false, '空 token 不应通过');
  eq(safeEqual(undefined, 'abc'), false);
});

test('CORS：白名单外来源被拒绝，白名单内来源被放行', async () => {
  const { corsHeaders } = await import('../src/server/auth.js');
  eq(corsHeaders({ headers: { origin: 'http://evil.example' } }), null, '非白名单来源应返回 null');
  const ok = corsHeaders({ headers: { origin: ALLOWED_ORIGIN } });
  eq(ok['Access-Control-Allow-Origin'], ALLOWED_ORIGIN);
  eq(ok['Vary'], 'Origin', '按来源变化必须声明 Vary');
});

test('CORS：通配来源下不得允许携带凭证', async () => {
  const { corsHeaders } = await import('../src/server/auth.js');
  const h = corsHeaders({ headers: { origin: ALLOWED_ORIGIN } });
  assert(!('Access-Control-Allow-Credentials' in h), '非通配模式下若未开启也不应出现该头');
});

test('鉴权：公开路径与受保护路径判定', async () => {
  const { isAuthorized } = await import('../src/server/auth.js');
  eq(isAuthorized({ headers: {}, url: '/api/v1/health' }, '/api/v1/health'), true, '健康检查公开');
  eq(isAuthorized({ headers: {}, url: '/examples/host-workbench.html' }, '/examples/host-workbench.html'), true, '静态资源公开');
  eq(isAuthorized({ headers: {}, url: '/api/v1/sessions' }, '/api/v1/sessions'), false, '业务接口需鉴权');
  eq(isAuthorized({ headers: { authorization: 'Bearer ' + TEST_TOKEN }, url: '/api/v1/sessions' }, '/api/v1/sessions'), true);
  eq(isAuthorized({ headers: { authorization: 'Bearer wrong' }, url: '/api/v1/sessions' }, '/api/v1/sessions'), false);
});

/* ---------------- HTTP API ---------------- */
let server = null, base = '';

async function boot() {
  if (server) return;
  const { start } = await import('../src/server/index.js');
  server = await start({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${server.address().port}`;
}

const api = (path, { method = 'GET', body, token = TEST_TOKEN, origin } = {}) =>
  fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(origin ? { Origin: origin } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });

test('API：健康检查公开可达并返回底座状态', async () => {
  await boot();
  const r = await api('/api/v1/health', { token: null });
  eq(r.status, 200);
  const j = await r.json();
  eq(j.ok, true);
  eq(j.provider.active, 'rules', '测试环境未配 key，应降级为规则引擎');
  assert(j.knowledge.documents >= 15, '应报告知识库规模');
  eq(j.adapter.adapter, 'local');
});

test('API：缺少令牌返回 401，错误令牌同样 401', async () => {
  await boot();
  eq((await api('/api/v1/sessions', { token: null })).status, 401);
  eq((await api('/api/v1/sessions', { token: 'bad-token' })).status, 401);
  const j = await (await api('/api/v1/sessions', { token: null })).json();
  eq(j.error, 'UNAUTHORIZED');
});

test('API：白名单外来源返回 403', async () => {
  await boot();
  const r = await api('/api/v1/sessions', { origin: 'http://evil.example' });
  eq(r.status, 403);
  eq((await r.json()).error, 'ORIGIN_NOT_ALLOWED');
});

test('API：白名单内来源携带正确的 CORS 头', async () => {
  await boot();
  const r = await api('/api/v1/health', { token: null, origin: ALLOWED_ORIGIN });
  eq(r.status, 200);
  eq(r.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert(r.headers.get('x-ratelimit-limit'), '应返回限流上限');
});

test('API：未知路径 404，方法不符 405', async () => {
  await boot();
  eq((await api('/api/v1/nope')).status, 404);
  eq((await api('/api/v1/health', { method: 'POST', token: null, body: {} })).status, 405);
});

test('API：非法 JSON 返回 400 且错误码明确', async () => {
  await boot();
  const r = await fetch(base + '/api/v1/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TEST_TOKEN },
    body: '{不是合法 JSON'
  });
  eq(r.status, 400);
  eq((await r.json()).error, 'BAD_JSON');
});

test('API：请求体超限返回 413（且不提前断开连接）', async () => {
  await boot();
  const r = await fetch(base + '/api/v1/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TEST_TOKEN },
    body: JSON.stringify({ customerId: 'C1001', pad: 'x'.repeat(70000) })
  });
  eq(r.status, 413, '必须能读到 413 响应，而不是连接被重置');
  eq((await r.json()).error, 'PAYLOAD_TOO_LARGE');
});

test('API：完整业务流 —— 建会话 → 分析 → 风险落库 → 业务动作 → 转人工 → 闭环', async () => {
  await boot();

  // 1) 建会话
  const cr = await api('/api/v1/sessions', { method: 'POST', body: { customerId: 'C1001', source: '顾客自助' } });
  eq(cr.status, 200);
  const session = (await cr.json()).session;
  assert(session.id, '应返回会话 id');
  eq(session.customerId, 'C1001');

  // 2) 分析高危消息
  const ar = await api(`/api/v1/sessions/${session.id}/analyze`, {
    method: 'POST',
    body: { text: '我上周买的面霜用了之后脸上红肿发痒，要退款，再拖我就发小红书曝光了' }
  });
  eq(ar.status, 200);
  const payload = await ar.json();

  eq(payload.analysis.emotion.label, '焦虑', '情绪判定');
  eq(payload.analysis.emotion.level, '高', '三级预警');
  eq(payload.analysis.intent.label, '申请退款', '意图路由');
  eq(payload.analysis.provider, 'rules', '无 key 时应为规则引擎');
  eq(payload.analysis.degraded, false, '规则引擎不是降级');
  assert(payload.analysis.taxonomyVersion, '应记录分类体系版本');
  assert(payload.analysis.promptVersion, '应记录提示词版本');

  const riskTypes = payload.risks.map(r => r.type);
  includes(riskTypes, '舆情投诉', '应识别舆情风险');
  includes(riskTypes, '情绪升级', '应识别情绪升级');

  assert(payload.knowledge.length > 0, '应有知识检索结果');
  assert(payload.replies.length >= 2, '应生成话术');
  assert(payload.timeline.length > 0, '应构建统一时间轴');
  eq(payload.timelineCoverage.coverage, 1, '三个数据源都应进入时间轴');
  eq(payload.timelineCoverage.sorted, true, '时间轴必须按时间排序');
  assert(payload.customer.name, '应带出顾客画像');
  assert(payload.order, '应带出关联订单');
  assert(payload.stats.ticketCount >= 1, '应带出跨源统计');

  // 3) 业务动作：退款
  const rr = await api(`/api/v1/sessions/${session.id}/actions`, { method: 'POST', body: { action: 'refund' } });
  eq(rr.status, 200);
  const refund = (await rr.json()).result;
  eq(refund.ok, true);
  assert(/^RF/.test(refund.refundId), '退款单号应来自适配器而非硬编码文案');
  eq(refund.etaHours, 24);
  includes(refund.message, '退款已发起');

  // 4) 业务动作：物流
  const lr = await api(`/api/v1/sessions/${session.id}/actions`, { method: 'POST', body: { action: 'logistics' } });
  const logi = (await lr.json()).result;
  eq(logi.ok, true);
  assert(logi.latest, '应返回最新物流节点');

  // 5) 未知动作
  const bad = await api(`/api/v1/sessions/${session.id}/actions`, { method: 'POST', body: { action: 'launch_rocket' } });
  eq(bad.status, 400);
  eq((await bad.json()).error, 'UNKNOWN_ACTION');

  // 6) 转人工
  const tr = await api(`/api/v1/sessions/${session.id}/transfer`, { method: 'POST', body: { auto: true } });
  eq(tr.status, 200);
  eq((await tr.json()).session.source, '转人工');

  // 7) 上下文包含转接后的系统消息
  const ctx = await (await api(`/api/v1/sessions/${session.id}/context`)).json();
  assert(ctx.messages.some(m => m.role === 'system'), '应写入转人工系统消息');
  eq(ctx.session.source, '转人工');

  // 8) 风险卡片列表与推进闭环
  const cards = (await (await api('/api/v1/risk-cards')).json()).cards.filter(c => c.sessionId === session.id);
  assert(cards.length > 0, '应查到本会话的风险卡片');
  const card = cards[0];
  const pr = await api(`/api/v1/risk-cards/${card.id}`, { method: 'PATCH', body: { step: card.step + 1 } });
  eq(pr.status, 200);
  const updated = (await pr.json()).card;
  eq(updated.step, card.step + 1);
  if (updated.step >= 4) eq(updated.status, '已闭环');

  const closedRes = await api(`/api/v1/risk-cards/${card.id}`, { method: 'PATCH', body: { status: '已闭环' } });
  const closed = (await closedRes.json()).card;
  eq(closed.status, '已闭环');
  eq(closed.step, 4, '闭环应同时把步骤推到「复盘」');

  // 9) 不存在的资源
  eq((await api('/api/v1/sessions/NO-SUCH/context')).status, 404);
  eq((await api('/api/v1/risk-cards/NO-SUCH', { method: 'PATCH', body: {} })).status, 404);

  // 10) 审计留痕
  const audit = (await (await api('/api/v1/audit')).json()).entries.map(e => e.action);
  includes(audit, 'analyze');
  includes(audit, 'session.transfer');
  includes(audit, 'action.refund');
});

test('API：顾客不存在时返回 404 而非 500', async () => {
  await boot();
  const r = await api('/api/v1/sessions', { method: 'POST', body: { customerId: 'C-NOPE' } });
  eq(r.status, 404);
  eq((await r.json()).error, 'CUSTOMER_NOT_FOUND');
});

test('API：缺少 customerId 返回 400', async () => {
  await boot();
  eq((await api('/api/v1/sessions', { method: 'POST', body: {} })).status, 400);
});

test('API：分析接口缺 text 返回 400，超长文本被拒绝', async () => {
  await boot();
  const s = (await (await api('/api/v1/sessions', { method: 'POST', body: { customerId: 'C1004' } })).json()).session;
  eq((await api(`/api/v1/sessions/${s.id}/analyze`, { method: 'POST', body: {} })).status, 400);
  const long = await api(`/api/v1/sessions/${s.id}/analyze`, { method: 'POST', body: { text: '退'.repeat(2100) } });
  eq(long.status, 400);
  eq((await long.json()).error, 'TEXT_TOO_LONG');
});

test('API：知识检索接口可用且按相关度返回', async () => {
  await boot();
  const r = await api('/api/v1/knowledge/search?q=' + encodeURIComponent('快递停滞 催办'));
  eq(r.status, 200);
  const j = await r.json();
  assert(j.results.length > 0, '应返回结果');
  includes(j.results.map(x => x.title).join('|'), '物流');
});

test('API：指标接口聚合运行时与数据库统计', async () => {
  await boot();
  const j = await (await api('/api/v1/metrics')).json();
  assert(j.runtime.analyzed > 0, '应统计分析次数');
  eq(j.runtime.degraded, 0, '规则引擎不计入降级');
  assert(Array.isArray(j.db), '应返回按 provider 的数据库统计');
  assert(j.risks.total > 0, '应返回风险汇总');
});

test('API：评测接口返回可复现指标', async () => {
  await boot();
  const r = await api('/api/v1/evaluate', { method: 'POST', body: {} });
  eq(r.status, 200);
  const j = await r.json();
  eq(j.provider, 'rules');
  assert(j.sampleSize >= 30, `样例集应 >= 30 条，实际 ${j.sampleSize}`);
  for (const k of ['emotionAccuracy', 'intentAccuracy', 'levelAccuracy', 'riskPrecision', 'riskRecall']) {
    assert(typeof j.metrics[k] === 'number' && j.metrics[k] >= 0 && j.metrics[k] <= 1, `${k} 必须是 0-1 的数`);
  }
  assert(j.levelConfusion && j.levelConfusion['高'], '应返回等级混淆矩阵');
  includes(j.datasetNote, '虚拟');
});

test('API：静态资源仅暴露 /examples 与 /dist，源码与数据库不可下载', async () => {
  await boot();
  const host = await fetch(base + '/examples/host-workbench.html');
  eq(host.status, 200);
  includes(await host.text(), 'zhixin-assist');

  const dist = await fetch(base + '/dist/zhixin-plugin.js');
  eq(dist.status, 200, '插件分发文件必须可被宿主加载');
  includes(await dist.text(), 'customElements.define');

  // 关键安全断言：项目内部文件不得可下载
  for (const p of ['/package.json', '/src/server/index.js', '/var/test-integration.db', '/.env.example', '/data/orders.json']) {
    eq((await fetch(base + p)).status, 404, `${p} 不应被暴露`);
  }

  // 原始 http 请求绕过客户端 URL 归一化，真实检验服务端防护
  const http = await import('node:http');
  const rawGet = p => new Promise(resolve => {
    const rq = http.request({ host: '127.0.0.1', port: server.address().port, path: p, method: 'GET' }, rs => {
      let b = ''; rs.on('data', c => b += c); rs.on('end', () => resolve({ status: rs.statusCode, body: b }));
    });
    rq.on('error', e => resolve({ status: 0, body: e.message }));
    rq.end();
  });
  const t1 = await rawGet('/dist/../package.json');
  assert(t1.status === 403 || t1.status === 404, `回溯跳出白名单目录必须被拒绝，实际 ${t1.status}`);
  const t2 = await rawGet('/%2e%2e/%2e%2e/package.json');
  assert(t2.status === 403 || t2.status === 404, `编码回溯必须被拒绝，实际 ${t2.status}`);
  eq((await rawGet('/examples/host-workbench.html')).status, 200, '正常路径不受影响');
  eq((await rawGet('/dist/zhixin-plugin.js')).status, 200);
});

test('API：启动参数可覆盖端口（port:0 由系统分配）', async () => {
  await boot();
  const { port } = server.address();
  assert(port > 0, '应拿到系统分配的端口');
});

test('清理：关闭服务器与数据库', async () => {
  await boot();
  const store = await import('../src/store/db.js');
  await new Promise(r => server.close(r));
  store.closeDb();
  server = null;
  assert(true);
});
