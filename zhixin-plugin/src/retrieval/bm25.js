/**
 * BM25 检索（Okapi BM25，k1=1.5 b=0.75）—— 零依赖、真实可用的中文检索。
 *
 * 中文无分词器的处理：对 CJK 连续串同时产出「单字」与「二元组」作为词项。
 * 二元组承担主要的区分度（"退款"、"过敏"），单字承担召回兜底。
 * 这不是"标签匹配"——它是带 IDF 与长度归一化的标准排序函数。
 */

const CJK = /[\u4e00-\u9fff]/;

export function tokenize(text) {
  const tokens = [];
  const s = String(text || '').toLowerCase();
  // 连续 CJK 串 → 单字 + 二元组
  for (const run of s.match(/[\u4e00-\u9fff]+/g) || []) {
    for (let i = 0; i < run.length; i++) {
      tokens.push(run[i]);
      if (i + 1 < run.length) tokens.push(run.slice(i, i + 2));
    }
  }
  // 拉丁 / 数字词
  for (const w of s.match(/[a-z0-9][a-z0-9._-]*/g) || []) tokens.push(w);
  return tokens;
}

export function buildIndex(docs) {
  const indexed = docs.map(d => {
    const tokens = tokenize([d.title, (d.tags || []).join(' '), d.content].join(' '));
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { doc: d, tf, len: tokens.length };
  });
  const df = new Map();
  for (const { tf } of indexed) for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avgLen = indexed.reduce((a, x) => a + x.len, 0) / (indexed.length || 1);
  return { indexed, df, avgLen, N: indexed.length };
}

/**
 * @returns {Array<{doc: object, score: number}>} 按分数降序
 */
export function search(index, query, { topK = 3, minScore = 0.01 } = {}) {
  const qTokens = [...new Set(tokenize(query))];
  if (!qTokens.length) return [];
  const { indexed, df, avgLen, N } = index;
  const k1 = 1.5, b = 0.75;

  const scored = indexed.map(({ doc, tf, len }) => {
    let score = 0;
    for (const q of qTokens) {
      const f = tf.get(q);
      if (!f) continue;
      const n = df.get(q) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * len / avgLen));
    }
    return { doc, score };
  });

  return scored.filter(s => s.score > minScore).sort((a, b2) => b2.score - a.score).slice(0, topK);
}

/** 便捷：一次构建 + 查询（小语料场景） */
export function searchOnce(docs, query, opts) {
  return search(buildIndex(docs), query, opts);
}

export { CJK };
