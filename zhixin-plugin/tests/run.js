#!/usr/bin/env node
/**
 * 测试入口：按顺序加载所有测试文件并执行，失败隔离，最后汇总退出码。
 * 用法：node tests/run.js [过滤关键字]
 */
import './setup.js';           // 必须先于任何业务模块导入，用于设定 env
import { tests } from './harness.js';

const filter = process.argv[2] || '';
const FILES = [
  './unit-domain.test.js',
  './unit-emotion.test.js',
  './unit-retrieval.test.js',
  './unit-llm.test.js',
  './integration.test.js'
];

console.log('');
console.log('  知心插件 · 测试套件');
console.log('  ' + '─'.repeat(56));

for (const f of FILES) {
  try { await import(f); }
  catch (e) {
    console.error(`  !! 加载 ${f} 失败：${e.message}`);
    process.exit(2);
  }
}

const selected = filter ? tests.filter(t => t.name.includes(filter)) : tests;
let pass = 0;
const failures = [];
const started = Date.now();

for (const t of selected) {
  try {
    await t.fn();
    pass++;
    console.log('  \u2713 ' + t.name);
  } catch (e) {
    failures.push({ name: t.name, message: e.message, stack: e.stack });
    console.log('  \u2717 ' + t.name);
    console.log('      \u2192 ' + e.message);
  }
}

const ms = Date.now() - started;
console.log('  ' + '─'.repeat(56));
if (failures.length === 0) {
  console.log(`  ✅ 全部通过：${pass} 项（${ms}ms）`);
} else {
  console.log(`  ❌ 失败 ${failures.length} 项 / 共 ${pass + failures.length} 项（${ms}ms）`);
  for (const f of failures) console.log(`     - ${f.name}`);
}
console.log('');

process.exit(failures.length ? 1 : 0);
