/**
 * 业务系统适配器 —— 这是插件与「真实后端系统」之间的唯一边界。
 *
 * 为什么要有这一层：Demo 里「退款已发起，预计24h到账」是一句硬编码字符串，
 * 那不是可用系统。这里把订单/工单/退款抽象成接口：
 *   · local 实现：读取 data/*.json 作为数据源，副作用写入 outbox.jsonl（append-only，
 *     可审计、可重放），进程重启后仍在。
 *   · 接真实 ERP/工单系统时，只需实现同样的方法并在 config.adapter 中切换，上层零改动。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const readJSON = p => JSON.parse(fs.readFileSync(p, 'utf8'));

/** 追加写入 outbox（副作用外部化，落盘可审计） */
function appendOutbox(outboxPath, record) {
  fs.mkdirSync(path.dirname(outboxPath), { recursive: true });
  fs.appendFileSync(outboxPath, JSON.stringify(record) + '\n', 'utf8');
}

export function createLocalAdapter({ dataDir, outboxPath }) {
  const cache = { customers: null, orders: null, tickets: null, sessions: null };

  const load = (file, key) => {
    if (!cache[key]) {
      const p = path.join(dataDir, file);
      cache[key] = fs.existsSync(p) ? readJSON(p) : { [key]: [] };
    }
    return cache[key];
  };

  const customers = () => load('customers.json', 'customers').customers || [];
  const orders = () => load('orders.json', 'orders').orders || [];
  const tickets = () => load('tickets.json', 'tickets').tickets || [];

  /** 统一字段命名（适配器负责把外部字段映射为领域字段） */
  const mapOrder = o => ({
    orderId: o.order_id, customerId: o.customer_id, productName: o.product_name,
    sku: o.sku, batchNo: o.batch_no, amount: o.amount, status: o.status,
    channel: o.channel, paidAt: o.paid_at, deliveredAt: o.delivered_at,
    logistics: (o.logistics || []).map(l => ({ time: l.time, node: l.node, detail: l.detail }))
  });
  const mapTicket = t => ({
    ticketId: t.ticket_id, customerId: t.customer_id, orderId: t.order_id,
    type: t.type, channel: t.channel, status: t.status, priority: t.priority,
    createdAt: t.created_at, reason: t.reason
  });
  const mapCustomer = c => ({
    customerId: c.customer_id, name: c.name, phone: c.phone, level: c.level,
    skinType: c.skin_type, tags: c.tags || [], registeredAt: c.registered_at,
    totalOrders: c.total_orders, totalAmount: c.total_amount, historySummary: c.history_summary
  });

  return {
    name: 'local',
    description: '本地 JSON 数据源适配器（虚拟数据集），副作用写入 outbox.jsonl',

    async getCustomer(customerId) {
      const c = customers().find(x => x.customer_id === customerId);
      return c ? mapCustomer(c) : null;
    },

    async getOrder(orderId) {
      const o = orders().find(x => x.order_id === orderId);
      return o ? mapOrder(o) : null;
    },

    async listOrdersByCustomer(customerId) {
      return orders().filter(o => o.customer_id === customerId).map(mapOrder)
        .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)));
    },

    async listTicketsByCustomer(customerId) {
      return tickets().filter(t => t.customer_id === customerId).map(mapTicket)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },

    async getTicket(ticketId) {
      const t = tickets().find(x => x.ticket_id === ticketId);
      return t ? mapTicket(t) : null;
    },

    /** 发起退款：返回外部系统单号；副作用落 outbox */
    async initiateRefund({ orderId, reason, sessionId }) {
      const order = orders().find(o => o.order_id === orderId);
      if (!order) return { ok: false, error: 'ORDER_NOT_FOUND', message: `订单 ${orderId} 不存在` };
      const refundId = 'RF' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
      const record = {
        kind: 'refund', refundId, orderId, amount: order.amount, reason: reason || '',
        sessionId: sessionId || null, status: 'ACCEPTED', etaHours: 24, at: new Date().toISOString()
      };
      appendOutbox(outboxPath, record);
      return { ok: true, refundId, orderId, amount: order.amount, status: 'ACCEPTED', etaHours: 24,
        message: `退款已发起，预计24h到账（原路退回）；退款单号 ${refundId}` };
    },

    /** 创建工单：返回外部系统工单号；副作用落 outbox */
    async createTicket({ customerId, orderId, type, reason, priority, sessionId }) {
      const ticketId = 'T' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
      const record = {
        kind: 'ticket', ticketId, customerId, orderId: orderId || null, type: type || '咨询',
        reason: reason || '', priority: priority || '中', sessionId: sessionId || null,
        status: '待处理', at: new Date().toISOString()
      };
      appendOutbox(outboxPath, record);
      return { ok: true, ticketId, status: '待处理', channel: '在线客服',
        message: `工单 ${ticketId} 已创建并分派至售后组` };
    },

    /** 物流查询：读订单节点的最后一条 */
    async trackLogistics(orderId) {
      const order = orders().find(o => o.order_id === orderId);
      if (!order) return { ok: false, error: 'ORDER_NOT_FOUND', message: `订单 ${orderId} 不存在` };
      const nodes = order.logistics || [];
      const last = nodes[nodes.length - 1];
      const stalled = last && /停滞|没更新/.test(last.detail || '');
      return {
        ok: true, orderId, status: order.status, nodes,
        latest: last || null,
        stalled: Boolean(stalled),
        message: last ? `最新节点：${last.node}（${last.detail}，${last.time}）` : '暂无物流数据'
      };
    },

    /** 跨源统计：风险判定依赖它 */
    async getCustomerStats(customerId) {
      const myTickets = tickets().filter(t => t.customer_id === customerId);
      const refunds = myTickets.filter(t => t.type === '退款');
      const sessions = load('chat_logs.json', 'sessions').sessions || [];
      const mySessions = sessions.filter(s => s.customer_id === customerId);
      return {
        ticketCount: myTickets.length,
        refundCount: refunds.length,
        sessionCount: mySessions.length,
        totalOrders: orders().filter(o => o.customer_id === customerId).length
      };
    },

    /** 历史会话（用于「用户全轨迹」融合） */
    async listHistoricalSessions(customerId) {
      const sessions = load('chat_logs.json', 'sessions').sessions || [];
      return sessions.filter(s => s.customer_id === customerId).map(s => ({
        sessionId: s.session_id, startedAt: s.started_at,
        messages: (s.messages || []).map(m => ({ time: m.time, role: m.role, content: m.content }))
      }));
    },

    /** 供评测/健康检查使用的数据概览 */
    async describe() {
      return { adapter: 'local', dataDir, customers: customers().length, orders: orders().length, tickets: tickets().length };
    }
  };
}

let current = null;
export function initAdapter(cfg) {
  if (cfg.adapter !== 'local') {
    throw new Error(`未知适配器「${cfg.adapter}」；当前仅内置 local，接入真实系统请实现同名方法后注册`);
  }
  current = createLocalAdapter({ dataDir: cfg.dataDir, outboxPath: cfg.outboxPath });
  return current;
}
export function adapter() {
  if (!current) throw new Error('适配器未初始化，请先调用 initAdapter(config)');
  return current;
}
