/**
 * 测试环境准备 —— 必须在任何业务模块被导入之前执行。
 * run.js 把本文件作为第一个 import，从而保证 config.js 读到的 env 已被设定。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VAR = path.join(ROOT, 'var');
fs.mkdirSync(VAR, { recursive: true });

// node:sqlite 标记为实验特性，测试输出中屏蔽其告警
const _emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (String(warning).includes('SQLite is an experimental feature')) return;
  return _emitWarning.call(process, warning, ...rest);
};

process.env.ZHIXIN_TOKEN = 'test-token-123';
process.env.ZHIXIN_ALLOWED_ORIGINS = 'http://allowed.example';
process.env.ZHIXIN_PROVIDER = 'rules';
process.env.ZHIXIN_RATE_MAX = '1000';
process.env.ZHIXIN_RATE_WINDOW_MS = '60000';
process.env.ZHIXIN_ADAPTER = 'local';
process.env.ZHIXIN_BODY_LIMIT = '65536';
process.env.ZHIXIN_DB_PATH = path.join(VAR, 'test-integration.db');
process.env.ZHIXIN_OUTBOX_PATH = path.join(VAR, 'test-outbox.jsonl');

// 确保测试不会误用真实 Key 触发外网调用
delete process.env.DASHSCOPE_API_KEY;
delete process.env.DEEPSEEK_API_KEY;

export const TEST_TOKEN = process.env.ZHIXIN_TOKEN;
export const TEST_DB = process.env.ZHIXIN_DB_PATH;
export const TEST_OUTBOX = process.env.ZHIXIN_OUTBOX_PATH;
export const ROOT_DIR = ROOT;
export const ALLOWED_ORIGIN = 'http://allowed.example';
