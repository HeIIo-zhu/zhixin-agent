/**
 * 大模型输出的解析与规范化。
 *
 * 真实场景里模型返回的标签几乎不可能 100% 命中白名单，常见问题：
 *   · 包了一层 ```json 代码块
 *   · 返回 "愤怒/不满" 这类复合标签
 *   · 返回白名单外的近义标签（"生气"、"焦急"）
 *   · 置信度给了 95 而不是 0.95
 *   · 字段缺失或类型错误
 * 本模块负责把这些一律收敛到规范结构；无法收敛的字段回落到规则结果，
 * 绝不让脏数据进入下游，也绝不因为格式问题让整条链路失败。
 */
import { EMOTION_BY_LABEL_ALL, EMOTION_LABELS, INTENT_BY_LABEL, INTENT_LABELS, LEVELS, RISK_TYPES } from './taxonomy.js';

/** 白名单外的常见近义标签 → 标准标签 */
const EMOTION_ALIASES = {
  生气: '愤怒', 恼火: '愤怒', 愤怒不满: '愤怒', 气愤: '愤怒',
  焦急: '焦虑', 担忧: '焦虑', 紧张: '焦虑',
  沮丧: '失望', 绝望: '失望', 失落: '失望',
  冤枉: '委屈', 心酸: '委屈',
  疑问: '疑惑', 困惑: '疑惑', 好奇: '疑惑',
  烦躁: '不满', 抱怨: '不满', 不悦: '不满',
  着急: '催促', 催单: '催促', 急迫: '催促',
  无奈: '无力', 无助: '无力', 沮丧无力: '无力',
  中性: '平静', 礼貌: '平静',
  认可: '信任', 信赖: '信任',
  称赞: '满意', 满足: '满意',
  高兴: '喜悦', 愉悦: '喜悦', 激动: '喜悦'
};

const RISK_ALIASES = {
  舆情: '舆情投诉', 曝光: '舆情投诉', 负面舆情: '舆情投诉',
  情绪: '情绪升级', 情绪恶化: '情绪升级',
  重复投诉: '重复进线', 重复联系: '重复进线',
  重复退单: '重复退款', 多次退款: '重复退款'
};

const RISK_LABELS = Object.values(RISK_TYPES).map(r => r.type);

/** 剥离代码块 / 前后缀，提取首个完整 JSON 对象 */
export function parseJSONLoose(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  let t = text.replace(/```(?:json)?/gi, '').trim();
  const start = t.indexOf('{');
  if (start < 0) return null;
  // 括号配平扫描，避免模型在 JSON 后追加解释文字
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end < 0) return null;
  try { return JSON.parse(t.slice(start, end + 1)); } catch { return null; }
}

const asString = v => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));

function clamp01(v, fallback) {
  let n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  if (n > 1) n = n / 100;              // 模型常给 95 而不是 0.95
  return Math.max(0, Math.min(1, n));
}

function canonicalEmotion(label) {
  const l = asString(label).replace(/[\s/、,，]+$/, '');
  if (EMOTION_BY_LABEL_ALL[l]) return l;
  if (EMOTION_ALIASES[l]) return EMOTION_ALIASES[l];
  // 复合标签取第一个命中的白名单词
  for (const known of EMOTION_LABELS) if (l.includes(known)) return known;
  for (const [alias, target] of Object.entries(EMOTION_ALIASES)) if (l.includes(alias)) return target;
  return null;
}

function canonicalIntent(label) {
  const l = asString(label);
  if (INTENT_BY_LABEL[l]) return l;
  for (const known of INTENT_LABELS) if (l.includes(known)) return known;
  return null;
}

function canonicalRisk(type) {
  const t = asString(type);
  if (RISK_LABELS.includes(t)) return t;
  if (RISK_ALIASES[t]) return RISK_ALIASES[t];
  for (const known of RISK_LABELS) if (t.includes(known)) return known;
  for (const [alias, target] of Object.entries(RISK_ALIASES)) if (t.includes(alias)) return target;
  return null;
}

const canonicalLevel = v => (LEVELS.includes(asString(v)) ? asString(v) : null);

/**
 * 把模型原始输出收敛到规范分析结构。
 * @param {object|null} raw   模型返回的已解析对象
 * @param {object} fallback   规则引擎结果（字段级兜底）
 * @returns {{analysis: object, issues: string[]}} issues 记录被修正的字段，便于观测模型质量
 */
export function normalizeAnalysis(raw, fallback) {
  const issues = [];
  if (!raw || typeof raw !== 'object') {
    return { analysis: { ...fallback, normalizedIssues: ['模型输出无法解析，整体回落到规则结果'] }, issues: ['整体回落'] };
  }

  const emoRaw = raw.emotion && typeof raw.emotion === 'object' ? raw.emotion : {};
  const emotionLabel = canonicalEmotion(emoRaw.label ?? raw.emotion);
  if (emoRaw.label && !emotionLabel) issues.push(`情绪标签不在白名单：「${asString(emoRaw.label)}」`);
  const level = canonicalLevel(emoRaw.level);
  if (emoRaw.level && !level) issues.push(`预警等级非法：「${asString(emoRaw.level)}」`);

  const emotion = emotionLabel
    ? {
        ...fallback.emotion,
        ...EMOTION_BY_LABEL_ALL[emotionLabel] && { key: EMOTION_BY_LABEL_ALL[emotionLabel].key, emoji: EMOTION_BY_LABEL_ALL[emotionLabel].emoji },
        label: emotionLabel,
        level: level || fallback.emotion.level
      }
    : fallback.emotion;

  const intentRaw = raw.intent && typeof raw.intent === 'object' ? raw.intent : {};
  const intentLabel = canonicalIntent(intentRaw.label ?? raw.intent);
  if (intentRaw.label && !intentLabel) issues.push(`意图标签不在白名单：「${asString(intentRaw.label)}」`);
  const intent = intentLabel
    ? { ...fallback.intent, label: intentLabel, key: INTENT_BY_LABEL[intentLabel].key, tool: INTENT_BY_LABEL[intentLabel].tool,
        confidence: clamp01(intentRaw.confidence, fallback.intent.confidence) }
    : fallback.intent;

  let risks = fallback.risks;
  if (Array.isArray(raw.risks)) {
    const mapped = [];
    for (const r of raw.risks) {
      if (!r || typeof r !== 'object') continue;
      const type = canonicalRisk(r.type);
      if (!type) { issues.push(`风险类型不在白名单：「${asString(r.type)}」`); continue; }
      mapped.push({ type, level: canonicalLevel(r.level) || (RISK_TYPES.publicComplaint.type === type ? '高' : '中'),
        source: 'llm', reason: asString(r.reason) || '模型判定' });
    }
    if (mapped.length) risks = mapped;
    else if (raw.risks.length) issues.push('模型返回的风险均无法归一化，回落到规则风险');
  }

  return {
    analysis: {
      ...fallback,
      emotion,
      intent,
      risks,
      coreIssue: asString(raw.core_issue || raw.coreIssue) || fallback.coreIssue,
      confidence: clamp01(emoRaw.confidence ?? raw.confidence, fallback.confidence),
      llmEmpathy: asString(raw.empathy) || null,
      llmSuggestion: asString(raw.suggestion) || null,
      normalizedIssues: issues
    },
    issues
  };
}
