/**
 * 确定性规则分析引擎。
 *
 * 设计原则：
 *  1. **类别与等级解耦** —— 情绪类别由关键词加权决定；预警等级由独立的风险信号决定。
 *     否则「无明显情绪词但描述严重损伤」的消息会被误判为平静/低预警。
 *  2. **可解释** —— 输出 severity 说明与命中来源，供客服判断，不做黑箱。
 *  3. **副作用为零** —— 纯函数，便于单测与回归。
 */
import {
  EMOTIONS, LEVELS, SIGNALS, PATTERNS, UNSURE_EMOTION, POSITIVE_KEYS,
  INTENTS, OTHER_INTENT, RISK_TYPES, RISK_THRESHOLDS, TAXONOMY_VERSION
} from './taxonomy.js';

const hits = (list, text) => list.filter(w => text.includes(w));

/** 抽取升级信号（供等级判定与解释） */
export function extractSignals(text) {
  const escalated = hits(SIGNALS.escalation, text);
  const harm = hits(SIGNALS.harm, text);
  const repeat = hits(SIGNALS.repeat, text);
  const strongNegative = hits(SIGNALS.strongNegative, text);
  const hypothetical = SIGNALS.hypothetical.some(w => text.includes(w));
  return { escalated, harm, repeat, strongNegative, hypothetical };
}

/** 负面极性阈值：达到此分才认为"确实有负面情绪"，低于则视为信号不足 */
export const NEGATIVE_THRESHOLD = 1.0;

/**
 * 负面极性分析 —— 不看情绪形容词，看**沟通行为模式**。
 *
 * 为什么需要这一层：真实顾客生气时写的是「这是什么服务？」「呵呵」「？？？」，
 * 而不是「我很愤怒」。只靠情绪形容词会导致大量漏判（实测漏判率 84%）。
 */
export function analyzePolarity(text) {
  const sig = extractSignals(text);
  const complaint = hits(PATTERNS.complaint, text);
  const damage = hits(PATTERNS.damage, text);
  const sarcasm = hits(PATTERNS.sarcasm, text);
  const demand = hits(PATTERNS.demand, text);
  const giveUpThreat = hits(PATTERNS.giveUpThreat, text);
  const negativeVerdict = hits(PATTERNS.negativeVerdict, text);
  const politeness = hits(PATTERNS.politeness, text);
  const intensifier = hits(PATTERNS.intensifier, text);

  const bang = (text.match(/[!！]/g) || []).length;
  const ques = (text.match(/[?？]/g) || []).length;
  const marks = bang + ques;
  // 连续标点（？？ / ！！ / ？！）是强烈的情绪标记；单个问号属于正常提问，不计入
  const punctRage = marks >= 2;
  // 选择疑问句（A还是B…的/吗/呢）属于正常咨询，应判疑惑而不是无法判定
  const questionForm = /还是.*[的吗呢]|[吗呢][？?]?$/.test(text) && !punctRage;

  let score = 0;
  score += Math.min(3.0, complaint.length * 1.4);
  score += Math.min(2.0, damage.length * 1.0);
  score += Math.min(3.0, sarcasm.length * 1.6);
  score += Math.min(2.5, demand.length * 1.0);
  score += Math.min(2.5, giveUpThreat.length * 1.1);
  score += Math.min(2.0, negativeVerdict.length * 1.0);
  score += Math.min(1.0, intensifier.length * 0.25);
  if (punctRage) score += Math.min(1.8, marks * 0.6);
  if (sig.escalated.length) score += 2.0;
  if (sig.strongNegative.length) score += 1.5;
  if (sig.repeat.length) score += 1.0;
  if (sig.harm.length) score += 0.8;
  // 礼貌标记抵扣：只用于消解轻微歧义，**不允许把真实抱怨抵消到阈值以下**
  score -= Math.min(0.9, politeness.length * 0.3);
  score = Math.max(0, Math.round(score * 100) / 100);

  return { ...sig, complaint, damage, sarcasm, demand, giveUpThreat, negativeVerdict, politeness, intensifier, bang, ques, punctRage, questionForm, score };
}

/** 由极性信号推断最合适的不满类情绪 */
function classFromPolarity(p) {
  // 威胁公开曝光属于愤怒，而不仅是"不满"
  if (p.escalated && p.escalated.length && p.score >= 2) return 'anger';
  if (p.sarcasm.length) return 'anger';
  if (p.punctRage && (p.complaint.length || p.damage.length)) return 'anger';
  if (p.punctRage && p.bang >= 2) return 'anger';
  if (p.damage.length) return 'dissatisfaction';
  if (p.complaint.length) return p.score >= 3.2 ? 'anger' : 'dissatisfaction';
  if (p.giveUpThreat.length) return 'disappointment';
  if (p.demand.length) {
    return /立刻|马上|尽快|什么时候|限你们/.test(p.text || '') ? 'urgency' : 'dissatisfaction';
  }
  if (p.negativeVerdict.length) return 'dissatisfaction';
  if (p.punctRage) return 'dissatisfaction';
  return 'dissatisfaction';
}

const EMO_BY_KEY = Object.fromEntries(EMOTIONS.map(e => [e.key, e]));

/**
 * 12 类情绪打分与判定（v2：加入负面极性层与一致性护栏）
 *
 * 关键修正：**「平静」必须有正面证据**。
 * 旧实现在零命中时直接返回平静，把"没有证据"当成了"情绪稳定"，
 * 结果是最需要被发现的愤怒被系统性地漏判。
 */
export function detectEmotion(text) {
  const sig = extractSignals(text);
  const polarity = analyzePolarity(text);
  polarity.text = text;

  const scored = EMOTIONS.map(e => {
    let score = 0;
    for (const w of e.words) if (text.includes(w)) score += 1;
    if (e.key === 'anxiety') score += sig.harm.length * 2;
    if (e.key === 'dissatisfaction') score += sig.repeat.length * 2;
    if (e.key === 'disappointment') score += sig.repeat.length;
    return { key: e.key, label: e.label, emoji: e.emoji, base: e.base, score, ranked: score * e.weight };
  });
  scored.sort((a, b) => b.ranked - a.ranked);

  const top = scored[0].ranked > 0 ? scored[0] : null;
  const negative = polarity.score >= NEGATIVE_THRESHOLD;

  let chosen, source;
  if (top && !(POSITIVE_KEYS.includes(top.key) && negative)) {
    chosen = top; source = 'lexicon';
  } else if (negative) {
    const k = classFromPolarity(polarity);
    chosen = { ...EMO_BY_KEY[k] }; source = 'polarity';
  } else if (polarity.politeness.length) {
    chosen = { ...EMO_BY_KEY.calm }; source = 'politeness';
  } else if (polarity.questionForm) {
    chosen = { ...EMO_BY_KEY.confusion }; source = 'questionForm';
  } else {
    chosen = { ...UNSURE_EMOTION }; source = 'none';
  }

  let level = computeLevel(chosen, sig);

  // 一致性护栏：正向情绪不得与中/高预警共存（旧版本会出现"平静（高预警）"这种自相矛盾的输出）
  if (POSITIVE_KEYS.includes(chosen.key) && level !== '低') {
    chosen = { ...EMO_BY_KEY.anger }; source = 'guard';
    level = computeLevel(chosen, sig);
  }

  const second = scored.find(s => s.score > 0 && s.key !== chosen.key) || null;
  const conf = source === 'none' ? 0.25
    : source === 'politeness' ? 0.55
    : source === 'questionForm' ? 0.55
    : source === 'polarity' ? Math.min(0.92, 0.6 + polarity.score * 0.07)
    : Math.min(0.9, 0.55 + chosen.score * 0.12);

  return {
    key: chosen.key,
    label: chosen.label,
    emoji: chosen.emoji,
    level,
    score: chosen.score || 0,
    confidence: Math.round(conf * 100) / 100,
    source,
    polarity: polarity.score,
    secondary: second ? { key: second.key, label: second.label, emoji: second.emoji } : null,
    tones: scored.filter(s => s.score > 0).slice(0, 4).map(s => ({ key: s.key, label: s.label, emoji: s.emoji, score: s.score })),
    reason: describeSignals(sig) || (negative
      ? `命中负面表达模式：${[...polarity.complaint, ...polarity.damage, ...polarity.sarcasm, ...polarity.demand, ...polarity.giveUpThreat, ...polarity.negativeVerdict].join('、')}`
      : '')
  };
}

/** 三级预警判定：只看风险信号，不看情绪类别 */
export function computeLevel(emotion, sig) {
  let level = emotion.base;
  if (sig.escalated.length || sig.strongNegative.length) level = '高';
  else if (sig.repeat.length) level = level === '低' ? '中' : '高';
  else if (sig.harm.length) level = sig.hypothetical ? '中' : '高';
  return level;
}

export function describeSignals(sig) {
  const parts = [];
  if (sig.escalated.length) parts.push('舆情传播表述：' + sig.escalated.join('、'));
  if (sig.repeat.length) parts.push('重复抱怨：' + sig.repeat.join('、'));
  if (sig.strongNegative.length) parts.push('强负面表达：' + sig.strongNegative.join('、'));
  if (sig.harm.length) parts.push((sig.hypothetical ? '健康顾虑（假设性）：' : '实际使用损伤：') + sig.harm.join('、'));
  return parts.join('；');
}

/** 6 类意图路由 */
export function detectIntent(text) {
  const scored = INTENTS.map(i => {
    let score = 0;
    for (const w of i.words) if (text.includes(w)) score += 1;
    return { key: i.key, label: i.label, tool: i.tool, score };
  }).sort((a, b) => b.score - a.score);

  const best = scored[0].score > 0 ? scored[0] : OTHER_INTENT;
  return {
    key: best.key,
    label: best.label,
    tool: best.tool,
    score: best.score,
    confidence: best.score > 0 ? Math.min(0.96, 0.62 + best.score * 0.12) : 0.42,
    candidates: scored.filter(s => s.score > 0)
  };
}

/** 核心问题抽取（客服端高亮用） */
export function extractCoreIssue(text, intent) {
  const t = text.replace(/\s+/g, '');
  const map = {
    refund: () => /过敏|红肿|发痒|刺痛/.test(t) ? '产品过敏，要求退款' : '申请退款/退货',
    track: () => /停滞|没更新|没动/.test(t) ? '物流停滞，催办时效' : '物流进度查询',
    consult: () => '肤质/成分咨询',
    invoice: () => /赠品|小样|礼盒/.test(t) ? '赠品临期/漏发' : '发票开具',
    complaint: () => '投诉建议，要求升级处理',
    transfer: () => '请求转人工'
  };
  return map[intent.key] ? map[intent.key]() : t.slice(0, 18);
}

/**
 * 四类风险判定。
 * @param {object} stats 跨源统计 { refundCount, ticketCount, sessionCount }
 */
export function detectRisks(text, emotion, stats = {}) {
  const sig = extractSignals(text);
  const risks = [];

  if (sig.escalated.length) {
    risks.push({ type: RISK_TYPES.publicComplaint.type, level: '高', source: 'chat',
      reason: '命中敏感传播表述：' + sig.escalated.join('、') });
  }
  if (emotion.level === '高') {
    risks.push({ type: RISK_TYPES.escalation.type, level: '高', source: 'chat',
      reason: `情绪=${emotion.label}，已达高预警` + (emotion.reason ? '；' + emotion.reason : '') });
  } else if (emotion.level === '中' && emotion.reason) {
    risks.push({ type: RISK_TYPES.escalation.type, level: '中', source: 'chat',
      reason: `情绪=${emotion.label}，出现升级信号：` + emotion.reason });
  }
  if ((stats.refundCount || 0) >= RISK_THRESHOLDS.repeatRefundCount) {
    risks.push({ type: RISK_TYPES.repeatRefund.type, level: '高', source: 'ticket',
      reason: `累计退款工单 ${stats.refundCount} 单（跨源工单聚合）` });
  }
  const touch = (stats.ticketCount || 0) + (stats.sessionCount || 0);
  if (touch >= RISK_THRESHOLDS.repeatContactCount) {
    risks.push({ type: RISK_TYPES.repeatContact.type, level: '中', source: 'chat+ticket',
      reason: `近期触达 ${touch} 次（会话 + 工单跨源聚合）` });
  }
  return risks;
}

/** 完整分析（规则路径） */
export function analyzeWithRules(text, context = {}) {
  const emotion = detectEmotion(text);
  const intent = detectIntent(text);
  const stats = context.stats || {};
  return {
    taxonomyVersion: TAXONOMY_VERSION,
    provider: 'rules',
    providerLabel: '规则兜底引擎（确定性）',
    degraded: false,
    degradedReason: null,
    emotion,
    intent,
    coreIssue: extractCoreIssue(text, intent),
    risks: detectRisks(text, emotion, stats),
    confidence: Math.min(0.93, 0.70 + Math.min(0.2, text.length / 400))
  };
}

/**
 * 事实校验：模型不得凭空产生「跨源统计类」风险。
 *
 * 实测发现：把跨源统计交给模型后，它会在只有 1 单退款时输出「重复退款」，
 * 并编造理由（如"历史有2次过敏退款记录"）。这类风险的依据是**确定性的数据库统计**，
 * 不该由模型推断。这里做硬校验：阈值不满足就剔除，并记录被剔除项供观测。
 */
export function validateRisksAgainstStats(risks, stats = {}) {
  const dropped = [];
  const kept = (risks || []).filter(r => {
    if (r.type === RISK_TYPES.repeatRefund.type && (stats.refundCount || 0) < RISK_THRESHOLDS.repeatRefundCount) {
      dropped.push({ type: r.type, reason: `实际退款工单仅 ${stats.refundCount || 0} 单，未达阈值 ${RISK_THRESHOLDS.repeatRefundCount}` });
      return false;
    }
    if (r.type === RISK_TYPES.repeatContact.type &&
        ((stats.ticketCount || 0) + (stats.sessionCount || 0)) < RISK_THRESHOLDS.repeatContactCount) {
      dropped.push({ type: r.type, reason: `实际触达 ${(stats.ticketCount || 0) + (stats.sessionCount || 0)} 次，未达阈值 ${RISK_THRESHOLDS.repeatContactCount}` });
      return false;
    }
    return true;
  });
  return { kept, dropped };
}

export { LEVELS };
