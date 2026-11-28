/**
 * 领域分类体系：12 类细粒度情绪 · 3 级预警 · 6 类意图 · 4 类风险
 *
 * 说明：本文件是「规则兜底引擎」的唯一事实来源，也是给大模型提示词的标签白名单。
 * 版本号参与分析结果落库，便于指标随时间回溯对比。
 */

export const TAXONOMY_VERSION = '1.2.0';

/** 情绪强度权重：命中数相同时用于优先级排序 */
export const EMOTIONS = [
  { key: 'anger', label: '愤怒', emoji: '😡', base: '高', weight: 1.20,
    words: ['气死', '太气人', '火大', '愤怒', '可恶', '垃圾', '差劲', '气炸', '岂有此理'] },
  { key: 'anxiety', label: '焦虑', emoji: '😰', base: '中', weight: 1.15,
    words: ['担心', '害怕', '会不会', '万一', '怎么办', '焦虑', '不敢', '心慌', '忐忑'] },
  { key: 'disappointment', label: '失望', emoji: '😞', base: '中', weight: 1.10,
    words: ['失望', '寒心', '白期待', '果然', '心凉', '扫兴', '名不副实'] },
  { key: 'grievance', label: '委屈', emoji: '🥺', base: '高', weight: 1.20,
    words: ['委屈', '冤枉', '凭什么', '不是我的错', '无辜', '欺负', '明明'] },
  { key: 'confusion', label: '疑惑', emoji: '🤔', base: '低', weight: 0.90,
    words: ['为什么', '怎么回事', '不明白', '请问', '什么意思', '怎么查', '搞不懂', '区别'] },
  { key: 'dissatisfaction', label: '不满', emoji: '😕', base: '中', weight: 1.10,
    words: ['不满意', '不好用', '效果差', '一般', '不行', '差评', '不值', '太差', '没用', '临期'] },
  { key: 'urgency', label: '催促', emoji: '⏰', base: '中', weight: 1.10,
    words: ['快一点', '什么时候', '多久', '还没', '催', '加急', '到底', '赶紧', '尽快', '停滞', '没更新',
      '没动', '几天没', '一直没', '还没到', '多久了', '停在中转'] },
  { key: 'helpless', label: '无力', emoji: '😮‍💨', base: '中', weight: 1.00,
    words: ['算了', '没办法', '随你', '好吧', '累了', '疲惫', '放弃', '不想说了', '无语', '无所谓', '随便吧'] },
  { key: 'calm', label: '平静', emoji: '🙂', base: '低', weight: 0.85,
    words: ['谢谢', '好的', '了解了', '知道了', '咨询', '麻烦问', '麻烦帮', '麻烦你', '请帮', '收到', '多谢', '辛苦了'] },
  { key: 'trust', label: '信任', emoji: '🤝', base: '低', weight: 0.90,
    words: ['相信', '信赖', '一直用', '放心', '靠谱', '老客户', '支持你们'] },
  { key: 'satisfaction', label: '满意', emoji: '😊', base: '低', weight: 0.90,
    words: ['满意', '很好', '不错', '喜欢', '好评', '好用', '值得', '特别好', '感谢', '挺好', '还行', '蛮好', '包装完好'] },
  { key: 'joy', label: '喜悦', emoji: '😄', base: '低', weight: 0.90,
    words: ['开心', '高兴', '惊喜', '太棒', '兴奋', '太好了'] }
];

/**
 * 第 13 个内部状态：信号不足。
 * 它不是情绪类别，而是"读不出来"的诚实表达 —— 用于替代过去那种假的「平静」。
 * 旧实现里"一条词典都没命中 → 平静"会把明显生气的话判成平和，这是最危险的误判方向。
 */
export const UNSURE_EMOTION = { key: 'unsure', label: '待确认', emoji: '🔍', base: '低', weight: 0 };

/** 正向情绪键：这些判定在存在负面极性时优先级更低 */
export const POSITIVE_KEYS = ['calm', 'trust', 'satisfaction', 'joy'];

/**
 * 负面极性词典 —— 按"沟通行为模式"而非情绪形容词组织。
 * 真实顾客生气时几乎不会写"我很愤怒"，而是用抱怨句式、讽刺、命令、失效威胁和标点。
 */
export const PATTERNS = {
  /** 抱怨/质问句式 */
  complaint: ['这是什么服务', '这也叫', '搞什么鬼', '什么鬼', '是不是不打算', '有没有人在管', '能不能有点',
    '这就是你们', '这就是你们的', '我不想再听', '再听你说抱歉', '没一点用', '没用过这么', '上点心',
    '我等了这么久', '就等来这个', '你们自己看着办', '看着办', '给我个解释', '解释一下', '老是', '每次都'],
  /** 商品/包裹损毁 —— 属于质量投诉，不是健康损伤 */
  damage: ['破损', '破了', '漏了', '压坏', '摔坏', '碎了', '开裂', '渗漏', '变形', '变质', '发霉'],
  /** 讽刺/冷嘲 */
  sarcasm: ['呵呵', '笑死', '行吧', '你们厉害', '我真是服了', '服了你们', '真行', '厉害了', '牛'],
  /** 命令式施压 */
  demand: ['我要求', '要求你们', '给我个说法', '给我答复', '给我个交代', '我不想听', '别给我', '不要给我',
    '必须', '立刻', '马上', '限你们'],
  /** 失效威胁 / 放弃 */
  giveUpThreat: ['找别的地方', '去别家', '不打算处理', '直接去投诉', '投诉平台', '消协', '曝光你们', '算了'],
  /** 负面评价词 */
  negativeVerdict: ['破东西', '破玩意', '离谱', '过分', '恶心', '敷衍', '态度差', '态度恶劣', '垃圾', '差劲'],
  /** 礼貌/正向标记（用于抵扣，避免误伤正常咨询）。注意：不收裸「麻烦」——
   *  「麻烦你们上点心」是抱怨而不是礼貌，裸「麻烦」会把这类抱怨抵扣成平静。 */
  politeness: ['请问', '谢谢', '多谢', '帮忙', '请帮', '好的', '了解', '辛苦了', '抱歉打扰', '打扰', '你好'],
  /** 强度修饰 */
  intensifier: ['太', '真的', '特别', '极其', '非常', '严重', '完全']
};

export const EMOTION_BY_LABEL = Object.fromEntries(EMOTIONS.map(e => [e.label, e]));
/** 含「待确认」的完整标签表：供模型输出规范化时查表 */
export const EMOTION_BY_LABEL_ALL = { ...EMOTION_BY_LABEL, [UNSURE_EMOTION.label]: UNSURE_EMOTION };
export const EMOTION_LABELS = EMOTIONS.map(e => e.label);

export const LEVELS = ['低', '中', '高'];

/** 三级预警升级信号 */
export const SIGNALS = {
  /** 舆情传播 → 直接升为高 */
  escalation: ['曝光', '微博', '小红书', '抖音', '朋友圈', '12315', '消协', '媒体', '律师', '起诉', '市场监管', '黑猫', '投诉到', '报警'],
  /** 已发生的使用损伤 */
  harm: ['红肿', '发痒', '刺痛', '烂脸', '灼伤', '爆痘', '过敏', '溃烂', '脱皮'],
  /** 假设性健康顾虑标记（与 harm 同时出现时不升级为高） */
  hypothetical: ['担心', '会不会', '怕', '万一', '是不是'],
  /** 重复抱怨 → 升级 */
  repeat: ['第三次', '第四次', '第五次', '三次', '又一次', '又过敏', '几次了', '多少次', '反复', '不止一次'],
  /** 强负面表达 → 直接升为高 */
  strongNegative: ['太过分', '太让人', '居然', '欺骗', '骗子', '恶心', '忍无可忍', '维权', '举报']
};

export const INTENTS = [
  { key: 'track', label: '查物流', tool: 'logistics_query',
    words: ['物流', '快递', '到哪', '发货', '单号', '什么时候到', '运输', '揽收', '派送'] },
  { key: 'refund', label: '申请退款', tool: 'refund_initiate',
    words: ['退款', '退货', '退钱', '过敏', '红肿', '发痒', '刺痛', '破损', '退款申请'] },
  { key: 'consult', label: '肤质咨询', tool: 'knowledge_search',
    words: ['肤质', '皮肤', '适合', '敏感', '干皮', '油皮', '成分', '推荐', '搭配', '抗老', '精华'] },
  { key: 'invoice', label: '赠品发票', tool: 'ticket_create',
    words: ['赠品', '发票', '开票', '抬头', '小样', '报销', '礼盒'] },
  { key: 'complaint', label: '投诉建议', tool: 'ticket_create',
    words: ['投诉', '建议', '举报', '差评', '反馈', '说法', '曝光', '维权'] },
  { key: 'transfer', label: '转人工', tool: 'handoff',
    words: ['转人工', '人工', '真人', '人工客服', '找客服'] }
];

export const INTENT_BY_LABEL = Object.fromEntries(INTENTS.map(i => [i.label, i]));
export const INTENT_LABELS = INTENTS.map(i => i.label);
export const OTHER_INTENT = { key: 'other', label: '其他咨询', tool: 'knowledge_search' };

/**
 * 四类风险。source 标注判定所需的**数据源**，用于向评委/运维解释
 * 「为什么这条风险必须跨源融合才能得出」。
 */
export const RISK_TYPES = {
  escalation: { type: '情绪升级', level: '高', source: ['chat'], desc: '情绪达到高预警，或中预警且出现升级信号' },
  repeatContact: { type: '重复进线', level: '中', source: ['chat', 'ticket'], desc: '近期触达次数（工单 + 历史会话）达到阈值' },
  repeatRefund: { type: '重复退款', level: '高', source: ['ticket'], desc: '该顾客累计退款工单达到阈值' },
  publicComplaint: { type: '舆情投诉', level: '高', source: ['chat'], desc: '命中社交平台曝光 / 监管投诉表述' }
};

export const RISK_THRESHOLDS = {
  repeatRefundCount: 2,   // 退款工单数 >= 2
  repeatContactCount: 3   // 触达次数 >= 3
};
