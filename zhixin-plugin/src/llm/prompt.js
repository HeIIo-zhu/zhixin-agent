/**
 * 提示词模板。与 taxonomy.js 的白名单严格同源 —— 模型看到的可选标签
 * 就是从白名单生成的，减少「模型返回白名单外标签」的概率。
 */
import { EMOTION_LABELS, INTENT_LABELS, RISK_TYPES } from '../domain/taxonomy.js';

export const PROMPT_VERSION = '1.1.0';

const RISK_LABELS = Object.values(RISK_TYPES).map(r => r.type).join('|');

export const SYSTEM_PROMPT = [
  '你是美妆电商客服的「情绪 / 意图 / 风险分析 Agent」，服务于人工客服，不直接面向顾客。',
  '只输出一个 json 对象（JSON），不要输出任何解释文字或 Markdown 代码块。',
  // 注：DeepSeek 的 json_object 模式要求提示词中必须出现小写单词 json，故上面刻意写成「json 对象（JSON）」
  '',
  '字段定义：',
  '{',
  `  "emotion": { "label": "${EMOTION_LABELS.join('|')}", "level": "低|中|高", "confidence": 0到1 },`,
  '  "intent": { "label": "' + INTENT_LABELS.join('|') + '", "confidence": 0到1 },',
  '  "core_issue": "用户核心问题，15字以内",',
  `  "risks": [ { "type": "${RISK_LABELS}", "level": "低|中|高", "reason": "简述判定依据" } ],`,
  '  "empathy": "给客服参考的一句共情话术，25字以内，用于安抚顾客",',
  '  "suggestion": "给客服的推荐回复，60字以内，需包含明确的时限或下一步动作"',
  '}',
  '',
  '判定要求：',
  '1. label 必须严格取自上面给出的候选值，不要自造标签。',
  '2. 若顾客描述了已发生的皮肤损伤（红肿/发痒/过敏等）且非假设语气，level 至少为中，严重时为高。',
  '3. 若顾客提及社交平台曝光、监管投诉、法律途径，必须输出「舆情投诉」风险且 level 为高。',
  '4. 「重复退款」风险**仅当**【历史工单】中给出的退款工单数 ≥ 2 时**才可**输出；少于 2 单时**严禁输出**，也**不得虚构或推测**次数。',
  '5. 「重复进线」风险**仅当**历史触达次数（工单数 + 历史进线数）≥ 3 时**才可**输出，同样不得推测。',
  '6. risks 为空数组时表示未触发任何风险。严禁为了"显得专业"而添加缺乏依据的风险。',
  '7. 话术必须具体，避免「请您耐心等待」这类空洞表达。'
].join('\n');

/**
 * 组装用户提示词：把跨源上下文（画像 / 订单 / 工单 / 历史会话）显式喂给模型。
 * 这是「多源跨维度融合」在提示词层的落地。
 */
export function buildUserPrompt({ text, customer, order, tickets = [], sessions = [] }) {
  const c = customer || {};
  const lines = [
    '【顾客画像】' + [c.name, c.level, c.skinType && `肤质${c.skinType}`, (c.tags || []).join('/')]
      .filter(Boolean).join('｜'),
    c.historySummary ? '【画像摘要】' + c.historySummary : null,
    order
      ? `【当前订单】${order.orderId} ${order.productName} 状态${order.status} 批次${order.batchNo || '—'}`
      : '【当前订单】无匹配订单',
    tickets.length
      ? `【历史工单】累计${tickets.length}单：` + tickets.slice(0, 5).map(t => `${t.type}(${t.status})`).join('、')
      : '【历史工单】无',
    `【历史进线】${sessions.length}次`,
    '【顾客消息】' + text
  ];
  return lines.filter(Boolean).join('\n');
}
