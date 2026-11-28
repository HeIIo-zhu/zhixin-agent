/**
 * 配置：全部来自环境变量，带安全默认值。
 * 未配置 API Key 时自动降级为规则引擎（provider=rules），服务照常可用。
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const env = process.env;
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const bool = (v, d) => (v === undefined ? d : /^(1|true|yes|on)$/i.test(String(v)));
const list = (v, d) => (v === undefined || v === '' ? d : String(v).split(',').map(s => s.trim()).filter(Boolean));

/** 开发态自动生成一次性 token，方便本地起步；生产必须显式配置 */
const devToken = env.ZHIXIN_TOKEN || crypto.randomBytes(24).toString('hex');
export const TOKEN_WAS_GENERATED = !env.ZHIXIN_TOKEN;

export const PROVIDER_PRESETS = {
  qwen: {
    baseUrl: env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKey: env.DASHSCOPE_API_KEY || '',
    model: env.ZHIXIN_QWEN_MODEL || 'qwen-plus',
    visionModel: env.ZHIXIN_QWEN_VL_MODEL || 'qwen-vl-plus'
  },
  deepseek: {
    baseUrl: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
    apiKey: env.DEEPSEEK_API_KEY || '',
    model: env.ZHIXIN_DEEPSEEK_MODEL || 'deepseek-chat'
  }
};

export const config = {
  root: ROOT,
  host: env.HOST || '127.0.0.1',
  port: num(env.PORT, 8787),
  token: devToken,

  /** 允许嵌入插件的来源；生产环境必须显式收敛 */
  allowedOrigins: list(env.ZHIXIN_ALLOWED_ORIGINS, ['*']),
  allowCredentials: bool(env.ZHIXIN_ALLOW_CREDENTIALS, false),

  dbPath: env.ZHIXIN_DB_PATH || path.join(ROOT, 'var', 'zhixin.db'),
  dataDir: env.ZHIXIN_DATA_DIR || path.join(ROOT, 'data'),
  outboxPath: env.ZHIXIN_OUTBOX_PATH || path.join(ROOT, 'var', 'outbox.jsonl'),
  adapter: env.ZHIXIN_ADAPTER || 'local',

  /** 分析底座：auto 时按「有 key 的 provider」顺序选择 */
  provider: env.ZHIXIN_PROVIDER || 'auto',
  providerOrder: list(env.ZHIXIN_PROVIDER_ORDER, ['qwen', 'deepseek']),
  providers: PROVIDER_PRESETS,

  llm: {
    timeoutMs: num(env.ZHIXIN_LLM_TIMEOUT_MS, 20000),
    maxRetries: num(env.ZHIXIN_LLM_MAX_RETRIES, 2)
  },

  rateLimit: {
    windowMs: num(env.ZHIXIN_RATE_WINDOW_MS, 60000),
    max: num(env.ZHIXIN_RATE_MAX, 240)
  },

  bodyLimitBytes: num(env.ZHIXIN_BODY_LIMIT, 2 * 1024 * 1024),
  logLevel: env.ZHIXIN_LOG_LEVEL || 'info',
  version: '1.0.0'
};

/** 当前实际生效的底座（不触网，仅依据是否配置 key 判断） */
export function resolveProvider() {
  if (config.provider === 'rules') return 'rules';
  if (config.provider !== 'auto' && PROVIDER_PRESETS[config.provider]) {
    return PROVIDER_PRESETS[config.provider].apiKey ? config.provider : 'rules';
  }
  for (const name of config.providerOrder) {
    if (PROVIDER_PRESETS[name]?.apiKey) return name;
  }
  return 'rules';
}

export function providerSummary() {
  const active = resolveProvider();
  return {
    active,
    mode: config.provider,
    available: Object.entries(PROVIDER_PRESETS).map(([k, v]) => ({ provider: k, model: v.model, hasKey: Boolean(v.apiKey) })),
    fallback: 'rules'
  };
}
