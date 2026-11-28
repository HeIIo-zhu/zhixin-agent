/** 检索层：BM25 真实排序行为 */
import { test, assert, eq, includes } from './harness.js';
import { tokenize, buildIndex, search } from '../src/retrieval/bm25.js';
import { retrieve, stats } from '../src/retrieval/index.js';

test('分词：中文产出单字与二元组', () => {
  const t = tokenize('退款');
  includes(t, '退'); includes(t, '款'); includes(t, '退款');
});

test('分词：拉丁词与数字被保留', () => {
  const t = tokenize('SKU-FAC-0081 qwen-plus');
  includes(t, 'sku-fac-0081');
  includes(t, 'qwen-plus');
});

test('分词：空输入返回空数组', () => {
  eq(tokenize('').length, 0);
  eq(tokenize(null).length, 0);
});

test('BM25：相关文档排在无关文档之前', () => {
  const docs = [
    { id: 'a', title: '退款政策', tags: ['退款'], content: '支持七天无理由退货，过敏可免运费退款。' },
    { id: 'b', title: '发票开具', tags: ['发票'], content: '支持电子普票与专票，需提供抬头与税号。' },
    { id: 'c', title: '物流查询', tags: ['物流'], content: '快递停滞超过48小时可申请加急催办。' }
  ];
  const idx = buildIndex(docs);
  eq(search(idx, '退款 过敏')[0].doc.id, 'a', '退款相关应排第一');
  eq(search(idx, '发票 税号')[0].doc.id, 'b', '发票相关应排第一');
  eq(search(idx, '快递 停滞')[0].doc.id, 'c', '物流相关应排第一');
});

test('BM25：IDF 生效 —— 稀有词权重高于常见词', () => {
  const docs = [
    { id: 'x', title: '通用说明', tags: [], content: '退款 退款 退款 退款 退款' },
    { id: 'y', title: '过敏专章', tags: [], content: '退款 过敏' }
  ];
  const idx = buildIndex(docs);
  const res = search(idx, '过敏');
  eq(res[0].doc.id, 'y', '含稀有词的文档应排前');
  assert(res[0].score > 0, '分数应为正');
});

test('BM25：无关查询返回空结果', () => {
  const docs = [{ id: 'a', title: '退款', tags: [], content: '退款说明' }];
  eq(search(buildIndex(docs), '完全不相关的词汇组合').length, 0);
});

test('BM25：topK 与 minScore 参数生效', () => {
  const docs = Array.from({ length: 10 }, (_, i) => ({ id: 'd' + i, title: '退款说明' + i, tags: [], content: '退款 退款' }));
  const idx = buildIndex(docs);
  eq(search(idx, '退款', { topK: 3 }).length, 3);
  eq(search(idx, '退款', { minScore: 999 }).length, 0);
});

test('知识库可加载且规模合理', () => {
  const s = stats();
  assert(s.documents >= 15, `知识库至少 15 篇，实际 ${s.documents}`);
  assert(s.terms > 50, `词项数应可观，实际 ${s.terms}`);
});

test('知识检索：过敏场景命中过敏处理文档', () => {
  const analysis = { coreIssue: '产品过敏，要求退款', intent: { label: '申请退款' }, emotion: { label: '焦虑' }, risks: [] };
  const out = retrieve('面霜用了红肿发痒要退款', analysis, { topK: 3 });
  assert(out.length > 0, '应命中知识');
  includes(out.map(d => d.title).join('|'), '过敏', '应命中过敏相关文档');
});

test('知识检索：物流场景命中物流文档', () => {
  const analysis = { coreIssue: '物流停滞，催办时效', intent: { label: '查物流' }, emotion: { label: '催促' }, risks: [] };
  const out = retrieve('快递三天没更新了', analysis, { topK: 3 });
  includes(out.map(d => d.title).join('|'), '物流', '应命中物流相关文档');
});

test('知识检索：舆情场景命中舆情文档', () => {
  const analysis = { coreIssue: '威胁曝光', intent: { label: '投诉建议' }, emotion: { label: '愤怒' }, risks: [{ type: '舆情投诉' }] };
  const out = retrieve('再不处理我就发小红书曝光', analysis, { topK: 3 });
  includes(out.map(d => d.title).join('|'), '舆情', '应命中舆情相关文档');
});

test('知识检索：结果带可解释的相关度分数', () => {
  const analysis = { coreIssue: '退款', intent: { label: '申请退款' }, emotion: { label: '不满' }, risks: [] };
  const out = retrieve('我要退款', analysis, { topK: 2 });
  assert(out.every(d => typeof d.score === 'number' && d.score > 0), '每条结果都必须有正分数');
  assert(out.every(d => d.id && d.title && d.content), '结果字段完整');
});
