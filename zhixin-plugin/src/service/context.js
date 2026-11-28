/**
 * 跨源上下文构建：把「顾客画像 × 订单 × 工单 × 历史会话 × 本会话消息」融合成统一视图。
 *
 * 这是插件「免重复询问」与「用户全轨迹」的数据来源，也是喂给大模型的多源上下文。
 */
import * as store from '../store/db.js';
import { adapter } from '../adapters/index.js';

/**
 * @returns 统一上下文，含 timeline（聊天×订单×工单合并排序）
 */
export async function buildContext({ customerId, sessionId = null, orderId = null }) {
  const ad = adapter();

  const [customer, orders, tickets, stats, historicalSessions] = await Promise.all([
    ad.getCustomer(customerId),
    ad.listOrdersByCustomer(customerId),
    ad.listTicketsByCustomer(customerId),
    ad.getCustomerStats(customerId),
    ad.listHistoricalSessions(customerId)
  ]);

  const order = orderId ? await ad.getOrder(orderId) : (orders[0] || null);

  const liveMessages = sessionId ? store.listMessages(sessionId) : [];
  const session = sessionId ? store.getSession(sessionId) : null;

  const timeline = buildTimeline({ orders, tickets, liveMessages, historicalSessions });

  return {
    customer,
    order,
    orders,
    tickets,
    stats: { ...stats, historicalSessionCount: historicalSessions.length },
    historicalSessions,
    session,
    liveMessages,
    timeline,
    /** 供提示词使用的紧凑摘要 */
    promptContext: {
      customer,
      order,
      tickets,
      sessions: historicalSessions
    }
  };
}

/**
 * 统一时间轴：聊天 × 订单（含物流节点） × 工单，按时间排序。
 * @returns {Array<{time, kind, title, detail, refId}>} kind ∈ chat | order | ticket
 */
export function buildTimeline({ orders = [], tickets = [], liveMessages = [], historicalSessions = [] }) {
  const items = [];

  for (const m of liveMessages) {
    if (m.role === 'system') continue;
    items.push({
      time: m.createdAt, kind: 'chat', refId: 'msg:' + m.id,
      title: (m.role === 'customer' ? '顾客' : '客服') + '发言',
      detail: clip(m.content, 40)
    });
  }

  for (const h of historicalSessions) {
    for (const m of h.messages) {
      items.push({
        time: (h.startedAt || '').slice(0, 10) + ' ' + m.time, kind: 'chat', refId: h.sessionId,
        title: '历史会话 · ' + (m.role === 'customer' ? '顾客' : '客服'),
        detail: clip(m.content, 40)
      });
    }
  }

  for (const o of orders) {
    items.push({
      time: o.paidAt, kind: 'order', refId: o.orderId,
      title: '下单 · ' + o.productName,
      detail: `¥${o.amount} · ${o.orderId} · 状态 ${o.status}`
    });
    for (const l of o.logistics || []) {
      items.push({ time: l.time, kind: 'order', refId: o.orderId, title: '物流 · ' + l.node, detail: `${l.detail}（${o.orderId}）` });
    }
  }

  for (const t of tickets) {
    items.push({
      time: t.createdAt, kind: 'ticket', refId: t.ticketId,
      title: `工单 · ${t.type}［${t.status}］`,
      detail: `${t.reason}（${t.ticketId}）`
    });
  }

  items.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  return items.slice(-60);
}

/**
 * 轨迹整合完整度：应融合的数据源是否都进入了统一时间轴。
 * 用于量化评估（赛题点名要求评估「用户服务轨迹整合」）。
 */
export function timelineCoverage(timeline, { orders, tickets, historicalSessions }) {
  const kinds = new Set(timeline.map(t => t.kind));
  const expected = [];
  if (tickets.length) expected.push('ticket');
  if (orders.length) expected.push('order');
  if (historicalSessions.some(s => s.messages?.length)) expected.push('chat');
  const covered = expected.filter(k => kinds.has(k));
  const sorted = timeline.every((t, i) => i === 0 || String(timeline[i - 1].time).localeCompare(String(t.time)) <= 0);
  return { expected, covered, coverage: expected.length ? covered.length / expected.length : 1, sorted };
}

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ');
  return t.length > n ? t.slice(0, n) + '…' : t;
}
