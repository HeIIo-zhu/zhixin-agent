/**
 * 极简构建：把 src/plugin/index.js 包装成可直接 <script type="module"> 引入的分发文件。
 *
 * 为什么不需要打包器：插件刻意做成零依赖单文件，源码即产物结构，
 * 构建只负责加版本横幅 + 复制到 dist/，避免为了「构建」而引入工具链。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src', 'plugin', 'index.js');
const OUT_DIR = path.join(ROOT, 'dist');
const OUT = path.join(OUT_DIR, 'zhixin-plugin.js');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const banner = `/*!
 * 知心 · 客服智能接待辅助插件 v${pkg.version}
 * 构建时间：${new Date().toISOString()}
 * 用法：<script type="module" src="/dist/zhixin-plugin.js"></script>
 *       <zhixin-assist api-base="..." token="..." session-id="..."></zhixin-assist>
 * 本文件由 scripts/build.mjs 生成，请勿直接修改；改 src/plugin/index.js 后重新 npm run build
 */\n`;

fs.mkdirSync(OUT_DIR, { recursive: true });
const code = fs.readFileSync(SRC, 'utf8');
fs.writeFileSync(OUT, banner + code, 'utf8');

// 同步一份到 examples/ 便于同目录直接引用
const EXAMPLE_COPY = path.join(ROOT, 'examples', 'zhixin-plugin.js');
fs.mkdirSync(path.dirname(EXAMPLE_COPY), { recursive: true });
fs.copyFileSync(OUT, EXAMPLE_COPY);

const kb = fs.statSync(OUT).size;
console.log(`✓ 已生成 dist/zhixin-plugin.js（${(kb / 1024).toFixed(1)} KB）`);
console.log(`✓ 已同步 examples/zhixin-plugin.js`);
