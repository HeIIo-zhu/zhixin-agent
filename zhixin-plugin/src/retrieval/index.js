/**
 * 知识检索门面：加载知识库语料 → 构建 BM25 索引 → 对外提供检索。
 * 索引在进程内构建一次并复用；语料变更时调用 reload()。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, search, tokenize } from './bm25.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KB_PATH = process.env.ZHIXIN_KB_PATH || path.join(HERE, 'kb.json');

let docs = [];
let index = null;
let version = 'unknown';

export function load(kbPath = KB_PATH) {
  const raw = JSON.parse(fs.readFileSync(kbPath, 'utf8'));
  docs = raw.documents || [];
  version = raw.version || 'unknown';
  index = buildIndex(docs);
  return { count: docs.length, version };
}

export function reload(kbPath) { return load(kbPath || KB_PATH); }

export function stats() {
  if (!index) load();
  return { version, documents: docs.length, terms: index.df.size };
}

/**
 * 依据分析结果拼装检索 query。
 * 把「核心问题 + 情绪 + 意图 + 风险类型」一起送入，比单用原句召回更准。
 */
export function buildQuery(text, analysis) {
  const parts = [text, analysis?.coreIssue, analysis?.intent?.label, analysis?.emotion?.label];
  for (const r of analysis?.risks || []) parts.push(r.type);
  return parts.filter(Boolean).join(' ');
}

export function retrieve(text, analysis, { topK = 3 } = {}) {
  if (!index) load();
  const q = buildQuery(text, analysis);
  return search(index, q, { topK }).map(({ doc, score }) => ({
    id: doc.id, title: doc.title, category: doc.category,
    tags: doc.tags, content: doc.content, score: Number(score.toFixed(4))
  }));
}

export function all() { return docs; }
export { tokenize };

load();
