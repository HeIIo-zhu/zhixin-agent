/**
 * 持久化层：Node 内置 SQLite（node:sqlite，Node >= 22.5，零依赖）。
 *
 * 真实可用性的关键差异：会话、消息、分析结果、风险卡片、审计日志**落盘**，
 * 服务重启后状态仍在。Demo 里刷新页面即归零，那不是可用系统。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db = null;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT PRIMARY KEY,
  customer_id  TEXT NOT NULL,
  channel      TEXT,
  source       TEXT NOT NULL DEFAULT '顾客自助',
  agent_name   TEXT,
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT NOT NULL,
  role        TEXT NOT NULL,
  content     TEXT NOT NULL,
  meta        TEXT,
  created_at  TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);

CREATE TABLE IF NOT EXISTS analyses (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id       TEXT NOT NULL,
  message_id       INTEGER,
  source_text      TEXT NOT NULL,
  emotion_label    TEXT,
  emotion_level    TEXT,
  intent_label     TEXT,
  core_issue       TEXT,
  confidence       REAL,
  provider         TEXT,
  degraded         INTEGER NOT NULL DEFAULT 0,
  degraded_reason  TEXT,
  taxonomy_version TEXT,
  prompt_version   TEXT,
  payload          TEXT,
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_analyses_session ON analyses(session_id, id);

CREATE TABLE IF NOT EXISTS risk_cards (
  id            TEXT PRIMARY KEY,
  session_id    TEXT,
  customer_id   TEXT,
  customer_name TEXT,
  type          TEXT NOT NULL,
  level         TEXT NOT NULL,
  title         TEXT,
  detail        TEXT,
  status        TEXT NOT NULL DEFAULT '待处理',
  step          INTEGER NOT NULL DEFAULT 0,
  sources       TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_risk_status ON risk_cards(status, created_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  actor    TEXT,
  action   TEXT NOT NULL,
  target   TEXT,
  payload  TEXT,
  at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evaluations (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  run_at    TEXT NOT NULL,
  dataset   TEXT NOT NULL,
  provider  TEXT NOT NULL,
  metrics   TEXT NOT NULL
);
`;

export function openDb(dbPath) {
  if (db) return db;
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  return db;
}

export function getDb() {
  if (!db) throw new Error('数据库未初始化，请先调用 openDb()');
  return db;
}

export function closeDb() {
  if (db) { db.close(); db = null; }
}

const now = () => new Date().toISOString();

/* ---------------- 会话 ---------------- */
export function upsertSession({ id, customerId, channel = '在线客服', source = '顾客自助', agentName = null, status = 'active' }) {
  const d = getDb();
  const existing = d.prepare('SELECT id FROM sessions WHERE id = ?').get(id);
  if (existing) {
    d.prepare('UPDATE sessions SET source = ?, status = ?, agent_name = COALESCE(?, agent_name), updated_at = ? WHERE id = ?')
      .run(source, status, agentName, now(), id);
  } else {
    const ts = now();
    d.prepare('INSERT INTO sessions (id, customer_id, channel, source, agent_name, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, customerId, channel, source, agentName, status, ts, ts);
  }
  return getSession(id);
}

export function getSession(id) {
  const row = getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  if (!row) return null;
  return {
    id: row.id, customerId: row.customer_id, channel: row.channel, source: row.source,
    agentName: row.agent_name, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at
  };
}

export function listSessions({ status, limit = 50 } = {}) {
  const d = getDb();
  const rows = status
    ? d.prepare('SELECT * FROM sessions WHERE status = ? ORDER BY updated_at DESC LIMIT ?').all(status, limit)
    : d.prepare('SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?').all(limit);
  return rows.map(r => ({
    id: r.id, customerId: r.customer_id, channel: r.channel, source: r.source,
    agentName: r.agent_name, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at
  }));
}

/* ---------------- 消息 ---------------- */
export function addMessage({ sessionId, role, content, meta = null, createdAt = null }) {
  const d = getDb();
  const ts = createdAt || now();
  const info = d.prepare('INSERT INTO messages (session_id, role, content, meta, created_at) VALUES (?,?,?,?,?)')
    .run(sessionId, role, content, meta ? JSON.stringify(meta) : null, ts);
  d.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(ts, sessionId);
  return { id: Number(info.lastInsertRowid), sessionId, role, content, meta, createdAt: ts };
}

export function listMessages(sessionId, limit = 200) {
  return getDb().prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC LIMIT ?').all(sessionId, limit)
    .map(r => ({ id: r.id, sessionId: r.session_id, role: r.role, content: r.content,
      meta: r.meta ? JSON.parse(r.meta) : null, createdAt: r.created_at }));
}

/* ---------------- 分析结果 ---------------- */
export function saveAnalysis({ sessionId, messageId = null, sourceText, analysis }) {
  const d = getDb();
  const info = d.prepare(`INSERT INTO analyses
    (session_id, message_id, source_text, emotion_label, emotion_level, intent_label, core_issue,
     confidence, provider, degraded, degraded_reason, taxonomy_version, prompt_version, payload, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    sessionId, messageId, sourceText,
    analysis.emotion?.label ?? null, analysis.emotion?.level ?? null, analysis.intent?.label ?? null,
    analysis.coreIssue ?? null, analysis.confidence ?? null, analysis.provider ?? null,
    analysis.degraded ? 1 : 0, analysis.degradedReason ?? null,
    analysis.taxonomyVersion ?? null, analysis.promptVersion ?? null,
    JSON.stringify(analysis), now()
  );
  return Number(info.lastInsertRowid);
}

export function getLatestAnalysis(sessionId) {
  const row = getDb().prepare('SELECT * FROM analyses WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(sessionId);
  if (!row) return null;
  try { return JSON.parse(row.payload); } catch { return null; }
}

export function listAnalyses(sessionId, limit = 50) {
  return getDb().prepare('SELECT * FROM analyses WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(sessionId, limit)
    .map(r => ({ id: r.id, createdAt: r.created_at, emotion: r.emotion_label, level: r.emotion_level,
      intent: r.intent_label, provider: r.provider, degraded: !!r.degraded, confidence: r.confidence }));
}

/** 指标：按 provider 统计降级率，用于观测模型可用性 */
export function analysisStats() {
  return getDb().prepare(`
    SELECT provider,
           COUNT(*) AS total,
           SUM(degraded) AS degraded,
           ROUND(AVG(confidence), 3) AS avg_confidence
    FROM analyses GROUP BY provider ORDER BY total DESC`).all();
}

/* ---------------- 风险卡片 ---------------- */
const STEPS = ['识别', '预警', '分派', '处置', '复盘'];
export { STEPS };

export function upsertRiskCard(card) {
  const d = getDb();
  const ts = now();
  const existing = d.prepare('SELECT * FROM risk_cards WHERE id = ?').get(card.id);
  if (existing) {
    d.prepare('UPDATE risk_cards SET level=?, title=?, detail=?, sources=?, updated_at=? WHERE id=?')
      .run(card.level, card.title, card.detail, JSON.stringify(card.sources || []), ts, card.id);
  } else {
    d.prepare(`INSERT INTO risk_cards (id, session_id, customer_id, customer_name, type, level, title, detail, status, step, sources, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      card.id, card.sessionId || null, card.customerId || null, card.customerName || null,
      card.type, card.level, card.title || null, card.detail || null,
      card.status || '待处理', card.step || 0, JSON.stringify(card.sources || []), ts, ts
    );
  }
  return getRiskCard(card.id);
}

const mapRisk = r => ({
  id: r.id, sessionId: r.session_id, customerId: r.customer_id, customerName: r.customer_name,
  type: r.type, level: r.level, title: r.title, detail: r.detail, status: r.status, step: r.step,
  stepLabel: STEPS[Math.min(r.step, STEPS.length - 1)],
  sources: r.sources ? JSON.parse(r.sources) : [], createdAt: r.created_at, updatedAt: r.updated_at
});

export function getRiskCard(id) {
  const row = getDb().prepare('SELECT * FROM risk_cards WHERE id = ?').get(id);
  return row ? mapRisk(row) : null;
}

export function listRiskCards({ status, type, limit = 100 } = {}) {
  const d = getDb();
  const clauses = [], params = [];
  if (status) { clauses.push('status = ?'); params.push(status); }
  if (type) { clauses.push('type = ?'); params.push(type); }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  params.push(limit);
  return d.prepare(`SELECT * FROM risk_cards${where} ORDER BY created_at DESC LIMIT ?`).all(...params).map(mapRisk);
}

export function updateRiskCard(id, { status, step } = {}) {
  const d = getDb();
  const row = d.prepare('SELECT * FROM risk_cards WHERE id = ?').get(id);
  if (!row) return null;
  let nextStep = step !== undefined ? Math.max(0, Math.min(STEPS.length - 1, step)) : row.step;
  let nextStatus = status ?? row.status;
  if (step !== undefined && status === undefined) {
    nextStatus = nextStep >= STEPS.length - 1 ? '已闭环' : nextStep >= 1 ? '处理中' : '待处理';
  }
  if (nextStatus === '已闭环') nextStep = STEPS.length - 1;
  d.prepare('UPDATE risk_cards SET status = ?, step = ?, updated_at = ? WHERE id = ?').run(nextStatus, nextStep, now(), id);
  return getRiskCard(id);
}

export function riskSummary() {
  const rows = getDb().prepare('SELECT type, status, COUNT(*) AS n FROM risk_cards GROUP BY type, status').all();
  const byType = {}, byStatus = {};
  for (const r of rows) {
    byType[r.type] = (byType[r.type] || 0) + r.n;
    byStatus[r.status] = (byStatus[r.status] || 0) + r.n;
  }
  return { byType, byStatus, total: Object.values(byType).reduce((a, b) => a + b, 0) };
}

/* ---------------- 审计 ---------------- */
export function audit({ actor = 'system', action, target = null, payload = null }) {
  getDb().prepare('INSERT INTO audit_log (actor, action, target, payload, at) VALUES (?,?,?,?,?)')
    .run(actor, action, target, payload ? JSON.stringify(payload) : null, now());
}

export function listAudit(limit = 100) {
  return getDb().prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit)
    .map(r => ({ id: r.id, actor: r.actor, action: r.action, target: r.target,
      payload: r.payload ? JSON.parse(r.payload) : null, at: r.at }));
}

/* ---------------- 评测 ---------------- */
export function saveEvaluation({ dataset, provider, metrics }) {
  getDb().prepare('INSERT INTO evaluations (run_at, dataset, provider, metrics) VALUES (?,?,?,?)')
    .run(now(), dataset, provider, JSON.stringify(metrics));
}

export function listEvaluations(limit = 20) {
  return getDb().prepare('SELECT * FROM evaluations ORDER BY id DESC LIMIT ?').all(limit)
    .map(r => ({ id: r.id, runAt: r.run_at, dataset: r.dataset, provider: r.provider, metrics: JSON.parse(r.metrics) }));
}
